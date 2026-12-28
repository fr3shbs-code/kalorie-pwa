#!/usr/bin/env python3
"""Stream-extract, clean, validate, and deduplicate OpenFoodFacts Poland retail products
in < 100 MB RAM using Python 3.12 stdlib ONLY (with curl | gzip -dc + C csv.reader).
"""

from __future__ import annotations

import argparse
import csv
import gzip
import io
import json
import re
import resource
import shutil
import subprocess
import sys
import time
import urllib.request
from collections import Counter
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from etl.common import (
    CANONICAL_CHAIN_ORDER,
    CANONICAL_CHAINS,
    MICRO_PRECISION,
    NON_SODIUM_MICRO_KEYS,
    OFF_MICRO_CEILINGS,
    clean_num,
    fold_polish,
    is_valid_pl_ean590,
    normalize_ean,
    normalize_off_token,
    parse_float,
    validate_and_repair_macros,
)

OFF_CSV_GZ_URL = "https://static.openfoodfacts.org/data/en.openfoodfacts.org.products.csv.gz"
USER_AGENT = "CalorieTrackerPL-ETL/1.0 (+https://github.com/personal-calorie-tracker; non-commercial)"

# OFF CSV.gz column -> (canonical micro key, multiplier from g/100g)
OFF_MICRO_COLUMNS: list[tuple[str, str, float, str | None]] = [
    ("vitamin_a_ug", "vitamin-a_100g", 1e6, None),
    ("vitamin_c_mg", "vitamin-c_100g", 1e3, None),
    ("vitamin_d_ug", "vitamin-d_100g", 1e6, None),
    ("vitamin_e_mg", "vitamin-e_100g", 1e3, None),
    ("vitamin_k_ug", "vitamin-k_100g", 1e6, None),
    ("vitamin_b1_mg", "vitamin-b1_100g", 1e3, None),
    ("vitamin_b2_mg", "vitamin-b2_100g", 1e3, None),
    ("vitamin_b3_mg", "vitamin-pp_100g", 1e3, None),
    ("vitamin_b5_mg", "pantothenic-acid_100g", 1e3, None),
    ("vitamin_b6_mg", "vitamin-b6_100g", 1e3, None),
    ("vitamin_b7_ug", "biotin_100g", 1e6, None),
    ("vitamin_b9_ug", "vitamin-b9_100g", 1e6, "folates_100g"),
    ("vitamin_b12_ug", "vitamin-b12_100g", 1e6, None),
    ("calcium_mg", "calcium_100g", 1e3, None),
    ("iron_mg", "iron_100g", 1e3, None),
    ("magnesium_mg", "magnesium_100g", 1e3, None),
    ("potassium_mg", "potassium_100g", 1e3, None),
    ("zinc_mg", "zinc_100g", 1e3, None),
    ("phosphorus_mg", "phosphorus_100g", 1e3, None),
    ("selenium_ug", "selenium_100g", 1e6, None),
    ("copper_mg", "copper_100g", 1e3, None),
    ("water_g", "water_100g", 1.0, None),
    ("caffeine_mg", "caffeine_100g", 1e3, None),
]

# Columns needed when a row passes the fast Polish prefilter
NEEDED_COLUMNS: tuple[str, ...] = (
    "code",
    "product_name",
    "abbreviated_product_name",
    "generic_name",
    "ingredients_text",
    "quantity",
    "product_quantity",
    "serving_size",
    "serving_quantity",
    "packaging",
    "packaging_tags",
    "brands",
    "brands_tags",
    "brand_owner",
    "stores",
    "countries",
    "countries_en",
    "countries_tags",
    "categories_tags",
    "main_category",
    "completeness",
    "last_modified_t",
    "energy-kcal_100g",
    "energy-kj_100g",
    "energy_100g",
    "proteins_100g",
    "carbohydrates_100g",
    "carbohydrates-total_100g",
    "sugars_100g",
    "fiber_100g",
    "fat_100g",
    "saturated-fat_100g",
    "salt_100g",
    "sodium_100g",
    "alcohol_100g",
    "polyols_100g",
    "vitamin-a_100g",
    "vitamin-c_100g",
    "vitamin-d_100g",
    "vitamin-e_100g",
    "vitamin-k_100g",
    "vitamin-b1_100g",
    "vitamin-b2_100g",
    "vitamin-pp_100g",
    "pantothenic-acid_100g",
    "vitamin-b6_100g",
    "biotin_100g",
    "vitamin-b9_100g",
    "folates_100g",
    "vitamin-b12_100g",
    "calcium_100g",
    "iron_100g",
    "magnesium_100g",
    "potassium_100g",
    "zinc_100g",
    "phosphorus_100g",
    "selenium_100g",
    "copper_100g",
    "water_100g",
    "caffeine_100g",
)

_SPLIT_TOKENS_RE = re.compile(r"[,;|]+")
_WORD_RE = re.compile(r"[a-z]{3,}")

# Portion & weight regexes
_NUM = r"(\d+(?:[.,]\d+)?)"
_UNIT = r"(kg|dag|dkg|gr|g|ml|cl|dl|l|fl\.?\s*oz|onz|oz|lb)\b"
MULTIPACK_RE = re.compile(rf"\b(\d{{1,3}})\s*[x×*]\s*{_NUM}\s*{_UNIT}", re.IGNORECASE)
SINGLE_QTY_RE = re.compile(rf"\b{_NUM}\s*{_UNIT}(?:\s*e\b)?", re.IGNORECASE)
PAREN_QTY_RE = re.compile(rf"\(\s*{_NUM}\s*{_UNIT}\s*\)", re.IGNORECASE)

