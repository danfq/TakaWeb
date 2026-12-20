/**
 * finds the json inside a takaweb export, whichever format it was downloaded as
 * archives are read as streams or by seeking, so their size never matters
 */

/**
 * the json every export format carries
 */
export const EXPORT_NAME = "takaweb-export.json"

const decoder = new TextDecoder()

/**
 * why an export could not be opened, the message is safe to show
 */
export class UnpackError extends Error {}

const DAMAGED = "This archive is damaged, download the export again"

/**
 * whether an archive entry is the export, at any depth, but not a resource fork macos adds when zipping
 *
 * @param name entry path
 *
 * @returns {boolean} whether it is the export
 */
const isExport = (name: string): boolean =>
  (name === EXPORT_NAME || name.endsWith(`/${EXPORT_NAME}`)) && !name.startsWith("__MACOSX/")

/**
 * count bytes as they pass
 *
 * @param stream source
 * @param onRead called with the total read so far
 *
 * @returns {ReadableStream<Uint8Array<ArrayBuffer>>} the same bytes
 */
const counted = (stream: ReadableStream<Uint8Array<ArrayBuffer>>, onRead: (read: number) => void) => {
  let read = 0

  return stream.pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) {
        read += chunk.byteLength
        onRead(read)
        controller.enqueue(chunk)
      },
    })
  )
}

/**
 * a zip entry's raw bytes, found through the central directory
 *
 * @param file archive
 *
 * @returns where its data sits and how it is stored
 */
async function zipEntry(file: Blob): Promise<{ data: Blob; method: number }> {
  // the end record is the last 22 bytes, unless a comment of up to 64 KiB follows it
  const from = Math.max(0, file.size - 22 - 0xffff)
  const tail = new DataView(await file.slice(from).arrayBuffer())

  let end = -1
  for (let index = tail.byteLength - 22; index >= 0; index--) {
    if (tail.getUint32(index, true) === 0x06054b50) {
      end = index
      break
    }
  }

  if (end < 0) throw new UnpackError(DAMAGED)

  const count = tail.getUint16(end + 10, true)
  const size = tail.getUint32(end + 12, true)
  const offset = tail.getUint32(end + 16, true)

  if (offset === 0xffffffff)
    throw new UnpackError("This archive is too large to read, import the JSON instead")

  const directory = new DataView(await file.slice(offset, offset + size).arrayBuffer())
  let position = 0

  for (let index = 0; index < count; index++) {
    if (position + 46 > directory.byteLength || directory.getUint32(position, true) !== 0x02014b50) {
      throw new UnpackError(DAMAGED)
    }

    const method = directory.getUint16(position + 10, true)
    const compressed = directory.getUint32(position + 20, true)
    const nameLength = directory.getUint16(position + 28, true)
    const extra = directory.getUint16(position + 30, true)
    const comment = directory.getUint16(position + 32, true)
    const local = directory.getUint32(position + 42, true)
    const name = decoder.decode(new Uint8Array(directory.buffer, position + 46, nameLength))

    if (isExport(name)) {
      // the local header repeats the name and may carry a different extra field
      const header = new DataView(await file.slice(local, local + 30).arrayBuffer())
      if (header.byteLength < 30 || header.getUint32(0, true) !== 0x04034b50) throw new UnpackError(DAMAGED)

      const start = local + 30 + header.getUint16(26, true) + header.getUint16(28, true)

      return { data: file.slice(start, start + compressed), method }
    }

    position += 46 + nameLength + extra + comment
  }

  throw new UnpackError(`This archive has no ${EXPORT_NAME}`)
}

/**
 * reads exact amounts from a byte stream
 */
class Bytes {
  private chunks: Uint8Array[] = []
  private buffered = 0
  private done = false

  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

  /**
   * buffer at least some bytes, unless the stream ends first
   *
   * @param length bytes wanted
   */
  private async fill(length: number) {
    while (this.buffered < length && !this.done) {
      const { done, value } = await this.reader.read()

      if (done) this.done = true
      else if (value.byteLength) {
        this.chunks.push(value)
        this.buffered += value.byteLength
      }
    }

    if (this.buffered < length) throw new UnpackError(DAMAGED)
  }

  /**
   * take buffered bytes off the front
   *
   * @param length bytes to take, at most what is buffered
   *
   * @returns {Uint8Array} bytes
   */
  private take(length: number): Uint8Array {
    const out = new Uint8Array(length)
    let filled = 0

    while (filled < length) {
      const chunk = this.chunks[0]
      const part = Math.min(chunk.byteLength, length - filled)

      out.set(chunk.subarray(0, part), filled)
      filled += part

      if (part === chunk.byteLength) this.chunks.shift()
      else this.chunks[0] = chunk.subarray(part)
    }

    this.buffered -= length

    return out
  }

