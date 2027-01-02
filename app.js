import { downloadComparePdf, downloadHomeReportPdf } from "./pdf_report.js";
import { clientBuildReport, clientEnrichOsm, clientSearchAddresses, estimateCustomCommute } from "./client_engine.js";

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

const LAYER_ICONS = {
  traffic: "🚇",
  amenities: "🌳",
  school_family: "🎓",
  environment: "🌬️",
  building_community: "🏢",
  safety_slope: "⛰️",
  medical: "🏥",
  future: "🏗️",
};

const LENS_META = {
  all: { note: "", focus: [] },
  stroller: { note: "已高亮：交通、公共公園、斜坡、急症", focus: ["traffic", "amenities", "safety_slope", "medical"] },
  family: { note: "已高亮：校網學校、公共配套、環境、規劃", focus: ["school_family", "amenities", "environment", "future"] },
  commuter: { note: "已高亮：通勤、配套、規劃工程", focus: ["traffic", "amenities", "future"] },
  driver: { note: "已高亮：停車場/EV、斜坡、道路工程", focus: ["traffic", "safety_slope", "future"] },
  active: { note: "已高亮：公園運動、環境舒適", focus: ["amenities", "environment"] },
};

function loadSavedOffice() {
  try {
    const raw = localStorage.getItem("hkhr_my_office");
    if (!raw) return null;
    const o = JSON.parse(raw);
    return (o && Number.isFinite(+o.lat) && Number.isFinite(+o.lng) && o.name_tc) ? { lat: +o.lat, lng: +o.lng, name_tc: String(o.name_tc) } : null;
  } catch { return null; }
}

const HUB_COORDS = {
  CEN: [22.2820, 114.1582, "中環"], ADM: [22.2790, 114.1646, "金鐘"], CAB: [22.2803, 114.1850, "銅鑼灣"],
  QUB: [22.2879, 114.2098, "鰂魚涌／太古坊"], TST: [22.2974, 114.1722, "尖沙咀"], MOK: [22.3193, 114.1694, "旺角"],
  KOB: [22.3235, 114.2141, "九龍灣"], KWT: [22.3121, 114.2263, "觀塘"], TKO: [22.3075, 114.2600, "將軍澳"],
  WCH: [22.2481, 114.1681, "黃竹坑"], SHT: [22.3826, 114.1879, "沙田"], UNI: [22.4133, 114.2102, "大學／科學園"],
  TSW: [22.3736, 114.1178, "荃灣"], KWF: [22.3569, 114.1279, "葵芳"], TSY: [22.3584, 114.1070, "青衣"],
  AIR: [22.3160, 113.9367, "機場"], LOK: [22.5145, 114.0656, "落馬洲"], LOW: [22.5282, 114.1133, "羅湖"],
};

function loadSavedCostPrefs() {
  try {
    const o = JSON.parse(localStorage.getItem("hkhr_cost_prefs") || "null");
    if (o && typeof o === "object") return o;
  } catch {}
  return {};
}
const savedOffInit = loadSavedOffice();
const savedCostInit = loadSavedCostPrefs();

const state = {
  currentReport: null,
  slotA: null,
  slotB: null,
  hub1: savedOffInit ? "OFFICE" : "CEN",
  hub2: "",
  showCompanion: false,
  myOffice: savedOffInit,
  customCommuteCache: new WeakMap(),
  activeLens: "all",
  activeSchoolTab: "kg",
  schoolLocalOnly: false,
  unitFacing: "unknown",
  costPrefs: {
    price: Number(savedCostInit.price) || 600,
    area: Number(savedCostInit.area) || 450,
    ltv: Number(savedCostInit.ltv) || 0.7,
    rate: Number(savedCostInit.rate) || 3.5,
    mgmtManual: false,
    mgmt: 3.8,
  },
  quickPickTarget: "B",
  dualPickA: null,
  dualPickB: null,
  visibleFac: {
    ozp: true, works: true, walk_route: true, mtr: true, carparks: true,
    lib_sports: true, parks: true, markets_supermarkets: true,
    kindergartens: false, clinics_hospitals: true,
  },
  map: null,
  mapOverlays: null,
  facGroups: {},
  compareMap: null,
  compareMapLayer: null,
  mapResizeObs: null,
  lastMapWidth: 0,
  searchTimer: null,
  searchAbort: null,
  lastSearchResults: [],
  loadSeq: 0,
  toastTimer: null,
};

const els = {
  modeSingleBtn: document.getElementById("modeSingleBtn"),
  modeCompareBtn: document.getElementById("modeCompareBtn"),
  singleSearchPanel: document.getElementById("singleSearchPanel"),
  dualComparePanel: document.getElementById("dualComparePanel"),
  dualShellA: document.getElementById("dualShellA"),
  dualShellB: document.getElementById("dualShellB"),
  dualInputA: document.getElementById("dualInputA"),
  dualInputB: document.getElementById("dualInputB"),
  dualDropA: document.getElementById("dualDropA"),
  dualDropB: document.getElementById("dualDropB"),
  launchBattleBtn: document.getElementById("launchBattleBtn"),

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
  compareStrip: document.getElementById("compareStrip"),
  slotALabel: document.getElementById("slotALabel"),
  slotBLabel: document.getElementById("slotBLabel"),
  openCompareNowBtn: document.getElementById("openCompareNowBtn"),

  repDistrict: document.getElementById("repDistrict"),
  repMpd: document.getElementById("repMpd"),
  repCoords: document.getElementById("repCoords"),
  repTitle: document.getElementById("repTitle"),
  repGenTime: document.getElementById("repGenTime"),
  quickCompareThisBtn: document.getElementById("quickCompareThisBtn"),
  shareLinkBtn: document.getElementById("shareLinkBtn"),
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

  toggleCompanionBtn: document.getElementById("toggleCompanionBtn"),
  officeShell: document.getElementById("officeShell"),
  officeInput: document.getElementById("officeInput"),
  officeClearBtn: document.getElementById("officeClearBtn"),
  officeDropdown: document.getElementById("officeDropdown"),
  hubSelectRow: document.getElementById("hubSelectRow"),
  hub1Select: document.getElementById("hub1Select"),
  hub2Wrap: document.getElementById("hub2Wrap"),
  hub2Select: document.getElementById("hub2Select"),
  hubTabs: document.getElementById("hubTabs"),
  annualHero: document.getElementById("annualHero"),
  terrainSub: document.getElementById("terrainSub"),
  elevationChartWrap: document.getElementById("elevationChartWrap"),
  elevBenchNote: document.getElementById("elevBenchNote"),
  walkBadgesRow: document.getElementById("walkBadgesRow"),
  walkRouteNote: document.getElementById("walkRouteNote"),
  painVerdictBar: document.getElementById("painVerdictBar"),

  hcPrice: document.getElementById("hcPrice"),
  hcArea: document.getElementById("hcArea"),
  hcLtv: document.getElementById("hcLtv"),
  hcRate: document.getElementById("hcRate"),
  hcMgmt: document.getElementById("hcMgmt"),
  hcResultsGrid: document.getElementById("hcResultsGrid"),
  hcRepairNote: document.getElementById("hcRepairNote"),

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

  quickPickModal: document.getElementById("quickPickModal"),
  qpModalTitle: document.getElementById("qpModalTitle"),
  qpSlotAName: document.getElementById("qpSlotAName"),
  qpShell: document.getElementById("qpShell"),
  qpInput: document.getElementById("qpInput"),
  qpDropdown: document.getElementById("qpDropdown"),
  closeQpBtn: document.getElementById("closeQpBtn"),

  compareView: document.getElementById("compareView"),
  backToSingleBtn: document.getElementById("backToSingleBtn"),
  swapCompareBtn: document.getElementById("swapCompareBtn"),
  compareHubSelect: document.getElementById("compareHubSelect"),
  cmpOfficeShell: document.getElementById("cmpOfficeShell"),
  cmpOfficeInput: document.getElementById("cmpOfficeInput"),
  cmpOfficeClearBtn: document.getElementById("cmpOfficeClearBtn"),
  cmpOfficeDropdown: document.getElementById("cmpOfficeDropdown"),
  compareSlotCards: document.getElementById("compareSlotCards"),
  fitCompareMapBtn: document.getElementById("fitCompareMapBtn"),
  compareCommuteSub: document.getElementById("compareCommuteSub"),
  compareHeroStrip: document.getElementById("compareHeroStrip"),
  compareTableWrap: document.getElementById("compareTableWrap"),
  compareDetailsGrid: document.getElementById("compareDetailsGrid"),
  cmpDisclaimerTc: document.getElementById("cmpDisclaimerTc"),
  cmpDisclaimerEn: document.getElementById("cmpDisclaimerEn"),
  downloadComparePdfBtn: document.getElementById("downloadComparePdfBtn"),
  shareCompareBtn: document.getElementById("shareCompareBtn"),
  clearCompareBtn: document.getElementById("clearCompareBtn"),
  appToast: document.getElementById("appToast"),
};

function esc(s) {
  return String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function safeUrl(u) { const s = String(u || "").trim(); return /^https?:\/\//i.test(s) ? s : ""; }
function showToast(msg) {
  if (!els.appToast) return;
  clearTimeout(state.toastTimer);
  els.appToast.textContent = msg;
  els.appToast.classList.remove("hidden");
  state.toastTimer = setTimeout(() => els.appToast.classList.add("hidden"), 2200);
}
function showError(msg) { els.errorBanner.textContent = msg; els.errorBanner.classList.remove("hidden"); }
function clearError() { els.errorBanner.classList.add("hidden"); els.errorBanner.textContent = ""; }

async function searchAddressApi(q) {
  const s = (q || "").trim();
  if (!s) return [];
  const useClient = await detectClientMode();
  if (useClient) return clientSearchAddresses(s);
  const res = await fetch(`/api/search?q=${encodeURIComponent(s)}`);
  return res.ok ? ((await res.json()).results || []) : [];
}

function wireAutocomplete(shellEl, inputEl, dropEl, onPick) {
  let timer = null, lastItems = [];
  const hide = () => { dropEl.classList.add("hidden"); dropEl.innerHTML = ""; };
  inputEl.addEventListener("input", () => {
    const v = inputEl.value;
    clearTimeout(timer);
    if (!v.trim()) { hide(); return; }
    timer = setTimeout(async () => {
      try {
        const items = await searchAddressApi(v);
        lastItems = items;
        if (!items.length) {
          dropEl.innerHTML = `<div class="search-item"><div class="search-item-main"><span>未搵到相關地址</span></div></div>`;
        } else {
          dropEl.innerHTML = items.map((it, idx) => `
            <button type="button" class="search-item" data-idx="${idx}">
              <div class="search-item-main"><strong>${esc(it.name_tc)}</strong><span>${esc(it.sub_tc || "")}</span></div>
            </button>`).join("");
          dropEl.querySelectorAll("button[data-idx]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const picked = lastItems[Number(btn.dataset.idx)];
              if (!picked) return;
              inputEl.value = picked.name_tc;
              hide();
              onPick(picked);
            });
          });
        }
        dropEl.classList.remove("hidden");
      } catch { hide(); }
    }, 220);
  });
  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hide();
    if (e.key === "Enter" && lastItems.length && !dropEl.classList.contains("hidden")) {
      e.preventDefault();
      const picked = lastItems[0];
      inputEl.value = picked.name_tc;
      hide();
      onPick(picked);
    }
  });
  document.addEventListener("click", (e) => { if (!shellEl.contains(e.target)) hide(); });
}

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

