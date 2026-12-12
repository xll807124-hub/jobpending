/**
 * Generate simple line-style PNG tab icons (81x81) without external deps.
 * Replace later with iconfont exports under src/static/icons/tab/.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const outDir = path.resolve(__dirname, '../src/static/icons/tab')
fs.mkdirSync(outDir, { recursive: true })

const SIZE = 81
const GREEN = [0x52, 0x76, 0x5c, 0xff]
const GRAY = [0xac, 0xb1, 0x9f, 0xff]

function crc32(buf) {
  let c = ~0
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const typeBuf = Buffer.from(type)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])))
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function pngFromRgba(rgba) {
  const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE)
  for (let y = 0; y < SIZE; y++) {
    raw[y * (SIZE * 4 + 1)] = 0
    rgba.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(SIZE, 0)
  ihdr.writeUInt32BE(SIZE, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function blank() {
  return Buffer.alloc(SIZE * SIZE * 4, 0)
}

function setPixel(rgba, x, y, color) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return
  const i = (y * SIZE + x) * 4
  rgba[i] = color[0]
  rgba[i + 1] = color[1]
  rgba[i + 2] = color[2]
  rgba[i + 3] = color[3]
}

function drawLine(rgba, x0, y0, x1, y1, color, width = 3) {
  const dx = Math.abs(x1 - x0)
  const dy = Math.abs(y1 - y0)
  const sx = x0 < x1 ? 1 : -1
  const sy = y0 < y1 ? 1 : -1
  let err = dx - dy
  let x = x0
  let y = y0
  while (true) {
    for (let oy = -Math.floor(width / 2); oy <= Math.floor(width / 2); oy++) {
      for (let ox = -Math.floor(width / 2); ox <= Math.floor(width / 2); ox++) {
        setPixel(rgba, x + ox, y + oy, color)
      }
    }
    if (x === x1 && y === y1) break
    const e2 = 2 * err
    if (e2 > -dy) { err -= dy; x += sx }
    if (e2 < dx) { err += dx; y += sy }
  }
}

function drawRect(rgba, x, y, w, h, color, width = 3) {
  drawLine(rgba, x, y, x + w, y, color, width)
  drawLine(rgba, x + w, y, x + w, y + h, color, width)
  drawLine(rgba, x + w, y + h, x, y + h, color, width)
  drawLine(rgba, x, y + h, x, y, color, width)
}

function drawCircle(rgba, cx, cy, r, color, width = 3) {
  for (let a = 0; a < 360; a += 1) {
    const rad = (a * Math.PI) / 180
    const x = Math.round(cx + r * Math.cos(rad))
    const y = Math.round(cy + r * Math.sin(rad))
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) setPixel(rgba, x + ox, y + oy, color)
  }
  // thicken
  void width
}

const drawers = {
  home(color) {
    const rgba = blank()
    drawLine(rgba, 40, 18, 18, 36, color)
    drawLine(rgba, 40, 18, 62, 36, color)
    drawLine(rgba, 22, 34, 22, 62, color)
    drawLine(rgba, 58, 34, 58, 62, color)
    drawLine(rgba, 22, 62, 58, 62, color)
    drawRect(rgba, 34, 44, 12, 18, color)
    return rgba
  },
  briefcase(color) {
    const rgba = blank()
    drawRect(rgba, 16, 30, 48, 34, color)
    drawLine(rgba, 30, 30, 30, 24, color)
    drawLine(rgba, 50, 30, 50, 24, color)
    drawLine(rgba, 30, 24, 50, 24, color)
    drawLine(rgba, 16, 44, 64, 44, color)
    return rgba
  },
  calendar(color) {
    const rgba = blank()
    drawRect(rgba, 18, 24, 44, 40, color)
    drawLine(rgba, 18, 36, 62, 36, color)
    drawLine(rgba, 28, 18, 28, 28, color)
    drawLine(rgba, 52, 18, 52, 28, color)
    setPixel(rgba, 30, 46, color)
    setPixel(rgba, 40, 46, color)
    setPixel(rgba, 50, 46, color)
    return rgba
  },
  user(color) {
    const rgba = blank()
    drawCircle(rgba, 40, 30, 10, color)
    drawLine(rgba, 22, 62, 58, 62, color)
    drawLine(rgba, 22, 62, 28, 48, color)
    drawLine(rgba, 58, 62, 52, 48, color)
    drawLine(rgba, 28, 48, 52, 48, color)
    return rgba
  },
}

for (const [name, draw] of Object.entries(drawers)) {
  fs.writeFileSync(path.join(outDir, `${name}.png`), pngFromRgba(draw(GRAY)))
  fs.writeFileSync(path.join(outDir, `${name}-active.png`), pngFromRgba(draw(GREEN)))
  console.log('wrote', name)
}
