import { api, fetchBlob, sleep } from './api.js';
import {
  $,
  $$,
  fmtBytes,
  fmtDuration,
  engineLabel,
  isTestEngine,
  setHint,
  setBusy,
  toast,
  triggerDownload,
  setResultNote,
} from './utils.js';
import { MaskEditor } from './mask-editor.js';
import { VideoCompare } from './compare.js';
import { refreshHistory } from './history.js';

const ACCEPTED_EXT = /\.(mp4|mov)$/i;
const TIP = 'Tip: you can also just brush or box over the logo on the frame.';

export function initVideoTab({ getStatus }) {
  const el = {
    dropCard: $('#vidDropCard'),
    drop: $('#vidDrop'),
    input: $('#vidInput'),
    consent: $('#vidConsent'),
    consentLabel: $('#vidConsent')?.closest('.consent'),
    dropTitle: $('#vidDrop h3'),
    workspace: $('#vidWorkspace'),
    fileName: $('#vidFileName'),
    fileMeta: $('#vidFileMeta'),
    replace: $('#vidReplace'),
    refLabel: $('#vidRefLabel'),
    canvasDisplay: $('#vidCanvasDisplay'),
    canvasOverlay: $('#vidCanvasOverlay'),
    originalPreview: $('#vidOriginalPreview'),
    tools: [$('#vidToolBrush'), $('#vidToolBox'), $('#vidToolEraser')],
    brush: $('#vidBrushSize'),
    brushLabel: $('#vidBrushLabel'),
    undo: $('#vidUndo'),
    clear: $('#vidClear'),
    maskMeter: $('#vidMaskMeter'),
    maskInfo: $('#vidMaskInfo'),
    detect: $('#vidDetect'),
    detectStatus: $('#vidDetectStatus'),
    track: $('#vidTrack'),
    mode: $('#vidMode'),
    modeHint: $('#vidModeHint'),
    engine: $('#vidEngine'),
    engineHint: $('#vidEngineHint'),
    estimate: $('#vidEstimate'),
    process: $('#vidProcess'),
    processHint: $('#vidProcessHint'),
    progress: $('#vidProgress'),
    progressText: $('#vidProgressText'),
    progressDetail: $('#vidProgressDetail'),
    progressTime: $('#vidProgressTime'),
    bar: $('#vidBar'),
    cancel: $('#vidCancel'),
    result: $('#vidResult'),
    badge: $('#vidResultBadge'),
    compare: $('#vidCompare'),
    range: $('#vidCompareRange'),
    before: $('#vidBefore'),
    after: $('#vidAfter'),
    play: $('#vidPlay'),
    playLabel: $('#vidPlayLabel'),
    playIcon: $('#vidPlayIcon'),
    restart: $('#vidRestart'),
    mute: $('#vidMute'),
    seek: $('#vidSeek'),
    time: $('#vidTime'),
    download: $('#vidDownload'),
    editAgain: $('#vidEditAgain'),
    startOver: $('#vidStartOver'),
  };

  const editor = new MaskEditor({ display: el.canvasDisplay, overlay: el.canvasOverlay, onChange: onMaskChange });
  const vc = new VideoCompare({
    root: el.compare,
    range: el.range,
    before: el.before,
    after: el.after,
    playBtn: el.play,
    playLabel: el.playLabel,
    playIcon: el.playIcon,
    restartBtn: el.restart,
    muteBtn: el.mute,
    seek: el.seek,
    timeLabel: el.time,
  });

  let job = null;
  let mode = 'fast';
  // 'free' = one ffmpeg delogo pass (no key, no credits); 'ai' = one request per frame.
  let engineChoice = getStatus().aiReady ? 'ai' : 'free';
  let busy = false; // uploading, detecting or processing
  let processing = false;
  let coverage = 0;
  let runToken = 0;
  let startedAt = 0;
  let elapsedTimer = null;

  function baseName() {
    return `${String(job?.name || 'video').replace(/\.[^.]+$/, '') || 'video'}-skremove`;
  }

  function onMaskChange({ coverage: cov }) {
    coverage = cov;
    const has = coverage > 0.0001;
    el.maskInfo.textContent = has ? `${(coverage * 100).toFixed(coverage < 0.01 ? 2 : 1)}% of frame` : 'No area selected';
    el.maskMeter.classList.toggle('is-empty', !has);
    updateProcessState();
  }

  function updateProcessState() {
    const has = coverage > 0.0001;
    el.process.disabled = busy || !has;
    if (busy) return;
    if (!has) {
      setHint(el.processHint, 'Brush or box over the logo to start.');
    } else if (engineChoice === 'free') {
      setHint(el.processHint, 'Ready. Free removal runs one ffmpeg pass over the whole clip: no credits, no key.', 'ok');
    } else if (!getStatus().engine) {
      setHint(el.processHint, 'The AI path needs a key. Add ORRERIE_API_KEY, or switch to the free removal.', 'warn');
    } else {
      setHint(el.processHint, 'Ready. Every frame is sent to the AI one by one. You can cancel while it runs.', 'ok');
    }
  }

  function updateEstimate() {
    el.estimate.textContent = '';
    if (!job) return;
    const v = job.video;
    const frames = v.frameCount;
    const low = frames * 1.2 + 3;
    const high = frames * 3.5 + 6;

    const line1 = document.createElement('div');
    if (engineChoice === 'free') {
      line1.innerHTML = `<b>Free</b> · one ffmpeg pass over ${frames} frame${frames === 1 ? '' : 's'} · <b>0 credits</b> · about <b>${fmtDuration(Math.max(2, Math.round(frames / 25)))}</b>`;
      el.estimate.appendChild(line1);
      const line2 = document.createElement('div');
      line2.style.marginTop = '0.3rem';
      line2.textContent = 'delogo fills the box from its edges: the area goes soft and loses detail. For a hard logo on a busy background, the AI path looks better.';
      el.estimate.appendChild(line2);
      return;
    }
    line1.innerHTML = `<b>${frames}</b> frame${frames === 1 ? '' : 's'} · <b>${frames}</b> AI removal call${frames === 1 ? '' : 's'} · about <b>${fmtDuration(low)} – ${fmtDuration(high)}</b>`;
    el.estimate.appendChild(line1);

    const line2 = document.createElement('div');
    line2.style.marginTop = '0.3rem';
    const cpc = getStatus().creditsPerCall || 1;
    const monthly = getStatus().freeMonthlyCalls;
    line2.textContent = `Credits: ${frames * cpc} for removal (${cpc} per frame)${mode === 'quality' ? ' (HD Quality is slower per frame)' : ''} + one call if you use Auto detect.`
      + (monthly ? ` The free plan covers about ${monthly} calls a month.` : '');
    el.estimate.appendChild(line2);

    if (frames >= 180) {
      const warn = document.createElement('span');
      warn.className = 'est-warn';
      warn.textContent = `Long clip: ${frames} frames means a lot of AI calls and a long wait. You can cancel at any time.`;
      el.estimate.appendChild(warn);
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
          ? 'HD Quality asks Clipdrop for the slower "quality" mode on every frame: cleaner edges, much longer wait.'
          : 'Fast is quicker. HD Quality takes longer and gives cleaner edges.',
    );
    updateEstimate();
  }

  function setEngine(next) {
    const aiReady = Boolean(getStatus().engine);
    engineChoice = next === 'ai' && aiReady ? 'ai' : 'free';
    for (const btn of $$('.seg', el.engine)) {
      const active = btn.dataset.engine === engineChoice;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
      if (btn.dataset.engine === 'ai') {
        btn.disabled = !aiReady;
        btn.title = aiReady ? 'AI inpainting, one request per frame' : 'No AI key is set, so only the free removal is available';
      }
    }
    for (const btn of $$('.seg', el.mode)) btn.disabled = engineChoice === 'free';
    setHint(
      el.engineHint,
      engineChoice === 'free'
        ? 'Free: one ffmpeg delogo pass, no key and no credits. It fills the box from its edges, so the covered area goes soft instead of being rebuilt.'
        : `AI: ${getStatus().creditsPerCall || 5} credits per frame, cleaner edges and real reconstruction. Needs an API key.`,
      engineChoice === 'free' ? 'ok' : 'warn',
    );
    updateEstimate();
    updateProcessState();
  }

  function startElapsed() {
    startedAt = Date.now();
    el.progressTime.textContent = 'elapsed 0s';
    clearInterval(elapsedTimer);
    elapsedTimer = setInterval(() => {
      if (!processing) return;
      el.progressTime.textContent = `elapsed ${fmtDuration((Date.now() - startedAt) / 1000)}`;
    }, 1000);
  }

  function stopElapsed() {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }

  function renderProgress(p) {
    if (!p) return;
    const pct = Math.max(0, Math.min(100, Number(p.percent) || 0));
    el.bar.style.width = `${pct}%`;
    const labels = {
      extract: 'Reading video frames…',
      tracking: 'Tracking the logo across frames…',
      inpainting: `Removing the logo · frame ${p.frame} of ${p.total}`,
      encode: 'Encoding the HD video…',
    };
    el.progressText.textContent = labels[p.stage] || 'Working…';
    const eta = p.etaSeconds != null && p.stage !== 'extract' ? ` · about ${fmtDuration(p.etaSeconds)} left` : '';
    el.progressDetail.textContent = `${pct.toFixed(0)}%${eta}`;
  }

  function requireConsent() {
    if (el.consent.checked) {
      el.consentLabel.classList.remove('is-invalid');
      return true;
    }
    el.consentLabel.classList.add('is-invalid');
    toast('Confirm that you own this video or have permission to edit it.', 'warn');
    el.consent.focus({ preventScroll: true });
    setTimeout(() => el.consentLabel.classList.remove('is-invalid'), 1600);
    return false;
  }

  async function handleFile(file) {
    if (!file || busy) return;
    const lim = getStatus().limits;
    if (!ACCEPTED_EXT.test(file.name) && !['video/mp4', 'video/quicktime'].includes(file.type)) {
      toast('Unsupported video format. Use MP4 or MOV.', 'error');
      return;
    }
    if (file.size > lim.videoMaxMB * 1024 * 1024) {
      toast(`Video is too large (${fmtBytes(file.size)}). The limit is ${lim.videoMaxMB} MB.`, 'error', 6500);
      return;
    }
    if (!requireConsent()) return;

    busy = true;
    el.drop.classList.add('is-busy');
    el.dropTitle.textContent = 'Uploading and reading the video…';
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      form.append('consent', 'true');
      const data = await api('/api/video/upload', { method: 'POST', form });
      job = data.job;
      await showWorkspace();
      refreshHistory();
    } catch (err) {
      toast(err.message || 'Upload failed.', 'error', 7500);
    } finally {
      busy = false;
      el.drop.classList.remove('is-busy');
      el.dropTitle.textContent = 'Drop your video here';
      updateProcessState();
    }
  }

  async function showWorkspace() {
    vc.pause();
    el.dropCard.hidden = true;
    el.result.hidden = true;
    el.workspace.hidden = false;
    const v = job.video;
    el.fileName.textContent = job.name;
    el.fileName.title = job.name;
    el.fileMeta.textContent = `${v.width} × ${v.height} · ${Number(v.fps).toFixed(v.fps % 1 ? 2 : 0)} fps · ${Number(v.duration).toFixed(1)}s · ${v.frameCount} frames · ${fmtBytes(v.size)}${v.hasAudio ? ' · audio' : ' · no audio'}`;
    el.refLabel.textContent = `Reference frame · ${v.refTime}s`;
    el.originalPreview.src = `${job.files.original}#t=${v.refTime}`;
    coverage = 0;
    setHint(el.detectStatus, TIP);
    setResultNote(el.result, '');
    try {
      await editor.load(job.files.reference);
    } catch (err) {
      toast(err.message, 'error');
    }
    updateEstimate();
    updateProcessState();
    requestAnimationFrame(() => el.workspace.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  }

  async function runDetect() {
    if (!job || busy) return;
    busy = true;
    setBusy(el.detect, true, 'Detecting…');
    setHint(el.detectStatus, 'Looking for text and watermarks on the reference frame…');
    updateProcessState();
    try {
      const data = await api(`/api/video/${job.id}/detect`, { method: 'POST' });
      job = data.job;
      const det = data.detection;
      if (det.useful && job.files.detectMask) {
        const blob = await fetchBlob(job.files.detectMask);
        await editor.addMaskBlob(blob);
        setHint(el.detectStatus, `${det.message} Check the glow on the frame, refine it, then remove.`, 'ok');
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
    processing = true;
    const token = ++runToken;
    el.progress.hidden = false;
    el.bar.style.width = '0%';
    el.progressText.textContent = 'Starting…';
    el.progressDetail.textContent = 'Preparing the video';
    el.cancel.disabled = false;
    el.cancel.textContent = 'Cancel';
    startElapsed();
    setBusy(el.process, true, 'Processing video…');
    updateProcessState();
    requestAnimationFrame(() => el.progress.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    try {
      const maskBlob = await editor.toMaskBlob();
      const form = new FormData();
      form.append('mask', maskBlob, 'mask.png');
      form.append('mode', mode);
      form.append('track', el.track.checked ? 'true' : 'false');
      form.append('engine', engineChoice);
      const data = await api(`/api/video/${job.id}/process`, { method: 'POST', form });
      if (token !== runToken) return;
      job = data.job;
      await pollJob(token);
    } catch (err) {
      if (token === runToken) finishWithError(err);
    }
  }

  async function pollJob(token) {
    let failures = 0;
    while (processing && token === runToken) {
      await sleep(900);
      if (!processing || token !== runToken) return;
      try {
        const data = await api(`/api/video/${job.id}/status`);
        if (token !== runToken) return;
        failures = 0;
        job = data.job;
        if (job.status === 'processing') {
          renderProgress(job.progress);
          continue;
        }
        finishProcessing(job);
        return;
      } catch {
        failures += 1;
        if (failures >= 4) {
          finishWithError(new Error('Lost connection to the server while processing. Check History for the final status.'));
          return;
        }
      }
    }
  }

  function finishProcessing(doneJob) {
    processing = false;
    busy = false;
    stopElapsed();
    el.progress.hidden = true;
    el.cancel.disabled = false;
    el.cancel.textContent = 'Cancel';
    setBusy(el.process, false);
    updateProcessState();

    if (doneJob.status === 'done') {
      job = doneJob;
      showResult();
      refreshHistory();
      toast('Video processed. Press Play to compare before and after.', 'success', 6000);
    } else if (doneJob.status === 'cancelled') {
      setHint(el.processHint, 'Processing was cancelled. The video is unchanged. Start again when you are ready.', 'warn');
      toast('Processing cancelled.', 'warn');
      refreshHistory();
    } else {
      const msg = doneJob.error?.message || 'Video processing failed.';
      job = doneJob;
      setHint(el.processHint, msg, 'error');
      toast(msg, 'error', 8000);
      refreshHistory();
    }
  }

  function finishWithError(err) {
    processing = false;
    busy = false;
    stopElapsed();
    el.progress.hidden = true;
    el.cancel.disabled = false;
    el.cancel.textContent = 'Cancel';
    setBusy(el.process, false);
    updateProcessState();
    const msg = err?.message || 'Video processing failed.';
    setHint(el.processHint, msg, 'error');
    toast(msg, err?.code === 'NO_API_KEY' || err?.code === 'NO_CREDITS' ? 'warn' : 'error', 8000);
    refreshHistory();
  }

  async function cancelRun() {
    if (!job || !processing) return;
    el.cancel.disabled = true;
    el.cancel.textContent = 'Cancelling…';
    try {
      await api(`/api/video/${job.id}/cancel`, { method: 'POST' });
    } catch (err) {
      toast(err.message, 'error');
      el.cancel.disabled = false;
      el.cancel.textContent = 'Cancel';
    }
  }

  function showResult() {
    vc.pause();
    el.workspace.hidden = true;
    el.result.hidden = false;
    const r = job.result;
    const test = isTestEngine(r?.engine);
    el.badge.textContent = engineLabel(r?.engine);
    el.badge.classList.toggle('badge-test', test);
    vc.load({
      beforeUrl: `${job.files.original}`,
      afterUrl: `${job.files.result}`,
      width: r?.width || job.video.width,
      height: r?.height || job.video.height,
    });
    el.download.href = job.files.result;
    el.download.setAttribute('download', `${baseName()}.mp4`);
    const bits = [`${r?.width || job.video.width} × ${r?.height || job.video.height}`, `${r?.frames || job.video.frameCount} frames`];
    bits.push(r?.tracked ? `logo tracked (match score ${Math.round((r.trackScore ?? 0) * 100)}%)` : 'static mask');
    bits.push(r?.hasAudio ? 'original audio kept' : 'no audio track');
    setResultNote(
      el.result,
      `${r?.engine === 'delogo'
        ? 'Removed with ffmpeg delogo in one pass: free, no credits, no AI. The box area is filled from its edges, so it reads soft.'
        : test
        ? 'Result from the local ffmpeg test engine (delogo), not AI.'
        : r?.engine === 'orrerie'
          ? 'Real AI inpainting with Orrerie (LaMa) on every frame.'
          : 'Real AI inpainting with Clipdrop Cleanup on every frame.'} MP4 · H.264 CRF 16 · ${bits.join(' · ')}.`,
    );
    requestAnimationFrame(() => el.result.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  function resetAll() {
    if (busy) return;
    runToken += 1;
    processing = false;
    job = null;
    coverage = 0;
    vc.pause();
    editor.reset();
    el.originalPreview.pause?.();
    el.originalPreview.removeAttribute('src');
    el.originalPreview.load?.();
    el.workspace.hidden = true;
    el.result.hidden = true;
    el.dropCard.hidden = false;
    el.estimate.textContent = '';
    el.progress.hidden = true;
    el.maskInfo.textContent = 'No area selected';
    el.maskMeter.classList.add('is-empty');
    setHint(el.detectStatus, TIP);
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
    handleFile(e.dataTransfer?.files?.[0]);
  });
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
  el.cancel.addEventListener('click', cancelRun);
  el.mode.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg');
    if (btn) setMode(btn.dataset.mode);
  });
  el.engine.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg');
    if (btn && !btn.disabled) setEngine(btn.dataset.engine);
  });
  el.track.addEventListener('change', updateEstimate);
  el.editAgain.addEventListener('click', () => {
    vc.pause();
    el.result.hidden = true;
    el.workspace.hidden = false;
    updateProcessState();
    requestAnimationFrame(() => el.workspace.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  });
  el.startOver.addEventListener('click', () => {
    resetAll();
    requestAnimationFrame(() => el.dropCard.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  });
  el.download.addEventListener('click', (e) => {
    if (!job?.files?.result) return;
    e.preventDefault();
    triggerDownload(job.files.result, `${baseName()}.mp4`);
  });

  setMode('fast');
  setEngine(engineChoice);
  updateProcessState();
  setHint(el.detectStatus, TIP);

  return {
    isBusy: () => busy || processing,
    onJobDeleted(id) {
      if (processing) return;
      if (job && job.id === id) resetAll();
    },
  };
}
