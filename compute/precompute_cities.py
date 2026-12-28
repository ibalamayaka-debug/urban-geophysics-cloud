"""
Precompute all 6 flagship global city multiphysics cases via the deployed Modal Linux
OSMnx + GDAL engine, and save compact static edge datasets under public/precomputed/.
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "public" / "precomputed"
MODAL_URL = "https://ibalamayaka-debug--urban-geophysics-3d-fastapi-app.us-east.modal.run"

CITIES = [
    {
        "city": "beijing_forbidden_city",
        "radius_m": 920,
        "rainfall_mm_hr": 115,
        "storm_duration_hr": 3.0,
        "storm_surge_m": 0.45,
        "drainage_mm_hr": 30,
        "ambient_temp_c": 36.5,
        "wind_speed_ms": 3.0,
        "wind_dir_deg": 175,
        "traffic_demand": 1.25,
        "flood_coupling": True,
    },
    {
        "city": "beijing_temple_of_heaven",
        "radius_m": 880,
        "rainfall_mm_hr": 105,
        "storm_duration_hr": 3.0,
        "storm_surge_m": 0.20,
        "drainage_mm_hr": 28,
        "ambient_temp_c": 37.5,
        "wind_speed_ms": 2.8,
        "wind_dir_deg": 160,
        "traffic_demand": 1.20,
        "flood_coupling": True,
    },
    {
        "city": "shanghai_lujiazui",
        "radius_m": 900,
        "rainfall_mm_hr": 95,
        "storm_duration_hr": 3.0,
        "storm_surge_m": 0.85,
        "drainage_mm_hr": 24,
        "ambient_temp_c": 36.5,
        "wind_speed_ms": 3.2,
        "wind_dir_deg": 135,
        "traffic_demand": 1.35,
        "flood_coupling": True,
    },
    {
        "city": "tokyo_shibuya",
        "radius_m": 850,
        "rainfall_mm_hr": 85,
        "storm_duration_hr": 2.5,
        "storm_surge_m": 0.35,
        "drainage_mm_hr": 32,
        "ambient_temp_c": 38.0,
        "wind_speed_ms": 2.4,
        "wind_dir_deg": 180,
        "traffic_demand": 1.45,
        "flood_coupling": True,
    },
    {
        "city": "nyc_manhattan",
        "radius_m": 900,
        "rainfall_mm_hr": 80,
        "storm_duration_hr": 3.5,
        "storm_surge_m": 1.25,
        "drainage_mm_hr": 22,
        "ambient_temp_c": 34.5,
        "wind_speed_ms": 4.2,
        "wind_dir_deg": 215,
        "traffic_demand": 1.30,
        "flood_coupling": True,
    },
    {
        "city": "sydney_cbd",
        "radius_m": 900,
        "rainfall_mm_hr": 75,
        "storm_duration_hr": 2.5,
        "storm_surge_m": 0.70,
        "drainage_mm_hr": 26,
        "ambient_temp_c": 37.0,
        "wind_speed_ms": 5.0,
        "wind_dir_deg": 65,
        "traffic_demand": 1.20,
        "flood_coupling": True,
    },
    {
        "city": "london_canary_wharf",
        "radius_m": 900,
        "rainfall_mm_hr": 78,
        "storm_duration_hr": 3.0,
        "storm_surge_m": 1.05,
        "drainage_mm_hr": 20,
        "ambient_temp_c": 32.5,
        "wind_speed_ms": 4.8,
        "wind_dir_deg": 245,
        "traffic_demand": 1.15,
        "flood_coupling": True,
    },
    {
        "city": "singapore_marina_bay",
        "radius_m": 900,
        "rainfall_mm_hr": 120,
        "storm_duration_hr": 2.5,
        "storm_surge_m": 0.75,
        "drainage_mm_hr": 35,
        "ambient_temp_c": 36.0,
        "wind_speed_ms": 2.8,
        "wind_dir_deg": 150,
        "traffic_demand": 1.25,
        "flood_coupling": True,
    },
]


def call_modal(payload: dict, token: str) -> dict:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"{MODAL_URL}/simulate",
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {token}",
        },
    )
    with urllib.request.urlopen(req, timeout=220) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main() -> None:
    token = os.environ.get("COMPUTE_AUTH_TOKEN", "").strip()
    if not token:
        print("ERROR: COMPUTE_AUTH_TOKEN not set in environment", file=sys.stderr)
        sys.exit(1)

    with urllib.request.urlopen(f"{MODAL_URL}/health", timeout=60) as r:
        health = json.loads(r.read().decode("utf-8"))
        print("Modal Health:", json.dumps(health), flush=True)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    index_list: list[dict] = []

    for cfg in CITIES:
        city = cfg["city"]
        res = None
        for attempt in range(1, 3):
            try:
                print(f"-> Computing {city} (attempt {attempt})...", flush=True)
                res = call_modal(cfg, token)
                break
            except Exception as exc:
                print(f"   ! {city} attempt {attempt} failed: {exc}", flush=True)
                time.sleep(3)
        if res is None:
            print(f"ERROR: skipping {city} after retries", flush=True)
            continue

        meta = res["meta"]
        scene = res["scene"]
        ck = meta["case_key"]
        cdir = OUT_DIR / ck
        cdir.mkdir(parents=True, exist_ok=True)
        (cdir / "meta.json").write_text(json.dumps(meta, separators=(",", ":")), encoding="utf-8")
        scene_txt = json.dumps(scene, separators=(",", ":"))
        (cdir / "scene.json").write_text(scene_txt, encoding="utf-8")
        kb = len(scene_txt.encode("utf-8")) / 1024.0
        kpis = meta["kpis"]
        t = meta["timing_sec"]
        print(
            f"✓ {city} [{ck}] | {kb:.0f} KB | {kpis['osm_buildings']} bldgs | "
            f"{kpis['osm_roads']} roads | DEM {kpis['dem_min_m']}..{kpis['dem_max_m']}m | "
            f"Flood {kpis['peak_flood_m']}m | UHI +{kpis['peak_uhi_dt_c']}C | "
            f"Speed {kpis['mean_speed_kph']}km/h | total={t['total']}s (osm={t['osm_fetch']}s, gdal={t['gdal_dem']}s, phys={t['multiphysics']}s)",
            flush=True,
        )
        index_list.append(meta)

    (OUT_DIR / "index.json").write_text(json.dumps(index_list, indent=2), encoding="utf-8")
    print(f"Done: {len(index_list)}/{len(CITIES)} cities precomputed -> {OUT_DIR / 'index.json'}", flush=True)


if __name__ == "__main__":
    main()
