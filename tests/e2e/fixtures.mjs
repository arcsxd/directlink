import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, mkdtempSync, writeFileSync, readFileSync, createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

export const fixturesDir = mkdtempSync(join(tmpdir(), 'directlink-e2e-'));

export function sha256File(path) {
  return new Promise((res, rej) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('data', (d) => h.update(d))
      .on('end', () => res(h.digest('hex')))
      .on('error', rej);
  });
}

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Writes a valid ZIP archive (stored entries) — a real compressed-format container. */
function writeZip(path, entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cenBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cenBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  writeFileSync(path, Buffer.concat([...parts, cenBuf, end]));
}

async function writeRandom(path, bytes) {
  await new Promise((res, rej) => {
    const ws = createWriteStream(path);
    let left = bytes;
    const step = () => {
      while (left > 0) {
        const n = Math.min(left, 8 * 1024 * 1024);
        left -= n;
        if (!ws.write(randomBytes(n))) return ws.once('drain', step);
      }
      ws.end(res);
    };
    ws.on('error', rej);
    step();
  });
}

/** Real JPEG / PDF rendered by Chromium, a real ZIP, text/code, and random binaries. */
export async function makeFixtures() {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 800, height: 600 } });
  await p.setContent('<body style="margin:0;background:linear-gradient(135deg,#2f6bff,#00b8f0);height:600px;font:bold 64px system-ui;color:#fff;display:flex;align-items:center;justify-content:center">DirectLink 📸</body>');
  const jpg = join(fixturesDir, 'foto.jpg');
  const png = join(fixturesDir, 'captura.png');
  await p.screenshot({ path: jpg, type: 'jpeg', quality: 90 });
  await p.screenshot({ path: png, type: 'png' });
  const pdf = join(fixturesDir, 'relatório final.pdf');
  await p.pdf({ path: pdf, format: 'A4' });
  await b.close();

  const zip = join(fixturesDir, 'arquivos.zip');
  writeZip(zip, [
    ['leia-me.txt', Buffer.from('Conteúdo de teste do DirectLink\n')],
    ['dados.bin', randomBytes(300_000)],
  ]);
  const code = join(fixturesDir, 'script.swift');
  writeFileSync(code, 'import Foundation\nprint("Olá, DirectLink")\n');
  const csv = join(fixturesDir, 'planilha.csv');
  writeFileSync(csv, 'nome;valor\nação;1,5\nçãõ;2\n');
  const custom = join(fixturesDir, 'dados.xyz123');
  await writeRandom(custom, 1_234_567);
  const video = join(fixturesDir, 'clip.mov');
  await writeRandom(video, 24 * 1024 * 1024 + 17);
  const empty = join(fixturesDir, 'vazio.dat');
  writeFileSync(empty, '');
  return { jpg, png, pdf, zip, code, csv, custom, video, empty };
}

export async function makeBigFile(mb) {
  const p = join(fixturesDir, `grande-${mb}MB.bin`);
  await writeRandom(p, mb * 1024 * 1024);
  return p;
}

export { readFileSync };
