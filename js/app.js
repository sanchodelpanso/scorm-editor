import { h, $, fmtMs, shortLabel, toast, modal, confirmDialog, pickFile, imageSize, setFileUrl, fileUrl } from './util.js';
import { Stage } from './stage.js';
import { Timeline } from './timeline.js';
import { openImageTool } from './imagetool.js';
import { openTextEditor } from './texttool.js';
import { Course } from './course.js';
import { Project, listProjects, lastProjectId, deleteProject, forgetCurrent, storageInfo } from './store.js';
import { audioDurationMs } from './audio.js';

// state.course is the read model (summary) of the open course; `model` is the Course that edits it.
const state = { project: null, course: null, slideId: null, slide: null, selected: null, time: 0, ghost: true };
let model = null;

// ---------- busy / errors ----------
let busyCount = 0;
function setStatus(text) { $('#status').textContent = text; }
async function busy(label, fn) {
  busyCount++;
  const st = $('#status'); st.textContent = label; st.classList.add('busy');
  try { return await fn(); }
  catch (e) { console.error(e); toast(e.message, true); throw e; }
  finally { if (--busyCount === 0) { st.textContent = ''; st.classList.remove('busy'); } }
}
// Run an edit, then reload course + slide.
async function edit(label, fn) {
  await busy(label + '…', fn);
  await reload();
  toast(label + ' ✓');
}
window.addEventListener('beforeunload', e => { if (busyCount > 0) { e.preventDefault(); e.returnValue = ''; } });
const bytesOf = async blob => new Uint8Array(await blob.arrayBuffer());
const imageExt = (type, name = '') => ({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif' }[type] || (/\.(png|jpe?g|gif)$/i.exec(name) || ['.png'])[0].toLowerCase().replace('.jpeg', '.jpg'));

// ---------- projects ----------
async function openProject(project) {
  state.project = project;
  model = new Course(project);
  setFileUrl(rel => project.url(rel));
  $('#course-fonts').textContent = model.fontsCss();
  state.slideId = null; state.selected = null; state.time = 0;
  document.body.classList.remove('no-project');
  renderProjectSelect();
  await reload();
}
async function openZipFile(file) {
  if (!/\.zip$/i.test(file.name)) { toast('Please use a .zip file (a SCORM package published from Storyline).', true); return; }
  const project = await busy('Unpacking…', () => Project.fromZip(file, (done, total) => setStatus(`Unpacking ${done} / ${total} files…`)));
  await openProject(project);
  toast(`Opened “${file.name}” ✓`);
}
async function chooseZip() {
  const f = await pickFile('.zip,application/zip');
  if (f) await openZipFile(f).catch(() => {});
}
async function openStored(id) {
  try { await openProject(await busy('Opening…', () => Project.open(id))); }
  catch { await showWelcome(); }
}
async function showWelcome() {
  timeline.stop();
  state.project = null; model = null; state.course = null; state.slide = null;
  forgetCurrent();
  document.body.classList.add('no-project');
  $('#course-title').textContent = '';
  renderProjectSelect();
  const list = listProjects();
  const info = await storageInfo();
  const root = $('#welcome');
  root.textContent = '';
  const rows = list.map(p => h('tr', {},
    h('td', {}, h('a', { href: '#', onclick: e => { e.preventDefault(); openStored(p.id); } }, p.name)),
    h('td', { class: 'muted' }, new Date(p.created).toLocaleString()),
    h('td', { class: 'muted' }, p.size ? (p.size / 1048576).toFixed(1) + ' MB' : ''),
    h('td', {}, h('button', { class: 'small', onclick: () => openStored(p.id) }, 'Open'), ' ',
      h('button', { class: 'small danger', onclick: () => removeProject(p) }, 'Remove'))));
  root.append(h('div', { class: 'welcome-card' },
    h('h1', {}, 'SCORM Editor'),
    h('p', {}, 'Edit Articulate Storyline 360 SCORM packages: timing, text, images, narration, video timing, web objects, menu and player.'),
    h('div', { class: 'dropzone' },
      h('div', { class: 'big' }, 'Drop a SCORM .zip here'),
      h('div', { class: 'muted' }, 'or'),
      h('button', { class: 'primary', onclick: chooseZip }, 'Choose a zip file…')),
    h('p', { class: 'hint' }, 'Your files stay on this computer. The zip is unpacked inside this browser and nothing is uploaded. Edits are saved in the browser as you go; click ', h('b', {}, 'Export SCORM'), ' to download the edited zip for your LMS.'),
    list.length ? h('div', {}, h('h4', {}, 'Projects in this browser'), h('table', { class: 'projects' }, ...rows)) : null,
    info && info.used >= 1048576 ? h('div', { class: 'hint' }, `Browser storage used by projects: ${(info.used / 1048576).toFixed(0)} MB`) : null));
}
async function removeProject(p) {
  if (!await confirmDialog('Remove project', `Remove “${p.name}” and all its edits from this browser? Export it first if you want to keep the changes. The original zip on your computer is not affected.`, 'Remove', true)) return;
  await busy('Removing…', () => deleteProject(p.id));
  if (state.project && state.project.id === p.id) await showWelcome();
  else if (!state.project) await showWelcome();
  else renderProjectSelect();
  toast('Project removed');
}
function renderProjectSelect() {
  const sel = $('#project-select');
  sel.textContent = '';
  const list = listProjects();
  if (!state.project) sel.append(h('option', { value: '' }, list.length ? 'Choose a project…' : 'No project open'));
  for (const p of list) sel.append(h('option', { value: p.id, selected: state.project && p.id === state.project.id }, p.name));
  sel.append(h('option', { value: '__open' }, '＋ Open a zip file…'));
  if (state.project) sel.append(h('option', { value: '__home' }, '⌂ All projects'));
}
$('#project-select').addEventListener('change', async e => {
  const v = e.target.value;
  renderProjectSelect();
  if (v === '__open') await chooseZip();
  else if (v === '__home') await showWelcome();
  else if (v && (!state.project || v !== state.project.id)) await openStored(v);
});

// Drop a zip anywhere on the page.
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
let dragDepth = 0;
window.addEventListener('dragenter', e => { if (hasFiles(e)) { dragDepth++; document.body.classList.add('dragging'); } });
window.addEventListener('dragleave', e => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  const f = [...e.dataTransfer.files].find(x => /\.zip$/i.test(x.name)) || e.dataTransfer.files[0];
  if (f) openZipFile(f).catch(() => {});
});

// ---------- loading ----------
async function reload() {
  if (!model) return;
  state.course = model.summary();
  $('#course-title').textContent = state.course.title;
  const undo = $('#btn-undo');
  undo.disabled = !state.course.canUndo;
  undo.title = state.course.canUndo ? 'Undo: ' + state.course.undoLabel + ' (⌘Z)' : 'Nothing to undo';
  if (!state.slideId || !state.course.slides.find(s => s.id === state.slideId)) state.slideId = state.course.slides[0] && state.course.slides[0].id;
  renderSlideList();
  if (state.slideId) await loadSlide(state.slideId, true);
}
async function loadSlide(id, keepSelection) {
  const changed = id !== state.slideId;
  state.slideId = id;
  state.slide = model.slideView(id);
  if (changed || !keepSelection || (state.selected && !findObj(state.selected))) state.selected = null;
  if (changed) state.time = 0;
  renderSlideList();
  stage.setSlide(state.slide);
  timeline.time = Math.min(state.time, state.slide.layers[0].duration);
  timeline.setSlide(state.slide, state.selected);
  $('#slide-heading').textContent = `${currentSlideMeta().n}. ${state.slide.title}`;
  renderStage();
  renderInspector();
}
function currentSlideMeta() { return state.course.slides.find(s => s.id === state.slideId); }
function findObj(ref, objs) {
  if (objs === undefined) objs = state.slide ? state.slide.layers[0].objects : [];
  for (const o of objs) { if (o.ref === ref) return o; if (o.children && o.children.length) { const c = findObj(ref, o.children); if (c) return c; } }
  return null;
}

// ---------- slide list ----------
function renderSlideList() {
  const root = $('#slides');
  root.textContent = '';
  for (const s of state.course.slides) {
    const meta = h('div', { class: 'meta' }, fmtMs(s.duration),
      s.audio.length ? h('span', { class: 'badge' }, '🔊') : null,
      s.hasVideo ? h('span', { class: 'badge' }, '🎬 video') : null,
      s.hasWeb ? h('span', { class: 'badge' }, '🌐 web') : null,
      s.menuTitle ? h('span', { class: 'badge', title: 'Menu entry' }, '☰ ' + shortLabel(s.menuTitle, 22)) : null);
    const item = h('div', { class: 'slide-item' + (s.id === state.slideId ? ' active' : '') },
      h('div', { class: 'num' }, s.n), h('div', {}, h('div', { class: 't', title: s.title }, s.title), meta));
    item.addEventListener('click', () => { timeline.stop(); loadSlide(s.id); });
    root.append(item);
  }
}

// ---------- stage + timeline ----------
const stage = new Stage($('#stage'), {
  onSelect: ref => select(ref),
  onMove: (ref, p) => edit('Move', () => model.setGeometry(state.slideId, ref, p)),
  onResize: (ref, s) => edit('Resize', () => model.setGeometry(state.slideId, ref, s)),
});
const timeline = new Timeline($('#timeline'), {
  onSeek: (t, playing) => {
    state.time = t;
    if (playing) { stage.updateVisibility(t); stage.syncVideos(t, true); }
    else { renderStage(); stage.syncVideos(t, false); }
  },
  onSelect: ref => select(ref),
  onShowTime: (ref, ms) => edit('Timing', () => model.setShowTime(state.slideId, ref, ms)),
  onDuration: ms => edit('Slide length', () => model.setDuration(state.slideId, ms)),
});
function renderStage() { if (state.slide) stage.render({ time: state.time, selected: state.selected, ghost: state.ghost }); }
function select(ref) {
  state.selected = ref;
  renderStage();
  timeline.setSelected(ref);
  renderInspector();
}
$('#ghost-toggle').addEventListener('change', e => { state.ghost = e.target.checked; renderStage(); });
window.addEventListener('resize', () => renderStage());

// ---------- inspector ----------
const field = (label, ...els) => h('div', { class: 'field' }, h('label', {}, label), ...els);
const section = title => h('h4', {}, title);

function renderInspector() {
  const root = $('#inspector');
  root.textContent = '';
  if (!state.slide) return;
  const o = state.selected && findObj(state.selected);
  if (o) renderObjectInspector(root, o);
  else renderSlideInspector(root);
}

function renderSlideInspector(root) {
  const s = state.slide, meta = currentSlideMeta();
  const title = h('input', { type: 'text', value: s.title, style: { flex: 1 } });
  root.append(
    h('h3', {}, `Slide ${meta.n}`),
    h('div', { class: 'hint' }, 'Click an object on the slide or in the timeline to edit it.'),
    field('Title', title, h('button', { onclick: () => edit('Rename slide', () => model.setSlideTitle(s.id, title.value)) }, 'Save')),
    h('div', { class: 'hint' }, meta.menuTitle ? `Menu entry: “${meta.menuTitle}”` : 'This slide has no own menu entry.', ' ', h('a', { href: '#', onclick: e => { e.preventDefault(); openMenuDialog(); } }, 'Edit menu')),
  );

  root.append(section('Narration'));
  const L = s.layers[0];
  if (!L.audio.length) root.append(h('div', { class: 'hint' }, 'No audio on this slide.'));
  for (const a of L.audio) {
    const start = h('input', { type: 'number', step: '0.05', value: ((a.start || 0) / 1000).toFixed(2) });
    const others = state.course.slides.filter(x => x.id !== s.id && x.audio.length);
    const swapSel = h('select', { style: { maxWidth: '170px' } }, ...others.map(x => h('option', { value: x.id }, `${x.n}. ${shortLabel(x.title, 24)} (${fmtMs(x.audio[0].duration)})`)));
    const next = state.course.slides.find(x => x.n === meta.n + 1);
    if (next && next.audio.length) swapSel.value = next.id;
    root.append(h('div', { class: 'audio-item' },
      h('audio', { controls: true, src: fileUrl(a.url), style: { width: '100%' } }),
      h('div', { class: 'hint' }, `${a.url.split('/').pop()} · ${fmtMs(a.duration)}`),
      field('Starts at (s)', start, h('button', { class: 'small', onclick: () => edit('Audio start', () => model.setAudioStart(s.id, a.id, Math.round(+start.value * 1000))) }, 'Set')),
      h('div', { class: 'row-buttons' }, h('button', { onclick: () => replaceAudio(a) }, 'Replace audio…')),
      field('Swap with', swapSel, h('button', { onclick: () => swapAudio(swapSel.value) }, 'Swap')),
    ));
  }

  root.append(section('Add to this slide'),
    h('div', { class: 'hint' }, `New objects appear at the playhead time (${fmtMs(state.time)}).`),
    h('div', { class: 'row-buttons' },
      h('button', { onclick: addImage }, '🖼 Image…'),
      h('button', { onclick: addText }, 'T Text…'),
      h('button', { onclick: addLine }, '— Line…')));
  root.append(section('Check'),
    h('div', { class: 'row-buttons' }, h('button', { onclick: () => openPreview(s.id) }, '▶ Play slide in real player')));
}

function renderObjectInspector(root, o) {
  const sid = state.slideId;
  const kind = o.kind === 'video' ? 'Video' : o.kind === 'webobject' ? 'Web object' : o.text ? 'Text' : o.image ? 'Image' : o.kind === 'objgroup' ? 'Group' : 'Shape';
  const isTop = state.slide.layers[0].objects.some(x => x.ref === o.ref);
  root.append(
    h('div', { class: 'row-buttons', style: { marginTop: 0, marginBottom: '8px' } }, h('button', { class: 'small', onclick: () => select(null) }, '← Slide')),
    h('h3', {}, kind, ' ', h('span', { class: 'muted', style: { fontWeight: 400 } }, o.id)),
    h('div', { class: 'label-preview' }, o.label || ''));

  root.append(section('Timing'));
  if (o.showAt != null) {
    const at = h('input', { type: 'number', step: '0.05', value: (o.showAt / 1000).toFixed(2) });
    const ent = h('select', {}, h('option', { value: 'appear' }, 'Appear'), h('option', { value: 'fade' }, 'Fade in'), ...(o.entrance && !['appear', 'Entrance'].includes(o.entrance) ? [h('option', { value: 'keep', selected: true }, o.entrance)] : []));
    ent.value = o.entrance === 'appear' ? 'appear' : o.entrance === 'Entrance' ? 'fade' : 'keep';
    root.append(
      field('Appears at (s)', at,
        h('button', { class: 'small', onclick: () => edit('Timing', () => model.setShowTime(sid, o.ref, Math.round(+at.value * 1000))) }, 'Set'),
        h('button', { class: 'small', title: 'Use the current playhead time', onclick: () => edit('Timing', () => model.setShowTime(sid, o.ref, Math.round(state.time))) }, '⇤ playhead')),
      field('Entrance', ent, h('button', { class: 'small', onclick: () => { if (ent.value !== 'keep') edit('Entrance', () => model.setEntrance(sid, o.ref, ent.value)); } }, 'Set')),
      ...(isTop ? [] : [h('div', { class: 'hint' }, 'This object is inside a group; moving its time moves only this object.')]));
  } else {
    root.append(h('div', { class: 'hint' }, 'Not on the timeline (only shown by a trigger, or never).'),
      h('button', { onclick: () => edit('Timing', () => model.setShowTime(sid, o.ref, Math.round(state.time))) }, 'Show it at the playhead time'));
  }

  root.append(section('Position & size'));
  const x = h('input', { type: 'number', value: o.x }), y = h('input', { type: 'number', value: o.y });
  const w = h('input', { type: 'number', value: o.w }), hh = h('input', { type: 'number', value: o.h });
  const canResize = (o.image && !o.text) || o.kind === 'video' || o.kind === 'webobject';
  if (!canResize) { w.disabled = true; hh.disabled = true; }
  if (o.image && !o.text) w.addEventListener('input', () => { hh.value = Math.round(+w.value * o.h / o.w); });
  root.append(field('x / y', x, y), field('width / height', w, hh),
    h('div', { class: 'row-buttons' },
      h('button', { onclick: () => edit('Move / resize', () => model.setGeometry(sid, o.ref, canResize ? { x: +x.value, y: +y.value, w: +w.value, h: +hh.value } : { x: +x.value, y: +y.value })) }, 'Apply'),
      h('button', { title: 'Bring to front', onclick: () => edit('Reorder', () => model.bringToFront(sid, o.ref, 'front')) }, '⇈ Front'),
      h('button', { title: 'Send to back', onclick: () => edit('Reorder', () => model.bringToFront(sid, o.ref, 'back')) }, '⇊ Back')),
    h('div', { class: 'hint' }, 'Tip: drag objects on the slide to move them; drag the corner handle of images to resize.'));

  if (o.image && !o.text) {
    root.append(section('Image'),
      h('img', { class: 'thumb', src: fileUrl(o.image.url) }),
      h('div', { class: 'hint' }, `${o.image.width}×${o.image.height}px source`),
      h('div', { class: 'row-buttons' },
        h('button', { onclick: () => editImage(o) }, 'Edit image (crop / erase / move)…'),
        h('button', { onclick: () => replaceImage(o) }, 'Replace…')));
  }
  if (o.text) {
    root.append(section('Text'), h('div', { class: 'row-buttons' }, h('button', { onclick: () => editText(o) }, 'Edit text…')));
  }
  if (o.kind === 'video') {
    root.append(section('Video'),
      h('div', { class: 'hint' }, `Length ${fmtMs(o.video.duration)}${o.video.holds.length ? ` (original ${fmtMs(o.video.originalDuration)}, ${o.video.holds.length} hold(s))` : ''}.`),
      h('div', { class: 'hint' }, 'Animations inside a video can be delayed by holding (freezing) a frame. Use this to make things appear later, in sync with the narration.'),
      h('button', { onclick: () => openVideoDialog(o) }, 'Edit video timing…'));
  }
  if (o.kind === 'webobject') {
    root.append(section('Web object'),
      h('div', { class: 'hint' }, o.web.url),
      h('div', { class: 'row-buttons' },
        h('button', { onclick: () => openWebDialog(o) }, 'Edit content…'),
        h('button', { onclick: () => window.open(fileUrl(o.web.url), '_blank') }, 'Open')));
  }
  if (o.children && o.children.length) {
    root.append(section('Group contents'), h('ul', { class: 'child-list' },
      ...o.children.map(c => h('li', { onclick: () => select(c.ref) }, shortLabel(c.label, 40)))));
  }
  root.append(section('Danger zone'), h('button', { class: 'danger', onclick: () => deleteSelected() }, 'Delete object'));
}

// ---------- actions ----------
async function deleteSelected() {
  const o = state.selected && findObj(state.selected);
  if (!o) return;
  if (!await confirmDialog('Delete object', `Delete “${shortLabel(o.label, 60)}” from this slide? (You can undo.)`, 'Delete', true)) return;
  await edit('Delete object', () => model.deleteObject(state.slideId, o.ref));
  select(null);
}
async function editImage(o) {
  const res = await openImageTool({ src: fileUrl(o.image.url), mime: /\.jpe?g$/i.test(o.image.url) ? 'image/jpeg' : 'image/png', title: 'Edit image — ' + shortLabel(o.label, 40) });
  if (!res) return;
  const bytes = await bytesOf(res.blob);
  await edit('Edit image', () => model.replaceImage(state.slideId, o.ref, bytes, res.width, res.height, imageExt(res.type), res.crop ? { crop: res.crop } : {}));
}
async function replaceImage(o) {
  const f = await pickFile('image/png,image/jpeg,image/gif');
  if (!f) return;
  const sz = await imageSize(f);
  const bytes = await bytesOf(f);
  await edit('Replace image', () => model.replaceImage(state.slideId, o.ref, bytes, sz.width, sz.height, imageExt(f.type, f.name), { fit: 'width' }));
}
function editText(o) {
  const t = o.text;
  openTextEditor({
    title: 'Edit text', text: t.value, style: t.style, styles: state.course.textStyles,
    box: { x: o.x, y: o.y, w: o.w },
    onSave: layout => edit('Edit text', () => model.setText(state.slideId, o.ref, layout)),
  });
}
async function addImage() {
  const f = await pickFile('image/png,image/jpeg,image/gif');
  if (!f) return;
  const sz = await imageSize(f);
  const bytes = await bytesOf(f);
  const w = Math.min(sz.width, 800);
  await edit('Add image', () => model.addImage(state.slideId, bytes, sz.width, sz.height, imageExt(f.type, f.name),
    { x: Math.round((1920 - w) / 2), y: 200, w, showAt: Math.round(state.time), fade: true, alt: f.name }));
}
function addText() {
  const styles = state.course.textStyles;
  if (!styles.length) { toast('This course has no text object to copy the text settings from.', true); return; }
  const base = styles.find(s => /Arial/.test(s.fontFamily) && /#59|#40/i.test(s.color)) || styles[0];
  openTextEditor({
    title: 'Add text', text: '', styles, style: base, box: { x: 100, y: 200, w: 900 }, showTime: state.time,
    onSave: (layout, opts) => edit('Add text', () => model.addText(state.slideId, { ...layout, template: base.source }, opts)),
  });
}
function addLine() {
  const x = h('input', { type: 'number', value: '100' }), y = h('input', { type: 'number', value: '600' });
  const w = h('input', { type: 'number', value: '900' }), t = h('input', { type: 'number', value: '2' });
  const color = h('input', { type: 'color', value: '#eadbdd' });
  const at = h('input', { type: 'number', step: '0.05', value: (state.time / 1000).toFixed(2) });
  modal({
    title: 'Add horizontal line',
    body: h('div', {}, field('x / y', x, y), field('Length', w), field('Thickness', t), field('Colour', color), field('Appears at (s)', at)),
    buttons: [{ label: 'Cancel' }, { label: 'Add', primary: true, onClick: async close => {
      await edit('Add line', () => model.addLine(state.slideId, { x: +x.value, y: +y.value, w: +w.value, thickness: +t.value, color: color.value, showAt: Math.round(+at.value * 1000), fade: true }));
      close();
    } }],
  });
}
async function replaceAudio(a) {
  const f = await pickFile('audio/mpeg,.mp3');
  if (!f) return;
  const bytes = await bytesOf(f);
  await edit('Replace audio', async () => model.replaceAudio(state.slideId, a.id, bytes, await audioDurationMs(bytes)));
}
async function swapAudio(otherId) {
  const other = state.course.slides.find(s => s.id === otherId);
  if (!await confirmDialog('Swap narration', `Swap the narration of this slide with slide ${other.n} (“${other.title}”)? The slide lengths are adjusted to fit.`, 'Swap')) return;
  await edit('Swap audio', () => model.swapAudio(state.slideId, otherId));
}

// ---------- video timing ----------
function openVideoDialog(o) {
  const v = o.video;
  let holds = v.holds.map(x => ({ ...x }));
  const cut = h('input', { type: 'number', step: '0.1', min: '0', placeholder: 'keep all', value: v.cutAt ? (v.cutAt / 1000).toFixed(2) : '', title: 'Drop the rest of the original video after this time (e.g. a long static ending)' });
  cut.addEventListener('change', () => draw());
  const video = h('video', { src: fileUrl(v.original), controls: true, style: { width: '640px', maxWidth: '100%', background: '#000' } });
  const cur = h('span', { class: 'tl-time' }, '0.00s');
  video.addEventListener('timeupdate', () => { cur.textContent = (video.currentTime).toFixed(2) + 's'; });
  const stepBtn = d => h('button', { class: 'small', onclick: () => { video.pause(); video.currentTime = Math.max(0, video.currentTime + d); } }, (d > 0 ? '+' : '') + d + 's');
  const table = h('table');
  const showAt = o.showAt || 0;
  function slideTimeAfter(i) {
    // slide time at which the frame right after hold i appears
    let extra = 0;
    for (let k = 0; k <= i; k++) extra += holds[k].dur;
    return showAt + holds[i].at + extra;
  }
  function draw() {
    holds.sort((a, b) => a.at - b.at);
    table.textContent = '';
    table.append(h('tr', {}, h('th', {}, 'Freeze at video time (s)'), h('th', {}, 'Hold for (s)'), h('th', {}, 'Video continues at slide time (s)'), h('th')));
    holds.forEach((hd, i) => {
      const at = h('input', { type: 'number', step: '0.04', value: (hd.at / 1000).toFixed(2) });
      const dur = h('input', { type: 'number', step: '0.1', value: (hd.dur / 1000).toFixed(2) });
      const cont = h('input', { type: 'number', step: '0.1', value: (slideTimeAfter(i) / 1000).toFixed(2), title: 'Type the slide time (e.g. when the narrator says it) and the hold length is computed' });
      at.addEventListener('change', () => { hd.at = Math.round(+at.value * 1000); draw(); });
      dur.addEventListener('change', () => { hd.dur = Math.max(0, Math.round(+dur.value * 1000)); draw(); });
      cont.addEventListener('change', () => { hd.dur = Math.max(0, Math.round(+cont.value * 1000) - (slideTimeAfter(i) - hd.dur)); draw(); });
      table.append(h('tr', {}, h('td', {}, at), h('td', {}, dur), h('td', {}, cont), h('td', {}, h('button', { class: 'small danger', onclick: () => { holds.splice(i, 1); draw(); } }, 'Remove'))));
    });
    const total = holds.reduce((s, x) => s + x.dur, 0);
    const end = +cut.value > 0 ? Math.min(v.originalDuration, Math.round(+cut.value * 1000)) : v.originalDuration;
    table.append(h('tr', {}, h('td', { colspan: 4, class: 'muted' }, `Original ${fmtMs(v.originalDuration)} → new length ${fmtMs(end + total)}; it ends at slide time ${fmtMs(showAt + end + total)} (slide length ${fmtMs(state.slide.layers[0].duration)}). The last frame stays on screen after the video ends.`)));
  }
  draw();
  modal({
    title: 'Video timing — ' + shortLabel(o.label, 50), width: '900px',
    body: h('div', {},
      h('div', { class: 'hint' }, 'Play the ORIGINAL video, pause right before something appears, and add a hold there. Then type the slide time when it should continue (e.g. when the narrator mentions it — see the phrase marks on the timeline).'),
      video,
      h('div', { class: 'row-buttons' }, 'Video time: ', cur, stepBtn(-1), stepBtn(-0.1), stepBtn(-0.04), stepBtn(0.04), stepBtn(0.1), stepBtn(1),
        h('button', { onclick: () => { holds.push({ at: Math.round(video.currentTime * 1000), dur: 1000 }); draw(); } }, '+ Add hold at this frame')),
      h('div', { style: { marginTop: '10px' } }, table),
      h('div', { class: 'field', style: { marginTop: '8px' } }, h('label', { style: { width: 'auto' } }, 'Cut the original after (s)'), cut,
        h('button', { class: 'small', onclick: () => { cut.value = video.currentTime.toFixed(2); draw(); } }, 'use current frame'),
        h('span', { class: 'hint' }, 'optional — removes a long static ending'))),
    buttons: [
      { label: 'Restore original', danger: true, onClick: () => { holds = []; cut.value = ''; draw(); return false; } },
      { spacer: true },
      { label: 'Cancel' },
      { label: 'Apply', primary: true, onClick: async close => {
        await edit('Video timing', () => model.setVideoHolds(state.slideId, o.ref, holds, +cut.value > 0 ? Math.round(+cut.value * 1000) : null));
        close();
      } },
    ],
  });
}

// ---------- web object ----------
function openWebDialog(o) {
  const sid = state.slideId;
  const data = model.readWebObject(sid, o.ref);
  const ta = h('textarea', { rows: 18, style: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: '12px', width: '100%' }, spellcheck: 'false' }, data.html);
  const grid = h('div', { class: 'web-images' });
  const urls = new Map();
  const imageUrl = i => {
    if (urls.has(i)) URL.revokeObjectURL(urls.get(i));
    const im = model.webObjectImage(sid, o.ref, i);
    const u = URL.createObjectURL(new Blob([im.bytes], { type: im.mime }));
    urls.set(i, u);
    return u;
  };
  const thumbs = [];
  for (const im of data.images) {
    const img = h('img', { src: imageUrl(im.index) });
    thumbs.push(img);
    grid.append(h('figure', {}, img,
      h('figcaption', {}, `#${im.index} · ${im.mime.split('/')[1]} · ${Math.round(im.bytes / 1024)} KB`,
        h('button', { class: 'small', onclick: async () => {
          const cur = model.webObjectImage(sid, o.ref, im.index);
          const res = await openImageTool({ src: img.src, mime: cur.mime, title: `Web object image #${im.index}` });
          if (!res) return;
          const bytes = await bytesOf(res.blob);
          await edit('Edit web image', () => model.replaceWebObjectImage(sid, o.ref, im.index, res.type, bytes));
          img.src = imageUrl(im.index);
        } }, 'Edit'),
        h('button', { class: 'small', onclick: async () => {
          const f = await pickFile('image/png,image/jpeg');
          if (!f) return;
          const bytes = await bytesOf(f);
          await edit('Replace web image', () => model.replaceWebObjectImage(sid, o.ref, im.index, f.type || 'image/png', bytes));
          img.src = imageUrl(im.index);
        } }, 'Replace'))));
  }
  modal({
    title: 'Web object — ' + data.file, width: '1000px',
    body: h('div', {},
      h('h4', {}, `Embedded images (${data.images.length})`), grid,
      h('h4', {}, 'HTML'),
      h('div', { class: 'hint' }, 'Embedded images are shown as @@IMAGE_n@@ placeholders — leave those in place.'), ta),
    buttons: [{ label: 'Close' }, { label: 'Save HTML', primary: true, onClick: async close => { await edit('Edit web object', () => model.writeWebObject(sid, o.ref, ta.value)); close(); } }],
    onClose: () => { for (const u of urls.values()) URL.revokeObjectURL(u); },
  });
}

// ---------- menu & player ----------
function openMenuDialog() {
  const data = model.menuEditable();
  const p = state.course.player;
  const seek = h('input', { type: 'checkbox', checked: p.seekbar });
  const ro = h('input', { type: 'checkbox', checked: p.seekbarReadonly });
  const replay = h('input', { type: 'checkbox', checked: p.replay });
  const rows = data.entries.map(e => ({ e, vis: h('input', { type: 'checkbox', checked: e.visible }), name: h('input', { type: 'text', value: e.displaytext, style: { width: '100%' } }) }));
  const table = h('table', {}, h('tr', {}, h('th', {}, 'Show'), h('th', {}, 'Menu text'), h('th', {}, 'Slide')),
    ...rows.map(r => {
      const sl = state.course.slides.find(s => r.e.slideid.endsWith('.' + s.id));
      return h('tr', {}, h('td', {}, r.vis), h('td', {}, r.name), h('td', { class: 'muted' }, sl ? `${sl.n}. ${shortLabel(sl.title, 28)}` : ''));
    }));
  modal({
    title: 'Menu & player', width: '720px',
    body: h('div', {},
      h('h4', {}, 'Player'),
      h('div', {}, h('label', { class: 'check', style: { color: 'inherit' } }, seek, 'Show progress bar (seekbar) under the slide')),
      h('div', {}, h('label', { class: 'check', style: { color: 'inherit' } }, ro, 'Progress bar is read-only (learners cannot drag ahead)')),
      h('div', {}, h('label', { class: 'check', style: { color: 'inherit' } }, replay, 'Show replay button')),
      h('h4', {}, 'Menu entries'),
      h('div', { class: 'hint' }, 'Unticked entries are removed from the sidebar menu (the slide itself stays in the course).'),
      table),
    buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async close => {
      await busy('Saving…', async () => {
        await model.setPlayer({ seekbar: seek.checked, seekbarReadonly: ro.checked, replay: replay.checked });
        await model.setMenu(rows.map(r => ({ parent: r.e.parent, slideid: r.e.slideid, displaytext: r.name.value, visible: r.vis.checked })));
      });
      await reload();
      toast('Menu & player saved ✓');
      close();
    } }],
  });
}

