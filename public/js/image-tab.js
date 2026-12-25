import { api, fetchBlob } from './api.js';
import {
  $,
  $$,
  fmtBytes,
  engineLabel,
  isTestEngine,
  setHint,
  setBusy,
  toast,
  triggerDownload,
  setResultNote,
} from './utils.js';
import { MaskEditor } from './mask-editor.js';
import { bindImageCompare } from './compare.js';
import { refreshHistory } from './history.js';

const ACCEPTED_EXT = /\.(jpe?g|png|webp)$/i;
const TIP = 'Tip: you can also just brush or box over the logo.';

export function initImageTab({ getStatus }) {
  const el = {
    dropCard: $('#imgDropCard'),
    drop: $('#imgDrop'),
    input: $('#imgInput'),
    consent: $('#imgConsent'),
    consentLabel: $('#imgConsent')?.closest('.consent'),
    dropTitle: $('#imgDrop h3'),
    fileName: $('#imgFileName'),
    fileMeta: $('#imgFileMeta'),
    replace: $('#imgReplace'),
    workspace: $('#imgWorkspace'),
    canvasDisplay: $('#imgCanvasDisplay'),
    canvasOverlay: $('#imgCanvasOverlay'),
    tools: [$('#imgToolBrush'), $('#imgToolBox'), $('#imgToolEraser')],
    brush: $('#imgBrushSize'),
    brushLabel: $('#imgBrushLabel'),
    undo: $('#imgUndo'),
    clear: $('#imgClear'),
    maskMeter: $('#imgMaskMeter'),
    maskInfo: $('#imgMaskInfo'),
    detect: $('#imgDetect'),
    detectStatus: $('#imgDetectStatus'),
    mode: $('#imgMode'),
    modeHint: $('#imgModeHint'),
    process: $('#imgProcess'),
    processHint: $('#imgProcessHint'),
    progress: $('#imgProgress'),
    progressText: $('#imgProgressText'),
    progressTime: $('#imgProgressTime'),
    result: $('#imgResult'),
    resultBadge: $('#imgResultBadge'),
    compare: $('#imgCompare'),
    range: $('#imgCompareRange'),
    before: $('#imgBefore'),
    after: $('#imgAfter'),
    dlPng: $('#imgDownloadPng'),
    dlJpg: $('#imgDownloadJpg'),
    editAgain: $('#imgEditAgain'),
    startOver: $('#imgStartOver'),
  };

  let job = null;
  let mode = 'fast';
  let busy = false;
  let coverage = 0;
  let timer = null;
  let startedAt = 0;

  const editor = new MaskEditor({ display: el.canvasDisplay, overlay: el.canvasOverlay, onChange: onMaskChange });
  bindImageCompare(el.compare, el.range);

  function baseName() {
    return `${String(job?.name || 'image').replace(/\.[^.]+$/, '') || 'image'}-skremove`;
  }

  function onMaskChange({ coverage: cov }) {
    coverage = cov;
    const has = coverage > 0.0001;
    el.maskInfo.textContent = has ? `${(coverage * 100).toFixed(coverage < 0.01 ? 2 : 1)}% of image` : 'No area selected';
    el.maskMeter.classList.toggle('is-empty', !has);
    updateProcessState();
  }

  function updateProcessState() {
    const has = coverage > 0.0001;
    el.process.disabled = busy || !has;
    if (busy) return;
    if (!has) {
      setHint(el.processHint, 'Brush or box over the logo to start.');
    } else if (!getStatus().engine) {
      setHint(el.processHint, 'AI engine is not connected yet. Add ORRERIE_API_KEY to process.', 'warn');
    } else {
      setHint(el.processHint, `Ready. The AI will rebuild ${(coverage * 100).toFixed(coverage < 0.01 ? 2 : 1)}% of the image.`, 'ok');
    }
  }

  function selectTool(tool) {
    editor.setTool(tool);
    for (const btn of el.tools) {
      const active = btn.dataset.tool === tool;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function setMode(next) {
    mode = next === 'quality' ? 'quality' : 'fast';
    for (const btn of $$('.seg', el.mode)) {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    setHint(
      el.modeHint,
      getStatus().engine === 'orrerie'
        ? 'Orrerie runs LaMa at full quality, so Fast and HD Quality give the same result. The switch only changes the call on Clipdrop.'
        : mode === 'quality'
          ? 'HD Quality asks Clipdrop for the slower "quality" mode: cleaner edges, longer wait.'
          : 'Fast is quicker. HD Quality takes longer and gives cleaner edges.',
    );
  }

  function startTimer() {
    startedAt = Date.now();
    el.progressTime.textContent = '0s';
    clearInterval(timer);
    timer = setInterval(() => {
      el.progressTime.textContent = `${Math.floor((Date.now() - startedAt) / 1000)}s`;
    }, 500);
  }

  function stopTimer() {
    clearInterval(timer);
    timer = null;
  }

  function resetDetectionUi() {
    setHint(el.detectStatus, TIP);
  }

  function requireConsent() {
    if (el.consent.checked) {
      el.consentLabel.classList.remove('is-invalid');
      return true;
    }
    el.consentLabel.classList.add('is-invalid');
    toast('Confirm that you own this image or have permission to edit it.', 'warn');
    el.consent.focus({ preventScroll: true });
    setTimeout(() => el.consentLabel.classList.remove('is-invalid'), 1600);
    return false;
  }

  async function handleFile(file) {
    if (!file || busy) return;
    const lim = getStatus().limits;
    if (!ACCEPTED_EXT.test(file.name) && !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      toast('Unsupported image format. Use JPG, PNG or WEBP.', 'error');
      return;
    }
    if (file.size > lim.imageMaxMB * 1024 * 1024) {
      toast(`Image is too large (${fmtBytes(file.size)}). The limit is ${lim.imageMaxMB} MB.`, 'error', 6000);
      return;
    }
    if (!requireConsent()) return;

    busy = true;
    el.drop.classList.add('is-busy');
    el.dropTitle.textContent = 'Uploading…';
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      form.append('consent', 'true');
      const data = await api('/api/image/upload', { method: 'POST', form });
      job = data.job;
      await showWorkspace();
      refreshHistory();
    } catch (err) {
      toast(err.message || 'Upload failed.', 'error', 6500);
    } finally {
      busy = false;
      el.drop.classList.remove('is-busy');
      el.dropTitle.textContent = 'Drop your image here';
      updateProcessState();
    }
  }

  async function showWorkspace() {
    el.dropCard.hidden = true;
    el.result.hidden = true;
    el.workspace.hidden = false;
    el.fileName.textContent = job.name;
    el.fileName.title = job.name;
    el.fileMeta.textContent = `${job.image.width} × ${job.image.height} · ${job.image.format.toUpperCase()} · ${fmtBytes(job.image.size)}`;
    coverage = 0;
    resetDetectionUi();
    setResultNote(el.result, '');
    try {
      await editor.load(job.files.source || job.files.original);
    } catch (err) {
      toast(err.message, 'error');
    }
    updateProcessState();
    requestAnimationFrame(() => el.workspace.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  }

  async function runDetect() {
    if (!job || busy) return;
    busy = true;
    setBusy(el.detect, true, 'Detecting…');
    setHint(el.detectStatus, 'Looking for text and watermarks with the AI…');
    updateProcessState();
    try {
      const data = await api(`/api/image/${job.id}/detect`, { method: 'POST' });
      job = data.job;
      const det = data.detection;
      if (det.useful && job.files.detectMask) {
        const blob = await fetchBlob(job.files.detectMask);
        await editor.addMaskBlob(blob);
        setHint(el.detectStatus, `${det.message} Check the glow, refine it if needed, then remove.`, 'ok');
      } else {
        setHint(el.detectStatus, det.message, 'warn');
      }
    } catch (err) {
      setHint(el.detectStatus, err.message, 'error');
      toast(err.message, err.code === 'NO_API_KEY' || err.code === 'NO_CREDITS' ? 'warn' : 'error', 7000);
    } finally {
      busy = false;
      setBusy(el.detect, false);
      updateProcessState();
    }
  }

  async function runProcess() {
    if (!job || busy) return;
    if (coverage <= 0.0001) {
      setHint(el.processHint, 'Brush or box over the logo first.', 'warn');
      return;
    }
    busy = true;
    el.process.disabled = true;
    el.progress.hidden = false;
    el.progressText.textContent = 'Sending image to the AI…';
    startTimer();
    requestAnimationFrame(() => el.progress.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    try {
      const maskBlob = await editor.toMaskBlob();
      const form = new FormData();
      form.append('mask', maskBlob, 'mask.png');
      form.append('mode', mode);
      el.progressText.textContent = mode === 'quality' ? 'AI is rebuilding the background (HD Quality)…' : 'AI is rebuilding the background…';
      const data = await api(`/api/image/${job.id}/process`, { method: 'POST', form });
      job = data.job;
      showResult();
      refreshHistory();
      toast('Image processed. Drag the slider to compare.', 'success');
    } catch (err) {
      setHint(el.processHint, err.message, 'error');
      toast(err.message, err.code === 'NO_API_KEY' || err.code === 'NO_CREDITS' ? 'warn' : 'error', 7000);
    } finally {
      busy = false;
      stopTimer();
      el.progress.hidden = true;
      updateProcessState();
    }
  }

  function showResult() {
    el.workspace.hidden = true;
    el.result.hidden = false;
    const test = isTestEngine(job.result?.engine);
    el.resultBadge.textContent = engineLabel(job.result?.engine);
    el.resultBadge.classList.toggle('badge-test', test);
    el.before.src = job.files.source || job.files.original;
    el.after.src = job.files.result;
    el.dlPng.href = job.files.result;
    el.dlPng.setAttribute('download', `${baseName()}.png`);
    if (job.files.resultJpg) {
      el.dlJpg.hidden = false;
      el.dlJpg.href = job.files.resultJpg;
      el.dlJpg.setAttribute('download', `${baseName()}.jpg`);
    } else {
      el.dlJpg.hidden = true;
    }
    el.range.value = '50';
    el.compare.style.setProperty('--pos', '50');
    setResultNote(
      el.result,
      test
        ? 'Result from the local ffmpeg test engine (delogo). This is not AI output.'
        : job.result?.engine === 'orrerie'
          ? `Real AI inpainting with Orrerie (LaMa), ${job.result?.credits ?? 5} credits. Output keeps the original ${job.image.width} × ${job.image.height} resolution.`
          : `Real AI inpainting with Clipdrop Cleanup (${job.result?.mode === 'quality' ? 'HD Quality' : 'Fast'} mode). Output keeps the original ${job.image.width} × ${job.image.height} resolution.`,
    );
    requestAnimationFrame(() => el.result.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  function resetAll() {
    if (busy) return;
    job = null;
    coverage = 0;
    editor.reset();
    el.workspace.hidden = true;
    el.result.hidden = true;
    el.dropCard.hidden = false;
    el.before.removeAttribute('src');
    el.after.removeAttribute('src');
    el.maskInfo.textContent = 'No area selected';
    el.maskMeter.classList.add('is-empty');
    resetDetectionUi();
    setResultNote(el.result, '');
    updateProcessState();
  }

  // ---------- Events ----------
  el.drop.addEventListener('click', () => el.input.click());
  el.drop.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      el.input.click();
    }
  });
  el.input.addEventListener('change', () => {
    const file = el.input.files && el.input.files[0];
    el.input.value = '';
    handleFile(file);
  });
  for (const evt of ['dragenter', 'dragover']) {
    el.drop.addEventListener(evt, (e) => {
      e.preventDefault();
      el.drop.classList.add('is-drag');
    });
  }
  el.drop.addEventListener('dragleave', (e) => {
    if (!el.drop.contains(e.relatedTarget)) el.drop.classList.remove('is-drag');
  });
  el.drop.addEventListener('drop', (e) => {
    e.preventDefault();
    el.drop.classList.remove('is-drag');
    const file = e.dataTransfer?.files?.[0];
    handleFile(file);
  });
  // Stop the browser from opening a file dropped outside the dropzone.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  el.consent.addEventListener('change', () => {
    if (el.consent.checked) el.consentLabel.classList.remove('is-invalid');
  });
  for (const btn of el.tools) btn.addEventListener('click', () => selectTool(btn.dataset.tool));
  el.brush.addEventListener('input', () => {
    el.brushLabel.textContent = el.brush.value;
    editor.setBrush(Number(el.brush.value));
  });
  editor.setBrush(Number(el.brush.value));
  el.undo.addEventListener('click', () => {
    if (busy) return;
    if (!editor.undo()) toast('Nothing to undo.', 'info', 1800);
  });
  el.clear.addEventListener('click', () => {
    if (busy) return;
    editor.clear();
  });
  el.replace.addEventListener('click', () => {
    if (busy) return;
    resetAll();
    el.input.click();
  });
  el.detect.addEventListener('click', runDetect);
  el.process.addEventListener('click', runProcess);
  el.mode.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg');
    if (btn) setMode(btn.dataset.mode);
  });
  el.editAgain.addEventListener('click', () => {
    el.result.hidden = true;
    el.workspace.hidden = false;
    updateProcessState();
    requestAnimationFrame(() => el.workspace.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  });
  el.startOver.addEventListener('click', () => {
    resetAll();
    requestAnimationFrame(() => el.dropCard.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  });
  el.dlPng.addEventListener('click', (e) => {
    if (!job?.files?.result) return;
    e.preventDefault();
    triggerDownload(job.files.result, `${baseName()}.png`);
  });
  el.dlJpg.addEventListener('click', (e) => {
    if (!job?.files?.resultJpg) return;
    e.preventDefault();
    triggerDownload(job.files.resultJpg, `${baseName()}.jpg`);
  });

  setMode('fast');
  updateProcessState();
  resetDetectionUi();

  return {
    isBusy: () => busy,
    resetToUpload: resetAll,
    onJobDeleted(id) {
      if (job && job.id === id) resetAll();
    },
  };
}
