#!/usr/bin/env python3
"""
最宜居的地址 · 香港買樓盲點掃描器 (HK Home Blind-Spot Radar) — v3 Engine (Features A–L)

Uses ONLY Hong Kong public open data:
  - Read-only LandsD LiDAR & Bates 2D pluvial rasters from ../hk-flood-3d/data/
  - Read-only TD Bus/GMB routes & MTR Octopus fares from ../hk-commute-deck/.cache/hk_route_index.json
  - Live TD Public Car Park Info & Vacancy API (data.gov.hk)
  - Live TPB Statutory Planning OZP_PLAN_CSDI + cached official ZONE.json polygons
  - Live CEDD Registered Man-made Slopes (50m concise check, CSDI)
  - Live EDB POA School Net (CSDI) + official 18-district secondary school net
  - Live Hospital Authority A&E waiting time API (aedwtdata2-tc.json) + 12 HK private hospitals
  - Live OpenStreetMap Overpass API (public-map estimates, clearly labeled)

Default port: 8770
"""
from __future__ import annotations

import argparse
import concurrent.futures
import io
import json
import math
import mimetypes
import re
import threading
import time
import zipfile
from datetime import datetime, timedelta, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import numpy as np
import requests
from PIL import Image

from hk_data import (
    HK_PRIVATE_HOSPITALS,
    HK_RASTER_BOUNDS,
    HOSPITALS_META,
    check_airport_flight_path,
    estimate_drive_to_hospital,
    find_nearest_mtr,
    get_secondary_school_net,
    haversine_m,
    hk80_to_wgs84,
    is_in_hk_bounds,
    mtr_route_estimate,
    search_local_places,
    wgs84_to_hk80,
)

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
LOCAL_DATA_DIR = BASE_DIR / "data"
OZP_CACHE_DIR = LOCAL_DATA_DIR / "ozp_cache"
FLOOD_DATA_DIR = BASE_DIR.parent / "hk-flood-3d" / "data"
COMMUTE_CACHE_PATH = BASE_DIR.parent / "hk-commute-deck" / ".cache" / "hk_route_index.json"

HKT = timezone(timedelta(hours=8))

DISCLAIMER_TC = (
    "本報告只用公開數據，僅供教育及初步篩選參考，並非專業工程意見，"
    "亦不構成物業買賣、保險承保或按揭估價建議。"
)
DISCLAIMER_EN = (
    "This report uses public open data only and is provided solely for educational and preliminary "
    "screening reference. It is not professional engineering advice and does not constitute property "
    "transaction, insurance underwriting, or mortgage valuation advice."
)

FLOOD_MAP_BASIS_TC = (
    "水浸圖層基準：地政總署 35m LiDAR DTM 沿岸風暴潮連通門檻（對照 50／200 年一遇參考潮位）"
    "＋ hk-flood-3d Bates (2010) 2D 暴雨模擬（渠務署 SDM 4 區 200／50 年 1 小時雨量、現況 MHHW 尾水，並非個別樓宇認證）。"
)
AE_BASIS_TC = (
    "醫療數據基準：醫管局公開 API（aedwtdata2-tc.json，約每 15 分鐘更新）第 3 及 4–5 類輪候中位數；"
    "車程由醫院官方座標按直線 × 1.32 道路系數估算（過海加 12 分鐘緩衝），只作一般參考，緊急情況請致電 999。"
)
WALK_BASIS_TC = (
    "地政總署 3D 行人網絡路線搜尋 API (CSDI 3D Pedestrian Network / Walkin' HK)："
    "採用建議路線（travelMode=3，優先有蓋商場／天橋／扶手電梯）及無障礙路線（travelMode=2，升降機／斜道），"
    "並扣除機械扶手電梯與升降機垂直高度以計算真實室外爬升；偏遠離島無 3D 網覆蓋時自動回退至 LiDAR 裸地估算。"
)

# Public API endpoints
CSDI_PED_ROUTE_URL = "https://mapapi.hkmapservice.gov.hk/PedRoute/NAServer/route/solve"
MAPGOV_SEARCH_URL = "https://www.map.gov.hk/gs/api/v1.0.0/locationSearch"
ALS_SEARCH_URL = "https://www.als.gov.hk/lookup"
CSDI_POA_URL = (
    "https://portal.csdi.gov.hk/server/rest/services/common/"
    "edb_rcd_1633320960920_77011/FeatureServer/0/query"
)
CSDI_SLOPE_URL = (
    "https://portal.csdi.gov.hk/server/rest/services/common/"
    "cedd_rcd_1636517655915_91216/FeatureServer/0/query"
)
CSDI_BD_OP_URL = (
    "https://portal.csdi.gov.hk/server/rest/services/common/"
    "bd_rcd_1629267205236_397/FeatureServer/0/query"
)
CSDI_HAD_OCOMM_URL = (
    "https://portal.csdi.gov.hk/server/rest/services/common/"
    "had_rcd_1665042670005_49262/FeatureServer/0/query"
)
TPB_APP_AMEND_URL = "https://www.ozp.tpb.gov.hk/arcgis/rest/services/DATA/APP_AMEND_CSDI/MapServer"

# Verified official HKSAR portals
URL_TPB_OZP = "https://www.ozp.tpb.gov.hk/"
URL_CEDD_HKSS = "https://hkss.cedd.gov.hk/hkss/tc/home/index.html"
URL_CEDD_PROJECTS = "https://www.cedd.gov.hk/tc/our-projects/major-projects/index.html"
URL_BD_BRAVO = "https://www.bd.gov.hk/tc/resources/online-tools/BRAVO-online-building-records/index.html"
URL_HAD_BMIS = "https://bmis1.buildingmgt.gov.hk/bd_hadbiex/home.jsf"

WORK_HUBS_18 = [
    ("CEN", "中環"), ("ADM", "金鐘"), ("CAB", "銅鑼灣"), ("QUB", "鰂魚涌／太古坊"),
    ("TST", "尖沙咀"), ("MOK", "旺角"), ("KOB", "九龍灣"), ("KWT", "觀塘"),
    ("TKO", "將軍澳"), ("WCH", "黃竹坑／港島南"), ("SHT", "沙田"), ("UNI", "大學／科學園"),
    ("TSW", "荃灣"), ("KWF", "葵芳"), ("TSY", "青衣"), ("AIR", "機場"),
    ("LOK", "落馬洲"), ("LOW", "羅湖"),
]

# Rough ferry-only outlying island boxes (no MTR walking link)
_ISLAND_BOXES = (
    (22.195, 22.226, 114.015, 114.045, "長洲"),
    (22.185, 22.248, 114.095, 114.148, "南丫島"),
    (22.275, 22.297, 114.028, 114.050, "坪洲"),
    (22.245, 22.280, 113.980, 114.018, "梅窩"),
    (22.284, 22.312, 114.000, 114.030, "愉景灣"),
)


def _check_outlying_island(lat: float, lng: float) -> str | None:
    for s, n, w, e, nm in _ISLAND_BOXES:
        if s <= lat <= n and w <= lng <= e:
            return nm
    return None
TPB_OZP_PLAN_URL = "https://www.ozp.tpb.gov.hk/arcgis/rest/services/DATA/OZP_PLAN_CSDI/MapServer/0/query"
HA_AED_TC_URL = "https://www.ha.org.hk/opendata/aed/aedwtdata2-tc.json"
TD_CARPARK_INFO_URL = "https://api.data.gov.hk/v1/carpark-info-vacancy?data=info&lang=zh_TW"
TD_CARPARK_VAC_URL = "https://api.data.gov.hk/v1/carpark-info-vacancy?data=vacancy&lang=zh_TW"
OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

GOV_MAINT_PREFIXES = (
    "HYD", "CEDD", "ASD", "DSD", "WSD", "HD", "LCSD", "AFCD", "EMSD",
    "LD", "GOV", "FEHD", "GPA", "TD", "EPD", "MD", "CAD", "BD", "ARCH",
    "HKP", "FSD", "HA", "MTR", "KCRC",
)

TIDE_ZONE_ID_TO_KEY = {1: "npqb", 2: "tpk", 3: "tbt", 4: "taio"}
RAIN_ZONE_ID_TO_KEY = {0: "hko", 1: "tms", 2: "wlantau", 3: "ndist"}


class LocalTransitIndex:
    """TD Bus/GMB spatial grid index + official MTR Octopus fares from hk-commute-deck cache."""

    def __init__(self, cache_path: Path) -> None:
        self.cell = 0.005
        self.grid: dict[tuple[int, int], list[tuple[str, str, str, float, float]]] = {}
        self.mtr_fares: dict[str, float] = {}
        self.loaded = False
        self.bus_count = 0
        self.gmb_count = 0
        self._load(cache_path)

    def _key(self, lat: float, lng: float) -> tuple[int, int]:
        return (int(math.floor(lat / self.cell)), int(math.floor(lng / self.cell)))

    def _load(self, cache_path: Path) -> None:
        if not cache_path.exists():
            print(f"[TransitIndex] Cache not found at {cache_path}")
            return
        try:
            with cache_path.open("r", encoding="utf-8") as f:
                data = json.load(f)
            bus_routes = data.get("bus_routes", [])
            gmb_routes = data.get("gmb_routes", [])
            self.mtr_fares = data.get("mtr_fares", {}) or {}
            self.bus_count = len(bus_routes)
            self.gmb_count = len(gmb_routes)
            seen_cell: set[tuple[str, str, int, int]] = set()
            for mode, routes in (("bus", bus_routes), ("gmb", gmb_routes)):
                for rt in routes:
                    rnum = str(rt.get("r") or "").strip()
                    if not rnum:
                        continue
                    for st in rt.get("stops") or []:
                        if len(st) < 4:
                            continue
                        sname = str(st[1] or "").strip()
                        try:
                            slat, slng = float(st[2]), float(st[3])
                        except (TypeError, ValueError):
                            continue
                        if not is_in_hk_bounds(slat, slng):
                            continue
                        ck = self._key(slat, slng)
                        uk = (mode, rnum, ck[0], ck[1])
                        if uk in seen_cell:
                            continue
                        seen_cell.add(uk)
                        self.grid.setdefault(ck, []).append((mode, rnum, sname, slat, slng))
            self.loaded = True
            print(f"[TransitIndex] Loaded {self.bus_count} bus, {self.gmb_count} GMB, {len(self.mtr_fares)} MTR fares.")
        except Exception as exc:
            print(f"[TransitIndex] Failed to load cache: {exc}")

    def get_mtr_fare(self, src_code: str, dest_code: str) -> float | None:
        val = self.mtr_fares.get(f"{src_code}-{dest_code}")
        if val is None:
            val = self.mtr_fares.get(f"{dest_code}-{src_code}")
        return float(val) if isinstance(val, (int, float)) else None

    def find_nearby(self, lat: float, lng: float, radius_m: float = 320.0) -> dict[str, Any]:
        if not self.loaded:
            return {"available": False, "bus_routes": [], "gmb_routes": [], "stops": [], "bus_total": 0, "gmb_total": 0}
        cx, cy = self._key(lat, lng)
        bus_map: dict[str, float] = {}
        gmb_map: dict[str, float] = {}
        stop_map: dict[tuple[str, str], dict[str, Any]] = {}
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for mode, rnum, sname, slat, slng in self.grid.get((cx + dx, cy + dy), []):
                    d = haversine_m(lat, lng, slat, slng)
                    if d > radius_m:
                        continue
                    if mode == "bus":
                        if rnum not in bus_map or d < bus_map[rnum]:
                            bus_map[rnum] = d
                    else:
                        if rnum not in gmb_map or d < gmb_map[rnum]:
                            gmb_map[rnum] = d
                    if sname:
                        sk = (mode, sname)
                        if sk not in stop_map or d < stop_map[sk]["dist_m"]:
                            stop_map[sk] = {
                                "name": sname,
                                "mode": mode,
                                "lat": round(slat, 6),
                                "lng": round(slng, 6),
                                "dist_m": round(d),
                                "walk_min": max(1, round(d * 1.25 / 75.0)),
                            }
        bus_sorted = [k for k, _ in sorted(bus_map.items(), key=lambda kv: (kv[1], kv[0]))]
        gmb_sorted = [k for k, _ in sorted(gmb_map.items(), key=lambda kv: (kv[1], kv[0]))]
        return {
            "available": True,
            "bus_total": len(bus_sorted),
            "gmb_total": len(gmb_sorted),
            "bus_routes": bus_sorted[:14],
            "gmb_routes": gmb_sorted[:10],
            "stops": sorted(stop_map.values(), key=lambda s: s["dist_m"])[:6],
        }


