// ZIP files (src/parts/zip.js): written so that another program reads them, and read when another one wrote them.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { suite } from '../lib/assert.mjs'
import { crc32, createZip, filesIn, zipOf } from '../../src/parts/zip.js'

const t = suite('s11-zip')
const python = (code, input) => execFileSync('python3', ['-I', '-c', code], { input, maxBuffer: 1e8 })
const why = async (run) => {
  try {
    await run()
    return 'nothing'
  } catch (err) {
    return err.message
  }
}

t.eq(crc32(new TextEncoder().encode('123456789')), 0xcbf43926, 'the sum every reader checks')
const FILES = [{ name: 'a.txt', content: 'Grüße\n' }, { name: 'dir/größe.bin', content: Uint8Array.from({ length: 1000 }, (_, i) => i % 256) }, { name: 'empty', content: '' }]
const made = zipOf(FILES)
t.eq(JSON.parse(python('import sys,io,zipfile,json\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\nprint(json.dumps([z.testzip(),[[i.filename,i.file_size] for i in z.infolist()],z.read("a.txt").decode()]))', made).toString()), [null, [['a.txt', 7 + 1], ['dir/größe.bin', 1000], ['empty', 0]], 'Grüße\n'], 'another program reads what is written here')
t.ok(Buffer.compare(Buffer.from(made), Buffer.from(zipOf(FILES))) === 0, 'the same content is the same file')
const back = filesIn(made)
t.eq([back.map((one) => one.name), await back[0].text(), Array.from(await back[1].bytes()).slice(254, 258)], [['a.txt', 'dir/größe.bin', 'empty'], 'Grüße\n', [254, 255, 0, 1]], 'and it is read back')

const packed = new Uint8Array(python('import sys,io,zipfile\nb=io.BytesIO()\nz=zipfile.ZipFile(b,"w",zipfile.ZIP_DEFLATED)\nz.writestr("folder/","")\nz.writestr("x.csv","a,b\\n"*5000)\nz.writestr("big","0"*3000000)\nz.comment=b"a remark"\nz.close()\nsys.stdout.buffer.write(b.getvalue())'))
const from = filesIn(packed, { most: 1e6 })
t.eq([from.map((one) => one.name), (await from[0].text()).length], [['x.csv', 'big'], 20000], 'one that another program packed, with a folder and a remark in it')
t.eq(await why(from[1].bytes), 'a file in it is too large', 'what says that it is too large is not unpacked')
// one that lies about its size: the list says little, the content is much
const lies = packed.slice()
const view = new DataView(lies.buffer)
for (let i = 0; i < lies.length - 46; i++) if (view.getUint32(i, true) === 0x02014b50 && view.getUint32(i + 24, true) === 3000000) view.setUint32(i + 24, 10, true)
t.eq(await why(filesIn(lies, { most: 1e6 })[1].bytes), 'a file in it is too large', 'nor is one that lies about it')
const broken = made.slice()
broken[36] ^= 1
t.ok(/damaged/.test(await why(filesIn(broken)[0].bytes)), 'one that was changed on its way is not taken')
t.eq([await why(() => filesIn(new Uint8Array(0))), await why(() => filesIn(new Uint8Array(100))), await why(() => filesIn(packed.slice(0, 900)))].filter((said) => !/no ZIP file/.test(said)), [], 'nor is what is none, or only a part of one')
const wild = made.slice()
new DataView(wild.buffer).setUint32(wild.length - 6, 0xfffffff0, true)
t.ok(/no ZIP file/.test(await why(() => filesIn(wild))), 'nor one that points out of itself')

// ---- a folder for a person: as Freelancer hands its papers to an accountant ----
const bytes = (text) => new TextEncoder().encode(text)
t.eq(crc32(bytes('')), 0, 'the sum of nothing')

const zip = createZip(new Date(2027, 0, 20, 15, 30, 10))
t.eq([zip.add('Read me.txt', bytes('Hello')), zip.add('Receipts/2027/Caf\u00e9 12.50.pdf', bytes('%PDF')), zip.add('receipts/2027/caf\u00e9 12.50.pdf', bytes('two')), zip.add('empty.csv', bytes(''))], ['Read me.txt', 'Receipts/2027/Caf\u00e9 12.50.pdf', 'receipts/2027/caf\u00e9 12.50 2.pdf', 'empty.csv'], 'a name that is there already gets a number, whatever its capitals')
t.eq([zip.add('../../etc/a:b?.txt', bytes('x')), zip.add('..', bytes('x'))], ['etc/a b .txt', 'file'], 'no name leads out of the folder')
const whole = Buffer.concat(zip.parts())
t.eq([whole.readUInt32LE(0), whole.readUInt32LE(whole.length - 22), whole.readUInt16LE(whole.length - 12)], [0x04034b50, 0x06054b50, 6], 'it begins and ends as one, and says how many there are')
t.eq(createZip(new Date(2027, 0, 1)).parts().length, 1, 'an empty one is one too')
const light = createZip(new Date(2027, 0, 1))
const stand = { is: 'a blob' }
light.add('a', bytes('abc'), stand)
t.ok(light.parts().includes(stand), 'what stands for the bytes goes into the file, so they need not stay in memory')
t.eq(filesIn(zipOf([{ name: '_rels/.rels', content: '' }, { name: '../x', content: '' }])).map((one) => one.name), ['_rels/.rels', '../x'], 'a file for a program has exactly the names it is given')

const dir = mkdtempSync(join(tmpdir(), 'zip-test-'))
try {
  const file = join(dir, 'a.zip')
  writeFileSync(file, whole)
  const got = spawnSync('python3', ['-I', '-c', 'import sys, zipfile, json\nz = zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps([[i.filename, z.read(i).decode(), list(i.date_time)] for i in z.infolist()]))', file], { encoding: 'utf8' })
  if (got.error) t.note ? t.note('no Python here') : console.log('no Python here: not read back')
  else t.eq(JSON.parse(got.stdout || 'null'), [['Read me.txt', 'Hello'], ['Receipts/2027/Caf\u00e9 12.50.pdf', '%PDF'], ['receipts/2027/caf\u00e9 12.50 2.pdf', 'two'], ['empty.csv', ''], ['etc/a b .txt', 'x'], ['file', 'x']].map((one) => [...one, [2027, 1, 20, 15, 30, 10]]), 'another program reads all of it')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
t.done()
