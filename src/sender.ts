import QRCode from 'qrcode';
import {
  buildPass,
  CHUNK_SIZE,
  QR_EC,
  QR_VERSION,
  preparePayload,
  prepareText,
  type Prepared,
} from './protocol';

export const PASSES = 8;

export interface SenderHooks {
  onReady?: (prepared: Prepared) => void;
  onPass?: (pass: number, passes: number) => void;
  onFrame?: (frame: number, total: number) => void;
  onDone?: () => void;
}

export class Sender {
  private prepared: Prepared | null = null;
  private pass: Uint8Array[] = [];
  private cursor = 0;
  private passNo = 0;
  private running = false;
  private timer: number | null = null;
  private wakeLock: { release: () => Promise<void> } | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly hooks: SenderHooks = {},
    public fps = 12,
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  async load(file: File): Promise<Prepared> {
    const data = new Uint8Array(await file.arrayBuffer());
    const prepared = await preparePayload(data, file.name, CHUNK_SIZE);
    this.prepared = prepared;
    this.pass = buildPass(prepared);
    this.hooks.onReady?.(prepared);
    return prepared;
  }

  async loadText(text: string): Promise<Prepared> {
    const prepared = await prepareText(text);
    this.prepared = prepared;
    this.pass = buildPass(prepared);
    this.hooks.onReady?.(prepared);
    return prepared;
  }

  /** true = isi data muat satu QR, tidak perlu animasi. */
  get isStatic(): boolean {
    return this.pass.length === 1;
  }

  async start(): Promise<void> {
    if (!this.prepared || this.running) return;
    this.running = true;
    this.cursor = 0;
    this.passNo = 0;
    this.sizingCanvas();
    await this.lockScreen();

    if (this.isStatic) {
      // Satu frame: tampilkan sekali, diam, biarkan pengguna scan.
      await this.renderFrame(this.pass[0]);
      this.hooks.onPass?.(1, 1);
      this.hooks.onFrame?.(1, 1);
      return;
    }

    this.hooks.onPass?.(1, PASSES);
    void this.loop();
  }

  private async renderFrame(frame: Uint8Array): Promise<void> {
    await QRCode.toCanvas(
      this.canvas,
      // mode byte supaya data biner tidak dirusak encoder UTF-8
      [{ data: frame, mode: 'byte' }] as never,
      {
        version: QR_VERSION,
        errorCorrectionLevel: QR_EC,
        margin: 1,
        width: this.canvas.width,
        color: { dark: '#000000', light: '#ffffff' },
      },
    );
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    void this.releaseScreenLock();
  }

  private sizingCanvas(): void {
    const side = Math.floor(Math.min(window.innerWidth, window.innerHeight) * 0.92);
    this.canvas.width = side;
    this.canvas.height = side;
  }

  private async loop(): Promise<void> {
    if (!this.running) return;
    const started = performance.now();
    const frame = this.pass[this.cursor];

    try {
      await this.renderFrame(frame);
    } catch (err) {
      console.error('gagal render QR', err);
      this.stop();
      return;
    }

    if (!this.running) return;

    this.hooks.onFrame?.(this.cursor + 1, this.pass.length);
    this.cursor++;

    if (this.cursor >= this.pass.length) {
      this.cursor = 0;
      this.passNo++;
      if (this.passNo >= PASSES) {
        this.stop();
        this.hooks.onDone?.();
        return;
      }
      this.hooks.onPass?.(this.passNo + 1, PASSES);
    }

    const spent = performance.now() - started;
    const wait = Math.max(0, 1000 / this.fps - spent);
    this.timer = window.setTimeout(() => void this.loop(), wait);
  }

  private async lockScreen(): Promise<void> {
    try {
      const wl = (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<never> } }).wakeLock;
      if (wl) this.wakeLock = (await wl.request('screen')) as unknown as { release: () => Promise<void> };
    } catch {
      /* wake lock opsional */
    }
  }

  private async releaseScreenLock(): Promise<void> {
    try {
      await this.wakeLock?.release();
    } catch {
      /* diabaikan */
    }
    this.wakeLock = null;
  }
}