// =====================================================================
// Commute Calculation (supports custom "My Office" + optional companion)
// =====================================================================
async function getOfficeCommuteFor(report) {
  if (!report || !state.myOffice) return null;
  const key = `${state.myOffice.lat.toFixed(4)},${state.myOffice.lng.toFixed(4)}`;
  let map = state.customCommuteCache.get(report);
  if (!map) { map = {}; state.customCommuteCache.set(report, map); }
  if (map[key]) return map[key];
  const res = await estimateCustomCommute(report, state.myOffice);
  if (res) map[key] = res;
  return res;
}

function getHouseholdCommuteSync(report, h1Code = state.hub1, h2Code = state.hub2) {
  const tr = (report?.layers || []).find((l) => l.id === "traffic");
  const hubs = tr?.commute_hubs || tr?.commute_annual || [];
  let a = null;
  if (h1Code === "OFFICE" && state.myOffice) {
    const cache = state.customCommuteCache.get(report);
    a = cache?.[`${state.myOffice.lat.toFixed(4)},${state.myOffice.lng.toFixed(4)}`] || null;
  }
  if (!a) a = hubs.find((x) => x.dest_code === h1Code) || hubs[0] || null;
  const b = (state.showCompanion && h2Code) ? (hubs.find((x) => x.dest_code === h2Code) || null) : null;
  if (!a) return null;
  const totHrs = a.annual_hours + (b ? b.annual_hours : 0);
  const totDays = +(totHrs / 24).toFixed(1);
  const totFare = (a.annual_fare_hkd != null ? a.annual_fare_hkd : 0) + (b && b.annual_fare_hkd != null ? b.annual_fare_hkd : 0);
  return { a, b, totHrs, totDays, totFare: totFare > 0 ? totFare : null };
}

function syncLayer1CommuteCard() {
  if (!state.currentReport) return;
  const card = els.dailyLayersGrid?.querySelector('[data-layer-id="traffic"]');
  if (!card) return;
  const boxes = card.querySelectorAll(".metric-box");
  if (boxes.length < 4) return;
  const box4 = boxes[3];
  const sp = box4.querySelector("span"), st = box4.querySelector("strong");
  if (!sp || !st) return;
  if (state.hub1 === "OFFICE" && state.myOffice) {
    const cache = state.customCommuteCache.get(state.currentReport);
    const ck = `${state.myOffice.lat.toFixed(4)},${state.myOffice.lng.toFixed(4)}`;
    if (!cache?.[ck]) {
      sp.textContent = `🏢 返${state.myOffice.name_tc}年時間／費*`;
      st.textContent = "計算中…";
      return;
    }
  }
  const hh = getHouseholdCommuteSync(state.currentReport, state.hub1, state.hub2);
  if (!hh) return;
  const destLbl = hh.a.dest_code === "OFFICE" ? `🏢 返${hh.a.dest}` : `⏱️ 返${hh.a.dest}`;
  const farePart = hh.totFare != null ? ` / $${hh.totFare.toLocaleString()}` : "";
  sp.textContent = `${destLbl}年時間／費*`;
  st.textContent = `${hh.totHrs}h (${hh.totDays}日)${farePart}`;
}

async function renderAnnualCommute(trafficLayer) {
  const hubs = trafficLayer.commute_hubs || trafficLayer.commute_annual || [];
  if (!hubs.length) {
    els.hub1Select.innerHTML = ""; els.hub2Select.innerHTML = ""; els.hubTabs.innerHTML = "";
    els.annualHero.innerHTML = `<div class="annual-sub">暫無通勤資料。</div>`;
    return;
  }
  if (state.myOffice && state.currentReport) {
    els.officeInput.value = state.myOffice.name_tc;
    els.officeClearBtn.classList.remove("hidden");
    const cachedMap = state.customCommuteCache.get(state.currentReport);
    const ck = `${state.myOffice.lat.toFixed(4)},${state.myOffice.lng.toFixed(4)}`;
    if (!cachedMap?.[ck]) els.annualHero.innerHTML = `<div class="annual-sub">正在計算返「${esc(state.myOffice.name_tc)}」通勤…</div>`;
    await getOfficeCommuteFor(state.currentReport);
  } else {
    els.officeClearBtn.classList.add("hidden");
  }
  if (state.hub1 !== "OFFICE" && !hubs.some((x) => x.dest_code === state.hub1)) state.hub1 = hubs[0].dest_code;

  els.hub1Select.innerHTML = (state.myOffice ? `<option value="OFFICE" ${state.hub1 === "OFFICE" ? "selected" : ""}>🏢 公司：${esc(state.myOffice.name_tc)}</option>` : "") +
    hubs.map((x) => `<option value="${x.dest_code}" ${x.dest_code === state.hub1 ? "selected" : ""}>返${esc(x.dest)}（${x.one_way_min}分）</option>`).join("");
  els.hub2Select.innerHTML = `<option value="" ${!state.hub2 ? "selected" : ""}>無</option>` +
    hubs.map((x) => `<option value="${x.dest_code}" ${x.dest_code === state.hub2 ? "selected" : ""}>返${esc(x.dest)}（${x.one_way_min}分）</option>`).join("");

  const offChip = state.myOffice
    ? `<button type="button" class="hub-tab office-pin ${state.hub1 === "OFFICE" ? "active" : ""}" data-code="OFFICE">🏢 ${esc(state.myOffice.name_tc)}</button>`
    : "";
  const quick = hubs.filter((x) => ["CEN", "ADM", "KWT", "TST", "UNI", "AIR"].includes(x.dest_code));
  els.hubTabs.innerHTML = offChip + quick.map((x) =>
    `<button type="button" class="hub-tab ${x.dest_code === state.hub1 ? "active" : ""}" data-code="${x.dest_code}">${esc(x.dest)}</button>`
  ).join("");
  els.hubTabs.querySelectorAll(".hub-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.hub1 = btn.dataset.code;
      renderAnnualCommute(trafficLayer);
      if (state.currentReport) syncUrlFromReport(state.currentReport);
    });
  });

  const hh = getHouseholdCommuteSync(state.currentReport, state.hub1, state.hub2);
  if (!hh) return;
  const destLabel = hh.a.dest_code === "OFFICE" ? `${hh.a.dest}（經${hh.a.dest_mtr}站+${hh.a.off_walk_min}分）` : hh.a.dest;
  const railNote = hh.a.rail_only ? "（抵站後車程）" : "";
  const fareTxt = hh.totFare != null ? `八達通年費 ≈ HK$${hh.totFare.toLocaleString()}` : "車費暫未有提供";
  const splitHtml = hh.b
    ? `<div class="annual-split"><span>👤 ${esc(hh.a.dest)}：${hh.a.annual_hours}h（${hh.a.one_way_min}分）</span><span>👥 ${esc(hh.b.dest)}：${hh.b.annual_hours}h（${hh.b.one_way_min}分）</span></div>`
    : `<div class="annual-sub">返 <strong>${esc(destLabel)}</strong> · 單程 ${hh.a.one_way_min} 分 · 轉 ${hh.a.transfers} 次 ${railNote}</div>`;
  const notePills = [];
  if (hh.a.feeder_note) notePills.push(`<span class="annual-note-pill info">🚌 ${esc(hh.a.feeder_note)}</span>`);
  if (hh.a.fare_note) notePills.push(`<span class="annual-note-pill warn">💡 ${esc(hh.a.fare_note)}</span>`);
  const notesHtml = notePills.length ? `<div class="annual-notes">${notePills.join("")}</div>` : "";
  els.annualHero.innerHTML = `
    <div class="annual-big">${hh.b ? "兩人 " : ""}${hh.totHrs} 小時／年 ≈ ${hh.totDays} 日</div>
    ${splitHtml}
    <div class="annual-fare">${fareTxt}</div>${notesHtml}`;
  syncLayer1CommuteCard();
  renderHoldingCost();
}

// =====================================================================
// Map
// =====================================================================
function recenterMap(zoom = 16, animate = false) {
  if (!state.map || !state.currentReport?.map_context?.center) return;
  state.map.invalidateSize({ animate: false });
  state.map.setView(state.currentReport.map_context.center, zoom, { animate });
}

