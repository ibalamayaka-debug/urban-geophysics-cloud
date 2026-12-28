"""
UrbanGeoSim 3D — Core Linux Geospatial Multiphysics Solver.

Pipeline:
1. OpenStreetMap extraction via OSMnx (drivable road network, 3D building footprints,
   water bodies, parks/green spaces).
2. Real DEM elevation ingestion (AWS Open Data Mapzen/Terrarium tiles) processed with
   GDAL (GeoTIFF creation, gdal.Warp to WGS84 & local UTM, gdal.DEMProcessing slope/aspect,
   and gdal.RasterizeLayer for pixel-aligned urban land-cover & building height rasters).
3. Live real-world meteorological telemetry via Open-Meteo API.
4. Coupled Linux physics engines:
   - Engine A: 2D Shallow-Water / Manning-Flux Hydrodynamic Flood Inundation (4 timeline states)
   - Engine B: 2D Urban Heat Island (UHI) Surface Energy Balance + Wind Advection-Diffusion PDE
   - Engine C: OSMnx Directed Road-Graph BPR User-Equilibrium Traffic Flow + Flood Rerouting
"""

from __future__ import annotations

import hashlib
import io
import math
import time
from dataclasses import dataclass
from typing import Any

import networkx as nx
import numpy as np
import osmnx as ox
import requests
from osgeo import gdal, ogr, osr
from PIL import Image
from scipy import sparse
from scipy.sparse.linalg import spsolve
from shapely.geometry import LineString, MultiPolygon, Polygon

gdal.UseExceptions()

CITY_PRESETS: dict[str, dict[str, Any]] = {
    "beijing_forbidden_city": {
        "name": "Beijing · The Forbidden City",
        "name_zh": "北京 · 故宫紫禁城",
        "country": "China",
        "lat": 39.9169,
        "lon": 116.3907,
        "radius_m": 920.0,
        "heritage": True,
        "roof_palette": "imperial_gold",
        "defaults": {
            "rainfall_mm_hr": 115.0,
            "storm_duration_hr": 3.0,
            "storm_surge_m": 0.45,
            "drainage_mm_hr": 30.0,
            "ambient_temp_c": 36.5,
            "wind_speed_ms": 3.0,
            "wind_dir_deg": 175.0,
            "traffic_demand": 1.25,
            "flood_coupling": True,
        },
        "tagline": "600-year Ming/Qing imperial palace, Sumeru terrace flood drainage, Tongzi Moat & Jingshan Hill DEM",
        "landmarks": [
            {"name": "太和殿 · Hall of Supreme Harmony", "lon": 116.39081, "lat": 39.91590, "h": 42.0},
            {"name": "中和殿 · Central Harmony", "lon": 116.39079, "lat": 39.91648, "h": 34.0},
            {"name": "保和殿 · Preserving Harmony", "lon": 116.39077, "lat": 39.91700, "h": 36.0},
            {"name": "午门 · Meridian Gate", "lon": 116.39100, "lat": 39.91212, "h": 44.0},
            {"name": "乾清宫 · Heavenly Purity", "lon": 116.39067, "lat": 39.91875, "h": 28.0},
            {"name": "神武门 · Divine Prowess", "lon": 116.39057, "lat": 39.92093, "h": 37.0},
            {"name": "景山万春亭 · Jingshan Summit", "lon": 116.39049, "lat": 39.92352, "h": 62.0},
            {"name": "筒子河 · Imperial Moat", "lon": 116.38580, "lat": 39.91700, "h": 14.0},
        ],
    },
    "beijing_temple_of_heaven": {
        "name": "Beijing · Temple of Heaven",
        "name_zh": "北京 · 天坛祈年殿",
        "country": "China",
        "lat": 39.8805,
        "lon": 116.4067,
        "radius_m": 880.0,
        "heritage": True,
        "roof_palette": "azure_heaven",
        "defaults": {
            "rainfall_mm_hr": 105.0,
            "storm_duration_hr": 3.0,
            "storm_surge_m": 0.20,
            "drainage_mm_hr": 28.0,
            "ambient_temp_c": 37.5,
            "wind_speed_ms": 2.8,
            "wind_dir_deg": 160.0,
            "traffic_demand": 1.20,
            "flood_coupling": True,
        },
        "tagline": "Ming Dynasty triple-eave azure timber rotunda, 3-tier marble altar & ancient cypress cooling oasis",
        "landmarks": [
            {"name": "祈年殿 · Hall of Prayer (38m)", "lon": 116.40662, "lat": 39.88225, "h": 46.0},
            {"name": "皇穹宇 · Imperial Vault", "lon": 116.40692, "lat": 39.87714, "h": 27.0},
            {"name": "圜丘坛 · Circular Mound", "lon": 116.40695, "lat": 39.87559, "h": 18.0},
            {"name": "祈年门 · Gate of Prayer", "lon": 116.40670, "lat": 39.88132, "h": 24.0},
            {"name": "双环万寿亭 · Longevity Pavilion", "lon": 116.40063, "lat": 39.88222, "h": 22.0},
        ],
    },
    "shanghai_lujiazui": {
        "name": "Shanghai · Lujiazui & The Bund",
        "name_zh": "上海 · 陆家嘴与外滩",
        "country": "China",
        "lat": 31.2365,
        "lon": 121.4998,
        "radius_m": 900.0,
        "defaults": {
            "rainfall_mm_hr": 95.0,
            "storm_duration_hr": 3.0,
            "storm_surge_m": 0.85,
            "drainage_mm_hr": 24.0,
            "ambient_temp_c": 36.5,
            "wind_speed_ms": 3.2,
            "wind_dir_deg": 135.0,
            "traffic_demand": 1.35,
            "flood_coupling": True,
        },
        "tagline": "Huangpu River typhoon surge, supertall UHI canyon & mega-CBD arterials",
    },
    "tokyo_shibuya": {
        "name": "Tokyo · Shibuya & Omotesando",
        "name_zh": "东京 · 涩谷与表参道",
        "country": "Japan",
        "lat": 35.6595,
        "lon": 139.7004,
        "radius_m": 850.0,
        "defaults": {
            "rainfall_mm_hr": 85.0,
            "storm_duration_hr": 2.5,
            "storm_surge_m": 0.35,
            "drainage_mm_hr": 32.0,
            "ambient_temp_c": 38.0,
            "wind_speed_ms": 2.4,
            "wind_dir_deg": 180.0,
            "traffic_demand": 1.45,
            "flood_coupling": True,
        },
        "tagline": "Shibuya valley flash-flood basin, intense urban heat canyon & dense traffic",
    },
    "nyc_manhattan": {
        "name": "New York · Lower Manhattan",
        "name_zh": "纽约 · 曼哈顿下城金融区",
        "country": "USA",
        "lat": 40.7074,
        "lon": -74.0113,
        "radius_m": 900.0,
        "defaults": {
            "rainfall_mm_hr": 80.0,
            "storm_duration_hr": 3.5,
            "storm_surge_m": 1.25,
            "drainage_mm_hr": 22.0,
            "ambient_temp_c": 34.5,
            "wind_speed_ms": 4.2,
            "wind_dir_deg": 215.0,
            "traffic_demand": 1.30,
            "flood_coupling": True,
        },
        "tagline": "Hudson/East River coastal storm surge, skyscraper SVF shadow & Wall St grid",
    },
    "sydney_cbd": {
        "name": "Sydney · CBD & Circular Quay",
        "name_zh": "悉尼 · 中央商务区与环形码头",
        "country": "Australia",
        "lat": -33.8650,
        "lon": 151.2094,
        "radius_m": 900.0,
        "defaults": {
            "rainfall_mm_hr": 75.0,
            "storm_duration_hr": 2.5,
            "storm_surge_m": 0.70,
            "drainage_mm_hr": 26.0,
            "ambient_temp_c": 37.0,
            "wind_speed_ms": 5.0,
            "wind_dir_deg": 65.0,
            "traffic_demand": 1.20,
            "flood_coupling": True,
        },
        "tagline": "Steep harbour relief DEM, sea-breeze cooling corridor & Cahill Expressway flow",
    },
    "london_canary_wharf": {
        "name": "London · Canary Wharf & Thames",
        "name_zh": "伦敦 · 金丝雀码头与泰晤士河湾",
        "country": "UK",
        "lat": 51.5054,
        "lon": -0.0235,
        "radius_m": 900.0,
        "defaults": {
            "rainfall_mm_hr": 78.0,
            "storm_duration_hr": 3.0,
            "storm_surge_m": 1.05,
            "drainage_mm_hr": 20.0,
            "ambient_temp_c": 32.5,
            "wind_speed_ms": 4.8,
            "wind_dir_deg": 245.0,
            "traffic_demand": 1.15,
            "flood_coupling": True,
        },
        "tagline": "Thames tidal docklands inundation, glass-tower thermal plume & Isle of Dogs loop",
    },
    "singapore_marina_bay": {
        "name": "Singapore · Marina Bay",
        "name_zh": "新加坡 · 滨海湾与莱佛士坊",
        "country": "Singapore",
        "lat": 1.2838,
        "lon": 103.8588,
        "radius_m": 900.0,
        "defaults": {
            "rainfall_mm_hr": 120.0,
            "storm_duration_hr": 2.5,
            "storm_surge_m": 0.75,
            "drainage_mm_hr": 35.0,
            "ambient_temp_c": 36.0,
            "wind_speed_ms": 2.8,
            "wind_dir_deg": 150.0,
            "traffic_demand": 1.25,
            "flood_coupling": True,
        },
        "tagline": "Equatorial monsoon cloudburst, Gardens-by-the-Bay evaporative cooling & CBD flow",
    },
}

