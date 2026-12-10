// Audio helpers: decode, duration, and phrase detection (silences) with the Web Audio API.

export async function decodeAudio(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const copy = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
  const ctx = new OfflineAudioContext(1, 1, 44100);
  return ctx.decodeAudioData(copy);
}

export async function audioDurationMs(bytes) {
  try { return Math.round((await decodeAudio(bytes)).duration * 1000); }
  catch { throw new Error('This file could not be read as audio. Use an MP3 file.'); }
}

// Silent stretches (peak below noiseDb for at least minMs), like ffmpeg's silencedetect.
export function findSilences(audio, { noiseDb = -35, minMs = 250 } = {}) {
  const threshold = Math.pow(10, noiseDb / 20);
  const chans = [];
  for (let c = 0; c < audio.numberOfChannels; c++) chans.push(audio.getChannelData(c));
  const sr = audio.sampleRate;
  const win = Math.max(1, Math.round(sr / 100));
  const n = chans[0].length;
  const out = [];
  const ms = i => Math.round(i / sr * 1000);
  let start = null;
  for (let i = 0; i < n; i += win) {
    const e = Math.min(n, i + win);
    let peak = 0;
    for (const ch of chans) for (let j = i; j < e; j++) { const v = ch[j] < 0 ? -ch[j] : ch[j]; if (v > peak) peak = v; }
    if (peak < threshold) { if (start === null) start = i; }
    else if (start !== null) { if (ms(i - start) >= minMs) out.push({ start: ms(start), end: ms(i) }); start = null; }
  }
  if (start !== null && ms(n - start) >= minMs) out.push({ start: ms(start), end: ms(n) });
  return out;
}
