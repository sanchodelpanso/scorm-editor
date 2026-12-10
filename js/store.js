// Projects live only in this browser. Each project's files are kept in Cache Storage (one cache per
// project). The service worker (sw.js) serves them under vfs/<project>/… to the editor and under
// preview/<project>/<slide>/… to the real Storyline player. Nothing is uploaded anywhere.
import { readZip } from './zip.js';

const LIST_KEY = 'scorm-editor:projects';
const CURRENT_KEY = 'scorm-editor:current';
const TEXT = /\.(js|json|html?|xml|xsd|css|txt|svg)$/i;
const BASE = new URL('./', location.href);

const MIME = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json', xml: 'application/xml', xsd: 'application/xml',
  txt: 'text/plain; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'video/mp4', woff: 'font/woff',
  woff2: 'font/woff2', ttf: 'font/ttf', ico: 'image/x-icon', pdf: 'application/pdf', swf: 'application/x-shockwave-flash',
};
export function mimeOf(rel) { return MIME[(rel.split('.').pop() || '').toLowerCase()] || 'application/octet-stream'; }
export const encodePath = rel => rel.split('/').map(encodeURIComponent).join('/');
const cacheName = id => 'scorm-project-' + id;
const fileKey = (id, rel) => new URL(`vfs/${id}/${encodePath(rel)}`, BASE).href;
const decodeText = buf => new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf);
const response = (body, rel) => new Response(new Blob([body], { type: mimeOf(rel) }), { headers: { 'Content-Type': mimeOf(rel) } });

export function listProjects() {
  try { return JSON.parse(localStorage.getItem(LIST_KEY)) || []; } catch { return []; }
}
function saveList(list) { localStorage.setItem(LIST_KEY, JSON.stringify(list)); }
function touch(meta) { saveList([meta, ...listProjects().filter(x => x.id !== meta.id)]); localStorage.setItem(CURRENT_KEY, meta.id); }
export function lastProjectId() { return localStorage.getItem(CURRENT_KEY); }
export function forgetCurrent() { localStorage.removeItem(CURRENT_KEY); }

function slug(name) {
  return name.replace(/\.zip$/i, '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'course';
}

export async function deleteProject(id) {
  await caches.delete(cacheName(id));
  saveList(listProjects().filter(x => x.id !== id));
  if (lastProjectId() === id) forgetCurrent();
}

export async function storageInfo() {
  try { const e = await navigator.storage.estimate(); return { used: e.usage || 0, quota: e.quota || 0 }; } catch { return null; }
}

export class Project {
  constructor(meta, cache) {
    this.id = meta.id;
    this.name = meta.name;
    this.meta = meta;
    this.cache = cache;
    this.paths = new Set();
    this.texts = new Map();
    this.versions = new Map();
  }

  // Unpack a Storyline SCORM zip (File/Blob) into a new project.
  static async fromZip(file, onProgress) {
    const entries = readZip(await file.arrayBuffer());
    const usable = entries.filter(e => !e.isDir && !e.name.startsWith('__MACOSX/') && !/(^|\/)\.DS_Store$/.test(e.name));
    const dataEntry = usable.find(e => /(^|\/)html5\/data\/js\/data\.js$/.test(e.name));
    if (!dataEntry) throw new Error('This zip is not an Articulate Storyline HTML5 package (html5/data/js/data.js is missing).');
    const prefix = dataEntry.name.slice(0, dataEntry.name.length - 'html5/data/js/data.js'.length);
    const id = slug(file.name) + '-' + Date.now().toString(36);
    const meta = { id, name: file.name, created: Date.now(), size: file.size };
    const cache = await caches.open(cacheName(id));
    const p = new Project(meta, cache);
    const list = usable.filter(e => e.name.startsWith(prefix));
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch { /* optional */ }
    try {
      let done = 0;
      const queue = [...list];
      const worker = async () => {
        while (queue.length) {
          const e = queue.shift();
          const rel = e.name.slice(prefix.length);
          if (!rel || rel.split('/').some(s => s === '..' || s === '.' || s === '')) continue;
          await p.put(rel, await e.data());
          onProgress && onProgress(++done, list.length);
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    } catch (err) {
      await caches.delete(cacheName(id));
      throw err.name === 'QuotaExceededError' ? new Error('The browser has no storage space left for this course. Remove other projects and try again.') : err;
    }
    touch(meta);
    return p;
  }

  static async open(id) {
    const meta = listProjects().find(x => x.id === id);
    if (!meta) throw new Error('Project not found.');
    if (!(await caches.has(cacheName(id)))) {
      saveList(listProjects().filter(x => x.id !== id));
      throw new Error(`The files of “${meta.name}” are no longer in this browser's storage. Drop the zip again.`);
    }
    const cache = await caches.open(cacheName(id));
    const p = new Project(meta, cache);
    const prefix = new URL(`vfs/${id}/`, BASE).href;
    const reqs = (await cache.keys()).filter(r => r.url.startsWith(prefix));
    await Promise.all(reqs.map(async req => {
      const rel = req.url.slice(prefix.length).split('/').map(decodeURIComponent).join('/');
      p.paths.add(rel);
      if (TEXT.test(rel)) p.texts.set(rel, decodeText(await (await cache.match(req)).arrayBuffer()));
    }));
    if (!p.has('html5/data/js/data.js')) throw new Error(`The stored files of “${meta.name}” are incomplete. Drop the zip again.`);
    touch(meta);
    return p;
  }

  has(rel) { return this.paths.has(rel); }
  list() { return [...this.paths].sort(); }
  readText(rel) {
    if (this.texts.has(rel)) return this.texts.get(rel);
    throw new Error('Missing file: ' + rel);
  }
  async readBytes(rel) {
    const r = await this.cache.match(fileKey(this.id, rel));
    if (!r) throw new Error('Missing file: ' + rel);
    return new Uint8Array(await r.arrayBuffer());
  }
  async put(rel, bytes) {
    await this.cache.put(fileKey(this.id, rel), response(bytes, rel));
    this.paths.add(rel);
    if (TEXT.test(rel)) this.texts.set(rel, decodeText(bytes));
  }
  async write(rel, data) {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    await this.cache.put(fileKey(this.id, rel), response(bytes, rel));
    this.paths.add(rel);
    if (TEXT.test(rel)) this.texts.set(rel, typeof data === 'string' ? data : decodeText(bytes));
    this.versions.set(rel, (this.versions.get(rel) || 0) + 1);
  }
  async remove(rel) {
    await this.cache.delete(fileKey(this.id, rel));
    this.paths.delete(rel);
    this.texts.delete(rel);
    this.versions.set(rel, (this.versions.get(rel) || 0) + 1);
  }
  // URL the page can load the file from (served by sw.js); changes after every write so nothing stale is shown.
  url(rel) {
    const v = this.versions.get(rel);
    return `vfs/${this.id}/${encodePath(rel)}` + (v ? `?v=${v}` : '');
  }
  // Patched copies of a few files for the player preview; everything else falls through to the project files.
  async preparePreview(slideId, files) {
    const prefix = new URL(`preview/${this.id}/`, BASE).href;
    for (const req of await this.cache.keys()) if (req.url.startsWith(prefix)) await this.cache.delete(req);
    const slide = encodeURIComponent(slideId);
    for (const [rel, text] of Object.entries(files)) {
      await this.cache.put(new URL(`preview/${this.id}/${slide}/${encodePath(rel)}`, BASE).href, response(new TextEncoder().encode(text), rel));
    }
    return `preview/${this.id}/${slide}/story.html`;
  }
}
