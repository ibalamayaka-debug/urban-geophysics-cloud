export interface Env {
  URBAN_GEOPHYSICS_KV: KVNamespace;
  RATE_LIMIT_KV: KVNamespace;
  COMPUTE_BASE_URL?: string;
  COMPUTE_AUTH_TOKEN?: string;
  ALLOWED_ORIGIN: string;
  MAX_RUNS_PER_IP_PER_HOUR: string;
  ASSETS?: Fetcher;
}

interface CityPresetCoord {
  lat: number;
  lon: number;
  radius_m: number;
}

const CITY_COORDS: Record<string, CityPresetCoord> = {
  beijing_forbidden_city: { lat: 39.9169, lon: 116.3907, radius_m: 920 },
  beijing_temple_of_heaven: { lat: 39.8805, lon: 116.4067, radius_m: 880 },
  shanghai_lujiazui: { lat: 31.2365, lon: 121.4998, radius_m: 900 },
  tokyo_shibuya: { lat: 35.6595, lon: 139.7004, radius_m: 850 },
  nyc_manhattan: { lat: 40.7074, lon: -74.0113, radius_m: 900 },
  sydney_cbd: { lat: -33.865, lon: 151.2094, radius_m: 900 },
  london_canary_wharf: { lat: 51.5054, lon: -0.0235, radius_m: 900 },
  singapore_marina_bay: { lat: 1.2838, lon: 103.8588, radius_m: 900 },
};

interface SimParams {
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

const VALID_FILES = new Set(["meta.json", "scene.json"]);

function corsHeaders(env: Env): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

function jsonResp(data: unknown, status: number, env: Env): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders(env) },
  });
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

function normalize(raw: Partial<SimParams>): SimParams {
  const cRaw = String(raw.city ?? "shanghai_lujiazui").toLowerCase().trim();
  const preset = CITY_COORDS[cRaw];
  const hasCustomLatLon =
    typeof raw.lat === "number" &&
    Number.isFinite(raw.lat) &&
    typeof raw.lon === "number" &&
    Number.isFinite(raw.lon);

  const city = preset ? cRaw : hasCustomLatLon ? "custom" : "shanghai_lujiazui";
  const base = preset ?? CITY_COORDS.shanghai_lujiazui;
  const lat = Number(clamp(hasCustomLatLon ? Number(raw.lat) : base.lat, -65, 68).toFixed(4));
  const lon = Number(clamp(hasCustomLatLon ? Number(raw.lon) : base.lon, -179.5, 179.5).toFixed(4));
  const radius_m = Number(clamp(Number(raw.radius_m ?? base.radius_m), 450, 1400).toFixed(0));

  return {
    city,
    lat,
    lon,
    radius_m,
    rainfall_mm_hr: Number(clamp(Number(raw.rainfall_mm_hr ?? 85), 0, 260).toFixed(0)),
    storm_duration_hr: Number(clamp(Number(raw.storm_duration_hr ?? 3.0), 0.5, 12.0).toFixed(1)),
    storm_surge_m: Number(clamp(Number(raw.storm_surge_m ?? 0.6), 0, 3.0).toFixed(2)),
    drainage_mm_hr: Number(clamp(Number(raw.drainage_mm_hr ?? 24), 5, 80).toFixed(0)),
    ambient_temp_c: Number(clamp(Number(raw.ambient_temp_c ?? 35.0), 10, 48).toFixed(1)),
    wind_speed_ms: Number(clamp(Number(raw.wind_speed_ms ?? 3.5), 0.5, 18.0).toFixed(1)),
    wind_dir_deg: Number((((Number(raw.wind_dir_deg ?? 135) % 360) + 360) % 360).toFixed(0)),
    traffic_demand: Number(clamp(Number(raw.traffic_demand ?? 1.25), 0.4, 2.2).toFixed(2)),
    flood_coupling: raw.flood_coupling !== false,
  };
}