function renderOsmMapPins(facs) {
  if (!state.map || !state.facGroups.kindergartens) return;
  state.facGroups.kindergartens.clearLayers();
  state.facGroups.clinics_hospitals.clearLayers();
  (facs.kindergartens || []).forEach((it) => {
    L.marker([it.lat, it.lng], { icon: makeEmojiIcon("🧸", "fac-pin-kg") })
      .bindPopup(`<strong>${esc(it.name)}</strong>${accessTagHtml(it)}<br/>${it.dist_m}m（約 ${it.walk_min} 分）`)
      .addTo(state.facGroups.kindergartens);
  });
  document.getElementById("cnt-kindergartens").textContent = String((facs.kindergartens || []).length);
  (facs.clinics_hospitals || []).forEach((it) => {
    L.marker([it.lat, it.lng], { icon: makeEmojiIcon("🏥", "fac-pin-med") })
      .bindPopup(`<strong>${esc(it.name)}</strong>${accessTagHtml(it)}<br/>${it.dist_m}m（約 ${it.walk_min} 分）`)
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
      zoomControl: true, scrollWheelZoom: true, minZoom: 11, maxZoom: 18,
      maxBounds: [[22.12, 113.80], [22.58, 114.48]], maxBoundsViscosity: 0.7,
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

  (ctx.ozp_polygons || []).forEach((p) => {
    if (!p.coords || p.coords.length < 3) return;
    L.polygon(p.coords, ozpStyle(p.cat))
      .bindPopup(`<strong>OZP：${esc(p.display_tc || p.zone)}</strong><br/>${esc(p.note_tc || "")}<br/>約 ${p.dist_m}m`)
      .addTo(state.facGroups.ozp);
  });
  document.getElementById("cnt-ozp").textContent = String((ctx.ozp_polygons || []).length);

  let worksCnt = 0;
  (ctx.planned_works || []).forEach((w) => {
    if (w.lat == null || w.lng == null) return;
    worksCnt++;
    const u = safeUrl(w.url);
    const isDirect = w.direct_url !== false;
    const lkLabel = isDirect ? "🔗 項目官網 ↗" : "🔗 部門總覽 ↗";
    const titleHtml = u ? `<a href="${esc(u)}" target="_blank" rel="noopener" class="work-title-link">${esc(w.name_tc)} ↗</a>` : `<strong>${esc(w.name_tc)}</strong>`;
    L.marker([w.lat, w.lng], { icon: makeEmojiIcon("🏗️", "fac-pin-works") })
      .bindPopup(`${titleHtml}<br/>${esc(w.dept)} · ${esc(w.status_tc)} · ${w.dist_m}m${u ? `<br/><a href="${esc(u)}" target="_blank" rel="noopener">${lkLabel}</a>` : ""}`)
      .addTo(state.facGroups.works);
  });
  (ctx.tpb_apps || []).forEach((t) => {
    if (t.lat == null || t.lng == null) return;
    worksCnt++;
    L.marker([t.lat, t.lng], { icon: makeEmojiIcon("📋", "fac-pin-tpb") })
      .bindPopup(`<strong>城規：${esc(t.case_no)}</strong>（${esc(t.type_tc)}）<br/>${esc(t.use_tc)}<br/><a href="https://www.ozp.tpb.gov.hk/" target="_blank" rel="noopener">🔗 城規會 ↗</a>`)
      .addTo(state.facGroups.works);
  });
  document.getElementById("cnt-works").textContent = String(worksCnt);

  L.circle([lat, lng], { radius: 300, color: "#0f4c81", weight: 1.5, dashArray: "6 6", fillColor: "#38bdf8", fillOpacity: 0.04 }).addTo(state.mapOverlays);
  L.marker([lat, lng], { icon: makeEmojiIcon("📍", "fac-pin-target"), zIndexOffset: 1000 })
    .bindPopup(`<strong>${esc(report.address.name_tc)}</strong>`).addTo(state.mapOverlays);

  const mtr = ctx.nearest_mtr;
  if (mtr && ctx.ped_route_source !== "non_mtr_area") {
    if (ctx.ped_route_coords?.length >= 2) {
      L.polyline(ctx.ped_route_coords, { color: "#0284c7", weight: 4.5, opacity: 0.92, lineJoin: "round", lineCap: "round" })
        .bindPopup(`<strong>3D 步行路線</strong><br/>往${esc(mtr.name_tc)}站：${mtr.walk_m}m（${mtr.walk_min}分）`)
        .addTo(state.facGroups.walk_route);
    } else {
      L.polyline([[lat, lng], [mtr.lat, mtr.lng]], { color: "#0f4c81", weight: 3, dashArray: "6 6", opacity: 0.85 })
        .addTo(state.facGroups.walk_route);
    }
    L.marker([mtr.lat, mtr.lng], { icon: makeEmojiIcon("🚇", "fac-pin-mtr") })
      .bindPopup(`<strong>港鐵${esc(mtr.name_tc)}站</strong><br/>${mtr.walk_m}m（${mtr.walk_min}分）`)
      .addTo(state.facGroups.mtr);
    document.getElementById("cnt-mtr").textContent = "1";
  } else document.getElementById("cnt-mtr").textContent = "0";

  const addPins = (key, arr, fn) => {
    (arr || []).forEach((it) => fn(it).addTo(state.facGroups[key]));
    document.getElementById(`cnt-${key}`).textContent = String((arr || []).length);
  };
  addPins("carparks", facs.carparks, (cp) =>
    L.marker([cp.lat, cp.lng], { icon: makeEmojiIcon(cp.has_ev ? "⚡" : "🅿️", cp.has_ev ? "fac-pin-ev" : "fac-pin-cp") })
      .bindPopup(`<strong>${esc(cp.name)}</strong><span class="access-tag access-commercial">公眾</span><br/>${cp.has_ev ? "⚡ EV 充電" : "無 EV"} · ${cp.vacancy != null ? `空位 ${cp.vacancy}` : "無實時空位"} · ${cp.dist_m}m`)
  );
  addPins("lib_sports", facs.lib_sports, (it) => {
    const ic = it.type === "lib" || it.type === "library" ? "📚" : (it.type === "sp" ? "🏊" : "🏸");
    const u = safeUrl(it.url);
    return L.marker([it.lat, it.lng], { icon: makeEmojiIcon(ic, "fac-pin-lib") })
      .bindPopup(`<strong>${esc(it.name)}</strong>${accessTagHtml(it)}<br/>${it.dist_m}m（${it.walk_min}分）${u ? ` · <a href="${esc(u)}" target="_blank" rel="noopener">康文署 ↗</a>` : ""}`);
  });
  addPins("parks", facs.parks, (it) => {
    const ic = it.type === "pet" ? "🐕" : (it.type === "beach" ? "🏖️" : "🌳");
    const u = safeUrl(it.url);
    return L.marker([it.lat, it.lng], { icon: makeEmojiIcon(ic, "fac-pin-park") })
      .bindPopup(`<strong>${esc(it.name)}</strong>${accessTagHtml(it)}<br/>${it.dist_m}m（${it.walk_min}分）${u ? ` · <a href="${esc(u)}" target="_blank" rel="noopener">康文署 ↗</a>` : ""}`);
  });
  addPins("markets_supermarkets", facs.markets_supermarkets, (it) => {
    const isM = it.type === "mkt" || it.type === "market";
    return L.marker([it.lat, it.lng], { icon: makeEmojiIcon(isM ? "🥬" : "🛒", "fac-pin-mkt") })
      .bindPopup(`<strong>${esc(it.name)}</strong>${accessTagHtml(it)}<br/>${it.dist_m}m（${it.walk_min}分）`);
  });
  renderOsmMapPins(facs);
  requestAnimationFrame(() => recenterMap(16, false));
  setTimeout(() => recenterMap(16, false), 260);
}

// =====================================================================
// Elevation Chart
// =====================================================================
function renderElevationChart(trafficLayer, groundMpd) {
  const prof = trafficLayer.elevation_profile || {};
  const pts = prof.profile || [];
  const mtr = (trafficLayer.nearest_mtr || [])[0];
  const is3dpn = prof.source === "csdi_3dpn";
  const isNonMtr = prof.source === "non_mtr_area";

  if (isNonMtr) {
    els.terrainSub.textContent = mtr ? `最近港鐵${mtr.name_tc}站（${(mtr.straight_m / 1000).toFixed(1)}km）` : "非港鐵步行區";
    els.elevationChartWrap.innerHTML = `<div class="muted" style="padding:18px 8px;text-align:center;">🚌 屬巴士／渡輪接駁社區</div>`;
    els.elevBenchNote.classList.add("hidden");
    els.walkBadgesRow.innerHTML = ""; els.walkRouteNote.textContent = "";
    els.painVerdictBar.className = "pain-verdict-bar mid";
    els.painVerdictBar.textContent = prof.terrain_label_tc || "非港鐵步行範圍";
    return;
  }

  els.terrainSub.textContent = mtr ? `往${mtr.name_tc}站 · ${mtr.walk_m}m / ${mtr.walk_min} 分` : "";
  if (pts.length < 2) {
    els.elevationChartWrap.innerHTML = `<div class="muted">高度數據未有提供</div>`;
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
      for (let i = 1; i < pts.length; i++) if (pts[i].mech) segs.push(`<line x1="${xOf(pts[i - 1].dist_m).toFixed(1)}" y1="${yOf(pts[i - 1].mpd).toFixed(1)}" x2="${xOf(pts[i].dist_m).toFixed(1)}" y2="${yOf(pts[i].mpd).toFixed(1)}" stroke="#0284c7" stroke-width="3.2" stroke-dasharray="4 3" stroke-linecap="round" />`);
      mechOverlay = segs.join("");
    }
    els.elevationChartWrap.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="3D 高度剖面圖">
        <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="#e2e8f0" stroke-dasharray="3 3" />
        <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#cbd5e1" />
        <path d="${areaPath}" fill="${fillCol}" />
        <path d="${linePath}" fill="none" stroke="${strokeCol}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
        ${mechOverlay}
        <circle cx="${xOf(pts[0].dist_m)}" cy="${yOf(pts[0].mpd)}" r="4" fill="#e11d48" />
        <circle cx="${xOf(pts[pts.length - 1].dist_m)}" cy="${yOf(pts[pts.length - 1].mpd)}" r="4" fill="#0f4c81" />
        <text x="4" y="${padT + 4}" font-size="10" fill="#64748b">${maxE.toFixed(0)}m</text>
        <text x="4" y="${H - padB}" font-size="10" fill="#64748b">${minE.toFixed(0)}m</text>
        <text x="${padL}" y="${H - 6}" font-size="10" fill="#e11d48" font-weight="600">${is3dpn ? "行人層" : "起點"} (${prof.origin_mpd}m)</text>
        <text x="${W - padR}" y="${H - 6}" text-anchor="end" font-size="10" fill="#0f4c81" font-weight="600">${mtr ? esc(mtr.name_tc) + "站" : "港鐵"} (${prof.dest_mpd}m)</text>
      </svg>`;
  }

  if (is3dpn && groundMpd != null && prof.origin_mpd != null && Math.abs(prof.origin_mpd - groundMpd) >= 2.5) {
    els.elevBenchNote.textContent = `註：行人起點 ${prof.origin_mpd}m 含平台／天橋，與地面高程 (${groundMpd} mPD) 基準不同`;
    els.elevBenchNote.classList.remove("hidden");
  } else els.elevBenchNote.classList.add("hidden");

  if (is3dpn) {
    const cov = prof.covered_pct ?? 0, st = prof.stairs_count ?? 0, es = prof.escalator_count ?? 0, li = prof.lift_count ?? 0;
    const bf = prof.barrier_free || {};
    const b = [`<span class="walk-pill ${cov >= 60 ? "ok" : "info"}">☂️ ${cov}%</span>`, `<span class="walk-pill ${st >= 3 ? "warn" : (st >= 1 ? "info" : "ok")}">樓梯 ${st}</span>`];
    if (es > 0 || li > 0) b.push(`<span class="walk-pill ok">扶手梯 ${es} · 升降機 ${li}</span>`);
    if (bf.available === true) {
      b.push(bf.detour_m > 0
        ? `<span class="walk-pill ${bf.detour_m <= 150 ? "ok" : "warn"}">♿ 無障礙 ${bf.walk_m}m（+${bf.detour_m}m 改經斜道／升降機）</span>`
        : `<span class="walk-pill ok">♿ 無障礙同路 ${bf.walk_m}m</span>`);
    } else if (bf.available === false) b.push(`<span class="walk-pill warn">♿ 未見全段無障礙</span>`);
    els.walkBadgesRow.innerHTML = b.join("");
    els.walkRouteNote.textContent = prof.route_highlights?.length ? `經：${prof.route_highlights.join(" → ")}` : "";
  } else {
    els.walkBadgesRow.innerHTML = `<span class="walk-pill info">LiDAR 估算</span>`;
    els.walkRouteNote.textContent = "";
  }

  const climb = prof.max_climb_m;
  const gTxt = (prof.grade_reliable && prof.max_grade_pct != null && prof.max_grade_pct >= 5) ? ` · 坡度 ${prof.max_grade_pct}%` : (prof.grade_reliable === false ? " · 坡度待實地確認" : "");
  els.painVerdictBar.className = `pain-verdict-bar ${prof.terrain_level || ""}`;
  if (is3dpn) {
    const p = prof.terrain_level === "good" ? "平路易行" : (prof.terrain_level === "mid" ? "緩斜／少許梯級" : "長命斜／多梯級");
    els.painVerdictBar.textContent = `${p} · 爬升 ${climb.toFixed(0)}m · 梯 ${prof.stairs_count ?? 0} 段${gTxt}`;
  } else {
    els.painVerdictBar.textContent = climb == null ? "未有提供" : `爬升 ${climb.toFixed(0)}m${gTxt}`;
  }
}

// =====================================================================
// Layer Cards (Icon-First Reduced-Word + School Top-3 + Direct Links)
// =====================================================================
function renderWorkItemHtml(p) {
  const u = safeUrl(p.url);
  const isDirect = p.direct_url !== false;
  const lkLabel = isDirect ? "🔗 項目官網 ↗" : "🔗 部門總覽 ↗";
  const lkCls = isDirect ? "work-link" : "work-link work-link-generic";
  const titleHtml = u
    ? `<a class="work-title-link" href="${esc(u)}" target="_blank" rel="noopener">🏗️ ${esc(p.name_tc)} ↗</a>`
    : `<strong>🏗️ ${esc(p.name_tc)}</strong>`;
  return `<div class="work-item">
    <div class="work-item-head">${titleHtml}<span class="work-dept">${esc(p.dept || p.category_tc)}</span></div>
    <div class="work-item-meta">${p.code ? `${esc(p.code)} · ` : ""}${p.dist_m}m · ${esc(p.status_tc)}${u ? ` · <a class="${lkCls}" style="margin:0;" href="${esc(u)}" target="_blank" rel="noopener">${lkLabel}</a>` : ""}</div>
  </div>`;
}

function schoolTypeCls(typeTc) {
  const t = String(typeTc || "");
  if (["官立", "資助", "按位津貼", "八大資助"].includes(t)) return "type-local";
  if (t === "直資") return "type-dss";
  if (["國際", "英基", "私立"].includes(t)) return "type-intl";
  return "";
}

function renderSchoolSelectorHtml(layer) {
  const ns = layer.nearby_schools || {};
  const tab = state.activeSchoolTab || "kg";
  const tabs = [["kg", "🧸 幼稚園"], ["pri", "🎒 小學"], ["sec", "🏫 中學"], ["uni", "🎓 大學"]];
  const canFilterLocal = tab === "pri" || tab === "sec";
  let rows = [...(ns[tab] || [])];
  if (canFilterLocal && state.schoolLocalOnly) {
    rows = rows.filter((s) => ["官立", "資助", "按位津貼"].includes(s.type_tc));
  }
  rows = rows.slice(0, 3);
  const homeDist = String(layer.poa?.secondary?.district_tc || "").replace(/區$/, "").trim();
  const listHtml = rows.length
    ? rows.map((s, i) => {
      const sDist = String(s.district_tc || "").replace(/區$/, "").trim();
      const crossDist = canFilterLocal && homeDist && sDist && homeDist !== sDist;
      return `
      <div class="school-row">
        <div class="school-row-main">
          <span class="school-rank">${i + 1}</span>
          <span class="school-name">${esc(s.name_tc)}</span>
          <span class="school-type ${schoolTypeCls(s.type_tc)}">${esc(s.type_tc || "")}</span>
          ${crossDist ? `<span class="school-xdist">跨區</span>` : ""}
        </div>
        <span class="school-dist">${tab === "uni" ? `~${s.transit_min}分 · ${s.dist_km}km` : `${s.dist_m}m · ${s.walk_min}分`}</span>
      </div>`;
    }).join("")
    : `<div class="muted" style="padding:4px 2px;">${state.schoolLocalOnly ? "3.5km 內暫無官津紀錄，試取消過濾" : "暫未搵到附近紀錄"}</div>`;
  const filterBtn = canFilterLocal
    ? `<button type="button" class="school-filter-btn ${state.schoolLocalOnly ? "active" : ""}" data-sch-local="1">🏛️ 只睇官津</button>`
    : "";
  return `<div class="school-bar-row"><div class="school-tabs">${tabs.map(([k, lbl]) => `<button type="button" class="school-tab ${k === tab ? "active" : ""}" data-sch-tab="${k}">${lbl}</button>`).join("")}</div>${filterBtn}</div><div class="school-top3">${listHtml}</div>`;
}

function renderHoldingCost() {
  if (!els.hcResultsGrid) return;
  const priceWan = Math.max(50, Number(els.hcPrice.value) || 600);
  const area = Math.max(80, Number(els.hcArea.value) || 450);
  const ltv = Number(els.hcLtv.value) || 0.7;
  const ratePct = Math.max(0.1, Number(els.hcRate.value) || 3.5);
  const mgmtPsf = Math.max(0, Number(els.hcMgmt.value) || 0);

  const calcPmt = (principal, annRatePct, yrs = 30) => {
    const r = (annRatePct / 100) / 12;
    const n = yrs * 12;
    if (r <= 0) return principal / n;
    return principal * (r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1);
  };
  const loan = priceWan * 10000 * ltv;
  const pmt0 = Math.round(calcPmt(loan, ratePct));
  const pmt1 = Math.round(calcPmt(loan, ratePct + 1));
  const pmt2 = Math.round(calcPmt(loan, ratePct + 2));

  const mgmtMo = Math.round(area * mgmtPsf);
  // Rough HK rates (5% of RV) + Gov rent (3% of RV), RV ~ 3% gross yield proxy -> ~0.2% of price/yr -> /12
  const ratesRentMo = Math.round((priceWan * 10000 * 0.03 * 0.08) / 12);

  const hh = state.currentReport ? getHouseholdCommuteSync(state.currentReport, state.hub1, state.hub2) : null;
  const commMo = hh?.totFare != null ? Math.round(hh.totFare / 12) : null;
  const totalMo = pmt0 + mgmtMo + ratesRentMo + (commMo || 0);

  const commLabel = hh ? `返${hh.a.dest}` : "通勤";
  const commSub = commMo != null ? `${commLabel}（八達通年費 ÷ 12）` : "此線車費暫未有提供";

  els.hcResultsGrid.innerHTML = `
    <div class="hc-tile"><span>🏦 每月供款 (30年)</span><strong>HK$${pmt0.toLocaleString()}</strong><small>加息 +1% → $${pmt1.toLocaleString()} · +2% → $${pmt2.toLocaleString()}</small></div>
    <div class="hc-tile"><span>🏢 管理費 ＋ 差餉地租*</span><strong>HK$${(mgmtMo + ratesRentMo).toLocaleString()}</strong><small>管理費 $${mgmtMo.toLocaleString()} ＋ 差餉／地租估算 $${ratesRentMo.toLocaleString()}</small></div>
    <div class="hc-tile"><span>🚇 通勤月費*</span><strong>${commMo != null ? `HK$${commMo.toLocaleString()}` : "未有提供"}</strong><small>${esc(commSub)}</small></div>
    <div class="hc-tile total"><span>💰 每月總支出估算</span><strong>HK$${totalMo.toLocaleString()}</strong><small>未計大維修攤分及水電煤雜費</small></div>`;

  document.querySelectorAll(".hc-pill").forEach((b) => b.classList.toggle("active", Number(b.dataset.hcPrice) === priceWan));

  const ep = state.currentReport?.layers?.find((l) => l.id === "building_community")?.estate_profile;
  if (ep && ep.age_max >= 30) {
    els.hcRepairNote.className = "hc-repair-note";
    els.hcRepairNote.innerHTML = `⚠️ <strong>大維修緩衝提示（${esc(ep.name_tc)}樓齡約 ${ep.age_max} 年）</strong>：滿 30 年屋苑須留意強制驗樓（MBIS）及外牆大維修。香港業界常見參考每戶約 <strong>HK$3–15 萬</strong>（視乎法團基金與工程規模，亦有高有低），建議落訂前必向管理處問清實數。`;
  } else if (ep) {
    els.hcRepairNote.className = "hc-repair-note soft";
    els.hcRepairNote.innerHTML = `ℹ️ <strong>${esc(ep.name_tc)}</strong> 樓齡約 ${ep.age_min}–${ep.age_max} 年，短期強制驗樓壓力相對較低，仍建議核實屋苑維修基金結餘。`;
  } else {
    els.hcRepairNote.className = "hc-repair-note soft";
    els.hcRepairNote.innerHTML = `ℹ️ 未匹配公開屋苑樓齡；如屬舊樓，落訂前請預留大維修緩衝並查核百樓圖網。`;
  }
}

function buildFacingNoteHtml(layer) {
  const f = state.unitFacing || "unknown";
  const dens = layer.buildings_100m ?? state.currentReport?.osm_buildings_100m ?? null;
  const openWest = Boolean(layer.west_sun_exposed);
  if (f === "unknown") return `<div class="facing-note">揀選單位窗向，結合周邊密度（${dens != null ? `100m 約 ${dens} 幢` : "載入中"}）提示西斜與冬天採光。</div>`;
  if (f === "west") {
    return `<div class="facing-note warn">${openWest ? "🔥 高風險西斜：西面建築遮擋少，夏天 14:30–18:00 明顯曝曬，冷氣電費會較高（建議晴天下午實測）。" : "⚠️ 留意西斜：周邊有部分建築遮擋，高層開揚位仍易受下午太陽直曬，低層則視乎座距。"}</div>`;
  }
  if (f === "south") return `<div class="facing-note good">☀️ 傳統較理想座向：夏避西斜、冬有斜陽且通風較順${dens != null && dens >= 14 ? "（但周邊樓較密，低層要睇採光距）" : ""}。</div>`;
  if (f === "east") return `<div class="facing-note good">🌤️ 朝早有陽光、下午涼爽少西斜；但冬天午後室內或較快轉暗，留意衣物晾曬時間。</div>`;
  return `<div class="facing-note">❄️ 少西斜曝曬，但冬天較難入日照、相對易潮濕（回南天要靠抽濕機）。</div>`;
}

function buildLayerCardHtml(layer, num) {
  const isPro = layer.group === "pro";
  const icon = LAYER_ICONS[layer.id] || "📌";
  const lens = LENS_META[state.activeLens] || LENS_META.all;
  const lensCls = lens.focus.length ? (lens.focus.includes(layer.id) ? "lens-focus" : "lens-dim") : "";
  const metricsHtml = (layer.metrics || []).map((m) => `<div class="metric-box"><span>${esc(m.label)}</span><strong>${esc(m.value)}</strong></div>`).join("");
  let extra = "";

  if (layer.id === "amenities" && layer.recreation_livability) {
    const rec = layer.recreation_livability;
    extra += `<div class="rec-strip"><span>🏃 500m：${rec.rec_500m} 處</span><span>🌳 1km：${rec.rec_1000m} 處</span>${rec.ozp_green_ratio_pct != null ? `<span>綠化：${rec.ozp_green_ratio_pct}%</span>` : ""}</div>`;
  }
  if (layer.id === "school_family") extra += renderSchoolSelectorHtml(layer);
  if (layer.id === "environment") {
    const sev = layer.noise_severity || "pending";
    extra += `<div class="noise-meter" aria-label="噪音干擾等級">
      <span class="nm-step low ${sev === "low" ? "active" : ""}">🔇 低干擾</span>
      <span class="nm-step mid ${sev === "mid" ? "active" : ""}">🔊 中度留意</span>
      <span class="nm-step high ${sev === "high" ? "active" : ""}">🚨 高干擾風險</span>
    </div>`;
    const fOpts = [["unknown", "未定"], ["west", "向西／西北"], ["south", "向南／東南"], ["east", "向東"], ["north", "向北"]];
    extra += `<div class="facing-box">
      <div class="facing-lbl">🧭 單位座向（西斜／日照估算）：</div>
      <div class="facing-tabs">${fOpts.map(([k, lbl]) => `<button type="button" class="facing-tab ${state.unitFacing === k ? "active" : ""}" data-facing="${k}">${lbl}</button>`).join("")}</div>
      ${buildFacingNoteHtml(layer)}
    </div>`;
  }
  if (layer.id === "safety_slope") {
    const sItems = layer.slopes50?.items || [];
    if (sItems.length) extra += `<div class="slope-list">${sItems.map((s) => `<span class="slope-chip ${s.is_private ? "priv" : ""}">${esc(s.slope_no)} · ${s.dist_m ?? "--"}m · ${s.is_private ? "疑私坡" : "政府"}</span>`).join("")}</div>`;
  }
  if (layer.id === "medical" && layer.hospitals?.length > 1) {
    extra += `<div class="est-note">次近：${esc(layer.hospitals[1].name_tc)}（${layer.hospitals[1].drive_min}分）</div>`;
  }
  if (layer.id === "future") {
    const tpb = layer.tpb_apps || [], works = layer.projects || [];
    if (tpb.length) {
      extra += `<div class="works-list">${tpb.slice(0, 2).map((t) => `
        <div class="work-item tpb">
          <div class="work-item-head"><a class="work-title-link" href="https://www.ozp.tpb.gov.hk/" target="_blank" rel="noopener">📋 ${esc(t.case_no)}（${esc(t.type_tc)}）↗</a><span class="work-dept">${esc(t.decision)}</span></div>
          <div class="work-item-note">${esc(t.use_tc)}</div>
        </div>`).join("")}</div>`;
    }
    if (works.length) {
      extra += `<div class="works-list">${works.slice(0, 2).map(renderWorkItemHtml).join("")}</div>`;
      if (works.length > 2) extra += `<details class="more-works"><summary>其餘 ${works.length - 2} 項工程</summary><div class="works-list">${works.slice(2).map(renderWorkItemHtml).join("")}</div></details>`;
    }
  }
  if (layer.extra_note) extra += `<div class="est-note">🅿️ ${esc(layer.extra_note.replace("最近停車場：", ""))}</div>`;

  // Move prose explanation + basis inside collapsible drawer to cut surface words in half!
  const detailParts = [layer.explanation_tc, layer.basis_tc, layer.is_estimate ? "* 估算項目非實測。" : ""].filter(Boolean).join(" ");
  if (detailParts) extra += `<details class="basis-details"><summary>ⓘ 詳情與數據基準</summary><p>${esc(detailParts)}</p></details>`;

  return `<article class="layer-card ${isPro ? "pro-card" : ""} ${lensCls}" data-layer-id="${esc(layer.id)}">
    <div class="layer-head">
      <div class="layer-title-group"><span class="layer-num">${num}</span><span class="layer-icon">${icon}</span><h3>${esc(layer.title_tc)}</h3></div>
      <span class="badge badge-${esc(layer.level)}">${esc(layer.badge_tc)}</span>
    </div>
    <p class="layer-headline">${esc(layer.headline_tc)}</p>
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
  els.dailyLayersGrid.querySelectorAll("[data-sch-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeSchoolTab = btn.dataset.schTab;
      renderLayersOnly(report);
    });
  });
  els.dailyLayersGrid.querySelectorAll("[data-sch-local]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.schoolLocalOnly = !state.schoolLocalOnly;
      renderLayersOnly(report);
    });
  });
  els.dailyLayersGrid.querySelectorAll("[data-facing]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.unitFacing = btn.dataset.facing;
      renderLayersOnly(report);
    });
  });
  syncLayer1CommuteCard();
}

