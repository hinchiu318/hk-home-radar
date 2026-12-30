"""
Reference data and pure-math geospatial helpers for HK Home Blind-Spot Radar.
Adapted from existing public open-data apps in sibling scratch folders:
  - HK1980 (EPSG:2326) -> WGS84 conversion & offline HK places (hk-flood-3d/js/hk_search.js)
  - 96 MTR station coordinates & Dijkstra routing graph (hk-commute-deck/planner.py)
  - 18 Hospital Authority A&E hospitals & travel estimator (hk-ae-radar/server.py & hospitals.js)
"""
from __future__ import annotations

import heapq
import math
from typing import Any

# Official Hong Kong vertical & horizontal bounds for LiDAR / pluvial rasters
HK_RASTER_BOUNDS = (113.82, 22.15, 114.44, 22.57)  # (west, south, east, north)


def hk80_to_wgs84(easting: float, northing: float) -> tuple[float, float]:
    """Official LandsD HK1980 Grid (EPSG:2326) -> WGS84 conversion (~1m accuracy)."""
    n0 = 819069.8
    e0 = 836694.05
    phi0 = math.radians(22.312133333333334)
    lam0 = math.radians(114.17855555555556)
    m0 = 1.0
    a = 6378388.0
    f = 1.0 / 297.0
    e2 = 2 * f - f * f

    a0 = 1 - e2 / 4 - (3 * e2 * e2) / 64
    a2 = (3 / 8) * (e2 + (e2 * e2) / 4)
    a4 = (15 / 256) * e2 * e2

    def meridian_arc(phi: float) -> float:
        return a * (a0 * phi - a2 * math.sin(2 * phi) + a4 * math.sin(4 * phi))

    mp = (northing - n0 + meridian_arc(phi0)) / m0
    phi = mp / (a * a0)
    for _ in range(5):
        phi += (mp - meridian_arc(phi)) / (
            a * (a0 - 2 * a2 * math.cos(2 * phi) + 4 * a4 * math.cos(4 * phi))
        )

    sp = math.sin(phi)
    cp = math.cos(phi)
    tp = math.tan(phi)
    nu = a / math.sqrt(1 - e2 * sp * sp)
    rho = (a * (1 - e2)) / ((1 - e2 * sp * sp) ** 1.5)
    psi = nu / rho
    de = easting - e0
    x = de / (m0 * nu)

    lat_hk = phi - (tp / (m0 * rho)) * ((de * x) / 2.0) * (
        1 - ((x * x) / 12) * (4 * psi * psi + psi - tp * tp)
    )
    lon_hk = lam0 + (x / cp) * (
        1
        - ((x * x) / 6) * (psi + 2 * tp * tp)
        + (x ** 4 / 120)
        * (-4 * (psi ** 3) * (1 - 6 * tp * tp) + psi * psi * (9 - 68 * tp * tp) + 72 * psi * tp * tp + 24 * (tp ** 4))
    )

    lat = math.degrees(lat_hk) - 5.5 / 3600.0
    lng = math.degrees(lon_hk) + 8.8 / 3600.0
    return lat, lng


def wgs84_to_hk80(lat: float, lng: float) -> tuple[float, float]:
    """Inverse of hk80_to_wgs84: WGS84 -> HK1980 Grid (EPSG:2326), ~1m accuracy."""
    lat_hk = math.radians(lat + 5.5 / 3600.0)
    lon_hk = math.radians(lng - 8.8 / 3600.0)

    n0 = 819069.8
    e0 = 836694.05
    phi0 = math.radians(22.312133333333334)
    lam0 = math.radians(114.17855555555556)
    m0 = 1.0
    a = 6378388.0
    f = 1.0 / 297.0
    e2 = 2 * f - f * f

    a0 = 1 - e2 / 4 - (3 * e2 * e2) / 64
    a2 = (3 / 8) * (e2 + (e2 * e2) / 4)
    a4 = (15 / 256) * e2 * e2

    def meridian_arc(phi: float) -> float:
        return a * (a0 * phi - a2 * math.sin(2 * phi) + a4 * math.sin(4 * phi))

    sp = math.sin(lat_hk)
    cp = math.cos(lat_hk)
    tp = math.tan(lat_hk)
    nu = a / math.sqrt(1 - e2 * sp * sp)
    rho = (a * (1 - e2)) / ((1 - e2 * sp * sp) ** 1.5)
    psi = nu / rho
    w = lon_hk - lam0

    m = meridian_arc(lat_hk)
    m0_arc = meridian_arc(phi0)
    northing = n0 + m0 * (
        (m - m0_arc)
        + (nu * sp * (w ** 2) * cp) / 2.0
        + (nu * sp * (w ** 4) * (cp ** 3) * (4 * psi * psi + psi - tp * tp)) / 24.0
    )
    easting = e0 + m0 * (
        nu * w * cp
        + (nu * (w ** 3) * (cp ** 3) * (psi - tp * tp)) / 6.0
        + (nu * (w ** 5) * (cp ** 5) * (-4 * (psi ** 3) * (1 - 6 * tp * tp) + psi * psi * (1 + 8 * tp * tp) - 2 * psi * tp * tp + tp ** 4)) / 120.0
    )
    return easting, northing


