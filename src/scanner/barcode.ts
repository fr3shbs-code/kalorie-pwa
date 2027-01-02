/**
 * Offline WASM EAN Barcode Scanner for iOS Safari (iPhone 14 Plus).
 *
 * Uses `barcode-detector/ponyfill` (`zxing-wasm`) with locally bundled
 * `/wasm/zxing_reader.wasm` — zero external CDN dependency, works 100% offline.
 */
import { BarcodeDetector, prepareZXingModule } from 'barcode-detector/ponyfill';

let wasmPrepared = false;
let detectorInstance: BarcodeDetector | null = null;

export function ensureOfflineWasmConfigured(): void {
  if (wasmPrepared) return;
  wasmPrepared = true;
  try {
    const base = (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) ? import.meta.env.BASE_URL : '/';
    const wasmUrl = `${base.replace(/\/$/, '')}/wasm/zxing_reader.wasm`;
    prepareZXingModule({
      overrides: {
        locateFile: (path: string) => {
          if (path.endsWith('.wasm')) return wasmUrl;
          return path;
        },
      },
    });
  } catch {
    // Non-browser test env fallback
  }
}

export function getBarcodeDetector(): BarcodeDetector {
  ensureOfflineWasmConfigured();
  if (!detectorInstance) {
    detectorInstance = new BarcodeDetector({
      formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'],
    });
  }
  return detectorInstance;
}

export interface CameraScannerHandle {
  stop: () => void;
}

/**
 * Starts rear camera stream (`environment`, playsInline) and scans frames at ~6 fps
 * until a barcode is detected or `stop()` is invoked.
 */
export async function startCameraBarcodeScan(
  videoEl: HTMLVideoElement,
  onDetected: (rawCode: string, format: string) => void,
  onError: (msg: string) => void,
  shouldAbort?: () => boolean,
): Promise<CameraScannerHandle> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    onError('Kamera jest niedostępna w tej przeglądarce — użyj ręcznego wpisania kodu EAN poniżej.');
    return { stop: () => {} };
  }

  let stream: MediaStream | null = null;
  let stopped = false;
  let rafOrTimer: ReturnType<typeof setTimeout> | null = null;

  const releaseStream = () => {
    if (stream) {
      for (const t of stream.getTracks()) t.stop();
      stream = null;
    }
    videoEl.srcObject = null;
  };

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });
    if (shouldAbort?.()) {
      releaseStream();
      return { stop: releaseStream };
    }
    videoEl.srcObject = stream;
    videoEl.setAttribute('playsinline', 'true');
    videoEl.muted = true;
    await videoEl.play();
    if (shouldAbort?.()) {
      releaseStream();
      return { stop: releaseStream };
    }
  } catch (err) {
    releaseStream();
    if (shouldAbort?.()) {
      return { stop: () => {} };
    }
    const name = (err as { name?: string })?.name ?? '';
    if (name === 'NotAllowedError') {
      onError('Brak zgody na dostęp do kamery. Zezwól na kamerę w Ustawieniach Safari lub wpisz kod ręcznie.');
    } else {
      onError('Nie udało się uruchomić kamery. Możesz wpisać kod kreskowy ręcznie.');
    }
    return { stop: () => {} };
  }

  const detector = getBarcodeDetector();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const stop = () => {
    stopped = true;
    if (rafOrTimer) {
      clearTimeout(rafOrTimer);
      rafOrTimer = null;
    }
    releaseStream();
  };

  const scanFrame = async () => {
    if (stopped) return;
    if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && ctx) {
      const w = Math.min(videoEl.videoWidth, 960);
      const h = Math.round((videoEl.videoHeight / videoEl.videoWidth) * w);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.drawImage(videoEl, 0, 0, w, h);
      try {
        const codes = await detector.detect(canvas);
        if (codes.length > 0 && codes[0].rawValue) {
          const hit = codes[0];
          stop();
          onDetected(hit.rawValue, hit.format);
          return;
        }
      } catch {
        // ignore transient frame decode errors
      }
    }
    if (!stopped) {
      rafOrTimer = setTimeout(scanFrame, 170);
    }
  };

  rafOrTimer = setTimeout(scanFrame, 250);
  return { stop };
}