async function caseKeyOf(p: SimParams): Promise<string> {
  const canonical =
    `ugeo1|c=${p.city}|lat=${p.lat.toFixed(4)}|lon=${p.lon.toFixed(4)}|r=${p.radius_m.toFixed(0)}|` +
    `rain=${p.rainfall_mm_hr.toFixed(0)}|dur=${p.storm_duration_hr.toFixed(1)}|` +
    `surge=${p.storm_surge_m.toFixed(2)}|dr=${p.drainage_mm_hr.toFixed(0)}|` +
    `t=${p.ambient_temp_c.toFixed(1)}|ws=${p.wind_speed_ms.toFixed(1)}|` +
    `wd=${p.wind_dir_deg.toFixed(0)}|td=${p.traffic_demand.toFixed(2)}|` +
    `fc=${p.flood_coupling ? 1 : 0}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

function buildUrls(caseKey: string) {
  return {
    meta: `/api/results/${caseKey}/meta.json`,
    scene: `/api/results/${caseKey}/scene.json`,
  };
}

async function fetchStaticJsonText(
  env: Env,
  assetPath: string,
  reqUrl: string
): Promise<string | null> {
  if (!env.ASSETS) return null;
  try {
    const ar = await env.ASSETS.fetch(new Request(new URL(assetPath, reqUrl)));
    if (!ar.ok) return null;
    const ct = (ar.headers.get("content-type") || "").toLowerCase();
    if (!ct.includes("json")) return null;
    const txt = await ar.text();
    if (txt.trimStart().startsWith("<")) return null;
    return txt;
  } catch {
    return null;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (!path.startsWith("/api/")) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response("Not Found", { status: 404 });
    }

    if (path === "/api/health") {
      return jsonResp(
        {
          status: "ok",
          service: "urban-geophysics-cloud",
          engines: [
            "OSMnx Road & 3D Building Extraction",
            "GDAL Terrarium DEM + Slope/Aspect + Vector Rasterization",
            "2D Shallow-Water Hydrodynamic Flood Solver",
            "2D Urban Heat Island Advection-Diffusion PDE",
            "OSMnx BPR User-Equilibrium Traffic & Flood Rerouting",
          ],
          compute_configured: Boolean(env.COMPUTE_BASE_URL),
        },
        200,
        env
      );
    }

    if (path === "/api/cases" && request.method === "GET") {
      const raw = await env.URBAN_GEOPHYSICS_KV.get("index:cases");
      const kvList: Array<{ case_key: string }> = raw ? JSON.parse(raw) : [];
      let staticList: Array<{ case_key: string }> = [];
      const staticIdx = await fetchStaticJsonText(env, "/precomputed/index.json", request.url);
      if (staticIdx) {
        try {
          staticList = JSON.parse(staticIdx) as Array<{ case_key: string }>;
        } catch {}
      }
      const seen = new Set(staticList.map((x) => x.case_key));
      return jsonResp({ cases: [...staticList, ...kvList.filter((x) => !seen.has(x.case_key))] }, 200, env);
    }

    const resMatch = path.match(/^\/api\/results\/([a-f0-9]{16})\/([a-z0-9_.-]+)$/);
    if (resMatch && (request.method === "GET" || request.method === "HEAD")) {
      const [, caseKey, filename] = resMatch;
      if (!VALID_FILES.has(filename)) {
        return jsonResp({ error: "Invalid artifact file" }, 400, env);
      }
      let val = await env.URBAN_GEOPHYSICS_KV.get(`case:${caseKey}:${filename}`);
      if (!val) {
        val = await fetchStaticJsonText(env, `/precomputed/${caseKey}/${filename}`, request.url);
      }
      if (!val) return jsonResp({ error: "Case not found in KV or Edge Assets" }, 404, env);
      return new Response(request.method === "HEAD" ? null : val, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=31536000, immutable",
          ...corsHeaders(env),
        },
      });
    }

    if (path === "/api/simulate" && request.method === "POST") {
      let body: Partial<SimParams> & { force?: boolean };
      try {
        body = (await request.json()) as Partial<SimParams> & { force?: boolean };
      } catch {
        return jsonResp({ error: "Invalid JSON body" }, 400, env);
      }

      const params = normalize(body);
      const caseKey = await caseKeyOf(params);

      if (!body.force) {
        let cachedMeta = await env.URBAN_GEOPHYSICS_KV.get(`case:${caseKey}:meta.json`);
        if (!cachedMeta) {
          cachedMeta = await fetchStaticJsonText(env, `/precomputed/${caseKey}/meta.json`, request.url);
        }
        if (cachedMeta) {
          try {
            return jsonResp(
              {
                status: "ok",
                cached: true,
                backend: "cloudflare-edge-cache",
                case_key: caseKey,
                meta: JSON.parse(cachedMeta),
                urls: buildUrls(caseKey),
              },
              200,
              env
            );
          } catch {}
        }
      }

      if (!env.COMPUTE_BASE_URL) {
        return jsonResp({ error: "COMPUTE_BASE_URL not configured" }, 503, env);
      }

      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const hourBucket = Math.floor(Date.now() / 3600000);
      const rlKey = `rl:ugeo:${ip}:${hourBucket}`;
      const limit = Number(env.MAX_RUNS_PER_IP_PER_HOUR || "25");
      const used = Number((await env.RATE_LIMIT_KV.get(rlKey)) || "0");
      if (!body.force && used >= limit) {
        return jsonResp({ error: `Rate limit reached (${limit}/hour)` }, 429, env);
      }

      const modalHeaders: Record<string, string> = { "Content-Type": "application/json" };
      if (env.COMPUTE_AUTH_TOKEN) modalHeaders["Authorization"] = `Bearer ${env.COMPUTE_AUTH_TOKEN}`;

      const modalRes = await fetch(`${env.COMPUTE_BASE_URL.replace(/\/$/, "")}/simulate`, {
        method: "POST",
        headers: modalHeaders,
        body: JSON.stringify(params),
      });
      if (!modalRes.ok) {
        const errText = await modalRes.text();
        return jsonResp(
          { error: `Modal OSMnx+GDAL compute failed (${modalRes.status}): ${errText.slice(0, 600)}` },
          502,
          env
        );
      }

      const payload = (await modalRes.json()) as {
        meta: { case_key?: string } & Record<string, unknown>;
        scene: Record<string, unknown>;
      };
      const resolvedKey = String(payload.meta?.case_key || caseKey);

      try {
        await Promise.all([
          env.URBAN_GEOPHYSICS_KV.put(`case:${resolvedKey}:meta.json`, JSON.stringify(payload.meta)),
          env.URBAN_GEOPHYSICS_KV.put(`case:${resolvedKey}:scene.json`, JSON.stringify(payload.scene)),
        ]);
        const idxRaw = await env.URBAN_GEOPHYSICS_KV.get("index:cases");
        const idxList: Array<{ case_key: string }> = idxRaw ? JSON.parse(idxRaw) : [];
        const updated = [
          payload.meta as { case_key: string },
          ...idxList.filter((x) => x.case_key !== resolvedKey),
        ].slice(0, 36);
        await Promise.all([
          env.URBAN_GEOPHYSICS_KV.put("index:cases", JSON.stringify(updated)),
          env.RATE_LIMIT_KV.put(rlKey, String(used + 1), { expirationTtl: 3900 }),
        ]);
      } catch {}

      return jsonResp(
        {
          status: "ok",
          cached: false,
          backend: "modal-linux-osmnx-gdal",
          case_key: resolvedKey,
          meta: payload.meta,
          scene: payload.scene,
          urls: buildUrls(resolvedKey),
        },
        200,
        env
      );
    }

    return jsonResp({ error: "Not found" }, 404, env);
  },
};
