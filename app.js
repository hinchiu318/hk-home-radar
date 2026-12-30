import { downloadHomeReportPdf } from "./pdf_report.js";
import { clientBuildReport, clientSearchAddresses } from "./client_engine.js";

let modePromise = null;
function detectClientMode() {
  if (!modePromise) {
    modePromise = (async () => {
      if (location.hostname.endsWith("github.io") || location.protocol === "file:") return true;
      try {
        const ctrl = new AbortController();
        const tid = setTimeout(() => ctrl.abort(), 1200);
        const r = await fetch("/api/health", { signal: ctrl.signal });
        clearTimeout(tid);
        return !r.ok;
      } catch {
        return true;
      }
    })();
  }
  return modePromise;
}

const state = {
  currentReport: null,
  slotA: null,
  slotB: null,
  activeHubCode: "CEN",
  floodRp: "rp200",
  visibleFac: {
    ozp: true,
    mtr: true,
    carparks: true,
    lib_sports: true,
    parks: true,
    markets_supermarkets: true,
    kindergartens: false,
    clinics_hospitals: true,
  },
  map: null,
  mapOverlays: null,
  facGroups: {},
  floodOverlay: null,
  searchTimer: null,
  searchAbort: null,
  lastSearchResults: [],
};

const els = {
  searchShell: document.getElementById("searchShell"),
  searchInput: document.getElementById("searchInput"),
  searchClearBtn: document.getElementById("searchClearBtn"),
  searchDropdown: document.getElementById("searchDropdown"),
  loadingBanner: document.getElementById("loadingBanner"),
  errorBanner: document.getElementById("errorBanner"),
  emptyState: document.getElementById("emptyState"),
  reportView: document.getElementById("reportView"),

  headerCompareBtn: document.getElementById("headerCompareBtn"),
  compareCount: document.getElementById("compareCount"),
  slotALabel: document.getElementById("slotALabel"),
  slotBLabel: document.getElementById("slotBLabel"),
  openCompareNowBtn: document.getElementById("openCompareNowBtn"),

  repDistrict: document.getElementById("repDistrict"),
  repMpd: document.getElementById("repMpd"),
  repCoords: document.getElementById("repCoords"),
  repTitle: document.getElementById("repTitle"),
  repGenTime: document.getElementById("repGenTime"),
  shareLinkBtn: document.getElementById("shareLinkBtn"),
  setSlotABtn: document.getElementById("setSlotABtn"),
  setSlotBBtn: document.getElementById("setSlotBBtn"),
  downloadPdfBtn: document.getElementById("downloadPdfBtn"),

  redFlagsCard: document.getElementById("redFlagsCard"),
  redFlagsList: document.getElementById("redFlagsList"),
  suitableForList: document.getElementById("suitableForList"),
  thinkTwiceList: document.getElementById("thinkTwiceList"),

  heroMapCard: document.getElementById("heroMapCard"),
  recenterMapBtn: document.getElementById("recenterMapBtn"),
  expandMapBtn: document.getElementById("expandMapBtn"),
  mapBasisBar: document.getElementById("mapBasisBar"),

  hubTabs: document.getElementById("hubTabs"),
  annualHero: document.getElementById("annualHero"),
  terrainSub: document.getElementById("terrainSub"),
  elevationChartWrap: document.getElementById("elevationChartWrap"),
  walkBadgesRow: document.getElementById("walkBadgesRow"),
  walkRouteNote: document.getElementById("walkRouteNote"),
  painVerdictBar: document.getElementById("painVerdictBar"),

  dailyLayersGrid: document.getElementById("dailyLayersGrid"),
  proLayersGrid: document.getElementById("proLayersGrid"),
  tenYearsTitle: document.getElementById("tenYearsTitle"),
  tenYearsText: document.getElementById("tenYearsText"),

  checklistItems: document.getElementById("checklistItems"),
  checklistProgress: document.getElementById("checklistProgress"),
  disclaimerTc: document.getElementById("disclaimerTc"),
  disclaimerEn: document.getElementById("disclaimerEn"),
  sourcesList: document.getElementById("sourcesList"),

  compareDrawer: document.getElementById("compareDrawer"),
  compareTableWrap: document.getElementById("compareTableWrap"),
  shareCompareBtn: document.getElementById("shareCompareBtn"),
  clearCompareBtn: document.getElementById("clearCompareBtn"),
  closeCompareBtn: document.getElementById("closeCompareBtn"),
};

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function closeDropdown() { els.searchDropdown.classList.add("hidden"); els.searchDropdown.innerHTML = ""; }
function showError(msg) { els.errorBanner.textContent = msg; els.errorBanner.classList.remove("hidden"); }
function clearError() { els.errorBanner.classList.add("hidden"); els.errorBanner.textContent = ""; }

function makeEmojiIcon(emoji, extraClass = "") {
  return L.divIcon({
    className: "",
    html: `<div class="fac-pin ${extraClass}">${emoji}</div>`,
    iconSize: extraClass.includes("target") ? [32, 32] : [28, 28],
    iconAnchor: extraClass.includes("target") ? [16, 16] : [14, 14],
    popupAnchor: [0, -14],
  });
}

function ozpStyle(cat) {
  if (cat === "green") return { color: "#15803d", fillColor: "#22c55e", fillOpacity: 0.24, weight: 1.5 };
  if (cat === "cda" || cat === "gic") return { color: "#c2410c", fillColor: "#f97316", fillOpacity: 0.28, weight: 2 };
  if (cat === "commercial_ou") return { color: "#7e22ce", fillColor: "#a855f7", fillOpacity: 0.2, weight: 1.5 };
  return { color: "#475569", fillColor: "#94a3b8", fillOpacity: 0.14, weight: 1 };
}

function sourceBadgeLabel(src) {
  if (src === "local") return "熱門屋苑";
  if (src === "landsd") return "地政總署";
  if (src === "als") return "官方地址";
  return "公開數據";
}

