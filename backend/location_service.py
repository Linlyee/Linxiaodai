"""Deep location, geocoding, reverse-geocoding, and IP auto-location module for Linxiaodai.

Design goals (zero-config, works out of the box for non-technical beginners in China):
1. Pure Python stdlib (`urllib.request`, `json`, `math`) — no extra dependencies required.
2. Exact WGS-84 -> GCJ-02 coordinate conversion so Browser GPS & OSM/Photon match Meituan H5.
3. Fast domestic China IP auto-detection (QQ ip2city -> PConline -> fallback) for desktop PCs.
4. Fast Meituan public reverse-geocoding (`apimobile.meituan.com/group/v1/city/latlng/...`)
   returning readable Chinese street/landmark labels AND exact official Meituan `cityId`
   for EVERY prefecture-level city in China (not just 18 hardcoded cities).
5. Nationwide POI search autocomplete & address geocoding combining:
   - Optional Amap (`AMAP_WEB_KEY`) if configured
   - Instant local presets & 120+ Chinese cities index (0ms)
   - Photon CN live search (`bbox=73.5,18.0,135.1,53.6`, converted WGS-84 -> GCJ-02)
   - Explicit city-prefix extraction FIRST so `"上海南京西路"` or `"武汉市朝阳路"` NEVER
     collides with unrelated district/city substrings.
   - Explicit `resolved: bool` flag so unknown addresses NEVER silently reuse Beijing Guomao.
"""

from __future__ import annotations

import json
import math
import os
import re
import time
import urllib.parse
import urllib.request
from typing import Any

_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9",
}

# Generic placeholder labels sent by GPS buttons that must be expanded into real addresses
GENERIC_GPS_LABELS = {
    "",
    "当前定位",
    "当前 gps 定位",
    "当前gps定位",
    "自动定位",
    "gps定位",
    "gps 定位",
    "我的位置",
    "定位中",
    "未知位置",
}

# Curated high-frequency business district presets (exact GCJ-02 coordinates)
PRESET_LOCATIONS: list[dict[str, Any]] = [
    {"label": "北京 · 国贸CBD", "city": "北京市", "district": "朝阳区", "address": "北京市朝阳区国贸三期", "lat": 39.9087, "lng": 116.4586, "cityId": 1},
    {"label": "北京 · 中关村", "city": "北京市", "district": "海淀区", "address": "北京市海淀区中关村大街", "lat": 39.9834, "lng": 116.3168, "cityId": 1},
    {"label": "上海 · 人民广场", "city": "上海市", "district": "黄浦区", "address": "上海市黄浦区人民广场", "lat": 31.2304, "lng": 121.4737, "cityId": 10},
    {"label": "上海 · 陆家嘴", "city": "上海市", "district": "浦东新区", "address": "上海市浦东新区陆家嘴环路", "lat": 31.2397, "lng": 121.4998, "cityId": 10},
    {"label": "深圳 · 南山科技园", "city": "深圳市", "district": "南山区", "address": "深圳市南山区科技园", "lat": 22.5405, "lng": 113.9490, "cityId": 30},
    {"label": "广州 · 珠江新城", "city": "广州市", "district": "天河区", "address": "广州市天河区珠江新城", "lat": 23.1190, "lng": 113.3212, "cityId": 20},
    {"label": "杭州 · 西湖武林", "city": "杭州市", "district": "拱墅区", "address": "杭州市拱墅区武林广场", "lat": 30.2715, "lng": 120.1636, "cityId": 50},
    {"label": "成都 · 春熙路太古里", "city": "成都市", "district": "锦江区", "address": "成都市锦江区春熙路太古里", "lat": 30.6540, "lng": 104.0815, "cityId": 59},
    {"label": "南京 · 新街口", "city": "南京市", "district": "秦淮区", "address": "南京市秦淮区新街口", "lat": 32.0418, "lng": 118.7841, "cityId": 55},
    {"label": "武汉 · 光谷广场", "city": "武汉市", "district": "洪山区", "address": "武汉市洪山区光谷广场", "lat": 30.5059, "lng": 114.4009, "cityId": 57},
]

