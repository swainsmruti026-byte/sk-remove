import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

const jobsRoot = path.join(config.storageDir, 'jobs');
const tmpRoot = path.join(config.storageDir, 'tmp');
const index = new Map();

export const newId = () => crypto.randomBytes(9).toString('hex');
export const jobDir = (id) => path.join(jobsRoot, id);
export const tmpDir = () => tmpRoot;

export async function initStore() {
  await fs.mkdir(jobsRoot, { recursive: true });
  await fs.mkdir(tmpRoot, { recursive: true });

  // Clean leftover temp uploads from a previous run.
  for (const name of await fs.readdir(tmpRoot).catch(() => [])) {
    await fs.rm(path.join(tmpRoot, name), { recursive: true, force: true }).catch(() => {});
  }

  for (const entry of await fs.readdir(jobsRoot, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    try {
      const job = JSON.parse(await fs.readFile(path.join(jobsRoot, entry.name, 'job.json'), 'utf8'));
      if (!job?.id) continue;
      // A job that was processing when the server stopped can never finish.
      if (job.status === 'processing') {
        job.status = 'error';
        job.progress = null;
        job.error = {
          code: 'INTERRUPTED',
          message: 'The server restarted while this job was processing. Start the job again.',
        };
        job.updatedAt = new Date().toISOString();
        await saveJob(job);
      }
      index.set(job.id, job);
    } catch {
      // Ignore broken folders.
    }
  }
}

export async function saveJob(job) {
  const dir = jobDir(job.id);
  const tmp = path.join(dir, `job.json.${process.pid}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(job, null, 2));
  await fs.rename(tmp, path.join(dir, 'job.json'));
}

export async function createJob(type, meta) {
  const now = new Date().toISOString();
  const job = {
    id: newId(),
    type,
    status: 'uploaded',
    error: null,
    createdAt: now,
    updatedAt: now,
    name: 'file',
    engine: null,
    detection: null,
    result: null,
    progress: null,
    ...meta,
  };
  await fs.mkdir(jobDir(job.id), { recursive: true });
  index.set(job.id, job);
  await saveJob(job);
  await pruneOld();
  return job;
}

export function getJob(id) {
  if (!/^[a-f0-9]{6,40}$/.test(String(id))) return null;
  return index.get(id) || null;
}

export async function updateJob(id, patch, { save = true } = {}) {
  const job = index.get(id);
  if (!job) return null;
  Object.assign(job, patch, { updatedAt: new Date().toISOString() });
  if (save) await saveJob(job);
  return job;
}

export async function deleteJob(id) {
  const job = getJob(id);
  if (!job) return false;
  index.delete(id);
  await fs.rm(jobDir(id), { recursive: true, force: true });
  return true;
}

export function listJobs() {
  return [...index.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export function jobFiles(id, name) {
  const job = getJob(id);
  if (!job) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) return null;
  return path.join(jobDir(id), name);
}

async function pruneOld() {
  const finished = listJobs().filter((j) => j.status !== 'processing' && j.status !== 'uploaded');
  const excess = finished.slice(config.historyLimit);
  for (const job of excess) {
    index.delete(job.id);
    await fs.rm(jobDir(job.id), { recursive: true, force: true }).catch(() => {});
  }
}

/** Shape a job for API responses, with URLs the browser can use. */
export function presentJob(job, extra = {}) {
  const base = `/api/jobs/${job.id}/file/`;
  const has = (name) => Boolean(job.files?.[name]);
  const files = {};
  for (const [key, name] of Object.entries(job.files || {})) {
    if (has(key) && name) files[key] = base + name;
  }
  return {
    id: job.id,
    type: job.type,
    name: job.name,
    status: job.status,
    engine: job.engine,
    error: job.error || null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    image: job.image || null,
    video: job.video || null,
    detection: job.detection || null,
    result: job.result || null,
    progress: job.progress || null,
    files,
    ...extra,
  };
}
