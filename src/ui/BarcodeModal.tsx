/**
 * Camera Barcode Scanner (offline zxing-wasm) + Manual Numeric EAN Keypad Modal.
 */
import React, { useEffect, useRef, useState } from 'react';
import type { CatalogProduct } from '../contracts/types';
import { startCameraBarcodeScan } from '../scanner/barcode';
import type { BarcodeLookupResult, CatalogRepository } from '../storage/catalogRepo';
import { CloseIcon } from './Icons';

interface BarcodeModalProps {
  catalog: CatalogRepository;
  onClose: () => void;
  onFoundProduct: (product: CatalogProduct) => void;
  onCreateCustomWithEan: (ean: string) => void;
}

export const BarcodeModal: React.FC<BarcodeModalProps> = ({
  catalog,
  onClose,
  onFoundProduct,
  onCreateCustomWithEan,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualEan, setManualEan] = useState('');
  const [busy, setBusy] = useState(false);
  const [lookupResult, setLookupResult] = useState<BarcodeLookupResult | null>(null);

  const runLookup = async (code: string) => {
    const clean = code.replace(/\s+/g, '').trim();
    if (!clean) return;
    setBusy(true);
    setLookupResult(null);
    try {
      const res = await catalog.lookupByEan(clean, true);
      if (res.status === 'found') {
        navigator.vibrate?.(15);
        onFoundProduct(res.product);
      } else {
        setLookupResult(res);
      }
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let active = true;
    let stopFn: (() => void) | null = null;
    if (videoRef.current) {
      void startCameraBarcodeScan(
        videoRef.current,
        (code) => {
          if (!active) return;
          setManualEan(code);
          void runLookup(code);
        },
        (msg) => {
          if (active) setCameraError(msg);
        },
      ).then((handle) => {
        if (!active) handle.stop();
        else stopFn = handle.stop;
      });
    }
    return () => {
      active = false;
      stopFn?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="barcode-modal">
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <h2 className="sheet-title">Skaner kodów kreskowych (EAN)</h2>
          <button type="button" className="icon-btn icon-btn-sm" aria-label="Zamknij" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="sheet-body">
          <div className="scanner-video-box">
            <video ref={videoRef} playsInline muted autoPlay />
            <div className="scanner-reticle" />
          </div>

          {cameraError && <div className="alert-box">{cameraError}</div>}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runLookup(manualEan);
            }}
            style={{ display: 'flex', gap: 8 }}
          >
            <input
              className="input"
              inputMode="numeric"
              placeholder="Wpisz kod EAN-13 / EAN-8 ręcznie..."
              value={manualEan}
              onChange={(e) => setManualEan(e.target.value)}
              data-testid="manual-ean-input"
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !manualEan.trim()} data-testid="btn-ean-lookup">
              {busy ? '...' : 'Szukaj'}
            </button>
          </form>

          {lookupResult && lookupResult.status === 'scale_barcode' && (
            <div className="alert-box" data-testid="ean-scale-alert">
              <strong>Kod wagowy ({lookupResult.prefix}...)</strong>: {lookupResult.note}
            </div>
          )}

          {lookupResult && lookupResult.status === 'invalid_checksum' && (
            <div className="alert-box danger" data-testid="ean-invalid-alert">
              Nieprawidłowa suma kontrolna kodu EAN ({lookupResult.ean}). Sprawdź cyfry i spróbuj ponownie.
            </div>
          )}

          {lookupResult && lookupResult.status === 'rate_limited' && (
            <div className="alert-box">
              Limit zapytań do OpenFoodFacts (15/min) — odczekaj chwilę lub dodaj produkt ręcznie.
            </div>
          )}

          {lookupResult && lookupResult.status === 'not_found' && (
            <div className="stat-card" style={{ gap: 8 }} data-testid="ean-not-found">
              <span>Nie znaleziono kodu <strong>{lookupResult.ean}</strong> w bazie lokalnej ani OpenFoodFacts.</span>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onCreateCustomWithEan(lookupResult.ean)}
              >
                Dodaj jako własny produkt
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