class LocalHydroStore:
    """Read-only loader for LiDAR & Bates 2D pluvial datasets from hk-flood-3d/data."""

    def __init__(self, flood_dir: Path, local_dir: Path) -> None:
        self.flood_dir = flood_dir
        self.local_dir = local_dir
        self.bounds = HK_RASTER_BOUNDS
        self.lidar_rgb: np.ndarray | None = None
        self.pluv: dict[str, np.ndarray] = {}
        self.tide_zone: np.ndarray | None = None
        self.rain_zone: np.ndarray | None = None
        self.climate: dict[str, Any] = {}
        self.hotspots: list[dict[str, Any]] = []
        self.coastal_areas: list[dict[str, Any]] = []
        self.dsd_works: list[dict[str, Any]] = []
        self.future_projects: list[dict[str, Any]] = []
        self.official_facs: list[list[Any]] = []
        self.planned_works: list[dict[str, Any]] = []
        self._load()

    def _load(self) -> None:
        lp = self.flood_dir / "hk_lidar_flood.png"
        if lp.exists():
            self.lidar_rgb = np.array(Image.open(lp).convert("RGB"))
        for rp in ("rp10", "rp50", "rp200"):
            p = self.flood_dir / "pluvial_2d" / f"pluv2d_{rp}.png"
            if p.exists():
                self.pluv[rp] = np.array(Image.open(p).convert("L"))
        tz = self.flood_dir / "tide_gauge_zones.png"
        if tz.exists():
            self.tide_zone = np.array(Image.open(tz).convert("RGB"))[:, :, 0]
        rz = self.flood_dir / "rainfall_zones.png"
        if rz.exists():
            self.rain_zone = np.array(Image.open(rz).convert("L"))

        def rj(p: Path) -> Any:
            if p.exists():
                with p.open("r", encoding="utf-8") as f:
                    return json.load(f)
            return {}

        self.climate = rj(self.flood_dir / "climate_projections.json")
        self.hotspots = rj(self.flood_dir / "urban_flood_hotspots.json").get("urban_hotspots", [])
        for feat in rj(self.flood_dir / "dsd_coastal_areas.geojson").get("features", []):
            pr = feat.get("properties", {})
            if pr.get("LATITUDE") is not None and pr.get("LONGITUDE") is not None:
                self.coastal_areas.append({
                    "name_tc": pr.get("LOCATION_TC", ""),
                    "lat": float(pr["LATITUDE"]),
                    "lng": float(pr["LONGITUDE"]),
                })
        self.dsd_works = rj(self.flood_dir / "dsd_works.json").get("locations", [])
        self.future_projects = rj(self.local_dir / "hk_future_projects.json").get("projects", [])
        sdata = STATIC_DIR / "data"
        self.official_facs = rj(sdata / "hk_official_facilities.json").get("items", [])
        self.planned_works = rj(sdata / "hk_planned_works.json").get("projects", [])
        print(f"[HydroStore] Loaded lidar={self.lidar_rgb.shape if self.lidar_rgb is not None else None}, pluv={list(self.pluv.keys())}, off_facs={len(self.official_facs)}, works={len(self.planned_works)}")

    def query_official_facilities(self, lat: float, lng: float, radius_m: float = 1500.0) -> dict[str, Any]:
        buckets: dict[str, list[dict[str, Any]]] = {
            "lib": [], "sc": [], "park": [], "sp": [], "rg": [], "ofaci": [], "beach": [], "pet": [], "mkt": [],
        }
        rec_types = {"sc", "park", "sp", "rg", "ofaci", "beach", "pet"}
        rec_500 = 0
        rec_1000 = 0
        for row in self.official_facs:
            if len(row) < 6:
                continue
            ftype, name, fla, flo, detail, url = row[0], row[1], float(row[2]), float(row[3]), row[4], row[5]
            d = haversine_m(lat, lng, fla, flo)
            if ftype in rec_types:
                if d <= 500:
                    rec_500 += 1
                if d <= 1000:
                    rec_1000 += 1
            if d > radius_m or ftype not in buckets:
                continue
            buckets[ftype].append({
                "name": name,
                "type": ftype,
                "lat": round(fla, 5),
                "lng": round(flo, 5),
                "dist_m": round(d),
                "walk_min": max(1, round(d * 1.25 / 75.0)),
                "detail_tc": detail,
                "url": url,
                "official": True,
            })
        for k in buckets:
            buckets[k].sort(key=lambda x: x["dist_m"])
        return {
            "libraries": buckets["lib"][:5],
            "sports": buckets["sc"][:5],
            "parks": buckets["park"][:6],
            "pools": buckets["sp"][:4],
            "rec_grounds": buckets["rg"][:6],
            "ofaci": buckets["ofaci"][:4],
            "beaches": buckets["beach"][:3],
            "pet_parks": buckets["pet"][:4],
            "markets": buckets["mkt"][:5],
            "rec_500m": rec_500,
            "rec_1000m": rec_1000,
        }

    def query_planned_works(self, lat: float, lng: float, max_items: int = 8) -> list[dict[str, Any]]:
        hits: list[dict[str, Any]] = []
        for w in self.planned_works:
            try:
                d = haversine_m(lat, lng, float(w["lat"]), float(w["lng"]))
            except (KeyError, TypeError, ValueError):
                continue
            rad = max(800.0, float(w.get("radius_m") or 1200.0))
            if d <= min(1800.0, rad):
                hits.append({
                    "id": w.get("id", ""),
                    "dept": w.get("dept", ""),
                    "code": w.get("code", ""),
                    "name_tc": w.get("name_tc", ""),
                    "category_tc": w.get("category_tc", ""),
                    "status_tc": w.get("status_tc", ""),
                    "dist_m": round(d),
                    "note_tc": w.get("note_tc", ""),
                    "url": w.get("url", ""),
                    "lat": float(w["lat"]),
                    "lng": float(w["lng"]),
                })
        hits.sort(key=lambda x: x["dist_m"])
        return hits[:max_items]

    def _latlng_to_xy(self, lat: float, lng: float, shape: tuple[int, ...]) -> tuple[int, int]:
        w, s, e, n = self.bounds
        h, width = shape[0], shape[1]
        x = int(np.clip((lng - w) / (e - w) * width, 0, width - 1))
        y = int(np.clip((n - lat) / (n - s) * h, 0, h - 1))
        return x, y

    def sample_lidar_point(self, lat: float, lng: float, search_land: bool = True) -> dict[str, Any]:
        if self.lidar_rgb is None:
            return {"elev_mpd": None, "surge_b": None, "min_surge_mpd": None, "is_ocean": False}
        x, y = self._latlng_to_xy(lat, lng, self.lidar_rgb.shape)
        r, g, b = [int(v) for v in self.lidar_rgb[y, x]]
        if b == 0 and search_land:
            h, w, _ = self.lidar_rgb.shape
            best = None
            for dy in range(-2, 3):
                for dx in range(-2, 3):
                    ny, nx = y + dy, x + dx
                    if 0 <= ny < h and 0 <= nx < w:
                        rr, gg, bb = [int(v) for v in self.lidar_rgb[ny, nx]]
                        if bb > 0:
                            d2 = dx * dx + dy * dy
                            if best is None or d2 < best[0]:
                                best = (d2, rr, gg, bb)
            if best is not None:
                _, r, g, b = best
        elev = round(((r * 256 + g) / 50.0) - 20.0, 1)
        is_ocean = b == 0
        return {
            "elev_mpd": None if is_ocean else elev,
            "surge_b": b,
            "min_surge_mpd": round(b / 25.0, 2) if (1 <= b <= 250) else None,
            "is_ocean": is_ocean,
        }

    def sample_pluvial(self, lat: float, lng: float) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for rp, arr in self.pluv.items():
            x, y = self._latlng_to_xy(lat, lng, arr.shape)
            h, w = arr.shape
            pt_val = float(arr[y, x]) / 50.0
            patch = arr[max(0, y - 2):min(h, y + 3), max(0, x - 2):min(w, x + 3)].astype(np.float32) / 50.0
            out[rp] = {
                "point_m": round(pt_val if pt_val >= 0.15 else 0.0, 2),
                "near_70m_max_m": round(float(patch.max()) if float(patch.max()) >= 0.15 else 0.0, 2),
                "near_p75_m": round(float(np.percentile(patch, 75)) if float(np.percentile(patch, 75)) >= 0.15 else 0.0, 2),
                "frac_15": round(float((patch >= 0.15).mean()), 2),
                "frac_30": round(float((patch >= 0.30).mean()), 2),
            }
        return out

    def sample_route_max_pluvial(self, lat1: float, lng1: float, lat2: float, lng2: float, steps: int = 25) -> float:
        arr = self.pluv.get("rp200")
        if arr is None:
            return 0.0
        mx = 0.0
        for i in range(steps):
            t = i / (steps - 1)
            plat = lat1 + (lat2 - lat1) * t
            plng = lng1 + (lng2 - lng1) * t
            x, y = self._latlng_to_xy(plat, plng, arr.shape)
            val = float(arr[y, x]) / 50.0
            if val > mx:
                mx = val
        return round(mx if mx >= 0.15 else 0.0, 2)

    def get_tide_gauge_key(self, lat: float, lng: float) -> str:
        if self.tide_zone is not None:
            x, y = self._latlng_to_xy(lat, lng, self.tide_zone.shape)
            zid = int(self.tide_zone[y, x])
            if zid in TIDE_ZONE_ID_TO_KEY:
                return TIDE_ZONE_ID_TO_KEY[zid]
            h, w = self.tide_zone.shape
            for dy in range(-3, 4):
                for dx in range(-3, 4):
                    ny, nx = y + dy, x + dx
                    if 0 <= ny < h and 0 <= nx < w and int(self.tide_zone[ny, nx]) in TIDE_ZONE_ID_TO_KEY:
                        return TIDE_ZONE_ID_TO_KEY[int(self.tide_zone[ny, nx])]
        if lat > 22.338 and lng > 114.165:
            return "tpk"
        if lat > 22.415 and lng <= 114.165:
            return "tbt"
        if lng < 114.020 and lat <= 22.415:
            return "taio"
        return "npqb"

    def sample_elevation_profile(
        self, lat1: float, lng1: float, lat2: float, lng2: float, steps: int = 25
    ) -> dict[str, Any]:
        straight_m = haversine_m(lat1, lng1, lat2, lng2)
        walk_m = max(30.0, straight_m * 1.25)
        pts, raw_elevs = [], []
        for i in range(steps):
            t = i / (steps - 1)
            s = self.sample_lidar_point(lat1 + (lat2 - lat1) * t, lng1 + (lng2 - lng1) * t, search_land=True)
            if s["elev_mpd"] is not None:
                raw_elevs.append(s["elev_mpd"])
                pts.append({"dist_m": round(walk_m * t), "mpd": round(s["elev_mpd"], 1)})
        if len(raw_elevs) < 2:
            return {
                "origin_mpd": None, "dest_mpd": None, "net_diff_m": None,
                "climb_to_mtr_m": None, "climb_home_m": None, "max_climb_m": None,
                "max_grade_pct": None, "profile": [], "terrain_label_tc": "公開數據未有提供", "terrain_level": "mid",
            }
        smooth = [
            sum(raw_elevs[max(0, i - 1):min(len(raw_elevs), i + 2)])
            / (min(len(raw_elevs), i + 2) - max(0, i - 1))
            for i in range(len(raw_elevs))
        ]
        climb_to = climb_home = max_grade = 0.0
        seg_len = max(12.0, walk_m / max(1, len(smooth) - 1))
        for i in range(1, len(smooth)):
            diff = smooth[i] - smooth[i - 1]
            if diff > 0.6:
                climb_to += diff
            elif diff < -0.6:
                climb_home += abs(diff)
            max_grade = max(max_grade, abs(diff) / seg_len * 100.0)
        origin_mpd = round(raw_elevs[0], 1)
        dest_mpd = round(raw_elevs[-1], 1)
        worst_climb = round(max(climb_to, climb_home), 1)
        if worst_climb <= 8.0:
            label, level = "全平路／極輕微起伏", "good"
        elif worst_climb <= 22.0:
            label, level = "緩斜／間中上落斜", "mid"
        else:
            label, level = "長命斜／明顯爬升", "poor"
        return {
            "origin_mpd": origin_mpd,
            "dest_mpd": dest_mpd,
            "net_diff_m": round(origin_mpd - dest_mpd, 1),
            "climb_to_mtr_m": round(climb_to, 1),
            "climb_home_m": round(climb_home, 1),
            "max_climb_m": worst_climb,
            "max_grade_pct": round(min(35.0, max_grade), 1),
            "profile": [{"dist_m": pts[i]["dist_m"], "mpd": round(smooth[i], 1)} for i in range(len(smooth))],
            "terrain_label_tc": label,
            "terrain_level": level,
        }

    def render_flood_preview_png(
        self, lat: float, lng: float, half_span_m: float = 950.0, rp: str = "rp200"
    ) -> tuple[bytes, list[list[float]]]:
        rp_key = rp if rp in self.pluv else "rp200"
        dlat = half_span_m / 111320.0
        dlng = half_span_m / (111320.0 * math.cos(math.radians(lat)))
        south, north, west, east = lat - dlat, lat + dlat, lng - dlng, lng + dlng
        out_size = 320
        rgba = np.zeros((out_size, out_size, 4), dtype=np.uint8)
        rw, rs, re_, rn = self.bounds
        lats = np.linspace(north, south, out_size)
        lngs = np.linspace(west, east, out_size)

        if self.lidar_rgb is not None:
            lh, lw, _ = self.lidar_rgb.shape
            xs = np.clip(((lngs - rw) / (re_ - rw) * lw).astype(np.int32), 0, lw - 1)
            ys = np.clip(((rn - lats) / (rn - rs) * lh).astype(np.int32), 0, lh - 1)
            b_sub = self.lidar_rgb[np.ix_(ys, xs, [2])][:, :, 0]
            tg_key = self.get_tide_gauge_key(lat, lng)
            pres_200 = float(self.climate.get("present", {}).get("levels", {}).get("200", {}).get(tg_key, 4.2))
            pres_50 = float(self.climate.get("present", {}).get("levels", {}).get("50", {}).get(tg_key, 3.7))
            thr_200, thr_50 = int(min(250, round(pres_200 * 25))), int(min(250, round(pres_50 * 25)))
            rgba[(b_sub > thr_50) & (b_sub <= thr_200)] = [56, 189, 248, 88]
            rgba[(b_sub >= 1) & (b_sub <= thr_50)] = [14, 165, 233, 138]

        if rp_key in self.pluv:
            arr = self.pluv[rp_key]
            ph, pw = arr.shape
            xs = np.clip(((lngs - rw) / (re_ - rw) * pw).astype(np.int32), 0, pw - 1)
            ys = np.clip(((rn - lats) / (rn - rs) * ph).astype(np.int32), 0, ph - 1)
            pv = arr[np.ix_(ys, xs)].astype(np.float32) / 50.0
            rgba[(pv >= 0.15) & (pv < 0.30)] = [251, 191, 36, 128]
            rgba[(pv >= 0.30) & (pv < 0.60)] = [249, 115, 22, 162]
            rgba[(pv >= 0.60) & (pv < 1.20)] = [239, 68, 68, 188]
            rgba[pv >= 1.20] = [217, 70, 239, 206]

        buf = io.BytesIO()
        Image.fromarray(rgba, mode="RGBA").save(buf, format="PNG")
        return buf.getvalue(), [[south, west], [north, east]]


# --- Live API caches ---
_ha_lock = threading.Lock()
_ha_cache: dict[str, Any] = {"data": None, "ts": 0.0}

_cp_lock = threading.Lock()
_cp_cache: dict[str, Any] = {"info": None, "info_ts": 0.0, "vac": {}, "vac_ts": 0.0}

_ozp_lock = threading.Lock()
_ozp_mem_cache: dict[str, list[dict[str, Any]]] = {}

_report_lock = threading.Lock()
_report_cache: dict[str, tuple[float, dict[str, Any]]] = {}

_osm_lock = threading.Lock()
_osm_cache: dict[str, tuple[float, dict[str, Any]]] = {}

_ped_lock = threading.Lock()
_ped_cache: dict[str, tuple[float, dict[str, Any] | None]] = {}

_COVERED_KEYWORDS = (
    "商場", "中心", "天橋", "行人隧道", "隧道", "大堂", "出口", "夾層",
    "走廊", "二樓", "一樓", "三樓", "四樓", "地庫", "平台", "車站",
    "鐵路站", "廣場", "有蓋", "站",
)


def _query_ped_route_raw(
    lat1: float, lng1: float, lat2: float, lng2: float, travel_mode: str = "3", timeout: float = 6.0
) -> dict[str, Any] | None:
    stops = {
        "features": [
            {
                "attributes": {"Name": "Origin"},
                "geometry": {"spatialReference": {"latestWkid": 4326}, "x": lng1, "y": lat1},
            },
            {
                "attributes": {"Name": "MTR"},
                "geometry": {"spatialReference": {"latestWkid": 4326}, "x": lng2, "y": lat2},
            },
        ]
    }
    try:
        r = requests.get(
            CSDI_PED_ROUTE_URL,
            params={
                "stops": json.dumps(stops, ensure_ascii=False),
                "travelMode": travel_mode,
                "directionsLanguage": "zh-HK",
                "outSR": "4326",
                "f": "json",
                "returnZ": "true",
                "returnDirections": "true",
                "directionStyleName": "NA Campus",
            },
            timeout=timeout,
            headers={"User-Agent": "HK-Home-Radar/3.0"},
        )
        if not r.ok:
            return None
        data = r.json()
        if "error" in data:
            return None
        r_feats = (data.get("routes") or {}).get("features") or []
        if not r_feats:
            return None
        return data
    except Exception:
        return None


def _is_step_covered(text: str, is_mech: bool) -> bool:
    if is_mech:
        return True
    cleaned = text.replace("巴士站", "")
    return any(k in cleaned for k in _COVERED_KEYWORDS)


def _parse_ped_route(data: dict[str, Any], travel_mode: str) -> dict[str, Any] | None:
    try:
        rf = data["routes"]["features"][0]
        paths = rf["geometry"]["paths"][0]
        if not paths or len(paths) < 2:
            return None
        total_len = float((rf.get("attributes") or {}).get("Total_Length") or paths[-1][3] or 0.0)
        if total_len <= 0.0:
            return None
        dir_obj = (data.get("directions") or [{}])[0]
        summary = dir_obj.get("summary") or {}
        total_time = float(summary.get("totalTime") or (total_len / 60.0))
        dir_feats = dir_obj.get("features") or []

        steps: list[tuple[float, float, float, str, bool, bool, bool, bool]] = []
        cum = 0.0
        escalator_count = 0
        lift_count = 0
        stairs_count = 0
        covered_len = 0.0
        route_highlights: list[str] = []
        seen_hl: set[str] = set()

        for df in dir_feats:
            a = df.get("attributes") or {}
            seg_len = float(a.get("length") or 0.0)
            text = str(a.get("text") or "").strip()
            is_esc = ("自動扶梯" in text) or ("扶手電梯" in text)
            is_lift = ("搭乘電梯" in text) or ("升降機" in text)
            is_stairs = ("走樓梯" in text) or ("樓梯" in text)
            is_mech = is_esc or is_lift
            is_cov = _is_step_covered(text, is_mech)
            if is_esc:
                escalator_count += 1
            if is_lift:
                lift_count += 1
            if is_stairs:
                stairs_count += 1
            if is_cov and seg_len > 0:
                covered_len += seg_len
            steps.append((cum, cum + seg_len, seg_len, text, is_mech, is_cov, is_esc, is_lift))
            cum += seg_len

            if len(route_highlights) < 4 and "沿" in text:
                m_hl = re.search(r"沿\s*([^\s，。]+?)(?:\s*朝|\s*行走|\s*$)", text)
                if m_hl:
                    hl = re.sub(r"(過路處|車輛出入口)$", "", m_hl.group(1)).strip(" \u3000")
                    if hl and hl not in seen_hl and not any(bad in hl for bad in ("並直行", "右邊", "左邊", "前方", "繼續")):
                        seen_hl.add(hl)
                        route_highlights.append(hl)

        def step_flags_at(m_val: float) -> tuple[bool, bool]:
            for s0, s1, seg_l, _t, is_mech, is_cov, _e, _li in steps:
                if seg_l > 0 and s0 <= m_val <= s1 + 0.05:
                    return is_mech, is_cov
            return False, False

        # Compute real outdoor elevation climb excluding mechanical steps (escalators / lifts)
        mech_vert_m = 0.0
        outdoor_spans: list[list[tuple[float, float]]] = []
        cur_span: list[tuple[float, float]] = []
        outdoor_points: list[tuple[float, float]] = []
        vert_flags: list[tuple[float, float, bool, bool]] = []

        for idx, pt in enumerate(paths):
            lng_p, lat_p = float(pt[0]), float(pt[1])
            z_p = float(pt[2]) if len(pt) > 2 else 0.0
            m_p = float(pt[3]) if len(pt) > 3 else 0.0
            if idx == 0:
                is_m, is_c = step_flags_at(0.01)
            else:
                prev = paths[idx - 1]
                prev_m = float(prev[3]) if len(prev) > 3 else 0.0
                prev_z = float(prev[2]) if len(prev) > 2 else z_p
                mid_m = 0.5 * (prev_m + m_p)
                is_m, is_c = step_flags_at(mid_m)
                if is_m:
                    mech_vert_m += abs(z_p - prev_z)
                    if cur_span:
                        outdoor_spans.append(cur_span)
                        cur_span = []
                else:
                    if not cur_span:
                        cur_span.append((prev_m, prev_z))
                    cur_span.append((m_p, z_p))
            vert_flags.append((m_p, z_p, is_m, is_c))
            if not is_c:
                outdoor_points.append((lat_p, lng_p))
        if cur_span:
            outdoor_spans.append(cur_span)

        outdoor_up_m = 0.0
        outdoor_down_m = 0.0
        max_grade_pct = 0.0
        for sp in outdoor_spans:
            if len(sp) < 2:
                continue
            rs: list[tuple[float, float]] = [sp[0]]
            for m_v, z_v in sp[1:-1]:
                if m_v - rs[-1][0] >= 8.0:
                    rs.append((m_v, z_v))
            if rs[-1] != sp[-1]:
                rs.append(sp[-1])
            for j in range(1, len(rs)):
                ds = rs[j][0] - rs[j - 1][0]
                dz = rs[j][1] - rs[j - 1][1]
                if dz > 0.35:
                    outdoor_up_m += dz
                elif dz < -0.35:
                    outdoor_down_m += abs(dz)
                if ds >= 6.0:
                    max_grade_pct = max(max_grade_pct, abs(dz) / ds * 100.0)

        max_grade_pct = min(35.0, max_grade_pct)
        outdoor_climb_m = round(max(outdoor_up_m, outdoor_down_m), 1)
        covered_pct = min(100, round(covered_len / max(1.0, total_len) * 100))

        # Downsample polyline (<=90 pts)
        n_pts = len(paths)
        step_rc = max(1, math.ceil(n_pts / 88))
        route_coords = [[round(float(paths[i][1]), 6), round(float(paths[i][0]), 6)] for i in range(0, n_pts, step_rc)]
        last_ll = [round(float(paths[-1][1]), 6), round(float(paths[-1][0]), 6)]
        if route_coords[-1] != last_ll:
            route_coords.append(last_ll)

        # Downsample elevation profile (<=36 pts, preserving mech transitions & endpoints)
        keep_idx: set[int] = {0, n_pts - 1}
        for i in range(1, n_pts):
            if vert_flags[i][2] != vert_flags[i - 1][2]:
                keep_idx.add(i - 1)
                keep_idx.add(i)
        step_pf = max(1, math.ceil(n_pts / 30))
        for i in range(0, n_pts, step_pf):
            if len(keep_idx) >= 36:
                break
            keep_idx.add(i)
        profile = [
            {
                "dist_m": round(vert_flags[i][0]),
                "mpd": round(vert_flags[i][1], 1),
                "mech": vert_flags[i][2],
                "covered": vert_flags[i][3],
            }
            for i in sorted(keep_idx)
        ]

        if outdoor_climb_m <= 8.0 and stairs_count == 0:
            terrain_level = "good"
            terrain_label_tc = "平路／機械代勞易行" if mech_vert_m >= 5.0 else "全平路／極輕微起伏"
        elif outdoor_climb_m <= 20.0 and stairs_count <= 2:
            terrain_level = "mid"
            terrain_label_tc = "緩斜／少許梯級"
        else:
            terrain_level = "poor"
            terrain_label_tc = "長命斜／多段樓梯"

        return {
            "source": "csdi_3dpn",
            "travel_mode": travel_mode,
            "walk_m": round(total_len),
            "walk_min": max(1, round(total_time)),
            "origin_mpd": round(float(paths[0][2]), 1),
            "dest_mpd": round(float(paths[-1][2]), 1),
            "net_diff_m": round(float(paths[0][2]) - float(paths[-1][2]), 1),
            "climb_to_mtr_m": round(outdoor_up_m, 1),
            "climb_home_m": round(outdoor_down_m, 1),
            "max_climb_m": outdoor_climb_m,
            "mech_vert_m": round(mech_vert_m, 1),
            "max_grade_pct": round(max_grade_pct, 1),
            "stairs_count": stairs_count,
            "escalator_count": escalator_count,
            "lift_count": lift_count,
            "covered_pct": covered_pct,
            "route_highlights": route_highlights,
            "profile": profile,
            "route_coords": route_coords,
            "outdoor_points": outdoor_points,
            "terrain_label_tc": terrain_label_tc,
            "terrain_level": terrain_level,
        }
    except Exception:
        return None