# Expanded nationwide Chinese city directory: short_name -> (cityId, lat, lng, full_name)
# Meituan `city/latlng` API still refines exact `cityId` dynamically for all 340+ cities.
CHINA_CITIES: dict[str, tuple[int, float, float, str]] = {
    "北京": (1, 39.9087, 116.4586, "北京市"),
    "上海": (10, 31.2304, 121.4737, "上海市"),
    "广州": (20, 23.1291, 113.2644, "广州市"),
    "深圳": (30, 22.5431, 114.0579, "深圳市"),
    "天津": (40, 39.0842, 117.2010, "天津市"),
    "西安": (42, 34.3416, 108.9398, "西安市"),
    "重庆": (45, 29.5630, 106.5516, "重庆市"),
    "杭州": (50, 30.2741, 120.1551, "杭州市"),
    "宁波": (51, 29.8683, 121.5440, "宁波市"),
    "无锡": (52, 31.4912, 120.3119, "无锡市"),
    "南京": (55, 32.0603, 118.7969, "南京市"),
    "合肥": (56, 31.8206, 117.2272, "合肥市"),
    "武汉": (57, 30.5928, 114.3055, "武汉市"),
    "成都": (59, 30.6574, 104.0658, "成都市"),
    "青岛": (60, 36.0671, 120.3826, "青岛市"),
    "厦门": (62, 24.4798, 118.0894, "厦门市"),
    "大连": (65, 38.9140, 121.6147, "大连市"),
    "沈阳": (66, 41.8057, 123.4315, "沈阳市"),
    "长沙": (70, 28.2282, 112.9388, "长沙市"),
    "郑州": (73, 34.7466, 113.6254, "郑州市"),
    "石家庄": (76, 38.0428, 114.5149, "石家庄市"),
    "苏州": (80, 31.2989, 120.5853, "苏州市"),
    "南昌": (83, 28.6829, 115.8582, "南昌市"),
    "福州": (44, 26.0745, 119.2965, "福州市"),
    "济南": (96, 36.6512, 117.1201, "济南市"),
    "哈尔滨": (105, 45.8038, 126.5350, "哈尔滨市"),
    "长春": (116, 43.8171, 125.3235, "长春市"),
    "昆明": (114, 24.8801, 102.8329, "昆明市"),
    "贵阳": (107, 26.6470, 106.6302, "贵阳市"),
    "南宁": (99, 22.8170, 108.3665, "南宁市"),
    "太原": (101, 37.8706, 112.5489, "太原市"),
    "佛山": (92, 23.0215, 113.1214, "佛山市"),
    "东莞": (91, 23.0207, 113.7518, "东莞市"),
    "珠海": (108, 22.2710, 113.5767, "珠海市"),
    "中山": (113, 22.5176, 113.3928, "中山市"),
    "惠州": (197, 23.1118, 114.4162, "惠州市"),
    "汕头": (187, 23.3541, 116.6820, "汕头市"),
    "湛江": (194, 21.2707, 110.3594, "湛江市"),
    "江门": (193, 22.5787, 113.0819, "江门市"),
    "常州": (89, 31.8107, 119.9741, "常州市"),
    "南通": (82, 31.9802, 120.8943, "南通市"),
    "徐州": (119, 34.2044, 117.2859, "徐州市"),
    "扬州": (120, 32.3942, 119.4129, "扬州市"),
    "镇江": (122, 32.1879, 119.4258, "镇江市"),
    "泰州": (123, 32.4558, 119.9231, "泰州市"),
    "盐城": (124, 33.3474, 120.1636, "盐城市"),
    "连云港": (125, 34.5967, 119.2216, "连云港市"),
    "淮安": (126, 33.6104, 119.0153, "淮安市"),
    "温州": (112, 27.9943, 120.6994, "温州市"),
    "嘉兴": (185, 30.7461, 120.7555, "嘉兴市"),
    "绍兴": (186, 30.0303, 120.5802, "绍兴市"),
    "金华": (188, 29.0791, 119.6474, "金华市"),
    "台州": (189, 28.6564, 121.4208, "台州市"),
    "湖州": (190, 30.8943, 120.0868, "湖州市"),
    "泉州": (110, 24.8741, 118.6757, "泉州市"),
    "漳州": (210, 24.5130, 117.6471, "漳州市"),
    "莆田": (211, 25.4541, 119.0078, "莆田市"),
    "烟台": (104, 37.4638, 121.4479, "烟台市"),
    "潍坊": (145, 36.7069, 119.1618, "潍坊市"),
    "临沂": (146, 35.1047, 118.3564, "临沂市"),
    "淄博": (147, 36.8135, 118.0550, "淄博市"),
    "威海": (148, 37.5131, 122.1204, "威海市"),
    "济宁": (149, 35.4149, 116.5871, "济宁市"),
    "海口": (94, 20.0440, 110.1983, "海口市"),
    "三亚": (121, 18.2528, 109.5119, "三亚市"),
    "兰州": (361, 36.0611, 103.8343, "兰州市"),
    "乌鲁木齐": (387, 43.8256, 87.6168, "乌鲁木齐市"),
    "呼和浩特": (356, 40.8426, 111.7492, "呼和浩特市"),
    "银川": (360, 38.4872, 106.2309, "银川市"),
    "西宁": (359, 36.6171, 101.7782, "西宁市"),
    "拉萨": (358, 29.6500, 91.1000, "拉萨市"),
    "洛阳": (279, 34.6197, 112.4540, "洛阳市"),
    "保定": (84, 38.8739, 115.4646, "保定市"),
    "唐山": (121, 39.6309, 118.1802, "唐山市"),
    "廊坊": (106, 39.5380, 116.6838, "廊坊市"),
    "邯郸": (150, 36.6256, 114.5390, "邯郸市"),
    "秦皇岛": (151, 39.9354, 119.6005, "秦皇岛市"),
    "芜湖": (102, 31.3529, 118.4329, "芜湖市"),
    "宜昌": (268, 30.6919, 111.2865, "宜昌市"),
    "襄阳": (269, 32.0090, 112.1224, "襄阳市"),
    "荆州": (270, 30.3352, 112.2397, "荆州市"),
    "株洲": (260, 27.8274, 113.1338, "株洲市"),
    "湘潭": (261, 27.8297, 112.9440, "湘潭市"),
    "衡阳": (262, 26.8938, 112.5720, "衡阳市"),
    "岳阳": (263, 29.3571, 113.1289, "岳阳市"),
    "桂林": (93, 25.2736, 110.2902, "桂林市"),
    "柳州": (237, 24.3255, 109.4159, "柳州市"),
    "绵阳": (298, 31.4675, 104.6791, "绵阳市"),
    "宜宾": (299, 28.7518, 104.6434, "宜宾市"),
    "泸州": (300, 28.8718, 105.4423, "泸州市"),
    "遵义": (305, 27.7257, 106.9274, "遵义市"),
    "赣州": (245, 25.8318, 114.9336, "赣州市"),
    "九江": (246, 29.7051, 115.9998, "九江市"),
    "咸阳": (330, 34.3296, 108.7090, "咸阳市"),
    "宝鸡": (331, 34.3620, 107.2375, "宝鸡市"),
    "包头": (140, 40.6574, 109.8404, "包头市"),
    "鞍山": (141, 41.1085, 122.9946, "鞍山市"),
    "吉林": (142, 43.8379, 126.5496, "吉林市"),
    "大庆": (143, 46.5893, 125.1046, "大庆市"),
    "大同": (144, 40.0768, 113.3001, "大同市"),
    "开封": (280, 34.7972, 114.3076, "开封市"),
    "新乡": (281, 35.3030, 113.9268, "新乡市"),
    "南阳": (282, 32.9906, 112.5283, "南阳市"),
}

