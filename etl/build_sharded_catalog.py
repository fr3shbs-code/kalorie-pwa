#!/usr/bin/env python3
"""Build the 4-layer sharded nutrition catalog (public/catalog/) from cleaned USDA + OFF PL data.

Emits:
  - public/catalog/catalog-manifest.json
  - public/catalog/culinary-reference.json
  - public/catalog/search/idx_*.json  (adaptive 1/2/3-letter prefix bin-packed, <= 320 KB)
  - public/catalog/details/d_*.json   (deterministic full CatalogProduct chunks, <= 320 KB)
  - public/catalog/ean/e_*.json       (disjoint EAN prefix lookup shards, <= 300 KB)

NEVER generates any monolithic database.json. Python 3.12 stdlib ONLY.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from etl.common import (
    CANONICAL_CHAINS,
    COOKING_CATEGORIES,
    FOOD_CATEGORIES,
    HARD_SHARD_BYTES,
    MICRO_KEYS,
    NON_SODIUM_MICRO_KEYS,
    SCHEMA_VERSION,
    TARGET_EAN_SHARD_BYTES,
    TARGET_SHARD_BYTES,
    clean_num,
    first_token,
    fold_polish,
    prefix_at,
    serialize_compact_utf8,
    sha256_bytes,
)

# Words indicating a retail OFF food is already cooked/cured/prepared (not raw-cookable)
OFF_NOT_RAW_RE = re.compile(
    r"\b(wedzon\w*|gotowan\w*|pieczon\w*|smazon\w*|grillowan\w*|parowk\w*|kielbas\w*|"
    r"szynk\w*|pasztet\w*|konserw\w*|marynowan\w*|panierowan\w*|chips\w*|chrupk\w*|"
    r"salatk\w*|zup\w*|danie|kanapk\w*|burger\w*|nuggets|kotlet\w*|kabanos\w*|salami|"
    r"boczek|smoked|cooked|roasted|baked|fried|boiled|grilled|canned|ready|instant)\b",
    re.IGNORECASE,
)

# Lightweight Polish name fallback ONLY when OFF categories_tags didn't match any rule
PL_NAME_FALLBACK_RULES: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"\b(drozdzowk\w*|bulk\w*|chleb\w*|bagietk\w*|rogal\w*|paczek|paczki|kajzerk\w*|croissant)\b"), "bakery", "Baked Products"),
    (re.compile(r"\b(mleko|jogurt\w*|kefir\w*|maslank\w*|serek|ser\b|twarog\w*|smietan\w*|skyr|mozzarella|gouda)\b"), "dairy", "Dairy and Egg Products"),
    (re.compile(r"\b(szynk\w*|kielbas\w*|parowk\w*|kabanos\w*|salami|pasztet\w*|boczek|wedlin\w*|poledwic\w*)\b"), "meat_processed", "Sausages and Luncheon Meats"),
    (re.compile(r"\b(kurczak\w*|indyk\w*|drob\w*)\b"), "poultry", "Poultry Products"),
    (re.compile(r"\b(wolow\w*|rostbef\w*|antrykot\w*)\b"), "beef", "Beef Products"),
    (re.compile(r"\b(wieprzow\w*|schab\w*|karkowk\w*)\b"), "pork", "Pork Products"),
    (re.compile(r"\b(losos\w*|dorsz\w*|tunczyk\w*|makrel\w*|sledz\w*|ryb\w*)\b"), "fish", "Finfish and Shellfish Products"),
    (re.compile(r"\b(maslo|margaryn\w*|olej\w*|oliw\w*|smalec)\b"), "fats_oils", "Fats and Oils"),
    (re.compile(r"\b(makaron\w*|ryz\w*|kasz\w*|platki|owsian\w*|musli|granola|maka)\b"), "grains_rice_pasta", "Cereal Grains and Pasta"),
    (re.compile(r"\b(ziemniak\w*|frytk\w*)\b"), "potatoes", "Vegetables and Vegetable Products"),
    (re.compile(r"\b(czekolad\w*|ciastk\w*|baton\w*|wafel\w*|wafle|chips\w*|chrupk\w*|lody|zelki|cukierk\w*|krem|dzem|miod)\b"), "sweets_snacks", "Sweets"),
    (re.compile(r"\b(wod\w*|sok\w*|napoj\w*|nektar\w*|herbata|herbat\w*|kaw\w*|piwo|wino|cola|oranżad\w*|oranzad\w*|energetyk)\b"), "beverages", "Beverages"),
    (re.compile(r"\b(sos\w*|ketchup|majonez|musztard\w*|przypraw\w*|ocet|bulion)\b"), "condiments", "Soups, Sauces, and Gravies"),
    (re.compile(r"\b(pizz\w*|pierog\w*|zup\w*|salatk\w*|kanapk\w*|wrap\w*|danie|obiad)\b"), "ready_meals", "Meals, Entrees, and Side Dishes"),
    (re.compile(r"\b(orzech\w*|migdal\w*|pestk\w*|nasion\w*|fasol\w*|soczewic\w*|ciecierzyc\w*|tofu|hummus)\b"), "legumes_nuts", "Legumes and Legume Products"),
]

# Multi-posting search index token selection constants
CHAIN_BRAND_HEADS: frozenset[str] = frozenset(
    {"biedronka", "lidl", "zabka", "kaufland", "intermarche", "auchan", "dino", "carrefour"}
)

SHORT_FOOD_NOUNS: frozenset[str] = frozenset({"ser", "ryz", "udo", "sos", "sok", "mix", "jaj"})

SECONDARY_STOPWORDS: frozenset[str] = frozenset(
    {
        "z", "ze", "w", "we", "na", "do", "od", "po", "bez", "dla", "i", "a", "o", "u",
        "of", "with", "and", "the", "in", "de", "la", "le", "aux", "du", "mit", "und",
        "bio", "eko", "fit", "pro", "light", "zero", "mini", "max", "xxl", "raw",
        "fresh", "natural", "extra", "classic", "premium", "smak", "smaku", "smakiem",
        "naturalny", "naturalna", "naturalne", "klasyczny", "klasyczna", "klasyczne",
        "oryginalny", "tradycyjny", "domowy", "wiejski", "polski", "polska", "polskie",
        "duzy", "duza", "maly", "mala", "nowy", "nowa", "super", "mega", "plus",
        "bezglutenowy", "bezglutenowa", "bezglutenowe", "proteinowy", "proteinowa",
        "wysokobialkowy", "wysokobialkowa", "dodatku", "cukru", "tluszczu", "laktozy",
        "cooked", "frozen", "canned", "dried", "sweetened", "unsweetened", "plain",
        "whole", "skim", "reduced", "low", "fat", "free", "added", "salt", "water",
        "oil", "sauce", "style", "prepared", "commercially", "enriched", "unenriched",
        "fortified", "regular", "original", "flavored", "sweet", "sour", "separable",
        "lean", "only", "trimmed", "meat", "skin", "roasted", "broiled", "braised",
        "stewed", "simmered", "baked", "fried", "boiled", "grilled", "ground", "choice",
        "select", "grade", "usda", "drained", "solids", "without", "from", "recipe",
        "broilers", "fryers", "all", "grades", "bone", "boneless", "skinless", "fresh",
        "white", "dark", "retail", "cuts", "pack", "packed", "canned", "frozen", "unprepared",
    }
)

PRIORITY_FOOD_NOUNS: frozenset[str] = frozenset(
    {
        "piers", "piersi", "kurczak", "kurczaka", "ser", "sera", "zolty", "rostbef",
        "rostbefu", "stek", "steki", "cwiartka", "cwiartki", "udo", "udko", "schab",
        "schabu", "karkowka", "karkowki", "poledwiczka", "poledwiczki", "losos",
        "lososia", "dorsz", "dorsza", "ziemniaki", "ziemniakow", "ryz", "ryzu",
        "makaron", "makaronu", "kasza", "kaszy", "platki", "platkow", "jajko",
        "jajka", "jaja", "maslo", "masla", "oliwa", "oliwy", "olej", "oleju",
        "smalec", "drozdzowka", "drozdzowki", "skyr", "twarog", "twarogu",
        "jogurt", "jogurtu", "mleko", "mleka", "chleb", "chleba", "bulka", "bulki",
        "szynka", "szynki", "kielbasa", "kielbasy", "parowki", "kabanosy", "serek",
        "serka", "pierogi", "salatka", "zupa", "makrela", "tunczyk", "filet",
        "filety", "indyk", "indyka", "wolowy", "wolowe", "wieprzowy", "wieprzowe",
    }
)

RAW_MEAT_CATEGORIES: frozenset[str] = frozenset({"beef", "poultry", "pork", "fish"})


def build_nf(
    name: str,
    brand: str | None,
    aliases: list[str],
    store_tags: list[str],
    max_len: int = 160,
) -> str:
    """Build normalized diacritic-folded search string with primary name tokens FIRST and guaranteed brand inclusion."""
    primary_tokens = fold_polish(name).split()
    brand_tokens = fold_polish(brand).split() if brand else []

    # Reserve room for brand tokens when product name is very long
    brand_reserve = min(40, sum(len(t) + 1 for t in brand_tokens)) if brand_tokens else 0
    name_budget = max(40, max_len - brand_reserve)

    out_parts: list[str] = []
    seen: set[str] = set()
    cur_len = 0

    for tok in primary_tokens:
        if not tok or tok in seen:
            continue
        add_len = len(tok) + (1 if out_parts else 0)
        if out_parts and cur_len + add_len > name_budget:
            break
        seen.add(tok)
        out_parts.append(tok)
        cur_len += add_len

    extras: list[str] = []
    if brand:
        extras.append(brand)
    extras.extend(aliases)
    extras.extend(store_tags)

    for src in extras:
        for tok in fold_polish(src).split():
            if not tok or tok in seen:
                continue
            add_len = len(tok) + (1 if out_parts else 0)
            if out_parts and cur_len + add_len > max_len:
                continue
            seen.add(tok)
            out_parts.append(tok)
            cur_len += add_len

    return " ".join(out_parts) if out_parts else "0"


def classify_off_record(
    rec: dict[str, Any],
    off_rules: list[dict[str, Any]],
) -> tuple[str, str, str, bool]:
    """Map OFF record tags + name to (FoodCategory, CookingCategory, usda_category, is_raw_cookable)."""
    tags = set(rec.get("off_categories_tags") or [])
    main_cat = (rec.get("main_category") or "").strip().lower()
    if main_cat:
        tags.add(main_cat)
    folded_name = fold_polish(rec["name"])

    matched_cat = "other"
    matched_cook = "non_cookable"
    matched_usda = "Meals, Entrees, and Side Dishes"
    cookable_if_raw = False
    found_rule = False

    if tags:
        for rule in off_rules:
            patterns = rule["patterns"]
            hit = False
            for t in tags:
                for p in patterns:
                    if t == p or p in t:
                        hit = True
                        break
                if hit:
                    break
            if hit:
                matched_cat = rule["category"]
                matched_cook = rule["cooking_category"]
                matched_usda = rule["usda_category"]
                cookable_if_raw = bool(rule.get("cookable_if_raw", False))
                found_rule = True
                break

    salt_g = float((rec.get("per_100g") or {}).get("salt_g") or 0.0)

    if not found_rule:
        for rx, cat, usda_cat in PL_NAME_FALLBACK_RULES:
            if rx.search(folded_name):
                matched_cat = cat
                matched_usda = usda_cat
                matched_cook = "non_cookable"
                cookable_if_raw = False
                if not OFF_NOT_RAW_RE.search(folded_name) and salt_g <= 1.2:
                    if cat == "beef" and re.search(r"\b(stek\w*|rostbef\w*|antrykot\w*)\b", folded_name):
                        matched_cook = "beef_steak"
                        cookable_if_raw = True
                    elif cat == "poultry" and re.search(r"\b(filet\w*|piers\w*|udo|udk\w*|cwiartk\w*)\b", folded_name):
                        matched_cook = "poultry_breast"
                        cookable_if_raw = True
                    elif cat == "pork" and re.search(r"\b(schab\w*|karkowk\w*|poledwiczk\w*)\b", folded_name):
                        matched_cook = "pork_loin"
                        cookable_if_raw = True
                break

    # Guard: cured/deli meats with high salt (> 1.2 g/100g) are NOT raw-cookable
    is_cured_meat = matched_cat in RAW_MEAT_CATEGORIES and salt_g > 1.2

    # Refine poultry / pork / groats / rice cooking category if cookable
    if cookable_if_raw and not OFF_NOT_RAW_RE.search(folded_name) and not is_cured_meat:
        if matched_cat == "poultry" and any(w in folded_name for w in ("udo", "udk", "cwiartk", "podudzi", "palk", "skrzydel")):
            matched_cook = "poultry_thigh_quarter"
        elif matched_cat == "pork":
            if "poledwiczk" in folded_name:
                matched_cook = "pork_tenderloin"
            elif "karkowk" in folded_name or "lopatk" in folded_name:
                matched_cook = "pork_shoulder"
        elif matched_cat == "grains_rice_pasta":
            if "brazow" in folded_name and "ryz" in folded_name:
                matched_cook = "rice_brown"
            elif "jeczmien" in folded_name or "peczak" in folded_name:
                matched_cook = "groats_barley"
            elif "jaglan" in folded_name:
                matched_cook = "groats_millet"
        is_raw_cookable = matched_cook != "non_cookable"
    else:
        is_raw_cookable = False
        matched_cook = "non_cookable"

    assert matched_cat in FOOD_CATEGORIES
    assert matched_cook in COOKING_CATEGORIES
    return matched_cat, matched_cook, matched_usda, is_raw_cookable


def enrich_off_to_catalog_product(
    raw: dict[str, Any],
    off_rules: list[dict[str, Any]],
    canonical_to_usda: dict[str, str],
    profiles_map: dict[str, Any],
) -> tuple[dict[str, Any], list[str]]:
    category, cooking_category, usda_cat, is_raw_cookable = classify_off_record(raw, off_rules)
    default_profile = profiles_map["_global_default"]["micronutrients"]
    fallback_usda = canonical_to_usda.get(category, "Meals, Entrees, and Side Dishes")
    cat_profile = (
        (profiles_map.get(usda_cat) or {}).get("micronutrients")
        or (profiles_map.get(fallback_usda) or {}).get("micronutrients")
        or default_profile
    )

    label_micros: dict[str, int | float] = dict(raw.get("label_micronutrients") or {})
    label_non_sodium = sum(1 for k in NON_SODIUM_MICRO_KEYS if k in label_micros)
    per_100g = dict(raw["per_100g"])
    salt_explicit = bool(raw.get("salt_explicit", False))

    merged_micros: dict[str, int | float] = {}
    for k in MICRO_KEYS:
        if k in label_micros and label_micros[k] is not None:
            merged_micros[k] = label_micros[k]
        elif k in cat_profile and cat_profile[k] is not None:
            if k == "caffeine_mg":
                merged_micros[k] = 0
            else:
                merged_micros[k] = cat_profile[k]

    # Strict salt_g <-> sodium_mg consistency:
    # - Explicit 0g salt on label -> keep sodium_mg = 0 (never overwrite with imputed category sodium!)
    # - Missing salt/sodium on label -> sync imputed sodium_mg back to per_100g.salt_g
    if salt_explicit:
        salt_val = float(per_100g.get("salt_g") or 0.0)
        if salt_val == 0.0:
            merged_micros["sodium_mg"] = 0
        elif float(merged_micros.get("sodium_mg") or 0.0) == 0.0:
            merged_micros["sodium_mg"] = clean_num(min(40000.0, salt_val * 400.0), 1)
    else:
        na_imputed = float(merged_micros.get("sodium_mg") or 0.0)
        per_100g["salt_g"] = clean_num(min(100.0, na_imputed / 400.0), 2)

    if label_non_sodium >= 8:
        micros_source = "label"
    elif label_non_sodium >= 1:
        micros_source = "mixed"
    else:
        micros_source = "estimated"

    portions = list(raw.get("common_portions") or [])[:6]
    if not portions:
        u = raw.get("default_unit", "g")
        portions = [{"label": f"100 {u}", "grams": 100, "unit": u}]

    pid = raw["product_id"]
    store_tags = list(raw.get("store_tags") or [])
    primary_store = store_tags[0] if store_tags else None
    pkg_w = raw.get("package_weight_g")
    if pkg_w is not None and float(pkg_w) <= 0:
        pkg_w = None

    product = {
        "product_id": pid,
        "id": pid,
        "ean": raw.get("ean"),
        "name": raw["name"],
        "brand": raw.get("brand") or None,
        "store": primary_store,
        "store_tags": store_tags,
        "category": category,
        "cooking_category": cooking_category,
        "package_weight_g": clean_num(float(pkg_w), 1) if pkg_w is not None else None,
        "last_known_price_pln": None,
        "per_100g": per_100g,
        "micronutrients": merged_micros,
        "micros_source": micros_source,
        "common_portions": portions,
        "source": "openfoodfacts",
        "is_raw_cookable": is_raw_cookable,
        "default_unit": raw.get("default_unit", "g"),
    }
    return product, []


def strip_usda_internal_fields(raw: dict[str, Any]) -> tuple[dict[str, Any], list[str], str]:
    aliases = list(raw.get("_etl_aliases") or [])
    dataset = str(raw.get("_etl_dataset") or "usda_sr_legacy")
    pid = raw["product_id"]
    product = {
        "product_id": pid,
        "id": pid,
        "ean": None,
        "name": raw["name"],
        "brand": None,
        "store": None,
        "store_tags": [],
        "category": raw["category"],
        "cooking_category": raw["cooking_category"],
        "package_weight_g": None,
        "last_known_price_pln": None,
        "per_100g": raw["per_100g"],
        "micronutrients": raw["micronutrients"],
        "micros_source": raw["micros_source"],
        "common_portions": list(raw.get("common_portions") or [])[:6],
        "source": "usda_fdc",
        "is_raw_cookable": bool(raw["is_raw_cookable"]),
        "default_unit": raw.get("default_unit", "g"),
    }
    return product, aliases, dataset


def pack_detail_shards(
    products: list[dict[str, Any]],
    details_dir: Path,
    target_bytes: int,
    hard_bytes: int,
) -> tuple[list[dict[str, Any]], dict[str, str]]:
    """Pack deterministically sorted CatalogProduct records into details/d_NNN.json <= target_bytes."""
    details_dir.mkdir(parents=True, exist_ok=True)
    products_sorted = sorted(products, key=lambda p: p["product_id"])

    metas: list[dict[str, Any]] = []
    product_to_shard: dict[str, str] = {}

    cur_items: dict[str, dict[str, Any]] = {}
    cur_bytes = 2  # "{}"
    shard_idx = 0

    def flush_shard() -> None:
        nonlocal shard_idx, cur_items, cur_bytes
        if not cur_items:
            return
        sid = f"d_{shard_idx:03d}"
        rel_path = f"details/{sid}.json"
        payload = serialize_compact_utf8(cur_items)
        if len(payload) > hard_bytes:
            raise RuntimeError(f"Detail shard {sid} exceeded hard cap: {len(payload)} > {hard_bytes}")
        (details_dir / f"{sid}.json").write_bytes(payload)
        for pid in cur_items:
            product_to_shard[pid] = sid
        metas.append(
            {
                "id": sid,
                "path": rel_path,
                "count": len(cur_items),
                "bytes": len(payload),
                "sha256": sha256_bytes(payload),
            }
        )
        shard_idx += 1
        cur_items = {}
        cur_bytes = 2

    for prod in products_sorted:
        pid = prod["product_id"]
        entry_bytes = len(serialize_compact_utf8(pid)) + 1 + len(serialize_compact_utf8(prod))
        sep = 1 if cur_items else 0
        if cur_items and (cur_bytes + sep + entry_bytes > target_bytes):
            flush_shard()
            sep = 0
        cur_items[pid] = prod
        cur_bytes += sep + entry_bytes

    flush_shard()
    return metas, product_to_shard


def extract_posting_tokens(
    prod: dict[str, Any],
    entry: dict[str, Any],
    aliases: list[str],
) -> list[str]:
    """Extract deduplicated multi-posting routing tokens: Primary Name + Brand + Secondary Food Nouns + PL Aliases."""
    nf_tok_set = set(entry["nf"].split())
    tokens: list[str] = []
    seen: set[str] = set()

    def add_tok(t: str) -> None:
        if t and t in nf_tok_set and t not in seen:
            seen.add(t)
            tokens.append(t)

    # Posting A: Primary name first token (guaranteed in nf)
    name_toks = fold_polish(prod["name"]).split()
    primary = first_token(entry["nf"])
    add_tok(primary)

    # Posting B: Brand first token (+ second/third token for 1-char prefixes like "k-classic" or chain heads like "zabka - dobra karma")
    brand = prod.get("brand")
    if brand:
        btoks = fold_polish(brand).split()
        if btoks:
            add_tok(btoks[0])
            if len(btoks) >= 2 and (len(btoks[0]) == 1 or btoks[0] in CHAIN_BRAND_HEADS):
                add_tok(btoks[1])
                if len(btoks) >= 3 and len(btoks[1]) == 1:
                    add_tok(btoks[2])

    # Posting C: Up to 2 secondary content/food-noun tokens from product name (1 for non-staple English USDA rows)
    is_english_usda = prod.get("source") == "usda_fdc" and not aliases
    sec_limit = 1 if is_english_usda else 2
    priority_cands: list[str] = []
    other_cands: list[str] = []
    for t in name_toks[1:]:
        if not t or t in seen or t not in nf_tok_set or t in SECONDARY_STOPWORDS:
            continue
        if t[0].isdigit():
            continue
        if len(t) < 4 and t not in SHORT_FOOD_NOUNS:
            continue
        if t in PRIORITY_FOOD_NOUNS:
            priority_cands.append(t)
        else:
            other_cands.append(t)

    added_sec = 0
    for cand in priority_cands + other_cands:
        if cand not in seen:
            add_tok(cand)
            added_sec += 1
            if added_sec >= sec_limit:
                break

    # Posting D: Curated Polish USDA staple aliases (skip trailing English USDA description)
    if len(aliases) > 1:
        pl_aliases = aliases[:-1]
        added_al = 0
        for al in pl_aliases:
            atoks = fold_polish(al).split()
            if atoks and atoks[0] in nf_tok_set and atoks[0] not in seen:
                add_tok(atoks[0])
                added_al += 1
                if added_al >= 2:
                    break

    return tokens


def _pred_max_prefix(next_min: str) -> str:
    """Compute tight lexicographic upper bound strictly less than next_min for [a-z0-9] tokens."""
    if not next_min:
        return "zzzz"
    last = next_min[-1]
    head = next_min[:-1]
    if last == "a":
        return head + "9zzzz"
    if "b" <= last <= "z" or "1" <= last <= "9":
        return head + chr(ord(last) - 1) + "zzzz"
    return head + "zzzz"


def _subdivide_search_bucket(
    postings: list[tuple[str, dict[str, Any], int]],
    depth: int,
    target_bytes: int,
    max_depth: int = 4,
) -> list[tuple[str, list[tuple[dict[str, Any], int]]]]:
    """Recursively subdivide oversized multi-posting bucket (depth 2..max_depth), deduping IDs per leaf."""
    grouped: dict[str, list[tuple[str, dict[str, Any], int]]] = {}
    for tok, entry, b_len in postings:
        p = prefix_at(tok, depth)
        grouped.setdefault(p, []).append((tok, entry, b_len))

    leaves: list[tuple[str, list[tuple[dict[str, Any], int]]]] = []
    for p in sorted(grouped.keys()):
        raw_items = grouped[p]
        # Deduplicate entries by ID inside this leaf
        deduped: list[tuple[dict[str, Any], int]] = []
        seen_ids: set[str] = set()
        for _tok, entry, bl in raw_items:
            eid = entry["id"]
            if eid not in seen_ids:
                seen_ids.add(eid)
                deduped.append((entry, bl))
        est_bytes = 2 + sum(bl for _, bl in deduped) + max(0, len(deduped) - 1)
        if est_bytes > target_bytes and depth < max_depth:
            leaves.extend(_subdivide_search_bucket(raw_items, depth + 1, target_bytes, max_depth))
        else:
            leaves.append((p, deduped))
    return leaves


def pack_search_shards(
    search_postings: list[tuple[str, dict[str, Any]]],
    search_dir: Path,
    target_bytes: int,
    hard_bytes: int,
) -> tuple[list[dict[str, Any]], int, int]:
    """Adaptive multi-posting prefix subdivision + adjacent leaf bin-packing (<= 320 KB, disjoint, zero intra-shard dups)."""
    search_dir.mkdir(parents=True, exist_ok=True)
    entry_byte_cache: dict[str, int] = {}
    buckets_1: dict[str, list[tuple[str, dict[str, Any], int]]] = {}

    for tok, entry in search_postings:
        eid = entry["id"]
        b_len = entry_byte_cache.get(eid)
        if b_len is None:
            b_len = len(serialize_compact_utf8(entry))
            entry_byte_cache[eid] = b_len
        k1 = prefix_at(tok, 1)
        buckets_1.setdefault(k1, []).append((tok, entry, b_len))

    metas: list[dict[str, Any]] = []
    seen_leaf_prefixes: set[str] = set()
    total_postings = 0
    actual_max_prefix_len = 1

    def write_search_shard(
        sid: str,
        top_prefix: str,
        prefixes: list[str],
        items: list[dict[str, Any]],
        min_prefix: str,
        max_prefix: str,
    ) -> None:
        nonlocal total_postings, actual_max_prefix_len
        for p in prefixes:
            if p in seen_leaf_prefixes:
                raise RuntimeError(f"Duplicate search prefix {p!r} across shards!")
            seen_leaf_prefixes.add(p)
            if p != "09_" and len(p) > actual_max_prefix_len:
                actual_max_prefix_len = len(p)
        items.sort(key=lambda e: (e["nf"], e["id"]))
        payload = serialize_compact_utf8(items)
        if len(payload) > hard_bytes:
            raise RuntimeError(f"Search shard {sid} exceeded hard cap: {len(payload)} > {hard_bytes}")
        rel_path = f"search/{sid}.json"
        (search_dir / f"{sid}.json").write_bytes(payload)
        total_postings += len(items)
        metas.append(
            {
                "id": sid,
                "path": rel_path,
                "prefix": top_prefix,
                "prefixes": prefixes,
                "minPrefix": min_prefix,
                "maxPrefix": max_prefix,
                "count": len(items),
                "bytes": len(payload),
                "sha256": sha256_bytes(payload),
            }
        )

    for k1 in sorted(buckets_1.keys()):
        bucket = buckets_1[k1]
        # Deduplicate IDs within unsplit letter bucket
        dedup_bucket: list[tuple[dict[str, Any], int]] = []
        seen_k1: set[str] = set()
        for _tok, entry, bl in bucket:
            eid = entry["id"]
            if eid not in seen_k1:
                seen_k1.add(eid)
                dedup_bucket.append((entry, bl))

        est_bytes = 2 + sum(bl for _, bl in dedup_bucket) + max(0, len(dedup_bucket) - 1)
        lo_bound = "0" if k1 == "09" else k1
        hi_bound = "9zzzz" if k1 == "09" else (k1 + "zzzz")
        if est_bytes <= target_bytes:
            write_search_shard(
                f"idx_{k1}",
                k1,
                [k1],
                [e for e, _ in dedup_bucket],
                lo_bound,
                hi_bound,
            )
            continue

        # Subdivide to depth 2..4
        leaves = _subdivide_search_bucket(bucket, depth=2, target_bytes=target_bytes, max_depth=4)

        # Greedily bin-pack adjacent sorted leaves into <= target_bytes shards (deduping IDs within each shard)
        packed_parts: list[tuple[list[str], list[dict[str, Any]]]] = []
        cur_prefixes: list[str] = []
        cur_items: list[dict[str, Any]] = []
        cur_seen_ids: set[str] = set()
        cur_bytes = 2  # "[]"

        for leaf_prefix, leaf_pairs in leaves:
            leaf_total_bytes = sum(bl for _, bl in leaf_pairs) + max(0, len(leaf_pairs) - 1)
            if 2 + leaf_total_bytes > hard_bytes:
                raise RuntimeError(
                    f"Single search leaf {leaf_prefix!r} exceeds hard cap ({2 + leaf_total_bytes} B > {hard_bytes})"
                )
            # Compute incremental bytes for entries not already in cur_items
            new_pairs = [(e, bl) for e, bl in leaf_pairs if e["id"] not in cur_seen_ids]
            add_bytes = sum(bl for _, bl in new_pairs) + len(new_pairs)
            if cur_items and (cur_bytes + add_bytes > target_bytes):
                packed_parts.append((cur_prefixes, cur_items))
                cur_prefixes = []
                cur_items = []
                cur_seen_ids = set()
                cur_bytes = 2
                new_pairs = leaf_pairs

            cur_prefixes.append(leaf_prefix)
            for e, bl in new_pairs:
                sep = 1 if cur_items else 0
                cur_items.append(e)
                cur_seen_ids.add(e["id"])
                cur_bytes += sep + bl

        if cur_items:
            packed_parts.append((cur_prefixes, cur_items))

        # Assign contiguous, gap-free [minPrefix, maxPrefix] ranges across all parts of letter k1
        num_parts = len(packed_parts)
        part_mins: list[str] = []
        for idx, (part_prefixes, _) in enumerate(packed_parts):
            if idx == 0:
                part_mins.append(lo_bound)
            else:
                p0 = part_prefixes[0]
                part_mins.append("0" if p0 == "09_" else p0.rstrip("_"))

        for idx, (part_prefixes, part_items) in enumerate(packed_parts):
            min_p = part_mins[idx]
            max_p = hi_bound if idx == num_parts - 1 else _pred_max_prefix(part_mins[idx + 1])
            sid = f"idx_{k1}" if num_parts == 1 else f"idx_{k1}_{idx + 1:02d}"
            write_search_shard(sid, k1, part_prefixes, part_items, min_p, max_p)

    return metas, total_postings, actual_max_prefix_len


def pack_ean_shards(
    ean_map: dict[str, list[str]],
    ean_dir: Path,
    target_bytes: int,
    hard_bytes: int,
) -> list[dict[str, Any]]:
    """Build strictly disjoint EAN prefix shards guaranteed <= 1 shard per barcode lookup."""
    ean_dir.mkdir(parents=True, exist_ok=True)
    final_buckets: dict[str, dict[str, list[str]]] = {}

    def emit_or_subdivide(prefix: str, items: dict[str, list[str]], next_len: int) -> None:
        payload_len = len(serialize_compact_utf8(items))
        if payload_len <= target_bytes or next_len > 5:
            final_buckets[prefix] = items
            return
        sub: dict[str, dict[str, list[str]]] = {}
        for ean, val in items.items():
            sp = ean[:next_len]
            sub.setdefault(sp, {})[ean] = val
        for sp, sitems in sub.items():
            emit_or_subdivide(sp, sitems, next_len + 1)

    pl_590: dict[str, dict[str, list[str]]] = {}
    non_590_p3: dict[str, dict[str, list[str]]] = {}
    other_bucket: dict[str, list[str]] = {}

    for ean, pair in ean_map.items():
        if ean.startswith("590") and len(ean) >= 4:
            pl_590.setdefault(ean[:4], {})[ean] = pair
        elif len(ean) >= 3:
            non_590_p3.setdefault(ean[:3], {})[ean] = pair
        else:
            other_bucket[ean] = pair

    # 1. Polish 5900..5909 (auto-subdivide to 5 digits if > target_bytes)
    for p4, items in sorted(pl_590.items()):
        emit_or_subdivide(p4, items, 5)

    # 2. Non-590 p3 buckets: promote >= 100 entries or >= 5000 B; others go into e_other
    deferred_p3: dict[str, dict[str, list[str]]] = {}
    for p3, items in sorted(non_590_p3.items()):
        if len(items) >= 100 or len(serialize_compact_utf8(items)) >= 5_000:
            emit_or_subdivide(p3, items, 4)
        else:
            deferred_p3[p3] = items

    for p3, items in deferred_p3.items():
        other_bucket.update(items)

    # Overflow guard on e_other: pop largest remaining p3 bucket until <= target_bytes
    while other_bucket and len(serialize_compact_utf8(other_bucket)) > target_bytes and deferred_p3:
        largest_p3 = max(deferred_p3.keys(), key=lambda k: len(deferred_p3[k]))
        popped = deferred_p3.pop(largest_p3)
        for ean in popped:
            other_bucket.pop(ean, None)
        emit_or_subdivide(largest_p3, popped, 4)

    if other_bucket:
        final_buckets["other"] = other_bucket

    metas: list[dict[str, Any]] = []
    for prefix in sorted(final_buckets.keys(), key=lambda p: (1 if p == "other" else 0, p)):
        items_sorted = {k: final_buckets[prefix][k] for k in sorted(final_buckets[prefix].keys())}
        payload = serialize_compact_utf8(items_sorted)
        if len(payload) > hard_bytes:
            raise RuntimeError(f"EAN shard e_{prefix} exceeded hard cap: {len(payload)} > {hard_bytes}")
        sid = f"e_{prefix}"
        rel_path = f"ean/{sid}.json"
        (ean_dir / f"{sid}.json").write_bytes(payload)
        metas.append(
            {
                "id": sid,
                "path": rel_path,
                "prefix": prefix,
                "count": len(items_sorted),
                "bytes": len(payload),
                "sha256": sha256_bytes(payload),
            }
        )
    return metas


def build_sharded_catalog(
    usda_ndjson: Path,
    off_ndjson: Path,
    profiles_json: Path,
    culinary_raw_json: Path,
    usda_map_json: Path,
    output_dir: Path,
    max_shard_bytes: int = HARD_SHARD_BYTES,
) -> dict[str, Any]:
    t0 = time.monotonic()
    target_bytes = min(TARGET_SHARD_BYTES, max_shard_bytes - 30_000)
    target_ean_bytes = min(TARGET_EAN_SHARD_BYTES, max_shard_bytes - 50_000)

    usda_map_cfg = json.loads(usda_map_json.read_text(encoding="utf-8"))
    off_rules = usda_map_cfg["off_category_prefixes"]
    canonical_to_usda = usda_map_cfg["canonical_to_default_usda"]

    profiles_doc = json.loads(profiles_json.read_text(encoding="utf-8"))
    profiles_map = profiles_doc["profiles"]

    all_products: list[dict[str, Any]] = []
    aliases_by_id: dict[str, list[str]] = {}
    seen_ids: set[str] = set()
    seen_eans: set[str] = set()
    source_counts: Counter[str] = Counter(
        {"openfoodfacts_pl": 0, "usda_sr_legacy": 0, "usda_foundation": 0}
    )
    store_counts: Counter[str] = Counter({c: 0 for c in CANONICAL_CHAINS})

    # 1. Load USDA products
    print("[build] Loading USDA products...", file=sys.stderr)
    with usda_ndjson.open("r", encoding="utf-8") as fh:
        for line in fh:
            raw = json.loads(line)
            prod, aliases, dataset = strip_usda_internal_fields(raw)
            pid = prod["product_id"]
            if pid in seen_ids:
                continue
            seen_ids.add(pid)
            all_products.append(prod)
            if aliases:
                aliases_by_id[pid] = aliases
            source_counts[dataset] += 1

    # 2. Load & enrich OFF PL products
    print("[build] Loading & enriching OpenFoodFacts PL products...", file=sys.stderr)
    with off_ndjson.open("r", encoding="utf-8") as fh:
        for line in fh:
            raw = json.loads(line)
            prod, aliases = enrich_off_to_catalog_product(
                raw, off_rules, canonical_to_usda, profiles_map
            )
            pid = prod["product_id"]
            if pid in seen_ids:
                continue
            # Ensure global EAN uniqueness
            ean = prod.get("ean")
            if ean:
                if ean in seen_eans:
                    continue
                seen_eans.add(ean)
            seen_ids.add(pid)
            all_products.append(prod)
            if aliases:
                aliases_by_id[pid] = aliases
            source_counts["openfoodfacts_pl"] += 1
            for st in prod["store_tags"]:
                store_counts[st] += 1

    # Stage everything in output_dir.parent / (output_dir.name + ".tmp") for atomic swap
    tmp_dir = output_dir.parent / f"{output_dir.name}.tmp"
    if tmp_dir.exists():
        shutil.rmtree(tmp_dir)
    tmp_dir.mkdir(parents=True, exist_ok=True)

    # 3. Copy/compact culinary-reference.json
    culinary_obj = json.loads(culinary_raw_json.read_text(encoding="utf-8"))
    culinary_bytes = serialize_compact_utf8(culinary_obj)
    if len(culinary_bytes) > max_shard_bytes:
        raise RuntimeError(
            f"culinary-reference.json exceeds maxShardBytes: {len(culinary_bytes)} > {max_shard_bytes}"
        )
    (tmp_dir / "culinary-reference.json").write_bytes(culinary_bytes)
    culinary_meta = {
        "path": "culinary-reference.json",
        "bytes": len(culinary_bytes),
        "sha256": sha256_bytes(culinary_bytes),
    }

    # 4. Pack detail shards
    print(f"[build] Packing {len(all_products):,} detail records...", file=sys.stderr)
    detail_metas, product_to_detail = pack_detail_shards(
        all_products, tmp_dir / "details", target_bytes, max_shard_bytes
    )

    # 5. Build & pack multi-posting search shards
    print("[build] Packing multi-posting adaptive prefix search shards...", file=sys.stderr)
    search_postings: list[tuple[str, dict[str, Any]]] = []
    ean_map: dict[str, list[str]] = {}

    for prod in all_products:
        pid = prod["product_id"]
        d_sid = product_to_detail[pid]
        aliases = aliases_by_id.get(pid, [])
        nf = build_nf(
            prod["name"],
            prod.get("brand"),
            aliases,
            prod["store_tags"],
        )
        per = prod["per_100g"]
        entry: dict[str, Any] = {
            "id": pid,
            "n": prod["name"],
            "nf": nf,
            "s": prod["store_tags"],
            "c": prod["category"],
            "k": per["kcal"],
            "p": per["protein_g"],
            "cb": per["carbs_g"],
            "f": per["fat_g"],
            "d": d_sid,
        }
        if prod.get("brand"):
            entry["b"] = prod["brand"]
        if prod.get("ean"):
            entry["e"] = prod["ean"]
            ean_map[prod["ean"]] = [pid, d_sid]
        if prod.get("package_weight_g") and float(prod["package_weight_g"]) > 0:
            entry["pw"] = prod["package_weight_g"]

        for ptok in extract_posting_tokens(prod, entry, aliases):
            search_postings.append((ptok, entry))

    search_metas, total_postings, actual_max_prefix_len = pack_search_shards(
        search_postings, tmp_dir / "search", target_bytes, max_shard_bytes
    )

    # 6. Pack EAN shards
    print(f"[build] Packing {len(ean_map):,} EAN entries...", file=sys.stderr)
    ean_metas = pack_ean_shards(ean_map, tmp_dir / "ean", target_ean_bytes, max_shard_bytes)

    # 7. Write catalog-manifest.json
    manifest = {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "totalProducts": len(all_products),
        "sources": {
            "openfoodfacts_pl": source_counts["openfoodfacts_pl"],
            "usda_sr_legacy": source_counts["usda_sr_legacy"],
            "usda_foundation": source_counts["usda_foundation"],
        },
        "storeCounts": {c: store_counts[c] for c in CANONICAL_CHAINS},
        "maxShardBytes": max_shard_bytes,
        "targetShardBytes": target_bytes,
        "searchRouting": {
            "strategy": "adaptive-prefix-v2",
            "multiPosting": True,
            "dedupeById": True,
            "totalPostings": total_postings,
            "maxPrefixLength": actual_max_prefix_len,
            "maxShardsPerToken": 1,
            "maxShardsPerQuery": 3,
        },
        "culinaryReference": culinary_meta,
        "searchShards": search_metas,
        "detailShards": detail_metas,
        "eanShards": ean_metas,
    }
    manifest_bytes = serialize_compact_utf8(manifest)
    if len(manifest_bytes) > max_shard_bytes:
        raise RuntimeError(
            f"catalog-manifest.json exceeds maxShardBytes: {len(manifest_bytes)} > {max_shard_bytes}"
        )
    (tmp_dir / "catalog-manifest.json").write_bytes(manifest_bytes)

    # 8. Atomic directory swap into output_dir
    output_dir.parent.mkdir(parents=True, exist_ok=True)
    backup_dir = output_dir.parent / f"{output_dir.name}.old"
    if backup_dir.exists():
        shutil.rmtree(backup_dir)
    if output_dir.exists():
        os.replace(output_dir, backup_dir)
    os.replace(tmp_dir, output_dir)
    if backup_dir.exists():
        shutil.rmtree(backup_dir)

    elapsed = round(time.monotonic() - t0, 2)
    summary = {
        "elapsed_seconds": elapsed,
        "totalProducts": manifest["totalProducts"],
        "totalSearchPostings": total_postings,
        "sources": manifest["sources"],
        "storeCounts": manifest["storeCounts"],
        "manifestBytes": len(manifest_bytes),
        "culinaryReferenceBytes": culinary_meta["bytes"],
        "searchShardCount": len(search_metas),
        "detailShardCount": len(detail_metas),
        "eanShardCount": len(ean_metas),
        "eanTotal": len(ean_map),
    }
    print(
        f"[build] Done in {elapsed}s: total={manifest['totalProducts']:,} "
        f"(postings={total_postings:,}, search={len(search_metas)}, details={len(detail_metas)}, "
        f"ean={len(ean_metas)}, manifest={len(manifest_bytes)} B)",
        file=sys.stderr,
    )
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description="Build 4-layer sharded catalog")
    parser.add_argument("--usda", type=Path, default=Path(".etl_cache/usda_foods.ndjson"))
    parser.add_argument("--off", type=Path, default=Path(".etl_cache/off_pl_clean.ndjson"))
    parser.add_argument(
        "--profiles", type=Path, default=Path(".etl_cache/usda_category_profiles.json")
    )
    parser.add_argument(
        "--culinary", type=Path, default=Path(".etl_cache/culinary_reference_raw.json")
    )
    parser.add_argument(
        "--usda-map", type=Path, default=Path("etl/config/usda_category_map.json")
    )
    parser.add_argument("--output-dir", type=Path, default=Path("public/catalog"))
    parser.add_argument("--max-shard-bytes", type=int, default=HARD_SHARD_BYTES)
    args = parser.parse_args()

    summary = build_sharded_catalog(
        usda_ndjson=args.usda,
        off_ndjson=args.off,
        profiles_json=args.profiles,
        culinary_raw_json=args.culinary,
        usda_map_json=args.usda_map,
        output_dir=args.output_dir,
        max_shard_bytes=args.max_shard_bytes,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
