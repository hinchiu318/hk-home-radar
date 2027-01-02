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
const URL_LCSD_FAC = "https://www.lcsd.gov.hk/tc/facilities/facilitieslist.html";
const URL_FEHD_MKT = "https://www.fehd.gov.hk/tc_chi/pleasant_environment/tidy_market/Markets_main.html";
const URL_CSDI_PORTAL = "https://portal.csdi.gov.hk/";
const URL_TD_DATA = "https://data.gov.hk/tc-datasets/provider/hk-td";
const URL_HA_AED = "https://www.ha.org.hk/visitor/ha_visitor_index.asp?Content_ID=10051&Lang=CHIB5";
const URL_OSM = "https://www.openstreetmap.org/";
const SPECIALTY_RE = /(划艇|馬術|賽馬|射箭|門球|高爾夫|水上活動|單車館|草地滾球|壁球中心|網球中心)/;
const STREET_NO_RE = /([\u4e00-\u9fff]{1,10}(?:道|街|路|里|巷|邨|苑)\s*\d+\s*號)/;
const ESTATE_ADDR_RE = /(邨|苑|花園|屋苑|城|半島|豪庭|軒|閣|臺|台|大廈|中心|廣場|道|街|路)/;
const extractStreetKey = (sub) => { const m = STREET_NO_RE.exec(String(sub || "")); return m ? m[1].replace(/\s+/g, "") : ""; };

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
    const [lidar, offFac, pWorks, fares, schools, estates] = await Promise.all([
      loadRaster(`${FLOOD_CDN}/hk_lidar_flood.png`).catch(() => null),
      j("./data/hk_official_facilities.json"),
      j("./data/hk_planned_works.json"),
      j("./data/mtr_fares.json"),
      j("./data/hk_schools.json"),
      j("./data/hk_estates.json"),
    ]);
    const fareIdx = {};
    if (Array.isArray(fares?.stations)) fares.stations.forEach((s, i) => { fareIdx[s] = i; });
    return {
      lidar,
      officialFacs: offFac.items || [],
      plannedWorks: pWorks.projects || [],
      fares: fares || {},
      fareIdx,
      schools: schools.items || [],
      estates: estates.items || [],
    };
  })();
  return assetsPromise;
}

function lookupMtrFare(assets, src, dst) {
  if (!assets || !src || !dst) return null;
  if (src === dst) return 0;
  const f = assets.fares || {};
  if (Array.isArray(f.grid) && assets.fareIdx && src in assets.fareIdx && dst in assets.fareIdx) {
    const v = f.grid[assets.fareIdx[src]][assets.fareIdx[dst]];
    if (typeof v === "number") return v;
  }
  const v = f[`${src}-${dst}`] ?? f[`${dst}-${src}`];
  return typeof v === "number" ? v : null;
}

function queryNearbySchools(items, lat, lng, mtrCode, isNonMtr = false) {
  const b = { kg: [], pri: [], sec: [], uni: [] };
  for (const row of (items || [])) {
    if (row.length < 6) continue;
    const [cat, name, sla, slo, finTc, extra] = row;
    if (!b[cat]) continue;
    const dM = haversineM(lat, lng, +sla, +slo);
    if (cat === "uni") {
      const est = isNonMtr ? null : mtrRouteEst(mtrCode, extra);
      const tMin = est ? est.minutes + 6 : Math.max(10, Math.round(dM / 450));
      b.uni.push({ name_tc: name, type_tc: finTc, mtr_code: extra, dist_km: +(dM / 1000).toFixed(1), transit_min: tMin });
    } else {
      if (dM > 3500) continue;
      b[cat].push({ name_tc: name, type_tc: finTc, district_tc: extra, dist_m: Math.round(dM), walk_min: Math.max(1, Math.round(dM * 1.25 / 75)) });
    }
  }
  for (const k of ["kg", "pri", "sec"]) b[k] = b[k].sort((a, c) => a.dist_m - c.dist_m).slice(0, 12);
  b.uni = b.uni.sort((a, c) => (a.transit_min - c.transit_min) || (a.dist_km - c.dist_km)).slice(0, 4);
  return b;
}

const NON_MTR_FEEDERS = [
  { lat: 22.4265, lng: 114.2105, radius_m: 950, mtr: "UNI", feeder_min: 7, feeder_note: "經大學站轉 272K 巴士約 7 分", fare_note: null },
  { lat: 22.2615, lng: 114.1299, radius_m: 950, mtr: "HKU", feeder_min: 12, feeder_note: "經港大站轉小巴約 12 分", fare_note: null },
  { lat: 22.3089, lng: 113.9185, radius_m: 3000, mtr: "AIR", feeder_min: 5, feeder_note: null, fare_note: "按機鐵正價估算，搭 A/E/S 巴士較平" },
];

function matchEstateProfile(estates, lat, lng, queryName) {
  const normEst = (s) => String(s || "").toLowerCase()
    .replace(/第\s*\d+\s*座/g, "")
    .replace(/[a-z0-9]+\s*座/g, "")
    .replace(/第?\s*\d+\s*期/g, "")
    .replace(/[\s\-·•,，。()（）/／]+/g, "");
  const qn = normEst(queryName);
  const nameHits = [], nearHits = [];
  for (const row of (estates || [])) {
    if (row.length < 10) continue;
    const [ename, ela, elo] = row;
    const d = haversineM(lat, lng, +ela, +elo);
    if (d <= 650 && qn.length >= 2) {
      const en = normEst(ename);
      if (en.length >= 2 && (en.includes(qn) || qn.includes(en))) nameHits.push([d, row]);
    }
    if (d <= 160) nearHits.push([d, row]);
  }
  const picked = nameHits.length ? nameHits.sort((a, b) => a[0] - b[0])[0] : (nearHits.length ? nearHits.sort((a, b) => a[0] - b[0])[0] : null);
  if (!picked) return null;
  const [distM, r] = picked;
  const [ename, , , ys, ye, blocks, units, typeTc, , srcTag] = r;
  const ysI = parseInt(ys, 10), yeI = ye != null ? parseInt(ye, 10) : ysI;
  if (!Number.isFinite(ysI)) return null;
  const curYr = new Date().getFullYear();
  const ageMin = Math.max(0, curYr - yeI), ageMax = Math.max(0, curYr - ysI);
  const yearLabel = ysI === yeI ? `${ysI} 年（約 ${ageMin} 年）` : `${ysI}–${yeI} 年（約 ${ageMin}–${ageMax} 年）`;
  const parts = [];
  if (blocks) parts.push(`${Number(blocks)} 座`);
  if (units) parts.push(`約 ${Number(units).toLocaleString()} 伙`);
  return {
    name_tc: String(ename),
    year_start: ysI, year_end: yeI, age_min: ageMin, age_max: ageMax,
    year_label_tc: yearLabel,
    blocks: blocks ? Number(blocks) : null,
    units: units ? Number(units) : null,
    scale_label_tc: parts.length ? parts.join(" · ") : "規模待查",
    type_tc: String(typeTc || ""),
    source_tag: String(srcTag || "公開資料"),
    dist_m: Math.round(distM),
  };
}

let faresOnlyPromise = null;
async function ensureFaresOnly() {
  if (assetsPromise) return assetsPromise;
  if (!faresOnlyPromise) {
    faresOnlyPromise = fetch("./data/mtr_fares.json")
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}))
      .then((fares) => {
        const fareIdx = {};
        if (Array.isArray(fares?.stations)) fares.stations.forEach((s, i) => { fareIdx[s] = i; });
        return { fares: fares || {}, fareIdx };
      });
  }
  return faresOnlyPromise;
}

