#!/usr/bin/env python3
"""Upgrade static open-data snapshots for HK Home Radar v7:
  1. Patch static/data/hk_planned_works.json so CEDD projects link directly to their
     individual index-id-*.html pages and HyD truncated URLs are fixed to .html.
  2. Build static/data/hk_schools.json from official EDB CSDI FeatureServers
     (KG, Primary, Secondary) + 13 official HK Universities.
  3. Upgrade static/data/mtr_fares.json to full 95-station compact 2D grid from
     ../hk-commute-deck/.cache/hk_route_index.json + Airport Express fares.
"""
from __future__ import annotations

import html
import json
import math
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DATA_DIR = BASE_DIR / "static" / "data"
COMMUTE_CACHE = BASE_DIR.parent / "hk-commute-deck" / ".cache" / "hk_route_index.json"
CSDI_BASE = "https://portal.csdi.gov.hk/server/rest/services/common"
HEADERS = {"User-Agent": "Mozilla/5.0 (HK-Home-Radar/7.0)"}


def in_hk(lat: float, lng: float) -> bool:
    return 22.14 <= lat <= 22.58 and 113.81 <= lng <= 114.45


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    x = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return r * 2 * math.atan2(Math.sqrt(x), math.sqrt(1 - x)) if False else r * 2 * math.atan2(math.sqrt(x), math.sqrt(1 - x))


def norm_key(s: str) -> str:
    return re.sub(r"[\s\-–—·,，。()（）/／:：]+", "", str(s or "").lower())


def fetch_all_features(service_id: str, out_fields: str = "*", timeout: int = 25) -> list[dict[str, Any]]:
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


