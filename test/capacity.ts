
import QRCode from 'qrcode';
for (const v of [20,22,25,27,29,30]) {
  let lo = 100, hi = 3000, best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    try {
      await QRCode.toBuffer([{ data: new Uint8Array(mid), mode: 'byte' }], { version: v, errorCorrectionLevel: 'L' });
      best = mid; lo = mid + 1;
    } catch { hi = mid - 1; }
  }
  console.log('v'+v+' L  max bytes =', best);
}