function renderDropdown(items) {
  state.lastSearchResults = items;
  if (!items || !items.length) {
    els.searchDropdown.innerHTML = `<div class="search-item"><div class="search-item-main"><span>未搵到相關地址，試下輸入屋苑名或街名</span></div></div>`;
    els.searchDropdown.classList.remove("hidden");
    return;
  }
  els.searchDropdown.innerHTML = items.map((it, idx) => `
    <button type="button" class="search-item" role="option" data-idx="${idx}">
      <div class="search-item-main"><strong>${esc(it.name_tc)}</strong><span>${esc(it.sub_tc || it.name_en || "")}</span></div>
      <span class="search-item-src">${sourceBadgeLabel(it.source)}</span>
    </button>`).join("");
  els.searchDropdown.classList.remove("hidden");
  els.searchDropdown.querySelectorAll(".search-item[data-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const c = state.lastSearchResults[Number(btn.dataset.idx)];
      if (!c) return;
      closeDropdown();
      els.searchInput.value = c.name_tc;
      els.searchClearBtn.classList.remove("hidden");
      loadReport(c.lat, c.lng, c.name_tc, c.sub_tc || "");
    });
  });
}

async function runSearch(q) {
  const s = q.trim();
  if (!s) { closeDropdown(); return; }
  if (state.searchAbort) state.searchAbort.abort();
  state.searchAbort = new AbortController();
  try {
    const useClient = await detectClientMode();
    if (useClient) {
      const results = await clientSearchAddresses(s);
      renderDropdown(results);
      return;
    }
    const res = await fetch(`/api/search?q=${encodeURIComponent(s)}`, { signal: state.searchAbort.signal });
    if (res.ok) renderDropdown((await res.json()).results || []);
  } catch (err) {
    if (err.name !== "AbortError") closeDropdown();
  }
}

function initSearchEvents() {
  els.searchInput.addEventListener("input", () => {
    const v = els.searchInput.value;
    els.searchClearBtn.classList.toggle("hidden", !v);
    clearTimeout(state.searchTimer);
    if (!v.trim()) { closeDropdown(); return; }
    state.searchTimer = setTimeout(() => runSearch(v), 220);
  });
  els.searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closeDropdown(); return; }
    if (e.key === "Enter") {
      e.preventDefault();
      if (state.lastSearchResults.length && !els.searchDropdown.classList.contains("hidden")) {
        const first = state.lastSearchResults[0];
        closeDropdown();
        els.searchInput.value = first.name_tc;
        loadReport(first.lat, first.lng, first.name_tc, first.sub_tc || "");
      } else closeDropdown();
    }
  });
  els.searchClearBtn.addEventListener("click", () => {
    els.searchInput.value = ""; els.searchClearBtn.classList.add("hidden"); closeDropdown(); els.searchInput.focus();
  });
  document.addEventListener("click", (e) => { if (!els.searchShell.contains(e.target)) closeDropdown(); });
  document.querySelectorAll(".preset-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      closeDropdown();
      els.searchInput.value = chip.dataset.name;
      els.searchClearBtn.classList.remove("hidden");
      loadReport(Number(chip.dataset.lat), Number(chip.dataset.lng), chip.dataset.name, chip.dataset.sub || "");
    });
  });
}

function updateFloodOverlay() {
  if (!state.map || !state.currentReport) return;
  if (state.floodOverlay) { state.map.removeLayer(state.floodOverlay); state.floodOverlay = null; }
  if (state.floodRp === "off") return;
  const ctx = state.currentReport.map_context;
  const [lat, lng] = ctx.center;
  const dlat = 950.0 / 111320.0;
  const dlng = 950.0 / (111320.0 * Math.cos((lat * Math.PI) / 180.0));
  const url = state.floodRp === "rp50" ? ctx.flood_preview_rp50 : ctx.flood_preview_rp200;
  state.floodOverlay = L.imageOverlay(url, [[lat - dlat, lng - dlng], [lat + dlat, lng + dlng]], { opacity: 0.65, interactive: false }).addTo(state.map);
}

