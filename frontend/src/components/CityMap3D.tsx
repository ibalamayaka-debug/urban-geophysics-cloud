import React, { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { ColumnLayer, PathLayer, PolygonLayer } from "@deck.gl/layers";
import { TripsLayer } from "@deck.gl/geo-layers";
import type { PickingInfo } from "@deck.gl/core";
import type {
  BuildingItem,
  CaseMeta,
  FloodStep,
  LayerToggles,
  RoadItem,
  ScenePayload,
  SimMode,
  TripItem,
  WindPathItem,
} from "../types";

export interface CameraPresetCommand {
  id: number;
  pitch: number;
  bearing: number;
  zoom: number;
}

interface CityMap3DProps {
  meta: CaseMeta | null;
  scene: ScenePayload | null;
  mode: SimMode;
  floodStep: FloodStep;
  layers: LayerToggles;
  playing: boolean;
  autoOrbit: boolean;
  cameraCmd: CameraPresetCommand | null;
}

interface GridCellDatum {
  position: [number, number];
  dem: number;
  slope: number;
  flood: number;
  vel: number;
  temp: number;
  uhi: number;
  svf: number;
  lc: number;
}

interface HoverState {
  x: number;
  y: number;
  title: string;
  rows: Array<[string, string]>;
}

// Smooth color interpolation helpers
function lerpColor(
  stops: Array<[number, [number, number, number, number]]>,
  v: number
): [number, number, number, number] {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (v <= t1) {
      const f = (v - t0) / Math.max(1e-6, t1 - t0);
      return [
        Math.round(c0[0] + f * (c1[0] - c0[0])),
        Math.round(c0[1] + f * (c1[1] - c0[1])),
        Math.round(c0[2] + f * (c1[2] - c0[2])),
        Math.round(c0[3] + f * (c1[3] - c0[3])),
      ];
    }
  }
  return stops[stops.length - 1][1];
}

const FLOOD_RAMP: Array<[number, [number, number, number, number]]> = [
  [0.05, [14, 165, 233, 130]],
  [0.25, [6, 182, 212, 185]],
  [0.6, [37, 99, 235, 215]],
  [1.2, [109, 40, 217, 235]],
  [2.2, [217, 70, 239, 245]],
];

const HEAT_RAMP: Array<[number, [number, number, number, number]]> = [
  [0.0, [30, 64, 175, 225]],
  [1.5, [14, 165, 233, 230]],
  [3.0, [250, 204, 21, 238]],
  [4.8, [249, 115, 22, 245]],
  [6.8, [239, 68, 68, 250]],
  [9.0, [244, 63, 94, 255]],
];

const TRAFFIC_RAMP: Array<[number, [number, number, number, number]]> = [
  [0.0, [16, 185, 129, 215]],
  [0.45, [52, 211, 153, 225]],
  [0.75, [250, 204, 21, 240]],
  [1.05, [249, 115, 22, 250]],
  [1.35, [244, 63, 94, 255]],
];

const DEM_RAMP: Array<[number, [number, number, number, number]]> = [
  [0.0, [15, 23, 42, 180]],
  [0.25, [30, 58, 138, 195]],
  [0.5, [13, 148, 136, 205]],
  [0.75, [217, 119, 6, 215]],
  [1.0, [248, 250, 252, 230]],
];

const DARK_STYLE_URL = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";

