import { readFileSync } from 'node:fs';
const buf = readFileSync('/Applications/DeepSeek Harness.app/Contents/Resources/app.asar');
const headerSize = buf.readUInt32LE(12);
const header = JSON.parse(buf.subarray(16, 16 + headerSize).toString('utf8'));
const base = 16 + headerSize;
function walk(node, prefix, out) {
  for (const [name, val] of Object.entries(node.files ?? {})) {
    const p = prefix + '/' + name;
    if (val.files) walk(val, p, out); else out.push({ p, size: val.size, offset: Number(val.offset) });
  }
}
const all = []; walk(header, '', all);
const re = new RegExp(process.argv[2]);
const pat = new RegExp(process.argv[3]);
for (const e of all) {
  if (!/\.(js|mjs|cjs)$/.test(e.p) || e.size > 3_000_000) continue;
  if (!re.test(e.p)) continue;
  const text = buf.subarray(base + e.offset, base + e.offset + e.size).toString('utf8');
  const lines = text.split('\n');
  lines.forEach((l, i) => { if (pat.test(l)) console.log(`${e.p}:${i + 1}: ${l.trim().slice(0, 180)}`); });
}