def is_in_hk_bounds(lat: float, lng: float) -> bool:
    return (
        math.isfinite(lat)
        and math.isfinite(lng)
        and 22.14 <= lat <= 22.58
        and 113.81 <= lng <= 114.45
    )


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    return haversine_m(lat1, lng1, lat2, lng2) / 1000.0


# Offline HK Places / Estates / Districts for instant search & preset buttons
LOCAL_HK_PLACES: list[dict[str, Any]] = [
    {"name_tc": "太古城", "name_en": "Taikoo Shing", "sub_tc": "東區 · 主要屋苑", "sub_en": "Eastern · Major Estate", "lat": 22.2869, "lng": 114.2173},
    {"name_tc": "杏花邨", "name_en": "Heng Fa Chuen", "sub_tc": "東區 · 臨海屋苑", "sub_en": "Eastern · Coastal Estate", "lat": 22.2772, "lng": 114.2405},
    {"name_tc": "黃大仙中心／龍翔道", "name_en": "Wong Tai Sin Centre", "sub_tc": "黃大仙區 · 交通樞紐", "sub_en": "Wong Tai Sin · Hub", "lat": 22.3422, "lng": 114.1938},
    {"name_tc": "西營盤高街", "name_en": "High Street, Sai Ying Pun", "sub_tc": "中西區 · 半山斜坡社區", "sub_en": "Central & Western · Hillside", "lat": 22.2830, "lng": 114.1425},
    {"name_tc": "干德道（半山）", "name_en": "Conduit Road, Mid-Levels", "sub_tc": "中西區 · 半山區", "sub_en": "Central & Western · Mid-Levels", "lat": 22.2810, "lng": 114.1490},
    {"name_tc": "康怡花園", "name_en": "Kornhill", "sub_tc": "東區 · 主要屋苑", "sub_en": "Eastern · Major Estate", "lat": 22.2845, "lng": 114.2148},
    {"name_tc": "海怡半島", "name_en": "South Horizons", "sub_tc": "南區 · 主要屋苑", "sub_en": "Southern · Major Estate", "lat": 22.2435, "lng": 114.1489},
    {"name_tc": "黃埔花園", "name_en": "Whampoa Garden", "sub_tc": "九龍城區 · 主要屋苑", "sub_en": "Kowloon City · Major Estate", "lat": 22.3046, "lng": 114.1904},
    {"name_tc": "美孚新邨", "name_en": "Mei Foo Sun Chuen", "sub_tc": "深水埗區 · 主要屋苑", "sub_en": "Sham Shui Po · Major Estate", "lat": 22.3375, "lng": 114.1394},
    {"name_tc": "麗港城", "name_en": "Laguna City", "sub_tc": "觀塘區 · 主要屋苑", "sub_en": "Kwun Tong · Major Estate", "lat": 22.3055, "lng": 114.2286},
    {"name_tc": "沙田第一城", "name_en": "City One Shatin", "sub_tc": "沙田區 · 主要屋苑", "sub_en": "Sha Tin · Major Estate", "lat": 22.3863, "lng": 114.2036},
    {"name_tc": "日出康城", "name_en": "LOHAS Park", "sub_tc": "西貢區 · 主要屋苑", "sub_en": "Sai Kung · Major Estate", "lat": 22.2956, "lng": 114.2708},
    {"name_tc": "新都城", "name_en": "Metro City", "sub_tc": "西貢區 · 主要屋苑", "sub_en": "Sai Kung · Major Estate", "lat": 22.3228, "lng": 114.2584},
    {"name_tc": "將軍澳南", "name_en": "Tseung Kwan O South", "sub_tc": "西貢區 · 海濱社區", "sub_en": "Sai Kung · Waterfront Area", "lat": 22.3055, "lng": 114.2602},
    {"name_tc": "嘉湖山莊", "name_en": "Kingswood Villas", "sub_tc": "元朗區 · 天水圍", "sub_en": "Yuen Long · Tin Shui Wai", "lat": 22.4567, "lng": 114.0029},
    {"name_tc": "YOHO Midtown / 形點", "name_en": "YOHO Town / Midtown", "sub_tc": "元朗區 · 主要屋苑", "sub_en": "Yuen Long · Major Estate", "lat": 22.4449, "lng": 114.0352},
    {"name_tc": "映灣園", "name_en": "Caribbean Coast", "sub_tc": "離島區 · 東涌", "sub_en": "Islands · Tung Chung", "lat": 22.2932, "lng": 113.9498},
    {"name_tc": "盈翠半島 / 青衣城", "name_en": "Tierra Verde / Maritime Square", "sub_tc": "葵青區 · 主要屋苑", "sub_en": "Kwai Tsing · Major Estate", "lat": 22.3586, "lng": 114.1079},
    {"name_tc": "荃灣西", "name_en": "Tsuen Wan West", "sub_tc": "荃灣區 · 海濱社區", "sub_en": "Tsuen Wan · Waterfront", "lat": 22.3688, "lng": 114.1097},
    {"name_tc": "屯門市中心", "name_en": "Tuen Mun Town Centre", "sub_tc": "屯門區 · 市中心", "sub_en": "Tuen Mun · Town Centre", "lat": 22.3928, "lng": 113.9769},
    {"name_tc": "大埔中心", "name_en": "Tai Po Centre", "sub_tc": "大埔區 · 主要屋苑", "sub_en": "Tai Po · Major Estate", "lat": 22.4519, "lng": 114.1699},
    {"name_tc": "馬鞍山中心", "name_en": "Ma On Shan Centre", "sub_tc": "沙田區 · 馬鞍山", "sub_en": "Sha Tin · Ma On Shan", "lat": 22.4244, "lng": 114.2314},
    {"name_tc": "大澳", "name_en": "Tai O", "sub_tc": "離島區 · 低窪漁村", "sub_en": "Islands · Coastal Village", "lat": 22.2547, "lng": 113.8617},
    {"name_tc": "啟德", "name_en": "Kai Tak", "sub_tc": "九龍城區 · 新發展區", "sub_en": "Kowloon City · New Dev", "lat": 22.3270, "lng": 114.2015},
    {"name_tc": "何文田", "name_en": "Ho Man Tin", "sub_tc": "九龍城區 · 住宅區", "sub_en": "Kowloon City · Hillside", "lat": 22.3155, "lng": 114.1815},
    {"name_tc": "柴灣道迴旋處", "name_en": "Chai Wan Road Roundabout", "sub_tc": "東區 · 柴灣", "sub_en": "Eastern · Chai Wan", "lat": 22.2644, "lng": 114.2367},
    {"name_tc": "中環", "name_en": "Central", "sub_tc": "中西區 · 核心商業區", "sub_en": "Central & Western · CBD", "lat": 22.2819, "lng": 114.1583},
    {"name_tc": "旺角", "name_en": "Mong Kok", "sub_tc": "油尖旺區 · 核心商業區", "sub_en": "Yau Tsim Mong · Hub", "lat": 22.3193, "lng": 114.1694},
    {"name_tc": "深水埗", "name_en": "Sham Shui Po", "sub_tc": "深水埗區", "sub_en": "Sham Shui Po", "lat": 22.3307, "lng": 114.1622},
    {"name_tc": "灣仔", "name_en": "Wan Chai", "sub_tc": "灣仔區", "sub_en": "Wan Chai", "lat": 22.2775, "lng": 114.1731},
    {"name_tc": "銅鑼灣", "name_en": "Causeway Bay", "sub_tc": "灣仔區", "sub_en": "Wan Chai", "lat": 22.2802, "lng": 114.1850},
    {"name_tc": "上水", "name_en": "Sheung Shui", "sub_tc": "北區", "sub_en": "North District", "lat": 22.5011, "lng": 114.1280},
    {"name_tc": "長洲", "name_en": "Cheung Chau", "sub_tc": "離島區 · 離島", "sub_en": "Islands · Island", "lat": 22.2082, "lng": 114.0282},
]


