// Shared helpers: file URLs, DOM, modals, toasts.

// URL of a course file (served by the service worker from browser storage). Set by app.js per project.
export let fileUrl = rel => rel;
export function setFileUrl(fn) { fileUrl = fn; }

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
export const $ = (sel, root = document) => root.querySelector(sel);

export function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
export function fmtMs(ms) {
  if (ms == null || isNaN(ms)) return '–';
  const s = ms / 1000;
  const m = Math.floor(s / 60);
  return (m ? m + ':' + String((s - m * 60).toFixed(2)).padStart(5, '0') : s.toFixed(2)) + 's';
}
export function shortLabel(s, n = 48) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

let toastTimer;
export function toast(msg, isError) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const t = h('div', { class: 'toast' + (isError ? ' error' : '') }, msg);
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), isError ? 7000 : 3000);
}

// modal({title, body: Node, buttons:[{label, primary, danger, onClick(close) -> bool|Promise}], width})
export function modal({ title, body, buttons = [], width, onClose }) {
  const root = document.getElementById('modal-root');
  const back = h('div', { class: 'modal-backdrop' });
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); onClose && onClose(); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  const foot = h('div', { class: 'modal-foot' });
  for (const b of buttons) {
    if (b.spacer) { foot.append(h('div', { class: 'spacer' })); continue; }
    if (b.node) { foot.append(b.node); continue; }
    const btn = h('button', { class: (b.primary ? 'primary' : '') + (b.danger ? ' danger' : '') }, b.label);
    btn.addEventListener('click', async () => {
      if (!b.onClick) return close();
      btn.disabled = true;
      try { const keep = await b.onClick(close); if (keep === false) return; }
      catch (e) { toast(e.message, true); }
      finally { btn.disabled = false; }
    });
    foot.append(btn);
  }
  const box = h('div', { class: 'modal', style: width ? { width } : {} },
    h('div', { class: 'modal-head' }, title, h('div', { class: 'spacer' }), h('button', { class: 'small', onclick: close }, '✕')),
    h('div', { class: 'modal-body' }, body),
    buttons.length ? foot : null);
  back.append(box);
  back.addEventListener('mousedown', e => { if (e.target === back) back.dataset.down = '1'; });
  back.addEventListener('mouseup', e => { if (e.target === back && back.dataset.down) close(); delete back.dataset.down; });
  root.append(back);
  return { close, el: box };
}

export function confirmDialog(title, text, okLabel = 'OK', danger) {
  return new Promise(resolve => {
    let done = false;
    const m = modal({
      title, body: h('div', { style: { maxWidth: '460px', lineHeight: 1.5 } }, text),
      buttons: [
        { label: 'Cancel', onClick: close => { done = true; resolve(false); close(); } },
        { label: okLabel, primary: !danger, danger, onClick: close => { done = true; resolve(true); close(); } },
      ],
      onClose: () => { if (!done) resolve(false); },
    });
    return m;
  });
}

export function pickFile(accept) {
  return new Promise(resolve => {
    const inp = h('input', { type: 'file', accept, style: { display: 'none' } });
    inp.addEventListener('change', () => { resolve(inp.files[0] || null); inp.remove(); });
    document.body.append(inp);
    inp.click();
  });
}
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load image ' + src));
    img.src = src;
  });
}
export async function imageSize(blob) {
  const url = URL.createObjectURL(blob);
  try { const img = await loadImage(url); return { width: img.naturalWidth, height: img.naturalHeight }; }
  finally { URL.revokeObjectURL(url); }
}
