// Lossless MP4 re-timing without re-encoding: hold (freeze) the picture at a point for a while, and/or
// cut the end. Only the sample tables are rewritten and the samples are copied as they are.
// - Video (incl. H.264 with B-frames): frames shown from the hold point on are delayed; decode
//   timestamps are shifted only where that keeps decode order valid, the rest goes into composition offsets.
// - AAC audio: silent AAC frames are inserted, so the sound pauses during the hold.

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts']);

function fourcc(u8, p) { return String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]); }

function parseBoxes(u8, start, end) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    let size = dv.getUint32(p);
    const type = fourcc(u8, p + 4);
    let hdr = 8;
    if (size === 1) { size = Number(dv.getBigUint64(p + 8)); hdr = 16; }
    else if (size === 0) size = end - p;
    if (size < hdr || p + size > end) throw new Error(`Damaged MP4 file (box “${type}”).`);
    const box = { type, hdr, u8: u8.subarray(p, p + size) };
    if (CONTAINERS.has(type)) box.children = parseBoxes(u8, p + hdr, p + size);
    out.push(box);
    p += size;
  }
  return out;
}
const kid = (box, type) => box && box.children && box.children.find(c => c.type === type);
const dvOf = b => new DataView(b.u8.buffer, b.u8.byteOffset, b.u8.byteLength);

// ---------- reading ----------
function readFull(b) { return { v: b.u8[b.hdr], p: b.hdr + 4, dv: dvOf(b) }; }
function readEntries(b, fields) {
  if (!b) return null;
  const { v, p, dv } = readFull(b);
  const n = dv.getUint32(p);
  const out = new Array(n);
  let q = p + 4;
  for (let i = 0; i < n; i++) {
    const e = [];
    for (const f of fields) {
      if (f === 'u32') { e.push(dv.getUint32(q)); q += 4; }
      else if (f === 'u64') { e.push(Number(dv.getBigUint64(q))); q += 8; }
      else if (f === 'cto') { e.push(v === 1 ? dv.getInt32(q) : dv.getUint32(q)); q += 4; }
    }
    out[i] = e;
  }
  return out;
}
function readTimes(b) {
  // mvhd / mdhd: { timescale, duration, version }
  const { v, p, dv } = readFull(b);
  return v === 1 ? { version: 1, timescale: dv.getUint32(p + 16), duration: Number(dv.getBigUint64(p + 20)) }
    : { version: 0, timescale: dv.getUint32(p + 8), duration: dv.getUint32(p + 12) };
}
function readElst(b) {
  if (!b) return null;
  const { v, p, dv } = readFull(b);
  const n = dv.getUint32(p);
  const out = [];
  let q = p + 4;
  for (let i = 0; i < n; i++) {
    if (v === 1) { out.push({ seg: Number(dv.getBigUint64(q)), mt: Number(dv.getBigInt64(q + 8)), rate: dv.getInt32(q + 16) }); q += 20; }
    else { out.push({ seg: dv.getUint32(q), mt: dv.getInt32(q + 4), rate: dv.getInt32(q + 8) }); q += 12; }
  }
  return out;
}