def search_local_places(query: str) -> list[dict[str, Any]]:
    q = query.strip().lower()
    if not q:
        return []
    out = []
    for p in LOCAL_HK_PLACES:
        if q in p["name_tc"].lower() or q in p["name_en"].lower() or q in p["sub_tc"].lower() or q in p["sub_en"].lower():
            out.append({**p, "source": "local"})
    return out[:6]


# Exact WGS84 coordinates for Hong Kong MTR Stations (96 stations)
MTR_STATIONS: dict[str, tuple[str, str, float, float]] = {
    "KET": ("堅尼地城", "Kennedy Town", 22.2812, 114.1289),
    "HKU": ("香港大學", "HKU", 22.2840, 114.1356),
    "SYP": ("西營盤", "Sai Ying Pun", 22.2858, 114.1427),
    "SHW": ("上環", "Sheung Wan", 22.2867, 114.1517),
    "CEN": ("中環", "Central", 22.2820, 114.1582),
    "ADM": ("金鐘", "Admiralty", 22.2790, 114.1646),
    "WAC": ("灣仔", "Wan Chai", 22.2776, 114.1731),
    "CAB": ("銅鑼灣", "Causeway Bay", 22.2803, 114.1850),
    "TIH": ("天后", "Tin Hau", 22.2827, 114.1917),
    "FOH": ("炮台山", "Fortress Hill", 22.2882, 114.1939),
    "NOP": ("北角", "North Point", 22.2908, 114.2007),
    "QUB": ("鰂魚涌", "Quarry Bay", 22.2879, 114.2098),
    "TAK": ("太古", "Tai Koo", 22.2846, 114.2165),
    "SWH": ("西灣河", "Sai Wan Ho", 22.2821, 114.2220),
    "SKW": ("筲箕灣", "Shau Kei Wan", 22.2790, 114.2292),
    "HFC": ("杏花邨", "Heng Fa Chuen", 22.2768, 114.2397),
    "CHW": ("柴灣", "Chai Wan", 22.2643, 114.2372),
    "TST": ("尖沙咀", "Tsim Sha Tsui", 22.2974, 114.1722),
    "JOR": ("佐敦", "Jordan", 22.3049, 114.1717),
    "YMT": ("油麻地", "Yau Ma Tei", 22.3129, 114.1707),
    "MOK": ("旺角", "Mong Kok", 22.3193, 114.1694),
    "PRE": ("太子", "Prince Edward", 22.3245, 114.1683),
    "SSP": ("深水埗", "Sham Shui Po", 22.3308, 114.1622),
    "CSW": ("長沙灣", "Cheung Sha Wan", 22.3354, 114.1563),
    "LCK": ("荔枝角", "Lai Chi Kok", 22.3372, 114.1483),
    "MEF": ("美孚", "Mei Foo", 22.3380, 114.1376),
    "LAK": ("荔景", "Lai King", 22.3484, 114.1261),
    "KWF": ("葵芳", "Kwai Fong", 22.3569, 114.1279),
    "KWH": ("葵興", "Kwai Hing", 22.3632, 114.1312),
    "TWH": ("大窩口", "Tai Wo Hau", 22.3707, 114.1251),
    "TSW": ("荃灣", "Tsuen Wan", 22.3736, 114.1178),
    "WHA": ("黃埔", "Whampoa", 22.3051, 114.1897),
    "HOM": ("何文田", "Ho Man Tin", 22.3092, 114.1827),
    "SKM": ("石硤尾", "Shek Kip Mei", 22.3319, 114.1686),
    "KOT": ("九龍塘", "Kowloon Tong", 22.3369, 114.1761),
    "LOF": ("樂富", "Lok Fu", 22.3381, 114.1872),
    "WTS": ("黃大仙", "Wong Tai Sin", 22.3417, 114.1939),
    "DIH": ("鑽石山", "Diamond Hill", 22.3400, 114.2017),
    "CHH": ("彩虹", "Choi Hung", 22.3348, 114.2089),
    "KOB": ("九龍灣", "Kowloon Bay", 22.3235, 114.2141),
    "NTK": ("牛頭角", "Ngau Tau Kok", 22.3154, 114.2191),
    "KWT": ("觀塘", "Kwun Tong", 22.3121, 114.2263),
    "LAT": ("藍田", "Lam Tin", 22.3067, 114.2330),
    "YAT": ("油塘", "Yau Tong", 22.2978, 114.2372),
    "TIK": ("調景嶺", "Tiu Keng Leng", 22.3043, 114.2525),
    "TKO": ("將軍澳", "Tseung Kwan O", 22.3075, 114.2600),
    "LHP": ("康城", "LOHAS Park", 22.2957, 114.2688),
    "HAH": ("坑口", "Hang Hau", 22.3156, 114.2644),
    "POA": ("寶琳", "Po Lam", 22.3225, 114.2580),
    "HOK": ("香港", "Hong Kong", 22.2849, 114.1582),
    "KOW": ("九龍", "Kowloon", 22.3048, 114.1615),
    "OLY": ("奧運", "Olympic", 22.3177, 114.1602),
    "NAC": ("南昌", "Nam Cheong", 22.3267, 114.1534),
    "TSY": ("青衣", "Tsing Yi", 22.3584, 114.1070),
    "SUN": ("欣澳", "Sunny Bay", 22.3317, 114.0289),
    "TUC": ("東涌", "Tung Chung", 22.2891, 113.9416),
    "AIR": ("機場", "Airport", 22.3160, 113.9367),
    "AWE": ("博覽館", "AsiaWorld-Expo", 22.3219, 113.9412),
    "OCP": ("海洋公園", "Ocean Park", 22.2487, 114.1743),
    "WCH": ("黃竹坑", "Wong Chuk Hang", 22.2481, 114.1681),
    "LET": ("利東", "Lei Tung", 22.2422, 114.1561),
    "SOH": ("海怡半島", "South Horizons", 22.2426, 114.1492),
    "EXC": ("會展", "Exhibition Centre", 22.2819, 114.1753),
    "HUH": ("紅磡", "Hung Hom", 22.3030, 114.1816),
    "MKK": ("旺角東", "Mong Kok East", 22.3222, 114.1729),
    "TAW": ("大圍", "Tai Wai", 22.3730, 114.1786),
    "SHT": ("沙田", "Sha Tin", 22.3826, 114.1879),
    "FOT": ("火炭", "Fo Tan", 22.3953, 114.1984),
    "UNI": ("大學", "University", 22.4133, 114.2102),
    "TAP": ("大埔墟", "Tai Po Market", 22.4446, 114.1705),
    "TWO": ("太和", "Tai Wo", 22.4511, 114.1613),
    "FAN": ("粉嶺", "Fanling", 22.4922, 114.1387),
    "SHS": ("上水", "Sheung Shui", 22.5011, 114.1280),
    "LOW": ("羅湖", "Lo Wu", 22.5282, 114.1133),
    "LMC": ("落馬洲", "Lok Ma Chau", 22.5145, 114.0656),
    "WKS": ("烏溪沙", "Wu Kai Sha", 22.4290, 114.2441),
    "MOS": ("馬鞍山", "Ma On Shan", 22.4247, 114.2317),
    "HEO": ("恆安", "Heng On", 22.4176, 114.2260),
    "TSH": ("大水坑", "Tai Shui Hang", 22.4088, 114.2229),
    "SHM": ("石門", "Shek Mun", 22.3879, 114.2085),
    "CIO": ("第一城", "City One", 22.3828, 114.2038),
    "STW": ("沙田圍", "Sha Tin Wai", 22.3770, 114.1950),
    "CKT": ("車公廟", "Che Kung Temple", 22.3747, 114.1862),
    "HIK": ("顯徑", "Hin Keng", 22.3645, 114.1709),
    "KAT": ("啟德", "Kai Tak", 22.3304, 114.1996),
    "SUW": ("宋皇臺", "Sung Wong Toi", 22.3259, 114.1912),
    "TKW": ("土瓜灣", "To Kwa Wan", 22.3173, 114.1874),
    "ETS": ("尖東", "East Tsim Sha Tsui", 22.2956, 114.1753),
    "AUS": ("柯士甸", "Austin", 22.3049, 114.1664),
    "TWW": ("荃灣西", "Tsuen Wan West", 22.3685, 114.1098),
    "KSR": ("錦上路", "Kam Sheung Road", 22.4347, 114.0634),
    "YUL": ("元朗", "Yuen Long", 22.4461, 114.0352),
    "LOP": ("朗屏", "Long Ping", 22.4478, 114.0252),
    "TIS": ("天水圍", "Tin Shui Wai", 22.4481, 114.0041),
    "SIH": ("兆康", "Siu Hong", 22.4119, 113.9788),
    "TUM": ("屯門", "Tuen Mun", 22.3953, 113.9731),
}

