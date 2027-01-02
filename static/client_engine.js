/**
 * Pure-Browser Client Engine for HK Home Blind-Spot Radar (v3 — Features A–L)
 * Runs 100% standalone on GitHub Pages with ZERO backend server using CORS-enabled HK open data:
 *   - LiDAR / 2D Pluvial / Climate / DSD datasets from https://hinchiu318.github.io/hk-flood-3d/data/
 *   - Local static ./data/hk_future_projects.json & ./data/mtr_fares.json
 *   - LandsD GeoInfo Map, GovHK ALS, CSDI EDB POA, CSDI CEDD 50m Slopes
 *   - TPB OZP_PLAN_CSDI + official ZONE.json ZIP decoded in-browser via DecompressionStream("deflate-raw")
 *   - TD Car Park Info & Vacancy API, HA Live A&E API, OSM Overpass API
 */

const FLOOD_CDN = "https://hinchiu318.github.io/hk-flood-3d/data";
const HK_BOUNDS = [113.82, 22.15, 114.44, 22.57]; // [w, s, e, n]

const DISCLAIMER_TC =
  "本報告只用公開數據，僅供教育及初步篩選參考，並非專業工程意見，亦不構成物業買賣、保險承保或按揭估價建議。";
const DISCLAIMER_EN =
  "This report uses public open data only and is provided solely for educational and preliminary screening reference. It is not professional engineering advice and does not constitute property transaction, insurance underwriting, or mortgage valuation advice.";
const FLOOD_MAP_BASIS_TC =
  "水浸圖層基準：地政總署 35m LiDAR DTM 沿岸風暴潮連通門檻（對照 50／200 年一遇參考潮位）＋ hk-flood-3d Bates (2010) 2D 暴雨模擬（渠務署 SDM 4 區 200／50 年 1 小時雨量、現況 MHHW 尾水，並非個別樓宇認證）。";
const AE_BASIS_TC =
  "醫療數據基準：醫管局公開 API（aedwtdata2-tc.json，約每 15 分鐘更新）第 3 及 4–5 類輪候中位數；車程由醫院官方座標按直線 × 1.32 道路系數估算（過海加 12 分鐘緩衝），只作一般參考，緊急情況請致電 999。";
const WALK_BASIS_TC =
  "地政總署 3D 行人網絡路線搜尋 API (CSDI 3D Pedestrian Network / Walkin' HK)：採用建議路線（travelMode=3，優先有蓋商場／天橋／扶手電梯）及無障礙路線（travelMode=2，升降機／斜道），並扣除機械扶手電梯與升降機垂直高度以計算真實室外爬升；偏遠離島無 3D 網覆蓋時自動回退至 LiDAR 裸地估算。";
const CSDI_PED_ROUTE_URL = "https://mapapi.hkmapservice.gov.hk/PedRoute/NAServer/route/solve";

const GOV_PREFIXES = [
  "HYD", "CEDD", "ASD", "DSD", "WSD", "HD", "LCSD", "AFCD", "EMSD",
  "LD", "GOV", "FEHD", "GPA", "TD", "EPD", "MD", "CAD", "BD", "ARCH",
  "HKP", "FSD", "HA", "MTR", "KCRC",
];
const TIDE_ZONE_ID_TO_KEY = { 1: "npqb", 2: "tpk", 3: "tbt", 4: "taio" };

// --- Coordinate math ---
function hk80ToWgs84(E, N) {
  const N0 = 819069.8, E0 = 836694.05;
  const phi0 = (22.312133333333334 * Math.PI) / 180;
  const lam0 = (114.17855555555556 * Math.PI) / 180;
  const a = 6378388.0, f = 1 / 297.0, e2 = 2 * f - f * f;
  const A0 = 1 - e2 / 4 - (3 * e2 * e2) / 64;
  const A2 = (3 / 8) * (e2 + (e2 * e2) / 4);
  const A4 = (15 / 256) * e2 * e2;
  const arc = (p) => a * (A0 * p - A2 * Math.sin(2 * p) + A4 * Math.sin(4 * p));
  const Mp = N - N0 + arc(phi0);
  let phi = Mp / (a * A0);
  for (let i = 0; i < 5; i++) phi += (Mp - arc(phi)) / (a * (A0 - 2 * A2 * Math.cos(2 * phi) + 4 * A4 * Math.cos(4 * phi)));
  const sp = Math.sin(phi), cp = Math.cos(phi), tp = Math.tan(phi);
  const nu = a / Math.sqrt(1 - e2 * sp * sp);
  const rho = (a * (1 - e2)) / Math.pow(1 - e2 * sp * sp, 1.5);
  const psi = nu / rho, dE = E - E0, x = dE / nu;
  const latHk = phi - (tp / rho) * ((dE * x) / 2) * (1 - ((x * x) / 12) * (4 * psi * psi + psi - tp * tp));
  const lonHk = lam0 + (x / cp) * (1 - ((x * x) / 6) * (psi + 2 * tp * tp) + (Math.pow(x, 4) / 120) * (-4 * Math.pow(psi, 3) * (1 - 6 * tp * tp) + psi * psi * (9 - 68 * tp * tp) + 72 * psi * tp * tp + 24 * Math.pow(tp, 4)));
  return [(latHk * 180) / Math.PI - 5.5 / 3600, (lonHk * 180) / Math.PI + 8.8 / 3600];
}

function wgs84ToHk80(lat, lng) {
  const latHk = ((lat + 5.5 / 3600) * Math.PI) / 180;
  const lonHk = ((lng - 8.8 / 3600) * Math.PI) / 180;
  const N0 = 819069.8, E0 = 836694.05;
  const phi0 = (22.312133333333334 * Math.PI) / 180;
  const lam0 = (114.17855555555556 * Math.PI) / 180;
  const a = 6378388.0, f = 1 / 297.0, e2 = 2 * f - f * f;
  const A0 = 1 - e2 / 4 - (3 * e2 * e2) / 64;
  const A2 = (3 / 8) * (e2 + (e2 * e2) / 4);
  const A4 = (15 / 256) * e2 * e2;
  const arc = (p) => a * (A0 * p - A2 * Math.sin(2 * p) + A4 * Math.sin(4 * p));
  const sp = Math.sin(latHk), cp = Math.cos(latHk), tp = Math.tan(latHk);
  const nu = a / Math.sqrt(1 - e2 * sp * sp);
  const rho = (a * (1 - e2)) / Math.pow(1 - e2 * sp * sp, 1.5);
  const psi = nu / rho, w = lonHk - lam0;
  const northing = N0 + (arc(latHk) - arc(phi0)) + (nu * sp * w * w * cp) / 2 + (nu * sp * Math.pow(w, 4) * Math.pow(cp, 3) * (4 * psi * psi + psi - tp * tp)) / 24;
  const easting = E0 + nu * w * cp + (nu * Math.pow(w, 3) * Math.pow(cp, 3) * (psi - tp * tp)) / 6 + (nu * Math.pow(w, 5) * Math.pow(cp, 5) * (-4 * Math.pow(psi, 3) * (1 - 6 * tp * tp) + psi * psi * (1 + 8 * tp * tp) - 2 * psi * tp * tp + Math.pow(tp, 4))) / 120;
  return [easting, northing];
}

function inHK(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= 22.14 && lat <= 22.58 && lng >= 113.81 && lng <= 114.45;
}
function haversineM(a, b, c, d) {
  const R = 6371000, p1 = (a * Math.PI) / 180, p2 = (c * Math.PI) / 180;
  const dp = ((c - a) * Math.PI) / 180, dl = ((d - b) * Math.PI) / 180;
  const x = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}
const haversineKm = (a, b, c, d) => haversineM(a, b, c, d) / 1000;

// --- Reference Data ---
const LOCAL_PLACES = [
  { name_tc: "太古城", sub_tc: "東區 · 主要屋苑", lat: 22.2869, lng: 114.2173 },
  { name_tc: "杏花邨", sub_tc: "東區 · 臨海屋苑", lat: 22.2772, lng: 114.2405 },
  { name_tc: "黃大仙中心／龍翔道", sub_tc: "黃大仙區 · 交通樞紐", lat: 22.3422, lng: 114.1938 },
  { name_tc: "西營盤高街", sub_tc: "中西區 · 半山斜坡社區", lat: 22.2830, lng: 114.1425 },
  { name_tc: "干德道（半山）", sub_tc: "中西區 · 半山區", lat: 22.2810, lng: 114.1490 },
  { name_tc: "康怡花園", sub_tc: "東區 · 主要屋苑", lat: 22.2845, lng: 114.2148 },
  { name_tc: "海怡半島", sub_tc: "南區 · 主要屋苑", lat: 22.2435, lng: 114.1489 },
  { name_tc: "黃埔花園", sub_tc: "九龍城區 · 主要屋苑", lat: 22.3046, lng: 114.1904 },
  { name_tc: "美孚新邨", sub_tc: "深水埗區 · 主要屋苑", lat: 22.3375, lng: 114.1394 },
  { name_tc: "麗港城", sub_tc: "觀塘區 · 主要屋苑", lat: 22.3055, lng: 114.2286 },
  { name_tc: "沙田第一城", sub_tc: "沙田區 · 主要屋苑", lat: 22.3863, lng: 114.2036 },
  { name_tc: "日出康城", sub_tc: "西貢區 · 主要屋苑", lat: 22.2956, lng: 114.2708 },
  { name_tc: "新都城", sub_tc: "西貢區 · 主要屋苑", lat: 22.3228, lng: 114.2584 },
  { name_tc: "將軍澳南", sub_tc: "西貢區 · 海濱社區", lat: 22.3055, lng: 114.2602 },
  { name_tc: "嘉湖山莊", sub_tc: "元朗區 · 天水圍", lat: 22.4567, lng: 114.0029 },
  { name_tc: "YOHO Midtown / 形點", sub_tc: "元朗區 · 主要屋苑", lat: 22.4449, lng: 114.0352 },
  { name_tc: "映灣園", sub_tc: "離島區 · 東涌", lat: 22.2932, lng: 113.9498 },
  { name_tc: "盈翠半島 / 青衣城", sub_tc: "葵青區 · 主要屋苑", lat: 22.3586, lng: 114.1079 },
  { name_tc: "荃灣西", sub_tc: "荃灣區 · 海濱社區", lat: 22.3688, lng: 114.1097 },
  { name_tc: "屯門市中心", sub_tc: "屯門區 · 市中心", lat: 22.3928, lng: 113.9769 },
  { name_tc: "大埔中心", sub_tc: "大埔區 · 主要屋苑", lat: 22.4519, lng: 114.1699 },
  { name_tc: "馬鞍山中心", sub_tc: "沙田區 · 馬鞍山", lat: 22.4244, lng: 114.2314 },
  { name_tc: "大澳", sub_tc: "離島區 · 低窪漁村", lat: 22.2547, lng: 113.8617 },
  { name_tc: "啟德", sub_tc: "九龍城區 · 新發展區", lat: 22.3270, lng: 114.2015 },
  { name_tc: "何文田", sub_tc: "九龍城區 · 住宅區", lat: 22.3155, lng: 114.1815 },
];

const MTR_STATIONS = {
  KET: ["堅尼地城", 22.2812, 114.1289], HKU: ["香港大學", 22.2840, 114.1356], SYP: ["西營盤", 22.2858, 114.1427], SHW: ["上環", 22.2867, 114.1517],
  CEN: ["中環", 22.2820, 114.1582], ADM: ["金鐘", 22.2790, 114.1646], WAC: ["灣仔", 22.2776, 114.1731], CAB: ["銅鑼灣", 22.2803, 114.1850],
  TIH: ["天后", 22.2827, 114.1917], FOH: ["炮台山", 22.2882, 114.1939], NOP: ["北角", 22.2908, 114.2007], QUB: ["鰂魚涌", 22.2879, 114.2098],
  TAK: ["太古", 22.2846, 114.2165], SWH: ["西灣河", 22.2821, 114.2220], SKW: ["筲箕灣", 22.2790, 114.2292], HFC: ["杏花邨", 22.2768, 114.2397],
  CHW: ["柴灣", 22.2643, 114.2372], TST: ["尖沙咀", 22.2974, 114.1722], JOR: ["佐敦", 22.3049, 114.1717], YMT: ["油麻地", 22.3129, 114.1707],
  MOK: ["旺角", 22.3193, 114.1694], PRE: ["太子", 22.3245, 114.1683], SSP: ["深水埗", 22.3308, 114.1622], CSW: ["長沙灣", 22.3354, 114.1563],
  LCK: ["荔枝角", 22.3372, 114.1483], MEF: ["美孚", 22.3380, 114.1376], LAK: ["荔景", 22.3484, 114.1261], KWF: ["葵芳", 22.3569, 114.1279],
  KWH: ["葵興", 22.3632, 114.1312], TWH: ["大窩口", 22.3707, 114.1251], TSW: ["荃灣", 22.3736, 114.1178], WHA: ["黃埔", 22.3051, 114.1897],
  HOM: ["何文田", 22.3092, 114.1827], SKM: ["石硤尾", 22.3319, 114.1686], KOT: ["九龍塘", 22.3369, 114.1761], LOF: ["樂富", 22.3381, 114.1872],
  WTS: ["黃大仙", 22.3417, 114.1939], DIH: ["鑽石山", 22.3400, 114.2017], CHH: ["彩虹", 22.3348, 114.2089], KOB: ["九龍灣", 22.3235, 114.2141],
  NTK: ["牛頭角", 22.3154, 114.2191], KWT: ["觀塘", 22.3121, 114.2263], LAT: ["藍田", 22.3067, 114.2330], YAT: ["油塘", 22.2978, 114.2372],
  TIK: ["調景嶺", 22.3043, 114.2525], TKO: ["將軍澳", 22.3075, 114.2600], LHP: ["康城", 22.2957, 114.2688], HAH: ["坑口", 22.3156, 114.2644],
  POA: ["寶琳", 22.3225, 114.2580], HOK: ["香港", 22.2849, 114.1582], KOW: ["九龍", 22.3048, 114.1615], OLY: ["奧運", 22.3177, 114.1602],
  NAC: ["南昌", 22.3267, 114.1534], TSY: ["青衣", 22.3584, 114.1070], SUN: ["欣澳", 22.3317, 114.0289], TUC: ["東涌", 22.2891, 113.9416],
  AIR: ["機場", 22.3160, 113.9367], AWE: ["博覽館", 22.3219, 113.9412], OCP: ["海洋公園", 22.2487, 114.1743], WCH: ["黃竹坑", 22.2481, 114.1681],
  LET: ["利東", 22.2422, 114.1561], SOH: ["海怡半島", 22.2426, 114.1492], EXC: ["會展", 22.2819, 114.1753], HUH: ["紅磡", 22.3030, 114.1816],
  MKK: ["旺角東", 22.3222, 114.1729], TAW: ["大圍", 22.3730, 114.1786], SHT: ["沙田", 22.3826, 114.1879], FOT: ["火炭", 22.3953, 114.1984],
  UNI: ["大學", 22.4133, 114.2102], TAP: ["大埔墟", 22.4446, 114.1705], TWO: ["太和", 22.4511, 114.1613], FAN: ["粉嶺", 22.4922, 114.1387],
  SHS: ["上水", 22.5011, 114.1280], LOW: ["羅湖", 22.5282, 114.1133], LMC: ["落馬洲", 22.5145, 114.0656], WKS: ["烏溪沙", 22.4290, 114.2441],
  MOS: ["馬鞍山", 22.4247, 114.2317], HEO: ["恆安", 22.4176, 114.2260], TSH: ["大水坑", 22.4088, 114.2229], SHM: ["石門", 22.3879, 114.2085],
  CIO: ["第一城", 22.3828, 114.2038], STW: ["沙田圍", 22.3770, 114.1950], CKT: ["車公廟", 22.3747, 114.1862], HIK: ["顯徑", 22.3645, 114.1709],
  KAT: ["啟德", 22.3304, 114.1996], SUW: ["宋皇臺", 22.3259, 114.1912], TKW: ["土瓜灣", 22.3173, 114.1874], ETS: ["尖東", 22.2956, 114.1753],
  AUS: ["柯士甸", 22.3049, 114.1664], TWW: ["荃灣西", 22.3685, 114.1098], KSR: ["錦上路", 22.4347, 114.0634], YUL: ["元朗", 22.4461, 114.0352],
  LOP: ["朗屏", 22.4478, 114.0252], TIS: ["天水圍", 22.4481, 114.0041], SIH: ["兆康", 22.4119, 113.9788], TUM: ["屯門", 22.3953, 113.9731],
};
const MTR_SEQS = {
  ISL: ["KET","HKU","SYP","SHW","CEN","ADM","WAC","CAB","TIH","FOH","NOP","QUB","TAK","SWH","SKW","HFC","CHW"],
  TWL: ["CEN","ADM","TST","JOR","YMT","MOK","PRE","SSP","CSW","LCK","MEF","LAK","KWF","KWH","TWH","TSW"],
  KTL: ["WHA","HOM","YMT","MOK","PRE","SKM","KOT","LOF","WTS","DIH","CHH","KOB","NTK","KWT","LAT","YAT","TIK"],
  TKL: ["NOP","QUB","YAT","TIK","TKO","HAH","POA"], TKL_LHP: ["TKO","LHP"],
  TCL: ["HOK","KOW","OLY","NAC","LAK","TSY","SUN","TUC"], SIL: ["ADM","OCP","WCH","LET","SOH"],
  EAL: ["ADM","EXC","HUH","MKK","KOT","TAW","SHT","FOT","UNI","TAP","TWO","FAN","SHS","LOW"], EAL_LMC: ["SHS","LMC"],
  TML: ["WKS","MOS","HEO","TSH","SHM","CIO","STW","CKT","TAW","HIK","DIH","KAT","SUW","TKW","HOM","HUH","ETS","AUS","NAC","MEF","TWW","KSR","YUL","LOP","TIS","SIH","TUM"],
  AEL: ["HOK","KOW","TSY","AIR","AWE"],
};
const MTR_GRAPH = {}; const STATION_LINES = {};
(() => {
  const seen = {};
  for (const [k, seq] of Object.entries(MTR_SEQS)) {
    const bk = k.split("_")[0];
    seq.forEach((s) => { (seen[s] ||= new Set()).add(bk); });
    for (let i = 0; i < seq.length - 1; i++) {
      const u = seq[i], v = seq[i + 1];
      const km = haversineKm(MTR_STATIONS[u][1], MTR_STATIONS[u][2], MTR_STATIONS[v][1], MTR_STATIONS[v][2]);
      const spd = bk === "AEL" ? 0.95 : (["TCL","EAL","TML"].includes(bk) ? 0.72 : 0.52);
      const t = Math.max(1.8, Math.min(11, km / spd + 0.85));
      (MTR_GRAPH[`${u}|${bk}`] ||= []).push([`${v}|${bk}`, t, 0]);
      (MTR_GRAPH[`${v}|${bk}`] ||= []).push([`${u}|${bk}`, t, 0]);
    }
  }
  for (const [s, ls] of Object.entries(seen)) {
    const arr = [...ls]; STATION_LINES[s] = arr;
    for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
      const xfer = (arr[i] === "AEL" || arr[j] === "AEL") ? 4.5 : 3.5;
      (MTR_GRAPH[`${s}|${arr[i]}`] ||= []).push([`${s}|${arr[j]}`, xfer, 1]);
      (MTR_GRAPH[`${s}|${arr[j]}`] ||= []).push([`${s}|${arr[i]}`, xfer, 1]);
    }
  }
  for (const [u, v, w] of [["CEN","HOK",5],["TST","ETS",5]]) {
    for (const lu of (STATION_LINES[u] || [])) for (const lv of (STATION_LINES[v] || [])) {
      (MTR_GRAPH[`${u}|${lu}`] ||= []).push([`${v}|${lv}`, w, 1]);
      (MTR_GRAPH[`${v}|${lv}`] ||= []).push([`${u}|${lu}`, w, 1]);
    }
  }
})();

