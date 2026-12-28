"""Shared Python 3.12 stdlib utilities for the M1 Nutrition ETL & Verification Pipeline."""

from __future__ import annotations

import hashlib
import json
import math
import re
import unicodedata
from pathlib import Path
from typing import Any

SCHEMA_VERSION = "1.0.0"

HARD_SHARD_BYTES = 350_000
TARGET_SHARD_BYTES = 320_000
TARGET_EAN_SHARD_BYTES = 300_000

CANONICAL_CHAINS: tuple[str, ...] = (
    "Biedronka",
    "Lidl",
    "Żabka",
    "Kaufland",
    "Intermarché",
    "Auchan",
    "Dino",
    "Carrefour",
)
CANONICAL_CHAIN_SET = frozenset(CANONICAL_CHAINS)
CANONICAL_CHAIN_ORDER = {name: i for i, name in enumerate(CANONICAL_CHAINS)}

FOOD_CATEGORIES: frozenset[str] = frozenset(
    {
        "beef",
        "poultry",
        "pork",
        "fish",
        "meat_processed",
        "dairy",
        "eggs",
        "bakery",
        "grains_rice_pasta",
        "potatoes",
        "vegetables",
        "fruits",
        "legumes_nuts",
        "fats_oils",
        "ready_meals",
        "sweets_snacks",
        "beverages",
        "condiments",
        "other",
    }
)

COOKING_CATEGORIES: frozenset[str] = frozenset(
    {
        "beef_steak",
        "beef_roast",
        "beef_ground_lean",
        "beef_ground_medium",
        "poultry_breast",
        "poultry_thigh_quarter",
        "turkey_breast",
        "pork_loin",
        "pork_tenderloin",
        "pork_shoulder",
        "fish_lean",
        "fish_fatty",
        "potato",
        "rice_white",
        "rice_brown",
        "pasta",
        "groats_buckwheat",
        "groats_barley",
        "groats_millet",
        "oats",
        "veg_firm",
        "veg_leafy",
        "eggs",
        "non_cookable",
    }
)

MICRO_KEYS: tuple[str, ...] = (
    "vitamin_a_ug",
    "vitamin_c_mg",
    "vitamin_d_ug",
    "vitamin_e_mg",
    "vitamin_k_ug",
    "vitamin_b1_mg",
    "vitamin_b2_mg",
    "vitamin_b3_mg",
    "vitamin_b5_mg",
    "vitamin_b6_mg",
    "vitamin_b7_ug",
    "vitamin_b9_ug",
    "vitamin_b12_ug",
    "calcium_mg",
    "iron_mg",
    "magnesium_mg",
    "potassium_mg",
    "sodium_mg",
    "zinc_mg",
    "phosphorus_mg",
    "selenium_ug",
    "copper_mg",
    "water_g",
    "caffeine_mg",
)

NON_SODIUM_MICRO_KEYS: tuple[str, ...] = tuple(
    k for k in MICRO_KEYS if k not in ("sodium_mg", "water_g", "caffeine_mg")
)

MICRO_PRECISION: dict[str, int] = {
    "vitamin_a_ug": 1,
    "vitamin_c_mg": 1,
    "vitamin_d_ug": 2,
    "vitamin_e_mg": 2,
    "vitamin_k_ug": 1,
    "vitamin_b1_mg": 3,
    "vitamin_b2_mg": 3,
    "vitamin_b3_mg": 2,
    "vitamin_b5_mg": 2,
    "vitamin_b6_mg": 3,
    "vitamin_b7_ug": 1,
    "vitamin_b9_ug": 1,
    "vitamin_b12_ug": 2,
    "calcium_mg": 1,
    "iron_mg": 2,
    "magnesium_mg": 1,
    "potassium_mg": 1,
    "sodium_mg": 1,
    "zinc_mg": 2,
    "phosphorus_mg": 1,
    "selenium_ug": 1,
    "copper_mg": 3,
    "water_g": 1,
    "caffeine_mg": 1,
}

