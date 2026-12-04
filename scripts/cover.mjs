// -----------------------------------------------------------------------------
// Generates cover.png (800×534, the store size): a Madrid dusk gradient, a
// bus at a stop pole on the left, and an arrivals board on the right (line
// badges and minute bars). No EMT logo nor EMT lettering (an unofficial
// integration). Plain Node (zlib), no dependency. Run: npm run cover
// -----------------------------------------------------------------------------

import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const WIDTH = 800;
const HEIGHT = 534;
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * Math.min(1, Math.max(0, t))));
const smooth = (edge, distance) => Math.min(1, Math.max(0, edge - distance + 0.5));

const SKY_TOP = [24, 38, 74];
const SKY_LOW = [214, 120, 84];
const ROAD = [52, 56, 66];
const PANEL = [20, 30, 54];
const WHITE = [236, 240, 246];
const MUTED = [110, 124, 150];
const BUS = [38, 92, 168];
const WINDOW = [176, 214, 236];
const WHEEL = [24, 24, 28];
const BADGES = [
  [214, 52, 48],
  [38, 92, 168],
  [0, 150, 110],
  [240, 170, 40],
];
const MINUTES = [2, 6, 11, 17];

function roundedBox(x, y, cx, cy, halfW, halfH, radius) {
  const dx = Math.max(Math.abs(x - cx) - halfW + radius, 0);
  const dy = Math.max(Math.abs(y - cy) - halfH + radius, 0);
  return Math.hypot(dx, dy) - radius;
}

function pixel(x, y) {
  let color = mix(SKY_TOP, SKY_LOW, (y - 60) / 360);
  // Skyline.
  const towers = [
    [20, 300],
    [70, 250],
    [120, 320],
    [180, 270],
    [240, 230],
    [300, 290],
    [360, 260],
    [410, 310],
  ];
  for (const [cx, top] of towers) {
    if (Math.abs(x - cx) < 26 && y > top && y < 400) color = mix(PANEL, SKY_TOP, 0.4);
  }
  // Road and kerb.
  if (y >= 420) color = ROAD;
  if (y >= 412 && y < 420) color = MUTED;
  // Bus.
  const body = roundedBox(x, y, 200, 360, 160, 52, 16);
  color = mix(color, BUS, smooth(0, body));
  if (body < -4) {
    const wx = (x - 52) % 46;
    if (x > 52 && x < 330 && wx > 6 && wx < 40 && y > 320 && y < 356) color = WINDOW;
    if (x > 335 && x < 352 && y > 320 && y < 400) color = WINDOW;
    if (y > 380 && y < 388) color = WHITE;
  }
  for (const cx of [100, 300]) {
    const d = Math.hypot(x - cx, y - 412);
    if (d < 22) color = d < 9 ? MUTED : WHEEL;
  }
  // Stop pole and its round sign (plain, no lettering).
  if (Math.abs(x - 395) < 3 && y > 250 && y < 412) color = MUTED;
  if (Math.hypot(x - 395, y - 250) < 22) color = BADGES[0];
  if (Math.hypot(x - 395, y - 250) < 13) color = WHITE;
  // Arrivals board.
  const board = roundedBox(x, y, 620, 270, 150, 170, 22);
  color = mix(color, PANEL, smooth(0, board));
  if (board < -2) {
    for (const [i, minutes] of MINUTES.entries()) {
      const cy = 160 + i * 74;
      if (roundedBox(x, y, 510, cy, 18, 14, 6) < 0) color = BADGES[i];
      const name = roundedBox(x, y, 590, cy - 8, 44, 6, 6);
      if (name < 0) color = WHITE;
      const sub = roundedBox(x, y, 575, cy + 12, 29, 4, 4);
      if (sub < 0) color = MUTED;
      const half = (40 - minutes * 2) / 2;
      const bar = roundedBox(x, y, 700 - half, cy, half + 6, 10, 8);
      if (bar < 0) color = mix([250, 214, 120], WHITE, i / 4);
    }
  }
  return color;
}
const raw = Buffer.alloc((WIDTH * 3 + 1) * HEIGHT);
for (let y = 0; y < HEIGHT; y += 1) {
  const row = y * (WIDTH * 3 + 1);
  raw[row] = 0;
  for (let x = 0; x < WIDTH; x += 1) {
    const [r, g, b] = pixel(x, y);
    raw.set([r, g, b], row + 1 + x * 3);
  }
}

const header = Buffer.alloc(13);
header.writeUInt32BE(WIDTH, 0);
header.writeUInt32BE(HEIGHT, 4);
header[8] = 8; // bit depth
header[9] = 2; // RGB
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(new URL('../cover.png', import.meta.url), png);
console.log(`cover.png: ${WIDTH}×${HEIGHT}, ${png.length} bytes`);