function initOrUpdateMap(report) {
  const ctx = report.map_context;
  const [lat, lng] = ctx.center;
  const facs = ctx.facilities || {};

  if (!state.map) {
    state.map = L.map("reportMap", {
      zoomControl: true,
      scrollWheelZoom: true,
      minZoom: 11,
      maxZoom: 19,
      maxBounds: [[22.10, 113.78], [22.60, 114.50]],
      maxBoundsViscosity: 0.85,
    }).setView([lat, lng], 15);
    const landsdBase = L.tileLayer("https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/basemap/WGS84/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: "© 香港特別行政區政府地政總署",
    });
    let fb = false;
    landsdBase.on("tileerror", () => {
      if (fb) return; fb = true;
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(state.map);
    });
    landsdBase.addTo(state.map);
    L.tileLayer("https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/label/hk/tc/WGS84/{z}/{x}/{y}.png", { maxZoom: 19, opacity: 0.92 }).addTo(state.map);
    state.mapOverlays = L.layerGroup().addTo(state.map);
    Object.keys(state.visibleFac).forEach((k) => {
      state.facGroups[k] = L.layerGroup();
      if (state.visibleFac[k]) state.facGroups[k].addTo(state.map);
    });
  } else {
    state.map.setView([lat, lng], 15);
    state.mapOverlays.clearLayers();
    Object.values(state.facGroups).forEach((g) => g.clearLayers());
  }

  updateFloodOverlay();
  els.mapBasisBar.textContent = ctx.flood_basis_tc || "";

  // OZP statutory zoning polygons
  const ozpPolys = ctx.ozp_polygons || [];
  ozpPolys.forEach((p) => {
    if (!p.coords || p.coords.length < 3) return;
    const label = p.display_tc || `${p.desc_tc || "法定用途"}（${p.zone}）`;
    const note = p.note_tc || (p.cat === "green" ? "綠化／休憩（遮景風險較低）" : (p.cat === "cda" || p.cat === "gic" ? "留意未來發展／地盤風險（非預測）" : "法定用途"));
    L.polygon(p.coords, ozpStyle(p.cat))
      .bindPopup(`<strong>OZP：${esc(label)}</strong><br/>${esc(note)}<br/>距離約 ${p.dist_m}m`)
      .addTo(state.facGroups.ozp);
  });
  document.getElementById("cnt-ozp").textContent = String(ozpPolys.length);

  // Target pin & 300m walking ring
  L.circle([lat, lng], { radius: 300, color: "#0f4c81", weight: 1.5, dashArray: "6 6", fillColor: "#38bdf8", fillOpacity: 0.04 }).addTo(state.mapOverlays);
  L.marker([lat, lng], { icon: makeEmojiIcon("📍", "fac-pin-target"), zIndexOffset: 500 })
    .bindPopup(`<strong>${esc(report.address.name_tc)}</strong><br/>目標地址`).addTo(state.mapOverlays);

  (ctx.hotspots || []).forEach((hs) => {
    L.circleMarker([hs.lat, hs.lng], { radius: 7, color: "#fff", weight: 2, fillColor: "#ef4444", fillOpacity: 0.92 })
      .bindPopup(`<strong>歷史暴雨熱點</strong><br/>${esc(hs.name_tc)}（${hs.dist_m}m）`).addTo(state.mapOverlays);
  });
  (ctx.coastal_areas || []).forEach((ca) => {
    L.circleMarker([ca.lat, ca.lng], { radius: 7, color: "#fff", weight: 2, fillColor: "#0284c7", fillOpacity: 0.92 })
      .bindPopup(`<strong>渠務署沿岸低窪區</strong><br/>${esc(ca.name_tc)}（${ca.dist_m}m）`).addTo(state.mapOverlays);
  });

  const mtr = ctx.nearest_mtr;
  if (mtr) {
    if (ctx.ped_route_coords && ctx.ped_route_coords.length >= 2) {
      L.polyline(ctx.ped_route_coords, { color: "#0284c7", weight: 4.5, opacity: 0.92, lineJoin: "round", lineCap: "round" })
        .bindPopup(`<strong>地政總署 3D 行人建議路線</strong><br/>往港鐵${esc(mtr.name_tc)}站：${mtr.walk_m}m（約 ${mtr.walk_min} 分鐘）`)
        .addTo(state.facGroups.mtr);
    } else {
      L.polyline([[lat, lng], [mtr.lat, mtr.lng]], { color: "#0f4c81", weight: 3, dashArray: "6 6", opacity: 0.85 }).addTo(state.facGroups.mtr);
    }
    L.marker([mtr.lat, mtr.lng], { icon: makeEmojiIcon("🚇", "fac-pin-mtr") })
      .bindPopup(`<strong>港鐵${esc(mtr.name_tc)}站</strong><br/>${ctx.ped_route_source === "csdi_3dpn" ? "3D 步行路線" : "估算步行"} ${mtr.walk_m}m（約 ${mtr.walk_min} 分鐘）`).addTo(state.facGroups.mtr);
  }
  document.getElementById("cnt-mtr").textContent = mtr ? "1" : "0";

  const addPins = (key, arr, fn) => {
    (arr || []).forEach((it) => fn(it).addTo(state.facGroups[key]));
    document.getElementById(`cnt-${key}`).textContent = String((arr || []).length);
  };
  addPins("carparks", facs.carparks, (cp) =>
    L.marker([cp.lat, cp.lng], { icon: makeEmojiIcon(cp.has_ev ? "⚡" : "🅿️", cp.has_ev ? "fac-pin-ev" : "fac-pin-cp") })
      .bindPopup(`<strong>${esc(cp.name)}</strong><br/>${cp.has_ev ? "⚡ 設電動車充電" : "無充電標記"} · ${cp.vacancy != null ? `空位 ${cp.vacancy}` : "無實時空位"}<br/>${cp.dist_m}m（約 ${cp.walk_min} 分）`)
  );
  addPins("lib_sports", facs.lib_sports, (it) =>
    L.marker([it.lat, it.lng], { icon: makeEmojiIcon(it.type === "library" ? "📚" : "🏸", "fac-pin-lib") })
      .bindPopup(`<strong>${esc(it.name)}</strong><br/>${it.type === "library" ? "公共圖書館" : "體育館"} · ${it.dist_m}m（約 ${it.walk_min} 分）`)
  );
  addPins("parks", facs.parks, (it) =>
    L.marker([it.lat, it.lng], { icon: makeEmojiIcon("🌳", "fac-pin-park") })
      .bindPopup(`<strong>${esc(it.name)}</strong><br/>公園 · ${it.dist_m}m（約 ${it.walk_min} 分）`)
  );
  addPins("markets_supermarkets", facs.markets_supermarkets, (it) =>
    L.marker([it.lat, it.lng], { icon: makeEmojiIcon(it.type === "market" ? "🥬" : "🛒", "fac-pin-mkt") })
      .bindPopup(`<strong>${esc(it.name)}</strong><br/>${it.type === "market" ? "街市" : "超市"} · ${it.dist_m}m（約 ${it.walk_min} 分）`)
  );
  addPins("kindergartens", facs.kindergartens, (it) =>
    L.marker([it.lat, it.lng], { icon: makeEmojiIcon("🏫", "fac-pin-kg") })
      .bindPopup(`<strong>${esc(it.name)}</strong><br/>幼稚園／托兒 · ${it.dist_m}m（約 ${it.walk_min} 分）`)
  );
  addPins("clinics_hospitals", facs.clinics_hospitals, (it) =>
    L.marker([it.lat, it.lng], { icon: makeEmojiIcon("🏥", "fac-pin-med") })
      .bindPopup(`<strong>${esc(it.name)}</strong><br/>診所／醫院 · ${it.dist_m}m（約 ${it.walk_min} 分）`)
  );

  setTimeout(() => state.map.invalidateSize(), 120);
}

