# SK Remove

Premium AI-powered logo and watermark removal for **images** and **videos**.

SK Remove finds a logo or watermark, lets you refine the area with a brush, box or eraser, removes it with real AI inpainting (Clipdrop Cleanup), and rebuilds the background. For videos, it tracks the logo across frames, inpaints every frame and rebuilds an MP4 with the original audio.

Use it only on content you own or have permission to edit.

---

## Quick start

Requirements:

- Node.js 20 or newer
- `ffmpeg` and `ffprobe` in your `PATH` (needed for video)

```bash
npm install
cp .env.example .env
# open .env and set CLIPDROP_API_KEY=your_key_here
npm start            # or: npm run dev  (restarts on file changes)
```

Open <http://localhost:3000>.

### Without an API key

The app runs and is fully testable without a key:

- Uploads, the mask editor (brush / box / eraser), the before/after slider, history and downloads all work.
- Auto detect and removal show a clear message: *"Real AI processing is not connected yet. Add CLIPDROP_API_KEY to your .env file and restart the server."*
- No fake results are ever produced.

### Getting a key

1. Create a Clipdrop (Jasper) API key at <https://clipdrop.co/apis>.
2. Put it in `.env`:

   ```env
   CLIPDROP_API_KEY=your_key_here
   ```

3. Restart the server. The status chip at the top turns green ("AI connected").

The key is read only by the server (`server/config.js`). It is never sent to the browser.

---

## How the AI removal works

| Step | Image | Video |
| --- | --- | --- |
| Automatic detection | Clipdrop **Remove Text** (`POST /remove-text/v1`). The server compares the result with the original, turns changed pixels into a mask, and shows it in the editor. | Same, on the reference frame. |
| Removal | Clipdrop **Cleanup** (`POST /cleanup/v1`) with the mask you drew or the detected mask. `Fast` or `HD Quality` (`quality`) mode. | Same, once per frame. |
| Output | Lossless PNG (original resolution) + JPG copy. | MP4 (H.264, CRF 16, original resolution, frame rate and audio). |

Mask rules (enforced by the server and the editor):

- PNG with the **same size** as the image / reference frame.
- Pure black and white only. White (255) = remove, black (0) = keep. The editor thresholds the mask on export so no grey pixels are sent.
- An empty or wrong-size mask is rejected with a clear message.

If automatic detection finds nothing useful (changed area < 0.02 %), SK Remove says so and you simply brush or box over the logo. The manual mask always works.

### Video pipeline

1. **Upload** – MP4/MOV is checked with `ffprobe` (duration, frame count, resolution, audio). A reference frame is extracted for the mask editor.
2. **Track** – the masked area crop of the reference frame is the template. Each frame is searched near the previous position with normalized cross-correlation at low resolution, then the offset is applied at full resolution. The mask moves with the logo.
3. **Inpaint** – every frame is sent to Clipdrop Cleanup one by one (retries on rate limit / server errors). Progress, ETA and Cancel are available while it runs.
4. **Encode** – `ffmpeg` rebuilds the video and keeps the original audio (copied when MP4 supports it, otherwise AAC 256 kbps).

**Honest limits and speed**

- Each frame is a separate AI call and uses **1 credit**. A 10 s clip at 30 fps = 300 frames = 300 credits.
- Each call takes roughly 1–3.5 s, so a short clip takes minutes. A long clip (for example 30 s at 30 fps = 900 frames) can take 20–45 minutes. You can cancel at any time; the original is untouched.
- Limits: **30 seconds** and **900 frames** by default (both adjustable in `.env`).
- Tracking works best for opaque logos on a changing background. For a static watermark the mask simply stays in place. Complex transparent watermarks may need a second pass.

---

## Limits

| | Images | Videos |
| --- | --- | --- |
| Formats | JPG, PNG, WEBP | MP4, MOV |
| File size | 25 MB | 150 MB |
| Length | – | 30 seconds, 900 frames |
| Resolution | 16 megapixels (e.g. 4000 × 4000) | 16 megapixels per frame |
| Output | PNG + JPG, original size | MP4 H.264 CRF 16 + original audio |
| Credits (Clipdrop) | 1 per removal, +1 for auto detect | 1 per frame, +1 for auto detect |

WEBP (and PNG with transparency) is converted to PNG on the server before AI processing.
History keeps the last 60 finished jobs; older job folders are deleted automatically.

Server environment variables (`.env`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `CLIPDROP_API_KEY` | – | Clipdrop (Jasper) API key |
| `APP_PASSWORD` | – | Optional shared password for the whole app (page and API). Empty means no login |
| `CLIPDROP_API_BASE` | `https://clipdrop-api.co` | API base URL |
| `MAX_VIDEO_DURATION_SEC` | `30` | Max video length |
| `MAX_VIDEO_FRAMES` | `900` | Max decoded frames per video |
| `MAX_VIDEO_MB` | `150` | Max video file size |
| `SK_LOCAL_TEST_ENGINE` | off | Development only: `1` runs the pipeline with a local ffmpeg `delogo` test engine (not AI, clearly labelled). Ignored when a key is set. |
| `FFMPEG_PATH` / `FFPROBE_PATH` | `ffmpeg` / `ffprobe` | Binary paths |

Error messages from Clipdrop are mapped to plain messages in the studio: rejected key, no credits, rate limit, bad input, service unavailable.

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
- Auto detect stays off and explains that it needs the Clipdrop key. Draw a box or brush mask instead.
- Never enable this in production. As soon as `CLIPDROP_API_KEY` is set, the real Clipdrop engine is used.

---

## Production build

```bash
npm run build        # syntax-checks all modules and copies public/ + server/ to dist/
npm run start:prod   # NODE_ENV=production node server/index.js (serves the project)
```

To deploy the `dist/` folder on its own:

```bash
cd dist && npm install --omit=dev && CLIPDROP_API_KEY=... npm start
```

The frontend is plain HTML/CSS/ES modules with no bundler step. `storage/` (uploads, results, history) is created next to the server at runtime; set `STORAGE_DIR` to move it.

---

## Project structure

```
server/
  index.js          Express app, static files, error handling
  config.js         env + limits + engine detection
  clipdrop.js       Clipdrop Cleanup / Remove Text client, retries, error mapping
  inpaint.js        engine switch (Clipdrop or local test engine)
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

- Your Clipdrop key stays on the server.
- Uploads, masks and results are stored in `storage/` on your server only. Delete any item from History to remove its files.
- Selected images, masks and video frames are sent to the Clipdrop API for processing when the AI engine is connected.

---

## Troubleshooting

| Message | Fix |
| --- | --- |
| AI engine is not connected yet | Set `CLIPDROP_API_KEY` in `.env` and restart |
| Clipdrop rejected the API key | Check the key, or create a new one |
| Your Clipdrop account is out of credits | Add credits in the Clipdrop dashboard or use a smaller selection / fewer frames |
| The AI service is rate limited | Wait a moment; video jobs retry automatically |
| ffmpeg was not found | Install ffmpeg and make sure `ffmpeg` and `ffprobe` are in `PATH` |
| This video is … seconds long | Trim it to the limit (default 30 s), or raise `MAX_VIDEO_DURATION_SEC` / `MAX_VIDEO_FRAMES` |

---

## Deploying (free)

This app needs a real Node server plus `ffmpeg`/`ffprobe`, so it cannot run on a
static host such as Firebase Hosting. The repo ships a `Dockerfile` with ffmpeg
installed and a `render.yaml` Blueprint for a free Render web service.

See [DEPLOY.md](DEPLOY.md) for the steps.
