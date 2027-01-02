import { downloadHomeReportPdf } from "./pdf_report.js";
import { clientBuildReport, clientEnrichOsm, clientSearchAddresses } from "./client_engine.js";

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

const LENS_META = {
  all: { note: "", focus: [] },
  stroller: { note: "已高亮：交通（無障礙／樓梯）、公共公園、斜坡、急症室。", focus: ["traffic", "amenities", "safety_slope", "medical"] },
  family: { note: "已高亮：校網、公共配套、環境舒適、規劃工程。", focus: ["school_family", "amenities", "environment", "future"] },
  commuter: { note: "已高亮：交通（雙人通勤年成本）、生活配套、規劃工程。", focus: ["traffic", "amenities", "future"] },
  driver: { note: "已高亮：交通（停車場／EV）、斜坡坡費、規劃道路工程。", focus: ["traffic", "safety_slope", "future"] },
  active: { note: "已高亮：公共公園／運動配套、環境舒適。", focus: ["amenities", "environment"] },
};

const state = {
  currentReport: null,
  slotA: null,
  slotB: null,
  hub1: "CEN",
  hub2: "",
  activeLens: "all",
  visibleFac: {
    ozp: true,
    works: true,
    walk_route: true,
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
  mapResizeObs: null,
  lastMapWidth: 0,
  searchTimer: null,
  searchAbort: null,
  lastSearchResults: [],
  loadSeq: 0,
  toastTimer: null,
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

  lensNote: document.getElementById("lensNote"),
  redFlagsCard: document.getElementById("redFlagsCard"),
  redFlagsList: document.getElementById("redFlagsList"),
  suitableForList: document.getElementById("suitableForList"),
  thinkTwiceList: document.getElementById("thinkTwiceList"),

  heroMapCard: document.getElementById("heroMapCard"),
  recenterMapBtn: document.getElementById("recenterMapBtn"),
  expandMapBtn: document.getElementById("expandMapBtn"),
  mapBasisBar: document.getElementById("mapBasisBar"),

  hub1Select: document.getElementById("hub1Select"),
  hub2Select: document.getElementById("hub2Select"),
  hubTabs: document.getElementById("hubTabs"),
  annualHero: document.getElementById("annualHero"),
  terrainSub: document.getElementById("terrainSub"),
  elevationChartWrap: document.getElementById("elevationChartWrap"),
  elevBenchNote: document.getElementById("elevBenchNote"),
  walkBadgesRow: document.getElementById("walkBadgesRow"),
  walkRouteNote: document.getElementById("walkRouteNote"),
  painVerdictBar: document.getElementById("painVerdictBar"),

  dailyLayersGrid: document.getElementById("dailyLayersGrid"),
  proLayersGrid: document.getElementById("proLayersGrid"),
  tenYearsTitle: document.getElementById("tenYearsTitle"),
  tenYearsText: document.getElementById("tenYearsText"),

  copyAaBtn: document.getElementById("copyAaBtn"),
  viewingScheduleBar: document.getElementById("viewingScheduleBar"),
  checklistItems: document.getElementById("checklistItems"),
  checklistProgress: document.getElementById("checklistProgress"),
  officialLinksRow: document.getElementById("officialLinksRow"),
  disclaimerTc: document.getElementById("disclaimerTc"),
  disclaimerEn: document.getElementById("disclaimerEn"),
  sourcesList: document.getElementById("sourcesList"),

  compareDrawer: document.getElementById("compareDrawer"),
  compareTableWrap: document.getElementById("compareTableWrap"),
  shareCompareBtn: document.getElementById("shareCompareBtn"),
  clearCompareBtn: document.getElementById("clearCompareBtn"),
  closeCompareBtn: document.getElementById("closeCompareBtn"),
  appToast: document.getElementById("appToast"),
};

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function safeUrl(u) {
  const s = String(u || "").trim();
  return /^https?:\/\//i.test(s) ? s : "";
}

function showToast(msg) {
  if (!els.appToast) return;
  clearTimeout(state.toastTimer);
  els.appToast.textContent = msg;
  els.appToast.classList.remove("hidden");
  state.toastTimer = setTimeout(() => els.appToast.classList.add("hidden"), 2200);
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
  if (cat === "green") return { color: "#15803d", fillColor: "#22c55e", fillOpacity: 0.22, weight: 1.5 };
  if (cat === "cda" || cat === "gic") return { color: "#c2410c", fillColor: "#f97316", fillOpacity: 0.24, weight: 2 };
  if (cat === "commercial_ou") return { color: "#475569", fillColor: "#94a3b8", fillOpacity: 0.16, weight: 1.5, dashArray: "4 3" };
  return { color: "#64748b", fillColor: "#cbd5e1", fillOpacity: 0.12, weight: 1 };
}

function accessTagHtml(it) {
  const lbl = it?.access_label_tc;
  if (!lbl) return "";
  let cls = "access-unverified";
  if (it.is_specialty) cls = "access-specialty";
  else if (it.access_cat === "public") cls = "access-public";
  else if (it.access_cat === "commercial") cls = "access-commercial";
  return `<span class="access-tag ${cls}">${esc(lbl)}</span>`;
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

function recenterMap(zoom = 16, animate = false) {
  if (!state.map || !state.currentReport?.map_context?.center) return;
  const center = state.currentReport.map_context.center;
  state.map.invalidateSize({ animate: false });
  state.map.setView(center, zoom, { animate });
}

function renderOsmMapPins(facs) {
  if (!state.map || !state.facGroups.kindergartens) return;
  state.facGroups.kindergartens.clearLayers();
  state.facGroups.clinics_hospitals.clearLayers();
  (facs.kindergartens || []).forEach((it) => {
    L.marker([it.lat, it.lng], { icon: makeEmojiIcon("🏫", "fac-pin-kg") })
      .bindPopup(`<strong>${esc(it.name)}</strong>${accessTagHtml(it)}<br/>幼稚園／托兒 · ${it.dist_m}m（約 ${it.walk_min} 分）`)
      .addTo(state.facGroups.kindergartens);
  });
  document.getElementById("cnt-kindergartens").textContent = String((facs.kindergartens || []).length);

  (facs.clinics_hospitals || []).forEach((it) => {
    L.marker([it.lat, it.lng], { icon: makeEmojiIcon("🏥", "fac-pin-med") })
      .bindPopup(`<strong>${esc(it.name)}</strong>${accessTagHtml(it)}<br/>診所／醫院 · ${it.dist_m}m（約 ${it.walk_min} 分）`)
      .addTo(state.facGroups.clinics_hospitals);
  });
  document.getElementById("cnt-clinics_hospitals").textContent = String((facs.clinics_hospitals || []).length);
}

function initOrUpdateMap(report) {
  const ctx = report.map_context;
  const [lat, lng] = ctx.center;
  const facs = ctx.facilities || {};

  if (!state.map) {
    state.map = L.map("reportMap", {
      zoomControl: true, scrollWheelZoom: true,
      minZoom: 11, maxZoom: 18,
      maxBounds: [[22.12, 113.80], [22.58, 114.48]],
      maxBoundsViscosity: 0.7,
    }).setView([lat, lng], 16);
    const landsdBase = L.tileLayer("https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/basemap/WGS84/{z}/{x}/{y}.png", {
      maxZoom: 18, attribution: "© 香港特別行政區政府地政總署",
    });
    let fb = false;
    landsdBase.on("tileerror", () => {
      if (fb) return; fb = true;
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }).addTo(state.map);
    });
    landsdBase.addTo(state.map);
    L.tileLayer("https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/label/hk/tc/WGS84/{z}/{x}/{y}.png", { maxZoom: 18, opacity: 0.92 }).addTo(state.map);
    state.mapOverlays = L.layerGroup().addTo(state.map);
    Object.keys(state.visibleFac).forEach((k) => {
      state.facGroups[k] = L.layerGroup();
      if (state.visibleFac[k]) state.facGroups[k].addTo(state.map);
    });
    if (typeof ResizeObserver !== "undefined") {
      state.mapResizeObs = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect?.width || 0;
        if (w > 0 && state.lastMapWidth === 0) recenterMap(16, false);
        else if (w > 0 && state.map) state.map.invalidateSize({ animate: false });
        state.lastMapWidth = w;
      });
      state.mapResizeObs.observe(document.getElementById("reportMap"));
    }
  } else {
    state.mapOverlays.clearLayers();
    Object.values(state.facGroups).forEach((g) => g.clearLayers());
  }

  els.mapBasisBar.textContent = ctx.map_basis_tc || "地圖基準：地政總署底圖 · 城規會 OZP · 康文署／食環署官方公共設施 · 3D 行人網絡";

  // OZP polygons
  const ozpPolys = ctx.ozp_polygons || [];
  ozpPolys.forEach((p) => {
    if (!p.coords || p.coords.length < 3) return;
    const label = p.display_tc || `${p.desc_tc || "法定用途"}（${p.zone}）`;
    const note = p.note_tc || "法定用途";
    L.polygon(p.coords, ozpStyle(p.cat))
      .bindPopup(`<strong>OZP：${esc(label)}</strong><br/>${esc(note)}<br/>距離約 ${p.dist_m}m`)
      .addTo(state.facGroups.ozp);
  });
  document.getElementById("cnt-ozp").textContent = String(ozpPolys.length);

  // Planned works + live TPB planning applications
  const works = ctx.planned_works || [];
  const tpbApps = ctx.tpb_apps || [];
  let worksCnt = 0;
  works.forEach((w) => {
    if (w.lat == null || w.lng == null) return;
    worksCnt++;
    const u = safeUrl(w.url);
    L.marker([w.lat, w.lng], { icon: makeEmojiIcon("🏗️", "fac-pin-works") })
      .bindPopup(`<strong>${esc(w.name_tc)}</strong><br/>${esc(w.dept)} · ${esc(w.status_tc)}<br/>距離約 ${w.dist_m}m${u ? `<br/><a href="${esc(u)}" target="_blank" rel="noopener">查看官方工程專頁 ↗</a>` : ""}`)
      .addTo(state.facGroups.works);
  });
  tpbApps.forEach((t) => {
    if (t.lat == null || t.lng == null) return;
    worksCnt++;
    L.marker([t.lat, t.lng], { icon: makeEmojiIcon("📋", "fac-pin-tpb") })
      .bindPopup(`<strong>城規申請：${esc(t.case_no)}</strong><br/>${esc(t.type_tc)} · ${esc(t.decision)}<br/>${esc(t.use_tc)}<br/><a href="https://www.ozp.tpb.gov.hk/" target="_blank" rel="noopener">查看城規會法定圖則 ↗</a>`)
      .addTo(state.facGroups.works);
  });
  document.getElementById("cnt-works").textContent = String(worksCnt);

  // Target pin & 300m ring (always visible on top)
  L.circle([lat, lng], { radius: 300, color: "#0f4c81", weight: 1.5, dashArray: "6 6", fillColor: "#38bdf8", fillOpacity: 0.04 }).addTo(state.mapOverlays);
  L.marker([lat, lng], { icon: makeEmojiIcon("📍", "fac-pin-target"), zIndexOffset: 1000 })
    .bindPopup(`<strong>${esc(report.address.name_tc)}</strong><br/>目標地址`).addTo(state.mapOverlays);

  // MTR station & independent 3D walk route group
  const mtr = ctx.nearest_mtr;
  if (mtr && ctx.ped_route_source !== "non_mtr_area") {
    if (ctx.ped_route_coords && ctx.ped_route_coords.length >= 2) {
      L.polyline(ctx.ped_route_coords, { color: "#0284c7", weight: 4.5, opacity: 0.92, lineJoin: "round", lineCap: "round" })
        .bindPopup(`<strong>地政總署 3D 步行建議路線</strong><br/>往港鐵${esc(mtr.name_tc)}站：${mtr.walk_m}m（約 ${mtr.walk_min} 分鐘）`)
        .addTo(state.facGroups.walk_route);
    } else {
      L.polyline([[lat, lng], [mtr.lat, mtr.lng]], { color: "#0f4c81", weight: 3, dashArray: "6 6", opacity: 0.85 })
        .addTo(state.facGroups.walk_route);
    }
    L.marker([mtr.lat, mtr.lng], { icon: makeEmojiIcon("🚇", "fac-pin-mtr") })
      .bindPopup(`<strong>港鐵${esc(mtr.name_tc)}站</strong><br/>${ctx.ped_route_source === "csdi_3dpn" ? "3D 步行路線" : "估算步行"} ${mtr.walk_m}m（約 ${mtr.walk_min} 分鐘）`)
      .addTo(state.facGroups.mtr);
    document.getElementById("cnt-mtr").textContent = "1";
  } else {
    document.getElementById("cnt-mtr").textContent = "0";
  }

  const addPins = (key, arr, fn) => {
    (arr || []).forEach((it) => fn(it).addTo(state.facGroups[key]));
    document.getElementById(`cnt-${key}`).textContent = String((arr || []).length);
  };
  addPins("carparks", facs.carparks, (cp) =>
    L.marker([cp.lat, cp.lng], { icon: makeEmojiIcon(cp.has_ev ? "⚡" : "🅿️", cp.has_ev ? "fac-pin-ev" : "fac-pin-cp") })
      .bindPopup(`<strong>${esc(cp.name)}</strong><span class="access-tag access-commercial">公眾停車場</span><br/>${cp.has_ev ? "⚡ 設電動車充電" : "無充電標記"} · ${cp.vacancy != null ? `空位 ${cp.vacancy}` : "無實時空位"}<br/>${cp.dist_m}m（約 ${cp.walk_min} 分）`)
  );
  addPins("lib_sports", facs.lib_sports, (it) => {
    const icon = it.type === "lib" || it.type === "library" ? "📚" : (it.type === "sp" ? "🏊" : "🏸");
    const lbl = it.type === "lib" || it.type === "library" ? "圖書館" : (it.type === "sp" ? "公眾泳池" : "體育館");
    const u = safeUrl(it.url);
    return L.marker([it.lat, it.lng], { icon: makeEmojiIcon(icon, "fac-pin-lib") })
      .bindPopup(`<strong>${esc(it.name)}</strong>${accessTagHtml(it)}<br/>${lbl} · ${it.dist_m}m（約 ${it.walk_min} 分）${u ? `<br/><a href="${esc(u)}" target="_blank" rel="noopener">康文署專頁 ↗</a>` : ""}`);
  });
  addPins("parks", facs.parks, (it) => {
    const icon = it.type === "pet" ? "🐕" : (it.type === "beach" ? "🏖️" : "🌳");
    const lbl = it.type === "pet" ? "寵物共享公園" : (it.type === "beach" ? "泳灘" : (it.type === "rg" ? "康樂場地" : "公園／花園"));
    const u = safeUrl(it.url);
    return L.marker([it.lat, it.lng], { icon: makeEmojiIcon(icon, "fac-pin-park") })
      .bindPopup(`<strong>${esc(it.name)}</strong>${accessTagHtml(it)}<br/>${lbl} · ${it.dist_m}m（約 ${it.walk_min} 分）${u ? `<br/><a href="${esc(u)}" target="_blank" rel="noopener">康文署專頁 ↗</a>` : ""}`);
  });
  addPins("markets_supermarkets", facs.markets_supermarkets, (it) => {
    const isMkt = it.type === "mkt" || it.type === "market";
    return L.marker([it.lat, it.lng], { icon: makeEmojiIcon(isMkt ? "🥬" : "🛒", "fac-pin-mkt") })
      .bindPopup(`<strong>${esc(it.name)}</strong>${accessTagHtml(it)}<br/>${isMkt ? "食環署公眾街市" : "超市"} · ${it.dist_m}m（約 ${it.walk_min} 分）`);
  });
  renderOsmMapPins(facs);

  // Guaranteed recenter after #reportView becomes visible
  requestAnimationFrame(() => recenterMap(16, false));
  setTimeout(() => recenterMap(16, false), 260);
}