function applyLensUI() {
  document.querySelectorAll(".lens-pill").forEach((b) => b.classList.toggle("active", b.dataset.lens === state.activeLens));
  const meta = LENS_META[state.activeLens] || LENS_META.all;
  if (meta.note) { els.lensNote.textContent = meta.note; els.lensNote.classList.remove("hidden"); }
  else { els.lensNote.classList.add("hidden"); els.lensNote.textContent = ""; }
  if (state.currentReport) renderLayersOnly(state.currentReport);
}

// =====================================================================
// Checklist & Compare Dashboard (3-card Hero Strip + Decision PDF!)
// =====================================================================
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
    return `<label class="check-row ${isChk ? "checked" : ""}"><input type="checkbox" data-tag="${esc(it.tag)}" ${isChk ? "checked" : ""} /><div><span class="check-tag">${esc(it.tag)}</span><span class="check-q">${esc(it.q)}</span></div></label>`;
  }).join("");
  const syncCount = () => { els.checklistProgress.textContent = `${els.checklistItems.querySelectorAll("input:checked").length} / ${total}`; };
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
  els.slotALabel.textContent = state.slotA ? `A：${state.slotA.address.name_tc}` : "盤 A：未選";
  els.slotALabel.classList.toggle("filled", Boolean(state.slotA));
  els.slotBLabel.textContent = state.slotB ? `B：${state.slotB.address.name_tc}` : "盤 B：未選";
  els.slotBLabel.classList.toggle("filled", Boolean(state.slotB));
  els.openCompareNowBtn.disabled = cnt < 2;
  const inCompareView = els.compareView && !els.compareView.classList.contains("hidden");
  if (els.compareStrip) els.compareStrip.classList.toggle("hidden", cnt === 0 || inCompareView);
}