MTR_LINE_SEQS: dict[str, tuple[str, str, list[str]]] = {
    "ISL": ("港島綫", "#0071CE", ["KET", "HKU", "SYP", "SHW", "CEN", "ADM", "WAC", "CAB", "TIH", "FOH", "NOP", "QUB", "TAK", "SWH", "SKW", "HFC", "CHW"]),
    "TWL": ("荃灣綫", "#E2231A", ["CEN", "ADM", "TST", "JOR", "YMT", "MOK", "PRE", "SSP", "CSW", "LCK", "MEF", "LAK", "KWF", "KWH", "TWH", "TSW"]),
    "KTL": ("觀塘綫", "#00A040", ["WHA", "HOM", "YMT", "MOK", "PRE", "SKM", "KOT", "LOF", "WTS", "DIH", "CHH", "KOB", "NTK", "KWT", "LAT", "YAT", "TIK"]),
    "TKL": ("將軍澳綫", "#7D499D", ["NOP", "QUB", "YAT", "TIK", "TKO", "HAH", "POA"]),
    "TKL_LHP": ("將軍澳綫", "#7D499D", ["TKO", "LHP"]),
    "TCL": ("東涌綫", "#F7943E", ["HOK", "KOW", "OLY", "NAC", "LAK", "TSY", "SUN", "TUC"]),
    "SIL": ("南港島綫", "#B5BD00", ["ADM", "OCP", "WCH", "LET", "SOH"]),
    "EAL": ("東鐵綫", "#53B7E8", ["ADM", "EXC", "HUH", "MKK", "KOT", "TAW", "SHT", "FOT", "UNI", "TAP", "TWO", "FAN", "SHS", "LOW"]),
    "EAL_LMC": ("東鐵綫", "#53B7E8", ["SHS", "LMC"]),
    "TML": ("屯馬綫", "#9A3B26", ["WKS", "MOS", "HEO", "TSH", "SHM", "CIO", "STW", "CKT", "TAW", "HIK", "DIH", "KAT", "SUW", "TKW", "HOM", "HUH", "ETS", "AUS", "NAC", "MEF", "TWW", "KSR", "YUL", "LOP", "TIS", "SIH", "TUM"]),
    "AEL": ("機場快綫", "#00888A", ["HOK", "KOW", "TSY", "AIR", "AWE"]),
}