function renderAnnualCommute(trafficLayer) {
  const list = trafficLayer.commute_annual || [];
  if (!list.length) {
    els.hubTabs.innerHTML = "";
    els.annualHero.innerHTML = `<div class="annual-sub">暫未有通勤年成本資料。</div>`;
    return;
  }
  const active = list.find((x) => x.dest_code === state.activeHubCode) || list[0];
  state.activeHubCode = active.dest_code;

  els.hubTabs.innerHTML = list.map((x) =>
    `<button type="button" class="hub-tab ${x.dest_code === active.dest_code ? "active" : ""}" data-code="${x.dest_code}">返${esc(x.dest)}</button>`
  ).join("");
  els.hubTabs.querySelectorAll(".hub-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeHubCode = btn.dataset.code;
      renderAnnualCommute(trafficLayer);
    });
  });

  const fareTxt = active.annual_fare_hkd != null
    ? `港鐵八達通年費估算 ≈ HK$${active.annual_fare_hkd.toLocaleString()}（單程 $${active.single_fare_hkd.toFixed(1)}）`
    : "港鐵車費暫未有提供";
  els.annualHero.innerHTML = `
    <div class="annual-big">一年約 ${active.annual_hours} 小時 ≈ ${active.annual_days} 日</div>
    <div class="annual-sub">返${esc(active.dest)}每日來回約 <strong>${active.daily_roundtrip_min} 分鐘</strong>（單程 ${active.one_way_min} 分鐘 · 轉 ${active.transfers} 次）</div>
    <div class="annual-fare">${fareTxt}</div>`;
}

function renderElevationChart(trafficLayer) {
  const prof = trafficLayer.elevation_profile || {};
  const pts = prof.profile || [];
  const mtr = (trafficLayer.nearest_mtr || [])[0];
  const is3dpn = prof.source === "csdi_3dpn";
  els.terrainSub.textContent = mtr
    ? `屋苑 → 港鐵${mtr.name_tc}站（${mtr.walk_m}m / ${mtr.walk_min} 分鐘）· ${is3dpn ? "CSDI 3D 行人網絡（藍色虛線＝扶手梯／升降機）" : "LiDAR 裸地估算，未計天橋／電梯"}`
    : "";

  if (pts.length < 2) {
    els.elevationChartWrap.innerHTML = `<div class="muted">公開高度數據未有提供。</div>`;
  } else {
    const W = 400, H = 122, padL = 38, padR = 16, padT = 14, padB = 22;
    const maxDist = Math.max(1, pts[pts.length - 1].dist_m);
    const elevs = pts.map((p) => p.mpd);
    let minE = Math.min(...elevs), maxE = Math.max(...elevs);
    if (maxE - minE < 6) { const mid = (maxE + minE) / 2; minE = Math.max(0, mid - 3); maxE = mid + 3; }
    else { minE = Math.max(0, minE - 1.5); maxE += 2; }
    const xOf = (d) => padL + (d / maxDist) * (W - padL - padR);
    const yOf = (e) => padT + (1 - (e - minE) / (maxE - minE)) * (H - padT - padB);
    const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.dist_m).toFixed(1)},${yOf(p.mpd).toFixed(1)}`).join(" ");
    const areaPath = `${linePath} L${xOf(maxDist).toFixed(1)},${H - padB} L${padL},${H - padB} Z`;
    const strokeCol = prof.terrain_level === "poor" ? "#dc2626" : prof.terrain_level === "mid" ? "#d97706" : "#059669";
    const fillCol = prof.terrain_level === "poor" ? "rgba(220,38,38,0.14)" : prof.terrain_level === "mid" ? "rgba(217,119,6,0.14)" : "rgba(5,150,105,0.14)";
    let mechOverlay = "";
    if (is3dpn) {
      const segs = [];
      for (let i = 1; i < pts.length; i++) {
        if (pts[i].mech) {
          segs.push(`<line x1="${xOf(pts[i - 1].dist_m).toFixed(1)}" y1="${yOf(pts[i - 1].mpd).toFixed(1)}" x2="${xOf(pts[i].dist_m).toFixed(1)}" y2="${yOf(pts[i].mpd).toFixed(1)}" stroke="#0284c7" stroke-width="3.2" stroke-dasharray="4 3" stroke-linecap="round" />`);
        }
      }
      mechOverlay = segs.join("");
    }
    els.elevationChartWrap.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="前往港鐵 3D 高度剖面圖">
        <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="#e2e8f0" stroke-dasharray="3 3" />
        <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#cbd5e1" />
        <path d="${areaPath}" fill="${fillCol}" />
        <path d="${linePath}" fill="none" stroke="${strokeCol}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
        ${mechOverlay}
        <circle cx="${xOf(pts[0].dist_m)}" cy="${yOf(pts[0].mpd)}" r="4" fill="#e11d48" />
        <circle cx="${xOf(pts[pts.length - 1].dist_m)}" cy="${yOf(pts[pts.length - 1].mpd)}" r="4" fill="#0f4c81" />
        <text x="4" y="${padT + 4}" font-size="10" fill="#64748b">${maxE.toFixed(0)}m</text>
        <text x="4" y="${H - padB}" font-size="10" fill="#64748b">${minE.toFixed(0)}m</text>
        <text x="${padL}" y="${H - 6}" font-size="10.5" fill="#e11d48" font-weight="600">地址 (${prof.origin_mpd}m)</text>
        <text x="${W - padR}" y="${H - 6}" text-anchor="end" font-size="10.5" fill="#0f4c81" font-weight="600">${mtr ? esc(mtr.name_tc) + "站" : "港鐵"} (${prof.dest_mpd}m)</text>
      </svg>`;
  }

  // Walkin' HK badges
  if (is3dpn) {
    const badges = [];
    const cov = prof.covered_pct ?? 0;
    badges.push(`<span class="walk-pill ${cov >= 60 ? "ok" : "info"}">☂️ 有蓋／室內約 ${cov}%</span>`);
    const st = prof.stairs_count ?? 0;
    badges.push(`<span class="walk-pill ${st >= 3 ? "warn" : (st >= 1 ? "info" : "ok")}">🪜 樓梯 ${st} 段</span>`);
    const es = prof.escalator_count ?? 0, li = prof.lift_count ?? 0;
    if (es > 0 || li > 0) {
      badges.push(`<span class="walk-pill ok">🎢 扶手梯 ${es} · 🛗 升降機 ${li}</span>`);
    }
    const bf = prof.barrier_free || {};
    if (bf.available === true) {
      badges.push(`<span class="walk-pill ${bf.detour_m <= 150 ? "ok" : "warn"}">♿ 無障礙路線：${bf.walk_m}m（${bf.walk_min}分）</span>`);
    } else if (bf.available === false) {
      badges.push(`<span class="walk-pill warn">♿ 官方未見全段無障礙</span>`);
    }
    els.walkBadgesRow.innerHTML = badges.join("");
    els.walkRouteNote.textContent = (prof.route_highlights && prof.route_highlights.length)
      ? `經：${prof.route_highlights.join(" → ")}`
      : "";
  } else {
    els.walkBadgesRow.innerHTML = `<span class="walk-pill info">ℹ️ 3D 行人網絡未覆蓋此點，回退 LiDAR 估算</span>`;
    els.walkRouteNote.textContent = "";
  }

  const climb = prof.max_climb_m;
  const fl = climb != null ? Math.round(climb / 3.0) : null;
  els.painVerdictBar.className = `pain-verdict-bar ${prof.terrain_level || ""}`;
  if (is3dpn) {
    const st = prof.stairs_count ?? 0;
    if (prof.terrain_level === "good") {
      const mTxt = (prof.mech_vert_m >= 5) ? "（垂直落差由扶手梯／升降機代勞）" : "";
      els.painVerdictBar.textContent = `平路易行（室外爬升 ${climb.toFixed(0)}m · 0 段樓梯）${mTxt} —— 推 BB 車／長者輕鬆`;
    } else if (prof.terrain_level === "mid") {
      els.painVerdictBar.textContent = `緩斜／少許梯級：室外爬升約 ${climb.toFixed(0)}m，途經 ${st} 段樓梯（最大坡度約 ${prof.max_grade_pct}%）`;
    } else {
      els.painVerdictBar.textContent = `長命斜／多段樓梯：室外爬升約 ${climb.toFixed(0)}m（≈${fl} 層樓），途經 ${st} 段樓梯`;
    }
  } else {
    els.painVerdictBar.textContent = climb == null ? "坡度數據未有提供" : (climb <= 8 ? `全平路（爬升 ${climb.toFixed(0)}m）—— 推 BB 車／長者輕鬆` : `要爬約 ${fl} 層樓高嘅斜路（總爬升 ${climb.toFixed(0)}m，最大坡度約 ${prof.max_grade_pct}%）`);
  }
}

