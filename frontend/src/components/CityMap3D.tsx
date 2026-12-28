import React, { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { ColumnLayer, PathLayer, PolygonLayer, TextLayer } from "@deck.gl/layers";
import { TripsLayer } from "@deck.gl/geo-layers";
import { AmbientLight, DirectionalLight, LightingEffect, type PickingInfo } from "@deck.gl/core";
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

interface GroundFeatureDatum {
  poly3d: [number, number, number][];
  extrudeH: number;
  color: [number, number, number, number];
  label: string;
  detail: string;
}

// Warm golden-hour imperial sunlight so vermilion, gold, azure, jade, and marble glow vibrantly in 3D
const IMPERIAL_LIGHTING = new LightingEffect({
  ambientLight: new AmbientLight({
    color: [255, 246, 232],
    intensity: 2.15,
  }),
  sunLight: new DirectionalLight({
    color: [255, 242, 214],
    intensity: 2.6,
    direction: [-0.65, -0.55, -1.2],
  }),
  fillLight: new DirectionalLight({
    color: [186, 224, 255],
    intensity: 1.05,
    direction: [0.8, 0.7, -0.8],
  }),
});

// Helper: generate a 3D circular polygon centered at (lon, lat) with radius in meters
function makeCirclePoly3D(
  lon: number,
  lat: number,
  radiusM: number,
  zBase: number,
  segments = 36
): [number, number, number][] {
  const dLat = radiusM / 111320.0;
  const dLon = radiusM / (111320.0 * Math.cos((lat * Math.PI) / 180));
  const pts: [number, number, number][] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push([lon + Math.cos(a) * dLon, lat + Math.sin(a) * dLat, zBase]);
  }
  return pts;
}