export async function estimateCustomCommute(report, office) {
  if (!report || !office || office.lat == null || office.lng == null) return null;
  const assets = await ensureFaresOnly();
  const tr = (report.layers || []).find((l) => l.id === "traffic");
  const homeMtr = tr?.nearest_mtr?.[0];
  if (!homeMtr) return null;
  const isNonMtr = Boolean(tr.is_non_mtr);
  const ola = +office.lat, olo = +office.lng;
  let feeder = null;
  for (const f of NON_MTR_FEEDERS) {
    if (haversineM(ola, olo, f.lat, f.lng) <= f.radius_m) { feeder = f; break; }
  }
  const offMtr = feeder
    ? { code: feeder.mtr, name_tc: MTR_STATIONS[feeder.mtr][0], straight_m: Math.round(haversineM(ola, olo, MTR_STATIONS[feeder.mtr][1], MTR_STATIONS[feeder.mtr][2])) }
    : findNearestMtr(ola, olo)[0];
  let offWalkMin, feederNote = null, fareNote = null;
  if (feeder) {
    offWalkMin = feeder.feeder_min;
    feederNote = feeder.feeder_note;
    fareNote = feeder.fare_note;
  } else if (offMtr.straight_m > 1100) {
    offWalkMin = Math.max(8, Math.min(28, Math.round(offMtr.straight_m / 260) + 5));
    feederNote = `距${offMtr.name_tc}站 ${(offMtr.straight_m / 1000).toFixed(1)}km，估算轉乘接駁巴／小巴`;
  } else {
    offWalkMin = Math.min(25, Math.max(2, Math.round(offMtr.straight_m * 1.25 / 75)));
  }
  const est = mtrRouteEst(homeMtr.code, offMtr.code);
  if (!est) return null;
  const homeWalk = isNonMtr ? 0 : (homeMtr.walk_min || 5);
  const oneWay = homeWalk + est.minutes + offWalkMin;
  const dailyRt = oneWay * 2;
  const annHrs = Math.round((dailyRt * 240) / 60);
  const fare = lookupMtrFare(assets, homeMtr.code, offMtr.code);
  return {
    dest_code: "OFFICE",
    dest: office.name_tc || "我的公司",
    dest_mtr: offMtr.name_tc,
    off_walk_min: offWalkMin,
    feeder_note: feederNote,
    fare_note: fareNote || (offMtr.code === "AIR" ? "按機鐵正價估算，搭 A/E/S 巴士較平" : null),
    transfers: est.transfers,
    rail_only: isNonMtr,
    one_way_min: oneWay,
    daily_roundtrip_min: dailyRt,
    annual_hours: annHrs,
    annual_days: +(annHrs / 24).toFixed(1),
    single_fare_hkd: fare,
    annual_fare_hkd: fare != null ? Math.round(fare * 480) : null,
  };
}