export const CityMap3D: React.FC<CityMap3DProps> = ({
  meta,
  scene,
  mode,
  floodStep,
  layers,
  playing,
  autoOrbit,
  cameraCmd,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const overlayRef = useRef<MapboxOverlay | null>(null);
  const [animTime, setAnimTime] = useState(0);
  const [hover, setHover] = useState<HoverState | null>(null);
  const lastCityKeyRef = useRef<string>("");

  // Initialize MapLibre GL + Deck.gl MapboxOverlay once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: DARK_STYLE_URL,
      center: [121.4998, 31.2365],
      zoom: 14.6,
      pitch: 54,
      bearing: -24,
      antialias: true,
      maxPitch: 74,
    });

    const overlay = new MapboxOverlay({
      interleaved: false,
      layers: [],
    });
    map.addControl(overlay as unknown as maplibregl.IControl);
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");

    mapRef.current = map;
    overlayRef.current = overlay;

    return () => {
      try {
        map.removeControl(overlay as unknown as maplibregl.IControl);
      } catch {}
      map.remove();
      mapRef.current = null;
      overlayRef.current = null;
    };
  }, []);

  // Fly smoothly whenever active city/center changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !meta) return;
    const key = `${meta.city}:${meta.center[0]}:${meta.center[1]}`;
    if (key !== lastCityKeyRef.current) {
      lastCityKeyRef.current = key;
      map.flyTo({
        center: meta.center,
        zoom: 14.65,
        pitch: 54,
        bearing: -22,
        duration: 1500,
        essential: true,
      });
    }
  }, [meta]);

  // Respond to explicit camera preset button clicks
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !cameraCmd) return;
    map.easeTo({
      pitch: cameraCmd.pitch,
      bearing: cameraCmd.bearing,
      zoom: cameraCmd.zoom,
      duration: 950,
    });
  }, [cameraCmd]);

  // 60 FPS Animation loop for Deck.gl TripsLayer (Traffic & Wind) + Optional Auto-Orbit
  useEffect(() => {
    if (!playing && !autoOrbit) return;
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      if (playing) {
        setAnimTime((prev) => (prev + dt * 16.0) % 180.0);
      }
      if (autoOrbit && mapRef.current && !mapRef.current.isMoving()) {
        mapRef.current.setBearing((mapRef.current.getBearing() + dt * 7.5) % 360);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, autoOrbit]);

  // Precompute grid cell centroids & attributes whenever scene or floodStep changes
  const { gridCells, floodedCells, cellRadiusM, demRange } = useMemo(() => {
    if (!scene) {
      return {
        gridCells: [] as GridCellDatum[],
        floodedCells: [] as GridCellDatum[],
        cellRadiusM: 14,
        demRange: [0, 30] as [number, number],
      };
    }
    const g = scene.grid;
    const [minLon, minLat, maxLon, maxLat] = g.bbox;
    const dxLon = (maxLon - minLon) / g.nx;
    const dyLat = (maxLat - minLat) / g.ny;
    const flArr =
      floodStep === "t25"
        ? g.flood_t25
        : floodStep === "t50"
          ? g.flood_t50
          : floodStep === "t75"
            ? g.flood_t75
            : g.flood_peak;

    const all: GridCellDatum[] = [];
    const fl: GridCellDatum[] = [];
    let dMin = Infinity;
    let dMax = -Infinity;

    for (let r = 0; r < g.ny; r++) {
      const lat = maxLat - (r + 0.5) * dyLat;
      for (let c = 0; c < g.nx; c++) {
        const idx = r * g.nx + c;
        const lon = minLon + (c + 0.5) * dxLon;
        const dem = g.dem[idx] ?? 0;
        if (dem < dMin) dMin = dem;
        if (dem > dMax) dMax = dem;
        const datum: GridCellDatum = {
          position: [lon, lat],
          dem,
          slope: g.slope[idx] ?? 0,
          flood: flArr[idx] ?? 0,
          vel: g.flood_vel[idx] ?? 0,
          temp: g.temp_c[idx] ?? 32,
          uhi: g.uhi_dt[idx] ?? 0,
          svf: g.svf[idx] ?? 0.7,
          lc: g.lc[idx] ?? 0,
        };
        all.push(datum);
        if (datum.flood >= 0.06) {
          fl.push(datum);
        }
      }
    }
    const rad = meta ? Math.max(10, meta.cell_size_m * 0.56) : 14;
    return {
      gridCells: all,
      floodedCells: fl,
      cellRadiusM: rad,
      demRange: [dMin, Math.max(dMin + 1, dMax)] as [number, number],
    };
  }, [scene, floodStep, meta]);

  // Build & push Deck.gl 3D layers into MapboxOverlay
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay || !scene) return;

    const handleHover = (info: PickingInfo) => {
      if (!info.object) {
        setHover(null);
        return;
      }
      const lid = info.layer?.id || "";
      if (lid === "osm-buildings-3d") {
        const b = info.object as BuildingItem;
        setHover({
          x: info.x,
          y: info.y,
          title: `OSM Building (${b.cat})`,
          rows: [
            ["Height", `${b.h.toFixed(1)} m`],
            ["GDAL DEM", `${b.dem.toFixed(1)} m`],
            ["Flood Depth", `${b.fl.toFixed(2)} m`],
            ["Surface Temp", `${b.t.toFixed(1)} °C (+${b.uhi.toFixed(1)}° UHI)`],
          ],
        });
      } else if (lid === "osm-roads-3d") {
        const r = info.object as RoadItem;
        setHover({
          x: info.x,
          y: info.y,
          title: `OSM Road · ${r.hw}`,
          rows: [
            ["Status", r.blk ? "FLOOD BLOCKED" : "OPEN"],
            ["BPR Speed", `${r.spd.toFixed(1)} km/h`],
            ["V/C Ratio", `${r.vc.toFixed(2)} (${Math.round(r.flow)} veh/h)`],
            ["Flood / Slope", `${r.fl.toFixed(2)} m · ${r.slp.toFixed(1)}%`],
          ],
        });
      } else if (lid === "flood-inundation-3d" || lid === "thermal-uhi-field" || lid === "dem-relief-layer") {
        const cell = info.object as GridCellDatum;
        setHover({
          x: info.x,
          y: info.y,
          title: `GDAL Cell (${meta?.cell_size_m ?? 28}m)`,
          rows: [
            ["DEM / Slope", `${cell.dem.toFixed(1)} m · ${cell.slope.toFixed(1)}°`],
            ["Flood Depth", `${cell.flood.toFixed(2)} m (${cell.vel.toFixed(2)} m/s)`],
            ["Temp / UHI", `${cell.temp.toFixed(1)} °C (+${cell.uhi.toFixed(1)}°C)`],
            ["Sky View (SVF)", `${cell.svf.toFixed(2)}`],
          ],
        });
      } else {
        setHover(null);
      }
    };

    const deckLayers: any[] = [];

    // 1. Optional GDAL DEM Relief Prisms
    if (layers.demRelief && gridCells.length > 0) {
      deckLayers.push(
        new ColumnLayer<GridCellDatum>({
          id: "dem-relief-layer",
          data: gridCells,
          diskResolution: 4,
          angle: 45,
          radius: cellRadiusM * 0.96,
          extruded: true,
          pickable: true,
          elevationScale: 2.2,
          getPosition: (d) => d.position,
          getElevation: (d) => Math.max(0.5, d.dem - demRange[0]),
          getFillColor: (d) =>
            lerpColor(DEM_RAMP, (d.dem - demRange[0]) / Math.max(1, demRange[1] - demRange[0])),
          onHover: handleHover,
          updateTriggers: { getElevation: [demRange], getFillColor: [demRange] },
        })
      );
    }

    // 2. Urban Heat Island Thermal Canopy Field
    if (layers.thermalField && (mode === "heat" || mode === "coupled") && gridCells.length > 0) {
      deckLayers.push(
        new ColumnLayer<GridCellDatum>({
          id: "thermal-uhi-field",
          data: gridCells,
          diskResolution: 6,
          radius: cellRadiusM * 0.94,
          extruded: true,
          pickable: true,
          elevationScale: mode === "heat" ? 4.2 : 1.8,
          getPosition: (d) => d.position,
          getElevation: (d) => Math.max(0.4, d.uhi),
          getFillColor: (d) => {
            const c = lerpColor(HEAT_RAMP, d.uhi);
            return [c[0], c[1], c[2], mode === "heat" ? 168 : 95];
          },
          onHover: handleHover,
          updateTriggers: { getFillColor: [mode], elevationScale: [mode] },
        })
      );
    }

    // 3. 2D Shallow-Water Hydrodynamic Flood Inundation 3D Surface
    if (layers.floodSurface && (mode === "flood" || mode === "coupled") && floodedCells.length > 0) {
      deckLayers.push(
        new ColumnLayer<GridCellDatum>({
          id: "flood-inundation-3d",
          data: floodedCells,
          diskResolution: 4,
          angle: 45,
          radius: cellRadiusM * 1.05,
          extruded: true,
          pickable: true,
          elevationScale: 16,
          getPosition: (d) => d.position,
          getElevation: (d) => d.flood,
          getFillColor: (d) => lerpColor(FLOOD_RAMP, d.flood),
          material: { ambient: 0.65, diffuse: 0.6, shininess: 90, specularColor: [140, 240, 255] },
          onHover: handleHover,
          updateTriggers: { getElevation: [floodStep], getFillColor: [floodStep] },
        })
      );
    }

    // 4. OSMnx Directed Road Network (BPR Congestion + Flood Closures)
    if (layers.roads && scene.roads.length > 0) {
      deckLayers.push(
        new PathLayer<RoadItem>({
          id: "osm-roads-3d",
          data: scene.roads,
          pickable: true,
          widthUnits: "meters",
          widthMinPixels: mode === "traffic" ? 2.2 : 1.2,
          widthMaxPixels: 10,
          capRounded: true,
          jointRounded: true,
          getPath: (d) => d.path,
          getWidth: (d) => {
            if (d.blk) return 10;
            if (d.hw.includes("motorway") || d.hw.includes("trunk")) return 9.5;
            if (d.hw.includes("primary")) return 7.5;
            if (d.hw.includes("secondary")) return 5.5;
            return 3.8;
          },
          getColor: (d) => {
            if (d.blk && (mode === "flood" || mode === "traffic" || mode === "coupled")) {
              return [244, 63, 94, 245];
            }
            if (mode === "flood") {
              return d.fl >= 0.08 ? [56, 189, 248, 220] : [71, 85, 105, 110];
            }
            if (mode === "heat") {
              return [100, 116, 139, 95];
            }
            return lerpColor(TRAFFIC_RAMP, d.vc);
          },
          onHover: handleHover,
          updateTriggers: { getColor: [mode], getWidth: [mode] },
        })
      );
    }

    // 5. Real Extruded 3D OpenStreetMap Buildings
    if (layers.buildings && scene.buildings.length > 0) {
      deckLayers.push(
        new PolygonLayer<BuildingItem>({
          id: "osm-buildings-3d",
          data: scene.buildings,
          extruded: true,
          wireframe: mode === "traffic",
          pickable: true,
          elevationScale: 1.0,
          getPolygon: (d) => d.poly,
          getElevation: (d) => d.h,
          getLineColor: [56, 189, 248, 75],
          getFillColor: (d) => {
            if (mode === "heat") {
              return lerpColor(HEAT_RAMP, d.uhi + 0.6);
            }
            if (mode === "flood") {
              if (d.fl >= 0.45) return [244, 63, 94, 235];
              if (d.fl >= 0.15) return [245, 158, 11, 225];
              if (d.fl >= 0.05) return [34, 211, 238, 210];
              const lum = Math.min(95, 32 + Math.round(d.h * 0.25));
              return [lum, lum + 18, lum + 44, 205];
            }
            if (mode === "traffic") {
              const lum = Math.min(82, 22 + Math.round(d.h * 0.2));
              return [lum, lum + 15, lum + 38, 175];
            }
            // coupled mode
            if (d.fl >= 0.25) return [34, 211, 238, 230];
            return lerpColor(HEAT_RAMP, d.uhi);
          },
          material: {
            ambient: 0.42,
            diffuse: 0.72,
            shininess: 52,
            specularColor: [110, 175, 255],
          },
          onHover: handleHover,
          updateTriggers: { getFillColor: [mode, floodStep], wireframe: [mode] },
        })
      );
    }

    // 6. Animated 3D Vehicle Trajectories (TripsLayer)
    if (layers.trips && (mode === "traffic" || mode === "coupled") && scene.trips.length > 0) {
      deckLayers.push(
        new TripsLayer<TripItem>({
          id: "traffic-trips-3d",
          data: scene.trips,
          getPath: (d) => d.path,
          getTimestamps: (d) => d.timestamps,
          getColor: (d) => {
            if (d.tier === 3) return [34, 211, 238]; // flood detour
            if (d.tier === 2) return [251, 113, 133]; // heavy congestion
            if (d.tier === 1) return [250, 204, 21]; // moderate flow
            return [52, 211, 153]; // smooth free-flow
          },
          opacity: 0.96,
          widthMinPixels: 3.4,
          widthMaxPixels: 7,
          capRounded: true,
          jointRounded: true,
          trailLength: 24,
          currentTime: animTime,
          fadeTrail: true,
        })
      );
    }

    // 7. Animated 3D Wind & Urban Cooling Corridor Streamlines (TripsLayer)
    if (layers.windPaths && (mode === "heat" || mode === "coupled") && scene.wind_paths.length > 0) {
      deckLayers.push(
        new TripsLayer<WindPathItem>({
          id: "wind-corridors-3d",
          data: scene.wind_paths,
          getPath: (d) => d.path,
          getTimestamps: (d) => d.timestamps,
          getColor: (d) => (d.cooling ? [56, 189, 248] : [251, 146, 60]),
          opacity: 0.88,
          widthMinPixels: 2.6,
          widthMaxPixels: 5.5,
          capRounded: true,
          trailLength: 32,
          currentTime: animTime,
          fadeTrail: true,
        })
      );
    }

    overlay.setProps({ layers: deckLayers });
  }, [scene, meta, mode, floodStep, layers, animTime, gridCells, floodedCells, cellRadiusM, demRange]);

  return (
    <div className="map-viewport">
      <div ref={containerRef} style={{ width: "100%", height: "100%" }} />
      <div className="map-vignette" />
      {hover && (
        <div
          className="deck-tooltip"
          style={{
            left: Math.min(window.innerWidth - 220, hover.x + 14),
            top: Math.max(76, hover.y - 12),
          }}
        >
          <div style={{ fontWeight: 700, color: "#67e8f9", marginBottom: 5, fontSize: 11.5 }}>
            {hover.title}
          </div>
          {hover.rows.map(([k, v]) => (
            <div
              key={k}
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: 12,
                padding: "1.5px 0",
              }}
            >
              <span style={{ color: "#94a3b8" }}>{k}</span>
              <span className="mono" style={{ fontWeight: 600, color: "#f8fafc" }}>
                {v}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
