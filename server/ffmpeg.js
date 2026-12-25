import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from './config.js';
import { AppError } from './errors.js';

const execFileP = promisify(execFile);

export async function ffmpegAvailable() {
  try {
    await execFileP(config.ffmpegPath, ['-version'], { timeout: 10_000 });
    await execFileP(config.ffprobePath, ['-version'], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

function run(args, { timeoutMs = 0, onStderr, onChild } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(config.ffmpegPath, ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    if (onChild) onChild(child);
    let stderr = '';
    const timer = timeoutMs
      ? setTimeout(() => {
          child.kill('SIGKILL');
        }, timeoutMs)
      : null;
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
      if (onStderr) onStderr(stderr);
    });
    child.stdout.on('data', () => {});
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      reject(new AppError('FFMPEG', `Could not start ffmpeg: ${err.message}`, 500));
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolve({ stderr });
      else reject(new AppError('FFMPEG', `ffmpeg failed: ${stderr.split('\n').filter(Boolean).slice(-3).join(' | ')}`, 500));
    });
  });
}

export async function probe(file) {
  let stdout;
  try {
    ({ stdout } = await execFileP(
      config.ffprobePath,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
      { maxBuffer: 16 * 1024 * 1024, timeout: 60_000 },
    ));
  } catch (err) {
    throw new AppError('BAD_VIDEO', 'This file is not a valid video that ffmpeg can read.', 422);
  }
  const data = JSON.parse(stdout);
  const streams = data.streams || [];
  const video = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  if (!video) throw new AppError('BAD_VIDEO', 'The file has no video track.', 422);
  const audio = streams.find((s) => s.codec_type === 'audio');
  const format = data.format || {};

  const parseRate = (value) => {
    if (!value || typeof value !== 'string') return 0;
    const [n, d] = value.split('/').map(Number);
    if (!Number.isFinite(n) || !Number.isFinite(d) || n <= 0 || d <= 0) return 0;
    return n / d;
  };
  const avg = parseRate(video.avg_frame_rate);
  const real = parseRate(video.r_frame_rate);
  const fps = avg > 0 && avg < 240 ? avg : real;
  if (!(fps > 0)) throw new AppError('BAD_VIDEO', 'Could not read the frame rate of this video.', 422);
  const fpsRaw = avg > 0 && avg < 240 ? video.avg_frame_rate : video.r_frame_rate;

  const duration = Number(format.duration) || Number(video.duration) || 0;
  // nb_frames is sometimes wrong (for example 1 for image-loop sources), so
  // estimate from duration and frame rate. The real count comes from the
  // decoded frames during processing.
  const frameCount = Math.max(1, Math.round(duration * fps));

  // Display dimensions (swap for 90/270 degree rotation metadata).
  let width = Number(video.width);
  let height = Number(video.height);
  const rotation = Number(
    video.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0,
  );
  if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];

  return {
    duration,
    width,
    height,
    fps,
    fpsRaw,
    frameCount,
    hasAudio: Boolean(audio),
    audioCodec: audio?.codec_name || null,
    videoCodec: video.codec_name || null,
    formatName: format.format_name || '',
  };
}

/** Extract one full-resolution PNG frame at `time` seconds. */
export async function extractFrame(file, time, outPath) {
  await run(['-y', '-ss', String(time), '-i', file, '-frames:v', '1', '-an', outPath], { timeoutMs: 120_000 });
}

/** Extract a small JPEG thumbnail at `time` seconds. */
export async function extractThumb(file, time, outPath) {
  await run(
    ['-y', '-ss', String(time), '-i', file, '-frames:v', '1', '-an', '-vf', 'scale=480:-2:flags=lanczos', '-q:v', '3', outPath],
    { timeoutMs: 120_000 },
  );
}

/** Decode every frame as PNG into `dir` (f_000000.png, ...). */
export async function extractPngFrames(file, pattern) {
  await run(['-y', '-i', file, '-an', '-fps_mode', 'passthrough', '-start_number', '0', pattern], { timeoutMs: 15 * 60_000 });
}

/** Decode every frame as low-resolution grayscale rawvideo and return it as one Buffer. */
export function decodeLowResGray(file, lowW, lowH) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      config.ffmpegPath,
      [
        '-hide_banner',
        '-nostdin',
        '-loglevel',
        'error',
        '-i',
        file,
        '-an',
        '-vf',
        `scale=${lowW}:${lowH}:flags=area,format=gray`,
        '-fps_mode',
        'passthrough',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const chunks = [];
    let stderr = '';
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => {
      stderr = (stderr + c.toString()).slice(-2000);
    });
    child.on('error', (err) => reject(new AppError('FFMPEG', `Could not start ffmpeg: ${err.message}`, 500)));
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new AppError('FFMPEG', `Could not read video frames: ${stderr.trim()}`, 500));
    });
  });
}

/**
 * Remove a fixed box from a whole video in one ffmpeg pass, no AI and no key.
 * `delogo` interpolates the covered area from its border, so it is free and
 * instant but it softens whatever it covers. Resolution, frame rate and audio
 * are kept.
 */
export async function delogoVideo({ input, output, box, hasAudio, audioCodec, onChild }) {
  const { width, height } = box;
  const x = Math.max(1, Math.trunc(box.x));
  const y = Math.max(1, Math.trunc(box.y));
  const w = Math.min(Math.trunc(box.w), width - x - 1);
  const h = Math.min(Math.trunc(box.h), height - y - 1);
  if (w < 4 || h < 4) {
    throw new AppError('MASK_TOO_SMALL', 'The selected area is too small to remove. Brush or box a larger area.', 422);
  }
  const args = ['-y', '-i', input, '-vf', `delogo=x=${x}:y=${y}:w=${w}:h=${h}`, '-fps_mode', 'passthrough'];
  if (hasAudio) {
    args.push('-map', '0:v:0', '-map', '0:a:0');
    const copyable = ['aac', 'mp3', 'ac3', 'eac3', 'alac'].includes(audioCodec);
    if (copyable) args.push('-c:a', 'copy');
    else args.push('-c:a', 'aac', '-b:a', '256k');
  } else {
    args.push('-map', '0:v:0', '-an');
  }
  args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output);
  await run(args, { timeoutMs: 30 * 60_000, onChild });
}

/** Rebuild the final MP4 from processed PNG frames, keeping the original audio. */
export async function encodeVideo({ pattern, fpsRaw, originalFile, hasAudio, audioCodec, outPath }) {
  const args = ['-y', '-framerate', fpsRaw, '-start_number', '0', '-i', pattern];
  if (hasAudio) {
    args.push('-i', originalFile);
    args.push('-map', '0:v:0', '-map', '1:a:0');
    // Copy the original audio when MP4 can hold it; otherwise re-encode to AAC.
    const copyable = ['aac', 'mp3', 'ac3', 'eac3', 'alac'].includes(audioCodec);
    if (copyable) args.push('-c:a', 'copy');
    else args.push('-c:a', 'aac', '-b:a', '256k');
  } else {
    args.push('-map', '0:v:0', '-an');
  }
  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '16',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    outPath,
  );
  await run(args, { timeoutMs: 20 * 60_000 });
}
