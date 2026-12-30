import React, { useState } from 'react';
import type { ChronologicalLogEntry } from '../../contracts/types';
import { nowDateAndTime } from '../../storage/diaryRepo';
import { CloseIcon } from '../Icons';
import { parseFlexNum } from './utils';

export const EntryEditSheet: React.FC<{
  entry: ChronologicalLogEntry;
  today?: string;
  onClose: () => void;
  onUpdate: (
    entryId: string,
    patch: {
      date: string;
      time: string;
      weightG: number;
      kcal: number;
      protein_g: number;
      carbs_g: number;
      fat_g: number;
      scaleFactor: number;
      weightChanged: boolean;
      note?: string;
    },
  ) => Promise<void> | void;
  onDuplicate: (entry: ChronologicalLogEntry) => void;
  onDelete: (entry: ChronologicalLogEntry) => void;
}> = ({ entry, today, onClose, onUpdate, onDuplicate, onDelete }) => {
  const maxDate = today ?? nowDateAndTime().date;
  const [date, setDate] = useState(entry.date);
  const [time, setTime] = useState(entry.time);
  const [weightStr, setWeightStr] = useState(String(Math.round(entry.eaten_weight_g * 10) / 10));
  const [kcalStr, setKcalStr] = useState(String(Math.round(entry.totals.kcal)));
  const [pStr, setPStr] = useState(String(Math.round(entry.totals.protein_g * 10) / 10));
  const [cStr, setCStr] = useState(String(Math.round(entry.totals.carbs_g * 10) / 10));
  const [fStr, setFStr] = useState(String(Math.round(entry.totals.fat_g * 10) / 10));
  const [note, setNote] = useState(entry.note ?? '');
  const [saving, setSaving] = useState(false);
  const weightDirtyRef = React.useRef(false);
  const macrosDirtyRef = React.useRef(false);

  const parseDec = (s: string, fallback: number) => {
    const v = parseFlexNum(s);
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  };

  const handleWeightChange = (val: string) => {
    weightDirtyRef.current = true;
    setWeightStr(val);
    const newW = parseFlexNum(val);
    if (Number.isFinite(newW) && newW > 0 && entry.eaten_weight_g > 0) {
      const f = newW / entry.eaten_weight_g;
      setKcalStr(String(Math.round(entry.totals.kcal * f)));
      setPStr(String(Math.round(entry.totals.protein_g * f * 10) / 10));
      setCStr(String(Math.round(entry.totals.carbs_g * f * 10) / 10));
      setFStr(String(Math.round(entry.totals.fat_g * f * 10) / 10));
    }
  };

  const nudgeWeight = (delta: number) => {
    const cur = parseFlexNum(weightStr);
    const base = Number.isFinite(cur) && cur > 0 ? cur : entry.eaten_weight_g;
    const next = Math.max(0.1, Math.round((base + delta) * 10) / 10);
    handleWeightChange(String(next));
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const weightChanged = weightDirtyRef.current;
      const macrosChanged = weightChanged || macrosDirtyRef.current;
      const newW = weightChanged ? Math.max(0.1, parseDec(weightStr, entry.eaten_weight_g)) : entry.eaten_weight_g;
      const scaleFactor = weightChanged && entry.eaten_weight_g > 0 ? newW / entry.eaten_weight_g : 1;
      await onUpdate(entry.entry_id, {
        date: date || entry.date,
        time: time || entry.time,
        weightG: newW,
        kcal: macrosChanged ? parseDec(kcalStr, entry.totals.kcal) : entry.totals.kcal,
        protein_g: macrosChanged ? parseDec(pStr, entry.totals.protein_g) : entry.totals.protein_g,
        carbs_g: macrosChanged ? parseDec(cStr, entry.totals.carbs_g) : entry.totals.carbs_g,
        fat_g: macrosChanged ? parseDec(fStr, entry.totals.fat_g) : entry.totals.fat_g,
        scaleFactor,
        weightChanged,
        note: note.trim() || undefined,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="entry-edit-sheet">
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <h2 className="sheet-title">{entry.name}</h2>
          <button type="button" className="icon-btn icon-btn-sheet" aria-label="Zamknij" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="sheet-body">
          <div className="grid-2">
            <div className="field">
              <label>Data</label>
              <input className="input" type="date" value={date} max={maxDate} onChange={(e) => setDate(e.target.value)} data-testid="edit-entry-date" />
            </div>
            <div className="field">
              <label>Godzina</label>
              <input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} data-testid="edit-entry-time" />
            </div>
          </div>

          <div className="field">
            <label>Waga na talerzu (g)</label>
            <input className="input" inputMode="decimal" value={weightStr} onChange={(e) => handleWeightChange(e.target.value)} data-testid="edit-entry-weight" />
            <div className="stepper-row">
              {[-50, -10, 10, 50].map((d) => (
                <button key={d} type="button" className="stepper-btn" onClick={() => nudgeWeight(d)}>
                  {d > 0 ? `+${d}g` : `${d}g`}
                </button>
              ))}
            </div>
          </div>

          <div className="grid-2">
            <div className="field">
              <label>Kalorie (kcal)</label>
              <input className="input" inputMode="decimal" value={kcalStr} onChange={(e) => { macrosDirtyRef.current = true; setKcalStr(e.target.value); }} data-testid="edit-entry-kcal" />
            </div>
            <div className="field">
              <label>Białko (g)</label>
              <input className="input" inputMode="decimal" value={pStr} onChange={(e) => { macrosDirtyRef.current = true; setPStr(e.target.value); }} data-testid="edit-entry-protein" />
            </div>
            <div className="field">
              <label>Węglowodany (g)</label>
              <input className="input" inputMode="decimal" value={cStr} onChange={(e) => { macrosDirtyRef.current = true; setCStr(e.target.value); }} data-testid="edit-entry-carbs" />
            </div>
            <div className="field">
              <label>Tłuszcze (g)</label>
              <input className="input" inputMode="decimal" value={fStr} onChange={(e) => { macrosDirtyRef.current = true; setFStr(e.target.value); }} data-testid="edit-entry-fat" />
            </div>
          </div>

          <div className="field">
            <label>Opis dania / notatka</label>
            <input
              className="input"
              placeholder="Opisz swoje danie lub dodatki..."
              value={note}
              onChange={(e) => setNote(e.target.value)}
              data-testid="edit-entry-note"
            />
          </div>

          <div className="grid-2">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                onDuplicate(entry);
                onClose();
              }}
              data-testid="btn-duplicate-entry"
            >
              Duplikuj na teraz
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                onDelete(entry);
                onClose();
              }}
              data-testid="btn-delete-entry"
            >
              Usuń wpis
            </button>
          </div>
        </div>
        <div className="sheet-footer">
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void handleSave()} data-testid="btn-save-entry">
            {saving ? 'Zapisywanie...' : 'Zapisz zmiany'}
          </button>
        </div>
      </div>
    </div>
  );
};