function findNearestMtr(lat, lng) {
  return Object.entries(MTR_STATIONS)
    .map(([code, [name_tc, slat, slng]]) => {
      const sm = haversineM(lat, lng, slat, slng);
      return { code, name_tc, lat: slat, lng: slng, straight_m: Math.round(sm), walk_m: Math.round(sm * 1.25), walk_min: Math.max(1, Math.round((sm * 1.25) / 75)) };
    })
    .sort((a, b) => a.straight_m - b.straight_m)
    .slice(0, 2);
}

function mtrRouteEst(orig, dest) {
  if (orig === dest) return { minutes: 0, transfers: 0 };
  const pq = [], best = {};
  for (const lk of (STATION_LINES[orig] || [])) { const st = `${orig}|${lk}`; best[st] = 0; pq.push([0, 0, st]); }
  while (pq.length) {
    pq.sort((a, b) => a[0] - b[0]);
    const [cost, xf, st] = pq.shift();
    if (st.split("|")[0] === dest) return { minutes: Math.max(3, Math.round(cost + 2.5)), transfers: xf };
    if (cost > (best[st] ?? 1e9)) continue;
    for (const [nxt, w, ix] of (MTR_GRAPH[st] || [])) {
      const nc = cost + w;
      if (nc < (best[nxt] ?? 1e9)) { best[nxt] = nc; pq.push([nc, xf + ix, nxt]); }
    }
  }
  return null;
}

const HOSPITALS_PUBLIC = [
  { nameTc: "東區尤德夫人那打素醫院", region: "hk", lat: 22.26918, lng: 114.23643 },
  { nameTc: "瑪麗醫院", region: "hk", lat: 22.2704, lng: 114.13117 },
  { nameTc: "律敦治醫院", region: "hk", lat: 22.275909, lng: 114.17529 },
  { nameTc: "明愛醫院", region: "kln", lat: 22.340629, lng: 114.15231 },
  { nameTc: "廣華醫院", region: "kln", lat: 22.31429, lng: 114.1721 },
  { nameTc: "伊利沙伯醫院", region: "kln", lat: 22.30886, lng: 114.17519 },
  { nameTc: "基督教聯合醫院", region: "kln", lat: 22.322291, lng: 114.2279 },
  { nameTc: "雅麗氏何妙齡那打素醫院", region: "nt", lat: 22.458696, lng: 114.17479 },
  { nameTc: "北區醫院", region: "nt", lat: 22.496832, lng: 114.12456 },
  { nameTc: "北大嶼山醫院", region: "nt", lat: 22.282571, lng: 113.93914 },
  { nameTc: "博愛醫院", region: "nt", lat: 22.44523, lng: 114.04159 },
  { nameTc: "威爾斯親王醫院", region: "nt", lat: 22.379939, lng: 114.20129 },
  { nameTc: "瑪嘉烈醫院", region: "nt", lat: 22.340057, lng: 114.1347 },
  { nameTc: "長洲醫院", region: "nt", lat: 22.208059, lng: 114.03151, ferry: true },
  { nameTc: "天水圍醫院", region: "nt", lat: 22.458704, lng: 113.99585 },
  { nameTc: "將軍澳醫院", region: "nt", lat: 22.317964, lng: 114.27021 },
  { nameTc: "屯門醫院", region: "nt", lat: 22.40708, lng: 113.97621 },
  { nameTc: "仁濟醫院", region: "nt", lat: 22.369548, lng: 114.11956 },
];
const HOSPITALS_PRIV_24H = [
  { nameTc: "養和醫院", region: "hk", lat: 22.2690, lng: 114.1833 },
  { nameTc: "港怡醫院", region: "hk", lat: 22.2519, lng: 114.1763 },
  { nameTc: "聖保祿醫院", region: "hk", lat: 22.2788, lng: 114.1886 },
  { nameTc: "嘉諾撒醫院", region: "hk", lat: 22.2768, lng: 114.1544 },
  { nameTc: "香港港安醫院—司徒拔道", region: "hk", lat: 22.2644, lng: 114.1818 },
  { nameTc: "香港港安醫院—荃灣", region: "nt", lat: 22.3752, lng: 114.1041 },
  { nameTc: "聖德肋撒醫院", region: "kln", lat: 22.3266, lng: 114.1852 },
  { nameTc: "香港浸信會醫院", region: "kln", lat: 22.3401, lng: 114.1795 },
  { nameTc: "仁安醫院", region: "nt", lat: 22.3646, lng: 114.1743 },
  { nameTc: "香港中文大學醫院", region: "nt", lat: 22.4119, lng: 114.2121 },
  { nameTc: "明德國際醫院", region: "hk", lat: 22.2607, lng: 114.1503 },
];
function driveEst(lat, lng, h) {
  const dk = haversineKm(lat, lng, h.lat, h.lng);
  const cc = haversineKm(lat, lng, 22.2089, 114.0282) < 3.2;
  if (h.ferry) {
    if (cc) return { distance_km: +dk.toFixed(2), drive_min: Math.max(4, Math.round(dk * 12 + 3)), ferry_required: false };
    return { distance_km: +dk.toFixed(2), drive_min: Math.round(haversineKm(lat, lng, 22.2869, 114.1578) * 2.6 + 68), ferry_required: true };
  }
  const road = dk * 1.32 + 0.6, spd = Math.min(46, 24 + dk * 1.05);
  let m = (road / spd) * 60 + 4;
  const userHk = lat < 22.296 && lng > 114.11 && lng < 114.268;
  if (userHk !== (h.region === "hk")) m += 12;
  if (cc) m += 55;
  return { distance_km: +dk.toFixed(2), drive_min: Math.max(5, Math.round(m)), ferry_required: cc };
}

const POA_SEC = {
  "11": ["HK1","中西區"], "12": ["HK2","灣仔區"], "14": ["HK3","東區"], "16": ["HK3","東區"], "18": ["HK4","南區"],
  "31": ["KL1","油尖旺區"], "32": ["KL1","油尖旺區"], "34": ["KL3","九龍城區"], "35": ["KL3","九龍城區"], "40": ["KL2","深水埗區"],
  "41": ["KL3","九龍城區"], "43": ["KL4","黃大仙區"], "45": ["KL4","黃大仙區"], "46": ["KL5","觀塘區"], "48": ["KL5","觀塘區"],
  "62": ["NT2","荃灣區"], "64": ["NT1","葵青區"], "65": ["NT1","葵青區"], "66": ["NT1","葵青區"],
  "70": ["NT3","屯門區"], "71": ["NT3","屯門區"], "72": ["NT4","元朗區"], "73": ["NT4","元朗區"], "74": ["NT4","元朗區"],
  "80": ["NT5","北區"], "81": ["NT5","北區"], "83": ["NT5","北區"], "84": ["NT6","大埔區"],
  "88": ["NT7","沙田區"], "89": ["NT7","沙田區"], "91": ["NT7","沙田區"], "95": ["NT8","西貢區"],
  "96": ["NT9","離島區"], "97": ["NT9","離島區"], "98": ["NT9","離島區"], "99": ["NT9","離島區"],
};

function checkFlight(lat, lng) {
  const dx = (lng - 113.9145) * 102.9, dy = (lat - 22.3089) * 111.3;
  const th = (16 * Math.PI) / 180;
  const along = dx * Math.cos(th) + dy * Math.sin(th);
  const cross = Math.abs(-dx * Math.sin(th) + dy * Math.cos(th));
  if ((along >= 0 && along <= 18 && cross <= 2.2) || (along > 18 && along <= 27 && cross <= 3.0) || (along >= -14 && along < 0 && cross <= 2.2)) {
    return { near_corridor: true, note_tc: "估算位於香港國際機場跑道主要起降航道一帶（非官方噪音等值線，估算）。" };
  }
  return { near_corridor: false, note_tc: "遠離機場跑道主要起降航道走廊（估算）。" };
}

// --- Static Hydro & Reference Assets Loader ---
let assetsPromise = null;
function loadRaster(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      resolve({ width: img.width, height: img.height, data: ctx.getImageData(0, 0, img.width, img.height).data });
    };
    img.onerror = reject;
    img.src = url;
  });
}

const URL_TPB_OZP = "https://www.ozp.tpb.gov.hk/";
const URL_CEDD_HKSS = "https://hkss.cedd.gov.hk/hkss/tc/home/index.html";
const URL_CEDD_PROJECTS = "https://www.cedd.gov.hk/tc/our-projects/major-projects/index.html";
const URL_BD_BRAVO = "https://www.bd.gov.hk/tc/resources/online-tools/BRAVO-online-building-records/index.html";
const URL_HAD_BMIS = "https://bmis1.buildingmgt.gov.hk/bd_hadbiex/home.jsf";

const WORK_HUBS_18 = [
  ["CEN", "中環"], ["ADM", "金鐘"], ["CAB", "銅鑼灣"], ["QUB", "鰂魚涌／太古坊"],
  ["TST", "尖沙咀"], ["MOK", "旺角"], ["KOB", "九龍灣"], ["KWT", "觀塘"],
  ["TKO", "將軍澳"], ["WCH", "黃竹坑／港島南"], ["SHT", "沙田"], ["UNI", "大學／科學園"],
  ["TSW", "荃灣"], ["KWF", "葵芳"], ["TSY", "青衣"], ["AIR", "機場"],
  ["LOK", "落馬洲"], ["LOW", "羅湖"],
];
const ISLAND_BOXES = [
  [22.195, 22.226, 114.015, 114.045, "長洲"],
  [22.185, 22.248, 114.095, 114.148, "南丫島"],
  [22.275, 22.297, 114.028, 114.050, "坪洲"],
  [22.245, 22.280, 113.980, 114.018, "梅窩"],
  [22.284, 22.312, 114.000, 114.030, "愉景灣"],
];
function checkIsland(lat, lng) {
  for (const [s, n, w, e, nm] of ISLAND_BOXES) if (lat >= s && lat <= n && lng >= w && lng <= e) return nm;
  return null;
}

async function ensureAssets() {
  if (assetsPromise) return assetsPromise;
  assetsPromise = (async () => {
    const j = (u) => fetch(u).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    const [lidar, rp50, rp200, tz, climate, hs, ca, offFac, pWorks, fares] = await Promise.all([
      loadRaster(`${FLOOD_CDN}/hk_lidar_flood.png`).catch(() => null),
      loadRaster(`${FLOOD_CDN}/pluvial_2d/pluv2d_rp50.png`).catch(() => null),
      loadRaster(`${FLOOD_CDN}/pluvial_2d/pluv2d_rp200.png`).catch(() => null),
      loadRaster(`${FLOOD_CDN}/tide_gauge_zones.png`).catch(() => null),
      j(`${FLOOD_CDN}/climate_projections.json`),
      j(`${FLOOD_CDN}/urban_flood_hotspots.json`),
      j(`${FLOOD_CDN}/dsd_coastal_areas.geojson`),
      j("./data/hk_official_facilities.json"),
      j("./data/hk_planned_works.json"),
      j("./data/mtr_fares.json"),
    ]);
    return {
      lidar, rp50, rp200, tz, climate,
      hotspots: hs.urban_hotspots || [],
      coastalAreas: (ca.features || []).map((f) => ({ name_tc: f.properties?.LOCATION_TC || "", lat: +f.properties?.LATITUDE, lng: +f.properties?.LONGITUDE })).filter((x) => Number.isFinite(x.lat)),
      officialFacs: offFac.items || [],
      plannedWorks: pWorks.projects || [],
      fares: fares || {},
    };
  })();
  return assetsPromise;
}

function queryOfficialFacs(items, lat, lng, radiusM = 1500) {
  const b = { lib: [], sc: [], park: [], sp: [], rg: [], ofaci: [], beach: [], pet: [], mkt: [] };
  const recSet = new Set(["sc", "park", "sp", "rg", "ofaci", "beach", "pet"]);
  let rec500 = 0, rec1000 = 0;
  for (const row of (items || [])) {
    if (row.length < 6) continue;
    const [ft, name, fla, flo, detail, url] = row;
    const d = haversineM(lat, lng, +fla, +flo);
    if (recSet.has(ft)) { if (d <= 500) rec500++; if (d <= 1000) rec1000++; }
    if (d > radiusM || !b[ft]) continue;
    b[ft].push({ name, type: ft, lat: +(+fla).toFixed(5), lng: +(+flo).toFixed(5), dist_m: Math.round(d), walk_min: Math.max(1, Math.round(d * 1.25 / 75)), detail_tc: detail, url, official: true });
  }
  for (const k of Object.keys(b)) b[k].sort((x, y) => x.dist_m - y.dist_m);
  return {
    libraries: b.lib.slice(0, 5), sports: b.sc.slice(0, 5), parks: b.park.slice(0, 6),
    pools: b.sp.slice(0, 4), rec_grounds: b.rg.slice(0, 6), ofaci: b.ofaci.slice(0, 4),
    beaches: b.beach.slice(0, 3), pet_parks: b.pet.slice(0, 4), markets: b.mkt.slice(0, 5),
    rec_500m: rec500, rec_1000m: rec1000,
  };
}

function queryPlannedWorks(list, lat, lng, maxItems = 8) {
  const hits = [];
  for (const w of (list || [])) {
    const d = haversineM(lat, lng, +w.lat, +w.lng);
    const rad = Math.max(800, +(w.radius_m || 1200));
    if (d <= Math.min(1800, rad)) hits.push({ ...w, dist_m: Math.round(d), lat: +w.lat, lng: +w.lng });
  }
  hits.sort((a, b) => a.dist_m - b.dist_m);
  return hits.slice(0, maxItems);
}

function llToXy(lat, lng, r) {
  const [w, s, e, n] = HK_BOUNDS;
  const x = Math.max(0, Math.min(r.width - 1, Math.floor(((lng - w) / (e - w)) * r.width)));
  const y = Math.max(0, Math.min(r.height - 1, Math.floor(((n - lat) / (n - s)) * r.height)));
  return [x, y];
}

