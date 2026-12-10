// Model + edit operations for an Articulate Storyline 360 SCORM package stored in the browser.
import { parse, serialize } from './provide.js';
import { retimeMp4 } from './mp4.js';
import { writeZip } from './zip.js';

const DATA = 'html5/data/js/data.js';
const FRAME = 'html5/data/js/frame.js';
const PATHS = 'html5/data/js/paths.js';
export const META_DIR = '.editor';
const MAX_UNDO = 60;

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function clone(o) { return JSON.parse(JSON.stringify(o)); }
function stripHtml(s) { return String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim(); }
function decodeEntities(s) {
  return String(s || '').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
}
function randomHex(bytes) { return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), b => b.toString(16).padStart(2, '0')).join('').toUpperCase(); }
function bytesToBase64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function base64ToBytes(b64) { const s = atob(b64); const u8 = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i); return u8; }
const dirname = p => p.split('/').slice(0, -1).join('/');
const basename = p => p.split('/').pop();

// Undo history: every step keeps the previous bytes of each file it changed (in memory, for this session).
class History {
  constructor(project) { this.project = project; this.steps = []; this.current = null; }
  begin(label) { this.current = { label, files: new Map() }; }
  async track(rel) {
    const c = this.current;
    if (!c || c.files.has(rel)) return;
    c.files.set(rel, null);
    if (this.project.has(rel)) c.files.set(rel, await this.project.readBytes(rel));
  }
  commit() {
    const c = this.current;
    this.current = null;
    if (!c || !c.files.size) return;
    this.steps.push(c);
    while (this.steps.length > MAX_UNDO) this.steps.shift();
  }
  async rollback() { const c = this.current; this.current = null; if (c) await this.restore(c); }
  async restore(step) {
    for (const [rel, prev] of step.files) {
      if (prev) await this.project.write(rel, prev);
      else if (this.project.has(rel)) await this.project.remove(rel);
    }
  }
  canUndo() { return this.steps.length > 0; }
  peekLabel() { return this.steps.length ? this.steps[this.steps.length - 1].label : null; }
  async undo() {
    const step = this.steps.pop();
    if (!step) throw new Error('Nothing to undo');
    await this.restore(step);
    return step.label;
  }
}

export class Course {
  constructor(project) {
    this.project = project;
    this.history = new History(project);
    this.queue = Promise.resolve();
    this.load();
  }

  // ---------- loading / saving ----------
  load() {
    this.data = parse(this.project.readText(DATA)).data;
    this.frame = parse(this.project.readText(FRAME)).data;
    this.paths = parse(this.project.readText(PATHS)).data;
    this.slideCache = new Map();
    this.dirty = new Set();
    this.knownIds = null;
  }
  fileUrl(rel) { return this.project.url(rel); }
  readMeta(name, fallback) {
    const rel = META_DIR + '/' + name;
    return this.project.has(rel) ? JSON.parse(this.project.readText(rel)) : fallback;
  }
  async writeMeta(name, value) { await this.writeText(META_DIR + '/' + name, JSON.stringify(value, null, 2)); }

