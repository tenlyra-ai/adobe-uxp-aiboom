# aiboom AI Studio — Adobe UXP v5 Plugin (Premiere Pro & Photoshop)

Generate AI B-roll video clips, 2K images, and Suno V6 music tracks directly inside **Adobe Premiere Pro (`25.6+`)** and **Adobe Photoshop (`24.4+`)** via **aiboom MCP** (`https://aiboom.ai/mcp`) — saved straight to your chosen local project folder for timeline drag-and-drop.

## Curated Models Inside This Panel (9 Flagship Models from aiboom's 59-Model Catalog)

| Workflow | Model | Valid Duration | Web Club Reference (`aiboom.ai/prices.json`) |
|---|---|---|---|
| Video B-Roll | **Vivix W1.2** (`720p`/`1080p`/`2k`) | `5–15s` | `$0.068` / `$0.14` / `$0.20` (5s) |
| Video B-Roll | **Kling 4.5 Preview** (`480p`/`1080p`) | `3–45s` | `$0.33` / `$1.33` (5s) |
| Video B-Roll | **HappyWan** (`480p`/`720p`/`1080p`) | `2–45s` | `$0.34` / `$0.68` / `$1.35` (5s) |
| Video B-Roll | **MAGI-2** (`1080p`) | `4–30s` | `$0.59` (5s) |
| 2K Image | **Nano Banana 3** / **Nano Banana Pro** | — | `$0.085` / `$0.12` |
| 2K Image | **Seedream 5.5** / **FLUX 3.1** | — | `$0.043` / `$0.081` |
| Music | **Suno V6** (2 full MP3 tracks) | — | `$0.081` |

> **Billing note:** MCP tool calls (`source: 'mcp'`) charge your aiboom credit balance. The panel enforces a mandatory **two-step confirmation**: click **1. Get Exact Quote** to see the exact server-signed credit amount (`quote.credits`) before **2. Confirm & Generate** unlocks. Web Wholesale Club (`$9/mo`, 60–80% off retail) USD rates apply on [aiboom.ai](https://aiboom.ai/?utm_source=adobe&utm_medium=uxp).

## Separate Packaging for Premiere Pro & Photoshop (Adobe UDT Requirement)

Adobe UXP Developer Tool packages only the first `host` entry in a manifest, and public Premiere Pro UXP plugins require **Premiere Pro 25.6+**. This directory therefore ships two single-host manifests:
- **`manifest.json`** — Premiere Pro (`minVersion: "25.6.0"`, ID `ai.aiboom.uxp.premiere`)
- **`manifest.photoshop.json`** — Photoshop (`minVersion: "24.4.0"`, ID `ai.aiboom.uxp.photoshop`)

### Build Steps
1. **Premiere Pro `.ccx`:** Load `manifest.json` in UXP Developer Tool -> **Package** -> `ai.aiboom.uxp.premiere_1.0.0.ccx`.
2. **Photoshop `.ccx`:** Copy `index.html`, `main.js`, `mcpClient.js`, and `manifest.photoshop.json` (renamed to `manifest.json`) into a staging folder -> **Package** in UDT -> `ai.aiboom.uxp.photoshop_1.0.0.ccx`.

## Security Highlights

- **Zero remote scripts**: 100% self-contained HTML/CSS/JS complying with Adobe UXP CSP.
- **Explicit quote confirmation**: `Generate` stays disabled until the user confirms an unexpired server `quoteToken` matching exact form parameters.
- **Streaming byte cap + timeout + `ArrayBuffer` writes**: `downloadMediaBuffer()` streams chunks with an `AbortController` timeout, cancels immediately if the byte limit is exceeded, and writes an exact `ArrayBuffer` (`File.write` binary API) with `overwrite: false`.
- **Tightened network allowlist + zero lost paid assets**: `manifest*.json` allows only `aiboom.ai`, `getaireels.com`, and `media.getaireels.com` (zero wildcard cloud buckets). If aiboom returns a presigned R2 S3 URL or upstream CDN host outside those 3 domains (and no exact R2 account origin was added during `.ccx` packaging), the panel never loses the paid file — it immediately surfaces a 1-click **Open in Browser** download button (`uxp.shell.openExternal`) alongside the `jobId`.
- **Premiere Pro 25.6+ & Photoshop 24.4+ Runtime Compatibility**: Decodes stored token bytes in pure JS (no `TextDecoder` dependency) and updates DOM lists with `insertBefore` (no `Element.prepend` requirement).
- **Private `#token` storage**: Non-enumerable private class field + UXP `secureStorage` (with honest session-only notice if unavailable).

## Tests

```bash
npm test
```

## Support
- Website: [https://aiboom.ai](https://aiboom.ai/?utm_source=adobe&utm_medium=uxp)
- Support: `support@aiboom.ai`