# Well-known districts mapped to (city_short, lat, lng, full_label) — ONLY matched when no other city is explicit
_FAMOUS_DISTRICTS: dict[str, tuple[str, float, float, str]] = {
    "国贸": ("北京", 39.9087, 116.4586, "北京市朝阳区国贸CBD"),
    "三里屯": ("北京", 39.9342, 116.4540, "北京市朝阳区三里屯"),
    "望京": ("北京", 39.9968, 116.4704, "北京市朝阳区望京"),
    "中关村": ("北京", 39.9834, 116.3168, "北京市海淀区中关村"),
    "五道口": ("北京", 39.9929, 116.3378, "北京市海淀区五道口"),
    "陆家嘴": ("上海", 31.2397, 121.4998, "上海市浦东新区陆家嘴"),
    "人民广场": ("上海", 31.2304, 121.4737, "上海市黄浦区人民广场"),
    "静安寺": ("上海", 31.2235, 121.4453, "上海市静安区静安寺"),
    "徐家汇": ("上海", 31.1945, 121.4368, "上海市徐汇区徐家汇"),
    "五角场": ("上海", 31.3002, 121.5142, "上海市杨浦区五角场"),
    "珠江新城": ("广州", 23.1190, 113.3212, "广州市天河区珠江新城"),
    "体育西": ("广州", 23.1318, 113.3218, "广州市天河区体育西路"),
    "南山科技园": ("深圳", 22.5405, 113.9490, "深圳市南山区科技园"),
    "车公庙": ("深圳", 22.5364, 114.0273, "深圳市福田区车公庙"),
    "海岸城": ("深圳", 22.5169, 113.9372, "深圳市南山区海岸城"),
    "武林广场": ("杭州", 30.2715, 120.1636, "杭州市拱墅区武林广场"),
    "未来科技城": ("杭州", 30.2804, 120.0088, "杭州市余杭区未来科技城"),
    "春熙路": ("成都", 30.6540, 104.0815, "成都市锦江区春熙路"),
    "太古里": ("成都", 30.6542, 104.0825, "成都市锦江区太古里"),
    "新街口": ("南京", 32.0418, 118.7841, "南京市秦淮区新街口"),
    "光谷广场": ("武汉", 30.5059, 114.4009, "武汉市洪山区光谷广场"),
    "光谷": ("武汉", 30.5059, 114.4009, "武汉市洪山区光谷"),
    "街道口": ("武汉", 30.5284, 114.3547, "武汉市洪山区街道口"),
    "汉街": ("武汉", 30.5567, 114.3372, "武汉市武昌区楚河汉街"),
    "解放碑": ("重庆", 29.5572, 106.5770, "重庆市渝中区解放碑"),
    "观音桥": ("重庆", 29.5754, 106.5332, "重庆市江北区观音桥"),
    "五一广场": ("长沙", 28.1955, 112.9765, "长沙市芙蓉区五一广场"),
    "松山湖": ("东莞", 22.9316, 113.8891, "东莞市松山湖园区"),
}

# Simple TTL caches to avoid redundant network calls
_IP_CACHE: dict[str, Any] = {"ts": 0.0, "data": None}
_REGEO_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_SEARCH_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}
_TTL_SECONDS = 900.0  # 15 minutes


def is_generic_gps_label(label: str | None) -> bool:
    """Return True if label is empty or a generic GPS placeholder like '当前 GPS 定位'."""
    raw = (label or "").strip().lower()
    if raw in GENERIC_GPS_LABELS:
        return True
    collapsed = re.sub(r"\s+", "", raw)
    return collapsed in {"", "当前定位", "当前gps定位", "自动定位", "gps定位", "我的位置"}


def _out_of_china(lat: float, lng: float) -> bool:
    return not (72.004 <= lng <= 137.8347 and 0.8293 <= lat <= 55.8271)


def _transform_lat(x: float, y: float) -> float:
    ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * math.sqrt(abs(x))
    ret += (20.0 * math.sin(6.0 * x * math.pi) + 20.0 * math.sin(2.0 * x * math.pi)) * 2.0 / 3.0
    ret += (20.0 * math.sin(y * math.pi) + 40.0 * math.sin(y / 3.0 * math.pi)) * 2.0 / 3.0
    ret += (160.0 * math.sin(y / 12.0 * math.pi) + 320.0 * math.sin(y * math.pi / 30.0)) * 2.0 / 3.0
    return ret