LIQUID_CAT_TOKENS: frozenset[str] = frozenset(
    {
        "en:beverages",
        "en:waters",
        "en:juices",
        "en:milks",
        "en:sodas",
        "en:beers",
        "en:wines",
        "en:drinks",
        "en:oils",
        "en:plant-milks",
        "en:kefir",
        "pl:napoje",
        "pl:wody",
        "pl:soki",
        "pl:mleko",
    }
)


class ChainMatcher:
    """Ultra-fast O(1) 4-tier Polish chain & private-label matcher compiled from polish_chains.json."""

    def __init__(self, config: dict[str, Any]) -> None:
        self.tier_a_stores: dict[str, str] = {}
        self.tier_b_stores: dict[str, str] = {}
        self.tier_c_brands: dict[str, str] = {}
        self.tier_d_brands: dict[str, str] = {}
        # Fast O(1) prefix-word map: first_word -> list[(prefix_with_space, chain, is_tier_a)]
        self.store_prefixes_by_first_word: dict[str, list[tuple[str, str, bool]]] = {}

        pl_only_chains = {"Biedronka", "Żabka"}
        chains_cfg = config["chains"]
        self.excluded_foreign_brands: dict[str, set[str]] = {}

        for chain in CANONICAL_CHAINS:
            c = chains_cfg[chain]
            for alias in c.get("poland_only_store_aliases") or []:
                norm = normalize_off_token(alias)
                if norm:
                    self.tier_a_stores[norm] = chain
            for alias in c.get("pan_eu_store_aliases") or []:
                norm = normalize_off_token(alias)
                if norm:
                    self.tier_b_stores[norm] = chain
            for alias in c.get("poland_only_private_label_brands") or []:
                norm = normalize_off_token(alias)
                if norm:
                    self.tier_c_brands[norm] = chain
                    # Also index hyphen-slug form for O(1) raw brands_tags lookup
                    if " " in norm:
                        self.tier_c_brands[norm.replace(" ", "-")] = chain
            for alias in c.get("pan_eu_private_label_brands") or []:
                norm = normalize_off_token(alias)
                if norm:
                    self.tier_d_brands[norm] = chain
                    if " " in norm:
                        self.tier_d_brands[norm.replace(" ", "-")] = chain
            for pref in c.get("store_prefix_tokens") or []:
                norm = normalize_off_token(pref)
                if norm:
                    is_tier_a = (
                        (chain in pl_only_chains)
                        or ("polska" in norm)
                        or (norm in {"market dino", "dino market"})
                    )
                    fw = norm.split(" ", 1)[0]
                    self.store_prefixes_by_first_word.setdefault(fw, []).append(
                        (norm + " ", chain, is_tier_a)
                    )
            excl = {
                normalize_off_token(b)
                for b in (c.get("excluded_foreign_brands") or [])
                if normalize_off_token(b)
            }
            if excl:
                self.excluded_foreign_brands[chain] = excl

        for fw in self.store_prefixes_by_first_word:
            self.store_prefixes_by_first_word[fw].sort(key=lambda t: -len(t[0]))

        # Compiled word-boundary compound brand matchers (run only on multi-word brand segments)
        self._compound_tier_c_phrases: dict[str, str] = {
            "biedronka": "Biedronka",
            "jeronimo martins polska": "Biedronka",
            "kraina wedlin": "Biedronka",
            "kraina mies": "Biedronka",
            "mleczna dolina": "Biedronka",
            "go active": "Biedronka",
            "go vege": "Biedronka",
            "govege": "Biedronka",
            "vitanella": "Biedronka",
            "fruvita": "Biedronka",
            "lidl polska": "Lidl",
            "kuchnia lidla": "Lidl",
            "ryneczek lidla": "Lidl",
            "piekarnia w sercu lidla": "Lidl",
            "zabka": "Żabka",
            "szamamm": "Żabka",
            "tomcio paluch": "Żabka",
            "dobra karma": "Żabka",
            "kaufland polska": "Kaufland",
            "k stad": "Kaufland",
            "kaufland stad": "Kaufland",
            "intermarche polska": "Intermarché",
            "auchan polska": "Auchan",
            "pewni dobrego": "Auchan",
            "dino polska": "Dino",
            "market dino": "Dino",
            "dino market": "Dino",
            "agro rydzyna": "Dino",
            "carrefour polska": "Carrefour",
        }
        self._compound_tier_d_phrases: dict[str, str] = {
            "lidl": "Lidl",
            "pilos": "Lidl",
            "pikok": "Lidl",
            "milbona": "Lidl",
            "chef select": "Lidl",
            "solevita": "Lidl",
            "crownfield": "Lidl",
            "freshona": "Lidl",
            "snack day": "Lidl",
            "kaufland": "Kaufland",
            "k classic": "Kaufland",
            "k favourites": "Kaufland",
            "k favorites": "Kaufland",
            "k bio": "Kaufland",
            "k to go": "Kaufland",
            "k take it veggie": "Kaufland",
            "intermarche": "Intermarché",
            "auchan": "Auchan",
            "dino": "Dino",
            "carrefour": "Carrefour",
        }
        c_keys = sorted(self._compound_tier_c_phrases.keys(), key=len, reverse=True)
        d_keys = sorted(self._compound_tier_d_phrases.keys(), key=len, reverse=True)
        self._compound_tier_c_re = re.compile(
            r"\b(?:" + "|".join(re.escape(k) for k in c_keys) + r")\b"
        )
        self._compound_tier_d_re = re.compile(
            r"\b(?:" + "|".join(re.escape(k) for k in d_keys) + r")\b"
        )

        # Precompile foreign brand exclusion detector
        self._excl_phrase_to_chain: dict[str, str] = {}
        for ch, phrases in self.excluded_foreign_brands.items():
            for ph in phrases:
                self._excl_phrase_to_chain[ph] = ch
        if self._excl_phrase_to_chain:
            ekeys = sorted(self._excl_phrase_to_chain.keys(), key=len, reverse=True)
            self._excl_re: re.Pattern[str] | None = re.compile(
                r"\b(?:" + "|".join(re.escape(k) for k in ekeys) + r")\b"
            )
        else:
            self._excl_re = None

        markers = config.get("polish_language_markers") or {}
        self.pl_diacritics: set[str] = set(markers.get("unique_diacritics") or "łŁńŃśŚźŹżŻ")
        self.pl_stopwords: frozenset[str] = frozenset(
            fold_polish(w) for w in (markers.get("food_stopwords") or []) if w
        )

    @staticmethod
    def _split_segments(raw: str) -> list[str]:
        if "," not in raw and ";" not in raw and "|" not in raw:
            return [raw]
        return _SPLIT_TOKENS_RE.split(raw)

    def _scan_compound_brand(self, tok: str, tier_c: set[str], tier_d: set[str]) -> None:
        """Scan multi-word brand tokens for explicit Polish chain or private-label phrases."""
        for m in self._compound_tier_c_re.finditer(tok):
            tier_c.add(self._compound_tier_c_phrases[m.group(0)])
        for m in self._compound_tier_d_re.finditer(tok):
            ch = self._compound_tier_d_phrases[m.group(0)]
            if ch not in tier_c:
                tier_d.add(ch)

    def match_row(
        self,
        stores_raw: str,
        brands_raw: str,
        brands_tags_raw: str,
        brand_owner_raw: str,
    ) -> tuple[set[str], set[str], set[str], set[str]]:
        tier_a: set[str] = set()
        tier_b: set[str] = set()
        tier_c: set[str] = set()
        tier_d: set[str] = set()
        excluded_chains: set[str] = set()
        excl_re = self._excl_re

        def check_excl(tok: str) -> None:
            if excl_re is not None and tok:
                for m in excl_re.finditer(tok):
                    excluded_chains.add(self._excl_phrase_to_chain[m.group(0)])

        if stores_raw:
            t_a = self.tier_a_stores
            t_b = self.tier_b_stores
            pref_map = self.store_prefixes_by_first_word
            for seg in self._split_segments(stores_raw):
                tok = normalize_off_token(seg)
                if not tok:
                    continue
                check_excl(tok)
                ch = t_a.get(tok)
                if ch is not None:
                    tier_a.add(ch)
                    continue
                ch = t_b.get(tok)
                if ch is not None:
                    tier_b.add(ch)
                    continue
                sp = tok.find(" ")
                if sp != -1:
                    cands = pref_map.get(tok[:sp])
                    if cands:
                        for pref_sp, pch, is_a in cands:
                            if tok.startswith(pref_sp):
                                if is_a:
                                    tier_a.add(pch)
                                else:
                                    tier_b.add(pch)
                                break

        t_c = self.tier_c_brands
        t_d = self.tier_d_brands
        if brands_tags_raw:
            # Ultra-fast path: OFF brands_tags is usually lowercase ASCII hyphenated
            for seg in self._split_segments(brands_tags_raw):
                if seg.isascii() and ":" not in seg:
                    ch = t_c.get(seg)
                    if ch is not None:
                        tier_c.add(ch)
                        continue
                    ch = t_d.get(seg)
                    if ch is not None:
                        tier_d.add(ch)
                        continue
                    if seg.islower() and seg.replace("-", "").isalnum():
                        if "-" in seg:
                            if seg in ("pingo-doce", "hiperdino", "superdino", "marque-repere"):
                                check_excl(seg.replace("-", " "))
                            elif not brands_raw:
                                self._scan_compound_brand(seg.replace("-", " "), tier_c, tier_d)
                        continue
                tok = normalize_off_token(seg)
                if not tok:
                    continue
                check_excl(tok)
                ch = t_c.get(tok)
                if ch is not None:
                    tier_c.add(ch)
                    continue
                ch = t_d.get(tok)
                if ch is not None:
                    tier_d.add(ch)
                    continue
                if " " in tok and not brands_raw:
                    self._scan_compound_brand(tok, tier_c, tier_d)

        if brands_raw:
            for seg in self._split_segments(brands_raw):
                tok = normalize_off_token(seg)
                if not tok:
                    continue
                check_excl(tok)
                ch = t_c.get(tok)
                if ch is not None:
                    tier_c.add(ch)
                    continue
                ch = t_d.get(tok)
                if ch is not None:
                    tier_d.add(ch)
                    continue
                if " " in tok:
                    self._scan_compound_brand(tok, tier_c, tier_d)

        if brand_owner_raw:
            for seg in self._split_segments(brand_owner_raw):
                tok = normalize_off_token(seg)
                if not tok:
                    continue
                check_excl(tok)
                ch = t_c.get(tok)
                if ch is not None:
                    tier_c.add(ch)
                    continue
                if " " in tok:
                    for m in self._compound_tier_c_re.finditer(tok):
                        tier_c.add(self._compound_tier_c_phrases[m.group(0)])

        if excluded_chains:
            tier_a -= excluded_chains
            tier_b -= excluded_chains
            tier_c -= excluded_chains
            tier_d -= excluded_chains

        return tier_a, tier_b, tier_c, tier_d

    def has_polish_language_markers(self, name: str, ingredients: str) -> bool:
        combined = f"{name} {ingredients}"
        if any(ch in self.pl_diacritics for ch in combined):
            return True
        words = set(_WORD_RE.findall(fold_polish(combined)))
        return len(words & self.pl_stopwords) >= 2