OVERPASS_BASE_URLS = [
    "https://overpass-api.de/api",
    "https://overpass.kumi.systems/api",
]

HIGHWAY_SPEED_KPH = {
    "motorway": 80.0,
    "motorway_link": 55.0,
    "trunk": 65.0,
    "trunk_link": 48.0,
    "primary": 50.0,
    "primary_link": 40.0,
    "secondary": 45.0,
    "secondary_link": 35.0,
    "tertiary": 38.0,
    "tertiary_link": 30.0,
    "unclassified": 30.0,
    "residential": 25.0,
    "living_street": 18.0,
    "service": 20.0,
}

HIGHWAY_CAPACITY_VPH = {
    "motorway": 4200.0,
    "motorway_link": 2000.0,
    "trunk": 3200.0,
    "trunk_link": 1600.0,
    "primary": 2400.0,
    "primary_link": 1300.0,
    "secondary": 1800.0,
    "secondary_link": 1100.0,
    "tertiary": 1300.0,
    "tertiary_link": 900.0,
    "unclassified": 900.0,
    "residential": 700.0,
    "living_street": 450.0,
    "service": 500.0,
}


@dataclass
class UrbanSimParams:
    city: str = "shanghai_lujiazui"
    lat: float | None = None
    lon: float | None = None
    radius_m: float = 900.0
    rainfall_mm_hr: float = 85.0
    storm_duration_hr: float = 3.0
    storm_surge_m: float = 0.6
    drainage_mm_hr: float = 24.0
    ambient_temp_c: float = 35.0
    wind_speed_ms: float = 3.5
    wind_dir_deg: float = 135.0
    traffic_demand: float = 1.25
    flood_coupling: bool = True

    def resolve_coords(self) -> tuple[str, str, float, float, float]:
        key = self.city.lower().strip()
        if key in CITY_PRESETS and (self.lat is None or self.lon is None):
            p = CITY_PRESETS[key]
            return key, p["name"], float(p["lat"]), float(p["lon"]), float(
                np.clip(self.radius_m or p["radius_m"], 450.0, 1400.0)
            )
        if self.lat is not None and self.lon is not None:
            lat_c = float(np.clip(self.lat, -65.0, 68.0))
            lon_c = float(np.clip(self.lon, -179.5, 179.5))
            label = (
                CITY_PRESETS[key]["name"]
                if key in CITY_PRESETS
                else f"Custom ({lat_c:.4f}, {lon_c:.4f})"
            )
            return (
                key if key in CITY_PRESETS else "custom",
                label,
                lat_c,
                lon_c,
                float(np.clip(self.radius_m, 450.0, 1400.0)),
            )
        p = CITY_PRESETS["shanghai_lujiazui"]
        return "shanghai_lujiazui", p["name"], float(p["lat"]), float(p["lon"]), 900.0

    def case_key(self) -> str:
        ckey, _, lat, lon, rad = self.resolve_coords()
        canonical = (
            f"ugeo1|c={ckey}|lat={lat:.4f}|lon={lon:.4f}|r={rad:.0f}|"
            f"rain={self.rainfall_mm_hr:.0f}|dur={self.storm_duration_hr:.1f}|"
            f"surge={self.storm_surge_m:.2f}|dr={self.drainage_mm_hr:.0f}|"
            f"t={self.ambient_temp_c:.1f}|ws={self.wind_speed_ms:.1f}|"
            f"wd={self.wind_dir_deg:.0f}|td={self.traffic_demand:.2f}|"
            f"fc={int(self.flood_coupling)}"
        )
        return hashlib.sha256(canonical.encode()).hexdigest()[:16]


def _set_overpass_endpoint(base_url: str) -> None:
    if hasattr(ox.settings, "overpass_url"):
        ox.settings.overpass_url = base_url
    if hasattr(ox.settings, "overpass_endpoint"):
        ox.settings.overpass_endpoint = f"{base_url.rstrip('/')}/interpreter"


HERITAGE_HALL_HEIGHTS: dict[str, tuple[float, int]] = {
    "太和殿": (35.1, 2),
    "午门": (38.0, 2),
    "保和殿": (29.5, 2),
    "中和殿": (27.0, 2),
    "神武门": (31.0, 2),
    "太和门": (23.8, 2),
    "乾清宫": (20.5, 2),
    "坤宁宫": (18.5, 2),
    "交泰殿": (19.0, 2),
    "乾清门": (18.0, 1),
    "东华门": (22.0, 1),
    "西华门": (22.0, 1),
    "角楼": (27.5, 2),
    "万春亭": (17.4, 2),
    "寿皇殿": (21.0, 2),
    "文渊阁": (18.0, 1),
    "祈年殿": (38.0, 2),
    "皇穹宇": (19.2, 2),
    "祈年门": (17.5, 1),
    "双环万寿亭": (16.0, 2),
}


def _parse_building_height(row: Any, area_m2: float, seed_val: int, is_heritage: bool = False) -> tuple[float, int, str]:
    raw_name = row.get("name:zh") or row.get("name") or ""
    if isinstance(raw_name, float) and math.isnan(raw_name):
        raw_name = ""
    bname = str(raw_name).strip()[:28]

    for key_zh, (hh, htier) in HERITAGE_HALL_HEIGHTS.items():
        if key_zh in bname:
            return hh, htier, bname

    btype = str(row.get("building", "yes")).lower()
    tier = 0
    if is_heritage:
        if any(k in btype for k in ("palace", "temple", "shrine", "pagoda", "bell_tower")):
            tier = 2
        elif any(k in btype for k in ("gatehouse", "gate", "wall", "pavilion", "roof")):
            tier = 1
        elif any(k in bname for k in ("殿", "宫", "门", "楼", "亭", "阁", "堂", "坛")):
            tier = 2 if any(k in bname for k in ("殿", "宫", "楼", "坛")) else 1

    raw_h = row.get("height")
    if raw_h is not None and not (isinstance(raw_h, float) and math.isnan(raw_h)):
        s = str(raw_h).lower().strip()
        try:
            mult = 0.3048 if "ft" in s or "'" in s else 1.0
            num = "".join(ch for ch in s if ch.isdigit() or ch == ".")
            if num:
                val = float(num) * mult
                if 2.5 <= val <= 700.0:
                    return round(val, 1), tier, bname
        except Exception:
            pass

    raw_lv = row.get("building:levels")
    if raw_lv is not None and not (isinstance(raw_lv, float) and math.isnan(raw_lv)):
        try:
            num = "".join(ch for ch in str(raw_lv) if ch.isdigit() or ch == ".")
            if num:
                val = float(num) * 3.55
                if 3.0 <= val <= 650.0:
                    return round(val, 1), tier, bname
        except Exception:
            pass

    if is_heritage:
        if tier == 2:
            base = 17.0 + min(18.0, math.sqrt(max(area_m2, 80.0)) * 0.42)
        elif btype == "wall":
            base = 10.0
        elif tier == 1:
            base = 13.0 + (seed_val % 7)
        else:
            # Traditional courtyard halls / siheyuan surrounding the imperial core
            base = 7.5 + min(9.5, math.sqrt(max(area_m2, 40.0)) * 0.24) + (seed_val % 4)
        return round(float(np.clip(base, 5.0, 48.0)), 1), tier, bname

    if any(k in btype for k in ("skyscraper", "tower")):
        base = 115.0 + (seed_val % 95)
    elif any(k in btype for k in ("office", "commercial", "hotel")):
        base = 30.0 + min(85.0, math.sqrt(max(area_m2, 50.0)) * 0.9) + (seed_val % 22)
    elif any(k in btype for k in ("apartments", "residential", "dormitory")):
        base = 20.0 + (seed_val % 24)
    elif any(k in btype for k in ("retail", "supermarket", "civic", "public", "hospital", "train")):
        base = 15.0 + (seed_val % 14)
    elif any(k in btype for k in ("house", "detached", "terrace", "shed", "garage")):
        base = 7.5 + (seed_val % 5)
    else:
        base = 13.0 + min(55.0, math.sqrt(max(area_m2, 40.0)) * 0.65) + (seed_val % 15)
    return round(float(np.clip(base, 4.0, 480.0)), 1), tier, bname


