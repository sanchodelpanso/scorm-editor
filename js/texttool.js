// Text editing: wraps text with the course's embedded fonts and produces line positions for the player's SVG.
import { h, modal } from './util.js';

const NS = 'http://www.w3.org/2000/svg';
const PAD_X = 10, PAD_Y = 5;

// Same rules as fontStack() in course.js.
export function fontStack(family, bold) {
  const f = Array.isArray(family) ? String(family[0]) : String(family || 'Arial').split(',')[0].replace(/["']/g, '').trim();
  const m = /^(.*?)(Bold)? Chars/.exec(f);
  const base = m ? m[1].trim() : f;
  const isBoldSubset = !!(m && m[2]);
  const tail = /trebuchet|segoe|calibri|open sans/i.test(base) ? ['Arial', 'sans-serif'] : ['Arial', 'Helvetica', 'sans-serif'];
  const heavy = !!(bold || isBoldSubset);
  const list = [...new Set([...(m && !heavy ? [f] : []), base, ...tail])];
  return { family: list.map(x => (x === 'sans-serif' ? x : `"${x}"`)).join(', '), weight: heavy ? 'bold' : 'normal' };
}

const measureCtx = document.createElement('canvas').getContext('2d');

export async function layoutText({ text, style, box, lineHeight = 1.15 }) {
  const { family, weight } = fontStack(style.fontFamily, style.bold);
  const size = style.fontSizePx;
  const font = `${weight} ${size}px ${family}`;
  try { await document.fonts.load(font, text || 'A'); } catch { /* ignore */ }
  measureCtx.font = font;
  const metrics = measureCtx.measureText('ÁÉgjpqy');
  const ascent = metrics.fontBoundingBoxAscent || size * 0.905;
  const lh = size * lineHeight;
  const maxW = box.w - 2 * PAD_X;
  const lines = [];
  for (const para of String(text).split('\n')) {
    const words = para.split(/(\s+)/);
    let cur = '';
    for (const w of words) {
      const test = cur + w;
      if (cur.trim() && measureCtx.measureText(test.trimEnd()).width > maxW && w.trim()) {
        lines.push(cur.trimEnd());
        cur = w.trimStart();
      } else cur = test;
    }
    lines.push(cur.trimEnd());
  }
  const out = lines.map((t, i) => {
    const wdt = measureCtx.measureText(t).width;
    const x = style.align === 'center' ? (box.w - wdt) / 2 : style.align === 'right' ? box.w - PAD_X - wdt : PAD_X;
    return { text: t, x, y: PAD_Y + ascent + i * lh, width: wdt };
  });
  const height = Math.ceil(PAD_Y * 2 + (lines.length - 1) * lh + size * 1.2);
  return {
    text, lines: out,
    style: { fontFamily: style.fontFamily, fontSizePx: size, color: style.color, bold: !!style.bold, align: style.align || 'left' },
    box: { x: box.x, y: box.y, w: Math.round(box.w), h: Math.max(height, box.minH || 0) },
    css: { family, weight },
  };
}

export function renderLayoutSvg(layout, svg, bgColor = '#fff') {
  svg.textContent = '';
  const { w, h: hh } = layout.box;
  svg.setAttribute('viewBox', `-20 -20 ${w + 40} ${hh + 40}`);
  const bg = document.createElementNS(NS, 'rect');
  Object.entries({ x: -20, y: -20, width: w + 40, height: hh + 40, fill: bgColor }).forEach(([k, v]) => bg.setAttribute(k, v));
  const frame = document.createElementNS(NS, 'rect');
  Object.entries({ x: 0, y: 0, width: w, height: hh, fill: 'none', stroke: '#93c5fd', 'stroke-dasharray': '6 4' }).forEach(([k, v]) => frame.setAttribute(k, v));
  svg.append(bg, frame);
  for (const l of layout.lines) {
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('x', l.x); t.setAttribute('y', l.y);
    t.setAttribute('font-family', layout.css.family);
    t.setAttribute('font-weight', layout.css.weight);
    t.setAttribute('font-size', layout.style.fontSizePx + 'px');
    t.setAttribute('fill', layout.style.color);
    t.textContent = l.text;
    svg.append(t);
  }
}

// opts: { title, text, style, box:{x,y,w}, styles:[course styles], onSave(layout) }
export function openTextEditor({ title, text = '', style, box, styles, onSave, showTime }) {
  const ta = h('textarea', { rows: 6 }, text);
  const styleSel = h('select', {}, h('option', { value: '' }, '— keep current / custom —'),
    ...styles.map((s, i) => h('option', { value: String(i) }, `${s.fontFamily.replace(/ Charset.*$/, '')} ${Math.round(s.fontSizePx)}px ${s.color}${s.bold ? ' bold' : ''} — “${s.sample.replace(/\s+/g, ' ').slice(0, 22)}”`)));
  const fam = h('input', { type: 'text', value: style.fontFamily, style: { width: '100%' } });
  const size = h('input', { type: 'number', value: String(Math.round(style.fontSizePx * 100) / 100), step: '1' });
  const color = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(style.color) ? style.color : '#000000' });
  const bold = h('input', { type: 'checkbox', checked: !!style.bold });
  const align = h('select', {}, ...['left', 'center', 'right'].map(a => h('option', { value: a, selected: (style.align || 'left') === a }, a)));
  const bx = h('input', { type: 'number', value: String(Math.round(box.x)) });
  const by = h('input', { type: 'number', value: String(Math.round(box.y)) });
  const bw = h('input', { type: 'number', value: String(Math.round(box.w)) });
  const lh = h('input', { type: 'number', value: '1.15', step: '0.05' });
  const at = showTime != null ? h('input', { type: 'number', value: (showTime / 1000).toFixed(2), step: '0.05' }) : null;
  const fade = showTime != null ? h('input', { type: 'checkbox', checked: true }) : null;
  const svg = document.createElementNS(NS, 'svg');
  const info = h('div', { class: 'hint' });
  let current = null;

  styleSel.addEventListener('change', () => {
    const s = styles[+styleSel.value];
    if (!s) return;
    fam.value = s.fontFamily; size.value = String(Math.round(s.fontSizePx * 100) / 100); color.value = s.color.length === 7 ? s.color : '#000000';
    bold.checked = !!s.bold; align.value = s.align || 'left';
    update();
  });
  async function update() {
    current = await layoutText({
      text: ta.value, lineHeight: +lh.value || 1.15,
      style: { fontFamily: fam.value, fontSizePx: +size.value, color: color.value, bold: bold.checked, align: align.value },
      box: { x: +bx.value, y: +by.value, w: +bw.value },
    });
    renderLayoutSvg(current, svg);
    info.textContent = `${current.lines.length} line(s), box ${current.box.w}×${current.box.h}px at (${current.box.x}, ${current.box.y}) on the 1920×1080 slide.`;
  }
  for (const el of [ta, fam, size, color, bold, align, bx, by, bw, lh]) el.addEventListener('input', update);
  const field = (label, ...els) => h('div', { class: 'field' }, h('label', {}, label), ...els);
  const left = h('div', {},
    field('Text'), ta,
    field('Course style', styleSel),
    field('Font', fam),
    field('Size (px)', size, 'Line', lh),
    field('Colour', color, h('label', { class: 'check' }, bold, 'bold'), align),
    field('Box x / y', bx, by),
    field('Box width', bw),
    at ? field('Appears at (s)', at, h('label', { class: 'check' }, fade, 'fade in')) : null,
    h('div', { class: 'hint' }, 'Sizes are slide pixels (the slide is 1920×1080). Text is drawn with the course’s embedded font; characters missing from it fall back to the system font.'));
  modal({
    title, width: '1100px',
    body: h('div', { class: 'text-editor' }, left, h('div', {}, h('div', { class: 'preview-box' }, svg), info)),
    buttons: [
      { label: 'Cancel' },
      { label: 'Save text', primary: true, onClick: async close => { await update(); await onSave(current, at ? { showAt: Math.round(+at.value * 1000), fade: fade.checked } : {}); close(); } },
    ],
  });
  update();
}