def _transform_lng(x: float, y: float) -> float:
    ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * math.sqrt(abs(x))
    ret += (20.0 * math.sin(6.0 * x * math.pi) + 20.0 * math.sin(2.0 * x * math.pi)) * 2.0 / 3.0
    ret += (20.0 * math.sin(x * math.pi) + 40.0 * math.sin(x / 3.0 * math.pi)) * 2.0 / 3.0
    ret += (150.0 * math.sin(x / 12.0 * math.pi) + 300.0 * math.sin(x / 30.0 * math.pi)) * 2.0 / 3.0
    return ret


def wgs84_to_gcj02(lat: float, lng: float) -> tuple[float, float]:
    """Convert WGS-84 (Browser GPS / OSM / Photon) coordinates to GCJ-02 (Meituan / Amap)."""
    if _out_of_china(lat, lng):
        return round(lat, 6), round(lng, 6)
    a = 6378245.0
    ee = 0.00669342162296594323
    dlat = _transform_lat(lng - 105.0, lat - 35.0)
    dlng = _transform_lng(lng - 105.0, lat - 35.0)
    radlat = lat / 180.0 * math.pi
    magic = math.sin(radlat)
    magic = 1.0 - ee * magic * magic
    sqrtmagic = math.sqrt(magic)
    dlat = (dlat * 180.0) / ((a * (1.0 - ee)) / (magic * sqrtmagic) * math.pi)
    dlng = (dlng * 180.0) / (a / sqrtmagic * math.cos(radlat) * math.pi)
    return round(lat + dlat, 6), round(lng + dlng, 6)


def normalize_city_short(city: str | None) -> str:
    """Normalize '杭州市' / '杭州' -> '杭州'."""
    text = (city or "").strip()
    for suffix in ("特别行政区", "自治州", "地区", "市"):
        if text.endswith(suffix) and len(text) > len(suffix) + 1:
            text = text[: -len(suffix)]
            break
    return text


def extract_explicit_city(address: str | None) -> str:
    """Extract an explicitly mentioned Chinese city from an address without false district collisions.

    Prioritizes:
    1. Leading city prefix (`上海市南京西路` -> `上海`, NOT `南京`; `武汉市朝阳路` -> `武汉`, NOT `朝阳`).
    2. Explicit `<city>市` match (`广东东莞市松山湖` -> `东莞`).
    3. Known city name NOT preceded by road/district markers when unambiguous.
    """
    text = (address or "").strip()
    if not text:
        return ""

    # Strip optional province prefix for leading-city check
    trimmed = re.sub(
        r"^(?:中国)?(?:北京市|上海市|天津市|重庆市|(?:[\u4e00-\u9fa5]{2,4})(?:省|自治区))",
        "",
        text,
    )
    # Check direct municipality at very start first
    for muni in ("北京", "上海", "天津", "重庆"):
        if text.startswith(muni):
            return muni

    # Sort city names longest-first so '石家庄' beats '石家', '哈尔滨' beats shorter substrings
    city_names = sorted(CHINA_CITIES.keys(), key=len, reverse=True)

    # Pass 1: exact start match on full text or province-stripped text
    for name in city_names:
        if text.startswith(name) or (trimmed and trimmed.startswith(name)):
            return name

    # Pass 2: explicit `<name>市` anywhere in string (e.g. "广东省东莞市松山湖")
    for name in city_names:
        if f"{name}市" in text:
            return name

    # Pass 3: standalone city token (not followed by 路/街/道/大道/广场/西路/东路/南路/北路)
    for name in city_names:
        m = re.search(rf"{re.escape(name)}(?![东西南北]?[路径街巷道]|大道|广场|大厦|小区|公园|地铁)", text)
        if m:
            return name

    return ""


def nearest_known_city(lat: float, lng: float) -> tuple[int, str, str]:
    """Return `(cityId, short_name, full_name)` for the nearest city in CHINA_CITIES."""
    best_dist = float("inf")
    best_short = "北京"
    best_meta = CHINA_CITIES["北京"]
    for short, meta in CHINA_CITIES.items():
        d = (lat - meta[1]) ** 2 + (lng - meta[2]) ** 2
        if d < best_dist:
            best_dist = d
            best_short = short
            best_meta = meta
    return best_meta[0], best_short, best_meta[3]


