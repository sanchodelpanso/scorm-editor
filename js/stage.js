// Renders a slide (Storyline vector data) into an <svg> and handles selection / dragging.
import { fileUrl } from './util.js';

const NS = 'http://www.w3.org/2000/svg';
const XHTML = 'http://www.w3.org/1999/xhtml';

function transformStr(t) {
  if (!t) return null;
  if (typeof t === 'string') return t;
  return t.map(x => `${x.type}(${x.args.join(',')})`).join(' ');
}

function buildNode(node) {
  if (node == null) return null;
  if (typeof node !== 'object') return document.createTextNode(String(node));
  const type = node.nodeType;
  if (!type || type === 'filter' || type === 'defs') return null;
  const el = document.createElementNS(NS, type);
  for (const [k, v] of Object.entries(node)) {
    if (k === 'nodeType' || k === 'children' || k === 'id' || k === 'filter' || v == null) continue;
    if (k === 'className') { el.setAttribute('class', v); continue; }
    if (k === 'transform') { const t = transformStr(v); if (t) el.setAttribute('transform', t); continue; }
    if (k === 'href') { el.setAttribute('href', fileUrl(v)); continue; }
    if (k === 'font-family') {
      // like the player: arrays are fallback chains, strings are a single (quoted) family name
      const list = Array.isArray(v) ? v : [v];
      el.setAttribute(k, list.map(x => (/^(serif|sans-serif|monospace)$/.test(x) ? x : `"${String(x).replace(/"/g, '')}"`)).join(', '));
      continue;
    }
    if (k.startsWith('data-') || k.startsWith('xlink:')) continue;
    el.setAttribute(k, v);
  }
  for (const c of node.children || []) { const ce = buildNode(c); if (ce) el.append(ce); }
  return el;
}

export class Stage {
  constructor(svg, { onSelect, onMove, onResize }) {
    this.svg = svg;
    this.onSelect = onSelect; this.onMove = onMove; this.onResize = onResize;
    this.videos = [];
    this.svg.addEventListener('pointerdown', e => this.pointerDown(e));
  }
  setSlide(slide) {
    this.slide = slide;
    this.svg.setAttribute('viewBox', `0 0 ${slide.width} ${slide.height}`);
    this.svg.style.aspectRatio = `${slide.width} / ${slide.height}`;
  }
  // Visible at time t? (null showAt = not on the timeline -> only shown by triggers)
  static visibleAt(o, t) { return o.showAt != null && o.showAt <= t; }

  render({ time, selected, ghost }) {
    const svg = this.svg, slide = this.slide;
    if (!slide) return;
    this.time = time; this.selected = selected; this.ghost = ghost;
    svg.textContent = '';
    this.videos = [];
    const bg = document.createElementNS(NS, 'rect');
    bg.setAttribute('width', slide.width); bg.setAttribute('height', slide.height); bg.setAttribute('fill', slide.background);
    bg.dataset.bg = '1';
    svg.append(bg);
    this.boxes = new Map();
    const base = slide.layers[0];
    for (const o of base.objects) this.drawObject(svg, o, 0, 0, time, ghost, true);
    // selection overlay
    const sel = selected && this.boxes.get(selected);
    if (sel) {
      const r = document.createElementNS(NS, 'rect');
      for (const [k, v] of Object.entries({ x: sel.x, y: sel.y, width: Math.max(sel.w, 2), height: Math.max(sel.h, 2) })) r.setAttribute(k, v);
      r.setAttribute('class', 'sel-box');
      svg.append(r);
      if (sel.resizable) {
        const hd = document.createElementNS(NS, 'rect');
        const s = 16 * (slide.width / svg.clientWidth || 1);
        for (const [k, v] of Object.entries({ x: sel.x + sel.w - s / 2, y: sel.y + sel.h - s / 2, width: s, height: s })) hd.setAttribute(k, v);
        hd.setAttribute('class', 'handle');
        hd.dataset.handle = selected;
        svg.append(hd);
      }
    }
  }

