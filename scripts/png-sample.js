'use strict';
/**
 * 极简 PNG 采样器：只依赖 node:zlib，支持 8 位 RGB / RGBA、非隔行（Chrome 截图就这一种）。
 * 用于「背景到底有没有颜色」这类必须看真实像素的断言。
 */
const zlib = require('node:zlib');

function decode(buffer) {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG');
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let bitDepth = 0;
  const idat = [];

  while (pos < buffer.length) {
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString('ascii', pos + 4, pos + 8);
    const data = buffer.subarray(pos + 8, pos + 8 + length);
    pos += 12 + length;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error('不支持隔行 PNG');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (bitDepth !== 8) throw new Error(`只支持 8 位 PNG（收到 ${bitDepth}）`);
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels) throw new Error(`不支持的 colorType ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);

  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[offset];
    offset += 1;
    const lineStart = offset;
    offset += stride;
    const current = pixels.subarray(y * stride, (y + 1) * stride);
    const previous = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null;

    for (let x = 0; x < stride; x += 1) {
      const rawByte = raw[lineStart + x];
      const left = x >= channels ? current[x - channels] : 0;
      const up = previous ? previous[x] : 0;
      const upLeft = previous && x >= channels ? previous[x - channels] : 0;
      let value = rawByte;

      if (filter === 1) {
        value = rawByte + left;
      } else if (filter === 2) {
        value = rawByte + up;
      } else if (filter === 3) {
        value = rawByte + ((left + up) >> 1);
      } else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        value = rawByte + predictor;
      }
      current[x] = value & 0xff;
    }
  }

  return { width, height, channels, pixels };
}

function sample(image, x, y) {
  const px = Math.max(0, Math.min(image.width - 1, Math.round(x)));
  const py = Math.max(0, Math.min(image.height - 1, Math.round(y)));
  const index = (py * image.width + px) * image.channels;
  return {
    r: image.pixels[index],
    g: image.pixels[index + 1],
    b: image.pixels[index + 2],
  };
}

/** 颜色是否有可见的色调：不是纯白，且不是灰阶。 */
function tinted(color, { whiteGap = 4, saturation = 3 } = {}) {
  const gap = 255 - Math.min(color.r, color.g, color.b);
  const spread = Math.max(color.r, color.g, color.b) - Math.min(color.r, color.g, color.b);
  return gap >= whiteGap && spread >= saturation;
}

function average(list) {
  const total = list.reduce(
    (sum, color) => ({ r: sum.r + color.r, g: sum.g + color.g, b: sum.b + color.b }),
    { r: 0, g: 0, b: 0 }
  );
  const n = Math.max(1, list.length);
  return { r: Math.round(total.r / n), g: Math.round(total.g / n), b: Math.round(total.b / n) };
}

module.exports = { decode, sample, tinted, average };
