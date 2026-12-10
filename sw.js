// Service worker: serves the course files stored in this browser (Cache Storage, one cache per project)
//   vfs/<project>/<path>                 the project's files (editor stage, audio, video, web objects)
//   preview/<project>/<slide>/<path>     same files for the Storyline player, with a few patched copies
// Supports HTTP Range requests, which audio/video elements rely on.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('message', e => { if (e.data === 'claim') e.waitUntil(self.clients.claim()); });

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' && req.method !== 'HEAD') return;
  const url = new URL(req.url);
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const rest = url.pathname.slice(scope.pathname.length);
  let m;
  if ((m = /^vfs\/([^/]+)\/(.+)$/.exec(rest))) e.respondWith(serve(req, m[1], null, m[2]));
  else if ((m = /^preview\/([^/]+)\/([^/]+)\/(.+)$/.exec(rest))) e.respondWith(serve(req, m[1], m[2], m[3]));
});

// Same encoding the page uses for cache keys (encodeURIComponent per path segment).
function canonical(path) { return path.split('/').map(s => encodeURIComponent(decodeURIComponent(s))).join('/'); }

async function serve(req, project, slide, path) {
  let rel, id, sl;
  try { rel = canonical(path); id = canonical(project); sl = slide && canonical(slide); }
  catch { return new Response('Bad path', { status: 400 }); }
  const cache = await caches.open('scorm-project-' + decodeURIComponent(id));
  const scope = self.registration.scope;
  let res = null;
  if (sl) res = await cache.match(`${scope}preview/${id}/${sl}/${rel}`);
  if (!res) res = await cache.match(`${scope}vfs/${id}/${rel}`);
  if (!res) return new Response('Not found in this project: ' + decodeURIComponent(rel), { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  return ranged(req, res);
}

async function ranged(req, res) {
  const blob = await res.blob();
  const headers = { 'Content-Type': res.headers.get('Content-Type') || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  const range = req.headers.get('Range');
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (m && (m[1] || m[2])) {
    const size = blob.size;
    const start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
    const end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    return new Response(blob.slice(start, end + 1), { status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) } });
  }
  return new Response(blob, { status: 200, headers: { ...headers, 'Content-Length': String(blob.size) } });
}