def _fetch_open_meteo(lat: float, lon: float) -> dict[str, Any]:
    url = "https://api.open-meteo.com/v1/forecast"
    params = {
        "latitude": round(lat, 4),
        "longitude": round(lon, 4),
        "current": (
            "temperature_2m,relative_humidity_2m,apparent_temperature,"
            "precipitation,rain,wind_speed_10m,wind_direction_10m,"
            "shortwave_radiation,surface_pressure"
        ),
        "wind_speed_unit": "ms",
        "timezone": "auto",
    }
    try:
        r = requests.get(url, params=params, timeout=10)
        if r.ok:
            j = r.json()
            cur = j.get("current", {})
            return {
                "source": "Open-Meteo Live API",
                "observed_at": cur.get("time", ""),
                "timezone": j.get("timezone", "UTC"),
                "temperature_c": round(float(cur.get("temperature_2m", 24.0)), 1),
                "apparent_temp_c": round(float(cur.get("apparent_temperature", 25.0)), 1),
                "humidity_pct": round(float(cur.get("relative_humidity_2m", 62.0)), 1),
                "precipitation_mm": round(float(cur.get("precipitation", 0.0)), 2),
                "wind_speed_ms": round(float(cur.get("wind_speed_10m", 3.4)), 1),
                "wind_dir_deg": round(float(cur.get("wind_direction_10m", 140.0)), 0),
                "shortwave_wm2": round(float(cur.get("shortwave_radiation", 420.0)), 1),
                "pressure_hpa": round(float(cur.get("surface_pressure", 1012.0)), 1),
            }
    except Exception:
        pass
    return {
        "source": "Open-Meteo Climatology Fallback",
        "observed_at": "",
        "timezone": "UTC",
        "temperature_c": 26.0,
        "apparent_temp_c": 27.8,
        "humidity_pct": 65.0,
        "precipitation_mm": 0.0,
        "wind_speed_ms": 3.5,
        "wind_dir_deg": 135.0,
        "shortwave_wm2": 580.0,
        "pressure_hpa": 1011.5,
    }


def _fetch_osm_data(lat: float, lon: float, radius_m: float):
    import os

    cache_dir = "/cache/osmnx" if os.path.isdir("/cache/osmnx") else "/tmp/osmnx_cache"
    ox.settings.use_cache = True
    ox.settings.cache_folder = cache_dir
    ox.settings.requests_timeout = 26
    ox.settings.log_console = False
    if hasattr(ox.settings, "overpass_rate_limit"):
        ox.settings.overpass_rate_limit = False

    G = None
    last_err = None
    for ep in OVERPASS_BASE_URLS:
        _set_overpass_endpoint(ep)
        try:
            G = ox.graph_from_point((lat, lon), dist=radius_m, network_type="drive", simplify=True)
            if G is not None and len(G.nodes) >= 12:
                break
        except Exception as exc:
            last_err = exc
            continue
    if G is None or len(G.nodes) < 5:
        raise RuntimeError(f"OSMnx road graph fetch failed across Overpass endpoints: {last_err}")

    buildings_gdf = None
    for ep in OVERPASS_BASE_URLS:
        _set_overpass_endpoint(ep)
        try:
            buildings_gdf = ox.features_from_point((lat, lon), tags={"building": True}, dist=radius_m)
            break
        except Exception:
            continue

    land_gdf = None
    try:
        _set_overpass_endpoint(OVERPASS_BASE_URLS[0])
        land_gdf = ox.features_from_point(
            (lat, lon),
            tags={
                "leisure": ["park", "garden", "pitch"],
                "landuse": ["grass", "forest", "meadow", "recreation_ground", "basin"],
                "natural": ["water", "wood"],
            },
            dist=radius_m,
        )
    except Exception:
        land_gdf = None

    return G, buildings_gdf, land_gdf


def _lonlat_to_tile(lon: float, lat: float, zoom: int) -> tuple[int, int]:
    n = 1 << zoom
    xt = int((lon + 180.0) / 360.0 * n)
    lat_r = math.radians(lat)
    yt = int((1.0 - math.asinh(math.tan(lat_r)) / math.pi) / 2.0 * n)
    return xt, yt


