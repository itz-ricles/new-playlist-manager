// Interface only: every array operation is in PlaylistManager.cpp
const enc = new TextEncoder(), dec = new TextDecoder();
let w;               // the WebAssembly exports
let highlight = -1;  // row found by the last search

const $ = id => document.getElementById(id);
const bytes = () => new Uint8Array(w.memory.buffer);

function say(text, ok = true) {
  const m = $("message");
  m.textContent = text;
  m.className = ok ? "ok" : "err";
}

function putText(ptr, str) {                 // write text into a C++ array
  const b = enc.encode(str.trim()).subarray(0, w.text_len() - 1);
  bytes().set(b, ptr);
  bytes()[ptr + b.length] = 0;
}
function getText(ptr) {                      // read text out of a C++ array
  const m = bytes();
  let e = ptr; while (m[e]) e++;
  return dec.decode(m.subarray(ptr, e));
}
const mmss = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
function total(s) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : mmss(s);
}

// ---- The music ---------------------------------------------------------------
// The C++ arrays hold title, artist and length. The sound itself lives here:
// library["title|artist"] = { seconds, tune }  (a melody made in code)
//                        or { seconds, url }   (a music file you picked)
const library = {};
const songKey = i => (getText(w.get_title(i)) + "|" + getText(w.get_artist(i))).toLowerCase();

// A melody composed in code. The song name is the seed, so the same name
// always gives the same tune, and the length comes from the notes.
function makeTune(name) {
  let s = 2166136261;                                     // hash the name into a seed
  for (const c of name.toLowerCase()) s = Math.imul(s ^ c.charCodeAt(0), 16777619);
  const rnd = () => {                                     // tiny seeded random numbers
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const bpm = 90 + Math.floor(rnd() * 40);
  const root = 196 * 2 ** (Math.floor(rnd() * 12) / 12);  // starting pitch in Hz
  const bars = 16 + Math.floor(rnd() * 17);               // 16 to 32 bars of 4 beats
  const scale = [0, 3, 5, 7, 10, 12, 15, 17];             // minor pentatonic, steps up from root
  const patterns = [[1, 1, 1, 1], [1, .5, .5, 1, 1], [2, 1, 1], [.5, .5, 1, 2], [1, 1, 2]];
  const notes = [];                                       // [frequency, beats]
  let step = 3;
  for (let b = 0; b < bars; b++) {
    for (const beats of patterns[Math.floor(rnd() * patterns.length)]) {
      step = Math.min(scale.length - 1, Math.max(0, step + Math.floor(rnd() * 5) - 2));
      notes.push([root * 2 ** (scale[step] / 12), beats]);
    }
  }
  return { bpm, root, bars, notes };
}
const tuneSeconds = t => Math.ceil(t.bars * 4 * 60 / t.bpm);   // length added automatically

// A music file: ask the browser how long it is
const fileSeconds = url => new Promise((ok, bad) => {
  const a = new Audio();
  a.preload = "metadata";
  a.onloadedmetadata = () => isFinite(a.duration) && a.duration >= 1 ? ok(Math.round(a.duration)) : bad();
  a.onerror = bad;
  a.src = url;
});

// ---- Playing -------------------------------------------------------------
let ctx = null, master = null, oscs = [], t0 = 0;   // Web Audio, for the melodies
const audio = new Audio();                          // for music files
let active = false, paused = false, repeat = false;
let playingKey = "", playingMedia = null;

function tone(freq, start, len, type, vol) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(0, start);
  g.gain.linearRampToValueAtTime(vol, start + 0.02);
  g.gain.exponentialRampToValueAtTime(0.001, start + len);
  o.connect(g); g.connect(master);
  o.start(start); o.stop(start + len + 0.05);
  oscs.push(o);
}

function playTune(tune) {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  ctx.resume();
  master = ctx.createGain();
  master.gain.value = 0.25;
  master.connect(ctx.destination);
  const beat = 60 / tune.bpm;
  t0 = ctx.currentTime + 0.05;
  let t = t0;
  for (const [freq, beats] of tune.notes) { tone(freq, t, beats * beat * 0.95, "triangle", 0.8); t += beats * beat; }
  for (let b = 0; b < tune.bars; b++)                     // a slow bass note under every bar
    tone(tune.root / 2 * (b % 2 ? 1.5 : 1), t0 + b * 4 * beat, 4 * beat * 0.95, "sine", 0.7);
}

function stopSounds() {
  audio.pause();
  oscs.forEach(o => { try { o.stop(); } catch (e) {} });
  oscs = [];
  if (master) { master.disconnect(); master = null; }
}