MTR_WALK_LINKS = [
    ("CEN", "HOK", 5.0),
    ("TST", "ETS", 5.0),
]

# Precompute line membership per station & adjacency graph
STATION_LINES: dict[str, list[dict[str, str]]] = {}
_MTR_GRAPH: dict[tuple[str, str], list[tuple[tuple[str, str], float, int]]] = {}


def _base_line(line_key: str) -> str:
    return line_key.split("_")[0]


def _init_mtr_graph() -> None:
    seen_lines: dict[str, set[str]] = {}
    for line_key, (line_tc, color, seq) in MTR_LINE_SEQS.items():
        bk = _base_line(line_key)
        for st in seq:
            seen_lines.setdefault(st, set())
            if bk not in seen_lines[st]:
                seen_lines[st].add(bk)
                STATION_LINES.setdefault(st, []).append({"code": bk, "name_tc": line_tc, "color": color})
        for i in range(len(seq) - 1):
            u, v = seq[i], seq[i + 1]
            dist_km = haversine_km(MTR_STATIONS[u][2], MTR_STATIONS[u][3], MTR_STATIONS[v][2], MTR_STATIONS[v][3])
            # Realistic MTR segment runtime (min) including dwell time
            speed_km_min = 0.95 if bk == "AEL" else (0.72 if bk in ("TCL", "EAL", "TML") else 0.52)
            t_min = max(1.8, min(11.0, dist_km / speed_km_min + 0.85))
            _MTR_GRAPH.setdefault((u, bk), []).append(((v, bk), t_min, 0))
            _MTR_GRAPH.setdefault((v, bk), []).append(((u, bk), t_min, 0))

    # Same-station transfers
    for st, lines in seen_lines.items():
        l_list = sorted(lines)
        for i in range(len(l_list)):
            for j in range(i + 1, len(l_list)):
                a, b = l_list[i], l_list[j]
                xfer_t = 4.5 if ("AEL" in (a, b)) else 3.5
                _MTR_GRAPH.setdefault((st, a), []).append(((st, b), xfer_t, 1))
                _MTR_GRAPH.setdefault((st, b), []).append(((st, a), xfer_t, 1))

    # Walking interchanges between paired stations
    for u, v, w_min in MTR_WALK_LINKS:
        for lu in seen_lines.get(u, set()):
            for lv in seen_lines.get(v, set()):
                _MTR_GRAPH.setdefault((u, lu), []).append(((v, lv), w_min, 1))
                _MTR_GRAPH.setdefault((v, lv), []).append(((u, lu), w_min, 1))