def _build_gdal_dem_and_rasters(
    bbox: tuple[float, float, float, float],
    nx: int,
    ny: int,
    building_polys: list[tuple[Polygon, float]],
    water_polys: list[Polygon],
    veg_polys: list[Polygon],
    road_lines: list[LineString],
) -> dict[str, Any]:
    min_lon, min_lat, max_lon, max_lat = bbox
    center_lat = 0.5 * (min_lat + max_lat)
    center_lon = 0.5 * (min_lon + max_lon)

    zoom = 14
    x0, y0 = _lonlat_to_tile(min_lon, max_lat, zoom)
    x1, y1 = _lonlat_to_tile(max_lon, min_lat, zoom)
    # Clamp tile grid size to avoid excessive downloads
    if (x1 - x0 + 1) * (y1 - y0 + 1) > 16:
        zoom = 13
        x0, y0 = _lonlat_to_tile(min_lon, max_lat, zoom)
        x1, y1 = _lonlat_to_tile(max_lon, min_lat, zoom)

    tx_cnt = x1 - x0 + 1
    ty_cnt = y1 - y0 + 1
    stitched = np.zeros((ty_cnt * 256, tx_cnt * 256), dtype=np.float32)
    tiles_ok = 0

    sess = requests.Session()
    sess.headers.update({"User-Agent": "UrbanGeoSim3D/1.0 (GDAL DEM Ingestion)"})
    for ty in range(y0, y1 + 1):
        for tx in range(x0, x1 + 1):
            url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{zoom}/{tx}/{ty}.png"
            try:
                resp = sess.get(url, timeout=12)
                if resp.ok:
                    img = Image.open(io.BytesIO(resp.content)).convert("RGB")
                    arr = np.asarray(img, dtype=np.float32)
                    elev = (arr[:, :, 0] * 256.0 + arr[:, :, 1] + arr[:, :, 2] / 256.0) - 32768.0
                    ry = (ty - y0) * 256
                    rx = (tx - x0) * 256
                    stitched[ry : ry + 256, rx : rx + 256] = elev
                    tiles_ok += 1
            except Exception:
                pass

    raw_tif = "/vsimem/raw_dem.tif"
    dem_wgs_tif = "/vsimem/dem_wgs84.tif"
    dem_utm_tif = "/vsimem/dem_utm.tif"
    slope_utm_tif = "/vsimem/slope_utm.tif"
    aspect_utm_tif = "/vsimem/aspect_utm.tif"
    slope_wgs_tif = "/vsimem/slope_wgs.tif"
    aspect_wgs_tif = "/vsimem/aspect_wgs.tif"

    gtiff_drv = gdal.GetDriverByName("GTiff")

    if tiles_ok > 0:
        world = 20037508.342789244
        tile_m = 2.0 * world / (1 << zoom)
        x_min_3857 = -world + x0 * tile_m
        y_max_3857 = world - y0 * tile_m
        px_m = tile_m / 256.0

        raw_ds = gtiff_drv.Create(raw_tif, stitched.shape[1], stitched.shape[0], 1, gdal.GDT_Float32)
        raw_ds.SetGeoTransform((x_min_3857, px_m, 0.0, y_max_3857, 0.0, -px_m))
        srs3857 = osr.SpatialReference()
        srs3857.ImportFromEPSG(3857)
        raw_ds.SetProjection(srs3857.ExportToWkt())
        raw_ds.GetRasterBand(1).WriteArray(stitched)
        raw_ds.FlushCache()
        dem_source = f"AWS Open Data Terrarium DEM (z{zoom}, {tiles_ok} tiles · GDAL {gdal.__version__})"
    else:
        # Synthesize a realistic coastal-basin GeoTIFF via GDAL if upstream tiles unreachable
        gx = np.linspace(-1.0, 1.0, nx, dtype=np.float32)
        gy = np.linspace(-1.0, 1.0, ny, dtype=np.float32)
        xx, yy = np.meshgrid(gx, gy)
        synth = (
            12.0
            + 9.0 * np.exp(-((xx - 0.35) ** 2 + (yy + 0.2) ** 2) / 0.45)
            - 7.0 * np.exp(-((xx + 0.35) ** 2 + (yy - 0.15) ** 2) / 0.32)
            + 3.5 * np.sin(2.5 * xx) * np.cos(2.0 * yy)
        ).astype(np.float32)
        raw_ds = gtiff_drv.Create(raw_tif, nx, ny, 1, gdal.GDT_Float32)
        raw_ds.SetGeoTransform(
            (min_lon, (max_lon - min_lon) / nx, 0.0, max_lat, 0.0, -(max_lat - min_lat) / ny)
        )
        srs4326 = osr.SpatialReference()
        srs4326.ImportFromEPSG(4326)
        raw_ds.SetProjection(srs4326.ExportToWkt())
        raw_ds.GetRasterBand(1).WriteArray(synth)
        raw_ds.FlushCache()
        dem_source = f"GDAL Synthetic Urban Relief GeoTIFF Fallback (GDAL {gdal.__version__})"

    # Warp DEM onto exact WGS84 simulation grid
    dem_wgs_ds = gdal.Warp(
        dem_wgs_tif,
        raw_ds,
        dstSRS="EPSG:4326",
        outputBounds=(min_lon, min_lat, max_lon, max_lat),
        width=nx,
        height=ny,
        resampleAlg=gdal.GRA_Bilinear,
        format="GTiff",
    )
    dem_arr = dem_wgs_ds.GetRasterBand(1).ReadAsArray().astype(np.float32)
    dem_arr = np.nan_to_num(dem_arr, nan=0.0, posinf=0.0, neginf=0.0)
    # Clamp underwater bathymetry below sea level and SRTM skyscraper radar spikes
    dem_arr = np.maximum(dem_arr, 0.0)
    dem_cap = float(np.percentile(dem_arr, 94.0)) + 28.0
    dem_arr = np.minimum(dem_arr, dem_cap)
    geotransform = dem_wgs_ds.GetGeoTransform()
    wgs_proj = dem_wgs_ds.GetProjection()

    # Warp to local metric UTM for accurate GDAL DEMProcessing slope & aspect
    utm_zone = int((center_lon + 180.0) // 6.0) + 1
    utm_epsg = (32600 if center_lat >= 0 else 32700) + utm_zone
    dem_utm_ds = gdal.Warp(
        dem_utm_tif,
        dem_wgs_ds,
        dstSRS=f"EPSG:{utm_epsg}",
        width=nx,
        height=ny,
        resampleAlg=gdal.GRA_Bilinear,
        format="GTiff",
    )
    slope_utm_ds = gdal.DEMProcessing(slope_utm_tif, dem_utm_ds, "slope", computeEdges=True, format="GTiff")
    aspect_utm_ds = gdal.DEMProcessing(aspect_utm_tif, dem_utm_ds, "aspect", computeEdges=True, format="GTiff")

    slope_wgs_ds = gdal.Warp(
        slope_wgs_tif,
        slope_utm_ds,
        dstSRS="EPSG:4326",
        outputBounds=(min_lon, min_lat, max_lon, max_lat),
        width=nx,
        height=ny,
        resampleAlg=gdal.GRA_Bilinear,
        format="GTiff",
    )
    aspect_wgs_ds = gdal.Warp(
        aspect_wgs_tif,
        aspect_utm_ds,
        dstSRS="EPSG:4326",
        outputBounds=(min_lon, min_lat, max_lon, max_lat),
        width=nx,
        height=ny,
        resampleAlg=gdal.GRA_NearestNeighbour,
        format="GTiff",
    )
    slope_arr = np.nan_to_num(slope_wgs_ds.GetRasterBand(1).ReadAsArray().astype(np.float32), nan=0.0)
    aspect_arr = np.nan_to_num(aspect_wgs_ds.GetRasterBand(1).ReadAsArray().astype(np.float32), nan=180.0)
    slope_arr = np.clip(slope_arr, 0.0, 65.0)
    aspect_arr = np.where(aspect_arr < 0, 180.0, aspect_arr)

    def _rasterize_geoms(
        geoms: list[Any],
        values: list[float] | None = None,
        all_touched: bool = True,
    ) -> np.ndarray:
        if not geoms:
            return np.zeros((ny, nx), dtype=np.float32)
        mem_drv = ogr.GetDriverByName("MEM")
        vec_ds = mem_drv.CreateDataSource("mem_vec")
        srs = osr.SpatialReference()
        srs.ImportFromEPSG(4326)
        layer = vec_ds.CreateLayer("layer", srs, ogr.wkbUnknown)
        if values is not None:
            layer.CreateField(ogr.FieldDefn("val", ogr.OFTReal))
        for idx, g in enumerate(geoms):
            if g is None or g.is_empty:
                continue
            feat = ogr.Feature(layer.GetLayerDefn())
            if values is not None:
                feat.SetField("val", float(values[idx]))
            og = ogr.CreateGeometryFromWkb(bytes(g.wkb))
            if og is None:
                continue
            feat.SetGeometry(og)
            layer.CreateFeature(feat)

        out_path = "/vsimem/tmp_rast.tif"
        rds = gtiff_drv.Create(out_path, nx, ny, 1, gdal.GDT_Float32)
        rds.SetGeoTransform(geotransform)
        rds.SetProjection(wgs_proj)
        rds.GetRasterBand(1).Fill(0.0)
        opts = ["ALL_TOUCHED=TRUE"] if all_touched else []
        if values is not None:
            opts.append("ATTRIBUTE=val")
            gdal.RasterizeLayer(rds, [1], layer, options=opts)
        else:
            gdal.RasterizeLayer(rds, [1], layer, burn_values=[1.0], options=opts)
        arr = rds.GetRasterBand(1).ReadAsArray().astype(np.float32)
        rds = None
        vec_ds = None
        try:
            gdal.Unlink(out_path)
        except Exception:
            pass
        return np.nan_to_num(arr, nan=0.0)

    b_geoms = [p for p, _ in building_polys]
    b_heights = [h for _, h in building_polys]
    building_height_grid = _rasterize_geoms(b_geoms, b_heights, all_touched=True)
    building_mask = (building_height_grid > 0.5).astype(np.float32)
    water_mask = _rasterize_geoms(water_polys, None, all_touched=True)
    veg_mask = _rasterize_geoms(veg_polys, None, all_touched=True)

    # Buffer road linestrings slightly (~12 m in degrees) so GDAL captures street corridors cleanly
    road_buf_deg = 0.00011
    road_polys = [ln.buffer(road_buf_deg) for ln in road_lines[:2400] if ln is not None and not ln.is_empty]
    road_mask = _rasterize_geoms(road_polys, None, all_touched=True)

    # Clean up GDAL in-memory files
    for obj in (raw_ds, dem_wgs_ds, dem_utm_ds, slope_utm_ds, aspect_utm_ds, slope_wgs_ds, aspect_wgs_ds):
        obj = None
    for vp in (raw_tif, dem_wgs_tif, dem_utm_tif, slope_utm_tif, aspect_utm_tif, slope_wgs_tif, aspect_wgs_tif):
        try:
            gdal.Unlink(vp)
        except Exception:
            pass

    return {
        "dem": dem_arr,
        "slope": slope_arr,
        "aspect": aspect_arr,
        "building_height": building_height_grid,
        "building_mask": building_mask,
        "water_mask": water_mask,
        "veg_mask": veg_mask,
        "road_mask": road_mask,
        "dem_source": dem_source,
        "utm_epsg": f"EPSG:{utm_epsg}",
    }


def _run_flood_simulation(
    dem: np.ndarray,
    building_mask: np.ndarray,
    road_mask: np.ndarray,
    water_mask: np.ndarray,
    veg_mask: np.ndarray,
    dx_m: float,
    dy_m: float,
    params: UrbanSimParams,
) -> dict[str, Any]:
    ny, nx = dem.shape

    # Effective hydraulic terrain: roads slightly depressed (curb conduits), buildings act as obstacles
    z_eff = dem.copy().astype(np.float64)
    z_eff -= 0.22 * road_mask
    z_eff += 1.45 * building_mask * (1.0 - water_mask)

    # Variable Manning roughness n
    n_manning = np.full((ny, nx), 0.038, dtype=np.float64)
    n_manning = np.where(road_mask > 0.5, 0.017, n_manning)
    n_manning = np.where(veg_mask > 0.5, 0.068, n_manning)
    n_manning = np.where(water_mask > 0.5, 0.024, n_manning)
    n_manning = np.where(building_mask > 0.5, 0.095, n_manning)

    # Effective runoff coefficient (impervious roads/roofs vs parks)
    runoff_c = np.full((ny, nx), 0.78, dtype=np.float64)
    runoff_c = np.where(road_mask > 0.5, 0.96, runoff_c)
    runoff_c = np.where(building_mask > 0.5, 0.92, runoff_c)
    runoff_c = np.where(veg_mask > 0.5, 0.42, runoff_c)
    runoff_c = np.where(water_mask > 0.5, 1.0, runoff_c)

    # Storm surge reference elevation along OSM water bodies or lowest 4% coastal strip
    low_thresh = float(np.percentile(dem, 8.0))
    surge_zone = (water_mask > 0.5) | ((dem <= low_thresh + 0.4) & (building_mask < 0.5))
    water_base_z = float(np.percentile(dem[surge_zone], 35.0)) if np.any(surge_zone) else float(np.min(dem))

    total_sec = max(1800.0, params.storm_duration_hr * 3600.0)
    n_steps = 180
    dt = total_sec / n_steps

    rain_mps = max(0.0, params.rainfall_mm_hr) / 1000.0 / 3600.0
    drain_mps = max(0.0, params.drainage_mm_hr) / 1000.0 / 3600.0

    h = np.zeros((ny, nx), dtype=np.float64)
    vx = np.zeros((ny, nx), dtype=np.float64)
    vy = np.zeros((ny, nx), dtype=np.float64)

    snapshots: dict[str, np.ndarray] = {}
    hydrograph: list[dict[str, float]] = []

    n_x = 0.5 * (n_manning[:, :-1] + n_manning[:, 1:])
    n_y = 0.5 * (n_manning[:-1, :] + n_manning[1:, :])
    cell_area = dx_m * dy_m

    for step in range(1, n_steps + 1):
        frac = step / n_steps
        # Chicago-style storm hyetograph (peaks around 45% of storm duration)
        hyeto = 0.55 + 1.15 * math.exp(-((frac - 0.45) / 0.28) ** 2)
        net_rain = np.maximum(0.0, rain_mps * hyeto * runoff_c - drain_mps * (1.0 - 0.5 * water_mask))
        h += net_rain * dt

        # Coastal / river storm surge rising smoothly with tide/storm
        if params.storm_surge_m > 0.02 and np.any(surge_zone):
            surge_lvl = water_base_z + params.storm_surge_m * math.sin(min(1.0, frac * 1.15) * math.pi * 0.5)
            target_h = np.maximum(0.0, surge_lvl - z_eff)
            h = np.where(surge_zone, np.maximum(h, target_h * 0.85), h)

        # 2D LISFLOOD-FP Manning diffusive-inertial fluxes
        w = z_eff + h

        # X-direction faces (between col i and i+1)
        dh_x = w[:, 1:] - w[:, :-1]
        hf_x = np.maximum(w[:, 1:], w[:, :-1]) - np.maximum(z_eff[:, 1:], z_eff[:, :-1])
        hf_x = np.maximum(0.0, hf_x)
        slope_x = np.abs(dh_x) / dx_m
        qx = -np.sign(dh_x) * (np.power(hf_x, 5.0 / 3.0) / n_x) * np.sqrt(slope_x + 1e-9)
        # Flux limiter for unconditional mass-conserving stability
        q_max_x = 0.22 * dx_m * np.where(qx >= 0, h[:, :-1], h[:, 1:]) / dt
        qx = np.clip(qx, -q_max_x, q_max_x)

        # Y-direction faces (between row j and j+1)
        dh_y = w[1:, :] - w[:-1, :]
        hf_y = np.maximum(w[1:, :], w[:-1, :]) - np.maximum(z_eff[1:, :], z_eff[:-1, :])
        hf_y = np.maximum(0.0, hf_y)
        slope_y = np.abs(dh_y) / dy_m
        qy = -np.sign(dh_y) * (np.power(hf_y, 5.0 / 3.0) / n_y) * np.sqrt(slope_y + 1e-9)
        q_max_y = 0.22 * dy_m * np.where(qy >= 0, h[:-1, :], h[1:, :]) / dt
        qy = np.clip(qy, -q_max_y, q_max_y)

        # Divergence update
        div_q = np.zeros_like(h)
        div_q[:, :-1] += qx / dx_m
        div_q[:, 1:] -= qx / dx_m
        div_q[:-1, :] += qy / dy_m
        div_q[1:, :] -= qy / dy_m

        h = np.maximum(0.0, h - dt * div_q)
        # Subterranean storm-sewer orifice discharge in deep sumps
        h = np.maximum(0.0, h - dt * (0.00038 * np.sqrt(h)))

        # Gentle open outflow at outer boundary edges to prevent artificial wall pooling
        h[0, :] *= 0.96
        h[-1, :] *= 0.96
        h[:, 0] *= 0.96
        h[:, -1] *= 0.96

        # Track flow velocity on final steps
        if step == n_steps:
            qx_cell = np.zeros_like(h)
            qx_cell[:, :-1] += 0.5 * qx
            qx_cell[:, 1:] += 0.5 * qx
            qy_cell = np.zeros_like(h)
            qy_cell[:-1, :] += 0.5 * qy
            qy_cell[1:, :] += 0.5 * qy
            h_safe = np.maximum(h, 0.05)
            vx = np.where(h > 0.02, np.clip(qx_cell / h_safe, -4.5, 4.5), 0.0)
            vy = np.where(h > 0.02, np.clip(qy_cell / h_safe, -4.5, 4.5), 0.0)

        # Snapshots at 25%, 50%, 75%, 100%
        if step == n_steps // 4:
            snapshots["t25"] = h.astype(np.float32).copy()
        elif step == n_steps // 2:
            snapshots["t50"] = h.astype(np.float32).copy()
        elif step == (3 * n_steps) // 4:
            snapshots["t75"] = h.astype(np.float32).copy()
        elif step == n_steps:
            snapshots["t100"] = h.astype(np.float32).copy()

        if step % 12 == 0 or step == n_steps:
            inundated = h >= 0.08
            hydrograph.append(
                {
                    "time_min": round(step * dt / 60.0, 1),
                    "peak_depth_m": round(float(np.percentile(h, 99.5)), 3),
                    "mean_depth_m": round(float(np.mean(h[inundated])) if np.any(inundated) else 0.0, 3),
                    "flooded_pct": round(float(np.mean(inundated) * 100.0), 1),
                    "volume_k_m3": round(float(np.sum(h) * cell_area / 1000.0), 1),
                }
            )

    speed = np.sqrt(vx**2 + vy**2).astype(np.float32)
    h_peak = np.nan_to_num(snapshots["t100"], nan=0.0)
    # Clamp visual/physical extreme outliers on water bodies
    h_peak = np.clip(h_peak, 0.0, 2.8)
    for k in ("t25", "t50", "t75"):
        snapshots[k] = np.clip(np.nan_to_num(snapshots[k], nan=0.0), 0.0, 2.8)

    return {
        "flood_peak": h_peak,
        "flood_t25": snapshots["t25"],
        "flood_t50": snapshots["t50"],
        "flood_t75": snapshots["t75"],
        "flood_vel": np.nan_to_num(speed, nan=0.0),
        "hydrograph": hydrograph,
    }


def _compute_svf(building_height: np.ndarray, dx_m: float) -> np.ndarray:
    """8-direction horizon ray-marching Sky View Factor (SVF) on GDAL building height raster."""
    ny, nx = building_height.shape
    dirs = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)]
    sin2_sum = np.zeros((ny, nx), dtype=np.float32)
    max_steps = 8

    for dr, dc in dirs:
        step_dist = dx_m * math.hypot(dr, dc)
        max_tan = np.zeros((ny, nx), dtype=np.float32)
        for s in range(1, max_steps + 1):
            shifted = np.zeros_like(building_height)
            r_src = slice(max(0, -dr * s), min(ny, ny - dr * s))
            c_src = slice(max(0, -dc * s), min(nx, nx - dc * s))
            r_dst = slice(max(0, dr * s), min(ny, ny + dr * s))
            c_dst = slice(max(0, dc * s), min(nx, nx + dc * s))
            shifted[r_dst, c_dst] = building_height[r_src, c_src]
            # Ground-level observer at 2m height looking up at neighboring roofs
            dh = np.maximum(0.0, shifted - 2.0)
            tan_a = dh / (s * step_dist)
            max_tan = np.maximum(max_tan, tan_a)
        sin2 = (max_tan**2) / (1.0 + max_tan**2)
        sin2_sum += sin2

    svf = 1.0 - (sin2_sum / len(dirs))
    return np.clip(svf, 0.22, 1.0).astype(np.float32)