function readTrack(trak) {
  const mdia = kid(trak, 'mdia'), minf = kid(mdia, 'minf'), stbl = kid(minf, 'stbl');
  const mdhd = kid(mdia, 'mdhd'), hdlr = kid(mdia, 'hdlr');
  if (!stbl || !mdhd) throw new Error('Unsupported MP4 file (track without sample table).');
  const handler = fourcc(hdlr.u8, hdlr.hdr + 8);
  const times = readTimes(mdhd);
  if (kid(stbl, 'stz2')) throw new Error('Unsupported MP4 file (compact sample sizes).');
  const stsz = kid(stbl, 'stsz');
  const { p: zp, dv: zdv } = readFull(stsz);
  const constSize = zdv.getUint32(zp), n = zdv.getUint32(zp + 4);
  const samples = new Array(n);
  for (let i = 0; i < n; i++) samples[i] = { size: constSize || zdv.getUint32(zp + 8 + i * 4), dts: 0, dur: 0, cto: 0, sync: true, off: 0, sdi: 1 };
  const offsets = (readEntries(kid(stbl, 'stco'), ['u32']) || readEntries(kid(stbl, 'co64'), ['u64'])).map(e => e[0]);
  const stsc = readEntries(kid(stbl, 'stsc'), ['u32', 'u32', 'u32']);
  let s = 0;
  for (let e = 0; e < stsc.length; e++) {
    const last = e + 1 < stsc.length ? stsc[e + 1][0] - 1 : offsets.length;
    for (let c = stsc[e][0]; c <= last; c++) {
      let off = offsets[c - 1];
      for (let k = 0; k < stsc[e][1] && s < n; k++, s++) { samples[s].off = off; samples[s].sdi = stsc[e][2]; off += samples[s].size; }
    }
  }
  let i = 0, t = 0;
  for (const [count, delta] of readEntries(kid(stbl, 'stts'), ['u32', 'u32'])) for (let k = 0; k < count && i < n; k++, i++) { samples[i].dts = t; samples[i].dur = delta; t += delta; }
  const ctts = readEntries(kid(stbl, 'ctts'), ['u32', 'cto']);
  if (ctts) { i = 0; for (const [count, off] of ctts) for (let k = 0; k < count && i < n; k++, i++) samples[i].cto = off; }
  const stss = readEntries(kid(stbl, 'stss'), ['u32']);
  if (stss) { for (const x of samples) x.sync = false; for (const [num] of stss) if (samples[num - 1]) samples[num - 1].sync = true; }
  const elst = readElst(kid(kid(trak, 'edts'), 'elst'));
  const edit = elst && elst.find(e => e.mt >= 0);
  return {
    trak, handler, timescale: times.timescale, mediaDuration: t, samples,
    hasCtts: !!ctts, hasStss: !!stss, elst, mediaTime: edit ? edit.mt : 0,
    stsd: kid(stbl, 'stsd'),
  };
}

// AAC-LC silent frames (mono / stereo), as used by common streaming players.
const AAC_SILENCE = {
  1: [0x00, 0xc8, 0x00, 0x80, 0x23, 0x80],
  2: [0x21, 0x00, 0x49, 0x90, 0x02, 0x19, 0x00, 0x23, 0x80],
};
function readDescriptor(u8, p) {
  const tag = u8[p++];
  let len = 0;
  for (let k = 0; k < 4; k++) { const b = u8[p++]; len = (len << 7) | (b & 0x7f); if (!(b & 0x80)) break; }
  return { tag, len, p };
}
function aacSilentFrame(track) {
  try {
    const u8 = track.stsd.u8;
    const entryStart = track.stsd.hdr + 8;
    if (fourcc(u8, entryStart + 4) !== 'mp4a') return null;
    const version = (u8[entryStart + 16] << 8) | u8[entryStart + 17];
    if (version !== 0) return null;
    // children of mp4a start after the 28-byte audio sample entry body
    const esdsAt = entryStart + 36;
    if (fourcc(u8, esdsAt + 4) !== 'esds') return null;
    let d = readDescriptor(u8, esdsAt + 12);
    if (d.tag !== 3) return null;
    let p = d.p + 2;
    const flags = u8[p++];
    if (flags & 0x80) p += 2;
    if (flags & 0x40) p += 1 + u8[p];
    if (flags & 0x20) p += 2;
    d = readDescriptor(u8, p);
    if (d.tag !== 4) return null;
    d = readDescriptor(u8, d.p + 13);
    if (d.tag !== 5) return null;
    const aot = u8[d.p] >> 3;
    const channels = (u8[d.p + 1] >> 3) & 0x0f;
    if (aot !== 2 || !AAC_SILENCE[channels]) return null;
    return new Uint8Array(AAC_SILENCE[channels]);
  } catch { return null; }
}

// ---------- re-timing ----------
const ptsOf = s => s.dts + s.cto;

function cutSamples(samples, c) {
  // Keep the decode-order prefix that contains every frame shown before c (frames after it may be needed as references).
  let k = 0;
  samples.forEach((s, i) => { if (ptsOf(s) < c) k = i + 1; });
  return samples.slice(0, Math.max(1, k));
}