_init_mtr_graph()


def find_nearest_mtr(lat: float, lng: float, limit: int = 2) -> list[dict[str, Any]]:
    rows = []
    for code, (name_tc, name_en, slat, slng) in MTR_STATIONS.items():
        straight_m = haversine_m(lat, lng, slat, slng)
        rows.append({
            "code": code,
            "name_tc": name_tc,
            "name_en": name_en,
            "lat": slat,
            "lng": slng,
            "straight_m": round(straight_m),
            "walk_m": round(straight_m * 1.25),
            "walk_min": max(1, round((straight_m * 1.25) / 75.0)),
            "lines": STATION_LINES.get(code, []),
        })
    rows.sort(key=lambda r: r["straight_m"])
    return rows[:limit]


def mtr_route_estimate(origin_code: str, dest_code: str) -> dict[str, Any] | None:
    if origin_code == dest_code:
        return {"minutes": 0, "transfers": 0}
    start_lines = [l["code"] for l in STATION_LINES.get(origin_code, [])]
    if not start_lines:
        return None
    pq: list[tuple[float, int, str, str]] = []
    best: dict[tuple[str, str], float] = {}
    for lk in start_lines:
        state = (origin_code, lk)
        best[state] = 0.0
        heapq.heappush(pq, (0.0, 0, origin_code, lk))

    while pq:
        cost, xfers, st, lk = heapq.heappop(pq)
        if st == dest_code:
            # Add ~2.5 min typical platform wait
            return {"minutes": max(3, round(cost + 2.5)), "transfers": xfers}
        if cost > best.get((st, lk), 1e9):
            continue
        for (nxt_st, nxt_lk), w, is_xfer in _MTR_GRAPH.get((st, lk), []):
            nc = cost + w
            if nc < best.get((nxt_st, nxt_lk), 1e9):
                best[(nxt_st, nxt_lk)] = nc
                heapq.heappush(pq, (nc, xfers + is_xfer, nxt_st, nxt_lk))
    return None


# Official 18 Hospital Authority Public A&E Hospitals
HOSPITALS_META: list[dict[str, Any]] = [
    {"code": "PYN", "nameTc": "東區尤德夫人那打素醫院", "nameEn": "Pamela Youde Nethersole Eastern Hospital", "region": "hk", "districtTc": "東區（柴灣）", "lat": 22.26918, "lng": 114.23643, "requiresFerry": False, "tel": "2595 6111"},
    {"code": "QMH", "nameTc": "瑪麗醫院", "nameEn": "Queen Mary Hospital", "region": "hk", "districtTc": "南區（薄扶林）", "lat": 22.2704, "lng": 114.13117, "requiresFerry": False, "tel": "2255 3838"},
    {"code": "RH", "nameTc": "律敦治醫院", "nameEn": "Ruttonjee Hospital", "region": "hk", "districtTc": "灣仔區", "lat": 22.275909, "lng": 114.17529, "requiresFerry": False, "tel": "2291 2000"},
    {"code": "CMC", "nameTc": "明愛醫院", "nameEn": "Caritas Medical Centre", "region": "kln", "districtTc": "深水埗區", "lat": 22.340629, "lng": 114.15231, "requiresFerry": False, "tel": "3408 5678"},
    {"code": "KWH", "nameTc": "廣華醫院", "nameEn": "Kwong Wah Hospital", "region": "kln", "districtTc": "油尖旺區（油麻地）", "lat": 22.31429, "lng": 114.1721, "requiresFerry": False, "tel": "2332 2311"},
    {"code": "QEH", "nameTc": "伊利沙伯醫院", "nameEn": "Queen Elizabeth Hospital", "region": "kln", "districtTc": "油尖旺區（京士柏）", "lat": 22.30886, "lng": 114.17519, "requiresFerry": False, "tel": "3506 8888"},
    {"code": "UCH", "nameTc": "基督教聯合醫院", "nameEn": "United Christian Hospital", "region": "kln", "districtTc": "觀塘區", "lat": 22.322291, "lng": 114.2279, "requiresFerry": False, "tel": "2379 9611"},
    {"code": "AHN", "nameTc": "雅麗氏何妙齡那打素醫院", "nameEn": "Alice Ho Miu Ling Nethersole Hospital", "region": "nt", "districtTc": "大埔區", "lat": 22.458696, "lng": 114.17479, "requiresFerry": False, "tel": "2689 2000"},
    {"code": "NDH", "nameTc": "北區醫院", "nameEn": "North District Hospital", "region": "nt", "districtTc": "北區（上水）", "lat": 22.496832, "lng": 114.12456, "requiresFerry": False, "tel": "2683 8888"},
    {"code": "NLT", "nameTc": "北大嶼山醫院", "nameEn": "North Lantau Hospital", "region": "nt", "districtTc": "離島區（東涌）", "lat": 22.282571, "lng": 113.93914, "requiresFerry": False, "tel": "3467 7000"},
    {"code": "POH", "nameTc": "博愛醫院", "nameEn": "Pok Oi Hospital", "region": "nt", "districtTc": "元朗區", "lat": 22.44523, "lng": 114.04159, "requiresFerry": False, "tel": "2486 8000"},
    {"code": "PWH", "nameTc": "威爾斯親王醫院", "nameEn": "Prince of Wales Hospital", "region": "nt", "districtTc": "沙田區", "lat": 22.379939, "lng": 114.20129, "requiresFerry": False, "tel": "3505 2211"},
    {"code": "PMH", "nameTc": "瑪嘉烈醫院", "nameEn": "Princess Margaret Hospital", "region": "nt", "districtTc": "葵青區（葵涌）", "lat": 22.340057, "lng": 114.1347, "requiresFerry": False, "tel": "2990 1111"},
    {"code": "SJH", "nameTc": "長洲醫院", "nameEn": "St John Hospital", "region": "nt", "districtTc": "離島區（長洲）", "lat": 22.208059, "lng": 114.03151, "requiresFerry": True, "tel": "2986 2100"},
    {"code": "TSH", "nameTc": "天水圍醫院", "nameEn": "Tin Shui Wai Hospital", "region": "nt", "districtTc": "元朗區（天水圍）", "lat": 22.458704, "lng": 113.99585, "requiresFerry": False, "tel": "3513 5000"},
    {"code": "TKO", "nameTc": "將軍澳醫院", "nameEn": "Tseung Kwan O Hospital", "region": "nt", "districtTc": "西貢區（將軍澳）", "lat": 22.317964, "lng": 114.27021, "requiresFerry": False, "tel": "2208 0111"},
    {"code": "TMH", "nameTc": "屯門醫院", "nameEn": "Tuen Mun Hospital", "region": "nt", "districtTc": "屯門區", "lat": 22.40708, "lng": 113.97621, "requiresFerry": False, "tel": "2468 5111"},
    {"code": "YCH", "nameTc": "仁濟醫院", "nameEn": "Yan Chai Hospital", "region": "nt", "districtTc": "荃灣區", "lat": 22.369548, "lng": 114.11956, "requiresFerry": False, "tel": "2417 8383"},
]

