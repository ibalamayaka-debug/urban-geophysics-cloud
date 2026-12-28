export type SimMode = "heritage" | "flood" | "heat" | "traffic" | "coupled";

export type FloodStep = "t25" | "t50" | "t75" | "peak";

export interface LiveWeather {
  source: string;
  observed_at: string;
  timezone: string;
  temperature_c: number;
  apparent_temp_c: number;
  humidity_pct: number;
  precipitation_mm: number;
  wind_speed_ms: number;
  wind_dir_deg: number;
  shortwave_wm2: number;
  pressure_hpa: number;
}

export interface SimParams {
  city: string;
  lat: number;
  lon: number;
  radius_m: number;
  rainfall_mm_hr: number;
  storm_duration_hr: number;
  storm_surge_m: number;
  drainage_mm_hr: number;
  ambient_temp_c: number;
  wind_speed_ms: number;
  wind_dir_deg: number;
  traffic_demand: number;
  flood_coupling: boolean;
}

export interface UrbanKpis {
  osm_nodes: number;
  osm_roads: number;
  osm_buildings: number;
  dem_min_m: number;
  dem_max_m: number;
  mean_slope_deg: number;
  peak_flood_m: number;
  max_flood_vel_ms: number;
  flooded_area_pct: number;
  flooded_buildings: number;
  max_surface_temp_c: number;
  mean_surface_temp_c: number;
  peak_uhi_dt_c: number;
  rural_ref_c: number;
  mean_svf: number;
  total_links: number;
  blocked_links: number;
  congested_pct: number;
  mean_speed_kph: number;
  max_vc: number;
  active_trips: number;
}

export interface CaseMeta {
  case_key: string;
  city: string;
  city_name: string;
  city_name_zh: string;
  tagline: string;
  heritage?: boolean;
  roof_palette?: "imperial_gold" | "azure_heaven" | "modern";
  center: [number, number];
  bbox: [number, number, number, number];
  radius_m: number;
  grid_shape: [number, number];
  cell_size_m: number;
  dem_source: string;
  utm_epsg: string;
  gdal_version: string;
  osmnx_version: string;
  live_weather: LiveWeather;
  params: SimParams;
  kpis: UrbanKpis;
  timing_sec: {
    osm_fetch: number;
    gdal_dem: number;
    multiphysics: number;
    total: number;
  };
}

export interface BuildingItem {
  poly: [number, number][];
  h: number;
  dem: number;
  fl: number;
  t: number;
  uhi: number;
  cat: string;
  ht?: number;
  name?: string;
}

export interface LandmarkItem {
  name: string;
  lon: number;
  lat: number;
  h: number;
}

export interface RoadItem {
  path: [number, number][];
  hw: string;
  vc: number;
  spd: number;
  flow: number;
  fl: number;
  slp: number;
  blk: boolean;
}

export interface TripItem {
  path: [number, number, number][];
  timestamps: number[];
  tier: number;
  vc: number;
}

export interface WindPathItem {
  path: [number, number, number][];
  timestamps: number[];
  mean_temp_c: number;
  cooling: boolean;
}

export interface GridPayload {
  nx: number;
  ny: number;
  bbox: [number, number, number, number];
  dem: number[];
  slope: number[];
  flood_t25: number[];
  flood_t50: number[];
  flood_t75: number[];
  flood_peak: number[];
  flood_vel: number[];
  temp_c: number[];
  uhi_dt: number[];
  svf: number[];
  lc: number[];
}

export interface ScenePayload {
  grid: GridPayload;
  buildings: BuildingItem[];
  roads: RoadItem[];
  trips: TripItem[];
  wind_paths: WindPathItem[];
  landmarks?: LandmarkItem[];
  charts: {
    hydrograph: Array<{
      time_min: number;
      peak_depth_m: number;
      mean_depth_m: number;
      flooded_pct: number;
      volume_k_m3: number;
    }>;
    thermal_profile: Array<{
      svf_bin: string;
      mean_temp_c: number;
      mean_uhi_dt: number;
      mean_height_m: number;
    }>;
    speed_hist: Array<{
      range_kph: string;
      edges: number;
    }>;
  };
}

export interface LayerToggles {
  buildings: boolean;
  floodSurface: boolean;
  thermalField: boolean;
  roads: boolean;
  trips: boolean;
  windPaths: boolean;
  demRelief: boolean;
}

export interface CityPresetUI {
  id: string;
  name: string;
  name_zh: string;
  country: string;
  heritage?: boolean;
  lat: number;
  lon: number;
  radius_m: number;
  defaults: Omit<SimParams, "city" | "lat" | "lon" | "radius_m">;
}

