# SPEC v0 — Protokol Frame (stack-agnostic)

Dokumen ini nggak bergantung bahasa. Bisa diimplementasi di TS, Go, atau Rust.
Tujuannya: dua implementasi berbeda tetap bisa saling ngobrol.

## 1. Prinsip

- Satu frame QR = satu potongan data. Nggak ada state di server, nggak ada handshake.
- Receiver harus bisa mulai kapan saja, di tengah stream, dan tetap selesai.
- Sender nggak pernah tahu receiver sudah selesai. Sender cuma loop.
- Semua angka multi-byte = **big-endian** (biar sama dengan network order, gampang di-debug pakai hextool).

## 2. Tipe frame

Byte pertama menentukan tipe:

- `0x4D` ('M') → **Manifest**
- `0x44` ('D') → **Data chunk**

## 3. Manifest

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | `0x4D` |
| 1 | 1 | versi protokol (v0 = `0x00`) |
| 2 | 1 | flags: bit0 = payload dikompresi zstd |
| 3 | 4 | session_id (crc32 dari sha256[0..8]) |
| 7 | 4 | total ukuran asli (byte) |
| 11 | 2 | chunk_size |
| 13 | 2 | total_chunks |
| 15 | 32 | sha256 dari payload **sesudah** kompresi (kalau flag bit0=1) |
| 47 | 1 | panjang nama file (max 255) |
| 48 | n | nama file (UTF-8) |

Manifest dikirim ulang setiap **setiap 16 frame** (v0) supaya receiver yang join
telat tetap dapat metadata. Setelah v1, interval ini jadi parameter.

## 4. Data chunk

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | `0x44` |
| 1 | 1 | versi protokol |
| 2 | 4 | session_id |
| 6 | 2 | chunk index (0-based) |
| 8 | n | payload (n <= chunk_size) |

Nggak ada checksum per chunk di v0: QR sudah punya Reed-Solomon internal, dan
SHA-256 di akhir menangkap kerusakan yang lolos. Kalau nanti terbukti perlu,
tambah 2 byte CRC-16 di v1.

## 5. Kapasitas & pemilihan versi QR

| QR version | EC | Byte capacity | Cocok untuk |
|---|---|---|---|
| 15 | L | 758 | HP low-end, jarak jauh |
| 25 | L | 1.273 | default (dipakai) |
| 30 | L | 1.732 | layar desktop |
| 40 | L | 2.953 | maksimum, butuh layar besar + fokus bagus |

**Versi QR dikunci per sesi** dan ditulis di manifest (tambahkan field di v1).
Kalau versi berubah-ubah antar frame, kamera harus re-focus tiap frame dan
decode rate jatuh drastis.

chunk_size = capacity(version, EC) - 8 byte header. Sisakan margin ~5% karena
zxing kadang butuh mode/encoding byte overhead.

## 6. Loop & urutan

v0: kirim berurutan 0,1,2,...,N-1, lalu ulang dari 0. Total **8 putaran**,
lalu berhenti dengan pesan "selesai — kalau penerima belum lengkap, ulangi".
Nggak ada feedback channel, jadi angka 8 ini tebakan konservatif; v1 ganti
dengan fountain code dan sender loop selamanya sampai dihentikan manual.

## 7. State machine receiver

```
IDLE -> SCANNING -> (manifest diterima) -> COLLECTING -> COMPLETE -> VERIFIED
                          |                    |
                          +--- timeout -------+-> IDLE (buang buffer)
```

- `session_id` beda dari yang sedang dikumpulkan → tolak frame, jangan campur.
- chunk duplikat → abaikan, jangan dihitung sebagai progress.
- progress = jumlah chunk unik / total_chunks.
- `COMPLETE` → gabung, decompress kalau flag bit0=1, hitung sha256,
  cocok → `VERIFIED` + tawarkan simpan; nggak cocok → `COLLECTING` lagi
  dengan buffer chunk yang sudah ada (jangan reset total, cuma buang yang korup).

## 8. Yang sengaja ditunda ke v1

- Fountain code (LT / robust soliton) — index diganti seed + degree
- zstd kompresi (v0 pakai raw biar gampang debug)
- Grid multi-QR per frame
- Enkripsi payload (kalau memang perlu)
- Resume lintas sesi

## 9. Urutan pengerjaan v0

1. Encoder: baca file → potong → bungkus frame → render QR ke canvas → loop
2. Decoder: kamera → zxing-wasm → parse frame → simpan ke Map<index, bytes>
3. Manifest handling + progress UI
4. Reassembly + download
5. Uji: file 1 KB, 50 KB, 200 KB — pastikan utuh (bandingkan sha256)

Baru setelah nomor 5 lolos, sentuh fountain code.