function buildLayerCardHtml(layer, num) {
  const isPro = layer.group === "pro";
  const metricsHtml = (layer.metrics || []).map((m) => `<div class="metric-box"><span>${esc(m.label)}</span><strong>${esc(m.value)}</strong></div>`).join("");
  let extra = "";
  if (layer.extra_note) extra += `<div class="est-note">${esc(layer.extra_note)}</div>`;
  if (layer.id === "safety_flood") {
    extra += `<div class="climate-strip">
      <div class="climate-cell"><span>現況 50 年潮位</span><strong>${layer.present_50_mpd} mPD</strong></div>
      <div class="climate-cell"><span>2050 情境 (SSP2-4.5)</span><strong>${layer.proj_2050_mpd} mPD</strong></div>
      <div class="climate-cell"><span>2100 情境 (SSP5-8.5)</span><strong>${layer.proj_2100_mpd} mPD</strong></div>
    </div>`;
  }
  if (layer.id === "medical" && layer.hospitals && layer.hospitals.length > 1) {
    const h2 = layer.hospitals[1];
    extra += `<div class="est-note">第二近急症室：${esc(h2.name_tc)}（估算車程 ${h2.drive_min} 分鐘，第 4–5 類 ${esc(h2.t45p50 || "未有提供")}）</div>`;
  }
  if (layer.id === "future" && layer.projects && layer.projects.length > 0) {
    extra += `<ul class="extra-list">${layer.projects.map((p) => `<li><strong>${esc(p.name_tc)}</strong>（約 ${p.dist_m}m · ${esc(p.status_tc)}）</li>`).join("")}</ul>`;
  }
  if (layer.basis_tc) extra += `<div class="basis-box"><strong>數據基準：</strong>${esc(layer.basis_tc)}</div>`;
  if (layer.is_estimate) extra += `<div class="est-note">* 標示「估算」項目按公開地圖／直線推算，並非實測數據。</div>`;

  return `<article class="layer-card ${isPro ? "pro-card" : ""}">
    <div class="layer-head">
      <div class="layer-title-group"><span class="layer-num">${num}</span><h3>${esc(layer.title_tc)}</h3></div>
      <span class="badge badge-${esc(layer.level)}">${esc(layer.badge_tc)}</span>
    </div>
    <p class="layer-headline">${esc(layer.headline_tc)}</p>
    <p class="layer-exp">${esc(layer.explanation_tc)}</p>
    <div class="metrics-grid">${metricsHtml}</div>
    ${extra}
  </article>`;
}

function renderChecklist(items) {
  const total = items.length;
  els.checklistProgress.textContent = `0 / ${total} 已確認`;
  els.checklistItems.innerHTML = items.map((it) => `
    <label class="check-row"><input type="checkbox" /><div><span class="check-tag">${esc(it.tag)}</span><span class="check-q">${esc(it.q)}</span></div></label>`).join("");
  els.checklistItems.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener("change", () => {
      cb.closest(".check-row").classList.toggle("checked", cb.checked);
      els.checklistProgress.textContent = `${els.checklistItems.querySelectorAll('input:checked').length} / ${total} 已確認`;
    });
  });
}

