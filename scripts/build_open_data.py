#!/usr/bin/env python3
"""Build compact official HKSAR public open-data snapshots for HK Home Radar (v5).

Outputs (into static/data/):
  1. hk_official_facilities.json — LCSD libraries, sports centres, parks, pools,
     recreation grounds, other rec facilities, beaches, pet parks + FEHD public markets.
  2. hk_planned_works.json — Official CEDD major projects (ongoing/planned), HyD road /
     walkability / noise barrier projects, DevB Y6-10 public housing sites, DSD drainage
     works, and strategic rail/NDA projects with verified official URLs.
  3. mtr_fares.json — Official MTR Octopus adult fares to 18 major HK hubs.
"""
from __future__ import annotations

import json
import math
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DATA_DIR = BASE_DIR / "static" / "data"
FLOOD_DSD_WORKS = BASE_DIR.parent / "hk-flood-3d" / "data" / "dsd_works.json"
COMMUTE_CACHE = BASE_DIR.parent / "hk-commute-deck" / ".cache" / "hk_route_index.json"

CSDI_BASE = "https://portal.csdi.gov.hk/server/rest/services/common"
HEADERS = {"User-Agent": "HK-Home-Radar/5.0"}

URL_CEDD_MAJOR = "https://www.cedd.gov.hk/tc/our-projects/major-projects/index.html"
URL_DEVB_FOCUS = "https://www.devb.gov.hk/tc/issues_in_focus/index.html"
URL_HYD_RAIL = "https://www.hyd.gov.hk/tc/our_projects/railway_projects/index.html"

HUBS_18 = [
    "CEN", "ADM", "CAB", "QUB", "TST", "MOK", "KOB", "KWT", "TKO",
    "WCH", "SHT", "UNI", "TSW", "KWF", "TSY", "AIR", "LOK", "LOW",
]


def in_hk(lat: float, lng: float) -> bool:
    return 22.14 <= lat <= 22.58 and 113.81 <= lng <= 114.45


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    x = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(x), math.sqrt(1 - x))


def clean_url(u: Any) -> str:
    s = str(u or "").strip()
    if s.startswith(("https://", "http://")):
        return s
    return ""


def fetch_all_features(service_id: str, out_fields: str = "*", timeout: int = 20) -> list[dict[str, Any]]:
    url = f"{CSDI_BASE}/{service_id}/FeatureServer/0/query"
    rows: list[dict[str, Any]] = []
    offset = 0
    page = 1000
    while True:
        r = requests.get(
            url,
            params={
                "where": "1=1",
                "outFields": out_fields,
                "returnGeometry": "true",
                "outSR": "4326",
                "resultOffset": offset,
                "resultRecordCount": page,
                "f": "json",
            },
            timeout=timeout,
            headers=HEADERS,
        )
        r.raise_for_status()
        j = r.json()
        feats = j.get("features") or []
        rows.extend(feats)
        if len(feats) < page and not j.get("exceededTransferLimit"):
            break
        offset += len(feats)
        if offset >= 5000:
            break
    return rows