HOSPITAL_BY_TC = {h["nameTc"]: h for h in HOSPITALS_META}


def _is_on_cheung_chau(lat: float, lng: float) -> bool:
    return haversine_km(lat, lng, 22.2089, 114.0282) < 3.2


def _is_on_hk_island(lat: float, lng: float) -> bool:
    return lat < 22.296 and 114.11 < lng < 114.268


def _is_on_lantau(lat: float, lng: float) -> bool:
    return lng < 114.025 and lat < 22.33


def estimate_drive_to_hospital(lat: float, lng: float, hosp: dict[str, Any]) -> dict[str, Any]:
    dist_km = haversine_km(lat, lng, hosp["lat"], hosp["lng"])
    user_on_cc = _is_on_cheung_chau(lat, lng)

    if hosp["requiresFerry"]:
        if user_on_cc:
            mins = max(4, round(dist_km * 12 + 3))
            return {"distance_km": round(dist_km, 2), "drive_min": mins, "cross_harbour": False, "ferry_required": False}
        to_central = haversine_km(lat, lng, 22.2869, 114.1578)
        mins = round(to_central * 2.6 + 8) + 60
        return {"distance_km": round(dist_km, 2), "drive_min": mins, "cross_harbour": False, "ferry_required": True}

    road_km = dist_km * 1.32 + 0.6
    avg_speed = min(46.0, 24.0 + dist_km * 1.05)
    mins = (road_km / avg_speed) * 60.0 + 4.0
    cross_harbour = _is_on_hk_island(lat, lng) != (hosp["region"] == "hk")
    if cross_harbour:
        mins += 12.0
    if _is_on_lantau(lat, lng) != (hosp["code"] == "NLT"):
        mins += 5.0
    if user_on_cc:
        mins += 55.0
    return {
        "distance_km": round(dist_km, 2),
        "drive_min": max(5, round(mins)),
        "cross_harbour": cross_harbour,
        "ferry_required": user_on_cc,
    }


# Official EDB 18-district SSPA secondary school net mapping derived from POA primary net code
POA_TO_SECONDARY_NET: dict[str, tuple[str, str]] = {
    "11": ("HK1", "中西區"),
    "12": ("HK2", "灣仔區"),
    "14": ("HK3", "東區"),
    "16": ("HK3", "東區"),
    "18": ("HK4", "南區"),
    "31": ("KL1", "油尖旺區"),
    "32": ("KL1", "油尖旺區"),
    "34": ("KL3", "九龍城區"),
    "35": ("KL3", "九龍城區"),
    "40": ("KL2", "深水埗區"),
    "41": ("KL3", "九龍城區"),
    "43": ("KL4", "黃大仙區"),
    "45": ("KL4", "黃大仙區"),
    "46": ("KL5", "觀塘區"),
    "48": ("KL5", "觀塘區"),
    "62": ("NT2", "荃灣區"),
    "64": ("NT1", "葵青區"),
    "65": ("NT1", "葵青區"),
    "66": ("NT1", "葵青區"),
    "70": ("NT3", "屯門區"),
    "71": ("NT3", "屯門區"),
    "72": ("NT4", "元朗區"),
    "73": ("NT4", "元朗區"),
    "74": ("NT4", "元朗區"),
    "80": ("NT5", "北區"),
    "81": ("NT5", "北區"),
    "83": ("NT5", "北區"),
    "84": ("NT6", "大埔區"),
    "88": ("NT7", "沙田區"),
    "89": ("NT7", "沙田區"),
    "91": ("NT7", "沙田區"),
    "95": ("NT8", "西貢區"),
    "96": ("NT9", "離島區"),
    "97": ("NT9", "離島區"),
    "98": ("NT9", "離島區"),
    "99": ("NT9", "離島區"),
}