function showSingleView() {
  els.compareView.classList.add("hidden");
  if (state.currentReport) {
    els.emptyState.classList.add("hidden");
    els.reportView.classList.remove("hidden");
    updateCompareUI();
    requestAnimationFrame(() => recenterMap(16, false));
  } else {
    els.emptyState.classList.remove("hidden");
    els.reportView.classList.add("hidden");
    updateCompareUI();
  }
}

async function showCompareView() {
  els.emptyState.classList.add("hidden");
  els.reportView.classList.add("hidden");
  els.compareView.classList.remove("hidden");
  updateCompareUI();
  await renderCompareTable();
  requestAnimationFrame(() => initOrUpdateCompareMap());
  setTimeout(() => initOrUpdateCompareMap(), 220);
  els.compareView.scrollIntoView({ behavior: "smooth", block: "start" });
}

function getWorkPoint() {
  if (state.myOffice && state.hub1 === "OFFICE") {
    return { lat: state.myOffice.lat, lng: state.myOffice.lng, label: state.myOffice.name_tc };
  }
  const c = HUB_COORDS[state.hub1] || HUB_COORDS.CEN;
  return { lat: c[0], lng: c[1], label: c[2] };
}

function initOrUpdateCompareMap() {
  const A = state.slotA, B = state.slotB;
  const mapEl = document.getElementById("compareMap");
  if (!mapEl || !A || !B || els.compareView.classList.contains("hidden")) return;
  if (!state.compareMap) {
    state.compareMap = L.map("compareMap", {
      zoomControl: true, scrollWheelZoom: false, minZoom: 10, maxZoom: 17,
      maxBounds: [[22.12, 113.80], [22.58, 114.48]], maxBoundsViscosity: 0.7,
    }).setView([22.31, 114.17], 12);
    const landsdBase = L.tileLayer("https://mapapi.hkmapservice.gov.hk/gs/api/v1.0/xyz/basemap/WGS84/{z}/{x}/{y}.png", {
      maxZoom: 17, attribution: "© 香港特別行政區政府地政總署",
    });
    let fb = false;
    landsdBase.on("tileerror", () => {
      if (fb) return; fb = true;
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 17, attribution: "© OpenStreetMap" }).addTo(state.compareMap);
    });
    landsdBase.addTo(state.compareMap);
    L.tileLayer("https://mapapi.hkmapservice.gov.hk/gs/api/v1.0/xyz/label/hk/tc/WGS84/{z}/{x}/{y}.png", { maxZoom: 17, opacity: 0.9 }).addTo(state.compareMap);
    state.compareMapLayer = L.layerGroup().addTo(state.compareMap);
  }
  state.compareMap.invalidateSize({ animate: false });
  state.compareMapLayer.clearLayers();

  const pts = [];
  const aLL = [A.address.lat, A.address.lng], bLL = [B.address.lat, B.address.lng];
  const hhA = getHouseholdCommuteSync(A, state.hub1, state.hub2);
  const hhB = getHouseholdCommuteSync(B, state.hub1, state.hub2);
  const mtrA = (A.layers.find((l) => l.id === "traffic")?.nearest_mtr || [])[0];
  const mtrB = (B.layers.find((l) => l.id === "traffic")?.nearest_mtr || [])[0];

  const wp = getWorkPoint();
  const wLL = [wp.lat, wp.lng];
  L.polyline([aLL, wLL], { color: "#1d4ed8", weight: 2.5, dashArray: "6 6", opacity: 0.72 }).addTo(state.compareMapLayer);
  L.polyline([bLL, wLL], { color: "#d97706", weight: 2.5, dashArray: "6 6", opacity: 0.72 }).addTo(state.compareMapLayer);
  L.marker(wLL, { icon: L.divIcon({ className: "", html: `<div class="cmp-pin cmp-pin-off">🏢</div>`, iconSize: [32, 32], iconAnchor: [16, 16] }), zIndexOffset: 1000 })
    .bindPopup(`<strong>返工：${esc(wp.label)}</strong>`).addTo(state.compareMapLayer);
  pts.push(wLL);

  L.marker(aLL, { icon: L.divIcon({ className: "", html: `<div class="cmp-pin cmp-pin-a">A</div>`, iconSize: [34, 34], iconAnchor: [17, 17] }), zIndexOffset: 900 })
    .bindPopup(`<strong>盤 A：${esc(A.address.name_tc)}</strong>${mtrA ? `<br/>最近港鐵：${esc(mtrA.name_tc)} (${mtrA.walk_min}分)` : ""}${hhA ? `<br/>返${esc(wp.label)}：單程 ${hhA.a.one_way_min} 分` : ""}`)
    .addTo(state.compareMapLayer);
  L.marker(bLL, { icon: L.divIcon({ className: "", html: `<div class="cmp-pin cmp-pin-b">B</div>`, iconSize: [34, 34], iconAnchor: [17, 17] }), zIndexOffset: 900 })
    .bindPopup(`<strong>盤 B：${esc(B.address.name_tc)}</strong>${mtrB ? `<br/>最近港鐵：${esc(mtrB.name_tc)} (${mtrB.walk_min}分)` : ""}${hhB ? `<br/>返${esc(wp.label)}：單程 ${hhB.a.one_way_min} 分` : ""}`)
    .addTo(state.compareMapLayer);
  pts.push(aLL, bLL);

  if (pts.length >= 2) {
    state.compareMap.fitBounds(L.latLngBounds(pts), { padding: [42, 42], maxZoom: 14 });
  }
}

function openQuickPick(targetSlot = "B") {
  state.quickPickTarget = targetSlot;
  const other = targetSlot === "B" ? state.slotA : state.slotB;
  const otherName = other?.address?.name_tc || "另一盤";
  els.qpModalTitle.innerHTML = targetSlot === "B"
    ? `⚖️ 揀邊個盤同「<span id="qpSlotAName">${esc(otherName)}</span>」比？`
    : `⚖️ 更換盤 A（對比「<span id="qpSlotAName">${esc(otherName)}</span>」）`;
  els.qpInput.value = "";
  els.quickPickModal.classList.remove("hidden");
  els.qpInput.focus();
}

