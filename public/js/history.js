import { api } from './api.js';
import { $, fmtBytes, fmtDate, engineLabel, isTestEngine, toast, triggerDownload } from './utils.js';

const state = { jobs: [], onDeleted: null, hooks: null, loaded: false };

const baseName = (name, ext) => `${String(name || 'file').replace(/\.[^.]+$/, '') || 'file'}-skremove.${ext}`;

export function initHistory(hooks = {}) {
  state.hooks = hooks;
  state.onDeleted = hooks.onDeleted || null;
  const list = $('#historyList');
  if (!list) return;
  list.addEventListener('click', (e) => {
    const del = e.target.closest('[data-action="delete"]');
    if (del) {
      e.preventDefault();
      deleteJob(del.dataset.id, del);
      return;
    }
    const dl = e.target.closest('a[data-download]');
    if (dl) {
      // Let the anchor work, but make sure the download attribute has the right name.
      if (!dl.getAttribute('download')) dl.setAttribute('download', 'skremove-result');
    }
  });
}

export async function refreshHistory() {
  try {
    const data = await api('/api/history');
    state.jobs = data.jobs || [];
    state.loaded = true;
    render();
    if (state.hooks?.onChange) state.hooks.onChange(state.jobs);
  } catch (err) {
    if (!state.loaded) {
      state.loaded = true;
      render();
    }
    // A quiet failure is fine here; the studio still works.
  }
}

export function getHistoryJobs() {
  return state.jobs;
}

function statusInfo(job) {
  if (job.status === 'done') {
    const parts = ['Ready'];
    if (job.result?.mode) parts.push(job.result.mode === 'quality' ? 'HD Quality' : 'Fast');
    if (job.result?.tracked) parts.push('tracked');
    if (job.result?.bytes) parts.push(fmtBytes(job.result.bytes));
    return { text: parts.join(' · '), cls: 'done' };
  }
  if (job.status === 'error') return { text: job.error?.message || 'Processing failed', cls: 'error' };
  if (job.status === 'cancelled') return { text: 'Cancelled', cls: 'cancelled' };
  if (job.status === 'processing') return { text: 'Processing…', cls: 'processing' };
  return { text: 'Uploaded · not processed', cls: 'uploaded' };
}

function metaInfo(job) {
  const bits = [fmtDate(job.createdAt)];
  if (job.type === 'image' && job.image) {
    bits.push(`${job.image.width} × ${job.image.height}`);
    if (job.image.size) bits.push(fmtBytes(job.image.size));
  } else if (job.type === 'video' && job.video) {
    bits.push(`${job.video.width} × ${job.video.height}`);
    bits.push(`${Number(job.video.duration).toFixed(Number(job.video.duration) < 10 ? 1 : 0)}s`);
    bits.push(`${job.video.frameCount} frames`);
  }
  return bits.join(' · ');
}

function render() {
  const list = $('#historyList');
  const empty = $('#historyEmpty');
  const count = $('#historyCount');
  if (!list) return;
  list.textContent = '';
  if (count) count.textContent = String(state.jobs.length);
  if (empty) empty.hidden = state.jobs.length > 0;

  for (const job of state.jobs) {
    const card = document.createElement('article');
    card.className = 'card h-card';
    card.dataset.id = job.id;

    const thumb = document.createElement('div');
    thumb.className = 'h-thumb';
    if (job.files?.thumb) {
      const img = document.createElement('img');
      img.src = job.files.thumb;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      thumb.appendChild(img);
    } else {
      const ph = document.createElement('div');
      ph.className = 'no-preview';
      ph.textContent = job.type === 'video' ? 'Video' : 'Image';
      thumb.appendChild(ph);
    }
    const typePill = document.createElement('span');
    typePill.className = 'h-type';
    typePill.textContent = job.type === 'video' ? 'VIDEO' : 'IMAGE';
    thumb.appendChild(typePill);
    if (job.engine) {
      const eng = document.createElement('span');
      eng.className = `h-engine${isTestEngine(job.engine) ? ' test' : ''}`;
      eng.textContent = engineLabel(job.engine);
      thumb.appendChild(eng);
    }
    card.appendChild(thumb);

    const body = document.createElement('div');
    body.className = 'h-body';
    const name = document.createElement('div');
    name.className = 'h-name';
    name.textContent = job.name || 'file';
    name.title = job.name || 'file';
    const meta = document.createElement('div');
    meta.className = 'h-meta';
    meta.textContent = metaInfo(job);
    const st = statusInfo(job);
    const status = document.createElement('div');
    status.className = `h-status ${st.cls}`;
    status.textContent = st.text;
    status.title = st.text;
    if (st.cls === 'error') {
      status.style.whiteSpace = 'normal';
      status.style.lineHeight = '1.4';
    }
    body.append(name, meta, status);
    card.appendChild(body);

    const actions = document.createElement('div');
    actions.className = 'h-actions';
    if (job.status === 'done' && job.files?.result) {
      const dl = document.createElement('a');
      dl.className = 'btn btn-primary btn-sm';
      dl.href = job.files.result;
      const ext = job.type === 'video' ? 'mp4' : 'png';
      dl.setAttribute('download', baseName(job.name, ext));
      dl.dataset.download = '1';
      dl.textContent = job.type === 'video' ? 'Download MP4' : 'Download PNG';
      dl.addEventListener('click', (e) => {
        e.preventDefault();
        triggerDownload(dl.href, baseName(job.name, ext));
      });
      actions.appendChild(dl);

      const open = document.createElement('a');
      open.className = 'btn btn-ghost btn-sm';
      open.href = job.files.result;
      open.target = '_blank';
      open.rel = 'noopener';
      open.textContent = 'Open';
      actions.appendChild(open);
    }
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn btn-ghost btn-sm btn-danger';
    del.dataset.action = 'delete';
    del.dataset.id = job.id;
    del.textContent = job.status === 'processing' ? 'Cancel' : 'Delete';
    actions.appendChild(del);
    card.appendChild(actions);

    list.appendChild(card);
  }
}

async function deleteJob(id, btn) {
  const job = state.jobs.find((j) => j.id === id);
  if (!job) return;
  const ok = window.confirm(`Delete "${job.name}" from history? This removes its files from the server.`);
  if (!ok) return;
  btn.disabled = true;
  try {
    await api(`/api/jobs/${id}`, { method: 'DELETE' });
    toast('Removed from history.', 'success', 2800);
    if (state.onDeleted) state.onDeleted(id);
  } catch (err) {
    toast(err.message, 'error', 6000);
  }
  await refreshHistory();
}
