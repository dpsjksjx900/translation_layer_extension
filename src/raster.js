import {MAX_PIXELS} from './model.js';

export async function rasterInfo(blob, path) {
  const bytes = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
  const ascii = (start, size) => String.fromCharCode(...bytes.slice(start, start + size));
  const view = new DataView(bytes.buffer);
  let width, height, type;
  if (/\.png$/i.test(path) && bytes.length >= 24 && ascii(0, 8) === '\x89PNG\r\n\x1a\n' && ascii(12, 4) === 'IHDR') {
    width = view.getUint32(16);
    height = view.getUint32(20);
    type = 'image/png';
  } else if (/\.webp$/i.test(path) && bytes.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const chunk = ascii(12, 4);
    if (chunk === 'VP8X') {
      width = 1 + bytes[24] + bytes[25] * 256 + bytes[26] * 65536;
      height = 1 + bytes[27] + bytes[28] * 256 + bytes[29] * 65536;
    } else if (chunk === 'VP8L' && bytes[20] === 47) {
      const dimensions = view.getUint32(21, true);
      width = 1 + (dimensions & 0x3fff);
      height = 1 + ((dimensions >>> 14) & 0x3fff);
    } else if (chunk === 'VP8 ' && ascii(23, 3) === '\x9d\x01\x2a') {
      width = view.getUint16(26, true) & 0x3fff;
      height = view.getUint16(28, true) & 0x3fff;
    }
    type = 'image/webp';
  }
  if (!width || !height || width * height > MAX_PIXELS) throw new Error('Invalid or oversized raster layer');
  return {blob: blob.slice(0, blob.size, type), width, height};
}

export async function rasterBlob(blob, path) {
  return (await rasterInfo(blob, path)).blob;
}

export async function serializeBlob(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 16384) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  }
  return {base64: btoa(binary), type: blob.type};
}