def _http_get_json(url: str, timeout: float = 4.5, encoding: str = "utf-8") -> Any:
    req = urllib.request.Request(url, headers=_HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        try:
            text = raw.decode(encoding)
        except Exception:
            text = raw.decode("gbk", errors="replace")
        return json.loads(text.strip())


def reverse_geocode(
    lat: float,
    lng: float,
    coord_type: str = "gcj02",
    timeout: float = 4.0,
) -> dict[str, Any]:
    """Resolve `(lat, lng)` into readable Chinese address, district, city, and Meituan `cityId`.

    Uses Meituan's official public `city/latlng` endpoint first (~150ms across all of China),
    then BigDataCloud (`localityLanguage=zh`), then local 100+ Chinese cities table.
    """
    gcj_lat, gcj_lng = wgs84_to_gcj02(lat, lng) if coord_type.lower() == "wgs84" else (round(lat, 6), round(lng, 6))
    cache_key = f"{gcj_lat:.4f},{gcj_lng:.4f}"
    now = time.time()
    cached = _REGEO_CACHE.get(cache_key)
    if cached and now - cached[0] < _TTL_SECONDS:
        return dict(cached[1])

    # 1. Meituan public reverse-geocode API (~125-170ms, exact cityId + street/landmark!)
    try:
        url = f"https://apimobile.meituan.com/group/v1/city/latlng/{gcj_lat},{gcj_lng}?tag=0"
        payload = _http_get_json(url, timeout=timeout)
        data = payload.get("data") if isinstance(payload, dict) else None
        if isinstance(data, dict) and data.get("city"):
            city_short = normalize_city_short(str(data.get("city") or ""))
            city_full = city_short if city_short.endswith("市") else f"{city_short}市"
            province = str(data.get("province") or "").strip()
            district = str(data.get("district") or "").strip()
            area_name = str(data.get("areaName") or "").strip()
            detail = str(data.get("detail") or "").strip()
            city_id = int(data.get("id") or 0) or CHINA_CITIES.get(city_short, (1, 0, 0, city_full))[0]

            # Build clean, concise, human-readable Chinese address
            prefix = city_full
            if district and district not in prefix:
                prefix = f"{prefix}{district}"
            landmark = detail or area_name
            if landmark and landmark not in prefix:
                formatted = f"{prefix} · {landmark}"
            else:
                formatted = prefix

            result = {
                "ok": True,
                "lat": gcj_lat,
                "lng": gcj_lng,
                "province": province,
                "city": city_full,
                "cityShort": city_short,
                "cityId": city_id,
                "district": district,
                "areaName": area_name,
                "detail": detail,
                "address": formatted,
                "source": "meituan_rgeo",
            }
            _REGEO_CACHE[cache_key] = (now, result)
            return dict(result)
    except Exception:
        pass

    # 2. BigDataCloud Chinese reverse geocode fallback
    try:
        url = (
            "https://api.bigdatacloud.net/data/reverse-geocode-client"
            f"?latitude={gcj_lat}&longitude={gcj_lng}&localityLanguage=zh"
        )
        data = _http_get_json(url, timeout=timeout)
        if isinstance(data, dict) and (data.get("city") or data.get("principalSubdivision")):
            province = str(data.get("principalSubdivision") or "").strip()
            city_raw = str(data.get("city") or province).strip()
            district = str(data.get("locality") or "").strip()
            city_short = normalize_city_short(city_raw)
            city_full = city_short if city_short.endswith("市") else f"{city_short}市"
            city_id = CHINA_CITIES.get(city_short, nearest_known_city(gcj_lat, gcj_lng))[0]
            formatted = f"{city_full}{district}" if district and district != city_full else city_full
            result = {
                "ok": True,
                "lat": gcj_lat,
                "lng": gcj_lng,
                "province": province,
                "city": city_full,
                "cityShort": city_short,
                "cityId": city_id,
                "district": district,
                "areaName": district,
                "detail": "",
                "address": formatted,
                "source": "bigdatacloud",
            }
            _REGEO_CACHE[cache_key] = (now, result)
            return dict(result)
    except Exception:
        pass

    # 3. Offline fallback against expanded 100+ Chinese cities table
    city_id, city_short, city_full = nearest_known_city(gcj_lat, gcj_lng)
    result = {
        "ok": True,
        "lat": gcj_lat,
        "lng": gcj_lng,
        "province": "",
        "city": city_full,
        "cityShort": city_short,
        "cityId": city_id,
        "district": "",
        "areaName": "",
        "detail": "",
        "address": f"{city_full}附近",
        "source": "offline_nearest",
    }
    _REGEO_CACHE[cache_key] = (now, result)
    return dict(result)


def detect_location_by_ip(timeout: float = 4.0, force_refresh: bool = False) -> dict[str, Any]:
    """Detect user's current Chinese city via fast domestic IP APIs (no proxy distortion).

    Provider chain:
    1. QQ `https://r.inews.qq.com/api/ip2city` (~140ms, domestic China route)
    2. PConline `https://whois.pconline.com.cn/ipJson.jsp?json=true` (~180ms, domestic China route)
    """
    now = time.time()
    if not force_refresh and _IP_CACHE["data"] and now - float(_IP_CACHE["ts"]) < _TTL_SECONDS:
        return dict(_IP_CACHE["data"])

    province = ""
    city_raw = ""
    district = ""
    provider = ""

    # 1. QQ ip2city
    try:
        data = _http_get_json("https://r.inews.qq.com/api/ip2city", timeout=timeout)
        if isinstance(data, dict) and data.get("ret") == 0 and data.get("city"):
            country = str(data.get("country") or "")
            if not country or "中国" in country or country.upper() == "CN":
                province = str(data.get("province") or "").strip()
                city_raw = str(data.get("city") or "").strip()
                district = str(data.get("district") or "").strip()
                provider = "qq_ip"
    except Exception:
        pass

    # 2. PConline ipJson (GBK response)
    if not city_raw:
        try:
            data = _http_get_json(
                "https://whois.pconline.com.cn/ipJson.jsp?json=true",
                timeout=timeout,
                encoding="gbk",
            )
            if isinstance(data, dict) and data.get("city"):
                province = str(data.get("pro") or "").strip()
                city_raw = str(data.get("city") or "").strip()
                district = str(data.get("region") or "").strip()
                provider = "pconline_ip"
        except Exception:
            pass

    if not city_raw:
        return {
            "ok": False,
            "address": "",
            "city": "",
            "cityShort": "",
            "cityId": None,
            "district": "",
            "lat": None,
            "lng": None,
            "source": "ip_unavailable",
            "message": "暂时无法通过网络识别所在城市，请直接输入写字楼、小区或商圈名",
        }

    city_short = normalize_city_short(city_raw)
    city_full = city_short if city_short.endswith("市") else f"{city_short}市"

    lat: float | None = None
    lng: float | None = None
    city_id: int | None = None

    # Resolve coordinates: first exact lookup in CHINA_CITIES (0ms)
    if city_short in CHINA_CITIES:
        city_id, lat, lng, city_full = CHINA_CITIES[city_short]
        # If district is present (e.g. "武汉市洪山区"), try refining to district coords
        if district:
            hits = search_places(f"{city_full}{district}", city=city_short, limit=1, timeout=3.0)
            if hits and hits[0].get("lat") and hits[0].get("lng"):
                lat = float(hits[0]["lat"])
                lng = float(hits[0]["lng"])
    else:
        # Unlisted city -> resolve via Photon CN + Meituan city/latlng
        hits = search_places(f"{province}{city_full}{district}", city=city_short, limit=1, timeout=3.5)
        if hits and hits[0].get("lat") and hits[0].get("lng"):
            lat = float(hits[0]["lat"])
            lng = float(hits[0]["lng"])
            rgeo = reverse_geocode(lat, lng, coord_type="gcj02", timeout=3.0)
            city_id = int(rgeo.get("cityId") or 1)

    if lat is None or lng is None:
        return {
            "ok": False,
            "address": city_full,
            "city": city_full,
            "cityShort": city_short,
            "cityId": None,
            "district": district,
            "lat": None,
            "lng": None,
            "source": "ip_partial",
            "message": f"识别到你在{city_full}，请再输入具体小区或写字楼以精准找店",
        }

    address = f"{city_full}{district}" if district and district not in city_full else city_full
    result = {
        "ok": True,
        "address": address,
        "province": province,
        "city": city_full,
        "cityShort": city_short,
        "cityId": city_id,
        "district": district,
        "lat": round(lat, 6),
        "lng": round(lng, 6),
        "source": "ip",
        "provider": provider,
        "message": f"已按网络定位到 {address}（可输入小区或写字楼微调更精准）",
    }
    _IP_CACHE["ts"] = now
    _IP_CACHE["data"] = result
    return dict(result)


def _search_local_index(query: str, city_hint: str = "", limit: int = 6) -> list[dict[str, Any]]:
    """Instant (0ms) search over curated presets, famous districts, and 100+ Chinese cities."""
    q = query.strip()
    q_low = q.lower()
    if not q:
        return []

    explicit_city = extract_explicit_city(q) or normalize_city_short(city_hint)
    results: list[dict[str, Any]] = []
    seen_keys: set[str] = set()

    def _add(item: dict[str, Any]) -> None:
        key = f"{item['name']}|{round(item['lat'], 3)},{round(item['lng'], 3)}"
        if key not in seen_keys:
            seen_keys.add(key)
            results.append(item)

    # 1. Preset business districts
    for p in PRESET_LOCATIONS:
        haystack = f"{p['label']} {p['city']} {p['district']} {p['address']}".lower()
        p_city = normalize_city_short(p["city"])
        if explicit_city and explicit_city != p_city:
            continue
        if q_low in haystack or any(tok in haystack for tok in re.split(r"[\s·,，]+", q_low) if len(tok) >= 2 and tok != explicit_city):
            # Require either full match or meaningful overlap
            if q_low in haystack or (explicit_city and len(q) <= len(explicit_city) + 1):
                _add({
                    "name": p["label"].split("·")[-1].strip(),
                    "address": p["address"],
                    "city": p["city"],
                    "district": p["district"],
                    "lat": p["lat"],
                    "lng": p["lng"],
                    "cityId": p["cityId"],
                    "source": "preset",
                })

    # 2. Famous districts
    for d_key, (c_short, d_lat, d_lng, full_label) in _FAMOUS_DISTRICTS.items():
        if explicit_city and explicit_city != c_short:
            continue
        if d_key in q or q in d_key or q in full_label:
            c_meta = CHINA_CITIES.get(c_short, (1, d_lat, d_lng, f"{c_short}市"))
            _add({
                "name": d_key,
                "address": full_label,
                "city": c_meta[3],
                "district": "",
                "lat": d_lat,
                "lng": d_lng,
                "cityId": c_meta[0],
                "source": "district_index",
            })

    # 3. Direct city matches
    for c_short, (c_id, c_lat, c_lng, c_full) in CHINA_CITIES.items():
        if q == c_short or q == c_full or (len(q) >= 2 and (c_short.startswith(q) or c_full.startswith(q))):
            _add({
                "name": f"{c_full}市中心",
                "address": c_full,
                "city": c_full,
                "district": "",
                "lat": c_lat,
                "lng": c_lng,
                "cityId": c_id,
                "source": "city_index",
            })

    return results[:limit]


def _search_amap_if_configured(query: str, city: str = "", limit: int = 8, timeout: float = 3.5) -> list[dict[str, Any]]:
    amap_key = os.getenv("AMAP_WEB_KEY", "").strip()
    if not amap_key:
        return []
    try:
        params = {
            "key": amap_key,
            "keywords": query,
            "datatype": "all",
        }
        if city:
            params["city"] = city
        url = f"https://restapi.amap.com/v3/assistant/inputtips?{urllib.parse.urlencode(params)}"
        payload = _http_get_json(url, timeout=timeout)
        tips = payload.get("tips") if isinstance(payload, dict) else None
        if not isinstance(tips, list):
            return []
        out: list[dict[str, Any]] = []
        for tip in tips:
            if not isinstance(tip, dict):
                continue
            loc = str(tip.get("location") or "")
            if "," not in loc:
                continue
            lng_s, lat_s = loc.split(",", 1)
            try:
                lat_v, lng_v = float(lat_s), float(lng_s)
            except ValueError:
                continue
            name = str(tip.get("name") or "").strip()
            district = str(tip.get("district") or "").strip()
            addr = str(tip.get("address") or "").strip() if isinstance(tip.get("address"), str) else ""
            full_addr = f"{district}{addr or name}" if district and name not in district else (addr or name)
            out.append({
                "name": name or full_addr,
                "address": full_addr,
                "city": extract_explicit_city(district) + "市" if extract_explicit_city(district) else city,
                "district": district,
                "lat": round(lat_v, 6),
                "lng": round(lng_v, 6),
                "source": "amap",
            })
            if len(out) >= limit:
                break
        return out
    except Exception:
        return []


def _search_photon_cn(query: str, city: str = "", limit: int = 8, timeout: float = 4.5) -> list[dict[str, Any]]:
    """Query Photon OSM geocoder scoped to China bbox and convert WGS-84 -> GCJ-02."""
    q_text = query.strip()
    if not q_text:
        return []
    explicit = extract_explicit_city(q_text)
    effective_query = q_text if explicit or not city else f"{city} {q_text}"

    try:
        params = {
            "q": effective_query,
            "limit": str(min(max(limit + 3, 6), 12)),
            "bbox": "73.5,18.0,135.1,53.6",
        }
        url = f"https://photon.komoot.io/api/?{urllib.parse.urlencode(params)}"
        payload = _http_get_json(url, timeout=timeout)
        features = payload.get("features") if isinstance(payload, dict) else None
        if not isinstance(features, list):
            return []

        out: list[dict[str, Any]] = []
        seen: set[str] = set()
        for feat in features:
            if not isinstance(feat, dict):
                continue
            props = feat.get("properties") or {}
            geom = feat.get("geometry") or {}
            coords = geom.get("coordinates") or []
            if len(coords) < 2:
                continue
            try:
                wgs_lng, wgs_lat = float(coords[0]), float(coords[1])
            except (TypeError, ValueError):
                continue
            # Filter strictly inside China bounds
            if _out_of_china(wgs_lat, wgs_lng):
                continue
            cc = str(props.get("countrycode") or "").upper()
            if cc and cc not in ("CN", "HK", "MO", "TW"):
                continue

            gcj_lat, gcj_lng = wgs84_to_gcj02(wgs_lat, wgs_lng)
            name = str(props.get("name") or "").strip()
            street = str(props.get("street") or "").strip()
            housenumber = str(props.get("housenumber") or "").strip()
            district = str(props.get("district") or props.get("locality") or "").strip()
            city_name = str(props.get("city") or props.get("county") or props.get("state") or "").strip()

            # Build readable Chinese address
            parts: list[str] = []
            for p in (city_name, district, street):
                if p and p not in parts and (not parts or p not in parts[-1]):
                    parts.append(p)
            if housenumber and street:
                parts[-1] = f"{parts[-1]}{housenumber}号" if not housenumber.endswith("号") else f"{parts[-1]}{housenumber}"
            if name and not any(name in p for p in parts):
                parts.append(name)

            full_address = "".join(parts) if parts else name or effective_query
            display_name = name or (f"{street}{housenumber}" if street else full_address)

            dedupe = f"{display_name}|{gcj_lat:.3f},{gcj_lng:.3f}"
            if dedupe in seen:
                continue
            seen.add(dedupe)

            city_short = normalize_city_short(city_name or extract_explicit_city(full_address))
            city_id = CHINA_CITIES.get(city_short, (None,))[0]

            out.append({
                "name": display_name,
                "address": full_address,
                "city": city_name or (f"{city_short}市" if city_short else ""),
                "district": district,
                "lat": gcj_lat,
                "lng": gcj_lng,
                "cityId": city_id,
                "source": "photon_cn",
            })
            if len(out) >= limit:
                break
        return out
    except Exception:
        return []


def search_places(
    query: str,
    city: str = "",
    limit: int = 8,
    timeout: float = 4.5,
) -> list[dict[str, Any]]:
    """Nationwide Chinese POI/address autocomplete returning exact GCJ-02 coordinates."""
    q = (query or "").strip()
    if not q:
        return []

    city_short = normalize_city_short(city)
    cache_key = f"{city_short}|{q.lower()}|{limit}"
    now = time.time()
    cached = _SEARCH_CACHE.get(cache_key)
    if cached and now - cached[0] < _TTL_SECONDS:
        return [dict(item) for item in cached[1]]

    # 1. Try Amap if API key is configured
    amap_hits = _search_amap_if_configured(q, city=city_short, limit=limit, timeout=timeout)
    if amap_hits:
        _SEARCH_CACHE[cache_key] = (now, amap_hits)
        return [dict(item) for item in amap_hits]

    # 2. Merge instant local hits + live Photon CN POI hits
    local_hits = _search_local_index(q, city_hint=city_short, limit=4)
    live_hits = _search_photon_cn(q, city=city_short, limit=limit, timeout=timeout)

    # Prefer specific live POI hits when user typed a detailed street/building (> 3 chars not just a city name)
    is_pure_city = q in CHINA_CITIES or normalize_city_short(q) in CHINA_CITIES and len(q) <= 4
    ordered = (local_hits + live_hits) if is_pure_city else (live_hits + local_hits)

    merged: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in ordered:
        key = f"{item['address']}|{round(float(item['lat']), 3)},{round(float(item['lng']), 3)}"
        if key in seen:
            continue
        seen.add(key)
        merged.append(item)
        if len(merged) >= limit:
            break

    if merged:
        _SEARCH_CACHE[cache_key] = (now, merged)
    return [dict(item) for item in merged]


def geocode_address(
    address: str,
    fallback_city: str = "",
    timeout: float = 4.5,
) -> dict[str, Any]:
    """Resolve an arbitrary Chinese address string to accurate GCJ-02 `(lat, lng)` + Meituan `cityId`.

    NEVER silently returns stale Beijing Guomao coordinates for an unresolvable input:
    returns `resolved: False` with an actionable Chinese `warning` instead.
    """
    text = (address or "").strip()
    if not text:
        return {
            "resolved": False,
            "lat": None,
            "lng": None,
            "city": "",
            "cityId": None,
            "district": "",
            "address": "",
            "method": "empty",
            "warning": "请输入具体的城市、小区或写字楼名称",
        }

    # 1. Exact preset match (0ms)
    for p in PRESET_LOCATIONS:
        if text == p["address"] or text == p["label"]:
            return {
                "resolved": True,
                "lat": p["lat"],
                "lng": p["lng"],
                "city": p["city"],
                "cityId": p["cityId"],
                "district": p["district"],
                "address": p["address"],
                "method": "preset_exact",
                "warning": "",
            }

    explicit_city = extract_explicit_city(text)
    city_hint = explicit_city or normalize_city_short(fallback_city)

    # 2. Pure city name (e.g. "武汉" or "杭州市") -> instant CHINA_CITIES lookup
    stripped_city = normalize_city_short(text)
    if stripped_city in CHINA_CITIES and (text == stripped_city or text == CHINA_CITIES[stripped_city][3]):
        cid, clat, clng, cfull = CHINA_CITIES[stripped_city]
        return {
            "resolved": True,
            "lat": clat,
            "lng": clng,
            "city": cfull,
            "cityId": cid,
            "district": "",
            "address": cfull,
            "method": "city_exact",
            "warning": "",
        }

    # 3. Live POI search via Photon CN / Amap (handles arbitrary streets/buildings nationwide)
    live_hits = _search_amap_if_configured(text, city=city_hint, limit=3, timeout=timeout)
    if not live_hits:
        live_hits = _search_photon_cn(text, city=city_hint, limit=3, timeout=timeout)

    if live_hits:
        # If user explicitly named a city (e.g. "上海南京西路"), prefer hit matching that city!
        chosen = live_hits[0]
        if explicit_city:
            for hit in live_hits:
                hit_city = normalize_city_short(str(hit.get("city") or ""))
                if explicit_city == hit_city or explicit_city in str(hit.get("address") or ""):
                    chosen = hit
                    break
        lat_v = float(chosen["lat"])
        lng_v = float(chosen["lng"])
        city_id = chosen.get("cityId")
        city_name = str(chosen.get("city") or "")
        if not city_id:
            rgeo = reverse_geocode(lat_v, lng_v, coord_type="gcj02", timeout=3.0)
            city_id = int(rgeo.get("cityId") or 1)
            city_name = city_name or str(rgeo.get("city") or "")
        return {
            "resolved": True,
            "lat": lat_v,
            "lng": lng_v,
            "city": city_name or (f"{explicit_city}市" if explicit_city else ""),
            "cityId": int(city_id),
            "district": str(chosen.get("district") or ""),
            "address": text,
            "matchedName": str(chosen.get("name") or ""),
            "method": str(chosen.get("source") or "live_geocode"),
            "warning": "",
        }

    # 4. Famous district match (strictly respecting explicit_city to avoid collisions)
    for d_key, (c_short, d_lat, d_lng, _label) in _FAMOUS_DISTRICTS.items():
        if d_key in text and (not explicit_city or explicit_city == c_short):
            cid, _, _, cfull = CHINA_CITIES.get(c_short, (1, d_lat, d_lng, f"{c_short}市"))
            return {
                "resolved": True,
                "lat": d_lat,
                "lng": d_lng,
                "city": cfull,
                "cityId": cid,
                "district": d_key,
                "address": text,
                "method": "district_fallback",
                "warning": "",
            }

    # 5. Explicit city-center fallback (when user typed a valid city + obscure building not in OSM)
    if explicit_city and explicit_city in CHINA_CITIES:
        cid, clat, clng, cfull = CHINA_CITIES[explicit_city]
        return {
            "resolved": True,
            "lat": clat,
            "lng": clng,
            "city": cfull,
            "cityId": cid,
            "district": "",
            "address": text,
            "method": "city_center_fallback",
            "warning": f"已定位到{cfull}，建议从搜索下拉中选择具体小区或地铁站，找店更精准",
        }

    # 6. Honest unresolved result — NEVER silently pretend to be Beijing!
    return {
        "resolved": False,
        "lat": None,
        "lng": None,
        "city": "",
        "cityId": None,
        "district": "",
        "address": text,
        "method": "unresolved",
        "warning": "未能识别该地址的精确坐标，请加上城市名或从搜索下拉中选择一个地点",
    }