  // Run a mutation as one undoable step. Steps run one after another.
  edit(label, fn) {
    const run = async () => {
      this.history.begin(label);
      try {
        const result = await fn();
        await this.flush();
        this.history.commit();
        return result;
      } catch (e) {
        await this.history.rollback();
        this.load();
        throw e;
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
  undo() {
    const run = async () => { const label = await this.history.undo(); this.load(); return label; };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  markDirty(key) { this.dirty.add(key); }
  async writeText(rel, text) { await this.history.track(rel); await this.project.write(rel, text); }
  async writeBinary(rel, bytes) { await this.history.track(rel); await this.project.write(rel, bytes); }
  async flush() {
    for (const key of [...this.dirty]) {
      if (key === 'data') await this.writeText(DATA, serialize('data', this.data));
      else if (key === 'frame') await this.writeText(FRAME, serialize('frame', this.frame));
      else if (key === 'paths') await this.writeText(PATHS, serialize('paths', this.paths));
      else if (key.startsWith('slide:')) {
        const id = key.slice(6);
        await this.writeText(this.slideEntry(id).html5url, serialize('slide', this.slideCache.get(id)));
      }
    }
    this.dirty.clear();
  }

  // ---------- lookups ----------
  scenes() { return this.data.scenes.filter(s => !s.isMessageScene); }
  slideEntries() {
    const out = [];
    for (const sc of this.scenes()) for (const sl of sc.slides) out.push({ scene: sc, entry: sl });
    return out;
  }
  slideEntry(id) {
    for (const { entry } of this.slideEntries()) if (entry.id === id) return entry;
    throw new Error('Unknown slide ' + id);
  }
  sceneOf(id) {
    for (const { scene, entry } of this.slideEntries()) if (entry.id === id) return scene;
    throw new Error('Unknown slide ' + id);
  }
  slide(id) {
    if (!this.slideCache.has(id)) this.slideCache.set(id, parse(this.project.readText(this.slideEntry(id).html5url)).data);
    return this.slideCache.get(id);
  }
  asset(i) { return this.data.assetLib[i]; }
  assetUrl(i) { const a = this.asset(i); return a ? a.url : null; }

  walk(objects, fn, parentRef = '', parent = null) {
    for (const o of objects || []) {
      const ref = parentRef ? parentRef + '.' + o.id : o.id;
      fn(o, ref, parent, objects);
      if (o.objects) this.walk(o.objects, fn, ref, o);
    }
  }
  find(slideId, oid) {
    const s = this.slide(slideId);
    for (const layer of s.slideLayers) {
      let hit = null;
      this.walk(layer.objects, (o, ref, parent, arr) => { if (!hit && (o.id === oid || ref === oid)) hit = { obj: o, ref, parent, arr, layer }; });
      if (hit) return hit;
    }
    throw new Error('Object ' + oid + ' not found on slide ' + slideId);
  }
  allIds() {
    if (!this.knownIds) {
      this.knownIds = new Set();
      const add = s => { for (const m of s.matchAll(/"id":"([A-Za-z0-9]{11})"/g)) this.knownIds.add(m[1]); };
      add(JSON.stringify(this.data));
      for (const { entry } of this.slideEntries()) add(JSON.stringify(this.slide(entry.id)));
    }
    return this.knownIds;
  }
  newId() {
    const ids = this.allIds();
    for (;;) {
      let id = '6';
      for (const b of crypto.getRandomValues(new Uint8Array(10))) id += ID_CHARS[b % ID_CHARS.length];
      if (!ids.has(id)) { ids.add(id); return id; }
    }
  }

  // ---------- timeline helpers ----------
  showEvents(layer) { return (layer.timeline && layer.timeline.events) || []; }
  showTime(layer, ref) {
    for (const ev of this.showEvents(layer)) {
      if (ev.kind !== 'ontimelinetick') continue;
      for (const a of ev.actions) if (a.kind === 'show' && a.objRef && a.objRef.value === ref) return ev.time;
    }
    return null;
  }
  showAction(layer, ref) {
    for (const ev of this.showEvents(layer)) for (const a of ev.actions || []) if (a.kind === 'show' && a.objRef && a.objRef.value === ref) return a;
    return null;
  }
  tick(layer, time) {
    layer.timeline = layer.timeline || { duration: 5000, events: [] };
    const evs = layer.timeline.events;
    let ev = evs.find(e => e.kind === 'ontimelinetick' && e.time === time);
    if (!ev) {
      ev = { kind: 'ontimelinetick', time, actions: [] };
      evs.push(ev);
      evs.sort((a, b) => (a.kind === 'ontimelinetick' ? a.time : -1) - (b.kind === 'ontimelinetick' ? b.time : -1));
    }
    return ev;
  }
  pruneTicks(layer) {
    if (!layer.timeline) return;
    layer.timeline.events = layer.timeline.events.filter(e => e.kind !== 'ontimelinetick' || e.actions.length);
  }
  // Move every timeline action that targets ref (or its children) to a new time.
  moveRefActions(layer, ref, newTime, kinds = ['show']) {
    const moved = [];
    for (const ev of this.showEvents(layer)) {
      if (ev.kind !== 'ontimelinetick') continue;
      ev.actions = ev.actions.filter(a => {
        const v = a.objRef && a.objRef.value;
        if (v && kinds.includes(a.kind) && (v === ref || v.startsWith(ref + '.'))) { moved.push(a); return false; }
        return true;
      });
    }
    if (moved.length) this.tick(layer, newTime).actions.push(...moved);
    this.pruneTicks(layer);
    return moved.length;
  }
  removeRefEverywhere(node, ref) {
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) {
        const a = node[i];
        const v = a && a.objRef && a.objRef.value;
        if (typeof v === 'string' && (v === ref || v.startsWith(ref + '.') || v.endsWith('.' + ref))) node.splice(i, 1);
        else this.removeRefEverywhere(a, ref);
      }
    } else if (node && typeof node === 'object') {
      for (const k of Object.keys(node)) if (typeof node[k] === 'object') this.removeRefEverywhere(node[k], ref);
    }
  }
  ensureDuration(layer, ms) {
    if (layer.timeline && layer.timeline.duration < ms) layer.timeline.duration = Math.ceil(ms / 250) * 250;
  }

  // ---------- read model for the UI ----------
  summary() {
    const menu = this.menuFlat();
    const slides = [];
    let n = 0;
    for (const { scene, entry } of this.slideEntries()) {
      n++;
      const s = this.slide(entry.id);
      const base = s.slideLayers[0];
      let hasVideo = false, hasWeb = false;
      for (const L of s.slideLayers) this.walk(L.objects, o => { if (o.kind === 'video') hasVideo = true; if (o.kind === 'webobject') hasWeb = true; });
      const m = menu.find(x => x.slideid.endsWith('.' + entry.id));
      slides.push({
        n, id: entry.id, sceneId: scene.id, title: decodeEntities(stripHtml(entry.title)),
        menuTitle: m ? decodeEntities(m.displaytext) : null,
        duration: base.timeline ? base.timeline.duration : 0,
        audio: (base.audiolib || []).map(a => ({ id: a.id, url: this.assetUrl(a.assetId), duration: (this.asset(a.assetId) || {}).duration })),
        hasVideo, hasWeb, layers: s.slideLayers.length,
      });
    }
    return {
      title: decodeEntities(this.frame.controlOptions.sidebarOptions.titleText || ''),
      slides,
      player: {
        seekbar: !!this.frame.controlOptions.controls.seekbar,
        seekbarReadonly: !!this.frame.controlOptions.controls.readonly,
        replay: !!this.frame.controlOptions.controls.replay,
      },
      menu: this.menuTree(),
      textStyles: this.textStyles(),
      canUndo: this.history.canUndo(),
      undoLabel: this.history.peekLabel(),
    };
  }

  resolveSvg(node, obj, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 20) return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) if (k !== 'children') out[k] = v;
    if (node.nodeType === 'image' && node['data-original-image'] && obj.imagelib) {
      const img = obj.imagelib.find(i => i.id === node['data-original-image']) || obj.imagelib[0];
      if (img) { out.href = this.assetUrl(img.assetId) || img.url; out.width = img.width; out.height = img.height; }
    }
    if (node.nodeType === 'use' && node['data-reference-type'] === 'text' && obj.textLib) {
      const t = obj.textLib.find(x => x.id === node['data-reference-id']) || obj.textLib[0];
      const pr = t && t.vectortext && t.vectortext.pr;
      const cs = pr && this.paths[pr.l] && this.paths[pr.l]['commandset-' + pr.i];
      return { nodeType: 'g', transform: node.transform, children: cs ? [this.resolveSvg(cs, obj, depth + 1)] : [] };
    }
    if (node.nodeType === 'use' && node['xlink:href']) return { nodeType: 'g', children: [] }; // shadows: skip
    if (node.children) out.children = node.children.map(c => (typeof c === 'object' ? this.resolveSvg(c, obj, depth + 1) : c));
    return out;
  }
  objectLabel(o) {
    const vd = o.data && o.data.vectorData;
    if (o.textLib && o.textLib[0] && o.textLib[0].vartext) {
      return o.textLib[0].vartext.blocks.map(b => b.spans.map(s => s.text).join('').replace(/\n$/, '')).join('\n').replace(/\r/g, '\n');
    }
    if (vd && vd.altText) return vd.altText.replace(/\r/g, '\n');
    if (o.kind === 'video') return 'Video: ' + ((o.data && o.data.videodata && o.data.videodata.altText) || o.id);
    if (o.kind === 'webobject') return 'Web object: ' + basename(dirname(o.url || ''));
    if (o.kind === 'objgroup') return 'Group';
    return o.kind;
  }
  objectView(o, ref, layer) {
    const v = {
      id: o.id, ref, kind: o.kind, accType: o.accType,
      x: o.xPos, y: o.yPos, w: o.width, h: o.height,
      rotation: o.rotation || 0, alpha: o.alpha == null ? 100 : o.alpha, depth: o.depth,
      label: this.objectLabel(o),
      showAt: this.showTime(layer, ref),
    };
    const act = this.showAction(layer, ref);
    v.entrance = act ? (act.transition === 'custom' ? (act.animationId || 'custom') : act.transition) : null;
    if (o.animations) v.animations = o.animations.map(a => ({ id: a.id, duration: a.duration }));
    const pr = o.data && o.data.vectorData && o.data.vectorData.pr;
    if (pr && this.paths[pr.l]) v.svg = this.resolveSvg(this.paths[pr.l]['commandset-' + pr.i], o);
    if (o.imagelib && o.imagelib[0]) {
      const img = o.imagelib[0];
      v.image = { url: this.assetUrl(img.assetId), width: img.width, height: img.height, assetId: img.assetId };
    }
    if (o.textLib && o.textLib[0]) {
      const t = o.textLib[0];
      v.text = { value: v.label, x: t.xPos, y: t.yPos, w: t.width, h: t.height, valign: t.valign, style: this.textStyleOf(o) };
    }
    if (o.kind === 'video') {
      const vd = o.data.videodata;
      const a = this.asset(vd.assetId) || {};
      const meta = this.readMeta('videos.json', {})[a.url] || null;
      const origRel = META_DIR + '/originals/' + a.url;
      v.video = {
        url: a.url, duration: a.duration, poster: this.assetUrl(vd.posterAssetId), assetId: vd.assetId,
        holds: meta ? meta.holds : [], cutAt: meta ? meta.cutAt || null : null,
        original: this.project.has(origRel) ? origRel : a.url,
        originalDuration: meta ? meta.origDuration : a.duration,
      };
    }
    if (o.kind === 'webobject') v.web = { url: o.html5Url || o.url };
    if (o.objects) v.children = o.objects.map(c => this.objectView(c, ref + '.' + c.id, layer));
    return v;
  }
  slideView(id) {
    const entry = this.slideEntry(id);
    const s = this.slide(id);
    const bg = s.background && s.background.fill && s.background.fill.colors && s.background.fill.colors[0];
    return {
      id, title: decodeEntities(stripHtml(entry.title)), width: s.width, height: s.height,
      background: bg ? '#' + String(bg.rgb).replace(/^0x/, '').padStart(6, '0') : '#FFFFFF',
      layers: s.slideLayers.map((L, i) => ({
        index: i, isBase: !!L.isBaseLayer, title: L.title || (L.isBaseLayer ? 'Base layer' : 'Layer ' + i),
        duration: L.timeline ? L.timeline.duration : 0,
        audio: (L.audiolib || []).map(a => {
          let start = null;
          for (const ev of this.showEvents(L)) for (const act of ev.actions || []) if (act.kind === 'media_play' && act.objRef && act.objRef.value === a.id && start == null) start = ev.time;
          const asset = this.asset(a.assetId) || {};
          return { id: a.id, assetId: a.assetId, url: asset.url, duration: asset.duration, start };
        }),
        objects: (L.objects || []).map(o => this.objectView(o, o.id, L)),
      })),
    };
  }