function holdGeneric(samples, holds) {
  const n = samples.length;
  const pts = samples.map(ptsOf);
  const shiftP = new Array(n).fill(0), shiftD = new Array(n).fill(0);
  let extraLast = 0;
  for (const h of holds) {
    let s = 0;
    for (let i = 0; i < n; i++) if (pts[i] < h.c) s = i + 1;
    s = Math.max(s, 1);
    for (let i = 0; i < n; i++) if (pts[i] >= h.c) shiftP[i] += h.d;
    if (s >= n) extraLast += h.d;
    else for (let i = s; i < n; i++) shiftD[i] += h.d;
  }
  const out = samples.map((x, i) => ({ ...x, dts: x.dts + shiftD[i], cto: x.cto + shiftP[i] - shiftD[i] }));
  for (let i = 0; i < n - 1; i++) out[i].dur = out[i + 1].dts - out[i].dts;
  out[n - 1].dur = samples[n - 1].dur + extraLast;
  return out;
}

function holdAudio(samples, holds, frame) {
  const durs = new Map();
  for (const s of samples) durs.set(s.dur, (durs.get(s.dur) || 0) + 1);
  const frameDur = [...durs.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const sorted = [...holds].sort((a, b) => a.c - b.c);
  const out = [];
  let hi = 0, carry = 0;
  for (let i = 0; i <= samples.length; i++) {
    const s = samples[i];
    const pts = s ? ptsOf(s) : Infinity;
    while (hi < sorted.length && sorted[hi].c <= pts) {
      const want = sorted[hi].d + carry;
      const k = Math.max(0, Math.round(want / frameDur));
      carry = want - k * frameDur;
      const sdi = (s || samples[samples.length - 1]).sdi;
      for (let j = 0; j < k; j++) out.push({ bytes: frame, size: frame.length, dur: frameDur, cto: 0, sync: true, sdi });
      hi++;
    }
    if (s) out.push({ ...s });
  }
  let t = 0;
  for (const x of out) { x.dts = t; t += x.dur; }
  return out;
}

// ---------- writing ----------
// A plain Uint8Array view (Node's Buffer.slice() would not copy).
function asBytes(input) {
  return input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
}

function u8concat(parts) {
  const len = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function makeBox(type, ...parts) {
  const body = u8concat(parts);
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}
function fullHead(version, flags = 0) { return new Uint8Array([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]); }
function table(type, version, rows, widths) {
  // widths: per-column 4 or 8 (bytes); negative 4 = signed
  const rowBytes = widths.reduce((s, w) => s + Math.abs(w), 0);
  const body = new Uint8Array(4 + rows.length * rowBytes);
  const dv = new DataView(body.buffer);
  dv.setUint32(0, rows.length);
  let q = 4;
  for (const r of rows) {
    widths.forEach((w, i) => {
      if (w === 8) dv.setBigUint64(q, BigInt(r[i]));
      else if (w === -8) dv.setBigInt64(q, BigInt(r[i]));
      else if (w === -4) dv.setInt32(q, r[i]);
      else dv.setUint32(q, r[i]);
      q += Math.abs(w);
    });
  }
  return makeBox(type, fullHead(version), body);
}
function rle(values) {
  const out = [];
  for (const v of values) { const last = out[out.length - 1]; if (last && last[1] === v) last[0]++; else out.push([1, v]); }
  return out;
}
function patchDuration(box, duration) {
  // mvhd / mdhd / tkhd: copy and set the duration field
  const out = new Uint8Array(box.u8);
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const v = out[box.hdr];
  const p = box.hdr + 4;
  const at = box.type === 'tkhd' ? (v === 1 ? p + 24 : p + 16) : (v === 1 ? p + 20 : p + 12);
  if (v === 1) dv.setBigUint64(at, BigInt(Math.max(0, Math.round(duration))));
  else dv.setUint32(at, Math.max(0, Math.min(0xFFFFFFFF, Math.round(duration))));
  return out;
}

function buildStbl(track, chunks) {
  const { samples } = track.out;
  const parts = [];
  for (const c of track.stbl.children) {
    if (c.type === 'stsd') parts.push(c.u8);
  }
  parts.push(table('stts', 0, rle(samples.map(s => s.dur)), [4, 4]));
  if (track.hasCtts || samples.some(s => s.cto)) {
    const neg = samples.some(s => s.cto < 0);
    parts.push(table('ctts', neg ? 1 : 0, rle(samples.map(s => s.cto)), [4, neg ? -4 : 4]));
  }
  if (track.hasStss) parts.push(table('stss', 0, samples.map((s, i) => [s.sync ? i + 1 : 0]).filter(r => r[0]), [4]));
  const stscRows = [];
  chunks.forEach((c, i) => {
    const sdi = samples[c.from].sdi, spc = c.to - c.from;
    const last = stscRows[stscRows.length - 1];
    if (!last || last[1] !== spc || last[2] !== sdi) stscRows.push([i + 1, spc, sdi]);
  });
  parts.push(table('stsc', 0, stscRows, [4, 4, 4]));
  const sz = new Uint8Array(8 + samples.length * 4);
  const zdv = new DataView(sz.buffer);
  zdv.setUint32(4, samples.length);
  samples.forEach((s, i) => zdv.setUint32(8 + i * 4, s.size));
  parts.push(makeBox('stsz', fullHead(0), sz));
  parts.push(table('stco', 0, chunks.map(c => [c.offset || 0]), [4]));
  return makeBox('stbl', ...parts);
}

function rebuild(box, replace) {
  // Rebuild a container, replacing children through replace(child) -> Uint8Array | null (drop) | undefined (keep)
  const parts = [];
  for (const c of box.children) {
    const r = replace(c);
    if (r === null) continue;
    parts.push(r === undefined ? c.u8 : r);
  }
  return makeBox(box.type, ...parts);
}

function buildMoov(moov, mvhdTimes, tracks, chunksByTrack) {
  let movieDur = 0;
  for (const t of tracks) movieDur = Math.max(movieDur, t.out.tkhdDuration);
  return rebuild(moov, c => {
    if (c.type === 'mvhd') return patchDuration(c, movieDur);
    if (c.type === 'trak') {
      const t = tracks.find(x => x.trak === c);
      return rebuild(c, tc => {
        if (tc.type === 'tkhd') return patchDuration(tc, t.out.tkhdDuration);
        if (tc.type === 'edts') {
          const v = t.out.elst.some(e => e.seg > 0xFFFFFFFF || Math.abs(e.mt) > 0x7FFFFFFF) ? 1 : 0;
          return makeBox('edts', table('elst', v, t.out.elst.map(e => [e.seg, e.mt, e.rate]), v ? [8, -8, -4] : [4, -4, -4]));
        }
        if (tc.type === 'mdia') {
          return rebuild(tc, mc => {
            if (mc.type === 'mdhd') return patchDuration(mc, t.out.mediaDuration);
            if (mc.type === 'minf') return rebuild(mc, nc => (nc.type === 'stbl' ? buildStbl(t, chunksByTrack.get(t)) : undefined));
            return undefined;
          });
        }
        return undefined;
      });
    }
    return undefined;
  });
}

function sliceOfMovie(u8, holdsMs, cutMs) {
  const top = parseBoxes(u8, 0, u8.length);
  const moov = top.find(b => b.type === 'moov');
  if (!moov) throw new Error('Not an MP4 file (no movie header).');
  if (top.some(b => b.type === 'moof') || kid(moov, 'mvex')) throw new Error('Fragmented MP4 files are not supported.');
  const mvhdTimes = readTimes(kid(moov, 'mvhd'));
  const tracks = moov.children.filter(c => c.type === 'trak').map(readTrack);
  for (const t of tracks) t.stbl = kid(kid(kid(t.trak, 'mdia'), 'minf'), 'stbl');
  return { top, moov, mvhdTimes, tracks };
}

export function probeMp4(input) {
  const u8 = asBytes(input);
  const { mvhdTimes, tracks } = sliceOfMovie(u8);
  return {
    durationMs: Math.round(mvhdTimes.duration / mvhdTimes.timescale * 1000),
    tracks: tracks.map(t => ({ handler: t.handler, timescale: t.timescale, samples: t.samples.length, silenceSupported: t.handler === 'soun' ? !!aacSilentFrame(t) : null })),
  };
}

// holds: [{ at, dur }] in ms of the source presentation; cutMs: optional end point in ms.
// Returns { bytes: Uint8Array, durationMs }.
export function retimeMp4(input, holds = [], cutMs = null) {
  const u8 = asBytes(input);
  const { top, moov, mvhdTimes, tracks } = sliceOfMovie(u8);
  const movieTs = mvhdTimes.timescale;
  for (const t of tracks) {
    const ts = t.timescale;
    let samples = t.samples;
    if (!samples.length) { t.out = { samples, mediaDuration: 0, elst: t.elst || [], tkhdDuration: 0 }; continue; }
    if (cutMs != null) samples = cutSamples(samples, t.mediaTime + Math.round(cutMs * ts / 1000));
    const minPts = Math.min(...samples.map(ptsOf));
    const hs = holds.filter(h => h.dur > 0 && (cutMs == null || h.at < cutMs))
      .map(h => ({ c: Math.max(t.mediaTime + Math.round(h.at * ts / 1000), minPts + 1), d: Math.round(h.dur * ts / 1000) }));
    const silent = t.handler === 'soun' && hs.length ? aacSilentFrame(t) : null;
    if (hs.length) samples = silent ? holdAudio(samples, hs, silent) : holdGeneric(samples, hs);
    const mediaDuration = samples.reduce((s, x) => s + x.dur, 0);
    const delta = Math.round((mediaDuration - t.mediaDuration) * movieTs / ts);
    let elst = null, tkhdDuration;
    if (t.elst && t.elst.length) {
      elst = t.elst.map(e => ({ ...e }));
      let li = -1;
      elst.forEach((e, i) => { if (e.mt >= 0) li = i; });
      if (li >= 0) elst[li].seg = Math.max(0, elst[li].seg + delta);
      tkhdDuration = elst.reduce((s, e) => s + e.seg, 0);
    } else {
      tkhdDuration = Math.round(mediaDuration * movieTs / ts);
    }
    t.out = { samples, mediaDuration, elst: elst || [], tkhdDuration };
  }

  // Chunks of up to ~0.5 s per track, interleaved by time.
  const chunksByTrack = new Map();
  const all = [];
  for (const t of tracks) {
    const list = [];
    const s = t.out.samples;
    const maxDur = t.timescale / 2;
    let from = 0, bytes = 0;
    for (let i = 0; i <= s.length; i++) {
      const split = i === s.length || (i > from && (s[i].dts - s[from].dts >= maxDur || bytes >= 1 << 20 || s[i].sdi !== s[from].sdi));
      if (split && i > from) { const c = { track: t, from, to: i, start: s[from].dts / t.timescale }; list.push(c); all.push(c); from = i; bytes = 0; }
      if (i < s.length) bytes += s[i].size;
    }
    chunksByTrack.set(t, list);
  }
  all.sort((a, b) => a.start - b.start || tracks.indexOf(a.track) - tracks.indexOf(b.track));

  let mdatSize = 0;
  for (const c of all) for (let i = c.from; i < c.to; i++) mdatSize += c.track.out.samples[i].size;
  const ftyp = top.find(b => b.type === 'ftyp');
  const head = ftyp ? ftyp.u8 : new Uint8Array(0);
  const mdatHdr = mdatSize + 8 > 0xFFFFFFFF ? 16 : 8;
  // First pass to learn the moov size (offsets do not change its size), then the real one.
  const moovSize = buildMoov(moov, mvhdTimes, tracks, chunksByTrack).length;
  let pos = head.length + moovSize + mdatHdr;
  for (const c of all) { c.offset = pos; for (let i = c.from; i < c.to; i++) pos += c.track.out.samples[i].size; }
  if (pos > 0xFFFFFFFF) throw new Error('Video too large.');
  const newMoov = buildMoov(moov, mvhdTimes, tracks, chunksByTrack);

  const out = new Uint8Array(pos);
  out.set(head, 0);
  out.set(newMoov, head.length);
  const dv = new DataView(out.buffer);
  let q = head.length + newMoov.length;
  if (mdatHdr === 16) { dv.setUint32(q, 1); out.set([109, 100, 97, 116], q + 4); dv.setBigUint64(q + 8, BigInt(mdatSize + 16)); }
  else { dv.setUint32(q, mdatSize + 8); out.set([109, 100, 97, 116], q + 4); }
  q += mdatHdr;
  for (const c of all) {
    for (let i = c.from; i < c.to; i++) {
      const s = c.track.out.samples[i];
      out.set(s.bytes || u8.subarray(s.off, s.off + s.size), q);
      q += s.size;
    }
  }
  let movieDur = 0;
  for (const t of tracks) movieDur = Math.max(movieDur, t.out.tkhdDuration);
  return { bytes: out, durationMs: Math.round(movieDur / movieTs * 1000) };
}
