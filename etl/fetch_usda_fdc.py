#!/usr/bin/env python3
"""Fetch, normalize, merge, and enrich USDA FoodData Central (SR Legacy + Foundation)
and USDA Culinary Physics CSVs (Retention Rel. 6 + Meat/Poultry Yields Rel. 2).

Uses Python 3.12 stdlib ONLY.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import os
import re
import statistics
import sys
import time
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Allow running both as `python3 etl/fetch_usda_fdc.py` and as imported module `etl.fetch_usda_fdc`
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from etl.common import (
    COOKING_CATEGORIES,
    FOOD_CATEGORIES,
    MICRO_KEYS,
    MICRO_PRECISION,
    NON_SODIUM_MICRO_KEYS,
    SCHEMA_VERSION,
    VERIFY_MICRO_UPPER_BOUNDS,
    clean_num,
    fold_polish,
    validate_and_repair_macros,
)

# CRITICAL Dual-WAF Opposite User-Agent Policy:
# - fdc.nal.usda.gov (Akamai WAF) requires a browser User-Agent
# - ndownloader.figshare.com (AWS WAF) returns HTTP 202 empty body on Mozilla/5.0 UAs,
#   and requires a non-browser User-Agent
UA_USDA_BROWSER = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
UA_FIGSHARE_CLIENT = "CalorieTrackerETL/1.0 (https://github.com/local-calorie-tracker)"

USDA_SR_LEGACY_URL = (
    "https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_json_2021-10-28.zip"
)
USDA_FOUNDATION_URLS = [
    "https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_foundation_food_json_2026-04-30.zip",
    "https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_foundation_food_json_2025-12-18.zip",
]
FIGSHARE_RETENTION_REL6_URL = "https://ndownloader.figshare.com/files/44488754"
FIGSHARE_YIELDS_REL2_META_URL = "https://api.figshare.com/v2/articles/24660864"
FIGSHARE_YIELDS_REL2_FALLBACK_URL = "https://ndownloader.figshare.com/files/43365402"

# Exact USDA nutrient.id -> canonical micronutrient key
USDA_MICRO_ID_MAP: dict[str, int] = {
    "vitamin_a_ug": 1106,
    "vitamin_c_mg": 1162,
    "vitamin_d_ug": 1114,
    "vitamin_e_mg": 1109,
    "vitamin_k_ug": 1185,
    "vitamin_b1_mg": 1165,
    "vitamin_b2_mg": 1166,
    "vitamin_b3_mg": 1167,
    "vitamin_b5_mg": 1170,
    "vitamin_b6_mg": 1175,
    "vitamin_b7_ug": 1176,
    "vitamin_b9_ug": 1177,
    "vitamin_b12_ug": 1178,
    "calcium_mg": 1087,
    "iron_mg": 1089,
    "magnesium_mg": 1090,
    "potassium_mg": 1092,
    "sodium_mg": 1093,
    "zinc_mg": 1095,
    "phosphorus_mg": 1091,
    "selenium_ug": 1103,
    "copper_mg": 1098,
    "water_g": 1051,
    "caffeine_mg": 1057,
}

# Exact USDA Rel. 6 Nutr_No -> canonical micronutrient key
REL6_NUTR_NO_MAP: dict[str, str] = {
    "301": "calcium_mg",
    "303": "iron_mg",
    "304": "magnesium_mg",
    "305": "phosphorus_mg",
    "306": "potassium_mg",
    "307": "sodium_mg",
    "309": "zinc_mg",
    "312": "copper_mg",
    "392": "vitamin_a_ug",
    "401": "vitamin_c_mg",
    "404": "vitamin_b1_mg",
    "405": "vitamin_b2_mg",
    "406": "vitamin_b3_mg",
    "415": "vitamin_b6_mg",
    "417": "vitamin_b9_ug",
    "418": "vitamin_b12_ug",
}

ACTIVE_RETENTION_CODES: frozenset[str] = frozenset(
    {
        # Beef
        "601", "602", "604", "651", "653",
        # Chicken
        "801", "803", "804", "805", "855",
        # Turkey
        "1805",
        # Pork
        "1251", "1252", "1253", "1254", "1301",
        # Lean fish
        "2301", "2305", "2309", "2310", "2401",
        # Fatty fish
        "2451", "2455", "2551",
        # Potatoes
        "3301", "3308", "3315",
        # Rice & groats
        "431", "432",
        # Pasta
        "381",
        # Leafy greens
        "3005", "3015",
        # Firm/root vegetables
        "3451", "3455", "3464",
        # Eggs (if present in Rel. 6)
        "1001", "1002", "1003", "1004", "1005", "1006", "1007", "1008",
    }
)

COOKED_WORDS_RE = re.compile(
    r"\b(cooked|roasted|baked|fried|boiled|grilled|broiled|braised|steamed|stewed|"
    r"canned|prepared|microwaved|simmered|poached|smoked|cured|pickled|frozen meal|"
    r"ready-to-eat|ready to eat|reheated|toasted|rotisserie|barbecued)\b",
    re.IGNORECASE,
)
RAW_WORDS_RE = re.compile(r"\b(raw|dry|uncooked|fresh)\b", re.IGNORECASE)


def download_with_cache(
    urls: list[str],
    cache_path: Path,
    user_agent: str,
    min_bytes: int,
    expect_zip: bool = False,
    max_retries: int = 4,
    timeout: int = 90,
) -> bytes:
    """Download URL with retry + atomic cache write, strictly checking HTTP 200 and size."""
    if cache_path.exists() and cache_path.stat().st_size >= min_bytes:
        data = cache_path.read_bytes()
        if not expect_zip or data[:2] == b"PK":
            return data

    cache_path.parent.mkdir(parents=True, exist_ok=True)
    last_err: Exception | None = None

    for url in urls:
        for attempt in range(max_retries):
            try:
                req = urllib.request.Request(
                    url,
                    headers={
                        "User-Agent": user_agent,
                        "Accept": "*/*",
                    },
                )
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    status = getattr(resp, "status", None) or resp.getcode()
                    data = resp.read()
                    if status != 200:
                        raise RuntimeError(f"HTTP {status} (expected 200) for {url}")
                    if len(data) < min_bytes:
                        raise RuntimeError(
                            f"Payload too small ({len(data)} < {min_bytes} B) for {url}"
                        )
                    if expect_zip and data[:2] != b"PK":
                        raise RuntimeError(f"Invalid ZIP magic bytes for {url}")
                    tmp_path = cache_path.with_suffix(cache_path.suffix + ".tmp")
                    tmp_path.write_bytes(data)
                    os.replace(tmp_path, cache_path)
                    return data
            except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, RuntimeError) as exc:
                last_err = exc
                if attempt + 1 < max_retries:
                    time.sleep(2 ** (attempt + 1))

    raise RuntimeError(f"Failed downloading {urls}: {last_err}")


def resolve_yields_rel2_csv_url(cache_dir: Path) -> str:
    """Resolve the live data CSV URL from Figshare article 24660864, excluding *_DD.csv."""
    meta_cache = cache_dir / "figshare_24660864_meta.json"
    try:
        raw_meta = download_with_cache(
            [FIGSHARE_YIELDS_REL2_META_URL],
            meta_cache,
            user_agent=UA_FIGSHARE_CLIENT,
            min_bytes=500,
            expect_zip=False,
        )
        meta = json.loads(raw_meta.decode("utf-8"))
        files = meta.get("files") or []
        csv_candidates = [
            f
            for f in files
            if isinstance(f, dict)
            and str(f.get("name", "")).lower().endswith(".csv")
            and not str(f.get("name", "")).lower().endswith("_dd.csv")
            and f.get("download_url")
        ]
        if csv_candidates:
            csv_candidates.sort(key=lambda f: int(f.get("size", 0)), reverse=True)
            return str(csv_candidates[0]["download_url"])
    except Exception as exc:
        print(f"[usda] Figshare metadata probe fallback ({exc})", file=sys.stderr)
    return FIGSHARE_YIELDS_REL2_FALLBACK_URL


def extract_nutrient_map(food: dict[str, Any]) -> dict[int, float]:
    nmap: dict[int, float] = {}
    for fn in food.get("foodNutrients") or []:
        if not isinstance(fn, dict):
            continue
        amt = fn.get("amount")
        nutr = fn.get("nutrient")
        if amt is None or isinstance(amt, bool) or not isinstance(nutr, dict):
            continue
        nid = nutr.get("id")
        if nid is not None and isinstance(amt, (int, float)) and amt >= 0:
            nmap[int(nid)] = float(amt)
    return nmap


def extract_usda_micros(nmap: dict[int, float]) -> dict[str, int | float]:
    micros: dict[str, int | float] = {}
    for key, nid in USDA_MICRO_ID_MAP.items():
        val: float | None = nmap.get(nid)
        if key == "vitamin_d_ug" and val is None:
            d2 = nmap.get(1111)
            d3 = nmap.get(1112)
            if d2 is not None or d3 is not None:
                val = (d2 or 0.0) + (d3 or 0.0)
        if val is not None and val >= 0.0:
            upper = VERIFY_MICRO_UPPER_BOUNDS[key]
            if val <= upper:
                micros[key] = clean_num(val, MICRO_PRECISION[key])
    return micros


def parse_usda_portions(food: dict[str, Any], category: str) -> list[dict[str, Any]]:
    portions: list[dict[str, Any]] = []
    seen_grams: set[float] = set()
    for fp in food.get("foodPortions") or []:
        if not isinstance(fp, dict):
            continue
        grams = fp.get("gramWeight")
        if not isinstance(grams, (int, float)) or isinstance(grams, bool):
            continue
        grams_f = float(grams)
        if grams_f < 1.0 or grams_f > 5000.0:
            continue
        rounded_g = round(grams_f, 1)
        if rounded_g == 100.0 or rounded_g in seen_grams:
            continue

        pdesc = str(fp.get("portionDescription") or "").strip()
        if pdesc and pdesc.lower() != "quantity not specified":
            label = pdesc
        else:
            amt = fp.get("amount") if fp.get("amount") is not None else fp.get("value")
            modifier = str(fp.get("modifier") or "").strip()
            mu_name = str((fp.get("measureUnit") or {}).get("name") or "").strip()
            parts: list[str] = []
            if isinstance(amt, (int, float)) and not isinstance(amt, bool) and amt > 0:
                amt_clean = clean_num(float(amt), 2)
                parts.append(str(amt_clean))
            if mu_name and mu_name.lower() not in ("undetermined", "none", "g", "gram"):
                parts.append(mu_name)
            if modifier:
                parts.append(modifier)
            label = " ".join(parts).strip()

        label = re.sub(r"\s+", " ", label).strip()
        if not label or label.lower() in ("100 g", "100g", "1 g"):
            continue
        seen_grams.add(rounded_g)
        unit = (
            "ml"
            if category == "beverages"
            and re.search(r"\b(ml|cup|fl\s*oz|glass|can|bottle|l)\b", label, re.IGNORECASE)
            else "g"
        )
        portions.append({"label": label[:80], "grams": clean_num(rounded_g, 1), "unit": unit})
        if len(portions) >= 5:
            break

    if not portions:
        unit = "ml" if category == "beverages" else "g"
        portions.append({"label": f"1 porcja (100{unit})", "grams": 100, "unit": unit})
    return portions


def infer_usda_category_and_cooking(
    desc: str,
    raw_usda_cat: str,
    usda_to_canonical: dict[str, dict[str, str]],
) -> tuple[str, str, bool]:
    desc_low = desc.lower()
    base = usda_to_canonical.get(raw_usda_cat) or {
        "category": "other",
        "cooking_category": "non_cookable",
    }
    category = base["category"]
    cooking_cat = base["cooking_category"]

    # Fine-grained category overrides
    if raw_usda_cat == "Dairy and Egg Products" and re.search(r"\begg(s| yolks?| whites?)?\b", desc_low):
        category = "eggs"
        cooking_cat = "eggs"
    elif raw_usda_cat == "Vegetables and Vegetable Products" and desc_low.startswith("potatoes"):
        category = "potatoes"
        cooking_cat = "potato"
    elif raw_usda_cat in ("Beef Products", "Pork Products", "Poultry Products") and re.search(
        r"\b(sausage|ham|bacon|salami|frankfurter|bologna|pastrami|hot dog|lunch|luncheon|pate)\b",
        desc_low,
    ):
        category = "meat_processed"
        cooking_cat = "non_cookable"

    # Fine-grained cooking category refinement
    if category == "beef":
        if "ground" in desc_low:
            cooking_cat = "beef_ground_lean" if re.search(r"\b(9[0-9]|8[5-9])%\s*lean", desc_low) else "beef_ground_medium"
        elif any(w in desc_low for w in ("steak", "loin", "ribeye", "sirloin", "tenderloin", "flank")):
            cooking_cat = "beef_steak"
        else:
            cooking_cat = "beef_roast"
    elif category == "poultry":
        if "turkey" in desc_low:
            cooking_cat = "turkey_breast"
        elif any(w in desc_low for w in ("thigh", "leg", "drumstick", "wing", "dark meat")):
            cooking_cat = "poultry_thigh_quarter"
        else:
            cooking_cat = "poultry_breast"
    elif category == "pork":
        if "tenderloin" in desc_low:
            cooking_cat = "pork_tenderloin"
        elif any(w in desc_low for w in ("shoulder", "boston", "butt", "belly", "rib")):
            cooking_cat = "pork_shoulder"
        else:
            cooking_cat = "pork_loin"
    elif category == "fish":
        if any(w in desc_low for w in ("salmon", "mackerel", "herring", "sardine", "trout", "eel", "anchovy")):
            cooking_cat = "fish_fatty"
        else:
            cooking_cat = "fish_lean"
    elif category == "grains_rice_pasta":
        if "rice" in desc_low:
            cooking_cat = "rice_brown" if "brown" in desc_low else "rice_white"
        elif "buckwheat" in desc_low:
            cooking_cat = "groats_buckwheat"
        elif "barley" in desc_low:
            cooking_cat = "groats_barley"
        elif "millet" in desc_low:
            cooking_cat = "groats_millet"
        elif "oat" in desc_low:
            cooking_cat = "oats"
        elif any(w in desc_low for w in ("pasta", "spaghetti", "macaroni", "noodle")):
            cooking_cat = "pasta"
        else:
            cooking_cat = "non_cookable"
    elif category == "vegetables":
        if any(w in desc_low for w in ("spinach", "kale", "lettuce", "chard", "arugula", "cabbage", "greens")):
            cooking_cat = "veg_leafy"
        else:
            cooking_cat = "veg_firm"

    is_raw = bool(RAW_WORDS_RE.search(desc_low)) and not bool(COOKED_WORDS_RE.search(desc_low))
    is_raw_cookable = is_raw and cooking_cat != "non_cookable"
    if not is_raw_cookable:
        cooking_cat = "non_cookable"

    assert category in FOOD_CATEGORIES
    assert cooking_cat in COOKING_CATEGORIES
    return category, cooking_cat, is_raw_cookable


def parse_usda_food_record(
    food: dict[str, Any],
    dataset_label: str,
    usda_to_canonical: dict[str, dict[str, str]],
    staple_by_fdc: dict[int, dict[str, Any]],
) -> tuple[dict[str, Any] | None, str | None, dict[int, float]]:
    fdc_id = food.get("fdcId")
    if not isinstance(fdc_id, int):
        return None, "missing_fdc_id", {}
    desc = re.sub(r"\s+", " ", str(food.get("description") or "")).strip()
    if len(desc) < 2:
        return None, "missing_description", {}

    raw_cat = str((food.get("foodCategory") or {}).get("description") or "Other").strip()
    nmap = extract_nutrient_map(food)

    # Energy fallback chain: 1008 -> 2048 -> 2047 -> 1062/4.184
    kcal = nmap.get(1008)
    if kcal is None:
        kcal = nmap.get(2048)
    if kcal is None:
        kcal = nmap.get(2047)
    kj = nmap.get(1062)
    kj_kcal = (kj / 4.184) if kj is not None else None
    if kcal is None and kj_kcal is not None:
        kcal = round(kj_kcal, 2)

    p = nmap.get(1003)
    c = nmap.get(1005) if 1005 in nmap else nmap.get(1050)
    f = nmap.get(1004)
    if c is None and (p is not None or f is not None):
        c = 0.0
    if kcal == 0.0:
        p = 0.0 if p is None else p
        c = 0.0 if c is None else c
        f = 0.0 if f is None else f

    sug = nmap.get(2000) if 2000 in nmap else nmap.get(1063)
    fib = nmap.get(1079) if 1079 in nmap else nmap.get(2033)
    sat = nmap.get(1258)
    sodium_mg = nmap.get(1093)
    salt_g = (sodium_mg / 400.0) if sodium_mg is not None else None
    alc = nmap.get(1018)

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
        },
        source="usda",
        product_name=desc,
    )
    if per_100g is None:
        return None, drop_reason, nmap

    micros = extract_usda_micros(nmap)
    staple = staple_by_fdc.get(fdc_id)

    if staple is not None:
        name = staple["pl_name"]
        aliases = list(staple.get("pl_aliases") or []) + [desc]
        category = staple["category"]
        cooking_category = staple["cooking_category"]
        is_raw_cookable = bool(staple["is_raw_cookable"])
        default_unit = staple.get("default_unit", "ml" if category == "beverages" else "g")
        usda_portions = parse_usda_portions(food, category)
        merged_portions: list[dict[str, Any]] = []
        seen_g: set[float] = set()
        for pt in staple.get("polish_portions") or []:
            g = clean_num(float(pt["grams"]), 1)
            seen_g.add(float(g))
            entry = {"label": pt["label"], "grams": g, "unit": pt.get("unit", default_unit)}
            if pt.get("isDefault"):
                entry["isDefault"] = True
            merged_portions.append(entry)
        for pt in usda_portions:
            if float(pt["grams"]) not in seen_g and len(merged_portions) < 6:
                seen_g.add(float(pt["grams"]))
                merged_portions.append(pt)
        common_portions = merged_portions
    else:
        name = desc
        aliases = []
        category, cooking_category, is_raw_cookable = infer_usda_category_and_cooking(
            desc, raw_cat, usda_to_canonical
        )
        default_unit = "ml" if category == "beverages" else "g"
        common_portions = parse_usda_portions(food, category)

    pid = f"usda_{fdc_id}"
    rec = {
        "product_id": pid,
        "id": pid,
        "ean": None,
        "name": name,
        "brand": None,
        "store": None,
        "store_tags": [],
        "category": category,
        "cooking_category": cooking_category,
        "package_weight_g": None,
        "last_known_price_pln": None,
        "per_100g": per_100g,
        "micronutrients": micros,
        "micros_source": "label",
        "common_portions": common_portions,
        "source": "usda_fdc",
        "is_raw_cookable": is_raw_cookable,
        "default_unit": default_unit,
        "_etl_dataset": dataset_label,
        "_etl_usda_category": raw_cat,
        "_etl_fdc_id": fdc_id,
        "_etl_ndb_number": food.get("ndbNumber"),
        "_etl_aliases": aliases,
        "_etl_qa_flags": qa_flags,
    }
    return rec, None, nmap


def parse_retention_rel6_csv(csv_bytes: bytes) -> tuple[dict[str, Any], int, int]:
    """Parse USDA Nutrient Retention Factors Release 6 CSV with normalized header matching."""
    text = csv_bytes.decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(text))
    rows_parsed = 0
    all_codes: set[str] = set()
    by_code: dict[str, dict[str, Any]] = {}
    vit_a_fallback: dict[str, float] = {}

    for raw_row in reader:
        rows_parsed += 1
        row = {
            re.sub(r"[^a-z0-9]", "", (k or "").lower()): (v or "").strip()
            for k, v in raw_row.items()
        }
        code = row.get("retncode", "").lstrip("0") or "0"
        desc = row.get("retndesc", "") or row.get("fooddescription", "") or row.get("desc", "")
        nutr_no = row.get("nutrno", "")
        retn_raw = row.get("retnfactor", "")
        all_codes.add(code)

        if code not in ACTIVE_RETENTION_CODES:
            continue
        try:
            factor_pct = float(retn_raw)
        except ValueError:
            continue
        factor = round(max(0.05, min(1.0, factor_pct / 100.0)), 3)

        entry = by_code.setdefault(code, {"retnDesc": desc, "factors": {}})
        if not entry["retnDesc"] and desc:
            entry["retnDesc"] = desc
        if nutr_no in REL6_NUTR_NO_MAP:
            entry["factors"][REL6_NUTR_NO_MAP[nutr_no]] = factor
        elif nutr_no == "318":
            vit_a_fallback[code] = factor

    for code, val in vit_a_fallback.items():
        if code in by_code and "vitamin_a_ug" not in by_code[code]["factors"]:
            by_code[code]["factors"]["vitamin_a_ug"] = val

    # Sort deterministically
    sorted_by_code = {
        k: {"retnDesc": by_code[k]["retnDesc"], "factors": dict(sorted(by_code[k]["factors"].items()))}
        for k in sorted(by_code.keys(), key=lambda x: int(x) if x.isdigit() else 999999)
        if by_code[k]["factors"]
    }
    empty_descs = [k for k, v in sorted_by_code.items() if not v["retnDesc"]]
    if empty_descs:
        raise RuntimeError(f"USDA Retention Factors Rel. 6 missing retnDesc for codes: {empty_descs[:5]}")
    return sorted_by_code, rows_parsed, len(all_codes)


def parse_cooking_yields_rel2_csv(csv_bytes: bytes) -> tuple[list[dict[str, Any]], int]:
    """Parse USDA Table of Cooking Yields for Meat and Poultry Rel. 2 CSV."""
    text = csv_bytes.decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(text))
    records: list[dict[str, Any]] = []
    rows_parsed = 0

    for raw_row in reader:
        # Collapse/trim whitespace in headers (verified quirk of Rel. 2 CSV)
        row = {re.sub(r"\s+", " ", (k or "").strip()).lower(): (v or "").strip() for k, v in raw_row.items()}
        if not any(row.values()):
            continue
        rows_parsed += 1

        def pick(*prefixes: str) -> str:
            for pref in prefixes:
                for k, v in row.items():
                    if k.startswith(pref):
                        return v
            return ""

        def parse_num(s: str) -> float | None:
            s_clean = s.replace("%", "").replace(",", ".").strip()
            if not s_clean or s_clean in ("-", "N/A", "NA", "na"):
                return None
            try:
                return round(float(s_clean), 2)
            except ValueError:
                return None

        yield_pct = parse_num(pick("cooking yield", "mean yield", "yield %"))
        if yield_pct is None or yield_pct <= 0:
            continue
        records.append(
            {
                "foodGroupCode": pick("food group", "fdgrp"),
                "ndb": pick("ndb", "ndb_no"),
                "description": pick("yield description", "short description", "description", "food"),
                "prepMethod": pick("preparation", "cooking method", "method"),
                "cookingYieldPct": yield_pct,
                "moistureChangePct": parse_num(pick("moisture")),
                "fatChangePct": parse_num(pick("fat")),
            }
        )
    return records, rows_parsed


def build_culinary_reference(
    sr_by_fdc: dict[int, dict[str, Any]],
    retention_factors: dict[str, Any],
    retention_rows_parsed: int,
    retention_unique_codes: int,
    yields_rel2: list[dict[str, Any]],
    yields_rows_parsed: int,
    yields_url: str,
) -> dict[str, Any]:
    """Assemble public/catalog/culinary-reference.json using live USDA data."""

    def fat_or_ing_snapshot(fdc_id: int) -> tuple[dict[str, Any], dict[str, Any]]:
        rec = sr_by_fdc.get(fdc_id)
        if rec is None:
            raise RuntimeError(f"Required USDA SR Legacy fdcId={fdc_id} missing for culinary reference")
        return dict(rec["per_100g"]), dict(rec["micronutrients"])

    oil_p, oil_m = fat_or_ing_snapshot(172336)
    olive_p, olive_m = fat_or_ing_snapshot(171413)
    butter_p, butter_m = fat_or_ing_snapshot(173430)
    lard_p, lard_m = fat_or_ing_snapshot(171401)
    flour_p, flour_m = fat_or_ing_snapshot(169761)
    egg_p, egg_m = fat_or_ing_snapshot(171287)
    crumbs_p, crumbs_m = fat_or_ing_snapshot(174928)

    # Pick egg retention code from live Rel. 6 if present, else fall back to verified gentle code 805/855
    egg_retn_fry = next((c for c in ("1004", "1002", "1001", "803") if c in retention_factors), "803")
    egg_retn_boil = next((c for c in ("1003", "1005", "1001", "855") if c in retention_factors), "855")

    yield_factors: dict[str, Any] = {
        "beef_steak": {
            "labelPl": "Stek wołowy (rostbef / antrykot / polędwica)",
            "foodFatClass": "lean_meat",
            "supportsDoneness": True,
            "boneRefusePct": 0.0,
            "methods": {
                "pan_fry": {
                    "byDoneness": {
                        "rare": {"yieldBase": 0.88, "moistureChangePct": -11.0, "intrinsicFatChangePct": -1.0, "retnCode": "604"},
                        "medium_rare": {"yieldBase": 0.84, "moistureChangePct": -15.0, "intrinsicFatChangePct": -1.5, "retnCode": "604"},
                        "medium": {"yieldBase": 0.80, "moistureChangePct": -20.0, "intrinsicFatChangePct": -1.5, "retnCode": "604"},
                        "well_done": {"yieldBase": 0.72, "moistureChangePct": -26.0, "intrinsicFatChangePct": -3.0, "retnCode": "604"},
                    },
                    "defaultDoneness": "medium",
                },
                "grill": {
                    "byDoneness": {
                        "rare": {"yieldBase": 0.88, "moistureChangePct": -11.0, "intrinsicFatChangePct": -1.0, "retnCode": "602"},
                        "medium_rare": {"yieldBase": 0.84, "moistureChangePct": -15.0, "intrinsicFatChangePct": -1.5, "retnCode": "602"},
                        "medium": {"yieldBase": 0.80, "moistureChangePct": -20.0, "intrinsicFatChangePct": -1.5, "retnCode": "602"},
                        "well_done": {"yieldBase": 0.72, "moistureChangePct": -26.0, "intrinsicFatChangePct": -3.0, "retnCode": "602"},
                    },
                    "defaultDoneness": "medium",
                },
                "air_fryer": {
                    "byDoneness": {
                        "rare": {"yieldBase": 0.86, "moistureChangePct": -13.0, "intrinsicFatChangePct": -1.0, "retnCode": "602"},
                        "medium_rare": {"yieldBase": 0.82, "moistureChangePct": -17.0, "intrinsicFatChangePct": -1.5, "retnCode": "602"},
                        "medium": {"yieldBase": 0.78, "moistureChangePct": -21.0, "intrinsicFatChangePct": -1.5, "retnCode": "602"},
                        "well_done": {"yieldBase": 0.70, "moistureChangePct": -27.0, "intrinsicFatChangePct": -3.0, "retnCode": "602"},
                    },
                    "defaultDoneness": "medium",
                },
                "oven_bake": {"yieldBase": 0.74, "moistureChangePct": -24.0, "intrinsicFatChangePct": -2.0, "retnCode": "601"},
                "boil": {"yieldBase": 0.65, "moistureChangePct": -35.4, "intrinsicFatChangePct": -2.8, "retnCode": "653"},
                "steam": {"yieldBase": 0.68, "moistureChangePct": -30.0, "intrinsicFatChangePct": -2.0, "retnCode": "651"},
            },
        },
        "beef_roast": {
            "labelPl": "Pieczeń wołowa",
            "foodFatClass": "lean_meat",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "pan_fry": {"yieldBase": 0.76, "moistureChangePct": -22.0, "intrinsicFatChangePct": -2.0, "retnCode": "604"},
                "grill": {"yieldBase": 0.76, "moistureChangePct": -22.0, "intrinsicFatChangePct": -2.0, "retnCode": "602"},
                "air_fryer": {"yieldBase": 0.73, "moistureChangePct": -25.0, "intrinsicFatChangePct": -2.0, "retnCode": "601"},
                "oven_bake": {"yieldBase": 0.74, "moistureChangePct": -24.0, "intrinsicFatChangePct": -2.0, "retnCode": "601"},
                "boil": {"yieldBase": 0.65, "moistureChangePct": -33.0, "intrinsicFatChangePct": -2.5, "retnCode": "653"},
                "steam": {"yieldBase": 0.68, "moistureChangePct": -30.0, "intrinsicFatChangePct": -2.0, "retnCode": "651"},
            },
        },
        "beef_ground_lean": {
            "labelPl": "Wołowina mielona chuda (<=10% tłuszczu)",
            "foodFatClass": "lean_meat",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "pan_fry": {"yieldBase": 0.73, "moistureChangePct": -25.5, "intrinsicFatChangePct": -1.5, "retnCode": "604"},
                "grill": {"yieldBase": 0.73, "moistureChangePct": -25.5, "intrinsicFatChangePct": -1.5, "retnCode": "602"},
                "air_fryer": {"yieldBase": 0.72, "moistureChangePct": -26.5, "intrinsicFatChangePct": -1.5, "retnCode": "602"},
                "oven_bake": {"yieldBase": 0.74, "moistureChangePct": -24.5, "intrinsicFatChangePct": -1.5, "retnCode": "601"},
                "boil": {"yieldBase": 0.70, "moistureChangePct": -28.5, "intrinsicFatChangePct": -1.5, "retnCode": "653"},
                "steam": {"yieldBase": 0.72, "moistureChangePct": -26.5, "intrinsicFatChangePct": -1.5, "retnCode": "651"},
            },
        },
        "beef_ground_medium": {
            "labelPl": "Wołowina mielona średniotłusta (~15–20% tłuszczu)",
            "foodFatClass": "fatty_meat",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "pan_fry": {"yieldBase": 0.68, "moistureChangePct": -26.7, "intrinsicFatChangePct": -5.3, "retnCode": "604"},
                "grill": {"yieldBase": 0.68, "moistureChangePct": -26.7, "intrinsicFatChangePct": -5.3, "retnCode": "602"},
                "air_fryer": {"yieldBase": 0.67, "moistureChangePct": -27.7, "intrinsicFatChangePct": -5.3, "retnCode": "602"},
                "oven_bake": {"yieldBase": 0.70, "moistureChangePct": -24.7, "intrinsicFatChangePct": -5.3, "retnCode": "601"},
                "boil": {"yieldBase": 0.66, "moistureChangePct": -28.7, "intrinsicFatChangePct": -5.3, "retnCode": "653"},
                "steam": {"yieldBase": 0.68, "moistureChangePct": -26.7, "intrinsicFatChangePct": -5.3, "retnCode": "651"},
            },
        },
        "poultry_breast": {
            "labelPl": "Pierś z kurczaka (bez skóry)",
            "foodFatClass": "lean_meat",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "pan_fry": {"yieldBase": 0.75, "moistureChangePct": -24.5, "intrinsicFatChangePct": -0.5, "retnCode": "803", "breadedRetnCode": "804"},
                "grill": {"yieldBase": 0.75, "moistureChangePct": -24.5, "intrinsicFatChangePct": -0.5, "retnCode": "801"},
                "air_fryer": {"yieldBase": 0.73, "moistureChangePct": -26.5, "intrinsicFatChangePct": -0.5, "retnCode": "805", "breadedRetnCode": "804"},
                "oven_bake": {"yieldBase": 0.74, "moistureChangePct": -25.5, "intrinsicFatChangePct": -0.5, "retnCode": "805", "breadedRetnCode": "804"},
                "boil": {"yieldBase": 0.78, "moistureChangePct": -21.5, "intrinsicFatChangePct": -0.5, "retnCode": "855"},
                "steam": {"yieldBase": 0.78, "moistureChangePct": -21.5, "intrinsicFatChangePct": -0.5, "retnCode": "855"},
            },
        },
        "poultry_thigh_quarter": {
            "labelPl": "Ćwiartka / udo / podudzie z kurczaka (ze skórą)",
            "foodFatClass": "fatty_meat",
            "supportsDoneness": False,
            "boneRefusePct": 28.0,
            "methods": {
                "pan_fry": {"yieldBase": 0.70, "moistureChangePct": -27.8, "intrinsicFatChangePct": -2.2, "retnCode": "803", "breadedRetnCode": "804"},
                "grill": {"yieldBase": 0.70, "moistureChangePct": -27.8, "intrinsicFatChangePct": -2.2, "retnCode": "801"},
                "air_fryer": {"yieldBase": 0.69, "moistureChangePct": -28.8, "intrinsicFatChangePct": -2.2, "retnCode": "805", "breadedRetnCode": "804"},
                "oven_bake": {"yieldBase": 0.69, "moistureChangePct": -28.8, "intrinsicFatChangePct": -2.2, "retnCode": "805", "breadedRetnCode": "804"},
                "boil": {"yieldBase": 0.72, "moistureChangePct": -26.0, "intrinsicFatChangePct": -2.0, "retnCode": "855"},
                "steam": {"yieldBase": 0.73, "moistureChangePct": -25.0, "intrinsicFatChangePct": -2.0, "retnCode": "855"},
            },
        },
        "turkey_breast": {
            "labelPl": "Pierś z indyka (bez skóry)",
            "foodFatClass": "lean_meat",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "pan_fry": {"yieldBase": 0.73, "moistureChangePct": -26.5, "intrinsicFatChangePct": -0.5, "retnCode": "1805"},
                "grill": {"yieldBase": 0.73, "moistureChangePct": -26.5, "intrinsicFatChangePct": -0.5, "retnCode": "1805"},
                "air_fryer": {"yieldBase": 0.72, "moistureChangePct": -27.5, "intrinsicFatChangePct": -0.5, "retnCode": "1805"},
                "oven_bake": {"yieldBase": 0.72, "moistureChangePct": -27.5, "intrinsicFatChangePct": -0.5, "retnCode": "1805"},
                "boil": {"yieldBase": 0.76, "moistureChangePct": -23.5, "intrinsicFatChangePct": -0.5, "retnCode": "1805"},
                "steam": {"yieldBase": 0.76, "moistureChangePct": -23.5, "intrinsicFatChangePct": -0.5, "retnCode": "1805"},
            },
        },
        "pork_loin": {
            "labelPl": "Schab wieprzowy",
            "foodFatClass": "lean_meat",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "pan_fry": {"yieldBase": 0.78, "moistureChangePct": -21.0, "intrinsicFatChangePct": -1.0, "retnCode": "1252", "breadedRetnCode": "1253"},
                "grill": {"yieldBase": 0.78, "moistureChangePct": -21.0, "intrinsicFatChangePct": -1.0, "retnCode": "1251"},
                "air_fryer": {"yieldBase": 0.76, "moistureChangePct": -23.0, "intrinsicFatChangePct": -1.0, "retnCode": "1254", "breadedRetnCode": "1253"},
                "oven_bake": {"yieldBase": 0.77, "moistureChangePct": -22.0, "intrinsicFatChangePct": -1.0, "retnCode": "1254", "breadedRetnCode": "1253"},
                "boil": {"yieldBase": 0.72, "moistureChangePct": -27.0, "intrinsicFatChangePct": -1.0, "retnCode": "1301"},
                "steam": {"yieldBase": 0.74, "moistureChangePct": -25.0, "intrinsicFatChangePct": -1.0, "retnCode": "1301"},
            },
        },
        "pork_tenderloin": {
            "labelPl": "Polędwiczka wieprzowa",
            "foodFatClass": "lean_meat",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "pan_fry": {"yieldBase": 0.79, "moistureChangePct": -20.5, "intrinsicFatChangePct": -0.5, "retnCode": "1252", "breadedRetnCode": "1253"},
                "grill": {"yieldBase": 0.78, "moistureChangePct": -21.5, "intrinsicFatChangePct": -0.5, "retnCode": "1251"},
                "air_fryer": {"yieldBase": 0.77, "moistureChangePct": -22.5, "intrinsicFatChangePct": -0.5, "retnCode": "1254"},
                "oven_bake": {"yieldBase": 0.79, "moistureChangePct": -20.5, "intrinsicFatChangePct": -0.5, "retnCode": "1254"},
                "boil": {"yieldBase": 0.74, "moistureChangePct": -25.5, "intrinsicFatChangePct": -0.5, "retnCode": "1301"},
                "steam": {"yieldBase": 0.76, "moistureChangePct": -23.5, "intrinsicFatChangePct": -0.5, "retnCode": "1301"},
            },
        },
        "pork_shoulder": {
            "labelPl": "Karkówka wieprzowa",
            "foodFatClass": "fatty_meat",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "pan_fry": {"yieldBase": 0.73, "moistureChangePct": -24.0, "intrinsicFatChangePct": -3.0, "retnCode": "1252"},
                "grill": {"yieldBase": 0.75, "moistureChangePct": -22.0, "intrinsicFatChangePct": -3.0, "retnCode": "1251"},
                "air_fryer": {"yieldBase": 0.71, "moistureChangePct": -26.0, "intrinsicFatChangePct": -3.0, "retnCode": "1254"},
                "oven_bake": {"yieldBase": 0.72, "moistureChangePct": -25.0, "intrinsicFatChangePct": -3.0, "retnCode": "1254"},
                "boil": {"yieldBase": 0.72, "moistureChangePct": -25.5, "intrinsicFatChangePct": -2.5, "retnCode": "1301"},
                "steam": {"yieldBase": 0.72, "moistureChangePct": -25.5, "intrinsicFatChangePct": -2.5, "retnCode": "1301"},
            },
        },
        "fish_lean": {
            "labelPl": "Ryba chuda (dorsz / mintaj / morszczuk)",
            "foodFatClass": "lean_meat",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "pan_fry": {"yieldBase": 0.78, "moistureChangePct": -22.0, "intrinsicFatChangePct": 0.0, "retnCode": "2309", "breadedRetnCode": "2310"},
                "grill": {"yieldBase": 0.78, "moistureChangePct": -22.0, "intrinsicFatChangePct": 0.0, "retnCode": "2305"},
                "air_fryer": {"yieldBase": 0.77, "moistureChangePct": -23.0, "intrinsicFatChangePct": 0.0, "retnCode": "2301", "breadedRetnCode": "2310"},
                "oven_bake": {"yieldBase": 0.78, "moistureChangePct": -22.0, "intrinsicFatChangePct": 0.0, "retnCode": "2301", "breadedRetnCode": "2310"},
                "boil": {"yieldBase": 0.83, "moistureChangePct": -17.0, "intrinsicFatChangePct": 0.0, "retnCode": "2401"},
                "steam": {"yieldBase": 0.83, "moistureChangePct": -17.0, "intrinsicFatChangePct": 0.0, "retnCode": "2401"},
            },
        },
        "fish_fatty": {
            "labelPl": "Ryba tłusta (łosoś / makrela / pstrąg)",
            "foodFatClass": "fatty_meat",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "pan_fry": {"yieldBase": 0.82, "moistureChangePct": -17.0, "intrinsicFatChangePct": -1.0, "retnCode": "2455"},
                "grill": {"yieldBase": 0.82, "moistureChangePct": -17.0, "intrinsicFatChangePct": -1.0, "retnCode": "2455"},
                "air_fryer": {"yieldBase": 0.80, "moistureChangePct": -19.0, "intrinsicFatChangePct": -1.0, "retnCode": "2451"},
                "oven_bake": {"yieldBase": 0.82, "moistureChangePct": -17.0, "intrinsicFatChangePct": -1.0, "retnCode": "2451"},
                "boil": {"yieldBase": 0.86, "moistureChangePct": -13.0, "intrinsicFatChangePct": -1.0, "retnCode": "2551"},
                "steam": {"yieldBase": 0.86, "moistureChangePct": -13.0, "intrinsicFatChangePct": -1.0, "retnCode": "2551"},
            },
        },
        "potato": {
            "labelPl": "Ziemniaki / frytki",
            "foodFatClass": "potato",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "pan_fry": {"yieldBase": 0.75, "moistureChangePct": -25.0, "intrinsicFatChangePct": 0.0, "retnCode": "3315"},
                "grill": {"yieldBase": 0.80, "moistureChangePct": -20.0, "intrinsicFatChangePct": 0.0, "retnCode": "3301"},
                "air_fryer": {"yieldBase": 0.75, "moistureChangePct": -25.0, "intrinsicFatChangePct": 0.0, "retnCode": "3301"},
                "oven_bake": {"yieldBase": 0.83, "moistureChangePct": -17.0, "intrinsicFatChangePct": 0.0, "retnCode": "3301"},
                "boil": {"yieldBase": 0.95, "moistureChangePct": -5.0, "intrinsicFatChangePct": 0.0, "retnCode": "3308"},
                "steam": {"yieldBase": 0.97, "moistureChangePct": -3.0, "intrinsicFatChangePct": 0.0, "retnCode": "3308"},
            },
        },
        "rice_white": {
            "labelPl": "Ryż biały (suchy -> ugotowany)",
            "foodFatClass": "grain",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "boil": {"yieldBase": 2.80, "moistureChangePct": 180.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "steam": {"yieldBase": 2.75, "moistureChangePct": 175.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "pan_fry": {"yieldBase": 2.50, "moistureChangePct": 150.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "oven_bake": {"yieldBase": 2.60, "moistureChangePct": 160.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "air_fryer": {"yieldBase": 2.50, "moistureChangePct": 150.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "grill": {"yieldBase": 2.50, "moistureChangePct": 150.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
            },
        },
        "rice_brown": {
            "labelPl": "Ryż brązowy (suchy -> ugotowany)",
            "foodFatClass": "grain",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "boil": {"yieldBase": 2.60, "moistureChangePct": 160.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "steam": {"yieldBase": 2.55, "moistureChangePct": 155.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "pan_fry": {"yieldBase": 2.40, "moistureChangePct": 140.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "oven_bake": {"yieldBase": 2.50, "moistureChangePct": 150.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "air_fryer": {"yieldBase": 2.40, "moistureChangePct": 140.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "grill": {"yieldBase": 2.40, "moistureChangePct": 140.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
            },
        },
        "pasta": {
            "labelPl": "Makaron (suchy -> ugotowany)",
            "foodFatClass": "grain",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "boil": {"yieldBase": 2.35, "moistureChangePct": 135.0, "intrinsicFatChangePct": 0.0, "retnCode": "381"},
                "steam": {"yieldBase": 2.35, "moistureChangePct": 135.0, "intrinsicFatChangePct": 0.0, "retnCode": "381"},
                "pan_fry": {"yieldBase": 2.25, "moistureChangePct": 125.0, "intrinsicFatChangePct": 0.0, "retnCode": "381"},
                "oven_bake": {"yieldBase": 2.25, "moistureChangePct": 125.0, "intrinsicFatChangePct": 0.0, "retnCode": "381"},
                "air_fryer": {"yieldBase": 2.20, "moistureChangePct": 120.0, "intrinsicFatChangePct": 0.0, "retnCode": "381"},
                "grill": {"yieldBase": 2.20, "moistureChangePct": 120.0, "intrinsicFatChangePct": 0.0, "retnCode": "381"},
            },
        },
        "groats_buckwheat": {
            "labelPl": "Kasza gryczana (sucha -> ugotowana)",
            "foodFatClass": "grain",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "boil": {"yieldBase": 2.70, "moistureChangePct": 170.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "steam": {"yieldBase": 2.70, "moistureChangePct": 170.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "pan_fry": {"yieldBase": 2.50, "moistureChangePct": 150.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "oven_bake": {"yieldBase": 2.60, "moistureChangePct": 160.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "air_fryer": {"yieldBase": 2.50, "moistureChangePct": 150.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "grill": {"yieldBase": 2.50, "moistureChangePct": 150.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
            },
        },
        "groats_barley": {
            "labelPl": "Kasza jęczmienna / pęczak (sucha -> ugotowana)",
            "foodFatClass": "grain",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "boil": {"yieldBase": 2.85, "moistureChangePct": 185.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "steam": {"yieldBase": 2.85, "moistureChangePct": 185.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "pan_fry": {"yieldBase": 2.65, "moistureChangePct": 165.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "oven_bake": {"yieldBase": 2.75, "moistureChangePct": 175.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "air_fryer": {"yieldBase": 2.65, "moistureChangePct": 165.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "grill": {"yieldBase": 2.65, "moistureChangePct": 165.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
            },
        },
        "groats_millet": {
            "labelPl": "Kasza jaglana (sucha -> ugotowana)",
            "foodFatClass": "grain",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "boil": {"yieldBase": 3.15, "moistureChangePct": 215.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "steam": {"yieldBase": 3.10, "moistureChangePct": 210.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "pan_fry": {"yieldBase": 2.90, "moistureChangePct": 190.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "oven_bake": {"yieldBase": 3.00, "moistureChangePct": 200.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "air_fryer": {"yieldBase": 2.90, "moistureChangePct": 190.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "grill": {"yieldBase": 2.90, "moistureChangePct": 190.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
            },
        },
        "oats": {
            "labelPl": "Płatki owsiane (suche -> owsianka)",
            "foodFatClass": "grain",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "boil": {"yieldBase": 3.50, "moistureChangePct": 250.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "steam": {"yieldBase": 3.30, "moistureChangePct": 230.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "pan_fry": {"yieldBase": 2.50, "moistureChangePct": 150.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "oven_bake": {"yieldBase": 2.50, "moistureChangePct": 150.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "air_fryer": {"yieldBase": 2.50, "moistureChangePct": 150.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
                "grill": {"yieldBase": 2.50, "moistureChangePct": 150.0, "intrinsicFatChangePct": 0.0, "retnCode": "432"},
            },
        },
        "veg_firm": {
            "labelPl": "Warzywa twarde (brokuł / marchew / papryka / pomidor)",
            "foodFatClass": "vegetable",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "boil": {"yieldBase": 0.95, "moistureChangePct": -5.0, "intrinsicFatChangePct": 0.0, "retnCode": "3455"},
                "steam": {"yieldBase": 0.97, "moistureChangePct": -3.0, "intrinsicFatChangePct": 0.0, "retnCode": "3464"},
                "oven_bake": {"yieldBase": 0.75, "moistureChangePct": -25.0, "intrinsicFatChangePct": 0.0, "retnCode": "3451"},
                "air_fryer": {"yieldBase": 0.75, "moistureChangePct": -25.0, "intrinsicFatChangePct": 0.0, "retnCode": "3451"},
                "pan_fry": {"yieldBase": 0.82, "moistureChangePct": -18.0, "intrinsicFatChangePct": 0.0, "retnCode": "3451"},
                "grill": {"yieldBase": 0.78, "moistureChangePct": -22.0, "intrinsicFatChangePct": 0.0, "retnCode": "3451"},
            },
        },
        "veg_leafy": {
            "labelPl": "Warzywa liściaste (szpinak / jarmuż)",
            "foodFatClass": "vegetable",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "boil": {"yieldBase": 0.80, "moistureChangePct": -20.0, "intrinsicFatChangePct": 0.0, "retnCode": "3005"},
                "steam": {"yieldBase": 0.85, "moistureChangePct": -15.0, "intrinsicFatChangePct": 0.0, "retnCode": "3005"},
                "pan_fry": {"yieldBase": 0.70, "moistureChangePct": -30.0, "intrinsicFatChangePct": 0.0, "retnCode": "3015"},
                "oven_bake": {"yieldBase": 0.70, "moistureChangePct": -30.0, "intrinsicFatChangePct": 0.0, "retnCode": "3015"},
                "air_fryer": {"yieldBase": 0.70, "moistureChangePct": -30.0, "intrinsicFatChangePct": 0.0, "retnCode": "3015"},
                "grill": {"yieldBase": 0.72, "moistureChangePct": -28.0, "intrinsicFatChangePct": 0.0, "retnCode": "3015"},
            },
        },
        "eggs": {
            "labelPl": "Jajka kurze",
            "foodFatClass": "lean_meat",
            "supportsDoneness": False,
            "boneRefusePct": 0.0,
            "methods": {
                "boil": {"yieldBase": 0.98, "moistureChangePct": -2.0, "intrinsicFatChangePct": 0.0, "retnCode": egg_retn_boil},
                "steam": {"yieldBase": 0.98, "moistureChangePct": -2.0, "intrinsicFatChangePct": 0.0, "retnCode": egg_retn_boil},
                "pan_fry": {"yieldBase": 0.90, "moistureChangePct": -10.0, "intrinsicFatChangePct": 0.0, "retnCode": egg_retn_fry},
                "oven_bake": {"yieldBase": 0.88, "moistureChangePct": -12.0, "intrinsicFatChangePct": 0.0, "retnCode": egg_retn_fry},
                "air_fryer": {"yieldBase": 0.90, "moistureChangePct": -10.0, "intrinsicFatChangePct": 0.0, "retnCode": egg_retn_fry},
                "grill": {"yieldBase": 0.88, "moistureChangePct": -12.0, "intrinsicFatChangePct": 0.0, "retnCode": egg_retn_fry},
            },
        },
    }

    return {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sources": {
            "usdaRetentionRel6": {
                "url": FIGSHARE_RETENTION_REL6_URL,
                "rowsParsed": retention_rows_parsed,
                "uniqueCodes": retention_unique_codes,
            },
            "usdaCookingYieldsRel2": {
                "url": yields_url,
                "rowsParsed": yields_rows_parsed,
            },
            "usdaSrLegacy": "FoodData_Central_sr_legacy_food_json_2021-10-28.zip",
        },
        "yieldFactors": yield_factors,
        "fatAbsorption": {
            "dryMethods": ["none", "boil", "steam", "grill", "oven_bake"],
            "sprayFraction": 0.01,
            "sprayCapGPerServing": 3.0,
            "panFryUnbreaded": {
                "lean_meat": 0.03,
                "fatty_meat": 0.015,
                "potato": 0.04,
                "vegetable": 0.04,
                "grain": 0.02,
                "default": 0.03,
            },
            "panFryBreaded": 0.08,
            "airFryerNoFat": 0.0,
            "airFryerWithFat": 0.015,
            "airFryerBreadedWithFat": 0.02,
            "ovenBakeWithFat": 0.015,
            "customFatPanEfficiency": 0.65,
        },
        "cookingFats": {
            "none": {
                "labelPl": "Bez tłuszczu",
                "usdaFdcId": None,
                "solidsFraction": 0.0,
                "per_100g": {
                    "kcal": 0, "protein_g": 0, "carbs_g": 0, "sugars_g": 0,
                    "fiber_g": 0, "fat_g": 0, "saturated_fat_g": 0, "salt_g": 0,
                },
                "micronutrients": {},
            },
            "oil": {
                "labelPl": "Olej rzepakowy",
                "usdaFdcId": 172336,
                "solidsFraction": 1.0,
                "per_100g": oil_p,
                "micronutrients": oil_m,
            },
            "olive_oil": {
                "labelPl": "Oliwa z oliwek",
                "usdaFdcId": 171413,
                "solidsFraction": 1.0,
                "per_100g": olive_p,
                "micronutrients": olive_m,
            },
            "butter": {
                "labelPl": "Masło 82%",
                "usdaFdcId": 173430,
                "solidsFraction": 0.82,
                "per_100g": butter_p,
                "micronutrients": butter_m,
            },
            "lard": {
                "labelPl": "Smalec",
                "usdaFdcId": 171401,
                "solidsFraction": 1.0,
                "per_100g": lard_p,
                "micronutrients": lard_m,
            },
            "spray": {
                "labelPl": "Olej w sprayu",
                "usdaFdcId": 172336,
                "solidsFraction": 1.0,
                "per_100g": oil_p,
                "micronutrients": oil_m,
            },
        },
        "breading": {
            "labelPl": "Panierka klasyczna (mąka + jajko + bułka tarta)",
            "rawPickupFraction": 0.35,
            "cookedCrustFactor": 0.25,
            "oilAbsorptionFraction": 0.08,
            "components": [
                {
                    "id": "wheat_flour",
                    "labelPl": "Mąka pszenna",
                    "rawUptakeFraction": 0.05,
                    "usdaFdcId": 169761,
                    "per_100g": flour_p,
                    "micronutrients": flour_m,
                },
                {
                    "id": "whole_egg",
                    "labelPl": "Jajko całe",
                    "rawUptakeFraction": 0.15,
                    "usdaFdcId": 171287,
                    "per_100g": egg_p,
                    "micronutrients": egg_m,
                },
                {
                    "id": "dry_breadcrumbs",
                    "labelPl": "Bułka tarta",
                    "rawUptakeFraction": 0.15,
                    "usdaFdcId": 174928,
                    "per_100g": crumbs_p,
                    "micronutrients": crumbs_m,
                },
            ],
        },
        "retentionFactors": retention_factors,
        "unlistedNutrientRetentionDefaults": {
            "dry_or_fry": {
                "vitamin_d_ug": 0.92, "vitamin_e_mg": 0.85, "vitamin_k_ug": 0.95,
                "vitamin_b5_mg": 0.80, "vitamin_b7_ug": 0.90, "selenium_ug": 0.95,
            },
            "boil_drained": {
                "vitamin_d_ug": 0.90, "vitamin_e_mg": 0.90, "vitamin_k_ug": 0.90,
                "vitamin_b5_mg": 0.70, "vitamin_b7_ug": 0.80, "selenium_ug": 0.90,
            },
            "steam": {
                "vitamin_d_ug": 0.95, "vitamin_e_mg": 0.92, "vitamin_k_ug": 0.95,
                "vitamin_b5_mg": 0.85, "vitamin_b7_ug": 0.90, "selenium_ug": 0.95,
            },
        },
        "usdaMeatYieldsRel2": yields_rel2,
    }


def compute_category_profiles(records: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute median micronutrient profiles across the 25 USDA SR Legacy categories."""
    by_cat: dict[str, list[dict[str, Any]]] = {}
    for rec in records:
        if rec.get("_etl_dataset") != "usda_sr_legacy":
            continue
        cat = rec.get("_etl_usda_category") or "Other"
        by_cat.setdefault(cat, []).append(rec)

    profiles: dict[str, Any] = {}
    for cat, items in sorted(by_cat.items()):
        micros: dict[str, int | float] = {}
        for k in MICRO_KEYS:
            vals = [float(it["micronutrients"][k]) for it in items if k in it["micronutrients"]]
            if len(vals) >= 3:
                med = statistics.median(vals)
                if k == "caffeine_mg":
                    med = med if med > 0 else 0.0
                micros[k] = clean_num(med, MICRO_PRECISION[k])
        profiles[cat] = {
            "sampleCount": len(items),
            "micronutrients": micros,
        }

    # Global fallback
    global_micros: dict[str, int | float] = {}
    sr_items = [r for r in records if r.get("_etl_dataset") == "usda_sr_legacy"]
    for k in MICRO_KEYS:
        vals = [float(it["micronutrients"][k]) for it in sr_items if k in it["micronutrients"]]
        if vals:
            med = 0.0 if k == "caffeine_mg" else statistics.median(vals)
            global_micros[k] = clean_num(med, MICRO_PRECISION[k])
    profiles["_global_default"] = {
        "sampleCount": len(sr_items),
        "micronutrients": global_micros,
    }

    return {
        "schemaVersion": SCHEMA_VERSION,
        "source": "USDA SR Legacy (2021-10-28) + Foundation Biotin backfill",
        "categoryCount": len(by_cat),
        "profiles": profiles,
    }