function sampleLidar(r, lat, lng) {
  if (!r) return { elev_mpd: null, surge_b: null, min_surge_mpd: null };
  let [x, y] = llToXy(lat, lng, r);
  const idxOf = (xx, yy) => (yy * r.width + xx) * 4;
  let k = idxOf(x, y);
  let R = r.data[k], G = r.data[k + 1], B = r.data[k + 2];
  if (B === 0) {
    let bestD = 999;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && nx < r.width && ny >= 0 && ny < r.height) {
        const kk = idxOf(nx, ny);
        if (r.data[kk + 2] > 0 && dx * dx + dy * dy < bestD) { bestD = dx * dx + dy * dy; R = r.data[kk]; G = r.data[kk + 1]; B = r.data[kk + 2]; }
      }
    }
  }
  const elev = +(((R * 256 + G) / 50) - 20).toFixed(1);
  return { elev_mpd: B === 0 ? null : elev, surge_b: B, min_surge_mpd: (B >= 1 && B <= 250) ? +(B / 25).toFixed(2) : null };
}

function samplePluvial(r, lat, lng) {
  if (!r) return { point_m: 0, near_70m_max_m: 0, near_p75_m: 0, frac_15: 0, frac_30: 0 };
  const [x, y] = llToXy(lat, lng, r);
  const pt = r.data[(y * r.width + x) * 4] / 50;
  const vals = [];
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    const nx = Math.max(0, Math.min(r.width - 1, x + dx));
    const ny = Math.max(0, Math.min(r.height - 1, y + dy));
    vals.push(r.data[(ny * r.width + nx) * 4] / 50);
  }
  vals.sort((a, b) => a - b);
  const mx = vals[vals.length - 1], p75 = vals[Math.floor(vals.length * 0.75)];
  return {
    point_m: pt >= 0.15 ? +pt.toFixed(2) : 0,
    near_70m_max_m: mx >= 0.15 ? +mx.toFixed(2) : 0,
    near_p75_m: p75 >= 0.15 ? +p75.toFixed(2) : 0,
    frac_15: +(vals.filter((v) => v >= 0.15).length / vals.length).toFixed(2),
    frac_30: +(vals.filter((v) => v >= 0.30).length / vals.length).toFixed(2),
  };
}

function getGaugeKey(tz, lat, lng) {
  if (tz) {
    const [x, y] = llToXy(lat, lng, tz);
    const id = tz.data[(y * tz.width + x) * 4];
    if (TIDE_ZONE_ID_TO_KEY[id]) return TIDE_ZONE_ID_TO_KEY[id];
  }
  if (lat > 22.338 && lng > 114.165) return "tpk";
  if (lat > 22.415 && lng <= 114.165) return "tbt";
  if (lng < 114.020 && lat <= 22.415) return "taio";
  return "npqb";
}

function renderFloodDataUrl(assets, lat, lng, rp = "rp200") {
  const halfM = 950;
  const dlat = halfM / 111320, dlng = halfM / (111320 * Math.cos((lat * Math.PI) / 180));
  const south = lat - dlat, north = lat + dlat, west = lng - dlng, east = lng + dlng;
  const S = 320, canvas = document.createElement("canvas");
  canvas.width = S; canvas.height = S;
  const ctx = canvas.getContext("2d"), img = ctx.createImageData(S, S), px = img.data;
  const [rw, rs, re, rn] = HK_BOUNDS;
  const tgKey = getGaugeKey(assets.tz, lat, lng);
  const p50 = +(assets.climate?.present?.levels?.["50"]?.[tgKey] ?? 3.7);
  const p200 = +(assets.climate?.present?.levels?.["200"]?.[tgKey] ?? 4.2);
  const thr50 = Math.min(250, Math.round(p50 * 25)), thr200 = Math.min(250, Math.round(p200 * 25));
  const pr = rp === "rp50" ? assets.rp50 : assets.rp200;

  for (let row = 0; row < S; row++) {
    const la = north - (row / (S - 1)) * (north - south);
    for (let col = 0; col < S; col++) {
      const lo = west + (col / (S - 1)) * (east - west);
      const o = (row * S + col) * 4;
      if (assets.lidar) {
        const lx = Math.max(0, Math.min(assets.lidar.width - 1, Math.floor(((lo - rw) / (re - rw)) * assets.lidar.width)));
        const ly = Math.max(0, Math.min(assets.lidar.height - 1, Math.floor(((rn - la) / (rn - rs)) * assets.lidar.height)));
        const b = assets.lidar.data[(ly * assets.lidar.width + lx) * 4 + 2];
        if (b >= 1 && b <= thr50) { px[o] = 14; px[o + 1] = 165; px[o + 2] = 233; px[o + 3] = 138; }
        else if (b > thr50 && b <= thr200) { px[o] = 56; px[o + 1] = 189; px[o + 2] = 248; px[o + 3] = 88; }
      }
      if (pr) {
        const px2 = Math.max(0, Math.min(pr.width - 1, Math.floor(((lo - rw) / (re - rw)) * pr.width)));
        const py2 = Math.max(0, Math.min(pr.height - 1, Math.floor(((rn - la) / (rn - rs)) * pr.height)));
        const v = pr.data[(py2 * pr.width + px2) * 4] / 50;
        if (v >= 1.2) { px[o] = 217; px[o + 1] = 70; px[o + 2] = 239; px[o + 3] = 206; }
        else if (v >= 0.6) { px[o] = 239; px[o + 1] = 68; px[o + 2] = 68; px[o + 3] = 188; }
        else if (v >= 0.3) { px[o] = 249; px[o + 1] = 115; px[o + 2] = 22; px[o + 3] = 162; }
        else if (v >= 0.15) { px[o] = 251; px[o + 1] = 191; px[o + 2] = 36; px[o + 3] = 128; }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

// --- Pure-JS ZIP parser for official TPB OZP ZONE.json (uses native DecompressionStream) ---
const ozpPlanCache = new Map();
async function unzipZoneJson(buf) {
  const view = new DataView(buf), bytes = new Uint8Array(buf), dec = new TextDecoder("utf-8");
  // Find End of Central Directory signature 0x06054b50
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const cdOffset = view.getUint32(eocd + 16, true);
  const count = view.getUint16(eocd + 10, true);
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const fnLen = view.getUint16(pos + 28, true);
    const exLen = view.getUint16(pos + 30, true);
    const cmLen = view.getUint16(pos + 32, true);
    const locOff = view.getUint32(pos + 42, true);
    const fname = dec.decode(bytes.subarray(pos + 46, pos + 46 + fnLen));
    pos += 46 + fnLen + exLen + cmLen;
    if (fname.toLowerCase().endsWith("/zone.json") || fname.toLowerCase() === "zone.json") {
      const lFnLen = view.getUint16(locOff + 26, true);
      const lExLen = view.getUint16(locOff + 28, true);
      const dataStart = locOff + 30 + lFnLen + lExLen;
      const compBytes = bytes.subarray(dataStart, dataStart + compSize);
      if (method === 0) return JSON.parse(dec.decode(compBytes));
      if (method === 8 && typeof DecompressionStream !== "undefined") {
        const ds = new DecompressionStream("deflate-raw");
        const stream = new Blob([compBytes]).stream().pipeThrough(ds);
        const text = await new Response(stream).text();
        return JSON.parse(text);
      }
      return null;
    }
  }
  return null;
}

function zoneCat(z) {
  const u = (z || "").toUpperCase().trim();
  if (u === "O" || u.startsWith("O(") || u.startsWith("GB") || u.startsWith("CP") || u.startsWith("CA") || u.startsWith("CPA") || u.startsWith("SSSI")) return "green";
  if (u.startsWith("CDA")) return "cda";
  if (u.startsWith("G/IC") || u.startsWith("GIC")) return "gic";
  if (u === "C" || u.startsWith("C(") || u.startsWith("C/R") || u.startsWith("OU")) return "commercial_ou";
  if (u.startsWith("R(") || u.startsWith("V")) return "residential";
  if (u.startsWith("I")) return "industrial";
  return "other";
}

const OZP_TRANSLATIONS = [
  ["CDA", "綜合發展區", "大型地盤重建／遮景風險較高"],
  ["G/IC", "政府／機構／社區", "學校／醫院／社福設施等，留意日後重建高度"],
  ["GIC", "政府／機構／社區", "學校／醫院／社福設施等，留意日後重建高度"],
  ["C/R", "商業／住宅", "商住混合，留意商業流量及將來重建"],
  ["OU", "其他指定用途", "商貿／鐵路／基建等，必查大綱圖註釋"],
  ["R(A)", "住宅(甲類)", "高密度市區住宅"],
  ["R(B)", "住宅(乙類)", "中密度住宅"],
  ["R(C)", "住宅(丙類)", "低密度住宅"],
  ["R(D)", "住宅(丁類)", "低密度／留意重建"],
  ["R(E)", "住宅(戊類)", "舊工業區轉型住宅，留意重建地盤"],
  ["MRDJ", "主要道路及路口", "留意車流噪音及交通干擾"],
  ["RAIL", "鐵路", "留意鐵路噪音及高架設施"],
  ["SSSI", "具特殊科學價值地點", "法定自然保育區，發展受嚴格限制"],
  ["CPA", "海岸保護區", "法定自然保育區，發展受嚴格限制"],
  ["CA", "自然保育區", "法定自然保育區，發展受嚴格限制"],
  ["CP", "郊野公園", "法定受保護綠化區"],
  ["GB", "綠化地帶", "山坡／林木緩衝，遮景風險較低，惟仍可申請改劃"],
  ["O", "休憩用地", "公園／海濱，遮景風險較低"],
  ["V", "鄉村式發展", "丁屋／村屋範圍"],
  ["C", "商業地帶", "寫字樓／商場，留意人流及高樓遮景"],
  ["I", "工業地帶", "留意貨車流量、空氣或日後活化地盤"],
];

function translateOzpCode(code, descTc = "") {
  const raw = String(code || "").trim();
  const u = raw.toUpperCase();
  const base = u.replace(/\(\d+\)$/, "").trim();
  for (const [p, title, note] of OZP_TRANSLATIONS) {
    if (base === p || u === p) return { code: raw, title_tc: title, note_tc: note, display_tc: `${title}（${raw}）` };
  }
  for (const [p, title, note] of OZP_TRANSLATIONS) {
    if (p.length >= 2 && base.startsWith(p)) return { code: raw, title_tc: title, note_tc: note, display_tc: `${title}（${raw}）` };
  }
  if (base.startsWith("R(")) return { code: raw, title_tc: "住宅地帶", note_tc: descTc || "法定住宅用途", display_tc: `住宅地帶（${raw}）` };
  if (descTc) return { code: raw, title_tc: descTc, note_tc: "法定規劃用途，詳見大綱圖註釋", display_tc: `${descTc}（${raw}）` };
  return { code: raw, title_tc: "法定規劃用途", note_tc: "詳見城規會大綱圖註釋", display_tc: `法定規劃用途（${raw}）` };
}
function ptInRing(e, n, ring) {
  let ins = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > n) !== (yj > n) && e < ((xj - xi) * (n - yi)) / ((yj - yi) || 1e-12) + xi) ins = !ins;
  }
  return ins;
}
function minDistRing(e, n, ring) {
  let best = 1e12;
  for (let i = 0; i < ring.length - 1; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[i + 1];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((e - ax) * dx + (n - ay) * dy) / l2));
    const d = Math.hypot(e - (ax + t * dx), n - (ay + t * dy));
    if (d < best) best = d;
  }
  return best;
}

async function fetchOzpNearby(lat, lng) {
  try {
    const url = `https://www.ozp.tpb.gov.hk/arcgis/rest/services/DATA/OZP_PLAN_CSDI/MapServer/0/query?geometry=${lng},${lat}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=PLAN_NO,NAME_CHT,NAME_ENG,GEOJSON_LINK&returnGeometry=false&f=json`;
    const r = await fetch(url);
    if (!r.ok) return { available: false };
    const attr = (await r.json()).features?.[0]?.attributes;
    if (!attr) return { available: false };
    const plan_no = String(attr.PLAN_NO || "").trim();
    const plan_name_tc = String(attr.NAME_CHT || attr.NAME_ENG || "").trim();
    let zones = ozpPlanCache.get(plan_no);
    if (!zones && attr.GEOJSON_LINK) {
      const zr = await fetch(attr.GEOJSON_LINK);
      if (zr.ok) {
        const gj = await unzipZoneJson(await zr.arrayBuffer());
        if (gj?.features) {
          zones = gj.features.map((f) => {
            const a = f.attributes || f.properties || {};
            const outer = f.geometry?.rings?.[0] || [];
            if (outer.length < 3) return null;
            const step = Math.max(1, Math.floor(outer.length / 75));
            const simp = outer.filter((_, idx) => idx % step === 0);
            if (simp[simp.length - 1] !== outer[outer.length - 1]) simp.push(outer[outer.length - 1]);
            let minE = 1e9, minN = 1e9, maxE = -1e9, maxN = -1e9;
            for (const [pe, pn] of simp) { if (pe < minE) minE = pe; if (pe > maxE) maxE = pe; if (pn < minN) minN = pn; if (pn > maxN) maxN = pn; }
            return { zone: String(a.ZONE_LABEL || "").trim(), desc_tc: String(a.DESC_CHT || "").trim(), area_m2: +(a.Shape_Area || 0), bbox: [minE, minN, maxE, maxN], ring: simp };
          }).filter(Boolean);
          ozpPlanCache.set(plan_no, zones);
        }
      }
    }
    if (!zones) return { available: true, plan_no, plan_name_tc, site_zone: null, green_zones: [], dev_risk_zones: [], polygons: [] };
    const [e, n] = wgs84ToHk80(lat, lng), rad = 200;
    let site_zone = null, areaTotal = 0, areaGreen = 0; const hits = [];
    for (const z of zones) {
      const [minE, minN, maxE, maxN] = z.bbox;
      if (e < minE - rad || e > maxE + rad || n < minN - rad || n > maxN + rad) continue;
      const ins = ptInRing(e, n, z.ring);
      if (ins) { site_zone = { zone: z.zone, desc_tc: z.desc_tc, cat: zoneCat(z.zone) }; hits.push([0, z]); }
      else { const d = minDistRing(e, n, z.ring); if (d <= rad) hits.push([d, z]); else continue; }
      const za = Math.max(0, +(z.area_m2 || 0));
      areaTotal += za;
      if (zoneCat(z.zone) === "green") areaGreen += za;
    }
    hits.sort((a, b) => a[0] - b[0]);
    const seen = new Set(), green_zones = [], dev_risk_zones = [], polygons = [];
    for (const [d, z] of hits) {
      const cat = zoneCat(z.zone);
      if (z.zone && !seen.has(z.zone)) {
        seen.add(z.zone);
        if (d > 0) { if (cat === "green") green_zones.push(z.zone); else if (["cda", "gic", "commercial_ou"].includes(cat)) dev_risk_zones.push(z.zone); }
      }
      if (polygons.length < 14 && z.zone) {
        const step = Math.max(1, Math.floor(z.ring.length / 36));
        const coords = z.ring.filter((_, i) => i % step === 0).map(([pe, pn]) => { const [la, lo] = hk80ToWgs84(pe, pn); return [+la.toFixed(5), +lo.toFixed(5)]; });
        const trZ = translateOzpCode(z.zone, z.desc_tc);
        polygons.push({ zone: z.zone, desc_tc: trZ.title_tc, note_tc: trZ.note_tc, display_tc: trZ.display_tc, cat, dist_m: Math.round(d), coords });
      }
    }
    return {
      available: true, plan_no, plan_name_tc, site_zone,
      green_ratio_pct: areaTotal > 0 ? Math.min(100, Math.round((areaGreen / areaTotal) * 100)) : 0,
      green_zones: green_zones.slice(0, 5), dev_risk_zones: dev_risk_zones.slice(0, 5),
      green_labels_tc: green_zones.slice(0, 5).map((x) => translateOzpCode(x).display_tc),
      dev_risk_labels_tc: dev_risk_zones.slice(0, 5).map((x) => translateOzpCode(x).display_tc),
      polygons,
    };
  } catch { return { available: false }; }
}

function slopeDistM(lat, lng, geom) {
  if (!geom) return null;
  if (geom.x != null && geom.y != null) return Math.round(haversineM(lat, lng, +geom.y, +geom.x));
  const rings = geom.rings || geom.paths || [];
  let best = null;
  for (const ring of rings) {
    const st = Math.max(1, Math.floor(ring.length / 20));
    for (let i = 0; i < ring.length; i += st) {
      const pt = ring[i];
      if (pt?.length >= 2) { const d = haversineM(lat, lng, +pt[1], +pt[0]); if (best == null || d < best) best = d; }
    }
  }
  return best != null ? Math.round(best) : null;
}

