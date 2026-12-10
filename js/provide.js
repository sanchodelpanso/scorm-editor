// Storyline "globalProvideData" data files:
//   window.globalProvideData('kind', '<JSON encoded as a single-quoted JS string>');
// Parsed without evaluating the file, so a course zip never runs code inside the editor.

const BOM = '\uFEFF';
const HEAD = /^\s*window\.globalProvideData\(\s*'([^'\\]*)'\s*,\s*'/;
const SIMPLE = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };

export function parse(text) {
  const s = text.startsWith(BOM) ? text.slice(1) : text;
  const m = HEAD.exec(s);
  if (!m) throw new Error('Not a Storyline data file (globalProvideData call not found)');
  const parts = [];
  const re = /[\\']/g;
  let i = m[0].length;
  re.lastIndex = i;
  for (;;) {
    const hit = re.exec(s);
    if (!hit) throw new Error('Unterminated string in Storyline data file');
    parts.push(s.slice(i, hit.index));
    if (hit[0] === "'") break;
    const e = s[hit.index + 1];
    let next = hit.index + 2;
    if (e === 'u') {
      if (s[next] === '{') { const end = s.indexOf('}', next); parts.push(String.fromCodePoint(parseInt(s.slice(next + 1, end), 16))); next = end + 1; }
      else { parts.push(String.fromCharCode(parseInt(s.slice(next, next + 4), 16))); next += 4; }
    } else if (e === 'x') { parts.push(String.fromCharCode(parseInt(s.slice(next, next + 2), 16))); next += 2; }
    else if (e === '\r') { if (s[next] === '\n') next++; } // line continuation
    else if (e === '\n' || e === '\u2028' || e === '\u2029') { /* line continuation */ }
    else parts.push(e in SIMPLE ? SIMPLE[e] : e);
    i = next;
    re.lastIndex = i;
  }
  return { kind: m[1], data: JSON.parse(parts.join('')) };
}

export function serialize(kind, data) {
  const lit = JSON.stringify(data)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return BOM + "window.globalProvideData('" + kind + "', '" + lit + "');";
}