// ---------- preview / export ----------
async function openPreview(slideId) {
  if (!model) return;
  const win = window.open('', '_blank'); // open now, while the click still counts as a user action
  try {
    await model.queue;
    const url = await state.project.preparePreview(slideId, model.previewFiles(slideId));
    const abs = new URL(url, location.href).href;
    if (win) win.location.href = abs; else window.open(abs, '_blank');
  } catch (e) {
    if (win) win.close();
    toast(e.message, true);
  }
}
async function exportPackage() {
  if (!model) return;
  const r = await busy('Exporting…', () => model.exportZip((done, total) => setStatus(`Exporting ${done} / ${total} files…`)));
  const name = state.project.name.replace(/\.zip$/i, '') + ' (edited).zip';
  const url = URL.createObjectURL(r.blob);
  const link = h('a', { href: url, download: name }, 'Download again');
  h('a', { href: url, download: name }).click();
  modal({
    title: 'Exported',
    body: h('div', { style: { lineHeight: 1.6 } },
      h('div', {}, 'Your browser is downloading the new SCORM package:'),
      h('div', {}, h('code', {}, name)),
      h('div', { class: 'muted' }, `${r.count} files · ${(r.blob.size / 1048576).toFixed(1)} MB`),
      h('div', { style: { marginTop: '8px' } }, link)),
    buttons: [{ label: 'Close', primary: true }],
    onClose: () => setTimeout(() => URL.revokeObjectURL(url), 60000),
  });
}