async function fetchSlopes50(lat, lng) {
  try {
    const url = `https://portal.csdi.gov.hk/server/rest/services/common/cedd_rcd_1636517655915_91216/FeatureServer/0/query?geometry=${lng},${lat}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&distance=50&units=esriSRUnit_Meter&outFields=SLOPE_NO,MAINT_PART&returnGeometry=true&outSR=4326&f=json`;
    const r = await fetch(url);
    if (!r.ok) return { available: false, count_50m: null, private_count: 0, items: [] };
    const feats = (await r.json()).features || [];
    let priv = 0; const items = [];
    for (const f of feats) {
      const sno = String(f.attributes?.SLOPE_NO || "").trim();
      const mp = String(f.attributes?.MAINT_PART || "").toUpperCase();
      const toks = mp.split(/[,;/& ]+/).filter(Boolean);
      const isPriv = toks.some((t) => !GOV_PREFIXES.some((p) => t.startsWith(p)) && /[A-Z]/.test(t));
      if (isPriv) priv++;
      items.push({ slope_no: sno || "未標記編號", maint_part: mp || "未有標記", is_private: isPriv, dist_m: slopeDistM(lat, lng, f.geometry) });
    }
    items.sort((a, b) => (a.is_private === b.is_private ? (a.dist_m ?? 999) - (b.dist_m ?? 999) : (a.is_private ? -1 : 1)));
    return { available: true, count_50m: feats.length, private_count: priv, items: items.slice(0, 5) };
  } catch { return { available: false, count_50m: null, private_count: 0, items: [] }; }
}

async function fetchTpbApps(lat, lng, radiusM = 250) {
  const out = [];
  const specs = [
    [1, "S12A 改劃申請", "PROP_AMEND", "S12A_DECI", "S12A_D_DATE"],
    [3, "S16 規劃許可", "APLY_USE", "S16_DECI", "S16_D_DATE"],
  ];
  await Promise.all(specs.map(async ([lid, typeTc, useFld, decFld, dtFld]) => {
    try {
      const url = `https://www.ozp.tpb.gov.hk/arcgis/rest/services/DATA/APP_AMEND_CSDI/MapServer/${lid}/query?geometry=${lng},${lat}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&distance=${radiusM}&units=esriSRUnit_Meter&outFields=CASE_NO,OZP_PLN_NO,${useFld},${decFld},${dtFld}&returnGeometry=true&outSR=4326&resultRecordCount=8&f=json`;
      const r = await fetch(url);
      if (!r.ok) return;
      for (const f of ((await r.json()).features || [])) {
        const a = f.attributes || {}, cno = String(a.CASE_NO || "").trim();
        if (!cno) continue;
        const useRaw = String(a[useFld] || "").trim();
        const mZh = useRaw.match(/([\u4e00-\u9fff].*)$/);
        const pt0 = f.geometry?.rings?.[0]?.[0];
        const pla = pt0 ? +(+pt0[1]).toFixed(5) : null, plo = pt0 ? +(+pt0[0]).toFixed(5) : null;
        out.push({
          case_no: cno, type_tc: typeTc, ozp_plan_no: String(a.OZP_PLN_NO || "").trim(),
          use_tc: (mZh ? mZh[1] : useRaw).slice(0, 90) || "詳見城規會網頁",
          decision: String(a[decFld] || "審理中／未有決定").trim(),
          decision_date: String(a[dtFld] || "").trim(),
          dist_m: pla != null ? Math.round(haversineM(lat, lng, pla, plo)) : null,
          lat: pla, lng: plo, url: URL_TPB_OZP,
        });
      }
    } catch {}
  }));
  out.sort((a, b) => (b.decision_date || "0000").localeCompare(a.decision_date || "0000"));
  return { available: true, count: out.length, items: out.slice(0, 5) };
}

async function fetchBdRecentOp(lat, lng, radiusM = 150) {
  try {
    const url = `https://portal.csdi.gov.hk/server/rest/services/common/bd_rcd_1629267205236_397/FeatureServer/0/query?geometry=${lng},${lat}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&distance=${radiusM}&units=esriSRUnit_Meter&outFields=AddressTC,AddressEN,YearTC,MonthTC,OccupationPermitNoTC,NoOfDomesticUnitsTC,TypeOfPermitTC&returnGeometry=true&outSR=4326&resultRecordCount=5&f=json`;
    const r = await fetch(url);
    if (!r.ok) return { available: false, items: [] };
    const items = ((await r.json()).features || []).map((f) => {
      const a = f.attributes || {}, g = f.geometry || {};
      return {
        address: String(a.AddressTC || a.AddressEN || "").trim(),
        year: String(a.YearTC || "").trim(), month: String(a.MonthTC || "").trim(),
        op_no: String(a.OccupationPermitNoTC || "").trim(), units: String(a.NoOfDomesticUnitsTC || "0").trim(),
        dist_m: (g.x && g.y) ? Math.round(haversineM(lat, lng, +g.y, +g.x)) : null,
      };
    });
    items.sort((a, b) => `${b.year}-${b.month}`.localeCompare(`${a.year}-${a.month}`));
    return { available: true, items: items.slice(0, 3) };
  } catch { return { available: false, items: [] }; }
}

async function fetchHadOcomm(lat, lng, radiusM = 100) {
  try {
    const url = `https://portal.csdi.gov.hk/server/rest/services/common/had_rcd_1665042670005_49262/FeatureServer/0/query?geometry=${lng},${lat}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&distance=${radiusM}&units=esriSRUnit_Meter&outFields=ADDR_OF_BUILDING_IN_CHN,NAME_OF_OCOMM_IN_CHN&returnGeometry=true&outSR=4326&resultRecordCount=5&f=json`;
    const r = await fetch(url);
    if (!r.ok) return { available: false, items: [] };
    const items = ((await r.json()).features || []).map((f) => {
      const a = f.attributes || {}, g = f.geometry || {};
      return {
        addr_tc: String(a.ADDR_OF_BUILDING_IN_CHN || "").trim(),
        ocomm_tc: String(a.NAME_OF_OCOMM_IN_CHN || "").trim(),
        dist_m: (g.x && g.y) ? Math.round(haversineM(lat, lng, +g.y, +g.x)) : null,
      };
    });
    items.sort((a, b) => (a.dist_m ?? 999) - (b.dist_m ?? 999));
    return { available: true, items: items.slice(0, 2) };
  } catch { return { available: false, items: [] }; }
}

async function fetchPoa(lat, lng) {
  try {
    const url = `https://portal.csdi.gov.hk/server/rest/services/common/edb_rcd_1633320960920_77011/FeatureServer/0/query?geometry=${lng},${lat}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=NAME,AREA_TC&returnGeometry=false&f=json`;
    const r = await fetch(url);
    if (!r.ok) return { available: false };
    const a = (await r.json()).features?.[0]?.attributes;
    if (!a) return { available: true, net_code: null, area_tc: null, secondary: null };
    const code = String(a.NAME || "").trim();
    const sec = POA_SEC[code];
    return { available: true, net_code: code, area_tc: String(a.AREA_TC || "").trim(), secondary: sec ? { code: sec[0], district_tc: sec[1] } : null };
  } catch { return { available: false }; }
}

let haMem = { data: null, ts: 0 };
async function fetchHa() {
  if (haMem.data && Date.now() - haMem.ts < 60000) return haMem.data;
  try {
    const r = await fetch("https://www.ha.org.hk/opendata/aed/aedwtdata2-tc.json");
    if (!r.ok) return { available: false, by_name: {} };
    const j = await r.json(), by = {};
    for (const row of (j.waitTime || [])) {
      const nm = String(row.hospName || "").trim();
      if (nm) by[nm] = { t3p50: row.t3p50, t45p50: row.t45p50, t45p95: row.t45p95 };
    }
    haMem = { data: { available: true, update_time: j.updateTime || "", by_name: by }, ts: Date.now() };
    return haMem.data;
  } catch { return { available: false, by_name: {} }; }
}

let cpMem = { info: null, infoTs: 0, vac: {}, vacTs: 0 };
async function fetchCarparks(lat, lng) {
  const now = Date.now();
  if (!cpMem.info || now - cpMem.infoTs > 1800000) {
    try {
      const r = await fetch("https://api.data.gov.hk/v1/carpark-info-vacancy?data=info&lang=zh_TW");
      if (r.ok) {
        cpMem.info = ((await r.json()).results || []).map((it) => ({
          id: String(it.park_Id || ""), name: String(it.name || "").trim(),
          lat: +it.latitude, lng: +it.longitude, has_ev: (it.facilities || []).includes("evCharger"),
        })).filter((x) => x.name && inHK(x.lat, x.lng));
        cpMem.infoTs = now;
      }
    } catch {}
  }
  if (now - cpMem.vacTs > 60000) {
    try {
      const rv = await fetch("https://api.data.gov.hk/v1/carpark-info-vacancy?data=vacancy&lang=zh_TW");
      if (rv.ok) {
        const map = {};
        for (const v of ((await rv.json()).results || [])) {
          const pc = v.privateCar?.[0]?.vacancy;
          map[String(v.park_Id || "")] = (typeof pc === "number" && pc >= 0) ? Math.round(pc) : null;
        }
        cpMem.vac = map; cpMem.vacTs = now;
      }
    } catch {}
  }
  if (!cpMem.info) return { available: false, count_800m: 0, ev_count_800m: 0, items: [] };
  const hits = []; let ev = 0;
  for (const cp of cpMem.info) {
    const d = haversineM(lat, lng, cp.lat, cp.lng);
    if (d <= 800) { if (cp.has_ev) ev++; hits.push({ name: cp.name, lat: cp.lat, lng: cp.lng, dist_m: Math.round(d), walk_min: Math.max(1, Math.round(d * 1.25 / 75)), has_ev: cp.has_ev, vacancy: cpMem.vac[cp.id] ?? null }); }
  }
  hits.sort((a, b) => a.dist_m - b.dist_m);
  return { available: true, count_800m: hits.length, ev_count_800m: ev, items: hits.slice(0, 8) };
}

const osmMem = new Map();
const pedMem = new Map();
const COVERED_KWS = [
  "商場", "中心", "天橋", "行人隧道", "隧道", "大堂", "出口", "夾層",
  "走廊", "二樓", "一樓", "三樓", "四樓", "地庫", "平台", "車站",
  "鐵路站", "廣場", "有蓋", "站",
];

async function queryPedRouteRaw(lat1, lng1, lat2, lng2, mode = "3") {
  const stops = JSON.stringify({
    features: [
      { attributes: { Name: "Origin" }, geometry: { spatialReference: { latestWkid: 4326 }, x: lng1, y: lat1 } },
      { attributes: { Name: "MTR" }, geometry: { spatialReference: { latestWkid: 4326 }, x: lng2, y: lat2 } },
    ],
  });
  const params = new URLSearchParams({
    stops,
    travelMode: mode,
    directionsLanguage: "zh-HK",
    outSR: "4326",
    f: "json",
    returnZ: "true",
    returnDirections: "true",
    directionStyleName: "NA Campus",
  });
  try {
    const opts = (typeof AbortSignal !== "undefined" && AbortSignal.timeout) ? { signal: AbortSignal.timeout(6500) } : {};
    const r = await fetch(`${CSDI_PED_ROUTE_URL}?${params.toString()}`, opts);
    if (!r.ok) return null;
    const data = await r.json();
    if (data?.error || !data?.routes?.features?.length) return null;
    return data;
  } catch {
    return null;
  }
}

function isStepCovered(text, isMech) {
  if (isMech) return true;
  const cleaned = String(text || "").replaceAll("巴士站", "");
  return COVERED_KWS.some((k) => cleaned.includes(k));
}

function parsePedRoute(data, travelMode) {
  try {
    const rf = data.routes.features[0];
    const paths = rf.geometry?.paths?.[0];
    if (!Array.isArray(paths) || paths.length < 2) return null;
    const totalLen = Number(rf.attributes?.Total_Length ?? paths[paths.length - 1][3] ?? 0);
    if (!(totalLen > 0)) return null;
    const dirObj = data.directions?.[0] || {};
    const summary = dirObj.summary || {};
    const totalTime = Number(summary.totalTime ?? totalLen / 60);
    const dirFeats = dirObj.features || [];

    const steps = [];
    let cum = 0, escCount = 0, liftCount = 0, stairsCount = 0, coveredLen = 0;
    const highlights = [], seenHl = new Set();
    for (const df of dirFeats) {
      const a = df.attributes || {};
      const segLen = Number(a.length || 0);
      const text = String(a.text || "").trim();
      const isEsc = text.includes("自動扶梯") || text.includes("扶手電梯");
      const isLift = text.includes("搭乘電梯") || text.includes("升降機");
      const isStairs = text.includes("走樓梯") || text.includes("樓梯");
      const isMech = isEsc || isLift;
      const isCov = isStepCovered(text, isMech);
      if (isEsc) escCount++;
      if (isLift) liftCount++;
      if (isStairs) stairsCount++;
      if (isCov && segLen > 0) coveredLen += segLen;
      steps.push({ s0: cum, s1: cum + segLen, segLen, isMech, isCov });
      cum += segLen;
      if (highlights.length < 4 && text.includes("沿")) {
        const m = text.match(/沿\s*([^\s，。]+?)(?:\s*朝|\s*行走|\s*$)/);
        if (m) {
          const hl = m[1].replace(/(過路處|車輛出入口)$/, "").replace(/[\s\u3000]+/g, "");
          if (hl && !seenHl.has(hl) && !["並直行", "右邊", "左邊", "前方", "繼續"].some((b) => hl.includes(b))) { seenHl.add(hl); highlights.push(hl); }
        }
      }
    }

    const flagsAt = (mv) => {
      for (const st of steps) {
        if (st.segLen > 0 && mv >= st.s0 && mv <= st.s1 + 0.05) return [st.isMech, st.isCov];
      }
      return [false, false];
    };

    let mechVert = 0;
    const spans = [];
    let curSpan = [];
    const outdoorPts = [];
    const vFlags = [];

    for (let i = 0; i < paths.length; i++) {
      const pt = paths[i];
      const lngP = Number(pt[0]), latP = Number(pt[1]);
      const zP = Number(pt[2] ?? 0), mP = Number(pt[3] ?? 0);
      let isM = false, isC = false;
      if (i === 0) {
        [isM, isC] = flagsAt(0.01);
      } else {
        const prev = paths[i - 1];
        const prevM = Number(prev[3] ?? 0), prevZ = Number(prev[2] ?? zP);
        [isM, isC] = flagsAt(0.5 * (prevM + mP));
        if (isM) {
          mechVert += Math.abs(zP - prevZ);
          if (curSpan.length) { spans.push(curSpan); curSpan = []; }
        } else {
          if (!curSpan.length) curSpan.push([prevM, prevZ]);
          curSpan.push([mP, zP]);
        }
      }
      vFlags.push([mP, zP, isM, isC]);
      if (!isC) outdoorPts.push([latP, lngP]);
    }
    if (curSpan.length) spans.push(curSpan);

    let outUp = 0, outDown = 0, maxGrade = 0;
    for (const sp of spans) {
      if (sp.length < 2) continue;
      const rs = [sp[0]];
      for (let i = 1; i < sp.length - 1; i++) {
        if (sp[i][0] - rs[rs.length - 1][0] >= 8) rs.push(sp[i]);
      }
      const last = sp[sp.length - 1];
      if (rs[rs.length - 1] !== last) rs.push(last);
      for (let j = 1; j < rs.length; j++) {
        const ds = rs[j][0] - rs[j - 1][0], dz = rs[j][1] - rs[j - 1][1];
        if (dz > 0.35) outUp += dz;
        else if (dz < -0.35) outDown += Math.abs(dz);
        if (ds >= 6) maxGrade = Math.max(maxGrade, (Math.abs(dz) / ds) * 100);
      }
    }

    const outdoorClimb = +Math.max(outUp, outDown).toFixed(1);
    const coveredPct = Math.min(100, Math.round((coveredLen / Math.max(1, totalLen)) * 100));

    const nPts = paths.length;
    const stepRc = Math.max(1, Math.ceil(nPts / 88));
    const routeCoords = [];
    for (let i = 0; i < nPts; i += stepRc) routeCoords.push([+Number(paths[i][1]).toFixed(6), +Number(paths[i][0]).toFixed(6)]);
    const lastLl = [+Number(paths[nPts - 1][1]).toFixed(6), +Number(paths[nPts - 1][0]).toFixed(6)];
    const prevLl = routeCoords[routeCoords.length - 1];
    if (prevLl[0] !== lastLl[0] || prevLl[1] !== lastLl[1]) routeCoords.push(lastLl);

    const keepIdx = new Set([0, nPts - 1]);
    for (let i = 1; i < nPts; i++) {
      if (vFlags[i][2] !== vFlags[i - 1][2]) { keepIdx.add(i - 1); keepIdx.add(i); }
    }
    const stepPf = Math.max(1, Math.ceil(nPts / 30));
    for (let i = 0; i < nPts; i += stepPf) {
      if (keepIdx.size >= 36) break;
      keepIdx.add(i);
    }
    const profile = [...keepIdx].sort((a, b) => a - b).map((i) => ({
      dist_m: Math.round(vFlags[i][0]),
      mpd: +vFlags[i][1].toFixed(1),
      mech: vFlags[i][2],
      covered: vFlags[i][3],
    }));

    let terrainLevel = "poor", terrainLabel = "長命斜／多段樓梯";
    if (outdoorClimb <= 8 && stairsCount === 0) {
      terrainLevel = "good";
      terrainLabel = mechVert >= 5 ? "平路／機械代勞易行" : "全平路／極輕微起伏";
    } else if (outdoorClimb <= 20 && stairsCount <= 2) {
      terrainLevel = "mid";
      terrainLabel = "緩斜／少許梯級";
    }

    return {
      source: "csdi_3dpn",
      travel_mode: travelMode,
      walk_m: Math.round(totalLen),
      walk_min: Math.max(1, Math.round(totalTime)),
      origin_mpd: +Number(paths[0][2]).toFixed(1),
      dest_mpd: +Number(paths[nPts - 1][2]).toFixed(1),
      net_diff_m: +(Number(paths[0][2]) - Number(paths[nPts - 1][2])).toFixed(1),
      climb_to_mtr_m: +outUp.toFixed(1),
      climb_home_m: +outDown.toFixed(1),
      max_climb_m: outdoorClimb,
      mech_vert_m: +mechVert.toFixed(1),
      max_grade_pct: +Math.min(35, maxGrade).toFixed(1),
      stairs_count: stairsCount,
      escalator_count: escCount,
      lift_count: liftCount,
      covered_pct: coveredPct,
      route_highlights: highlights,
      profile,
      route_coords: routeCoords,
      outdoor_points: outdoorPts,
      terrain_label_tc: terrainLabel,
      terrain_level: terrainLevel,
    };
  } catch {
    return null;
  }
}

