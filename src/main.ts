import './styles.css';
import { Assembler, estimateSeconds, parseFrame, type Manifest, type Prepared } from './protocol';
import { PASSES, Sender } from './sender';
import { Receiver } from './receiver';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`elemen #${id} tidak ada`);
  return el as T;
};

/* ── Navigasi ─────────────────────────────────────────────── */
type ScreenName = 'home' | 'send' | 'recv';

function showScreen(name: ScreenName): void {
  for (const el of document.querySelectorAll<HTMLElement>('.screen')) {
    el.classList.toggle('is-active', el.id === `screen-${name}`);
  }
  if (name !== 'recv') receiver?.stop();
}

document.querySelectorAll<HTMLElement>('[data-back]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (receiver?.isRunning) receiver.stop();
    showScreen('home');
  });
});

$('btn-goto-send').addEventListener('click', () => showScreen('send'));
$('btn-goto-recv').addEventListener('click', () => showScreen('recv'));

/* ── Util ─────────────────────────────────────────────────── */
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[i]}`;
}

function formatDuration(seconds: number): string {
  if (!isFinite(seconds) || seconds <= 0) return '—';
  if (seconds < 60) return `± ${Math.ceil(seconds)} detik`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `± ${m} menit ${s} detik`;
}

let toastTimer = 0;
function toast(message: string): void {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    Object.assign(el.style, {
      position: 'fixed',
      left: '50%',
      bottom: 'calc(24px + env(safe-area-inset-bottom))',
      transform: 'translateX(-50%)',
      background: '#1b2532',
      color: '#e6edf5',
      border: '1px solid #2c3a4b',
      borderRadius: '12px',
      padding: '12px 18px',
      fontSize: '14px',
      maxWidth: '88vw',
      textAlign: 'center',
      zIndex: '99',
      boxShadow: '0 8px 28px rgba(0,0,0,.45)',
    } as CSSStyleDeclaration);
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.style.display = 'block';
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el!.style.display = 'none';
  }, 3200);
}

/* ── Pengirim ─────────────────────────────────────────────── */
const qrCanvas = $<HTMLCanvasElement>('qr-canvas');
const stage = $('send-stage');
const btnStart = $<HTMLButtonElement>('btn-start');
const fpsInput = $<HTMLInputElement>('fps');
const fpsOut = $<HTMLOutputElement>('fps-out');

let prepared: Prepared | null = null;

const sender = new Sender(
  qrCanvas,
  {
    onPass: (pass, passes) => {
      $('hud-pass').textContent = passes === 1 ? 'QR statis' : `putaran ${pass}/${passes}`;
    },
    onFrame: (frame, total) => {
      $('hud-frame').textContent = `frame ${frame}/${total}`;
    },
    onDone: () => {
      void exitStage();
      toast('Selesai. Kalau penerima belum lengkap, tekan Ulangi.');
    },
  },
  Number(fpsInput.value),
);

function renderSummary(): void {
  if (!prepared) return;
  const m = prepared.manifest;
  $('sum-label').textContent = m.isText ? 'Teks' : 'File';
  $('sum-name').textContent = m.isText
    ? textPreview || 'teks'
    : m.filename;
  $('sum-size').textContent = formatBytes(m.totalSize);
  $('sum-chunks').textContent = prepared.soloFrame ? '1 frame' : `${m.totalChunks} potongan`;
  $('sum-eta').textContent = prepared.soloFrame
    ? 'sekali scan'
    : formatDuration(estimateSeconds(prepared, PASSES, Number(fpsInput.value)));
}

/* ── Tab File / Teks ──────────────────────────────────────── */
let mode: 'file' | 'text' = 'file';

function resetPrepared(): void {
  prepared = null;
  btnStart.disabled = true;
  btnStart.textContent = 'Mulai';
  $('send-summary').classList.add('hidden');
}

document.querySelectorAll<HTMLElement>('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    mode = (tab.dataset.mode as 'file' | 'text') ?? 'file';
    document
      .querySelectorAll<HTMLElement>('.tab')
      .forEach((t) => t.classList.toggle('is-active', t === tab));
    $('pane-file').classList.toggle('hidden', mode !== 'file');
    $('pane-text').classList.toggle('hidden', mode !== 'text');
    resetPrepared();
  });
});

let textTimer = 0;
let textPreview = '';
const textInput = $<HTMLTextAreaElement>('text-input');

async function applyText(value: string): Promise<void> {
  if (mode !== 'text') return;
  if (!value.trim()) {
    resetPrepared();
    return;
  }
  const flat = value.replace(/\s+/g, ' ').trim();
  textPreview = flat.length > 38 ? `${flat.slice(0, 38)}…` : flat;
  prepared = await sender.loadText(value);
  $('send-summary').classList.remove('hidden');
  btnStart.disabled = false;
  btnStart.textContent = 'Mulai';
  renderSummary();
}

textInput.addEventListener('input', () => {
  const value = textInput.value;
  const bytes = new TextEncoder().encode(value).length;
  $('text-count').textContent = `${value.length} karakter`;
  $('text-size').textContent = bytes > 0 ? formatBytes(bytes) : '';
  window.clearTimeout(textTimer);
  textTimer = window.setTimeout(() => void applyText(value), 250);
});

$<HTMLInputElement>('file-input').addEventListener('change', async (event) => {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;

  $('drop-label').textContent = 'Membaca file…';
  try {
    prepared = await sender.load(file);
    $('drop-label').textContent = file.name;
    $('send-summary').classList.remove('hidden');
    btnStart.disabled = false;
    btnStart.textContent = 'Mulai';
    renderSummary();
  } catch (err) {
    console.error(err);
    $('drop-label').textContent = 'Gagal membaca file — coba lagi';
  }
});

fpsInput.addEventListener('input', () => {
  fpsOut.textContent = fpsInput.value;
  sender.fps = Number(fpsInput.value);
  renderSummary();
});

async function enterStage(): Promise<void> {
  stage.classList.remove('hidden');
  try {
    await document.documentElement.requestFullscreen?.();
  } catch {
    /* fullscreen opsional */
  }
}

async function exitStage(): Promise<void> {
  stage.classList.add('hidden');
  if (document.fullscreenElement) {
    try {
      await document.exitFullscreen();
    } catch {
      /* diabaikan */
    }
  }
}

btnStart.addEventListener('click', async () => {
  if (!prepared) return;
  btnStart.textContent = 'Kirim ulang';
  await enterStage();
  await sender.start();
});

$('btn-stop').addEventListener('click', () => {
  sender.stop();
  void exitStage();
});

$('btn-restart').addEventListener('click', () => {
  sender.stop();
  void sender.start();
});

document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && sender.isRunning) {
    sender.stop();
    stage.classList.add('hidden');
  }
});

/* ── Penerima ─────────────────────────────────────────────── */
const video = $<HTMLVideoElement>('video');
const btnCamera = $<HTMLButtonElement>('btn-camera');
const btnSave = $<HTMLButtonElement>('btn-save');
const statusEl = $('recv-status');
const detailEl = $('recv-detail');
const bar = $('progress-bar');

const assembler = new Assembler();
let receiver: Receiver | null = null;
let readyBlob: Blob | null = null;
let readyName = '';
let scanFps = 0;

function setStatus(text: string, detail = ''): void {
  statusEl.textContent = text;
  detailEl.textContent = detail;
}

function setProgress(value: number): void {
  bar.style.width = `${Math.round(value * 100)}%`;
}

function resetReceiverState(): void {
  readyBlob = null;
  readyName = '';
  btnSave.classList.add('hidden');
  $('recv-text').classList.add('hidden');
  $('recv-text-body').textContent = '';
  setProgress(0);
}

function handleFrame(bytes: Uint8Array): void {
  const frame = parseFrame(bytes);
  const event = assembler.add(frame);

  switch (event.kind) {
    case 'manifest': {
      const m = event.manifest;
      setStatus(
        `${m.filename}`,
        `${formatBytes(m.totalSize)} · ${m.totalChunks} potongan · menunggu data`,
      );
      break;
    }
    case 'chunk': {
      const m = assembler.manifest as Manifest;
      setProgress(assembler.progress);
      setStatus(
        `${m.filename}`,
        `${Math.round(assembler.progress * 100)}% · ${assembler.received}/${assembler.total} potongan · ${scanFps} scan/detik`,
      );
      break;
    }
    case 'complete': {
      setProgress(1);
      setStatus('Menyusun file…', 'memverifikasi sidik jari');
      void finish();
      break;
    }
    case 'rejected': {
      if (event.reason === 'sesi lain' && assembler.manifest) {
        detailEl.textContent = 'Ada QR dari sesi lain — diabaikan.';
      }
      break;
    }
  }
}

async function finish(): Promise<void> {
  try {
    const ok = await assembler.verify();
    const m = assembler.manifest as Manifest;

    if (!ok) {
      setProgress(assembler.progress);
      setStatus('File rusak', 'lanjut scan — potongan yang sudah benar tetap disimpan');
      return;
    }

    const data = assembler.assemble();

    if (m.isText) {
      // Teks: tampilkan langsung, tanpa download.
      receiver?.stop();
      btnCamera.classList.add('hidden');
      readyBlob = null;
      $('recv-text-body').textContent = new TextDecoder().decode(data);
      $('recv-text').classList.remove('hidden');
      setStatus('Teks diterima', `${m.totalSize} byte · sha256 cocok`);
      return;
    }

    readyBlob = new Blob([data as unknown as BlobPart], { type: 'application/octet-stream' });
    readyName = m.filename;
    receiver?.stop();
    btnCamera.classList.add('hidden');
    btnSave.classList.remove('hidden');
    setStatus('Selesai', `${m.filename} · ${formatBytes(m.totalSize)} · sha256 cocok`);
  } catch (err) {
    console.error(err);
    setStatus('Gagal menyusun file', String(err));
  }
}

btnCamera.addEventListener('click', async () => {
  if (receiver?.isRunning) return;
  resetReceiverState();
  setStatus('Menyalakan kamera…', '');

  receiver = new Receiver(video, {
    onFrame: handleFrame,
    onError: (message) => setStatus('Kamera gagal', message),
    onStats: (stats) => {
      scanFps = stats.fps;
    },
  });

  try {
    await receiver.start();
    btnCamera.classList.add('hidden');
    setStatus('Menunggu data awal…', 'arahkan kamera ke QR di layar pengirim');
  } catch {
    /* pesan sudah ditangani onError */
  }
});

$('btn-copy').addEventListener('click', async () => {
  const text = $('recv-text-body').textContent ?? '';
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast('Teks disalin');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast('Teks disalin');
  }
});

btnSave.addEventListener('click', () => {
  if (!readyBlob) return;
  const url = URL.createObjectURL(readyBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = readyName || 'berkas';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
});
