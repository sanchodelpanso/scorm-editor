// Simple raster image editor: select a rectangle, then crop / fill / move it.
import { h, modal, loadImage, toast } from './util.js';

export function openImageTool({ src, mime = 'image/png', title = 'Edit image' }) {
  return new Promise(async resolve => {
    let img;
    try { img = await loadImage(src); } catch (e) { toast(e.message, true); return resolve(null); }
    const canvas = h('canvas');
    canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const srcW = canvas.width, srcH = canvas.height;
    let crop = { x: 0, y: 0 };           // offset of current canvas within the original image
    const history = [];
    let sel = null;                       // {x,y,w,h} in canvas px
    let mode = 'select';                  // select | pick
    let resolved = false;

    const selEl = h('div', { class: 'sel', style: { display: 'none' } });
    const wrap = h('div', { class: 'canvas-wrap' }, canvas, selEl);
    const info = h('div', { class: 'hint' });
    const fillColor = h('input', { type: 'color', value: '#ffffff' });
    const fillTransparent = h('input', { type: 'checkbox' });
    const dx = h('input', { type: 'number', value: '0' });
    const dy = h('input', { type: 'number', value: '0' });
    const centerX = h('input', { type: 'number', value: String(Math.round(srcW / 2)) });

    function snapshot() { history.push({ data: ctx.getImageData(0, 0, canvas.width, canvas.height), crop: { ...crop } }); if (history.length > 30) history.shift(); }
    function restore() {
      const s = history.pop(); if (!s) return;
      canvas.width = s.data.width; canvas.height = s.data.height;
      ctx.putImageData(s.data, 0, 0); crop = s.crop; setSel(null);
    }
    function scale() { const r = canvas.getBoundingClientRect(); return r.width / canvas.width; }
    function setSel(s) {
      sel = s;
      if (!s) { selEl.style.display = 'none'; info.textContent = `Image ${canvas.width}×${canvas.height}px. Drag on the image to select an area.`; return; }
      const k = scale(), cr = canvas.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
      Object.assign(selEl.style, { display: 'block', left: (cr.left - wr.left + s.x * k) + 'px', top: (cr.top - wr.top + s.y * k) + 'px', width: s.w * k + 'px', height: s.h * k + 'px' });
      info.textContent = `Selection x ${s.x}, y ${s.y}, ${s.w}×${s.h}px (center x ${Math.round(s.x + s.w / 2)})`;
    }
    function toCanvas(e) {
      const r = canvas.getBoundingClientRect(), k = canvas.width / r.width;
      return { x: Math.max(0, Math.min(canvas.width, Math.round((e.clientX - r.left) * k))), y: Math.max(0, Math.min(canvas.height, Math.round((e.clientY - r.top) * k))) };
    }
    canvas.addEventListener('pointerdown', e => {
      const p0 = toCanvas(e);
      if (mode === 'pick') {
        const d = ctx.getImageData(p0.x, p0.y, 1, 1).data;
        fillColor.value = '#' + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join('');
        fillTransparent.checked = d[3] < 128;
        mode = 'select'; canvas.style.cursor = 'crosshair';
        return;
      }
      const move = ev => {
        const p = toCanvas(ev);
        setSel({ x: Math.min(p0.x, p.x), y: Math.min(p0.y, p.y), w: Math.abs(p.x - p0.x), h: Math.abs(p.y - p0.y) });
      };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); if (sel && (sel.w < 2 || sel.h < 2)) setSel(null); };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });

    function needSel() { if (!sel) { toast('Select an area first (drag on the image).', true); return false; } return true; }
    function doCrop() {
      if (!needSel()) return;
      snapshot();
      const d = ctx.getImageData(sel.x, sel.y, sel.w, sel.h);
      canvas.width = sel.w; canvas.height = sel.h;
      ctx.putImageData(d, 0, 0);
      crop = { x: crop.x + sel.x, y: crop.y + sel.y };
      setSel(null);
    }
    function paint(r) {
      if (fillTransparent.checked) ctx.clearRect(r.x, r.y, r.w, r.h);
      else { ctx.fillStyle = fillColor.value; ctx.fillRect(r.x, r.y, r.w, r.h); }
    }
    function doFill() { if (!needSel()) return; snapshot(); paint(sel); }
    function doMove(ddx, ddy) {
      if (!needSel()) return;
      snapshot();
      const piece = ctx.getImageData(sel.x, sel.y, sel.w, sel.h);
      paint(sel);
      const tmp = h('canvas'); tmp.width = sel.w; tmp.height = sel.h; tmp.getContext('2d').putImageData(piece, 0, 0);
      ctx.drawImage(tmp, sel.x + ddx, sel.y + ddy);
      setSel({ ...sel, x: sel.x + ddx, y: sel.y + ddy });
    }

    const side = h('div', { class: 'side' },
      h('section', {}, h('h5', {}, '1. Select'), h('div', { class: 'hint' }, 'Drag a rectangle on the image.'), info),
      h('section', {}, h('h5', {}, 'Crop'),
        h('div', { class: 'hint' }, 'Keep only the selection. On the slide, the remaining picture stays where it was.'),
        h('button', { onclick: doCrop }, 'Crop to selection')),
      h('section', {}, h('h5', {}, 'Fill / erase'),
        h('div', { class: 'field' }, fillColor, h('button', { class: 'small', onclick: () => { mode = 'pick'; canvas.style.cursor = 'copy'; toast('Click the image to pick a colour'); } }, 'Pick colour'),
          h('label', { class: 'check' }, fillTransparent, 'transparent')),
        h('button', { onclick: doFill }, 'Fill selection')),
      h('section', {}, h('h5', {}, 'Move selection'),
        h('div', { class: 'hint' }, 'Moves the selected pixels; the hole is filled with the colour above.'),
        h('div', { class: 'field' }, 'dx', dx, 'dy', dy),
        h('button', { onclick: () => doMove(+dx.value || 0, +dy.value || 0) }, 'Move'),
        h('div', { class: 'field', style: { marginTop: '8px' } }, 'Center on x =', centerX),
        h('button', { onclick: () => { if (needSel()) doMove(Math.round(+centerX.value - (sel.x + sel.w / 2)), 0); } }, 'Center horizontally')),
      h('button', { onclick: restore }, '↶ Undo last step'));

    modal({
      title, width: '1220px',
      body: h('div', { class: 'imgtool' }, wrap, side),
      buttons: [
        { label: 'Cancel' },
        {
          label: 'Save image', primary: true, onClick: async close => {
            const type = /jpe?g/.test(mime) ? 'image/jpeg' : 'image/png';
            const blob = await new Promise(r => canvas.toBlob(r, type, 0.92));
            resolved = true;
            resolve({ blob, type, width: canvas.width, height: canvas.height, crop: (crop.x || crop.y || canvas.width !== srcW || canvas.height !== srcH) ? { x: crop.x, y: crop.y, srcW, srcH } : null });
            close();
          },
        },
      ],
      onClose: () => { if (!resolved) resolve(null); },
    });
    requestAnimationFrame(() => setSel(null));
  });
}