def run_usda_etl(
    cache_dir: Path,
    config_path: Path,
    out_products_path: Path,
    out_profiles_path: Path,
    out_culinary_path: Path,
) -> dict[str, Any]:
    t0 = time.monotonic()
    cfg = json.loads(config_path.read_text(encoding="utf-8"))
    usda_to_canonical = cfg["usda_to_canonical"]
    staple_by_fdc = {int(s["fdcId"]): s for s in cfg["polish_staple_aliases"]}

    raw_dir = cache_dir / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)

    print("[usda] Downloading USDA SR Legacy ZIP...", file=sys.stderr)
    sr_zip_bytes = download_with_cache(
        [USDA_SR_LEGACY_URL],
        raw_dir / "usda_sr_legacy_2021-10-28.zip",
        user_agent=UA_USDA_BROWSER,
        min_bytes=5_000_000,
        expect_zip=True,
    )

    print("[usda] Downloading USDA Foundation Foods ZIP...", file=sys.stderr)
    fn_zip_bytes = download_with_cache(
        USDA_FOUNDATION_URLS,
        raw_dir / "usda_foundation_2026-04-30.zip",
        user_agent=UA_USDA_BROWSER,
        min_bytes=100_000,
        expect_zip=True,
    )

    print("[usda] Downloading USDA Retention Factors Rel. 6 CSV...", file=sys.stderr)
    retn_csv_bytes = download_with_cache(
        [FIGSHARE_RETENTION_REL6_URL],
        raw_dir / "usda_retention_rel6.csv",
        user_agent=UA_FIGSHARE_CLIENT,
        min_bytes=100_000,
        expect_zip=False,
    )

    print("[usda] Resolving & downloading USDA Meat/Poultry Cooking Yields Rel. 2 CSV...", file=sys.stderr)
    yields_url = resolve_yields_rel2_csv_url(raw_dir)
    yields_csv_bytes = download_with_cache(
        [yields_url, FIGSHARE_YIELDS_REL2_FALLBACK_URL],
        raw_dir / "usda_cooking_yields_rel2.csv",
        user_agent=UA_FIGSHARE_CLIENT,
        min_bytes=5_000,
        expect_zip=False,
    )

    # Parse SR Legacy JSON
    print("[usda] Parsing SR Legacy JSON...", file=sys.stderr)
    with zipfile.ZipFile(io.BytesIO(sr_zip_bytes)) as zf:
        json_names = [n for n in zf.namelist() if n.lower().endswith(".json")]
        if not json_names:
            raise RuntimeError("No JSON file inside SR Legacy ZIP")
        sr_payload = json.loads(zf.read(json_names[0]).decode("utf-8"))

    sr_foods_raw = sr_payload.get("SRLegacyFoods") or []
    del sr_payload

    sr_records: list[dict[str, Any]] = []
    sr_by_ndb: dict[int, dict[str, Any]] = {}
    sr_by_fdc: dict[int, dict[str, Any]] = {}
    sr_dropped: dict[str, int] = {}

    for item in sr_foods_raw:
        if not isinstance(item, dict):
            sr_dropped["null_item"] = sr_dropped.get("null_item", 0) + 1
            continue
        rec, drop_reason, _ = parse_usda_food_record(
            item, "usda_sr_legacy", usda_to_canonical, staple_by_fdc
        )
        if rec is None:
            sr_dropped[drop_reason or "unknown"] = sr_dropped.get(drop_reason or "unknown", 0) + 1
            continue
        sr_records.append(rec)
        fdc = int(rec["_etl_fdc_id"])
        sr_by_fdc[fdc] = rec
        ndb = rec.get("_etl_ndb_number")
        if isinstance(ndb, int):
            sr_by_ndb[ndb] = rec
    del sr_foods_raw

    # Verify all 45 curated Polish staples resolved from real USDA SR Legacy
    missing_staples = [fdc for fdc in staple_by_fdc if fdc not in sr_by_fdc]
    if missing_staples:
        raise RuntimeError(f"Curated Polish staple fdcIds missing from SR Legacy: {missing_staples}")

    # Parse Foundation Foods JSON (guarding against the 32 literal null elements!)
    print("[usda] Parsing Foundation Foods JSON...", file=sys.stderr)
    with zipfile.ZipFile(io.BytesIO(fn_zip_bytes)) as zf:
        json_names = [n for n in zf.namelist() if n.lower().endswith(".json")]
        if not json_names:
            raise RuntimeError("No JSON file inside Foundation ZIP")
        fn_payload = json.loads(zf.read(json_names[0]).decode("utf-8"))

    fn_foods_raw = fn_payload.get("FoundationFoods") or []
    del fn_payload

    fn_null_skipped = 0
    fn_overlap_backfilled = 0
    fn_backfilled_fields = 0
    fn_novel_candidates: list[dict[str, Any]] = []
    fn_dropped: dict[str, int] = {}

    for item in fn_foods_raw:
        if not isinstance(item, dict):
            fn_null_skipped += 1
            continue
        ndb = item.get("ndbNumber")
        fdc = item.get("fdcId")
        if isinstance(ndb, int) and ndb in sr_by_ndb:
            # Selective backfill ONLY missing micros on SR Legacy record (never overwrite!)
            target = sr_by_ndb[ndb]
            nmap = extract_nutrient_map(item)
            fn_micros = extract_usda_micros(nmap)
            filled_any = False
            for mk, mv in fn_micros.items():
                if mk not in target["micronutrients"]:
                    target["micronutrients"][mk] = mv
                    fn_backfilled_fields += 1
                    filled_any = True
            if filled_any:
                fn_overlap_backfilled += 1
            continue

        if isinstance(fdc, int) and fdc in sr_by_fdc:
            continue

        rec, drop_reason, _ = parse_usda_food_record(
            item, "usda_foundation", usda_to_canonical, staple_by_fdc
        )
        if rec is None:
            fn_dropped[drop_reason or "unknown"] = fn_dropped.get(drop_reason or "unknown", 0) + 1
            continue
        fn_novel_candidates.append(rec)
    del fn_foods_raw

    # Compute 25 SR Legacy category median profiles (after Foundation biotin backfill)
    profiles_doc = compute_category_profiles(sr_records)
    profiles_map = profiles_doc["profiles"]
    default_profile = profiles_map["_global_default"]["micronutrients"]

    # Backfill missing micros on novel Foundation foods using SR Legacy category medians
    for rec in fn_novel_candidates:
        raw_cat = rec.get("_etl_usda_category") or ""
        cat_micros = (profiles_map.get(raw_cat) or {}).get("micronutrients") or default_profile
        analytical_non_sodium = sum(1 for k in NON_SODIUM_MICRO_KEYS if k in rec["micronutrients"])
        added_any = False
        had_sodium = "sodium_mg" in rec["micronutrients"]
        for k, v in cat_micros.items():
            if k not in rec["micronutrients"]:
                if k == "caffeine_mg" and v == 0:
                    rec["micronutrients"][k] = 0
                else:
                    rec["micronutrients"][k] = v
                added_any = True
        if not had_sodium and "sodium_mg" in rec["micronutrients"]:
            na_val = float(rec["micronutrients"]["sodium_mg"])
            if rec["per_100g"]["salt_g"] == 0 and na_val > 0:
                rec["per_100g"]["salt_g"] = clean_num(min(100.0, na_val / 400.0), 2)
        if analytical_non_sodium >= 8:
            rec["micros_source"] = "label"
        elif analytical_non_sodium >= 1 and added_any:
            rec["micros_source"] = "mixed"
        elif added_any:
            rec["micros_source"] = "estimated"
        else:
            rec["micros_source"] = "label"

    # Also ensure every SR Legacy food has >= 10 populated micros (backfill any sparse SR Legacy records)
    for rec in sr_records:
        if len(rec["micronutrients"]) < 10:
            raw_cat = rec.get("_etl_usda_category") or ""
            cat_micros = (profiles_map.get(raw_cat) or {}).get("micronutrients") or default_profile
            had_sodium = "sodium_mg" in rec["micronutrients"]
            added_any = False
            for k, v in cat_micros.items():
                if k not in rec["micronutrients"]:
                    rec["micronutrients"][k] = v
                    added_any = True
            if added_any:
                rec["micros_source"] = "mixed"
            if not had_sodium and "sodium_mg" in rec["micronutrients"]:
                na_val = float(rec["micronutrients"]["sodium_mg"])
                if rec["per_100g"]["salt_g"] == 0 and na_val > 0:
                    rec["per_100g"]["salt_g"] = clean_num(min(100.0, na_val / 400.0), 2)

    all_products = sr_records + fn_novel_candidates

    # Parse USDA Culinary Physics CSVs and build culinary-reference.json
    retention_factors, retn_rows, retn_unique = parse_retention_rel6_csv(retn_csv_bytes)
    yields_rel2, yields_rows = parse_cooking_yields_rel2_csv(yields_csv_bytes)
    culinary_ref = build_culinary_reference(
        sr_by_fdc=sr_by_fdc,
        retention_factors=retention_factors,
        retention_rows_parsed=retn_rows,
        retention_unique_codes=retn_unique,
        yields_rel2=yields_rel2,
        yields_rows_parsed=yields_rows,
        yields_url=yields_url,
    )

    # Write intermediate outputs
    out_products_path.parent.mkdir(parents=True, exist_ok=True)
    with out_products_path.open("w", encoding="utf-8") as fh:
        for rec in all_products:
            fh.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n")

    out_profiles_path.parent.mkdir(parents=True, exist_ok=True)
    out_profiles_path.write_text(
        json.dumps(profiles_doc, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    out_culinary_path.parent.mkdir(parents=True, exist_ok=True)
    out_culinary_path.write_text(
        json.dumps(culinary_ref, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    elapsed = round(time.monotonic() - t0, 2)
    stats = {
        "elapsed_seconds": elapsed,
        "sr_legacy_kept": len(sr_records),
        "sr_legacy_dropped": sr_dropped,
        "foundation_null_skipped": fn_null_skipped,
        "foundation_overlap_backfilled": fn_overlap_backfilled,
        "foundation_backfilled_fields": fn_backfilled_fields,
        "foundation_novel_kept": len(fn_novel_candidates),
        "foundation_dropped": fn_dropped,
        "total_usda_products": len(all_products),
        "category_profiles_count": profiles_doc["categoryCount"],
        "polish_staples_verified": len(staple_by_fdc),
        "retention_rows_parsed": retn_rows,
        "retention_codes_exported": len(retention_factors),
        "yields_rel2_rows_parsed": yields_rows,
        "culinary_ref_bytes": out_culinary_path.stat().st_size,
    }
    print(
        f"[usda] Done in {elapsed}s: SR Legacy={len(sr_records)}, "
        f"Foundation novel={len(fn_novel_candidates)} (nulls skipped={fn_null_skipped}, "
        f"overlaps backfilled={fn_overlap_backfilled}), "
        f"Retention codes={len(retention_factors)}, Yields rows={yields_rows}, "
        f"culinary_ref={stats['culinary_ref_bytes']} B",
        file=sys.stderr,
    )
    return stats


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch & normalize USDA FDC + Culinary Reference")
    parser.add_argument("--cache-dir", type=Path, default=Path(".etl_cache"))
    parser.add_argument("--config", type=Path, default=Path("etl/config/usda_category_map.json"))
    parser.add_argument("--out-products", type=Path, default=Path(".etl_cache/usda_foods.ndjson"))
    parser.add_argument(
        "--out-profiles", type=Path, default=Path(".etl_cache/usda_category_profiles.json")
    )
    parser.add_argument(
        "--out-culinary", type=Path, default=Path(".etl_cache/culinary_reference_raw.json")
    )
    args = parser.parse_args()

    stats = run_usda_etl(
        cache_dir=args.cache_dir,
        config_path=args.config,
        out_products_path=args.out_products,
        out_profiles_path=args.out_profiles,
        out_culinary_path=args.out_culinary,
    )
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