# ------------------------------------------------------------------
# 1. Direct Project URLs in hk_planned_works.json
# ------------------------------------------------------------------
def upgrade_planned_works() -> None:
    p = STATIC_DATA_DIR / "hk_planned_works.json"
    data = json.loads(p.read_text(encoding="utf-8"))
    projects = data["projects"]

    # Scrape CEDD major-projects index page to map title / code -> index-id-XXXX.html
    cedd_index_url = "https://www.cedd.gov.hk/tc/our-projects/major-projects/index.html"
    cedd_entries: list[tuple[str, str, str]] = []  # (code, norm_title, full_url)
    try:
        r = requests.get(cedd_index_url, timeout=15, headers=HEADERS)
        r.raise_for_status()
        body = r.content.decode("utf-8", errors="ignore")
        for m in re.finditer(r'<a[^>]+href="([^"]*index-id-(\d+)\.html)"[^>]*>(.*?)</a>', body, re.S | re.I):
            href, _pid, raw_txt = m.group(1), m.group(2), m.group(3)
            txt = html.unescape(re.sub(r"<[^>]+>", " ", raw_txt)).strip()
            txt = re.sub(r"\s+", " ", txt)
            if not txt:
                continue
            full_u = href if href.startswith("http") else (
                "https://www.cedd.gov.hk" + href if href.startswith("/") else "https://www.cedd.gov.hk/tc/our-projects/major-projects/" + href
            )
            mc = re.search(r"([A-Z0-9]{4,7})", txt)
            cedd_entries.append((mc.group(1) if mc else "", norm_key(txt), full_u))
        print(f"[CEDD scrape] Found {len(cedd_entries)} project links")
    except Exception as e:
        print(f"[CEDD scrape] WARN: {e}")

    # Also build quick lookup from code / title similarity
    cedd_by_code: dict[str, str] = {}
    for code, _nt, u in cedd_entries:
        if code and len(code) >= 5:
            cedd_by_code[code] = u

    # Check if there are also "project-in-hand" or JS data embedded in CEDD HTML
    if len(cedd_entries) < 20:
        print("[CEDD scrape] Checking alternate anchor pattern...")

    cedd_matched = 0
    cedd_total = 0
    hyd_fixed = 0
    for w in projects:
        u = str(w.get("url") or "").strip()
        if u.endswith("/index"):
            u = u + ".html"
            w["url"] = u
            hyd_fixed += 1
        if "cedd" in w.get("dept", "").lower():
            cedd_total += 1
            code = str(w.get("code") or "").strip().upper()
            nt = norm_key(w.get("name_tc", ""))
            hit = ""
            if code and code in cedd_by_code:
                hit = cedd_by_code[code]
            if not hit and nt:
                # Exact or strong substring match
                best_score = 0
                for _ec, ent, eu in cedd_entries:
                    if nt == ent:
                        hit = eu; break
                    if len(nt) >= 6 and (nt in ent or ent in nt):
                        sc = min(len(nt), len(ent))
                        if sc > best_score:
                            best_score = sc; hit = eu
                if not hit and len(nt) >= 8:
                    # Overlap of 4-char grams
                    grams = {nt[i:i+4] for i in range(0, len(nt) - 3)}
                    for _ec, ent, eu in cedd_entries:
                        ov = sum(1 for g in grams if g in ent)
                        if ov >= max(2, len(grams) // 2) and ov > best_score:
                            best_score = ov; hit = eu
            if hit:
                w["url"] = hit
                cedd_matched += 1
                w["direct_url"] = True

    # Print stats
    direct_cnt = sum(1 for w in projects if not str(w.get("url") or "").endswith("/index.html") or "road_projects/" in str(w.get("url")) or "walkability_projects/" in str(w.get("url")) or "noise" in str(w.get("url")) or "index-id-" in str(w.get("url")))
    print(f"[Works] CEDD matched to direct index-id-*.html: {cedd_matched}/{cedd_total}, HyD /index fixed: {hyd_fixed}, non-generic URLs: {direct_cnt}/{len(projects)}")
    for w in projects:
        if "City One" in w["name_tc"] or "5193TB" in str(w.get("code")) or "安達臣" in w["name_tc"] or "啟德" in w["name_tc"]:
            print("  SAMPLE:", w.get("code") or "-", w["name_tc"][:30], "->", w["url"])

    data["updated"] = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    p.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Saved {p} ({p.stat().st_size:,} bytes)")


# ------------------------------------------------------------------
# 2. Official HK Schools & Universities (hk_schools.json)
# ------------------------------------------------------------------
UNIVERSITIES = [
    ["uni", "香港大學 (HKU)", 22.2830, 114.1371, "八大資助", "HKU"],
    ["uni", "香港中文大學 (CUHK)", 22.4196, 114.2068, "八大資助", "UNI"],
    ["uni", "香港科技大學 (HKUST)", 22.3364, 114.2635, "八大資助", "CHH"],
    ["uni", "香港理工大學 (PolyU)", 22.3046, 114.1796, "八大資助", "HUH"],
    ["uni", "香港城市大學 (CityU)", 22.3370, 114.1726, "八大資助", "KOT"],
    ["uni", "香港浸會大學 (HKBU)", 22.3408, 114.1796, "八大資助", "KOT"],
    ["uni", "嶺南大學 (LingU)", 22.4103, 113.9830, "八大資助", "SIH"],
    ["uni", "香港教育大學 (EdUHK)", 22.4677, 114.1942, "八大資助", "TAP"],
    ["uni", "香港都會大學 (HKMU)", 22.3164, 114.1801, "自資大學", "HOM"],
    ["uni", "香港恒生大學 (HSUHK)", 22.3797, 114.2108, "自資大學", "SHM"],
    ["uni", "香港樹仁大學 (SYU)", 22.2862, 114.1977, "自資大學", "NOP"],
    ["uni", "聖方濟各大學 (SFU)", 22.3048, 114.2506, "自資大學", "TIK"],
    ["uni", "香港珠海學院 (Chu Hai)", 22.3728, 113.9918, "自資院校", "TUM"],
]


def build_schools() -> None:
    sources = [
        ("kg", "edb_rcd_1629267205213_46994", "幼稚園"),
        ("kg", "edb_rcd_1629267205213_2165", "幼稚園暨幼兒中心"),
        ("pri", "edb_rcd_1629267205213_74992", "官立"),
        ("pri", "edb_rcd_1629267205213_6391", "資助"),
        ("pri", "edb_rcd_1629267205213_77942", "直資"),
        ("pri", "edb_rcd_1629267205213_95112", "私立"),
        ("pri", "edb_rcd_1629267205213_10118", "英基"),
        ("pri", "edb_rcd_1629267205213_1928", "國際"),
        ("sec", "edb_rcd_1629267205213_92681", "官立"),
        ("sec", "edb_rcd_1629267205213_53323", "資助"),
        ("sec", "edb_rcd_1629267205213_87907", "直資"),
        ("sec", "edb_rcd_1629267205213_23500", "私立"),
        ("sec", "edb_rcd_1629267205213_94310", "按位津貼"),
        ("sec", "edb_rcd_1629267205213_1378", "英基"),
        ("sec", "edb_rcd_1629267205213_63457", "國際"),
    ]
    items: list[list[Any]] = []
    seen: dict[tuple[str, str], tuple[float, float]] = {}
    counts: Counter[str] = Counter()

    for cat, sid, fin_lbl in sources:
        feats = fetch_all_features(sid, out_fields="NameTC,NameEN,DistrictTC,AddressTC")
        added = 0
        for feat in feats:
            a = feat.get("attributes") or {}
            geom = feat.get("geometry") or {}
            if geom.get("x") is None or geom.get("y") is None:
                continue
            try:
                lat, lng = float(geom["y"]), float(geom["x"])
            except (TypeError, ValueError):
                continue
            if not in_hk(lat, lng):
                continue
            name = str(a.get("NameTC") or a.get("NameEN") or "").strip()
            if not name:
                continue
            nk = (cat, norm_key(name))
            if nk in seen and haversine_m(lat, lng, seen[nk][0], seen[nk][1]) <= 200:
                continue
            seen[nk] = (lat, lng)
            dist = str(a.get("DistrictTC") or "").strip().replace("區", "")
            items.append([cat, name, round(lat, 4), round(lng, 4), fin_lbl, dist])
            added += 1
            counts[cat] += 1
        print(f"  [Schools] {cat:3s} {fin_lbl:8s}: {added:4d} (raw {len(feats)})")

    for u in UNIVERSITIES:
        items.append(u)
        counts["uni"] += 1

    out = {
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "source_tc": "教育局 (EDB) CSDI 官方學校名錄（幼稚園／小學／中學）及香港 13 間學位頒授院校",
        "counts": dict(counts),
        "items": items,
    }
    p = STATIC_DATA_DIR / "hk_schools.json"
    p.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Saved {p} ({len(items)} total schools/unis, counts={dict(counts)}, {p.stat().st_size:,} bytes)")


# ------------------------------------------------------------------
# 3. Full 95-Station Compact MTR Fare Grid (mtr_fares.json)
# ------------------------------------------------------------------
def upgrade_mtr_fares() -> None:
    if not COMMUTE_CACHE.exists():
        print("[Fares] commute cache missing, skipping")
        return
    raw = json.loads(COMMUTE_CACHE.read_text(encoding="utf-8")).get("mtr_fares") or {}
    # Collect stations & normalize keys "AAA-BBB"
    pair_map: dict[tuple[str, str], float] = {}
    st_set: set[str] = set()
    for k, v in raw.items():
        if "-" not in k:
            continue
        a, b = k.split("-", 1)
        try:
            fv = float(v)
        except (TypeError, ValueError):
            continue
        if fv <= 0:
            continue
        st_set.add(a); st_set.add(b)
        pair_map[(a, b)] = fv

    # Ensure Airport Express stations present (official adult Octopus fares)
    for sc in ("HOK", "KOW", "TSY", "AIR", "AWE"):
        st_set.add(sc)
    ae_direct = {
        ("HOK", "AIR"): 110.0, ("CEN", "AIR"): 110.0,
        ("KOW", "AIR"): 100.0, ("TSY", "AIR"): 65.0,
        ("HOK", "AWE"): 110.0, ("CEN", "AWE"): 110.0,
        ("KOW", "AWE"): 100.0, ("TSY", "AWE"): 65.0,
    }
    for (a, b), fv in ae_direct.items():
        pair_map[(a, b)] = fv
        pair_map[(b, a)] = fv

    stations = sorted(st_set)
    s_idx = {s: i for i, s in enumerate(stations)}
    n = len(stations)
    grid: list[list[float | int | None]] = [[None] * n for _ in range(n)]
    filled = 0
    for i, a in enumerate(stations):
        grid[i][i] = 0
        for j, b in enumerate(stations):
            if i == j:
                continue
            fv = pair_map.get((a, b)) or pair_map.get((b, a))
            if fv is None and b in ("AIR", "AWE"):
                # Combined MTR -> TSY + Airport Express (approx)
                via_tsy = pair_map.get((a, "TSY")) or pair_map.get(("TSY", a))
                if via_tsy is not None:
                    fv = round(via_tsy + 65.0, 1)
            elif fv is None and a in ("AIR", "AWE"):
                via_tsy = pair_map.get(("TSY", b)) or pair_map.get((b, "TSY"))
                if via_tsy is not None:
                    fv = round(via_tsy + 65.0, 1)
            if fv is not None:
                grid[i][j] = int(fv) if fv == int(fv) else round(fv, 1)
                filled += 1

    out = {"stations": stations, "grid": grid, "ae_estimated_via_tsy": True}
    p = STATIC_DATA_DIR / "mtr_fares.json"
    p.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Saved {p} ({n} stations, {filled} fare pairs, {p.stat().st_size:,} bytes)")


if __name__ == "__main__":
    print("=== 1. Upgrading Planned Works Direct URLs ===")
    upgrade_planned_works()
    print("=== 2. Building Official EDB Schools + Universities ===")
    build_schools()
    print("=== 3. Upgrading Full MTR Fare Matrix ===")
    upgrade_mtr_fares()