async function fetchPedRoute(lat1, lng1, lat2, lng2) {
  const key = `${lat1.toFixed(4)},${lng1.toFixed(4)}->${lat2.toFixed(4)},${lng2.toFixed(4)}`;
  const hit = pedMem.get(key);
  if (hit && Date.now() - hit.ts < 1800000) return hit.data;

  let [recRaw, bfRaw] = await Promise.all([
    queryPedRouteRaw(lat1, lng1, lat2, lng2, "3"),
    queryPedRouteRaw(lat1, lng1, lat2, lng2, "2"),
  ]);
  let primaryMode = "3";
  if (!recRaw) {
    recRaw = await queryPedRouteRaw(lat1, lng1, lat2, lng2, "1");
    primaryMode = "1";
  }
  const parsed = recRaw ? parsePedRoute(recRaw, primaryMode) : null;
  if (parsed) {
    let bfInfo = { available: false, walk_m: null, walk_min: null, detour_m: null };
    if (bfRaw) {
      const bfRf = bfRaw.routes?.features?.[0];
      const bfLen = Number(bfRf?.attributes?.Total_Length || 0);
      const bfTime = Number(bfRaw.directions?.[0]?.summary?.totalTime ?? bfLen / 60);
      if (bfLen > 0) {
        bfInfo = {
          available: true,
          walk_m: Math.round(bfLen),
          walk_min: Math.max(1, Math.round(bfTime)),
          detour_m: Math.max(0, Math.round(bfLen - parsed.walk_m)),
        };
      }
    }
    parsed.barrier_free = bfInfo;
  }
  if (pedMem.size > 128) pedMem.clear();
  pedMem.set(key, { ts: Date.now(), data: parsed });
  return parsed;
}
async function fetchOsm(lat, lng) {
  const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
  const cached = osmMem.get(key);
  if (cached && Date.now() - cached.ts < 900000) return cached.data;
  const q = `[out:json][timeout:8];(nwr(around:1200,${lat},${lng})["amenity"="library"];nwr(around:1200,${lat},${lng})["leisure"="sports_centre"];nwr(around:900,${lat},${lng})["leisure"~"^(park|nature_reserve)$"];nwr(around:1500,${lat},${lng})["boundary"="national_park"];nwr(around:600,${lat},${lng})["amenity"="marketplace"];nwr(around:600,${lat},${lng})["shop"="supermarket"];nwr(around:350,${lat},${lng})["amenity"~"^(restaurant|cafe|fast_food|bank|post_office|pharmacy)$"];nwr(around:350,${lat},${lng})["shop"="convenience"];nwr(around:800,${lat},${lng})["amenity"~"^(kindergarten|childcare)$"];nwr(around:1000,${lat},${lng})["amenity"~"^(clinic|hospital)$"];nwr(around:1000,${lat},${lng})["amenity"~"^(community_centre|social_facility)$"];nwr(around:250,${lat},${lng})["amenity"="fire_station"];nwr(around:120,${lat},${lng})["amenity"="school"];node(around:300,${lat},${lng})["highway"="bus_stop"];way(around:500,${lat},${lng})["waterway"~"^(river|stream|canal|drain)$"];way(around:500,${lat},${lng})["natural"="coastline"];way(around:180,${lat},${lng})["highway"~"^(motorway|trunk|primary)$"];way(around:180,${lat},${lng})["railway"~"^(rail|light_rail|subway)$"];way(around:350,${lat},${lng})["highway"]["tunnel"="yes"];nwr(around:350,${lat},${lng})["landuse"="industrial"];nwr(around:350,${lat},${lng})["amenity"~"^(waste_disposal|waste_transfer_station|bus_station)$"];way(around:100,${lat},${lng})["building"];);out tags center;`;
  let elems = null;
  for (const u of ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]) {
    try {
      const r = await fetch(u, { method: "POST", body: new URLSearchParams({ data: q }) });
      if (r.ok) { const j = await r.json(); if (Array.isArray(j.elements)) { elems = j.elements; break; } }
    } catch {}
  }
  if (!elems) return { available: false };
  const lists = { libraries: [], sports: [], parks: [], country_parks: [], markets: [], supermarkets: [], kindergartens: [], clinics_hospitals: [], community: [] };
  const c = { food_services_350m: 0, essentials_300m: 0, supermarket_300m: 0, market_300m: 0, pharmacy_300m: 0, convenience_300m: 0, bus_stops_300m: 0, major_roads_180m: 0, elevated_rail_180m: 0, railway_180m: 0, fire_station_250m: 0, school_120m: 0, tunnel_350m: 0, industrial_350m: 0, waste_or_bus_350m: 0, buildings_100m: 0, west_buildings_90m: 0 };
  const rdNames = [], seenRd = new Set(), wb = new Set(); let minW = null, minC = null;
  for (const el of elems) {
    const t = el.tags || {};
    const la = el.lat ?? el.center?.lat, lo = el.lon ?? el.center?.lon;
    const d = (la != null && lo != null) ? haversineM(lat, lng, la, lo) : 9999;
    const nm = (t["name:zh-Hant"] || t["name:zh"] || t.name || t["name:en"] || "").trim();
    const mp = (type) => ({ name: nm, type, lat: +la.toFixed(6), lng: +lo.toFixed(6), dist_m: Math.round(d), walk_min: Math.max(1, Math.round(d * 1.25 / 75)) });
    if (la != null && nm) {
      if (t.amenity === "library") lists.libraries.push(mp("library"));
      if (t.leisure === "sports_centre") lists.sports.push(mp("sports"));
      if (["park","nature_reserve"].includes(t.leisure)) lists.parks.push(mp("park"));
      if (t.boundary === "national_park") lists.country_parks.push(mp("country_park"));
      if (t.amenity === "marketplace") lists.markets.push(mp("market"));
      if (t.shop === "supermarket") lists.supermarkets.push(mp("supermarket"));
      if (["kindergarten","childcare"].includes(t.amenity)) lists.kindergartens.push(mp("kindergarten"));
      if (["clinic","hospital"].includes(t.amenity)) lists.clinics_hospitals.push(mp("clinic"));
      if (["community_centre","social_facility"].includes(t.amenity)) lists.community.push(mp("community"));
    }
    if (t.highway === "bus_stop" && d <= 310) c.bus_stops_300m++;
    if (d <= 360 && (["restaurant","cafe","fast_food","bank","post_office","pharmacy"].includes(t.amenity) || t.shop === "convenience")) c.food_services_350m++;
    if (d <= 310) {
      if (t.shop === "supermarket") { c.supermarket_300m++; c.essentials_300m++; }
      if (t.amenity === "marketplace") { c.market_300m++; c.essentials_300m++; }
      if (t.amenity === "pharmacy") { c.pharmacy_300m++; c.essentials_300m++; }
      if (t.shop === "convenience") { c.convenience_300m++; c.essentials_300m++; }
    }
    if (["motorway","trunk","primary"].includes(t.highway) && t.tunnel !== "yes" && d <= 220) { c.major_roads_180m++; const rn = t["name:zh"] || t.name || ""; if (rn && !seenRd.has(rn) && rdNames.length < 3) { seenRd.add(rn); rdNames.push(rn); } }
    if (t.highway && t.tunnel === "yes" && d <= 380) c.tunnel_350m++;
    if (["rail","light_rail","subway"].includes(t.railway) && d <= 200) { c.railway_180m++; if (t.bridge === "yes") c.elevated_rail_180m++; }
    if (t.amenity === "fire_station" && d <= 270) c.fire_station_250m++;
    if (t.amenity === "school" && d <= 135) c.school_120m++;
    if (t.landuse === "industrial" && d <= 380) c.industrial_350m++;
    if (["waste_disposal","waste_transfer_station","bus_station"].includes(t.amenity) && d <= 380) { c.waste_or_bus_350m++; wb.add(t.amenity.includes("waste") ? "垃圾／廢物設施" : "巴士總站"); }
    if (el.type === "way" && t.building && t.building !== "construction" && d <= 130) { c.buildings_100m++; if (lo != null && lo < lng && d <= 95) c.west_buildings_90m++; }
    if (["river","stream","canal","drain"].includes(t.waterway)) minW = minW == null ? d : Math.min(minW, d);
    if (t.natural === "coastline") minC = minC == null ? d : Math.min(minC, d);
  }
  const ded = (arr, lim = 6) => {
    arr.sort((a, b) => a.dist_m - b.dist_m); const out = [], s = new Set();
    for (const x of arr) { const k = x.name.replace(/\s+/g, "").toLowerCase(); if (!s.has(k)) { s.add(k); out.push(x); if (out.length >= lim) break; } }
    return out;
  };
  const data = { available: true, counts: c, libraries: ded(lists.libraries, 5), sports: ded(lists.sports, 5), parks: ded(lists.parks, 6), country_parks: ded(lists.country_parks, 3), markets: ded(lists.markets, 5), supermarkets: ded(lists.supermarkets, 6), kindergartens: ded(lists.kindergartens, 6), clinics_hospitals: ded(lists.clinics_hospitals, 6), community: ded(lists.community, 5), major_road_names: rdNames, waste_bus_labels: [...wb], min_waterway_m: minW != null ? Math.round(minW) : null, min_coast_m: minC != null ? Math.round(minC) : null };
  osmMem.set(key, { ts: Date.now(), data });
  return data;
}

const fmtPoi = (x) => x ? `${x.name}（${x.dist_m}m / ${x.walk_min}分）` : "公開地圖未見";

const SEARCH_NOISE_WORDS = [
  "除顫器", "心臟除顫", "aed", "智郵站", "智郵寄", "流動郵政局", "郵箱", "郵筒",
  "公廁", "公共廁所", "垃圾收集站", "廢物轉運", "變電站", "配電站", "泵房",
  "公眾電話", "燈柱", "避雨亭", "停車場出入口", "ipostal", "post box",
  "public toilet", "defibrillator",
];
const normSearch = (s) => String(s || "").toLowerCase().replace(/[\s\-·,，。()（）/／]+/g, "");
const isSearchNoise = (it) => {
  const blob = `${it.name_tc || ""} ${it.name_en || ""}`.toLowerCase();
  return SEARCH_NOISE_WORDS.some((w) => blob.includes(w));
};
function isSearchRelevant(q, it) {
  const qn = normSearch(q);
  if (!qn) return false;
  const cn = normSearch(`${it.name_tc || ""} ${it.name_en || ""} ${it.sub_tc || ""}`);
  if (cn.includes(qn)) return true;
  const cjk = [...qn].filter((ch) => ch >= "\u4e00" && ch <= "\u9fff");
  if (cjk.length) {
    const uniq = [...new Set(cjk)];
    const hits = uniq.filter((ch) => cn.includes(ch)).length;
    const need = uniq.length === 1 ? 1 : Math.max(2, Math.ceil(uniq.length * 0.5));
    return hits >= need;
  }
  const tokens = String(q || "").toLowerCase().split(/[\s\-·,，。()（）]+/).filter((t) => t.length >= 2);
  if (!tokens.length) return cn.includes(qn);
  return tokens.every((t) => cn.includes(t));
}

export async function clientSearchAddresses(q) {
  const s = (q || "").trim();
  if (!s) return [];
  const out = [], seenNames = new Set();
  const push = (it, skipRel = false) => {
    if (isSearchNoise(it)) return;
    if (!skipRel && !isSearchRelevant(s, it)) return;
    const nkey = normSearch(it.name_tc);
    if (!nkey || seenNames.has(nkey)) return;
    if (out.some((ex) => normSearch(ex.name_tc) === nkey && haversineM(ex.lat, ex.lng, it.lat, it.lng) <= 300)) return;
    seenNames.add(nkey);
    out.push(it);
  };
  LOCAL_PLACES.filter((p) => p.name_tc.includes(s) || p.sub_tc.includes(s)).slice(0, 6).forEach((p) => push({ ...p, source: "local" }, true));
  if (s.length >= 2) {
    const enc = encodeURIComponent(s);
    const [mRes, aRes] = await Promise.allSettled([
      fetch(`https://www.map.gov.hk/gs/api/v1.0.0/locationSearch?q=${enc}`).then((r) => r.ok ? r.json() : []),
      fetch(`https://www.als.gov.hk/lookup?q=${enc}&n=6`, { headers: { Accept: "application/json" } }).then((r) => r.ok ? r.json() : {}),
    ]);
    if (mRes.status === "fulfilled" && Array.isArray(mRes.value)) {
      for (const it of mRes.value.slice(0, 10)) {
        const [lat, lng] = hk80ToWgs84(+it.x, +it.y);
        if (inHK(lat, lng) && (it.nameZH || it.nameEN)) push({ name_tc: it.nameZH || it.nameEN, name_en: it.nameEN || it.nameZH, sub_tc: [it.districtZH, it.addressZH].filter(Boolean).join(" · ") || "地政總署", lat: +lat.toFixed(6), lng: +lng.toFixed(6), source: "landsd" });
      }
    }
    if (aRes.status === "fulfilled" && Array.isArray(aRes.value?.SuggestedAddress)) {
      for (const e of aRes.value.SuggestedAddress.slice(0, 6)) {
        const prem = e.Address?.PremisesAddress, geo = prem?.GeospatialInformation;
        const lat = +geo?.Latitude, lng = +geo?.Longitude, chi = prem?.ChiPremisesAddress || {};
        const nt = (chi.BuildingName || chi.ChiEstate?.EstateName || `${chi.ChiStreet?.StreetName || ""}${chi.ChiStreet?.BuildingNoFrom || ""}`).trim();
        if (inHK(lat, lng) && nt) push({ name_tc: nt, name_en: nt, sub_tc: [chi.ChiDistrict?.DcDistrict, chi.ChiEstate?.EstateName].filter(Boolean).join(" · ") || "政府地址查詢服務", lat: +lat.toFixed(6), lng: +lng.toFixed(6), source: "als" });
      }
    }
  }
  return out.slice(0, 8);
}