function updateCompareUI() {
  const cnt = (state.slotA ? 1 : 0) + (state.slotB ? 1 : 0);
  els.compareCount.textContent = String(cnt);
  els.slotALabel.textContent = state.slotA ? `盤 A：${state.slotA.address.name_tc}` : "盤 A：未選";
  els.slotALabel.classList.toggle("filled", Boolean(state.slotA));
  els.slotBLabel.textContent = state.slotB ? `盤 B：${state.slotB.address.name_tc}` : "盤 B：未選";
  els.slotBLabel.classList.toggle("filled", Boolean(state.slotB));
  els.openCompareNowBtn.disabled = cnt < 2;

  if (!state.currentReport) return;
  const k = `${state.currentReport.address.lat},${state.currentReport.address.lng}`;
  const isA = state.slotA && `${state.slotA.address.lat},${state.slotA.address.lng}` === k;
  const isB = state.slotB && `${state.slotB.address.lat},${state.slotB.address.lng}` === k;
  els.setSlotABtn.classList.toggle("pinned", Boolean(isA));
  els.setSlotABtn.textContent = isA ? "已設為盤 A" : "設為盤 A";
  els.setSlotBBtn.classList.toggle("pinned", Boolean(isB));
  els.setSlotBBtn.textContent = isB ? "已設為盤 B" : "設為盤 B";
}

function renderCompareTable() {
  const A = state.slotA, B = state.slotB;
  if (!A || !B) {
    els.compareTableWrap.innerHTML = `<p class="muted">請先將兩個地址分別「設為盤 A」及「設為盤 B」。</p>`;
    return;
  }
  const gl = (r, id) => r.layers.find((l) => l.id === id) || {};
  const cenOf = (r) => (gl(r, "traffic").commute_annual || []).find((x) => x.dest_code === "CEN") || {};
  const flRank = { low: 0, mid: 1, high: 2 };
  const rows = [
    {
      lbl: "紅旗數目",
      val: (r) => `${(r.red_flags || []).length} 個`,
      score: (r) => (r.red_flags || []).length,
      dir: "min", tag: "紅旗較少",
    },
    {
      lbl: "返中環年時間（估算）",
      val: (r) => cenOf(r).annual_hours != null ? `${cenOf(r).annual_hours}h（≈${cenOf(r).annual_days}日）` : "—",
      score: (r) => cenOf(r).annual_hours,
      dir: "min", tag: "車程較短",
    },
    {
      lbl: "返中環八達通年費",
      val: (r) => cenOf(r).annual_fare_hkd != null ? `HK$${cenOf(r).annual_fare_hkd.toLocaleString()}` : "—",
      score: (r) => cenOf(r).annual_fare_hkd,
      dir: "min", tag: "車費較平",
    },
    {
      lbl: "港鐵步程爬升（痛苦指數）",
      val: (r) => {
        const p = gl(r, "traffic").elevation_profile || {};
        if (p.source === "csdi_3dpn") return `室外爬升 ${p.max_climb_m.toFixed(0)}m · 樓梯 ${p.stairs_count} 段（有蓋 ${p.covered_pct}%）`;
        return p.max_climb_m != null ? `${p.max_climb_m.toFixed(0)}m（${p.terrain_label_tc}）` : "—";
      },
      score: (r) => (gl(r, "traffic").elevation_profile || {}).max_climb_m,
      dir: "min", tag: "較少爬升",
    },
    {
      lbl: "步行有蓋／室內比例",
      val: (r) => { const p = gl(r, "traffic").elevation_profile || {}; return p.covered_pct != null ? `${p.covered_pct}%` : "—"; },
      score: (r) => (gl(r, "traffic").elevation_profile || {}).covered_pct,
      dir: "max", tag: "有蓋較多",
    },
    {
      lbl: "800m 停車場／EV",
      val: (r) => { const cp = gl(r, "traffic").carparks || {}; return cp.available ? `${cp.count_800m} 個（${cp.ev_count_800m} EV）` : "—"; },
      score: (r) => (gl(r, "traffic").carparks || {}).count_800m,
      dir: "max", tag: "車位較多",
    },
    {
      lbl: "300m 日常生活圈",
      val: (r) => gl(r, "amenities").essentials_300m != null ? `${gl(r, "amenities").essentials_300m} 處` : "—",
      score: (r) => gl(r, "amenities").essentials_300m,
      dir: "max", tag: "補給較密",
    },
    {
      lbl: "小／中學校網",
      val: (r) => { const p = gl(r, "school_family").poa || {}; return p.net_code ? `小 ${p.net_code} / 中 ${p.secondary ? p.secondary.code : "—"}` : "—"; },
      score: () => null,
    },
    {
      lbl: "24h 環境壓力",
      val: (r) => gl(r, "environment").badge_tc || "—",
      score: (r) => gl(r, "environment").stress_score,
      dir: "min", tag: "干擾源較少",
    },
    {
      lbl: "水浸風險／地勢 mPD",
      val: (r) => { const f = gl(r, "safety_flood"); return `${f.badge_tc || "—"}（${f.elev_mpd ?? "—"} mPD）`; },
      score: (r) => flRank[gl(r, "safety_flood").level] ?? null,
      dir: "min", tag: "風險較低",
    },
    {
      lbl: "50m 註冊斜坡（坡費）",
      val: (r) => { const s = gl(r, "safety_flood").slopes50 || {}; return s.available ? `${s.count_50m} 個（私${s.private_count}）` : "—"; },
      score: (r) => (gl(r, "safety_flood").slopes50 || {}).private_count,
      dir: "min", tag: "私坡較少",
    },
    {
      lbl: "最近公立急症室",
      val: (r) => { const h = (gl(r, "medical").hospitals || [])[0]; return h ? `${h.name_tc}（${h.drive_min}分）` : "—"; },
      score: (r) => ((gl(r, "medical").hospitals || [])[0] || {}).drive_min,
      dir: "min", tag: "急症較近",
    },
    {
      lbl: "OZP 200m 留意用途",
      val: (r) => {
        const o = gl(r, "future").ozp || {};
        if (!o.available) return "—";
        const lbls = o.dev_risk_labels_tc || o.dev_risk_zones || [];
        return lbls.length ? lbls.slice(0, 2).join("、") : "無";
      },
      score: (r) => (gl(r, "future").ozp || {}).available ? (gl(r, "future").ozp.dev_risk_zones || []).length : null,
      dir: "min", tag: "留意地段較少",
    },
  ];

  const body = rows.map((row) => {
    const sA = row.score(A), sB = row.score(B);
    let diffA = false, diffB = false;
    if (typeof sA === "number" && typeof sB === "number" && sA !== sB) {
      if (row.dir === "min") { diffA = sA < sB; diffB = sB < sA; }
      else { diffA = sA > sB; diffB = sB > sA; }
    }
    const tagHtml = row.tag ? `<span class="diff-tag">${esc(row.tag)}</span>` : "";
    return `<tr>
      <td class="row-label">${esc(row.lbl)}</td>
      <td class="${diffA ? "diff-cell" : ""}">${esc(row.val(A))}${diffA ? tagHtml : ""}</td>
      <td class="${diffB ? "diff-cell" : ""}">${esc(row.val(B))}${diffB ? tagHtml : ""}</td>
    </tr>`;
  }).join("");

  els.compareTableWrap.innerHTML = `<table class="compare-table"><thead><tr><th>項目</th><th>盤 A：${esc(A.address.name_tc)}</th><th>盤 B：${esc(B.address.name_tc)}</th></tr></thead><tbody>${body}</tbody></table>`;
}

