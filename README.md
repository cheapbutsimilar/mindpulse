# MindPulse

A meeting transcript that grows into a mind map while people talk. Rust core,
Tauri 2 shell, React + Canvas UI.

[한국어 README](README.ko.md) · [Design system](DESIGN.md) · [Engine heuristics](docs/ENGINE.md)

![The Tauri app on Linux, 43 seconds into the built-in meeting](docs/screenshots/tauri-linux.png)

This is an MVP. The section [What works and what does not](#what-works-and-what-does-not)
is the honest scope.

## What it does

- A speech-to-text source emits transcript chunks
  (`{ id, t_ms, speaker, text, confidence }`).
- A rule-based graph engine turns each chunk into events: `NodeSpawn`,
  `NodeUpdate`, `EdgeLink`, `ClusterForm`, `NodeSplit`, `NodeMerge`, `Decay`,
  `Prune`.
- The UI replays those events on a force-directed canvas next to the
  transcript. Click a node to see where it was said.

Out of the box the source is a built-in simulated Korean product meeting
(4 speakers, 58 utterances, 507 chunks, 3 min 23 s). No network, no model, no
microphone needed.

## Run it

Requirements: Rust stable, Node 20+, and the
[Tauri 2 system dependencies](https://tauri.app/start/prerequisites/) for your OS.

```bash
npm install
```

Desktop app:

```bash
npm run tauri dev
```

Terminal demo of the engine alone (add `-- --fast` to skip real-time pacing,
`-- --json` for the raw event stream):

```bash
cargo run -p mindpulse-core --example demo
```

Browser preview without Tauri. It replays an event log exported by the Rust
engine (`src/fixtures/demo-session.json`); `?speed=8` plays faster:

```bash
npm run dev
```

## Tests

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all --check
npm run lint
npm run test
npm run build
```

## Layout

| Path | Contents |
| --- | --- |
| `crates/mindpulse-core` | All logic. No Tauri dependency. STT sources, Korean keyword heuristics, graph engine, session threads, tests. |
| `src-tauri` | Tauri 2 shell. Maps six commands and two events onto the core. |
| `src` | React + TypeScript UI. Force simulation, Canvas 2D renderer, session reducer, transports. |
| `docs` | Engine heuristics and screenshots. |

The core has no platform code outside the optional `audio` feature, and the
shell exposes `run()` behind `tauri::mobile_entry_point`, so the same crates
are meant to build for Windows, macOS, iOS and Android. See below for what has
been verified.

## What works and what does not

Verified by running it:

- Core engine, simulator and tests on Linux.
- The Tauri desktop app on Linux (WebKitGTK under Xvfb; the screenshot above).
- The browser preview in Chromium, including light and dark themes (the top-bar button cycles auto, light, dark) and a phone-sized viewport.
- `cargo check` on macOS and Windows in CI.

Interface only, disabled by default:

- **Microphone** (`MicSource`, cargo feature `audio`, uses cpal). The capture
  code compiles and is linted, but has not been run against a real device,
  and it needs a recognizer to produce text.
- **Local Whisper** (`WhisperRsAdapter`, feature `whisper`). Compiles against
  whisper-rs. Never run with a model file.
- **Cloud STT** (`CloudSttAdapter`). Request building and a transport trait
  only. No HTTP client is linked in, so it stays disabled even with a key.

The app lists these three with the reason each is unavailable. There is no UI
to switch source; the app always runs the simulator.

Not done:

- iOS and Android projects (`tauri ios init` / `tauri android init`) have not
  been generated or built. macOS and Windows have only been type-checked, not run.
- The renderer is Canvas 2D. A `GraphRenderer` interface exists for a WebGL
  backend, but asking for WebGL currently falls back to Canvas 2D.
- No native menu bar, no saving or exporting of meetings, no speaker
  diarisation, no summaries.
- The language processing is heuristic (see `docs/ENGINE.md`). It is tuned on
  the built-in script and will make mistakes on real speech.
- On a phone-sized screen, labels in dense clusters can overlap.
- Frame rate: in headless Chromium the simulation plus drawing took about
  1.5 to 1.7 ms per frame at about 40 nodes. It has not been profiled on
  phones or with hundreds of nodes.

## Screenshots

All taken from real runs of this code.

| Dark, node selected | Light | Phone width |
| --- | --- | --- |
| ![Dark theme with the node detail panel](docs/screenshots/web-dark-node-detail.png) | ![Light theme](docs/screenshots/web-light.png) | ![Phone-sized viewport](docs/screenshots/web-mobile.png) |

## License

MIT
