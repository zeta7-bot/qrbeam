/**
 * Uji round-trip tanpa kamera:
 * payload -> frame -> QR (PNG) -> decode (zxing) -> susun ulang -> sha256.
 *
 * Ini yang membuktikan protokolnya benar sebelum disentuh perangkat fisik.
 * Jalankan: npm test
 */
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

import QRCode from 'qrcode';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';

import {
  Assembler,
  buildPass,
  parseFrame,
  preparePayload,
  prepareText,
  QR_EC,
  QR_VERSION,
  sha256,
} from '../src/protocol.ts';

const require = createRequire(import.meta.url);
const wasmPath = require.resolve('zxing-wasm/reader/zxing_reader.wasm');
// Di Node, Emscripten mencoba fetch() URL. Suapkan wasmBinary supaya tidak perlu jaringan.
prepareZXingModule({
  overrides: {
    wasmBinary: readFileSync(wasmPath) as unknown as ArrayBuffer,
  } as never,
});

const SIZE = 180 * 1024;
const PASSES = 2;

let failures = 0;
function check(label: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failures++;
}

async function renderQr(frame: Uint8Array): Promise<Buffer> {
  return QRCode.toBuffer([{ data: frame, mode: 'byte' }] as never, {
    version: QR_VERSION,
    errorCorrectionLevel: QR_EC,
    margin: 2,
    width: 720,
    type: 'png',
  });
}

async function decodeQr(png: Buffer): Promise<Uint8Array | null> {
  const results = await readBarcodes(new Uint8Array(png), {
    formats: ['QRCode'],
    tryHarder: true,
    maxNumberOfSymbols: 1,
  });
  const first = results.find((r) => r.bytes && r.bytes.length > 0);
  return first ? new Uint8Array(first.bytes) : null;
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function main(): Promise<void> {
  console.log(`\nqrbeam round-trip · ${SIZE / 1024} KB\n`);

  const payload = new Uint8Array(randomBytes(SIZE));
  const prepared = await preparePayload(payload, 'uji.bin');
  const pass = buildPass(prepared);

  console.log(`chunk    : ${prepared.manifest.totalChunks}`);
  console.log(`frame/pass: ${pass.length}`);
  console.log(`sesi     : 0x${prepared.manifest.sessionId.toString(16)}\n`);

  check('chunk size sesuai batas QR v25-L', prepared.manifest.chunkSize + 8 <= 1273);

  // 1. Encode semua frame jadi QR, lalu decode lagi.
  const decoded: Uint8Array[] = [];
  for (let i = 0; i < pass.length; i++) {
    const png = await renderQr(pass[i]);
    const bytes = await decodeQr(png);
    if (!bytes) {
      check(`frame ${i} ter-decode`, false, 'tidak ada QR terbaca');
      continue;
    }
    decoded.push(bytes);
  }
  check('semua frame ter-decode', decoded.length === pass.length, `${decoded.length}/${pass.length}`);

  // 2. Byte harus identik sebelum disusun — bukti mode byte tidak merusak data.
  let identical = 0;
  for (let i = 0; i < decoded.length; i++) {
    const a = pass[i];
    const b = decoded[i];
    if (a.length !== b.length) continue;
    let same = true;
    for (let k = 0; k < a.length; k++) {
      if (a[k] !== b[k]) {
        same = false;
        break;
      }
    }
    if (same) identical++;
  }
  check('byte frame utuh setelah encode+decode', identical === pass.length, `${identical}/${pass.length}`);

  // 3. Datang acak + duplikat (simulasi kamera yang nangkep frame bolak-balik).
  const noisy: Uint8Array[] = [];
  for (let p = 0; p < PASSES; p++) noisy.push(...shuffle(decoded));
  noisy.push(...decoded.slice(0, 20));

  const assembler = new Assembler();
  let sawManifest = false;
  for (const bytes of noisy) {
    const event = assembler.add(parseFrame(bytes));
    if (event.kind === 'manifest') sawManifest = true;
  }
  check('manifest terbaca', sawManifest);
  check('semua potongan terkumpul', assembler.isComplete, `${assembler.received}/${assembler.total}`);

  const ok = await assembler.verify();
  check('sha256 cocok', ok);

  const out = assembler.assemble();
  const sameHash = (await sha256(out)).every((b, i) => b === prepared.manifest.sha256[i]);
  check('hash hasil = hash sumber', sameHash);
  check('ukuran hasil = ukuran sumber', out.length === SIZE, `${out.length}`);

  // 4. Kelemahan v0 yang harus jujur diakui: tanpa fountain code, frame hilang = gagal.
  const missing = new Assembler();
  for (const bytes of decoded.slice(0, decoded.length - 3)) missing.add(parseFrame(bytes));
  check('frame hilang -> tidak lengkap (perilaku v0)', !missing.isComplete, 'ini yang nanti dibereskan fountain code');

  // 5. Mode teks pendek: seluruh isi harus muat satu QR (solo frame).
  const pendek = 'Halo Yan, ini teks pendek lewat QR.';
  const teks = await prepareText(pendek);
  check('teks pendek -> solo frame', teks.soloFrame !== null);
  check('solo frame muat satu QR', (teks.soloFrame?.length ?? 1e9) <= 1273, `${teks.soloFrame?.length} byte`);

  if (teks.soloFrame) {
    const bytes = await decodeQr(await renderQr(teks.soloFrame));
    check('solo frame ter-decode', !!bytes);
    if (bytes) {
      const solo = new Assembler();
      const ev = solo.add(parseFrame(bytes));
      check('solo frame langsung complete', ev.kind === 'complete');
      check('teks utuh setelah decode', new TextDecoder().decode(solo.assemble()) === pendek);
      check('flag teks terbaca', solo.manifest?.isText === true);
    }
  }

  // 6. Teks panjang tetap jalan lewat jalur multi-frame, flag teks ikut.
  const panjang = 'lorem ipsum '.repeat(400);
  const teksPanjang = await prepareText(panjang);
  check('teks panjang -> banyak frame', teksPanjang.soloFrame === null && teksPanjang.manifest.totalChunks > 1, `${teksPanjang.manifest.totalChunks} potongan`);
  check('flag teks ikut di manifest panjang', teksPanjang.manifest.isText === true);

  console.log(`\n${failures === 0 ? 'SEMUA LOLOS' : `${failures} GAGAL`}\n`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
