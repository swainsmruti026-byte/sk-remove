import { fmtClock } from './utils.js';

/** Wire a before/after image slider (range input + clip-path). */
export function bindImageCompare(root, range) {
  const apply = () => root.style.setProperty('--pos', String(range.value));
  range.addEventListener('input', apply);
  apply();
}

/** Synchronised before/after video comparison (original on the left, result on the right). */
export class VideoCompare {
  constructor({ root, range, before, after, playBtn, playLabel, playIcon, restartBtn, muteBtn, seek, timeLabel }) {
    this.root = root;
    this.range = range;
    this.before = before;
    this.after = after;
    this.playBtn = playBtn;
    this.playLabel = playLabel;
    this.playIcon = playIcon;
    this.restartBtn = restartBtn;
    this.muteBtn = muteBtn;
    this.seek = seek;
    this.timeLabel = timeLabel;
    this.muted = true;
    this.seeking = false;

    this.before.muted = true;
    this.after.muted = true;

    const applyRange = () => root.style.setProperty('--pos', String(range.value));
    range.addEventListener('input', applyRange);
    applyRange();

    playBtn.addEventListener('click', () => this.toggle());
    restartBtn.addEventListener('click', () => {
      this.before.currentTime = 0;
      this.after.currentTime = 0;
      this.syncUi();
      this.play();
    });
    muteBtn.addEventListener('click', () => this.toggleMute());

    seek.addEventListener('input', () => {
      this.seeking = true;
      const t = Number(seek.value) || 0;
      try {
        this.before.currentTime = t;
        this.after.currentTime = t;
      } catch {
        // metadata not ready
      }
      this.updateTime(t);
    });
    seek.addEventListener('change', () => {
      this.seeking = false;
    });

    this.after.addEventListener('loadedmetadata', () => this.onMeta());
    this.after.addEventListener('durationchange', () => this.onMeta());
    this.after.addEventListener('timeupdate', () => this.onTime());
    this.after.addEventListener('play', () => this.setPlaying(true));
    this.after.addEventListener('pause', () => this.setPlaying(false));
    const onError = () => {
      this.before.pause();
      this.after.pause();
      this.setPlaying(false);
    };
    this.after.addEventListener('error', onError);
    this.before.addEventListener('error', onError);
  }

  load({ beforeUrl, afterUrl, width, height }) {
    this.pause();
    this.muted = true;
    this.after.muted = true;
    if (width && height) this.root.style.aspectRatio = `${width} / ${height}`;
    this.before.src = beforeUrl;
    this.after.src = afterUrl;
    this.before.load();
    this.after.load();
    this.seek.value = '0';
    this.timeLabel.textContent = `0:00 / ${fmtClock(this.duration || 0)}`;
    this.range.value = '50';
    this.root.style.setProperty('--pos', '50');
    this.updateMuteUi();
    this.setPlaying(false);
  }

  onMeta() {
    const d = this.after.duration;
    if (Number.isFinite(d) && d > 0) {
      this.duration = d;
      this.seek.max = String(d);
      this.updateTime(this.after.currentTime || 0);
    }
  }

  onTime() {
    const d = Number.isFinite(this.after.duration) ? this.after.duration : 0;
    // Keep the original video in step with the result.
    if (!this.after.paused && !this.before.seeking && Math.abs(this.before.currentTime - this.after.currentTime) > 0.18) {
      try {
        this.before.currentTime = this.after.currentTime;
      } catch {
        // ignore
      }
    }
    if (!this.seeking) this.updateTime(this.after.currentTime || 0, d);
  }

  updateTime(t, d = this.duration || 0) {
    if (!this.seeking) this.seek.value = String(t);
    this.timeLabel.textContent = `${fmtClock(t)} / ${fmtClock(d)}`;
  }

  syncUi() {
    if (!this.seeking) this.seek.value = String(this.after.currentTime || 0);
    this.updateTime(this.after.currentTime || 0);
  }

  toggle() {
    if (this.after.paused) this.play();
    else this.pause();
  }

  play() {
    if (!this.after.currentSrc) return;
    try {
      if (Math.abs(this.before.currentTime - this.after.currentTime) > 0.05) this.before.currentTime = this.after.currentTime;
      this.after.muted = this.muted;
      // Start both videos. The 'play' event updates the button; a failed
      // play() call (blocked or unsupported) falls back to the paused state.
      const a = this.after.play();
      const b = this.before.play();
      if (a && typeof a.catch === 'function') a.catch(() => this.setPlaying(false));
      if (b && typeof b.catch === 'function') b.catch(() => {});
    } catch {
      this.setPlaying(false);
    }
  }

  pause() {
    this.before.pause();
    this.after.pause();
    this.setPlaying(false);
  }

  setPlaying(playing) {
    if (!this.playLabel) return;
    this.playLabel.textContent = playing ? 'Pause' : 'Play';
    this.playBtn.setAttribute('aria-label', playing ? 'Pause comparison' : 'Play comparison');
    if (this.playIcon) {
      this.playIcon.innerHTML = playing
        ? '<rect x="6" y="4.5" width="4.2" height="15" rx="1.2"/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1.2"/>'
        : '<path d="M7 4.5v15l12-7.5z"/>';
    }
  }

  toggleMute() {
    this.muted = !this.muted;
    this.after.muted = this.muted;
    this.updateMuteUi();
  }

  updateMuteUi() {
    this.muteBtn.textContent = this.muted ? 'Sound off' : 'Sound on';
    this.muteBtn.setAttribute('aria-pressed', String(this.muted));
  }
}