// ---------- top bar ----------
$('#btn-undo').addEventListener('click', undo);
async function undo() {
  if ($('#btn-undo').disabled || !model) return;
  const label = await busy('Undoing…', () => model.undo());
  await reload();
  toast('Undone: ' + label);
}
$('#btn-menu').addEventListener('click', () => model && openMenuDialog());
$('#btn-preview').addEventListener('click', () => openPreview('start'));
$('#btn-preview-slide').addEventListener('click', () => openPreview(state.slideId));
$('#btn-export').addEventListener('click', () => exportPackage().catch(() => {}));
$('#btn-more').addEventListener('click', e => { e.stopPropagation(); $('#more-menu').classList.toggle('open'); });
document.addEventListener('click', () => $('#more-menu').classList.remove('open'));
$('#btn-open-zip').addEventListener('click', chooseZip);
$('#btn-home').addEventListener('click', () => showWelcome());
$('#btn-remove').addEventListener('click', () => { const p = state.project && listProjects().find(x => x.id === state.project.id); if (p) removeProject(p); });

document.addEventListener('keydown', e => {
  if (!model) return;
  const inField = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || document.querySelector('.modal-backdrop');
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !inField) { e.preventDefault(); undo(); return; }
  if (inField) return;
  if (e.key === ' ') { e.preventDefault(); timeline.toggle(); }
  else if (e.key === 'Escape') select(null);
  else if ((e.key === 'Delete' || e.key === 'Backspace') && state.selected) { e.preventDefault(); deleteSelected(); }
});