function buildComparePayload(A, B) {
  const gl = (r, id) => r.layers.find((l) => l.id === id) || {};
  const hhA = getHouseholdCommuteSync(A, state.hub1, state.hub2);
  const hhB = getHouseholdCommuteSync(B, state.hub1, state.hub2);
  const destLbl = hhA?.a?.dest || state.hub1;
  const commLbl = (state.showCompanion && hhA?.b) ? `${destLbl}+${hhA.b.dest}` : destLbl;

  const diffDays10 = (hhA && hhB) ? Math.round(Math.abs(hhA.totDays - hhB.totDays) * 10) : null;
  const fasterName = (hhA && hhB && hhA.totDays !== hhB.totDays) ? (hhA.totDays < hhB.totDays ? `盤 A 慳 ${diffDays10} 日` : `盤 B 慳 ${diffDays10} 日`) : "相若";
  const rfA = (A.red_flags || []).length, rfB = (B.red_flags || []).length;
  const fareDiff = (hhA?.totFare != null && hhB?.totFare != null) ? Math.abs(hhA.totFare - hhB.totFare) : null;
  const cheaperName = (fareDiff != null && fareDiff > 0) ? (hhA.totFare < hhB.totFare ? `盤 A 平 $${fareDiff.toLocaleString()}` : `盤 B 平 $${fareDiff.toLocaleString()}`) : "相若";

  const heroCards = [
    { label: "⏱️ 10 年通勤差", value: fasterName },
    { label: "🚩 紅旗數目", value: `A: ${rfA}  vs  B: ${rfB}` },
    { label: hhA?.a?.fare_note ? "💰 每年車費差（機鐵估算*）" : "💰 每年車費差", value: cheaperName },
  ];

  const estateFmt = (r) => {
    const ep = gl(r, "building_community").estate_profile;
    return ep ? `${ep.year_label_tc} · ${ep.scale_label_tc}` : "見百樓圖網／BMIS";
  };

  const defs = [
    { lbl: "🚩 紅旗數目", val: (r) => `${(r.red_flags || []).length} 個`, score: (r) => (r.red_flags || []).length, dir: "min", tag: "較少" },
    { lbl: "🏢 屋苑樓齡／規模", val: estateFmt, score: () => null },
    { lbl: `⏱️ 返${commLbl}年時間`, val: (r) => { const h = getHouseholdCommuteSync(r, state.hub1, state.hub2); return h ? `${h.totHrs}h（≈${h.totDays}日）` : "—"; }, score: (r) => getHouseholdCommuteSync(r, state.hub1, state.hub2)?.totHrs ?? null, dir: "min", tag: "較短" },
    { lbl: "💰 八達通年費", val: (r) => { const h = getHouseholdCommuteSync(r, state.hub1, state.hub2); return h?.totFare != null ? `HK$${h.totFare.toLocaleString()}` : "—"; }, score: (r) => getHouseholdCommuteSync(r, state.hub1, state.hub2)?.totFare ?? null, dir: "min", tag: "較平" },
    { lbl: "🥾 港鐵步程爬升", val: (r) => { const p = gl(r, "traffic").elevation_profile || {}; return p.source === "non_mtr_area" ? "非港鐵區" : (p.source === "csdi_3dpn" ? `${p.max_climb_m.toFixed(0)}m · 梯${p.stairs_count} · 蓋${p.covered_pct}%` : (p.max_climb_m != null ? `${p.max_climb_m.toFixed(0)}m` : "—")); }, score: (r) => (gl(r, "traffic").elevation_profile || {}).max_climb_m, dir: "min", tag: "較平" },
    { lbl: "🌳 500m 公共康樂", val: (r) => { const rec = gl(r, "amenities").recreation_livability || {}; return rec.rec_500m != null ? `${rec.rec_500m} 處（1km ${rec.rec_1000m}）` : "—"; }, score: (r) => (gl(r, "amenities").recreation_livability || {}).rec_500m ?? null, dir: "max", tag: "較多" },
    { lbl: "🅿️ 800m 車位／EV", val: (r) => { const cp = gl(r, "traffic").carparks || {}; return cp.available ? `${cp.count_800m} 個（${cp.ev_count_800m} EV）` : "—"; }, score: (r) => (gl(r, "traffic").carparks || {}).count_800m, dir: "max", tag: "較多" },
    { lbl: "🎓 小／中學校網", val: (r) => { const p = gl(r, "school_family").poa || {}; return p.net_code ? `小${p.net_code} / 中${p.secondary?.code || "—"}` : "—"; }, score: () => null },
    { lbl: "⛰️ 地面高程 (LiDAR)", val: (r) => { const s = gl(r, "safety_slope"); return s.elev_mpd != null ? `${s.elev_mpd} mPD` : "—"; }, score: () => null },
    { lbl: "⛰️ 50m 註冊斜坡", val: (r) => { const s = gl(r, "safety_slope").slopes50 || {}; return s.available ? `${s.count_50m} 幅（私${s.private_count}）` : "—"; }, score: (r) => (gl(r, "safety_slope").slopes50 || {}).private_count, dir: "min", tag: "私坡少" },
    { lbl: "🏥 最近急症室", val: (r) => { const h = (gl(r, "medical").hospitals || [])[0]; return h ? `${h.name_tc}（${h.drive_min}分）` : "—"; }, score: (r) => ((gl(r, "medical").hospitals || [])[0] || {}).drive_min, dir: "min", tag: "較近" },
    { lbl: "📋 250m 城規申請", val: (r) => `${(gl(r, "future").tpb_apps || []).length} 宗`, score: (r) => (gl(r, "future").tpb_apps || []).length, dir: "min", tag: "申請較少" },
    { lbl: "🏗️ 附近官方工程", val: (r) => `${(gl(r, "future").projects || []).length} 項`, score: () => null },
  ];

  const rows = defs.map((d) => {
    const sA = d.score(A), sB = d.score(B);
    let diffA = false, diffB = false;
    if (typeof sA === "number" && typeof sB === "number" && sA !== sB) {
      if (d.dir === "min") { diffA = sA < sB; diffB = sB < sA; } else { diffA = sA > sB; diffB = sB > sA; }
    }
    return { lbl: d.lbl, valA: d.val(A), valB: d.val(B), diffA, diffB, tag: d.tag || "" };
  });
  return { commLbl, heroCards, rows, fareNote: hhA?.a?.fare_note || null, feederNote: hhA?.a?.feeder_note || null };
}

async function renderCompareTable() {
  const A = state.slotA, B = state.slotB;
  if (!A || !B) {
    els.compareHeroStrip.innerHTML = "";
    els.compareSlotCards.innerHTML = "";
    els.compareDetailsGrid.innerHTML = "";
    els.compareTableWrap.innerHTML = `<p class="muted">請先揀兩個地址作為盤 A 及盤 B。</p>`;
    return;
  }
  if (state.myOffice) {
    await Promise.all([getOfficeCommuteFor(A), getOfficeCommuteFor(B)]);
    els.cmpOfficeInput.value = state.myOffice.name_tc;
    els.cmpOfficeClearBtn.classList.remove("hidden");
  } else {
    els.cmpOfficeInput.value = "";
    els.cmpOfficeClearBtn.classList.add("hidden");
  }
  const hubsA = (A.layers.find((l) => l.id === "traffic")?.commute_hubs) || [];
  els.compareHubSelect.innerHTML = (state.myOffice ? `<option value="OFFICE" ${state.hub1 === "OFFICE" ? "selected" : ""}>🏢 公司：${esc(state.myOffice.name_tc)}</option>` : "") +
    hubsA.map((x) => `<option value="${x.dest_code}" ${x.dest_code === state.hub1 ? "selected" : ""}>返${esc(x.dest)}</option>`).join("");

  const { commLbl, heroCards, rows, fareNote, feederNote } = buildComparePayload(A, B);
  const subNotes = [`返工基準：${commLbl}（240 日／年，中性差異唔計總分）`];
  if (feederNote) subNotes.push(feederNote);
  if (fareNote) subNotes.push(fareNote);
  els.compareCommuteSub.textContent = subNotes.join(" · ");
  els.compareHeroStrip.innerHTML = heroCards.map((c) => `<div class="ch-card"><span>${esc(c.label)}</span><strong>${esc(c.value)}</strong></div>`).join("");

  // Dual Slot Summary Cards
  const slotCard = (sl, key) => {
    const ep = sl.layers.find((l) => l.id === "building_community")?.estate_profile;
    const rfCnt = (sl.red_flags || []).length;
    return `<div class="cmp-slot-card ${key === "B" ? "slot-b" : ""}">
      <div class="cmp-slot-head">
        <div>
          <span class="dual-tag ${key === "A" ? "tag-a" : "tag-b"}">盤 ${key}</span>
          <h3 class="cmp-slot-name">${esc(sl.address.name_tc)}</h3>
          <div class="muted">${esc(sl.address.sub_tc || "香港")}</div>
        </div>
        <div class="cmp-slot-pills">
          ${ep ? `<span class="meta-pill">🏢 ${esc(ep.year_start === ep.year_end ? ep.year_start + "年" : ep.year_start + "–" + ep.year_end)} · ${ep.blocks ? ep.blocks + "座" : ""}</span>` : ""}
          <span class="badge ${rfCnt ? "badge-mid" : "badge-good"}">🚩 ${rfCnt} 個紅旗</span>
        </div>
      </div>
      <div class="cmp-slot-actions">
        <button type="button" class="ghost-btn-dark" data-cmp-open="${key}">睇完整報告</button>
        <button type="button" class="ghost-btn-dark" data-cmp-swap-slot="${key}">換盤 ${key}</button>
      </div>
    </div>`;
  };
  els.compareSlotCards.innerHTML = slotCard(A, "A") + slotCard(B, "B");
  els.compareSlotCards.querySelectorAll("[data-cmp-open]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.cmpOpen === "A" ? state.slotA : state.slotB;
      if (!target) return;
      renderReport(target);
      showSingleView();
      syncUrlFromReport(target);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });
  els.compareSlotCards.querySelectorAll("[data-cmp-swap-slot]").forEach((btn) => {
    btn.addEventListener("click", () => openQuickPick(btn.dataset.cmpSwapSlot));
  });

  const nameA = `盤 A：${A.address.name_tc}`, nameB = `盤 B：${B.address.name_tc}`;
  const body = rows.map((r) => `<tr>
    <td class="row-label">${esc(r.lbl)}</td>
    <td data-slot="A" data-slot-name="${esc(nameA)}" class="${r.diffA ? "diff-cell" : ""}">${esc(r.valA)}${r.diffA && r.tag ? `<span class="diff-tag">${esc(r.tag)}</span>` : ""}</td>
    <td data-slot="B" data-slot-name="${esc(nameB)}" class="${r.diffB ? "diff-cell" : ""}">${esc(r.valB)}${r.diffB && r.tag ? `<span class="diff-tag">${esc(r.tag)}</span>` : ""}</td>
  </tr>`).join("");
  els.compareTableWrap.innerHTML = `<table class="compare-table"><thead><tr><th>項目</th><th>${esc(nameA)}</th><th>${esc(nameB)}</th></tr></thead><tbody>${body}</tbody></table>`;

  // Side-by-side Red Flags & Persona Fit Details
  const detailCard = (sl, key) => {
    const rfs = sl.red_flags || [];
    const fit = sl.persona_fit || {};
    return `<section class="card cmp-detail-card ${key === "B" ? "slot-b" : ""}">
      <h3>${key === "A" ? "🔵" : "🟠"} 盤 ${key}：${esc(sl.address.name_tc)}</h3>
      <div class="cmp-detail-sub">🚩 紅旗一覽</div>
      <ul class="cmp-detail-list">${rfs.length ? rfs.map((rf) => `<li><strong>${esc(rf.title)}</strong> — ${esc(rf.text)}</li>`).join("") : `<li>✅ 公開數據暫未見明顯紅旗</li>`}</ul>
      <div class="cmp-detail-sub">✅ 較適合</div>
      <ul class="cmp-detail-list">${(fit.suitable_for || []).map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
      <div class="cmp-detail-sub">⚠️ 要三思</div>
      <ul class="cmp-detail-list">${(fit.think_twice_for || []).map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
    </section>`;
  };
  els.compareDetailsGrid.innerHTML = detailCard(A, "A") + detailCard(B, "B");
  els.cmpDisclaimerTc.textContent = A.disclaimer_tc;
  els.cmpDisclaimerEn.textContent = A.disclaimer_en;
}