def to_grams(val_str: str, unit_str: str) -> tuple[float, str]:
    val = float(val_str.replace(",", "."))
    u = re.sub(r"\s+", "", unit_str.lower().replace(".", ""))
    if u in ("g", "gr"):
        return val, "g"
    if u == "kg":
        return val * 1000.0, "g"
    if u in ("dag", "dkg"):
        return val * 10.0, "g"
    if u in ("oz", "onz"):
        return val * 28.3495, "g"
    if u == "lb":
        return val * 453.592, "g"
    if u == "ml":
        return val, "ml"
    if u == "cl":
        return val * 10.0, "ml"
    if u == "dl":
        return val * 100.0, "ml"
    if u == "l":
        return val * 1000.0, "ml"
    if u == "floz":
        return val * 29.5735, "ml"
    return val, "g"


def parse_portions_and_weight(
    row: dict[str, str],
    categories_tags: set[str],
) -> tuple[float | None, str, list[dict[str, Any]]]:
    qty_str = (row.get("quantity") or "").strip()
    prod_qty_num = parse_float(row.get("product_quantity"))
    serving_str = (row.get("serving_size") or "").strip()
    serving_qty_num = parse_float(row.get("serving_quantity"))
    packaging = ((row.get("packaging") or "") + " " + (row.get("packaging_tags") or "")).lower()

    is_liquid_cat = bool(categories_tags & LIQUID_CAT_TOKENS)
    default_unit = "ml" if is_liquid_cat else "g"
    package_weight_g: float | None = None
    portions: list[dict[str, Any]] = []

    mp = MULTIPACK_RE.search(qty_str) if qty_str else None
    if mp:
        count = int(mp.group(1))
        if 2 <= count <= 100:
            item_g, unit_kind = to_grams(mp.group(2), mp.group(3))
            if unit_kind == "ml":
                default_unit = "ml"
            item_g_r = round(item_g, 1)
            pack_g_r = round(count * item_g_r, 1)
            if 1.0 <= item_g_r <= 5000.0:
                if unit_kind == "ml" and item_g_r in (250.0, 330.0, 500.0) and ("can" in packaging or "puszka" in packaging):
                    ulabel = "1 puszka"
                elif unit_kind == "ml" and ("bottle" in packaging or "butelka" in packaging):
                    ulabel = "1 butelka"
                else:
                    ulabel = "1 sztuka"
                portions.append({"label": ulabel, "grams": clean_num(item_g_r, 1), "unit": unit_kind})
            if 1.0 <= pack_g_r <= 25000.0:
                package_weight_g = clean_num(pack_g_r, 1)
                ig_txt = str(clean_num(item_g_r, 1))
                portions.append(
                    {
                        "label": f"1 opakowanie ({count} × {ig_txt}{unit_kind})",
                        "grams": package_weight_g,
                        "unit": unit_kind,
                    }
                )
    else:
        sq = SINGLE_QTY_RE.search(qty_str) if qty_str else None
        if sq:
            g, unit_kind = to_grams(sq.group(1), sq.group(2))
            if unit_kind == "ml":
                default_unit = "ml"
            if 1.0 <= g <= 25000.0:
                package_weight_g = clean_num(g, 1)
        elif prod_qty_num is not None and 1.0 <= prod_qty_num <= 25000.0:
            package_weight_g = clean_num(prod_qty_num, 1)

        if package_weight_g is not None:
            if default_unit == "ml" and package_weight_g in (250, 330, 500) and ("can" in packaging or "puszka" in packaging):
                clabel = "1 puszka"
            elif default_unit == "ml" and ("bottle" in packaging or "butelka" in packaging):
                clabel = "1 butelka"
            else:
                clabel = "1 opakowanie"
            portions.append({"label": clabel, "grams": package_weight_g, "unit": default_unit})

    serving_g: float | None = None
    serving_unit = default_unit
    if serving_str:
        pm = PAREN_QTY_RE.search(serving_str)
        if pm:
            sg, su = to_grams(pm.group(1), pm.group(2))
            serving_g, serving_unit = sg, su
        else:
            sm = SINGLE_QTY_RE.search(serving_str)
            if sm:
                sg, su = to_grams(sm.group(1), sm.group(2))
                serving_g, serving_unit = sg, su
    if serving_g is None and serving_qty_num is not None:
        serving_g = serving_qty_num

    if serving_g is not None and 1.0 <= serving_g <= 2000.0:
        if package_weight_g is None or mp is not None or serving_g <= float(package_weight_g) * 1.05:
            lead = fold_polish(serving_str.split("(")[0]) if serving_str else ""
            if re.search(r"\b(kromka|slice)\b", lead):
                slabel = "1 kromka"
            elif re.search(r"\b(plaster|plasterek)\b", lead):
                slabel = "1 plaster"
            elif re.search(r"\b(sztuka|szt|piece|bar|baton|batonik)\b", lead):
                slabel = "1 sztuka"
            elif re.search(r"\b(lyzka|tbsp)\b", lead):
                slabel = "1 łyżka"
            elif re.search(r"\b(lyzeczka|tsp)\b", lead):
                slabel = "1 łyżeczka"
            elif re.search(r"\b(szklanka|cup|glass)\b", lead):
                slabel = "1 szklanka"
            elif re.search(r"\b(kubek|kubeczek)\b", lead):
                slabel = "1 kubeczek"
            else:
                slabel = "1 porcja"
            portions.insert(0, {"label": slabel, "grams": clean_num(serving_g, 1), "unit": serving_unit})

    deduped: list[dict[str, Any]] = []
    for pt in portions:
        g = float(pt["grams"])
        if g <= 0 or g > 10000:
            continue
        if any(abs(g - float(ex["grams"])) <= max(1.0, 0.01 * g) for ex in deduped):
            continue
        deduped.append(pt)
        if len(deduped) >= 4:
            break

    marked = False
    for pt in deduped:
        if pt["label"] in ("1 sztuka", "1 porcja", "1 kromka", "1 plaster", "1 puszka", "1 butelka") and float(pt["grams"]) <= 600:
            pt["isDefault"] = True
            marked = True
            break
    if not marked:
        for pt in deduped:
            if pt["label"].startswith("1 opakowanie") and float(pt["grams"]) <= 400:
                pt["isDefault"] = True
                break

    return package_weight_g, default_unit, deduped


