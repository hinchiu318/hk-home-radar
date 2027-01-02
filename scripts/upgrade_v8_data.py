#!/usr/bin/env python3
"""Upgrade open-data snapshots for HK Home Radar v8:
  1. static/data/hk_planned_works.json:
     - Fetch Traditional Chinese headings & verified /tc/ URLs for HyD projects.
     - Scrape HyD TC index pages to recover titles/URLs where /tc/ slug returns 404.
     - Set explicit boolean `direct_url` on ALL projects (False for generic index pages).
  2. static/data/hk_estates.json:
     - Fetch official Housing Authority PRH (prh-estates.json) and HOS (hos-courts.json).
     - Append ~75 curated major HK private estates (publicly known intake year, blocks, approx units).
"""
from __future__ import annotations

import concurrent.futures
import html
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DATA_DIR = BASE_DIR / "static" / "data"
HEADERS = {"User-Agent": "Mozilla/5.0 (HK-Home-Radar/8.0)"}

GENERIC_URLS = {
    "https://www.devb.gov.hk/tc/issues_in_focus/index.html",
    "https://www.cedd.gov.hk/tc/our-projects/major-projects/index.html",
    "https://www.hyd.gov.hk/tc/our_projects/railway_projects/index.html",
    "https://www.hyd.gov.hk/tc/our_projects/road_projects/index.html",
    "https://www.hyd.gov.hk/tc/our_projects/walkability_projects/index.html",
    "https://www.hyd.gov.hk/tc/our_projects/environment_protection/index.html",
    "https://www.dsd.gov.hk/TC/Our_Projects/All_Projects/index.html",
}

HYD_INDEX_URLS = [
    "https://www.hyd.gov.hk/tc/our_projects/walkability_projects/index.html",
    "https://www.hyd.gov.hk/tc/our_projects/road_projects/index.html",
    "https://www.hyd.gov.hk/tc/our_projects/environment_protection/index.html",
]

# Known walkability / HyD slugs where /tc/ URL may differ or 404
HYD_KNOWN_TC = {
    "cityone_pwh": "港鐵第一城站至威爾斯親王醫院行人連接系統",
}

CJK_RE = re.compile(r"[\u4e00-\u9fff]")


def has_cjk(s: str) -> bool:
    return bool(CJK_RE.search(str(s or "")))


def clean_tc_heading(raw: str) -> str:
    txt = html.unescape(re.sub(r"<[^>]+>", " ", str(raw or "")))
    txt = re.sub(r"\s+", " ", txt).strip()
    txt = re.sub(r"^路政署\s*[-–—|｜]\s*", "", txt).strip()
    txt = re.sub(r"\s*[-–—|｜]\s*路政署$", "", txt).strip()
    return txt


