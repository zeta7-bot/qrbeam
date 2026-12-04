import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

// Wajib: default zxing-wasm mengambil .wasm dari CDN. Untuk aplikasi offline,
// file wasm-nya ikut di-bundle dan path-nya diarahkan ke aset lokal.
prepareZXingModule({ overrides: { locateFile: () => wasmUrl } });

export interface ReceiverHooks {
  onFrame?: (bytes: Uint8Array) => void;
  onError?: (message: string) => void;
  onStats?: (stats: { fps: number; frames: number }) => void;
}

export class Receiver {
  private stream: MediaStream | null = null;
  private canvas = document.createElement('canvas');
  private running = false;
  private busy = false;
  private frames = 0;
  private windowStart = 0;
  private windowCount = 0;
  private lastGrab = 0;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly hooks: ReceiverHooks = {},
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  async start(): Promise<void> {
    if (this.running) return;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 1280 },
        },
        audio: false,
      });
    } catch (err) {
      this.hooks.onError?.(describeCameraError(err));
      throw err;
    }

    this.video.srcObject = this.stream;
    await this.video.play();
    this.running = true;
    this.frames = 0;
    this.windowStart = performance.now();
    this.windowCount = 0;
    this.loop();
  }

  stop(): void {
    this.running = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  private loop = (): void => {
    if (!this.running) return;

    const now = performance.now();
    // Batasi laju decode: kamera boleh 30 fps, decode cukup ~12 fps.
    if (!this.busy && now - this.lastGrab >= 80 && this.video.readyState >= 2) {
      this.lastGrab = now;
      this.busy = true;
      void this.grab()
        .catch(() => undefined)
        .finally(() => {
          this.busy = false;
        });
    }

    requestAnimationFrame(this.loop);
  };

  private async grab(): Promise<void> {
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh) return;

    const scale = Math.min(1, 1280 / Math.max(vw, vh));
    const w = Math.round(vw * scale);
    const h = Math.round(vh * scale);

    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(this.video, 0, 0, w, h);
    const imageData = ctx.getImageData(0, 0, w, h);

    const results = await readBarcodes(imageData, {
      formats: ['QRCode'],
      tryHarder: true,
      maxNumberOfSymbols: 1,
    });

    this.frames += 1;
    this.windowCount += 1;
    const elapsed = performance.now() - this.windowStart;
    if (elapsed >= 1000) {
      this.hooks.onStats?.({
        fps: Math.round((this.windowCount * 1000) / elapsed),
        frames: this.frames,
      });
      this.windowStart = performance.now();
      this.windowCount = 0;
    }

    for (const result of results) {
      if (!this.running) return;
      if (result.bytes && result.bytes.length > 0) {
        this.hooks.onFrame?.(result.bytes);
        break;
      }
    }
  }
}

function describeCameraError(err: unknown): string {
  const name = (err as { name?: string })?.name ?? '';
  switch (name) {
    case 'NotAllowedError':
      return 'Izin kamera ditolak. Aktifkan di pengaturan browser, lalu muat ulang.';
    case 'NotFoundError':
      return 'Tidak ada kamera yang terdeteksi di perangkat ini.';
    case 'NotReadableError':
      return 'Kamera sedang dipakai aplikasi lain.';
    case 'OverconstrainedError':
      return 'Kamera tidak mendukung resolusi yang diminta.';
    default:
      return `Kamera gagal dinyalakan${name ? ` (${name})` : ''}.`;
  }
}