function startCurrent() {                    // play the song at the current index
  stopSounds();
  const media = library[songKey(w.current_index())];
  if (!media) { stopAll(); return; }
  playingKey = songKey(w.current_index());
  playingMedia = media;
  active = true; paused = false;
  if (media.url) { audio.src = media.url; audio.play().catch(() => say("Could not play that file.", false)); }
  else playTune(media.tune);
}

function stopAll() {
  stopSounds();
  active = false; paused = false; playingMedia = null; playingKey = "";
  showTransport();
}

function togglePlay() {
  if (w.song_count() === 0) { say("Add a song first.", false); return; }
  if (!active) startCurrent();
  else if (paused) {
    paused = false;
    if (playingMedia.url) audio.play(); else ctx.resume();
  } else {
    paused = true;
    if (playingMedia.url) audio.pause(); else ctx.suspend();
  }
  showTransport();
}

function onSongEnd() {
  if (repeat) startCurrent();                                    // repeat: same song again
  else if (w.current_index() < w.song_count() - 1) { w.next_song(); startCurrent(); draw(); }
  else { stopAll(); say("Reached the end of the playlist."); }
  showTransport();
}

function position() {
  if (!playingMedia) return 0;
  return playingMedia.url ? audio.currentTime : Math.max(0, ctx.currentTime - t0);
}

function showTransport() {                   // play/pause button, progress bar and time
  $("playBtn").innerHTML = active && !paused ? "&#10074;&#10074; Pause" : "&#9654; Play";
  const dur = w.song_count() ? w.get_duration(w.current_index()) : 0;
  const pos = active ? Math.min(position(), dur) : 0;
  $("barFill").style.width = dur ? (pos / dur * 100) + "%" : "0%";
  $("npTime").textContent = `${mmss(Math.floor(pos))} / ${mmss(dur)}`;
}

// Call after anything that can change the array. Keeps the sound in step with it.
function refresh(forceStart = false) {
  if (w.song_count() === 0) stopAll();
  else if (forceStart) startCurrent();
  else if (active && songKey(w.current_index()) !== playingKey) {   // the playing song was removed
    if (paused) stopAll(); else startCurrent();
  }
  draw();
  showTransport();
}

// ---- Drawing ---------------------------------------------------------------
function draw() {
  const n = w.song_count(), cur = w.current_index();
  $("counter").textContent = n ? `(${n} of ${w.max_songs()} slots used, ${total(w.total_seconds())} total)`
                               : `(0 of ${w.max_songs()} slots used)`;
  if (n) {
    $("npTitle").textContent = getText(w.get_title(cur));
    $("npMeta").textContent = `${getText(w.get_artist(cur))} \u2022 ${mmss(w.get_duration(cur))} \u2022 song ${cur + 1} of ${n}`;
  } else {
    $("npTitle").textContent = "Nothing yet";
    $("npMeta").textContent = "Add a song or load the sample playlist.";
  }
  const body = $("tbody");
  body.innerHTML = "";
  if (n === 0) {
    body.innerHTML = `<tr><td class="empty" colspan="5">The playlist is empty.</td></tr>`;
    return;
  }
  for (let i = 0; i < n; i++) {
    const tr = document.createElement("tr");
    tr.className = (i === cur ? "playing " : "") + (i === highlight ? "hit" : "");
    [i + 1, getText(w.get_title(i)), getText(w.get_artist(i)), mmss(w.get_duration(i))].forEach((v, k) => {
      const td = document.createElement("td");
      td.textContent = i === cur && k === 1 ? "\u25B6 " + v : v;
      if (k === 0 || k === 3) td.className = "num";
      tr.appendChild(td);
    });
    const td = document.createElement("td");
    const wrap = document.createElement("div");
    wrap.className = "acts";
    td.appendChild(wrap);
    const act = (label, cls, fn, aria, start = false) => {
      const b = document.createElement("button");
      b.className = cls; b.textContent = label; b.setAttribute("aria-label", aria);
      b.onclick = () => { fn(); highlight = -1; refresh(start); };
      wrap.appendChild(b);
    };
    act("\u25B2", "small", () => w.move_up(i), "Move up");
    act("\u25BC", "small", () => w.move_down(i), "Move down");
    act("Play", "small", () => w.set_current(i), "Play this song", true);
    act("Remove", "danger", () => { w.remove_song(i); say("Song removed."); }, "Remove song");
    tr.appendChild(td);
    body.appendChild(tr);
  }
}

// ---- Adding songs ----------------------------------------------------------
function addSong(title, artist, media, nextUp) {
  putText(w.title_buffer(), title);
  putText(w.artist_buffer(), artist);
  const r = nextUp ? w.play_next(media.seconds) : w.add_song(media.seconds);
  if (r === 0)                               // remember the sound for this song
    library[(getText(w.title_buffer()) + "|" + (getText(w.artist_buffer()) || "Unknown")).toLowerCase()] = media;
  return r;
}