def scrape_hyd_tc_indexes() -> dict[str, tuple[str, str]]:
    """Map lowercase slug/path fragment -> (tc_title, full_tc_url)."""
    found: dict[str, tuple[str, str]] = {}
    for idx_url in HYD_INDEX_URLS:
        try:
            r = requests.get(idx_url, timeout=12, headers=HEADERS)
            if not r.ok:
                continue
            body = r.content.decode("utf-8", errors="ignore")
            for m in re.finditer(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', body, re.S | re.I):
                href, raw_txt = m.group(1).strip(), m.group(2)
                if "/our_projects/" not in href and not href.endswith(".html"):
                    continue
                if href.startswith("http"):
                    full_u = href
                elif href.startswith("/"):
                    full_u = "https://www.hyd.gov.hk" + href
                else:
                    base_dir = idx_url.rsplit("/", 1)[0]
                    full_u = f"{base_dir}/{href.lstrip('./')}"
                txt = clean_tc_heading(raw_txt)
                if not txt or not has_cjk(txt) or len(txt) < 4 or "找不到網頁" in txt:
                    continue
                if any(bad in txt for bad in ("返回", "更多", "主頁", "工程項目", "索引")):
                    continue
                parts = [p.lower() for p in re.split(r"[/]", full_u) if p and p != "index.html"]
                if parts:
                    slug = parts[-1].replace(".html", "")
                    if slug and slug not in ("road_projects", "walkability_projects", "environment_protection", "our_projects", "tc"):
                        found[slug] = (txt, full_u)
        except Exception as e:
            print(f"[HyD index] WARN {idx_url}: {e}")
    print(f"[HyD index] Scraped {len(found)} slug -> TC title entries")
    return found


def fetch_hyd_tc_page(w: dict[str, Any]) -> tuple[str, str | None, str | None, str]:
    """Return (project_id, new_tc_title, new_tc_url, status)."""
    wid = str(w.get("id", ""))
    u = str(w.get("url") or "").strip()
    if "/en/our_projects/" not in u:
        return wid, None, None, "skip"
    tc_u = u.replace("/en/our_projects/", "/tc/our_projects/")
    try:
        r = requests.get(tc_u, timeout=8, headers=HEADERS, allow_redirects=True)
        if r.status_code != 200:
            return wid, None, None, f"http_{r.status_code}"
        body = r.content.decode("utf-8", errors="ignore")
        if "找不到網頁" in body or "Page Not Found" in body:
            return wid, None, None, "soft_404"
        h1_m = re.search(r"<h1[^>]*>(.*?)</h1>", body, re.S | re.I)
        t_m = re.search(r"<title[^>]*>(.*?)</title>", body, re.S | re.I)
        cand = clean_tc_heading(h1_m.group(1)) if h1_m else ""
        if not cand or not has_cjk(cand):
            cand = clean_tc_heading(t_m.group(1)) if t_m else ""
        if cand and has_cjk(cand) and "找不到網頁" not in cand and len(cand) >= 3:
            return wid, cand, tc_u, "ok"
        return wid, None, None, "no_cjk"
    except requests.exceptions.RequestException as e:
        return wid, None, None, f"net_err:{type(e).__name__}"


def upgrade_planned_works() -> None:
    p = STATIC_DATA_DIR / "hk_planned_works.json"
    data = json.loads(p.read_text(encoding="utf-8"))
    projects: list[dict[str, Any]] = data["projects"]

    idx_map = scrape_hyd_tc_indexes()

    hyd_targets = [
        w for w in projects
        if "HyD" in str(w.get("dept", "")) and "/en/our_projects/" in str(w.get("url", ""))
    ]
    print(f"[HyD] Probing {len(hyd_targets)} /en/ -> /tc/ project pages...")
    results: dict[str, tuple[str | None, str | None, str]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        futs = [pool.submit(fetch_hyd_tc_page, w) for w in hyd_targets]
        for fut in concurrent.futures.as_completed(futs):
            wid, title_tc, url_tc, status = fut.result()
            results[wid] = (title_tc, url_tc, status)

    net_errs = sum(1 for _, _, st in results.values() if st.startswith("net_err:"))
    ok_cnt = 0
    idx_cnt = 0
    slug_fallback_cnt = 0
    not_found_cnt = 0

    for w in projects:
        wid = str(w.get("id", ""))
        u = str(w.get("url") or "").strip()
        orig_name = str(w.get("name_tc") or "").strip()

        if wid in results:
            title_tc, url_tc, status = results[wid]
            if status == "ok" and title_tc and url_tc:
                if not has_cjk(orig_name):
                    w["name_en"] = orig_name
                w["name_tc"] = title_tc
                w["url"] = url_tc
                ok_cnt += 1
            else:
                # Try matching slug in scraped HyD TC indexes
                slugs = [pt.lower().replace(".html", "") for pt in u.split("/") if pt and pt.lower() != "index.html"]
                slug = slugs[-1] if slugs else ""
                if slug in idx_map:
                    ititle, iurl = idx_map[slug]
                    if not has_cjk(orig_name):
                        w["name_en"] = orig_name
                    w["name_tc"] = ititle
                    w["url"] = iurl
                    idx_cnt += 1
                elif slug in HYD_KNOWN_TC:
                    if not has_cjk(orig_name):
                        w["name_en"] = orig_name
                    w["name_tc"] = HYD_KNOWN_TC[slug]
                    slug_fallback_cnt += 1
                else:
                    not_found_cnt += 1

        # Also catch any HyD project with known slug even if URL didn't have /en/
        if not has_cjk(w.get("name_tc", "")):
            u2 = str(w.get("url") or "").lower()
            for slug, tc_t in HYD_KNOWN_TC.items():
                if slug in u2:
                    w["name_en"] = w["name_tc"]
                    w["name_tc"] = tc_t
                    slug_fallback_cnt += 1
                    break

        # Set explicit boolean direct_url on ALL projects
        cur_u = str(w.get("url") or "").strip()
        is_generic = (not cur_u) or (cur_u in GENERIC_URLS) or cur_u.rstrip("/").endswith("/our_projects/index.html")
        w["direct_url"] = not is_generic

    hyd_all = [w for w in projects if "HyD" in str(w.get("dept", ""))]
    hyd_cjk = sum(1 for w in hyd_all if has_cjk(w.get("name_tc", "")))
    direct_true = sum(1 for w in projects if w.get("direct_url") is True)
    direct_false = sum(1 for w in projects if w.get("direct_url") is False)
    still_en = sum(1 for w in projects if not has_cjk(w.get("name_tc", "")))

    print(
        f"[HyD results] probed={len(hyd_targets)}, tc_ok={ok_cnt}, idx_recovered={idx_cnt}, "
        f"slug_map={slug_fallback_cnt}, unmatched={not_found_cnt}, net_errs={net_errs}"
    )
    print(f"[Works summary] total={len(projects)}, hyd_cjk={hyd_cjk}/{len(hyd_all)}, "
          f"direct_url_true={direct_true}, direct_url_false={direct_false}, still_en={still_en}")

    for w in projects:
        nid = str(w.get("id", ""))
        u = str(w.get("url", ""))
        if "cityone_pwh" in u.lower() or "6876th" in u.lower() or "6880th" in u.lower():
            print("  SAMPLE:", nid, w["name_tc"], "| direct=", w["direct_url"], "|", w["url"])

    data["updated"] = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    p.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Saved {p} ({p.stat().st_size:,} bytes)")


# ------------------------------------------------------------------
# 2. Official HA PRH/HOS + Curated Major HK Private Estates
# ------------------------------------------------------------------
def parse_year_range(raw: Any) -> tuple[int | None, int | None]:
    if isinstance(raw, dict):
        s = str(raw.get("zh-Hant") or raw.get("en") or "")
    else:
        s = str(raw or "")
    years = [int(y) for y in re.findall(r"(19[5-9]\d|20[0-3]\d)", s)]
    if not years:
        return None, None
    return min(years), max(years)


def parse_int_field(raw: Any) -> int | None:
    if isinstance(raw, dict):
        s = str(raw.get("zh-Hant") or raw.get("en") or "")
    else:
        s = str(raw or "")
    # Strip trailing "截至..." date notes so digits in dates aren't merged
    s = re.split(r"(?:截至|as\s+at|\ufeff)", s, flags=re.I)[0]
    m = re.search(r"(\d[\d\s,]*)", s)
    if not m:
        return None
    val_s = re.sub(r"[\s,]+", "", m.group(1))
    try:
        v = int(val_s)
        return v if v > 0 else None
    except ValueError:
        return None


def pick_zh(raw: Any) -> str:
    if isinstance(raw, dict):
        return str(raw.get("zh-Hant") or raw.get("en") or "").strip()
    return str(raw or "").strip()


# [name_tc, lat, lng, year_start, year_end, blocks, units, type_tc, district_tc, source_tag]
CURATED_PRIVATE_ESTATES: list[list[Any]] = [
    # Hong Kong Island
    ["太古城", 22.2869, 114.2173, 1976, 1987, 61, 12698, "私人屋苑", "東區", "公開屋苑資料參考"],
    ["康怡花園", 22.2845, 114.2148, 1986, 1987, 32, 6648, "私人屋苑", "東區", "公開屋苑資料參考"],
    ["杏花邨", 22.2772, 114.2405, 1986, 1989, 48, 6504, "私人屋苑", "東區", "公開屋苑資料參考"],
    ["海怡半島", 22.2435, 114.1489, 1991, 1995, 34, 9812, "私人屋苑", "南區", "公開屋苑資料參考"],
    ["置富花園", 22.2577, 114.1394, 1978, 1981, 20, 4252, "私人屋苑", "南區", "公開屋苑資料參考"],
    ["藍灣半島", 22.2660, 114.2504, 2001, 2001, 8, 3098, "私人屋苑", "東區", "公開屋苑資料參考"],
    ["嘉亨灣", 22.2852, 114.2229, 2005, 2005, 5, 2020, "私人屋苑", "東區", "公開屋苑資料參考"],
    ["逸濤灣", 22.2855, 114.2212, 2001, 2001, 4, 864, "私人屋苑", "東區", "公開屋苑資料參考"],
    ["城市花園", 22.2903, 114.1945, 1983, 1986, 14, 2393, "私人屋苑", "東區", "公開屋苑資料參考"],
    ["和富中心", 22.2923, 114.1972, 1982, 1984, 17, 1450, "私人屋苑", "東區", "公開屋苑資料參考"],
    ["健威花園", 22.2914, 114.2028, 1979, 1979, 6, 1104, "私人屋苑", "東區", "公開屋苑資料參考"],
    ["丹拿花園", 22.2912, 114.2044, 1991, 1991, 5, 853, "私人屋苑", "東區", "公開屋苑資料參考"],
    ["寶翠園", 22.2856, 114.1342, 2000, 2001, 6, 2213, "私人屋苑", "中西區", "公開屋苑資料參考"],
    ["泓都", 22.2837, 114.1292, 2005, 2005, 3, 1182, "私人屋苑", "中西區", "公開屋苑資料參考"],
    ["貝沙灣", 22.2564, 114.1322, 2004, 2008, 30, 2773, "私人屋苑", "南區", "公開屋苑資料參考"],
    # Kowloon
    ["美孚新邨", 22.3375, 114.1394, 1968, 1978, 99, 13149, "私人屋苑", "深水埗區", "公開屋苑資料參考"],
    ["黃埔花園", 22.3046, 114.1904, 1985, 1991, 88, 10431, "私人屋苑", "九龍城區", "公開屋苑資料參考"],
    ["麗港城", 22.3055, 114.2286, 1991, 1994, 38, 8072, "私人屋苑", "觀塘區", "公開屋苑資料參考"],
    ["匯景花園", 22.3065, 114.2335, 1991, 1992, 17, 4112, "私人屋苑", "觀塘區", "公開屋苑資料參考"],
    ["淘大花園", 22.3247, 114.2165, 1981, 1987, 19, 4896, "私人屋苑", "觀塘區", "公開屋苑資料參考"],
    ["德福花園", 22.3233, 114.2143, 1980, 1982, 21, 4992, "私人屋苑", "觀塘區", "公開屋苑資料參考"],
    ["維港灣", 22.3183, 114.1566, 2000, 2000, 9, 2314, "私人屋苑", "油尖旺區", "公開屋苑資料參考"],
    ["柏景灣", 22.3182, 114.1611, 2001, 2001, 5, 1592, "私人屋苑", "油尖旺區", "公開屋苑資料參考"],
    ["帝柏海灣", 22.3173, 114.1604, 2001, 2001, 4, 1344, "私人屋苑", "油尖旺區", "公開屋苑資料參考"],
    ["擎天半島", 22.3052, 114.1628, 2003, 2003, 5, 2126, "私人屋苑", "油尖旺區", "公開屋苑資料參考"],
    ["君臨天下", 22.3046, 114.1607, 2003, 2003, 3, 1122, "私人屋苑", "油尖旺區", "公開屋苑資料參考"],
    ["譽·港灣", 22.3338, 114.1972, 2010, 2010, 7, 1159, "私人屋苑", "黃大仙區", "公開屋苑資料參考"],
    ["昇悅居", 22.3347, 114.1496, 2003, 2003, 7, 2434, "私人屋苑", "深水埗區", "公開屋苑資料參考"],
    ["宇晴軒", 22.3340, 114.1486, 2005, 2005, 6, 2256, "私人屋苑", "深水埗區", "公開屋苑資料參考"],
    ["泓景臺", 22.3349, 114.1476, 2003, 2003, 7, 2528, "私人屋苑", "深水埗區", "公開屋苑資料參考"],
    ["碧海藍天", 22.3331, 114.1466, 2003, 2003, 5, 1616, "私人屋苑", "深水埗區", "公開屋苑資料參考"],
    ["翔龍灣", 22.3177, 114.1927, 2006, 2006, 5, 1782, "私人屋苑", "九龍城區", "公開屋苑資料參考"],
    ["天寰", 22.3304, 114.1961, 2018, 2018, 3, 822, "私人屋苑", "九龍城區", "公開屋苑資料參考"],
    ["嘉匯", 22.3282, 114.1970, 2018, 2018, 8, 900, "私人屋苑", "九龍城區", "公開屋苑資料參考"],
    ["龍譽", 22.3278, 114.1981, 2018, 2018, 4, 930, "私人屋苑", "九龍城區", "公開屋苑資料參考"],
    ["黃埔新邨", 22.3071, 114.1879, 1976, 1978, 16, 2672, "私人屋苑", "九龍城區", "公開屋苑資料參考"],
    # NT East / Tseung Kwan O
    ["沙田第一城", 22.3863, 114.2036, 1981, 1987, 52, 10642, "私人屋苑", "沙田區", "公開屋苑資料參考"],
    ["日出康城", 22.2956, 114.2708, 2009, 2025, 50, 21500, "私人屋苑", "西貢區", "公開屋苑資料參考"],
    ["新都城", 22.3228, 114.2584, 1996, 2000, 21, 6768, "私人屋苑", "西貢區", "公開屋苑資料參考"],
    ["將軍澳中心", 22.3065, 114.2572, 2002, 2005, 13, 4542, "私人屋苑", "西貢區", "公開屋苑資料參考"],
    ["維景灣畔", 22.3032, 114.2544, 2001, 2003, 15, 5728, "私人屋苑", "西貢區", "公開屋苑資料參考"],
    ["都會駅", 22.3049, 114.2528, 2006, 2007, 9, 3775, "私人屋苑", "西貢區", "公開屋苑資料參考"],
    ["天晉", 22.3078, 114.2602, 2011, 2016, 22, 3260, "私人屋苑", "西貢區", "公開屋苑資料參考"],
    ["君傲灣", 22.3088, 114.2610, 2006, 2006, 3, 1472, "私人屋苑", "西貢區", "公開屋苑資料參考"],
    ["峻瀅", 22.2983, 114.2738, 2014, 2016, 9, 2649, "私人屋苑", "西貢區", "公開屋苑資料參考"],
    ["大埔中心", 22.4519, 114.1699, 1985, 1987, 22, 4080, "私人屋苑", "大埔區", "公開屋苑資料參考"],
    ["馬鞍山中心", 22.4244, 114.2314, 1994, 1994, 4, 1048, "私人屋苑", "沙田區", "公開屋苑資料參考"],
    ["新港城", 22.4240, 114.2325, 1993, 1996, 20, 4761, "私人屋苑", "沙田區", "公開屋苑資料參考"],
    ["迎海", 22.4272, 114.2449, 2013, 2017, 21, 3535, "私人屋苑", "沙田區", "公開屋苑資料參考"],
    ["銀湖·天峰", 22.4293, 114.2428, 2009, 2009, 7, 2218, "私人屋苑", "沙田區", "公開屋苑資料參考"],
    ["名城", 22.3709, 114.1783, 2010, 2012, 12, 4264, "私人屋苑", "沙田區", "公開屋苑資料參考"],
    ["溱岸8號", 22.3728, 114.1870, 2013, 2013, 4, 981, "私人屋苑", "沙田區", "公開屋苑資料參考"],
    ["河畔花園", 22.3822, 114.1977, 1984, 1984, 6, 1584, "私人屋苑", "沙田區", "公開屋苑資料參考"],
    ["好運中心", 22.3834, 114.1904, 1983, 1983, 8, 1400, "私人屋苑", "沙田區", "公開屋苑資料參考"],
    ["偉華中心", 22.3804, 114.1859, 1986, 1986, 4, 832, "私人屋苑", "沙田區", "公開屋苑資料參考"],
    ["銀禧花園", 22.3983, 114.1976, 1985, 1986, 8, 2260, "私人屋苑", "沙田區", "公開屋苑資料參考"],
    ["御龍山", 22.3948, 114.1991, 2009, 2009, 10, 1375, "私人屋苑", "沙田區", "公開屋苑資料參考"],
    ["牽晴間", 22.4876, 114.1422, 1999, 1999, 12, 2688, "私人屋苑", "北區", "公開屋苑資料參考"],
    ["花都廣場", 22.4859, 114.1407, 1995, 1995, 10, 2710, "私人屋苑", "北區", "公開屋苑資料參考"],
    # NT West / Lantau
    ["嘉湖山莊", 22.4567, 114.0029, 1991, 1999, 58, 15880, "私人屋苑", "元朗區", "公開屋苑資料參考"],
    ["YOHO Town", 22.4446, 114.0352, 2004, 2004, 8, 2200, "私人屋苑", "元朗區", "公開屋苑資料參考"],
    ["YOHO Midtown", 22.4452, 114.0365, 2010, 2010, 8, 1890, "私人屋苑", "元朗區", "公開屋苑資料參考"],
    ["Grand YOHO", 22.4465, 114.0368, 2016, 2018, 8, 2508, "私人屋苑", "元朗區", "公開屋苑資料參考"],
    ["錦繡花園", 22.4730, 114.0480, 1977, 1988, 5024, 5024, "私人屋苑", "元朗區", "公開屋苑資料參考"],
    ["盈翠半島", 22.3586, 114.1079, 1998, 1999, 12, 3472, "私人屋苑", "葵青區", "公開屋苑資料參考"],
    ["映灣園", 22.2932, 113.9498, 2002, 2008, 16, 5336, "私人屋苑", "離島區", "公開屋苑資料參考"],
    ["東堤灣畔", 22.2882, 113.9410, 1999, 1999, 8, 2158, "私人屋苑", "離島區", "公開屋苑資料參考"],
    ["荃灣中心", 22.3779, 114.1086, 1980, 1982, 19, 4516, "私人屋苑", "荃灣區", "公開屋苑資料參考"],
    ["愉景新城", 22.3766, 114.1112, 1997, 1998, 12, 3360, "私人屋苑", "荃灣區", "公開屋苑資料參考"],
    ["綠楊新邨", 22.3728, 114.1190, 1983, 1984, 17, 4056, "私人屋苑", "荃灣區", "公開屋苑資料參考"],
    ["荃威花園", 22.3788, 114.1066, 1978, 1981, 16, 3422, "私人屋苑", "荃灣區", "公開屋苑資料參考"],
    ["麗城花園", 22.3723, 114.1014, 1987, 1991, 19, 6016, "私人屋苑", "荃灣區", "公開屋苑資料參考"],
    ["海之戀", 22.3688, 114.1111, 2018, 2019, 14, 2406, "私人屋苑", "荃灣區", "公開屋苑資料參考"],
    ["柏傲灣", 22.3679, 114.1125, 2018, 2018, 2, 983, "私人屋苑", "荃灣區", "公開屋苑資料參考"],
    ["全·城滙", 22.3698, 114.1119, 2019, 2019, 7, 953, "私人屋苑", "荃灣區", "公開屋苑資料參考"],
    ["碧堤半島", 22.3670, 114.0604, 2003, 2006, 8, 3345, "私人屋苑", "荃灣區", "公開屋苑資料參考"],
    ["屯門市廣場", 22.3928, 113.9769, 1987, 1992, 8, 1968, "私人屋苑", "屯門區", "公開屋苑資料參考"],
    ["瓏門", 22.3958, 113.9735, 2013, 2014, 7, 1986, "私人屋苑", "屯門區", "公開屋苑資料參考"],
    ["大興花園", 22.4004, 113.9718, 1989, 1994, 15, 3647, "私人屋苑", "屯門區", "公開屋苑資料參考"],
]


def build_estates() -> None:
    items: list[list[Any]] = []
    seen: set[str] = set()

    # 1. Official Housing Authority PRH Estates
    prh_cnt = 0
    r_prh = requests.get("https://www.housingauthority.gov.hk/datagovhk/prh-estates.json", timeout=15, headers=HEADERS)
    r_prh.raise_for_status()
    for row in r_prh.json():
        name = pick_zh(row.get("Estate Name"))
        try:
            lat = float(row.get("Estate Map Latitude"))
            lng = float(row.get("Estate Map Longitude"))
        except (TypeError, ValueError):
            continue
        if not name or not (22.14 <= lat <= 22.58 and 113.81 <= lng <= 114.45):
            continue
        ys, ye = parse_year_range(row.get("Year of Intake"))
        if ys is None:
            continue
        blocks = parse_int_field(row.get("No. of Blocks"))
        units = parse_int_field(row.get("No. of Rental Flats"))
        raw_type = pick_zh(row.get("Type of Estate"))
        type_tc = "租置公屋" if ("租者置其屋" in raw_type or "TPS" in str(row.get("Type of Estate", ""))) else "公屋"
        dist_tc = pick_zh(row.get("District Name"))
        if dist_tc and not dist_tc.endswith("區"):
            dist_tc += "區"
        items.append([name, round(lat, 5), round(lng, 5), ys, ye, blocks, units, type_tc, dist_tc, "房委會公開數據"])
        seen.add(re.sub(r"\s+", "", name.lower()))
        prh_cnt += 1
    print(f"[Estates] HA PRH loaded: {prh_cnt}")

    # 2. Official Housing Authority HOS Courts
    hos_cnt = 0
    r_hos = requests.get("https://www.housingauthority.gov.hk/datagovhk/hos-courts.json", timeout=15, headers=HEADERS)
    r_hos.raise_for_status()
    for row in r_hos.json():
        name = pick_zh(row.get("Estate Name"))
        try:
            lat = float(row.get("Estate Map Latitude"))
            lng = float(row.get("Estate Map Longitude"))
        except (TypeError, ValueError):
            continue
        if not name or not (22.14 <= lat <= 22.58 and 113.81 <= lng <= 114.45):
            continue
        ys, ye = parse_year_range(row.get("Year of Completion"))
        if ys is None:
            continue
        blocks = parse_int_field(row.get("No. of Blocks"))
        units = parse_int_field(row.get("No. of Flats"))
        dist_tc = pick_zh(row.get("District Name"))
        if dist_tc and not dist_tc.endswith("區"):
            dist_tc += "區"
        items.append([name, round(lat, 5), round(lng, 5), ys, ye, blocks, units, "居屋", dist_tc, "房委會公開數據"])
        seen.add(re.sub(r"\s+", "", name.lower()))
        hos_cnt += 1
    print(f"[Estates] HA HOS loaded: {hos_cnt}")

    # 3. Curated Major HK Private Estates
    priv_cnt = 0
    for row in CURATED_PRIVATE_ESTATES:
        nk = re.sub(r"\s+", "", row[0].lower())
        if nk in seen:
            continue
        items.append(row)
        seen.add(nk)
        priv_cnt += 1
    print(f"[Estates] Curated private estates added: {priv_cnt}")

    out = {
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "source_tc": "香港房屋委員會公開數據（公屋／居屋）及香港主要私人屋苑公開資料參考",
        "count": len(items),
        "items": items,
    }
    p = STATIC_DATA_DIR / "hk_estates.json"
    p.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Saved {p} ({len(items)} estates, {p.stat().st_size:,} bytes)")


if __name__ == "__main__":
    print("=== 1. Upgrading Planned Works (HyD TC titles + direct_url) ===")
    upgrade_planned_works()
    print("=== 2. Building hk_estates.json (HA PRH/HOS + Major Private Estates) ===")
    build_estates()
