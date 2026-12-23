import { promisify } from 'node:util'
import { crc32, deflateRaw } from 'node:zlib'

const deflate = promisify(deflateRaw)
const UTF8_NAMES = 0x800
const UNIX = 3 << 8

export interface ZipEntry {
  /** With forward slashes. */
  name: string
  data: Buffer
  modified: Date
  executable: boolean
}

/** A plain zip, made in memory: for less than 4 GB and 65,535 files. */
export async function zip(entries: ZipEntry[]): Promise<Buffer> {
  const body: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const { name, data, modified, executable } of entries) {
    const packed = await deflate(data)
    const smaller = packed.length < data.length
    const content = smaller ? packed : data
    const path = Buffer.from(name)
    const year = Math.min(Math.max(modified.getFullYear(), 1980), 2107)

    // The fields that both headers have.
    const common = Buffer.alloc(26)
    common.writeUInt16LE(20, 0)
    common.writeUInt16LE(UTF8_NAMES, 2)
    common.writeUInt16LE(smaller ? 8 : 0, 4)
    common.writeUInt16LE((modified.getHours() << 11) | (modified.getMinutes() << 5) | (modified.getSeconds() >> 1), 6)
    common.writeUInt16LE(((year - 1980) << 9) | ((modified.getMonth() + 1) << 5) | modified.getDate(), 8)
    common.writeUInt32LE(crc32(data), 10)
    common.writeUInt32LE(content.length, 14)
    common.writeUInt32LE(data.length, 18)
    common.writeUInt16LE(path.length, 22)

    const madeBy = Buffer.alloc(2)
    madeBy.writeUInt16LE(UNIX | 20)
    const rest = Buffer.alloc(14) // comment, disk, attributes, offset
    rest.writeUInt32LE((executable ? 0o100755 : 0o100644) * 0x10000, 6)
    rest.writeUInt32LE(offset, 10)
    directory.push(Buffer.from('PK\x01\x02', 'latin1'), madeBy, common, rest, path)

    body.push(Buffer.from('PK\x03\x04', 'latin1'), common, path, content)
    offset += 4 + common.length + path.length + content.length
  }
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 'latin1')
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.reduce((n, b) => n + b.length, 0), 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...body, ...directory, end])
}
