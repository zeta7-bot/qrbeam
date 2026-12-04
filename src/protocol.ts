/**
 * Protokol frame v0 (lihat SPEC-v0.md).
 * Semua angka multi-byte big-endian.
 *
 * Satu QR = satu frame. Tidak ada handshake, tidak ada server.
 */

export const PROTOCOL_VERSION = 0x00;

export const T_MANIFEST = 0x4d; // 'M'
export const T_DATA = 0x44; // 'D'
/** Manifest + payload dalam satu frame. Dipakai kalau seluruh data muat sekali scan. */
export const T_SOLO = 0x53; // 'S'

/** Bit flag di manifest. */
export const FLAG_COMPRESSED = 0x01; // disiapkan untuk v1
export const FLAG_TEXT = 0x02;

/** Manifest dikirim ulang tiap N frame supaya penerima yang join telat tetap kebagian. */
export const MANIFEST_INTERVAL = 16;
export const MAX_NAME_BYTES = 255;

/**
 * v25 / EC L = 1273 byte kapasitas byte-mode (diukur empiris, lihat test/capacity.ts).
 * chunk = kapasitas - 8 byte header - margin 15 byte.
 */
export const QR_VERSION = 25;
export const QR_EC = 'L' as const;
export const QR_CAPACITY = 1273;
export const CHUNK_SIZE = 1250;

export interface Manifest {
  sessionId: number;
  totalSize: number;
  chunkSize: number;
  totalChunks: number;
  sha256: Uint8Array;
  filename: string;
  /** true = isi payload adalah teks yang ditampilkan langsung di penerima. */
  isText: boolean;
}

export type ParsedFrame =
  | { kind: 'manifest'; manifest: Manifest }
  | { kind: 'data'; sessionId: number; index: number; payload: Uint8Array }
  /** Satu frame berisi manifest sekaligus seluruh payload. */
  | { kind: 'solo'; manifest: Manifest; payload: Uint8Array }
  | { kind: 'ignore'; reason: string };

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function sessionIdOf(sha256: Uint8Array): number {
  return crc32(sha256.subarray(0, 8));
}

export function buildManifest(m: Manifest): Uint8Array {
  const name = new TextEncoder().encode(m.filename);
  if (name.length > MAX_NAME_BYTES) throw new Error('nama file terlalu panjang');
  const out = new Uint8Array(48 + name.length);
  const v = new DataView(out.buffer);
  out[0] = T_MANIFEST;
  out[1] = PROTOCOL_VERSION;
  out[2] = m.isText ? FLAG_TEXT : 0x00;
  v.setUint32(3, m.sessionId, false);
  v.setUint32(7, m.totalSize, false);
  v.setUint16(11, m.chunkSize, false);
  v.setUint16(13, m.totalChunks, false);
  out.set(m.sha256, 15);
  out[47] = name.length;
  out.set(name, 48);
  return out;
}

export function parseManifest(b: Uint8Array): Manifest | null {
  if (b.length < 48) return null;
  if (b[0] !== T_MANIFEST && b[0] !== T_SOLO) return null;
  if (b[1] !== PROTOCOL_VERSION) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const nameLen = b[47];
  if (b.length < 48 + nameLen) return null;
  return {
    sessionId: v.getUint32(3, false),
    totalSize: v.getUint32(7, false),
    chunkSize: v.getUint16(11, false),
    totalChunks: v.getUint16(13, false),
    sha256: b.slice(15, 47),
    filename: new TextDecoder().decode(b.subarray(48, 48 + nameLen)),
    isText: (b[2] & FLAG_TEXT) !== 0,
  };
}

/** Manifest + payload dalam satu frame. */
export function buildSoloFrame(manifest: Manifest, payload: Uint8Array): Uint8Array {
  const head = buildManifest({ ...manifest, totalChunks: 1, chunkSize: payload.length });
  head[0] = T_SOLO;
  const out = new Uint8Array(head.length + payload.length);
  out.set(head, 0);
  out.set(payload, head.length);
  return out;
}

export function buildDataFrame(sessionId: number, index: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  const v = new DataView(out.buffer);
  out[0] = T_DATA;
  out[1] = PROTOCOL_VERSION;
  v.setUint32(2, sessionId, false);
  v.setUint16(6, index, false);
  out.set(payload, 8);
  return out;
}

export function parseFrame(bytes: Uint8Array): ParsedFrame {
  if (bytes.length < 2) return { kind: 'ignore', reason: 'frame terlalu pendek' };
  if (bytes[1] !== PROTOCOL_VERSION) return { kind: 'ignore', reason: 'versi protokol beda' };

  if (bytes[0] === T_MANIFEST) {
    const m = parseManifest(bytes);
    return m ? { kind: 'manifest', manifest: m } : { kind: 'ignore', reason: 'manifest rusak' };
  }

  if (bytes[0] === T_SOLO) {
    const m = parseManifest(bytes);
    if (!m) return { kind: 'ignore', reason: 'manifest rusak' };
    const headLen = 48 + bytes[47];
    return { kind: 'solo', manifest: m, payload: bytes.subarray(headLen) };
  }

  if (bytes[0] === T_DATA) {
    if (bytes.length < 8) return { kind: 'ignore', reason: 'header data rusak' };
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      kind: 'data',
      sessionId: v.getUint32(2, false),
      index: v.getUint16(6, false),
      payload: bytes.subarray(8),
    };
  }

  return { kind: 'ignore', reason: 'tipe frame tidak dikenal' };
}

