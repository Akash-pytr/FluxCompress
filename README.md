# FluxCompress

**Exact-size media, document & archive compression studio** built with **React + Vite + TypeScript + Express**.

Compress and convert images, videos, audio, documents, PDFs, and multi-GB ZIP/TAR archives to a **user-chosen target size** with a strict **minimum 100 KB quality-protection floor**, smooth 1–100% progress tracking with live ETA, and zero-data-loss archive splitting.

---

## Key Features

### Exact Target-Size Compression (`Min 100 KB` Locked)
- **Interactive logarithmic target-size slider** with **KB / MB** toggle (effortless `5 MB` / `10 MB` selection even on `4 GB` files).
- **Hard quality floor (`MIN_TARGET_KB = 100`)** enforced across the UI slider, numeric input, compression engines, and split APIs.
- **Smooth monotonic progress (1–100%)** powered by `requestAnimationFrame` + Server-Sent Events (SSE) with **live ETA** blended from real measured throughput.

### Images
- **Convert & compress** across `jpg`, `png`, `webp`, `avif`, `gif`, `tiff`, `bmp`, `ico`, and `pdf`.
- Binary-search quality convergence with smart auto-fit scaling and **PSNR (dB)** quality score reporting.
- **Visual Cropper**, rotate/flip, and background removal (`@imgly/background-removal-node`).
- Client-side `OffscreenCanvas` thumbnail & >4 MB pre-processing.

### Video & Audio
- **Video:** Multi-threaded `ffmpeg` (`libx264`) with **2-pass bitrate convergence**, **MP4 → GIF** (adaptive width/fps/colors), trim, mute, social presets, and audio extraction.
- **Audio:** Convert & compress `mp3`, `wav`, `aac`, `m4a`, `ogg`, and `flac`.

### Documents & PDF Power Suite
- **Document conversion:** Word (`docx`), Excel (`xlsx`), PowerPoint (`pptx`), PDF, TXT, CSV, MD, and HTML with parallel OOXML media compression and PDF JPEG stream optimization.
- **PDF Toolkit:** Merge, split, rotate, delete pages, password **lock & unlock** (`@cantoo/pdf-lib`).
- **OCR:** Extract text from images and multi-page scanned PDFs (`tesseract.js` + `@napi-rs/canvas` + `pdfjs-dist`).

### Archives (`ZIP`, `TAR.ZST`, `TAR.GZ`, `TAR.XZ`)
- **Streaming large-file support:** `6 GB` disk-streamed uploads and `12 GB` temp disk quota (no RAM buffering).
- **Archive Contents Inspector (`POST /api/archive/inspect`):** Breaks down file counts and bytes (`image`, `video`, `audio`, `document`, `text`, `binary`) with realistic lossless & deep size estimates.
- **Deep Smart & Lossless Compression:**
  - *Deep Smart* mode extracts safely and re-compresses inner images/documents in parallel (**2–4 workers**) and inner video/audio sequentially while preserving original extensions.
  - *Lossless* mode repacks at max compression (`zip -9`, `zstd -15`, `xz -6`, `gzip -9`) with macOS `COPYFILE_DISABLE=1` cleanliness (no `._*` junk).
  - Honest **entropy-floor warning** (`targetImpossible` + `suggestSplit`) when a target size is physically impossible for incompressible data.
- **Exact-Size Streaming Split & Merge (Zero Data Loss):** Split any large file into exact-size `.part001`, `.part002`, ... chunks (`>= 100 KB`) with **SHA-256 verification** and `README_MERGE.txt`, then reassemble parts in any order.
- **Security Guards:** ZIP64 support (`>4 GB`), zip-slip path traversal rejection, symlink skipping, password-protected ZIP detection, `16 GB` zip-bomb guard, and `512 MB` free-disk headroom check.

### AI Signal & Metadata Forensics (`AI Check`)
- Heuristic analysis of EXIF/XMP/C2PA metadata and image noise characteristics (`POST /api/forensics/analyze`). *(Inspection only — no detection-bypass or provenance-stripping.)*

### Batch Processing, Cloud Import & Developer API
- **Batch Queue & Streaming Batch ZIP Download** (`POST /api/batch-zip` using Node streams for low RAM usage).
- **Persistent Job History:** 24-hour disk-backed registry (`server/jobStore.ts`) that survives refreshes and restarts.
- **URL Import:** Google Drive, Dropbox, and direct URL downloads with SSRF protection.
- **Developer REST API:** Synchronous `POST /api/v1/convert` authenticated via `x-api-key`, webhooks, and a `120 req/min` per-IP sliding-window rate limiter.
- **Responsive UI:** Fluid CSS layout (`100dvh`/`dvw`, `clamp()`, container queries), dark/light theme, and lazy-loaded secondary panels (`React.lazy()` + `<Suspense>`).

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 18, TypeScript, Vite 6, `lucide-react`, CSS Container Queries |
| **Backend** | Node.js, Express 5, TypeScript (`tsx`), Multer (6 GB streaming), SSE |
| **Media & Docs** | `sharp`, `ffmpeg`, `jszip`, `pdf-lib` / `@cantoo/pdf-lib`, `pdfjs-dist`, `pdfkit`, `docx`, `exceljs`, `mammoth`, `pptxgenjs`, `tesseract.js` |
| **Archives** | Python 3 stdlib streaming helper (`archive_helper.py`), `zip`, `unzip`, `tar`, `gzip`, `zstd`, `xz` |
| **Deployment** | Docker & Docker Compose |

