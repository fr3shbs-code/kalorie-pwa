/**
 * Pure Chronological Timeline — strictly NO meal categories (no Breakfast/Lunch/Dinner).
 * Supports touch swipe-left (delete with undo) and swipe-right (duplicate to now)
 * with vertical scroll lock so scrolling never accidentally triggers a swipe.
 */
import React, { useRef, useState } from 'react';
import type { ChronologicalLogEntry } from '../contracts/types';
import { DONENESS_LABELS_PL, FAT_LABELS_PL, METHOD_LABELS_PL } from '../engines/culinary/engine';

interface TimelineListProps {
  entries: ChronologicalLogEntry[];
  onSelectEntry: (entry: ChronologicalLogEntry) => void;
  onDeleteEntry: (entry: ChronologicalLogEntry) => void;
  onDuplicateEntry: (entry: ChronologicalLogEntry) => void;
}

const SWIPE_THRESHOLD = 76;

const TimelineRow: React.FC<{
  entry: ChronologicalLogEntry;
  onSelect: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
}> = ({ entry, onSelect, onDelete, onDuplicate }) => {
  const [dx, setDx] = useState(0);
  const startRef = useRef<{ x: number; y: number; locked: 'none' | 'h' | 'v' } | null>(null);

  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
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
      if (Math.abs(diffX) > 12) s.locked = 'h';
    }
    if (s.locked === 'h') {
      setDx(Math.max(-120, Math.min(120, diffX)));
    }
  };

  const onTouchEnd = () => {
    const curDx = dx;
    startRef.current = null;
    setDx(0);
    if (curDx <= -SWIPE_THRESHOLD) {
      navigator.vibrate?.(15);
      onDelete();
    } else if (curDx >= SWIPE_THRESHOLD) {
      navigator.vibrate?.(10);
      onDuplicate();
    }
  };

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
        className="swipe-bg"
        style={{
          background: dx > 10 ? 'rgba(56, 189, 248, 0.22)' : dx < -10 ? 'rgba(239, 68, 68, 0.24)' : 'transparent',
        }}
      >
        <span className="swipe-bg-dup" style={{ opacity: dx > 15 ? 1 : 0 }}>Duplikuj na teraz</span>
        <span className="swipe-bg-del" style={{ opacity: dx < -15 ? 1 : 0 }}>Usuń</span>
      </div>

      <div
        role="button"
        tabIndex={0}
        className="timeline-card"
        style={{ transform: dx ? `translateX(${dx}px)` : undefined }}
        onClick={onSelect}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect();
          }
        }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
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
            <span>
              {Math.round(entry.eaten_weight_g)}g
              {entry.cooking && entry.cooking.method !== 'none'
                ? ` (${entry.cooking.weightMode === 'cooked' ? 'po obróbce' : `surowe ${Math.round(entry.cooking.rawWeightG)}g`})`
                : ''}
            </span>
            {entry.store && <span className="badge store">{entry.store}</span>}
            {cookingBadge && <span className="badge cooking">{cookingBadge}</span>}
          </div>
        </div>
        <div className="timeline-kcal">
          <div className="timeline-kcal-num">{Math.round(entry.totals.kcal)} kcal</div>
          <div className="timeline-macros-tiny">
            <span style={{ color: 'var(--protein)' }}>B{Math.round(entry.totals.protein_g)}</span>
            <span style={{ color: 'var(--carbs)' }}>W{Math.round(entry.totals.carbs_g)}</span>
            <span style={{ color: 'var(--fat)' }}>T{Math.round(entry.totals.fat_g)}</span>
          </div>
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
}) => {
  if (!entries.length) {
    return (
      <div className="timeline-empty" data-testid="timeline-empty">
        <h2>Czysta oś czasu</h2>
        <p>
          Wpisz produkt na dole (np. <em>„stek rostbef 250g usmażony na maśle”</em>) lub zeskanuj kod kreskowy.
        </p>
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
