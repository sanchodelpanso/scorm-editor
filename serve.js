// Local web server for trying the editor on this computer (GitHub Pages serves the same files online).
// Serves only the editor's own files, never the course zips or other files in this folder.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4321;
// Optional sub-path, e.g. BASE=/scorm-editor/ to try it the way GitHub Pages serves a project site.
const BASE = (process.env.BASE || '/').replace(/\/?$/, '/');
const ALLOWED = /^\/(index\.html|style\.css|sw\.js|js\/[\w-]+\.js)$/;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  if (p + '/' === BASE) { res.writeHead(301, { Location: BASE }); return res.end(); }
  if (!p.startsWith(BASE)) { res.writeHead(404); return res.end('Not found'); }
  p = '/' + p.slice(BASE.length);
  if (p === '/') p = '/index.html';
  if (!ALLOWED.test(p)) {
    // vfs/ and preview/ URLs are answered by the service worker; reaching here means it is not active yet.
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  fs.readFile(path.join(ROOT, p), (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)], 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}).listen(PORT, '127.0.0.1', () => console.log(`SCORM Editor: http://localhost:${PORT}${BASE}`));
