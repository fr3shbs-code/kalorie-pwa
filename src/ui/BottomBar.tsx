import React from 'react';
import { BarcodeIcon, CloseIcon, PlusIcon } from './Icons';

export const BottomBar: React.FC<{
  query: string;
  showOverlay: boolean;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onQueryChange: (val: string) => void;
  onSearchFocus: () => void;
  onClearSearch: () => void;
  onSubmitSearch: () => void;
  onOpenBarcode: () => void;
  onOpenAddMenu: () => void;
}> = ({
  query,
  showOverlay,
  searchInputRef,
  onQueryChange,
  onSearchFocus,
  onClearSearch,
  onSubmitSearch,
  onOpenBarcode,
  onOpenAddMenu,
}) => (
  <nav className="bottom-bar" aria-label="Szybkie dodawanie" data-testid="bottom-bar">
    <form
      className="search-input-wrap"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmitSearch();
      }}
    >
      <input
        ref={searchInputRef}
        className="search-input"
        type="search"
        enterKeyHint="search"
        placeholder="Szukaj lub wpisz posiłek..."
        value={query}
        onFocus={onSearchFocus}
        onChange={(e) => onQueryChange(e.target.value)}
        data-testid="search-input"
      />
      {showOverlay && (
        <button
          type="button"
          className="search-clear-btn"
          aria-label="Wyczyść wyszukiwanie"
          onClick={onClearSearch}
        >
          <CloseIcon size={16} />
        </button>
      )}
    </form>

    <button
      type="button"
      className="thumb-btn"
      aria-label="Skanuj kod kreskowy EAN"
      onClick={onOpenBarcode}
      data-testid="btn-barcode"
    >
      <BarcodeIcon />
    </button>

    <button
      type="button"
      className="thumb-btn primary"
      aria-label="Dodaj produkt lub posiłek"
      onClick={onOpenAddMenu}
      data-testid="btn-add-menu"
    >
      <PlusIcon />
    </button>
  </nav>
);

export const QuickAddMenuSheet: React.FC<{
  compositeMealsCount: number;
  onClose: () => void;
  onDescribeMeal: () => void;
  onCustomProduct: () => void;
  onCompositeMeals: () => void;
  onCopyYesterday?: () => void;
  copyYesterdayLabel?: string;
  onQuickWater: (ml: number) => void;
  onQuickCaffeine: (mg: number, label: string) => void;
}> = ({
  compositeMealsCount,
  onClose,
  onDescribeMeal,
  onCustomProduct,
  onCompositeMeals,
  onCopyYesterday,
  copyYesterdayLabel = 'Kopiuj wczoraj',
  onQuickWater,
  onQuickCaffeine,
}) => (
  <div className="sheet-backdrop" onClick={onClose}>
    <div className="sheet" onClick={(e) => e.stopPropagation()}>
      <div className="sheet-header">
        <h2 className="sheet-title">Szybkie akcje</h2>
        <button type="button" className="icon-btn icon-btn-sheet" aria-label="Zamknij" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <div className="sheet-body">
        <button
          type="button"
          className="btn btn-primary"
          onClick={onDescribeMeal}
          data-testid="menu-describe-meal"
        >
          Opisz posiłek (np. kanapka z szynką i masłem)
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onCustomProduct}
          data-testid="menu-custom-product"
        >
          + Własne danie / produkt (wpisz makro ręcznie)
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onCompositeMeals}
          data-testid="menu-composite-meal"
        >
          Posiłki złożone ({compositeMealsCount})
        </button>
        {onCopyYesterday && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onCopyYesterday}
            data-testid="menu-copy-yesterday"
          >
            {copyYesterdayLabel}
          </button>
        )}
        <div className="grid-2">
          <button type="button" className="btn btn-secondary" onClick={() => onQuickWater(250)}>
            +250 ml wody
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => onQuickCaffeine(80, 'Espresso')}>
            +Espresso (80 mg)
          </button>
        </div>
      </div>
    </div>
  </div>
);