async function runBattleCompare(locA, locB) {
  clearError();
  els.loadingBanner.classList.remove("hidden");
  try {
    const [rA, rB] = await Promise.all([
      fetchReportData(locA.lat, locA.lng, locA.name_tc, locA.sub_tc || ""),
      fetchReportData(locB.lat, locB.lng, locB.name_tc, locB.sub_tc || ""),
    ]);
    state.slotA = rA; state.slotB = rB;
    state.currentReport = rA;
    renderReport(rA);
    await showCompareView();
    try { window.history.replaceState(null, "", buildCompareShareUrl()); } catch {}
  } catch (err) {
    showError(`對比載入失敗：${err.message}`);
  } finally {
    els.loadingBanner.classList.add("hidden");
  }
}

// =====================================================================
// Main Report Renderer
// =====================================================================
function renderSources(sources) {
  els.sourcesList.innerHTML = (sources || []).map((s) => {
    if (s && typeof s === "object") {
      const u = safeUrl(s.url);
      return u ? `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(s.label)} ↗</a></li>` : `<li>${esc(s.label)}</li>`;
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
  els.repMpd.textContent = `⛰️ ${groundMpd != null ? groundMpd + " mPD" : "--"}`;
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
  // Auto-suggest neutral management fee $/sqft by estate type/age unless manually edited
  if (!state.costPrefs.mgmtManual && els.hcMgmt) {
    const ep = report.layers.find((l) => l.id === "building_community")?.estate_profile;
    let sug = 3.8;
    if (ep) sug = (ep.type_tc === "公屋" || ep.type_tc === "居屋" || ep.type_tc === "租置公屋") ? 2.0 : (ep.age_max >= 30 ? 3.2 : 4.8);
    els.hcMgmt.value = String(sug);
  }
  if (els.hcPrice) els.hcPrice.value = String(state.costPrefs.price);
  if (els.hcArea) els.hcArea.value = String(state.costPrefs.area);
  if (els.hcLtv) els.hcLtv.value = String(state.costPrefs.ltv);
  if (els.hcRate) els.hcRate.value = String(state.costPrefs.rate);
  renderLayersOnly(report);
  renderAnnualCommute(trafficLayer);
  renderElevationChart(trafficLayer, groundMpd);
  renderHoldingCost();

  const ty = report.ten_years_prompt || {};
  els.tenYearsTitle.textContent = ty.title_tc || "十年後嘅你，仲啱住嗎？";
  els.tenYearsText.textContent = ty.text_tc || "";

  els.viewingScheduleBar.textContent = `🕒 ${report.viewing_schedule_tc || "平日早晚及下午 3–5 時睇樓"}`;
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
    if (ap.bus_stops_300m != null) {
      const l1 = report.layers.find((l) => l.id === "traffic");
      if (l1 && !l1.is_non_mtr) {
        const bm = (l1.metrics || []).find((x) => x.label.includes("巴士"));
        if (bm && bm.value === "背景補充中…") bm.value = `300m 約 ${ap.bus_stops_300m} 個巴士站*`;
      }
    }
    const l2 = report.layers.find((l) => l.id === "amenities");
    if (l2) { l2.essentials_300m = ap.essentials_300m; const m = (l2.metrics || []).find((x) => x.label.includes("商圈") || x.label.includes("補給") || x.label.includes("300m") || x.label.includes("500m")); if (m) m.value = ap.essentials_label; }
    if (ap.buildings_100m != null) report.osm_buildings_100m = ap.buildings_100m;
    const l5 = report.layers.find((l) => l.id === "building_community");
    if (l5) { const dl = ap.buildings_100m >= 14 ? "高密度" : (ap.buildings_100m >= 7 ? "中等密度" : "低／中密度"); const m = (l5.metrics || []).find((x) => x.label.includes("密度")); if (m) m.value = `${ap.buildings_100m} 幢（${dl}）`; }
    const l7 = report.layers.find((l) => l.id === "medical");
    if (l7 && ap.clinics_hospitals?.length) { const m = (l7.metrics || []).find((x) => x.label.includes("診所")); if (m) m.value = `${ap.clinics_hospitals[0].name}（${ap.clinics_hospitals[0].dist_m}m）`; }
    report.map_context.facilities.kindergartens = ap.kindergartens || [];
    report.map_context.facilities.clinics_hospitals = ap.clinics_hospitals || [];
    renderOsmMapPins(report.map_context.facilities);
  }
  if (patch.viewing_schedule_tc) { report.viewing_schedule_tc = patch.viewing_schedule_tc; els.viewingScheduleBar.textContent = `🕒 ${patch.viewing_schedule_tc}`; }
  if ((patch.stress_score || 0) >= 4 && !report.red_flags.some((r) => r.title.includes("噪音"))) {
    report.red_flags.unshift({ tone: "high", title: "噪音／空氣壓力偏高*", text: patch.environment_layer.headline_tc });
    report.red_flags = report.red_flags.slice(0, 4);
    els.redFlagsCard.classList.remove("clean");
    els.redFlagsList.innerHTML = report.red_flags.map((rf) => `<div class="rf-item tone-${esc(rf.tone)}"><strong>${esc(rf.title)}</strong><span>${esc(rf.text)}</span></div>`).join("");
  }
  renderLayersOnly(report);
}

// =====================================================================
// URL Sync & Loading
// =====================================================================
function syncUrlFromReport(report) {
  if (!report?.address) return;
  const p = new URLSearchParams();
  p.set("lat", String(report.address.lat)); p.set("lng", String(report.address.lng)); p.set("name", report.address.name_tc || "");
  if (report.address.sub_tc) p.set("sub", report.address.sub_tc);
  if (state.hub1 && state.hub1 !== "CEN") p.set("hub1", state.hub1);
  if (state.showCompanion && state.hub2) p.set("hub2", state.hub2);
  if (state.myOffice) { p.set("off_lat", String(state.myOffice.lat)); p.set("off_lng", String(state.myOffice.lng)); p.set("off_name", state.myOffice.name_tc); }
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
  if (state.showCompanion && state.hub2) p.set("hub2", state.hub2);
  if (state.myOffice) { p.set("off_lat", String(state.myOffice.lat)); p.set("off_lng", String(state.myOffice.lng)); p.set("off_name", state.myOffice.name_tc); }
  return `${window.location.origin}${window.location.pathname}?${p.toString()}`;
}

async function copyTextWithFeedback(text, btn, okLabel) {
  const old = btn.textContent;
  try { if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text); else window.prompt("複製以下內容：", text); }
  catch { window.prompt("複製以下內容：", text); }
  btn.textContent = okLabel; showToast(okLabel);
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
    const patch = useClient ? await clientEnrichOsm(lat, lng) : await fetch(`/api/osm?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`).then((r) => r.ok ? r.json() : null);
    if (patch) applyOsmPatch(report, patch, seq);
  } catch {}
}

async function loadReport(lat, lng, name, sub, { scroll = true, updateUrl = true } = {}) {
  clearError();
  const seq = ++state.loadSeq;
  els.compareView.classList.add("hidden");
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
  if (p.get("off_lat") && p.get("off_lng") && p.get("off_name")) {
    state.myOffice = { lat: Number(p.get("off_lat")), lng: Number(p.get("off_lng")), name_tc: p.get("off_name") };
    try { localStorage.setItem("hkhr_my_office", JSON.stringify(state.myOffice)); } catch {}
    if (!p.get("hub1")) state.hub1 = "OFFICE";
  } else if (state.myOffice && !p.get("hub1")) {
    state.hub1 = "OFFICE";
  }
  if (p.get("hub1")) state.hub1 = p.get("hub1").toUpperCase();
  if (p.get("hub2")) { state.hub2 = p.get("hub2").toUpperCase(); state.showCompanion = true; els.hub2Wrap.classList.remove("hidden"); els.hubSelectRow.classList.remove("single-default"); els.toggleCompanionBtn.textContent = "− 單人"; }
  const inHk = (la, lo) => Number.isFinite(la) && Number.isFinite(lo) && la >= 22.14 && la <= 22.58 && lo >= 113.81 && lo <= 114.45;
  if (p.get("compare") === "1") {
    const aLat = Number(p.get("a_lat")), aLng = Number(p.get("a_lng"));
    const bLat = Number(p.get("b_lat")), bLng = Number(p.get("b_lng"));
    if (inHk(aLat, aLng) && inHk(bLat, bLng)) {
      await runBattleCompare(
        { lat: aLat, lng: aLng, name_tc: p.get("a_name") || "盤 A", sub_tc: p.get("a_sub") || "" },
        { lat: bLat, lng: bLng, name_tc: p.get("b_name") || "盤 B", sub_tc: p.get("b_sub") || "" }
      );
      return;
    }
  }
  const lat = Number(p.get("lat")), lng = Number(p.get("lng"));
  if (p.has("lat") && p.has("lng") && inHk(lat, lng)) {
    const name = p.get("name") || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    els.searchInput.value = name;
    els.searchClearBtn.classList.remove("hidden");
    await loadReport(lat, lng, name, p.get("sub") || "", { scroll: false, updateUrl: false });
  }
}

// =====================================================================
// Event Bindings
// =====================================================================
// Hero Mode Switcher
els.modeSingleBtn.addEventListener("click", () => {
  els.modeSingleBtn.classList.add("active"); els.modeCompareBtn.classList.remove("active");
  els.singleSearchPanel.classList.remove("hidden"); els.dualComparePanel.classList.add("hidden");
});
els.modeCompareBtn.addEventListener("click", () => {
  els.modeCompareBtn.classList.add("active"); els.modeSingleBtn.classList.remove("active");
  els.dualComparePanel.classList.remove("hidden"); els.singleSearchPanel.classList.add("hidden");
});

// Single search autocomplete
wireAutocomplete(els.searchShell, els.searchInput, els.searchDropdown, (c) => {
  els.searchClearBtn.classList.remove("hidden");
  loadReport(c.lat, c.lng, c.name_tc, c.sub_tc || "");
});
els.searchInput.addEventListener("input", () => els.searchClearBtn.classList.toggle("hidden", !els.searchInput.value));
els.searchClearBtn.addEventListener("click", () => { els.searchInput.value = ""; els.searchClearBtn.classList.add("hidden"); els.searchInput.focus(); });
document.querySelectorAll(".preset-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    els.searchInput.value = chip.dataset.name; els.searchClearBtn.classList.remove("hidden");
    loadReport(Number(chip.dataset.lat), Number(chip.dataset.lng), chip.dataset.name, chip.dataset.sub || "");
  });
});

