"""
Modal Serverless Linux Compute Engine for UrbanGeoSim 3D.
Real OSMnx road/building extraction + GDAL DEM GeoTIFF & rasterization + Open-Meteo live weather
+ 2D Shallow-Water Flood Inundation + 2D Urban Heat Island PDE + OSMnx BPR Traffic Flow.
"""

import os
from pathlib import Path

import modal

app = modal.App("urban-geophysics-3d")
HERE = Path(__file__).parent
osm_vol = modal.Volume.from_name("urban-osm-cache", create_if_missing=True)

image = (
    modal.Image.micromamba(python_version="3.11")
    .micromamba_install(
        "gdal",
        "geopandas",
        "shapely>=2.0",
        "pyproj",
        "scipy",
        "networkx",
        "numpy",
        "pillow",
        "requests",
        "scikit-learn",
        channels=["conda-forge"],
    )
    .pip_install("osmnx>=2.0.0", "fastapi[standard]")
    .add_local_file(str(HERE / "geospatial_solver.py"), "/app/geospatial_solver.py", copy=True)
)


@app.function(
    image=image,
    cpu=4.0,
    memory=4096,
    timeout=300,
    scaledown_window=120,
    volumes={"/cache/osmnx": osm_vol},
    secrets=[modal.Secret.from_name("pipe-calc3d-secrets")],
)
@modal.asgi_app()
def fastapi_app():
    import sys

    sys.path.insert(0, "/app")
    from fastapi import Body, FastAPI, Header, HTTPException
    from geospatial_solver import CITY_PRESETS, UrbanSimParams, run_urban_multiphysics

    web_app = FastAPI(title="UrbanGeoSim 3D — OSMnx + GDAL + Multiphysics Cloud Engine")

    @web_app.get("/health")
    def health():
        from osgeo import gdal
        import osmnx as ox

        return {
            "status": "ok",
            "rev": "v2-vol-cache-gdal-osmnx",
            "engine": "Modal-Linux-OSMnx-GDAL-SWE-UHI-BPR",
            "gdal_version": gdal.__version__,
            "osmnx_version": ox.__version__,
            "cities": list(CITY_PRESETS.keys()),
        }

    @web_app.post("/simulate")
    def simulate(payload: dict = Body(...), authorization: str | None = Header(default=None)):
        expected = os.environ.get("COMPUTE_AUTH_TOKEN", "")
        if expected and (not authorization or authorization != f"Bearer {expected}"):
            raise HTTPException(status_code=401, detail="Unauthorized")
        try:
            params = UrbanSimParams(
                city=str(payload.get("city", "shanghai_lujiazui")),
                lat=float(payload["lat"]) if payload.get("lat") is not None else None,
                lon=float(payload["lon"]) if payload.get("lon") is not None else None,
                radius_m=float(payload.get("radius_m", 900.0)),
                rainfall_mm_hr=float(payload.get("rainfall_mm_hr", 85.0)),
                storm_duration_hr=float(payload.get("storm_duration_hr", 3.0)),
                storm_surge_m=float(payload.get("storm_surge_m", 0.6)),
                drainage_mm_hr=float(payload.get("drainage_mm_hr", 24.0)),
                ambient_temp_c=float(payload.get("ambient_temp_c", 35.0)),
                wind_speed_ms=float(payload.get("wind_speed_ms", 3.5)),
                wind_dir_deg=float(payload.get("wind_dir_deg", 135.0)),
                traffic_demand=float(payload.get("traffic_demand", 1.25)),
                flood_coupling=bool(payload.get("flood_coupling", True)),
            )
            result = run_urban_multiphysics(params)
            try:
                osm_vol.commit()
            except Exception:
                pass
            return result
        except Exception as exc:
            import traceback

            raise HTTPException(status_code=500, detail=f"{exc}\n{traceback.format_exc()[-1000:]}")

    return web_app
