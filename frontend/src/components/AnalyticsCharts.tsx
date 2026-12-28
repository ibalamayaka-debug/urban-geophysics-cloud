import React from "react";
import type { ScenePayload, SimMode } from "../types";

interface AnalyticsChartsProps {
  scene: ScenePayload;
  mode: SimMode;
}

export const AnalyticsCharts: React.FC<AnalyticsChartsProps> = ({ scene, mode }) => {
  const { hydrograph, thermal_profile, speed_hist } = scene.charts;

  const renderHydrograph = () => {
    if (!hydrograph.length) return null;
    const W = 280;
    const H = 104;
    const padL = 28;
    const padR = 10;
    const padT = 10;
    const padB = 20;
    const maxD = Math.max(0.5, ...hydrograph.map((d) => d.peak_depth_m));
    const maxT = Math.max(30, hydrograph[hydrograph.length - 1].time_min);

    const pts = hydrograph.map((d) => {
      const x = padL + (d.time_min / maxT) * (W - padL - padR);
      const y = H - padB - (d.peak_depth_m / maxD) * (H - padT - padB);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const areaPts = `${padL},${H - padB} ${pts.join(" ")} ${W - padR},${H - padB}`;

    const pctPts = hydrograph.map((d) => {
      const x = padL + (d.time_min / maxT) * (W - padL - padR);
      const y = H - padB - (Math.min(100, d.flooded_pct) / 100) * (H - padT - padB);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    return (
      <div className="chart-box">
        <div className="chart-title">
          <span>2D Shallow-Water Hydrograph</span>
          <span className="mono" style={{ fontSize: 10, color: "#38bdf8" }}>
            Peak {maxD.toFixed(2)}m
          </span>
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H}>
          <defs>
            <linearGradient id="floodFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.42" />
              <stop offset="100%" stopColor="#2563eb" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          {[0, 0.5, 1].map((g) => {
            const y = padT + g * (H - padT - padB);
            const val = (maxD * (1 - g)).toFixed(1);
            return (
              <g key={g}>
                <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(148,163,184,0.14)" strokeDasharray="2,3" />
                <text x={padL - 4} y={y + 3} textAnchor="end" fontSize="8.5" fill="#94a3b8" className="mono">
                  {val}m
                </text>
              </g>
            );
          })}
          <polygon points={areaPts} fill="url(#floodFill)" />
          <polyline points={pts.join(" ")} fill="none" stroke="#22d3ee" strokeWidth="2" />
          <polyline points={pctPts.join(" ")} fill="none" stroke="#a855f7" strokeWidth="1.4" strokeDasharray="3,2" />
          <text x={padL} y={H - 5} fontSize="8.5" fill="#64748b" className="mono">
            0m
          </text>
          <text x={W - padR} y={H - 5} textAnchor="end" fontSize="8.5" fill="#64748b" className="mono">
            {Math.round(maxT)} min
          </text>
        </svg>
        <div style={{ display: "flex", gap: 12, fontSize: 9.5, color: "#94a3b8", marginTop: 2 }}>
          <span>
            <span style={{ color: "#22d3ee" }}>━</span> Peak Depth (m)
          </span>
          <span>
            <span style={{ color: "#a855f7" }}>╌</span> Inundated Area (%)
          </span>
        </div>
      </div>
    );
  };

  const renderThermalProfile = () => {
    if (!thermal_profile.length) return null;
    const W = 280;
    const H = 104;
    const padL = 30;
    const padR = 10;
    const padT = 10;
    const padB = 22;
    const minT = Math.min(...thermal_profile.map((d) => d.mean_temp_c)) - 1;
    const maxT = Math.max(...thermal_profile.map((d) => d.mean_temp_c)) + 1;
    const barW = Math.max(12, (W - padL - padR) / thermal_profile.length - 6);

    return (
      <div className="chart-box">
        <div className="chart-title">
          <span>UHI Temp vs Sky View Factor (SVF)</span>
          <span className="mono" style={{ fontSize: 10, color: "#fb923c" }}>
            {minT.toFixed(0)}–{maxT.toFixed(0)}°C
          </span>
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H}>
          <defs>
            <linearGradient id="heatBar" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#f43f5e" />
              <stop offset="55%" stopColor="#f59e0b" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.55" />
            </linearGradient>
          </defs>
          {thermal_profile.map((d, i) => {
            const x = padL + i * ((W - padL - padR) / thermal_profile.length) + 3;
            const norm = Math.max(0.08, (d.mean_temp_c - minT) / Math.max(0.5, maxT - minT));
            const bh = norm * (H - padT - padB);
            const y = H - padB - bh;
            return (
              <g key={d.svf_bin}>
                <rect x={x} y={y} width={barW} height={bh} rx="3" fill="url(#heatBar)" opacity="0.9" />
                <text x={x + barW / 2} y={y - 2} textAnchor="middle" fontSize="8" fill="#fed7aa" className="mono">
                  {d.mean_temp_c.toFixed(1)}
                </text>
                <text x={x + barW / 2} y={H - 6} textAnchor="middle" fontSize="7.5" fill="#94a3b8" className="mono">
                  {d.svf_bin.split("-")[0]}
                </text>
              </g>
            );
          })}
        </svg>
        <div style={{ fontSize: 9.5, color: "#94a3b8", marginTop: 2 }}>
          Lower SVF (deep urban canyons) traps longwave heat (+ΔT)
        </div>
      </div>
    );
  };

  const renderSpeedHist = () => {
    if (!speed_hist.length) return null;
    const W = 280;
    const H = 100;
    const padL = 24;
    const padR = 8;
    const padT = 10;
    const padB = 20;
    const maxCnt = Math.max(1, ...speed_hist.map((d) => d.edges));
    const barW = Math.max(18, (W - padL - padR) / speed_hist.length - 8);
    const colors = ["#f43f5e", "#fb923c", "#facc15", "#34d399", "#22d3ee", "#60a5fa"];

    return (
      <div className="chart-box">
        <div className="chart-title">
          <span>OSMnx Road Link Speed Distribution</span>
          <span className="mono" style={{ fontSize: 10, color: "#34d399" }}>
            km/h
          </span>
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H}>
          {speed_hist.map((d, i) => {
            const x = padL + i * ((W - padL - padR) / speed_hist.length) + 4;
            const bh = Math.max(2, (d.edges / maxCnt) * (H - padT - padB));
            const y = H - padB - bh;
            return (
              <g key={d.range_kph}>
                <rect x={x} y={y} width={barW} height={bh} rx="3" fill={colors[i % colors.length]} opacity="0.88" />
                <text x={x + barW / 2} y={y - 2} textAnchor="middle" fontSize="8" fill="#cbd5e1" className="mono">
                  {d.edges}
                </text>
                <text x={x + barW / 2} y={H - 5} textAnchor="middle" fontSize="8" fill="#94a3b8" className="mono">
                  {d.range_kph}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    );
  };

  if (mode === "flood") {
    return (
      <>
        {renderHydrograph()}
        {renderSpeedHist()}
      </>
    );
  }
  if (mode === "heat") {
    return (
      <>
        {renderThermalProfile()}
        {renderHydrograph()}
      </>
    );
  }
  if (mode === "traffic") {
    return (
      <>
        {renderSpeedHist()}
        {renderHydrograph()}
      </>
    );
  }
  return (
    <>
      {renderHydrograph()}
      {renderThermalProfile()}
      {renderSpeedHist()}
    </>
  );
};
