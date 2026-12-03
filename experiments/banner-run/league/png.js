import { deflateSync } from 'node:zlib'
const table = Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
  return n >>> 0
})
function chunk(type, data) {
  const tag = Buffer.from(type),
    size = Buffer.alloc(4),
    crc = Buffer.alloc(4)
  size.writeUInt32BE(data.length)
  let c = 0xffffffff
  for (const v of Buffer.concat([tag, data])) c = (c >>> 8) ^ table[(c ^ v) & 255]
  crc.writeUInt32BE((c ^ 0xffffffff) >>> 0)
  return Buffer.concat([size, tag, data, crc])
}
export function encodePNG({ width, height, pixels }) {
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width)
  head.writeUInt32BE(height, 4)
  head[8] = 8
  head[9] = 6
  const data = Buffer.alloc(height * (width * 4 + 1)),
    rgba = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength)
  for (let y = 0; y < height; y++)
    rgba.copy(data, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(data)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