  drawObject(parent, o, ox, oy, time, ghost, top) {
    const visible = Stage.visibleAt(o, time);
    if (!visible && !ghost && top) return;
    const g = document.createElementNS(NS, 'g');
    const x = ox + o.x, y = oy + o.y;
    let tr = `translate(${o.x},${o.y})`;
    if (o.rotation) tr += ` rotate(${o.rotation},${o.w / 2},${o.h / 2})`;
    g.setAttribute('transform', tr);
    if (o.alpha != null && o.alpha !== 100) g.setAttribute('opacity', o.alpha / 100);
    if (top) { g.classList.add('obj'); g.dataset.ref = o.ref; if (!visible) g.classList.add('ghost'); }
    if (o.kind === 'video' && o.video) {
      const fo = document.createElementNS(NS, 'foreignObject');
      fo.setAttribute('width', o.w); fo.setAttribute('height', o.h);
      const v = document.createElementNS(XHTML, 'video');
      v.src = fileUrl(o.video.url); v.muted = true; v.preload = 'auto'; v.playsInline = true;
      v.style.cssText = 'width:100%;height:100%;object-fit:fill;display:block;pointer-events:none';
      fo.append(v); g.append(fo);
      this.videos.push({ el: v, obj: o });
      v.addEventListener('loadedmetadata', () => this.syncVideo({ el: v, obj: o }, this.time, false), { once: true });
    } else if (o.kind === 'webobject' && o.web) {
      const fo = document.createElementNS(NS, 'foreignObject');
      fo.setAttribute('width', o.w); fo.setAttribute('height', o.h);
      const f = document.createElementNS(XHTML, 'iframe');
      f.src = fileUrl(o.web.url); f.style.cssText = `width:${o.w}px;height:${o.h}px;border:0;pointer-events:none;background:#fff`;
      fo.append(f); g.append(fo);
    } else if (o.svg) {
      const n = buildNode(o.svg);
      if (n) g.append(n);
    }
    for (const c of o.children || []) this.drawObject(g, c, x, y, time, ghost, false);
    if (top) {
      // transparent hit area
      const hit = document.createElementNS(NS, 'rect');
      hit.setAttribute('width', Math.max(o.w, 4)); hit.setAttribute('height', Math.max(o.h, 4));
      hit.setAttribute('fill', 'transparent');
      g.append(hit);
      this.boxes.set(o.ref, { x, y, w: o.w, h: o.h, resizable: !!(o.image && !o.text) || o.kind === 'video' || o.kind === 'webobject' });
    } else {
      this.boxes.set(o.ref, { x, y, w: o.w, h: o.h, resizable: false });
    }
    parent.append(g);
  }

  syncVideo(v, time, playing) {
    const rel = (time - (v.obj.showAt || 0)) / 1000;
    const el = v.el;
    if (!isFinite(el.duration)) return;
    const target = Math.max(0, Math.min(rel, el.duration - 0.01));
    if (playing) {
      if (rel >= 0 && rel < el.duration) { if (el.paused) { el.currentTime = target; el.play().catch(() => {}); } }
      else if (!el.paused) el.pause();
    } else {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - target) > 0.04) el.currentTime = target;
    }
  }
  syncVideos(time, playing) { for (const v of this.videos) this.syncVideo(v, time, playing); }

  // Show/hide objects during playback without a full re-render.
  updateVisibility(time) {
    this.time = time;
    for (const g of this.svg.querySelectorAll('g.obj')) {
      const o = this.slide.layers[0].objects.find(x => x.ref === g.dataset.ref);
      if (!o) continue;
      const vis = Stage.visibleAt(o, time);
      g.classList.toggle('ghost', !vis);
      g.style.display = !vis && !this.ghost ? 'none' : '';
    }
  }

  toSvgPoint(e) {
    const pt = this.svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    return pt.matrixTransform(this.svg.getScreenCTM().inverse());
  }
  pointerDown(e) {
    const handle = e.target.dataset && e.target.dataset.handle;
    const p0 = this.toSvgPoint(e);
    if (handle) {
      const box = this.boxes.get(handle);
      const ratio = box.h / box.w;
      const ghostRect = this.svg.querySelector('.sel-box');
      const move = ev => {
        const p = this.toSvgPoint(ev);
        let w = Math.max(10, box.w + (p.x - p0.x));
        let hgt = ev.shiftKey ? Math.max(10, box.h + (p.y - p0.y)) : w * ratio;
        ghostRect.setAttribute('width', w); ghostRect.setAttribute('height', hgt);
        this._resize = { w: Math.round(w), h: Math.round(hgt) };
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        if (this._resize) this.onResize(handle, this._resize);
        this._resize = null;
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
      e.preventDefault();
      return;
    }
    const hitG = e.target.closest && e.target.closest('g.obj');
    if (!hitG) { this.onSelect(null); return; }
    const ref = hitG.dataset.ref;
    if (ref !== this.selected) { this.onSelect(ref); }
    // selecting re-renders the svg: find the fresh element
    const g = [...this.svg.querySelectorAll('g.obj')].find(x => x.dataset.ref === ref);
    const box = this.boxes.get(ref);
    if (!g || !box) return;
    let moved = false;
    const startTr = g.getAttribute('transform');
    const move = ev => {
      const p = this.toSvgPoint(ev);
      const dx = p.x - p0.x, dy = p.y - p0.y;
      if (!moved && Math.hypot(dx, dy) < 6) return;
      moved = true;
      g.setAttribute('transform', `translate(${dx},${dy}) ${startTr}`);
      this._move = { x: Math.round(box.x + dx), y: Math.round(box.y + dy) };
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      if (moved && this._move) this.onMove(ref, this._move);
      this._move = null;
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    e.preventDefault();
  }
}