function buildEnvLayerJs(osm, flight, pending = false) {
  if (pending) {
    return {
      id: "environment", group: "daily", title_tc: "環境舒適層（24h・西斜估算）",
      level: "mid", badge_tc: "補充估算中…", pending: true,
      headline_tc: `⏳ 正在由公開地圖補充周邊噪音／氣味源與西斜估算…（${flight.note_tc}）`,
      explanation_tc: "核心官方數據已先行顯示，公開地圖（OSM）補充完成後會自動更新此格。",
      is_estimate: true, stress_score: 0, west_sun_exposed: false,
      metrics: ["主幹道／鐵路*", "消防局／學校／總站*", "隧道／工業／航道*", "西斜／採光遮擋*"].map((k) => ({ label: k, value: "載入中…" })),
    };
  }
  if (osm.available) {
    const c = osm.counts, al = []; let stress = 0;
    if (c.major_roads_180m > 0) { stress += 2; al.push(`近主幹道${osm.major_road_names.length ? `（${osm.major_road_names.join("、")}）` : ""}`); }
    if (c.elevated_rail_180m > 0) { stress += 2; al.push("180m 內有架空鐵路"); } else if (c.railway_180m > 0) { stress += 1; al.push("180m 內近鐵路"); }
    if (c.fire_station_250m > 0) { stress += 1; al.push("250m 內有消防局（留意夜間出車響咹）"); }
    if (c.school_120m > 0) { stress += 1; al.push("120m 內有學校（留意早會鐘聲）"); }
    if (flight.near_corridor) { stress += 1; al.push("靠近機場航道*"); }
    if (c.tunnel_350m > 0) { stress += 1; al.push("350m 內有隧道口"); }
    if (c.industrial_350m > 0) { stress += 1; al.push("350m 內有工業區"); }
    if (c.waste_or_bus_350m > 0) { stress += 1; al.push(`近${osm.waste_bus_labels.join("／")}`); }
    const westExp = c.west_buildings_90m <= 3;
    return {
      id: "environment", group: "daily", title_tc: "環境舒適層（24h・西斜估算）",
      level: stress >= 4 ? "poor" : (stress >= 2 ? "mid" : "good"), badge_tc: stress >= 4 ? "壓力偏高" : (stress >= 2 ? "留意時段" : "相對寧靜"),
      headline_tc: al.length ? `按距離估算偵測到：${al.slice(0, 3).join("；")}。` : "180–350m 內未見明顯噪音／氣味源標記。",
      explanation_tc: `日照與西斜（估算）：${westExp ? "西面遮擋較少，向西單位下午西斜較明顯（建議下午 3–5 時睇樓）" : "西面有建築遮擋，實際視乎樓層與坐向"}。⚠ 按公開地圖距離估算，並非實測數據；建議平日及夜晚親身去睇。`,
      is_estimate: true, stress_score: stress, west_sun_exposed: westExp,
      metrics: [
        { label: "主幹道／鐵路 (180m*)", value: `${c.major_roads_180m} / ${c.railway_180m}（架空${c.elevated_rail_180m}）` },
        { label: "消防局／學校／總站*", value: `${c.fire_station_250m} / ${c.school_120m} / ${c.waste_or_bus_350m}` },
        { label: "隧道／工業／航道*", value: `${c.tunnel_350m} / ${c.industrial_350m} / ${flight.near_corridor ? "近" : "遠"}` },
        { label: "西斜／採光遮擋*", value: westExp ? "西斜較明顯" : "西面有遮擋" },
      ],
    };
  }
  return {
    id: "environment", group: "daily", title_tc: "環境舒適層（24h・西斜估算）",
    level: "mid", badge_tc: "待查（離線）", headline_tc: "公開地圖暫時繁忙；按距離估算未作推測。",
    explanation_tc: `${flight.note_tc} 建議平日早晚親身聽噪音及確認西斜坐向。`,
    is_estimate: true, stress_score: 0, west_sun_exposed: false,
    metrics: ["主幹道／鐵路*", "消防局／學校／總站*", "隧道／工業／航道*", "西斜／採光遮擋*"].map((k) => ({ label: k, value: "公開數據未有提供" })),
  };
}

function buildViewingScheduleJs(osm, westExp, isNonMtr) {
  const slots = [];
  if (osm.available) {
    const c = osm.counts;
    if (c.major_roads_180m > 0 || c.elevated_rail_180m > 0 || c.school_120m > 0) slots.push("平日 08:00–09:00（聽返工返學車聲／鐵路聲）");
    if (c.fire_station_250m > 0 || c.major_roads_180m > 0) slots.push("平日 21:00 後（聽夜間靜音與應急車響咹）");
  }
  if (westExp) slots.push("晴天下午 15:30–17:00（實測西斜熱力同冷氣負荷）");
  if (!slots.length) {
    slots.push("平日放工時段 18:30（實測真實候車／排隊人流與環境噪音）");
    slots.push("晴天下午 15:30–17:00（確認實際座向同西斜曝曬）");
  }
  if (isNonMtr) slots.push("同時試搭一次巴士／渡輪接駁繁忙時段");
  return "建議睇樓時段：" + slots.slice(0, 3).join(" ＋ ") + "——唔好只喺星期六中午睇一次就落決定。";
}

export async function clientEnrichOsm(lat, lng) {
  const osm = await fetchOsm(lat, lng);
  const flight = checkFlight(lat, lng);
  const envLayer = buildEnvLayerJs(osm, flight, false);
  const isNonMtr = !!checkIsland(lat, lng) || findNearestMtr(lat, lng)[0].straight_m > 1600;
  let amenPatch = null;
  if (osm.available) {
    const c = osm.counts;
    amenPatch = {
      essentials_300m: c.essentials_300m,
      food_services_350m: c.food_services_350m,
      essentials_label: `超${c.supermarket_300m} 街${c.market_300m} 藥${c.pharmacy_300m} 便${c.convenience_300m}（食肆/服務約${c.food_services_350m}）`,
      supermarkets: osm.supermarkets || [],
      kindergartens: osm.kindergartens || [],
      clinics_hospitals: osm.clinics_hospitals || [],
      buildings_100m: c.buildings_100m,
      community: osm.community || [],
      min_waterway_m: osm.min_waterway_m,
      min_coast_m: osm.min_coast_m,
    };
  }
  return {
    available: !!osm.available,
    environment_layer: envLayer,
    amenities_patch: amenPatch,
    viewing_schedule_tc: buildViewingScheduleJs(osm, !!envLayer.west_sun_exposed, isNonMtr),
    stress_score: envLayer.stress_score || 0,
  };
}