def extract_latlng(feat: dict[str, Any]) -> tuple[float, float] | None:
    attr = feat.get("attributes") or {}
    for lk, ok in (("LATITUDE", "LONGITUDE"), ("Latitude", "Longitude")):
        if attr.get(lk) is not None and attr.get(ok) is not None:
            try:
                la, lo = float(attr[lk]), float(attr[ok])
                if in_hk(la, lo):
                    return la, lo
            except (TypeError, ValueError):
                pass
    geom = feat.get("geometry") or {}
    if geom.get("y") is not None and geom.get("x") is not None:
        try:
            la, lo = float(geom["y"]), float(geom["x"])
            if in_hk(la, lo):
                return la, lo
        except (TypeError, ValueError):
            pass
    if geom.get("paths"):
        path = geom["paths"][0]
        if path:
            mid = path[len(path) // 2]
            if len(mid) >= 2 and in_hk(float(mid[1]), float(mid[0])):
                return float(mid[1]), float(mid[0])
    if geom.get("points"):
        pts = geom["points"]
        if pts and len(pts[0]) >= 2 and in_hk(float(pts[0][1]), float(pts[0][0])):
            return float(pts[0][1]), float(pts[0][0])
    return None


def norm_key(s: str) -> str:
    return re.sub(r"[\s\-·()（）/／]+", "", str(s or "").lower())


def build_facilities() -> None:
    sources = [
        ("lib", "lcsd_rcd_1629267205214_44807", "NameTC,NameEN,LibraryTypeEN,DistrictTC,WebsiteTC,LATITUDE,LONGITUDE"),
        ("sc", "lcsd_rcd_1629267205215_31341", "NameTC,NameEN,FacilityTypeTC,DistrictTC,WebsiteTC,LATITUDE,LONGITUDE"),
        ("park", "lcsd_rcd_1629267205215_19292", "NameTC,NameEN,FacilityTypeTC,DistrictTC,WebsiteTC,LATITUDE,LONGITUDE"),
        ("sp", "lcsd_rcd_1634540558875_77434", "NameTC,NameEN,FacilityTypeTC,DistrictTC,WebsiteTC,LATITUDE,LONGITUDE"),
        ("rg", "lcsd_rcd_1629267205215_44172", "NameTC,NameEN,FacilityTypeTC,DistrictTC,WebsiteTC,LATITUDE,LONGITUDE"),
        ("ofaci", "lcsd_rcd_1629267205215_18393", "NameTC,NameEN,FacilityTypeTC,DistrictTC,WebsiteTC,LATITUDE,LONGITUDE"),
        ("beach", "lcsd_rcd_1634536032820_39080", "NameTC,NameEN,FacilityTypeTC,DistrictTC,WebsiteTC,LATITUDE,LONGITUDE"),
        ("pet", "lcsd_rcd_1670384557490_22821", "NameTC,NameEN,DistrictTC,WebsiteTC,LATITUDE,LONGITUDE"),
        ("mkt", "fehd_rcd_1629965523312_76550", "NAME_TC,NAME_EN,ADDRESS_TC,LATITUDE,LONGITUDE"),
    ]
    items: list[list[Any]] = []
    seen: list[tuple[str, str, float, float]] = []
    counts: dict[str, int] = {}

    for ftype, sid, fields in sources:
        feats = fetch_all_features(sid, out_fields=fields)
        added = 0
        for feat in feats:
            a = feat.get("attributes") or {}
            if ftype == "lib" and "MOBILE" in str(a.get("LibraryTypeEN") or "").upper():
                continue
            name = str(a.get("NameTC") or a.get("NAME_TC") or a.get("NameEN") or a.get("NAME_EN") or "").strip()
            if not name:
                continue
            ll = extract_latlng(feat)
            if not ll:
                continue
            la, lo = ll
            nk = norm_key(name)
            if any(st == ftype and sn == nk and haversine_m(la, lo, sla, slo) <= 120 for st, sn, sla, slo in seen):
                continue
            seen.append((ftype, nk, la, lo))
            detail = str(a.get("FacilityTypeTC") or a.get("DistrictTC") or "").strip()
            if len(detail) > 36:
                detail = detail[:36] + "…"
            url = clean_url(a.get("WebsiteTC"))
            items.append([ftype, name, round(la, 5), round(lo, 5), detail, url])
            added += 1
        counts[ftype] = added
        print(f"  [Facilities] {ftype:6s}: {added:4d} (raw {len(feats)})")

    out = {
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "source_tc": "香港特區政府 CSDI 官方資料集：康樂及文化事務署 (LCSD) 及食物環境衞生署 (FEHD)",
        "counts": counts,
        "items": items,
    }
    p = STATIC_DATA_DIR / "hk_official_facilities.json"
    p.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Saved {p} ({len(items)} items, {p.stat().st_size:,} bytes)")


def build_planned_works() -> None:
    projects: list[dict[str, Any]] = []

    # 1. CEDD Major Projects (Under Construction & Under Planning)
    status_map = {"Under Construction": "施工中", "Under Planning": "規劃中", "Completed": "已完工"}
    cedd_feats = fetch_all_features("cedd_rcd_1696843963291_60361")
    c_cnt = 0
    for feat in cedd_feats:
        a = feat.get("attributes") or {}
        cat = str(a.get("CategoryID") or "").strip()
        if cat not in ("Under Construction", "Under Planning"):
            continue
        title = str(a.get("Traditional_Chinese_Title") or a.get("English_Title") or "").strip()
        code = str(a.get("ProjectCode") or "").strip()
        ll = extract_latlng(feat)
        if not title or not ll:
            continue
        st_tc = status_map.get(cat, cat)
        projects.append({
            "id": f"cedd-{code or c_cnt}",
            "dept": "土木工程拓展署 (CEDD)",
            "code": code,
            "name_tc": title,
            "category_tc": "土木／基建工程",
            "status_tc": st_tc,
            "lat": round(ll[0], 5),
            "lng": round(ll[1], 5),
            "radius_m": 1400,
            "note_tc": f"CEDD 工程編號 {code}（{st_tc}）；詳情可到土木工程拓展署主要工程網頁查閱。",
            "url": URL_CEDD_MAJOR,
        })
        c_cnt += 1
    print(f"  [Works] CEDD Major (active/planned): {c_cnt}")

    # 2. HyD Road Projects
    hyd_st = {"1": "施工中／進行中", "2": "規劃／設計中", "3": "已完工"}
    hyd_road = fetch_all_features("hyd_rcd_1728895888022_19427")
    hr_cnt = 0
    for feat in hyd_road:
        a = feat.get("attributes") or {}
        title = str(a.get("ProjectName") or "").strip()
        ll = extract_latlng(feat)
        if not title or not ll:
            continue
        projects.append({
            "id": f"hyd-road-{a.get('OBJECTID', hr_cnt)}",
            "dept": "路政署 (HyD)",
            "code": "",
            "name_tc": title,
            "category_tc": "主要道路工程",
            "status_tc": hyd_st.get(str(a.get("Status") or ""), "進行中／規劃中"),
            "lat": round(ll[0], 5),
            "lng": round(ll[1], 5),
            "radius_m": 1200,
            "note_tc": "路政署主要道路改善／建設工程，詳情見官方工程專頁。",
            "url": clean_url(a.get("URL")) or "https://www.hyd.gov.hk/tc/our_projects/road_projects/index.html",
        })
        hr_cnt += 1
    print(f"  [Works] HyD Road: {hr_cnt}")

    # 3. HyD Walkability / Universal Accessibility Projects
    hyd_walk = fetch_all_features("hyd_rcd_1728896144629_85412")
    hw_cnt = 0
    for feat in hyd_walk:
        a = feat.get("attributes") or {}
        title = str(a.get("ProjectName") or "").strip()
        ll = extract_latlng(feat)
        if not title or not ll:
            continue
        projects.append({
            "id": f"hyd-walk-{a.get('OBJECTID', hw_cnt)}",
            "dept": "路政署 (HyD)",
            "code": "",
            "name_tc": title,
            "category_tc": "無障礙／行人天橋升降機",
            "status_tc": hyd_st.get(str(a.get("Status") or ""), "進行中／規劃中"),
            "lat": round(ll[0], 5),
            "lng": round(ll[1], 5),
            "radius_m": 700,
            "note_tc": "人人暢道通行計劃／行人連接改善工程（長遠利好無障礙出行）。",
            "url": clean_url(a.get("URL")) or "https://www.hyd.gov.hk/tc/our_projects/walkability_projects/index.html",
        })
        hw_cnt += 1
    print(f"  [Works] HyD Walkability: {hw_cnt}")

    # 4. HyD Noise Barrier Retrofitting
    hyd_noise = fetch_all_features("hyd_rcd_1728896280736_45635")
    hn_cnt = 0
    for feat in hyd_noise:
        a = feat.get("attributes") or {}
        title = str(a.get("ProjectName") or "").strip()
        ll = extract_latlng(feat)
        if not title or not ll:
            continue
        projects.append({
            "id": f"hyd-noise-{a.get('OBJECTID', hn_cnt)}",
            "dept": "路政署 (HyD)",
            "code": "",
            "name_tc": title,
            "category_tc": "加建隔音屏障工程",
            "status_tc": hyd_st.get(str(a.get("Status") or ""), "進行中／規劃中"),
            "lat": round(ll[0], 5),
            "lng": round(ll[1], 5),
            "radius_m": 900,
            "note_tc": "道路隔音屏障加建工程（長遠有助減低車流噪音，施工期留意圍封）。",
            "url": clean_url(a.get("URL")) or "https://www.hyd.gov.hk/tc/our_projects/environment_protection/index.html",
        })
        hn_cnt += 1
    print(f"  [Works] HyD Noise Barriers: {hn_cnt}")

    # 5. DevB Public Housing Sites (Years 6-10)
    devb_hsg = fetch_all_features("devb_plb_rcd_1670236864007_29270")
    dh_cnt = 0
    for feat in devb_hsg:
        a = feat.get("attributes") or {}
        site = str(a.get("Site_tc") or a.get("Site_en") or "").strip()
        ll = extract_latlng(feat)
        if not site or not ll:
            continue
        flats = str(a.get("Estimated_Flat_Number_About") or "").strip()
        area = str(a.get("Land_Area_in_ha") or "").strip()
        yr = str(a.get("Estimated_Land_Availability_Year_tc") or "").strip()
        stage = str(a.get("Stage_tc") or "").strip()
        status = str(a.get("Status_tc") or "").strip()
        projects.append({
            "id": f"devb-hsg-{a.get('OBJECTID', dh_cnt)}",
            "dept": "發展局／房屋局",
            "code": "",
            "name_tc": f"{site}（擬建公營房屋）",
            "category_tc": "未來公營房屋用地",
            "status_tc": f"預計 {yr} 熟地 · 約 {flats} 伙" if flats else f"預計 {yr} 熟地",
            "lat": round(ll[0], 5),
            "lng": round(ll[1], 5),
            "radius_m": 1100,
            "note_tc": f"{stage}（{status}），佔地約 {area} 公頃，預計提供約 {flats} 伙（官方預測數字，或會修訂）。",
            "url": URL_DEVB_FOCUS,
        })
        dh_cnt += 1
    print(f"  [Works] DevB Public Housing Y6-10: {dh_cnt}")

    # 6. DSD Drainage Improvement Works (read-only from sibling cache)
    dsd_cnt = 0
    if FLOOD_DSD_WORKS.exists():
        dsd_raw = json.loads(FLOOD_DSD_WORKS.read_text(encoding="utf-8")).get("locations", [])
        for w in dsd_raw:
            la, lo = float(w["lat"]), float(w["lng"])
            if not in_hk(la, lo):
                continue
            projects.append({
                "id": f"dsd-{w.get('id', dsd_cnt)}",
                "dept": "渠務署 (DSD)",
                "code": w.get("record_id", ""),
                "name_tc": str(w.get("name_tc") or w.get("name_en") or "").strip(),
                "category_tc": "防洪／排水改善工程",
                "status_tc": "進行中／規劃中",
                "lat": round(la, 5),
                "lng": round(lo, 5),
                "radius_m": 1500,
                "note_tc": "渠務署雨水排放系統改善工程（長遠改善區域排洪能力）。",
                "url": clean_url(w.get("url_tc")) or "https://www.dsd.gov.hk/TC/Our_Projects/All_Projects/index.html",
            })
            dsd_cnt += 1
    print(f"  [Works] DSD Drainage Works: {dsd_cnt}")

    # 7. Curated Strategic Rail / NDA Projects (add official URLs + dedupe by title)
    curated_path = STATIC_DATA_DIR / "hk_future_projects.json"
    cur_cnt = 0
    if curated_path.exists():
        existing_keys = [norm_key(p["name_tc"]) for p in projects]
        cur_raw = json.loads(curated_path.read_text(encoding="utf-8")).get("projects", [])
        for cp in cur_raw:
            nk = norm_key(cp.get("name_tc", ""))
            if any(nk[:6] and nk[:6] in ek for ek in existing_keys):
                continue
            is_rail = cp.get("category") == "rail"
            projects.append({
                "id": f"strat-{cp.get('id', cur_cnt)}",
                "dept": "路政署／港鐵公司" if is_rail else "發展局／CEDD",
                "code": "",
                "name_tc": cp.get("name_tc", ""),
                "category_tc": cp.get("category_tc", "大型規劃"),
                "status_tc": cp.get("status_tc", "規劃中"),
                "lat": round(float(cp["lat"]), 5),
                "lng": round(float(cp["lng"]), 5),
                "radius_m": int(cp.get("radius_m", 1500)),
                "note_tc": cp.get("note_tc", ""),
                "url": URL_HYD_RAIL if is_rail else URL_CEDD_MAJOR,
            })
            cur_cnt += 1
    print(f"  [Works] Curated Strategic Rail/NDA: {cur_cnt}")

    out = {
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "source_tc": "綜合 CEDD 主要工程、路政署道路／無障礙／隔音屏障工程、發展局未來公營房屋用地、渠務署防洪工程及策略性基建公開資料",
        "count": len(projects),
        "projects": projects,
    }
    p = STATIC_DATA_DIR / "hk_planned_works.json"
    p.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Saved {p} ({len(projects)} works, {p.stat().st_size:,} bytes)")


def build_mtr_fares() -> None:
    if not COMMUTE_CACHE.exists():
        print(f"  [Fares] Cache not found: {COMMUTE_CACHE}")
        return
    data = json.loads(COMMUTE_CACHE.read_text(encoding="utf-8"))
    raw_fares = data.get("mtr_fares") or {}
    hub_set = set(HUBS_18)
    compact: dict[str, float] = {}
    for k, v in raw_fares.items():
        if not isinstance(v, (int, float)) or "-" not in k:
            continue
        a, b = k.split("-", 1)
        if b in hub_set:
            compact[k] = float(v)
        elif a in hub_set:
            rk = f"{b}-{a}"
            if rk not in compact:
                compact[rk] = float(v)
    p = STATIC_DATA_DIR / "mtr_fares.json"
    p.write_text(json.dumps(compact, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Saved {p} ({len(compact)} fares for 18 hubs, {p.stat().st_size:,} bytes)")


def main() -> None:
    STATIC_DATA_DIR.mkdir(parents=True, exist_ok=True)
    print("Building official open-data snapshots...")
    build_facilities()
    build_planned_works()
    build_mtr_fares()
    print("Done.")


if __name__ == "__main__":
    main()
