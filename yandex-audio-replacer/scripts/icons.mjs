import { deflateSync } from "node:zlib";
import { mkdir, writeFile } from "node:fs/promises";
function crc32(buf) {
  let crc = 0xffffffff;
  for (const b of buf) {
    crc ^= b;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type),
    len = Buffer.alloc(4),
    crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([len, name, data, crc]);
}
await mkdir("public/icons", { recursive: true });
for (const n of [16, 48, 128]) {
  const raw = Buffer.alloc((n * 4 + 1) * n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = y * (n * 4 + 1) + 1 + x * 4;
      const dx = x / n,
        dy = y / n;
      const round =
        (dx > 0.16 && dx < 0.84) ||
        (dy > 0.16 && dy < 0.84) ||
        Math.hypot(Math.min(dx, 1 - dx) - 0.16, Math.min(dy, 1 - dy) - 0.16) <
          0.16;
      const bar = [0.26, 0.46, 0.66].some(
        (bx, j) =>
          dx > bx &&
          dx < bx + 0.09 &&
          Math.abs(dy - 0.5) < [0.15, 0.28, 0.2][j],
      );
      raw[i] = bar ? 25 : 245;
      raw[i + 1] = bar ? 25 : 227;
      raw[i + 2] = bar ? 25 : 39;
      raw[i + 3] = round ? 255 : 0;
    }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(n);
  ihdr.writeUInt32BE(n, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  await writeFile(
    `public/icons/${n}.png`,
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}