def fetch_ped_route(lat1: float, lng1: float, lat2: float, lng2: float) -> dict[str, Any] | None:
    key = f"{lat1:.4f},{lng1:.4f}->{lat2:.4f},{lng2:.4f}"
    now = time.monotonic()
    with _ped_lock:
        hit = _ped_cache.get(key)
        if hit and (now - hit[0]) < 1800.0:
            return hit[1]

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        f_rec = pool.submit(_query_ped_route_raw, lat1, lng1, lat2, lng2, "3", 6.0)
        f_bf = pool.submit(_query_ped_route_raw, lat1, lng1, lat2, lng2, "2", 6.0)
        rec_raw = f_rec.result()
        bf_raw = f_bf.result()

    primary_mode = "3"
    if rec_raw is None:
        rec_raw = _query_ped_route_raw(lat1, lng1, lat2, lng2, "1", 6.0)
        primary_mode = "1"

    parsed = _parse_ped_route(rec_raw, primary_mode) if rec_raw else None
    if parsed is not None:
        bf_info: dict[str, Any] = {"available": False, "walk_m": None, "walk_min": None, "detour_m": None}
        if bf_raw is not None:
            try:
                bf_rf = bf_raw["routes"]["features"][0]
                bf_len = float((bf_rf.get("attributes") or {}).get("Total_Length") or 0.0)
                bf_summ = (bf_raw.get("directions") or [{}])[0].get("summary") or {}
                bf_time = float(bf_summ.get("totalTime") or (bf_len / 60.0))
                if bf_len > 0:
                    bf_info = {
                        "available": True,
                        "walk_m": round(bf_len),
                        "walk_min": max(1, round(bf_time)),
                        "detour_m": max(0, round(bf_len - parsed["walk_m"])),
                    }
            except Exception:
                pass
        parsed["barrier_free"] = bf_info

    with _ped_lock:
        if len(_ped_cache) > 128:
            _ped_cache.clear()
        _ped_cache[key] = (now, parsed)
    return parsed


