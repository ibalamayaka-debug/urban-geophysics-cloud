# UrbanGeoSim 3D — OSMnx + GDAL + Deck.gl Cloud Urban Multiphysics Digital Twin

[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-Live%20Web%20App-F38020?logo=cloudflare&logoColor=white)](https://urban-geophysics-cloud.ibalamayaka.workers.dev)
[![Modal Cloud](https://img.shields.io/badge/Modal-Linux%20GDAL%20%2B%20OSMnx-00D26A)](https://modal.com)
[![Deck.gl + MapLibre](https://img.shields.io/badge/Deck.gl%209%20%2B%20MapLibre%20GL-3D%20Command%20Center-22D3EE)](#)

An end-to-end cloud-native **3D Urban Geospatial Multiphysics Platform** that ingests real **OpenStreetMap** road networks & 3D buildings (`OSMnx`), real **SRTM / Copernicus Terrarium DEM** elevation rasters (`GDAL 3.x`), and live **Open-Meteo** meteorological telemetry on **Modal Linux serverless compute**, solves three coupled urban physics models, and streams interactive 3D visualizations to a **Deck.gl + MapLibre GL** command center deployed on **Cloudflare Workers**.

- **Live 3D Web Dashboard:** https://urban-geophysics-cloud.ibalamayaka.workers.dev
- **Cloud Compute Engine:** Modal Linux (`urban-geophysics-3d`, 4 vCPU / 4 GB RAM, `GDAL 3.13 + OSMnx + GeoPandas + SciPy`)
- **Edge Hosting & Caching:** Cloudflare Workers (`cf` CLI) with Hybrid Static Edge Assets (`/precomputed/`) + `URBAN_GEOPHYSICS_KV` + `RATE_LIMIT_KV`

---

## Coupled Linux Multiphysics Engines

1. **Real Geospatial Ingestion (`OSMnx` + `GDAL` + `Open-Meteo`)**
   - Extracts drivable road graphs, 3D building footprints/heights, water bodies, and urban parks via `OSMnx`.
   - Fetches real AWS Open Data Mapzen/Terrarium DEM tiles, builds GeoTIFFs via `osgeo.gdal`, reprojects via `gdal.Warp` into WGS84 & local metric UTM, computes metric terrain derivatives via `gdal.DEMProcessing` (`slope`, `aspect`), and burns vector footprints into pixel-aligned rasters via `gdal.RasterizeLayer`.
   - Pulls live real-time weather (`temperature_2m`, `wind_speed_10m`, `wind_direction_10m`, `shortwave_radiation`, `relative_humidity_2m`) from Open-Meteo.

2. **Engine A — 2D Hydrodynamic Shallow-Water Flood Inundation**
   - Explicit flux-limited LISFLOOD-FP Manning shallow-water solver on the GDAL DEM + OSM building obstacle barrier + variable Manning roughness (roads vs buildings vs vegetation vs rivers).
   - Supports extreme rainfall hyetographs (`mm/h`), storm duration, urban drainage capacity, and coastal/river storm surge (`m`), outputting 4 interactive storm timeline stages (`25%`, `50%`, `75%`, `100%`) and a full hydrograph.

3. **Engine B — 2D Urban Heat Island (UHI) Surface Energy Balance PDE**
   - Computes 8-direction horizon ray-marched **Sky View Factor (SVF)** from the GDAL building height raster and topographic solar irradiance from GDAL `slope`/`aspect`.
   - Solves the 2D steady-state **Thermal Advection-Diffusion-Relaxation PDE** (`scipy.sparse.linalg.spsolve`) driven by solar absorption, canyon longwave trapping, anthropogenic heat, evaporative park/water cooling, and live wind advection, plus animated 3D cooling-corridor streamlines.

4. **Engine C — OSMnx Directed Road-Network Traffic Flow + Flood Rerouting**
   - Iterative **MSA User-Equilibrium Assignment** with the **BPR Volume-Delay Function** (`t = t0 * (1 + 0.15 * (V/C)^4)`) on the real OSM directed graph with GDAL road-slope impedance.
   - Couples directly with the Flood Engine: flooded streets (`>= 0.35 m`) close dynamically, forcing vehicles to reroute onto dry arterials while exporting 160+ animated 3D vehicle trajectories for Deck.gl `TripsLayer`.

---

## Architecture

```text
[Browser: Deck.gl 9 + MapLibre GL 4 + React 18]
        │  3D Extruded OSM Buildings, Flood Prisms, Thermal Field,
        │  Animated Vehicle TripsLayer & Wind Cooling Corridors
        ▼
[Cloudflare Worker (cf CLI) · urban-geophysics-cloud]
   ├── GET  /api/cases                -> Static Edge Index + URBAN_GEOPHYSICS_KV
   ├── GET  /api/results/:key/:file   -> KV Cache -> Fallback Static Edge /precomputed/
   └── POST /api/simulate             -> Rate Limit (RATE_LIMIT_KV) -> Modal Linux Cloud
                                                │
                                                ▼
[Modal Serverless Linux Container · urban-geophysics-3d]
   └── FastAPI -> OSMnx (Overpass) + GDAL 3.13 (Terrarium DEM) + Open-Meteo
               -> 2D SWE Flood + 2D UHI Sparse PDE + OSMnx BPR Traffic
```

---

## Precomputed Chinese Ancient Heritage & Global City Digital Twins (Instant Edge Load)

| Site / City | Region | Key Scenario |
|---|---|---|
| **Beijing · The Forbidden City (北京·故宫紫禁城)** | CN · Heritage | 1,500 real OSM palace halls (245 named), 3-tier white marble Sumeru terrace flood defense, Tongzi Moat & Jingshan Hill (`38–84m` GDAL DEM) |
| **Beijing · Temple of Heaven (北京·天坛祈年殿)** | CN · Heritage | Triple-eave azure glazed rotunda (`38m`), Imperial Vault (`19.2m`), Circular Mound Altar & ancient cypress forest cooling island |
| **Shanghai · Lujiazui & The Bund** | CN | Huangpu River typhoon surge (`95 mm/h`), supertall UHI canyon & CBD arterials |
| **Tokyo · Shibuya & Omotesando** | JP | Shibuya valley flash-flood basin, intense heatwave (`38°C`) & dense traffic |
| **New York · Lower Manhattan** | US | Hudson/East River coastal storm surge (`1.25 m`), SVF shadow & Wall St grid |
| **Sydney · CBD & Circular Quay** | AU | Steep harbour GDAL DEM relief, sea-breeze cooling corridor & arterial flow |
| **London · Canary Wharf & Thames** | UK | Thames tidal docklands inundation & skyscraper thermal plume |
| **Singapore · Marina Bay** | SG | Equatorial monsoon (`120 mm/h`), tropical UHI & Gardens-by-the-Bay cooling |

Any custom `(lat, lon)` coordinate or modified storm/heatwave/traffic parameter can be launched live on Modal Linux directly from the dashboard.

---

## Development & Deployment

```bash
# 1. Deploy Modal Linux OSMnx + GDAL compute engine
modal deploy compute/modal_app.py

# 2. Precompute the 6 flagship global city scenes
python3 compute/precompute_cities.py

# 3. Build & deploy frontend + Worker via Cloudflare cf CLI
npm install
npx cf build
npx cf deploy --prebuilt --secrets-file /path/to/worker.env.secrets
```