// Dual launcher autocomplete + Battle Presets
wireAutocomplete(els.dualShellA, els.dualInputA, els.dualDropA, (c) => { state.dualPickA = c; });
wireAutocomplete(els.dualShellB, els.dualInputB, els.dualDropB, (c) => { state.dualPickB = c; });
els.launchBattleBtn.addEventListener("click", () => {
  if (!state.dualPickA || !state.dualPickB) { showToast("請先喺盤 A 同盤 B 各揀一個地址"); return; }
  runBattleCompare(state.dualPickA, state.dualPickB);
});
document.querySelectorAll(".battle-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const [aLa, aLo, aNm, aSb] = chip.dataset.a.split(",");
    const [bLa, bLo, bNm, bSb] = chip.dataset.b.split(",");
    runBattleCompare({ lat: +aLa, lng: +aLo, name_tc: aNm, sub_tc: aSb }, { lat: +bLa, lng: +bLo, name_tc: bNm, sub_tc: bSb });
  });
});

// Custom Office setter
wireAutocomplete(els.officeShell, els.officeInput, els.officeDropdown, async (c) => {
  state.myOffice = { lat: c.lat, lng: c.lng, name_tc: c.name_tc };
  state.hub1 = "OFFICE";
  try { localStorage.setItem("hkhr_my_office", JSON.stringify(state.myOffice)); } catch {}
  showToast(`🏢 已設定公司：${c.name_tc}`);
  const tr = state.currentReport?.layers?.find((l) => l.id === "traffic");
  if (tr) { await renderAnnualCommute(tr); syncUrlFromReport(state.currentReport); }
});
els.officeClearBtn.addEventListener("click", async () => {
  state.myOffice = null; state.hub1 = "CEN"; els.officeInput.value = ""; els.officeClearBtn.classList.add("hidden");
  try { localStorage.removeItem("hkhr_my_office"); } catch {}
  const tr = state.currentReport?.layers?.find((l) => l.id === "traffic");
  if (tr) { await renderAnnualCommute(tr); syncUrlFromReport(state.currentReport); }
});

// Companion toggle (optional, hidden by default!)
els.toggleCompanionBtn.addEventListener("click", () => {
  state.showCompanion = !state.showCompanion;
  els.hub2Wrap.classList.toggle("hidden", !state.showCompanion);
  els.hubSelectRow.classList.toggle("single-default", !state.showCompanion);
  els.toggleCompanionBtn.textContent = state.showCompanion ? "− 單人" : "+ 同行者";
  if (!state.showCompanion) state.hub2 = "";
  const tr = state.currentReport?.layers?.find((l) => l.id === "traffic");
  if (tr) { renderAnnualCommute(tr); syncUrlFromReport(state.currentReport); }
});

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

// Quick-pick A/B modal (from "⚖️ 搵個盤同佢比" or "換盤 A/B")
els.quickCompareThisBtn.addEventListener("click", () => {
  if (!state.currentReport) return;
  state.slotA = state.currentReport; updateCompareUI();
  openQuickPick("B");
});
els.closeQpBtn.addEventListener("click", () => els.quickPickModal.classList.add("hidden"));
els.quickPickModal.addEventListener("click", (e) => { if (e.target === els.quickPickModal) els.quickPickModal.classList.add("hidden"); });
const handleQuickPick = (c) => {
  els.quickPickModal.classList.add("hidden");
  if (state.quickPickTarget === "A" && state.slotB) runBattleCompare(c, state.slotB.address);
  else if (state.slotA) runBattleCompare(state.slotA.address, c);
};
wireAutocomplete(els.qpShell, els.qpInput, els.qpDropdown, handleQuickPick);
document.querySelectorAll(".qp-chip").forEach((chip) => {
  chip.addEventListener("click", () => handleQuickPick({ lat: +chip.dataset.lat, lng: +chip.dataset.lng, name_tc: chip.dataset.name, sub_tc: chip.dataset.sub }));
});

// Compare View inline office & hub controls
wireAutocomplete(els.cmpOfficeShell, els.cmpOfficeInput, els.cmpOfficeDropdown, async (c) => {
  state.myOffice = { lat: c.lat, lng: c.lng, name_tc: c.name_tc };
  state.hub1 = "OFFICE";
  try { localStorage.setItem("hkhr_my_office", JSON.stringify(state.myOffice)); } catch {}
  showToast(`🏢 已設定公司：${c.name_tc}`);
  await renderCompareTable();
  initOrUpdateCompareMap();
  try { window.history.replaceState(null, "", buildCompareShareUrl()); } catch {}
  const tr = state.currentReport?.layers?.find((l) => l.id === "traffic");
  if (tr) renderAnnualCommute(tr);
});
els.cmpOfficeClearBtn.addEventListener("click", async () => {
  state.myOffice = null; state.hub1 = "CEN";
  els.cmpOfficeInput.value = ""; els.cmpOfficeClearBtn.classList.add("hidden");
  els.officeInput.value = ""; els.officeClearBtn.classList.add("hidden");
  try { localStorage.removeItem("hkhr_my_office"); } catch {}
  await renderCompareTable();
  initOrUpdateCompareMap();
  try { window.history.replaceState(null, "", buildCompareShareUrl()); } catch {}
  const tr = state.currentReport?.layers?.find((l) => l.id === "traffic");
  if (tr) renderAnnualCommute(tr);
});
els.compareHubSelect.addEventListener("change", async () => {
  state.hub1 = els.compareHubSelect.value;
  await renderCompareTable();
  initOrUpdateCompareMap();
  try { window.history.replaceState(null, "", buildCompareShareUrl()); } catch {}
  const tr = state.currentReport?.layers?.find((l) => l.id === "traffic");
  if (tr) renderAnnualCommute(tr);
});
els.fitCompareMapBtn.addEventListener("click", () => initOrUpdateCompareMap());

document.querySelectorAll(".lens-pill").forEach((btn) => btn.addEventListener("click", () => { state.activeLens = btn.dataset.lens; applyLensUI(); }));
document.querySelectorAll(".fac-chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    const k = btn.dataset.layer; state.visibleFac[k] = !state.visibleFac[k];
    btn.classList.toggle("active", state.visibleFac[k]);
    if (state.map && state.facGroups[k]) { if (state.visibleFac[k]) state.facGroups[k].addTo(state.map); else state.map.removeLayer(state.facGroups[k]); }
  });
});
els.recenterMapBtn.addEventListener("click", () => recenterMap(16, true));
els.expandMapBtn.addEventListener("click", () => {
  const isFull = els.heroMapCard.classList.toggle("map-fullscreen");
  els.expandMapBtn.textContent = isFull ? "縮小" : "⛶ 全螢幕";
  setTimeout(() => { if (state.map) state.map.invalidateSize(); }, 140);
});

els.shareLinkBtn.addEventListener("click", () => { if (state.currentReport) syncUrlFromReport(state.currentReport); copyTextWithFeedback(window.location.href, els.shareLinkBtn, "✅ 連結已複製"); });
els.shareCompareBtn.addEventListener("click", () => copyTextWithFeedback(buildCompareShareUrl(), els.shareCompareBtn, "✅ 對比連結已複製"));
els.copyAaBtn.addEventListener("click", () => { if (state.currentReport?.aa_script_tc) copyTextWithFeedback(state.currentReport.aa_script_tc, els.copyAaBtn, "✅ 已複製問 AA"); });

els.openCompareNowBtn.addEventListener("click", async () => { await showCompareView(); });
els.headerCompareBtn.addEventListener("click", async () => {
  if (state.slotA && state.slotB) await showCompareView();
  else { els.modeCompareBtn.click(); window.scrollTo({ top: 0, behavior: "smooth" }); }
});
els.backToSingleBtn.addEventListener("click", () => showSingleView());
els.swapCompareBtn.addEventListener("click", async () => {
  if (!state.slotA || !state.slotB) return;
  const tmp = state.slotA; state.slotA = state.slotB; state.slotB = tmp;
  updateCompareUI();
  await renderCompareTable();
  initOrUpdateCompareMap();
  try { window.history.replaceState(null, "", buildCompareShareUrl()); } catch {}
  showToast("🔄 已互換盤 A / 盤 B");
});
els.clearCompareBtn.addEventListener("click", () => {
  state.slotA = null; state.slotB = null;
  showSingleView();
  showToast("已清空對比");
});

els.downloadPdfBtn.addEventListener("click", async () => {
  if (!state.currentReport) return;
  const old = els.downloadPdfBtn.textContent;
  els.downloadPdfBtn.disabled = true; els.downloadPdfBtn.textContent = "製作中…";
  try {
    if (state.myOffice) await getOfficeCommuteFor(state.currentReport);
    const hh = getHouseholdCommuteSync(state.currentReport, state.hub1, state.hub2);
    await downloadHomeReportPdf(state.currentReport, { commute: hh ? hh.a : null });
    showToast("✅ 已下載睇樓紙 PDF");
  } catch (err) { showError(`PDF 失敗：${err.message}`); }
  finally { els.downloadPdfBtn.disabled = false; els.downloadPdfBtn.textContent = old; }
});

els.downloadComparePdfBtn.addEventListener("click", async () => {
  if (!state.slotA || !state.slotB) return;
  const old = els.downloadComparePdfBtn.textContent;
  els.downloadComparePdfBtn.disabled = true; els.downloadComparePdfBtn.textContent = "製作中…";
  try {
    if (state.myOffice) await Promise.all([getOfficeCommuteFor(state.slotA), getOfficeCommuteFor(state.slotB)]);
    const payload = buildComparePayload(state.slotA, state.slotB);
    await downloadComparePdf(state.slotA, state.slotB, { commuteLabel: payload.commLbl, heroCards: payload.heroCards, rows: payload.rows });
    showToast("✅ 已下載對決紙 PDF");
  } catch (err) { showError(`對決 PDF 失敗：${err.message}`); }
  finally { els.downloadComparePdfBtn.disabled = false; els.downloadComparePdfBtn.textContent = old; }
});

// Feature B: Holding Cost Calculator live bindings
const saveCostPrefs = () => {
  state.costPrefs.price = Number(els.hcPrice.value) || 600;
  state.costPrefs.area = Number(els.hcArea.value) || 450;
  state.costPrefs.ltv = Number(els.hcLtv.value) || 0.7;
  state.costPrefs.rate = Number(els.hcRate.value) || 3.5;
  try { localStorage.setItem("hkhr_cost_prefs", JSON.stringify({ price: state.costPrefs.price, area: state.costPrefs.area, ltv: state.costPrefs.ltv, rate: state.costPrefs.rate })); } catch {}
  renderHoldingCost();
};
[els.hcPrice, els.hcArea, els.hcLtv, els.hcRate].forEach((el) => {
  if (el) el.addEventListener("input", saveCostPrefs);
  if (el) el.addEventListener("change", saveCostPrefs);
});
if (els.hcMgmt) els.hcMgmt.addEventListener("input", () => { state.costPrefs.mgmtManual = true; renderHoldingCost(); });
document.querySelectorAll(".hc-pill").forEach((b) => {
  b.addEventListener("click", () => {
    els.hcPrice.value = b.dataset.hcPrice;
    saveCostPrefs();
  });
});

initFromUrl();