def _run_uhi_simulation(
    dem: np.ndarray,
    slope: np.ndarray,
    aspect: np.ndarray,
    building_height: np.ndarray,
    building_mask: np.ndarray,
    road_mask: np.ndarray,
    water_mask: np.ndarray,
    veg_mask: np.ndarray,
    dx_m: float,
    dy_m: float,
    bbox: tuple[float, float, float, float],
    params: UrbanSimParams,
    live_weather: dict[str, Any],
) -> dict[str, Any]:
    ny, nx = dem.shape
    N = ny * nx

    svf = _compute_svf(building_height, 0.5 * (dx_m + dy_m))

    # Topographic solar incidence factor from GDAL slope & aspect
    lat_mid = 0.5 * (bbox[1] + bbox[3])
    sun_az = 180.0 if lat_mid >= 0 else 0.0
    slope_r = np.radians(slope)
    aspect_diff = np.radians(aspect - sun_az)
    solar_topo = np.clip(np.cos(slope_r) * 0.92 + np.sin(slope_r) * np.cos(aspect_diff) * 0.35, 0.65, 1.18)

    # Surface albedo & heat source (W/m2 scaled to equivalent delta-T forcing)
    albedo = np.full((ny, nx), 0.20, dtype=np.float64)
    albedo = np.where(road_mask > 0.5, 0.11, albedo)
    albedo = np.where(building_mask > 0.5, 0.16, albedo)
    albedo = np.where(veg_mask > 0.5, 0.26, albedo)
    albedo = np.where(water_mask > 0.5, 0.08, albedo)

    shortwave = max(450.0, float(live_weather.get("shortwave_wm2", 620.0)))
    # Lapse rate with GDAL elevation (-0.0065 C/m)
    dem_rel = dem - float(np.percentile(dem, 10.0))
    t_air = float(params.ambient_temp_c) - 0.0065 * dem_rel

    # Net urban thermal forcing
    b_density = np.clip(building_height / 65.0, 0.0, 1.5)
    q_solar = (shortwave / 780.0) * (1.0 - albedo) * solar_topo * 5.2
    q_canyon = (1.0 - svf) * 4.8 + b_density * 1.9
    q_anthro = (road_mask * 2.1 * params.traffic_demand) + (building_mask * 1.45)
    q_cool = (veg_mask * 3.8) + (water_mask * 4.9)

    # Wind vector (meteorological direction = where wind comes FROM -> advection vector points opposite)
    ws = max(0.5, float(params.wind_speed_ms))
    wd_rad = math.radians((params.wind_dir_deg + 180.0) % 360.0)
    u_x = ws * math.sin(wd_rad)  # East (+col)
    u_y = -ws * math.cos(wd_rad)  # South (+row, since row 0 is North)

    # Assemble 2D Advection-Diffusion-Relaxation PDE:
    # -kappa * Lap(T) + u_x * dT/dx + u_y * dT/dy + h_conv * T = h_conv * (t_air + q_net)
    kappa = 95.0 + 18.0 * ws  # turbulent urban thermal diffusivity (m2/s)
    h_conv = 0.032 + 0.008 * ws  # convective coupling rate (1/s)
    adv_scale = 0.14  # canopy-layer wind attenuation factor
    ux_eff = u_x * adv_scale
    uy_eff = u_y * adv_scale

    rhs = h_conv * (t_air + q_solar + q_canyon + q_anthro - q_cool)

    rows_i: list[int] = []
    cols_j: list[int] = []
    vals: list[float] = []

    kx = kappa / (dx_m * dx_m)
    ky = kappa / (dy_m * dy_m)
    ax = abs(ux_eff) / dx_m
    ay = abs(uy_eff) / dy_m

    for r in range(ny):
        for c in range(nx):
            idx = r * nx + c
            diag = h_conv

            # Left (c-1) and Right (c+1)
            if c > 0:
                coeff_l = kx + (ax if ux_eff > 0 else 0.0)
                rows_i.append(idx)
                cols_j.append(idx - 1)
                vals.append(-coeff_l)
                diag += coeff_l
            if c < nx - 1:
                coeff_r = kx + (ax if ux_eff < 0 else 0.0)
                rows_i.append(idx)
                cols_j.append(idx + 1)
                vals.append(-coeff_r)
                diag += coeff_r

            # Up (r-1) and Down (r+1)
            if r > 0:
                coeff_u = ky + (ay if uy_eff > 0 else 0.0)
                rows_i.append(idx)
                cols_j.append(idx - nx)
                vals.append(-coeff_u)
                diag += coeff_u
            if r < ny - 1:
                coeff_d = ky + (ay if uy_eff < 0 else 0.0)
                rows_i.append(idx)
                cols_j.append(idx + nx)
                vals.append(-coeff_d)
                diag += coeff_d

            rows_i.append(idx)
            cols_j.append(idx)
            vals.append(diag)

    A = sparse.csc_matrix((vals, (rows_i, cols_j)), shape=(N, N))
    T_sol = spsolve(A, rhs.reshape(N)).reshape((ny, nx))
    T_sol = np.nan_to_num(T_sol, nan=float(params.ambient_temp_c)).astype(np.float32)

    rural_ref = float(np.percentile(T_sol, 8.0))
    uhi_dt = (T_sol - rural_ref).astype(np.float32)

    # Generate 64 animated 3D urban wind / cooling-corridor streamlines
    min_lon, min_lat, max_lon, max_lat = bbox
    wind_paths: list[dict[str, Any]] = []
    rng = np.random.default_rng(42)
    n_streams = 64
    for i in range(n_streams):
        # Seed along upwind edges + interior grid
        if i < 32:
            r_pos = float(rng.uniform(2, ny - 3))
            c_pos = float(rng.uniform(2, nx - 3))
        else:
            if abs(u_x) >= abs(u_y):
                c_pos = 1.5 if u_x >= 0 else nx - 2.5
                r_pos = float(rng.uniform(2, ny - 3))
            else:
                r_pos = 1.5 if u_y >= 0 else ny - 2.5
                c_pos = float(rng.uniform(2, nx - 3))

        pts: list[list[float]] = []
        ts: list[float] = []
        temps: list[float] = []
        t0 = float((i * 2.8) % 95.0)
        for s in range(28):
            ri = int(np.clip(round(r_pos), 0, ny - 1))
            ci = int(np.clip(round(c_pos), 0, nx - 1))
            lon_p = min_lon + (c_pos + 0.5) / nx * (max_lon - min_lon)
            lat_p = max_lat - (r_pos + 0.5) / ny * (max_lat - min_lat)
            bh = float(building_height[ri, ci])
            elev_p = float(dem[ri, ci]) + max(24.0, bh * 0.72 + 16.0)
            pts.append([round(lon_p, 5), round(lat_p, 5), round(elev_p, 1)])
            ts.append(round(t0 + s * 3.1, 1))
            temps.append(float(T_sol[ri, ci]))

            # Subtle deflection around tall skyscrapers (potential flow bypass)
            grad_r = (
                float(building_height[min(ny - 1, ri + 1), ci] - building_height[max(0, ri - 1), ci])
                / 90.0
            )
            grad_c = (
                float(building_height[ri, min(nx - 1, ci + 1)] - building_height[ri, max(0, ci - 1)])
                / 90.0
            )
            step_c = (u_x / max(ws, 0.5)) * 1.15 - grad_c * 0.45 + 0.08 * math.sin(s * 0.5 + i)
            step_r = (u_y / max(ws, 0.5)) * 1.15 - grad_r * 0.45 + 0.08 * math.cos(s * 0.5 + i)
            c_pos += step_c
            r_pos += step_r
            if c_pos < 0.5 or c_pos > nx - 1.5 or r_pos < 0.5 or r_pos > ny - 1.5:
                break

        if len(pts) >= 5:
            wind_paths.append(
                {
                    "path": pts,
                    "timestamps": ts,
                    "mean_temp_c": round(float(np.mean(temps)), 1),
                    "cooling": bool(np.mean(temps) < float(np.median(T_sol))),
                }
            )

    # Thermal profile chart by Sky View Factor bins
    svf_bins = np.linspace(0.25, 1.0, 9)
    thermal_profile = []
    for bi in range(len(svf_bins) - 1):
        mask = (svf >= svf_bins[bi]) & (svf < svf_bins[bi + 1])
        if np.any(mask):
            thermal_profile.append(
                {
                    "svf_bin": f"{svf_bins[bi]:.2f}-{svf_bins[bi+1]:.2f}",
                    "mean_temp_c": round(float(np.mean(T_sol[mask])), 2),
                    "mean_uhi_dt": round(float(np.mean(uhi_dt[mask])), 2),
                    "mean_height_m": round(float(np.mean(building_height[mask])), 1),
                }
            )

    return {
        "temp_c": T_sol,
        "uhi_dt": uhi_dt,
        "svf": svf,
        "rural_ref_c": round(rural_ref, 2),
        "wind_paths": wind_paths,
        "thermal_profile": thermal_profile,
    }