def extract_energy_kcal(row: dict[str, str]) -> tuple[float | None, float | None]:
    """Extract (kcal, kj_as_kcal) with strict `is not None` checks (no Python falsy-zero bug!)."""
    kcal = parse_float(row.get("energy-kcal_100g"))
    kj = parse_float(row.get("energy-kj_100g"))
    energy = parse_float(row.get("energy_100g"))

    kj_kcal: float | None = None
    if kj is not None and kj >= 0.0:
        kj_kcal = round(kj / 4.184, 2)
    elif energy is not None and energy >= 0.0:
        kj_kcal = round(energy / 4.184, 2)

    if kcal is not None and kcal >= 0.0:
        return kcal, kj_kcal
    if kj_kcal is not None:
        return kj_kcal, kj_kcal
    return None, None


def extract_off_micros_and_salt(
    row: dict[str, str],
    dropped_outlier_micros: Counter[str],
) -> tuple[dict[str, int | float], float | None, bool, list[str]]:
    """Convert OFF g/100g micros to mg/µg with surgical outlier clipping + salt↔sodium sync."""
    micros: dict[str, int | float] = {}
    flags: list[str] = []

    for canon_key, col_primary, mult, col_fallback in OFF_MICRO_COLUMNS:
        raw_g = parse_float(row.get(col_primary))
        if raw_g is None and col_fallback:
            raw_g = parse_float(row.get(col_fallback))
        if raw_g is None or raw_g < 0.0:
            continue
        val = raw_g * mult
        if val > OFF_MICRO_CEILINGS[canon_key]:
            dropped_outlier_micros[canon_key] += 1
            flags.append(f"dropped_outlier_micro:{canon_key}")
            continue
        micros[canon_key] = clean_num(val, MICRO_PRECISION[canon_key])

    raw_salt = parse_float(row.get("salt_100g"))
    if raw_salt is not None and (raw_salt < 0.0 or raw_salt > 100.0):
        raw_salt = None
        flags.append("dropped_invalid_salt")

    raw_na_g = parse_float(row.get("sodium_100g"))
    sodium_mg: float | None = None
    if raw_na_g is not None and raw_na_g >= 0.0:
        cand_na = raw_na_g * 1000.0
        if cand_na <= OFF_MICRO_CEILINGS["sodium_mg"]:
            sodium_mg = cand_na
        else:
            dropped_outlier_micros["sodium_mg"] += 1
            flags.append("dropped_outlier_micro:sodium_mg")

    salt_explicit = raw_salt is not None or sodium_mg is not None
    salt_g = raw_salt

    if salt_g is not None and salt_g > 0 and (sodium_mg is None or sodium_mg == 0):
        if sodium_mg == 0:
            flags.append("reconciled_zero_sodium_from_salt")
        sodium_mg = min(40000.0, salt_g * 400.0)
    elif (salt_g is None or salt_g == 0) and sodium_mg is not None and sodium_mg > 20.0:
        if salt_g == 0:
            flags.append("reconciled_zero_salt_from_sodium")
        salt_g = min(100.0, sodium_mg / 400.0)
    elif salt_g is None and sodium_mg is not None:
        salt_g = min(100.0, sodium_mg / 400.0)
    elif sodium_mg is None and salt_g is not None:
        sodium_mg = min(40000.0, salt_g * 400.0)
    elif salt_g is not None and sodium_mg is not None and salt_g > 0 and sodium_mg > 0:
        expected_na = salt_g * 400.0
        ratio = max(sodium_mg, expected_na) / max(min(sodium_mg, expected_na), 1e-6)
        if ratio > 2.5:
            if salt_g <= 15.0 and sodium_mg > 15000.0:
                sodium_mg = expected_na
            else:
                salt_g = min(100.0, sodium_mg / 400.0)
            flags.append("reconciled_salt_sodium")

    if sodium_mg is not None:
        micros["sodium_mg"] = clean_num(sodium_mg, MICRO_PRECISION["sodium_mg"])
    return micros, salt_g, salt_explicit, flags


