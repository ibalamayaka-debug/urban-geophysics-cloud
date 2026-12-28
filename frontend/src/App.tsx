import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Building2,
  Car,
  CloudRain,
  Compass,
  Cpu,
  Flame,
  Globe2,
  Landmark,
  Layers,
  MapPin,
  Mountain,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  RotateCw,
  Thermometer,
  Waves,
  Wind,
} from "lucide-react";
import { AnalyticsCharts } from "./components/AnalyticsCharts";
import { CameraPresetCommand, CityMap3D } from "./components/CityMap3D";
import {
  CITY_PRESETS_UI,
  CaseMeta,
  FloodStep,
  LayerToggles,
  ScenePayload,
  SimMode,
  SimParams,
} from "./types";

const DEFAULT_CITY = CITY_PRESETS_UI[0];

const DEFAULT_PARAMS: SimParams = {
  city: DEFAULT_CITY.id,
  lat: DEFAULT_CITY.lat,
  lon: DEFAULT_CITY.lon,
  radius_m: DEFAULT_CITY.radius_m,
  ...DEFAULT_CITY.defaults,
};

export default function App() {
  const [cases, setCases] = useState<CaseMeta[]>([]);
  const [activeMeta, setActiveMeta] = useState<CaseMeta | null>(null);
  const [activeScene, setActiveScene] = useState<ScenePayload | null>(null);
  const [params, setParams] = useState<SimParams>(DEFAULT_PARAMS);
  const [mode, setMode] = useState<SimMode>("heritage");
  const [floodStep, setFloodStep] = useState<FloodStep>("peak");
  const [playing, setPlaying] = useState(true);
  const [autoOrbit, setAutoOrbit] = useState(false);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [loadingMsg, setLoadingMsg] = useState<string | null>("Loading Urban Digital Twin...");
  const [toast, setToast] = useState<{ text: string; kind: "info" | "ok" | "err" } | null>(null);
  const [cameraCmd, setCameraCmd] = useState<CameraPresetCommand | null>(null);

  const [layers, setLayers] = useState<LayerToggles>({
    buildings: true,
    floodSurface: true,
    thermalField: true,
    roads: true,
    trips: true,
    windPaths: true,
    demRelief: false,
  });

  const showToast = useCallback((text: string, kind: "info" | "ok" | "err" = "info") => {
    setToast({ text, kind });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4800);
    return () => clearTimeout(t);
  }, [toast]);

  const loadCaseByKey = useCallback(async (caseKey: string, knownMeta?: CaseMeta) => {
    setLoadingMsg("Streaming 3D OSM + GDAL Geospatial Scene...");
    try {
      const [metaRes, sceneRes] = await Promise.all([
        knownMeta ? Promise.resolve(null) : fetch(`/api/results/${caseKey}/meta.json`),
        fetch(`/api/results/${caseKey}/scene.json`),
      ]);
      if (!sceneRes.ok) throw new Error(`Scene fetch failed (${sceneRes.status})`);
      const metaObj: CaseMeta = knownMeta ?? ((await metaRes!.json()) as CaseMeta);
      const sceneObj: ScenePayload = (await sceneRes.json()) as ScenePayload;
      setActiveMeta(metaObj);
      setActiveScene(sceneObj);
      setParams(metaObj.params);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load case", "err");
    } finally {
      setLoadingMsg(null);
    }
  }, [showToast]);

  // Initial load of precomputed + KV cases
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/cases");
        if (!res.ok) throw new Error(`Failed to fetch /api/cases (${res.status})`);
        const data = (await res.json()) as { cases: CaseMeta[] };
        if (!alive) return;
        const list = data.cases || [];
        setCases(list);
        if (list.length > 0) {
          await loadCaseByKey(list[0].case_key, list[0]);
        } else {
          setLoadingMsg(null);
        }
      } catch (err) {
        if (!alive) return;
        setLoadingMsg(null);
        showToast(err instanceof Error ? err.message : "Unable to load city catalog", "err");
      }
    })();
    return () => {
      alive = false;
    };
  }, [loadCaseByKey, showToast]);

  const handleSelectCity = async (cityId: string) => {
    const preset = CITY_PRESETS_UI.find((c) => c.id === cityId);
    if (!preset) return;
    const nextParams: SimParams = {
      city: preset.id,
      lat: preset.lat,
      lon: preset.lon,
      radius_m: preset.radius_m,
      ...preset.defaults,
    };
    setParams(nextParams);
    const existing = cases.find((c) => c.city === cityId);
    if (preset.heritage) {
      setMode("heritage");
    } else if (mode === "heritage") {
      setMode("coupled");
    }
    if (existing) {
      await loadCaseByKey(existing.case_key, existing);
      showToast(`Loaded ${preset.name} (${existing.kpis.osm_buildings} OSM buildings)`, "ok");
    }
  };

  const handleRunLiveModal = async () => {
    setLoadingMsg(
      "Running Live on Modal Linux Cloud (OSMnx Overpass + GDAL DEM Warp + 2D SWE Flood + UHI PDE + BPR Traffic)..."
    );
    try {
      const res = await fetch("/api/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      const data = (await res.json()) as {
        error?: string;
        cached?: boolean;
        meta: CaseMeta;
        scene?: ScenePayload;
        urls: { meta: string; scene: string };
      };
      if (!res.ok) {
        throw new Error(data.error || `Simulation error (${res.status})`);
      }
      const metaObj = data.meta as CaseMeta;
      setActiveMeta(metaObj);
      setParams(metaObj.params);

      if (data.scene) {
        setActiveScene(data.scene as ScenePayload);
      } else {
        const scRes = await fetch(data.urls.scene);
        if (!scRes.ok) throw new Error("Failed to fetch computed scene");
        setActiveScene((await scRes.json()) as ScenePayload);
      }

      setCases((prev) => [metaObj, ...prev.filter((c) => c.case_key !== metaObj.case_key)]);
      showToast(
        data.cached
          ? `Edge Cache Hit · ${metaObj.city_name}`
          : `Modal Linux Cloud Solved in ${metaObj.timing_sec.total}s · ${metaObj.kpis.osm_buildings} buildings`,
        "ok"
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Modal simulation failed", "err");
    } finally {
      setLoadingMsg(null);
    }
  };

  const triggerCamera = (pitch: number, bearing: number, zoom: number) => {
    setAutoOrbit(false);
    setCameraCmd({ id: Date.now(), pitch, bearing, zoom });
  };

  const toggleLayer = (k: keyof LayerToggles) => {
    setLayers((prev) => ({ ...prev, [k]: !prev[k] }));
  };

  const kpis = activeMeta?.kpis;
  const wx = activeMeta?.live_weather;

  const legendMeta =
    mode === "heritage"
      ? {
          title:
            activeMeta?.roof_palette === "azure_heaven"
              ? "天坛古建彩绘 (汉白玉三层坛 · 朱红柱廊 · 和玺青绿彩画 · 霁蓝琉璃瓦 · 古柏林)"
              : "紫禁城古建彩绘 (汉白玉须弥座 · 朱红宫墙 · 青绿斗拱 · 鎏金琉璃瓦 · 筒子河/景山)",
          grad:
            activeMeta?.roof_palette === "azure_heaven"
              ? "linear-gradient(90deg, #f8fafc, #c81e1e, #0d9488, #1d4ed8, #15803d)"
              : "linear-gradient(90deg, #f8fafc, #c81e1e, #0d9488, #facc15, #0e94ac)",
          stops:
            activeMeta?.roof_palette === "azure_heaven"
              ? ["汉白玉坛", "朱红宫墙", "青绿彩画", "霁蓝琉璃", "古柏林海"]
              : ["汉白玉台", "朱红宫墙", "青绿斗拱", "鎏金琉璃", "碧水青山"],
        }
      : mode === "flood"
      ? {
          title: "Flood Inundation Depth (m)",
          grad: "linear-gradient(90deg, #0ea5e9, #06b6d4, #2563eb, #6d28d9, #d946ef)",
          stops: ["0.05m", "0.35m", "0.80m", "1.50m", "2.2m+"],
        }
      : mode === "heat"
        ? {
            title: "Urban Heat Island ΔT (°C above rural)",
            grad: "linear-gradient(90deg, #1e40af, #0ea5e9, #facc15, #f97316, #f43f5e)",
            stops: ["+0°C", "+2°C", "+4°C", "+6°C", "+8.5°C"],
          }
        : mode === "traffic"
          ? {
              title: "OSMnx BPR Congestion (V/C Ratio) · Red = Flood Blocked",
              grad: "linear-gradient(90deg, #10b981, #34d399, #facc15, #f97316, #f43f5e)",
              stops: ["Free 0.2", "0.5", "0.8", "1.1", "Blocked"],
            }
          : {
              title: "Coupled 3D Digital Twin (Cyan=Flood · Magma=UHI · Neon=Traffic)",
              grad: "linear-gradient(90deg, #06b6d4, #10b981, #facc15, #f97316, #f43f5e)",
              stops: ["Water/Cool", "Flow", "Warm", "Hot/Congest", "Critical"],
            };

  return (
    <div className="app-shell">
      {/* Full-Bleed 3D Deck.gl + MapLibre GL Viewport */}
      <CityMap3D
        meta={activeMeta}
        scene={activeScene}
        mode={mode}
        floodStep={floodStep}
        layers={layers}
        playing={playing}
        autoOrbit={autoOrbit}
        cameraCmd={cameraCmd}
      />

      {/* Top Telemetry Bar */}
      <header className="top-bar glass-panel">
        <div className="brand-group">
          <div className="brand-icon">
            <Globe2 size={19} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div className="brand-title">
              <span>UrbanGeoSim 3D</span>
              <span className="brand-badge mono">OSMnx · GDAL · Deck.gl</span>
            </div>
            <div className="brand-sub">
              {activeMeta
                ? `${activeMeta.city_name} (${activeMeta.city_name_zh}) · ${activeMeta.dem_source.split("(")[0].trim()}`
                : "Cloud Urban Multiphysics Digital Twin · Modal Linux + Cloudflare Edge"}
            </div>
          </div>
        </div>

        <nav className="mode-tabs" aria-label="Simulation Mode">
          <button
            className={`mode-btn ${mode === "heritage" ? "active-heritage" : ""}`}
            onClick={() => setMode("heritage")}
          >
            <Landmark size={14} />
            <span>古建实景 Heritage</span>
          </button>
          <button
            className={`mode-btn ${mode === "flood" ? "active-flood" : ""}`}
            onClick={() => setMode("flood")}
          >
            <Waves size={14} />
            <span>洪水淹没 Flood</span>
          </button>
          <button
            className={`mode-btn ${mode === "heat" ? "active-heat" : ""}`}
            onClick={() => setMode("heat")}
          >
            <Flame size={14} />
            <span>城市热岛 UHI</span>
          </button>
          <button
            className={`mode-btn ${mode === "traffic" ? "active-traffic" : ""}`}
            onClick={() => setMode("traffic")}
          >
            <Car size={14} />
            <span>交通仿真 Traffic</span>
          </button>
          <button
            className={`mode-btn ${mode === "coupled" ? "active-coupled" : ""}`}
            onClick={() => setMode("coupled")}
          >
            <Layers size={14} />
            <span>全景耦合 Coupled</span>
          </button>
        </nav>

        {wx && (
          <div className="weather-pill mono" title={`Live Telemetry · ${wx.source} (${wx.observed_at})`}>
            <span className="dot-live" />
            <span>Open-Meteo</span>
            <span style={{ color: "#fbbf24" }}>{wx.temperature_c}°C</span>
            <span style={{ color: "#38bdf8" }}>{wx.wind_speed_ms} m/s</span>
            <span style={{ color: "#94a3b8" }}>{wx.humidity_pct}% RH</span>
          </div>
        )}
      </header>

      {/* Toast Notification */}
      {toast && (
        <div
          className="status-toast glass-panel"
          style={{
            borderColor:
              toast.kind === "err"
                ? "rgba(244,63,94,0.65)"
                : toast.kind === "ok"
                  ? "rgba(16,185,129,0.65)"
                  : "rgba(34,211,238,0.5)",
            color: toast.kind === "err" ? "#fecdd3" : toast.kind === "ok" ? "#a7f3d0" : "#e0f2fe",
          }}
        >
          <Activity size={13} />
          <span>{toast.text}</span>
        </div>
      )}

      {/* Left Control Drawer Toggle when collapsed */}
      {!leftOpen && (
        <button
          className="icon-btn glass-panel drawer-toggle-left"
          onClick={() => setLeftOpen(true)}
          title="Open Control Panel"
        >
          <PanelLeftOpen size={16} />
        </button>
      )}

      {/* Left Floating Command Drawer */}
      <aside className={`left-drawer glass-panel ${leftOpen ? "" : "collapsed"}`}>
        <div
          style={{
            padding: "10px 13px",
            borderBottom: "1px solid rgba(148,163,184,0.14)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 700, display: "flex", alignItems: "center", gap: 6 }}>
            <Cpu size={14} color="#22d3ee" /> Modal Linux Compute Control
          </span>
          <button className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => setLeftOpen(false)}>
            <PanelLeftClose size={14} />
          </button>
        </div>

        <div className="drawer-scroll">
          {/* Chinese Ancient Heritage Showcase */}
          <div>
            <div className="section-label">
              <span style={{ color: "#fde047" }}>中国古建数字孪生 · Heritage</span>
              <span className="mono" style={{ color: "#fbbf24" }}>
                明清皇家建筑
              </span>
            </div>
            <div className="city-grid">
              {CITY_PRESETS_UI.filter((c) => c.heritage).map((c) => (
                <button
                  key={c.id}
                  className={`city-card ${params.city === c.id ? "selected" : ""}`}
                  style={{
                    borderColor:
                      params.city === c.id ? "rgba(250, 204, 21, 0.85)" : "rgba(234, 179, 8, 0.28)",
                    background:
                      params.city === c.id
                        ? "linear-gradient(135deg, rgba(153, 27, 27, 0.55), rgba(180, 83, 9, 0.45))"
                        : "rgba(38, 22, 24, 0.65)",
                  }}
                  onClick={() => handleSelectCity(c.id)}
                >
                  <div className="city-card-title" style={{ color: "#fef08a" }}>
                    {c.name_zh}
                  </div>
                  <div className="city-card-sub">{c.name.split("·")[1]?.trim()}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Global Megacity Presets */}
          <div>
            <div className="section-label">
              <span>Global City Digital Twins</span>
              <span className="mono" style={{ color: "#94a3b8" }}>
                6 Cities
              </span>
            </div>
            <div className="city-grid">
              {CITY_PRESETS_UI.filter((c) => !c.heritage).map((c) => (
                <button
                  key={c.id}
                  className={`city-card ${params.city === c.id ? "selected" : ""}`}
                  onClick={() => handleSelectCity(c.id)}
                >
                  <div className="city-card-title">{c.name_zh}</div>
                  <div className="city-card-sub">{c.name.split("·")[0].trim()}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Custom Coordinates */}
          <div className="param-box">
            <div className="section-label" style={{ marginBottom: 2 }}>
              <span style={{ display: "flex", alignItems: "center", gap: 5 }}>
                <MapPin size={11} /> Target Coordinates (Any City)
              </span>
              <span className="mono" style={{ color: "#94a3b8" }}>
                r={params.radius_m}m
              </span>
            </div>
            <div className="coord-row">
              <label style={{ fontSize: 10, color: "#94a3b8" }}>
                Lat
                <input
                  type="number"
                  step="0.001"
                  className="coord-input mono"
                  value={params.lat}
                  onChange={(e) =>
                    setParams((p) => ({ ...p, city: "custom", lat: Number(e.target.value) || 0 }))
                  }
                />
              </label>
              <label style={{ fontSize: 10, color: "#94a3b8" }}>
                Lon
                <input
                  type="number"
                  step="0.001"
                  className="coord-input mono"
                  value={params.lon}
                  onChange={(e) =>
                    setParams((p) => ({ ...p, city: "custom", lon: Number(e.target.value) || 0 }))
                  }
                />
              </label>
            </div>
          </div>

          {/* Hydrodynamic Flood Controls */}
          <div className="param-box">
            <div className="section-label" style={{ marginBottom: 1 }}>
              <span style={{ display: "flex", alignItems: "center", gap: 5 }}>
                <CloudRain size={11} /> Flood Inundation (2D SWE)
              </span>
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Rainfall Intensity</span>
                <span className="slider-val mono">{params.rainfall_mm_hr} mm/h</span>
              </div>
              <input
                type="range"
                min={10}
                max={200}
                step={5}
                value={params.rainfall_mm_hr}
                onChange={(e) => setParams((p) => ({ ...p, rainfall_mm_hr: Number(e.target.value) }))}
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Coastal / River Storm Surge</span>
                <span className="slider-val mono">{params.storm_surge_m.toFixed(2)} m</span>
              </div>
              <input
                type="range"
                min={0}
                max={2.4}
                step={0.05}
                value={params.storm_surge_m}
                onChange={(e) => setParams((p) => ({ ...p, storm_surge_m: Number(e.target.value) }))}
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Storm Duration / Drainage</span>
                <span className="slider-val mono">
                  {params.storm_duration_hr}h · {params.drainage_mm_hr}mm/h
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={8}
                step={0.5}
                value={params.storm_duration_hr}
                onChange={(e) => setParams((p) => ({ ...p, storm_duration_hr: Number(e.target.value) }))}
              />
            </div>
          </div>

          {/* UHI & Traffic Controls */}
          <div className="param-box">
            <div className="section-label" style={{ marginBottom: 1 }}>
              <span style={{ display: "flex", alignItems: "center", gap: 5 }}>
                <Thermometer size={11} /> Heat Island &amp; Traffic BPR
              </span>
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Ambient Heatwave Temp</span>
                <span className="slider-val mono">{params.ambient_temp_c.toFixed(1)} °C</span>
              </div>
              <input
                type="range"
                min={18}
                max={45}
                step={0.5}
                value={params.ambient_temp_c}
                onChange={(e) => setParams((p) => ({ ...p, ambient_temp_c: Number(e.target.value) }))}
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Wind Speed / Direction</span>
                <span className="slider-val mono">
                  {params.wind_speed_ms.toFixed(1)} m/s · {params.wind_dir_deg}°
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={12}
                step={0.5}
                value={params.wind_speed_ms}
                onChange={(e) => setParams((p) => ({ ...p, wind_speed_ms: Number(e.target.value) }))}
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Traffic Demand Multiplier</span>
                <span className="slider-val mono">{params.traffic_demand.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2.0}
                step={0.05}
                value={params.traffic_demand}
                onChange={(e) => setParams((p) => ({ ...p, traffic_demand: Number(e.target.value) }))}
              />
            </div>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                fontSize: 11,
                color: "#cbd5e1",
                cursor: "pointer",
                paddingTop: 2,
              }}
            >
              <span>Flood-Traffic Closure Coupling</span>
              <input
                type="checkbox"
                checked={params.flood_coupling}
                onChange={(e) => setParams((p) => ({ ...p, flood_coupling: e.target.checked }))}
              />
            </label>
          </div>

          {/* Run on Modal Cloud CTA */}
          <button className="run-btn" onClick={handleRunLiveModal} disabled={Boolean(loadingMsg)}>
            <Cpu size={15} />
            <span>Run Live on Modal Cloud</span>
          </button>

          {/* 3D Layer Visibility */}
          <div>
            <div className="section-label">
              <span>3D Deck.gl Layers</span>
            </div>
            <div className="toggle-grid">
              <button
                className={`toggle-chip ${layers.buildings ? "on" : ""}`}
                onClick={() => toggleLayer("buildings")}
              >
                <Building2 size={12} /> 3D Buildings
              </button>
              <button
                className={`toggle-chip ${layers.floodSurface ? "on" : ""}`}
                onClick={() => toggleLayer("floodSurface")}
              >
                <Waves size={12} /> Flood Surface
              </button>
              <button
                className={`toggle-chip ${layers.thermalField ? "on" : ""}`}
                onClick={() => toggleLayer("thermalField")}
              >
                <Flame size={12} /> Thermal Field
              </button>
              <button
                className={`toggle-chip ${layers.roads ? "on" : ""}`}
                onClick={() => toggleLayer("roads")}
              >
                <Compass size={12} /> OSM Roads
              </button>
              <button
                className={`toggle-chip ${layers.trips ? "on" : ""}`}
                onClick={() => toggleLayer("trips")}
              >
                <Car size={12} /> Live Trips
              </button>
              <button
                className={`toggle-chip ${layers.windPaths ? "on" : ""}`}
                onClick={() => toggleLayer("windPaths")}
              >
                <Wind size={12} /> Wind Corridors
              </button>
              <button
                className={`toggle-chip ${layers.demRelief ? "on" : ""}`}
                onClick={() => toggleLayer("demRelief")}
                style={{ gridColumn: "span 2" }}
              >
                <Mountain size={12} /> GDAL DEM Terrain Prisms
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Right Drawer Toggle when collapsed */}
      {!rightOpen && (
        <button
          className="icon-btn glass-panel drawer-toggle-right"
          onClick={() => setRightOpen(true)}
          title="Open Telemetry Panel"
        >
          <PanelRightOpen size={16} />
        </button>
      )}

      {/* Right Analytics & Telemetry Drawer */}
      <aside className={`right-drawer glass-panel ${rightOpen ? "" : "collapsed"}`}>
        <div
          style={{
            padding: "10px 13px",
            borderBottom: "1px solid rgba(148,163,184,0.14)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 700, display: "flex", alignItems: "center", gap: 6 }}>
            <Activity size={14} color="#34d399" /> Multiphysics Telemetry
          </span>
          <button className="icon-btn" style={{ width: 26, height: 26 }} onClick={() => setRightOpen(false)}>
            <PanelRightClose size={14} />
          </button>
        </div>

        <div className="drawer-scroll">
          {kpis && activeMeta ? (
            <>
              <div className="kpi-grid">
                <div className="kpi-card">
                  <div className="kpi-label">Peak Flood Depth</div>
                  <div className="kpi-value mono" style={{ color: "#38bdf8" }}>
                    {kpis.peak_flood_m.toFixed(2)} m
                  </div>
                  <div className="kpi-sub">
                    {kpis.flooded_area_pct}% area · {kpis.flooded_buildings} bldgs
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Peak UHI Intensity</div>
                  <div className="kpi-value mono" style={{ color: "#fb923c" }}>
                    +{kpis.peak_uhi_dt_c.toFixed(1)} °C
                  </div>
                  <div className="kpi-sub">
                    Max {kpis.max_surface_temp_c.toFixed(1)}°C · SVF {kpis.mean_svf}
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Network Speed</div>
                  <div className="kpi-value mono" style={{ color: "#34d399" }}>
                    {kpis.mean_speed_kph.toFixed(1)} <span style={{ fontSize: 11 }}>km/h</span>
                  </div>
                  <div className="kpi-sub">
                    {kpis.congested_pct}% congested · {kpis.blocked_links} blocked
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">GDAL DEM Relief</div>
                  <div className="kpi-value mono" style={{ color: "#c084fc" }}>
                    {kpis.dem_min_m.toFixed(0)}–{kpis.dem_max_m.toFixed(0)}m
                  </div>
                  <div className="kpi-sub">
                    Mean slope {kpis.mean_slope_deg}° · {activeMeta.utm_epsg}
                  </div>
                </div>
              </div>

              {activeScene && <AnalyticsCharts scene={activeScene} mode={mode} />}

              {/* Geospatial Pipeline Provenance */}
              <div className="chart-box" style={{ fontSize: 10.5, color: "#94a3b8", lineHeight: 1.55 }}>
                <div className="chart-title" style={{ marginBottom: 4 }}>
                  <span>Linux Solver Provenance</span>
                  <span className="mono" style={{ fontSize: 9.5, color: "#22d3ee" }}>
                    {activeMeta.timing_sec.total}s Modal
                  </span>
                </div>
                <div>
                  <strong style={{ color: "#e2e8f0" }}>OSMnx {activeMeta.osmnx_version}:</strong>{" "}
                  {kpis.osm_nodes.toLocaleString()} nodes · {kpis.osm_roads.toLocaleString()} links ·{" "}
                  {kpis.osm_buildings.toLocaleString()} 3D buildings
                </div>
                <div>
                  <strong style={{ color: "#e2e8f0" }}>GDAL {activeMeta.gdal_version}:</strong>{" "}
                  {activeMeta.dem_source}
                </div>
                <div>
                  <strong style={{ color: "#e2e8f0" }}>Grid:</strong> {activeMeta.grid_shape[0]}×
                  {activeMeta.grid_shape[1]} ({activeMeta.cell_size_m}m cell) · Case{" "}
                  <span className="mono">{activeMeta.case_key}</span>
                </div>
              </div>
            </>
          ) : (
            <div style={{ color: "#94a3b8", fontSize: 12, padding: 12 }}>
              Select a city or run a live Modal simulation to inspect 3D geospatial telemetry.
            </div>
          )}
        </div>
      </aside>

      {/* Bottom Dock: Playback, Storm Scrubber, Camera Presets, Colorbar */}
      <footer className="bottom-dock glass-panel">
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            className={`icon-btn ${playing ? "active" : ""}`}
            onClick={() => setPlaying((p) => !p)}
            title={playing ? "Pause Animation" : "Play Animation"}
          >
            {playing ? <Pause size={14} /> : <Play size={14} />}
          </button>
          <button
            className={`icon-btn ${autoOrbit ? "active" : ""}`}
            onClick={() => setAutoOrbit((o) => !o)}
            title="Toggle 3D Auto-Orbit Camera"
          >
            <RotateCw size={14} />
          </button>
        </div>

        {(mode === "flood" || mode === "coupled" || mode === "heritage") && (
          <div className="storm-steps" title="Flood Inundation Progression">
            <span style={{ fontSize: 10, color: "#94a3b8", marginRight: 3 }}>Storm:</span>
            {(["t25", "t50", "t75", "peak"] as FloodStep[]).map((st) => (
              <button
                key={st}
                className={`step-pill mono ${floodStep === st ? "active" : ""}`}
                onClick={() => setFloodStep(st)}
              >
                {st === "peak" ? "100%" : `${st.slice(1)}%`}
              </button>
            ))}
          </div>
        )}

        <div className="storm-steps" title="Camera View Presets">
          <button className="step-pill" onClick={() => triggerCamera(56, -24, 14.7)}>
            3D Isometric
          </button>
          <button className="step-pill" onClick={() => triggerCamera(0, 0, 14.4)}>
            Top GIS
          </button>
          <button className="step-pill" onClick={() => triggerCamera(68, 35, 15.6)}>
            Canyon
          </button>
        </div>

        <div className="colorbar-wrap">
          <div style={{ fontSize: 9.5, color: "#cbd5e1", whiteSpace: "nowrap" }}>{legendMeta.title}</div>
          <div className="colorbar-bar" style={{ background: legendMeta.grad }} />
          <div className="colorbar-labels mono">
            {legendMeta.stops.map((s) => (
              <span key={s}>{s}</span>
            ))}
          </div>
        </div>
      </footer>

      {/* Loading Overlay */}
      {loadingMsg && (
        <div className="loading-overlay">
          <div className="loading-card glass-panel">
            <div className="spinner" />
            <div style={{ fontSize: 13.5, fontWeight: 700, color: "#e0f2fe", marginBottom: 6 }}>
              UrbanGeoSim 3D Engine
            </div>
            <div style={{ fontSize: 11.5, color: "#94a3b8", lineHeight: 1.5 }}>{loadingMsg}</div>
          </div>
        </div>
      )}
    </div>
  );
}
