import { api } from './api.js';
import { $, $$, toast } from './utils.js';
import { initImageTab } from './image-tab.js';
import { initVideoTab } from './video-tab.js';
import { initHistory, refreshHistory } from './history.js';

const state = {
  status: {
    engine: null,
    aiReady: false,
    testEngine: false,
    ffmpeg: false,
    limits: {
      imageMaxMB: 25,
      imageMaxMegapixels: 16,
      imageMaxTypes: ['JPG', 'PNG', 'WEBP'],
      videoMaxMB: 150,
      videoMaxDurationSec: 30,
      videoMaxFrames: 900,
      videoMaxMegapixels: 16,
    },
  },
};

const getStatus = () => state.status;

/* ---------------- Tabs ---------------- */

function initTabs() {
  const tabs = $$('.tab');
  const glider = $('#tabGlider');

  function positionGlider() {
    const active = tabs.find((t) => t.classList.contains('is-active'));
    if (!active || !glider) return;
    glider.style.width = `${active.offsetWidth}px`;
    glider.style.transform = `translateX(${active.offsetLeft}px)`;
  }

  function activate(name) {
    for (const tab of tabs) {
      const on = tab.dataset.tab === name;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(`panel-${tab.dataset.tab}`);
      if (panel) {
        panel.hidden = !on;
        panel.classList.toggle('is-active', on);
      }
    }
    positionGlider();
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => activate(tab.dataset.tab));
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const idx = tabs.indexOf(tab);
      const next = tabs[(idx + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      activate(next.dataset.tab);
      next.focus();
    });
  }

  window.addEventListener('resize', positionGlider);
  requestAnimationFrame(positionGlider);
  // Fonts or layout shifts can move the tabs a little.
  setTimeout(positionGlider, 300);
  setTimeout(positionGlider, 1200);
}

/* ---------------- Status / banners / connect card ---------------- */

function applyStatus(s) {
  const chip = $('#statusChip');
  const chipText = $('#statusChipText');
  chip.classList.remove('is-ready', 'is-warn');
  if (s.aiReady) {
    chip.classList.add('is-ready');
    chipText.textContent = 'AI connected';
  } else if (s.testEngine) {
    chip.classList.add('is-warn');
    chipText.textContent = 'Test engine (not AI)';
  } else {
    chip.classList.add('is-warn');
    chipText.textContent = 'API key needed';
  }
  $('#keyBanner').hidden = s.aiReady;
  $('#testBanner').hidden = !s.testEngine;

  const lim = s.limits;
  $('#imgLimits').textContent = `JPG, PNG or WEBP · up to ${lim.imageMaxMB} MB · up to ${lim.imageMaxMegapixels} megapixels`;
  $('#vidLimits').textContent = `MP4 or MOV · up to ${lim.videoMaxMB} MB · up to ${lim.videoMaxDurationSec} seconds · up to ${lim.videoMaxFrames} frames`;

  $('#limImgSize').textContent = `${lim.imageMaxMB} MB`;
  $('#limImgMp').textContent = `${lim.imageMaxMegapixels} megapixels`;
  $('#limVidSize').textContent = `${lim.videoMaxMB} MB`;
  $('#limVidDur').textContent = `${lim.videoMaxDurationSec} seconds`;
  $('#limVidFrames').textContent = `${lim.videoMaxFrames} frames`;

  renderConnectCard(s);
  if (!s.ffmpeg) {
    toast('ffmpeg was not found on the server. Video processing will not work until ffmpeg is installed.', 'error', 9000);
  }
}