# Physiological ceilings (/100g) for OFF outlier clipping (strict)
OFF_MICRO_CEILINGS: dict[str, float] = {
    "vitamin_a_ug": 35000.0,
    "vitamin_c_mg": 5000.0,
    "vitamin_d_ug": 500.0,
    "vitamin_e_mg": 500.0,
    "vitamin_k_ug": 3000.0,
    "vitamin_b1_mg": 100.0,
    "vitamin_b2_mg": 100.0,
    "vitamin_b3_mg": 500.0,
    "vitamin_b5_mg": 200.0,
    "vitamin_b6_mg": 100.0,
    "vitamin_b7_ug": 2000.0,
    "vitamin_b9_ug": 5000.0,
    "vitamin_b12_ug": 500.0,
    "calcium_mg": 10000.0,
    "iron_mg": 250.0,
    "magnesium_mg": 2500.0,
    "potassium_mg": 5000.0,
    "sodium_mg": 40000.0,
    "zinc_mg": 250.0,
    "phosphorus_mg": 5000.0,
    "selenium_ug": 3000.0,
    "copper_mg": 50.0,
    "water_g": 100.0,
    "caffeine_mg": 5000.0,
}

# Verification ceilings (/100g) across both USDA + OFF (Explorer 3 Gate 10)
VERIFY_MICRO_UPPER_BOUNDS: dict[str, float] = {
    "vitamin_a_ug": 50000.0,
    "vitamin_c_mg": 5000.0,
    "vitamin_d_ug": 1000.0,
    "vitamin_e_mg": 500.0,
    "vitamin_k_ug": 5000.0,
    "vitamin_b1_mg": 100.0,
    "vitamin_b2_mg": 100.0,
    "vitamin_b3_mg": 500.0,
    "vitamin_b5_mg": 200.0,
    "vitamin_b6_mg": 100.0,
    "vitamin_b7_ug": 5000.0,
    "vitamin_b9_ug": 5000.0,
    "vitamin_b12_ug": 1000.0,
    "calcium_mg": 50000.0,
    "iron_mg": 500.0,
    "magnesium_mg": 5000.0,
    "potassium_mg": 20000.0,
    "sodium_mg": 40000.0,
    "zinc_mg": 500.0,
    "phosphorus_mg": 10000.0,
    "selenium_ug": 5000.0,
    "copper_mg": 100.0,
    "water_g": 100.0,
    "caffeine_mg": 5000.0,
}

PRE_FOLD_MAP = str.maketrans(
    {
        "ł": "l",
        "Ł": "L",
        "ß": "ss",
        "æ": "ae",
        "Æ": "AE",
        "œ": "oe",
        "Œ": "OE",
        "ø": "o",
        "Ø": "O",
    }
)
_LANG_PREFIX_RE = re.compile(r"^[a-z]{2,3}:", re.IGNORECASE)
_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")
_DUMMY_590_RE = re.compile(r"^590(?:0{6,}|(\d)\1{7,}|123456789)")
_SCALE_PL_RE = re.compile(r"^2[0-9]{12}$")

POLISH_SEARCH_STOPWORDS: frozenset[str] = frozenset(
    {"z", "w", "i", "o", "u", "a", "na", "do", "ze", "od", "po", "bez"}
)

POLYOL_RE = re.compile(
    r"\b(maltitol|ksylitol|xylitol|sorbitol|erytrytol|erythritol|"
    r"izomalt|isomalt|laktitol|lactitol|mannitol|poliole|polyols?|"
    r"alkohole\s+wielowodorotlenowe)\b",
    re.IGNORECASE,
)

ZERO_CAL_POLYOL_NAME_RE = re.compile(
    r"\b(erytrytol|erythritol|stewi[ae]|stevia)\b",
    re.IGNORECASE,
)

ZERO_CAL_CAT_TOKENS: frozenset[str] = frozenset(
    {
        "en:waters",
        "en:mineral-waters",
        "en:spring-waters",
        "en:sparkling-waters",
        "en:teas",
        "en:herbal-teas",
        "en:coffees",
        "en:sweeteners",
        "en:salts",
    }
)


