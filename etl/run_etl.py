#!/usr/bin/env python3
"""One-command end-to-end M1 Nutrition ETL Pipeline runner.

Executes each stage in an isolated subprocess so memory budgets (especially OFF PL < 100 MB RAM)
remain strictly bounded and accurately measured.

Sequence:
  1. fetch_usda_fdc.py        (USDA SR Legacy + Foundation + Figshare Rel. 6/2 CSVs)
  2. fetch_openfoodfacts_pl.py (Streaming OFF Poland < 100 MB RAM)
  3. build_sharded_catalog.py  (4-layer sharded catalog <= 320 KB target / <= 350 KB hard cap)
  4. Cleanup .etl_cache/       (default unless --keep-cache)
  5. verify_catalog.py         (Standalone 13-gate verification on public/catalog/)
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from etl.common import HARD_SHARD_BYTES


def run_stage(label: str, cmd: list[str]) -> None:
    print(f"\n=== {label} ===", flush=True)
    t0 = time.monotonic()
    subprocess.run(cmd, check=True)
    print(f"[run_etl] {label} completed in {time.monotonic() - t0:.1f}s", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Run full M1 Nutrition ETL + Sharding + Verification")
    parser.add_argument("--output-dir", type=Path, default=Path("public/catalog"))
    parser.add_argument("--cache-dir", type=Path, default=Path(".etl_cache"))
    parser.add_argument("--keep-cache", action="store_true", help="Keep .etl_cache/ after build")
    parser.add_argument(
        "--skip-download",
        action="store_true",
        help="Skip Stage 1-2 if intermediate NDJSON files already exist in cache-dir",
    )
    parser.add_argument("--local-off-csv-gz", type=Path, default=None)
    parser.add_argument("--max-shard-bytes", type=int, default=HARD_SHARD_BYTES)
    args = parser.parse_args()

    t_all = time.monotonic()
    py = sys.executable
    cache_dir = args.cache_dir
    usda_ndjson = cache_dir / "usda_foods.ndjson"
    profiles_json = cache_dir / "usda_category_profiles.json"
    culinary_raw_json = cache_dir / "culinary_reference_raw.json"
    off_ndjson = cache_dir / "off_pl_clean.ndjson"
    off_stats_json = cache_dir / "off_pl_stats.json"

    chains_cfg = Path("etl/config/polish_chains.json")
    usda_map_cfg = Path("etl/config/usda_category_map.json")

    can_skip = (
        args.skip_download
        and usda_ndjson.exists()
        and profiles_json.exists()
        and culinary_raw_json.exists()
        and off_ndjson.exists()
    )

    if can_skip:
        print("[run_etl] --skip-download active and cached intermediates found; jumping to Stage 3.")
    else:
        run_stage(
            "STAGE 1/5: USDA FoodData Central + Culinary Physics CSVs",
            [
                py,
                "etl/fetch_usda_fdc.py",
                "--cache-dir",
                str(cache_dir),
                "--config",
                str(usda_map_cfg),
                "--out-products",
                str(usda_ndjson),
                "--out-profiles",
                str(profiles_json),
                "--out-culinary",
                str(culinary_raw_json),
            ],
        )

        off_cmd = [
            py,
            "etl/fetch_openfoodfacts_pl.py",
            "--config",
            str(chains_cfg),
            "--output",
            str(off_ndjson),
            "--stats",
            str(off_stats_json),
        ]
        if args.local_off_csv_gz is not None:
            off_cmd.extend(["--local-csv-gz", str(args.local_off_csv_gz)])
        run_stage("STAGE 2/5: OpenFoodFacts Poland Retail Stream", off_cmd)

    run_stage(
        "STAGE 3/5: Build 4-Layer Sharded Catalog",
        [
            py,
            "etl/build_sharded_catalog.py",
            "--usda",
            str(usda_ndjson),
            "--off",
            str(off_ndjson),
            "--profiles",
            str(profiles_json),
            "--culinary",
            str(culinary_raw_json),
            "--usda-map",
            str(usda_map_cfg),
            "--output-dir",
            str(args.output_dir),
            "--max-shard-bytes",
            str(args.max_shard_bytes),
        ],
    )

    print("\n=== STAGE 4/5: Cache Cleanup ===", flush=True)
    if args.keep_cache:
        print(f"[run_etl] Keeping cache directory {cache_dir} (--keep-cache).", flush=True)
    else:
        if cache_dir.exists():
            shutil.rmtree(cache_dir)
            print(f"[run_etl] Deleted temporary cache directory {cache_dir}.", flush=True)

    run_stage(
        "STAGE 5/5: Independent 13-Gate Catalog Verification",
        [py, "etl/verify_catalog.py", str(args.output_dir)],
    )

    print(f"\n[run_etl] Total pipeline elapsed: {time.monotonic() - t_all:.1f}s", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