def _point_in_ring(e: float, n: float, ring: list[list[float]]) -> bool:
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if ((yi > n) != (yj > n)) and (e < (xj - xi) * (n - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def _min_dist_to_ring(e: float, n: float, ring: list[list[float]]) -> float:
    best = 1e12
    for i in range(len(ring) - 1):
        ax, ay = ring[i][0], ring[i][1]
        bx, by = ring[i + 1][0], ring[i + 1][1]
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        if l2 < 1e-9:
            d = math.hypot(e - ax, n - ay)
        else:
            t = max(0.0, min(1.0, ((e - ax) * dx + (n - ay) * dy) / l2))
            d = math.hypot(e - (ax + t * dx), n - (ay + t * dy))
        if d < best:
            best = d
    return best


def _zone_category(zone_label: str) -> str:
    z = zone_label.upper().strip()
    if z.startswith(("GB", "CP", "CA", "CPA", "SSSI", "O(", "O ")) or z == "O":
        return "green"
    if z.startswith("CDA"):
        return "cda"
    if z.startswith(("G/IC", "GIC")):
        return "gic"
    if z.startswith(("C/R", "C(", "C ", "OU")) or z == "C":
        return "commercial_ou"
    if z.startswith(("R(", "R ", "V")):
        return "residential"
    if z.startswith("I"):
        return "industrial"
    return "other"


_OZP_TRANSLATIONS: list[tuple[str, str, str]] = [
    ("CDA", "綜合發展區", "大型地盤重建／遮景風險較高"),
    ("G/IC", "政府／機構／社區", "學校／醫院／社福設施等，留意日後重建高度"),
    ("GIC", "政府／機構／社區", "學校／醫院／社福設施等，留意日後重建高度"),
    ("C/R", "商業／住宅", "商住混合，留意商業流量及將來重建"),
    ("OU", "其他指定用途", "商貿／鐵路／基建等，必查大綱圖註釋"),
    ("R(A)", "住宅(甲類)", "高密度市區住宅"),
    ("R(B)", "住宅(乙類)", "中密度住宅"),
    ("R(C)", "住宅(丙類)", "低密度住宅"),
    ("R(D)", "住宅(丁類)", "低密度／留意重建"),
    ("R(E)", "住宅(戊類)", "舊工業區轉型住宅，留意重建地盤"),
    ("MRDJ", "主要道路及路口", "留意車流噪音及交通干擾"),
    ("RAIL", "鐵路", "留意鐵路噪音及高架設施"),
    ("SSSI", "具特殊科學價值地點", "法定自然保育區，發展受嚴格限制"),
    ("CPA", "海岸保護區", "法定自然保育區，發展受嚴格限制"),
    ("CA", "自然保育區", "法定自然保育區，發展受嚴格限制"),
    ("CP", "郊野公園", "法定受保護綠化區"),
    ("GB", "綠化地帶", "山坡／林木緩衝，遮景風險較低，惟仍可申請改劃"),
    ("O", "休憩用地", "公園／海濱，遮景風險較低"),
    ("V", "鄉村式發展", "丁屋／村屋範圍"),
    ("C", "商業地帶", "寫字樓／商場，留意人流及高樓遮景"),
    ("I", "工業地帶", "留意貨車流量、空氣或日後活化地盤"),
]


def translate_ozp_code(code: str, desc_tc: str = "") -> dict[str, str]:
    raw = str(code or "").strip()
    u = raw.upper()
    base = re.sub(r"\(\d+\)$", "", u).strip()
    # Handle exact match first, then prefix
    for prefix, title_tc, note_tc in _OZP_TRANSLATIONS:
        if base == prefix or u == prefix:
            return {"code": raw, "title_tc": title_tc, "note_tc": note_tc, "display_tc": f"{title_tc}（{raw}）"}
    for prefix, title_tc, note_tc in _OZP_TRANSLATIONS:
        if len(prefix) >= 2 and base.startswith(prefix):
            return {"code": raw, "title_tc": title_tc, "note_tc": note_tc, "display_tc": f"{title_tc}（{raw}）"}
    if base.startswith("R("):
        return {"code": raw, "title_tc": "住宅地帶", "note_tc": desc_tc or "法定住宅用途", "display_tc": f"住宅地帶（{raw}）"}
    if desc_tc:
        return {"code": raw, "title_tc": desc_tc, "note_tc": "法定規劃用途，詳見大綱圖註釋", "display_tc": f"{desc_tc}（{raw}）"}
    return {"code": raw, "title_tc": "法定規劃用途", "note_tc": "詳見城規會大綱圖註釋", "display_tc": f"法定規劃用途（{raw}）"}


def _load_ozp_zones(plan_no: str, geojson_link: str) -> list[dict[str, Any]]:
    safe_name = re.sub(r"[^A-Za-z0-9_-]", "_", plan_no)
    with _ozp_lock:
        if safe_name in _ozp_mem_cache:
            return _ozp_mem_cache[safe_name]
    cache_file = OZP_CACHE_DIR / f"{safe_name}.json"
    if cache_file.exists():
        try:
            with cache_file.open("r", encoding="utf-8") as f:
                zones = json.load(f)
            with _ozp_lock:
                _ozp_mem_cache[safe_name] = zones
            return zones
        except Exception:
            pass

    if not geojson_link:
        return []
    try:
        r = requests.get(geojson_link, timeout=15, headers={"User-Agent": "HK-Home-Radar/3.0"})
        if r.status_code != 200 or r.content[:2] != b"PK":
            return []
        zf = zipfile.ZipFile(io.BytesIO(r.content))
        zone_fn = next((n for n in zf.namelist() if n.lower().endswith("/zone.json") or n.lower() == "zone.json"), None)
        if not zone_fn:
            return []
        gj = json.loads(zf.read(zone_fn).decode("utf-8"))
        compact: list[dict[str, Any]] = []
        for feat in gj.get("features", []):
            attr = feat.get("attributes") or feat.get("properties") or {}
            geom = feat.get("geometry") or {}
            rings = geom.get("rings") or []
            if not rings:
                continue
            outer = rings[0]
            if len(outer) < 3:
                continue
            # Lightly downsample huge polygons for fast check + disk size
            step = max(1, len(outer) // 80)
            simp = outer[::step]
            if simp[-1] != outer[-1]:
                simp.append(outer[-1])
            es = [pt[0] for pt in simp]
            ns = [pt[1] for pt in simp]
            compact.append({
                "zone": str(attr.get("ZONE_LABEL") or "").strip(),
                "desc_tc": str(attr.get("DESC_CHT") or "").strip(),
                "area_m2": round(float(attr.get("Shape_Area") or 0.0)),
                "bbox": [round(min(es), 1), round(min(ns), 1), round(max(es), 1), round(max(ns), 1)],
                "ring": [[round(pt[0], 1), round(pt[1], 1)] for pt in simp],
            })
        OZP_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        with cache_file.open("w", encoding="utf-8") as f:
            json.dump(compact, f, ensure_ascii=False, separators=(",", ":"))
        with _ozp_lock:
            _ozp_mem_cache[safe_name] = compact
        return compact
    except Exception:
        return []


def fetch_ozp_nearby(lat: float, lng: float, radius_m: float = 200.0) -> dict[str, Any]:
    try:
        r = requests.get(
            TPB_OZP_PLAN_URL,
            params={
                "geometry": f"{lng},{lat}",
                "geometryType": "esriGeometryPoint",
                "inSR": "4326",
                "spatialRel": "esriSpatialRelIntersects",
                "outFields": "PLAN_NO,NAME_CHT,NAME_ENG,GEOJSON_LINK",
                "returnGeometry": "false",
                "f": "json",
            },
            timeout=6,
            headers={"User-Agent": "HK-Home-Radar/3.0"},
        )
        r.raise_for_status()
        feats = r.json().get("features") or []
        if not feats:
            return {"available": False}
        attr = feats[0].get("attributes") or {}
        plan_no = str(attr.get("PLAN_NO") or "").strip()
        plan_name = str(attr.get("NAME_CHT") or attr.get("NAME_ENG") or "").strip()
        glink = str(attr.get("GEOJSON_LINK") or "").strip()
        zones = _load_ozp_zones(plan_no, glink)
        if not zones:
            return {"available": True, "plan_no": plan_no, "plan_name_tc": plan_name, "site_zone": None, "near_zones": [], "polygons": []}

        e, n = wgs84_to_hk80(lat, lng)
        site_zone: dict[str, Any] | None = None
        nearby_raw: list[tuple[float, dict[str, Any]]] = []
        area_total = 0.0
        area_green = 0.0
        for z in zones:
            min_e, min_n, max_e, max_n = z["bbox"]
            if e < min_e - radius_m or e > max_e + radius_m or n < min_n - radius_m or n > max_n + radius_m:
                continue
            ring = z["ring"]
            inside = _point_in_ring(e, n, ring)
            if inside:
                site_zone = {"zone": z["zone"], "desc_tc": z["desc_tc"], "cat": _zone_category(z["zone"])}
                dist = 0.0
            else:
                dist = _min_dist_to_ring(e, n, ring)
                if dist > radius_m:
                    continue
            z_area = max(0.0, float(z.get("area_m2") or 0.0))
            area_total += z_area
            if _zone_category(z["zone"]) == "green":
                area_green += z_area
            nearby_raw.append((dist, z))

        nearby_raw.sort(key=lambda x: x[0])
        seen_labels: set[str] = set()
        near_summary = []
        green_zones, dev_risk_zones = [], []
        polygons_wgs84 = []

        for dist, z in nearby_raw:
            lbl = z["zone"]
            cat = _zone_category(lbl)
            if lbl and lbl not in seen_labels:
                seen_labels.add(lbl)
                item = {"zone": lbl, "desc_tc": z["desc_tc"], "cat": cat, "dist_m": round(dist), "label_tc": translate_ozp_code(lbl, z["desc_tc"])["display_tc"]}
                near_summary.append(item)
                if dist > 0:
                    if cat == "green":
                        green_zones.append(lbl)
                    elif cat in ("cda", "gic", "commercial_ou"):
                        dev_risk_zones.append(lbl)
            if len(polygons_wgs84) < 14 and lbl:
                ring = z["ring"]
                step = max(1, len(ring) // 36)
                pts_ll = []
                for pt in ring[::step]:
                    plat, plng = hk80_to_wgs84(pt[0], pt[1])
                    pts_ll.append([round(plat, 5), round(plng, 5)])
                tr_z = translate_ozp_code(lbl, z["desc_tc"])
                polygons_wgs84.append({
                    "zone": lbl,
                    "desc_tc": tr_z["title_tc"],
                    "note_tc": tr_z["note_tc"],
                    "display_tc": tr_z["display_tc"],
                    "cat": cat,
                    "dist_m": round(dist),
                    "coords": pts_ll,
                })

        return {
            "available": True,
            "plan_no": plan_no,
            "plan_name_tc": plan_name,
            "site_zone": site_zone,
            "green_ratio_pct": min(100, round(area_green / area_total * 100)) if area_total > 0 else 0,
            "near_zones": near_summary[:10],
            "green_zones": green_zones[:5],
            "dev_risk_zones": dev_risk_zones[:5],
            "green_labels_tc": [translate_ozp_code(x)["display_tc"] for x in green_zones[:5]],
            "dev_risk_labels_tc": [translate_ozp_code(x)["display_tc"] for x in dev_risk_zones[:5]],
            "polygons": polygons_wgs84,
        }
    except Exception:
        return {"available": False}


def _slope_dist_m(lat: float, lng: float, geom: dict[str, Any] | None) -> int | None:
    if not geom:
        return None
    if geom.get("x") is not None and geom.get("y") is not None:
        return round(haversine_m(lat, lng, float(geom["y"]), float(geom["x"])))
    rings = geom.get("rings") or geom.get("paths") or []
    best = None
    for ring in rings:
        for pt in ring[::max(1, len(ring) // 20)]:
            if len(pt) >= 2:
                d = haversine_m(lat, lng, float(pt[1]), float(pt[0]))
                if best is None or d < best:
                    best = d
    return round(best) if best is not None else None


def fetch_cedd_slopes_50m(lat: float, lng: float) -> dict[str, Any]:
    """50m registered man-made slope check with SLOPE_NO, distance, and maintenance responsibility."""
    try:
        r = requests.get(
            CSDI_SLOPE_URL,
            params={
                "geometry": f"{lng},{lat}",
                "geometryType": "esriGeometryPoint",
                "inSR": "4326",
                "spatialRel": "esriSpatialRelIntersects",
                "distance": "50",
                "units": "esriSRUnit_Meter",
                "outFields": "SLOPE_NO,MAINT_PART",
                "returnGeometry": "true",
                "outSR": "4326",
                "f": "json",
            },
            timeout=6,
            headers={"User-Agent": "HK-Home-Radar/5.0"},
        )
        r.raise_for_status()
        feats = r.json().get("features") or []
        private_cnt = 0
        items: list[dict[str, Any]] = []
        for feat in feats:
            a = feat.get("attributes") or {}
            sno = str(a.get("SLOPE_NO") or "").strip()
            mp = str(a.get("MAINT_PART") or "").strip().upper()
            is_priv = False
            if mp:
                toks = [t.strip() for t in re.split(r"[,;/& ]+", mp) if t.strip()]
                if any(not t.startswith(GOV_MAINT_PREFIXES) and bool(re.search(r"[A-Z]", t)) for t in toks):
                    is_priv = True
                    private_cnt += 1
            items.append({
                "slope_no": sno or "未標記編號",
                "maint_part": mp or "未有標記",
                "is_private": is_priv,
                "dist_m": _slope_dist_m(lat, lng, feat.get("geometry")),
            })
        items.sort(key=lambda x: (0 if x["is_private"] else 1, x["dist_m"] if x["dist_m"] is not None else 999))
        return {"available": True, "count_50m": len(feats), "private_count": private_cnt, "items": items[:5]}
    except Exception:
        return {"available": False, "count_50m": None, "private_count": 0, "items": []}


def fetch_tpb_planning_apps(lat: float, lng: float, radius_m: float = 250.0) -> dict[str, Any]:
    """Live Town Planning Board active S12A rezoning & S16 planning applications within radius."""
    out: list[dict[str, Any]] = []
    for lid, type_lbl, use_fld, dec_fld, date_fld in (
        (1, "S12A 改劃申請", "PROP_AMEND", "S12A_DECI", "S12A_D_DATE"),
        (3, "S16 規劃許可", "APLY_USE", "S16_DECI", "S16_D_DATE"),
    ):
        try:
            r = requests.get(
                f"{TPB_APP_AMEND_URL}/{lid}/query",
                params={
                    "geometry": f"{lng},{lat}",
                    "geometryType": "esriGeometryPoint",
                    "inSR": "4326",
                    "spatialRel": "esriSpatialRelIntersects",
                    "distance": str(int(radius_m)),
                    "units": "esriSRUnit_Meter",
                    "outFields": f"CASE_NO,OZP_PLN_NO,{use_fld},{dec_fld},{date_fld},LOCAT_ADDR",
                    "returnGeometry": "true",
                    "outSR": "4326",
                    "resultRecordCount": 8,
                    "f": "json",
                },
                timeout=5,
                headers={"User-Agent": "HK-Home-Radar/5.0"},
            )
            if not r.ok:
                continue
            for feat in (r.json().get("features") or []):
                a = feat.get("attributes") or {}
                cno = str(a.get("CASE_NO") or "").strip()
                if not cno:
                    continue
                use_raw = str(a.get(use_fld) or "").strip()
                # Prefer Chinese portion when bilingual
                m_zh = re.search(r"([\u4e00-\u9fff].*)$", use_raw)
                use_tc = (m_zh.group(1) if m_zh else use_raw)[:90]
                geom = feat.get("geometry") or {}
                pla, plo = None, None
                rings = geom.get("rings") or []
                if rings and rings[0]:
                    pt0 = rings[0][0]
                    pla, plo = round(float(pt0[1]), 5), round(float(pt0[0]), 5)
                d_m = round(haversine_m(lat, lng, pla, plo)) if (pla is not None and plo is not None) else None
                out.append({
                    "case_no": cno,
                    "type_tc": type_lbl,
                    "ozp_plan_no": str(a.get("OZP_PLN_NO") or "").strip(),
                    "use_tc": use_tc or "詳見城規會網頁",
                    "decision": str(a.get(dec_fld) or "審理中／未有決定").strip(),
                    "decision_date": str(a.get(date_fld) or "").strip(),
                    "dist_m": d_m,
                    "lat": pla,
                    "lng": plo,
                    "url": URL_TPB_OZP,
                })
        except Exception:
            continue
    out.sort(key=lambda x: (x["decision_date"] or "0000"), reverse=True)
    return {"available": True, "count": len(out), "items": out[:5]}


def fetch_bd_recent_op(lat: float, lng: float, radius_m: float = 150.0) -> dict[str, Any]:
    """Recent Occupation Permits issued by Buildings Department within 150m (CSDI BDMD56)."""
    try:
        r = requests.get(
            CSDI_BD_OP_URL,
            params={
                "geometry": f"{lng},{lat}",
                "geometryType": "esriGeometryPoint",
                "inSR": "4326",
                "spatialRel": "esriSpatialRelIntersects",
                "distance": str(int(radius_m)),
                "units": "esriSRUnit_Meter",
                "outFields": "AddressTC,AddressEN,YearTC,MonthTC,OccupationPermitNoTC,NoOfDomesticUnitsTC,TypeOfPermitTC",
                "returnGeometry": "true",
                "outSR": "4326",
                "resultRecordCount": 5,
                "f": "json",
            },
            timeout=5,
            headers={"User-Agent": "HK-Home-Radar/5.0"},
        )
        if not r.ok:
            return {"available": False, "items": []}
        items = []
        for feat in (r.json().get("features") or []):
            a = feat.get("attributes") or {}
            geom = feat.get("geometry") or {}
            d_m = round(haversine_m(lat, lng, float(geom["y"]), float(geom["x"]))) if (geom.get("x") and geom.get("y")) else None
            items.append({
                "address": str(a.get("AddressTC") or a.get("AddressEN") or "").strip(),
                "year": str(a.get("YearTC") or "").strip(),
                "month": str(a.get("MonthTC") or "").strip(),
                "op_no": str(a.get("OccupationPermitNoTC") or "").strip(),
                "units": str(a.get("NoOfDomesticUnitsTC") or "0").strip(),
                "permit_type": str(a.get("TypeOfPermitTC") or "").strip(),
                "dist_m": d_m,
            })
        items.sort(key=lambda x: (x["year"], x["month"]), reverse=True)
        return {"available": True, "items": items[:3]}
    except Exception:
        return {"available": False, "items": []}


def fetch_had_ocomm(lat: float, lng: float, radius_m: float = 100.0) -> dict[str, Any]:
    """HAD Database of private buildings / Owners' Committee records within 100m."""
    try:
        r = requests.get(
            CSDI_HAD_OCOMM_URL,
            params={
                "geometry": f"{lng},{lat}",
                "geometryType": "esriGeometryPoint",
                "inSR": "4326",
                "spatialRel": "esriSpatialRelIntersects",
                "distance": str(int(radius_m)),
                "units": "esriSRUnit_Meter",
                "outFields": "ADDR_OF_BUILDING_IN_CHN,NAME_OF_OCOMM_IN_CHN",
                "returnGeometry": "true",
                "outSR": "4326",
                "resultRecordCount": 5,
                "f": "json",
            },
            timeout=5,
            headers={"User-Agent": "HK-Home-Radar/5.0"},
        )
        if not r.ok:
            return {"available": False, "items": []}
        items = []
        for feat in (r.json().get("features") or []):
            a = feat.get("attributes") or {}
            geom = feat.get("geometry") or {}
            d_m = round(haversine_m(lat, lng, float(geom["y"]), float(geom["x"]))) if (geom.get("x") and geom.get("y")) else None
            items.append({
                "addr_tc": str(a.get("ADDR_OF_BUILDING_IN_CHN") or "").strip(),
                "ocomm_tc": str(a.get("NAME_OF_OCOMM_IN_CHN") or "").strip(),
                "dist_m": d_m,
            })
        items.sort(key=lambda x: x["dist_m"] if x["dist_m"] is not None else 999)
        return {"available": True, "items": items[:2]}
    except Exception:
        return {"available": False, "items": []}


def parse_duration_minutes(text: str | None) -> int | None:
    if not text:
        return None
    cleaned = str(text).strip()
    if any(tok in cleaned for tok in ("不適用", "N/A", "搶救", "resuscitation")):
        return None
    m = re.search(r"(\d+(?:\.\d+)?)", cleaned)
    if not m:
        return None
    val = float(m.group(1))
    mins = val * 60.0 if ("小時" in cleaned or "hour" in cleaned.lower()) else val
    if "超過" in cleaned or "over" in cleaned.lower():
        mins += 15.0
    elif "少於" in cleaned or "less" in cleaned.lower():
        mins = max(1.0, mins - 1.0)
    return int(round(mins))


def fetch_ha_aed() -> dict[str, Any]:
    now = time.monotonic()
    with _ha_lock:
        if _ha_cache["data"] is not None and (now - _ha_cache["ts"]) < 60.0:
            return _ha_cache["data"]
    try:
        r = requests.get(HA_AED_TC_URL, timeout=7, headers={"User-Agent": "HK-Home-Radar/3.0", "Accept": "application/json"})
        r.raise_for_status()
        payload = r.json()
        by_name = {}
        for row in payload.get("waitTime", []):
            name = str(row.get("hospName", "")).strip()
            if name:
                by_name[name] = {
                    "t3p50": row.get("t3p50", ""),
                    "t45p50": row.get("t45p50", ""),
                    "t45p95": row.get("t45p95", ""),
                    "t45p50_min": parse_duration_minutes(row.get("t45p50")),
                }
        data = {"available": True, "update_time": payload.get("updateTime", ""), "by_name": by_name}
        with _ha_lock:
            _ha_cache["data"] = data
            _ha_cache["ts"] = now
        return data
    except Exception:
        with _ha_lock:
            if _ha_cache["data"] is not None:
                return _ha_cache["data"]
        return {"available": False, "update_time": "", "by_name": {}}


def _extract_pc_vacancy(vac_row: dict[str, Any] | None) -> int | None:
    if not vac_row:
        return None
    pc = vac_row.get("privateCar")
    if isinstance(pc, list) and pc:
        v = (pc[0] or {}).get("vacancy")
        if isinstance(v, (int, float)) and v >= 0:
            return int(v)
    return None


def fetch_td_carparks_nearby(lat: float, lng: float, radius_m: float = 800.0) -> dict[str, Any]:
    now = time.monotonic()
    with _cp_lock:
        need_info = _cp_cache["info"] is None or (now - _cp_cache["info_ts"]) >= 1800.0
        need_vac = (now - _cp_cache["vac_ts"]) >= 60.0
    if need_info:
        try:
            r = requests.get(TD_CARPARK_INFO_URL, timeout=9, headers={"User-Agent": "HK-Home-Radar/3.0"})
            r.raise_for_status()
            parsed = []
            for it in r.json().get("results") or []:
                try:
                    plat, plng = float(it.get("latitude")), float(it.get("longitude"))
                except (TypeError, ValueError):
                    continue
                if not is_in_hk_bounds(plat, plng):
                    continue
                parsed.append({
                    "id": str(it.get("park_Id") or ""),
                    "name": str(it.get("name") or "").strip(),
                    "lat": plat, "lng": plng,
                    "has_ev": "evCharger" in (it.get("facilities") or []),
                })
            with _cp_lock:
                _cp_cache["info"] = parsed
                _cp_cache["info_ts"] = now
        except Exception:
            pass
    if need_vac:
        try:
            rv = requests.get(TD_CARPARK_VAC_URL, timeout=8, headers={"User-Agent": "HK-Home-Radar/3.0"})
            rv.raise_for_status()
            vmap = {str(v.get("park_Id") or ""): _extract_pc_vacancy(v) for v in (rv.json().get("results") or [])}
            with _cp_lock:
                _cp_cache["vac"] = vmap
                _cp_cache["vac_ts"] = now
        except Exception:
            pass
    with _cp_lock:
        info, vac = _cp_cache["info"], _cp_cache["vac"]
    if info is None:
        return {"available": False, "items": [], "count_800m": 0, "ev_count_800m": 0}
    hits, ev_count = [], 0
    for cp in info:
        if not cp["name"]:
            continue
        d = haversine_m(lat, lng, cp["lat"], cp["lng"])
        if d <= radius_m:
            if cp["has_ev"]:
                ev_count += 1
            hits.append({
                "name": cp["name"], "lat": round(cp["lat"], 6), "lng": round(cp["lng"], 6),
                "dist_m": round(d), "walk_min": max(1, round(d * 1.25 / 75.0)),
                "has_ev": cp["has_ev"], "vacancy": vac.get(cp["id"]),
            })
    hits.sort(key=lambda x: x["dist_m"])
    return {"available": True, "count_800m": len(hits), "ev_count_800m": ev_count, "items": hits[:8]}


def fetch_edb_poa(lat: float, lng: float) -> dict[str, Any]:
    try:
        r = requests.get(
            CSDI_POA_URL,
            params={
                "geometry": f"{lng},{lat}", "geometryType": "esriGeometryPoint", "inSR": "4326",
                "spatialRel": "esriSpatialRelIntersects", "outFields": "NAME,AREA_TC,WEBPAGE_TC",
                "returnGeometry": "false", "f": "json",
            },
            timeout=6, headers={"User-Agent": "HK-Home-Radar/3.0"},
        )
        r.raise_for_status()
        feats = r.json().get("features") or []
        if not feats:
            return {"available": True, "net_code": None, "area_tc": None, "secondary": None}
        a = feats[0].get("attributes") or {}
        code = str(a.get("NAME") or "").strip() or None
        return {
            "available": True, "net_code": code,
            "area_tc": str(a.get("AREA_TC") or "").strip() or None,
            "secondary": get_secondary_school_net(code),
        }
    except Exception:
        return {"available": False, "net_code": None, "area_tc": None, "secondary": None}


def _el_latlng(el: dict[str, Any]) -> tuple[float, float] | None:
    if "lat" in el and "lon" in el:
        return float(el["lat"]), float(el["lon"])
    c = el.get("center")
    if isinstance(c, dict) and "lat" in c and "lon" in c:
        return float(c["lat"]), float(c["lon"])
    return None


def _pick_name(tags: dict[str, Any]) -> str:
    return (tags.get("name:zh-Hant") or tags.get("name:zh") or tags.get("name") or tags.get("name:en") or "").strip()


def _dedupe_sorted(items: list[dict[str, Any]], limit: int = 6) -> list[dict[str, Any]]:
    items.sort(key=lambda x: x["dist_m"])
    out, seen = [], set()
    for it in items:
        k = re.sub(r"\s+", "", it["name"].lower())
        if not k or k in seen:
            continue
        seen.add(k)
        out.append(it)
        if len(out) >= limit:
            break
    return out


def fetch_osm_context(lat: float, lng: float) -> dict[str, Any]:
    cache_key = f"v3|{lat:.3f},{lng:.3f}"
    now = time.monotonic()
    with _osm_lock:
        if cache_key in _osm_cache and (now - _osm_cache[cache_key][0]) < 900.0:
            return _osm_cache[cache_key][1]

    query = f"""
[out:json][timeout:8];
(
  nwr(around:1200,{lat},{lng})["amenity"="library"];
  nwr(around:1200,{lat},{lng})["leisure"="sports_centre"];
  nwr(around:900,{lat},{lng})["leisure"~"^(park|nature_reserve)$"];
  nwr(around:1500,{lat},{lng})["boundary"="national_park"];
  nwr(around:600,{lat},{lng})["amenity"="marketplace"];
  nwr(around:600,{lat},{lng})["shop"="supermarket"];
  nwr(around:350,{lat},{lng})["amenity"~"^(restaurant|cafe|fast_food|bank|post_office|pharmacy)$"];
  nwr(around:350,{lat},{lng})["shop"="convenience"];
  nwr(around:800,{lat},{lng})["amenity"~"^(kindergarten|childcare)$"];
  nwr(around:1000,{lat},{lng})["amenity"~"^(clinic|hospital)$"];
  nwr(around:1000,{lat},{lng})["amenity"~"^(community_centre|social_facility)$"];
  nwr(around:250,{lat},{lng})["amenity"="fire_station"];
  nwr(around:120,{lat},{lng})["amenity"="school"];
  way(around:500,{lat},{lng})["waterway"~"^(river|stream|canal|drain)$"];
  way(around:500,{lat},{lng})["natural"="coastline"];
  way(around:180,{lat},{lng})["highway"~"^(motorway|trunk|primary)$"];
  way(around:180,{lat},{lng})["railway"~"^(rail|light_rail|subway)$"];
  way(around:350,{lat},{lng})["highway"]["tunnel"="yes"];
  nwr(around:350,{lat},{lng})["landuse"="industrial"];
  nwr(around:350,{lat},{lng})["amenity"~"^(waste_disposal|waste_transfer_station|bus_station)$"];
  nwr(around:250,{lat},{lng})["landuse"="construction"];
  way(around:100,{lat},{lng})["building"];
);
out tags center;
""".strip()

    raw_elems = None
    for url in OVERPASS_URLS:
        try:
            r = requests.post(url, data={"data": query}, timeout=10, headers={"User-Agent": "HK-Home-Radar/3.0"})
            if r.status_code == 200 and isinstance(r.json().get("elements"), list):
                raw_elems = r.json()["elements"]
                break
        except Exception:
            continue
    if raw_elems is None:
        return {"available": False}

    lists: dict[str, list[dict[str, Any]]] = {
        "libraries": [], "sports": [], "parks": [], "country_parks": [],
        "markets": [], "supermarkets": [], "kindergartens": [],
        "clinics_hospitals": [], "community": [],
    }
    counts = {
        "food_services_350m": 0,
        "essentials_300m": 0,
        "supermarket_300m": 0, "market_300m": 0, "pharmacy_300m": 0, "convenience_300m": 0,
        "major_roads_180m": 0, "elevated_rail_180m": 0, "railway_180m": 0,
        "fire_station_250m": 0, "school_120m": 0,
        "tunnel_350m": 0, "industrial_350m": 0, "waste_or_bus_350m": 0,
        "construction_250m": 0, "buildings_100m": 0, "west_buildings_90m": 0,
    }
    major_road_names: list[str] = []
    seen_rd: set[str] = set()
    waste_bus_tags: set[str] = set()
    min_waterway_m = min_coast_m = None

    for el in raw_elems:
        tags = el.get("tags") or {}
        ll = _el_latlng(el)
        dist = haversine_m(lat, lng, ll[0], ll[1]) if ll else 9999.0
        name = _pick_name(tags)
        hw, rw, am, sh = tags.get("highway", ""), tags.get("railway", ""), tags.get("amenity", ""), tags.get("shop", "")
        lu, ls, bd, ww, nt, bnd = tags.get("landuse", ""), tags.get("leisure", ""), tags.get("building", ""), tags.get("waterway", ""), tags.get("natural", ""), tags.get("boundary", "")

        def mp(t: str, fb: str) -> dict[str, Any]:
            return {"name": name or fb, "type": t, "lat": round(ll[0], 6), "lng": round(ll[1], 6), "dist_m": round(dist), "walk_min": max(1, round(dist * 1.25 / 75.0))}

        if ll:
            if am == "library" and name:
                lists["libraries"].append(mp("library", "公共圖書館"))
            if ls == "sports_centre" and name:
                lists["sports"].append(mp("sports", "體育館"))
            if ls in ("park", "nature_reserve") and name:
                lists["parks"].append(mp("park", "公園"))
            if bnd == "national_park" and name:
                lists["country_parks"].append(mp("country_park", "郊野公園"))
            if am == "marketplace" and name:
                lists["markets"].append(mp("market", "街市"))
            if sh == "supermarket" and name:
                lists["supermarkets"].append(mp("supermarket", "超級市場"))
            if am in ("kindergarten", "childcare") and name:
                lists["kindergartens"].append(mp("kindergarten", "幼稚園／托兒"))
            if am in ("clinic", "hospital") and name:
                lists["clinics_hospitals"].append(mp("clinic", "診所／醫院"))
            if am in ("community_centre", "social_facility") and name:
                lists["community"].append(mp("community", "社區設施"))

        if dist <= 360:
            if am in ("restaurant", "cafe", "fast_food", "bank", "post_office", "pharmacy") or sh == "convenience":
                counts["food_services_350m"] += 1
        if dist <= 310:
            if sh == "supermarket":
                counts["supermarket_300m"] += 1; counts["essentials_300m"] += 1
            if am == "marketplace":
                counts["market_300m"] += 1; counts["essentials_300m"] += 1
            if am == "pharmacy":
                counts["pharmacy_300m"] += 1; counts["essentials_300m"] += 1
            if sh == "convenience":
                counts["convenience_300m"] += 1; counts["essentials_300m"] += 1

        if hw in ("motorway", "trunk", "primary") and tags.get("tunnel") != "yes" and dist <= 220:
            counts["major_roads_180m"] += 1
            rn = tags.get("name:zh") or tags.get("name") or ""
            if rn and rn not in seen_rd and len(major_road_names) < 3:
                seen_rd.add(rn); major_road_names.append(rn)
        if hw and tags.get("tunnel") == "yes" and dist <= 380:
            counts["tunnel_350m"] += 1
        if rw in ("rail", "light_rail", "subway") and dist <= 200:
            counts["railway_180m"] += 1
            if tags.get("bridge") == "yes":
                counts["elevated_rail_180m"] += 1
        if am == "fire_station" and dist <= 270:
            counts["fire_station_250m"] += 1
        if am == "school" and dist <= 135:
            counts["school_120m"] += 1
        if lu == "industrial" and dist <= 380:
            counts["industrial_350m"] += 1
        if am in ("waste_disposal", "waste_transfer_station", "bus_station") and dist <= 380:
            counts["waste_or_bus_350m"] += 1
            waste_bus_tags.add("垃圾／廢物設施" if "waste" in am else "巴士總站")
        if (lu == "construction" or bd == "construction") and dist <= 270:
            counts["construction_250m"] += 1
        if el.get("type") == "way" and bd and bd != "construction" and dist <= 130:
            counts["buildings_100m"] += 1
            if ll and ll[1] < lng and dist <= 95:
                counts["west_buildings_90m"] += 1
        if ww in ("river", "stream", "canal", "drain"):
            min_waterway_m = dist if min_waterway_m is None else min(min_waterway_m, dist)
        if nt == "coastline":
            min_coast_m = dist if min_coast_m is None else min(min_coast_m, dist)

    res = {
        "available": True,
        "counts": counts,
        "libraries": _dedupe_sorted(lists["libraries"], 5),
        "sports": _dedupe_sorted(lists["sports"], 5),
        "parks": _dedupe_sorted(lists["parks"], 6),
        "country_parks": _dedupe_sorted(lists["country_parks"], 3),
        "markets": _dedupe_sorted(lists["markets"], 5),
        "supermarkets": _dedupe_sorted(lists["supermarkets"], 6),
        "kindergartens": _dedupe_sorted(lists["kindergartens"], 6),
        "clinics_hospitals": _dedupe_sorted(lists["clinics_hospitals"], 6),
        "community": _dedupe_sorted(lists["community"], 5),
        "major_road_names": major_road_names,
        "waste_bus_labels": sorted(waste_bus_tags),
        "min_waterway_m": round(min_waterway_m) if min_waterway_m is not None else None,
        "min_coast_m": round(min_coast_m) if min_coast_m is not None else None,
    }
    with _osm_lock:
        _osm_cache[cache_key] = (now, res)
    return res


_SEARCH_NOISE_WORDS = (
    "除顫器", "心臟除顫", "aed", "智郵站", "智郵寄", "流動郵政局", "郵箱", "郵筒",
    "公廁", "公共廁所", "垃圾收集站", "廢物轉運", "變電站", "配電站", "泵房",
    "公眾電話", "燈柱", "避雨亭", "停車場出入口", "ipostal", "post box",
    "public toilet", "defibrillator",
)


def _norm_search_text(s: str) -> str:
    return re.sub(r"[\s\-·,，。()（）/／]+", "", str(s or "").lower())


def _is_search_noise(item: dict[str, Any]) -> bool:
    blob = f"{item.get('name_tc', '')} {item.get('name_en', '')}".lower()
    return any(w in blob for w in _SEARCH_NOISE_WORDS)


def _is_search_relevant(q: str, item: dict[str, Any]) -> bool:
    q_norm = _norm_search_text(q)
    if not q_norm:
        return False
    cand_norm = _norm_search_text(f"{item.get('name_tc', '')} {item.get('name_en', '')} {item.get('sub_tc', '')}")
    if q_norm in cand_norm:
        return True
    cjk_chars = [c for c in q_norm if "\u4e00" <= c <= "\u9fff"]
    if cjk_chars:
        unique_cjk = list(dict.fromkeys(cjk_chars))
        hits = sum(1 for c in unique_cjk if c in cand_norm)
        need = 1 if len(unique_cjk) == 1 else max(2, math.ceil(len(unique_cjk) * 0.5))
        return hits >= need
    tokens = [t for t in re.split(r"[\s\-·,，。()（）]+", q.lower()) if len(t) >= 2]
    if not tokens:
        return q_norm in cand_norm
    return all(t in cand_norm for t in tokens)


def search_addresses(query: str) -> list[dict[str, Any]]:
    q = query.strip()
    if not q:
        return []
    out: list[dict[str, Any]] = []
    seen_names: set[str] = set()

    def push(item: dict[str, Any], skip_rel: bool = False) -> None:
        if _is_search_noise(item):
            return
        if not skip_rel and not _is_search_relevant(q, item):
            return
        nkey = _norm_search_text(item["name_tc"])
        if not nkey:
            return
        if nkey in seen_names:
            return
        for ex in out:
            if _norm_search_text(ex["name_tc"]) == nkey and haversine_m(ex["lat"], ex["lng"], item["lat"], item["lng"]) <= 300:
                return
        seen_names.add(nkey)
        out.append(item)

    for p in search_local_places(q):
        push(p, skip_rel=True)

    if len(q) >= 2:
        def f_map() -> list[dict[str, Any]]:
            r = requests.get(MAPGOV_SEARCH_URL, params={"q": q}, timeout=5, headers={"Accept": "application/json", "User-Agent": "HK-Home-Radar/3.0"})
            return r.json() if r.ok and isinstance(r.json(), list) else []

        def f_als() -> dict[str, Any]:
            r = requests.get(ALS_SEARCH_URL, params={"q": q, "n": "6"}, timeout=5, headers={"Accept": "application/json", "Accept-Language": "zh-Hant,en", "User-Agent": "HK-Home-Radar/3.0"})
            return r.json() if r.ok and isinstance(r.json(), dict) else {}

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            m_f, a_f = pool.submit(f_map), pool.submit(f_als)
            try:
                map_items = m_f.result(timeout=6)
            except Exception:
                map_items = []
            try:
                als_data = a_f.result(timeout=6)
            except Exception:
                als_data = {}

        for it in map_items[:10]:
            try:
                lat, lng = hk80_to_wgs84(float(it["x"]), float(it["y"]))
                if not is_in_hk_bounds(lat, lng):
                    continue
                nt = str(it.get("nameZH") or it.get("nameEN") or "").strip()
                if nt:
                    push({"name_tc": nt, "name_en": str(it.get("nameEN") or nt), "sub_tc": " · ".join(x for x in [it.get("districtZH"), it.get("addressZH")] if x) or "地政總署地理資訊地圖", "sub_en": "LandsD", "lat": round(lat, 6), "lng": round(lng, 6), "source": "landsd"})
            except Exception:
                continue
        for entry in (als_data.get("SuggestedAddress") or [])[:6]:
            try:
                prem = entry["Address"]["PremisesAddress"]
                geo = prem["GeospatialInformation"]
                lat, lng = float(geo["Latitude"]), float(geo["Longitude"])
                if not is_in_hk_bounds(lat, lng):
                    continue
                chi = prem.get("ChiPremisesAddress", {})
                cs = chi.get("ChiStreet") or {}
                nt = (chi.get("BuildingName") or (chi.get("ChiEstate") or {}).get("EstateName") or f"{cs.get('StreetName','')}{cs.get('BuildingNoFrom','')}").strip()
                if nt:
                    sub = " · ".join(s for s in [(chi.get("ChiDistrict") or {}).get("DcDistrict"), (chi.get("ChiEstate") or {}).get("EstateName"), cs.get("StreetName")] if s and s != nt)
                    push({"name_tc": nt, "name_en": nt, "sub_tc": sub or "政府地址查詢服務", "sub_en": "ALS", "lat": round(lat, 6), "lng": round(lng, 6), "source": "als"})
            except Exception:
                continue
    return out[:8]


def _fmt_num(val: float | int | None, suffix: str = "") -> str:
    return "未有提供" if val is None else f"{val}{suffix}"


def _fmt_poi(item: dict[str, Any] | None) -> str:
    return "公開地圖未見" if not item else f"{item['name']}（{item['dist_m']}m / {item['walk_min']}分）"


def _compute_commute_hubs(transit: LocalTransitIndex, mtr: dict[str, Any], is_non_mtr: bool) -> list[dict[str, Any]]:
    hubs = []
    base_walk = 0 if is_non_mtr else int(mtr["walk_min"])
    for dest_code, dest_label in WORK_HUBS_18:
        est = mtr_route_estimate(mtr["code"], dest_code)
        if not est:
            continue
        one_way = est["minutes"] if is_non_mtr else (base_walk + est["minutes"])
        daily_rt = one_way * 2
        ann_hrs = round(daily_rt * 240 / 60)
        ann_days = round(ann_hrs / 24, 1)
        fare = transit.get_mtr_fare(mtr["code"], dest_code)
        ann_fare = round(fare * 480) if fare is not None else None
        hubs.append({
            "dest_code": dest_code,
            "dest": dest_label,
            "transfers": est["transfers"],
            "rail_only": is_non_mtr,
            "one_way_min": one_way,
            "daily_roundtrip_min": daily_rt,
            "annual_hours": ann_hrs,
            "annual_days": ann_days,
            "single_fare_hkd": fare,
            "annual_fare_hkd": ann_fare,
        })
    return hubs


def _build_env_layer(osm: dict[str, Any], flight: dict[str, Any], pending: bool = False) -> dict[str, Any]:
    if pending:
        return {
            "id": "environment", "group": "daily", "title_tc": "環境舒適層（24h・西斜估算）",
            "level": "mid", "badge_tc": "補充估算中…", "pending": True,
            "headline_tc": f"⏳ 正在由公開地圖補充周邊噪音／氣味源與西斜估算…（{flight['note_tc']}）",
            "explanation_tc": "核心官方數據已先行顯示，公開地圖（OSM）補充完成後會自動更新此格。",
            "is_estimate": True, "stress_score": 0,
            "metrics": [{"label": k, "value": "載入中…"} for k in ("主幹道／鐵路*", "消防局／學校／總站*", "隧道／工業／航道*", "西斜／採光遮擋*")],
        }
    if osm.get("available"):
        c = osm["counts"]
        pk_env = osm["parks"][0] if osm["parks"] else None
        cpark = osm["country_parks"][0] if osm["country_parks"] else None
        stress = 0
        alerts = []
        if c["major_roads_180m"] > 0:
            stress += 2
            alerts.append(f"近主幹道{'（' + '、'.join(osm['major_road_names']) + '）' if osm['major_road_names'] else ''}")
        if c["elevated_rail_180m"] > 0:
            stress += 2; alerts.append("180m 內有架空鐵路")
        elif c["railway_180m"] > 0:
            stress += 1; alerts.append("180m 內近鐵路")
        if c["fire_station_250m"] > 0:
            stress += 1; alerts.append("250m 內有消防局（留意夜間出車響咹）")
        if c["school_120m"] > 0:
            stress += 1; alerts.append("120m 內有學校（留意早會鐘聲）")
        if flight["near_corridor"]:
            stress += 1; alerts.append("靠近機場航道*")
        if c["tunnel_350m"] > 0:
            stress += 1; alerts.append("350m 內有隧道口／排風風險")
        if c["industrial_350m"] > 0:
            stress += 1; alerts.append("350m 內有工業區")
        if c["waste_or_bus_350m"] > 0:
            stress += 1; alerts.append(f"近{'／'.join(osm['waste_bus_labels']) or '巴士總站／廢物設施'}")

        l4_level, l4_badge = ("poor", "壓力偏高") if stress >= 4 else (("mid", "留意時段") if stress >= 2 else ("good", "相對寧靜"))
        l4_headline = f"按距離估算偵測到：{'；'.join(alerts[:3])}。" if alerts else "180–350m 內未見明顯主幹道、架空鐵路、消防局或隧道／工業區。"
        dens = c["buildings_100m"]
        west_b = c["west_buildings_90m"]
        sun_hint = f"低層採光較易被遮擋（100m 內約 {dens} 幢樓）" if dens >= 14 else f"周邊密度較低（100m 內約 {dens} 幢樓）"
        west_hint = "西面遮擋較少，向西單位下午西斜曝曬較明顯（建議下午 3–5 時睇樓）" if west_b <= 3 else f"西面約有 {west_b} 幢鄰近建築可作部分遮擋，實際視乎樓層與坐向"
        l4_exp = f"日照與西斜（估算）：{sun_hint}；{west_hint}。 綠化／郊野：{_fmt_poi(cpark or pk_env)}。 ⚠ 噪音、空氣及日照均按公開地圖距離估算，並非實測數據；建議平日及夜晚親身去睇。"
        l4_metrics = [
            {"label": "主幹道／鐵路 (180m*)", "value": f"{c['major_roads_180m']} / {c['railway_180m']}（架空{c['elevated_rail_180m']}）"},
            {"label": "消防局／學校／總站*", "value": f"{c['fire_station_250m']} / {c['school_120m']} / {c['waste_or_bus_350m']}"},
            {"label": "隧道／工業／航道*", "value": f"{c['tunnel_350m']} / {c['industrial_350m']} / {'近' if flight['near_corridor'] else '遠'}"},
            {"label": "西斜／採光遮擋*", "value": "西斜較明顯" if west_b <= 3 else "西面有遮擋"},
        ]
        return {
            "id": "environment", "group": "daily", "title_tc": "環境舒適層（24h・西斜估算）",
            "level": l4_level, "badge_tc": l4_badge, "headline_tc": l4_headline, "explanation_tc": l4_exp,
            "is_estimate": True, "stress_score": stress, "west_sun_exposed": west_b <= 3, "metrics": l4_metrics,
        }
    return {
        "id": "environment", "group": "daily", "title_tc": "環境舒適層（24h・西斜估算）",
        "level": "mid", "badge_tc": "待查（離線）", "headline_tc": "公開地圖暫時繁忙；按距離估算未作推測。",
        "explanation_tc": f"{flight['note_tc']} 建議平日早晚親身聽噪音及確認西斜坐向。",
        "is_estimate": True, "stress_score": 0, "west_sun_exposed": False,
        "metrics": [{"label": k, "value": "公開數據未有提供"} for k in ("主幹道／鐵路*", "消防局／學校／總站*", "隧道／工業／航道*", "西斜／採光遮擋*")],
    }


def _build_viewing_schedule(osm: dict[str, Any], west_exposed: bool, is_non_mtr: bool) -> str:
    slots = []
    if osm.get("available"):
        c = osm["counts"]
        if c["major_roads_180m"] > 0 or c["elevated_rail_180m"] > 0 or c["school_120m"] > 0:
            slots.append("平日 08:00–09:00（聽返工返學車聲／鐵路聲）")
        if c["fire_station_250m"] > 0 or c["major_roads_180m"] > 0:
            slots.append("平日 21:00 後（聽夜間靜音與應急車響咹）")
    if west_exposed:
        slots.append("晴天下午 15:30–17:00（實測西斜熱力同冷氣負荷）")
    if not slots:
        slots.append("平日放工時段 18:30（實測真實候車／排隊人流與環境噪音）")
        slots.append("晴天下午 15:30–17:00（確認實際座向同西斜曝曬）")
    if is_non_mtr:
        slots.append("同時試搭一次巴士／渡輪接駁繁忙時段")
    return "建議睇樓時段：" + " ＋ ".join(slots[:3]) + "——唔好只喺星期六中午睇一次就落決定。"


def build_osm_patch(hydro: LocalHydroStore, lat: float, lng: float) -> dict[str, Any]:
    osm = fetch_osm_context(lat, lng)
    flight = check_airport_flight_path(lat, lng)
    off = hydro.query_official_facilities(lat, lng, radius_m=1500.0)
    env_layer = _build_env_layer(osm, flight, pending=False)
    west_exp = bool(env_layer.get("west_sun_exposed"))
    is_non_mtr = _check_outlying_island(lat, lng) is not None or find_nearest_mtr(lat, lng, 1)[0]["straight_m"] > 1600

    # Extra metrics for Layer 2 (300m street-level retail/convenience/restaurants)
    amen_patch = None
    if osm.get("available"):
        c = osm["counts"]
        amen_patch = {
            "essentials_300m": c["essentials_300m"],
            "food_services_350m": c["food_services_350m"],
            "essentials_label": f"超{c['supermarket_300m']} 街{c['market_300m']} 藥{c['pharmacy_300m']} 便{c['convenience_300m']}（食肆/服務約{c['food_services_350m']}）",
            "supermarkets": osm.get("supermarkets", []),
            "kindergartens": osm.get("kindergartens", []),
            "clinics_hospitals": osm.get("clinics_hospitals", []),
            "buildings_100m": c["buildings_100m"],
            "community": osm.get("community", []),
            "min_waterway_m": osm.get("min_waterway_m"),
            "min_coast_m": osm.get("min_coast_m"),
        }
    return {
        "available": bool(osm.get("available")),
        "environment_layer": env_layer,
        "amenities_patch": amen_patch,
        "viewing_schedule_tc": _build_viewing_schedule(osm, west_exp, is_non_mtr),
        "stress_score": env_layer.get("stress_score", 0),
    }


def build_report(
    hydro: LocalHydroStore, transit: LocalTransitIndex, lat: float, lng: float, name: str, sub: str, with_osm: bool = False
) -> dict[str, Any]:
    cache_key = f"v6|{int(with_osm)}|{lat:.4f},{lng:.4f}|{name}"
    now_mono = time.monotonic()
    with _report_lock:
        if cache_key in _report_cache and (now_mono - _report_cache[cache_key][0]) < 180.0:
            return _report_cache[cache_key][1]

    # 1. Instant local datasets (LiDAR, Pluvial, MTR, Official LCSD/FEHD, Official Planned Works)
    lidar = hydro.sample_lidar_point(lat, lng, search_land=True)
    pluv = hydro.sample_pluvial(lat, lng)
    tg_key = hydro.get_tide_gauge_key(lat, lng)
    gauges_meta = hydro.climate.get("gauges", {})
    tg_name_tc = gauges_meta.get(tg_key, {}).get("name_tc", tg_key.upper())
    tg_code = gauges_meta.get(tg_key, {}).get("code", tg_key.upper())

    present_lvls = hydro.climate.get("present", {}).get("levels", {})
    pres_50 = float(present_lvls.get("50", {}).get(tg_key, 3.7))
    pres_200 = float(present_lvls.get("200", {}).get(tg_key, 4.2))
    proj = hydro.climate.get("projections", {})
    lvl_2050 = float(proj.get("2050", {}).get("SSP2-4.5", {}).get("median", {}).get("levels", {}).get("50", {}).get(tg_key, pres_50 + 0.25))
    lvl_2100 = float(proj.get("2100", {}).get("SSP5-8.5", {}).get("median", {}).get("levels", {}).get("50", {}).get(tg_key, pres_50 + 0.9))

    nearest_mtrs = find_nearest_mtr(lat, lng, limit=2)
    mtr = dict(nearest_mtrs[0])
    nearest_mtrs[0] = mtr
    island_name = _check_outlying_island(lat, lng)
    is_non_mtr = bool(island_name) or mtr["straight_m"] > 1600

    bus_gmb = transit.find_nearby(lat, lng, radius_m=350.0)
    flight = check_airport_flight_path(lat, lng)
    off_facs = hydro.query_official_facilities(lat, lng, radius_m=1500.0)
    planned_works = hydro.query_planned_works(lat, lng, max_items=8)

    near_hotspots = sorted(
        [{"name_tc": hs["name_tc"], "dist_m": round(haversine_m(lat, lng, float(hs["lat"]), float(hs["lng"]))), "risk_level": hs.get("risk_level", "elevated"), "lat": float(hs["lat"]), "lng": float(hs["lng"])}
         for hs in hydro.hotspots if haversine_m(lat, lng, float(hs["lat"]), float(hs["lng"])) <= 900],
        key=lambda x: x["dist_m"],
    )
    near_coastal = sorted(
        [{"name_tc": ca["name_tc"], "dist_m": round(haversine_m(lat, lng, ca["lat"], ca["lng"])), "lat": ca["lat"], "lng": ca["lng"]}
         for ca in hydro.coastal_areas if haversine_m(lat, lng, ca["lat"], ca["lng"]) <= 1200],
        key=lambda x: x["dist_m"],
    )

    # 2. Fast concurrent live open-data fan-out (NO blocking on slow Overpass by default!)
    with concurrent.futures.ThreadPoolExecutor(max_workers=9) as pool:
        f_ped = None if is_non_mtr else pool.submit(fetch_ped_route, lat, lng, mtr["lat"], mtr["lng"])
        f_poa = pool.submit(fetch_edb_poa, lat, lng)
        f_ha = pool.submit(fetch_ha_aed)
        f_cp = pool.submit(fetch_td_carparks_nearby, lat, lng, 800.0)
        f_sl50 = pool.submit(fetch_cedd_slopes_50m, lat, lng)
        f_ozp = pool.submit(fetch_ozp_nearby, lat, lng, 200.0)
        f_tpb = pool.submit(fetch_tpb_planning_apps, lat, lng, 250.0)
        f_bd = pool.submit(fetch_bd_recent_op, lat, lng, 150.0)
        f_had = pool.submit(fetch_had_ocomm, lat, lng, 100.0)
        f_osm = pool.submit(fetch_osm_context, lat, lng) if with_osm else None

        ped_route = f_ped.result() if f_ped else None
        poa = f_poa.result()
        ha = f_ha.result()
        carparks = f_cp.result()
        slopes50 = f_sl50.result()
        ozp = f_ozp.result()
        tpb_apps = f_tpb.result()
        bd_op = f_bd.result()
        had_oc = f_had.result()
        osm = f_osm.result() if f_osm else {"available": False}

    if is_non_mtr:
        elev_prof = {
            "source": "non_mtr_area",
            "travel_mode": None,
            "walk_m": None,
            "walk_min": None,
            "origin_mpd": lidar["elev_mpd"],
            "dest_mpd": None,
            "max_climb_m": None,
            "mech_vert_m": 0.0,
            "max_grade_pct": None,
            "stairs_count": None,
            "escalator_count": None,
            "lift_count": None,
            "covered_pct": None,
            "barrier_free": {"available": None, "walk_m": None, "walk_min": None, "detour_m": None},
            "route_highlights": [],
            "route_coords": [],
            "profile": [],
            "terrain_label_tc": f"{island_name or '非港鐵區'} · 以巴士／小巴／渡輪接駁",
            "terrain_level": "mid",
        }
        mtr["walk_source"] = "non_mtr_area"
        route_max_pluv = 0.0
    elif ped_route is not None:
        elev_prof = dict(ped_route)
        outdoor_pts = elev_prof.pop("outdoor_points", [])
        mtr["walk_m"] = elev_prof["walk_m"]
        mtr["walk_min"] = elev_prof["walk_min"]
        mtr["walk_source"] = "csdi_3dpn"
        arr_rp200 = hydro.pluv.get("rp200")
        route_max_pluv = 0.0
        if arr_rp200 is not None and outdoor_pts:
            mx = 0.0
            for plat, plng in outdoor_pts:
                px, py = hydro._latlng_to_xy(plat, plng, arr_rp200.shape)
                val = float(arr_rp200[py, px]) / 50.0
                if val > mx:
                    mx = val
            route_max_pluv = round(mx if mx >= 0.15 else 0.0, 2)
    else:
        elev_prof = hydro.sample_elevation_profile(lat, lng, mtr["lat"], mtr["lng"], steps=25)
        elev_prof.update({
            "source": "lidar_fallback",
            "travel_mode": None,
            "walk_m": mtr["walk_m"],
            "walk_min": mtr["walk_min"],
            "mech_vert_m": 0.0,
            "stairs_count": None,
            "escalator_count": None,
            "lift_count": None,
            "covered_pct": None,
            "barrier_free": {"available": None, "walk_m": None, "walk_min": None, "detour_m": None},
            "route_highlights": [],
            "route_coords": [],
        })
        mtr["walk_source"] = "lidar_fallback"
        route_max_pluv = hydro.sample_route_max_pluvial(lat, lng, mtr["lat"], mtr["lng"], steps=25)

    # 18-hub commute matrix for Dual-Person Custom Workplace Commute
    commute_hubs = _compute_commute_hubs(transit, mtr, is_non_mtr)
    commute_annual = [x for x in commute_hubs if x["dest_code"] in ("CEN", "ADM", "KWT", "TST")]
    air_hub = next((x for x in commute_hubs if x["dest_code"] == "AIR"), None)
    air_min = air_hub["one_way_min"] if air_hub else None
    cen_ann = next((x for x in commute_hubs if x["dest_code"] == "CEN"), None)

    # ============================================================
    # LAYER 1: 交通層 (3D 行人網絡 / 非港鐵接駁保護 / 雙人通勤年成本)
    # ============================================================
    is_3dpn = elev_prof.get("source") == "csdi_3dpn"
    climb_m = elev_prof["max_climb_m"]
    walk_min = mtr["walk_min"]
    stairs_n = elev_prof.get("stairs_count")
    esc_n = elev_prof.get("escalator_count") or 0
    lift_n = elev_prof.get("lift_count") or 0
    cov_pct = elev_prof.get("covered_pct")
    bf_info = elev_prof.get("barrier_free") or {}
    floors_eq = round(climb_m / 3.0) if climb_m is not None else None

    if is_non_mtr:
        l1_level, l1_badge = ("good", "巴士／小巴便利") if (bus_gmb["bus_total"] + bus_gmb["gmb_total"] >= 8) else ("mid", "需接駁出入")
        l1_headline = (
            f"屬{'離島渡輪區（' + island_name + '）' if island_name else '非港鐵步行範圍'}，最近港鐵為{mtr['name_tc']}站（直線約 {mtr['straight_m']/1000:.1f} km），不作跨區步行爬升計算。"
        )
        l1_exp = (
            f"日常出入主要依賴{'渡輪／島內步行' if island_name else '巴士、專線小巴或輕鐵'}；"
            f"350m 內有 {bus_gmb['bus_total']} 條巴士"
            + (f"（{', '.join(bus_gmb['bus_routes'][:5])} 等）" if bus_gmb["bus_routes"] else "")
            + f"及 {bus_gmb['gmb_total']} 條小巴。"
            + (f" 800m 內有 {carparks['count_800m']} 個公眾停車場（{carparks['ev_count_800m']} 個設 EV 充電）。" if carparks["available"] else "")
        )
        l1_metrics = [
            {"label": "最近港鐵（非步行）", "value": f"{mtr['name_tc']}（直線 {mtr['straight_m']/1000:.1f}km）"},
            {"label": "350m 巴士／小巴線", "value": f"巴士 {bus_gmb['bus_total']} · 小巴 {bus_gmb['gmb_total']} 條"},
            {"label": "公眾停車場／EV (800m)", "value": f"{carparks['count_800m']} 個 ({carparks['ev_count_800m']} EV)" if carparks["available"] else "未有提供"},
            {"label": "通勤卡顯示基準", "value": "僅計抵港鐵站後車程"},
        ]
    else:
        if walk_min <= 8 and elev_prof["terrain_level"] == "good":
            l1_level, l1_badge = "good", "平路易行"
        elif elev_prof["terrain_level"] == "poor":
            l1_level, l1_badge = "poor", "長命斜／多梯級" if is_3dpn else "長命斜留意"
        elif walk_min > 15:
            l1_level, l1_badge = "poor", "遠離港鐵"
        else:
            l1_level, l1_badge = "mid", "一般步程"

        if is_3dpn:
            if elev_prof["terrain_level"] == "good":
                mech_note = "（站內／商場有扶手電梯或升降機代勞）" if (esc_n + lift_n) > 0 else ""
                pain_txt = f"室外基本全平路（步行爬升 {climb_m:.0f}m，0 段樓梯，有蓋約 {cov_pct}%）{mech_note}"
            elif elev_prof["terrain_level"] == "mid":
                pain_txt = f"室外爬升約 {climb_m:.0f}m，途經 {stairs_n} 段樓梯（有蓋約 {cov_pct}%）"
            else:
                pain_txt = f"室外爬升約 {climb_m:.0f}m（≈{floors_eq} 層樓），途經 {stairs_n} 段樓梯（有蓋約 {cov_pct}%）"
            l1_headline = f"往{mtr['name_tc']}站 3D 實行路線約 {walk_min} 分鐘（{mtr['walk_m']}m），{pain_txt}。"
            bf_txt = (
                f"無障礙路線：{bf_info['walk_m']}m（約 {bf_info['walk_min']} 分鐘，繞路 +{bf_info['detour_m']}m）。"
                if bf_info.get("available") else "官方 3D 網絡暫未見全段無障礙路徑。"
            )
            hl_txt = f"經 {' → '.join(elev_prof['route_highlights'])}。" if elev_prof.get("route_highlights") else ""
        else:
            pain_txt = (
                f"全平路（最多爬升 {climb_m:.0f}m）" if (climb_m is not None and climb_m <= 8)
                else (f"要爬約 {floors_eq} 層樓高嘅斜路（總爬升 {climb_m:.0f}m，坡度估算約 {elev_prof['max_grade_pct']}%）" if climb_m is not None else "坡度數據未有提供")
            )
            l1_headline = f"往{mtr['name_tc']}站步行約 {walk_min} 分鐘（{mtr['walk_m']}m），{pain_txt}。"
            bf_txt = "3D 行人網絡未覆蓋此點，回退至 LiDAR 裸地直線估算。"
            hl_txt = ""

        cen_txt = (
            f"返中環每日來回 {cen_ann['daily_roundtrip_min']} 分鐘，一年約 {cen_ann['annual_hours']} 小時（≈ {cen_ann['annual_days']} 日）"
            + (f"，港鐵八達通年費估算約 HK${cen_ann['annual_fare_hkd']:,}。" if cen_ann["annual_fare_hkd"] else "。")
            if cen_ann else ""
        )
        l1_exp = (
            f"{cen_txt} {hl_txt} {bf_txt} 350m 內有 {bus_gmb['bus_total']} 條巴士"
            + (f"（{', '.join(bus_gmb['bus_routes'][:5])} 等）" if bus_gmb["bus_routes"] else "")
            + f"及 {bus_gmb['gmb_total']} 條小巴。"
            + (f" 800m 內有 {carparks['count_800m']} 個公眾停車場（{carparks['ev_count_800m']} 個設 EV 充電）。" if carparks["available"] else "")
        )
        l1_metrics = [
            {"label": "最近港鐵／3D步程", "value": f"{mtr['name_tc']} {walk_min}分（{mtr['walk_m']}m）"},
            {"label": "有蓋比例／室外爬升" if is_3dpn else "室外爬升 (LiDAR*)", "value": f"有蓋 {cov_pct}% · {climb_m:.0f}m" if is_3dpn else (f"{climb_m:.0f}m" if climb_m is not None else "未有提供")},
            {"label": "樓梯／扶手梯／🛗" if is_3dpn else "巴士／小巴 / 機場", "value": f"{stairs_n}梯 · {esc_n}扶 · {lift_n}🛗" if is_3dpn else f"{bus_gmb['bus_total']}/{bus_gmb['gmb_total']} 條 · {air_min or '--'}分"},
            {"label": "返中環年時間／車費*", "value": f"{cen_ann['annual_hours']}h ({cen_ann['annual_days']}日) / ${cen_ann['annual_fare_hkd']:,}" if cen_ann and cen_ann["annual_fare_hkd"] else "未有提供"},
        ]

    cp_nearest = carparks["items"][0] if carparks.get("items") else None
    layer_traffic = {
        "id": "traffic", "group": "daily", "title_tc": "交通層（3D 行路痛苦指數／接駁）",
        "level": l1_level, "badge_tc": l1_badge, "headline_tc": l1_headline, "explanation_tc": l1_exp,
        "basis_tc": WALK_BASIS_TC,
        "is_estimate": True, "is_non_mtr": is_non_mtr, "nearest_mtr": nearest_mtrs, "elevation_profile": elev_prof,
        "commute_annual": commute_annual, "commute_hubs": commute_hubs, "bus_gmb": bus_gmb, "carparks": carparks,
        "metrics": l1_metrics,
        "extra_note": f"最近停車場：{cp_nearest['name']} ({cp_nearest['dist_m']}m" + (f" · 空位 {cp_nearest['vacancy']}" if cp_nearest["vacancy"] is not None else "") + ")" if cp_nearest else "",
    }

    # ============================================================
    # LAYER 2: 生活配套層（官方 LCSD 康樂宜居 + FEHD 街市，即時顯示！）
    # ============================================================
    lib0 = off_facs["libraries"][0] if off_facs["libraries"] else None
    sc0 = off_facs["sports"][0] if off_facs["sports"] else None
    pk0 = (off_facs["parks"] + off_facs["rec_grounds"])
    pk0.sort(key=lambda x: x["dist_m"])
    pk_near = pk0[0] if pk0 else None
    sp0 = off_facs["pools"][0] if off_facs["pools"] else None
    pet0 = off_facs["pet_parks"][0] if off_facs["pet_parks"] else None
    bch0 = off_facs["beaches"][0] if off_facs["beaches"] else None
    mkt0 = off_facs["markets"][0] if off_facs["markets"] else None
    rec_500 = off_facs["rec_500m"]
    rec_1000 = off_facs["rec_1000m"]
    green_pct = ozp.get("green_ratio_pct", 0) if ozp.get("available") else None

    if rec_500 >= 3 or (rec_500 >= 2 and (green_pct or 0) >= 15):
        rec_lv, rec_lbl = "good", "康樂休憩極佳"
        rec_sum = f"500m 內有 {rec_500} 個官方康樂／公園設施（1km 內 {rec_1000} 個）" + (f"，周邊法定綠化／休憩佔約 {green_pct}%" if green_pct is not None else "") + " —— 落樓散步、跑步或帶小朋友放電非常宜居。"
    elif rec_500 >= 1 or rec_1000 >= 3:
        rec_lv, rec_lbl = "mid", "康樂配套足夠"
        rec_sum = f"500m 內有 {rec_500} 個官方康樂／公園設施（1km 內 {rec_1000} 個）" + (f"，周邊法定綠化／休憩佔約 {green_pct}%" if green_pct is not None else "") + " —— 基本運動休憩方便。"
    else:
        rec_lv, rec_lbl = "poor", "康樂偏少"
        rec_sum = f"500m 內官方康樂設施較少（{rec_500} 個；1km 內 {rec_1000} 個），建議實地確認屋苑會所或休憩空間。"

    extra_rec = []
    if sp0 and sp0["dist_m"] <= 1200:
        extra_rec.append(f"泳池：{_fmt_poi(sp0)}")
    if pet0 and pet0["dist_m"] <= 1000:
        extra_rec.append(f"寵物共享公園：{_fmt_poi(pet0)}")
    if bch0 and bch0["dist_m"] <= 1500:
        extra_rec.append(f"泳灘：{_fmt_poi(bch0)}")

    ess300 = osm["counts"]["essentials_300m"] if (with_osm and osm.get("available")) else None
    ess_txt = (
        f"超{osm['counts']['supermarket_300m']} 街{osm['counts']['market_300m']} 藥{osm['counts']['pharmacy_300m']} 便{osm['counts']['convenience_300m']}（食肆約{osm['counts']['food_services_350m']}）"
        if (with_osm and osm.get("available")) else "街市即時載入；超／藥／便補充中…"
    )
    l2_level, l2_badge = rec_lv, rec_lbl
    l2_headline = rec_sum
    l2_exp = (
        f"官方設施距離：圖書館 {_fmt_poi(lib0)}；體育館 {_fmt_poi(sc0)}；公園／遊樂場 {_fmt_poi(pk_near)}；公眾街市 {_fmt_poi(mkt0)}。"
        + (f" {'；'.join(extra_rec)}。" if extra_rec else "")
    )
    layer_amenities = {
        "id": "amenities", "group": "daily", "title_tc": "生活配套層（官方康樂宜居）",
        "level": l2_level, "badge_tc": l2_badge, "headline_tc": l2_headline, "explanation_tc": l2_exp,
        "basis_tc": "香港特區政府 CSDI 官方資料集：康文署（圖書館、體育館、公園、泳池、康樂場地、寵物共享公園、泳灘）及食環署公眾街市；超／藥／食肆由 OpenStreetMap 背景補充。",
        "is_estimate": False, "essentials_300m": ess300,
        "recreation_livability": {
            "rec_500m": rec_500, "rec_1000m": rec_1000, "ozp_green_ratio_pct": green_pct,
            "level": rec_lv, "label_tc": rec_lbl, "summary_tc": rec_sum,
            "nearest_pool": sp0, "nearest_pet_park": pet0, "nearest_beach": bch0,
        },
        "metrics": [
            {"label": "官方公園／休憩 (LCSD)", "value": _fmt_poi(pk_near)},
            {"label": "體育館／圖書館 (LCSD)", "value": f"{sc0['dist_m']}m / {lib0['dist_m']}m" if (sc0 and lib0) else (_fmt_poi(sc0 or lib0))},
            {"label": "公眾街市 (FEHD)", "value": _fmt_poi(mkt0)},
            {"label": "300m 日常補給 (OSM*)", "value": ess_txt},
        ],
    }

    # ============================================================
    # LAYER 3: 校網／家庭層
    # ============================================================
    poa_code = poa.get("net_code")
    sec = poa.get("secondary")
    kg = osm["kindergartens"][0] if osm.get("available") and osm["kindergartens"] else None
    if poa_code:
        l3_level, l3_badge = "good", f"{poa_code} 校網"
        sec_txt = f"{sec['code']}（{sec['district_tc']}）" if sec else "未有提供"
        l3_headline = f"官方小一校網：{poa_code}；對應中學校網：{sec_txt}。"
        l3_exp = f"涵蓋地區：{poa.get('area_tc') or '詳見教育局官方資料'}。最近幼稚園／托兒：{_fmt_poi(kg) if osm.get('available') else '暫未連線'}。"
    else:
        l3_level, l3_badge = "mid", "未查到校網"
        sec_txt = "未有提供"
        l3_headline = "教育局公開界線暫未匹配到此座標。"
        l3_exp = "如屬邊界或新建屋苑，請以教育局最新派位手冊核實。"

    layer_school = {
        "id": "school_family", "group": "daily", "title_tc": "校網／家庭層",
        "level": l3_level, "badge_tc": l3_badge, "headline_tc": l3_headline, "explanation_tc": l3_exp,
        "is_estimate": False, "poa": poa,
        "metrics": [
            {"label": "小學校網 (EDB)", "value": f"{poa_code} 校網" if poa_code else "未有提供"},
            {"label": "中學校網 (EDB)", "value": sec_txt},
            {"label": "最近幼稚園／托兒*", "value": _fmt_poi(kg) if osm.get("available") else "未有提供"},
            {"label": "核實建議", "value": "以教育局最新手冊為準"},
        ],
    }

    # ============================================================
    # LAYER 4: 環境舒適層 (D: 24h 壓力 + K: 日照同西斜估算 — progressive!)
    # ============================================================
    layer_env = _build_env_layer(osm, flight, pending=(not with_osm))
    stress = int(layer_env.get("stress_score") or 0)
    l4_level = layer_env["level"]
    l4_headline = layer_env["headline_tc"]

    # ============================================================
    # LAYER 5: 樓宇同社區層（BD 近期入伙紙 + HAD 業委會 + 密度自查）
    # ============================================================
    bd_items = bd_op.get("items", []) if bd_op.get("available") else []
    had_items = had_oc.get("items", []) if had_oc.get("available") else []
    bd_txt = f"150m 內近年入伙新盤：{bd_items[0]['year']}年 {bd_items[0]['op_no']}（{bd_items[0]['units']}伙）" if bd_items else "150m 內未見近年新發入伙紙（BDMD56）"
    had_txt = f"業委會：{had_items[0]['ocomm_tc']}" if had_items else "未匹配到民政處名單（請上 BMIS 查立案法團）"

    if with_osm and osm.get("available"):
        dens_v = osm["counts"]["buildings_100m"]
        comm_list = osm["community"]
        dens_lbl = "高密度市區" if dens_v >= 14 else ("中等密度" if dens_v >= 7 else "低／中密度")
        l5_level, l5_badge = ("mid" if dens_v >= 14 else "good"), dens_lbl
        l5_headline = f"100m 內建築密度屬「{dens_lbl}」（估算 {dens_v} 幢）；{bd_txt}。"
        l5_exp = (
            f"最近社區設施：{_fmt_poi(comm_list[0] if comm_list else None)}。民政處大廈紀錄：{had_txt}。"
            " 舊樓樓齡、強制驗樓進度及大維修基金仍須透過屋宇署「百樓圖網」／土地註冊處／管理處核實。"
        )
        dens_metric = f"{dens_v} 幢（{dens_lbl}）"
        comm_metric = _fmt_poi(comm_list[0] if comm_list else None)
    else:
        l5_level, l5_badge = "mid", ("有新盤／法團紀錄" if (bd_items or had_items) else "官方查核入口")
        l5_headline = f"{bd_txt}；{had_txt}。"
        l5_exp = "如目標樓盤樓齡近或過 30 年，睇樓時務必向管理處／屋宇署「百樓圖網」／民政處大廈管理資訊系統查核強制驗樓（MBIS）、法團運作及大維修夾錢預算。"
        dens_metric = "背景補充中…" if not with_osm else "公開數據未有提供"
        comm_metric = "背景補充中…" if not with_osm else "公開數據未有提供"

    layer_community = {
        "id": "building_community", "group": "daily", "title_tc": "樓宇同社區層（法團與自查）",
        "level": l5_level, "badge_tc": l5_badge, "headline_tc": l5_headline, "explanation_tc": l5_exp,
        "basis_tc": "屋宇署新落成樓宇佔用許可證 (CSDI BDMD56) 及民政事務總署私人大廈資料庫 (CSDI OCOMM_INDEX)；建築密度由 OSM 補充。",
        "is_estimate": True, "bd_recent_op": bd_items, "had_ocomm": had_items,
        "metrics": [
            {"label": "近年入伙紙 (BD 150m)", "value": f"{bd_items[0]['year']}年 ({bd_items[0]['dist_m']}m)" if bd_items else "未見近年新盤"},
            {"label": "業委會紀錄 (HAD 100m)", "value": had_items[0]["ocomm_tc"] if had_items else "請查 BMIS"},
            {"label": "100m 建築密度*", "value": dens_metric},
            {"label": "官方自查渠道", "value": "屋宇署百樓圖網／HAD BMIS"},
        ],
    }

    # ============================================================
    # LAYER 6: 打風黑雨實戰（安全層：水浸＋出入斷路＋50m 斜坡坡費）
    # ============================================================
    elev_mpd = lidar["elev_mpd"]
    surge_b = lidar["surge_b"]
    min_surge = lidar["min_surge_mpd"]
    is_coastal_connected = surge_b is not None and 1 <= surge_b <= 250

    p50_pt = pluv.get("rp50", {}).get("point_m", 0.0)
    p50_near = pluv.get("rp50", {}).get("near_70m_max_m", 0.0)
    p50_f30 = pluv.get("rp50", {}).get("frac_30", 0.0)
    p200_pt = pluv.get("rp200", {}).get("point_m", 0.0)
    p200_near = pluv.get("rp200", {}).get("near_70m_max_m", 0.0)
    p200_f30 = pluv.get("rp200", {}).get("frac_30", 0.0)
    p200_f15 = pluv.get("rp200", {}).get("frac_15", 0.0)
    p200_p75 = pluv.get("rp200", {}).get("near_p75_m", 0.0)

    nearest_hs = near_hotspots[0] if near_hotspots else None
    nearest_ca = near_coastal[0] if near_coastal else None

    if not is_coastal_connected or (elev_mpd is not None and elev_mpd >= 12.0):
        coastal_risk = "low"
        coastal_reason = f"地勢約 {_fmt_num(elev_mpd, ' mPD')}，與海岸無低窪連通，不受風暴潮直接倒灌威脅"
    elif (min_surge is not None and min_surge <= pres_50 + 0.4) or (nearest_ca and nearest_ca["dist_m"] <= 450):
        coastal_risk = "high"
        coastal_reason = f"屬沿岸低窪連通區（最低倒灌門檻約 {_fmt_num(min_surge, ' mPD')}），近{tg_name_tc}（{tg_code}）現況 50 年一遇參考潮位 {pres_50:.2f} mPD"
    elif (min_surge is not None and min_surge <= pres_200 + 1.2) or (nearest_ca and nearest_ca["dist_m"] <= 900):
        coastal_risk = "mid"
        coastal_reason = f"處較低填海／近海地帶（約 {_fmt_num(elev_mpd, ' mPD')}），極端風暴潮疊加漲潮時需留意排水頂托"
    else:
        coastal_risk = "low"
        coastal_reason = f"雖近海邊但地勢約 {_fmt_num(elev_mpd, ' mPD')}，高於現況 200 年一遇參考潮位 {pres_200:.2f} mPD"

    if (
        (nearest_hs and nearest_hs["dist_m"] <= 300 and nearest_hs["risk_level"] == "high")
        or p50_pt >= 0.35 or p200_pt >= 0.50
        or (p50_f30 >= 0.20 and p50_near >= 0.45)
        or (p200_f30 >= 0.24 and p200_p75 >= 0.30)
    ):
        pluvial_risk = "high"
    elif (nearest_hs and nearest_hs["dist_m"] <= 450) or p50_pt >= 0.15 or p200_pt >= 0.20 or p200_f30 >= 0.12 or p200_f15 >= 0.28:
        pluvial_risk = "mid"
    else:
        pluvial_risk = "low"

    # Feature C: Route cut-off check (building dry, but route to MTR floods)
    mtr_hs_near = any(haversine_m(mtr["lat"], mtr["lng"], float(hs["lat"]), float(hs["lng"])) <= 300 for hs in hydro.hotspots)
    route_cutoff_risk = (not is_non_mtr) and (p200_pt < 0.15) and (route_max_pluv >= 0.30 or mtr_hs_near)

    rank = {"low": 0, "mid": 1, "high": 2}
    flood_level = ["low", "mid", "high"][max(rank[coastal_risk], rank[pluvial_risk])]
    flood_badge_map = {"low": "低水浸風險", "mid": "中度／局部留意", "high": "高水浸風險"}
    display_flood_level = flood_level
    display_flood_badge = flood_badge_map[flood_level]

    pluv_stat = (
        f"屋苑本點：hk-flood-3d 200 年暴雨模擬水深 {p200_pt:.2f}m（50 年 {p50_pt:.2f}m）"
        if p200_pt >= 0.15
        else f"屋苑本點：hk-flood-3d 200 年暴雨無顯著積水（<0.15m；周邊 70m 零星單點最高 {p200_near:.2f}m）"
    )
    if flood_level == "low" and route_cutoff_risk:
        display_flood_level = "mid"
        display_flood_badge = "屋苑低危・留意出入積水"
        l6_headline = f"屋苑本點地勢約 {_fmt_num(elev_mpd, ' mPD')}（本身水浸風險低），但往{mtr['name_tc']}站沿路黑雨有積水風險。"
        l6_exp = f"【屋苑本點】{coastal_reason}；{pluv_stat}。"
    elif flood_level == "low":
        l6_headline = f"地勢約 {_fmt_num(elev_mpd, ' mPD')}；屋苑本點及往港鐵沿路水浸模擬風險均偏低。"
        l6_exp = f"【屋苑本點】{coastal_reason}；{pluv_stat}。"
    elif coastal_risk == "high" and pluvial_risk == "high":
        l6_headline = f"風暴潮與暴雨雙重高風險區（地勢約 {_fmt_num(elev_mpd, ' mPD')}），打風黑雨須重點檢查防洪措施。"
        l6_exp = f"【屋苑本點】{coastal_reason}；同時 {pluv_stat}。"
    elif coastal_risk == "high":
        l6_headline = f"屬沿岸風暴潮高危地帶（地勢約 {_fmt_num(elev_mpd, ' mPD')}），須重點查防洪閘同地庫。"
        l6_exp = f"【屋苑本點】{coastal_reason}。"
    elif pluvial_risk == "high":
        hs_txt = f"距離已知暴雨熱點「{nearest_hs['name_tc']}」{nearest_hs['dist_m']}m；" if nearest_hs else ""
        l6_headline = f"非海水倒灌，但屬山洪／暴雨徑流高留意區（地勢約 {_fmt_num(elev_mpd, ' mPD')}）。"
        l6_exp = f"【屋苑本點】{coastal_reason}。惟 {hs_txt}{pluv_stat}。"
    else:
        l6_headline = f"地勢約 {_fmt_num(elev_mpd, ' mPD')}，部分極端天氣下需留意局部積水。"
        l6_exp = f"【屋苑本點】{coastal_reason}；{pluv_stat}。"

    if route_cutoff_risk:
        l6_exp += f" 【往港鐵沿路】往{mtr['name_tc']}站室外沿路 200 年暴雨最高模擬約 {route_max_pluv:.2f}m，或鄰近港鐵出入口水浸熱點——屋苑本身乾爽但黑雨出入要小心積水封路。"
    else:
        l6_exp += f" 【往港鐵沿路】往{mtr['name_tc']}站沿路 200 年暴雨未見明顯斷路積水。"
    if slopes50.get("available"):
        sc50, sp50 = slopes50["count_50m"] or 0, slopes50["private_count"] or 0
        if sc50 > 0:
            l6_exp += f" 50m 註冊斜坡：共 {sc50} 個" + (f"（當中約 {sp50} 個疑涉私人地段維修責任，買樓前務必問清業主會否攤分「坡費」）。" if sp50 > 0 else "（多屬政府負責，仍建議向管理處核實）。")
        else:
            l6_exp += " 50m 內未見 CEDD 註冊人造斜坡。"
    l6_exp += f" IPCC AR6 情境（非預測）：{tg_code} 50 年潮位 2050（SSP2-4.5）{lvl_2050:.2f} mPD、2100（SSP5-8.5）{lvl_2100:.2f} mPD。"

    layer_safety = {
        "id": "safety_flood", "group": "pro", "title_tc": "打風黑雨實戰（水浸與斜坡）",
        "level": display_flood_level, "site_flood_level": flood_level, "badge_tc": display_flood_badge,
        "headline_tc": l6_headline, "explanation_tc": l6_exp, "basis_tc": FLOOD_MAP_BASIS_TC,
        "is_estimate": False, "coastal_risk": coastal_risk, "pluvial_risk": pluvial_risk,
        "route_cutoff_risk": route_cutoff_risk, "route_max_pluv200_m": route_max_pluv,
        "elev_mpd": elev_mpd, "present_50_mpd": round(pres_50, 2),
        "proj_2050_mpd": round(lvl_2050, 2), "proj_2100_mpd": round(lvl_2100, 2),
        "pluvial_rp200_point_m": p200_pt, "slopes50": slopes50,
        "metrics": [
            {"label": "屋苑本點 (LiDAR)", "value": f"{_fmt_num(elev_mpd, ' mPD')}（{flood_badge_map[flood_level]}）"},
            {"label": "往港鐵沿路 (200年暴雨)", "value": f"⚠ 沿路模擬 {route_max_pluv:.2f}m" if route_cutoff_risk else "沿路未見明顯斷路點"},
            {"label": "50m 註冊斜坡／坡費", "value": f"{slopes50['count_50m']} 個（私{slopes50['private_count']}）" if slopes50.get("available") else "未有提供"},
            {"label": "近河道／海岸 (500m)", "value": f"{osm['min_waterway_m'] or '>500'}m / {osm['min_coast_m'] or '>500'}m" if osm.get("available") else "未有提供"},
        ],
    }

    # ============================================================
    # LAYER 7: 醫療層（A&E Radar + 24h 私家醫院門診 Feature E）
    # ============================================================
    hosp_rows = sorted(
        [{
            "name_tc": h["nameTc"], "lat": h["lat"], "lng": h["lng"],
            **estimate_drive_to_hospital(lat, lng, h),
            "t3p50": (ha["by_name"].get(h["nameTc"], {}) if ha.get("available") else {}).get("t3p50") or None,
            "t45p50": (ha["by_name"].get(h["nameTc"], {}) if ha.get("available") else {}).get("t45p50") or None,
            "t45p95": (ha["by_name"].get(h["nameTc"], {}) if ha.get("available") else {}).get("t45p95") or None,
        } for h in HOSPITALS_META],
        key=lambda x: (x["drive_min"], x["distance_km"]),
    )
    h1 = hosp_rows[0]
    priv_rows = sorted(
        [{"name_tc": p["nameTc"], "lat": p["lat"], "lng": p["lng"], **estimate_drive_to_hospital(lat, lng, p)}
         for p in HK_PRIVATE_HOSPITALS if p["has_24h"]],
        key=lambda x: (x["drive_min"], x["distance_km"]),
    )
    p24 = priv_rows[0]
    ch = osm["clinics_hospitals"][0] if osm.get("available") and osm["clinics_hospitals"] else None

    l7_level, l7_badge = ("good", "急症就近") if (h1["drive_min"] <= 12 and not h1["ferry_required"]) else (("mid", "車程一般") if (h1["drive_min"] <= 22 and not h1["ferry_required"]) else ("poor", "急症偏遠"))
    wt_txt = f"，醫管局實時次緊急中位 {h1['t45p50']}" if h1["t45p50"] else "（暫無實時輪候公開數據）"
    l7_headline = f"最近公立急症室：{h1['name_tc']}（車程估算 {h1['drive_min']} 分鐘）{wt_txt}。"
    l7_exp = (
        f"最近 24 小時門診私院：{p24['name_tc']}（估算車程 {p24['drive_min']} 分鐘，直線 {p24['distance_km']:.1f} km）。"
        f" 醫管局更新時間：{ha.get('update_time') or '暫未連線'}；附近診所：{_fmt_poi(ch) if osm.get('available') else '暫未連線'}。"
    )
    layer_medical = {
        "id": "medical", "group": "pro", "title_tc": "醫療層（A&E Radar）",
        "level": l7_level, "badge_tc": l7_badge, "headline_tc": l7_headline, "explanation_tc": l7_exp,
        "basis_tc": AE_BASIS_TC, "is_estimate": False, "hospitals": hosp_rows[:2], "private_24h": p24,
        "metrics": [
            {"label": "最近公立急症室", "value": f"{h1['name_tc']} ({h1['drive_min']}分)"},
            {"label": "第 3 / 4–5 類中位", "value": f"{h1['t3p50'] or '—'} / {h1['t45p50'] or '—'}"},
            {"label": "24h 私院門診（估算）", "value": f"{p24['name_tc']} ({p24['drive_min']}分)"},
            {"label": "附近診所／醫院*", "value": _fmt_poi(ch) if osm.get("available") else "未有提供"},
        ],
    }

    # ============================================================
    # LAYER 8: 未來情境層（官方規劃申請 S12A/S16 + CEDD/HyD/DevB/DSD 工程）
    # ============================================================
    dev_zones = ozp.get("dev_risk_zones", []) if ozp.get("available") else []
    grn_zones = ozp.get("green_zones", []) if ozp.get("available") else []
    dev_labels = [translate_ozp_code(z)["display_tc"] for z in dev_zones]
    grn_labels = [translate_ozp_code(z)["display_tc"] for z in grn_zones]
    tpb_items = tpb_apps.get("items", []) if tpb_apps.get("available") else []
    has_cda = any(z.upper().startswith("CDA") for z in dev_zones)
    near_pub_hsg = [w for w in planned_works if "公營房屋" in w.get("category_tc", "") and w["dist_m"] <= 650]
    has_real_dev_flag = bool(tpb_items) or has_cda or bool(near_pub_hsg)

    if tpb_items or (has_cda and planned_works):
        l8_level, l8_badge = "mid", f"見 {len(tpb_items)} 宗規劃申請" if tpb_items else "留意綜合發展區"
    elif planned_works or has_cda:
        l8_level, l8_badge = "mid", f"鄰近 {len(planned_works)} 項官方工程"
    else:
        l8_level, l8_badge = "good", "周邊用途較穩"

    if tpb_items:
        l8_headline = f"250m 內見 {len(tpb_items)} 宗城規會規劃申請（最新：{tpb_items[0]['case_no']} · {tpb_items[0]['type_tc']}）—— 睇樓必查。"
    elif planned_works:
        w0 = planned_works[0]
        l8_headline = f"附近有 {len(planned_works)} 項官方規劃／進行中工程（最近：{w0['name_tc']}，{w0['dist_m']}m）。"
    elif ozp.get("available") and has_cda:
        l8_headline = f"法定 OZP（{ozp['plan_no']}）200m 內見綜合發展區（CDA），具大型重建／遮景風險提示。"
    elif ozp.get("available") and grn_labels:
        l8_headline = f"法定 OZP（{ozp['plan_no']}）200m 內見 {'、'.join(grn_labels[:2])}，未見近期城規改劃申請。"
    else:
        l8_headline = "周邊 1.4–1.8km 內未見大型官方進行中／規劃工程或城規申請。"

    fut_parts = []
    if ozp.get("available"):
        sz = ozp.get("site_zone")
        if sz:
            fut_parts.append(f"本址屬「{translate_ozp_code(sz['zone'], sz['desc_tc'])['display_tc']}」。")
        if dev_zones and not has_real_dev_flag:
            fut_parts.append("200m 內雖有商業或社區用途，但現場可能為已建成商場／學校，睇樓時確認是否空地或舊樓。")
        fut_parts.append("OZP 用途可修訂，工程時間亦無保證，以上僅供客觀篩選參考。")
    if planned_works:
        fut_parts.append(f"下面可直接點擊官方專頁查閱 {len(planned_works)} 項工程詳情（CEDD／路政署／渠務署／發展局）。")
    fut_parts.append("保險／按揭：買樓前請向銀行及保險公司問清楚水浸／惡劣天氣承保與估價條款（不作結論）。")

    layer_future = {
        "id": "future", "group": "pro", "title_tc": "未來情境層（規劃申請與官方工程）",
        "level": l8_level, "badge_tc": l8_badge, "headline_tc": l8_headline, "explanation_tc": " ".join(fut_parts),
        "basis_tc": "城規會法定大綱圖 (TPB OZP_PLAN_CSDI) + 規劃申請 (APP_AMEND_CSDI S12A/S16) + CEDD 主要工程 + 路政署道路／無障礙／隔音工程 + 發展局公營房屋用地 + 渠務署防洪工程。",
        "is_estimate": False, "projects": planned_works[:6], "tpb_apps": tpb_items, "ozp": ozp,
        "metrics": [
            {"label": "OZP 圖則編號", "value": f"{ozp['plan_no']} {ozp['plan_name_tc']}" if ozp.get("available") else "未有提供"},
            {"label": "250m 城規申請", "value": f"{len(tpb_items)} 宗（S12A/S16）" if tpb_apps.get("available") else "待查"},
            {"label": "附近官方計劃工程", "value": f"{len(planned_works)} 項（附網址）"},
            {"label": "200m 綠化／休憩佔比", "value": f"約 {ozp['green_ratio_pct']}%" if ozp.get("available") else "未有提供"},
        ],
    }

    # ============================================================
    # Feature H: 紅旗一覽 (refined — zero wolf-cry on mature built-up C/GIC!)
    # ============================================================
    red_flags: list[dict[str, str]] = []
    if flood_level == "high":
        red_flags.append({"tone": "high", "title": "高水浸風險地段", "text": l6_headline})
    elif route_cutoff_risk:
        rf_t = "屋苑本點乾爽，但黑雨出入路線留意積水" if flood_level == "low" else "黑雨往港鐵沿路留意積水封路"
        red_flags.append({"tone": "mid", "title": rf_t, "text": f"往{mtr['name_tc']}站室外沿路 200 年暴雨模擬積水最高 {route_max_pluv:.2f}m（或近港鐵出入口水浸熱點）。"})
    if (not is_non_mtr) and elev_prof["terrain_level"] == "poor":
        rf_src = "地政總署 3D 行人網絡" if is_3dpn else "LiDAR 估算"
        rf_detail = (
            f"{rf_src}：室外爬升 {climb_m:.0f}m，途經 {stairs_n} 段樓梯，長者或推 BB 車務必實地試行。"
            if is_3dpn
            else f"{rf_src}最大爬升 {climb_m:.0f}m，長者或推 BB 車務必實地試行。"
        )
        rf_title = (
            f"行去港鐵要爬坡／多段樓梯（{stairs_n} 段）" if (is_3dpn and (stairs_n or 0) >= 3)
            else f"行去港鐵要爬長命斜（≈{floors_eq} 層樓）"
        )
        red_flags.append({"tone": "mid", "title": rf_title, "text": rf_detail})
    if slopes50.get("available") and (slopes50.get("private_count") or 0) > 0:
        priv_nos = [it["slope_no"] for it in slopes50.get("items", []) if it["is_private"]][:3]
        no_str = f"（如 {', '.join(priv_nos)}）" if priv_nos else ""
        red_flags.append({"tone": "mid", "title": f"50m 內疑有 {slopes50['private_count']} 個私人維修斜坡{no_str}", "text": "有機會涉及業主攤分斜坡維修費（坡費），簽約前必查大廈公契及 CEDD 斜坡系統。"})
    if tpb_items:
        red_flags.append({"tone": "mid", "title": f"250m 內有 {len(tpb_items)} 宗城規會規劃申請（{tpb_items[0]['case_no']}）", "text": f"{tpb_items[0]['type_tc']}：{tpb_items[0]['use_tc'][:48]} —— 睇樓前建議查閱城規會申請詳情。"})
    elif has_cda:
        red_flags.append({"tone": "mid", "title": "隔離 200m 見綜合發展區（CDA）", "text": "屬潛在大型重建／遮景風險提示（非預測），睇樓宜留意周邊空地動向。"})
    elif near_pub_hsg:
        ph = near_pub_hsg[0]
        red_flags.append({"tone": "mid", "title": f"650m 內有擬建公營房屋用地（{ph['dist_m']}m）", "text": f"{ph['name_tc']} · {ph['status_tc']}，留意日後施工期及景觀／人口變化。"})
    if stress >= 4:
        red_flags.append({"tone": "high", "title": "24 小時噪音／空氣壓力偏高", "text": l4_headline})
    if h1["drive_min"] > 20 or h1["ferry_required"]:
        red_flags.append({"tone": "mid", "title": f"最近急症室車程偏長（估算 {h1['drive_min']} 分鐘）", "text": f"最近為{h1['name_tc']}，如有長輩或幼兒需留意醫療通勤時間。"})
    if stress >= 4:
        red_flags.append({"tone": "high", "title": "24 小時噪音／空氣壓力偏高", "text": l4_headline})
    if h1["drive_min"] > 20 or h1["ferry_required"]:
        red_flags.append({"tone": "mid", "title": f"最近急症室車程偏長（估算 {h1['drive_min']} 分鐘）", "text": f"最近為{h1['name_tc']}，如有長輩或幼兒需留意醫療通勤時間。"})

    # ============================================================
    # Feature I: 適合邊種人 (NO total score!)
    # ============================================================
    suitable_for, think_twice_for = [], []
    if (not is_non_mtr) and elev_prof["terrain_level"] == "good" and walk_min <= 8:
        suitable_for.append("推 BB 車、帶長輩同行或唔想行斜路嘅家庭")
    if rec_500 >= 2:
        suitable_for.append(f"鍾意落樓散步、跑步或運動嘅住客（500m 內 {rec_500} 個官方康樂場地）")
    if cen_ann and cen_ann["one_way_min"] <= 35 and not is_non_mtr:
        suitable_for.append(f"中環／港島上班族（一年通勤約 {cen_ann['annual_days']} 日）")
    if poa_code:
        suitable_for.append(f"睇重 {poa_code} 小一／{sec['code'] if sec else ''} 中學校網嘅家庭")
    if carparks.get("available") and carparks["ev_count_800m"] >= 1:
        suitable_for.append("揸電動車、重視附近公眾充電配套嘅車主")
    if not suitable_for:
        suitable_for.append("願意以通勤／地形換取特定屋苑或樓價條件嘅買家")

    if (not is_non_mtr) and elev_prof["terrain_level"] == "poor":
        think_twice_for.append("行動不便長輩、或每日推 BB 車／搬重物嘅家庭（斜路或樓梯較吃力）")
    if flood_level == "high" or route_cutoff_risk:
        think_twice_for.append("對打風黑雨積水、地庫浸車或封路零容忍嘅買家")
    if stress >= 3:
        think_twice_for.append("夜瞓淺眠、對車聲／鐵路／消防局出車聲敏感嘅住客")
    if h1["drive_min"] > 18 or h1["ferry_required"]:
        think_twice_for.append("同高齡長輩或幼童同住、希望 15 分鐘內去到急症室嘅家庭")
    if tpb_items or has_cda or near_pub_hsg:
        think_twice_for.append("買入時極度依賴現有永久開揚景觀、唔想面對地盤工程嘅人")
    if not think_twice_for:
        think_twice_for.append("對樓齡及大維修基金極敏感嘅買家（請透過屋宇署百樓圖網核實）")

    # Feature L: 十年後嘅你
    walk_ty = (
        "接駁巴士或渡輪時間會唔會越嚟越吃力？" if is_non_mtr
        else (f"「室外爬升 {climb_m:.0f}m／{stairs_n} 段樓梯」到時仲輕鬆唔輕鬆？"
              if (is_3dpn and elev_prof["terrain_level"] != "good")
              else (f"「{climb_m:.0f}m 斜路」到時仲輕鬆唔輕鬆？" if (climb_m and climb_m > 10) else "平路／扶手電梯優勢可能會越嚟越值錢。"))
    )
    mtr_name_tc = mtr["name_tc"]
    walk_lead = "出入" if is_non_mtr else f"由{mtr_name_tc}站行返嚟嘅"
    ten_years_tc = (
        f"試想像十年後：屋企長輩行路可能慢咗，今日{walk_lead}{walk_ty}"
        f" 小朋友長大後，{sec['code'] if sec else '本區'}中學校網同去{h1['name_tc']}嘅 {h1['drive_min']} 分鐘車程仲啱唔啱用？"
        " 買樓唔係買今日睇樓嗰 15 分鐘，而係買未來十幾年每日嘅體感。"
    )

    # Actionable Address-Specific Checklist + AA Question Script + Official Links
    checklist: list[dict[str, str]] = [
        {"tag": "水浸／地庫", "q": "問管理處：2023 年世紀黑雨及颱風期間，大堂、地庫停車場及電掣房浸過未？有冇擋水板或升級抽水泵？"},
        {"tag": "樓齡／大維修", "q": "問清楚樓齡係咪接近或過 30 年？強制驗樓（MBIS）／大維修做咗未、管理基金夠唔夠、預計要夾幾多？"},
    ]
    if route_cutoff_risk:
        checklist.append({"tag": "黑雨斷路", "q": f"確認屋苑往{mtr['name_tc']}站沿路及港鐵出口喺暴雨時有冇試過積水封路。"})
    if slopes50.get("available") and (slopes50.get("count_50m") or 0) > 0:
        snos = [it["slope_no"] for it in slopes50.get("items", []) if it["is_private"]][:3] or [it["slope_no"] for it in slopes50.get("items", [])][:3]
        checklist.append({"tag": "坡費責任", "q": f"核實 50m 內 CEDD 註冊斜坡（共 {slopes50['count_50m']} 個，如 {', '.join(snos)}）邊幅屬業主負責維修及未來 5 年坡費估算。"})
    if tpb_items:
        checklist.append({"tag": "城規申請", "q": f"問清楚周邊城規申請 {tpb_items[0]['case_no']}（{tpb_items[0]['type_tc']}）最新進展及對本單位景觀／噪音影響。"})
    elif planned_works:
        checklist.append({"tag": "附近工程", "q": f"問清楚附近官方工程「{planned_works[0]['name_tc']}」（{planned_works[0]['dept']}）嘅最新圍封範圍同竣工日期。"})
    checklist.append({"tag": "噪音與西斜", "q": "平日返工時間、夜晚同下午 3–5 時各睇一次：聽實測噪音、聞有冇氣味，並確認實際座向會唔會西斜。"})
    checklist.append({"tag": "保險與按揭", "q": "落訂前向銀行確認估價，並向保險公司問清楚火險／家居保包唔包水浸、倒灌及惡劣天氣損毀？"})
    checklist = checklist[:8]

    aa_lines = [f"你好，我考慮緊【{name}】，睇樓前想先同你／業主確認幾樣嘢："]
    for i, it in enumerate(checklist[:5], 1):
        aa_lines.append(f"{i}. [{it['tag']}] {it['q']}")
    aa_lines.append("唔該晒！")
    aa_script_tc = "\n".join(aa_lines)

    official_links = [
        {"label_tc": f"城規會 OZP 法定圖則（{ozp['plan_no']}）" if ozp.get("available") else "城規會法定圖則查詢", "url": URL_TPB_OZP, "desc_tc": "查閱土地用途註釋及規劃申請"},
        {"label_tc": "土木工程拓展署 (CEDD) 主要工程", "url": URL_CEDD_PROJECTS, "desc_tc": "核實附近政府基建及施工時間表"},
        {"label_tc": "屋宇署百樓圖網 (BRAVO)", "url": URL_BD_BRAVO, "desc_tc": "查閱建築圖則、入伙年份及驗樓紀錄"},
        {"label_tc": "民政事務總署大廈管理資訊 (BMIS)", "url": URL_HAD_BMIS, "desc_tc": "查閱立案法團及大廈管理資料"},
    ]
    if slopes50.get("available") and (slopes50.get("count_50m") or 0) > 0:
        official_links.insert(1, {"label_tc": "CEDD 香港斜坡安全資訊", "url": URL_CEDD_HKSS, "desc_tc": f"輸入斜坡編號（共 {slopes50['count_50m']} 幅）查維修責任"})

    viewing_schedule_tc = _build_viewing_schedule(osm, bool(layer_env.get("west_sun_exposed")), is_non_mtr)

    lib_sports = off_facs["libraries"] + off_facs["sports"] + off_facs["pools"]
    parks_all = off_facs["parks"] + off_facs["rec_grounds"][:4] + off_facs["pet_parks"][:3] + off_facs["beaches"][:2]
    mkt_super = off_facs["markets"] + (osm.get("supermarkets", []) if with_osm and osm.get("available") else [])

    report = {
        "address": {"name_tc": name, "sub_tc": sub, "lat": round(lat, 6), "lng": round(lng, 6)},
        "generated_at": datetime.now(HKT).strftime("%Y-%m-%d %H:%M"),
        "osm_pending": (not with_osm),
        "red_flags": red_flags[:4],
        "no_red_flags_tc": "暫未從公開數據發現明顯紅旗；仍建議平日早晚親身睇樓，核實單位樓齡、管理費及實際座向。" if not red_flags else "",
        "persona_fit": {"suitable_for": suitable_for[:4], "think_twice_for": think_twice_for[:4]},
        "viewing_schedule_tc": viewing_schedule_tc,
        "aa_script_tc": aa_script_tc,
        "official_links": official_links,
        "ten_years_prompt": {"title_tc": "十年後嘅你，仲覺得呢度啱住嗎？", "text_tc": ten_years_tc},
        "layers": [
            layer_traffic, layer_amenities, layer_school, layer_env,
            layer_community, layer_safety, layer_medical, layer_future,
        ],
        "checklist": checklist,
        "map_context": {
            "center": [round(lat, 6), round(lng, 6)],
            "flood_basis_tc": FLOOD_MAP_BASIS_TC,
            "flood_preview_rp200": f"/api/flood_preview.png?lat={lat:.5f}&lng={lng:.5f}&rp=rp200",
            "flood_preview_rp50": f"/api/flood_preview.png?lat={lat:.5f}&lng={lng:.5f}&rp=rp50",
            "nearest_mtr": mtr,
            "ped_route_coords": elev_prof.get("route_coords", []),
            "ped_route_source": elev_prof.get("source", "lidar_fallback"),
            "nearest_hospital": h1,
            "hotspots": near_hotspots[:4],
            "coastal_areas": near_coastal[:3],
            "ozp_polygons": ozp.get("polygons", []) if ozp.get("available") else [],
            "planned_works": planned_works[:8],
            "tpb_apps": tpb_items,
            "facilities": {
                "carparks": carparks.get("items", []),
                "lib_sports": lib_sports,
                "parks": parks_all,
                "markets_supermarkets": mkt_super,
                "kindergartens": osm.get("kindergartens", []) if (with_osm and osm.get("available")) else [],
                "clinics_hospitals": osm.get("clinics_hospitals", []) if (with_osm and osm.get("available")) else [],
            },
        },
        "sources": [
            "地政總署 3D 行人網絡路線搜尋 API (CSDI 3D Pedestrian Network / Walkin' HK PedRoute)",
            "地政總署 5m/35m LiDAR DTM (Whole_HK_DTM_5m) 及地理資訊地圖 API",
            "康文署 (LCSD) 官方圖書館／體育館／公園／泳池／康樂場地／寵物公園／泳灘及食環署公眾街市 (CSDI)",
            "城規會法定分區計劃大綱圖 (TPB OZP_PLAN_CSDI) 及規劃申請 (APP_AMEND_CSDI S12A/S16)",
            "土木工程拓展署 (CEDD) 主要工程、路政署道路／無障礙／隔音工程、發展局未來公營房屋用地、渠務署防洪工程",
            "土木工程拓展署 (CEDD) 已登記人造斜坡名單 (50m 範圍，含 SLOPE_NO 及維修責任，CSDI)",
            "屋宇署新落成樓宇佔用許可證 (BDMD56) 及民政事務總署私人大廈業委會資料庫 (OCOMM_INDEX)",
            "運輸署巴士／小巴路線、港鐵 18 區八達通票價及公眾停車場／空位 API",
            "醫院管理局 (HA) 急症室實時輪候 Open Data (aedwtdata2-tc.json) 及私家醫院 24h 門診公開地址",
            "OpenStreetMap Overpass API（超／藥／食肆、環境壓力與西斜／採光按距離估算，背景補充）",
        ],
        "disclaimer_tc": DISCLAIMER_TC,
        "disclaimer_en": DISCLAIMER_EN,
    }
    with _report_lock:
        if len(_report_cache) > 64:
            _report_cache.clear()
        _report_cache[cache_key] = (now_mono, report)
    return report


HYDRO: LocalHydroStore | None = None
TRANSIT: LocalTransitIndex | None = None


class RadarHandler(BaseHTTPRequestHandler):
    server_version = "HKHomeRadar/3.0"

    def log_message(self, format: str, *args: Any) -> None:
        print(f"[HTTP] {self.address_string()} - {format % args}")

    def _send_json(self, obj: Any, status: int = 200) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(self, data: bytes, content_type: str, cache_sec: int = 0) -> None:
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", f"public, max-age={cache_sec}" if cache_sec > 0 else "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path, qs = parsed.path, parse_qs(parsed.query)
        try:
            if path == "/api/health":
                self._send_json({"ok": True, "service": "hk-home-radar", "version": 5})
                return
            if path == "/api/search":
                q = (qs.get("q") or [""])[0]
                self._send_json({"query": q, "results": search_addresses(q)})
                return
            if path == "/api/report":
                lat, lng = float((qs.get("lat") or ["0"])[0]), float((qs.get("lng") or ["0"])[0])
                if not is_in_hk_bounds(lat, lng):
                    self._send_json({"error": "座標超出香港範圍"}, status=400); return
                name = (qs.get("name") or [f"{lat:.4f}, {lng:.4f}"])[0].strip()
                sub = (qs.get("sub") or [""])[0].strip()
                with_osm = (qs.get("with_osm") or ["0"])[0] in ("1", "true", "yes")
                self._send_json(build_report(HYDRO, TRANSIT, lat, lng, name, sub, with_osm=with_osm))
                return
            if path == "/api/osm":
                lat, lng = float((qs.get("lat") or ["0"])[0]), float((qs.get("lng") or ["0"])[0])
                if not is_in_hk_bounds(lat, lng):
                    self._send_json({"error": "座標超出香港範圍"}, status=400); return
                self._send_json(build_osm_patch(HYDRO, lat, lng))
                return
            if path == "/api/flood_preview.png":
                lat, lng = float((qs.get("lat") or ["0"])[0]), float((qs.get("lng") or ["0"])[0])
                rp = (qs.get("rp") or ["rp200"])[0]
                if not is_in_hk_bounds(lat, lng):
                    self._send_json({"error": "座標超出香港範圍"}, status=400); return
                png_bytes, bounds = HYDRO.render_flood_preview_png(lat, lng, half_span_m=950.0, rp=rp)
                self.send_response(200)
                self.send_header("Content-Type", "image/png")
                self.send_header("Content-Length", str(len(png_bytes)))
                self.send_header("X-Leaflet-Bounds", json.dumps(bounds))
                self.send_header("Cache-Control", "public, max-age=300")
                self.end_headers()
                self.wfile.write(png_bytes)
                return

            rel = "index.html" if path == "/" else path.lstrip("/")
            if ".." in rel or rel.startswith("/"):
                self.send_error(HTTPStatus.FORBIDDEN); return
            target = (STATIC_DIR / rel).resolve()
            if not str(target).startswith(str(STATIC_DIR.resolve())) or not target.is_file():
                self.send_error(HTTPStatus.NOT_FOUND); return
            ctype, _ = mimetypes.guess_type(str(target))
            if not ctype:
                ctype = "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
                ctype += "; charset=utf-8"
            self._send_bytes(target.read_bytes(), ctype, cache_sec=0)
        except Exception as exc:
            self._send_json({"error": str(exc)}, status=500)


def main() -> None:
    global HYDRO, TRANSIT
    parser = argparse.ArgumentParser(description="HK Home Blind-Spot Radar Server v3")
    parser.add_argument("--port", type=int, default=8770)
    parser.add_argument("--host", type=str, default="127.0.0.1")
    args = parser.parse_args()
    HYDRO = LocalHydroStore(FLOOD_DATA_DIR, LOCAL_DATA_DIR)
    TRANSIT = LocalTransitIndex(COMMUTE_CACHE_PATH)
    httpd = ThreadingHTTPServer((args.host, args.port), RadarHandler)
    print(f"[HK Home Radar v3] Listening on http://{args.host}:{args.port}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        httpd.server_close()


if __name__ == "__main__":
    main()