async function onAdd(nextUp) {
  const title = $("title").value.trim(), artist = $("artist").value, file = $("file").files[0];
  if (!title) { say("Enter a song title.", false); return; }
  let media;
  try {
    if (file) {
      const url = URL.createObjectURL(file);
      media = { url, seconds: await fileSeconds(url) };         // length read from the file
    } else {
      const tune = makeTune(title + artist);
      media = { tune, seconds: tuneSeconds(tune) };             // length worked out from the notes
    }
  } catch (e) { say("Could not read that audio file.", false); return; }

  const r = addSong(title, artist, media, nextUp);
  const msgs = [`${nextUp ? "Added right after the current song" : "Added to the end of the playlist"} (length ${mmss(media.seconds)}, added automatically).`,
                "The playlist is full: the array has no free slot.",
                "Enter a song title.",
                "That song is too long (the limit is 2 hours)."];
  say(msgs[r], r === 0);
  if (r === 0) {
    ["title", "artist", "file"].forEach(id => $(id).value = "");
    highlight = -1; $("title").focus();
  } else if (media.url) URL.revokeObjectURL(media.url);
  refresh();
}

function onFind() {
  const q = $("search").value;
  putText(w.title_buffer(), q);
  highlight = w.find_song();
  if (highlight === -1) say("No match.", false);
  else say(`Found "${getText(w.get_title(highlight))}" at No. ${highlight + 1}.`);
  draw();
}

function onShuffle() {
  if (w.song_count() < 2) { say("Add at least 2 songs to shuffle.", false); return; }
  w.set_seed(crypto.getRandomValues(new Uint32Array(1))[0]);
  w.shuffle(); highlight = -1;
  say("Shuffled. The playing song moved to the top.");
  refresh();
}

function onSample() {
  if (w.song_count() > 0) { say("The sample loads into an empty playlist only. Remove songs first.", false); return; }
  const sample = [["Essence", "Wizkid"], ["Last Last", "Burna Boy"], ["Kwaku the Traveller", "Black Sherif"],
                  ["Peru", "Fireboy DML"], ["Calm Down", "Rema"], ["Rush", "Ayra Starr"],
                  ["Soweto", "Victony"], ["Unavailable", "Davido"]];
  sample.forEach(([t, a]) => {
    const tune = makeTune(t + a);
    addSong(t, a, { tune, seconds: tuneSeconds(tune) }, false);
  });
  say(`Loaded ${sample.length} sample songs. Each plays a melody composed in code, and the lengths are worked out automatically.`);
  refresh();
}

function onRepeat() {
  repeat = !repeat;
  $("repeatBtn").textContent = "\u21BB Repeat: " + (repeat ? "On" : "Off");
  $("repeatBtn").classList.toggle("on", repeat);
  $("repeatBtn").setAttribute("aria-pressed", repeat);
}

async function start() {
  const url = "playlist_manager.wasm";
  try {
    w = (await WebAssembly.instantiateStreaming(fetch(url), {})).instance.exports;
  } catch (e) {                              // server without the wasm MIME type
    const buf = await (await fetch(url)).arrayBuffer();
    w = (await WebAssembly.instantiate(buf, {})).instance.exports;
  }
  $("addBtn").onclick = () => onAdd(false);
  $("nextUpBtn").onclick = () => onAdd(true);
  $("findBtn").onclick = onFind;
  $("shuffleBtn").onclick = onShuffle;
  $("sampleBtn").onclick = onSample;
  $("playBtn").onclick = togglePlay;
  $("repeatBtn").onclick = onRepeat;
  $("nextBtn").onclick = () => { w.next_song(); highlight = -1; refresh(true); };
  $("prevBtn").onclick = () => { w.prev_song(); highlight = -1; refresh(true); };
  $("search").onkeydown = e => { if (e.key === "Enter") onFind(); };
  ["title", "artist"].forEach(id => $(id).onkeydown = e => { if (e.key === "Enter") onAdd(false); });
  $("file").onchange = () => {               // use the file name as the title if it is empty
    const f = $("file").files[0];
    if (f && !$("title").value.trim()) $("title").value = f.name.replace(/\.[^.]+$/, "").slice(0, 30);
  };
  audio.onended = onSongEnd;                 // music files tell us when they finish
  setInterval(() => {                        // melodies are timed here; also moves the progress bar
    if (active && !paused && !playingMedia.url && position() >= w.get_duration(w.current_index())) onSongEnd();
    showTransport();
  }, 250);
  refresh();
}
start().catch(err => say("Could not load the C++ module: " + err.message, false));