---

## Project Structure

```text
compress/
├── src/
│   ├── App.tsx                    # Main studio UI & React.lazy panel routing
│   ├── formats.ts                 # Supported formats, presets & size helpers
│   ├── components/
│   │   ├── TargetSizeSlider.tsx   # Log-scale slider (min 100 KB) & KB/MB toggle
│   │   ├── ProgressPanel.tsx      # Smooth 1–100% progress ring & live ETA
│   │   ├── ResultShowcase.tsx     # Metrics, comparator & previews
│   │   ├── BatchQueuePanel.tsx    # Multi-file queue & batch ZIP download
│   │   ├── ArchiveToolkitPanel.tsx# Exact-size Split & Merge UI
│   │   ├── PdfToolkitPanel.tsx    # Merge/split/rotate/delete/lock/unlock
│   │   ├── AiInspectorPanel.tsx   # Image metadata & AI signal forensics
│   │   ├── VisualCropper.tsx      # Interactive image cropper
│   │   ├── VideoTrimmer.tsx       # Video trim controls
│   │   └── ApiDialog.tsx          # Built-in REST API docs dialog
│   ├── styles/                    # tokens.css & responsive app.css
│   └── utils/clientPreprocess.ts  # OffscreenCanvas thumbnails & pre-pass
├── server/
│   ├── index.ts                   # Express 5 API, SSE, streaming batch ZIP
│   ├── jobStore.ts                # 24h persistent disk registry & quotas
│   ├── types.ts                   # Shared format & option types
│   ├── workers/                   # Worker pool for media processing
│   └── engines/
│       ├── archiveEngine.ts       # Deep/lossless ZIP & TAR + Split/Merge
│       ├── archive_helper.py      # Safe ZIP64/TAR inspect & extract helper
│       ├── imageEngine.ts         # sharp compression, crop, bg removal
│       ├── videoEngine.ts         # ffmpeg 2-pass, MP4->GIF, presets
│       ├── audioEngine.ts         # Audio transcoding & compression
│       ├── documentEngine.ts      # Office/PDF/text conversions
│       ├── pdfToolkit.ts          # PDF structural & password operations
│       ├── ocrEngine.ts           # Image & scanned PDF OCR
│       └── imageForensics.ts      # EXIF/XMP/C2PA & noise inspection
├── Dockerfile
└── docker-compose.yml
```

---

## Getting Started

### Prerequisites
- **Node.js** `20+`
- **FFmpeg** (for video & audio conversion)
- **Python 3** + CLI tools: `zip`, `unzip`, `tar`, `gzip`, `zstd`, `xz` (for archive workflows)

### Local Development

```bash
npm install
npm run dev
```

- **Frontend:** `http://localhost:5173`
- **Backend API:** `http://localhost:3001`

### Production Build

```bash
npx tsc --noEmit && npm run build
```

### Docker

```bash
docker compose up --build
```

---

## Key API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Server health & supported formats |
| `POST` | `/api/process` | Start image/video/audio/document/archive job |
| `GET` | `/api/jobs/:id` | Poll job status & result metadata |
| `GET` | `/api/jobs/:id/events` | SSE live progress stream |
| `POST` | `/api/jobs/:id/cancel` | Cancel a running job |
| `GET` | `/api/jobs/:id/download` | Download completed output |
| `POST` | `/api/batch-zip` | Stream multiple completed jobs as a single ZIP |
| `POST` | `/api/archive/inspect` | Inspect archive breakdown & size estimates |
| `POST` | `/api/archive/split` | Stream-split file into exact parts (`>= 100 KB`) |
| `POST` | `/api/archive/merge` | Reassemble `.partXXX` files with SHA-256 |
| `POST` | `/api/forensics/analyze` | Analyze image metadata & AI signals |
| `POST` | `/api/v1/convert` | Synchronous REST API (`x-api-key` required) |

---

## Notes & Limits
- **Minimum target size:** Strictly `100 KB` (`MIN_TARGET_KB = 100`) to prevent unusable low-quality outputs.
- **Physical compression limits:** Lossless compression cannot shrink already-compressed or encrypted data (e.g. `4 GB → 5 MB`). When a target falls below the data entropy floor, FluxCompress reports it honestly and recommends **Split Archive** for exact-size, zero-data-loss parts.
- **API Key (local dev):** Default key is `flux_dev_local_2026` (change before exposing publicly).

---

## License
MIT