// Debug handle for the browser console.
window.__editor = { state, get model() { return model; } };

// ---------- start ----------
// The service worker serves the stored course files; the page must be controlled by it before showing a course.
async function ensureServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.caches) {
    throw new Error('This browser cannot store the course files (service workers / Cache Storage are unavailable — e.g. a private window in Firefox, or the page was opened from a file instead of a web address).');
  }
  const reg = await navigator.serviceWorker.register('sw.js');
  await navigator.serviceWorker.ready;
  if (navigator.serviceWorker.controller) { sessionStorage.removeItem('scorm-editor:sw-reload'); return; }
  await new Promise(resolve => {
    navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
    if (reg.active) reg.active.postMessage('claim');
    setTimeout(resolve, 3000);
  });
  if (navigator.serviceWorker.controller) return;
  if (!sessionStorage.getItem('scorm-editor:sw-reload')) {
    sessionStorage.setItem('scorm-editor:sw-reload', '1');
    location.reload();
    await new Promise(() => {});
  }
  throw new Error('The page is not connected to its service worker. Reload the page (without holding Shift).');
}

(async () => {
  try {
    await ensureServiceWorker();
  } catch (e) {
    document.body.classList.add('no-project');
    $('#welcome').append(h('div', { class: 'welcome-card' }, h('h1', {}, 'SCORM Editor'), h('p', { class: 'error-text' }, e.message)));
    return;
  }
  const last = lastProjectId();
  if (last && listProjects().some(p => p.id === last)) {
    try { await openProject(await busy('Opening…', () => Project.open(last))); return; } catch { /* fall back to the welcome screen */ }
  }
  await showWelcome();
})();