// Helper: generate a 3D rectangle polygon
function makeRectPoly3D(
  minLon: number,
  minLat: number,
  maxLon: number,
  maxLat: number,
  zBase: number
): [number, number, number][] {
  return [
    [minLon, minLat, zBase],
    [maxLon, minLat, zBase],
    [maxLon, maxLat, zBase],
    [minLon, maxLat, zBase],
    [minLon, minLat, zBase],
  ];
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

function buildHeritageScenicFeatures(city: string): GroundFeatureDatum[] {
  if (city === "beijing_forbidden_city") {
    const feats: GroundFeatureDatum[] = [
      // Outer Tongzi Moat emerald-jade water basin framing the Forbidden City
      {
        poly3d: makeRectPoly3D(116.3854, 39.9110, 116.3961, 39.9219, 0.15),
        extrudeH: 0.35,
        color: [14, 138, 166, 232],
        label: "筒子河护城河 · Imperial Moat",
        detail: "52m wide Ming Dynasty moat & flood drainage basin",
      },
      // Inner Forbidden City warm imperial golden-ochre stone courtyard paving
      {
        poly3d: makeRectPoly3D(116.3864, 39.9118, 116.3951, 39.9211, 0.55),
        extrudeH: 0.45,
        color: [164, 139, 104, 240],
        label: "紫禁城御院广场 · Imperial Stone Courtyard",
        detail: "Warm sandstone & golden-brick paved palace precinct",
      },
      // Outer Court (太和殿大广场) sunlit pale ochre-ivory stone plaza
      {
        poly3d: makeRectPoly3D(116.3886, 39.9136, 116.3930, 39.9175, 1.02),
        extrudeH: 0.3,
        color: [198, 175, 138, 242],
        label: "太和殿广场 · Outer Court Grand Plaza",
        detail: "26,000 m² ceremonial courtyard paved with 15 layers of brick",
      },
      // Imperial Central Axis Marble Way (御道丹陛中轴线)
      {
        poly3d: makeRectPoly3D(116.39055, 39.9119, 116.39102, 39.9210, 1.35),
        extrudeH: 0.35,
        color: [238, 236, 228, 248],
        label: "北京中轴线御道 · Imperial Marble Axis",
        detail: "White marble royal ceremonial causeway (午门 -> 神武门)",
      },
      // Imperial Garden (御花园) lush jade-green courtyard
      {
        poly3d: makeRectPoly3D(116.3895, 39.9195, 116.3917, 39.9207, 1.05),
        extrudeH: 0.4,
        color: [34, 128, 72, 238],
        label: "御花园 · Imperial Garden",
        detail: "Ancient Ming cypresses, rockeries & cooling microclimate",
      },
      // Four-sided Vermilion Imperial City Walls (紫禁城红墙城垣)
      {
        poly3d: makeRectPoly3D(116.3863, 39.9117, 116.3952, 39.91205, 0.8),
        extrudeH: 9.5,
        color: [168, 34, 34, 248],
        label: "紫禁城南城墙 · South Imperial Wall",
        detail: "10m crimson defensive rampart",
      },
      {
        poly3d: makeRectPoly3D(116.3863, 39.92085, 116.3952, 39.92118, 0.8),
        extrudeH: 9.5,
        color: [168, 34, 34, 248],
        label: "紫禁城北城墙 · North Imperial Wall",
        detail: "10m crimson defensive rampart",
      },
      {
        poly3d: makeRectPoly3D(116.3863, 39.9117, 116.38665, 39.92118, 0.8),
        extrudeH: 9.5,
        color: [168, 34, 34, 248],
        label: "紫禁城西城墙 · West Imperial Wall",
        detail: "10m crimson defensive rampart",
      },
      {
        poly3d: makeRectPoly3D(116.39485, 39.9117, 116.3952, 39.92118, 0.8),
        extrudeH: 9.5,
        color: [168, 34, 34, 248],
        label: "紫禁城东城墙 · East Imperial Wall",
        detail: "10m crimson defensive rampart",
      },
      // Inner Golden Water River (内金水河) shimmering turquoise arc across Outer Court
      {
        poly3d: makeRectPoly3D(116.3885, 39.9130, 116.3931, 39.91335, 1.15),
        extrudeH: 0.35,
        color: [20, 178, 198, 245],
        label: "内金水河 · Inner Golden Water River",
        detail: "Bow-shaped imperial drainage & fire-suppression canal",
      },
      // Four Iconic Golden-Roofed Corner Watchtowers (故宫四角楼)
      ...(
        [
          [116.3865, 39.9210, "西北角楼 · NW Corner Tower"],
          [116.3950, 39.9210, "东北角楼 · NE Corner Tower"],
          [116.3865, 39.9119, "西南角楼 · SW Corner Tower"],
          [116.3950, 39.9119, "东南角楼 · SE Corner Tower"],
        ] as Array<[number, number, string]>
      ).flatMap(([lon, lat, lbl]): GroundFeatureDatum[] => [
        {
          poly3d: makeCirclePoly3D(lon, lat, 13, 10.2, 8),
          extrudeH: 10.0,
          color: [185, 28, 28, 255],
          label: lbl,
          detail: "27.5m multi-eave Ming watchtower (九梁十八柱七十二条脊)",
        },
        {
          poly3d: makeCirclePoly3D(lon, lat, 15, 20.2, 8),
          extrudeH: 5.5,
          color: [245, 178, 18, 255],
          label: lbl,
          detail: "Glazed golden imperial roof",
        },
        {
          poly3d: makeCirclePoly3D(lon, lat, 7, 25.7, 8),
          extrudeH: 4.0,
          color: [254, 240, 138, 255],
          label: lbl,
          detail: "Gilded finial crest",
        },
      ]),
    ];
    return feats;
  }

  if (city === "beijing_temple_of_heaven") {
    const qLon = 116.40662;
    const qLat = 39.88225;
    const hLon = 116.40692;
    const hLat = 39.87714;
    const yLon = 116.40695;
    const yLat = 39.87559;

    return [
      // Lush emerald-cypress park ground across the Temple of Heaven precinct
      {
        poly3d: makeRectPoly3D(116.3990, 39.8732, 116.4144, 39.8878, 0.15),
        extrudeH: 0.35,
        color: [24, 96, 56, 228],
        label: "天坛古柏林海 · Ming Ancient Cypress Woodland",
        detail: "Over 3,500 centuries-old cypresses forming a -5°C urban cooling island",
      },
      // Qigu Altar (祈谷坛) warm sandstone walled square enclosure
      {
        poly3d: makeRectPoly3D(116.4050, 39.8809, 116.4083, 39.8837, 0.55),
        extrudeH: 0.45,
        color: [184, 165, 132, 242],
        label: "祈谷坛院落 · Altar of Prayer Precinct",
        detail: "Sacred square enclosure symbolizing Earth (天圆地方)",
      },
      // Danbi Bridge (丹陛桥 / 海墁大道) 360m white marble causeway
      {
        poly3d: makeRectPoly3D(116.40652, 39.8776, 116.40712, 39.8811, 0.8),
        extrudeH: 2.2,
        color: [236, 240, 246, 252],
        label: "丹陛桥 · Danbi White Marble Bridge",
        detail: "360m × 29m elevated imperial avenue connecting Heaven & Earth",
      },
      // === 祈年殿 (Hall of Prayer for Good Harvests) 3-tier White Marble Altar + Triple-Eave Azure Rotunda ===
      {
        poly3d: makeCirclePoly3D(qLon, qLat, 46, 1.0, 48),
        extrudeH: 2.6,
        color: [244, 246, 250, 255],
        label: "祈年殿 · 三层汉白玉祈谷坛",
        detail: "Lower circular marble terrace (90m diameter)",
      },
      {
        poly3d: makeCirclePoly3D(qLon, qLat, 37, 3.6, 48),
        extrudeH: 2.4,
        color: [232, 237, 244, 255],
        label: "祈年殿 · 三层汉白玉祈谷坛",
        detail: "Middle circular marble terrace",
      },
      {
        poly3d: makeCirclePoly3D(qLon, qLat, 29, 6.0, 48),
        extrudeH: 2.2,
        color: [248, 250, 252, 255],
        label: "祈年殿 · 三层汉白玉祈谷坛",
        detail: "Upper marble platform (6m high)",
      },
      // Vermilion circular colonnade (朱红圆柱殿身)
      {
        poly3d: makeCirclePoly3D(qLon, qLat, 18.5, 8.2, 40),
        extrudeH: 10.5,
        color: [192, 28, 28, 255],
        label: "祈年殿 · Hall of Prayer (38m)",
        detail: "28 nanmu timber pillars built with zero nails (1420 AD)",
      },
      // Painted turquoise-jade dougong eaves (青绿和玺彩画斗拱)
      {
        poly3d: makeCirclePoly3D(qLon, qLat, 20.5, 18.7, 40),
        extrudeH: 2.2,
        color: [13, 148, 136, 255],
        label: "祈年殿 · 和玺彩画斗拱",
        detail: "Polychrome jade-green & gold dragon-phoenix eaves",
      },
      // Triple-eave Royal Sapphire-Azure Glazed Roofs (三重檐霁蓝琉璃瓦)
      {
        poly3d: makeCirclePoly3D(qLon, qLat, 22.0, 20.9, 44),
        extrudeH: 5.5,
        color: [29, 78, 216, 255],
        label: "祈年殿 · 三重檐霁蓝琉璃瓦",
        detail: "First royal azure glazed roof tier (symbolizing Heaven)",
      },
      {
        poly3d: makeCirclePoly3D(qLon, qLat, 16.5, 26.4, 40),
        extrudeH: 5.2,
        color: [37, 99, 235, 255],
        label: "祈年殿 · 三重檐霁蓝琉璃瓦",
        detail: "Second royal azure glazed roof tier",
      },
      {
        poly3d: makeCirclePoly3D(qLon, qLat, 10.5, 31.6, 36),
        extrudeH: 4.8,
        color: [59, 130, 246, 255],
        label: "祈年殿 · 三重檐霁蓝琉璃瓦",
        detail: "Top azure conical roof tier",
      },
      // Gilded spherical finial (鎏金宝顶)
      {
        poly3d: makeCirclePoly3D(qLon, qLat, 3.6, 36.4, 24),
        extrudeH: 3.4,
        color: [250, 204, 21, 255],
        label: "祈年殿 · 鎏金宝顶",
        detail: "38m golden bronze finial summit",
      },

      // === 皇穹宇 & 回音壁 (Imperial Vault of Heaven & Echo Wall) ===
      {
        poly3d: makeCirclePoly3D(hLon, hLat, 33, 0.6, 44),
        extrudeH: 3.8,
        color: [175, 36, 36, 240],
        label: "回音壁 · Circular Echo Wall",
        detail: "61.5m diameter acoustic vermilion brick wall",
      },
      {
        poly3d: makeCirclePoly3D(hLon, hLat, 30, 0.9, 44),
        extrudeH: 0.4,
        color: [194, 178, 146, 245],
        label: "皇穹宇庭院 · Imperial Vault Court",
        detail: "Three Echo Stones courtyard",
      },
      {
        poly3d: makeCirclePoly3D(hLon, hLat, 12.5, 1.3, 36),
        extrudeH: 2.5,
        color: [242, 245, 250, 255],
        label: "皇穹宇 · 汉白玉须弥座",
        detail: "Single-tier circular white marble terrace",
      },
      {
        poly3d: makeCirclePoly3D(hLon, hLat, 9.5, 3.8, 32),
        extrudeH: 7.2,
        color: [192, 28, 28, 255],
        label: "皇穹宇 · Imperial Vault of Heaven",
        detail: "19.2m circular timber pavilion housing heavenly tablets",
      },
      {
        poly3d: makeCirclePoly3D(hLon, hLat, 11.2, 11.0, 36),
        extrudeH: 5.5,
        color: [29, 78, 216, 255],
        label: "皇穹宇 · 蓝琉璃攒尖顶",
        detail: "Single-eave sapphire-azure glazed conical roof",
      },
      {
        poly3d: makeCirclePoly3D(hLon, hLat, 3.0, 16.5, 20),
        extrudeH: 2.8,
        color: [250, 204, 21, 255],
        label: "皇穹宇 · 鎏金宝顶",
        detail: "Golden finial",
      },

      // === 圜丘坛 (Circular Mound Altar) — 3-Tier Open-Air Concentric White Marble Altar ===
      {
        poly3d: makeCirclePoly3D(yLon, yLat, 45, 0.6, 44),
        extrudeH: 2.2,
        color: [175, 36, 36, 235],
        label: "圜丘内壝红墙 · Circular Altar Crimson Wall",
        detail: "Inner circular sacrificial precinct wall",
      },
      {
        poly3d: makeCirclePoly3D(yLon, yLat, 36, 1.0, 44),
        extrudeH: 2.0,
        color: [232, 237, 244, 255],
        label: "圜丘坛 · 三层汉白玉祭天坛",
        detail: "Lower marble tier (70m diameter, 9-multiple geometry)",
      },
      {
        poly3d: makeCirclePoly3D(yLon, yLat, 26, 3.0, 44),
        extrudeH: 2.0,
        color: [242, 246, 251, 255],
        label: "圜丘坛 · 中层汉白玉坛",
        detail: "Middle marble sacrificial tier",
      },
      {
        poly3d: makeCirclePoly3D(yLon, yLat, 16, 5.0, 44),
        extrudeH: 2.1,
        color: [252, 253, 255, 255],
        label: "圜丘坛 · 天心石上层坛",
        detail: "Upper marble altar centered on the Heaven's Heart Stone (天心石)",
      },
    ];
  }

  return [];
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

  // Initialize MapLibre GL + Deck.gl MapboxOverlay once with warm imperial lighting
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: DARK_STYLE_URL,
      center: [116.3907, 39.9169],
      zoom: 15.15,
      pitch: 58,
      bearing: -16,
      antialias: true,
      maxPitch: 74,
    });

    const overlay = new MapboxOverlay({
      interleaved: false,
      effects: [IMPERIAL_LIGHTING],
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
        zoom: meta.heritage ? 15.2 : 14.65,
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

  // Precompute grid cell centroids, flooded cells, painted greenery & water cells
  const { gridCells, floodedCells, vegCells, waterCells, cellRadiusM, demRange } = useMemo(() => {
    if (!scene) {
      return {
        gridCells: [] as GridCellDatum[],
        floodedCells: [] as GridCellDatum[],
        vegCells: [] as GridCellDatum[],
        waterCells: [] as GridCellDatum[],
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
    const veg: GridCellDatum[] = [];
    const wat: GridCellDatum[] = [];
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
        if (datum.flood >= 0.06) fl.push(datum);
        if (datum.lc === 3) veg.push(datum);
        if (datum.lc === 4) wat.push(datum);
      }
    }
    const rad = meta ? Math.max(10, meta.cell_size_m * 0.58) : 14;
    return {
      gridCells: all,
      floodedCells: fl,
      vegCells: veg,
      waterCells: wat,
      cellRadiusM: rad,
      demRange: [dMin, Math.max(dMin + 1, dMax)] as [number, number],
    };
  }, [scene, floodStep, meta]);

  // Precompute scenic heritage grounds, courtyards, moat, circular Temple of Heaven monuments
  const heritageScenic = useMemo(() => {
    if (!meta?.heritage) return [] as GroundFeatureDatum[];
    return buildHeritageScenicFeatures(meta.city);
  }, [meta]);

  // Precompute authentic multi-tier Chinese ancient palace 3D geometry:
  // White Marble Sumeru Terrace + Vermilion Walls + Turquoise Dougong Eaves + Double-Eave Glazed Roofs
  const { heritageTerraces, heritageWallBodies, heritageDougong, heritageRoofs } = useMemo(() => {
    if (!scene || !meta?.heritage) {
      return {
        heritageTerraces: [] as RoofTierDatum[],
        heritageWallBodies: [] as RoofTierDatum[],
        heritageDougong: [] as RoofTierDatum[],
        heritageRoofs: [] as RoofTierDatum[],
      };
    }
    const baseDem = demRange[0];
    const terraces: RoofTierDatum[] = [];
    const bodies: RoofTierDatum[] = [];
    const dougong: RoofTierDatum[] = [];
    const roofs: RoofTierDatum[] = [];

    for (const b of scene.buildings) {
      // Skip duplicating circular monuments we sculpt with true circular geometry at Temple of Heaven
      if (
        meta.city === "beijing_temple_of_heaven" &&
        b.name &&
        (b.name.includes("祈年殿") || b.name.includes("皇穹宇"))
      ) {
        continue;
      }

      const ht = b.ht ?? 0;
      const terrainLift = Math.max(0.8, (b.dem - baseDem) * 0.72 + 0.8);

      if (ht >= 2) {
        const terraceH = Math.min(7.5, Math.max(2.6, b.h * 0.2));
        const bodyH = b.h * 0.36;
        const eaveBandH = Math.min(2.6, Math.max(1.2, b.h * 0.08));
        const lowerRoofH = b.h * 0.2;
        const upperRidgeH = b.h * 0.18;

        terraces.push({
          poly3d: makeLiftedInsetPoly(b.poly, 1.07, terrainLift),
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
        // Iconic painted jade-turquoise Dougong eave frieze (青绿和玺彩画斗拱)
        dougong.push({
          poly3d: makeLiftedInsetPoly(b.poly, 1.01, terrainLift + terraceH + bodyH),
          extrudeH: eaveBandH,
          src: b,
          isRidge: false,
        });
        roofs.push({
          poly3d: makeLiftedInsetPoly(b.poly, 1.04, terrainLift + terraceH + bodyH + eaveBandH),
          extrudeH: lowerRoofH,
          src: b,
          isRidge: false,
        });
        roofs.push({
          poly3d: makeLiftedInsetPoly(
            b.poly,
            0.54,
            terrainLift + terraceH + bodyH + eaveBandH + lowerRoofH
          ),
          extrudeH: upperRidgeH,
          src: b,
          isRidge: true,
        });
      } else if (ht === 1) {
        const bodyH = b.h * 0.62;
        const roofH = b.h * 0.38;
        bodies.push({
          poly3d: makeLiftedInsetPoly(b.poly, 1.0, terrainLift),
          extrudeH: bodyH,
          src: b,
          isRidge: false,
        });
        roofs.push({
          poly3d: makeLiftedInsetPoly(b.poly, 0.9, terrainLift + bodyH),
          extrudeH: roofH,
          src: b,
          isRidge: false,
        });
      } else {
        // Surrounding traditional Beijing courtyard siheyuan: blue-grey brick walls + tiled slate roof
        const bodyH = b.h * 0.72;
        const roofH = b.h * 0.28;
        bodies.push({
          poly3d: makeLiftedInsetPoly(b.poly, 1.0, terrainLift),
          extrudeH: bodyH,
          src: b,
          isRidge: false,
        });
        roofs.push({
          poly3d: makeLiftedInsetPoly(b.poly, 0.86, terrainLift + bodyH),
          extrudeH: roofH,
          src: b,
          isRidge: false,
        });
      }
    }
    return {
      heritageTerraces: terraces,
      heritageWallBodies: bodies,
      heritageDougong: dougong,
      heritageRoofs: roofs,
    };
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
      if (lid === "heritage-scenic-grounds") {
        const g = info.object as GroundFeatureDatum;
        setHover({
          x: info.x,
          y: info.y,
          title: g.label,
          rows: [["Architecture", g.detail]],
        });
      } else if (
        lid === "osm-buildings-3d" ||
        lid === "heritage-terrace-3d" ||
        lid === "heritage-walls-3d" ||
        lid === "heritage-dougong-3d" ||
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
            b.ht === 2 && b.fl === 0 ? "0.00 m (须弥座防洪)" : `${b.fl.toFixed(2)} m`,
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
      } else if (
        lid === "flood-inundation-3d" ||
        lid === "thermal-uhi-field" ||
        lid === "dem-relief-layer" ||
        lid === "heritage-park-terrain" ||
        lid === "heritage-water-moat"
      ) {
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

    // 0. Painted Imperial Landscape & Gardens (Jade Moat + Lush Pine/Cypress Hills + Courtyard Precincts)
    if (useImperialModel) {
      // Real OSM Water Bodies (筒子河 / 中南海 / 北海水系) painted in shimmering imperial jade-cyan
      if (waterCells.length > 0) {
        deckLayers.push(
          new ColumnLayer<GridCellDatum>({
            id: "heritage-water-moat",
            data: waterCells,
            diskResolution: 4,
            angle: 45,
            radius: cellRadiusM * 1.06,
            extruded: true,
            pickable: true,
            elevationScale: 1.0,
            getPosition: (d) => d.position,
            getElevation: () => 0.45,
            getFillColor: [14, 148, 174, 228],
            material: { ambient: 0.65, diffuse: 0.7, shininess: 95, specularColor: [165, 243, 252] },
            onHover: handleHover,
          })
        );
      }

      // Real OSM Parks & Hills (景山45m松柏山体 / 天坛古柏林海) sculpted with real GDAL DEM relief in rich emerald greens
      if (vegCells.length > 0) {
        deckLayers.push(
          new ColumnLayer<GridCellDatum>({
            id: "heritage-park-terrain",
            data: vegCells,
            diskResolution: 6,
            radius: cellRadiusM * 1.05,
            extruded: true,
            pickable: true,
            elevationScale: 0.72,
            getPosition: (d) => d.position,
            getElevation: (d) => Math.max(2.2, d.dem - demRange[0] + 2.2),
            getFillColor: (d) => {
              const elevNorm = Math.min(1, Math.max(0, (d.dem - demRange[0]) / Math.max(1, demRange[1] - demRange[0])));
              return [
                Math.round(22 + elevNorm * 28),
                Math.round(104 + elevNorm * 52),
                Math.round(54 + elevNorm * 24),
                235,
              ];
            },
            material: { ambient: 0.55, diffuse: 0.75, shininess: 18 },
            onHover: handleHover,
            updateTriggers: { getElevation: [demRange], getFillColor: [demRange] },
          })
        );
      }

      // Scenic Painted Imperial Courtyards, Walls, Marble Bridges, Corner Towers & Circular Temple of Heaven Altars
      if (heritageScenic.length > 0) {
        deckLayers.push(
          new PolygonLayer<GroundFeatureDatum>({
            id: "heritage-scenic-grounds",
            data: heritageScenic,
            extruded: true,
            pickable: true,
            getPolygon: (d) => d.poly3d,
            getElevation: (d) => d.extrudeH,
            getFillColor: (d) => d.color,
            material: {
              ambient: 0.58,
              diffuse: 0.78,
              shininess: 68,
              specularColor: [255, 248, 220],
            },
            onHover: handleHover,
          })
        );
      }
    }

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
            return [c[0], c[1], c[2], mode === "heat" ? 168 : 75];
          },
          onHover: handleHover,
          updateTriggers: { getFillColor: [mode], elevationScale: [mode] },
        })
      );
    }

    // 3. 2D Shallow-Water Hydrodynamic Flood Inundation 3D Surface
    // (Kept cleanly off in pure painted `heritage` mode so the painted courtyards & roofs shine unobstructed!)
    if (layers.floodSurface && (mode === "flood" || mode === "coupled") && floodedCells.length > 0) {
      deckLayers.push(
        new ColumnLayer<GridCellDatum>({
          id: "flood-inundation-3d",
          data: floodedCells,
          diskResolution: 4,
          angle: 45,
          radius: cellRadiusM * 1.04,
          extruded: true,
          pickable: true,
          elevationScale: 15,
          getPosition: (d) => d.position,
          getElevation: (d) => d.flood,
          getFillColor: (d) => lerpColor(FLOOD_RAMP, d.flood),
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
              return [180, 168, 148, 90];
            }
            return lerpColor(TRAFFIC_RAMP, d.vc);
          },
          onHover: handleHover,
          updateTriggers: { getColor: [mode], getWidth: [mode] },
        })
      );
    }

    // 5. Real Extruded 3D OpenStreetMap Buildings (Polychrome Chinese Imperial Palaces vs Modern Urban)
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
              getFillColor: [246, 248, 252, 255],
              material: { ambient: 0.62, diffuse: 0.78, shininess: 48, specularColor: [255, 255, 255] },
              onHover: handleHover,
            })
          );
        }
        // 5B. Imperial Vermilion Palace Walls (朱红宫墙) & Traditional Beijing Blue-Grey Siheyuan (青砖灰瓦)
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
              if (ht === 2) return [196, 30, 30, 255]; // vibrant imperial vermilion
              if (ht === 1) return [214, 54, 46, 250]; // warm cinnabar palace wall
              return [108, 118, 134, 225]; // historic Beijing grey-brick siheyuan
            },
            material: { ambient: 0.56, diffuse: 0.78, shininess: 38, specularColor: [255, 220, 195] },
            onHover: handleHover,
          })
        );
        // 5C. Painted Jade-Turquoise Dougong Eaves Band (青绿和玺彩画斗拱檐口)
        if (heritageDougong.length > 0) {
          deckLayers.push(
            new PolygonLayer<RoofTierDatum>({
              id: "heritage-dougong-3d",
              data: heritageDougong,
              extruded: true,
              pickable: true,
              getPolygon: (d) => d.poly3d,
              getElevation: (d) => d.extrudeH,
              getFillColor: [13, 148, 136, 255], // vibrant imperial jade-teal frieze
              material: { ambient: 0.6, diffuse: 0.75, shininess: 55, specularColor: [153, 246, 228] },
              onHover: handleHover,
            })
          );
        }
        // 5D. Stepped Glazed Imperial Roofs (鎏金明黄琉璃瓦 / 天坛霁蓝琉璃瓦 / 青灰瓦顶)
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
                if (ht === 0) {
                  return [74, 86, 102, 238]; // traditional dark grey slate tile roof for outer hutongs
                }
                if (isAzure) {
                  if (d.isRidge) return [250, 204, 21, 255]; // golden finial
                  return ht === 2 ? [29, 78, 216, 255] : [37, 99, 235, 248]; // royal sapphire-azure glazed tile
                }
                if (d.isRidge) return [254, 240, 138, 255]; // sunlit golden ridge crest
                return ht === 2 ? [250, 204, 21, 255] : [234, 158, 14, 250]; // luminous imperial golden-yellow glazed roof
              },
              material: {
                ambient: 0.62,
                diffuse: 0.85,
                shininess: 96,
                specularColor: isAzure ? [191, 219, 254] : [254, 249, 195],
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
                if (d.ht === 2 && d.fl === 0) return [250, 204, 21, 245];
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
              ambient: 0.48,
              diffuse: 0.75,
              shininess: 56,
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
          getPosition: (d) => [d.lon, d.lat, d.h + 12],
          getText: (d) => d.name,
          getSize: 13,
          sizeUnits: "pixels",
          getColor: [254, 249, 195, 255],
          background: true,
          getBackgroundColor: [69, 10, 10, 225],
          getBorderColor: [250, 204, 21, 235],
          getBorderWidth: 1,
          backgroundPadding: [7, 3],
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
    if (
      layers.trips &&
      (mode === "traffic" || mode === "coupled" || mode === "heritage") &&
      scene.trips.length > 0
    ) {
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
          opacity: mode === "heritage" ? 0.65 : 0.96,
          widthMinPixels: mode === "heritage" ? 2.2 : 3.4,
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
          opacity: mode === "heritage" ? 0.52 : 0.88,
          widthMinPixels: 2.3,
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
    vegCells,
    waterCells,
    cellRadiusM,
    demRange,
    heritageScenic,
    heritageTerraces,
    heritageWallBodies,
    heritageDougong,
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
          <div style={{ fontWeight: 700, color: "#fde047", marginBottom: 5, fontSize: 11.5 }}>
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