function getHouseholdCommute(report, h1Code = state.hub1, h2Code = state.hub2) {
  const tr = (report?.layers || []).find((l) => l.id === "traffic");
  const hubs = tr?.commute_hubs || tr?.commute_annual || [];
  const a = hubs.find((x) => x.dest_code === h1Code) || hubs[0] || null;
  const b = h2Code ? (hubs.find((x) => x.dest_code === h2Code) || null) : null;
  if (!a) return null;
  const totHrs = a.annual_hours + (b ? b.annual_hours : 0);
  const totDays = +(totHrs / 24).toFixed(1);
  const totFare = (a.annual_fare_hkd != null ? a.annual_fare_hkd : 0) + (b && b.annual_fare_hkd != null ? b.annual_fare_hkd : 0);
  return { a, b, totHrs, totDays, totFare: totFare > 0 ? totFare : null };
}

function renderAnnualCommute(trafficLayer) {
  const hubs = trafficLayer.commute_hubs || trafficLayer.commute_annual || [];
  if (!hubs.length) {
    els.hub1Select.innerHTML = ""; els.hub2Select.innerHTML = ""; els.hubTabs.innerHTML = "";
    els.annualHero.innerHTML = `<div class="annual-sub">暫無通勤年成本資料。</div>`;
    return;
  }
  if (!hubs.some((x) => x.dest_code === state.hub1)) state.hub1 = hubs[0].dest_code;

  els.hub1Select.innerHTML = hubs.map((x) => `<option value="${x.dest_code}" ${x.dest_code === state.hub1 ? "selected" : ""}>返${esc(x.dest)}（${x.one_way_min}分）</option>`).join("");
  els.hub2Select.innerHTML = `<option value="" ${!state.hub2 ? "selected" : ""}>無（單人）</option>` +
    hubs.map((x) => `<option value="${x.dest_code}" ${x.dest_code === state.hub2 ? "selected" : ""}>返${esc(x.dest)}（${x.one_way_min}分）</option>`).join("");

  const quick = hubs.filter((x) => ["CEN", "ADM", "KWT", "TST", "UNI", "AIR"].includes(x.dest_code));
  els.hubTabs.innerHTML = quick.map((x) =>
    `<button type="button" class="hub-tab ${x.dest_code === state.hub1 ? "active" : ""}" data-code="${x.dest_code}">返${esc(x.dest)}</button>`
  ).join("");
  els.hubTabs.querySelectorAll(".hub-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.hub1 = btn.dataset.code;
      renderAnnualCommute(trafficLayer);
      if (state.currentReport) syncUrlFromReport(state.currentReport);
    });
  });

  const hh = getHouseholdCommute(state.currentReport, state.hub1, state.hub2);
  if (!hh) return;
  const railNote = hh.a.rail_only ? "（僅計抵港鐵站後車程）" : "";
  const fareTxt = hh.totFare != null ? `${hh.b ? "兩人合計" : "八達通"}年費估算 ≈ HK$${hh.totFare.toLocaleString()}` : "車費暫未有提供";
  const splitHtml = hh.b
    ? `<div class="annual-split"><span>👤 ${esc(hh.a.dest)}：${hh.a.annual_hours}h（${hh.a.annual_days}日 · ${hh.a.one_way_min}分）</span><span>👥 ${esc(hh.b.dest)}：${hh.b.annual_hours}h（${hh.b.annual_days}日 · ${hh.b.one_way_min}分）</span></div>`
    : `<div class="annual-sub">返${esc(hh.a.dest)}每日來回 <strong>${hh.a.daily_roundtrip_min} 分鐘</strong>（單程 ${hh.a.one_way_min} 分 · 轉 ${hh.a.transfers} 次）${railNote}</div>`;
  els.annualHero.innerHTML = `
    <div class="annual-big">${hh.b ? "夾埋 " : ""}一年約 ${hh.totHrs} 小時 ≈ ${hh.totDays} 日</div>
    ${splitHtml}
    <div class="annual-fare">${fareTxt}</div>`;
}

