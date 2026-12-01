# Music Playlist Manager (C++ arrays)

INF 311 Data Structures: another application of arrays.

- `PlaylistManager.cpp`: the main file. Parallel arrays for titles, artists and lengths, plus add / insert / remove / move / next / previous / find / shuffle, all in C++.
- `playlist_manager.wasm`: PlaylistManager.cpp compiled to WebAssembly (unchanged, no rebuild needed).
- `index.html`, `style.css`, `app.js`: the page that draws the interface, plays the music and calls the C++ functions.
- `background.jpg`: the page background.

## Features

- Play / Pause, Previous, Next, and a Repeat button (repeats the current song) next to the Now playing area.
- Song length is added automatically: read from the music file, or worked out from the notes of the melody composed in code.
- Songs play real sound. The sample songs and any song added without a file play a melody generated in code (the song name decides the tune). Pick a music file when adding a song to play your own track.
- The "No." column counts songs 1, 2, 3 ... (song No. 1 is array index 0).

## Run locally

Browsers will not load a .wasm from a file:// address, so use a small local server:

    python3 -m http.server 8000

then open http://localhost:8000.

## Rebuild the .wasm (only if you edit PlaylistManager.cpp)

    clang --target=wasm32 -O2 -nostdlib -ffreestanding -fno-builtin -Wl,--no-entry -o playlist_manager.wasm PlaylistManager.cpp

## Deploy

Upload this folder as a static site (Vercel, Render static site, GitHub Pages). No build step is needed.
