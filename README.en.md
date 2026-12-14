# Douyin Live Danmaku Stock Battle (抖音直播 弹幕游戏 股票大作战)

[中文](./README.md) | English

A real-time interactive danmaku K-line battle game built for **9:16 vertical Douyin livestreams (`1080×1920`)**. Viewers type simple numbers in live chat to pick a side (up/down), move the live chart, collect virtual points, boost their team with likes and gifts, and tap likes to revive from cooldown if knocked out.

Includes a broadcast stage page, a host director console, transparent background support for OBS, an optional borderless macOS native stage window, and a built-in zero-video Chrome CDP Douyin chat collector.

> Note: Purely a virtual-points entertainment game with no real-world monetary value or real market data. To avoid platform OCR false positives on financial terms while streaming, the stage defaults to an entertainment skin ("能量大乱斗 / Energy Clash Arena").

## Screenshots

<table>
  <tr>
    <td width="38%" align="center" valign="top">
      <img src="./docs/assets/stage-vertical.png" alt="9:16 Vertical Broadcast Stage" width="100%" />
      <br />
      <sub>Vertical Stage (<code>/stage</code>)</sub>
    </td>
    <td width="62%" align="center" valign="top">
      <img src="./docs/assets/studio-preview.png" alt="Split Studio Preview" width="100%" />
      <br />
      <sub>Split Studio View (<code>/studio</code>)</sub>
      <br /><br />
      <img src="./docs/assets/console-director.png" alt="Host Director Console" width="100%" />
      <br />
      <sub>Host Director Console (<code>/console</code>)</sub>
    </td>
  </tr>
</table>

## Gameplay

- Open play by default: viewers receive `1,000` virtual points on their first command without needing to follow first (can be toggled to follow-required in the console).
- **Go Up**: send `1` (500 pts) or `11` (1,000 pts)
- **Go Down**: send `2` (500 pts) or `22` (1,000 pts)
- **Take Points / Close**: send `3` (half) or `33` (all); sending the opposite side automatically closes and flips
- **Check Score**: send `查` or `积分` to pop up your score and rank on stage
- **Cooldown & Revive**: moving 5 points against your side clears the position and sends you to the delivery cooldown area — tapping likes shortens the timer until instant revive
- **Likes / Gifts / Follow**: likes charge your team's cannon; gifts add scaled directional push; following grants a one-time `+200` bonus

## Technical Highlights

- **Zero-Video Chrome CDP Collector & Hand-Written Proto3 Decoder**: Connects to Chrome directly via native CDP WebSocket without Puppeteer/Playwright, blocking `flv/m3u8/mp4` media streams before page load (0 Mbps video bandwidth). Decodes Douyin's gzipped binary WebSocket frames with a zero-dependency `BigInt` Proto3 decoder (`~0.03–0.12 ms/frame`), with macOS Keychain/App Nap handling and bounded CDP memory buffers.
- **60/40 Hybrid Chart Engine**: Combines 12 structured chart patterns (60%) with real-time viewer orders and 7-tier gift pressure (40%). Runs a `250ms` server physics tick (`~0.8 ms` avg) paired with 60fps client Canvas interpolation.
- **Lazy SQLite Persistence & Anti-Exploit Ledger**: Uses Node 22.5's built-in `node:sqlite` in WAL mode (zero native C++ compilation). Pass-by enters, casual chat, and screen likes stay in bounded memory with zero DB writes until a viewer's first real command; table caps and temporary-credit clawback prevent infinite-revive score farming.
- **Multi-Core Server & Browser Offloading**: Offloads heavy server work to a `node:worker_threads` pool (`~22 MB` steady JS heap over 11-hour runs); the client uses a Web Worker for WebSocket frame unpacking/coalescing and `OffscreenCanvas` for ambient particles.
- **Procedural WebAudio Synth & Real-Time FFT Beat Sync**: All game sound effects — including a real-time velocity-tracked charge synth during K-line surges — are synthesized via WebAudio with zero external SFX packs. Custom `bgm/` tracks stream over HTTP `Range` and drive stage visuals through 8-band FFT bass beat detection.
- **Native macOS Standalone Stage App**: Lightweight Swift (`Cocoa + WKWebView + Metal`) frameless window supporting transparent Alpha, chroma key, 2× Retina scaling, and full 1:1 `1080×1920` window capture even on 1080p landscape monitors.
- **7-Source Bridge & Automated Tests**: Supports built-in CDP, Tampermonkey userscript, `dyhub`, `douyinLive Go`, `DouyinBarrageGrab`, `dycast`, and a built-in simulator with O(1) LRU dedup, gift combo delta tracking, OCR safety filters, and 476 automated tests across 31 suites.

## Quick Start

Requires **Node.js >= 22.5** (uses built-in `node:sqlite`, no native C++ build tools needed).

```bash
npm install

# Development mode (Vite on :5173 + server on :3001, built-in simulated viewers enabled)
npm run dev

# Production build & start (single port :3001)
npm run build
npm start
```

Open in your browser:
- Split Studio (stage + console): `http://127.0.0.1:3001/studio`
- Clean Vertical Stage (for OBS / streaming software): `http://127.0.0.1:3001/stage?layout=vertical&obs=1&bg=dark&audio=1&hd=2`
- Standalone Host Console: `http://127.0.0.1:3001/console`

To customize the port, database path, BGM folder, or Chrome binary path, copy `.env.example` to `.env`.

### macOS Standalone Stage Window (Optional)

If you capture via window capture instead of a browser source, you can build the frameless native macOS app:

```bash
npm run desktop:build
npm run desktop:open
```

## Connecting to Douyin Live & Streaming

1. **Live Chat Capture**: Open `/console` → `抖音接入` and enter your Douyin web room ID (the number after `live.douyin.com/`). The built-in **zero-video Chrome CDP collector** blocks video streams to save bandwidth and decodes WebSocket frames locally. For first-time setup, open the visible login window to scan the QR code, then switch back to silent background mode.
   Also supports Tampermonkey (`bridge/userscript/douyin-livestock-bridge.user.js`), `dyhub`, `douyinLive Go`, `DouyinBarrageGrab`, and `dycast`.
2. **Video Output**:
   - **OBS / Browser Source**: Add a Browser Source pointing to `/stage?...&obs=1` at `1080×1920`. Use `bg=transparent` to overlay on top of a webcam.
   - **Window Capture**: Launch `desktop/能量大乱斗舞台.app` and capture its window (on non-Retina 1080p monitors, press `⌘ + 4` for 1:1 `1080×1920`).
3. **Before Going Live**: Click "正式开播清场" in the console header to clear simulated viewers.

## Custom BGM

Drop `.mp3` / `.wav` / `.ogg` / `.m4a` files into `bgm/` and the server picks them up automatically (`bgm/bull/` for surges, `bgm/bear/` for drops). Demo tracks are included for testing; replace them with your own royalty-free tracks before streaming.

## Project Layout

```text
├── shared/    # Shared types, chat command parser, tracks, safety filters
├── server/    # Game server, K-line engine, built-in Chrome CDP collector, SQLite storage
├── bridge/    # External Douyin bridge adapters & Tampermonkey userscript
├── client/    # React 9:16 stage & host director console
├── desktop/   # Optional macOS standalone stage app (Swift)
├── bgm/       # Background music tracks
└── scripts/   # Build/cleanup scripts
```

Useful scripts: `npm test`, `npm run typecheck`, `npm run clean`.

## License

[MIT](./LICENSE)