function renderElevationChart(trafficLayer, groundMpd) {
  const prof = trafficLayer.elevation_profile || {};
  const pts = prof.profile || [];
  const mtr = (trafficLayer.nearest_mtr || [])[0];
  const is3dpn = prof.source === "csdi_3dpn";
  const isNonMtr = prof.source === "non_mtr_area";

  if (isNonMtr) {
    els.terrainSub.textContent = `最近港鐵${mtr ? mtr.name_tc + "站（直線 " + (mtr.straight_m / 1000).toFixed(1) + "km）" : ""} · 非港鐵步行區`;
    els.elevationChartWrap.innerHTML = `<div class="muted" style="padding: 18px 8px; text-align:center;">🚌 屬巴士／小巴／渡輪接駁社區，不計跨區步行爬升。</div>`;
    els.elevBenchNote.classList.add("hidden");
    els.walkBadgesRow.innerHTML = "";
    els.walkRouteNote.textContent = "";
    els.painVerdictBar.className = "pain-verdict-bar mid";
    els.painVerdictBar.textContent = prof.terrain_label_tc || "非港鐵步行範圍";
    return;
  }

  els.terrainSub.textContent = mtr
    ? `往港鐵${mtr.name_tc}站（${mtr.walk_m}m / ${mtr.walk_min} 分）· ${is3dpn ? "3D 行人網絡（藍虛線＝扶手梯／升降機）" : "LiDAR 裸地估算"}`
    : "";

  if (pts.length < 2) {
    els.elevationChartWrap.innerHTML = `<div class="muted">高度數據未有提供。</div>`;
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
        <text x="${padL}" y="${H - 6}" font-size="10" fill="#e11d48" font-weight="600">${is3dpn ? "起點行人層" : "起點"} (${prof.origin_mpd}m)</text>
        <text x="${W - padR}" y="${H - 6}" text-anchor="end" font-size="10" fill="#0f4c81" font-weight="600">${mtr ? esc(mtr.name_tc) + "站" : "港鐵"} (${prof.dest_mpd}m)</text>
      </svg>`;
  }

  // Clarify two elevation benchmarks when platform/podium differs from bare-earth LiDAR
  if (is3dpn && groundMpd != null && prof.origin_mpd != null && Math.abs(prof.origin_mpd - groundMpd) >= 2.5) {
    els.elevBenchNote.textContent = `註：行人起點 ${prof.origin_mpd}m 含平台／天橋高度，與 LiDAR 地面高程（${groundMpd} mPD）基準不同。`;
    els.elevBenchNote.classList.remove("hidden");
  } else {
    els.elevBenchNote.classList.add("hidden");
  }

  if (is3dpn) {
    const badges = [];
    const cov = prof.covered_pct ?? 0;
    badges.push(`<span class="walk-pill ${cov >= 60 ? "ok" : "info"}">☂️ 有蓋 ${cov}%</span>`);
    const st = prof.stairs_count ?? 0;
    badges.push(`<span class="walk-pill ${st >= 3 ? "warn" : (st >= 1 ? "info" : "ok")}">樓梯 ${st} 段</span>`);
    const es = prof.escalator_count ?? 0, li = prof.lift_count ?? 0;
    if (es > 0 || li > 0) badges.push(`<span class="walk-pill ok">扶手梯 ${es} · 升降機 ${li}</span>`);
    const bf = prof.barrier_free || {};
    if (bf.available === true) badges.push(`<span class="walk-pill ${bf.detour_m <= 150 ? "ok" : "warn"}">♿ 無障礙 ${bf.walk_m}m</span>`);
    else if (bf.available === false) badges.push(`<span class="walk-pill warn">♿ 未見全段無障礙</span>`);
    els.walkBadgesRow.innerHTML = badges.join("");
    els.walkRouteNote.textContent = (prof.route_highlights && prof.route_highlights.length) ? `經：${prof.route_highlights.join(" → ")}` : "";
  } else {
    els.walkBadgesRow.innerHTML = `<span class="walk-pill info">ℹ️ 3D 網未覆蓋，回退 LiDAR 估算</span>`;
    els.walkRouteNote.textContent = "";
  }

  // Consistent verdict formatting across good / mid / poor (no misleading 35% spikes!)
  const climb = prof.max_climb_m;
  const gText = (prof.grade_reliable && prof.max_grade_pct != null && prof.max_grade_pct >= 5)
    ? ` · 平滑坡度約 ${prof.max_grade_pct}%`
    : (prof.grade_reliable === false ? " · 坡度待實地確認" : "");
  els.painVerdictBar.className = `pain-verdict-bar ${prof.terrain_level || ""}`;
  if (is3dpn) {
    const st = prof.stairs_count ?? 0;
    const prefix = prof.terrain_level === "good" ? "平路易行" : (prof.terrain_level === "mid" ? "緩斜／少許梯級" : "長命斜／多梯級");
    els.painVerdictBar.textContent = `${prefix}：室外爬升 ${climb.toFixed(0)}m · 樓梯 ${st} 段${gText}`;
  } else {
    const prefix = prof.terrain_level === "good" ? "平路易行" : (prof.terrain_level === "mid" ? "緩斜／起伏" : "明顯爬升");
    els.painVerdictBar.textContent = climb == null ? "坡度數據未有提供" : `${prefix}：估算爬升 ${climb.toFixed(0)}m${gText}`;
  }
}

function renderWorkItemHtml(p) {
  const u = safeUrl(p.url);
  return `<div class="work-item">
    <div class="work-item-head"><strong>🏗️ ${esc(p.name_tc)}</strong><span class="work-dept">${esc(p.dept || p.category_tc)}</span></div>
    <div class="work-item-meta">${p.code ? `${esc(p.code)} · ` : ""}約 ${p.dist_m}m · ${esc(p.status_tc)}</div>
    ${u ? `<a class="work-link" href="${esc(u)}" target="_blank" rel="noopener">官方專頁 ↗</a>` : ""}
  </div>`;
}

function buildLayerCardHtml(layer, num) {
  const isPro = layer.group === "pro";
  const lens = LENS_META[state.activeLens] || LENS_META.all;
  const lensCls = lens.focus.length ? (lens.focus.includes(layer.id) ? "lens-focus" : "lens-dim") : "";
  const metricsHtml = (layer.metrics || []).map((m) => `<div class="metric-box"><span>${esc(m.label)}</span><strong>${esc(m.value)}</strong></div>`).join("");
  let extra = "";
  if (layer.extra_note) extra += `<div class="est-note">${esc(layer.extra_note)}</div>`;

  // Layer 2: Official LCSD recreational summary strip
  if (layer.id === "amenities" && layer.recreation_livability) {
    const rec = layer.recreation_livability;
    extra += `<div class="rec-strip"><span>🏃 500m 公共康樂：${rec.rec_500m} 處</span><span>1km：${rec.rec_1000m} 處</span>${rec.ozp_green_ratio_pct != null ? `<span>綠化／休憩：約 ${rec.ozp_green_ratio_pct}%</span>` : ""}</div>`;
  }

  // Layer 6: CEDD exact SLOPE_NO chips (no flood!)
  if (layer.id === "safety_slope") {
    const sItems = layer.slopes50?.items || [];
    if (sItems.length) {
      extra += `<div class="slope-list">${sItems.map((s) => `<span class="slope-chip ${s.is_private ? "priv" : ""}">${esc(s.slope_no)} · ${s.dist_m ?? "--"}m · ${s.is_private ? "疑私人坡費" : "政府負責"}</span>`).join("")}</div>`;
    }
  }

  if (layer.id === "medical" && layer.hospitals && layer.hospitals.length > 1) {
    const h2 = layer.hospitals[1];
    extra += `<div class="est-note">次近急症：${esc(h2.name_tc)}（估算 ${h2.drive_min} 分）</div>`;
  }

  // Layer 8: TPB planning apps + Official planned works (top 2 shown, rest folded!)
  if (layer.id === "future") {
    const tpb = layer.tpb_apps || [];
    const works = layer.projects || [];
    if (tpb.length) {
      extra += `<div class="works-list">${tpb.slice(0, 2).map((t) => `
        <div class="work-item tpb">
          <div class="work-item-head"><strong>📋 ${esc(t.case_no)}（${esc(t.type_tc)}）</strong><span class="work-dept">${esc(t.decision)}</span></div>
          <div class="work-item-meta">${t.dist_m != null ? `約 ${t.dist_m}m · ` : ""}${esc(t.ozp_plan_no)}</div>
          <div class="work-item-note">${esc(t.use_tc)}</div>
          <a class="work-link" href="https://www.ozp.tpb.gov.hk/" target="_blank" rel="noopener">城規會查詢 ↗</a>
        </div>`).join("")}</div>`;
    }
    if (works.length) {
      const top = works.slice(0, 2);
      const rest = works.slice(2);
      extra += `<div class="works-list">${top.map(renderWorkItemHtml).join("")}</div>`;
      if (rest.length) {
        extra += `<details class="more-works"><summary>展開其餘 ${rest.length} 項官方工程</summary><div class="works-list">${rest.map(renderWorkItemHtml).join("")}</div></details>`;
      }
    }
  }

  // Collapsible Basis to keep cards clean & scannable
  if (layer.basis_tc || layer.is_estimate) {
    const bTxt = [layer.basis_tc, layer.is_estimate ? "* 標示「*」或估算項目按公開數據推算，並非實測。" : ""].filter(Boolean).join(" ");
    extra += `<details class="basis-details"><summary>ⓘ 數據基準</summary><p>${esc(bTxt)}</p></details>`;
  }

  return `<article class="layer-card ${isPro ? "pro-card" : ""} ${lensCls}" data-layer-id="${esc(layer.id)}">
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

function renderLayersOnly(report) {
  const dHtml = [], pHtml = [];
  report.layers.forEach((l, i) => {
    const h = buildLayerCardHtml(l, i + 1);
    if (l.group === "pro") pHtml.push(h); else dHtml.push(h);
  });
  els.dailyLayersGrid.innerHTML = dHtml.join("");
  els.proLayersGrid.innerHTML = pHtml.join("");
}

function applyLensUI() {
  document.querySelectorAll(".lens-pill").forEach((b) => b.classList.toggle("active", b.dataset.lens === state.activeLens));
  const meta = LENS_META[state.activeLens] || LENS_META.all;
  if (meta.note) { els.lensNote.textContent = meta.note; els.lensNote.classList.remove("hidden"); }
  else { els.lensNote.classList.add("hidden"); els.lensNote.textContent = ""; }
  if (state.currentReport) renderLayersOnly(state.currentReport);
}

function checklistStorageKey(report) {
  return `hkhr_chk_${Number(report.address.lat).toFixed(4)}_${Number(report.address.lng).toFixed(4)}`;
}

function renderChecklist(items, report) {
  const key = checklistStorageKey(report);
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(key) || "{}") || {}; } catch { saved = {}; }

  const total = items.length;
  els.checklistItems.innerHTML = items.map((it, idx) => {
    const isChk = Boolean(saved[it.tag] || saved[String(idx)]);
    return `<label class="check-row ${isChk ? "checked" : ""}"><input type="checkbox" data-tag="${esc(it.tag)}" data-idx="${idx}" ${isChk ? "checked" : ""} /><div><span class="check-tag">${esc(it.tag)}</span><span class="check-q">${esc(it.q)}</span></div></label>`;
  }).join("");

  const syncCount = () => {
    const done = els.checklistItems.querySelectorAll("input:checked").length;
    els.checklistProgress.textContent = `${done} / ${total} 已確認`;
  };
  syncCount();

  els.checklistItems.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener("change", () => {
      cb.closest(".check-row").classList.toggle("checked", cb.checked);
      saved[cb.dataset.tag] = cb.checked;
      try { localStorage.setItem(key, JSON.stringify(saved)); } catch {}
      syncCount();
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
  const hhA = getHouseholdCommute(A, state.hub1, state.hub2);
  const hhB = getHouseholdCommute(B, state.hub1, state.hub2);
  const hhLabel = state.hub2 ? `雙通勤（${hhA?.a?.dest || state.hub1}＋${hhA?.b?.dest || state.hub2}）` : `返${hhA?.a?.dest || state.hub1}年時間`;

  const rows = [
    { lbl: "紅旗數目", val: (r) => `${(r.red_flags || []).length} 個`, score: (r) => (r.red_flags || []).length, dir: "min", tag: "較少" },
    {
      lbl: hhLabel,
      val: (r) => { const h = getHouseholdCommute(r, state.hub1, state.hub2); return h ? `${h.totHrs}h/年（≈${h.totDays}日）` : "—"; },
      score: (r) => getHouseholdCommute(r, state.hub1, state.hub2)?.totHrs ?? null,
      dir: "min", tag: "較短",
    },
    {
      lbl: "10 年通勤差",
      val: (r) => {
        if (!hhA || !hhB) return "—";
        const diff = Math.round(Math.abs(hhA.totDays - hhB.totDays) * 10);
        if (diff === 0) return "相若";
        const shorter = (r === A && hhA.totDays < hhB.totDays) || (r === B && hhB.totDays < hhA.totDays);
        return shorter ? `十年慳約 ${diff} 日` : `十年多約 ${diff} 日`;
      },
      score: () => null,
    },
    {
      lbl: "八達通年費估算",
      val: (r) => { const h = getHouseholdCommute(r, state.hub1, state.hub2); return h?.totFare != null ? `HK$${h.totFare.toLocaleString()}` : "—"; },
      score: (r) => getHouseholdCommute(r, state.hub1, state.hub2)?.totFare ?? null,
      dir: "min", tag: "較平",
    },
    {
      lbl: "港鐵步程爬升",
      val: (r) => {
        const p = gl(r, "traffic").elevation_profile || {};
        if (p.source === "non_mtr_area") return "非港鐵步行區";
        if (p.source === "csdi_3dpn") return `爬升 ${p.max_climb_m.toFixed(0)}m · 梯 ${p.stairs_count} 段（有蓋 ${p.covered_pct}%）`;
        return p.max_climb_m != null ? `爬升 ${p.max_climb_m.toFixed(0)}m` : "—";
      },
      score: (r) => (gl(r, "traffic").elevation_profile || {}).max_climb_m,
      dir: "min", tag: "較平",
    },
    {
      lbl: "500m 公共康樂 (LCSD)",
      val: (r) => { const rec = gl(r, "amenities").recreation_livability || {}; return rec.rec_500m != null ? `${rec.rec_500m} 處（1km ${rec.rec_1000m}）` : "—"; },
      score: (r) => (gl(r, "amenities").recreation_livability || {}).rec_500m ?? null,
      dir: "max", tag: "較多",
    },
    {
      lbl: "800m 停車場／EV",
      val: (r) => { const cp = gl(r, "traffic").carparks || {}; return cp.available ? `${cp.count_800m} 個（${cp.ev_count_800m} EV）` : "—"; },
      score: (r) => (gl(r, "traffic").carparks || {}).count_800m,
      dir: "max", tag: "較多",
    },
    {
      lbl: "小／中學校網",
      val: (r) => { const p = gl(r, "school_family").poa || {}; return p.net_code ? `小 ${p.net_code} / 中 ${p.secondary ? p.secondary.code : "—"}` : "—"; },
      score: () => null,
    },
    {
      lbl: "地面高程 (LiDAR)",
      val: (r) => { const s = gl(r, "safety_slope"); return s.elev_mpd != null ? `${s.elev_mpd} mPD` : "—"; },
      score: () => null,
    },
    {
      lbl: "50m 註冊斜坡",
      val: (r) => { const s = gl(r, "safety_slope").slopes50 || {}; return s.available ? `${s.count_50m} 幅（私${s.private_count}）` : "—"; },
      score: (r) => (gl(r, "safety_slope").slopes50 || {}).private_count,
      dir: "min", tag: "私坡較少",
    },
    {
      lbl: "最近公立急症室",
      val: (r) => { const h = (gl(r, "medical").hospitals || [])[0]; return h ? `${h.name_tc}（${h.drive_min}分）` : "—"; },
      score: (r) => ((gl(r, "medical").hospitals || [])[0] || {}).drive_min,
      dir: "min", tag: "較近",
    },
    {
      lbl: "城規申請 / 官方工程",
      val: (r) => { const f = gl(r, "future"); return `${(f.tpb_apps || []).length} 宗申請 / ${(f.projects || []).length} 項工程`; },
      score: (r) => ((gl(r, "future").tpb_apps || []).length * 10) + (gl(r, "future").projects || []).length,
      dir: "min", tag: "較少",
    },
  ];

  const nameA = `盤 A：${A.address.name_tc}`;
  const nameB = `盤 B：${B.address.name_tc}`;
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
      <td data-slot="A" data-slot-name="${esc(nameA)}" class="${diffA ? "diff-cell" : ""}">${esc(row.val(A))}${diffA ? tagHtml : ""}</td>
      <td data-slot="B" data-slot-name="${esc(nameB)}" class="${diffB ? "diff-cell" : ""}">${esc(row.val(B))}${diffB ? tagHtml : ""}</td>
    </tr>`;
  }).join("");

  els.compareTableWrap.innerHTML = `<table class="compare-table"><thead><tr><th>項目</th><th>${esc(nameA)}</th><th>${esc(nameB)}</th></tr></thead><tbody>${body}</tbody></table>`;
}

function renderSources(sources) {
  els.sourcesList.innerHTML = (sources || []).map((s) => {
    if (s && typeof s === "object") {
      const u = safeUrl(s.url);
      return u
        ? `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(s.label)} ↗</a></li>`
        : `<li>${esc(s.label)}</li>`;
    }
    return `<li>${esc(s)}</li>`;
  }).join("");
}

function renderReport(report) {
  state.currentReport = report;
  els.emptyState.classList.add("hidden");
  els.reportView.classList.remove("hidden");

  els.repTitle.textContent = report.address.name_tc;
  els.repDistrict.textContent = report.address.sub_tc || "香港";
  const sf = report.layers.find((l) => l.id === "safety_slope");
  const groundMpd = sf ? sf.elev_mpd : null;
  els.repMpd.textContent = `地面高程 ${groundMpd != null ? groundMpd + " mPD (LiDAR)" : "未有提供"}`;
  els.repCoords.textContent = `${report.address.lat.toFixed(5)}, ${report.address.lng.toFixed(5)}`;
  els.repGenTime.textContent = report.generated_at;

  const rfs = report.red_flags || [];
  els.redFlagsCard.classList.toggle("clean", rfs.length === 0);
  els.redFlagsList.innerHTML = rfs.length === 0
    ? `<p class="rf-clean-msg">✅ ${esc(report.no_red_flags_tc)}</p>`
    : rfs.map((rf) => `<div class="rf-item tone-${esc(rf.tone)}"><strong>${esc(rf.title)}</strong><span>${esc(rf.text)}</span></div>`).join("");

  const fit = report.persona_fit || {};
  els.suitableForList.innerHTML = (fit.suitable_for || []).map((t) => `<li>${esc(t)}</li>`).join("");
  els.thinkTwiceList.innerHTML = (fit.think_twice_for || []).map((t) => `<li>${esc(t)}</li>`).join("");

  const trafficLayer = report.layers.find((l) => l.id === "traffic");
  renderAnnualCommute(trafficLayer);
  renderElevationChart(trafficLayer, groundMpd);

  renderLayersOnly(report);

  const ty = report.ten_years_prompt || {};
  els.tenYearsTitle.textContent = ty.title_tc || "十年後嘅你，仲啱住嗎？";
  els.tenYearsText.textContent = ty.text_tc || "";

  els.viewingScheduleBar.textContent = `🕒 ${report.viewing_schedule_tc || "建議平日早晚及下午 3–5 時睇樓"}`;
  renderChecklist(report.checklist || [], report);
  els.officialLinksRow.innerHTML = (report.official_links || []).map((lk) => {
    const u = safeUrl(lk.url);
    return u ? `<a class="official-link-pill" href="${esc(u)}" target="_blank" rel="noopener"><span>${esc(lk.label_tc)} ↗</span><small>${esc(lk.desc_tc || "")}</small></a>` : "";
  }).join("");

  els.disclaimerTc.textContent = report.disclaimer_tc;
  els.disclaimerEn.textContent = report.disclaimer_en;
  renderSources(report.sources || []);

  initOrUpdateMap(report);
  updateCompareUI();
}

function applyOsmPatch(report, patch, seq) {
  if (seq !== state.loadSeq || state.currentReport !== report) return;
  if (patch.environment_layer) {
    const idx = report.layers.findIndex((l) => l.id === "environment");
    if (idx >= 0) report.layers[idx] = patch.environment_layer;
  }
  const ap = patch.amenities_patch;
  if (ap) {
    const l2 = report.layers.find((l) => l.id === "amenities");
    if (l2) {
      l2.essentials_300m = ap.essentials_300m;
      const m = (l2.metrics || []).find((x) => x.label.includes("300m"));
      if (m) m.value = ap.essentials_label;
    }
    const l3 = report.layers.find((l) => l.id === "school_family");
    if (l3 && ap.kindergartens?.length) {
      const m = (l3.metrics || []).find((x) => x.label.includes("幼稚園"));
      if (m) m.value = `${ap.kindergartens[0].name}（${ap.kindergartens[0].dist_m}m）`;
    }
    const l5 = report.layers.find((l) => l.id === "building_community");
    if (l5) {
      const dl = ap.buildings_100m >= 14 ? "高密度市區" : (ap.buildings_100m >= 7 ? "中等密度" : "低／中密度");
      const m = (l5.metrics || []).find((x) => x.label.includes("建築密度"));
      if (m) m.value = `${ap.buildings_100m} 幢（${dl}）`;
    }
    const l7 = report.layers.find((l) => l.id === "medical");
    if (l7 && ap.clinics_hospitals?.length) {
      const m = (l7.metrics || []).find((x) => x.label.includes("診所"));
      if (m) m.value = `${ap.clinics_hospitals[0].name}（${ap.clinics_hospitals[0].dist_m}m）`;
    }
    report.map_context.facilities.kindergartens = ap.kindergartens || [];
    report.map_context.facilities.clinics_hospitals = ap.clinics_hospitals || [];
    renderOsmMapPins(report.map_context.facilities);
  }
  if (patch.viewing_schedule_tc) {
    report.viewing_schedule_tc = patch.viewing_schedule_tc;
    els.viewingScheduleBar.textContent = `🕒 ${patch.viewing_schedule_tc}`;
  }
  if ((patch.stress_score || 0) >= 4 && !report.red_flags.some((r) => r.title.includes("噪音"))) {
    report.red_flags.unshift({ tone: "high", title: "噪音／空氣壓力偏高*", text: patch.environment_layer.headline_tc });
    report.red_flags = report.red_flags.slice(0, 4);
    els.redFlagsCard.classList.remove("clean");
    els.redFlagsList.innerHTML = report.red_flags.map((rf) => `<div class="rf-item tone-${esc(rf.tone)}"><strong>${esc(rf.title)}</strong><span>${esc(rf.text)}</span></div>`).join("");
  }
  renderLayersOnly(report);
}

function syncUrlFromReport(report) {
  if (!report?.address) return;
  const p = new URLSearchParams();
  p.set("lat", String(report.address.lat));
  p.set("lng", String(report.address.lng));
  p.set("name", report.address.name_tc || "");
  if (report.address.sub_tc) p.set("sub", report.address.sub_tc);
  if (state.hub1 && state.hub1 !== "CEN") p.set("hub1", state.hub1);
  if (state.hub2) p.set("hub2", state.hub2);
  try { window.history.replaceState(null, "", `${window.location.pathname}?${p.toString()}`); } catch {}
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
  if (state.hub1) p.set("hub1", state.hub1);
  if (state.hub2) p.set("hub2", state.hub2);
  return `${window.location.origin}${window.location.pathname}?${p.toString()}`;
}

async function copyTextWithFeedback(text, btn, okLabel) {
  const old = btn.textContent;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else window.prompt("複製以下內容：", text);
  } catch {
    window.prompt("複製以下內容：", text);
  }
  btn.textContent = okLabel;
  showToast(okLabel);
  setTimeout(() => { btn.textContent = old; }, 2200);
}

async function fetchReportData(lat, lng, name, sub) {
  const useClient = await detectClientMode();
  if (useClient) return clientBuildReport(lat, lng, name, sub);
  const res = await fetch(`/api/report?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}&name=${encodeURIComponent(name)}&sub=${encodeURIComponent(sub)}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "無法生成報告");
  return data;
}

