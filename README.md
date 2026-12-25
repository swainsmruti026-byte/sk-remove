# SK Remove

Premium AI-powered logo and watermark removal for **images** and **videos**.

SK Remove finds a logo or watermark, lets you refine the area with a brush, box or eraser, removes it with real AI inpainting, and rebuilds the background. For videos, it tracks the logo across frames, inpaints every frame and rebuilds an MP4 with the original audio.

Use it only on content you own or have permission to edit.

---

## Quick start

Requirements:

- Node.js 20 or newer
- `ffmpeg` and `ffprobe` in your `PATH` (needed for video)

```bash
npm install
cp .env.example .env
# open .env and set ORRERIE_API_KEY=your_key_here
npm start            # or: npm run dev  (restarts on file changes)
```

Open <http://localhost:3000>.

### Without an API key

The app runs without a key, and video removal works for real:

- **Videos: the free removal works with no key at all.** It is one ffmpeg `delogo` pass over the whole clip, with the box grown a little past your selection. No credits, no account, no limit beyond the upload limits. It keeps the resolution, the frame rate and the original audio. It fills the box from its edges, so the covered area goes soft: on a plain or smooth background the result is close to invisible, on a busy moving background you can see a smear where the logo was. That is the trade, and the studio says so before you start.
- Images need a key for AI removal. Uploads, the mask editor (brush / box / eraser), the before/after slider, history and downloads all work without one.
- Auto detect and AI removal show a clear message: *"Real AI processing is not connected yet. Add ORRERIE_API_KEY to your .env file and restart the server."*
- No fake results are ever produced.

### Getting a key

The engine sits behind a small seam (`server/inpaint.js`), so the provider can be
swapped without touching the routes, the video pipeline or the frontend.

**Orrerie (default, free, no card)** — <https://orrerie.ai/>:

1. Sign up. The free plan needs no card: 3,000 credits a month, 1,000 of them for
   AI tools (about 200 removal calls, since `image.inpaint` is 5 credits).
2. Create an API key with the `tools.execute` scope.
3. Put it in `.env` and restart:

   ```env
   ORRERIE_API_KEY=orr_live_your_key_here
   ```

`image.inpaint` runs LaMa (`big-lama`, ONNX) on Orrerie's own servers. It takes the
image and the mask as base64 in one JSON call, the mask is the same size as the
image with white = erase, and the cleaned image comes back at the original
resolution. Auto detect uses `image.remove_text` (PaddleOCR boxes + LaMa) on the
same key.

**Clipdrop (optional, legacy)** — Clipdrop is part of Jasper now and no longer
hands out self-serve API keys. The Clipdrop path is kept so it can come back if a
key ever exists; set `CLIPDROP_API_KEY` and it takes priority over Orrerie.

The status chip at the top turns green ("AI connected") once either key loads.

The key is read only by the server (`server/config.js`). It is never sent to the browser.

---

## How the AI removal works

| Step | Image | Video |
| --- | --- | --- |
| Automatic detection | Orrerie **`image.remove_text`** (or Clipdrop Remove Text). The server compares the result with the original, turns changed pixels into a mask, and shows it in the editor. | Same, on the reference frame. |
| Removal | Orrerie **`image.inpaint`** (LaMa) with the mask you drew or the detected mask. On Clipdrop the `Fast` / `HD Quality` switch maps to its `quality` mode; Orrerie always runs at full quality. | Same, once per frame. |
| Output | Lossless PNG (original resolution) + JPG copy. | MP4 (H.264, CRF 16, original resolution, frame rate and audio). |

Mask rules (enforced by the server and the editor):

- PNG with the **same size** as the image / reference frame.
- Pure black and white only. White (255) = remove, black (0) = keep. The editor thresholds the mask on export so no grey pixels are sent.
- An empty or wrong-size mask is rejected with a clear message.

If automatic detection finds nothing useful (changed area < 0.02 %), SK Remove says so and you simply brush or box over the logo. The manual mask always works.

### Two ways to remove a logo from a video

| | Free (`delogo`) | AI (per frame) |
| --- | --- | --- |
| Key needed | No | Yes |
| Cost | 0 credits, unlimited | 5 credits per frame on Orrerie |
| How | one ffmpeg `delogo` pass over the whole clip | every frame is inpainted and the video is rebuilt |
| Keeps | resolution, frame rate, audio | resolution, frame rate, audio |
| Looks | the box is filled from its edges: invisible on smooth backgrounds, a visible soft smear on busy moving ones | the area is rebuilt from surrounding content, so edges and texture survive |
| Length | up to the upload limit (120 s) | 30 s / 900 frames by default |