export async function clientBuildReport(lat, lng, name, sub) {
  const assets = await ensureAssets();
  const nearestMtrs = findNearestMtr(lat, lng), mtr = { ...nearestMtrs[0] };
  nearestMtrs[0] = mtr;
  const islandName = checkIsland(lat, lng);
  const isNonMtr = !!islandName || mtr.straight_m > 1600;

  // Instant official datasets
  const offFacs = queryOfficialFacs(assets.officialFacs, lat, lng, 1500);
  const plannedWorks = queryPlannedWorks(assets.plannedWorks, lat, lng, 8);
  const flight = checkFlight(lat, lng);

  // Fast concurrent live official APIs (NO blocking on Overpass!)
  const [pedRoute, poa, ha, carparks, slopes50, ozp, tpbApps, bdOp, hadOc] = await Promise.all([
    isNonMtr ? Promise.resolve(null) : fetchPedRoute(lat, lng, mtr.lat, mtr.lng),
    fetchPoa(lat, lng), fetchHa(), fetchCarparks(lat, lng), fetchSlopes50(lat, lng),
    fetchOzpNearby(lat, lng), fetchTpbApps(lat, lng, 250), fetchBdRecentOp(lat, lng, 150), fetchHadOcomm(lat, lng, 100),
  ]);

  const lidar = sampleLidar(assets.lidar, lat, lng);
  const pluv50 = samplePluvial(assets.rp50, lat, lng);
  const pluv200 = samplePluvial(assets.rp200, lat, lng);
  const tgKey = getGaugeKey(assets.tz, lat, lng);
  const tgMeta = assets.climate?.gauges?.[tgKey] || { code: tgKey.toUpperCase(), name_tc: tgKey.toUpperCase() };
  const pres50 = +(assets.climate?.present?.levels?.["50"]?.[tgKey] ?? 3.7);
  const pres200 = +(assets.climate?.present?.levels?.["200"]?.[tgKey] ?? 4.2);
  const lvl2050 = +(assets.climate?.projections?.["2050"]?.["SSP2-4.5"]?.median?.levels?.["50"]?.[tgKey] ?? pres50 + 0.25);
  const lvl2100 = +(assets.climate?.projections?.["2100"]?.["SSP5-8.5"]?.median?.levels?.["50"]?.[tgKey] ?? pres50 + 0.9);

  let elevProf, routeMaxPluv = 0;
  if (isNonMtr) {
    elevProf = {
      source: "non_mtr_area", travel_mode: null, walk_m: null, walk_min: null,
      origin_mpd: lidar.elev_mpd, dest_mpd: null, max_climb_m: null, mech_vert_m: 0, max_grade_pct: null,
      stairs_count: null, escalator_count: null, lift_count: null, covered_pct: null,
      barrier_free: { available: null, walk_m: null, walk_min: null, detour_m: null },
      route_highlights: [], route_coords: [], profile: [],
      terrain_label_tc: `${islandName || "非港鐵區"} · 以巴士／小巴／渡輪接駁`, terrain_level: "mid",
    };
    mtr.walk_source = "non_mtr_area";
  } else if (pedRoute) {
    elevProf = { ...pedRoute };
    const outdoorPts = elevProf.outdoor_points || [];
    delete elevProf.outdoor_points;
    mtr.walk_m = elevProf.walk_m;
    mtr.walk_min = elevProf.walk_min;
    mtr.walk_source = "csdi_3dpn";
    if (assets.rp200 && outdoorPts.length) {
      for (const [plat, plng] of outdoorPts) {
        const [x, y] = llToXy(plat, plng, assets.rp200);
        const v = assets.rp200.data[(y * assets.rp200.width + x) * 4] / 50;
        if (v > routeMaxPluv) routeMaxPluv = v;
      }
      routeMaxPluv = routeMaxPluv >= 0.15 ? +routeMaxPluv.toFixed(2) : 0;
    }
  } else {
    const rawE = [], pts = [];
    for (let i = 0; i < 25; i++) {
      const t = i / 24;
      const s = sampleLidar(assets.lidar, lat + (mtr.lat - lat) * t, lng + (mtr.lng - lng) * t);
      if (s.elev_mpd != null) { rawE.push(s.elev_mpd); pts.push({ dist_m: Math.round(mtr.walk_m * t), mpd: s.elev_mpd }); }
    }
    elevProf = {
      source: "lidar_fallback", travel_mode: null, walk_m: mtr.walk_m, walk_min: mtr.walk_min,
      origin_mpd: null, dest_mpd: null, max_climb_m: null, mech_vert_m: 0, max_grade_pct: null,
      stairs_count: null, escalator_count: null, lift_count: null, covered_pct: null,
      barrier_free: { available: null, walk_m: null, walk_min: null, detour_m: null },
      route_highlights: [], route_coords: [], profile: [], terrain_label_tc: "公開數據未有提供", terrain_level: "mid",
    };
    if (rawE.length >= 2) {
      const sm = rawE.map((_, i) => { const lo = Math.max(0, i - 1), hi = Math.min(rawE.length, i + 2); return rawE.slice(lo, hi).reduce((a, b) => a + b, 0) / (hi - lo); });
      let cTo = 0, cHome = 0, mg = 0; const seg = Math.max(12, mtr.walk_m / Math.max(1, sm.length - 1));
      for (let i = 1; i < sm.length; i++) { const df = sm[i] - sm[i - 1]; if (df > 0.6) cTo += df; else if (df < -0.6) cHome += Math.abs(df); mg = Math.max(mg, (Math.abs(df) / seg) * 100); }
      const wc = +Math.max(cTo, cHome).toFixed(1);
      const [tl, lv] = wc <= 8 ? ["全平路／極輕微起伏", "good"] : (wc <= 22 ? ["緩斜／間中上落斜", "mid"] : ["長命斜／明顯爬升", "poor"]);
      Object.assign(elevProf, { origin_mpd: rawE[0], dest_mpd: rawE[rawE.length - 1], max_climb_m: wc, max_grade_pct: +Math.min(35, mg).toFixed(1), profile: sm.map((v, i) => ({ dist_m: pts[i].dist_m, mpd: +v.toFixed(1) })), terrain_label_tc: tl, terrain_level: lv });
    }
    mtr.walk_source = "lidar_fallback";
    if (assets.rp200) {
      for (let i = 0; i < 25; i++) {
        const t = i / 24, [x, y] = llToXy(lat + (mtr.lat - lat) * t, lng + (mtr.lng - lng) * t, assets.rp200);
        const v = assets.rp200.data[(y * assets.rp200.width + x) * 4] / 50;
        if (v > routeMaxPluv) routeMaxPluv = v;
      }
      routeMaxPluv = routeMaxPluv >= 0.15 ? +routeMaxPluv.toFixed(2) : 0;
    }
  }

  // 18-hub commute matrix
  const baseWalk = isNonMtr ? 0 : mtr.walk_min;
  const commuteHubs = [];
  for (const [code, label] of WORK_HUBS_18) {
    const est = mtrRouteEst(mtr.code, code);
    if (!est) continue;
    const ow = baseWalk + est.minutes, dr = ow * 2, ah = Math.round((dr * 240) / 60);
    const f = assets.fares[`${mtr.code}-${code}`] ?? assets.fares[`${code}-${mtr.code}`] ?? null;
    commuteHubs.push({
      dest_code: code, dest: label, transfers: est.transfers, rail_only: isNonMtr,
      one_way_min: ow, daily_roundtrip_min: dr, annual_hours: ah, annual_days: +(ah / 24).toFixed(1),
      single_fare_hkd: f, annual_fare_hkd: f != null ? Math.round(f * 480) : null,
    });
  }
  const commuteAnnual = commuteHubs.filter((x) => ["CEN", "ADM", "KWT", "TST"].includes(x.dest_code));
  const cenAnn = commuteHubs.find((x) => x.dest_code === "CEN");

  const nearHs = assets.hotspots.map((h) => ({ ...h, dist_m: Math.round(haversineM(lat, lng, +h.lat, +h.lng)) })).filter((x) => x.dist_m <= 900).sort((a, b) => a.dist_m - b.dist_m);
  const nearCa = assets.coastalAreas.map((c) => ({ ...c, dist_m: Math.round(haversineM(lat, lng, c.lat, c.lng)) })).filter((x) => x.dist_m <= 1200).sort((a, b) => a.dist_m - b.dist_m);

  // Layer 1: Traffic
  const is3dpn = elevProf.source === "csdi_3dpn";
  const climb = elevProf.max_climb_m, flEq = climb != null ? Math.round(climb / 3) : null;
  const stairsN = elevProf.stairs_count, escN = elevProf.escalator_count || 0, liftN = elevProf.lift_count || 0;
  const covPct = elevProf.covered_pct, bfInfo = elevProf.barrier_free || {};
  const cp0 = carparks.items[0];
  let l1Lv, l1Bg, l1Headline, l1Exp, l1Metrics;
  if (isNonMtr) {
    l1Lv = "mid"; l1Bg = "需接駁出入";
    l1Headline = `屬${islandName ? `離島渡輪區（${islandName}）` : "非港鐵步行範圍"}，最近港鐵為${mtr.name_tc}站（直線約 ${(mtr.straight_m / 1000).toFixed(1)} km），不作跨區步行爬升計算。`;
    l1Exp = `日常出入主要依賴${islandName ? "渡輪／島內步行" : "巴士、專線小巴或輕鐵"}。${carparks.available ? ` 800m 內有 ${carparks.count_800m} 個公眾停車場（${carparks.ev_count_800m} 個設 EV 充電）。` : ""}`;
    l1Metrics = [
      { label: "最近港鐵（非步行）", value: `${mtr.name_tc}（直線 ${(mtr.straight_m / 1000).toFixed(1)}km）` },
      { label: "公眾停車場／EV (800m)", value: carparks.available ? `${carparks.count_800m} 個 (${carparks.ev_count_800m} EV)` : "未有提供" },
      { label: "通勤卡顯示基準", value: "僅計抵港鐵站後車程" },
      { label: "接駁建議", value: islandName ? "渡輪時刻表／島內交通" : "巴士／小巴／輕鐵" },
    ];
  } else {
    l1Lv = (mtr.walk_min <= 8 && elevProf.terrain_level === "good") ? "good" : (elevProf.terrain_level === "poor" || mtr.walk_min > 15 ? "poor" : "mid");
    l1Bg = (mtr.walk_min <= 8 && elevProf.terrain_level === "good") ? "平路易行" : (elevProf.terrain_level === "poor" ? (is3dpn ? "長命斜／多梯級" : "長命斜留意") : (mtr.walk_min > 15 ? "遠離港鐵" : "一般步程"));
    let painTxt, bfTxt = "", hlTxt = "";
    if (is3dpn) {
      painTxt = elevProf.terrain_level === "good"
        ? `室外基本全平路（步行爬升 ${climb.toFixed(0)}m，0 段樓梯，有蓋約 ${covPct}%）${escN + liftN > 0 ? "（商場／站內有扶手電梯或升降機代勞）" : ""}`
        : (elevProf.terrain_level === "mid" ? `室外爬升約 ${climb.toFixed(0)}m，途經 ${stairsN} 段樓梯（有蓋約 ${covPct}%）` : `室外爬升約 ${climb.toFixed(0)}m（≈${flEq} 層樓），途經 ${stairsN} 段樓梯（有蓋約 ${covPct}%）`);
      l1Headline = `往${mtr.name_tc}站 3D 實行路線約 ${mtr.walk_min} 分鐘（${mtr.walk_m}m），${painTxt}。`;
      bfTxt = bfInfo.available ? `無障礙路線：${bfInfo.walk_m}m（約 ${bfInfo.walk_min} 分鐘，繞路 +${bfInfo.detour_m}m）。` : "官方 3D 網絡暫未見全段無障礙路徑。";
      hlTxt = elevProf.route_highlights?.length ? `經 ${elevProf.route_highlights.join(" → ")}。` : "";
    } else {
      painTxt = climb == null ? "坡度未有提供" : (climb <= 8 ? `全平路（最多爬升 ${climb.toFixed(0)}m）` : `要爬約 ${flEq} 層樓高嘅斜路（總爬升 ${climb.toFixed(0)}m）`);
      l1Headline = `往${mtr.name_tc}站步行約 ${mtr.walk_min} 分鐘（${mtr.walk_m}m），${painTxt}。`;
      bfTxt = "3D 行人網絡未覆蓋此點，回退至 LiDAR 裸地直線估算。";
    }
    l1Exp = `${cenAnn ? `返中環每日來回 ${cenAnn.daily_roundtrip_min} 分鐘，一年約 ${cenAnn.annual_hours} 小時（≈ ${cenAnn.annual_days} 日）${cenAnn.annual_fare_hkd ? `，港鐵八達通年費估算約 HK$${cenAnn.annual_fare_hkd.toLocaleString()}。` : "。"}` : ""} ${hlTxt} ${bfTxt}${carparks.available ? ` 800m 內有 ${carparks.count_800m} 個公眾停車場（${carparks.ev_count_800m} 個設 EV 充電）。` : ""}`;
    l1Metrics = [
      { label: "最近港鐵／3D步程", value: `${mtr.name_tc} ${mtr.walk_min}分（${mtr.walk_m}m）` },
      { label: is3dpn ? "有蓋比例／室外爬升" : "室外爬升 (LiDAR*)", value: is3dpn ? `有蓋 ${covPct}% · ${climb.toFixed(0)}m` : (climb != null ? `${climb.toFixed(0)}m` : "未有提供") },
      { label: is3dpn ? "樓梯／扶手梯／🛗" : "停車場／EV (800m)", value: is3dpn ? `${stairsN}梯 · ${escN}扶 · ${liftN}🛗` : (carparks.available ? `${carparks.count_800m} 個 (${carparks.ev_count_800m} EV)` : "未有提供") },
      { label: "返中環年時間／車費*", value: cenAnn && cenAnn.annual_fare_hkd ? `${cenAnn.annual_hours}h (${cenAnn.annual_days}日) / $${cenAnn.annual_fare_hkd.toLocaleString()}` : "未有提供" },
    ];
  }
  const layerTraffic = {
    id: "traffic", group: "daily", title_tc: "交通層（3D 行路痛苦指數／接駁）", level: l1Lv, badge_tc: l1Bg,
    headline_tc: l1Headline, explanation_tc: l1Exp, basis_tc: WALK_BASIS_TC,
    is_estimate: true, is_non_mtr: isNonMtr, nearest_mtr: nearestMtrs, elevation_profile: elevProf,
    commute_annual: commuteAnnual, commute_hubs: commuteHubs, carparks, metrics: l1Metrics,
    extra_note: cp0 ? `最近停車場：${cp0.name} (${cp0.dist_m}m${cp0.vacancy != null ? ` · 空位 ${cp0.vacancy}` : ""})` : "",
  };

  // Layer 2: Official LCSD Recreational Livability + FEHD Markets (instant!)
  const lib0 = offFacs.libraries[0], sc0 = offFacs.sports[0];
  const pkNear = [...offFacs.parks, ...offFacs.rec_grounds].sort((a, b) => a.dist_m - b.dist_m)[0];
  const sp0 = offFacs.pools[0], pet0 = offFacs.pet_parks[0], bch0 = offFacs.beaches[0], mkt0 = offFacs.markets[0];
  const rec500 = offFacs.rec_500m, rec1000 = offFacs.rec_1000m;
  const greenPct = ozp.available ? (ozp.green_ratio_pct ?? 0) : null;
  let recLv, recLbl, recSum;
  if (rec500 >= 3 || (rec500 >= 2 && (greenPct ?? 0) >= 15)) {
    recLv = "good"; recLbl = "康樂休憩極佳";
    recSum = `500m 內有 ${rec500} 個官方康樂／公園設施（1km 內 ${rec1000} 個）${greenPct != null ? `，周邊法定綠化／休憩佔約 ${greenPct}%` : ""} —— 落樓散步、跑步或帶小朋友放電非常宜居。`;
  } else if (rec500 >= 1 || rec1000 >= 3) {
    recLv = "mid"; recLbl = "康樂配套足夠";
    recSum = `500m 內有 ${rec500} 個官方康樂／公園設施（1km 內 ${rec1000} 個）${greenPct != null ? `，周邊法定綠化／休憩佔約 ${greenPct}%` : ""} —— 基本運動休憩方便。`;
  } else {
    recLv = "poor"; recLbl = "康樂偏少";
    recSum = `500m 內官方康樂設施較少（${rec500} 個；1km 內 ${rec1000} 個），建議實地確認屋苑會所或休憩空間。`;
  }
  const exRec = [];
  if (sp0 && sp0.dist_m <= 1200) exRec.push(`泳池：${fmtPoi(sp0)}`);
  if (pet0 && pet0.dist_m <= 1000) exRec.push(`寵物共享公園：${fmtPoi(pet0)}`);
  if (bch0 && bch0.dist_m <= 1500) exRec.push(`泳灘：${fmtPoi(bch0)}`);
  const l2 = {
    id: "amenities", group: "daily", title_tc: "生活配套層（官方康樂宜居）", level: recLv, badge_tc: recLbl,
    headline_tc: recSum,
    explanation_tc: `官方設施距離：圖書館 ${fmtPoi(lib0)}；體育館 ${fmtPoi(sc0)}；公園／遊樂場 ${fmtPoi(pkNear)}；公眾街市 ${fmtPoi(mkt0)}。${exRec.length ? ` ${exRec.join("；")}。` : ""}`,
    basis_tc: "香港特區政府 CSDI 官方資料集：康文署（圖書館、體育館、公園、泳池、康樂場地、寵物共享公園、泳灘）及食環署公眾街市；超／藥／食肆由 OpenStreetMap 背景補充。",
    is_estimate: false, essentials_300m: null,
    recreation_livability: { rec_500m: rec500, rec_1000m: rec1000, ozp_green_ratio_pct: greenPct, level: recLv, label_tc: recLbl, summary_tc: recSum, nearest_pool: sp0, nearest_pet_park: pet0, nearest_beach: bch0 },
    metrics: [
      { label: "官方公園／休憩 (LCSD)", value: fmtPoi(pkNear) },
      { label: "體育館／圖書館 (LCSD)", value: (sc0 && lib0) ? `${sc0.dist_m}m / ${lib0.dist_m}m` : fmtPoi(sc0 || lib0) },
      { label: "公眾街市 (FEHD)", value: fmtPoi(mkt0) },
      { label: "300m 日常補給 (OSM*)", value: "街市即時載入；超／藥／便補充中…" },
    ],
  };

  // Layer 3: School net
  const secTxt = poa.secondary ? `${poa.secondary.code}（${poa.secondary.district_tc}）` : "未有提供";
  const l3 = {
    id: "school_family", group: "daily", title_tc: "校網／家庭層", level: poa.net_code ? "good" : "mid", badge_tc: poa.net_code ? `${poa.net_code} 校網` : "未查到校網",
    headline_tc: poa.net_code ? `官方小一校網：${poa.net_code}；對應中學校網：${secTxt}。` : "教育局公開界線暫未匹配到此座標。",
    explanation_tc: `涵蓋地區：${poa.area_tc || "詳見教育局手冊"}。幼稚園／托兒距離背景補充中。`,
    is_estimate: false, poa,
    metrics: [
      { label: "小學校網 (EDB)", value: poa.net_code ? `${poa.net_code} 校網` : "未有提供" },
      { label: "中學校網 (EDB)", value: secTxt },
      { label: "最近幼稚園／托兒*", value: "背景補充中…" },
      { label: "核實建議", value: "以教育局最新手冊為準" },
    ],
  };

  // Layer 4: Environment (progressive pending state)
  const l4 = buildEnvLayerJs({ available: false }, flight, true);

  // Layer 5: Building & Community (BD OP + HAD OComm)
  const bdItems = bdOp.available ? bdOp.items : [];
  const hadItems = hadOc.available ? hadOc.items : [];
  const bdTxt = bdItems.length ? `150m 內近年入伙新盤：${bdItems[0].year}年 ${bdItems[0].op_no}（${bdItems[0].units}伙）` : "150m 內未見近年新發入伙紙（BDMD56）";
  const hadTxt = hadItems.length ? `業委會：${hadItems[0].ocomm_tc}` : "未匹配到民政處名單（請上 BMIS 查立案法團）";
  const l5 = {
    id: "building_community", group: "daily", title_tc: "樓宇同社區層（法團與自查）",
    level: "mid", badge_tc: (bdItems.length || hadItems.length) ? "有新盤／法團紀錄" : "官方查核入口",
    headline_tc: `${bdTxt}；${hadTxt}。`,
    explanation_tc: "如目標樓盤樓齡近或過 30 年，睇樓時務必向管理處／屋宇署「百樓圖網」／民政處大廈管理資訊系統查核強制驗樓（MBIS）、法團運作及大維修夾錢預算。",
    basis_tc: "屋宇署新落成樓宇佔用許可證 (CSDI BDMD56) 及民政事務總署私人大廈資料庫 (CSDI OCOMM_INDEX)；建築密度由 OSM 補充。",
    is_estimate: true, bd_recent_op: bdItems, had_ocomm: hadItems,
    metrics: [
      { label: "近年入伙紙 (BD 150m)", value: bdItems.length ? `${bdItems[0].year}年 (${bdItems[0].dist_m}m)` : "未見近年新盤" },
      { label: "業委會紀錄 (HAD 100m)", value: hadItems.length ? hadItems[0].ocomm_tc : "請查 BMIS" },
      { label: "100m 建築密度*", value: "背景補充中…" },
      { label: "官方自查渠道", value: "屋宇署百樓圖網／HAD BMIS" },
    ],
  };

  // Layer 6: Safety / Flood / Slopes with SLOPE_NO
  const elevMpd = lidar.elev_mpd, isCoastal = lidar.surge_b >= 1 && lidar.surge_b <= 250;
  let cRisk = "low", cReason = `地勢約 ${elevMpd ?? "--"} mPD，不受風暴潮直接倒灌威脅`;
  if (isCoastal && !(elevMpd >= 12)) {
    if ((lidar.min_surge_mpd != null && lidar.min_surge_mpd <= pres50 + 0.4) || (nearCa[0] && nearCa[0].dist_m <= 450)) {
      cRisk = "high"; cReason = `屬沿岸低窪連通區（最低門檻約 ${lidar.min_surge_mpd ?? "--"} mPD），近${tgMeta.name_tc}現況 50 年潮位 ${pres50.toFixed(2)} mPD`;
    } else if ((lidar.min_surge_mpd != null && lidar.min_surge_mpd <= pres200 + 1.2) || (nearCa[0] && nearCa[0].dist_m <= 900)) {
      cRisk = "mid"; cReason = `處較低近海地帶（約 ${elevMpd ?? "--"} mPD），極端風暴潮時需留意排水頂托`;
    }
  }
  const hs0 = nearHs[0]; let pRisk = "low";
  if ((hs0 && hs0.dist_m <= 300 && hs0.risk_level === "high") || pluv50.point_m >= 0.35 || pluv200.point_m >= 0.50 || (pluv50.frac_30 >= 0.2 && pluv50.near_70m_max_m >= 0.45) || (pluv200.frac_30 >= 0.24 && pluv200.near_p75_m >= 0.3)) pRisk = "high";
  else if ((hs0 && hs0.dist_m <= 450) || pluv50.point_m >= 0.15 || pluv200.point_m >= 0.2 || pluv200.frac_30 >= 0.12 || pluv200.frac_15 >= 0.28) pRisk = "mid";
  const rk = { low: 0, mid: 1, high: 2 };
  const fLv = ["low", "mid", "high"][Math.max(rk[cRisk], rk[pRisk])];
  const fBgMap = { low: "低水浸風險", mid: "中度／局部留意", high: "高水浸風險" };
  const mtrHsNear = assets.hotspots.some((h) => haversineM(mtr.lat, mtr.lng, +h.lat, +h.lng) <= 300);
  const cutoff = !isNonMtr && pluv200.point_m < 0.15 && (routeMaxPluv >= 0.3 || mtrHsNear);
  let dispFLv = fLv, dispFBg = fBgMap[fLv], l6Headline;
  if (fLv === "low" && cutoff) {
    dispFLv = "mid"; dispFBg = "屋苑低危・留意出入積水";
    l6Headline = `屋苑本點地勢約 ${elevMpd ?? "--"} mPD（本身水浸風險低），但往${mtr.name_tc}站沿路黑雨有積水風險。`;
  } else if (fLv === "low") l6Headline = `地勢約 ${elevMpd ?? "--"} mPD；屋苑本點及往港鐵沿路水浸模擬風險均偏低。`;
  else if (cRisk === "high" && pRisk === "high") l6Headline = `風暴潮與暴雨雙重高風險區（地勢約 ${elevMpd ?? "--"} mPD）。`;
  else if (cRisk === "high") l6Headline = `屬沿岸風暴潮高危地帶（地勢約 ${elevMpd ?? "--"} mPD）。`;
  else if (pRisk === "high") l6Headline = `非海水倒灌，但屬山洪／暴雨徑流高留意區（地勢約 ${elevMpd ?? "--"} mPD）。`;
  else l6Headline = `地勢約 ${elevMpd ?? "--"} mPD，極端天氣下需留意局部積水。`;
  const l6Exp = `【屋苑本點】${cReason}；${pluv200.point_m >= 0.15 ? `hk-flood-3d 200 年暴雨本點模擬水深 ${pluv200.point_m.toFixed(2)}m。` : "hk-flood-3d 200 年暴雨本點無顯著積水（<0.15m）。"}${cutoff ? ` 【往港鐵沿路】往${mtr.name_tc}站室外沿路最高模擬 ${routeMaxPluv.toFixed(2)}m，屋苑本身乾爽但黑雨出入要小心積水封路。` : ` 【往港鐵沿路】未見明顯斷路積水。`}${slopes50.available ? ` 50m 註冊斜坡 ${slopes50.count_50m} 個（私人疑 ${slopes50.private_count}）。` : ""} IPCC AR6 情境（非預測）：2050 約 ${lvl2050.toFixed(2)} mPD、2100 約 ${lvl2100.toFixed(2)} mPD。`;
  const l6 = {
    id: "safety_flood", group: "pro", title_tc: "打風黑雨實戰（水浸與斜坡）", level: dispFLv, site_flood_level: fLv, badge_tc: dispFBg,
    headline_tc: l6Headline, explanation_tc: l6Exp, basis_tc: FLOOD_MAP_BASIS_TC,
    coastal_risk: cRisk, pluvial_risk: pRisk, route_cutoff_risk: cutoff, route_max_pluv200_m: routeMaxPluv, elev_mpd: elevMpd,
    present_50_mpd: +pres50.toFixed(2), proj_2050_mpd: +lvl2050.toFixed(2), proj_2100_mpd: +lvl2100.toFixed(2),
    slopes50,
    metrics: [
      { label: "屋苑本點 (LiDAR)", value: `${elevMpd != null ? elevMpd + " mPD" : "未有提供"}（${fBgMap[fLv]}）` },
      { label: "往港鐵沿路 (200年暴雨)", value: cutoff ? `⚠ 沿路模擬 ${routeMaxPluv.toFixed(2)}m` : "沿路未見明顯斷路點" },
      { label: "50m 註冊斜坡／坡費", value: slopes50.available ? `${slopes50.count_50m} 個（私${slopes50.private_count}）` : "未有提供" },
      { label: "近河道／海岸 (500m)", value: "背景補充中…" },
    ],
  };

  // Layer 7: Medical A&E + 24h Private
  const hosps = HOSPITALS_PUBLIC.map((h) => {
    const wt = ha.available ? (ha.by_name[h.nameTc] || {}) : {};
    return { name_tc: h.nameTc, lat: h.lat, lng: h.lng, ...driveEst(lat, lng, h), t3p50: wt.t3p50 || null, t45p50: wt.t45p50 || null };
  }).sort((a, b) => a.drive_min - b.drive_min || a.distance_km - b.distance_km);
  const h1 = hosps[0];
  const p24 = HOSPITALS_PRIV_24H.map((p) => ({ name_tc: p.nameTc, lat: p.lat, lng: p.lng, ...driveEst(lat, lng, p) })).sort((a, b) => a.drive_min - b.drive_min)[0];
  const l7 = {
    id: "medical", group: "pro", title_tc: "醫療層（A&E Radar）",
    level: (h1.drive_min <= 12 && !h1.ferry_required) ? "good" : (h1.drive_min <= 22 && !h1.ferry_required ? "mid" : "poor"),
    badge_tc: (h1.drive_min <= 12 && !h1.ferry_required) ? "急症就近" : (h1.drive_min <= 22 && !h1.ferry_required ? "車程一般" : "急症偏遠"),
    headline_tc: `最近公立急症室：${h1.name_tc}（車程估算 ${h1.drive_min} 分鐘）${h1.t45p50 ? `，實時次緊急中位 ${h1.t45p50}` : ""}。`,
    explanation_tc: `最近 24 小時門診私院：${p24.name_tc}（估算車程 ${p24.drive_min} 分鐘）。醫管局更新：${ha.update_time || "暫未連線"}。`,
    basis_tc: AE_BASIS_TC, hospitals: hosps.slice(0, 2), private_24h: p24,
    metrics: [
      { label: "最近公立急症室", value: `${h1.name_tc} (${h1.drive_min}分)` },
      { label: "第 3 / 4–5 類中位", value: `${h1.t3p50 || "—"} / ${h1.t45p50 || "—"}` },
      { label: "24h 私院門診（估算）", value: `${p24.name_tc} (${p24.drive_min}分)` },
      { label: "附近診所／醫院*", value: "背景補充中…" },
    ],
  };

  // Layer 8: TPB Planning Apps + Official Planned Works
  const devZ = ozp.dev_risk_zones || [], grnZ = ozp.green_zones || [];
  const grnLabels = grnZ.map((z) => translateOzpCode(z).display_tc);
  const tpbItems = tpbApps.available ? tpbApps.items : [];
  const hasCda = devZ.some((z) => z.toUpperCase().startsWith("CDA"));
  const nearPubHsg = plannedWorks.filter((w) => (w.category_tc || "").includes("公營房屋") && w.dist_m <= 650);
  const hasRealDevFlag = tpbItems.length > 0 || hasCda || nearPubHsg.length > 0;
  const l8Lv = (tpbItems.length || plannedWorks.length || hasCda) ? "mid" : "good";
  const l8Bg = tpbItems.length ? `見 ${tpbItems.length} 宗規劃申請` : ((hasCda && plannedWorks.length) ? "留意綜合發展區" : (plannedWorks.length ? `鄰近 ${plannedWorks.length} 項官方工程` : "周邊用途較穩"));
  const l8Headline = tpbItems.length ? `250m 內見 ${tpbItems.length} 宗城規會規劃申請（最新：${tpbItems[0].case_no} · ${tpbItems[0].type_tc}）—— 睇樓必查。`
    : (plannedWorks.length ? `附近有 ${plannedWorks.length} 項官方規劃／進行中工程（最近：${plannedWorks[0].name_tc}，${plannedWorks[0].dist_m}m）。`
      : (hasCda ? `法定 OZP（${ozp.plan_no}）200m 內見綜合發展區（CDA），具大型重建／遮景風險提示。`
        : (grnLabels.length ? `法定 OZP（${ozp.plan_no}）200m 內見 ${grnLabels.slice(0, 2).join("、")}，未見近期城規改劃申請。` : "周邊未見大型官方進行中／規劃工程或城規申請。")));
  const l8Exp = `${ozp.site_zone ? `本址屬「${translateOzpCode(ozp.site_zone.zone, ozp.site_zone.desc_tc).display_tc}」。` : ""}${(devZ.length && !hasRealDevFlag) ? "200m 內雖有商業或社區用途，但現場可能為已建成商場／學校，睇樓時確認是否空地或舊樓。" : ""}${plannedWorks.length ? `下面可直接點擊官方專頁查閱 ${plannedWorks.length} 項工程詳情。` : ""}保險／按揭：請向銀行及保險公司確認水浸承保與估價條款。`;
  const l8 = {
    id: "future", group: "pro", title_tc: "未來情境層（規劃申請與官方工程）", level: l8Lv, badge_tc: l8Bg,
    headline_tc: l8Headline, explanation_tc: l8Exp,
    basis_tc: "城規會法定大綱圖 (TPB OZP_PLAN_CSDI) + 規劃申請 (APP_AMEND_CSDI S12A/S16) + CEDD 主要工程 + 路政署道路／無障礙／隔音工程 + 發展局公營房屋用地 + 渠務署防洪工程。",
    projects: plannedWorks.slice(0, 6), tpb_apps: tpbItems, ozp,
    metrics: [
      { label: "OZP 圖則編號", value: ozp.available ? `${ozp.plan_no} ${ozp.plan_name_tc}` : "未有提供" },
      { label: "250m 城規申請", value: tpbApps.available ? `${tpbItems.length} 宗（S12A/S16）` : "待查" },
      { label: "附近官方計劃工程", value: `${plannedWorks.length} 項（附網址）` },
      { label: "200m 綠化／休憩佔比", value: ozp.available ? `約 ${ozp.green_ratio_pct ?? 0}%` : "未有提供" },
    ],
  };

  // Red flags (refined — no wolf-cry on mature built-up C/GIC!)
  const red_flags = [];
  if (fLv === "high") red_flags.push({ tone: "high", title: "高水浸風險地段", text: l6Headline });
  else if (cutoff) red_flags.push({ tone: "mid", title: fLv === "low" ? "屋苑本點乾爽，但黑雨出入路線留意積水" : "黑雨往港鐵沿路留意積水封路", text: `往${mtr.name_tc}站室外沿路 200 年暴雨模擬積水最高 ${routeMaxPluv.toFixed(2)}m（或近港鐵出入口水浸熱點）。` });
  if (!isNonMtr && elevProf.terrain_level === "poor") {
    red_flags.push({
      tone: "mid",
      title: (is3dpn && (stairsN || 0) >= 3) ? `行去港鐵要爬坡／多段樓梯（${stairsN} 段）` : `行去港鐵要爬長命斜（≈${flEq} 層樓）`,
      text: is3dpn ? `地政總署 3D 行人網絡：室外爬升 ${climb.toFixed(0)}m，途經 ${stairsN} 段樓梯，長者或推 BB 車務必實地試行。` : `LiDAR 估算最大爬升 ${climb.toFixed(0)}m，長者或推 BB 車務必實地試行。`,
    });
  }
  if (slopes50.available && slopes50.private_count > 0) {
    const pNos = slopes50.items.filter((x) => x.is_private).map((x) => x.slope_no).slice(0, 3);
    red_flags.push({ tone: "mid", title: `50m 內疑有 ${slopes50.private_count} 個私人維修斜坡${pNos.length ? `（如 ${pNos.join(", ")}）` : ""}`, text: "有機會涉及業主攤分斜坡維修費（坡費），簽約前必查大廈公契及 CEDD 斜坡系統。" });
  }
  if (tpbItems.length) red_flags.push({ tone: "mid", title: `250m 內有 ${tpbItems.length} 宗城規會規劃申請（${tpbItems[0].case_no}）`, text: `${tpbItems[0].type_tc}：${tpbItems[0].use_tc.slice(0, 48)}` });
  else if (hasCda) red_flags.push({ tone: "mid", title: "隔離 200m 見綜合發展區（CDA）", text: "屬潛在大型重建／遮景風險提示（非預測），睇樓宜留意周邊空地動向。" });
  else if (nearPubHsg.length) red_flags.push({ tone: "mid", title: `650m 內有擬建公營房屋用地（${nearPubHsg[0].dist_m}m）`, text: `${nearPubHsg[0].name_tc} · ${nearPubHsg[0].status_tc}` });
  if (h1.drive_min > 20 || h1.ferry_required) red_flags.push({ tone: "mid", title: `最近急症室車程偏長（估算 ${h1.drive_min} 分鐘）`, text: `最近為${h1.name_tc}。` });

  const suitable_for = [], think_twice_for = [];
  if (!isNonMtr && elevProf.terrain_level === "good" && mtr.walk_min <= 8) suitable_for.push("推 BB 車、帶長輩同行或唔想行斜路嘅家庭");
  if (rec500 >= 2) suitable_for.push(`鍾意落樓散步、跑步或運動嘅住客（500m 內 ${rec500} 個官方康樂場地）`);
  if (cenAnn && cenAnn.one_way_min <= 35 && !isNonMtr) suitable_for.push(`中環／港島上班族（一年通勤約 ${cenAnn.annual_days} 日）`);
  if (poa.net_code) suitable_for.push(`睇重 ${poa.net_code} 小一／${poa.secondary?.code || ""} 中學校網嘅家庭`);
  if (carparks.ev_count_800m >= 1) suitable_for.push("揸電動車、重視附近公眾充電配套嘅車主");
  if (!suitable_for.length) suitable_for.push("願意以通勤／地形換取特定屋苑條件嘅買家");

  if (!isNonMtr && elevProf.terrain_level === "poor") think_twice_for.push("行動不便長輩或每日推 BB 車／搬重物嘅家庭");
  if (fLv === "high" || cutoff) think_twice_for.push("對打風黑雨積水、地庫浸車或封路零容忍嘅買家");
  if (h1.drive_min > 18 || h1.ferry_required) think_twice_for.push("希望 15 分鐘內去到急症室嘅長輩／幼童家庭");
  if (tpbItems.length || hasCda || nearPubHsg.length) think_twice_for.push("極度依賴現有永久開揚景觀、唔想面對地盤工程嘅人");
  if (!think_twice_for.length) think_twice_for.push("對樓齡及大維修基金極敏感嘅買家（請透過屋宇署百樓圖網核實）");

  const checklist = [
    { tag: "水浸／地庫", q: "問管理處：2023 年世紀黑雨及颱風期間，大堂、地庫停車場及電掣房浸過未？有冇擋水板或升級抽水泵？" },
    { tag: "樓齡／大維修", q: "問清楚樓齡係咪接近或過 30 年？強制驗樓（MBIS）／大維修做咗未、管理基金夠唔夠、預計要夾幾多？" },
  ];
  if (cutoff) checklist.push({ tag: "黑雨斷路", q: `確認屋苑往${mtr.name_tc}站沿路及港鐵出口喺暴雨時有冇試過積水封路。` });
  if (slopes50.available && slopes50.count_50m > 0) {
    const snos = slopes50.items.filter((x) => x.is_private).map((x) => x.slope_no).slice(0, 3);
    const show = snos.length ? snos : slopes50.items.map((x) => x.slope_no).slice(0, 3);
    checklist.push({ tag: "坡費責任", q: `核實 50m 內 CEDD 註冊斜坡（共 ${slopes50.count_50m} 個，如 ${show.join(", ")}）邊幅屬業主負責維修及未來 5 年坡費估算。` });
  }
  if (tpbItems.length) checklist.push({ tag: "城規申請", q: `問清楚周邊城規申請 ${tpbItems[0].case_no}（${tpbItems[0].type_tc}）最新進展及對本單位景觀／噪音影響。` });
  else if (plannedWorks.length) checklist.push({ tag: "附近工程", q: `問清楚附近官方工程「${plannedWorks[0].name_tc}」（${plannedWorks[0].dept}）嘅最新圍封範圍同竣工日期。` });
  checklist.push({ tag: "噪音與西斜", q: "平日返工時間、夜晚同下午 3–5 時各睇一次：聽實測噪音、聞有冇氣味，並確認實際座向會唔會西斜。" });
  checklist.push({ tag: "保險與按揭", q: "落訂前向銀行確認估價，並向保險公司問清楚火險／家居保包唔包水浸、倒灌及惡劣天氣損毀？" });

  const aaScript = [`你好，我考慮緊【${name}】，睇樓前想先同你／業主確認幾樣嘢：`, ...checklist.slice(0, 5).map((it, i) => `${i + 1}. [${it.tag}] ${it.q}`), "唔該晒！"].join("\n");
  const officialLinks = [
    { label_tc: ozp.available ? `城規會 OZP 法定圖則（${ozp.plan_no}）` : "城規會法定圖則查詢", url: URL_TPB_OZP, desc_tc: "查閱土地用途註釋及規劃申請" },
    { label_tc: "土木工程拓展署 (CEDD) 主要工程", url: URL_CEDD_PROJECTS, desc_tc: "核實附近政府基建及施工時間表" },
    { label_tc: "屋宇署百樓圖網 (BRAVO)", url: URL_BD_BRAVO, desc_tc: "查閱建築圖則、入伙年份及驗樓紀錄" },
    { label_tc: "民政事務總署大廈管理資訊 (BMIS)", url: URL_HAD_BMIS, desc_tc: "查閱立案法團及大廈管理資料" },
  ];
  if (slopes50.available && slopes50.count_50m > 0) officialLinks.splice(1, 0, { label_tc: "CEDD 香港斜坡安全資訊", url: URL_CEDD_HKSS, desc_tc: `輸入斜坡編號（共 ${slopes50.count_50m} 幅）查維修責任` });

  const now = new Date();
  const genAt = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Hong_Kong", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(now);
  const flood200Url = renderFloodDataUrl(assets, lat, lng, "rp200");
  const flood50Url = renderFloodDataUrl(assets, lat, lng, "rp50");

  return {
    address: { name_tc: name, sub_tc: sub, lat: +lat.toFixed(6), lng: +lng.toFixed(6) },
    generated_at: genAt,
    osm_pending: true,
    red_flags: red_flags.slice(0, 4),
    no_red_flags_tc: red_flags.length ? "" : "暫未從公開數據發現明顯紅旗；仍建議平日早晚親身睇樓，核實單位樓齡、管理費及實際座向。",
    persona_fit: { suitable_for: suitable_for.slice(0, 4), think_twice_for: think_twice_for.slice(0, 4) },
    viewing_schedule_tc: buildViewingScheduleJs({ available: false }, false, isNonMtr),
    aa_script_tc: aaScript,
    official_links: officialLinks,
    ten_years_prompt: {
      title_tc: "十年後嘅你，仲覺得呢度啱住嗎？",
      text_tc: `試想像十年後：屋企長輩行路可能慢咗，今日${isNonMtr ? "出入接駁巴士或渡輪時間會唔會越嚟越吃力？" : `由${mtr.name_tc}站行返嚟嘅${(is3dpn && elevProf.terrain_level !== "good") ? `「室外爬升 ${climb.toFixed(0)}m／${stairsN} 段樓梯」到時仲輕鬆唔輕鬆？` : (climb > 10 ? `「${climb.toFixed(0)}m 斜路」到時仲輕鬆唔輕鬆？` : "平路／扶手電梯優勢可能會越嚟越值錢。")}`} 小朋友長大後，${poa.secondary?.code || "本區"}中學校網同去${h1.name_tc}嘅 ${h1.drive_min} 分鐘車程仲啱唔啱用？買樓唔係買今日睇樓嗰 15 分鐘，而係買未來十幾年每日嘅體感。`,
    },
    layers: [layerTraffic, l2, l3, l4, l5, l6, l7, l8],
    checklist: checklist.slice(0, 8),
    map_context: {
      center: [+lat.toFixed(6), +lng.toFixed(6)],
      flood_basis_tc: FLOOD_MAP_BASIS_TC,
      flood_preview_rp200: flood200Url,
      flood_preview_rp50: flood50Url,
      nearest_mtr: mtr,
      ped_route_coords: elevProf.route_coords || [],
      ped_route_source: elevProf.source || "lidar_fallback",
      nearest_hospital: h1,
      hotspots: nearHs.slice(0, 4),
      coastal_areas: nearCa.slice(0, 3),
      ozp_polygons: ozp.polygons || [],
      planned_works: plannedWorks.slice(0, 8),
      tpb_apps: tpbItems,
      facilities: {
        carparks: carparks.items,
        lib_sports: [...offFacs.libraries, ...offFacs.sports, ...offFacs.pools],
        parks: [...offFacs.parks, ...offFacs.rec_grounds.slice(0, 4), ...offFacs.pet_parks.slice(0, 3), ...offFacs.beaches.slice(0, 2)],
        markets_supermarkets: offFacs.markets,
        kindergartens: [],
        clinics_hospitals: [],
      },
    },
    sources: [
      "地政總署 3D 行人網絡路線搜尋 API (CSDI 3D Pedestrian Network / Walkin' HK PedRoute)",
      "地政總署 5m/35m LiDAR DTM (Whole_HK_DTM_5m) 及地理資訊地圖 API",
      "康文署 (LCSD) 官方圖書館／體育館／公園／泳池／康樂場地／寵物公園／泳灘及食環署公眾街市 (CSDI)",
      "城規會法定分區計劃大綱圖 (TPB OZP_PLAN_CSDI) 及規劃申請 (APP_AMEND_CSDI S12A/S16)",
      "土木工程拓展署 (CEDD) 主要工程、路政署道路／無障礙／隔音工程、發展局未來公營房屋用地、渠務署防洪工程",
      "土木工程拓展署 (CEDD) 已登記人造斜坡名單 (50m 範圍，含 SLOPE_NO 及維修責任，CSDI)",
      "屋宇署新落成樓宇佔用許可證 (BDMD56) 及民政事務總署私人大廈業委會資料庫 (OCOMM_INDEX)",
      "運輸署公眾停車場／空位 API 及港鐵 18 區八達通票價",
      "醫院管理局 (HA) 急症室實時輪候 Open Data (aedwtdata2-tc.json) 及私家醫院 24h 門診",
      "OpenStreetMap Overpass API（超／藥／食肆、環境壓力與西斜／採光按距離估算，背景補充）",
    ],
    disclaimer_tc: DISCLAIMER_TC,
    disclaimer_en: DISCLAIMER_EN,
  };
}
