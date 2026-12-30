// ZIP files: several files handed over as one, what Word and Excel files are inside, and what services hand out when somebody asks for
// their data. Pure.
//
// Written without packing anything smaller, which every reader takes. Names are UTF-8, and the format's old limits hold: 65,535 files,
// and 4 GB in all. Read as they come: a file is unpacked only when it is asked for, and only
// up to a size, because a few bytes can say that they are many.

import { PlanfileError } from '../core/errors.js'

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
export function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const LIMIT = 0xffffffff
/** Numbers of 2 or 4 bytes, the low one first: [[4, 0x04034b50], [2, 20], …]. */
function record(fields, name = new Uint8Array(0)) {
  const size = fields.reduce((sum, [n]) => sum + n, 0)
  const out = new Uint8Array(size + name.length)
  const view = new DataView(out.buffer)
  let at = 0
  for (const [n, value] of fields) {
    if (n === 2) view.setUint16(at, value, true)
    else view.setUint32(at, value, true)
    at += n
  }
  out.set(name, size)
  return out
}
/** A name on the way to a file: no way out of the folder it is unpacked into, and nothing a computer refuses. */
const clean = (path) => path.split('/').map((one) => one.replace(/[\u0000-\u001f\u007f\\:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '')).filter(Boolean).join('/')


/** Files one behind the other, each under the name it is given, and the list of them at the end. */
function writer(day, time) {
  const [body, list] = [[], []]
  let size = 0
  const push = (part, length = part.length) => {
    body.push(part)
    size += length
  }
  const tooMuch = () => new PlanfileError('E_VALIDATION', 'this is too much for one ZIP file', {})
  return {
    put(name, bytes, blob = bytes) {
      const words = new TextEncoder().encode(name)
      if (list.length >= 0xffff || size + bytes.length + words.length + 30 > LIMIT) throw tooMuch()
      const about = [[2, 20], [2, 0x0800], [2, 0], [2, time], [2, day], [4, crc32(bytes)], [4, bytes.length], [4, bytes.length], [2, words.length], [2, 0]]
      list.push({ name, about, words, at: size })
      push(record([[4, 0x04034b50], ...about], words))
      push(blob, bytes.length)
    },
    names: () => list.map((one) => one.name),
    parts() {
      const index = list.map(({ about, words, at }) => record([[4, 0x02014b50], [2, 20], ...about, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]], words))
      const length = index.reduce((sum, one) => sum + one.length, 0)
      if (size + length > LIMIT) throw tooMuch()
      return [...body, ...index, record([[4, 0x06054b50], [2, 0], [2, 0], [2, list.length], [2, list.length], [4, length], [4, size], [2, 0]])]
    },
  }
}

/**
 * For a person: a folder of files handed over as one. createZip(when) → { add(path, bytes, body), names(), parts() }. `when`: a Date, the
 * time of its files on the clock of this device. A path that is there already gets a number, and none leads out of the folder it is
 * unpacked into. `body`: what to put into the file for the bytes, such as the Blob they were read from, so that they need not stay in
 * memory. `parts()`: what makes the file, for new Blob().
 */
export function createZip(when) {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1)
  const day = ((Math.max(1980, when.getFullYear()) - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate()
  const { put, names, parts } = writer(day, time)
  const taken = new Set()
  return {
    add(path, bytes, blob) {
      const [, base, ending] = /^(.*?)(\.[A-Za-z0-9]{1,8})?$/.exec(clean(path) || 'file')
      let name = base + (ending || '')
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = base + ' ' + n + (ending || '')
      put(name, bytes, blob)
      taken.add(name.toLowerCase())
      return name
    },
    names, parts,
  }
}
/**
 * For a program: the inside of a Word or Excel file. `files`: [{ name, content }], a text or bytes, under exactly these names and in this
 * order. The same content is always the same file, so it has no time of its own. → Uint8Array
 */
export function zipOf(files) {
  const { put, parts } = writer((1 << 5) | 1, 0) // January 1, 1980, the first day there is
  for (const { name, content } of files) put(name, typeof content === 'string' ? new TextEncoder().encode(content) : content)
  const all = parts()
  const out = new Uint8Array(all.reduce((sum, one) => sum + one.length, 0))
  let at = 0
  for (const one of all) {
    out.set(one, at)
    at += one.length
  }
  return out
}

/** Unpack one, and stop as soon as it is larger than `most`. */
async function inflated(bytes, most) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  const parts = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > most) {
      reader.cancel().catch(() => {})
      throw new Error('a file in it is too large')
    }
    parts.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/**
 * What is in a ZIP file: → [{ name, size, bytes(), text() }], both of them promises. It throws in words when it is none, or one that
 * is locked, broken or larger than it may be. `most`: how many bytes one file in it may have, counted while it is unpacked and not
 * believed. A name is as it stands there, "../x" too: it is no place to write to.
 */
export function filesIn(bytes, { most = 40e6 } = {}) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const broken = () => new Error('it is no ZIP file, or it is damaged')
  // the list stands at the end, with perhaps a remark behind it
  let end = bytes.length - 22
  while (end >= 0 && end > bytes.length - 65558 && view.getUint32(end, true) !== 0x06054b50) end -= 1
  if (end < 0 || view.getUint32(end, true) !== 0x06054b50) throw broken()
  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  const out = []
  try {
    for (let i = 0; i < count; i++) {
      if (view.getUint32(at, true) !== 0x02014b50) throw broken()
      const [flags, method] = [view.getUint16(at + 8, true), view.getUint16(at + 10, true)]
      const [sum, packed, size] = [16, 20, 24].map((n) => view.getUint32(at + n, true))
      const [name, extra, note] = [28, 30, 32].map((n) => view.getUint16(at + n, true))
      const from = view.getUint32(at + 42, true)
      const title = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + name))
      const read = async () => {
        if (flags & 1) throw new Error('it is locked with a password')
        if (size > most) throw new Error('a file in it is too large')
        if (from + 30 > bytes.length || view.getUint32(from, true) !== 0x04034b50) throw broken()
        const start = from + 30 + view.getUint16(from + 26, true) + view.getUint16(from + 28, true)
        const raw = bytes.subarray(start, start + packed)
        if (raw.length !== packed || ![0, 8].includes(method)) throw broken()
        const body = method === 0 ? raw : await inflated(raw, most).catch((err) => {
          throw /too large/.test(err.message) ? err : broken()
        })
        if (body.length !== size || crc32(body) !== sum) throw broken()
        return body
      }
      if (!title.endsWith('/')) out.push({ name: title, size, bytes: read, text: async () => new TextDecoder().decode(await read()) })
      at += 46 + name + extra + note
    }
  } catch (err) {
    throw err instanceof RangeError ? broken() : err
  }
  return out
}