  // ---------- text styles ----------
  textStyleOf(o) {
    const t = o.textLib && o.textLib[0];
    if (!t) return null;
    const pr = t.vectortext && t.vectortext.pr;
    const cs = pr && this.paths[pr.l] && this.paths[pr.l]['commandset-' + pr.i];
    let textNode = null;
    (function w(n) { if (!n || textNode) return; if (n.nodeType === 'text') textNode = n; (n.children || []).forEach(c => typeof c === 'object' && w(c)); })(cs);
    const span = t.vartext && t.vartext.blocks[0] && t.vartext.blocks[0].spans[0];
    const block = t.vartext && t.vartext.blocks[0];
    const rawFamily = textNode ? textNode['font-family'] : 'Arial';
    const fontFamily = Array.isArray(rawFamily) ? rawFamily[0] : rawFamily;
    const bold = (span ? !!span.style.fontIsBold : false) || (textNode && textNode['font-weight'] === 'bold');
    const css = fontStack(fontFamily, bold);
    return {
      fontFamily, bold, cssFamily: css.family, cssWeight: css.weight || 'normal',
      fontSizePx: textNode ? parseFloat(textNode['font-size']) : 32,
      color: textNode ? textNode.fill : '#000000',
      align: block ? block.style.justification : 'left',
      lineSpacing: block ? block.style.lineSpacing : 20,
    };
  }
  textStyles() {
    const seen = new Map();
    for (const { entry } of this.slideEntries()) {
      const s = this.slide(entry.id);
      for (const L of s.slideLayers) this.walk(L.objects, o => {
        const st = this.textStyleOf(o);
        if (!st) return;
        const key = [st.fontFamily, st.fontSizePx, st.color, st.bold].join('|');
        if (!seen.has(key)) seen.set(key, { ...st, sample: this.objectLabel(o).slice(0, 40), source: { slide: entry.id, id: o.id }, count: 0 });
        seen.get(key).count++;
      });
    }
    return [...seen.values()].sort((a, b) => b.count - a.count);
  }
  // Only the @font-face rules of the course CSS (fonts are embedded as data: URLs), so the editor can
  // render and measure text with the course's own fonts.
  fontsCss() {
    const rel = 'html5/data/css/output.min.css';
    if (!this.project.has(rel)) return '';
    const base = new URL(this.project.url(dirname(rel)) + '/', location.href).href;
    return (this.project.readText(rel).match(/@font-face\s*{[^}]*}/g) || [])
      .map(r => r.replace(/url\((['"]?)(?!data:)([^'")]+)\1\)/g, (m, q, u) => `url("${new URL(u, base).href}")`))
      .join('\n');
  }

  // ---------- menu / player ----------
  menuTree() { return clone(this.frame.navData.outline.links); }
  menuFlat() {
    const out = [];
    (function w(links) { for (const l of links || []) { out.push(l); w(l.links); } })(this.frame.navData.outline.links);
    return out;
  }
  setMenu(entries) {
    // entries: [{parent, slideid, displaytext, visible}] in the desired order
    return this.edit('Edit menu', async () => {
      const flat = this.menuFlat();
      const removed = this.readMeta('menu-removed.json', {});
      const byId = new Map(flat.map(l => [l.slideid, l]));
      for (const k of Object.keys(removed)) if (!byId.has(k)) byId.set(k, removed[k]);
      for (const g of this.frame.navData.outline.links) {
        const mine = entries.filter(e => e.parent === g.slideid);
        if (!mine.length) continue;
        g.links = [];
        for (const e of mine) {
          const link = byId.get(e.slideid);
          if (!link) continue;
          link.displaytext = e.displaytext;
          if (e.visible) { delete link.parent; g.links.push(link); delete removed[e.slideid]; }
          else removed[e.slideid] = { ...link, parent: g.slideid };
        }
      }
      await this.writeMeta('menu-removed.json', removed);
      this.markDirty('frame');
    });
  }
  menuEditable() {
    const removed = this.readMeta('menu-removed.json', {});
    const out = [];
    for (const g of this.frame.navData.outline.links) {
      for (const l of g.links || []) out.push({ parent: g.slideid, slideid: l.slideid, displaytext: decodeEntities(l.displaytext), visible: true });
      for (const r of Object.values(removed)) if (r.parent === g.slideid) out.push({ parent: g.slideid, slideid: r.slideid, displaytext: decodeEntities(r.displaytext), visible: false });
    }
    return { groups: this.frame.navData.outline.links.map(g => ({ slideid: g.slideid, displaytext: g.displaytext })), entries: out };
  }
  setPlayer(opts) {
    return this.edit('Player settings', () => {
      const c = this.frame.controlOptions.controls;
      for (const key of ['seekbar', 'replay']) {
        if (opts[key] == null) continue;
        c[key] = !!opts[key];
        for (const cl of Object.values(this.frame.controlLayouts)) cl[key] = !!opts[key];
      }
      if (opts.seekbarReadonly != null) c.readonly = !!opts.seekbarReadonly;
      this.markDirty('frame');
    });
  }

  // ---------- slide edits ----------
  setShowTime(slideId, oid, ms) {
    ms = Math.max(0, Math.round(ms));
    return this.edit('Timing', () => {
      const { ref, layer } = this.find(slideId, oid);
      if (this.showTime(layer, ref) == null) {
        this.tick(layer, ms).actions.push({ kind: 'show', transition: 'appear', objRef: { type: 'string', value: ref } });
      } else {
        this.moveRefActions(layer, ref, ms);
      }
      this.ensureDuration(layer, ms + 500);
      this.markDirty('slide:' + slideId);
    });
  }
  setEntrance(slideId, oid, kind) {
    return this.edit('Entrance', () => {
      const { obj, ref, layer } = this.find(slideId, oid);
      const act = this.showAction(layer, ref);
      if (!act) throw new Error('Object has no timeline entrance');
      if (kind === 'fade') {
        if (!obj.animations || !obj.animations.find(a => a.id === 'Entrance')) obj.animations = (obj.animations || []).concat([fadeAnimation(750)]);
        act.transition = 'custom'; act.animationId = 'Entrance'; act.reverse = false;
      } else {
        act.transition = 'appear'; delete act.animationId; delete act.reverse;
      }
      this.markDirty('slide:' + slideId);
    });
  }
  deleteObject(slideId, oid) {
    return this.edit('Delete object', () => {
      const { obj, ref, arr, layer } = this.find(slideId, oid);
      arr.splice(arr.indexOf(obj), 1);
      const s = this.slide(slideId);
      this.removeRefEverywhere(s.slideLayers, ref);
      this.removeRefEverywhere(s.events || [], ref);
      this.pruneTicks(layer);
      this.markDirty('slide:' + slideId);
    });
  }
  setGeometry(slideId, oid, g) {
    return this.edit('Move / resize', () => {
      const { obj } = this.find(slideId, oid);
      const sx = g.w != null && obj.width ? g.w / obj.width : 1;
      const sy = g.h != null && obj.height ? g.h / obj.height : 1;
      if (g.x != null) obj.xPos = Math.round(g.x);
      if (g.y != null) obj.yPos = Math.round(g.y);
      if ((g.w != null || g.h != null) && (sx !== 1 || sy !== 1)) {
        if (obj.kind === 'vectorshape' && obj.imagelib && !obj.textLib) this.resizeImageShape(obj, Math.round(g.w), Math.round(g.h));
        else if (obj.kind === 'video' || obj.kind === 'webobject') { obj.width = Math.round(g.w); obj.height = Math.round(g.h); obj.rotateXPos = obj.width / 2; obj.rotateYPos = obj.height / 2; }
        else throw new Error('Resizing is supported for images, videos and web objects (use the text editor for text boxes).');
      }
      this.markDirty('slide:' + slideId);
    });
  }
  setDuration(slideId, ms, layerIndex = 0) {
    return this.edit('Slide duration', () => {
      this.slide(slideId).slideLayers[layerIndex].timeline.duration = Math.max(250, Math.round(ms));
      this.markDirty('slide:' + slideId);
    });
  }
  setSlideTitle(slideId, title) {
    return this.edit('Rename slide', () => {
      const entry = this.slideEntry(slideId);
      entry.title = title; entry.lmsTitle = title;
      const s = this.slide(slideId);
      s.title = title; s.lmsTitle = title;
      this.markDirty('data'); this.markDirty('slide:' + slideId);
    });
  }

  // ---------- assets ----------
  addAsset(rel, info) {
    const id = this.data.assetLib.length;
    this.data.assetLib.push({ kind: 'asset', ...info, url: rel, id });
    this.markDirty('data');
    return id;
  }
  registerSlideAsset(slideId, assetId) {
    const scene = this.sceneOf(slideId);
    const ref = this.data.slideMap.slideRefs.find(r => r.id === scene.id + '.' + slideId);
    if (ref && !ref.assetIds.includes(assetId)) { ref.assetIds.push(assetId); this.markDirty('data'); }
  }
  newAssetName(ext) {
    for (;;) {
      const name = this.newId();
      if (!this.project.has('mobile/' + name + ext) && !this.project.has('story_content/' + name + ext)) return name;
    }
  }
  async addImageAsset(slideId, bytes, width, height, ext) {
    const rel = 'mobile/' + this.newAssetName(ext) + ext;
    await this.writeBinary(rel, bytes);
    const id = this.addAsset(rel, { imageType: 'normal', width, height, mobiledx: 0, mobiledy: 0, fileSize: bytes.length, maskref: String(this.data.assetLib.length) });
    this.registerSlideAsset(slideId, id);
    return { id, rel };
  }
  imageCommandset(w, h, imgW, imgH) {
    return {
      nodeType: 'g', className: 'eventable', children: [
        { nodeType: 'path', d: `M0,0L${w},0 ${w},${h} 0,${h}z`, id: 'path-' + this.newId(), fill: 'none' },
        { nodeType: 'image', transform: [{ type: 'scale', args: [w / imgW, h / imgH] }], id: 'image-' + this.newId(), 'data-original-image': '01', x: 0, y: 0, opacity: 1 },
      ],
    };
  }
  newCommandset(node) {
    const lib = this.paths.Lib;
    let i = 0;
    for (const k of Object.keys(lib)) { const n = +k.split('-')[1]; if (n >= i) i = n + 1; }
    lib['commandset-' + i] = node;
    this.markDirty('paths');
    return { l: 'Lib', i };
  }
  resizeImageShape(obj, w, h) {
    const img = obj.imagelib[0];
    obj.width = w; obj.height = h; obj.rotateXPos = w / 2; obj.rotateYPos = h / 2;
    obj.data.vectorData.right = w; obj.data.vectorData.bottom = h;
    obj.data.html5data.width = w; obj.data.html5data.height = h;
    obj.data.vectorData.pr = this.newCommandset(this.imageCommandset(w, h, img.width, img.height));
  }
  // mode.crop = {x, y, srcW, srcH}: keep the scale and shift so the remaining content stays in place.
  // mode.fit = 'width': keep the width, height from the new aspect ratio.
  replaceImage(slideId, oid, bytes, width, height, ext, mode) {
    return this.edit('Replace image', async () => {
      const { obj } = this.find(slideId, oid);
      if (!obj.imagelib || !obj.imagelib[0]) throw new Error('Not an image');
      const { id, rel } = await this.addImageAsset(slideId, bytes, width, height, ext);
      const img = obj.imagelib[0];
      img.assetId = id; img.url = rel.replace(/^mobile\//, 'story_content/'); img.width = width; img.height = height;
      let w = obj.width, h = obj.height;
      if (mode && mode.crop) {
        const sx = obj.width / mode.crop.srcW, sy = obj.height / mode.crop.srcH;
        obj.xPos = Math.round(obj.xPos + mode.crop.x * sx);
        obj.yPos = Math.round(obj.yPos + mode.crop.y * sy);
        w = Math.round(width * sx); h = Math.round(height * sy);
      } else if (mode && mode.fit === 'width') {
        h = Math.round(w * height / width);
      }
      this.resizeImageShape(obj, w, h);
      this.markDirty('slide:' + slideId);
    });
  }
  addImage(slideId, bytes, width, height, ext, opts) {
    return this.edit('Add image', async () => {
      const layer = this.slide(slideId).slideLayers[opts.layer || 0];
      const { id: assetId, rel } = await this.addImageAsset(slideId, bytes, width, height, ext);
      const w = Math.round(opts.w || width), h = Math.round(opts.h || height * (opts.w ? opts.w / width : 1));
      const id = this.newId();
      const obj = {
        kind: 'vectorshape', rotation: 0, accType: 'image', cliptobounds: false, defaultAction: '',
        imagelib: [{ kind: 'imagedata', assetId, id: '01', url: rel.replace(/^mobile\//, 'story_content/'), type: 'normal', altText: opts.alt || '', width, height, mobiledx: 0, mobiledy: 0 }],
        shapemaskId: '', xPos: Math.round(opts.x || 0), yPos: Math.round(opts.y || 0), tabIndex: this.nextTabIndex(layer), tabEnabled: true,
        referenceName: id, morphReferenceName: id, xOffset: 0, yOffset: 0, rotateXPos: w / 2, rotateYPos: h / 2,
        scaleX: 100, scaleY: 100, alpha: 100, depth: this.nextDepth(layer), scrolling: false, shuffleLock: false,
        data: {
          hotlinkId: '', accState: 0,
          vectorData: { left: 0, top: 0, right: w, bottom: h, altText: opts.alt || '', pngfb: false, pr: this.newCommandset(this.imageCommandset(w, h, width, height)) },
          html5data: { xPos: 0, yPos: 0, width: w, height: h, strokewidth: 0 },
        },
        width: w, height: h, resume: false, useHandCursor: true, id,
      };
      this.insertObject(layer, obj, opts);
      this.markDirty('slide:' + slideId);
      return id;
    });
  }
  nextDepth(layer) { let d = 0; this.walk(layer.objects, o => { if (o.depth > d) d = o.depth; }); return d + 1; }
  nextTabIndex(layer) { let d = -1; this.walk(layer.objects, o => { if (o.tabIndex > d) d = o.tabIndex; }); return d + 1; }
  insertObject(layer, obj, opts) {
    layer.objects.push(obj);
    const at = Math.max(0, Math.round(opts.showAt || 0));
    if (opts.fade) {
      obj.animations = [fadeAnimation(opts.fadeMs || 750)];
      this.tick(layer, at).actions.push({ kind: 'show', transition: 'custom', animationId: 'Entrance', reverse: false, objRef: { type: 'string', value: obj.id } });
    } else {
      this.tick(layer, at).actions.push({ kind: 'show', transition: 'appear', objRef: { type: 'string', value: obj.id } });
    }
    this.ensureDuration(layer, at + 500);
  }
  bringToFront(slideId, oid, dir) {
    return this.edit('Reorder', () => {
      const { obj, arr } = this.find(slideId, oid);
      const sorted = [...arr].sort((a, b) => a.depth - b.depth);
      const idx = sorted.indexOf(obj);
      const swapWith = dir === 'up' ? sorted[idx + 1] : dir === 'down' ? sorted[idx - 1] : null;
      if (dir === 'front') obj.depth = Math.max(...arr.map(o => o.depth)) + 1;
      else if (dir === 'back') { const min = Math.min(...arr.map(o => o.depth)); arr.forEach(o => { o.depth += 1; }); obj.depth = min; }
      else if (swapWith) { const d = obj.depth; obj.depth = swapWith.depth; swapWith.depth = d; }
      arr.sort((a, b) => a.depth - b.depth); // the player draws objects in array order
      this.markDirty('slide:' + slideId);
    });
  }

  // ---------- text ----------
  // layout = { text, lines:[{text,x,y}], style:{fontFamily,fontSizePx,color,bold,align}, box:{x,y,w,h} }
  buildText(obj, layout) {
    const st = layout.style;
    const fontPt = Math.round(st.fontSizePx * 0.75 * 100) / 100;
    const { list: svgFamily, weight } = fontStack(st.fontFamily, st.bold);
    const nodes = layout.lines.filter(l => l.text.length).map(l => ({
      nodeType: 'text', 'font-family': svgFamily, 'font-size': st.fontSizePx + 'px', fill: st.color, 'fill-opacity': 1,
      ...(weight ? { 'font-weight': weight } : {}),
      children: [{ nodeType: 'tspan', x: String(Math.round(l.x * 100) / 100), y: Math.round(l.y * 1000) / 1000, children: [l.text] }],
    }));
    const textCs = this.newCommandset({ nodeType: 'g', children: nodes });
    const w = Math.round(layout.box.w), h = Math.round(layout.box.h);
    const paragraphs = layout.text.split('\n');
    const tl = obj.textLib[0];
    const tmplSpan = tl.vartext.blocks[0].spans[0].style;
    const tmplBlock = tl.vartext.blocks[0].style;
    tl.vartext.blocks = paragraphs.map(p => ({
      spans: [{ text: p + '\n', style: { ...clone(tmplSpan), fontSize: fontPt, foregroundColor: st.color, linkColor: st.color, fontIsBold: !!st.bold } }],
      style: { ...clone(tmplBlock), justification: st.align || 'left' },
      runs: [{ idx: 0, len: p.length + 1, flowDirection: 'leftToRight', cursive: false }],
    }));
    tl.xPos = 0; tl.yPos = 0; tl.xAccOffset = 0; tl.yAccOffset = 0;
    tl.width = w; tl.height = h;
    tl.vectortext = { left: 0, top: 0, right: w, bottom: h, pngfb: false, pr: textCs };
    obj.width = w; obj.height = h; obj.rotateXPos = w / 2; obj.rotateYPos = h / 2;
    obj.data.vectorData.right = w; obj.data.vectorData.bottom = h;
    obj.data.vectorData.altText = layout.text;
    obj.data.html5data.width = w; obj.data.html5data.height = h;
    obj.data.vectorData.pr = this.newCommandset({
      nodeType: 'g', className: 'eventable', children: [
        { nodeType: 'g', id: 'shape-' + this.newId(), children: [{ nodeType: 'path', d: `M0,0L${w},0 ${w},${h} 0,${h}z`, id: 'path-' + this.newId(), fill: 'none' }] },
        { nodeType: 'g', id: 'shape-' + this.newId(), className: 'uneventable', children: [{ nodeType: 'use', transform: [{ type: 'rotate', args: [0] }], id: 'text-' + this.newId(), 'data-reference-type': 'text', 'data-reference-id': tl.id, 'data-shadow': false, 'data-rotation': 0, x: 0, y: 0 }] },
      ],
    });
    if (layout.box.x != null) obj.xPos = Math.round(layout.box.x);
    if (layout.box.y != null) obj.yPos = Math.round(layout.box.y);
  }
  setText(slideId, oid, layout) {
    return this.edit('Edit text', () => {
      const { obj } = this.find(slideId, oid);
      if (!obj.textLib || !obj.textLib[0]) throw new Error('Object has no text');
      this.buildText(obj, layout);
      this.markDirty('slide:' + slideId);
    });
  }
  addText(slideId, layout, opts) {
    return this.edit('Add text', () => {
      const layer = this.slide(slideId).slideLayers[opts.layer || 0];
      const tmpl = this.find(layout.template.slide, layout.template.id).obj;
      const id = this.newId();
      const obj = clone(tmpl);
      delete obj.objects; delete obj.animations; delete obj.events;
      obj.id = id; obj.referenceName = id; obj.morphReferenceName = id;
      obj.textLib = [clone(tmpl.textLib[0])];
      obj.textLib[0].uniqueId = id + '_' + randomHex(4);
      obj.textLib[0].linkId = 'txt__default_' + id;
      obj.textLib[0].textLibItemId = id;
      obj.depth = this.nextDepth(layer);
      obj.tabIndex = this.nextTabIndex(layer);
      obj.data = { hotlinkId: '', accState: 0, vectorData: { left: 0, top: 0, right: 0, bottom: 0, altText: '', pngfb: false }, html5data: { xPos: 0, yPos: 0, width: 0, height: 0, strokewidth: 0 } };
      this.buildText(obj, layout);
      this.insertObject(layer, obj, opts);
      this.markDirty('slide:' + slideId);
      return id;
    });
  }
  addLine(slideId, opts) {
    return this.edit('Add line', () => {
      const layer = this.slide(slideId).slideLayers[opts.layer || 0];
      const id = this.newId();
      const w = Math.max(1, Math.round(opts.w)), h = Math.max(1, Math.round(opts.h || opts.thickness || 2));
      const t = opts.thickness || 2;
      const cs = this.newCommandset({ nodeType: 'g', className: 'eventable', children: [
        { nodeType: 'path', d: `M0,${h / 2}L${w},${h / 2}`, id: 'path-' + this.newId(), fill: 'none', stroke: opts.color || '#7C272F', 'stroke-width': t, 'stroke-opacity': 1, 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter' },
      ] });
      const obj = {
        kind: 'vectorshape', rotation: 0, accType: 'image', cliptobounds: false, defaultAction: '', shapemaskId: '',
        xPos: Math.round(opts.x), yPos: Math.round(opts.y), tabIndex: this.nextTabIndex(layer), tabEnabled: false,
        referenceName: id, morphReferenceName: id, xOffset: 0, yOffset: 0, rotateXPos: w / 2, rotateYPos: h / 2,
        scaleX: 100, scaleY: 100, alpha: 100, depth: this.nextDepth(layer), scrolling: false, shuffleLock: false,
        data: { hotlinkId: '', accState: 0, vectorData: { left: 0, top: 0, right: w, bottom: h, altText: opts.alt || 'Line', pngfb: false, pr: cs }, html5data: { xPos: 0, yPos: 0, width: w, height: h, strokewidth: t } },
        width: w, height: h, resume: false, useHandCursor: true, id,
      };
      this.insertObject(layer, obj, opts);
      this.markDirty('slide:' + slideId);
      return id;
    });
  }

  // ---------- audio ----------
  swapAudio(slideA, slideB) {
    return this.edit('Swap audio', () => {
      const A = this.slide(slideA).slideLayers[0], B = this.slide(slideB).slideLayers[0];
      if (!(A.audiolib || []).length || !(B.audiolib || []).length) throw new Error('Both slides need audio');
      const a = A.audiolib[0], b = B.audiolib[0];
      const ta = a.assetId; a.assetId = b.assetId; b.assetId = ta;
      // keep each slide long enough for its new narration (new audio + the old tail)
      const da = (this.asset(a.assetId) || {}).duration || 0, db = (this.asset(b.assetId) || {}).duration || 0;
      const tailA = Math.max(500, A.timeline.duration - db);
      const tailB = Math.max(500, B.timeline.duration - da);
      A.timeline.duration = Math.ceil((da + tailA) / 250) * 250;
      B.timeline.duration = Math.ceil((db + tailB) / 250) * 250;
      this.registerSlideAsset(slideA, a.assetId); this.registerSlideAsset(slideB, b.assetId);
      this.markDirty('slide:' + slideA); this.markDirty('slide:' + slideB);
    });
  }
  replaceAudio(slideId, audioId, bytes, durationMs) {
    return this.edit('Replace audio', async () => {
      const s = this.slide(slideId);
      let au = null, layer = null;
      for (const L of s.slideLayers) for (const a of L.audiolib || []) if (a.id === audioId) { au = a; layer = L; }
      if (!au) throw new Error('Audio not found');
      const rel = 'story_content/' + this.newAssetName('.mp3') + '_44100_48_0.mp3';
      await this.writeBinary(rel, bytes);
      au.assetId = this.addAsset(rel, { width: 0, height: 0, duration: Math.round(durationMs), fileSize: bytes.length });
      this.registerSlideAsset(slideId, au.assetId);
      this.ensureDuration(layer, durationMs + 500);
      this.markDirty('slide:' + slideId);
    });
  }
  setAudioStart(slideId, audioId, ms) {
    return this.edit('Audio start', () => {
      const s = this.slide(slideId);
      for (const L of s.slideLayers) if ((L.audiolib || []).some(a => a.id === audioId)) {
        const moved = [];
        for (const ev of this.showEvents(L)) {
          if (ev.kind !== 'ontimelinetick') continue;
          ev.actions = ev.actions.filter(a => { if (a.objRef && a.objRef.value === audioId && /^media_|^set_volume/.test(a.kind)) { moved.push(a); return false; } return true; });
        }
        this.tick(L, Math.round(ms)).actions.push(...moved);
        this.pruneTicks(L);
        this.markDirty('slide:' + slideId);
      }
    });
  }

  // ---------- video ----------
  videoInfo(slideId, oid) {
    const { obj, layer } = this.find(slideId, oid);
    if (obj.kind !== 'video') throw new Error('Not a video');
    return { obj, layer, asset: this.asset(obj.data.videodata.assetId) };
  }
  // holds: [{at, dur}] in ms of the ORIGINAL video; cutAt: optional end point (ms of the original).
  // The video is rebuilt from the original file each time (frames are copied, not re-encoded).
  setVideoHolds(slideId, oid, holds, cutAt) {
    return this.edit('Video timing', async () => {
      const { asset, layer } = this.videoInfo(slideId, oid);
      const rel = asset.url;
      const origRel = META_DIR + '/originals/' + rel;
      if (!this.project.has(origRel)) await this.writeBinary(origRel, await this.project.readBytes(rel));
      const meta = this.readMeta('videos.json', {});
      const origDuration = (meta[rel] && meta[rel].origDuration) || asset.duration;
      const cut = cutAt && cutAt > 0 && cutAt < origDuration ? Math.round(cutAt) : null;
      const clean = (holds || []).map(h => ({ at: Math.max(0, Math.round(h.at)), dur: Math.max(0, Math.round(h.dur)) }))
        .filter(h => h.dur > 0 && h.at < (cut || origDuration)).sort((a, b) => a.at - b.at);
      const src = await this.project.readBytes(origRel);
      const bytes = clean.length || cut ? retimeMp4(src, clean, cut).bytes : src;
      await this.writeBinary(rel, bytes);
      asset.duration = (cut || origDuration) + clean.reduce((s, h) => s + h.dur, 0);
      asset.fileSize = bytes.length;
      meta[rel] = { origDuration, holds: clean, cutAt: cut };
      await this.writeMeta('videos.json', meta);
      this.ensureDuration(layer, asset.duration + 250);
      this.markDirty('data'); this.markDirty('slide:' + slideId);
    });
  }

  // ---------- web objects ----------
  webObjectFile(slideId, oid) {
    const { obj } = this.find(slideId, oid);
    if (obj.kind !== 'webobject') throw new Error('Not a web object');
    return obj.html5Url || obj.url;
  }
  readWebObject(slideId, oid) {
    const rel = this.webObjectFile(slideId, oid);
    const images = [];
    const light = this.project.readText(rel).replace(/data:(image\/[a-z+]+);base64,([A-Za-z0-9+/=]+)/g, (m, mime, b64) => {
      const i = images.length;
      images.push({ index: i, mime, bytes: Math.round(b64.length * 3 / 4) });
      return `data:${mime};base64,@@IMAGE_${i}@@`;
    });
    return { file: rel, html: light, images };
  }
  webObjectImage(slideId, oid, index) {
    const html = this.project.readText(this.webObjectFile(slideId, oid));
    const m = [...html.matchAll(/data:(image\/[a-z+]+);base64,([A-Za-z0-9+/=]+)/g)][index];
    if (!m) throw new Error('No such image');
    return { mime: m[1], bytes: base64ToBytes(m[2]) };
  }
  writeWebObject(slideId, oid, lightHtml, replacedImages = {}) {
    return this.edit('Edit web object', async () => {
      const rel = this.webObjectFile(slideId, oid);
      const orig = this.project.readText(rel);
      const blobs = [...orig.matchAll(/data:(image\/[a-z+]+);base64,([A-Za-z0-9+/=]+)/g)].map(m => ({ mime: m[1], b64: m[2] }));
      const html = lightHtml.replace(/data:(image\/[a-z+]+);base64,@@IMAGE_(\d+)@@/g, (m, mime, i) => {
        const r = replacedImages[i];
        if (r) return `data:${r.mime};base64,${r.b64}`;
        const b = blobs[+i];
        if (!b) throw new Error('Unknown image placeholder ' + i);
        return `data:${b.mime};base64,${b.b64}`;
      });
      await this.writeText(rel, html);
    });
  }
  replaceWebObjectImage(slideId, oid, index, mime, bytes) {
    const cur = this.readWebObject(slideId, oid);
    const html = cur.html.replace(new RegExp(`data:image/[a-z+]+;base64,@@IMAGE_${index}@@`), `data:${mime};base64,@@IMAGE_${index}@@`);
    return this.writeWebObject(slideId, oid, html, { [index]: { mime, b64: bytesToBase64(bytes) } });
  }

  // ---------- preview & export ----------
  // Patched copies for the player preview: start at a slide, skip the resume prompt and saved progress.
  previewFiles(slideId) {
    const keep = 'scorm-editor:';
    const reset = `<script>try{for(var i=localStorage.length-1;i>=0;i--){var k=localStorage.key(i);if(k&&k.indexOf('${keep}')!==0)localStorage.removeItem(k);}sessionStorage.clear();}catch(e){}</script>`;
    const files = { 'story.html': this.project.readText('story.html').replace(/<head>/i, '<head>' + reset) };
    const data = clone(this.data);
    if (slideId !== 'start') {
      for (const sc of data.scenes) if (sc.slides.some(s => s.id === slideId)) { sc.startingSlide = '_player.' + sc.id + '.' + slideId; data.entryPoint = '_player.' + sc.id; }
    }
    if (data.resume) data.resume.prompt = false;
    files[DATA] = serialize('data', data);
    return files;
  }
  manifestXml(files) {
    const rel = 'imsmanifest.xml';
    if (!this.project.has(rel)) return null;
    const xml = this.project.readText(rel);
    const m = xml.match(/([ \t]*)<file href="[^"]*" \/>/);
    if (!m) return null;
    const listed = files.filter(f => !/^(imsmanifest\.xml|[^/]+\.xsd)$/.test(f));
    const block = listed.map(f => `${m[1]}<file href="${f.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}" />`).join('\n');
    return xml.replace(/([ \t]*<file href="[^"]*" \/>\r?\n?)+/, block + '\n');
  }
  // paths.js without the vector commandsets no slide references any more (left over by edits).
  compactPaths(files) {
    const refs = new Set();
    for (const f of files) {
      if (!/^html5\/data\/js\/.*\.js$/.test(f) || f === PATHS) continue;
      for (const m of this.project.readText(f).matchAll(/\\?"l\\?":\\?"Lib\\?",\\?"i\\?":(\d+)/g)) refs.add(+m[1]);
    }
    const data = clone(this.paths);
    let removed = 0;
    for (const k of Object.keys(data.Lib)) if (!refs.has(+k.split('-')[1])) { delete data.Lib[k]; removed++; }
    return { text: serialize('paths', data), removed };
  }
  async exportZip(onProgress) {
    await this.queue;
    const files = this.project.list().filter(f => !f.startsWith(META_DIR + '/'));
    const manifest = this.manifestXml(files);
    const compact = this.compactPaths(files);
    const enc = new TextEncoder();
    const entries = [];
    for (const f of files) {
      let data;
      if (f === PATHS) data = enc.encode(compact.text);
      else if (f === 'imsmanifest.xml' && manifest) data = enc.encode(manifest);
      else data = await this.project.readBytes(f);
      entries.push({ name: f, data });
    }
    const blob = await writeZip(entries, onProgress);
    return { blob, count: entries.length, removedPaths: compact.removed };
  }
}

// Storyline embeds font *subsets* ("Arial Charset1_ 5loikh98EE97389"). New text may need glyphs that are
// not in the subset, so always fall back to the real system font. Bold subsets are declared as regular
// faces, so bold text uses the system font with font-weight=bold to avoid synthetic double-bold.
// Returns { list } for the player (it expects an ARRAY of family names to build a fallback chain;
// a plain string is treated as one quoted family name) and { family } as a CSS string for the editor.
export function fontStack(family, bold) {
  const f = Array.isArray(family) ? String(family[0]) : String(family || 'Arial').split(',')[0].replace(/["']/g, '').trim();
  const m = /^(.*?)(Bold)? Chars/.exec(f);
  const base = m ? m[1].trim() : f;
  const isBoldSubset = !!(m && m[2]);
  const tail = /trebuchet|segoe|calibri|open sans/i.test(base) ? ['Arial', 'sans-serif'] : ['Arial', 'Helvetica', 'sans-serif'];
  const heavy = !!(bold || isBoldSubset);
  const list = [...new Set([...(m && !heavy ? [f] : []), base, ...tail])];
  return { list, family: list.map(x => (x === 'sans-serif' ? x : `"${x}"`)).join(', '), weight: heavy ? 'bold' : null };
}

function fadeAnimation(ms) {
  return {
    kind: 'animation', id: 'Entrance', duration: ms, hidetextatstart: true, animateshapewithtext: false,
    tweens: [{ kind: 'tween', time: 0, duration: ms, alpha: { path: [{ kind: 'segment', start: '0', dstart: '0', end: '100', dend: '0' }], duration: ms, easing: 'linear', easingdir: 'easein' } }],
  };
}