def open_off_csv_stream(
    local_csv_gz: Path | None,
) -> tuple[Any, list[subprocess.Popen[bytes]], Any]:
    """Open fast multi-process streaming UTF-8 TSV reader (curl | gzip -dc)."""
    gzip_bin = shutil.which("gzip")

    if local_csv_gz is not None:
        if gzip_bin:
            p_gz = subprocess.Popen(
                [gzip_bin, "-dc", str(local_csv_gz)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                bufsize=1 << 20,
            )
            assert p_gz.stdout is not None
            return (
                io.TextIOWrapper(p_gz.stdout, encoding="utf-8", errors="replace", newline=""),
                [p_gz],
                None,
            )
        gz = gzip.open(local_csv_gz, "rt", encoding="utf-8", errors="replace", newline="")
        return gz, [], None

    curl_bin = shutil.which("curl")
    if curl_bin and gzip_bin:
        p_curl = subprocess.Popen(
            [
                curl_bin,
                "-fsSL",
                "--retry",
                "3",
                "--retry-delay",
                "3",
                "--retry-all-errors",
                "--connect-timeout",
                "20",
                "-A",
                USER_AGENT,
                OFF_CSV_GZ_URL,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        p_gz = subprocess.Popen(
            [gzip_bin, "-dc"],
            stdin=p_curl.stdout,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=1 << 20,
        )
        assert p_curl.stdout is not None and p_gz.stdout is not None
        p_curl.stdout.close()  # Allow curl to receive SIGPIPE if gzip exits
        text_stream = io.TextIOWrapper(
            p_gz.stdout, encoding="utf-8", errors="replace", newline=""
        )
        return text_stream, [p_curl, p_gz], None

    req = urllib.request.Request(OFF_CSV_GZ_URL, headers={"User-Agent": USER_AGENT})
    resp = urllib.request.urlopen(req, timeout=60)
    gz = gzip.GzipFile(fileobj=resp, mode="rb")
    text_stream = io.TextIOWrapper(gz, encoding="utf-8", errors="replace", newline="")
    return text_stream, [], resp


def _candidate_rank(rec: dict[str, Any], pl_diacritics: set[str]) -> tuple[int, int, int, int, int, float, int]:
    name = rec["name"]
    return (
        1 if any(ch in pl_diacritics for ch in name) else 0,
        1 if rec["store_tags"] else 0,
        int(rec["label_micro_count"]),
        1 if rec["package_weight_g"] is not None else 0,
        1 if rec["brand"] else 0,
        float(rec.get("completeness") or 0.0),
        int(rec.get("last_modified_t") or 0),
    )


def merge_duplicate_records(
    winner: dict[str, Any],
    loser: dict[str, Any],
) -> dict[str, Any]:
    """Losslessly merge store_tags, brand, portions, and label micros from loser into winner."""
    merged_tags = list(winner["store_tags"])
    existing = set(merged_tags)
    for t in loser["store_tags"]:
        if t not in existing:
            merged_tags.append(t)
            existing.add(t)
    if len(merged_tags) > 1:
        primary = merged_tags[0]
        rest = sorted(merged_tags[1:], key=lambda c: CANONICAL_CHAIN_ORDER[c])
        merged_tags = [primary] + rest
    winner["store_tags"] = merged_tags
    winner["store"] = merged_tags[0] if merged_tags else None

    if not winner.get("brand") and loser.get("brand"):
        winner["brand"] = loser["brand"]
    if winner.get("package_weight_g") is None and loser.get("package_weight_g") is not None:
        winner["package_weight_g"] = loser["package_weight_g"]
    if not winner.get("common_portions") and loser.get("common_portions"):
        winner["common_portions"] = loser["common_portions"]

    w_micros = winner["label_micronutrients"]
    for mk, mv in loser["label_micronutrients"].items():
        if mk not in w_micros:
            if mk == "sodium_mg":
                if not winner.get("salt_explicit") and loser.get("salt_explicit"):
                    w_micros["sodium_mg"] = mv
                    winner["per_100g"]["salt_g"] = clean_num(min(100.0, float(mv) / 400.0), 2)
                    winner["salt_explicit"] = True
            else:
                w_micros[mk] = mv
    winner["label_micro_count"] = sum(1 for k in NON_SODIUM_MICRO_KEYS if k in w_micros)
    return winner


def run_off_pl_etl(
    config_path: Path,
    output_path: Path,
    stats_path: Path,
    local_csv_gz: Path | None = None,
    max_rows: int | None = None,
) -> dict[str, Any]:
    t0 = time.monotonic()
    csv.field_size_limit(10 * 1024 * 1024)

    cfg = json.loads(config_path.read_text(encoding="utf-8"))
    matcher = ChainMatcher(cfg)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    candidates_path = output_path.parent / "off_pl_candidates.ndjson"

    scanned_rows = 0
    matched_pl_candidates = 0
    kept_candidates = 0
    inclusion_reasons: Counter[str] = Counter()
    dropped_reasons: Counter[str] = Counter()
    qa_flag_counts: Counter[str] = Counter()
    dropped_outlier_micros: Counter[str] = Counter()

    print("[off] Starting fast streaming extraction (curl | gzip -dc | csv.reader)...", file=sys.stderr)
    text_stream, procs, handle = open_off_csv_stream(local_csv_gz)
    try:
        reader = csv.reader(text_stream, delimiter="\t")
        header = next(reader, None)
        if not header:
            raise RuntimeError("Empty OpenFoodFacts CSV stream (no header)")
        col_idx = {name: i for i, name in enumerate(header)}

        def idx_of(col_name: str) -> int:
            return col_idx.get(col_name, -1)

        i_code = idx_of("code")
        i_ctags = idx_of("countries_tags")
        i_countries = idx_of("countries")
        i_countries_en = idx_of("countries_en")
        i_stores = idx_of("stores")
        i_brands = idx_of("brands")
        i_brands_tags = idx_of("brands_tags")
        i_brand_owner = idx_of("brand_owner")

        needed_pairs = [(cname, col_idx[cname]) for cname in NEEDED_COLUMNS if cname in col_idx]

        with candidates_path.open("w", encoding="utf-8") as cand_fh:
            for raw_row in reader:
                scanned_rows += 1
                if max_rows is not None and scanned_rows > max_rows:
                    break
                if scanned_rows % 500_000 == 0:
                    rss_mb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0
                    print(
                        f"[off] scanned={scanned_rows:,} matched={matched_pl_candidates:,} "
                        f"kept={kept_candidates:,} rss={rss_mb:.1f}MB "
                        f"elapsed={time.monotonic()-t0:.1f}s",
                        file=sys.stderr,
                    )

                n_cols = len(raw_row)
                code_raw = raw_row[i_code] if 0 <= i_code < n_cols else ""
                ctags_raw = raw_row[i_ctags] if 0 <= i_ctags < n_cols else ""
                countries_raw = raw_row[i_countries] if 0 <= i_countries < n_cols else ""
                countries_en_raw = raw_row[i_countries_en] if 0 <= i_countries_en < n_cols else ""

                has_en_poland = (
                    ("en:poland" in ctags_raw)
                    or ("pl:polska" in ctags_raw)
                    or ("Poland" in countries_en_raw)
                    or ("poland" in countries_en_raw.lower() if countries_en_raw else False)
                    or ("Polska" in countries_raw)
                    or ("polska" in countries_raw.lower() if countries_raw else False)
                )

                # Cheap 590 prefix check before full GTIN checksum
                code_stripped = code_raw.strip()
                maybe_590 = code_stripped.startswith("590") or code_stripped.startswith("0590")

                stores_raw = raw_row[i_stores] if 0 <= i_stores < n_cols else ""
                brands_raw = raw_row[i_brands] if 0 <= i_brands < n_cols else ""
                brands_tags_raw = raw_row[i_brands_tags] if 0 <= i_brands_tags < n_cols else ""
                brand_owner_raw = raw_row[i_brand_owner] if 0 <= i_brand_owner < n_cols else ""

                if not has_en_poland and not maybe_590 and not (stores_raw or brands_raw or brands_tags_raw or brand_owner_raw):
                    continue

                tier_a, tier_b, tier_c, tier_d = matcher.match_row(
                    stores_raw, brands_raw, brands_tags_raw, brand_owner_raw
                )
                has_pl_exclusive = bool(tier_a or tier_c)
                has_pan_eu = bool(tier_b or tier_d)

                if not (has_en_poland or maybe_590 or has_pl_exclusive or has_pan_eu):
                    continue

                valid_ean, cleaned_code = normalize_ean(code_raw)
                has_ean_590 = bool(valid_ean and is_valid_pl_ean590(valid_ean))

                if not (has_en_poland or has_ean_590 or has_pl_exclusive or has_pan_eu):
                    continue

                # Build small dict ONLY for the ~1.2% Polish candidate rows
                row = {cname: (raw_row[ci] if ci < n_cols else "") for cname, ci in needed_pairs}

                name = (
                    (row.get("product_name") or "").strip()
                    or (row.get("abbreviated_product_name") or "").strip()
                    or (row.get("generic_name") or "").strip()
                )
                name = re.sub(r"\s+", " ", name).strip()
                ingredients_text = (row.get("ingredients_text") or "").strip()

                has_pan_eu_pl = False
                if not (has_en_poland or has_ean_590 or has_pl_exclusive):
                    if has_pan_eu and matcher.has_polish_language_markers(name, ingredients_text):
                        has_pan_eu_pl = True
                    else:
                        continue

                matched_pl_candidates += 1
                if has_en_poland:
                    inclusion_reasons["en_poland"] += 1
                elif has_ean_590:
                    inclusion_reasons["ean_590"] += 1
                elif has_pl_exclusive:
                    inclusion_reasons["pl_exclusive_chain"] += 1
                elif has_pan_eu_pl:
                    inclusion_reasons["pan_eu_chain_pl_lang"] += 1

                if len(name) < 2 or not fold_polish(name):
                    dropped_reasons["missing_or_empty_name"] += 1
                    continue

                if valid_ean:
                    product_id = f"off_{valid_ean}"
                elif cleaned_code:
                    product_id = f"off_code_{cleaned_code[:24]}"
                else:
                    dropped_reasons["missing_code"] += 1
                    continue

                kcal, kj_kcal = extract_energy_kcal(row)
                p = parse_float(row.get("proteins_100g"))
                c = parse_float(row.get("carbohydrates_100g"))
                if c is None:
                    c = parse_float(row.get("carbohydrates-total_100g"))
                f = parse_float(row.get("fat_100g"))
                fib = parse_float(row.get("fiber_100g"))
                sug = parse_float(row.get("sugars_100g"))
                sat = parse_float(row.get("saturated-fat_100g"))
                alc = parse_float(row.get("alcohol_100g"))
                pol = parse_float(row.get("polyols_100g"))

                cat_tags = {
                    t.strip().lower()
                    for t in (row.get("categories_tags") or "").split(",")
                    if t.strip()
                }
                main_cat = (row.get("main_category") or "").strip().lower()
                if main_cat:
                    cat_tags.add(main_cat)

                label_micros, salt_g, salt_explicit, micro_flags = extract_off_micros_and_salt(
                    row, dropped_outlier_micros
                )

                per_100g, drop_reason, qa_flags = validate_and_repair_macros(
                    {
                        "kcal": kcal,
                        "kj_kcal": kj_kcal,
                        "protein_g": p,
                        "carbs_g": c,
                        "sugars_g": sug,
                        "fiber_g": fib,
                        "fat_g": f,
                        "saturated_fat_g": sat,
                        "salt_g": salt_g,
                        "alcohol_g": alc,
                        "polyols_g": pol,
                        "categories_tags": cat_tags,
                        "ingredients_text": ingredients_text,
                    },
                    source="off",
                    product_name=name,
                )
                if per_100g is None:
                    dropped_reasons[drop_reason or "validation_failed"] += 1
                    continue

                all_flags = qa_flags + micro_flags
                for fl in all_flags:
                    qa_flag_counts[fl] += 1

                brand_chains = tier_c | tier_d
                explicit_chains = tier_a | tier_b
                all_chains = brand_chains | explicit_chains
                store_tags = sorted(
                    all_chains,
                    key=lambda ch: (0 if ch in brand_chains else 1, CANONICAL_CHAIN_ORDER[ch]),
                )
                primary_store = store_tags[0] if store_tags else None

                brand_clean = re.sub(r"\s+", " ", brands_raw.split(",")[0]).strip() or None
                if brand_clean and len(brand_clean) > 80:
                    brand_clean = brand_clean[:80].strip()

                pkg_w, default_unit, portions = parse_portions_and_weight(row, cat_tags)
                label_micro_count = sum(1 for k in NON_SODIUM_MICRO_KEYS if k in label_micros)
                completeness = parse_float(row.get("completeness")) or 0.0
                last_mod_f = parse_float(row.get("last_modified_t")) or 0.0

                rec = {
                    "product_id": product_id,
                    "ean": valid_ean,
                    "name": name[:160],
                    "brand": brand_clean,
                    "store": primary_store,
                    "store_tags": store_tags,
                    "off_categories_tags": sorted(cat_tags),
                    "main_category": main_cat,
                    "package_weight_g": pkg_w,
                    "default_unit": default_unit,
                    "per_100g": per_100g,
                    "salt_explicit": salt_explicit,
                    "label_micronutrients": label_micros,
                    "label_micro_count": label_micro_count,
                    "common_portions": portions,
                    "source": "openfoodfacts",
                    "qa_flags": all_flags,
                    "completeness": round(completeness, 4),
                    "last_modified_t": int(last_mod_f),
                }
                cand_fh.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n")
                kept_candidates += 1
    finally:
        try:
            text_stream.close()
        except Exception:
            pass
        if handle is not None:
            try:
                handle.close()
            except Exception:
                pass
        for p_sub in procs:
            if max_rows is not None:
                p_sub.terminate()
                p_sub.wait()
            else:
                rc = p_sub.wait()
                err_txt = (p_sub.stderr.read().decode("utf-8", "replace") if p_sub.stderr else "").strip()
                if rc != 0:
                    raise RuntimeError(f"Streaming subprocess failed (rc={rc}): {err_txt}")

    # Pass 2: Offset-indexed streaming deduplication (< 15 MB RAM even for 50k+ products)
    print(f"[off] Pass 2 offset-indexing {kept_candidates:,} candidates...", file=sys.stderr)
    best_meta_by_id: dict[str, tuple[tuple[int, int, int, int, int, float, int], int]] = {}
    loser_offsets_by_id: dict[str, list[int]] = {}
    duplicates_merged = 0

    with candidates_path.open("rb") as cand_fh:
        while True:
            offset = cand_fh.tell()
            raw_line = cand_fh.readline()
            if not raw_line:
                break
            rec = json.loads(raw_line.decode("utf-8"))
            pid = rec["product_id"]
            rk = _candidate_rank(rec, matcher.pl_diacritics)
            prev = best_meta_by_id.get(pid)
            if prev is None:
                best_meta_by_id[pid] = (rk, offset)
            else:
                duplicates_merged += 1
                prev_rk, prev_off = prev
                if rk > prev_rk:
                    loser_offsets_by_id.setdefault(pid, []).append(prev_off)
                    best_meta_by_id[pid] = (rk, offset)
                else:
                    loser_offsets_by_id.setdefault(pid, []).append(offset)

    # Pass 2b: Stream merged unique records in deterministic sorted product_id order
    store_counts: Counter[str] = Counter({c: 0 for c in CANONICAL_CHAINS})
    with candidates_path.open("rb") as cand_fh, output_path.open("w", encoding="utf-8") as out_fh:
        for pid in sorted(best_meta_by_id.keys()):
            _, win_off = best_meta_by_id[pid]
            cand_fh.seek(win_off)
            winner = json.loads(cand_fh.readline().decode("utf-8"))
            for l_off in loser_offsets_by_id.get(pid, ()):
                cand_fh.seek(l_off)
                loser = json.loads(cand_fh.readline().decode("utf-8"))
                winner = merge_duplicate_records(winner, loser)
            for st in winner["store_tags"]:
                store_counts[st] += 1
            out_fh.write(json.dumps(winner, ensure_ascii=False, separators=(",", ":")) + "\n")

    try:
        candidates_path.unlink()
    except OSError:
        pass

    elapsed = round(time.monotonic() - t0, 2)
    peak_rss_mb = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0, 2)

    stats = {
        "scanned_rows": scanned_rows,
        "matched_pl_candidates": matched_pl_candidates,
        "kept_candidates": kept_candidates,
        "duplicates_merged": duplicates_merged,
        "deduped_unique_products": len(best_meta_by_id),
        "elapsed_seconds": elapsed,
        "peak_rss_mb": peak_rss_mb,
        "output_bytes": output_path.stat().st_size,
        "inclusion_reasons": dict(inclusion_reasons),
        "store_counts": {c: store_counts[c] for c in CANONICAL_CHAINS},
        "dropped_reasons": dict(dropped_reasons.most_common()),
        "qa_flag_counts": dict(qa_flag_counts.most_common()),
        "dropped_outlier_micros": dict(dropped_outlier_micros.most_common()),
    }
    stats_path.parent.mkdir(parents=True, exist_ok=True)
    stats_path.write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding="utf-8")

    print(
        f"[off] Done in {elapsed}s (peak RSS {peak_rss_mb} MB): scanned={scanned_rows:,}, "
        f"unique_pl={len(best_meta_by_id):,}, stores={stats['store_counts']}",
        file=sys.stderr,
    )
    return stats


def main() -> int:
    parser = argparse.ArgumentParser(description="Stream & clean OpenFoodFacts Poland retail catalog")
    parser.add_argument("--config", type=Path, default=Path("etl/config/polish_chains.json"))
    parser.add_argument("--output", type=Path, default=Path(".etl_cache/off_pl_clean.ndjson"))
    parser.add_argument("--stats", type=Path, default=Path(".etl_cache/off_pl_stats.json"))
    parser.add_argument("--local-csv-gz", type=Path, default=None)
    parser.add_argument("--max-rows", type=int, default=None)
    args = parser.parse_args()

    stats = run_off_pl_etl(
        config_path=args.config,
        output_path=args.output,
        stats_path=args.stats,
        local_csv_gz=args.local_csv_gz,
        max_rows=args.max_rows,
    )
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