def fold_polish(s: str) -> str:
    """Fold Polish/European diacritics (with explicit ł→l pre-NFKD) to lowercase ASCII tokens."""
    if not s:
        return ""
    s = s.translate(PRE_FOLD_MAP)
    s = unicodedata.normalize("NFKD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = s.lower()
    return _NON_ALNUM_RE.sub(" ", s).strip()


def normalize_off_token(raw: str) -> str:
    """Normalize an OFF store/brand tag, stripping leading xx: language prefixes."""
    if not raw:
        return ""
    s = raw.strip()
    if not s:
        return ""
    if s.isascii():
        s = s.lower()
        if len(s) >= 3 and s[2] == ":" and s[:2].isalpha():
            s = s[3:]
        elif len(s) >= 4 and s[3] == ":" and s[:3].isalpha():
            s = s[4:]
        if s.isalnum():
            return s
        return _NON_ALNUM_RE.sub(" ", s).strip()
    s = _LANG_PREFIX_RE.sub("", s)
    return fold_polish(s)


def parse_float(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        x = float(val)
        return x if math.isfinite(x) else None
    s = str(val).strip().replace(",", ".")
    if not s:
        return None
    try:
        x = float(s)
    except ValueError:
        return None
    return x if math.isfinite(x) else None


def clean_num(val: float, decimals: int) -> int | float:
    if isinstance(val, bool) or not math.isfinite(val):
        raise ValueError(f"Non-finite numeric value: {val!r}")
    r = round(float(val), decimals)
    if r == 0:
        return 0
    return int(r) if r == int(r) else r


def is_valid_gtin_checksum(digits: str) -> bool:
    if not digits.isdigit() or len(digits) not in (8, 12, 13, 14):
        return False
    body = [int(ch) for ch in digits[:-1]]
    check = int(digits[-1])
    total = sum(d * (3 if (i % 2 == 0) else 1) for i, d in enumerate(reversed(body)))
    return ((10 - (total % 10)) % 10) == check


def is_valid_pl_ean590(norm_code: str) -> bool:
    return (
        len(norm_code) == 13
        and norm_code.startswith("590")
        and not _DUMMY_590_RE.match(norm_code)
        and is_valid_gtin_checksum(norm_code)
    )


def normalize_ean(raw_code: str) -> tuple[str | None, str]:
    """Return (valid_catalog_ean_or_None, cleaned_alnum_code)."""
    cleaned = re.sub(r"[\s\-_]+", "", (raw_code or "").strip())
    cleaned = "".join(ch for ch in cleaned if ch.isprintable())
    digits_only = cleaned if cleaned.isdigit() else ""
    if digits_only:
        if len(digits_only) == 14 and digits_only.startswith("0"):
            digits_only = digits_only[1:]
        if (
            len(digits_only) in (8, 12, 13)
            and not _SCALE_PL_RE.match(digits_only)
            and not _DUMMY_590_RE.match(digits_only)
            and is_valid_gtin_checksum(digits_only)
        ):
            return digits_only, digits_only
        return None, digits_only
    alnum = re.sub(r"[^a-z0-9]", "", cleaned.lower())
    return None, alnum


def serialize_compact_utf8(obj: object) -> bytes:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def first_token(nf: str) -> str:
    if not nf:
        return ""
    idx = nf.find(" ")
    return nf if idx == -1 else nf[:idx]


def prefix_at(tok: str, depth: int) -> str:
    """Deterministic 1..4-char prefix routing key matching M2 search contract."""
    if not tok or not ("a" <= tok[0] <= "z"):
        if depth == 1:
            return "09"
        if tok and "0" <= tok[0] <= "9":
            return tok[0]
        return "09_"
    if depth == 1:
        return tok[0]
    chars = [tok[0]]
    for idx in range(1, depth):
        if len(tok) > idx and "a" <= tok[idx] <= "z":
            chars.append(tok[idx])
        else:
            chars.append("_")
    return "".join(chars)


def resolve_ean_shard_id(ean: str, ean_prefix_map: dict[str, str]) -> str | None:
    """Resolve an EAN to its unique shard id using [5, 4, 3] prefix order + 'other' fallback."""
    for length in (5, 4, 3):
        if len(ean) >= length:
            sid = ean_prefix_map.get(ean[:length])
            if sid is not None:
                return sid
    return ean_prefix_map.get("other")


def route_query_shards(
    query: str,
    search_shards: list[dict[str, Any]],
    max_shards: int = 3,
) -> list[str]:
    """Mirror of M2's client query shard router (guaranteed <= max_shards, gap-free range fallback)."""
    folded = fold_polish(query)
    if not folded:
        return []
    raw_tokens = folded.split()
    filtered = [t for t in raw_tokens if t not in POLISH_SEARCH_STOPWORDS]
    tokens = filtered if filtered else raw_tokens

    # Deduplicate preserving order, then prioritize longest/most specific tokens
    seen_tok: set[str] = set()
    uniq_tokens: list[str] = []
    for t in tokens:
        if t not in seen_tok:
            seen_tok.add(t)
            uniq_tokens.append(t)
    uniq_tokens.sort(key=lambda t: -len(t))
    selected_tokens = uniq_tokens[:max_shards]

    prefix_to_shard: dict[str, str] = {}
    top_to_shards: dict[str, list[dict[str, Any]]] = {}
    max_prefix_len = 3
    for meta in search_shards:
        sid = meta["id"]
        top_to_shards.setdefault(meta["prefix"], []).append(meta)
        for p in meta.get("prefixes", [meta["prefix"]]):
            prefix_to_shard[p] = sid
            if len(p) > max_prefix_len and p != "09_":
                max_prefix_len = len(p)

    routed: list[str] = []
    routed_set: set[str] = set()

    def add_shard(sid: str | None) -> None:
        if sid and sid not in routed_set and len(routed) < max_shards:
            routed_set.add(sid)
            routed.append(sid)

    def range_fallback(tok: str, top_key: str) -> str | None:
        for meta in top_to_shards.get(top_key, []):
            min_p = meta.get("minPrefix")
            max_p = meta.get("maxPrefix")
            if min_p is not None and max_p is not None and min_p <= tok <= max_p:
                return meta["id"]
        return None

    for tok in selected_tokens:
        if len(routed) >= max_shards:
            break
        if not ("a" <= tok[0] <= "z"):
            sid = (
                prefix_to_shard.get(tok[0])
                or prefix_to_shard.get("09_")
                or prefix_to_shard.get("09")
                or range_fallback(tok, "09")
            )
            add_shard(sid)
            continue

        p1 = tok[0]
        if len(tok) >= 3:
            sid = None
            for d in range(max_prefix_len, 0, -1):
                sid = prefix_to_shard.get(prefix_at(tok, d))
                if sid:
                    break
            if not sid:
                sid = range_fallback(tok, p1)
            add_shard(sid)
        elif len(tok) == 2:
            p2 = prefix_at(tok, 2)
            sid = prefix_to_shard.get(p2) or prefix_to_shard.get(p1)
            if sid:
                add_shard(sid)
            else:
                # 2-char bucket split across 3/4-char leaves: match contiguous range overlap
                tok_hi = tok + "zzzz"
                matched_any = False
                for meta in top_to_shards.get(p1, []):
                    min_p = meta.get("minPrefix")
                    max_p = meta.get("maxPrefix")
                    if min_p is not None and max_p is not None:
                        if min_p <= tok_hi and max_p >= tok:
                            add_shard(meta["id"])
                            matched_any = True
                            if len(routed) >= max_shards:
                                break
                if not matched_any:
                    for p, s in sorted(prefix_to_shard.items()):
                        if p.startswith(p2):
                            add_shard(s)
                            if len(routed) >= max_shards:
                                break
        else:
            sid = prefix_to_shard.get(p1)
            if sid:
                add_shard(sid)
            else:
                for meta in top_to_shards.get(p1, []):
                    add_shard(meta["id"])
                    if len(routed) >= max_shards:
                        break
    return routed


def validate_and_repair_macros(
    raw: dict[str, Any],
    source: str,
    product_name: str = "",
) -> tuple[dict[str, Any] | None, str | None, list[str]]:
    """
    Validate physical bounds & EU 1169/2011 / USDA calorie-macro consistency.
    Returns (clean_per_100g | None, drop_reason | None, qa_flags).
    """
    qa_flags: list[str] = []

    p = raw.get("protein_g")
    c = raw.get("carbs_g")
    f = raw.get("fat_g")
    fib = raw.get("fiber_g")
    sug = raw.get("sugars_g")
    sat = raw.get("saturated_fat_g")
    salt = raw.get("salt_g")
    alc = raw.get("alcohol_g")
    pol = raw.get("polyols_g")
    kcal = raw.get("kcal")
    kj_kcal = raw.get("kj_kcal")
    categories_tags = raw.get("categories_tags") or set()
    ingredients_text = raw.get("ingredients_text") or ""
    prod_name = product_name or str(raw.get("product_name") or "")

    # Step 0: Reject negatives immediately
    for val in (p, c, f, fib, sug, sat, salt, alc, pol, kcal):
        if val is not None and val < 0:
            return None, "negative_macro", qa_flags

    present_pcf = sum(x is not None for x in (p, c, f))
    if present_pcf == 0:
        if (
            kcal is not None
            and 0.0 <= kcal <= 5.0
            and (bool(categories_tags & ZERO_CAL_CAT_TOKENS) or salt is not None)
        ):
            p = c = f = 0.0
            qa_flags.append("zero_cal_default_macros")
        else:
            return None, "missing_macros", qa_flags
    elif present_pcf in (1, 2):
        if kcal is None:
            return None, "incomplete_macros_no_kcal", qa_flags
        p = 0.0 if p is None else p
        c = 0.0 if c is None else c
        f = 0.0 if f is None else f
        qa_flags.append("zero_filled_missing_macro")

    assert p is not None and c is not None and f is not None
    fib_val = 0.0 if fib is None else fib
    alc_val = 0.0 if alc is None else alc
    pol_val = 0.0 if pol is None else pol

    # Step 1: Hard physical bounds
    if p > 100.0 or c > 100.0 or f > 100.0 or fib_val > 100.0 or alc_val > 100.0:
        return None, "macro_over_100g", qa_flags
    if source == "off":
        if p + c + f + fib_val > 105.0:
            return None, "macro_sum_over_105g", qa_flags
    else:
        if p + c + f > 105.0:
            return None, "macro_sum_over_105g", qa_flags

    # Sub-macro sanity
    if sug is not None:
        if sug > 100.0:
            sug = None
            qa_flags.append("dropped_invalid_sugars")
        elif sug > c + 1.0:
            if sug <= c + 2.0:
                sug = round(c, 2)
                qa_flags.append("clamped_sugars_to_carbs")
            else:
                sug = None
                qa_flags.append("dropped_sugars_gt_carbs")
    if sat is not None:
        if sat > 100.0:
            sat = None
            qa_flags.append("dropped_invalid_sat_fat")
        elif sat > f + 0.5:
            if sat <= f + 1.5:
                sat = round(f, 2)
                qa_flags.append("clamped_sat_fat_to_fat")
            else:
                sat = None
                qa_flags.append("dropped_sat_fat_gt_fat")
    if salt is not None and salt > 100.0:
        salt = None
        qa_flags.append("dropped_invalid_salt")
    sug_val = 0.0 if sug is None else sug
    max_possible_pol = max(0.0, c - sug_val)
    if pol_val > max_possible_pol + 1.0:
        pol_val = 0.0
    elif pol_val > max_possible_pol:
        pol_val = max_possible_pol

    # Step 2: Reference energy models
    e_simple = 4.0 * p + 4.0 * c + 9.0 * f
    if source == "off":
        e_ext = 4.0 * p + 4.0 * c + 9.0 * f + 2.0 * fib_val + 7.0 * alc_val
        refs = [e_simple, e_ext]
        if alc_val > 0:
            refs.append(4.0 * p + 4.0 * c + 9.0 * f + 2.0 * fib_val + 7.0 * (alc_val * 0.789))
        if pol_val > 0:
            refs.append(4.0 * p + 4.0 * max(0.0, c - pol_val) + 2.4 * pol_val + 9.0 * f + 2.0 * fib_val + 7.0 * alc_val)
            refs.append(4.0 * p + 4.0 * max(0.0, c - pol_val) + 9.0 * f + 2.0 * fib_val + 7.0 * alc_val)
    else:
        e_ext = 4.0 * p + 4.0 * max(0.0, c - fib_val) + 2.0 * fib_val + 9.0 * f + 7.0 * alc_val
        refs = [e_simple, e_ext]

    # Step 3: Auto-repair kJ entered in kcal
    if kcal is not None and kcal > 0.0:
        base_ref = max(e_ext, e_simple, 10.0)
        best_raw_err = min(abs(kcal - r) for r in refs) / base_ref
        if kcal > 920.0 or best_raw_err > 0.50:
            kcal_div = kcal / 4.184
            div_delta = min(abs(kcal_div - r) for r in refs)
            if kcal_div <= 920.0 and div_delta <= max(15.0, 0.15 * max(e_ext, e_simple)):
                kcal = round(kcal_div, 1)
                qa_flags.append("repaired_kj_as_kcal")

    if kcal is not None and kcal > 920.0:
        return None, "kcal_over_920", qa_flags

    # Polyol / zero-calorie erythritol detection (uses product name + ingredients_text)
    folded_name_ing = fold_polish(f"{prod_name} {ingredients_text}")
    has_polyol_keyword = bool(POLYOL_RE.search(folded_name_ing))
    has_zero_cal_sweetener_name = (
        bool(ZERO_CAL_POLYOL_NAME_RE.search(folded_name_ing))
        and c >= 50.0
        and sug_val <= 2.0
    )
    unavoidable_kcal = 4.0 * p + 4.0 * sug_val + 9.0 * f
    is_polyol_zero_kcal = (
        source == "off"
        and kcal == 0.0
        and (pol_val > 0.0 or has_polyol_keyword or has_zero_cal_sweetener_name)
        and unavoidable_kcal <= 15.0
    )

    # Step 4: Missing or bogus-zero kcal imputation (preserving authentic 0 kcal erythritol/polyols)
    if is_polyol_zero_kcal:
        kcal = 0.0
        qa_flags.append("polyol_zero_kcal")
    elif kcal is None or (kcal == 0.0 and e_ext >= 25.0):
        repaired_from_kj = False
        if kcal == 0.0 and kj_kcal is not None and 0.0 < kj_kcal <= 920.0:
            if min(abs(kj_kcal - r) for r in refs) <= max(15.0, 0.15 * max(e_ext, e_simple)):
                kcal = round(kj_kcal, 1)
                qa_flags.append("repaired_zero_kcal_from_kj")
                repaired_from_kj = True
        if not repaired_from_kj:
            if present_pcf == 3 and e_ext <= 920.0:
                kcal = round(e_ext, 1)
                qa_flags.append("imputed_kcal")
            else:
                return None, "missing_kcal_incomplete_macros", qa_flags

    assert kcal is not None

    # Step 5: Consistency gate + polyol exemption + 15-25% normalization
    delta = min(abs(kcal - r) for r in refs)
    ref_scale = max(e_ext, e_simple, 10.0)
    abs_tol_15 = max(15.0, 0.15 * max(e_ext, e_simple))
    rel_err = delta / ref_scale
    non_sugar_carbs = c - sug_val

    passed = False
    if is_polyol_zero_kcal:
        passed = True
    elif delta <= abs_tol_15:
        passed = True
        if pol_val > 0.0 and min(abs(kcal - e_simple), abs(kcal - e_ext)) > abs_tol_15:
            qa_flags.append("polyol_adjusted")
    elif source == "off" and non_sugar_carbs >= 1.0 and (
        pol_val > 0.0 or has_polyol_keyword or has_zero_cal_sweetener_name
    ):
        e_min_polyol = max(0.0, 4.0 * p + 4.0 * sug_val + 9.0 * f - 15.0)
        if e_min_polyol <= kcal <= e_simple + 15.0 and kcal <= e_ext + 15.0:
            qa_flags.append("polyol_adjusted")
            passed = True

    if not passed:
        max_norm_err = 0.35 if source == "usda" else 0.25
        if rel_err <= max_norm_err and e_ext <= 920.0:
            kcal = round(e_ext, 1)
            qa_flags.append("normalized_kcal_to_macros")
            passed = True
        else:
            return None, "calorie_macro_mismatch", qa_flags

    # If OFF alcohol_100g was ABV %vol (matched E_ext_abv better than E_ext), store grams of ethanol
    stored_alc = alc_val
    if source == "off" and alc_val > 0:
        e_mass = 4.0 * p + 4.0 * c + 9.0 * f + 2.0 * fib_val + 7.0 * alc_val
        e_vol = 4.0 * p + 4.0 * c + 9.0 * f + 2.0 * fib_val + 7.0 * (alc_val * 0.789)
        if abs(kcal - e_vol) < abs(kcal - e_mass):
            stored_alc = round(alc_val * 0.789, 2)

    out: dict[str, Any] = {
        "kcal": clean_num(kcal, 1),
        "protein_g": clean_num(p, 1),
        "carbs_g": clean_num(c, 1),
        "sugars_g": clean_num(sug, 1) if sug is not None else 0,
        "fiber_g": clean_num(fib_val, 1),
        "fat_g": clean_num(f, 1),
        "saturated_fat_g": clean_num(sat, 1) if sat is not None else 0,
        "salt_g": clean_num(salt, 2) if salt is not None else 0,
    }
    alc_clean = clean_num(stored_alc, 1)
    if alc_clean > 0:
        out["alcohol_g"] = alc_clean

    # Guard: after 1-decimal rounding, ensure sugars_g <= carbs_g + 1.0 and sat <= fat + 0.5
    if out["sugars_g"] > out["carbs_g"] + 1.0:
        out["sugars_g"] = out["carbs_g"]
    if out["saturated_fat_g"] > out["fat_g"] + 0.5:
        out["saturated_fat_g"] = out["fat_g"]

    return out, None, qa_flags
