# SOTA-Jieqi 2.0 — Offline Webapp (PWA + WebAssembly)

A completely self-contained, offline Jieqi (揭棋) chess engine and board interface running **SOTA-Jieqi 2.0** (`sota-final.nnue`, 11.3 MiB, `W=768 Wt=128` NNUE with WASM SIMD128 acceleration) directly in your browser or phone — **zero backend server, zero external CDN requests, zero internet required after first load**.

## Quick Start (Desktop / Local Offline)

```bash
python3 serve.py
```
Then open `http://localhost:8000` (or pass a custom port: `python3 serve.py 8080`).

> Why a local server instead of opening `index.html` via `file://`? Browsers block `fetch()` of `.wasm` / `.nnue` and Web Workers on `file://` URLs for security. Once loaded over `localhost` or HTTPS, the Service Worker caches all files (~12 MB) so it works completely offline.

## Install on Your Phone (iOS / Android Offline App)

1. Host this folder on any static HTTPS host (GitHub Pages, Cloudflare Pages, Netlify, or your own server — no special COOP/COEP headers are required!).
2. Open the URL once on your phone:
   - **iOS Safari**: Tap **Share → Add to Home Screen**.
   - **Android Chrome**: Tap **Menu (⋮) → Install app / Add to Home Screen**.
3. Wait until the engine status reads **Ready** (all ~12 MB cached locally). You can now play in **Airplane Mode**!

## Features

- **Full SOTA-Jieqi 2.0 C++20 Engine in WebAssembly (SIMD128)**: bit-exact search and NNUE evaluation matching the native binary.
- **Play vs AI Mode**: Fair cryptographically-shuffled hidden deal (`crypto.getRandomValues`) with optional Hidden vs. Revealed captured dark piece rules — the engine never sees hidden pieces.
- **Analysis / Real-Board Mode**: Move pieces for both sides, pick the revealed identity from the remaining urn whenever a dark piece flips, and request AI hints / live evaluation at any position.
- **Exact Jieqi Rules**: Legal move generation, check/checkmate/stalemate, 80-ply rule, and ChaseRule (`Default`, `SkyRule`, `None`) all enforced directly by the compiled C++ engine.
- **In-Browser Benchmark**: Click **Bench** to verify bit-exact parity and measure your device's WASM NPS.

## Contents

| File | Description |
|---|---|
| `index.html`, `style.css`, `app.js` | Offline Jieqi board UI & game controller |
| `engine-worker.js` | Web Worker wrapper keeping the UI at 60 FPS during search |
| `sota_jieqi.js`, `sota_jieqi.wasm` | Compiled SOTA-Jieqi 2.0 C++20 + WASM SIMD128 engine |
| `sota-final.nnue` | SOTA-Jieqi 2.0 compressed NNUE weights (`W=768 Wt=128`, 11.3 MiB) |
| `sw.js`, `manifest.json`, `icon.svg` | PWA offline Service Worker & app icon |
| `serve.py` | Zero-dependency local HTTP launcher |
