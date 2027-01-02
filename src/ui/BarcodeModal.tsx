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
  onFoundProduct: (product: CatalogProduct, hasOverride: boolean) => void;
  onCreateCustomWithEan: (ean: string) => void;
  onSearchByName?: () => void;
}

export const BarcodeModal: React.FC<BarcodeModalProps> = ({
  catalog,
  onClose,
  onFoundProduct,
  onCreateCustomWithEan,
  onSearchByName,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraStopped, setCameraStopped] = useState(false);
  const [cameraAttempt, setCameraAttempt] = useState(0);
  const [manualEan, setManualEan] = useState('');
  const [busy, setBusy] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupResult, setLookupResult] = useState<BarcodeLookupResult | null>(null);

  const handleRescan = () => {
    setLookupResult(null);
    setLookupError(null);
    setCameraError(null);
    setCameraStopped(false);
    setCameraAttempt((n) => n + 1);
  };

  const runLookup = async (code: string) => {
    const clean = code.replace(/[\s-]+/g, '').trim();
    if (!clean) return;
    setBusy(true);
    setLookupError(null);
    setLookupResult(null);
    try {
      const res = await catalog.lookupByEan(clean, true);
      if (res.status === 'found') {
        navigator.vibrate?.(15);
        onFoundProduct(res.product, res.hasOverride);
      } else {
        setLookupResult(res);
      }
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Nie udało się wyszukać kodu kreskowego.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let active = true;
    let stopFn: (() => void) | null = null;
    setCameraError(null);
    if (videoRef.current) {
      void startCameraBarcodeScan(
        videoRef.current,
        (code) => {
          if (!active) return;
          setCameraStopped(true);
          setManualEan(code);
          void runLookup(code);
        },
        (msg) => {
          if (active) setCameraError(msg);
        },
        () => !active,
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
  }, [cameraAttempt]);

  const stoppedTitle = busy
    ? 'Sprawdzanie kodu...'
    : lookupError
      ? 'Błąd wyszukiwania'
      : lookupResult?.status === 'invalid_checksum'
        ? 'Nieprawidłowy kod EAN'
        : lookupResult?.status === 'scale_barcode'
          ? 'Wykryto kod wagowy'
          : lookupResult?.status === 'not_found'
            ? 'Nie znaleziono produktu'
            : lookupResult?.status === 'offline'
              ? 'Brak połączenia (offline)'
              : lookupResult?.status === 'rate_limited'
                ? 'Limit zapytań OpenFoodFacts'
                : lookupResult?.status === 'network_error'
                  ? 'Błąd połączenia z bazą'
                  : 'Skanowanie zatrzymane';

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="barcode-modal">
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <h2 className="sheet-title">Skaner kodów kreskowych (EAN)</h2>
          <button type="button" className="icon-btn icon-btn-sheet" aria-label="Zamknij" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="sheet-body">
          {cameraError ? (
            <div className="alert-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span>{cameraError}</span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ width: '100%' }}
                onClick={handleRescan}
              >
                Skanuj ponownie
              </button>
            </div>
          ) : cameraStopped ? (
            <div className="scanner-stopped-box" role="status" data-testid="scanner-stopped-state">
              <strong className="scanner-stopped-title">{stoppedTitle}</strong>
              {manualEan && (
                <span className="scanner-stopped-sub">Zeskanowany kod: {manualEan}</span>
              )}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ marginTop: 4 }}
                disabled={busy}
                onClick={handleRescan}
                data-testid="btn-rescan"
              >
                Skanuj ponownie
              </button>
            </div>
          ) : (
            <div className="scanner-video-box">
              <video ref={videoRef} playsInline muted autoPlay />
              <div className="scanner-reticle" />
            </div>
          )}

          {lookupError && <div className="alert-box danger">{lookupError}</div>}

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
            <div className="alert-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="ean-scale-alert">
              <span><strong>Kod wagowy ({lookupResult.prefix}...)</strong>: {lookupResult.note}</span>
              {onSearchByName && (
                <button type="button" className="btn btn-secondary btn-sm" style={{ width: '100%' }} onClick={onSearchByName}>
                  Szukaj po nazwie
                </button>
              )}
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

          {lookupResult && lookupResult.status === 'offline' && (
            <div className="stat-card" style={{ gap: 8 }} data-testid="ean-offline">
              <span>Brak internetu — nie znaleziono kodu <strong>{lookupResult.ean}</strong> w lokalnej bazie. Sprawdź połączenie dla OpenFoodFacts lub dodaj produkt ręcznie.</span>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onCreateCustomWithEan(lookupResult.ean)}
              >
                Dodaj jako własny produkt
              </button>
            </div>
          )}

          {lookupResult && lookupResult.status === 'network_error' && (
            <div className="stat-card" style={{ gap: 8 }} data-testid="ean-network-error">
              <span>Błąd połączenia z OpenFoodFacts dla kodu <strong>{lookupResult.ean}</strong>. Spróbuj ponownie lub dodaj produkt ręcznie.</span>
              <div className="grid-2">
                <button type="button" className="btn btn-secondary btn-sm" style={{ width: '100%' }} onClick={() => void runLookup(lookupResult.ean)}>
                  Ponów
                </button>
                <button type="button" className="btn btn-primary btn-sm" style={{ width: '100%' }} onClick={() => onCreateCustomWithEan(lookupResult.ean)}>
                  Dodaj własny
                </button>
              </div>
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