function queryOfficialFacs(items, lat, lng, radiusM = 1500) {
  const b = { lib: [], sc: [], park: [], sp: [], rg: [], ofaci: [], beach: [], pet: [], mkt: [] };
  const recSet = new Set(["sc", "park", "sp", "rg", "beach", "pet"]);
  let rec500 = 0, rec1000 = 0;
  for (const row of (items || [])) {
    if (row.length < 6) continue;
    const [ft, name, fla, flo, detail, url] = row;
    const isSpec = SPECIALTY_RE.test(String(name || "")) || ft === "ofaci";
    const d = haversineM(lat, lng, +fla, +flo);
    if (recSet.has(ft) && !isSpec) { if (d <= 500) rec500++; if (d <= 1000) rec1000++; }
    if (d > radiusM || !b[ft]) continue;
    b[ft].push({
      name, type: ft, lat: +(+fla).toFixed(5), lng: +(+flo).toFixed(5),
      dist_m: Math.round(d), walk_min: Math.max(1, Math.round(d * 1.25 / 75)),
      detail_tc: detail, url, official: true, is_specialty: isSpec,
      access_cat: "public", access_label_tc: isSpec ? "公共專項設施（政府）" : "公共設施（政府）",
    });
  }
  for (const k of Object.keys(b)) b[k].sort((x, y) => x.dist_m - y.dist_m);
  return {
    libraries: b.lib.slice(0, 5),
    sports: b.sc.filter((x) => !x.is_specialty).slice(0, 5),
    parks: b.park.filter((x) => !x.is_specialty).slice(0, 6),
    pools: b.sp.slice(0, 4),
    rec_grounds: b.rg.filter((x) => !x.is_specialty).slice(0, 6),
    ofaci: b.ofaci.slice(0, 4),
    beaches: b.beach.slice(0, 3),
    pet_parks: b.pet.slice(0, 4),
    markets: b.mkt.slice(0, 5),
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
      steps.push({ s0: cum, s1: cum + segLen, segLen, isMech, isCov, isStairs });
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
        if (st.segLen > 0 && mv >= st.s0 && mv <= st.s1 + 0.05) return [st.isMech, st.isCov, st.isStairs];
      }
      return [false, false, false];
    };

    let mechVert = 0;
    const spans = [];
    let curSpan = [];
    const vFlags = [];

    for (let i = 0; i < paths.length; i++) {
      const pt = paths[i];
      const zP = Number(pt[2] ?? 0), mP = Number(pt[3] ?? 0);
      let isM = false, isC = false, isSt = false;
      if (i === 0) {
        [isM, isC, isSt] = flagsAt(0.01);
      } else {
        const prev = paths[i - 1];
        const prevM = Number(prev[3] ?? 0), prevZ = Number(prev[2] ?? zP);
        [isM, isC, isSt] = flagsAt(0.5 * (prevM + mP));
        if (isM) {
          mechVert += Math.abs(zP - prevZ);
          if (curSpan.length) { spans.push(curSpan); curSpan = []; }
        } else if (isSt) {
          if (curSpan.length) { spans.push(curSpan); curSpan = []; }
        } else {
          if (!curSpan.length) curSpan.push([prevM, prevZ]);
          curSpan.push([mP, zP]);
        }
      }
      vFlags.push([mP, zP, isM, isC]);
    }
    if (curSpan.length) spans.push(curSpan);

    let outUp = 0, outDown = 0, maxGrade = 0;
    for (const sp of spans) {
      if (sp.length < 2) continue;
      const spanLen = sp[sp.length - 1][0] - sp[0][0];
      const rs = [sp[0]];
      for (let i = 1; i < sp.length - 1; i++) {
        if (sp[i][0] - rs[rs.length - 1][0] >= 10) rs.push(sp[i]);
      }
      const last = sp[sp.length - 1];
      if (rs[rs.length - 1] !== last) rs.push(last);
      for (let j = 1; j < rs.length; j++) {
        const dz = rs[j][1] - rs[j - 1][1];
        if (dz > 0.45) outUp += dz;
        else if (dz < -0.45) outDown += Math.abs(dz);
      }
      if (spanLen >= 12) {
        if (spanLen < 15) {
          maxGrade = Math.max(maxGrade, (Math.abs(sp[sp.length - 1][1] - sp[0][1]) / spanLen) * 100);
        } else {
          let jp = 0;
          for (let ip = 0; ip < sp.length; ip++) {
            while (jp < sp.length && sp[jp][0] - sp[ip][0] < 15) jp++;
            if (jp >= sp.length) break;
            const ds = sp[jp][0] - sp[ip][0];
            if (ds >= 15) maxGrade = Math.max(maxGrade, (Math.abs(sp[jp][1] - sp[ip][1]) / ds) * 100);
          }
        }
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
    if (outdoorClimb < 5 && stairsCount === 0) {
      terrainLevel = "good"; maxGrade = Math.min(maxGrade, 5);
      terrainLabel = mechVert >= 5 ? "平路／機械代勞易行" : "全平路／極輕微起伏";
    } else if (outdoorClimb <= 8 && stairsCount === 0) {
      terrainLevel = "good";
      terrainLabel = mechVert >= 5 ? "平路／機械代勞易行" : "全平路／極輕微起伏";
    } else if (outdoorClimb <= 20 && stairsCount <= 2) {
      terrainLevel = "mid";
      terrainLabel = "緩斜／少許梯級";
    }
    const gradeReliable = !((terrainLevel === "good" && maxGrade > 10) || (outdoorClimb < 6 && maxGrade > 14));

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
      max_grade_pct: gradeReliable ? +Math.min(25, maxGrade).toFixed(1) : null,
      grade_reliable: gradeReliable,
      stairs_count: stairsCount,
      escalator_count: escCount,
      lift_count: liftCount,
      covered_pct: coveredPct,
      route_highlights: highlights,
      profile,
      route_coords: routeCoords,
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
  const q = `[out:json][timeout:8];(nwr(around:1200,${lat},${lng})["amenity"="library"];nwr(around:1200,${lat},${lng})["leisure"="sports_centre"];nwr(around:900,${lat},${lng})["leisure"~"^(park|nature_reserve)$"];nwr(around:1500,${lat},${lng})["boundary"="national_park"];nwr(around:600,${lat},${lng})["amenity"="marketplace"];nwr(around:600,${lat},${lng})["shop"~"^(supermarket|convenience|mall)$"];nwr(around:500,${lat},${lng})["amenity"="pharmacy"];nwr(around:350,${lat},${lng})["amenity"~"^(restaurant|cafe|fast_food|bank|post_office)$"];nwr(around:800,${lat},${lng})["amenity"~"^(kindergarten|childcare)$"];nwr(around:1000,${lat},${lng})["amenity"~"^(clinic|hospital)$"];nwr(around:1000,${lat},${lng})["amenity"~"^(community_centre|social_facility)$"];nwr(around:250,${lat},${lng})["amenity"="fire_station"];nwr(around:120,${lat},${lng})["amenity"="school"];node(around:300,${lat},${lng})["highway"="bus_stop"];way(around:500,${lat},${lng})["waterway"~"^(river|stream|canal|drain)$"];way(around:500,${lat},${lng})["natural"="coastline"];way(around:180,${lat},${lng})["highway"~"^(motorway|trunk|primary)$"];way(around:180,${lat},${lng})["railway"~"^(rail|light_rail|subway)$"];way(around:350,${lat},${lng})["highway"]["tunnel"="yes"];nwr(around:350,${lat},${lng})["landuse"="industrial"];nwr(around:350,${lat},${lng})["amenity"~"^(waste_disposal|waste_transfer_station|bus_station)$"];way(around:100,${lat},${lng})["building"];);out tags center;`;
  let elems = null;
  for (const u of ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]) {
    try {
      const r = await fetch(u, { method: "POST", body: new URLSearchParams({ data: q }) });
      if (r.ok) { const j = await r.json(); if (Array.isArray(j.elements)) { elems = j.elements; break; } }
    } catch {}
  }
  if (!elems) return { available: false };
  const lists = { libraries: [], sports: [], parks: [], country_parks: [], markets: [], supermarkets: [], kindergartens: [], clinics_hospitals: [], community: [] };
  const c = { food_services_350m: 0, essentials_300m: 0, supermarket_500m: 0, market_500m: 0, pharmacy_500m: 0, convenience_500m: 0, mall_500m: 0, supermarket_300m: 0, market_300m: 0, pharmacy_300m: 0, convenience_300m: 0, bus_stops_300m: 0, major_roads_180m: 0, elevated_rail_180m: 0, railway_180m: 0, fire_station_250m: 0, school_120m: 0, tunnel_350m: 0, industrial_350m: 0, waste_or_bus_350m: 0, buildings_100m: 0, west_buildings_90m: 0 };
  const rdNames = [], seenRd = new Set(), wb = new Set(); let minW = null, minC = null, nearestMall = null;
  for (const el of elems) {
    const t = el.tags || {};
    const la = el.lat ?? el.center?.lat, lo = el.lon ?? el.center?.lon;
    const d = (la != null && lo != null) ? haversineM(lat, lng, la, lo) : 9999;
    const nm = (t["name:zh-Hant"] || t["name:zh"] || t.name || t["name:en"] || "").trim();
    const mp = (type) => ({
      name: nm, type, lat: +la.toFixed(6), lng: +lo.toFixed(6),
      dist_m: Math.round(d), walk_min: Math.max(1, Math.round(d * 1.25 / 75)),
      access_cat: type === "supermarket" ? "commercial" : "unverified",
      access_label_tc: type === "supermarket" ? "商業設施" : "附近設施（使用權未確認）",
    });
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
    if (d <= 510) {
      if (t.shop === "supermarket") { c.supermarket_500m++; c.essentials_300m++; if (d <= 310) c.supermarket_300m++; }
      if (t.amenity === "marketplace") { c.market_500m++; c.essentials_300m++; if (d <= 310) c.market_300m++; }
      if (t.amenity === "pharmacy") { c.pharmacy_500m++; c.essentials_300m++; if (d <= 310) c.pharmacy_300m++; }
      if (t.shop === "convenience") { c.convenience_500m++; c.essentials_300m++; if (d <= 310) c.convenience_300m++; }
      if (t.shop === "mall") { c.mall_500m++; c.essentials_300m++; if (nm && (!nearestMall || d < nearestMall[0])) nearestMall = [d, nm]; }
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
  const data = { available: true, counts: c, libraries: ded(lists.libraries, 5), sports: ded(lists.sports, 5), parks: ded(lists.parks, 6), country_parks: ded(lists.country_parks, 3), markets: ded(lists.markets, 5), supermarkets: ded(lists.supermarkets, 6), kindergartens: ded(lists.kindergartens, 6), clinics_hospitals: ded(lists.clinics_hospitals, 6), community: ded(lists.community, 5), major_road_names: rdNames, waste_bus_labels: [...wb], nearest_mall: nearestMall ? nearestMall[1] : "", min_waterway_m: minW != null ? Math.round(minW) : null, min_coast_m: minC != null ? Math.round(minC) : null };
  osmMem.set(key, { ts: Date.now(), data });
  return data;
}

const fmtPoi = (x) => x ? `${x.name}（${x.dist_m}m / ${x.walk_min}分）` : "公開地圖未見";

const SEARCH_NOISE_WORDS = [
  "除顫器", "心臟除顫", "aed", "智郵站", "智郵寄", "流動郵政局", "郵箱", "郵筒",
  "公廁", "公共廁所", "垃圾收集站", "廢物轉運", "變電站", "配電站", "泵房",
  "公眾電話", "燈柱", "避雨亭", "停車場出入口", "ipostal", "post box",
  "public toilet", "defibrillator",
  "巴士總站", "小巴總站", "公共運輸交匯處", "總站",
  "紀念學校", "小學", "中學", "書院", "幼稚園", "幼兒園", "特殊學校",
  "分店", "分行", "自動櫃員機", "atm", "銀行", "診所", "醫務所",
  "教會", "教堂", "酒樓", "餐廳", "咖啡", "便利店", "超級市場",
  "郵政局", "警署", "消防局",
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
function searchRankScore(q, it) {
  const qn = normSearch(q), nn = normSearch(it.name_tc);
  const srcR = it.source === "local" ? 0 : (it.source === "als" ? 1 : 2);
  const exR = nn === qn ? 0 : (nn.startsWith(qn) ? 1 : (nn.includes(qn) ? 2 : 3));
  const estR = ESTATE_ADDR_RE.test(String(it.name_tc || "")) ? 0 : 1;
  return [srcR, exR, estR, nn.length];
}
function cmpTuple(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

export async function clientSearchAddresses(q) {
  const s = (q || "").trim();
  if (!s || !/[\u4e00-\u9fffA-Za-z0-9]/.test(s)) return [];
  const out = [], seenNames = new Set();
  const push = (it, skipRel = false) => {
    if (isSearchNoise(it)) return;
    if (!skipRel && !isSearchRelevant(s, it)) return;
    const nkey = normSearch(it.name_tc);
    if (!nkey) return;
    const skey = extractStreetKey(it.sub_tc);
    for (let i = 0; i < out.length; i++) {
      const ex = out[i], exN = normSearch(ex.name_tc);
      const dist = haversineM(ex.lat, ex.lng, it.lat, it.lng);
      if (exN === nkey && (dist <= 300 || seenNames.has(nkey))) return;
      if (dist <= 150) {
        const exS = extractStreetKey(ex.sub_tc);
        if (skey && exS && skey === exS) {
          if (nkey.length < exN.length && ex.source !== "local") { out[i] = it; seenNames.add(nkey); }
          return;
        }
        if ((nkey.startsWith(exN) || exN.startsWith(nkey)) && Math.abs(nkey.length - exN.length) >= 1) {
          if (nkey.length < exN.length && ex.source !== "local") { out[i] = it; seenNames.add(nkey); }
          return;
        }
      }
    }
    seenNames.add(nkey);
    out.push(it);
  };
  const qToks = s.toLowerCase().split(/[\s\-·,，。()（）]+/).filter(Boolean);
  LOCAL_PLACES.filter((p) => {
    const blob = `${p.name_tc} ${p.sub_tc}`.toLowerCase();
    return blob.includes(s.toLowerCase()) || (qToks.length > 1 && qToks.every((t) => blob.includes(t)));
  }).slice(0, 6).forEach((p) => push({ ...p, source: "local" }, true));
  if (s.length >= 2) {
    const enc = encodeURIComponent(s);
    const [mRes, aRes] = await Promise.allSettled([
      fetch(`https://www.map.gov.hk/gs/api/v1.0.0/locationSearch?q=${enc}`).then((r) => r.ok ? r.json() : []),
      fetch(`https://www.als.gov.hk/lookup?q=${enc}&n=8`, { headers: { Accept: "application/json" } }).then((r) => r.ok ? r.json() : {}),
    ]);
    if (mRes.status === "fulfilled" && Array.isArray(mRes.value)) {
      for (const it of mRes.value.slice(0, 12)) {
        const [lat, lng] = hk80ToWgs84(+it.x, +it.y);
        if (inHK(lat, lng) && (it.nameZH || it.nameEN)) push({ name_tc: it.nameZH || it.nameEN, name_en: it.nameEN || it.nameZH, sub_tc: [it.districtZH, it.addressZH].filter(Boolean).join(" · ") || "地政總署", lat: +lat.toFixed(6), lng: +lng.toFixed(6), source: "landsd" });
      }
    }
    if (aRes.status === "fulfilled" && Array.isArray(aRes.value?.SuggestedAddress)) {
      for (const e of aRes.value.SuggestedAddress.slice(0, 8)) {
        const prem = e.Address?.PremisesAddress, geo = prem?.GeospatialInformation;
        const lat = +geo?.Latitude, lng = +geo?.Longitude, chi = prem?.ChiPremisesAddress || {};
        const nt = (chi.BuildingName || chi.ChiEstate?.EstateName || `${chi.ChiStreet?.StreetName || ""}${chi.ChiStreet?.BuildingNoFrom || ""}`).trim();
        if (inHK(lat, lng) && nt) push({ name_tc: nt, name_en: nt, sub_tc: [chi.ChiDistrict?.DcDistrict, chi.ChiEstate?.EstateName, chi.ChiStreet?.StreetName].filter((x) => x && x !== nt).join(" · ") || "政府地址查詢服務", lat: +lat.toFixed(6), lng: +lng.toFixed(6), source: "als" });
      }
    }
  }
  out.sort((a, b) => cmpTuple(searchRankScore(s, a), searchRankScore(s, b)));
  return out.slice(0, 8);
}

function cleanTpbSummary(text, maxLen = 58) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  let cut = s.slice(0, maxLen);
  const pIdx = Math.max(...["。", "；", "，", "、", "）", ")"].map((p) => cut.lastIndexOf(p)));
  if (pIdx >= maxLen - 14) cut = cut.slice(0, pIdx);
  cut = cut.replace(/[的及與以作為在之於、，；：:\s]+$/, "").trim();
  return (cut || s.slice(0, maxLen)).replace(/[、，；。]+$/, "") + "…";
}

function formatEssentialsLabel(osm) {
  const c = osm.counts || {};
  const tokens = [];
  if ((c.mall_500m || 0) > 0) {
    const nm = osm.nearest_mall || "";
    tokens.push(nm && nm.length <= 8 ? `🏬 ${nm}` : `🏬 商場${c.mall_500m}`);
  }
  if ((c.supermarket_500m || 0) > 0) tokens.push(`🛒 超市${c.supermarket_500m}`);
  if ((c.market_500m || 0) > 0) tokens.push(`🥬 街市${c.market_500m}`);
  if ((c.convenience_500m || 0) > 0) tokens.push(`🏪 便利店${c.convenience_500m}`);
  if ((c.pharmacy_500m || 0) > 0) tokens.push(`💊 藥房${c.pharmacy_500m}`);
  if ((c.food_services_350m || 0) > 0) tokens.push(`🍜 食肆~${c.food_services_350m}`);
  const retailCnt = (c.supermarket_500m || 0) + (c.convenience_500m || 0) + (c.pharmacy_500m || 0);
  if (!tokens.length) return "OSM 未完整收錄（留意商場／地舖）";
  let lbl = tokens.slice(0, 4).join(" · ");
  if (retailCnt === 0) lbl += "（細舖未全錄）";
  return lbl;
}

function buildEnvLayerJs(osm, flight, pending = false) {
  if (pending) {
    return {
      id: "environment", group: "daily", title_tc: "環境舒適",
      level: "mid", badge_tc: "載入中…", pending: true,
      noise_severity: "pending", buildings_100m: null,
      headline_tc: "正補充周邊噪音源及西斜估算…",
      explanation_tc: `${flight.note_tc}`,
      is_estimate: true, stress_score: 0, west_sun_exposed: false,
      metrics: ["🚗 主幹道／🚆 鐵路*", "🚒 消防／🏫 學校／🚌 總站*", "🚇 隧道／🏭 工業／✈️ 航道*", "☀️ 西斜／採光遮擋*"].map((k) => ({ label: k, value: "載入中…" })),
    };
  }
  if (osm.available) {
    const c = osm.counts, al = []; let stress = 0;
    if (c.major_roads_180m > 0) { stress += 2; al.push(`近主幹道${osm.major_road_names.length ? `（${osm.major_road_names.join("、")}）` : ""}`); }
    if (c.elevated_rail_180m > 0) { stress += 2; al.push("180m 內有架空鐵路"); } else if (c.railway_180m > 0) { stress += 1; al.push("180m 內近鐵路"); }
    if (c.fire_station_250m > 0) { stress += 1; al.push("250m 內有消防局（夜間響咹風險）"); }
    if (c.school_120m > 0) { stress += 1; al.push("120m 內有學校（早會鐘聲）"); }
    if (flight.near_corridor) { stress += 1; al.push("近機場航道*"); }
    if (c.tunnel_350m > 0) { stress += 1; al.push("350m 內有隧道口／排風風險"); }
    if (c.industrial_350m > 0) { stress += 1; al.push("350m 內有工業區"); }
    if (c.waste_or_bus_350m > 0) { stress += 1; al.push(`近${osm.waste_bus_labels.join("／")}`); }
    const westExp = c.west_buildings_90m <= 3;
    let noiseSev = "low", lv = "good", bg = "低干擾 · 相對寧靜";
    let hl = "低干擾環境（估算）：周邊 180–350m 未見主幹道、架空鐵路或大型總站，整體較靜（仍建議早晚實測）。";
    if (stress >= 4) {
      noiseSev = "high"; lv = "poor"; bg = "高干擾風險";
      hl = `高噪音／氣味風險（估算）：${al.slice(0, 3).join("、")}。低層向街位夜晚或難開窗，務必早晚實地開窗試聽。`;
    } else if (stress >= 2) {
      noiseSev = "mid"; lv = "mid"; bg = "中度干擾 · 留意時段";
      hl = `中度干擾（估算）：${al.slice(0, 3).join("、")}。留意早晚繁忙時段低頻車聲或排氣，建議親身開窗測試。`;
    }
    return {
      id: "environment", group: "daily", title_tc: "環境舒適",
      level: lv, badge_tc: bg, noise_severity: noiseSev, buildings_100m: c.buildings_100m,
      headline_tc: hl,
      explanation_tc: `${westExp ? "西面少遮擋，留意下午西斜" : "西面有建築遮擋，視乎樓層"}；100m 內約 ${c.buildings_100m} 幢樓。非實測，建議早晚實地開窗試聽。`,
      is_estimate: true, stress_score: stress, west_sun_exposed: westExp,
      metrics: [
        { label: "🚗 主幹道／🚆 鐵路*", value: `${c.major_roads_180m} / ${c.railway_180m}（架空${c.elevated_rail_180m}）` },
        { label: "🚒 消防／🏫 學校／🚌 總站*", value: `${c.fire_station_250m} / ${c.school_120m} / ${c.waste_or_bus_350m}` },
        { label: "🚇 隧道／🏭 工業／✈️ 航道*", value: `${c.tunnel_350m} / ${c.industrial_350m} / ${flight.near_corridor ? "近" : "遠"}` },
        { label: "☀️ 西斜／採光遮擋*", value: westExp ? "西斜較明顯" : "西面有遮擋" },
      ],
    };
  }
  return {
    id: "environment", group: "daily", title_tc: "環境舒適",
    level: "mid", badge_tc: "待查（離線）", noise_severity: "pending", buildings_100m: null,
    headline_tc: "公開地圖暫時繁忙，未作推測。",
    explanation_tc: `${flight.note_tc} 建議早晚親身聽噪音及確認西斜。`,
    is_estimate: true, stress_score: 0, west_sun_exposed: false,
    metrics: ["🚗 主幹道／🚆 鐵路*", "🚒 消防／🏫 學校／🚌 總站*", "🚇 隧道／🏭 工業／✈️ 航道*", "☀️ 西斜／採光遮擋*"].map((k) => ({ label: k, value: "未有提供" })),
  };
}

function buildViewingScheduleJs(osm, westExp, isNonMtr) {
  const slots = [];
  if (osm.available) {
    const c = osm.counts;
    if (c.major_roads_180m > 0 || c.elevated_rail_180m > 0 || c.school_120m > 0) slots.push("平日 08:00–09:00（返工返學噪音）");
    if (c.fire_station_250m > 0 || c.major_roads_180m > 0) slots.push("平日 21:00 後（夜間靜音）");
  }
  if (westExp) slots.push("晴天 15:30–17:00（西斜熱力）");
  if (!slots.length) {
    slots.push("平日 18:30（候車人流與車聲）");
    slots.push("晴天 15:30–17:00（座向與西斜）");
  }
  if (isNonMtr) slots.push("試搭一次繁忙時段接駁巴士／渡輪");
  return "建議睇樓：" + slots.slice(0, 3).join(" ＋ ");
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
      essentials_label: formatEssentialsLabel(osm),
      supermarkets: osm.supermarkets || [],
      kindergartens: osm.kindergartens || [],
      clinics_hospitals: osm.clinics_hospitals || [],
      buildings_100m: c.buildings_100m,
      bus_stops_300m: c.bus_stops_300m,
      community: osm.community || [],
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

  const offFacs = queryOfficialFacs(assets.officialFacs, lat, lng, 1500);
  const plannedWorks = queryPlannedWorks(assets.plannedWorks, lat, lng, 8);
  const flight = checkFlight(lat, lng);

  const [pedRoute, poa, ha, carparks, slopes50, ozp, tpbApps, bdOp, hadOc] = await Promise.all([
    isNonMtr ? Promise.resolve(null) : fetchPedRoute(lat, lng, mtr.lat, mtr.lng),
    fetchPoa(lat, lng), fetchHa(), fetchCarparks(lat, lng), fetchSlopes50(lat, lng),
    fetchOzpNearby(lat, lng), fetchTpbApps(lat, lng, 250), fetchBdRecentOp(lat, lng, 150), fetchHadOcomm(lat, lng, 100),
  ]);

  const lidar = sampleLidar(assets.lidar, lat, lng);
  const elevMpd = lidar.elev_mpd;

  let elevProf;
  if (isNonMtr) {
    elevProf = {
      source: "non_mtr_area", travel_mode: null, walk_m: null, walk_min: null,
      origin_mpd: elevMpd, dest_mpd: null, max_climb_m: null, mech_vert_m: 0, max_grade_pct: null, grade_reliable: false,
      stairs_count: null, escalator_count: null, lift_count: null, covered_pct: null,
      barrier_free: { available: null, walk_m: null, walk_min: null, detour_m: null },
      route_highlights: [], route_coords: [], profile: [],
      terrain_label_tc: `${islandName || "非港鐵區"} · 巴士／小巴／渡輪接駁`, terrain_level: "mid",
    };
    mtr.walk_source = "non_mtr_area";
  } else if (pedRoute) {
    elevProf = { ...pedRoute };
    mtr.walk_m = elevProf.walk_m;
    mtr.walk_min = elevProf.walk_min;
    mtr.walk_source = "csdi_3dpn";
  } else {
    const rawE = [], pts = [];
    for (let i = 0; i < 25; i++) {
      const t = i / 24;
      const s = sampleLidar(assets.lidar, lat + (mtr.lat - lat) * t, lng + (mtr.lng - lng) * t);
      if (s.elev_mpd != null) { rawE.push(s.elev_mpd); pts.push({ dist_m: Math.round(mtr.walk_m * t), mpd: s.elev_mpd }); }
    }
    elevProf = {
      source: "lidar_fallback", travel_mode: null, walk_m: mtr.walk_m, walk_min: mtr.walk_min,
      origin_mpd: null, dest_mpd: null, max_climb_m: null, mech_vert_m: 0, max_grade_pct: null, grade_reliable: true,
      stairs_count: null, escalator_count: null, lift_count: null, covered_pct: null,
      barrier_free: { available: null, walk_m: null, walk_min: null, detour_m: null },
      route_highlights: [], route_coords: [], profile: [], terrain_label_tc: "公開數據未有提供", terrain_level: "mid",
    };
    if (rawE.length >= 2) {
      const sm = rawE.map((_, i) => { const lo = Math.max(0, i - 1), hi = Math.min(rawE.length, i + 2); return rawE.slice(lo, hi).reduce((a, b) => a + b, 0) / (hi - lo); });
      let cTo = 0, cHome = 0, mg = 0; const seg = Math.max(15, mtr.walk_m / Math.max(1, sm.length - 1));
      for (let i = 1; i < sm.length; i++) { const df = sm[i] - sm[i - 1]; if (df > 0.6) cTo += df; else if (df < -0.6) cHome += Math.abs(df); if (seg >= 15) mg = Math.max(mg, (Math.abs(df) / seg) * 100); }
      const wc = +Math.max(cTo, cHome).toFixed(1);
      let gRel = true;
      if (wc < 5) mg = Math.min(mg, 5);
      else if (wc < 6 && mg > 14) gRel = false;
      const [tl, lv] = wc <= 8 ? ["全平路／極輕微起伏", "good"] : (wc <= 22 ? ["緩斜／間中上落斜", "mid"] : ["長命斜／明顯爬升", "poor"]);
      Object.assign(elevProf, { origin_mpd: rawE[0], dest_mpd: rawE[rawE.length - 1], max_climb_m: wc, max_grade_pct: gRel ? +Math.min(25, mg).toFixed(1) : null, grade_reliable: gRel, profile: sm.map((v, i) => ({ dist_m: pts[i].dist_m, mpd: +v.toFixed(1) })), terrain_label_tc: tl, terrain_level: lv });
    }
    mtr.walk_source = "lidar_fallback";
  }

  // 18-hub commute matrix
  const baseWalk = isNonMtr ? 0 : mtr.walk_min;
  const commuteHubs = [];
  for (const [code, label] of WORK_HUBS_18) {
    const est = mtrRouteEst(mtr.code, code);
    if (!est) continue;
    const ow = baseWalk + est.minutes, dr = ow * 2, ah = Math.round((dr * 240) / 60);
    const f = lookupMtrFare(assets, mtr.code, code);
    const itemHub = {
      dest_code: code, dest: label, transfers: est.transfers, rail_only: isNonMtr,
      one_way_min: ow, daily_roundtrip_min: dr, annual_hours: ah, annual_days: +(ah / 24).toFixed(1),
      single_fare_hkd: f, annual_fare_hkd: f != null ? Math.round(f * 480) : null,
    };
    if (code === "AIR") itemHub.fare_note = "按機鐵正價估算，搭巴士較平";
    else if (code === "UNI") itemHub.feeder_note = "往科學園另加 272K 巴士約 7 分";
    commuteHubs.push(itemHub);
  }
  const commuteAnnual = commuteHubs.filter((x) => ["CEN", "ADM", "KWT", "TST"].includes(x.dest_code));
  const cenAnn = commuteHubs.find((x) => x.dest_code === "CEN");

  // Layer 1: Traffic
  const is3dpn = elevProf.source === "csdi_3dpn";
  const climb = elevProf.max_climb_m, flEq = climb != null ? Math.round(climb / 3) : null;
  const stairsN = elevProf.stairs_count, escN = elevProf.escalator_count || 0, liftN = elevProf.lift_count || 0;
  const covPct = elevProf.covered_pct, bfInfo = elevProf.barrier_free || {};
  const cp0 = carparks.items[0];
  let l1Lv, l1Bg, l1Headline, l1Exp, l1Metrics;
  if (isNonMtr) {
    l1Lv = "mid"; l1Bg = "需接駁出入";
    l1Headline = `${islandName || "非港鐵區"}：距離最近港鐵 ${(mtr.straight_m / 1000).toFixed(1)}km，不計步行。`;
    l1Exp = `出入靠${islandName ? "渡輪／島內步行" : "巴士、小巴或輕鐵"}。` + (carparks.available ? ` 800m ${carparks.count_800m} 停車場（${carparks.ev_count_800m} EV）。` : "");
    l1Metrics = [
      { label: "🚇 最近港鐵（非步行）", value: `${mtr.name_tc}（${(mtr.straight_m / 1000).toFixed(1)}km）` },
      { label: "🅿️ 800m 車位／EV", value: carparks.available ? `${carparks.count_800m} 個 (${carparks.ev_count_800m} EV)` : "未有提供" },
      { label: "⏱️ 通勤計算基準", value: "抵港鐵站後車程" },
      { label: "🚌 接駁方式", value: islandName ? "渡輪／島內交通" : "巴士／小巴／輕鐵" },
    ];
  } else {
    l1Lv = (mtr.walk_min <= 8 && elevProf.terrain_level === "good") ? "good" : (elevProf.terrain_level === "poor" || mtr.walk_min > 15 ? "poor" : "mid");
    l1Bg = (mtr.walk_min <= 8 && elevProf.terrain_level === "good") ? "平路易行" : (elevProf.terrain_level === "poor" ? (is3dpn ? "長命斜／多梯級" : "長命斜留意") : (mtr.walk_min > 15 ? "遠離港鐵" : "一般步程"));
    const gStr = (elevProf.grade_reliable && elevProf.max_grade_pct != null && elevProf.max_grade_pct >= 5) ? ` · 坡度${elevProf.max_grade_pct}%` : "";
    const cpPart = carparks.available ? ` · 800m 內 ${carparks.count_800m} 停車場（${carparks.ev_count_800m} EV）` : "";
    l1Headline = `往${mtr.name_tc}站 ${mtr.walk_min} 分（${elevProf.terrain_label_tc}）${cpPart}。`;
    if (is3dpn) {
      const bfTxt = bfInfo.available
        ? (bfInfo.detour_m > 0 ? `無障礙 ${bfInfo.walk_m}m（+${bfInfo.detour_m}m 改經斜道／升降機避開扶手梯／梯級）` : `無障礙同路（${bfInfo.walk_m}m）`)
        : "未見全段無障礙";
      const hlTxt = elevProf.route_highlights?.length ? `經${elevProf.route_highlights.slice(0, 2).join("→")}；` : "";
      l1Exp = `${hlTxt}詳見上方 3D 步程圖；${bfTxt}${gStr}。`;
    } else {
      l1Exp = `3D 網未覆蓋，回退至 LiDAR 裸地估算${gStr}。`;
    }
    l1Metrics = [
      { label: "🚇 最近港鐵", value: `${mtr.name_tc} ${mtr.walk_min}分（${mtr.walk_m}m）` },
      { label: "🚌 巴士／小巴接駁", value: "背景補充中…" },
      { label: "🅿️ 800m 車位／EV", value: carparks.available ? `${carparks.count_800m} 個（${carparks.ev_count_800m} EV）` : "未有提供" },
      { label: "⏱️ 返中環年時間／費*", value: cenAnn && cenAnn.annual_fare_hkd ? `${cenAnn.annual_hours}h (${cenAnn.annual_days}日) / $${cenAnn.annual_fare_hkd.toLocaleString()}` : "未有提供" },
    ];
  }
  const layerTraffic = {
    id: "traffic", group: "daily", title_tc: "交通", level: l1Lv, badge_tc: l1Bg,
    headline_tc: l1Headline, explanation_tc: l1Exp, basis_tc: WALK_BASIS_TC,
    is_estimate: true, is_non_mtr: isNonMtr, nearest_mtr: nearestMtrs, elevation_profile: elevProf,
    commute_annual: commuteAnnual, commute_hubs: commuteHubs, carparks, metrics: l1Metrics,
    extra_note: cp0 ? `最近停車場：${cp0.name} (${cp0.dist_m}m${cp0.vacancy != null ? ` · 空位 ${cp0.vacancy}` : ""})` : "",
  };

  // Layer 2: Official Public Amenities ONLY (no private estate gardens / specialty venues!)
  const lib0 = offFacs.libraries[0], sc0 = offFacs.sports[0];
  const pkNear = [...offFacs.parks, ...offFacs.rec_grounds].sort((a, b) => a.dist_m - b.dist_m)[0];
  const sp0 = offFacs.pools[0], pet0 = offFacs.pet_parks[0], bch0 = offFacs.beaches[0], mkt0 = offFacs.markets[0];
  const rec500 = offFacs.rec_500m, rec1000 = offFacs.rec_1000m;
  const greenPct = ozp.available ? (ozp.green_ratio_pct ?? 0) : null;
  let recLv, recLbl, recSum;
  if (rec500 >= 3 || (rec500 >= 2 && (greenPct ?? 0) >= 15)) { recLv = "good"; recLbl = "公共康樂極佳"; recSum = `500m 內 ${rec500} 個政府公共康樂場地（1km ${rec1000} 個）。`; }
  else if (rec500 >= 1 || rec1000 >= 3) { recLv = "mid"; recLbl = "公共康樂足夠"; recSum = `500m 內 ${rec500} 個政府公共康樂場地（1km ${rec1000} 個）。`; }
  else { recLv = "poor"; recLbl = "公共康樂偏少"; recSum = `500m 內政府公共康樂場地較少（${rec500} 個）。`; }
  const exRec = [];
  if (sp0 && sp0.dist_m <= 1200) exRec.push(`泳池 ${sp0.dist_m}m`);
  if (pet0 && pet0.dist_m <= 1000) exRec.push(`寵物公園 ${pet0.dist_m}m`);
  if (bch0 && bch0.dist_m <= 1500) exRec.push(`泳灘 ${bch0.dist_m}m`);
  const l2 = {
    id: "amenities", group: "daily", title_tc: "生活配套", level: recLv, badge_tc: recLbl,
    headline_tc: recSum,
    explanation_tc: "只列政府公共／商業設施，排除他盤私家會所及專項場地；街市只計食環署公眾街市（未含屋苑／領展私營街市）。" + (exRec.length ? ` 另見：${exRec.join("、")}。` : ""),
    basis_tc: "康文署及食環署 CSDI 官方場地（已剔除專項場地及他盤私家設施；未涵蓋屋苑或領展私營街市）；500m 商圈由 OSM 補充，漏標商場細舖不當作 0。",
    is_estimate: false, essentials_300m: null,
    recreation_livability: { rec_500m: rec500, rec_1000m: rec1000, ozp_green_ratio_pct: greenPct, level: recLv, label_tc: recLbl, summary_tc: recSum, nearest_pool: sp0, nearest_pet_park: pet0, nearest_beach: bch0 },
    metrics: [
      { label: "🌳 公園／休憩（公共）", value: fmtPoi(pkNear) },
      { label: "🏸 體育館／📚 圖書館", value: (sc0 && lib0) ? `${sc0.dist_m}m / ${lib0.dist_m}m` : fmtPoi(sc0 || lib0) },
      { label: "🥬 公眾街市（食環署）", value: fmtPoi(mkt0) },
      { label: "🛒 500m 商圈補給*", value: "背景補充中…" },
    ],
  };

  // Layer 3: School net + Official EDB Top-3 Schools & Universities
  const nearbySchools = queryNearbySchools(assets.schools, lat, lng, mtr.code, isNonMtr);
  const secTxt = poa.secondary ? `${poa.secondary.code}（${poa.secondary.district_tc}）` : "未有提供";
  const l3 = {
    id: "school_family", group: "daily", title_tc: "校網與學校", level: poa.net_code ? "good" : "mid", badge_tc: poa.net_code ? `${poa.net_code} 校網` : "未查到校網",
    headline_tc: poa.net_code ? `小一 ${poa.net_code} 校網 · 中學 ${secTxt}。` : "教育局界線暫未匹配到此座標。",
    explanation_tc: poa.net_code ? `涵蓋：${poa.area_tc || "詳見教育局手冊"}。` : "請以教育局最新派位手冊核實。",
    basis_tc: "教育局 (EDB) 官方小一校網界線及學校名錄（幼稚園／小學／中學）＋香港 13 間大學院校。",
    is_estimate: false, poa, nearby_schools: nearbySchools,
    metrics: [
      { label: "🎒 小學校網", value: poa.net_code ? `${poa.net_code} 校網` : "未有提供" },
      { label: "🏫 中學校網", value: secTxt },
      { label: "🧸 最近幼稚園", value: nearbySchools.kg[0] ? `${nearbySchools.kg[0].name_tc} (${nearbySchools.kg[0].dist_m}m)` : "未見" },
      { label: "🎓 最近大學", value: nearbySchools.uni[0] ? `${nearbySchools.uni[0].name_tc.split(" (")[0]} (~${nearbySchools.uni[0].transit_min}分)` : "—" },
    ],
  };

  // Layer 4: Environment (progressive pending)
  const l4 = buildEnvLayerJs({ available: false }, flight, true);

  // Layer 5: Building & Community (HA PRH/HOS + Major Private Estates)
  const bdItems = bdOp.available ? bdOp.items : [];
  const hadItems = hadOc.available ? hadOc.items : [];
  const bdTxt = bdItems.length ? `近年入伙新盤 ${bdItems[0].year}年（${bdItems[0].units}伙）` : "150m 內無近年新發入伙紙";
  const hadTxt = hadItems.length ? hadItems[0].ocomm_tc : "未匹配業委會（請查 BMIS）";
  const estateProfile = matchEstateProfile(assets.estates, lat, lng, name);
  const l5 = estateProfile ? {
    id: "building_community", group: "daily", title_tc: "樓宇社區",
    level: estateProfile.age_max >= 30 ? "mid" : "good",
    badge_tc: estateProfile.age_max >= 30 ? `樓齡 ${estateProfile.age_max} 年 · 查維修` : `樓齡約 ${estateProfile.age_min} 年`,
    headline_tc: `${estateProfile.name_tc}（${estateProfile.type_tc}）：${estateProfile.year_label_tc} · ${estateProfile.scale_label_tc}。`,
    explanation_tc: (estateProfile.age_max >= 30
      ? "樓齡滿 30 年，必查屋宇署強制驗樓（MBIS）進度、大維修基金及近期業委會紀錄。"
      : "規模與入伙年份參考公開資料；實際保養及維修基金請核實法團紀錄。")
      + ((estateProfile.units || 0) >= 3000 ? " 大型屋苑規模，一般二手交投與估價覆蓋較廣；實際請查近期成交。" : ((estateProfile.units || 0) >= 800 ? " 中大型屋苑規模，流通度一般較單幢穩定；實際請查近期成交。" : "")),
    basis_tc: `${estateProfile.source_tag}；另輔以屋宇署佔用許可證 (BDMD56) 及民政處業委會名單 (OCOMM_INDEX)；密度由 OSM 補充。`,
    is_estimate: true, bd_recent_op: bdItems, had_ocomm: hadItems, estate_profile: estateProfile,
    metrics: [
      { label: "🏢 屋苑入伙／樓齡", value: estateProfile.year_label_tc },
      { label: "🏘️ 規模／類型", value: `${estateProfile.scale_label_tc} (${estateProfile.type_tc})` },
      { label: "📋 業委會 / 新入伙紙", value: hadItems.length ? hadItems[0].ocomm_tc : (bdItems.length ? `近盤 ${bdItems[0].year}年` : "請查 BMIS") },
      { label: "🏗️ 100m 建築密度*", value: "背景補充中…" },
    ],
  } : {
    id: "building_community", group: "daily", title_tc: "樓宇社區",
    level: "mid", badge_tc: (bdItems.length || hadItems.length) ? "有新盤／法團" : "官方查核",
    headline_tc: `${bdTxt} · ${hadTxt}。`,
    explanation_tc: "樓齡近或過 30 年必查強制驗樓與大維修基金。",
    basis_tc: "屋宇署佔用許可證 (BDMD56) 及民政處業委會名單 (OCOMM_INDEX)；密度由 OSM 補充。",
    is_estimate: true, bd_recent_op: bdItems, had_ocomm: hadItems, estate_profile: null,
    metrics: [
      { label: "📄 近年入伙紙 (150m)", value: bdItems.length ? `${bdItems[0].year}年 (${bdItems[0].dist_m}m)` : "未見新盤" },
      { label: "📋 業委會 (HAD 100m)", value: hadItems.length ? hadItems[0].ocomm_tc : "請查 BMIS" },
      { label: "🏗️ 100m 建築密度*", value: "背景補充中…" },
      { label: "🔍 官方查冊", value: "百樓圖網／BMIS" },
    ],
  };

  // Layer 6: Slope & Ground Elevation ONLY (flood paused!)
  const sc50 = slopes50.available ? (slopes50.count_50m || 0) : null;
  const sp50 = slopes50.available ? (slopes50.private_count || 0) : 0;
  let l6Lv, l6Bg, l6Headline, l6Exp;
  if (!slopes50.available) {
    l6Lv = "mid"; l6Bg = "斜坡待查";
    l6Headline = `地面高程約 ${elevMpd ?? "--"} mPD；斜坡資料暫未連線。`;
    l6Exp = "建議上 CEDD 斜坡安全系統核實 50m 範圍。";
  } else if (sp50 > 0) {
    l6Lv = "mid"; l6Bg = "留意私人坡費";
    l6Headline = `50m 內 ${sc50} 幅註冊斜坡（疑 ${sp50} 幅私人維修）。`;
    l6Exp = "可能涉業主攤分坡費，簽約前必查公契及 HKSS。";
  } else if (sc50 > 0) {
    l6Lv = "good"; l6Bg = "政府負責斜坡";
    l6Headline = `50m 內 ${sc50} 幅斜坡（均屬政府部門維修）。`;
    l6Exp = `地面高程約 ${elevMpd ?? "--"} mPD；仍建議向管理處複核。`;
  } else {
    l6Lv = "good"; l6Bg = "無註冊斜坡";
    l6Headline = `50m 內無註冊斜坡（地面約 ${elevMpd ?? "--"} mPD）。`;
    l6Exp = "低地／平地社區一般毋須分擔大額坡費。";
  }
  const l6 = {
    id: "safety_slope", group: "pro", title_tc: "斜坡地勢",
    level: l6Lv, badge_tc: l6Bg, headline_tc: l6Headline, explanation_tc: l6Exp,
    basis_tc: "CEDD 已登記人造斜坡名單 (CSDI 50m，含 SLOPE_NO 及維修責任方) ＋ 地政總署 LiDAR 地面高程（裸地 mPD，不含平台高度）。",
    is_estimate: false, elev_mpd: elevMpd, slopes50,
    metrics: [
      { label: "⛰️ 地面高程 (LiDAR)", value: elevMpd != null ? `${elevMpd} mPD` : "未有提供" },
      { label: "📐 50m 註冊斜坡", value: sc50 != null ? `${sc50} 幅` : "暫未連線" },
      { label: "⚠️ 疑涉私人維修", value: sc50 != null ? `${sp50} 幅` : "—" },
      { label: "🔍 核查系統", value: "CEDD 香港斜坡安全" },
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
    id: "medical", group: "pro", title_tc: "醫療急症",
    level: (h1.drive_min <= 12 && !h1.ferry_required) ? "good" : (h1.drive_min <= 22 && !h1.ferry_required ? "mid" : "poor"),
    badge_tc: (h1.drive_min <= 12 && !h1.ferry_required) ? "急症就近" : (h1.drive_min <= 22 && !h1.ferry_required ? "車程一般" : "急症偏遠"),
    headline_tc: `公立急症：${h1.name_tc}（約 ${h1.drive_min} 分）${h1.t45p50 ? ` · 次緊急中位 ${h1.t45p50}` : ""}。`,
    explanation_tc: `24h 私院：${p24.name_tc}（約 ${p24.drive_min} 分）；醫管局更新：${ha.update_time || "暫未連線"}。`,
    basis_tc: AE_BASIS_TC, hospitals: hosps.slice(0, 2), private_24h: p24,
    metrics: [
      { label: "🚑 最近公立急症室", value: `${h1.name_tc} (${h1.drive_min}分)` },
      { label: "⏳ 第 3 / 4–5 類中位", value: `${h1.t3p50 || "—"} / ${h1.t45p50 || "—"}` },
      { label: "🏥 24h 私院門診*", value: `${p24.name_tc} (${p24.drive_min}分)` },
      { label: "🩺 附近診所／醫院*", value: "背景補充中…" },
    ],
  };

  // Layer 8: TPB Planning Apps + Official Planned Works
  const devZ = ozp.dev_risk_zones || [], grnZ = ozp.green_zones || [];
  const grnLabels = grnZ.map((z) => translateOzpCode(z).display_tc);
  const tpbItems = tpbApps.available ? tpbApps.items : [];
  const hasCda = devZ.some((z) => z.toUpperCase().startsWith("CDA"));
  const nearPubHsg = plannedWorks.filter((w) => (w.category_tc || "").includes("公營房屋") && w.dist_m <= 650);
  let l8Lv, l8Bg, l8Headline;
  if (tpbItems.length) { l8Lv = "mid"; l8Bg = `${tpbItems.length} 宗城規申請`; l8Headline = `250m 內 ${tpbItems.length} 宗城規申請（${tpbItems[0].case_no}）。`; }
  else if (plannedWorks.length) { l8Lv = "mid"; l8Bg = `${plannedWorks.length} 項官方工程`; l8Headline = `最近官方工程：${plannedWorks[0].name_tc}（${plannedWorks[0].dist_m}m）。`; }
  else if (hasCda) { l8Lv = "mid"; l8Bg = "留意綜合發展區"; l8Headline = "200m 內見綜合發展區（CDA），留意重建。"; }
  else { l8Lv = "good"; l8Bg = "周邊用途較穩"; l8Headline = "周邊未見近期城規申請或大型工程。" + (grnLabels.length ? `（近 ${grnLabels[0]}）` : ""); }
  const l8Exp = (ozp.site_zone ? `本址屬「${translateOzpCode(ozp.site_zone.zone, ozp.site_zone.desc_tc).display_tc}」。` : "") + ((plannedWorks.length || tpbItems.length) ? "OZP 與工期或會修訂，詳見下列官方專頁。" : "OZP 用途仍可能申請改劃。");
  const l8 = {
    id: "future", group: "pro", title_tc: "規劃工程", level: l8Lv, badge_tc: l8Bg,
    headline_tc: l8Headline, explanation_tc: l8Exp,
    basis_tc: "城規會法定大綱圖 (OZP) 及 S12A/S16 申請 ＋ CEDD／路政署／發展局／渠務署官方公開工程。",
    projects: plannedWorks.slice(0, 6), tpb_apps: tpbItems, ozp,
    metrics: [
      { label: "🗺️ OZP 圖則", value: ozp.available ? ozp.plan_no : "未有提供" },
      { label: "📋 250m 城規申請", value: tpbApps.available ? `${tpbItems.length} 宗` : "待查" },
      { label: "🏗️ 官方計劃工程", value: `${plannedWorks.length} 項` },
      { label: "🌿 200m 綠化／休憩", value: ozp.available ? `約 ${ozp.green_ratio_pct ?? 0}%` : "未有提供" },
    ],
  };

  // Red Flags (concise, zero flood!)
  const red_flags = [];
  if (!isNonMtr && elevProf.terrain_level === "poor") {
    red_flags.push({
      tone: "mid",
      title: (is3dpn && (stairsN || 0) >= 3) ? `往港鐵多梯／爬坡（${stairsN} 段）` : `往港鐵需爬坡 ≈${flEq} 層`,
      text: `室外爬升 ${climb.toFixed(0)}m，建議帶長輩或 BB 車實地試。`,
    });
  }
  if (slopes50.available && sp50 > 0) {
    const pNos = slopes50.items.filter((x) => x.is_private).map((x) => x.slope_no).slice(0, 2);
    red_flags.push({ tone: "mid", title: `疑涉私人斜坡 ${sp50} 幅${pNos.length ? `（${pNos.join(", ")}）` : ""}`, text: "或須攤分坡費，簽約前必查公契與 HKSS。" });
  }
  if (tpbItems.length) red_flags.push({ tone: "mid", title: `250m 城規申請 ${tpbItems[0].case_no}`, text: `${tpbItems[0].type_tc}：${cleanTpbSummary(tpbItems[0].use_tc, 58)}` });
  else if (hasCda) red_flags.push({ tone: "mid", title: "200m 內見綜合發展區 (CDA)", text: "具重建／遮景風險提示，宜查空地動向。" });
  else if (nearPubHsg.length) red_flags.push({ tone: "mid", title: `650m 擬建公營房屋 (${nearPubHsg[0].dist_m}m)`, text: `${nearPubHsg[0].name_tc} · ${nearPubHsg[0].status_tc}` });
  if (h1.drive_min > 20 || h1.ferry_required) red_flags.push({ tone: "mid", title: `急症車程偏長（約 ${h1.drive_min} 分）`, text: `最近為${h1.name_tc}。` });

  const suitable_for = [], think_twice_for = [];
  if (!isNonMtr && elevProf.terrain_level === "good" && h1.drive_min <= 15 && !h1.ferry_required) suitable_for.push(`幫父母買／長輩：全平路無障礙可達＋${h1.drive_min}分到公立急症`);
  else if (!isNonMtr && elevProf.terrain_level === "good" && mtr.walk_min <= 8) suitable_for.push("推 BB 車、長輩或怕行斜路家庭");
  if (poa.net_code && rec500 >= 2) suitable_for.push(`有小朋友家庭：${poa.net_code} 校網＋500m ${rec500} 個公共公園`);
  else {
    if (rec500 >= 2) suitable_for.push(`重視公共公園／運動（500m ${rec500} 處）`);
    if (poa.net_code) suitable_for.push(`睇重 ${poa.net_code}／${poa.secondary?.code || ""} 校網家庭`);
  }
  if (cenAnn && cenAnn.one_way_min <= 35 && !isNonMtr) suitable_for.push(`首置上班族：返中環約 ${cenAnn.annual_days} 日/年`);
  if (carparks.ev_count_800m >= 1) suitable_for.push("揸電動車、要就近充電嘅車主");
  if (!suitable_for.length) suitable_for.push("重視特定屋苑條件嘅買家");

  if (!isNonMtr && elevProf.terrain_level === "poor") think_twice_for.push("幫父母買／行動不便長輩（需爬坡或多梯級）");
  if (estateProfile && estateProfile.age_max >= 30) think_twice_for.push(`首置預算緊絀者（樓齡約 ${estateProfile.age_max} 年，須預留大維修緩衝）`);
  if (h1.drive_min > 18 || h1.ferry_required) think_twice_for.push("想 15 分鐘到急症室嘅家庭");
  if (tpbItems.length || hasCda || nearPubHsg.length) think_twice_for.push("極度介意隔離地盤或遮景風險");
  if (sp50 > 0) think_twice_for.push("唔想承擔潛在斜坡維修費");
  if (!think_twice_for.length) think_twice_for.push("對樓齡／大維修敏感者（請查百樓圖網）");

  const checklist = [{ tag: "樓齡／維修", q: "樓齡近或過 30 年？強制驗樓（MBIS）／大維修做咗未、基金夠唔夠？" }];
  if (slopes50.available && sc50) {
    const snos = slopes50.items.filter((x) => x.is_private).map((x) => x.slope_no).slice(0, 2);
    const show = snos.length ? snos : slopes50.items.map((x) => x.slope_no).slice(0, 2);
    checklist.push({ tag: "坡費責任", q: `核實 50m 斜坡（如 ${show.join(", ")}）維修責任及未來坡費估算。` });
  }
  if (tpbItems.length) checklist.push({ tag: "城規申請", q: `查問 ${tpbItems[0].case_no}（${tpbItems[0].type_tc}）進展及遮景影響。` });
  else if (plannedWorks.length) checklist.push({ tag: "附近工程", q: `確認「${plannedWorks[0].name_tc}」圍封範圍同竣工日期。` });
  checklist.push({ tag: "噪音與西斜", q: "平日早晚及下午 3–5 時各睇一次：聽實測噪音、確認西斜。" });
  checklist.push({ tag: "管理與會所", q: "核實管理費、屋苑自家會所設施及未來 5 年維修計劃。" });
  checklist.push({ tag: "按揭與保險", q: "落訂前向銀行確認估價，並向保險公司問清承保條款。" });

  const aaScript = [`你好，我睇緊【${name}】，睇樓前想先確認：`, ...checklist.slice(0, 5).map((it, i) => `${i + 1}. [${it.tag}] ${it.q}`), "唔該！"].join("\n");
  const officialLinks = [
    { label_tc: ozp.available ? `城規會 OZP（${ozp.plan_no}）` : "城規會 OZP", url: URL_TPB_OZP, desc_tc: "法定用途與規劃申請" },
    { label_tc: "CEDD 主要工程", url: URL_CEDD_PROJECTS, desc_tc: "官方基建時間表" },
    { label_tc: "屋宇署百樓圖網", url: URL_BD_BRAVO, desc_tc: "圖則、入伙及驗樓" },
    { label_tc: "民政處 BMIS", url: URL_HAD_BMIS, desc_tc: "法團與大廈管理" },
  ];
  if (slopes50.available && sc50) officialLinks.splice(1, 0, { label_tc: "CEDD 斜坡安全", url: URL_CEDD_HKSS, desc_tc: `核查 ${sc50} 幅斜坡責任` });

  const sources = [
    { label: "地政總署 3D 行人網絡 API (CSDI / Walkin' HK)", url: URL_CSDI_PORTAL },
    { label: "地政總署 LiDAR 地面高程 DTM (CSDI)", url: URL_CSDI_PORTAL },
    { label: "康文署 (LCSD) 公共康體場地名錄", url: URL_LCSD_FAC },
    { label: "食環署 (FEHD) 公眾街市名單", url: URL_FEHD_MKT },
    { label: "城規會法定大綱圖及規劃申請 (OZP / S12A / S16)", url: URL_TPB_OZP },
    { label: "土木工程拓展署 (CEDD) 主要工程", url: URL_CEDD_PROJECTS },
    { label: "CEDD 已登記人造斜坡系統 (HKSS)", url: URL_CEDD_HKSS },
    { label: "屋宇署百樓圖網 (BRAVO)", url: URL_BD_BRAVO },
    { label: "民政事務總署大廈管理資訊系統 (BMIS)", url: URL_HAD_BMIS },
    { label: "運輸署公開交通／停車場數據 (DATA.GOV.HK)", url: URL_TD_DATA },
    { label: "醫管局急症室輪候時間 Open Data", url: URL_HA_AED },
    { label: "OpenStreetMap（商超、診所、環境與西斜估算）", url: URL_OSM },
  ];

  const now = new Date();
  const genAt = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Hong_Kong", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(now);
  const walkLead = isNonMtr ? "出入接駁" : `由${mtr.name_tc}站行返去`;
  const walkQ = (isNonMtr || elevProf.terrain_level === "poor") ? "會唔會越嚟越吃力？" : "嘅平路優勢會越嚟越值錢。";

  return {
    address: { name_tc: name, sub_tc: sub || poa.secondary?.district_tc || "", lat: +lat.toFixed(6), lng: +lng.toFixed(6) },
    generated_at: genAt,
    osm_pending: true,
    red_flags: red_flags.slice(0, 4),
    no_red_flags_tc: red_flags.length ? "" : "公開數據暫未見明顯紅旗，仍建議早晚實地睇樓。",
    persona_fit: { suitable_for: suitable_for.slice(0, 4), think_twice_for: think_twice_for.slice(0, 4) },
    viewing_schedule_tc: buildViewingScheduleJs({ available: false }, false, isNonMtr),
    aa_script_tc: aaScript,
    official_links: officialLinks,
    ten_years_prompt: {
      title_tc: "十年後嘅你，仲啱住嗎？",
      text_tc: `十年後長輩行慢咗、小朋友大咗，${walkLead}${walkQ} 買樓唔係買睇樓嗰 15 分鐘，而係買未來十幾年每日體感。`,
    },
    layers: [layerTraffic, l2, l3, l4, l5, l6, l7, l8],
    checklist: checklist.slice(0, 7),
    map_context: {
      center: [+lat.toFixed(6), +lng.toFixed(6)],
      map_basis_tc: "地圖基準：地政總署底圖 · 城規會 OZP · 康文署／食環署官方公共設施 · 3D 行人網絡",
      nearest_mtr: mtr,
      ped_route_coords: elevProf.route_coords || [],
      ped_route_source: elevProf.source || "lidar_fallback",
      nearest_hospital: h1,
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
    sources,
    disclaimer_tc: DISCLAIMER_TC,
    disclaimer_en: DISCLAIMER_EN,
  };
}
