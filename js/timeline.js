// Timeline: narration waveform (+ detected phrase starts), one row per object, draggable "appears at" handles.
import { h, fmtMs, shortLabel, fileUrl } from './util.js';
import { decodeAudio, findSilences } from './audio.js';

const LABEL_W = 200;
const peaksCache = new Map();

// Waveform peaks and phrase starts (ends of silences) of a narration file, decoded once per file version.
function peaksFor(url) {
  if (peaksCache.has(url)) return peaksCache.get(url);
  const p = (async () => {
    const buf = await (await fetch(url)).arrayBuffer();
    const audio = await decodeAudio(new Uint8Array(buf));
    const ch = audio.getChannelData(0);
    const perMs = audio.sampleRate / 1000;
    const bucketMs = 20;
    const n = Math.ceil(audio.duration * 1000 / bucketMs);
    const peaks = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let m = 0;
      const s = Math.floor(i * bucketMs * perMs), e = Math.min(ch.length, Math.floor((i + 1) * bucketMs * perMs));
      for (let j = s; j < e; j += 4) { const v = Math.abs(ch[j]); if (v > m) m = v; }
      peaks[i] = m;
    }
    return { peaks, bucketMs, duration: audio.duration * 1000, silences: findSilences(audio) };
  })();
  peaksCache.set(url, p);
  return p;
}

export class Timeline {
  constructor(root, { onSeek, onSelect, onShowTime, onDuration }) {
    this.root = root;
    this.onSeek = onSeek; this.onSelect = onSelect; this.onShowTime = onShowTime; this.onDuration = onDuration;
    this.pxPerSec = 40;
    this.snap = true;
    this.phrases = new Map();
    this.audioEls = [];
    this.playing = false;
    this.time = 0;
  }
  x(ms) { return ms / 1000 * this.pxPerSec; }
  ms(x) { return x / this.pxPerSec * 1000; }

  setSlide(slide, selected) {
    this.stop();
    this.slide = slide;
    this.selected = selected;
    this.layer = slide.layers[0];
    this.duration = this.layer.duration;
    this.audioEls = this.layer.audio.map(a => ({ a, el: new Audio(fileUrl(a.url)) }));
    for (const a of this.layer.audio) {
      const key = fileUrl(a.url);
      if (!this.phrases.has(key)) {
        const p = peaksFor(key).then(r => r.silences).catch(() => []);
        p.then(list => { p.resolved = list; });
        this.phrases.set(key, p);
      }
    }
    if (this.time > this.duration) this.time = 0;
    this.render();
  }
  setSelected(ref) {
    this.selected = ref;
    for (const row of this.root.querySelectorAll('.tl-row[data-ref]')) row.classList.toggle('sel', row.dataset.ref === ref);
  }
  phraseStarts() {
    // phrase start = end of a silence, in slide time
    const out = [];
    for (const a of this.layer.audio) {
      const p = this.phrases.get(fileUrl(a.url));
      if (p && p.resolved) for (const s of p.resolved) out.push((a.start || 0) + s.end);
    }
    return out;
  }