function renderReport(report) {
  state.currentReport = report;
  els.emptyState.classList.add("hidden");
  els.reportView.classList.remove("hidden");

  els.repTitle.textContent = report.address.name_tc;
  els.repDistrict.textContent = report.address.sub_tc || "香港";
  const sf = report.layers.find((l) => l.id === "safety_flood");
  els.repMpd.textContent = `地勢 ${sf && sf.elev_mpd != null ? sf.elev_mpd + " mPD" : "未有提供"}`;
  els.repCoords.textContent = `${report.address.lat.toFixed(5)}, ${report.address.lng.toFixed(5)}`;
  els.repGenTime.textContent = report.generated_at;

  // Red Flags (Feature H)
  const rfs = report.red_flags || [];
  els.redFlagsCard.classList.toggle("clean", rfs.length === 0);
  if (rfs.length === 0) {
    els.redFlagsList.innerHTML = `<p class="rf-clean-msg">✅ ${esc(report.no_red_flags_tc)}</p>`;
  } else {
    els.redFlagsList.innerHTML = rfs.map((rf) =>
      `<div class="rf-item tone-${esc(rf.tone)}"><strong>${esc(rf.title)}</strong><span>${esc(rf.text)}</span></div>`
    ).join("");
  }

  // Persona Fit (Feature I)
  const fit = report.persona_fit || {};
  els.suitableForList.innerHTML = (fit.suitable_for || []).map((t) => `<li>${esc(t)}</li>`).join("");
  els.thinkTwiceList.innerHTML = (fit.think_twice_for || []).map((t) => `<li>${esc(t)}</li>`).join("");

  // Annual Commute & Elevation (Features A + J)
  const trafficLayer = report.layers.find((l) => l.id === "traffic");
  renderAnnualCommute(trafficLayer);
  renderElevationChart(trafficLayer);

  // 8 Layers (1-5 daily, 6-8 pro)
  const dHtml = [], pHtml = [];
  report.layers.forEach((l, i) => {
    const h = buildLayerCardHtml(l, i + 1);
    if (l.group === "pro") pHtml.push(h); else dHtml.push(h);
  });
  els.dailyLayersGrid.innerHTML = dHtml.join("");
  els.proLayersGrid.innerHTML = pHtml.join("");

  // Ten Years Prompt (Feature L)
  const ty = report.ten_years_prompt || {};
  els.tenYearsTitle.textContent = ty.title_tc || "十年後嘅你，仲覺得呢度啱住嗎？";
  els.tenYearsText.textContent = ty.text_tc || "";

  renderChecklist(report.checklist || []);
  els.disclaimerTc.textContent = report.disclaimer_tc;
  els.disclaimerEn.textContent = report.disclaimer_en;
  els.sourcesList.innerHTML = (report.sources || []).map((s) => `<li>${esc(s)}</li>`).join("");

  initOrUpdateMap(report);
  updateCompareUI();
}

function syncUrlFromReport(report) {
  if (!report?.address) return;
  const p = new URLSearchParams();
  p.set("lat", String(report.address.lat));
  p.set("lng", String(report.address.lng));
  p.set("name", report.address.name_tc || "");
  if (report.address.sub_tc) p.set("sub", report.address.sub_tc);
  const newUrl = `${window.location.pathname}?${p.toString()}`;
  try { window.history.replaceState(null, "", newUrl); } catch {}
}

function buildCompareShareUrl() {
  const A = state.slotA, B = state.slotB;
  if (!A || !B) return window.location.href;
  const p = new URLSearchParams();
  p.set("compare", "1");
  p.set("a_lat", String(A.address.lat)); p.set("a_lng", String(A.address.lng)); p.set("a_name", A.address.name_tc || "");
  if (A.address.sub_tc) p.set("a_sub", A.address.sub_tc);
  p.set("b_lat", String(B.address.lat)); p.set("b_lng", String(B.address.lng)); p.set("b_name", B.address.name_tc || "");
  if (B.address.sub_tc) p.set("b_sub", B.address.sub_tc);
  return `${window.location.origin}${window.location.pathname}?${p.toString()}`;
}

async function copyTextWithFeedback(text, btn, okLabel) {
  const old = btn.textContent;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else window.prompt("複製以下連結：", text);
    btn.textContent = okLabel;
  } catch {
    window.prompt("複製以下連結：", text);
    btn.textContent = okLabel;
  }
  setTimeout(() => { btn.textContent = old; }, 2000);
}