export const CITY_PRESETS_UI: CityPresetUI[] = [
  {
    id: "beijing_forbidden_city",
    name: "Beijing · Forbidden City",
    name_zh: "北京·故宫紫禁城",
    country: "CN",
    heritage: true,
    lat: 39.9169,
    lon: 116.3907,
    radius_m: 920,
    defaults: {
      rainfall_mm_hr: 115,
      storm_duration_hr: 3.0,
      storm_surge_m: 0.45,
      drainage_mm_hr: 30,
      ambient_temp_c: 36.5,
      wind_speed_ms: 3.0,
      wind_dir_deg: 175,
      traffic_demand: 1.25,
      flood_coupling: true,
    },
  },
  {
    id: "beijing_temple_of_heaven",
    name: "Beijing · Temple of Heaven",
    name_zh: "北京·天坛祈年殿",
    country: "CN",
    heritage: true,
    lat: 39.8805,
    lon: 116.4067,
    radius_m: 880,
    defaults: {
      rainfall_mm_hr: 105,
      storm_duration_hr: 3.0,
      storm_surge_m: 0.2,
      drainage_mm_hr: 28,
      ambient_temp_c: 37.5,
      wind_speed_ms: 2.8,
      wind_dir_deg: 160,
      traffic_demand: 1.2,
      flood_coupling: true,
    },
  },
  {
    id: "shanghai_lujiazui",
    name: "Shanghai · Lujiazui",
    name_zh: "上海·陆家嘴",
    country: "CN",
    lat: 31.2365,
    lon: 121.4998,
    radius_m: 900,
    defaults: {
      rainfall_mm_hr: 95,
      storm_duration_hr: 3.0,
      storm_surge_m: 0.85,
      drainage_mm_hr: 24,
      ambient_temp_c: 36.5,
      wind_speed_ms: 3.2,
      wind_dir_deg: 135,
      traffic_demand: 1.35,
      flood_coupling: true,
    },
  },
  {
    id: "tokyo_shibuya",
    name: "Tokyo · Shibuya",
    name_zh: "东京·涩谷",
    country: "JP",
    lat: 35.6595,
    lon: 139.7004,
    radius_m: 850,
    defaults: {
      rainfall_mm_hr: 85,
      storm_duration_hr: 2.5,
      storm_surge_m: 0.35,
      drainage_mm_hr: 32,
      ambient_temp_c: 38.0,
      wind_speed_ms: 2.4,
      wind_dir_deg: 180,
      traffic_demand: 1.45,
      flood_coupling: true,
    },
  },
  {
    id: "nyc_manhattan",
    name: "New York · Manhattan",
    name_zh: "纽约·曼哈顿",
    country: "US",
    lat: 40.7074,
    lon: -74.0113,
    radius_m: 900,
    defaults: {
      rainfall_mm_hr: 80,
      storm_duration_hr: 3.5,
      storm_surge_m: 1.25,
      drainage_mm_hr: 22,
      ambient_temp_c: 34.5,
      wind_speed_ms: 4.2,
      wind_dir_deg: 215,
      traffic_demand: 1.3,
      flood_coupling: true,
    },
  },
  {
    id: "sydney_cbd",
    name: "Sydney · CBD Harbour",
    name_zh: "悉尼·中央商务区",
    country: "AU",
    lat: -33.865,
    lon: 151.2094,
    radius_m: 900,
    defaults: {
      rainfall_mm_hr: 75,
      storm_duration_hr: 2.5,
      storm_surge_m: 0.7,
      drainage_mm_hr: 26,
      ambient_temp_c: 37.0,
      wind_speed_ms: 5.0,
      wind_dir_deg: 65,
      traffic_demand: 1.2,
      flood_coupling: true,
    },
  },
  {
    id: "london_canary_wharf",
    name: "London · Canary Wharf",
    name_zh: "伦敦·金丝雀码头",
    country: "UK",
    lat: 51.5054,
    lon: -0.0235,
    radius_m: 900,
    defaults: {
      rainfall_mm_hr: 78,
      storm_duration_hr: 3.0,
      storm_surge_m: 1.05,
      drainage_mm_hr: 20,
      ambient_temp_c: 32.5,
      wind_speed_ms: 4.8,
      wind_dir_deg: 245,
      traffic_demand: 1.15,
      flood_coupling: true,
    },
  },
  {
    id: "singapore_marina_bay",
    name: "Singapore · Marina Bay",
    name_zh: "新加坡·滨海湾",
    country: "SG",
    lat: 1.2838,
    lon: 103.8588,
    radius_m: 900,
    defaults: {
      rainfall_mm_hr: 120,
      storm_duration_hr: 2.5,
      storm_surge_m: 0.75,
      drainage_mm_hr: 35,
      ambient_temp_c: 36.0,
      wind_speed_ms: 2.8,
      wind_dir_deg: 150,
      traffic_demand: 1.25,
      flood_coupling: true,
    },
  },
];
