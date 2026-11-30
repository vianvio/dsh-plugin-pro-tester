/**
 * 极简 tar.gz 读取器：只做安装器需要的事——把 npm 打出来的 tgz 解成 `{ path, type, data }`。
 *
 * 为什么不用系统 `tar`：安装包要发给别人，macOS / Linux / Windows 上的 tar 版本与参数各不相同
 * （`--strip-components` 在 Windows 自带 bsdtar 上写法也不一样）。这里只用 Node 自带 zlib，
 * 解包行为在三平台上完全一致。只认 npm 包会出现的形状：普通文件、目录、符号链接；
 * pax 头（长路径）与 GNU 长文件名都处理，其它类型跳过。
 */
import { gunzipSync } from 'node:zlib';

const BLOCK = 512;

/** tar 头的字符串字段：NUL 结尾，后面是填充。 */
function field(buffer, start, length) {
  const slice = buffer.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
}

/** 尺寸字段：常规是八进制；GNU 的 base-256 形状（首字节最高位为 1）也要认。非法字段返回 NaN 由调用方抛错。 */
function sizeOf(header) {
  const slice = header.subarray(124, 136);
  if (slice[0] & 0x80) {
    let value = 0n;
    for (const byte of slice) value = (value << 8n) | BigInt(byte & 0xff);
    return Number(value & ((1n << (8n * BigInt(slice.length) - 1n)) - 1n));
  }
  const raw = slice.toString('ascii').replace(/\0.*$/s, '').trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) return Number.NaN;
  return parseInt(raw, 8);
}

/** pax 扩展头：`<长度> <键>=<值>\n` 连写，只需要 path / linkpath。 */
function parsePax(body) {
  const out = {};
  let offset = 0;
  while (offset < body.length) {
    const space = body.indexOf(0x20, offset);
    if (space < 0) break;
    const length = parseInt(body.subarray(offset, space).toString('ascii'), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const record = body.subarray(space + 1, offset + length - 1);
    const equals = record.indexOf(0x3d);
    if (equals > 0) out[record.subarray(0, equals).toString('utf8')] = record.subarray(equals + 1).toString('utf8');
    offset += length;
  }
  return out;
}

/**
 * 读一份 tar.gz。返回 `{ path, type: 'file' | 'dir' | 'symlink' | 'other', data, mode }`，
 * 顺序与归档一致。遇到截断直接抛错——半个包解出来的安装比报错难查得多。
 */
export function readTarGz(input) {
  const buffer = gunzipSync(Buffer.isBuffer(input) ? input : Buffer.from(input));
  const entries = [];
  let offset = 0;
  let pax = {};
  let longName;

  while (offset + BLOCK <= buffer.length) {
    const header = buffer.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const size = sizeOf(header);
    const type = String.fromCharCode(header[156] || 0x30);
    if (!Number.isFinite(size) || size < 0 || !Number.isSafeInteger(size)) {
      throw new Error('tar 头尺寸字段损坏（包不合法）');
    }
    if (offset + BLOCK + size > buffer.length) throw new Error('tar 数据被截断（包不完整）');
    const body = buffer.subarray(offset + BLOCK, offset + BLOCK + size);
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;

    if (type === 'x' || type === 'X') { pax = { ...pax, ...parsePax(body) }; continue; }
    if (type === 'g') continue;
    if (type === 'L') { longName = body.toString('utf8').replace(/\0.*$/s, ''); continue; }

    const base = field(header, 0, 100);
    const prefix = field(header, 345, 155);
    const path = (pax.path ?? longName ?? (prefix ? `${prefix}/${base}` : base)).replace(/^\.\//, '');
    const kind = type === '5' ? 'dir' : type === '0' || type === '7' ? 'file' : type === '2' ? 'symlink' : 'other';
    pax = {};
    longName = undefined;
    if (!path || path === '.') continue;
    entries.push({ path, type: kind, data: body, mode: parseInt(field(header, 100, 8) || '644', 8) });
  }
  return entries;
}
