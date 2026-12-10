/**
 * crc-32c lookup table (castagnoli, reflected polynomial 0x82f63b78), what `op_msg` checksums use
 */
const TABLE = (() => {
  const table = new Uint32Array(256)

  for (let index = 0; index < 256; index++) {
    let value = index
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0x82f63b78 : value >>> 1
    table[index] = value >>> 0
  }

  return table
})()

/**
 * crc-32c of some bytes
 *
 * @param bytes bytes
 *
 * @returns {number} unsigned checksum
 */
export function crc32c(bytes: Uint8Array): number {
  let crc = 0xffffffff

  for (const byte of bytes) crc = TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)

  return (crc ^ 0xffffffff) >>> 0
}