def get_secondary_school_net(poa_code: str | None) -> dict[str, str] | None:
    if not poa_code:
        return None
    code = str(poa_code).strip()
    hit = POA_TO_SECONDARY_NET.get(code)
    if not hit:
        return None
    return {"code": hit[0], "district_tc": hit[1]}


def check_airport_flight_path(lat: float, lng: float) -> dict[str, Any]:
    """
    Transparent geometric estimate of proximity to HKIA Runway 07/25 primary
    approach/departure corridors (East-Northeast toward Ma Wan / Tsing Yi / Tsuen Wan
    and West-Southwest over Lantau waters). Explicitly an estimate, not official noise contour.
    """
    # HKIA runway center roughly (22.3089, 113.9145), heading ~074 / 254 deg
    air_lat, air_lng = 22.3089, 113.9145
    # Convert delta to local km
    dx_km = (lng - air_lng) * 102.9
    dy_km = (lat - air_lat) * 111.3
    # Project onto 074-deg runway axis (east-northeast unit vector)
    theta = math.radians(16.0)
    along = dx_km * math.cos(theta) + dy_km * math.sin(theta)
    cross = abs(-dx_km * math.sin(theta) + dy_km * math.cos(theta))

    if 0.0 <= along <= 18.0 and cross <= 2.2:
        return {
            "near_corridor": True,
            "note_tc": "估算位於香港國際機場 07/25 跑道東面主要起降航道一帶（如東涌／馬灣／青衣／深井），留意飛機經過聲響（估算，非官方噪音等值線）。",
        }
    if 18.0 < along <= 27.0 and cross <= 3.0:
        return {
            "near_corridor": True,
            "note_tc": "估算位於機場航道延伸區域（如荃灣／葵涌一帶），個別風向時或有高空航班經過聲響（估算）。",
        }
    if -14.0 <= along < 0.0 and cross <= 2.2:
        return {
            "near_corridor": True,
            "note_tc": "估算靠近機場西面起降航道（大嶼山北／西北水域一帶，估算）。",
        }
    return {
        "near_corridor": False,
        "note_tc": "遠離機場跑道主要起降航道走廊（估算）。",
    }


# 12 Licensed Hong Kong Private Hospitals (with 24-hour outpatient clinic flags)
HK_PRIVATE_HOSPITALS: list[dict[str, Any]] = [
    {"code": "HKSH", "nameTc": "養和醫院", "region": "hk", "districtTc": "灣仔區（跑馬地）", "lat": 22.2690, "lng": 114.1833, "requiresFerry": False, "has_24h": True},
    {"code": "GHK", "nameTc": "港怡醫院", "region": "hk", "districtTc": "南區（黃竹坑）", "lat": 22.2519, "lng": 114.1763, "requiresFerry": False, "has_24h": True},
    {"code": "SPH", "nameTc": "聖保祿醫院", "region": "hk", "districtTc": "灣仔區（銅鑼灣）", "lat": 22.2788, "lng": 114.1886, "requiresFerry": False, "has_24h": True},
    {"code": "CH", "nameTc": "嘉諾撒醫院", "region": "hk", "districtTc": "中西區（半山）", "lat": 22.2768, "lng": 114.1544, "requiresFerry": False, "has_24h": True},
    {"code": "HKAH_SR", "nameTc": "香港港安醫院—司徒拔道", "region": "hk", "districtTc": "灣仔區（司徒拔道）", "lat": 22.2644, "lng": 114.1818, "requiresFerry": False, "has_24h": True},
    {"code": "HKAH_TW", "nameTc": "香港港安醫院—荃灣", "region": "nt", "districtTc": "荃灣區", "lat": 22.3752, "lng": 114.1041, "requiresFerry": False, "has_24h": True},
    {"code": "STH", "nameTc": "聖德肋撒醫院", "region": "kln", "districtTc": "九龍城區", "lat": 22.3266, "lng": 114.1852, "requiresFerry": False, "has_24h": True},
    {"code": "HKBH", "nameTc": "香港浸信會醫院", "region": "kln", "districtTc": "九龍城區（九龍塘）", "lat": 22.3401, "lng": 114.1795, "requiresFerry": False, "has_24h": True},
    {"code": "UH", "nameTc": "仁安醫院", "region": "nt", "districtTc": "沙田區（大圍）", "lat": 22.3646, "lng": 114.1743, "requiresFerry": False, "has_24h": True},
    {"code": "CUHKMC", "nameTc": "香港中文大學醫院", "region": "nt", "districtTc": "沙田區（馬料水）", "lat": 22.4119, "lng": 114.2121, "requiresFerry": False, "has_24h": True},
    {"code": "MIH", "nameTc": "明德國際醫院", "region": "hk", "districtTc": "中西區（山頂）", "lat": 22.2607, "lng": 114.1503, "requiresFerry": False, "has_24h": True},
    {"code": "PBH", "nameTc": "寶血醫院（明愛）", "region": "kln", "districtTc": "深水埗區", "lat": 22.3340, "lng": 114.1636, "requiresFerry": False, "has_24h": False},
]
