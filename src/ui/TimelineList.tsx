/**
 * Pure Chronological Timeline — strictly NO meal categories (no Breakfast/Lunch/Dinner).
 * Supports touch swipe-left (delete with undo) and swipe-right (duplicate to now)
 * with vertical scroll lock so scrolling never accidentally triggers a swipe.
 */
import React, { useRef } from 'react';
import type { ChronologicalLogEntry } from '../contracts/types';
import { DONENESS_LABELS_PL, FAT_LABELS_PL, METHOD_LABELS_PL } from '../engines/culinary/engine';

interface TimelineListProps {
  entries: ChronologicalLogEntry[];
  onSelectEntry: (entry: ChronologicalLogEntry) => void;
  onDeleteEntry: (entry: ChronologicalLogEntry) => void;
  onDuplicateEntry: (entry: ChronologicalLogEntry) => void;
  onQuickDescribe?: () => void;
  onQuickScan?: () => void;
  onCopyYesterday?: () => void;
  copyYesterdayLabel?: string;
}

const SWIPE_THRESHOLD = 76;

const TimelineRow: React.FC<{
  entry: ChronologicalLogEntry;
  onSelect: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
}> = ({ entry, onSelect, onDelete, onDuplicate }) => {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const bgRef = useRef<HTMLDivElement | null>(null);
  const dupRef = useRef<HTMLSpanElement | null>(null);
  const delRef = useRef<HTMLSpanElement | null>(null);
  const dxRef = useRef(0);
  const startRef = useRef<{ x: number; y: number; locked: 'none' | 'h' | 'v' } | null>(null);
  const didSwipeRef = useRef(false);

  const applySwipeVisual = (dx: number, dragging: boolean) => {
    const row = rowRef.current;
    const bg = bgRef.current;
    const dup = dupRef.current;
    const del = delRef.current;
    const pastThreshold = Math.abs(dx) >= SWIPE_THRESHOLD;

    if (row) {
      row.classList.toggle('dragging', dragging);
      row.style.transform = dx ? `translateX(${dx}px)` : '';
    }
    if (bg) {
      bg.classList.toggle('threshold', pastThreshold);
      bg.style.background =
        dx > 10
          ? pastThreshold
            ? 'rgba(94, 158, 255, 0.3)'
            : 'rgba(94, 158, 255, 0.14)'
          : dx < -10
            ? pastThreshold
              ? 'rgba(229, 83, 83, 0.34)'
              : 'rgba(229, 83, 83, 0.16)'
            : 'transparent';
    }
    if (dup) dup.style.opacity = dx > 15 ? (pastThreshold ? '1' : '0.72') : '0';
    if (del) del.style.opacity = dx < -15 ? (pastThreshold ? '1' : '0.72') : '0';
  };

  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    // Preserve iOS Safari edge-swipe back navigation
    if (t.clientX < 24) {
      startRef.current = null;
      return;
    }
    didSwipeRef.current = false;
    dxRef.current = 0;
    startRef.current = { x: t.clientX, y: t.clientY, locked: 'none' };
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const s = startRef.current;
    if (!s) return;
    const t = e.touches[0];
    const diffX = t.clientX - s.x;
    const diffY = t.clientY - s.y;
    if (s.locked === 'none') {
      if (Math.abs(diffY) > 10 && Math.abs(diffY) > Math.abs(diffX)) {
        s.locked = 'v';
        return;
      }
      if (Math.abs(diffX) > 12) {
        s.locked = 'h';
      }
    }
    if (s.locked === 'h') {
      didSwipeRef.current = true;
      const clamped = Math.max(-120, Math.min(120, diffX));
      dxRef.current = clamped;
      applySwipeVisual(clamped, true);
    }
  };

  const onTouchEnd = () => {
    const curDx = dxRef.current;
    startRef.current = null;
    dxRef.current = 0;
    applySwipeVisual(0, false);
    if (curDx <= -SWIPE_THRESHOLD) {
      navigator.vibrate?.(15);
      onDelete();
    } else if (curDx >= SWIPE_THRESHOLD) {
      navigator.vibrate?.(10);
      onDuplicate();
    }
    if (didSwipeRef.current) {
      setTimeout(() => {
        didSwipeRef.current = false;
      }, 120);
    }
  };

  const onTouchCancel = () => {
    startRef.current = null;
    dxRef.current = 0;
    applySwipeVisual(0, false);
    didSwipeRef.current = false;
  };

  const isQuickWater =
    entry.product_id === 'sys_water' ||
    entry.product_id === 'quick_water' ||
    (entry.totals.kcal === 0 &&
      entry.totals.protein_g === 0 &&
      entry.totals.carbs_g === 0 &&
      entry.totals.fat_g === 0 &&
      (entry.totals.micros.water_g ?? 0) > 0);
  const isQuickCaffeine =
    entry.product_id === 'sys_caffeine' ||
    entry.product_id === 'quick_caffeine' ||
    entry.product_id.includes('caffeine') ||
    (entry.totals.kcal <= 5 && (entry.totals.micros.caffeine_mg ?? 0) >= 20);

  const cookingBadge = entry.cooking && entry.cooking.method !== 'none'
    ? [
        METHOD_LABELS_PL[entry.cooking.method],
        entry.cooking.fatType !== 'none' ? FAT_LABELS_PL[entry.cooking.fatType] : null,
        entry.cooking.doneness ? DONENESS_LABELS_PL[entry.cooking.doneness] : null,
        entry.cooking.breaded ? 'panierka' : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;

  return (
    <div className="swipe-row-wrap" data-testid="timeline-entry">
      <div
        ref={bgRef}
        className="swipe-bg"
        style={{ background: 'transparent' }}
      >
        <span ref={dupRef} className="swipe-bg-dup" style={{ opacity: 0 }}>Duplikuj</span>
        <span ref={delRef} className="swipe-bg-del" style={{ opacity: 0 }}>Usuń</span>
      </div>

      <div
        ref={rowRef}
        role="button"
        tabIndex={0}
        className="timeline-card"
        onClick={() => {
          if (didSwipeRef.current) return;
          onSelect();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect();
          }
        }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchCancel}
      >
        <div className="timeline-time" data-testid="entry-time">{entry.time}</div>
        <div className="timeline-info">
          <div className="timeline-name">{entry.name}</div>
          {entry.note && (
            <div style={{ fontSize: 12, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {entry.note}
            </div>
          )}
          <div className="timeline-meta">
            {isQuickWater ? (
              <span>Nawodnienie</span>
            ) : isQuickCaffeine ? (
              <span>Kofeina · {Math.round(entry.eaten_weight_g)} ml</span>
            ) : (
              <span>
                {Math.round(entry.eaten_weight_g)}g
                {entry.cooking && entry.cooking.method !== 'none'
                  ? ` (${entry.cooking.weightMode === 'cooked' ? 'po obróbce' : `surowe ${Math.round(entry.cooking.rawWeightG)}g`})`
                  : ''}
              </span>
            )}
            {entry.store && <span className="badge store">{entry.store}</span>}
            {cookingBadge && <span className="badge cooking">{cookingBadge}</span>}
          </div>
        </div>
        <div className="timeline-kcal">
          {isQuickWater ? (
            <div className="timeline-kcal-num" style={{ color: 'var(--water)' }}>
              +{Math.round(entry.totals.micros.water_g ?? entry.eaten_weight_g)} ml
            </div>
          ) : isQuickCaffeine ? (
            <div className="timeline-kcal-num" style={{ color: 'var(--caffeine)' }}>
              {Math.round(entry.totals.micros.caffeine_mg ?? 0)} mg
            </div>
          ) : (
            <>
              <div className="timeline-kcal-num">{Math.round(entry.totals.kcal)} kcal</div>
              <div className="timeline-macros-tiny">
                <span style={{ color: 'var(--protein)' }}>B{Math.round(entry.totals.protein_g)}</span>
                <span style={{ color: 'var(--carbs)' }}>W{Math.round(entry.totals.carbs_g)}</span>
                <span style={{ color: 'var(--fat)' }}>T{Math.round(entry.totals.fat_g)}</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export const TimelineList: React.FC<TimelineListProps> = ({
  entries,
  onSelectEntry,
  onDeleteEntry,
  onDuplicateEntry,
  onQuickDescribe,
  onQuickScan,
  onCopyYesterday,
  copyYesterdayLabel = 'Kopiuj wczoraj',
}) => {
  if (!entries.length) {
    return (
      <div className="timeline-empty" data-testid="timeline-empty">
        <h2>Czysta oś czasu</h2>
        <p>
          Wpisz produkt albo opisz posiłek na dole — np. <em>„kanapka z szynką i masłem”</em> lub <em>„stek rostbef 250g na maśle”</em>.
        </p>
        {(onQuickDescribe || onQuickScan || onCopyYesterday) && (
          <div className="empty-actions">
            {onCopyYesterday && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={onCopyYesterday}
                data-testid="btn-copy-yesterday-empty"
              >
                {copyYesterdayLabel}
              </button>
            )}
            {onQuickDescribe && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={onQuickDescribe}>
                Opisz posiłek
              </button>
            )}
            {onQuickScan && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={onQuickScan}>
                Skanuj kod EAN
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="timeline" data-testid="timeline-list">
      {entries.map((e) => (
        <TimelineRow
          key={e.entry_id}
          entry={e}
          onSelect={() => onSelectEntry(e)}
          onDelete={() => onDeleteEntry(e)}
          onDuplicate={() => onDuplicateEntry(e)}
        />
      ))}
    </div>
  );
};