async function loadOsmAsync(report, seq) {
  if (!report?.osm_pending) return;
  try {
    const useClient = await detectClientMode();
    const { lat, lng } = report.address;
    const patch = useClient
      ? await clientEnrichOsm(lat, lng)
      : await fetch(`/api/osm?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`).then((r) => r.ok ? r.json() : null);
    if (patch) applyOsmPatch(report, patch, seq);
  } catch {}
}

async function loadReport(lat, lng, name, sub, { scroll = true, updateUrl = true } = {}) {
  clearError();
  const seq = ++state.loadSeq;
  els.loadingBanner.classList.remove("hidden");
  try {
    const data = await fetchReportData(lat, lng, name, sub);
    if (seq !== state.loadSeq) return;
    renderReport(data);
    if (updateUrl) syncUrlFromReport(data);
    if (scroll) els.reportView.scrollIntoView({ behavior: "smooth", block: "start" });
    loadOsmAsync(data, seq);
  } catch (err) {
    if (seq === state.loadSeq) showError(`分析失敗：${err.message}`);
  } finally {
    if (seq === state.loadSeq) els.loadingBanner.classList.add("hidden");
  }
}

async function initFromUrl() {
  const p = new URLSearchParams(window.location.search);
  if (p.get("hub1")) state.hub1 = p.get("hub1").toUpperCase();
  if (p.get("hub2")) state.hub2 = p.get("hub2").toUpperCase();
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

// Event bindings
els.hub1Select.addEventListener("change", () => {
  state.hub1 = els.hub1Select.value;
  const tr = state.currentReport?.layers?.find((l) => l.id === "traffic");
  if (tr) { renderAnnualCommute(tr); syncUrlFromReport(state.currentReport); }
});
els.hub2Select.addEventListener("change", () => {
  state.hub2 = els.hub2Select.value;
  const tr = state.currentReport?.layers?.find((l) => l.id === "traffic");
  if (tr) { renderAnnualCommute(tr); syncUrlFromReport(state.currentReport); }
});
document.querySelectorAll(".lens-pill").forEach((btn) => {
  btn.addEventListener("click", () => { state.activeLens = btn.dataset.lens; applyLensUI(); });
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
els.recenterMapBtn.addEventListener("click", () => recenterMap(16, true));
els.expandMapBtn.addEventListener("click", () => {
  const isFull = els.heroMapCard.classList.toggle("map-fullscreen");
  els.expandMapBtn.textContent = isFull ? "縮小返回報告" : "放大全螢幕";
  setTimeout(() => { if (state.map) state.map.invalidateSize(); }, 140);
});

els.shareLinkBtn.addEventListener("click", () => {
  if (state.currentReport) syncUrlFromReport(state.currentReport);
  copyTextWithFeedback(window.location.href, els.shareLinkBtn, "✅ 連結已複製");
});
els.shareCompareBtn.addEventListener("click", () => {
  copyTextWithFeedback(buildCompareShareUrl(), els.shareCompareBtn, "✅ 對比連結已複製");
});
els.copyAaBtn.addEventListener("click", () => {
  if (state.currentReport?.aa_script_tc) copyTextWithFeedback(state.currentReport.aa_script_tc, els.copyAaBtn, "✅ 已複製問 AA 劇本");
});

els.setSlotABtn.addEventListener("click", () => {
  if (state.currentReport) { state.slotA = state.currentReport; updateCompareUI(); showToast(`已設為盤 A：${state.currentReport.address.name_tc}`); }
});
els.setSlotBBtn.addEventListener("click", () => {
  if (state.currentReport) { state.slotB = state.currentReport; updateCompareUI(); showToast(`已設為盤 B：${state.currentReport.address.name_tc}`); }
});
els.openCompareNowBtn.addEventListener("click", () => { renderCompareTable(); els.compareDrawer.classList.remove("hidden"); });
els.headerCompareBtn.addEventListener("click", () => { renderCompareTable(); els.compareDrawer.classList.remove("hidden"); });
els.closeCompareBtn.addEventListener("click", () => els.compareDrawer.classList.add("hidden"));
els.clearCompareBtn.addEventListener("click", () => { state.slotA = null; state.slotB = null; updateCompareUI(); els.compareDrawer.classList.add("hidden"); });
els.compareDrawer.addEventListener("click", (e) => { if (e.target === els.compareDrawer) els.compareDrawer.classList.add("hidden"); });

els.downloadPdfBtn.addEventListener("click", async () => {
  if (!state.currentReport) return;
  const old = els.downloadPdfBtn.textContent;
  els.downloadPdfBtn.disabled = true; els.downloadPdfBtn.textContent = "製作 PDF 中…";
  try { await downloadHomeReportPdf(state.currentReport, { hub1: state.hub1, hub2: state.hub2 }); }
  catch (err) { showError(`PDF 生成失敗：${err.message}`); }
  finally { els.downloadPdfBtn.disabled = false; els.downloadPdfBtn.textContent = old; }
});

initSearchEvents();
initFromUrl();
