import React, { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { ColumnLayer, PathLayer, PolygonLayer, TextLayer } from "@deck.gl/layers";
import { TripsLayer } from "@deck.gl/geo-layers";
import type { PickingInfo } from "@deck.gl/core";
import type {
  BuildingItem,
  CaseMeta,
  FloodStep,
  LandmarkItem,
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

interface RoofTierDatum {
  poly3d: [number, number, number][];
  extrudeH: number;
  src: BuildingItem;
  isRidge: boolean;
}

// Inset a 2D polygon toward its centroid and lift to zBase for stepped Chinese palace eaves
function makeLiftedInsetPoly(
  poly: [number, number][],
  scale: number,
  zBase: number
): [number, number, number][] {
  const n = poly.length;
  if (n < 3) return [];
  let cx = 0;
  let cy = 0;
  const cnt = poly[0][0] === poly[n - 1][0] && poly[0][1] === poly[n - 1][1] ? n - 1 : n;
  for (let i = 0; i < cnt; i++) {
    cx += poly[i][0];
    cy += poly[i][1];
  }
  cx /= Math.max(1, cnt);
  cy /= Math.max(1, cnt);
  return poly.map(([x, y]) => [cx + (x - cx) * scale, cy + (y - cy) * scale, zBase]);
}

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
      center: [116.3907, 39.9169],
      zoom: 15.1,
      pitch: 58,
      bearing: -16,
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
        zoom: meta.heritage ? 15.15 : 14.65,
        pitch: meta.heritage ? 58 : 54,
        bearing: meta.heritage ? -16 : -22,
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

  // Precompute authentic multi-tier Chinese ancient palace 3D geometry (Sumeru terrace + double-eave glazed roofs)
  const { heritageTerraces, heritageWallBodies, heritageRoofs } = useMemo(() => {
    if (!scene || !meta?.heritage) {
      return {
        heritageTerraces: [] as RoofTierDatum[],
        heritageWallBodies: [] as RoofTierDatum[],
        heritageRoofs: [] as RoofTierDatum[],
      };
    }
    const baseDem = demRange[0];
    const terraces: RoofTierDatum[] = [];
    const bodies: RoofTierDatum[] = [];
    const roofs: RoofTierDatum[] = [];

    for (const b of scene.buildings) {
      const ht = b.ht ?? 0;
      // Lift palaces sitting on elevated terrain (e.g., Jingshan Hill Wanchun Pavilion sits +40m above Forbidden City!)
      const terrainLift = Math.max(0, (b.dem - baseDem) * 0.72);
      if (ht >= 2) {
        const terraceH = Math.min(7.5, Math.max(2.6, b.h * 0.22));
        const bodyH = b.h * 0.42;
        const lowerRoofH = b.h * 0.2;
        const upperRidgeH = b.h * 0.18;

        terraces.push({
          poly3d: makeLiftedInsetPoly(b.poly, 1.06, terrainLift),
          extrudeH: terraceH,
          src: b,
          isRidge: false,
        });
        bodies.push({
          poly3d: makeLiftedInsetPoly(b.poly, 0.96, terrainLift + terraceH),
          extrudeH: bodyH,
          src: b,
          isRidge: false,
        });
        roofs.push({
          poly3d: makeLiftedInsetPoly(b.poly, 1.02, terrainLift + terraceH + bodyH),
          extrudeH: lowerRoofH,
          src: b,
          isRidge: false,
        });
        roofs.push({
          poly3d: makeLiftedInsetPoly(b.poly, 0.56, terrainLift + terraceH + bodyH + lowerRoofH),
          extrudeH: upperRidgeH,
          src: b,
          isRidge: true,
        });
      } else if (ht === 1) {
        const bodyH = b.h * 0.65;
        const roofH = b.h * 0.35;
        bodies.push({
          poly3d: makeLiftedInsetPoly(b.poly, 1.0, terrainLift),
          extrudeH: bodyH,
          src: b,
          isRidge: false,
        });
        roofs.push({
          poly3d: makeLiftedInsetPoly(b.poly, 0.88, terrainLift + bodyH),
          extrudeH: roofH,
          src: b,
          isRidge: false,
        });
      } else {
        bodies.push({
          poly3d: makeLiftedInsetPoly(b.poly, 1.0, terrainLift),
          extrudeH: b.h,
          src: b,
          isRidge: false,
        });
      }
    }
    return { heritageTerraces: terraces, heritageWallBodies: bodies, heritageRoofs: roofs };
  }, [scene, meta, demRange]);

  // Build & push Deck.gl 3D layers into MapboxOverlay
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay || !scene) return;

    const isHeritage = Boolean(meta?.heritage);
    const isAzure = meta?.roof_palette === "azure_heaven";
    const useImperialModel = isHeritage && (mode === "heritage" || mode === "coupled");

    const handleHover = (info: PickingInfo) => {
      if (!info.object) {
        setHover(null);
        return;
      }
      const lid = info.layer?.id || "";
      if (
        lid === "osm-buildings-3d" ||
        lid === "heritage-terrace-3d" ||
        lid === "heritage-walls-3d" ||
        lid === "heritage-roofs-3d"
      ) {
        const b: BuildingItem =
          lid === "osm-buildings-3d" ? (info.object as BuildingItem) : (info.object as RoofTierDatum).src;
        const title = b.name
          ? `${b.name}${b.ht === 2 ? " · 皇家主殿" : ""}`
          : `OSM Building (${b.cat})`;
        const rows: Array<[string, string]> = [
          ["Height", `${b.h.toFixed(1)} m`],
          ["GDAL DEM", `${b.dem.toFixed(1)} m`],
          [
            "Flood Depth",
            b.ht === 2 && b.fl === 0
              ? "0.00 m (须弥座防洪)"
              : `${b.fl.toFixed(2)} m`,
          ],
          ["Surface Temp", `${b.t.toFixed(1)} °C (+${b.uhi.toFixed(1)}° UHI)`],
        ];
        setHover({ x: info.x, y: info.y, title, rows });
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

    // 1. Optional GDAL DEM Relief Prisms (auto-subtle in Heritage Jingshan Hill when enabled)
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
          elevationScale: 1.6,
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
          elevationScale: mode === "heat" ? 4.2 : 1.5,
          getPosition: (d) => d.position,
          getElevation: (d) => Math.max(0.4, d.uhi),
          getFillColor: (d) => {
            const c = lerpColor(HEAT_RAMP, d.uhi);
            return [c[0], c[1], c[2], mode === "heat" ? 168 : 82];
          },
          onHover: handleHover,
          updateTriggers: { getFillColor: [mode], elevationScale: [mode] },
        })
      );
    }

    // 3. 2D Shallow-Water Hydrodynamic Flood Inundation 3D Surface
    if (
      layers.floodSurface &&
      (mode === "flood" || mode === "coupled" || mode === "heritage") &&
      floodedCells.length > 0
    ) {
      deckLayers.push(
        new ColumnLayer<GridCellDatum>({
          id: "flood-inundation-3d",
          data: floodedCells,
          diskResolution: 4,
          angle: 45,
          radius: cellRadiusM * 1.04,
          extruded: true,
          pickable: true,
          elevationScale: mode === "heritage" ? 4.5 : 15,
          getPosition: (d) => d.position,
          getElevation: (d) => d.flood,
          getFillColor: (d) => {
            const c = lerpColor(FLOOD_RAMP, d.flood);
            return mode === "heritage" ? [14, 165, 233, Math.min(175, c[3])] : c;
          },
          material: { ambient: 0.65, diffuse: 0.6, shininess: 90, specularColor: [140, 240, 255] },
          onHover: handleHover,
          updateTriggers: { getElevation: [floodStep, mode], getFillColor: [floodStep, mode] },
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
          widthMinPixels: mode === "traffic" ? 2.2 : 1.1,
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
            if (mode === "heat" || mode === "heritage") {
              return [148, 163, 184, 95];
            }
            return lerpColor(TRAFFIC_RAMP, d.vc);
          },
          onHover: handleHover,
          updateTriggers: { getColor: [mode], getWidth: [mode] },
        })
      );
    }

    // 5. Real Extruded 3D OpenStreetMap Buildings (Authentic Imperial Chinese 3-Tier Palace vs Modern Urban)
    if (layers.buildings && scene.buildings.length > 0) {
      if (useImperialModel) {
        // 5A. White Marble Sumeru Terrace Bases (汉白玉三台须弥座)
        if (heritageTerraces.length > 0) {
          deckLayers.push(
            new PolygonLayer<RoofTierDatum>({
              id: "heritage-terrace-3d",
              data: heritageTerraces,
              extruded: true,
              pickable: true,
              getPolygon: (d) => d.poly3d,
              getElevation: (d) => d.extrudeH,
              getFillColor: [238, 242, 247, 250],
              material: { ambient: 0.55, diffuse: 0.72, shininess: 40, specularColor: [255, 255, 255] },
              onHover: handleHover,
            })
          );
        }
        // 5B. Vermilion Palace Walls (朱红宫墙) & Surrounding Historic Siheyuan Courtyard Houses
        deckLayers.push(
          new PolygonLayer<RoofTierDatum>({
            id: "heritage-walls-3d",
            data: heritageWallBodies,
            extruded: true,
            pickable: true,
            getPolygon: (d) => d.poly3d,
            getElevation: (d) => d.extrudeH,
            getFillColor: (d) => {
              const ht = d.src.ht ?? 0;
              if (ht === 2) return [153, 27, 27, 248]; // deep imperial vermilion
              if (ht === 1) return [180, 42, 42, 238]; // palace courtyard crimson
              return [68, 79, 98, 200]; // traditional grey-brick Beijing hutong/siheyuan
            },
            material: { ambient: 0.48, diffuse: 0.72, shininess: 32, specularColor: [255, 210, 175] },
            onHover: handleHover,
          })
        );
        // 5C. Stepped Glazed Imperial Roofs (鎏金琉璃黄瓦 / 天坛霁蓝琉璃瓦)
        if (heritageRoofs.length > 0) {
          deckLayers.push(
            new PolygonLayer<RoofTierDatum>({
              id: "heritage-roofs-3d",
              data: heritageRoofs,
              extruded: true,
              pickable: true,
              getPolygon: (d) => d.poly3d,
              getElevation: (d) => d.extrudeH,
              getFillColor: (d) => {
                const ht = d.src.ht ?? 0;
                if (isAzure) {
                  if (d.isRidge) return [250, 204, 21, 255]; // golden finial crown (鎏金宝顶)
                  return ht === 2 ? [29, 78, 216, 252] : [59, 130, 246, 235]; // royal azure glaze (霁蓝琉璃)
                }
                if (d.isRidge) return [253, 224, 71, 255]; // imperial bright gold ridge
                return ht === 2 ? [234, 179, 8, 250] : [217, 138, 16, 238]; // imperial golden glazed tiles
              },
              material: {
                ambient: 0.52,
                diffuse: 0.78,
                shininess: 85,
                specularColor: isAzure ? [147, 197, 253] : [254, 240, 138],
              },
              onHover: handleHover,
            })
          );
        }
      } else {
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
                if (d.ht === 2 && d.fl === 0) return [234, 179, 8, 235]; // Highlight flood-safe imperial halls!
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
    }

    // 6. Floating 3D Architectural Landmark Callouts (for Chinese Ancient Heritage)
    if (scene.landmarks && scene.landmarks.length > 0) {
      deckLayers.push(
        new TextLayer<LandmarkItem>({
          id: "heritage-landmarks-text",
          data: scene.landmarks,
          getPosition: (d) => [d.lon, d.lat, d.h + 10],
          getText: (d) => d.name,
          getSize: 13,
          sizeUnits: "pixels",
          getColor: [254, 249, 195, 255],
          background: true,
          getBackgroundColor: [15, 23, 42, 215],
          getBorderColor: [234, 179, 8, 200],
          getBorderWidth: 1,
          backgroundPadding: [6, 3],
          fontFamily: '"Inter", "PingFang SC", "Microsoft YaHei", sans-serif',
          fontWeight: 700,
          characterSet: "auto",
          billboard: true,
          getTextAnchor: "middle",
          getAlignmentBaseline: "bottom",
        })
      );
    }

    // 7. Animated 3D Vehicle Trajectories (TripsLayer)
    if (layers.trips && (mode === "traffic" || mode === "coupled" || mode === "heritage") && scene.trips.length > 0) {
      deckLayers.push(
        new TripsLayer<TripItem>({
          id: "traffic-trips-3d",
          data: scene.trips,
          getPath: (d) => d.path,
          getTimestamps: (d) => d.timestamps,
          getColor: (d) => {
            if (d.tier === 3) return [34, 211, 238];
            if (d.tier === 2) return [251, 113, 133];
            if (d.tier === 1) return [250, 204, 21];
            return [52, 211, 153];
          },
          opacity: mode === "heritage" ? 0.72 : 0.96,
          widthMinPixels: mode === "heritage" ? 2.4 : 3.4,
          widthMaxPixels: 7,
          capRounded: true,
          jointRounded: true,
          trailLength: 24,
          currentTime: animTime,
          fadeTrail: true,
        })
      );
    }

    // 8. Animated 3D Wind & Urban Cooling Corridor Streamlines (TripsLayer)
    if (
      layers.windPaths &&
      (mode === "heat" || mode === "coupled" || mode === "heritage") &&
      scene.wind_paths.length > 0
    ) {
      deckLayers.push(
        new TripsLayer<WindPathItem>({
          id: "wind-corridors-3d",
          data: scene.wind_paths,
          getPath: (d) => d.path,
          getTimestamps: (d) => d.timestamps,
          getColor: (d) => (d.cooling ? [56, 189, 248] : [251, 146, 60]),
          opacity: mode === "heritage" ? 0.65 : 0.88,
          widthMinPixels: 2.5,
          widthMaxPixels: 5.5,
          capRounded: true,
          trailLength: 32,
          currentTime: animTime,
          fadeTrail: true,
        })
      );
    }

    overlay.setProps({ layers: deckLayers });
  }, [
    scene,
    meta,
    mode,
    floodStep,
    layers,
    animTime,
    gridCells,
    floodedCells,
    cellRadiusM,
    demRange,
    heritageTerraces,
    heritageWallBodies,
    heritageRoofs,
  ]);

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
