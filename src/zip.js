import {safePart} from './model.js';

export const MAX_ZIP = 2 * 1024 * 1024 * 1024;
const invalid = () => new Error('Invalid, split, or ZIP64 archive');
const utf8 = new TextDecoder('utf-8', {fatal: true});
const crcTable = Uint32Array.from({length: 256}, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

/** @param {Blob} blob */
export async function* zipEntries(blob) {
  const tailStart = Math.max(0, blob.size - 65557);
  const tail = new DataView(await blob.slice(tailStart).arrayBuffer());
  let end = tail.byteLength - 22;
  for (; end >= 0; end--) {
    if (tail.getUint32(end, true) === 0x06054b50 &&
      end + 22 + tail.getUint16(end + 20, true) === tail.byteLength) break;
  }
  if (end < 0 || tail.getUint32(end + 4, true)) throw invalid();
  const count = tail.getUint16(end + 10, true);
  const size = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  if (count === 65535 || count !== tail.getUint16(end + 8, true) ||
    start + size > tailStart + end || size > 32 * 1024 * 1024) throw invalid();

  const bytes = await blob.slice(start, start + size).arrayBuffer();
  const directory = new DataView(bytes);
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > size || directory.getUint32(cursor, true) !== 0x02014b50) throw invalid();
    const length = directory.getUint16(cursor + 28, true);
    const next = cursor + 46 + length + directory.getUint16(cursor + 30, true) +
      directory.getUint16(cursor + 32, true);
    const offset = directory.getUint32(cursor + 42, true);
    const compressed = directory.getUint32(cursor + 20, true);
    if (next > size || offset + 30 + compressed > start || directory.getUint16(cursor + 34, true)) throw invalid();
    const nameBytes = new Uint8Array(bytes, cursor + 46, length);
    let path;
    try { path = utf8.decode(nameBytes); }
    catch { cursor = next; continue; }
    if (path.length <= 4096 && path.split('/').length <= 64 && path.split('/').every(safePart) &&
      (path.split('/').at(-1) === 'translations.json' || /\.(png|webp)$/i.test(path))) {
      yield {path, offset, compressed, size: directory.getUint32(cursor + 24, true),
        method: directory.getUint16(cursor + 10, true), flags: directory.getUint16(cursor + 8, true),
        crc: directory.getUint32(cursor + 16, true), start};
    }
    cursor = next;
  }
}

/** @param {Blob} blob */
export async function readZipEntry(blob, entry, max) {
  if (entry.size > max) throw new Error('ZIP entry exceeds the size limit');
  if (entry.flags & 1 || ![0, 8].includes(entry.method)) {
    throw new Error('ZIP entry must be unencrypted and stored or deflated');
  }
  const header = new DataView(await blob.slice(entry.offset, entry.offset + 30).arrayBuffer());
  if (header.byteLength !== 30 || header.getUint32(0, true) !== 0x04034b50 ||
    header.getUint16(8, true) !== entry.method || header.getUint16(6, true) & 1) throw invalid();
  const start = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  if (start + entry.compressed > entry.start) throw invalid();
  const payload = blob.slice(start, start + entry.compressed);
  if (entry.method === 0 && payload.size !== entry.size) throw invalid();
  const stream = entry.method === 8
    ? payload.stream().pipeThrough(new DecompressionStream('deflate-raw')) : payload.stream();
  const reader = stream.getReader();
  const output = new Uint8Array(entry.size);
  let written = 0;
  let crc = 0xffffffff;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (written + value.length > output.length) {
        await reader.cancel();
        throw invalid();
      }
      output.set(value, written);
      written += value.length;
      for (const byte of value) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
    }
  } catch {
    throw invalid();
  } finally {
    reader.releaseLock();
  }
  if (written !== output.length || ((crc ^ 0xffffffff) >>> 0) !== entry.crc) throw invalid();
  return new Blob([output]);
}
