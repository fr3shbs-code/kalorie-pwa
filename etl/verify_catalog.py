#!/usr/bin/env python3
"""Independent, non-tautological 13-gate acceptance verifier for public/catalog/.

Reads directly from disk (never trusting manifest summaries) and exits 0 iff ALL 13 gates pass.
Python 3.12 stdlib ONLY.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import statistics
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from etl.common import (
    CANONICAL_CHAIN_SET,
    CANONICAL_CHAINS,
    COOKING_CATEGORIES,
    FOOD_CATEGORIES,
    HARD_SHARD_BYTES,
    MICRO_KEYS,
    SCHEMA_VERSION,
    VERIFY_MICRO_UPPER_BOUNDS,
    first_token,
    fold_polish,
    is_valid_gtin_checksum,
    prefix_at,
    resolve_ean_shard_id,
    route_query_shards,
    sha256_file,
)

FORBIDDEN_FILENAMES = frozenset({"database.json", "catalog.json", "products.json", "all.json"})
FORBIDDEN_SUFFIXES = (".csv", ".gz", ".zip", ".jsonl", ".ndjson")
NF_VALID_RE = re.compile(r"^[a-z0-9]+( [a-z0-9]+)*$")

CHAIN_MINIMUMS: dict[str, int] = {
    "Biedronka": 500,
    "Lidl": 500,
    "Carrefour": 400,
    "Auchan": 300,
    "Kaufland": 200,
    "Żabka": 100,
    "Dino": 50,
    "Intermarché": 30,
}

CANONICAL_SEARCH_QUERIES = [
    "stek rostbef",
    "rostbef wołowy",
    "ćwiartka z kurczaka",
    "drożdżówka z serem",
    "drożdżówki Lidl",
    "pierś z kurczaka",
    "kurczak pierś",
    "bułka",
    "jabłko",
    "żółty ser",
    "ser żółty",
    "łosoś",
    "chleb żytni",
    "mleko",
    "szamamm",
    "dobra karma",
    "pilos",
    "pikok",
    "k-classic",
    "vitanella",
]

EDGE_ROUTING_QUERIES = ["b", "c", "p", "s", "bed", "chm"]

BRAND_RECALL_TARGETS: list[tuple[str, str, float]] = [
    ("szamamm", "szamamm", 1.00),
    ("dobra karma", "dobra karma", 1.00),
    ("pilos", "pilos", 0.95),
    ("pikok", "pikok", 0.95),
    ("k-classic", "k classic", 0.95),
    ("vitanella", "vitanella", 0.95),
]

REQUIRED_POLISH_RAW_STAPLES: list[tuple[str, str]] = [
    ("rostbef wolowy", "beef_steak"),
    ("piers z kurczaka", "poultry_breast"),
    ("cwiartka z kurczaka", "poultry_thigh_quarter"),
    ("schab wieprzowy", "pork_loin"),
    ("losos", "fish_fatty"),
    ("dorsz", "fish_lean"),
    ("ziemniaki", "potato"),
    ("ryz bialy", "rice_white"),
    ("makaron", "pasta"),
    ("kasza gryczana", "groats_buckwheat"),
    ("kasza jeczmienna", "groats_barley"),
    ("kasza jaglana", "groats_millet"),
    ("jajko", "eggs"),
]

REQUIRED_POLISH_FATS: list[str] = ["maslo", "oliwa"]


def is_finite_num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v))


def verify_catalog(catalog_dir: Path) -> tuple[bool, dict[str, Any]]:
    errors: list[str] = []
    gate_results: list[tuple[int, str, bool, str]] = []

    def record_gate(num: int, name: str, ok: bool, detail: str) -> None:
        gate_results.append((num, name, ok, detail))
        if not ok:
            errors.append(f"Gate {num} ({name}): {detail}")

    catalog_dir = catalog_dir.resolve()
    manifest_path = catalog_dir / "catalog-manifest.json"
    if not manifest_path.exists():
        record_gate(1, "Zero database.json & File Hygiene", False, "catalog-manifest.json missing")
        return False, {"gates": gate_results, "errors": errors}

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    # =========================================================================
    # GATE 1: Zero database.json & File Hygiene
    # =========================================================================
    public_root = catalog_dir.parent if catalog_dir.parent.name == "public" else catalog_dir
    forbidden_hits: list[str] = []
    for p in public_root.rglob("*"):
        if p.is_file():
            low = p.name.lower()
            if low in FORBIDDEN_FILENAMES or low.endswith(FORBIDDEN_SUFFIXES):
                forbidden_hits.append(str(p.relative_to(public_root)))

    declared_paths: set[str] = {"catalog-manifest.json", "culinary-reference.json"}
    for group in ("searchShards", "detailShards", "eanShards"):
        for meta in manifest.get(group) or []:
            declared_paths.add(meta["path"])

    actual_paths: set[str] = {
        p.relative_to(catalog_dir).as_posix() for p in catalog_dir.rglob("*") if p.is_file()
    }
    orphaned = sorted(actual_paths - declared_paths)
    missing = sorted(declared_paths - actual_paths)
    g1_ok = not forbidden_hits and not orphaned and not missing
    record_gate(
        1,
        "Zero database.json & File Hygiene",
        g1_ok,
        f"files={len(actual_paths)}, forbidden={len(forbidden_hits)}, orphaned={len(orphaned)}, missing={len(missing)}"
        + (f" [{forbidden_hits[:3]} {orphaned[:3]} {missing[:3]}]" if not g1_ok else ""),
    )

    # =========================================================================
    # GATE 2: Hard Byte Cap (<= 350,000 B) & Exact Manifest Bytes
    # =========================================================================
    oversized: list[str] = []
    size_mismatches: list[str] = []
    layer_sizes: dict[str, list[int]] = {"search": [], "details": [], "ean": []}

    for p in sorted(catalog_dir.rglob("*")):
        if not p.is_file():
            continue
        sz = p.stat().st_size
        if sz <= 2 or sz > HARD_SHARD_BYTES:
            oversized.append(f"{p.relative_to(catalog_dir).as_posix()}={sz}")

    cul_meta = manifest.get("culinaryReference") or {}
    cul_path = catalog_dir / cul_meta.get("path", "culinary-reference.json")
    if cul_path.exists() and cul_path.stat().st_size != cul_meta.get("bytes"):
        size_mismatches.append(f"culinary-reference.json: disk={cul_path.stat().st_size} != manifest={cul_meta.get('bytes')}")

    for group, layer_name in (("searchShards", "search"), ("detailShards", "details"), ("eanShards", "ean")):
        for meta in manifest.get(group) or []:
            fp = catalog_dir / meta["path"]
            if not fp.exists():
                continue
            sz = fp.stat().st_size
            layer_sizes[layer_name].append(sz)
            if sz != meta.get("bytes"):
                size_mismatches.append(f"{meta['path']}: disk={sz} != manifest={meta.get('bytes')}")

    max_any_bytes = max(
        [p.stat().st_size for p in catalog_dir.rglob("*") if p.is_file()] or [0]
    )
    g2_ok = not oversized and not size_mismatches
    record_gate(
        2,
        "Hard Byte Cap (<= 350,000 B)",
        g2_ok,
        f"maxFileBytes={max_any_bytes:,} <= {HARD_SHARD_BYTES:,}, oversized={len(oversized)}, mismatches={len(size_mismatches)}",
    )

    # =========================================================================
    # GATE 3: 100% SHA-256 Integrity
    # =========================================================================
    sha_mismatches: list[str] = []
    sha_checked = 0
    if cul_path.exists():
        sha_checked += 1
        if sha256_file(cul_path) != cul_meta.get("sha256"):
            sha_mismatches.append("culinary-reference.json")
    for group in ("searchShards", "detailShards", "eanShards"):
        for meta in manifest.get(group) or []:
            fp = catalog_dir / meta["path"]
            if not fp.exists():
                continue
            sha_checked += 1
            if sha256_file(fp) != meta.get("sha256"):
                sha_mismatches.append(meta["path"])
    g3_ok = not sha_mismatches and sha_checked > 0
    record_gate(
        3,
        "100% SHA-256 Integrity",
        g3_ok,
        f"verified={sha_checked}, mismatches={len(sha_mismatches)}",
    )

    # Load all detail, search, and EAN shards directly from disk
    detail_products: dict[str, dict[str, Any]] = {}
    detail_shard_of_pid: dict[str, str] = {}
    dup_detail_ids = 0
    sort_violations: list[str] = []

    for meta in manifest.get("detailShards") or []:
        sid = meta["id"]
        data = json.loads((catalog_dir / meta["path"]).read_text(encoding="utf-8"))
        keys = list(data.keys())
        if keys != sorted(keys):
            sort_violations.append(f"{meta['path']} unsorted")
        if len(keys) != meta.get("count"):
            errors.append(f"Detail shard {sid} count mismatch: {len(keys)} != {meta.get('count')}")
        for pid, prod in data.items():
            if pid in detail_products:
                dup_detail_ids += 1
            detail_products[pid] = prod
            detail_shard_of_pid[pid] = sid

    search_entries_by_id: dict[str, dict[str, Any]] = {}
    search_entries_by_shard: dict[str, list[dict[str, Any]]] = {}
    intra_shard_dup_search_ids = 0
    total_search_postings = 0
    for meta in manifest.get("searchShards") or []:
        sid = meta["id"]
        arr = json.loads((catalog_dir / meta["path"]).read_text(encoding="utf-8"))
        search_entries_by_shard[sid] = arr
        total_search_postings += len(arr)
        order_keys = [(e.get("nf", ""), e.get("id", "")) for e in arr]
        if order_keys != sorted(order_keys):
            sort_violations.append(f"{meta['path']} unsorted")
        if len(arr) != meta.get("count"):
            errors.append(f"Search shard {sid} count mismatch: {len(arr)} != {meta.get('count')}")
        seen_in_shard: set[str] = set()
        for e in arr:
            eid = e.get("id")
            if eid in seen_in_shard:
                intra_shard_dup_search_ids += 1
            seen_in_shard.add(eid)
            if eid not in search_entries_by_id:
                search_entries_by_id[eid] = e

    ean_entries: dict[str, tuple[str, str, str]] = {}  # ean -> (pid, d_sid, ean_shard_id)
    dup_eans = 0
    for meta in manifest.get("eanShards") or []:
        esid = meta["id"]
        obj = json.loads((catalog_dir / meta["path"]).read_text(encoding="utf-8"))
        keys = list(obj.keys())
        if keys != sorted(keys):
            sort_violations.append(f"{meta['path']} unsorted")
        if len(keys) != meta.get("count"):
            errors.append(f"EAN shard {esid} count mismatch: {len(keys)} != {meta.get('count')}")
        for ean, pair in obj.items():
            if ean in ean_entries:
                dup_eans += 1
            ean_entries[ean] = (pair[0], pair[1], esid)

    # =========================================================================
    # GATE 4: Real Volume & Source Gate
    # =========================================================================
    iso_ok = False
    try:
        datetime.fromisoformat(str(manifest.get("generatedAt", "")).replace("Z", "+00:00"))
        iso_ok = True
    except ValueError:
        iso_ok = False

    sources = manifest.get("sources") or {}
    counted_total = len(detail_products)
    off_counted = sum(1 for p in detail_products.values() if p.get("source") == "openfoodfacts")
    usda_counted = sum(1 for p in detail_products.values() if p.get("source") == "usda_fdc")
    g4_ok = (
        manifest.get("schemaVersion") == SCHEMA_VERSION
        and iso_ok
        and manifest.get("maxShardBytes") == HARD_SHARD_BYTES
        and counted_total == manifest.get("totalProducts")
        and counted_total >= 20_000
        and sum(int(v) for v in sources.values()) == counted_total
        and int(sources.get("openfoodfacts_pl", 0)) == off_counted
        and int(sources.get("openfoodfacts_pl", 0)) >= 12_000
        and int(sources.get("usda_sr_legacy", 0)) >= 7_000
        and int(sources.get("usda_foundation", 0)) >= 100
        and (int(sources.get("usda_sr_legacy", 0)) + int(sources.get("usda_foundation", 0))) == usda_counted
    )
    record_gate(
        4,
        "Real Volume & Source Gate",
        g4_ok,
        f"total={counted_total:,}, off_pl={off_counted:,}, usda_sr={sources.get('usda_sr_legacy')}, usda_fn={sources.get('usda_foundation')}",
    )

    # =========================================================================
    # GATE 5: All 8 Polish Retail Chains
    # =========================================================================
    recomputed_stores: Counter[str] = Counter({c: 0 for c in CANONICAL_CHAINS})
    unique_chain_products = 0
    invalid_store_tags = 0
    for prod in detail_products.values():
        stags = prod.get("store_tags") or []
        if stags:
            unique_chain_products += 1
        for st in stags:
            if st not in CANONICAL_CHAIN_SET:
                invalid_store_tags += 1
            else:
                recomputed_stores[st] += 1

    manifest_stores = manifest.get("storeCounts") or {}
    below_min = [
        f"{c}={recomputed_stores[c]}<{m}"
        for c, m in CHAIN_MINIMUMS.items()
        if recomputed_stores[c] < m
    ]
    store_dict_match = all(manifest_stores.get(c) == recomputed_stores[c] for c in CANONICAL_CHAINS) and set(
        manifest_stores.keys()
    ) == set(CANONICAL_CHAINS)
    g5_ok = (
        store_dict_match
        and invalid_store_tags == 0
        and not below_min
        and unique_chain_products >= 4_000
    )
    record_gate(
        5,
        "All 8 Polish Retail Chains",
        g5_ok,
        f"uniqueTagged={unique_chain_products:,}, counts={dict(recomputed_stores)}, belowMin={below_min}",
    )

    # =========================================================================
    # GATE 6: 100% Referential Integrity (search <-> details <-> ean)
    # =========================================================================
    ref_issues: list[str] = []
    if dup_detail_ids or intra_shard_dup_search_ids or dup_eans:
        ref_issues.append(
            f"dups(detail={dup_detail_ids},intraShardSearch={intra_shard_dup_search_ids},ean={dup_eans})"
        )
    if set(search_entries_by_id.keys()) != set(detail_products.keys()):
        ref_issues.append(
            f"search/detail ID coverage mismatch ({len(search_entries_by_id)} vs {len(detail_products)})"
        )
    routing_meta = manifest.get("searchRouting") or {}
    declared_postings = routing_meta.get("totalPostings")
    if declared_postings is not None and int(declared_postings) != total_search_postings:
        ref_issues.append(f"totalPostings mismatch ({total_search_postings} != {declared_postings})")

    # Verify field parity across EVERY posting in EVERY search shard
    for sid, arr in search_entries_by_shard.items():
        for se in arr:
            eid = se.get("id")
            prod = detail_products.get(eid)
            if prod is None:
                ref_issues.append(f"{sid}: dangling id {eid}")
                continue
            if se.get("d") != detail_shard_of_pid[eid]:
                ref_issues.append(f"{eid}: detail shard pointer mismatch")
            per = prod["per_100g"]
            if (
                se.get("k") != per["kcal"]
                or se.get("p") != per["protein_g"]
                or se.get("cb") != per["carbs_g"]
                or se.get("f") != per["fat_g"]
                or se.get("c") != prod["category"]
                or se.get("s") != prod["store_tags"]
            ):
                ref_issues.append(f"{eid}: search entry summary mismatch with detail")
            if not NF_VALID_RE.match(str(se.get("nf", ""))):
                ref_issues.append(f"{eid}: invalid nf {se.get('nf')!r}")
            for opt_k in ("b", "e", "pw"):
                if opt_k in se and (se[opt_k] is None or se[opt_k] == "" or (opt_k == "pw" and se[opt_k] <= 0)):
                    ref_issues.append(f"{eid}: null/empty optional key {opt_k}")
            if len(ref_issues) >= 10:
                break
        if len(ref_issues) >= 10:
            break

    # EAN bidirectional checks
    detail_eans: dict[str, str] = {}
    for pid, prod in detail_products.items():
        ean = prod.get("ean")
        if ean is not None:
            if not is_valid_gtin_checksum(str(ean)) or str(ean).startswith("2") and len(str(ean)) == 13:
                ref_issues.append(f"{pid}: invalid EAN {ean!r}")
            detail_eans[str(ean)] = pid
            if str(ean) not in ean_entries:
                ref_issues.append(f"{pid}: EAN {ean} missing from ean shards")

    for ean, (pid, d_sid, _esid) in ean_entries.items():
        prod = detail_products.get(pid)
        if prod is None or detail_shard_of_pid.get(pid) != d_sid or prod.get("ean") != ean:
            ref_issues.append(f"EAN {ean} -> ({pid}, {d_sid}) broken reference")
            if len(ref_issues) >= 15:
                break

    g6_ok = not ref_issues
    record_gate(
        6,
        "100% Referential Integrity",
        g6_ok,
        f"uniqueIds={len(detail_products):,}, postings={total_search_postings:,}, "
        f"eans={len(ean_entries):,}, issues={len(ref_issues)}"
        + (f" [{ref_issues[:3]}]" if ref_issues else ""),
    )

    # =========================================================================
    # GATE 7: Prefix Routing, Contiguous Ranges, <= 3 Shards/Query & Brand Recall
    # =========================================================================
    routing_issues: list[str] = []
    prefix_owner: dict[str, list[str]] = {}
    search_shards_meta = manifest.get("searchShards") or []
    max_prefix_len = int(routing_meta.get("maxPrefixLength") or 3)
    by_top_prefix: dict[str, list[dict[str, Any]]] = {}
    for meta in search_shards_meta:
        sid = meta["id"]
        by_top_prefix.setdefault(meta["prefix"], []).append(meta)
        min_p = meta.get("minPrefix")
        max_p = meta.get("maxPrefix")
        if not isinstance(min_p, str) or not isinstance(max_p, str) or not min_p or not max_p or min_p > max_p:
            routing_issues.append(f"{sid}: invalid minPrefix/maxPrefix ({min_p!r}, {max_p!r})")
        for p in meta.get("prefixes") or []:
            prefix_owner.setdefault(p, []).append(sid)
            if len(p) > max_prefix_len and p != "09_":
                max_prefix_len = len(p)

    # Verify non-overlapping sorted ranges within each top-level bucket
    for top_p, metas_in_top in by_top_prefix.items():
        for i in range(len(metas_in_top) - 1):
            cur_max = metas_in_top[i].get("maxPrefix", "")
            nxt_min = metas_in_top[i + 1].get("minPrefix", "")
            if cur_max >= nxt_min:
                routing_issues.append(
                    f"overlapping range in {top_p}: {metas_in_top[i]['id']}({cur_max}) >= {metas_in_top[i+1]['id']}({nxt_min})"
                )

    max_shards_per_prefix = max((len(v) for v in prefix_owner.values()), default=0)
    if max_shards_per_prefix != 1:
        routing_issues.append(f"non-disjoint search prefixes: max_shards_per_prefix={max_shards_per_prefix}")

    prefix_to_sid = {p: sids[0] for p, sids in prefix_owner.items() if len(sids) == 1}

    def token_to_sid(tok: str) -> str | None:
        if not tok:
            return None
        if not ("a" <= tok[0] <= "z"):
            return prefix_to_sid.get(tok[0]) or prefix_to_sid.get("09_") or prefix_to_sid.get("09")
        for d in range(max_prefix_len, 0, -1):
            s = prefix_to_sid.get(prefix_at(tok, d))
            if s:
                return s
        return None

    misrouted_search = 0
    for sid, arr in search_entries_by_shard.items():
        for e in arr:
            nf_toks = e["nf"].split()
            if not any(token_to_sid(t) == sid for t in nf_toks):
                misrouted_search += 1
    if misrouted_search:
        routing_issues.append(f"misrouted_search_entries={misrouted_search}")

    ean_prefix_map: dict[str, str] = {}
    dup_ean_prefixes = 0
    for meta in manifest.get("eanShards") or []:
        pref = meta["prefix"]
        if pref in ean_prefix_map:
            dup_ean_prefixes += 1
        ean_prefix_map[pref] = meta["id"]
    if dup_ean_prefixes:
        routing_issues.append(f"duplicate_ean_prefixes={dup_ean_prefixes}")

    misrouted_eans = 0
    for ean, (_pid, _dsid, actual_esid) in ean_entries.items():
        if resolve_ean_shard_id(ean, ean_prefix_map) != actual_esid:
            misrouted_eans += 1
    if misrouted_eans:
        routing_issues.append(f"misrouted_eans={misrouted_eans}")

    # Simulated client multi-word routing on 20 canonical queries (deduplicated by product ID)
    query_report: dict[str, dict[str, Any]] = {}
    for q in CANONICAL_SEARCH_QUERIES:
        routed = route_query_shards(q, search_shards_meta, max_shards=3)
        q_tokens = [t for t in fold_polish(q).split() if len(t) >= 2]
        if not q_tokens:
            q_tokens = fold_polish(q).split()
        hit_ids: set[str] = set()
        for rsid in routed:
            for e in search_entries_by_shard.get(rsid, []):
                nf = e["nf"]
                if all(t in nf for t in q_tokens):
                    hit_ids.add(e["id"])
        query_report[q] = {"shards": len(routed), "hits": len(hit_ids)}
        if len(routed) == 0 or len(routed) > 3 or len(hit_ids) < 1:
            routing_issues.append(f"query {q!r}: shards={len(routed)}, hits={len(hit_ids)}")

    # Edge 1-char & gap queries MUST resolve to 1..3 shards
    for eq in EDGE_ROUTING_QUERIES:
        routed = route_query_shards(eq, search_shards_meta, max_shards=3)
        if not (1 <= len(routed) <= 3):
            routing_issues.append(f"edge query {eq!r}: shards={len(routed)}")

    # Brand recall verification across Polish private labels (<= 3 shards)
    brand_recall_report: dict[str, str] = {}
    for bq, bneedle, min_recall in BRAND_RECALL_TARGETS:
        expected_ids = {
            pid
            for pid, prod in detail_products.items()
            if prod.get("brand") and bneedle in fold_polish(str(prod["brand"]))
        }
        if not expected_ids:
            continue
        routed = route_query_shards(bq, search_shards_meta, max_shards=3)
        found_ids: set[str] = set()
        for rsid in routed:
            for e in search_entries_by_shard.get(rsid, []):
                if e["id"] in expected_ids:
                    found_ids.add(e["id"])
        recall = len(found_ids) / len(expected_ids)
        brand_recall_report[bq] = f"{len(found_ids)}/{len(expected_ids)}({recall*100:.1f}%,{len(routed)}sh)"
        if len(routed) > 3 or recall < min_recall:
            routing_issues.append(
                f"brand recall {bq!r}: {len(found_ids)}/{len(expected_ids)} ({recall*100:.1f}% < {min_recall*100:.0f}%)"
            )

    g7_ok = not routing_issues
    record_gate(
        7,
        "Prefix Routing & <=3 Shards/Query",
        g7_ok,
        f"maxShardsPerPrefix={max_shards_per_prefix}, misroutedSearch={misrouted_search}, "
        f"misroutedEan={misrouted_eans}, "
        f"queriesPassed={sum(1 for v in query_report.values() if v['hits']>=1 and v['shards']<=3)}/{len(CANONICAL_SEARCH_QUERIES)}, "
        f"brandRecall={brand_recall_report}"
        + (f" [{routing_issues[:3]}]" if routing_issues else ""),
    )

    # =========================================================================
    # GATE 8: Zero NaN / Inf / Negative / Malformed Fields
    # =========================================================================
    malformed: list[str] = []
    for pid, prod in detail_products.items():
        if prod.get("product_id") != pid or prod.get("id") != pid or not str(prod.get("name", "")).strip():
            malformed.append(f"{pid}: bad id/name")
        stags = prod.get("store_tags")
        expected_store = stags[0] if stags else None
        if prod.get("store") != expected_store:
            malformed.append(f"{pid}: store != store_tags[0]")
        if prod.get("category") not in FOOD_CATEGORIES:
            malformed.append(f"{pid}: bad category {prod.get('category')!r}")
        if prod.get("cooking_category") not in COOKING_CATEGORIES:
            malformed.append(f"{pid}: bad cooking_category {prod.get('cooking_category')!r}")
        if prod.get("micros_source") not in ("label", "estimated", "mixed"):
            malformed.append(f"{pid}: bad micros_source")
        if prod.get("source") not in ("openfoodfacts", "usda_fdc"):
            malformed.append(f"{pid}: bad source")
        if not isinstance(prod.get("is_raw_cookable"), bool):
            malformed.append(f"{pid}: is_raw_cookable not bool")
        if prod.get("default_unit") not in ("g", "ml"):
            malformed.append(f"{pid}: bad default_unit")

        per = prod.get("per_100g") or {}
        req_macro_keys = ("kcal", "protein_g", "carbs_g", "sugars_g", "fiber_g", "fat_g", "saturated_fat_g", "salt_g")
        for mk in req_macro_keys:
            mv = per.get(mk)
            if not is_finite_num(mv) or float(mv) < 0:
                malformed.append(f"{pid}: invalid {mk}={mv!r}")
        p = float(per["protein_g"])
        c = float(per["carbs_g"])
        f = float(per["fat_g"])
        fib = float(per["fiber_g"])
        sug = float(per["sugars_g"])
        sat = float(per["saturated_fat_g"])
        salt = float(per["salt_g"])
        kcal = float(per["kcal"])
        if p > 100 or c > 100 or f > 100 or fib > 100 or salt > 100 or kcal > 920:
            malformed.append(f"{pid}: macro out of range")
        if sug > c + 1.0 or sat > f + 0.5:
            malformed.append(f"{pid}: sub-macro > parent")
        mass_sum = (p + c + f + fib) if prod["source"] == "openfoodfacts" else (p + c + f)
        if mass_sum > 105.0:
            malformed.append(f"{pid}: mass_sum={mass_sum:.1f} > 105")
        if "alcohol_g" in per and (not is_finite_num(per["alcohol_g"]) or float(per["alcohol_g"]) <= 0):
            malformed.append(f"{pid}: non-positive alcohol_g={per['alcohol_g']!r}")

        micros_d = prod.get("micronutrients") or {}
        for mk, mv in micros_d.items():
            if mk not in MICRO_KEYS or not is_finite_num(mv) or float(mv) < 0:
                malformed.append(f"{pid}: invalid micro {mk}={mv!r}")
        if "sodium_mg" in micros_d and is_finite_num(micros_d["sodium_mg"]):
            na_mg = float(micros_d["sodium_mg"])
            if salt >= 0.2 and na_mg == 0:
                malformed.append(f"{pid}: salt_g={salt} contradicts sodium_mg=0")
            if salt == 0 and na_mg > 50:
                malformed.append(f"{pid}: salt_g=0 contradicts sodium_mg={na_mg}")
        for pt in prod.get("common_portions") or []:
            g = pt.get("grams")
            if not str(pt.get("label", "")).strip() or not is_finite_num(g) or not (0 < float(g) <= 10_000):
                malformed.append(f"{pid}: invalid portion {pt!r}")
        if len(malformed) >= 15:
            break

    g8_ok = not malformed
    record_gate(
        8,
        "Zero NaN/Inf/Negative/Malformed Fields",
        g8_ok,
        f"checked={len(detail_products):,}, malformed={len(malformed)}"
        + (f" [{malformed[:3]}]" if malformed else ""),
    )

    # =========================================================================
    # GATE 9: EU 1169/2011 & USDA Calorie-Macro Consistency
    # =========================================================================
    strict_pass = 0
    polyol_pass = 0
    cal_failures: list[str] = []
    for pid, prod in detail_products.items():
        per = prod["per_100g"]
        p = float(per["protein_g"])
        c = float(per["carbs_g"])
        sug = float(per["sugars_g"])
        f = float(per["fat_g"])
        fib = float(per["fiber_g"])
        alc = float(per.get("alcohol_g", 0.0))
        kcal = float(per["kcal"])

        e_simple = 4.0 * p + 4.0 * c + 9.0 * f
        if prod["source"] == "openfoodfacts":
            e_ext = 4.0 * p + 4.0 * c + 9.0 * f + 2.0 * fib + 7.0 * alc
        else:
            e_ext = 4.0 * p + 4.0 * max(0.0, c - fib) + 2.0 * fib + 9.0 * f + 7.0 * alc
        delta = min(abs(kcal - e_simple), abs(kcal - e_ext))
        tol = max(15.0, 0.15 * max(e_ext, e_simple, 1.0))

        if delta <= tol:
            strict_pass += 1
        elif (
            prod["source"] == "openfoodfacts"
            and (c - sug) >= 1.0
            and (4.0 * p + 4.0 * sug + 9.0 * f - 15.5) <= kcal <= (e_simple + 15.0)
        ):
            polyol_pass += 1
        else:
            if len(cal_failures) < 10:
                cal_failures.append(f"{pid}(kcal={kcal},sug={sug},e_s={e_simple:.1f},e_x={e_ext:.1f})")

    strict_pct = (100.0 * strict_pass / counted_total) if counted_total else 0.0
    total_cal_pct = (100.0 * (strict_pass + polyol_pass) / counted_total) if counted_total else 0.0
    g9_ok = not cal_failures and strict_pct >= 98.5
    record_gate(
        9,
        "EU 1169/2011 & USDA Calorie-Macro Consistency",
        g9_ok,
        f"pass={total_cal_pct:.2f}% (strict={strict_pct:.2f}%, polyolExempt={polyol_pass}, failures={len(cal_failures)})"
        + (f" [{cal_failures[:3]}]" if cal_failures else ""),
    )

    # =========================================================================
    # GATE 10: Micronutrient Physiological Unit Bounds (1000x/1e6x Bug Detector)
    # =========================================================================
    upper_violations: list[str] = []
    off_label_samples: dict[str, list[float]] = {
        "sodium_mg": [],
        "calcium_mg": [],
        "vitamin_c_mg": [],
        "vitamin_c_plant_bev_mg": [],
        "vitamin_d_ug": [],
    }
    dairy_calcium: list[float] = []
    at_least_10_micros = 0

    for pid, prod in detail_products.items():
        micros = prod.get("micronutrients") or {}
        if len(micros) >= 10:
            at_least_10_micros += 1
        for mk, mv in micros.items():
            v = float(mv)
            if v > VERIFY_MICRO_UPPER_BOUNDS[mk]:
                if len(upper_violations) < 10:
                    upper_violations.append(f"{pid}.{mk}={v}>{VERIFY_MICRO_UPPER_BOUNDS[mk]}")
        if prod["category"] == "dairy" and "calcium_mg" in micros and float(micros["calcium_mg"]) > 0:
            dairy_calcium.append(float(micros["calcium_mg"]))
        if prod["source"] == "openfoodfacts" and prod["micros_source"] in ("label", "mixed"):
            for sk in ("sodium_mg", "calcium_mg", "vitamin_c_mg", "vitamin_d_ug"):
                if sk in micros and float(micros[sk]) > 0:
                    off_label_samples[sk].append(float(micros[sk]))
            if (
                prod["category"] in ("fruits", "beverages", "vegetables")
                and "vitamin_c_mg" in micros
                and float(micros["vitamin_c_mg"]) > 0
            ):
                off_label_samples["vitamin_c_plant_bev_mg"].append(float(micros["vitamin_c_mg"]))

    pct_10_micros = (100.0 * at_least_10_micros / counted_total) if counted_total else 0.0
    under_scale_issues: list[str] = []
    medians_summary: dict[str, float] = {}
    thresholds = [
        ("sodium_mg", 50.0, 20),
        ("calcium_mg", 20.0, 20),
        ("vitamin_c_mg", 0.5, 20),
        ("vitamin_c_plant_bev_mg", 2.0, 20),
        ("vitamin_d_ug", 0.05, 20),
    ]
    for sk, min_med, min_n in thresholds:
        vals = off_label_samples[sk]
        if len(vals) >= min_n:
            med = round(statistics.median(vals), 3)
            medians_summary[sk] = med
            if med < min_med:
                under_scale_issues.append(f"{sk} median={med} < {min_med} (n={len(vals)})")
    if len(off_label_samples["vitamin_d_ug"]) >= 20:
        vd_p75 = round(statistics.quantiles(off_label_samples["vitamin_d_ug"], n=4)[2], 2)
        medians_summary["vitamin_d_ug_p75"] = vd_p75
        if vd_p75 < 0.2:
            under_scale_issues.append(f"vitamin_d_ug p75={vd_p75} < 0.2")
    if dairy_calcium:
        dc_med = round(statistics.median(dairy_calcium), 1)
        medians_summary["dairy_calcium_mg"] = dc_med
        if not (80.0 <= dc_med <= 350.0):
            under_scale_issues.append(f"dairy_calcium_mg median={dc_med} outside [80, 350]")

    g10_ok = not upper_violations and not under_scale_issues and pct_10_micros >= 99.0
    record_gate(
        10,
        "Micronutrient Unit Bounds & Sanity",
        g10_ok,
        f"upperViolations={len(upper_violations)}, >=10micros={pct_10_micros:.2f}%, "
        f"medians={medians_summary}, underScale={under_scale_issues}",
    )

    # =========================================================================
    # GATE 11: Curated Polish Staples Presence
    # =========================================================================
    missing_staples: list[str] = []
    for query, req_cook_cat in REQUIRED_POLISH_RAW_STAPLES:
        routed = route_query_shards(query, search_shards_meta, max_shards=3)
        q_tokens = [t for t in fold_polish(query).split() if len(t) >= 2]
        found = False
        for rsid in routed:
            for e in search_entries_by_shard.get(rsid, []):
                if all(t in e["nf"] for t in q_tokens):
                    prod = detail_products[e["id"]]
                    if (
                        prod["is_raw_cookable"]
                        and prod["micros_source"] == "label"
                        and prod["cooking_category"] == req_cook_cat
                    ):
                        found = True
                        break
            if found:
                break
        if not found:
            missing_staples.append(f"{query}({req_cook_cat})")

    for fat_q in REQUIRED_POLISH_FATS:
        routed = route_query_shards(fat_q, search_shards_meta, max_shards=3)
        found = any(
            fat_q in e["nf"] and detail_products[e["id"]]["category"] == "fats_oils"
            for rsid in routed
            for e in search_entries_by_shard.get(rsid, [])
        )
        if not found:
            missing_staples.append(f"{fat_q}(fats_oils)")

    retail_bakery_count = sum(
        1
        for p in detail_products.values()
        if p["store_tags"]
        and any(w in fold_polish(p["name"]) for w in ("drozdzowk", "bulka", "chleb"))
    )
    if retail_bakery_count < 10:
        missing_staples.append(f"retail_bakery({retail_bakery_count}<10)")

    g11_ok = not missing_staples
    raw_staples_total = len(REQUIRED_POLISH_RAW_STAPLES)
    raw_staples_found = raw_staples_total - len(
        [m for m in missing_staples if "(" in m and "fats_oils" not in m and "retail_bakery" not in m]
    )
    record_gate(
        11,
        "Curated Polish Staples Presence",
        g11_ok,
        f"rawStaples={raw_staples_found}/{raw_staples_total}, "
        f"retailBakeryTagged={retail_bakery_count}, missing={missing_staples}",
    )

    # =========================================================================
    # GATE 12: culinary-reference.json Integrity & Physics Bounds
    # =========================================================================
    cul_issues: list[str] = []
    cul = json.loads(cul_path.read_text(encoding="utf-8"))
    for rk in ("schemaVersion", "generatedAt", "sources", "yieldFactors", "fatAbsorption", "cookingFats", "breading", "retentionFactors"):
        if rk not in cul:
            cul_issues.append(f"missing top key {rk}")

    yf = cul.get("yieldFactors") or {}
    for ccat, cdata in yf.items():
        for mname, mdata in (cdata.get("methods") or {}).items():
            if "byDoneness" in mdata:
                for dname, dval in mdata["byDoneness"].items():
                    yb = dval.get("yieldBase", -1)
                    if not (0.30 < yb <= 4.50):
                        cul_issues.append(f"{ccat}.{mname}.{dname} yieldBase={yb}")
            else:
                yb = mdata.get("yieldBase", -1)
                if not (0.30 < yb <= 4.50):
                    cul_issues.append(f"{ccat}.{mname} yieldBase={yb}")

    bs_pan = (((yf.get("beef_steak") or {}).get("methods") or {}).get("pan_fry") or {}).get("byDoneness") or {}
    if not (
        bs_pan.get("rare", {}).get("yieldBase", 0)
        > bs_pan.get("medium", {}).get("yieldBase", 0)
        > bs_pan.get("well_done", {}).get("yieldBase", 0)
    ):
        cul_issues.append("beef_steak doneness monotonicity violated")

    for grain_cat in ("rice_white", "rice_brown", "pasta", "groats_buckwheat", "groats_barley", "groats_millet", "oats"):
        yb = (((yf.get(grain_cat) or {}).get("methods") or {}).get("boil") or {}).get("yieldBase", 0)
        if yb <= 2.0:
            cul_issues.append(f"{grain_cat}.boil yieldBase={yb} <= 2.0")

    fa = cul.get("fatAbsorption") or {}
    for fk in ("sprayFraction", "panFryBreaded", "airFryerNoFat", "airFryerWithFat", "airFryerBreadedWithFat", "ovenBakeWithFat"):
        fv = fa.get(fk, -1)
        if not (0.0 <= float(fv) <= 0.20):
            cul_issues.append(f"fatAbsorption.{fk}={fv}")
    for subk, fv in (fa.get("panFryUnbreaded") or {}).items():
        if not (0.0 <= float(fv) <= 0.20):
            cul_issues.append(f"fatAbsorption.panFryUnbreaded.{subk}={fv}")

    cf = cul.get("cookingFats") or {}
    for fat_id in ("none", "oil", "olive_oil", "butter", "lard", "spray"):
        if fat_id not in cf:
            cul_issues.append(f"missing cookingFat {fat_id}")
    butter = cf.get("butter") or {}
    if not (0.80 <= float(butter.get("solidsFraction", 0)) <= 0.85):
        cul_issues.append(f"butter solidsFraction={butter.get('solidsFraction')}")
    if not (700 <= float((butter.get("per_100g") or {}).get("kcal", 0)) <= 760):
        cul_issues.append(f"butter kcal={(butter.get('per_100g') or {}).get('kcal')}")

    br = cul.get("breading") or {}
    if not (0.20 <= float(br.get("cookedCrustFactor", 0)) <= 0.30):
        cul_issues.append(f"breading cookedCrustFactor={br.get('cookedCrustFactor')}")
    comp_map = {c["id"]: c["rawUptakeFraction"] for c in (br.get("components") or [])}
    if comp_map.get("wheat_flour") != 0.05 or comp_map.get("whole_egg") != 0.15 or comp_map.get("dry_breadcrumbs") != 0.15:
        cul_issues.append(f"breading component fractions mismatch: {comp_map}")

    rf = cul.get("retentionFactors") or {}
    if len(rf) < 15:
        cul_issues.append(f"retentionFactors count={len(rf)} < 15")
    for rcode, rdata in rf.items():
        if not isinstance(rdata.get("retnDesc"), str) or not rdata["retnDesc"].strip():
            cul_issues.append(f"retention {rcode} empty retnDesc")
        for nk, rv in (rdata.get("factors") or {}).items():
            if not (0.0 < float(rv) <= 1.0):
                cul_issues.append(f"retention {rcode}.{nk}={rv}")

    rel2_rows = cul.get("usdaMeatYieldsRel2") or []
    if len(rel2_rows) < 150:
        cul_issues.append(f"usdaMeatYieldsRel2 count={len(rel2_rows)} < 150")

    g12_ok = not cul_issues
    record_gate(
        12,
        "culinary-reference.json Physics & Integrity",
        g12_ok,
        f"yieldCats={len(yf)}, retentionCodes={len(rf)}, rel2YieldRows={len(rel2_rows)}, issues={len(cul_issues)}"
        + (f" [{cul_issues[:3]}]" if cul_issues else ""),
    )

    # =========================================================================
    # GATE 13: Deterministic Sort Order
    # =========================================================================
    g13_ok = not sort_violations
    record_gate(
        13,
        "Deterministic Sort Order",
        g13_ok,
        f"unsortedShards={len(sort_violations)}" + (f" [{sort_violations[:3]}]" if sort_violations else ""),
    )

    def summarize_sizes(sizes: list[int]) -> dict[str, int]:
        if not sizes:
            return {"count": 0, "min": 0, "avg": 0, "max": 0, "total": 0}
        return {
            "count": len(sizes),
            "min": min(sizes),
            "avg": int(round(sum(sizes) / len(sizes))),
            "max": max(sizes),
            "total": sum(sizes),
        }

    report = {
        "allPassed": all(g[2] for g in gate_results) and not errors,
        "gatesPassed": sum(1 for g in gate_results if g[2]),
        "gatesTotal": len(gate_results),
        "gates": [{"gate": n, "name": nm, "passed": ok, "detail": dt} for n, nm, ok, dt in gate_results],
        "errors": errors,
        "metrics": {
            "totalProducts": counted_total,
            "sources": sources,
            "storeCounts": dict(recomputed_stores),
            "uniqueChainTaggedProducts": unique_chain_products,
            "manifestBytes": manifest_path.stat().st_size,
            "culinaryReferenceBytes": cul_path.stat().st_size,
            "layers": {k: summarize_sizes(v) for k, v in layer_sizes.items()},
            "canonicalQueries": query_report,
            "microMedians": medians_summary,
        },
    }
    return report["allPassed"], report


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify public/catalog/ against all 13 M1 hard gates")
    parser.add_argument("catalog_dir", nargs="?", type=Path, default=Path("public/catalog"))
    parser.add_argument("--json", action="store_true", help="Emit full JSON report")
    args = parser.parse_args()

    ok, report = verify_catalog(args.catalog_dir)

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print("=" * 78)
        print(f"M1 CATALOG VERIFICATION REPORT ({args.catalog_dir})")
        print("=" * 78)
        for g in report["gates"]:
            tag = "PASS" if g["passed"] else "FAIL"
            print(f"[{tag}] Gate {g['gate']:02d} — {g['name']}: {g['detail']}")
        print("-" * 78)
        m = report.get("metrics") or {}
        if m:
            print(f"Total Products : {m['totalProducts']:,}")
            print(f"Sources        : {m['sources']}")
            print(f"Polish Chains  : {m['storeCounts']} (unique tagged: {m['uniqueChainTaggedProducts']:,})")
            print(f"Manifest Size  : {m['manifestBytes']:,} B | Culinary Ref: {m['culinaryReferenceBytes']:,} B")
            for lname, lstats in (m.get("layers") or {}).items():
                print(
                    f"Layer {lname:<8} : {lstats['count']:>3} shards | "
                    f"min={lstats['min']:,} B | avg={lstats['avg']:,} B | max={lstats['max']:,} B | "
                    f"total={lstats['total']/1e6:.2f} MB"
                )
        print("=" * 78)
        print(
            f"VERDICT: {'ALL 13 GATES PASSED' if ok else 'FAILED'} "
            f"({report['gatesPassed']}/{report['gatesTotal']})"
        )
        if report["errors"]:
            print("ERRORS:")
            for err in report["errors"]:
                print(f"  - {err}")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