The box is grown 8 px past your selection on the free path (`grow`), because a box
that ends exactly at the logo leaves a rim of the old logo behind. The studio lets
you pick either engine; nothing is switched silently, and the AI option is disabled
when no key is set.

### Video pipeline

1. **Upload** – MP4/MOV is checked with `ffprobe` (duration, frame count, resolution, audio). A reference frame is extracted for the mask editor.
2. **Track** – the masked area crop of the reference frame is the template. Each frame is searched near the previous position with normalized cross-correlation at low resolution, then the offset is applied at full resolution. The mask moves with the logo.
3. **Inpaint** – every frame is sent to the inpainting provider one by one (retries on rate limit / server errors). Progress, ETA and Cancel are available while it runs.
4. **Encode** – `ffmpeg` rebuilds the video and keeps the original audio (copied when MP4 supports it, otherwise AAC 256 kbps).

**Honest limits and speed**

- Each frame is a separate AI call: **5 credits** on Orrerie, **1** on Clipdrop. A 10 s clip at 30 fps = 300 frames = 1,500 Orrerie credits, which is more than the whole free monthly allowance. Video is realistically a paid-plan feature; the studio shows the estimate before you start.
- Each call takes roughly 1–3.5 s, so a short clip takes minutes. A long clip (for example 30 s at 30 fps = 900 frames) can take 20–45 minutes. You can cancel at any time; the original is untouched.
- Limits: **30 seconds** and **900 frames** by default (both adjustable in `.env`).
- Tracking works best for opaque logos on a changing background. For a static watermark the mask simply stays in place. Complex transparent watermarks may need a second pass.

---

## Limits

| | Images | Videos |
| --- | --- | --- |
| Formats | JPG, PNG, WEBP | MP4, MOV |
| File size | 25 MB | 150 MB |
| Length | – | 120 seconds / 3600 frames to upload. The free delogo path takes all of it; the AI path is capped at 30 seconds / 900 frames (one request per frame) |
| Resolution | 16 megapixels (e.g. 4000 × 4000) | 16 megapixels per frame |
| Output | PNG + JPG, original size | MP4 H.264 CRF 16 + original audio |
| Credits | 5 per removal on Orrerie, 1 on Clipdrop; +1 call for auto detect | 5 per frame on Orrerie, 1 on Clipdrop; +1 call for auto detect |

WEBP (and PNG with transparency) is converted to PNG on the server before AI processing.
History keeps the last 60 finished jobs; older job folders are deleted automatically.