function renderConnectCard(s) {
  const title = $('#connectTitle');
  const lead = $('#connectLead');
  const body = $('#connectBody');

  if (s.aiReady) {
    const isOrrerie = s.engine === 'orrerie';
    title.textContent = 'AI engine is connected';
    lead.textContent = isOrrerie
      ? 'Orrerie inpainting (LaMa) and Remove Text are active. The key is loaded on the server and never reaches the browser.'
      : 'Clipdrop Cleanup and Remove Text are active. The key is loaded on the server and never reaches the browser.';
    body.innerHTML = `
      <div class="connect-ok">
        <div class="notice-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
        </div>
        <div>
          <h4>Real AI removal is on</h4>
          <p>${
            isOrrerie
              ? 'Auto detect calls Orrerie Remove Text and finds the watermark mask. Removal calls Orrerie image.inpaint (LaMa) on your mask, at the original resolution. Each call uses 5 credits: the free plan covers 1,000 AI credits a month, about 200 removals, so images are comfortable and long videos are not. If Orrerie reports a problem (no credits, rejected key, rate limit), SK Remove shows the message in the studio.'
              : 'Auto detect calls Clipdrop Remove Text and finds the watermark mask. Removal calls Clipdrop Cleanup on your mask. Images use 1–2 credits. Videos use 1 credit per frame, plus 1 if you auto detect. If Clipdrop reports a problem (no credits, rejected key, rate limit), SK Remove shows the message in the studio.'
          }</p>
        </div>
      </div>`;
    return;
  }

  title.textContent = 'Connect the AI engine';
  lead.textContent = 'SK Remove uses Orrerie for real AI inpainting (LaMa). The key lives only in the server environment — the browser never sees it.';
  body.innerHTML = `
    <div class="connect-grid">
      <div class="connect-step">
        <span class="step-num">1</span>
        <h4>Get an Orrerie API key</h4>
        <p>Sign up at orrerie.ai — the free plan needs no card and includes 3,000 credits a month, 1,000 of them for AI tools. Create a key with the <code>tools.execute</code> scope in the dashboard.</p>
      </div>
      <div class="connect-step">
        <span class="step-num">2</span>
        <h4>Add it to your .env file</h4>
        <p>In the project folder, copy the example file and set your key:</p>
        <code class="code-block">cp .env.example .env
# edit .env, then set:
ORRERIE_API_KEY=orr_live_your_key_here</code>
      </div>
      <div class="connect-step">
        <span class="step-num">3</span>
        <h4>Restart the server</h4>
        <p>Stop the server and run <code>npm start</code> again. The status chip at the top turns green when the key is loaded.</p>
      </div>
    </div>
    <div class="connect-actions">
      <a class="btn btn-primary" href="https://orrerie.ai/" target="_blank" rel="noopener noreferrer">
        Get an Orrerie API key
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg>
      </a>
      <a class="btn btn-ghost" href="#studio">Try the studio now</a>
    </div>
    <p class="hint">${
      s.testEngine
        ? 'Local test engine is ON: processing uses ffmpeg delogo so you can test the full flow. Results are clearly marked as not AI. Auto detect stays off until a key is added.'
        : 'Without a key: uploads, drawing masks and every screen work. Auto detect and removal show a clear message and never fake a result.'
    }</p>`;
}

/* ---------------- Reveal on scroll ---------------- */

function initReveal() {
  const items = $$('.reveal');
  if (!('IntersectionObserver' in window)) {
    items.forEach((el) => el.classList.add('in-view'));
    return;
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('in-view');
          io.unobserve(entry.target);
        }
      }
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.06 },
  );
  items.forEach((el) => io.observe(el));
  // Make sure content above the fold shows at once.
  requestAnimationFrame(() => {
    items.forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.top < window.innerHeight * 0.95) el.classList.add('in-view');
    });
  });
}

/* ---------------- Boot ---------------- */

async function boot() {
  const year = $('#year');
  if (year) year.textContent = String(new Date().getFullYear());

  try {
    const s = await api('/api/status');
    state.status = { ...state.status, ...s, limits: { ...state.status.limits, ...(s.limits || {}) } };
  } catch (err) {
    toast('Could not read the server status. Is the SK Remove server running?', 'error', 8000);
  }

  initTabs();
  applyStatus(state.status);
  initReveal();

  const imageTab = initImageTab({ getStatus });
  const videoTab = initVideoTab({ getStatus });

  initHistory({
    onDeleted(id) {
      imageTab.onJobDeleted(id);
      videoTab.onJobDeleted(id);
    },
  });
  refreshHistory();

  window.addEventListener('beforeunload', (e) => {
    if (imageTab.isBusy() || videoTab.isBusy()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

boot();