async function fetchReportData(lat, lng, name, sub) {
  const useClient = await detectClientMode();
  if (useClient) return clientBuildReport(lat, lng, name, sub);
  const res = await fetch(`/api/report?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}&name=${encodeURIComponent(name)}&sub=${encodeURIComponent(sub)}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "無法生成報告");
  return data;
}

async function loadReport(lat, lng, name, sub, { scroll = true, updateUrl = true } = {}) {
  clearError();
  els.loadingBanner.classList.remove("hidden");
  try {
    const data = await fetchReportData(lat, lng, name, sub);
    renderReport(data);
    if (updateUrl) syncUrlFromReport(data);
    if (scroll) els.reportView.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    showError(`分析失敗：${err.message}`);
  } finally {
    els.loadingBanner.classList.add("hidden");
  }
}

async function initFromUrl() {
  const p = new URLSearchParams(window.location.search);
  const inHk = (la, lo) => Number.isFinite(la) && Number.isFinite(lo) && la >= 22.14 && la <= 22.58 && lo >= 113.81 && lo <= 114.45;
  if (p.get("compare") === "1") {
    const aLat = Number(p.get("a_lat")), aLng = Number(p.get("a_lng"));
    const bLat = Number(p.get("b_lat")), bLng = Number(p.get("b_lng"));
    if (inHk(aLat, aLng) && inHk(bLat, bLng)) {
      els.loadingBanner.classList.remove("hidden");
      try {
        const [rA, rB] = await Promise.all([
          fetchReportData(aLat, aLng, p.get("a_name") || `${aLat.toFixed(4)}, ${aLng.toFixed(4)}`, p.get("a_sub") || ""),
          fetchReportData(bLat, bLng, p.get("b_name") || `${bLat.toFixed(4)}, ${bLng.toFixed(4)}`, p.get("b_sub") || ""),
        ]);
        state.slotA = rA; state.slotB = rB;
        renderReport(rA);
        renderCompareTable();
        els.compareDrawer.classList.remove("hidden");
      } catch (err) {
        showError(`對比連結載入失敗：${err.message}`);
      } finally {
        els.loadingBanner.classList.add("hidden");
      }
      return;
    }
  }
  const lat = Number(p.get("lat")), lng = Number(p.get("lng"));
  if (p.has("lat") && p.has("lng") && inHk(lat, lng)) {
    const name = p.get("name") || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    const sub = p.get("sub") || "";
    els.searchInput.value = name;
    els.searchClearBtn.classList.remove("hidden");
    await loadReport(lat, lng, name, sub, { scroll: false, updateUrl: false });
  }
}

// Map toggles
document.querySelectorAll(".flood-opt").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.floodRp = btn.dataset.rp;
    document.querySelectorAll(".flood-opt").forEach((b) => b.classList.toggle("active", b === btn));
    updateFloodOverlay();
  });
});
document.querySelectorAll(".fac-chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    const k = btn.dataset.layer;
    state.visibleFac[k] = !state.visibleFac[k];
    btn.classList.toggle("active", state.visibleFac[k]);
    if (state.map && state.facGroups[k]) {
      if (state.visibleFac[k]) state.facGroups[k].addTo(state.map);
      else state.map.removeLayer(state.facGroups[k]);
    }
  });
});
els.recenterMapBtn.addEventListener("click", () => {
  if (state.map && state.currentReport?.map_context?.center) {
    state.map.setView(state.currentReport.map_context.center, 15, { animate: true });
  }
});
els.expandMapBtn.addEventListener("click", () => {
  const isFull = els.heroMapCard.classList.toggle("map-fullscreen");
  els.expandMapBtn.textContent = isFull ? "縮小返回報告" : "放大全螢幕地圖";
  setTimeout(() => { if (state.map) state.map.invalidateSize(); }, 120);
});

// Share Links (Feature: Deep-link URL)
els.shareLinkBtn.addEventListener("click", () => {
  if (state.currentReport) syncUrlFromReport(state.currentReport);
  copyTextWithFeedback(window.location.href, els.shareLinkBtn, "✅ 已複製連結");
});
els.shareCompareBtn.addEventListener("click", () => {
  copyTextWithFeedback(buildCompareShareUrl(), els.shareCompareBtn, "✅ 已複製對比連結");
});

// Compare Slots A / B
els.setSlotABtn.addEventListener("click", () => { if (state.currentReport) { state.slotA = state.currentReport; updateCompareUI(); } });
els.setSlotBBtn.addEventListener("click", () => { if (state.currentReport) { state.slotB = state.currentReport; updateCompareUI(); } });
els.openCompareNowBtn.addEventListener("click", () => { renderCompareTable(); els.compareDrawer.classList.remove("hidden"); });
els.headerCompareBtn.addEventListener("click", () => { renderCompareTable(); els.compareDrawer.classList.remove("hidden"); });
els.closeCompareBtn.addEventListener("click", () => els.compareDrawer.classList.add("hidden"));
els.clearCompareBtn.addEventListener("click", () => { state.slotA = null; state.slotB = null; updateCompareUI(); els.compareDrawer.classList.add("hidden"); });
els.compareDrawer.addEventListener("click", (e) => { if (e.target === els.compareDrawer) els.compareDrawer.classList.add("hidden"); });

// PDF Download
els.downloadPdfBtn.addEventListener("click", async () => {
  if (!state.currentReport) return;
  const old = els.downloadPdfBtn.textContent;
  els.downloadPdfBtn.disabled = true; els.downloadPdfBtn.textContent = "正在製作 PDF…";
  try { await downloadHomeReportPdf(state.currentReport); }
  catch (err) { showError(`PDF 生成失敗：${err.message}`); }
  finally { els.downloadPdfBtn.disabled = false; els.downloadPdfBtn.textContent = old; }
});

initSearchEvents();
initFromUrl();
