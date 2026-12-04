# qrbeam

Transfer file lewat layar dan kamera. Tanpa jaringan, tanpa server, tanpa akun.

Satu perangkat menampilkan QR beranimasi, perangkat lain memindainya dengan kamera.
Data tidak pernah menyentuh jaringan — hanya cahaya.

## Cara pakai

1. Buka aplikasi di perangkat pengirim → **Kirim** → pilih file → **Mulai**
2. Buka aplikasi di perangkat penerima → **Terima** → **Nyalakan kamera**
3. Arahkan kamera ke QR di layar pengirim, jarak ± 20 cm
4. Tunggu sampai progress 100% dan sha256 cocok → **Simpan file**

## Status

**v0** — protokol frame berindeks, tanpa fountain code.

- Satu file per sesi, satu arah
- QR version 25 / EC L → 1.250 byte payload per frame
- 8 putaran pengiriman, manifest dikirim ulang tiap 16 frame
- Verifikasi SHA-256 di akhir

Kalau ada frame yang terlewat, transfer **tidak selesai** (belum ada fountain code).
Untuk itu klik **Ulangi** di layar pengirim.

## Batasan

- Kamera browser butuh secure context: `localhost` atau HTTPS. `http://192.168.x.x` tidak akan jalan.
- Layar HP lebih lambat dari monitor (refresh rate + luas area).
- Estimasi waktu memakai fps target, bukan fps nyata yang berhasil di-decode.

## Pengembangan

```bash
npm install
npm run dev      # http://localhost:5173
npm run build
npm test         # uji round-trip tanpa kamera
```

`npm test` menguji jalur penuh: payload → frame → QR PNG → decode zxing → susun ulang → sha256.
Tidak butuh kamera, jadi bisa jalan di CI.

## Struktur

```
src/protocol.ts   format frame, chunking, assembler, verifikasi
src/sender.ts     render QR beranimasi + wake lock
src/receiver.ts   kamera + decode zxing-wasm
src/main.ts       UI dan alur
test/roundtrip.ts uji end-to-end tanpa perangkat fisik
SPEC-v0.md        spesifikasi protokol tingkat byte
```

## Lisensi

MIT