export interface Prepared {
  manifest: Manifest;
  manifestFrame: Uint8Array;
  /** Frame data, urut index. */
  chunks: Uint8Array[];
  /** Terisi kalau semuanya muat dalam satu frame (mode teks pendek). */
  soloFrame: Uint8Array | null;
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const buf = await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
  return new Uint8Array(buf);
}

export async function preparePayload(
  data: Uint8Array,
  filename: string,
  chunkSize = CHUNK_SIZE,
  isText = false,
): Promise<Prepared> {
  const hash = await sha256(data);
  const totalChunks = Math.max(1, Math.ceil(data.length / chunkSize));

  const chunks: Uint8Array[] = [];
  for (let i = 0; i < totalChunks; i++) {
    const slice = data.subarray(i * chunkSize, (i + 1) * chunkSize);
    chunks.push(buildDataFrame(sessionIdOf(hash), i, slice));
  }

  const manifest: Manifest = {
    sessionId: sessionIdOf(hash),
    totalSize: data.length,
    chunkSize,
    totalChunks,
    sha256: hash,
    filename,
    isText,
  };

  // Kalau semuanya muat satu QR, kirim manifest+payload sekaligus: sekali scan.
  const soloCandidate = buildSoloFrame(manifest, data);
  const soloFrame = soloCandidate.length <= QR_CAPACITY ? soloCandidate : null;

  return { manifest, manifestFrame: buildManifest(manifest), chunks, soloFrame };
}

export function prepareText(text: string): Promise<Prepared> {
  return preparePayload(new TextEncoder().encode(text), 'teks.txt', CHUNK_SIZE, true);
}

/** Satu putaran pengiriman, manifest disisipkan tiap MANIFEST_INTERVAL frame. */
export function buildPass(p: Prepared): Uint8Array[] {
  if (p.soloFrame) return [p.soloFrame];
  const out: Uint8Array[] = [p.manifestFrame];
  p.chunks.forEach((chunk, i) => {
    if (i > 0 && i % MANIFEST_INTERVAL === 0) out.push(p.manifestFrame);
    out.push(chunk);
  });
  return out;
}

export function passLength(prepared: Prepared): number {
  if (prepared.soloFrame) return 1;
  return prepared.chunks.length + 1 + Math.floor((prepared.chunks.length - 1) / MANIFEST_INTERVAL);
}

export function estimateSeconds(p: Prepared, passes: number, fps: number): number {
  return (passLength(p) * passes) / fps;
}

export type AssemblerEvent =
  | { kind: 'manifest'; manifest: Manifest }
  | { kind: 'chunk'; received: number; total: number }
  | { kind: 'complete' }
  | { kind: 'rejected'; reason: string };

/**
 * Menyusun ulang file dari frame yang datang acak.
 * Tidak pernah me-reset buffer saat verifikasi gagal — chunk yang sudah benar tetap dipakai.
 */
export class Assembler {
  manifest: Manifest | null = null;
  private chunks = new Map<number, Uint8Array>();

  get received(): number {
    return this.chunks.size;
  }

  get total(): number {
    return this.manifest?.totalChunks ?? 0;
  }

  get progress(): number {
    return this.total === 0 ? 0 : this.chunks.size / this.total;
  }

  get isComplete(): boolean {
    return this.total > 0 && this.chunks.size === this.total;
  }

  add(frame: ParsedFrame): AssemblerEvent {
    if (frame.kind === 'ignore') return { kind: 'rejected', reason: frame.reason };

    if (frame.kind === 'solo') {
      if (this.manifest && this.manifest.sessionId !== frame.manifest.sessionId) {
        return { kind: 'rejected', reason: 'sesi lain' };
      }
      this.manifest = frame.manifest;
      this.chunks.clear();
      this.chunks.set(0, frame.payload);
      return { kind: 'complete' };
    }

    if (frame.kind === 'manifest') {
      if (this.manifest && this.manifest.sessionId !== frame.manifest.sessionId) {
        return { kind: 'rejected', reason: 'sesi lain' };
      }
      const fresh = !this.manifest;
      this.manifest = frame.manifest;
      return fresh
        ? { kind: 'manifest', manifest: frame.manifest }
        : { kind: 'rejected', reason: 'manifest ulangan' };
    }

    if (!this.manifest) return { kind: 'rejected', reason: 'belum ada manifest' };
    if (frame.sessionId !== this.manifest.sessionId) return { kind: 'rejected', reason: 'sesi lain' };
    if (frame.index >= this.manifest.totalChunks) return { kind: 'rejected', reason: 'index di luar batas' };
    if (this.chunks.has(frame.index)) return { kind: 'rejected', reason: 'duplikat' };

    this.chunks.set(frame.index, frame.payload);
    return this.isComplete
      ? { kind: 'complete' }
      : { kind: 'chunk', received: this.chunks.size, total: this.total };
  }

  assemble(): Uint8Array {
    if (!this.manifest) throw new Error('belum ada manifest');
    const m = this.manifest;
    const out = new Uint8Array(m.totalSize);
    let offset = 0;
    for (let i = 0; i < m.totalChunks; i++) {
      const chunk = this.chunks.get(i);
      if (!chunk) throw new Error(`chunk ${i} hilang`);
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  async verify(): Promise<boolean> {
    if (!this.manifest) return false;
    const data = this.assemble();
    const hash = await sha256(data);
    const expected = this.manifest.sha256;
    if (hash.length !== expected.length) return false;
    for (let i = 0; i < hash.length; i++) if (hash[i] !== expected[i]) return false;
    return true;
  }
}
