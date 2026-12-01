const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, pixelFn) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);

  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y, width, height);
      const idx = rowStart + 1 + x * 4;
      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = a;
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inDist = Math.min(Math.max(qx, qy), 0);
  return outDist + inDist - r;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const c1 = vx * wx + vy * wy;
  if (c1 <= 0) return Math.hypot(px - ax, py - ay);
  const c2 = vx * vx + vy * vy;
  if (c2 <= c1) return Math.hypot(px - bx, py - by);
  const t = c1 / c2;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function renderLogoPixel(x, y, w, h) {
  const nx = (x + 0.5) / w * 2 - 1;
  const ny = (y + 0.5) / h * 2 - 1;
  const aa = 2.5 / w;

  // Rounded square background in luminous "Vae+蓝" concert-sea gradient (#269BFF -> #125CB8)
  const boxDist = sdRoundedBox(nx, ny, 0.88, 0.88, 0.24);
  if (boxDist > aa) return [0, 0, 0, 0];

  const bgAlpha = boxDist < -aa ? 1 : (aa - boxDist) / (2 * aa);
  const grad = Math.max(0, Math.min(1, (nx + ny + 2) * 0.25));
  let r = Math.round(38 * (1 - grad) + 18 * grad);
  let g = Math.round(155 * (1 - grad) + 92 * grad);
  let b = Math.round(255 * (1 - grad) + 184 * grad);

  // Subtle top-left stage-light glow
  const glowDist = Math.hypot(nx + 0.45, ny + 0.45);
  const glow = Math.max(0, 1 - glowDist / 1.15) * 0.22;
  r = Math.min(255, Math.round(r + (140 - r) * glow));
  g = Math.min(255, Math.round(g + (218 - g) * glow));
  b = Math.min(255, Math.round(b + (255 - b) * glow));

  // Stylized "V" (for Vae / Va译) whose right arm flows into an eighth-note flag (♪)
  const stroke = 0.082;
  const dLeftArm = distToSegment(nx, ny, -0.48, -0.18, -0.10, 0.44);
  const dRightArm = distToSegment(nx, ny, -0.10, 0.44, 0.14, -0.40);
  const dFlag1 = distToSegment(nx, ny, 0.14, -0.40, 0.36, -0.22);
  const dFlag2 = distToSegment(nx, ny, 0.36, -0.22, 0.32, -0.02);
  const vMusicDist = Math.min(dLeftArm, dRightArm, dFlag1, dFlag2) - stroke;

  // Small subtle musical note head accent at bottom of V vertex
  const noteHeadDist = Math.hypot((nx + 0.11) * 0.9, (ny - 0.44) * 1.15) - 0.105;

  // "Vae+" 4-point star sparkle (+) in top-right with clear separation
  const sx = nx - 0.54;
  const sy = ny + 0.48;
  const starArm = Math.min(
    distToSegment(sx, sy, -0.13, 0.0, 0.13, 0.0) - 0.028,
    distToSegment(sx, sy, 0.0, -0.13, 0.0, 0.13) - 0.028
  );
  const starCore = Math.hypot(sx, sy) - 0.052;
  const starDist = Math.min(starArm, starCore);

  if (starDist < aa) {
    const t = starDist < -aa ? 1 : (aa - starDist) / (2 * aa);
    // Crisp ice-white star (#D6F2FF)
    r = Math.round(r * (1 - t) + 214 * t);
    g = Math.round(g * (1 - t) + 242 * t);
    b = Math.round(b * (1 - t) + 255 * t);
  }

  const mainMarkDist = Math.min(vMusicDist, noteHeadDist);
  if (mainMarkDist < aa) {
    const t = mainMarkDist < -aa ? 1 : (aa - mainMarkDist) / (2 * aa);
    r = Math.round(r * (1 - t) + 255 * t);
    g = Math.round(g * (1 - t) + 255 * t);
    b = Math.round(b * (1 - t) + 255 * t);
  }

  return [r, g, b, Math.round(bgAlpha * 255)];
}

const assetsDir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(assetsDir, { recursive: true });

fs.writeFileSync(path.join(assetsDir, 'icon.png'), encodePng(256, 256, renderLogoPixel));
fs.writeFileSync(path.join(assetsDir, 'tray.png'), encodePng(32, 32, renderLogoPixel));
console.log('Generated assets/icon.png (256x256) and assets/tray.png (32x32).');
