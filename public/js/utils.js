export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function fmtBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export function fmtDuration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return r ? `${m}m ${r}s` : `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function fmtClock(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function fmtDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

/** Toast notification. type: info | success | error | warn */
export function toast(message, type = 'info', ms = 5000) {
  const host = document.getElementById('toasts');
  if (!host) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.textContent = message;
  host.appendChild(el);
  const remove = () => {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 260);
  };
  const timer = setTimeout(remove, ms);
  el.addEventListener('click', () => {
    clearTimeout(timer);
    remove();
  });
}

export function setHint(el, message, kind = '') {
  if (!el) return;
  el.textContent = message;
  el.classList.remove('is-error', 'is-warn', 'is-ok');
  if (kind) el.classList.add(`is-${kind}`);
}

export function setBusy(btn, busy, busyText) {
  if (!btn) return;
  if (busy) {
    if (!btn.dataset.idleHtml) btn.dataset.idleHtml = btn.innerHTML;
    btn.classList.add('is-busy');
    btn.disabled = true;
    if (busyText) btn.textContent = busyText;
  } else {
    btn.classList.remove('is-busy');
    if (btn.dataset.idleHtml) {
      btn.innerHTML = btn.dataset.idleHtml;
      delete btn.dataset.idleHtml;
    }
  }
}

export function engineLabel(engine) {
  if (engine === 'delogo') return 'Free · delogo (no AI)';
  if (engine === 'orrerie') return 'AI · Orrerie (LaMa)';
  if (engine === 'clipdrop') return 'AI · Clipdrop';
  if (engine === 'local-test') return 'Test engine · not AI';
  return 'Pending';
}

export function isTestEngine(engine) {
  return engine === 'local-test';
}

export function isFreeEngine(engine) {
  return engine === 'delogo';
}

/** Trigger a browser download for a same-origin URL without leaving the page. */
export function triggerDownload(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 1000);
}

/** Add a small "note" paragraph under the result actions if missing. */
export function setResultNote(container, text) {
  let el = container.querySelector('.result-note');
  if (!text) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement('p');
    el.className = 'result-note';
    container.appendChild(el);
  }
  el.textContent = text;
}