def _run_traffic_simulation(
    G: nx.MultiDiGraph,
    dem: np.ndarray,
    flood_peak: np.ndarray,
    bbox: tuple[float, float, float, float],
    params: UrbanSimParams,
) -> dict[str, Any]:
    min_lon, min_lat, max_lon, max_lat = bbox
    ny, nx_g = dem.shape

    def sample_grid(grid: np.ndarray, lon: float, lat: float) -> float:
        c = int(np.clip((lon - min_lon) / (max_lon - min_lon) * nx_g, 0, nx_g - 1))
        r = int(np.clip((max_lat - lat) / (max_lat - min_lat) * ny, 0, ny - 1))
        return float(grid[r, c])

    # Build simple directed graph for fast shortest-path BPR assignment
    DG = nx.DiGraph()
    edge_meta: dict[tuple[Any, Any], dict[str, Any]] = {}

    for u, v, k, data in G.edges(keys=True, data=True):
        if u == v:
            continue
        nu = G.nodes[u]
        nv = G.nodes[v]
        length_m = max(12.0, float(data.get("length", 60.0)))

        hw = data.get("highway", "residential")
        if isinstance(hw, list):
            hw = hw[0]
        hw = str(hw)
        v0 = HIGHWAY_SPEED_KPH.get(hw, 30.0)
        cap = HIGHWAY_CAPACITY_VPH.get(hw, 900.0)

        # Lanes override if tagged
        lanes_raw = data.get("lanes")
        if lanes_raw is not None:
            try:
                lval = lanes_raw[0] if isinstance(lanes_raw, list) else lanes_raw
                lanes = int(float(str(lval).split(";")[0]))
                if 1 <= lanes <= 8:
                    cap = max(cap * 0.7, lanes * 750.0)
            except Exception:
                pass

        # Elevation & GDAL slope gradient
        eu = sample_grid(dem, float(nu["x"]), float(nu["y"]))
        ev = sample_grid(dem, float(nv["x"]), float(nv["y"]))
        slope_pct = float(np.clip((ev - eu) / length_m * 100.0, -18.0, 18.0))
        grade_factor = 1.0 / (1.0 + 0.038 * max(0.0, slope_pct))
        v_eff0 = v0 * grade_factor

        # Coordinates along OSM geometry
        geom = data.get("geometry")
        if geom is not None and hasattr(geom, "coords"):
            raw_coords = list(geom.coords)
            # Decimate very dense curves while keeping endpoints
            if len(raw_coords) > 10:
                step = max(1, len(raw_coords) // 8)
                coords = raw_coords[::step]
                if coords[-1] != raw_coords[-1]:
                    coords.append(raw_coords[-1])
            else:
                coords = raw_coords
        else:
            coords = [(float(nu["x"]), float(nu["y"])), (float(nv["x"]), float(nv["y"]))]

        # Sample peak flood depth along edge
        mid_lon, mid_lat = coords[len(coords) // 2]
        f_depth = max(
            sample_grid(flood_peak, float(nu["x"]), float(nu["y"])),
            sample_grid(flood_peak, float(mid_lon), float(mid_lat)),
            sample_grid(flood_peak, float(nv["x"]), float(nv["y"])),
        )
        blocked = bool(params.flood_coupling and f_depth >= 0.35)
        wet_factor = 1.0
        if params.flood_coupling and not blocked and f_depth >= 0.08:
            wet_factor = max(0.35, 1.0 - 1.6 * f_depth)

        t0_sec = length_m / (max(5.0, v_eff0 * wet_factor) / 3.6)
        if blocked:
            t0_sec *= 45.0  # Massive reroute penalty for flood-submerged streets

        if not DG.has_edge(u, v) or t0_sec < DG[u][v]["t0"]:
            DG.add_edge(u, v, t0=t0_sec, cost=t0_sec, length=length_m)
            edge_meta[(u, v)] = {
                "coords": [[round(float(x), 5), round(float(y), 5)] for x, y in coords],
                "highway": hw,
                "v0": v_eff0 * wet_factor,
                "cap": cap * (0.25 if blocked else wet_factor),
                "length_m": length_m,
                "slope_pct": round(slope_pct, 1),
                "flood_m": round(f_depth, 3),
                "blocked": blocked,
                "flow": 0.0,
                "vc": 0.0,
                "speed_kph": v_eff0 * wet_factor,
            }

    # Largest strongly connected component for realistic continuous routing
    sccs = list(nx.strongly_connected_components(DG))
    main_nodes = list(max(sccs, key=len)) if sccs else []
    if len(main_nodes) < 4:
        wccs = list(nx.weakly_connected_components(DG))
        main_nodes = list(max(wccs, key=len)) if wccs else []
    if len(main_nodes) < 2:
        return {"roads": [], "trips": [], "speed_hist": [], "stats": {}}
    rng = np.random.default_rng(2026)

    # Weight OD origins/destinations by node degree (arterial intersections attract more trips)
    degrees = np.array([DG.degree(n) for n in main_nodes], dtype=np.float64)
    probs = degrees / np.sum(degrees)

    n_od = min(220, max(60, int(180 * params.traffic_demand)))
    od_pairs: list[tuple[Any, Any]] = []
    if len(main_nodes) >= 4:
        origins = rng.choice(main_nodes, size=n_od, replace=True, p=probs)
        dests = rng.choice(main_nodes, size=n_od, replace=True, p=probs)
        for o, d in zip(origins, dests):
            if o != d:
                od_pairs.append((o, d))

    # Iterative MSA User-Equilibrium Assignment with BPR Volume-Delay Function
    veh_per_od = 85.0 * params.traffic_demand
    n_iters = 3
    final_paths: list[list[Any]] = []

    for it in range(n_iters):
        aux_flow: dict[tuple[Any, Any], float] = {e: 0.0 for e in edge_meta}
        iter_paths: list[list[Any]] = []
        for o, d in od_pairs:
            try:
                path = nx.shortest_path(DG, o, d, weight="cost")
                if len(path) >= 3:
                    iter_paths.append(path)
                    for a, b in zip(path[:-1], path[1:]):
                        aux_flow[(a, b)] = aux_flow.get((a, b), 0.0) + veh_per_od
            except nx.NetworkXNoPath:
                continue

        alpha_msa = 1.0 / (it + 1)
        for e, m in edge_meta.items():
            m["flow"] = (1.0 - alpha_msa) * m["flow"] + alpha_msa * aux_flow[e]
            vc = m["flow"] / max(m["cap"], 150.0)
            m["vc"] = float(np.clip(vc, 0.0, 2.2))
            bpr_mult = 1.0 + 0.15 * (m["vc"] ** 4)
            m["speed_kph"] = float(np.clip(m["v0"] / bpr_mult, 4.0, 85.0))
            if m["blocked"]:
                m["speed_kph"] = 0.0
            DG[e[0]][e[1]]["cost"] = DG[e[0]][e[1]]["t0"] * bpr_mult
        final_paths = iter_paths

    # Build compact roads array for Deck.gl PathLayer
    roads_out = []
    speeds = []
    vcs = []
    blocked_cnt = 0
    for m in edge_meta.values():
        if m["blocked"]:
            blocked_cnt += 1
        else:
            speeds.append(m["speed_kph"])
            vcs.append(m["vc"])
        roads_out.append(
            {
                "path": m["coords"],
                "hw": m["highway"],
                "vc": round(m["vc"], 2),
                "spd": round(m["speed_kph"], 1),
                "flow": round(m["flow"], 0),
                "fl": m["flood_m"],
                "slp": m["slope_pct"],
                "blk": m["blocked"],
            }
        )

    # Build up to 165 animated 3D vehicle trajectories for Deck.gl TripsLayer
    trips_out = []
    # Deduplicate & sort longest interesting urban paths
    final_paths.sort(key=len, reverse=True)
    for idx, p in enumerate(final_paths[:165]):
        pts: list[list[float]] = []
        ts: list[float] = []
        t_cur = float((idx * 1.15) % 85.0)
        vc_list = []
        near_flood = False
        for a, b in zip(p[:-1], p[1:]):
            em = edge_meta[(a, b)]
            vc_list.append(em["vc"])
            if em["flood_m"] > 0.08:
                near_flood = True
            seg_pts = em["coords"]
            seg_spd = max(8.0, em["speed_kph"]) / 3.6
            seg_dt = max(1.2, em["length_m"] / seg_spd * 0.45)  # accelerated animation time
            for pi, (lx, ly) in enumerate(seg_pts):
                if pts and pi == 0:
                    continue
                elev = sample_grid(dem, lx, ly) + 2.2
                frac_pt = pi / max(1, len(seg_pts) - 1)
                pts.append([lx, ly, round(elev, 1)])
                ts.append(round(t_cur + frac_pt * seg_dt, 1))
            t_cur += seg_dt

        if len(pts) >= 4:
            mean_vc = float(np.mean(vc_list)) if vc_list else 0.0
            tier = 3 if near_flood else (2 if mean_vc >= 0.85 else (1 if mean_vc >= 0.45 else 0))
            trips_out.append({"path": pts, "timestamps": ts, "tier": tier, "vc": round(mean_vc, 2)})

    # Speed distribution histogram for right-side analytics
    bins = [0, 15, 25, 35, 45, 60, 90]
    labels = ["<15", "15-25", "25-35", "35-45", "45-60", "60+"]
    sp_arr = np.array(speeds) if speeds else np.array([30.0])
    counts, _ = np.histogram(sp_arr, bins=bins)
    speed_hist = [{"range_kph": labels[i], "edges": int(counts[i])} for i in range(len(labels))]

    return {
        "roads": roads_out,
        "trips": trips_out,
        "speed_hist": speed_hist,
        "stats": {
            "total_links": len(roads_out),
            "blocked_links": blocked_cnt,
            "congested_pct": round(float(np.mean(np.array(vcs) >= 0.75) * 100.0) if vcs else 0.0, 1),
            "mean_speed_kph": round(float(np.mean(sp_arr)), 1),
            "max_vc": round(float(np.max(vcs)) if vcs else 0.0, 2),
            "active_trips": len(trips_out),
        },
    }


def run_urban_multiphysics(params: UrbanSimParams) -> dict[str, Any]:
    t_start = time.time()
    city_key, city_name, lat, lon, radius_m = params.resolve_coords()
    case_key = params.case_key()

    dlat = radius_m / 111320.0
    dlon = radius_m / (111320.0 * max(0.2, math.cos(math.radians(lat))))
    bbox = (lon - dlon, lat - dlat, lon + dlon, lat + dlat)

    nx_g, ny_g = 64, 64
    dx_m = (2.0 * radius_m) / nx_g
    dy_m = (2.0 * radius_m) / ny_g

    # 1. Live weather (Open-Meteo)
    live_weather = _fetch_open_meteo(lat, lon)

    # 2. OpenStreetMap data via OSMnx
    t_osm0 = time.time()
    G, buildings_gdf, land_gdf = _fetch_osm_data(lat, lon, radius_m)
    osm_sec = round(time.time() - t_osm0, 2)

    # Extract clean building footprints + heights + heritage metadata
    preset_info = CITY_PRESETS.get(city_key, {})
    is_heritage = bool(preset_info.get("heritage", False))
    raw_buildings: list[tuple[Polygon, float, str, float, int, str]] = []
    if buildings_gdf is not None and len(buildings_gdf) > 0:
        for idx, row in buildings_gdf.iterrows():
            geom = row.geometry
            if geom is None or geom.is_empty:
                continue
            polys = list(geom.geoms) if isinstance(geom, MultiPolygon) else ([geom] if isinstance(geom, Polygon) else [])
            for poly in polys:
                if poly.is_empty or not poly.is_valid:
                    poly = poly.buffer(0)
                if not isinstance(poly, Polygon) or poly.is_empty:
                    continue
                area_m2 = poly.area * (111320.0**2) * math.cos(math.radians(lat))
                if area_m2 < 35.0:
                    continue
                seed_val = abs(hash(str(idx))) % 1000
                h_m, h_tier, bname = _parse_building_height(row, area_m2, seed_val, is_heritage=is_heritage)
                # In heritage core (within ~520m of palace center), treat unnamed courtyard halls as palace tier 1
                if is_heritage and h_tier == 0:
                    cent_p = poly.centroid
                    d_core = math.hypot(
                        (cent_p.y - lat) * 111320.0,
                        (cent_p.x - lon) * 111320.0 * math.cos(math.radians(lat)),
                    )
                    if d_core <= 500.0:
                        h_tier = 1
                bcat = str(row.get("building", "yes"))[:16]
                raw_buildings.append((poly, h_m, bcat, area_m2, h_tier, bname))

    # Keep up to 1,500 most prominent buildings (prioritize heritage landmarks + volume)
    raw_buildings.sort(key=lambda x: (x[4] * 50000.0) + (x[3] * x[1]), reverse=True)
    kept_buildings = raw_buildings[:1500]
    building_polys_for_gdal = [(p, h) for p, h, _, _, _, _ in kept_buildings]

    # Extract water & green space polygons
    water_polys: list[Polygon] = []
    veg_polys: list[Polygon] = []
    if land_gdf is not None and len(land_gdf) > 0:
        for _, row in land_gdf.iterrows():
            geom = row.geometry
            if geom is None or geom.is_empty:
                continue
            nat = str(row.get("natural", "")).lower()
            ww = str(row.get("waterway", "")).lower()
            lu = str(row.get("landuse", "")).lower()
            is_water = nat in ("water", "coastline") or ww in ("river", "riverbank", "canal") or lu in ("basin", "reservoir")
            polys = list(geom.geoms) if isinstance(geom, MultiPolygon) else ([geom] if isinstance(geom, Polygon) else [])
            for p in polys:
                if p.is_empty:
                    continue
                if is_water:
                    water_polys.append(p)
                else:
                    veg_polys.append(p)

    # Extract road geometries for GDAL rasterization
    road_lines: list[LineString] = []
    for u, v, data in G.edges(data=True):
        geom = data.get("geometry")
        if geom is not None and isinstance(geom, LineString):
            road_lines.append(geom)
        else:
            nu, nv = G.nodes[u], G.nodes[v]
            road_lines.append(LineString([(nu["x"], nu["y"]), (nv["x"], nv["y"])]))

    # 3. Real DEM + GDAL Warp / DEMProcessing / RasterizeLayer
    t_gdal0 = time.time()
    rasters = _build_gdal_dem_and_rasters(
        bbox, nx_g, ny_g, building_polys_for_gdal, water_polys, veg_polys, road_lines
    )
    gdal_sec = round(time.time() - t_gdal0, 2)

    dem = rasters["dem"]
    slope = rasters["slope"]
    aspect = rasters["aspect"]
    b_height_grid = rasters["building_height"]
    b_mask = rasters["building_mask"]
    w_mask = rasters["water_mask"]
    v_mask = rasters["veg_mask"]
    r_mask = rasters["road_mask"]

    # 4. Run 2D Hydrodynamic Flood Engine
    t_sim0 = time.time()
    flood_res = _run_flood_simulation(dem, b_mask, r_mask, w_mask, v_mask, dx_m, dy_m, params)

    # 5. Run 2D Urban Heat Island PDE Engine
    uhi_res = _run_uhi_simulation(
        dem, slope, aspect, b_height_grid, b_mask, r_mask, w_mask, v_mask, dx_m, dy_m, bbox, params, live_weather
    )

    # 6. Run OSMnx Directed Road Traffic Flow + BPR + Flood Coupling
    traffic_res = _run_traffic_simulation(G, dem, flood_res["flood_peak"], bbox, params)
    sim_sec = round(time.time() - t_sim0, 2)

    # Map DEM, Flood Depth, Surface Temp & UHI ΔT back to every 3D OSM building
    min_lon, min_lat, max_lon, max_lat = bbox

    def sample(grid: np.ndarray, lx: float, ly: float) -> float:
        c = int(np.clip((lx - min_lon) / (max_lon - min_lon) * nx_g, 0, nx_g - 1))
        r = int(np.clip((max_lat - ly) / (max_lat - min_lat) * ny_g, 0, ny_g - 1))
        return float(grid[r, c])

    buildings_out = []
    flooded_buildings = 0
    for poly, h_m, bcat, _, h_tier, bname in kept_buildings:
        simp = poly.simplify(0.000022, preserve_topology=True)
        if not isinstance(simp, Polygon) or simp.is_empty:
            simp = poly
        ext = [[round(float(x), 5), round(float(y), 5)] for x, y in list(simp.exterior.coords)[:28]]
        if len(ext) < 4:
            continue
        cent = poly.centroid
        cx, cy = float(cent.x), float(cent.y)
        b_dem = sample(dem, cx, cy)
        raw_fl = sample(flood_res["flood_peak"], cx, cy)
        # Ancient Ming/Qing Sumeru marble terraces (须弥座台基) elevate imperial halls above courtyard runoff
        terrace_protection = 2.6 if (is_heritage and h_tier == 2) else (0.75 if (is_heritage and h_tier == 1) else 0.0)
        b_fl = max(0.0, raw_fl - terrace_protection)
        b_temp = sample(uhi_res["temp_c"], cx, cy)
        b_uhi = sample(uhi_res["uhi_dt"], cx, cy)
        if b_fl >= 0.12:
            flooded_buildings += 1
        item: dict[str, Any] = {
            "poly": ext,
            "h": round(h_m, 1),
            "dem": round(b_dem, 1),
            "fl": round(b_fl, 2),
            "t": round(b_temp, 1),
            "uhi": round(b_uhi, 1),
            "cat": bcat,
        }
        if h_tier > 0:
            item["ht"] = h_tier
        if bname:
            item["name"] = bname
        buildings_out.append(item)

    # Landcover compact integer code per grid cell: 0=urban, 1=road, 2=building, 3=veg, 4=water
    lc = np.zeros((ny_g, nx_g), dtype=np.int8)
    lc = np.where(r_mask > 0.5, 1, lc)
    lc = np.where(b_mask > 0.5, 2, lc)
    lc = np.where(v_mask > 0.5, 3, lc)
    lc = np.where(w_mask > 0.5, 4, lc)

    def flat_round(arr: np.ndarray, dec: int) -> list[float]:
        return [round(float(x), dec) for x in arr.reshape(-1)]

    flood_peak = flood_res["flood_peak"]
    inundated_mask = flood_peak >= 0.08
    temp_c = uhi_res["temp_c"]
    uhi_dt = uhi_res["uhi_dt"]

    total_sec = round(time.time() - t_start, 2)

    meta = {
        "case_key": case_key,
        "city": city_key,
        "city_name": city_name,
        "city_name_zh": preset_info.get("name_zh", city_name),
        "tagline": preset_info.get("tagline", "Custom OSM + GDAL Urban Digital Twin"),
        "heritage": is_heritage,
        "roof_palette": preset_info.get("roof_palette", "modern"),
        "center": [round(lon, 5), round(lat, 5)],
        "bbox": [round(min_lon, 5), round(min_lat, 5), round(max_lon, 5), round(max_lat, 5)],
        "radius_m": round(radius_m, 0),
        "grid_shape": [ny_g, nx_g],
        "cell_size_m": round(0.5 * (dx_m + dy_m), 1),
        "dem_source": rasters["dem_source"],
        "utm_epsg": rasters["utm_epsg"],
        "gdal_version": gdal.__version__,
        "osmnx_version": ox.__version__,
        "live_weather": live_weather,
        "params": {
            "city": city_key,
            "lat": round(lat, 5),
            "lon": round(lon, 5),
            "radius_m": round(radius_m, 0),
            "rainfall_mm_hr": round(params.rainfall_mm_hr, 1),
            "storm_duration_hr": round(params.storm_duration_hr, 1),
            "storm_surge_m": round(params.storm_surge_m, 2),
            "drainage_mm_hr": round(params.drainage_mm_hr, 1),
            "ambient_temp_c": round(params.ambient_temp_c, 1),
            "wind_speed_ms": round(params.wind_speed_ms, 1),
            "wind_dir_deg": round(params.wind_dir_deg, 0),
            "traffic_demand": round(params.traffic_demand, 2),
            "flood_coupling": params.flood_coupling,
        },
        "kpis": {
            "osm_nodes": len(G.nodes),
            "osm_roads": len(traffic_res["roads"]),
            "osm_buildings": len(buildings_out),
            "dem_min_m": round(float(np.min(dem)), 1),
            "dem_max_m": round(float(np.max(dem)), 1),
            "mean_slope_deg": round(float(np.mean(slope)), 1),
            "peak_flood_m": round(float(np.percentile(flood_peak, 99.5)), 2),
            "max_flood_vel_ms": round(float(np.percentile(flood_res["flood_vel"], 99.5)), 2),
            "flooded_area_pct": round(float(np.mean(inundated_mask) * 100.0), 1),
            "flooded_buildings": flooded_buildings,
            "max_surface_temp_c": round(float(np.percentile(temp_c, 99.5)), 1),
            "mean_surface_temp_c": round(float(np.mean(temp_c)), 1),
            "peak_uhi_dt_c": round(float(np.percentile(uhi_dt, 99.0)), 1),
            "rural_ref_c": uhi_res["rural_ref_c"],
            "mean_svf": round(float(np.mean(uhi_res["svf"])), 2),
            **traffic_res["stats"],
        },
        "timing_sec": {
            "osm_fetch": osm_sec,
            "gdal_dem": gdal_sec,
            "multiphysics": sim_sec,
            "total": total_sec,
        },
    }

    scene = {
        "grid": {
            "nx": nx_g,
            "ny": ny_g,
            "bbox": meta["bbox"],
            "dem": flat_round(dem, 1),
            "slope": flat_round(slope, 1),
            "flood_t25": flat_round(flood_res["flood_t25"], 2),
            "flood_t50": flat_round(flood_res["flood_t50"], 2),
            "flood_t75": flat_round(flood_res["flood_t75"], 2),
            "flood_peak": flat_round(flood_peak, 2),
            "flood_vel": flat_round(flood_res["flood_vel"], 2),
            "temp_c": flat_round(temp_c, 1),
            "uhi_dt": flat_round(uhi_dt, 1),
            "svf": flat_round(uhi_res["svf"], 2),
            "lc": [int(x) for x in lc.reshape(-1)],
        },
        "buildings": buildings_out,
        "roads": traffic_res["roads"],
        "trips": traffic_res["trips"],
        "wind_paths": uhi_res["wind_paths"],
        "landmarks": preset_info.get("landmarks", []),
        "charts": {
            "hydrograph": flood_res["hydrograph"],
            "thermal_profile": uhi_res["thermal_profile"],
            "speed_hist": traffic_res["speed_hist"],
        },
    }

    return {"meta": meta, "scene": scene}