  render() {
    const L = this.layer;
    const width = Math.max(this.x(this.duration) + 120, 600);
    this.root.textContent = '';
    const timeEl = h('span', { class: 'tl-time' }, fmtMs(this.time) + ' / ' + fmtMs(this.duration));
    this.timeEl = timeEl;
    const playBtn = h('button', { title: 'Play / pause (space)' }, this.playing ? '❚❚ Pause' : '▶ Play');
    playBtn.addEventListener('click', () => this.toggle());
    this.playBtn = playBtn;
    const durInput = h('input', { type: 'number', step: '0.25', min: '0.25', value: (this.duration / 1000).toFixed(2), title: 'Slide timeline length (seconds)' });
    durInput.addEventListener('change', () => this.onDuration(Math.round(+durInput.value * 1000)));
    const zoom = h('input', { type: 'range', min: '10', max: '200', value: String(this.pxPerSec), style: { width: '110px' } });
    zoom.addEventListener('input', () => { this.pxPerSec = +zoom.value; this.render(); });
    const snap = h('input', { type: 'checkbox', checked: this.snap });
    snap.addEventListener('change', () => { this.snap = snap.checked; });
    this.root.append(h('div', { class: 'tl-head' },
      playBtn, h('button', { title: 'Back to start', onclick: () => this.seek(0) }, '⏮'), timeEl,
      h('span', { class: 'muted' }, 'Length (s)'), durInput,
      h('div', { class: 'spacer' }),
      h('label', { class: 'check', title: 'Dragged handles snap to the start of spoken phrases' }, snap, ' Snap to phrases'),
      h('span', { class: 'muted' }, 'Zoom'), zoom));

    const body = h('div', { class: 'tl-body' });
    const grid = h('div', { class: 'tl-grid', style: { width: LABEL_W + width + 'px' } });
    body.append(grid);
    this.root.append(body);
    this.body = body;

    // ruler
    const ruler = h('div', { class: 'tl-track', style: { width: width + 'px', height: '22px' } });
    const step = this.pxPerSec >= 60 ? 1 : this.pxPerSec >= 25 ? 2 : 5;
    for (let s = 0; s * 1000 <= this.duration + 2000; s += step) ruler.append(h('div', { class: 'tl-tick', style: { left: this.x(s * 1000) + 'px' } }, s + 's'));
    ruler.addEventListener('pointerdown', e => this.scrub(e, ruler));
    grid.append(h('div', { class: 'tl-row ruler' }, h('div', { class: 'tl-label muted' }, 'Time'), ruler));

    // audio rows
    for (const a of L.audio) {
      const track = h('div', { class: 'tl-track', style: { width: width + 'px', height: '54px' } });
      const canvas = h('canvas', { width: Math.ceil(this.x(a.duration || 0)) || 1, height: 54, style: { position: 'absolute', left: this.x(a.start || 0) + 'px', top: 0 } });
      track.append(canvas);
      track.addEventListener('pointerdown', e => this.scrub(e, track));
      grid.append(h('div', { class: 'tl-row audio' }, h('div', { class: 'tl-label', title: a.url }, '🔊 Narration ', h('span', { class: 'muted' }, fmtMs(a.duration))), track));
      peaksFor(fileUrl(a.url)).then(p => this.drawWave(canvas, p)).catch(() => {});
      const pr = this.phrases.get(fileUrl(a.url));
      const addPhrases = list => {
        for (const s of list) {
          const t = (a.start || 0) + s.end;
          track.append(h('div', { class: 'tl-phrase', title: 'Phrase starts ' + fmtMs(t), style: { left: this.x(t) + 'px' } }));
        }
      };
      if (pr) pr.then(addPhrases);
    }

    // object rows
    const objs = [...L.objects].sort((a, b) => (a.showAt ?? 1e12) - (b.showAt ?? 1e12) || a.depth - b.depth);
    for (const o of objs) {
      const row = h('div', { class: 'tl-row' + (o.showAt == null ? ' unscheduled' : '') + (o.ref === this.selected ? ' sel' : ''), 'data-ref': o.ref });
      const icon = o.kind === 'video' ? '🎬 ' : o.kind === 'webobject' ? '🌐 ' : o.text ? 'T  ' : o.image ? '🖼 ' : o.kind === 'objgroup' ? '▦ ' : '◻︎ ';
      const label = h('div', { class: 'tl-label', title: o.label }, icon + shortLabel(o.label, 34));
      label.addEventListener('click', () => this.onSelect(o.ref));
      const track = h('div', { class: 'tl-track', style: { width: width + 'px', height: '26px' } });
      track.addEventListener('pointerdown', e => { if (e.target === track) this.scrub(e, track); });
      if (o.showAt != null) {
        const bar = h('div', { class: 'tl-bar', style: { left: this.x(o.showAt) + 'px', width: Math.max(2, this.x(this.duration - o.showAt)) + 'px' } });
        const handle = h('div', { class: 'tl-handle' + (o.entrance && o.entrance !== 'appear' ? ' custom' : ''), title: 'Appears at ' + fmtMs(o.showAt) + ' — drag to change', style: { left: this.x(o.showAt) + 'px' } });
        handle.addEventListener('pointerdown', e => this.dragHandle(e, o, handle, bar));
        track.append(bar, handle);
      } else {
        track.append(h('span', { class: 'muted', style: { position: 'absolute', left: '6px', top: '5px', fontSize: '11px' } }, 'not on the timeline (hidden until a trigger shows it)'));
      }
      row.append(label, track);
      grid.append(row);
    }
    // end-of-slide shading + playhead
    const gridTracks = h('div', { style: { position: 'absolute', left: LABEL_W + 'px', top: 0, bottom: 0, width: width + 'px', pointerEvents: 'none' } });
    gridTracks.append(h('div', { class: 'tl-end', style: { left: this.x(this.duration) + 'px', right: 0, opacity: 0.6 } }));
    this.playhead = h('div', { class: 'tl-playhead', style: { left: this.x(this.time) + 'px' } });
    gridTracks.append(this.playhead);
    grid.append(gridTracks);
  }