Server environment variables (`.env`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `ORRERIE_API_KEY` | – | Orrerie API key (free plan, no card) |
| `ORRERIE_API_BASE` | `https://api.orrerie.ai/v1` | Orrerie API base URL |
| `CLIPDROP_API_KEY` | – | Optional legacy Clipdrop key; wins over Orrerie when set |
| `APP_PASSWORD` | – | Optional shared password for the whole app (page and API). Empty means no login |
| `CLIPDROP_API_BASE` | `https://clipdrop-api.co` | Clipdrop API base URL |
| `MAX_VIDEO_DURATION_SEC` | `120` | Max upload length (both engines) |
| `MAX_VIDEO_FRAMES` | `3600` | Max frames in an uploaded video |
| `MAX_AI_VIDEO_DURATION_SEC` | `30` | Length cap for the AI path only (one request per frame) |
| `MAX_AI_VIDEO_FRAMES` | `900` | Frame cap for the AI path only |
| `MAX_VIDEO_MB` | `150` | Max video file size |
| `SK_LOCAL_TEST_ENGINE` | off | Development only: `1` runs the pipeline with a local ffmpeg `delogo` test engine (not AI, clearly labelled). Ignored when a key is set. |
| `FFMPEG_PATH` / `FFPROBE_PATH` | `ffmpeg` / `ffprobe` | Binary paths |

Error messages from the provider are mapped to plain messages in the studio: rejected key, no credits (including the Orrerie free-plan cap), rate limit, bad input, service unavailable.

---

## Testing without a key (development)

Two helpers are included:

```bash
# 1. Build sample files in storage/test-assets/:
#    sample-image.png/.jpg/.webp (with a fake watermark) and sample-video.mp4
#    (4 s, 12 fps, moving logo + audio)
node scripts/dev-assets.js

# 2. Start with the local test engine (ffmpeg delogo, NOT AI):
SK_LOCAL_TEST_ENGINE=1 npm start
```

With the test engine:

- Images and videos process end to end with `delogo`. Results are marked **"Test engine · not AI"** in the result card, history and API responses.
- Auto detect stays off and explains that it needs an AI key. Draw a box or brush mask instead.
- Never enable this in production. As soon as `ORRERIE_API_KEY` or `CLIPDROP_API_KEY` is set, the real engine is used.

---

## Production build

```bash
npm run build        # syntax-checks all modules and copies public/ + server/ to dist/
npm run start:prod   # NODE_ENV=production node server/index.js (serves the project)
```

To deploy the `dist/` folder on its own:

```bash
cd dist && npm install --omit=dev && ORRERIE_API_KEY=... npm start
```

The frontend is plain HTML/CSS/ES modules with no bundler step. `storage/` (uploads, results, history) is created next to the server at runtime; set `STORAGE_DIR` to move it.

---

## Project structure

```
server/
  index.js          Express app, static files, error handling
  config.js         env + limits + engine detection
  orrerie.js        Orrerie image.inpaint / image.remove_text client, error mapping
  clipdrop.js       Clipdrop Cleanup / Remove Text client, retries, error mapping
  inpaint.js        engine seam: Orrerie, Clipdrop or the local test engine
  testEngine.js     ffmpeg delogo test engine (development only)
  imaging.js        mask diffing for auto detect, mask validation, mask shifting
  ffmpeg.js         ffprobe, frame extraction, low-res decode, final encode
  tracker.js        template-matching logo tracker
  store.js          job storage in storage/jobs/<id>/job.json
  imageRoutes.js    /api/image/*
  videoRoutes.js    /api/video/*
  videoPipeline.js  background video job: extract → track → inpaint → encode
  jobRoutes.js      /api/history, /api/jobs/*
public/
  index.html        single page UI
  css/app.css       dark navy / silver / electric blue glass theme
  js/app.js         boot, tabs, status banners, connect card
  js/image-tab.js   image flow
  js/video-tab.js   video flow + progress polling
  js/mask-editor.js canvas mask editor (brush, box, eraser, undo, export)
  js/compare.js     image slider + synchronised video comparison
  js/history.js     history cards, downloads, delete
  js/api.js, js/utils.js
scripts/
  build.js          production build
  dev-assets.js     sample test assets
```

API summary: `GET /api/status`, `POST /api/image/upload`, `POST /api/image/:id/detect`, `POST /api/image/:id/process` (multipart `mask`, `mode`), `POST /api/video/upload`, `POST /api/video/:id/detect`, `POST /api/video/:id/process` (multipart `mask`, `mode`, `track`), `GET /api/video/:id/status`, `POST /api/video/:id/cancel`, `GET /api/history`, `GET /api/jobs/:id`, `GET /api/jobs/:id/file/:name` (supports Range), `DELETE /api/jobs/:id`.

Uploads require `consent=true` ("I own this content or have permission to edit it") on both the client and the server.

---

## Privacy

- Your API key stays on the server.
- Uploads, masks and results are stored in `storage/` on your server only. Delete any item from History to remove its files.
- Selected images, masks and video frames are sent to the inpainting provider (Orrerie, or Clipdrop if you use that key) for processing when the AI engine is connected.

---

## Troubleshooting

| Message | Fix |
| --- | --- |
| AI engine is not connected yet | Set `ORRERIE_API_KEY` in `.env` and restart |
| Orrerie rejected the API key | Check the key and that it has the `tools.execute` scope, or create a new one |
| Out of credits | The free Orrerie plan allows 1,000 AI credits a month (about 200 removals). Wait for the reset, or use a smaller selection / fewer frames |
| The AI service is rate limited | Wait a moment; video jobs retry automatically |
| ffmpeg was not found | Install ffmpeg and make sure `ffmpeg` and `ffprobe` are in `PATH` |
| This video is … seconds long | Trim it to the limit (default 30 s), or raise `MAX_VIDEO_DURATION_SEC` / `MAX_VIDEO_FRAMES` |

---

## Deploying (free)

This app needs a real Node server plus `ffmpeg`/`ffprobe`, so it cannot run on a
static host such as Firebase Hosting. The repo ships a `Dockerfile` with ffmpeg
installed and a `render.yaml` Blueprint for a free Render web service.

See [DEPLOY.md](DEPLOY.md) for the steps.
