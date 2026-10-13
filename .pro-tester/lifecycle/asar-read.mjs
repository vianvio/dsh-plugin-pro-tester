import { readFileSync } from 'node:fs';
const buf = readFileSync('/Applications/DeepSeek Harness.app/Contents/Resources/app.asar');
const headerSize = buf.readUInt32LE(12);
const header = JSON.parse(buf.subarray(16, 16 + headerSize).toString('utf8'));
function walk(node, prefix, out) {
  for (const [name, val] of Object.entries(node.files ?? {})) {
    const p = prefix + '/' + name;
    if (val.files) walk(val, p, out); else out.push({ p, size: val.size, offset: val.offset });
  }
}
const out = [];
walk(header, '', out);
const arg = process.argv[2];
if (arg === '--extract') {
  const target = process.argv[3];
  const entry = out.find(e => e.p === target);
  if (!entry) { console.error('not found'); process.exit(1); }
  const start = 16 + headerSize + Number(entry.offset);
  process.stdout.write(buf.subarray(start, start + entry.size));
} else {
  const re = new RegExp(arg);
  console.log(out.filter(e => re.test(e.p)).slice(0, 60).map(e => `${e.p} ${e.size}`).join('\n'));
}