  drawWave(canvas, { peaks, bucketMs }) {
    const ctx = canvas.getContext('2d');
    const H = canvas.height, mid = H / 2;
    ctx.clearRect(0, 0, canvas.width, H);
    ctx.fillStyle = '#c98f96';
    for (let x = 0; x < canvas.width; x++) {
      const ms0 = this.ms(x), ms1 = this.ms(x + 1);
      let m = 0;
      for (let i = Math.floor(ms0 / bucketMs); i < Math.min(peaks.length, Math.ceil(ms1 / bucketMs)); i++) if (peaks[i] > m) m = peaks[i];
      const hh = Math.max(1, m * (H - 6));
      ctx.fillRect(x, mid - hh / 2, 1, hh);
    }
  }

  scrub(e, track) {
    const rect = track.getBoundingClientRect();
    const go = ev => this.seek(Math.max(0, Math.min(this.duration, this.ms(ev.clientX - rect.left))));
    go(e);
    const up = () => { window.removeEventListener('pointermove', go); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', go); window.addEventListener('pointerup', up);
  }

  dragHandle(e, o, handle, bar) {
    e.preventDefault(); e.stopPropagation();
    this.onSelect(o.ref);
    const track = handle.parentElement;
    const rect = track.getBoundingClientRect();
    let ms = o.showAt;
    const phrases = this.phraseStarts();
    const move = ev => {
      let t = Math.max(0, this.ms(ev.clientX - rect.left));
      if (this.snap && !ev.altKey) {
        const near = phrases.find(p => Math.abs(this.x(p) - this.x(t)) < 8);
        t = near != null ? near : Math.round(t / 50) * 50;
      } else t = Math.round(t / 10) * 10;
      ms = t;
      handle.style.left = this.x(t) + 'px';
      bar.style.left = this.x(t) + 'px';
      bar.style.width = Math.max(2, this.x(this.duration - t)) + 'px';
      handle.title = fmtMs(t);
      this.timeEl.textContent = 'appears at ' + fmtMs(t);
      this.seek(t);
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      if (ms !== o.showAt) this.onShowTime(o.ref, ms);
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }

  seek(ms) {
    this.time = ms;
    if (this.playhead) this.playhead.style.left = this.x(ms) + 'px';
    if (this.timeEl) this.timeEl.textContent = fmtMs(ms) + ' / ' + fmtMs(this.duration);
    if (this.playing) this.syncAudio(true);
    this.onSeek(ms, this.playing);
  }
  syncAudio(force) {
    for (const { a, el } of this.audioEls) {
      const rel = (this.time - (a.start || 0)) / 1000;
      if (rel >= 0 && rel < (a.duration || 0) / 1000) {
        if (force || el.paused) { el.currentTime = rel; el.play().catch(() => {}); }
      } else if (!el.paused) el.pause();
    }
  }
  toggle() { this.playing ? this.stop() : this.play(); }
  play() {
    if (this.time >= this.duration - 50) this.time = 0;
    this.playing = true;
    this.playBtn && (this.playBtn.textContent = '❚❚ Pause');
    this.syncAudio(true);
    const t0 = this.time, p0 = performance.now();
    const step = () => {
      if (!this.playing) return;
      const t = t0 + (performance.now() - p0);
      if (t >= this.duration) { this.seek(this.duration); this.stop(); return; }
      this.time = t;
      if (this.playhead) this.playhead.style.left = this.x(t) + 'px';
      if (this.timeEl) this.timeEl.textContent = fmtMs(t) + ' / ' + fmtMs(this.duration);
      this.syncAudio(false);
      this.onSeek(t, true);
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }
  stop() {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    for (const { el } of this.audioEls) el.pause();
    if (this.playBtn) this.playBtn.textContent = '▶ Play';
    if (this.onSeek) this.onSeek(this.time, false);
  }
}