  /**
   * read exactly this many bytes
   *
   * @param length bytes
   *
   * @returns {Promise<Uint8Array>} bytes
   */
  async exactly(length: number): Promise<Uint8Array> {
    await this.fill(length)

    return this.take(length)
  }

  /**
   * read whatever is at hand, up to a limit, for passing data on without copying it all
   *
   * @param limit most bytes
   *
   * @returns {Promise<Uint8Array>} bytes
   */
  async some(limit: number): Promise<Uint8Array> {
    await this.fill(1)

    return this.take(Math.min(limit, this.chunks[0].byteLength))
  }

  /**
   * pass over bytes
   *
   * @param length bytes
   */
  async skip(length: number) {
    for (let left = length; left > 0;) left -= (await this.some(left)).byteLength
  }

  /**
   * stop reading the stream
   */
  cancel() {
    void this.reader.cancel().catch(() => {})
  }
}

/**
 * read a nul terminated text field of a tar header
 *
 * @param header header block
 * @param offset field offset
 * @param length field length
 *
 * @returns {string} text
 */
function field(header: Uint8Array, offset: number, length: number): string {
  const bytes = header.subarray(offset, offset + length)
  const end = bytes.indexOf(0)

  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end))
}

/**
 * the export's bytes out of a tar stream
 * handles ustar prefixes, gnu long names and pax paths, so archives repacked by other tools work too
 *
 * @param stream tar bytes
 *
 * @returns {Promise<ReadableStream<Uint8Array>>} the export's bytes
 */
async function untar(stream: ReadableStream<Uint8Array>): Promise<ReadableStream<Uint8Array>> {
  const bytes = new Bytes(stream.getReader())
  let longName: string | null = null

  for (;;) {
    const header = await bytes.exactly(512)

    // an empty block ends the archive
    if (header.every((byte) => byte === 0)) {
      bytes.cancel()
      throw new UnpackError(`This archive has no ${EXPORT_NAME}`)
    }

    const size = parseInt(field(header, 124, 12).trim() || "0", 8)
    if (!Number.isFinite(size)) throw new UnpackError(DAMAGED)

    const type = String.fromCharCode(header[156])
    const padded = Math.ceil(size / 512) * 512

    // gnu long names and pax headers name the entry after them
    if (type === "L" || type === "x") {
      const data = decoder.decode((await bytes.exactly(padded)).subarray(0, size))
      longName =
        type === "L" ? data.replace(/\0[\s\S]*$/, "") : (data.match(/\d+ path=([^\n]*)\n/)?.[1] ?? longName)
      continue
    }

    const prefix = field(header, 257, 5) === "ustar" ? field(header, 345, 155) : ""
    const name = longName ?? (prefix ? `${prefix}/` : "") + field(header, 0, 100)
    longName = null

    if ((type === "0" || type === "\0") && isExport(name)) {
      let left = size

      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (!left) {
            bytes.cancel()
            return controller.close()
          }

          const part = await bytes.some(left)
          left -= part.byteLength
          controller.enqueue(part)
        },
        cancel: () => bytes.cancel(),
      })
    }

    await bytes.skip(padded)
  }
}

/**
 * open an export downloaded as json, zip or tar.gz
 *
 * @param file export
 * @param onProgress told how much of the file was read, and how much will be
 *
 * @returns {Promise<ReadableStream<Uint8Array>>} the export's json bytes
 */
export async function unpack(
  file: Blob,
  onProgress: (read: number, size: number) => void = () => {}
): Promise<ReadableStream<Uint8Array>> {
  const magic = new Uint8Array(await file.slice(0, 4).arrayBuffer())

  // zip
  if (magic[0] === 0x50 && magic[1] === 0x4b) {
    const { data, method } = await zipEntry(file)
    const stream = counted(data.stream(), (read) => onProgress(read, data.size))

    if (method === 0) return stream
    if (method === 8) return stream.pipeThrough(new DecompressionStream("deflate-raw"))

    throw new UnpackError("This archive uses a compression TakaWeb cannot read, import the JSON instead")
  }

  // gzip, holding a tarball
  if (magic[0] === 0x1f && magic[1] === 0x8b) {
    const stream = counted(file.stream(), (read) => onProgress(read, file.size))

    return untar(stream.pipeThrough(new DecompressionStream("gzip")))
  }

  return counted(file.stream(), (read) => onProgress(read, file.size))
}
