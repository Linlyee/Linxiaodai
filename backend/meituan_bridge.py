from __future__ import annotations

import atexit
import base64
import concurrent.futures
import hashlib
import json
import logging
import os
import queue
import re
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.parse
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

from backend.location_service import (
    PRESET_LOCATIONS,
    detect_location_by_ip,
    extract_explicit_city,
    geocode_address,
    is_generic_gps_label,
    nearest_known_city,
    reverse_geocode,
    wgs84_to_gcj02,
)

logger = logging.getLogger(__name__)
CHINA_TZ = timezone(timedelta(hours=8))

_TECHNICAL_ERROR_MARKERS = (
    "page.goto",
    "call log:",
    "traceback",
    "playwright",
    "locator.",
    "target page",
    "browser has been closed",
    "executable doesn't exist",
    "err_",
    "net::",
    "timeout",
    "timed out",
    "exception",
    "errno",
    "ssl",
    "econn",
    "winerror",
    "无桌面/受限后台终端",
    "无桌面后台会话",
    "原装 edge 免风控",
    "原装 edge",
)


def friendly_error(exc_or_msg: Exception | str, context: str = "") -> str:
    """Log raw technical exception details and return concise, warm, plain-Chinese guidance."""
    is_timeout_exc = isinstance(exc_or_msg, (TimeoutError, concurrent.futures.TimeoutError))
    exc_type = type(exc_or_msg).__name__ if isinstance(exc_or_msg, BaseException) else "Message"
    raw = str(exc_or_msg or "").strip()
    ctx = (context or "").strip()

    low = raw.lower()
    if isinstance(exc_or_msg, BaseException) or any(m in low for m in _TECHNICAL_ERROR_MARKERS):
        logger.warning("[%s] (%s) %s", ctx or "meituan_bridge", exc_type, raw[:600])

    # 1. Auth / 401 expiry
    if (
        any(k in low for k in ("401", "unauthorized", "token失效"))
        or any(k in raw for k in ("未登录", "登录已过期", "登录态已过期", "请先登录", "登录失效"))
    ):
        return "美团登录状态已过期，点一下重新连接即可恢复附近真店"

    # 2. Captcha / human verification
    if any(k in low for k in ("verify.meituan", "captcha", "yoda")) or any(
        k in raw for k in ("安全验证", "滑块", "人机")
    ):
        return "美团需要完成一次安全滑块验证，在页面里滑一下就能继续"

    # 3. 403 / anti-bot / rate limit
    if "403" in low or "forbidden" in low or "访问受限" in raw or "风控" in raw:
        return "美团暂时限制了访问频率，稍等几秒再试一次，或在站内实时页刷新一下"

    # 4. Missing browser executable
    if any(k in low for k in ("executable doesn't exist", "playwright install", "browsertype.launch")):
        return "还没找到可用的浏览器内核，双击重新运行 start.bat 会自动为你补齐"

    # 5. Browser / context / page closed unexpectedly
    if any(
        k in low
        for k in (
            "target page, context or browser has been closed",
            "browser has been closed",
            "target closed",
            "context was destroyed",
            "page closed",
            "execution context was destroyed",
        )
    ):
        return "美团页面刚刚自动关闭或刷新了，重新点一下再试就好"

    # 6. Offline / DNS errors
    if any(k in low for k in ("err_name_not_resolved", "err_internet_disconnected", "getaddrinfo failed", "dns")):
        return "电脑网络好像断开了，检查一下网络连接后再试吧"

    # 7. Connection / proxy / SSL issues
    if any(
        k in low
        for k in (
            "err_connection",
            "connection refused",
            "connection reset",
            "connection aborted",
            "err_ssl",
            "err_tunnel",
            "err_proxy",
            "err_timed_out",
            "net::",
        )
    ):
        return "连接美团服务器不太稳定，检查网络或稍等几秒再试一次"

    # 8. Timeout
    if is_timeout_exc or "timeout" in low or "timed out" in low or "超时" in raw:
        if any(k in ctx for k in ("核验", "验证", "登录")):
            return "美团页面响应有点慢，没能及时完成核验，稍等几秒再试一次就好"
        if "菜单" in ctx:
            return "这家店菜单加载有点慢，可以先去美团页面看看，或稍后再点刷新"
        if "订单" in ctx:
            return "同步美团订单响应有点慢，已有记录已保留，稍后再点同步试试"
        if any(k in ctx for k in ("门店", "搜索", "周边")):
            return "附近门店加载有点慢，已有内容已为你保留，稍后再刷新试试"
        return "美团那边响应有点慢，稍等几秒再试一次就好"

    # 9. Desktop / profile lock wording sanitization
    if any(k in low for k in ("无桌面/受限后台终端", "无桌面后台会话", "原装 edge")):
        return "已为你切换到站内实时页面，可直接在页面里完成操作"

    if any(k in low for k in ("lockfile", "singletonlock", "permission denied", "winerror 32", "being used by another process")):
        return "美团连接正在切换窗口，稍等 2 秒再点一次就好"

    # 10. Short, clean Chinese user message passes through safely
    has_tech = any(m in low for m in _TECHNICAL_ERROR_MARKERS) or bool(re.search(r"[A-Za-z_]{5,}\.", raw))
    has_chinese = bool(re.search(r"[\u4e00-\u9fff]", raw))
    if raw and has_chinese and not has_tech and len(raw) <= 90 and "\n" not in raw:
        return raw

    if ctx:
        return f"{ctx}遇到一点小波动，稍等几秒再试一次就好"
    return "连接美团时遇到一点小波动，稍等几秒再试一次就好"

_LOCALAPPDATA = os.getenv("LOCALAPPDATA") or ""
BROWSER_CANDIDATES: list[tuple[str, str]] = [
    ("msedge", r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    ("msedge", r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
    *(
        [("msedge", str(Path(_LOCALAPPDATA) / "Microsoft" / "Edge" / "Application" / "msedge.exe"))]
        if _LOCALAPPDATA
        else []
    ),
    ("chrome", r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
    ("chrome", r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
    *(
        [("chrome", str(Path(_LOCALAPPDATA) / "Google" / "Chrome" / "Application" / "chrome.exe"))]
        if _LOCALAPPDATA
        else []
    ),
]

_BROWSER_DETECT_LOCK = threading.Lock()
_DETECTED_BROWSER: tuple[str | None, str | None] | None = None


_DESKTOP_INTERACTIVE_CACHE: bool | None = None


def _is_interactive_desktop() -> bool:
    """
    Detect whether the current process is attached to the user's visible Windows desktop
    ('WinSta0\\Default' / empty lpDesktop) vs an isolated non-interactive/sandbox desktop
    (e.g. 'exebox-...' or headless service) where spawned GUI windows cannot be seen.
    """
    global _DESKTOP_INTERACTIVE_CACHE
    if _DESKTOP_INTERACTIVE_CACHE is not None:
        return _DESKTOP_INTERACTIVE_CACHE
    if os.name != "nt":
        _DESKTOP_INTERACTIVE_CACHE = bool(os.getenv("DISPLAY") or os.getenv("WAYLAND_DISPLAY"))
        return _DESKTOP_INTERACTIVE_CACHE
    try:
        import ctypes

        class _STARTUPINFOW(ctypes.Structure):
            _fields_ = [
                ("cb", ctypes.c_uint32),
                ("lpReserved", ctypes.c_wchar_p),
                ("lpDesktop", ctypes.c_wchar_p),
                ("lpTitle", ctypes.c_wchar_p),
                ("dwX", ctypes.c_uint32),
                ("dwY", ctypes.c_uint32),
                ("dwXSize", ctypes.c_uint32),
                ("dwYSize", ctypes.c_uint32),
                ("dwXCountChars", ctypes.c_uint32),
                ("dwYCountChars", ctypes.c_uint32),
                ("dwFillAttribute", ctypes.c_uint32),
                ("dwFlags", ctypes.c_uint32),
                ("wShowWindow", ctypes.c_uint16),
                ("cbReserved2", ctypes.c_uint16),
                ("lpReserved2", ctypes.c_void_p),
                ("hStdInput", ctypes.c_void_p),
                ("hStdOutput", ctypes.c_void_p),
                ("hStdError", ctypes.c_void_p),
            ]

        si = _STARTUPINFOW()
        si.cb = ctypes.sizeof(_STARTUPINFOW)
        ctypes.windll.kernel32.GetStartupInfoW(ctypes.byref(si))
        desk = (si.lpDesktop or "").strip().lower()
        if desk and "default" not in desk:
            _DESKTOP_INTERACTIVE_CACHE = False
            return False
    except Exception:
        pass
    _DESKTOP_INTERACTIVE_CACHE = True
    return True


def _query_windows_app_path(exe_name: str) -> str | None:
    if os.name != "nt":
        return None
    try:
        import winreg

        subkey = rf"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{exe_name}"
        for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
            try:
                with winreg.OpenKey(hive, subkey) as key:
                    val, _ = winreg.QueryValueEx(key, "")
                    if isinstance(val, str):
                        cleaned = val.strip().strip('"')
                        if cleaned and os.path.exists(cleaned):
                            return cleaned
            except OSError:
                continue
    except Exception:
        pass
    return None


def _detect_browser_channel() -> tuple[str | None, str | None]:
    """Detect native browser once -> ('msedge', exe_path) or ('chrome', exe_path) or (None, None)."""
    global _DETECTED_BROWSER
    with _BROWSER_DETECT_LOCK:
        if _DETECTED_BROWSER is not None:
            return _DETECTED_BROWSER

        for target_channel, exe_name in (("msedge", "msedge.exe"), ("chrome", "chrome.exe")):
            for channel, exe_path in BROWSER_CANDIDATES:
                if channel == target_channel and exe_path and os.path.exists(exe_path):
                    _DETECTED_BROWSER = (channel, exe_path)
                    return _DETECTED_BROWSER
            for bin_name in (target_channel, exe_name):
                found = shutil.which(bin_name)
                if found and os.path.exists(found):
                    _DETECTED_BROWSER = (target_channel, found)
                    return _DETECTED_BROWSER
            reg_path = _query_windows_app_path(exe_name)
            if reg_path:
                _DETECTED_BROWSER = (target_channel, reg_path)
                return _DETECTED_BROWSER

        _DETECTED_BROWSER = (None, None)
        return _DETECTED_BROWSER


# Store browser profiles OUTSIDE the project repo so Edge writing extension .html files
# never triggers Vite dev-server HMR page reloads!
PROFILE_DIR = Path(_LOCALAPPDATA or tempfile.gettempdir()) / "Linxiaodai" / "meituan_profiles"
MEITUAN_HOME_URL = "https://h5.waimai.meituan.com/waimai/mindex/home"
MEITUAN_MINE_URL = "https://h5.waimai.meituan.com/waimai/mindex/mine"
MEITUAN_ADDRESS_URL = "https://h5.waimai.meituan.com/waimai/mindex/address"
MEITUAN_PC_LOGIN_URL = "https://passport.meituan.com/account/unitivelogin"
MEITUAN_LOGIN_URL = (
    "https://h5.waimai.meituan.com/login?force=true&back_url="
    + urllib.parse.quote(MEITUAN_MINE_URL, safe="")
)
MEITUAN_SEARCH_URL = "https://h5.waimai.meituan.com/waimai/mindex/search"
MEITUAN_ORDERLIST_URL = "https://h5.waimai.meituan.com/waimai/mindex/orderlist"
MEITUAN_COUPONLIST_URL = "https://h5.waimai.meituan.com/waimai/mindex/couponlist"

MOBILE_UA = (
    "Mozilla/5.0 (Linux; Android 13; Pixel 7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
)
DESKTOP_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"
)

STEALTH_INIT_SCRIPT = """
Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh', 'en-US', 'en'] });
Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 });
"""

FALLBACK_FOOD_IMAGE = "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=600&q=80"

SET_COOKIE_ATTRS = {
    "path",
    "domain",
    "expires",
    "max-age",
    "samesite",
    "httponly",
    "secure",
    "priority",
}

NON_FOOD_STORE_KEYWORDS = (
    "药房",
    "大药房",
    "药店",
    "快药",
    "医药",
    "医疗",
    "器械",
    "海王星辰",
    "老百姓",
    "益丰",
    "卫生室",
    "鲜花",
    "花店",
    "诊所",
    "药业",
    "国药",
    "眼镜",
    "隐形眼镜",
    "美妆",
    "情趣",
    "宠物",
    "母婴",
    "数码",
    "手机维修",
    "五金",
)
EXPLICIT_NON_FOOD_QUERY = ("药", "花", "超市", "便利店", "日用", "百货", "宠物", "母婴", "眼镜", "数码")

CITY_META_MAP: dict[str, tuple[str, str, float, float]] = {
    "北京": ("1", "北京", 39.9087, 116.4586),
    "上海": ("10", "上海", 31.2397, 121.4998),
    "广州": ("20", "广州", 23.1322, 113.3212),
    "深圳": ("30", "深圳", 22.5405, 113.9529),
    "杭州": ("50", "杭州", 30.2715, 120.1636),
    "武汉": ("57", "武汉", 30.5056, 114.3987),
    "成都": ("59", "成都", 30.6542, 104.0815),
    "南京": ("55", "南京", 32.0418, 118.7841),
    "重庆": ("45", "重庆", 29.5630, 106.5516),
    "西安": ("42", "西安", 34.3416, 108.9398),
    "苏州": ("80", "苏州", 31.2989, 120.5853),
    "天津": ("40", "天津", 39.0842, 117.2009),
    "长沙": ("70", "长沙", 28.2282, 112.9388),
    "郑州": ("73", "郑州", 34.7466, 113.6253),
    "青岛": ("60", "青岛", 36.0671, 120.3826),
    "厦门": ("62", "厦门", 24.4798, 118.0894),
    "宁波": ("51", "宁波", 29.8683, 121.5440),
    "合肥": ("56", "合肥", 31.8206, 117.2272),
}

# Backwards-compatible alias for GCJ-02 coordinate conversion
_wgs84_to_gcj02 = wgs84_to_gcj02


def _make_location_key(lat: float, lng: float) -> str:
    return f"{round(float(lat), 3):.3f},{round(float(lng), 3):.3f}"


def _short_city_name(city: str) -> str:
    text = (city or "").strip()
    for suffix in ("特别行政区", "自治州", "地区", "市"):
        if text.endswith(suffix) and len(text) > len(suffix) + 1:
            return text[: -len(suffix)]
    return text


def resolve_coords_for_address(
    address: str,
    fallback_lat: float = 39.9087,
    fallback_lng: float = 116.4586,
) -> tuple[float, float]:
    """Resolve GCJ-02 coordinates via location_service without false city/district collisions."""
    text = (address or "").strip()
    if not text:
        return fallback_lat, fallback_lng
    try:
        geo = geocode_address(text, timeout=4.5)
        if geo.get("resolved") and geo.get("lat") is not None and geo.get("lng") is not None:
            return float(geo["lat"]), float(geo["lng"])
    except Exception:
        pass
    return fallback_lat, fallback_lng


def resolve_city_meta(
    address: str = "",
    lat: float | None = None,
    lng: float | None = None,
    city_id: int | str | None = None,
) -> tuple[str, str]:
    """Return Meituan (city_id, city_name) for all 340+ Chinese cities using location_service."""
    text = (address or "").strip()
    explicit_city = extract_explicit_city(text) if text else ""

    if city_id is not None and str(city_id).strip().isdigit() and int(str(city_id).strip()) > 0:
        cid_str = str(int(str(city_id).strip()))
        cname = explicit_city
        if not cname and lat is not None and lng is not None:
            _ncid, nshort, _nfull = nearest_known_city(float(lat), float(lng))
            cname = nshort
        if not cname:
            for c_short, meta in CITY_META_MAP.items():
                if meta[0] == cid_str:
                    cname = c_short
                    break
        return cid_str, cname or "北京"

    if lat is not None and lng is not None:
        try:
            rgeo = reverse_geocode(float(lat), float(lng), coord_type="gcj02", timeout=3.5)
            r_cid = rgeo.get("cityId")
            r_short = _short_city_name(str(rgeo.get("cityShort") or rgeo.get("city") or ""))
            if r_cid and int(r_cid) > 0:
                return str(int(r_cid)), (r_short or explicit_city or "北京")
        except Exception:
            pass
        cid_int, c_short, _c_full = nearest_known_city(float(lat), float(lng))
        return str(cid_int), c_short

    if text:
        if explicit_city:
            try:
                geo = geocode_address(explicit_city, timeout=3.0)
                if geo.get("resolved") and geo.get("cityId"):
                    return str(int(geo["cityId"])), explicit_city
            except Exception:
                pass
            if explicit_city in CITY_META_MAP:
                return CITY_META_MAP[explicit_city][0], CITY_META_MAP[explicit_city][1]
        try:
            geo = geocode_address(text, timeout=3.5)
            if geo.get("resolved") and geo.get("cityId"):
                c_short = _short_city_name(str(geo.get("city") or ""))
                return str(int(geo["cityId"])), c_short or "北京"
        except Exception:
            pass

    return "1", "北京"


def _is_login_url(url: str) -> bool:
    u = (url or "").lower()
    return any(k in u for k in ("/login", "unitivelogin", "ilogin", "passport.meituan.com/account"))


def _is_verify_url(url: str) -> bool:
    return "verify.meituan.com" in (url or "").lower()


def _is_shop_menu_url(url: str) -> bool:
    parsed = urllib.parse.urlparse((url or "").strip())
    path = (parsed.path or "").lower()
    return "/mindex/menu" in path or "/pages/restaurant/restaurant" in path


def validate_meituan_url(url: str) -> str:
    clean = (url or "").strip()
    if not clean:
        return MEITUAN_HOME_URL
    parsed = urllib.parse.urlparse(clean)
    if parsed.scheme != "https":
        raise ValueError("仅允许打开 https 协议的美团/大众点评官方页面")
    host = (parsed.hostname or "").lower()
    allowed = (
        host == "meituan.com"
        or host.endswith(".meituan.com")
        or host == "dianping.com"
        or host.endswith(".dianping.com")
    )
    if not allowed:
        raise ValueError(f"安全拦截：不允许在美团登录会话中打开非官方域名（{host}）")
    return clean


def _stable_hash(text: str, length: int = 10) -> str:
    return hashlib.md5(text.encode("utf-8")).hexdigest()[:length]


def _utc_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_float(value: Any, default: float = 0.0) -> float:
    if isinstance(value, bool):
        return default
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        match = re.search(r"\d+(?:\.\d+)?", value)
        if match:
            try:
                return float(match.group(0))
            except ValueError:
                return default
    return default


def _parse_int(value: Any, default: int = 0) -> int:
    return int(round(_parse_float(value, float(default))))


def _try_parse_json_str(value: Any) -> Any:
    if isinstance(value, str):
        s = value.strip()
        if len(s) >= 2 and ((s[0] == "{" and s[-1] == "}") or (s[0] == "[" and s[-1] == "]")):
            try:
                return json.loads(s)
            except Exception:
                return None
    return None


def _unwrap_json_tree(obj: Any, max_depth: int = 10) -> Any:
    """Recursively unwrap JSON-encoded strings inside dicts and lists."""
    if max_depth <= 0:
        return obj
    if isinstance(obj, str):
        parsed = _try_parse_json_str(obj)
        if parsed is not None:
            return _unwrap_json_tree(parsed, max_depth - 1)
        return obj
    if isinstance(obj, list):
        return [_unwrap_json_tree(item, max_depth - 1) for item in obj]
    if isinstance(obj, dict):
        return {k: _unwrap_json_tree(v, max_depth - 1) for k, v in obj.items()}
    return obj


def _iter_json_dicts(obj: Any, max_depth: int = 10) -> Iterator[dict[str, Any]]:
    """Recursively yield every dict inside nested dicts/lists AND JSON-encoded strings."""
    if max_depth < 0:
        return
    if isinstance(obj, str):
        parsed = _try_parse_json_str(obj)
        if parsed is not None:
            yield from _iter_json_dicts(parsed, max_depth - 1)
        return
    if isinstance(obj, list):
        for entry in obj:
            yield from _iter_json_dicts(entry, max_depth - 1)
        return
    if isinstance(obj, dict):
        yield obj
        for val in obj.values():
            if isinstance(val, (dict, list, str)):
                yield from _iter_json_dicts(val, max_depth - 1)


def _parse_delivery_fee(val: Any, default: float = 2.5) -> float:
    if val is None or isinstance(val, bool):
        return default
    if isinstance(val, (int, float)):
        return round(max(0.0, float(val)), 2)
    text = str(val).strip()
    if not text:
        return default
    if any(k in text for k in ("免配送费", "免运费", "免费配送", "配送免费")) or text == "免费":
        return 0.0
    if "免" in text and not re.search(r"配送\s*约?[¥￥]\s*(?:\d*\.[1-9]|[1-9])", text):
        return 0.0
    m_yen = re.search(r"[¥￥]\s*(\d+(?:\.\d+)?)", text)
    if m_yen:
        try:
            return round(float(m_yen.group(1)), 2)
        except ValueError:
            pass
    m_num = re.search(r"\d+(?:\.\d+)?", text)
    if m_num:
        try:
            return round(float(m_num.group(0)), 2)
        except ValueError:
            pass
    return default


def _parse_distance_km(val: Any, default: float = 1.5) -> float:
    if val is None or isinstance(val, bool):
        return default
    if isinstance(val, (int, float)):
        v = float(val)
        if v <= 0:
            return default
        return round(v / 1000.0, 2) if v > 50 else round(v, 2)
    text = str(val).strip().lower()
    if not text:
        return default
    m_km = re.search(r"(\d+(?:\.\d+)?)\s*(?:km|千米|公里)", text)
    if m_km:
        return round(float(m_km.group(1)), 2)
    m_m = re.search(r"(\d+(?:\.\d+)?)\s*(?:m|米)", text)
    if m_m:
        return round(float(m_m.group(1)) / 1000.0, 2)
    m_num = re.search(r"\d+(?:\.\d+)?", text)
    if m_num:
        v = float(m_num.group(0))
        if v > 0:
            return round(v / 1000.0, 2) if v > 50 else round(v, 2)
    return default


def _parse_sales_count(val: Any, default: int = 0) -> int:
    if val is None or isinstance(val, bool):
        return default
    if isinstance(val, (int, float)):
        return max(0, int(round(val)))
    text = str(val).strip()
    if not text:
        return default
    m_wan = re.search(r"(\d+(?:\.\d+)?)\s*[万wW]", text)
    if m_wan:
        return int(round(float(m_wan.group(1)) * 10000))
    m_k = re.search(r"(\d+(?:\.\d+)?)\s*[千kK]", text)
    if m_k:
        return int(round(float(m_k.group(1)) * 1000))
    m_num = re.search(r"\d+(?:\.\d+)?", text)
    if m_num:
        return int(round(float(m_num.group(0))))
    return default


def _parse_delivery_minutes(val: Any, default: int = 30) -> int:
    if val is None or isinstance(val, bool):
        return default
    if isinstance(val, (int, float)):
        v = int(round(val))
        return v if v > 0 else default
    text = str(val).strip()
    if not text:
        return default
    m_hm = re.search(r"(\d+)\s*(?:小时|时|h|H)\s*(?:(\d+)\s*(?:分钟|分|min|m)?)?", text)
    if m_hm:
        hours = int(m_hm.group(1))
        mins = int(m_hm.group(2)) if m_hm.group(2) else 0
        total = hours * 60 + mins
        return total if total > 0 else default
    m_range = re.search(r"(\d+)\s*(?:[-~～]\s*(\d+))?\s*(?:分钟|分|min)", text)
    if m_range:
        low = int(m_range.group(1))
        high = int(m_range.group(2)) if m_range.group(2) else low
        total = (low + high) // 2
        return total if total > 0 else default
    m_num = re.search(r"\d+", text)
    if m_num:
        total = int(m_num.group(0))
        return total if total > 0 else default
    return default


def parse_discount_tiers(text: str) -> list[dict[str, float]]:
    """Parse all '满X减Y' full-reduction tiers, deduplicated and sorted ascending by threshold."""
    if not isinstance(text, str) or not text.strip():
        return []
    by_threshold: dict[float, float] = {}
    for match in re.finditer(r"满\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*减\s*[¥￥]?\s*(\d+(?:\.\d+)?)", text):
        try:
            threshold = round(float(match.group(1)), 2)
            discount = round(float(match.group(2)), 2)
        except ValueError:
            continue
        if threshold <= 0 or discount <= 0 or discount >= threshold:
            continue
        prev = by_threshold.get(threshold)
        if prev is None or discount > prev:
            by_threshold[threshold] = discount
    return [
        {"threshold": threshold, "discount": discount}
        for threshold, discount in sorted(by_threshold.items(), key=lambda item: item[0])
    ]


_SHENQUAN_MARKERS: tuple[str, ...] = ("神券", "天天神券", "神抢手")


def parse_coupon_threshold(price_limit: str, use_limits: str = "") -> float:
    """Parse minimum spend threshold from Meituan coupon limit descriptions."""
    p_text = str(price_limit or "").strip()
    if "无门槛" in p_text:
        return 0.0
    for text in (p_text, str(use_limits or "").strip()):
        if not text:
            continue
        match = re.search(r"满\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*(?:元)?(?:可用|使用|减)?", text)
        if match:
            try:
                val = round(float(match.group(1)), 2)
                if val > 0:
                    return val
            except ValueError:
                continue
    return 0.0


def sanitize_coupon_limits(raw: str) -> str:
    """Redact personal phone numbers from coupon usage limits and normalize whitespace."""
    if not raw:
        return ""
    text = str(raw)
    text = re.sub(r"限登录手机号为\s*[0-9*]+\s*使用[。.;；]?", "", text)
    text = re.sub(r"1\d{2}\*{4}\d{4}", "", text)
    cleaned = re.sub(r"\s+", " ", text).strip(" \t\r\n;；,，。")
    return cleaned[:80]


def _coupon_applies_to_shop(
    coupon: dict[str, Any],
    *,
    supports_shenquan: bool,
    external_poi_id: str,
    shop_name: str,
) -> bool:
    scope = str(coupon.get("scope") or "platform").strip().lower()
    if scope == "platform":
        return True
    if scope == "shenquan":
        return bool(supports_shenquan)
    if scope == "shop":
        c_poi = str(coupon.get("poiId") or coupon.get("poi_id") or "").strip()
        target_poi = str(external_poi_id or "").strip()
        if c_poi and c_poi not in ("-100", "0", "-1", "None", "null") and target_poi and c_poi == target_poi:
            return True
        c_shop = str(coupon.get("shopName") or coupon.get("shop_name") or "").strip()
        if c_shop and shop_name and c_shop in shop_name:
            return True
        return False
    return False


def compute_best_coupon(
    coupons: list[dict[str, Any]],
    eligible_base: float,
    supports_shenquan: bool = True,
    external_poi_id: str = "",
    shop_name: str = "",
) -> dict[str, Any]:
    """Select the highest-savings applicable personal coupon and next threshold stacking hint.

    Uses the observed Meituan stacking base: max(0.0, subtotal + box_fee - promo_discount),
    explicitly excluding delivery fee.
    """
    base = round(max(0.0, float(eligible_base or 0.0)), 2)
    applicable: list[dict[str, Any]] = []
    for raw in coupons or []:
        if not isinstance(raw, dict):
            continue
        amount = round(_parse_float(raw.get("amount"), 0.0), 2)
        if amount <= 0:
            continue
        if not _coupon_applies_to_shop(
            raw,
            supports_shenquan=supports_shenquan,
            external_poi_id=external_poi_id,
            shop_name=shop_name,
        ):
            continue
        normalized = dict(raw)
        normalized["amount"] = amount
        normalized["threshold"] = round(max(0.0, _parse_float(raw.get("threshold"), 0.0)), 2)
        applicable.append(normalized)

    usable = [c for c in applicable if base + 1e-6 >= float(c["threshold"])]
    applied = max(usable, key=lambda c: (float(c["amount"]), -float(c["threshold"]))) if usable else None
    current_amount = float(applied["amount"]) if applied else 0.0
    coupon_discount = round(min(current_amount, base), 2) if applied else 0.0

    higher = [
        c
        for c in applicable
        if float(c["threshold"]) > base + 1e-6 and float(c["amount"]) > current_amount + 1e-6
    ]
    next_coupon_hint: str | None = None
    if higher:
        best_next = min(higher, key=lambda c: (float(c["threshold"]) - base, -float(c["amount"])))
        gap = round(float(best_next["threshold"]) - base, 2)
        extra = round(float(best_next["amount"]) - current_amount, 2)
        title = str(best_next.get("title") or "美团红包").strip() or "美团红包"
        thresh_val = float(best_next["threshold"])
        amt_val = float(best_next["amount"])
        verb = "多省" if applied is not None else "立省"
        next_coupon_hint = (
            f"再凑 ¥{gap:g} 可用「{title}」满{thresh_val:g}减{amt_val:g}（{verb} ¥{extra:g}）"
        )

    return {
        "appliedCoupon": dict(applied) if applied else None,
        "couponDiscount": coupon_discount,
        "nextCouponHint": next_coupon_hint,
        "applicableCount": len(applicable),
    }


def _detect_supports_shenquan(
    node: dict[str, Any] | None,
    extracted_tags: list[str],
    discount_rule: str,
) -> bool:
    """Detect whether a Meituan shop supports Shenquan / Tiantian Shenquan stacking."""
    haystacks: list[str] = [str(discount_rule or ""), " ".join(str(t) for t in (extracted_tags or []))]
    if isinstance(node, dict):
        for field in ("coupon_tag", "discounts2", "brightspot_tags", "poi_tags", "label_info"):
            raw = node.get(field)
            if raw:
                try:
                    haystacks.append(json.dumps(raw, ensure_ascii=False))
                except Exception:
                    haystacks.append(str(raw))
    combined = " ".join(haystacks)
    return any(marker in combined for marker in _SHENQUAN_MARKERS)


_FORBIDDEN_CHECKOUT_LABELS: tuple[str, ...] = (
    "去结算",
    "结算",
    "提交订单",
    "立即支付",
    "确认支付",
    "去支付",
    "付款",
    "下单",
    "微信支付",
    "支付宝",
    "美团支付",
)


def _normalize_img_url(url: Any) -> str:
    s = str(url or "").strip()
    if not s:
        return ""
    if s.startswith("//"):
        return "https:" + s
    if s.startswith("http://") and any(
        host in s.lower() for host in ("meituan.net", "meituan.com", "dpfile.com", "dianping.com")
    ):
        return "https://" + s[len("http://"):]
    return s


def _infer_food_category(name: str, tags_text: str = "", raw_cat: str = "") -> str:
    combined = f"{name} {tags_text} {raw_cat}".lower()
    rules: list[tuple[str, tuple[str, ...]]] = [
        (
            "饮品",
            (
                "奶茶", "咖啡", "coffee", "果茶", "茶饮", "甜品", "甜点", "蛋糕", "烘焙",
                "冰淇淋", "蜜雪", "喜茶", "瑞幸", "星巴克", "霸王茶姬", "茶百道", "古茗",
                "沪上阿姨", "一点点", "coco", "库迪", "饮品", "果汁", "糖水", "拿铁", "柠檬茶",
            ),
        ),
        ("日料", ("日料", "寿司", "刺身", "鳗鱼", "居酒屋", "寿喜烧", "三文鱼", "日式", "和风", "丼")),
        ("韩餐", ("韩餐", "韩式", "韩国", "石锅拌饭", "部队锅", "炒年糕", "紫菜包饭", "韩味")),
        ("轻食", ("轻食", "沙拉", "减脂", "低卡", "波奇", "健康餐", "三明治", "能量碗", "健身餐")),
        ("火锅", ("火锅", "冒菜", "麻辣烫", "麻辣香锅", "串串香", "羊蝎子", "海底捞", "呷哺", "杨国福", "张亮")),
        ("烧烤", ("烧烤", "烤串", "烤肉", "烤鱼", "小龙虾", "撸串", "铁板烧", "烤冷面", "炸串")),
        ("川菜", ("川菜", "湘菜", "川味", "麻辣", "水煮鱼", "酸菜鱼", "毛血旺", "回锅肉", "小炒肉", "干锅", "辣子鸡", "蜀")),
        (
            "面食",
            (
                "面馆", "拉面", "牛肉面", "小面", "炸酱面", "热干面", "刀削面", "板面",
                "米粉", "米线", "螺蛳粉", "酸辣粉", "河粉", "肠粉", "水饺", "饺子",
                "馄饨", "云吞", "包子", "馒头", "面条", "拌面", "面食", "粉面",
            ),
        ),
        (
            "快餐",
            (
                "汉堡", "炸鸡", "薯条", "披萨", "pizza", "意面", "麦当劳", "肯德基", "kfc",
                "塔斯汀", "华莱士", "汉堡王", "必胜客", "赛百味", "德克士", "快餐", "西式",
            ),
        ),
        (
            "小吃",
            (
                "小吃", "鸭脖", "卤味", "周黑鸭", "绝味", "煎饼", "肉夹馍", "凉皮",
                "臭豆腐", "关东煮", "章鱼小丸子", "手抓饼", "鸡蛋灌饼", "锅盔", "生煎", "锅贴",
            ),
        ),
        (
            "主食",
            (
                "米饭", "盖浇饭", "盖码饭", "木桶饭", "黄焖鸡", "猪脚饭", "卤肉饭",
                "煲仔饭", "烧腊", "便当", "炒饭", "焖饭", "粥", "家常菜", "炒菜",
                "排骨饭", "烤肉饭", "鸡排饭", "烤鸭", "饭店", "小炒", "盖饭",
            ),
        ),
    ]
    for category, keywords in rules:
        if any(k in combined for k in keywords):
            return category
    return "美食"


def _extract_canonical_poi_id(node: dict[str, Any]) -> str:
    """Prefer poi_id_str/wm_poi_id_str, else positive numeric wm_poi_id/poi_id (reject <= 0)."""
    for key in ("poi_id_str", "wm_poi_id_str", "wmPoiIdStr", "poiIdStr", "mtShopIdStr"):
        raw = node.get(key)
        if isinstance(raw, str):
            val = raw.strip()
            if val and val not in {"0", "-1", "-100", "null", "None"}:
                return val

    for key in ("wm_poi_id", "wmPoiId", "poi_id", "poiId", "mtShopId", "shopId", "id"):
        raw = node.get(key)
        if raw is None or isinstance(raw, bool):
            continue
        if isinstance(raw, int):
            if raw > 0:
                return str(raw)
            continue
        if isinstance(raw, str):
            s = raw.strip()
            if not s or s in {"0", "-1", "-100", "null", "None"}:
                continue
            if re.fullmatch(r"-?\d+", s):
                if int(s) > 0:
                    return s
                continue
            if len(s) >= 6 and not s.startswith("-"):
                return s
    return ""


def _parse_timestamp_iso(val: Any) -> str | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        ts = float(val)
        if ts <= 0:
            return None
        if ts > 1e12:
            ts = ts / 1000.0
        if 946684800 <= ts <= 4102444800:
            return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()
        return None
    if isinstance(val, str):
        s = val.strip()
        if not s:
            return None
        if re.fullmatch(r"\d{10,13}", s):
            return _parse_timestamp_iso(int(s))
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y/%m/%d %H:%M:%S", "%Y/%m/%d %H:%M"):
            try:
                dt = datetime.strptime(s, fmt).replace(tzinfo=CHINA_TZ)
                return dt.astimezone(timezone.utc).isoformat()
            except ValueError:
                continue
        try:
            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=CHINA_TZ)
            return dt.astimezone(timezone.utc).isoformat()
        except ValueError:
            return None
    return None


def _extract_json_response(resp: Any) -> Any:
    """Safely parse both application/json AND text/plain JSON responses."""
    try:
        ct = (resp.headers.get("content-type") or "").lower()
    except Exception:
        ct = ""
    if "html" in ct or "image" in ct or "javascript" in ct or "css" in ct or "font" in ct:
        return None
    try:
        text = (resp.text() or "").strip()
    except Exception:
        return None
    if not text or text[0] not in ("{", "["):
        return None
    try:
        return json.loads(text)
    except Exception:
        return None


def _map_meituan_status(status_text: str) -> str:
    text = (status_text or "").strip()
    if any(k in text for k in ("待支付", "未支付", "等待付款")):
        return "pending_payment"
    if any(k in text for k in ("退款", "取消", "拒单", "关闭")):
        return "cancelled"
    if any(k in text for k in ("已评价", "待评价", "交易成功", "已完成", "已送达", "订单完成", "已签收")):
        return "completed"
    if any(k in text for k in ("配送中", "派送中", "正在送", "骑手正在赶往")):
        return "delivering"
    if any(k in text for k in ("已取餐", "骑手已取")):
        return "picked_up"
    if any(k in text for k in ("待取餐", "出餐", "等待骑手")):
        return "ready_for_pickup"
    if any(k in text for k in ("制作中", "备餐", "准备中")):
        return "preparing"
    if any(k in text for k in ("已接单", "商家已确认")):
        return "accepted"
    return "paid"


class MeituanPlaywrightBridge:
    """
    Closed-loop persistent Playwright Edge/Chrome session manager for Meituan Waimai H5.
    Thread-safe non-blocking status reads, clean native-browser shutdown, server-backed
    auth verification, and honest anti-bot challenge detection (never bypasses CAPTCHAs).
    """

    def __init__(self, profile_dir: Path = PROFILE_DIR) -> None:
        self.profile_dir = profile_dir
        self._state_lock = threading.RLock()
        self._tasks: queue.Queue[tuple[Any, concurrent.futures.Future[Any]]] = queue.Queue()
        self._worker: threading.Thread | None = None

        self._playwright: Any = None
        self._context: Any = None
        self._page: Any = None
        self._native_proc: subprocess.Popen[Any] | None = None
        self._browser_open = False
        self._auto_close_on_login = False
        self._session_marker = self.profile_dir / ".session_ready.json"

        meta = self._load_session_meta()
        # Only restore loggedIn if marker was written by a verified login (v2 schema)
        self._logged_in = bool(meta.get("verifiedV2") and meta.get("loggedIn"))
        self._session_state: str = "unverified_cached" if self._logged_in else "disconnected"
        self._last_verified_at: str | None = meta.get("lastVerifiedAt")
        self._session_expired: bool = False
        raw_loc = meta.get("location") if isinstance(meta.get("location"), dict) else None
        self._location: dict[str, Any] = self._normalize_location_dict(raw_loc)
        self._synced_addresses: list[dict[str, Any]] = meta.get("addresses") or []
        raw_coupons = meta.get("syncedCoupons") if self._logged_in else []
        self._synced_coupons: list[dict[str, Any]] = (
            [dict(c) for c in raw_coupons if isinstance(c, dict)]
            if isinstance(raw_coupons, list)
            else []
        )
        self._coupons_synced_at: str | None = (
            str(meta.get("couponsSyncedAt")) if (self._logged_in and meta.get("couponsSyncedAt")) else None
        )
        self._last_synced_at: str | None = meta.get("updatedAt")
        self._last_error: str | None = None
        self._needs_verification: bool = False
        self._verify_url: str | None = None
        self._live_view_active: bool = False
        self._live_view_mode: str = "h5"
        self._live_view_size: tuple[int, int] = (430, 640)
        self._live_frame_inflight: bool = False
        self._live_login_notified: bool = False
        self._last_live_frame: dict[str, Any] | None = None
        self._cached_shop_count: int = int(meta.get("cachedShopCount") or 0)
        self._cached_order_count: int = int(meta.get("cachedOrderCount") or 0)
        self._menu_cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}
        self._search_cache: dict[tuple[str, str, int], tuple[float, list[dict[str, Any]], bool]] = {}
        self._last_search_meta: dict[str, Any] = {
            "sessionExpired": False,
            "needsVerification": False,
            "verifyUrl": None,
            "error": None,
            "fromCache": False,
            "locationKey": self._location["locationKey"],
            "hasMore": False,
            "page": 1,
            "totalCaptured": 0,
        }

    @property
    def desktop_interactive(self) -> bool:
        return _is_interactive_desktop()

    @staticmethod
    def _normalize_location_dict(raw: dict[str, Any] | None) -> dict[str, Any]:
        loc = dict(raw or {})
        try:
            lat = round(float(loc.get("lat") if loc.get("lat") is not None else 39.9087), 6)
            lng = round(float(loc.get("lng") if loc.get("lng") is not None else 116.4586), 6)
        except (TypeError, ValueError):
            lat, lng = 39.9087, 116.4586
        address = str(loc.get("address") or "").strip()
        source = str(loc.get("source") or "default").strip() or "default"
        city = str(loc.get("city") or "").strip()
        raw_cid = loc.get("cityId")
        city_id: int | None = None
        if raw_cid is not None:
            try:
                cid_val = int(raw_cid)
                if cid_val > 0:
                    city_id = cid_val
            except (TypeError, ValueError):
                city_id = None
        if not city or not city_id:
            for preset in PRESET_LOCATIONS:
                if abs(float(preset["lat"]) - lat) < 0.002 and abs(float(preset["lng"]) - lng) < 0.002:
                    city = city or str(preset["city"])
                    city_id = city_id or int(preset["cityId"])
                    break
        if not city or not city_id:
            ncid, _nshort, nfull = nearest_known_city(lat, lng)
            city = city or nfull
            city_id = city_id or int(ncid)
        return {
            "lat": lat,
            "lng": lng,
            "address": address,
            "source": source,
            "city": city,
            "cityId": int(city_id),
            "locationKey": _make_location_key(lat, lng),
        }

    def get_location(self) -> dict[str, Any]:
        with self._state_lock:
            return dict(self._location)

    def get_synced_coupons(self) -> list[dict[str, Any]]:
        with self._state_lock:
            return [dict(c) for c in self._synced_coupons]

    def get_coupons_synced_at(self) -> str | None:
        with self._state_lock:
            return self._coupons_synced_at

    def sync_cached_counts(
        self,
        shop_count: int | None = None,
        order_count: int | None = None,
    ) -> None:
        changed = False
        with self._state_lock:
            if shop_count is not None:
                val = max(0, int(shop_count))
                if val != self._cached_shop_count:
                    self._cached_shop_count = val
                    changed = True
            if order_count is not None:
                val = max(0, int(order_count))
                if val != self._cached_order_count:
                    self._cached_order_count = val
                    changed = True
        if changed:
            self._save_session_meta()

    def get_last_search_meta(self) -> dict[str, Any]:
        with self._state_lock:
            return dict(self._last_search_meta)

    def invalidate_search_cache(self) -> None:
        with self._state_lock:
            self._search_cache.clear()

    def _load_session_meta(self) -> dict[str, Any]:
        try:
            if self._session_marker.exists():
                data = json.loads(self._session_marker.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return data
        except Exception:
            pass
        return {}

    def _save_session_meta(self) -> None:
        tmp_path: Path | None = None
        try:
            with self._state_lock:
                payload = {
                    "verifiedV2": bool(self._logged_in),
                    "loggedIn": bool(self._logged_in),
                    "sessionState": self._session_state,
                    "lastVerifiedAt": self._last_verified_at,
                    "cachedShopCount": int(self._cached_shop_count),
                    "cachedOrderCount": int(self._cached_order_count),
                    "location": dict(self._location),
                    "addresses": [dict(a) for a in self._synced_addresses[:8]],
                    "syncedCoupons": [dict(c) for c in self._synced_coupons[:50]],
                    "couponsSyncedAt": self._coupons_synced_at,
                    "updatedAt": self._last_synced_at or _utc_iso(),
                }
            self.profile_dir.mkdir(parents=True, exist_ok=True)
            tmp_path = self.profile_dir / f".session_ready.{os.getpid()}.{threading.get_ident()}.tmp"
            tmp_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp_path, self._session_marker)
        except Exception:
            if tmp_path is not None:
                try:
                    tmp_path.unlink(missing_ok=True)
                except Exception:
                    pass

    def _run_loop(self) -> None:
        while True:
            fn, fut = self._tasks.get()
            try:
                result = fn()
                if not fut.done():
                    fut.set_result(result)
            except Exception as exc:
                if not fut.done():
                    fut.set_exception(exc)

    def _ensure_worker(self) -> None:
        with self._state_lock:
            if self._worker is None or not self._worker.is_alive():
                self._worker = threading.Thread(
                    target=self._run_loop,
                    name=f"meituan-playwright-{self.profile_dir.name}",
                    daemon=True,
                )
                self._worker.start()

    def _submit(self, fn: Any, timeout: float = 45.0) -> Any:
        self._ensure_worker()
        fut: concurrent.futures.Future[Any] = concurrent.futures.Future()
        self._tasks.put((fn, fut))
        return fut.result(timeout=timeout)

    def invalidate_menu_cache(self, restaurant_id: str | None = None) -> None:
        with self._state_lock:
            if restaurant_id is None:
                self._menu_cache.clear()
            else:
                self._menu_cache.pop(restaurant_id, None)

    def _build_geopoi_init_script(self) -> str:
        with self._state_lock:
            loc = dict(self._location)
        gcj_lat = float(loc.get("lat") or 39.9087)
        gcj_lng = float(loc.get("lng") or 116.4586)
        poi_label = str(loc.get("address") or "").strip()
        saved_cid = loc.get("cityId")
        saved_city = _short_city_name(str(loc.get("city") or ""))
        if saved_cid and saved_city:
            city_name = saved_city
        else:
            _cid, city_name = resolve_city_meta(poi_label, gcj_lat, gcj_lng, city_id=saved_cid)
        label = poi_label or city_name
        poi_obj = {"lat": gcj_lat, "lng": gcj_lng, "geotype": 2, "poi": label}
        geopoi_str = json.dumps(poi_obj, ensure_ascii=False)
        param_str = json.dumps(
            {
                "geoPOI": poi_obj,
                "lat": gcj_lat,
                "lng": gcj_lng,
                "geotype": 2,
                "addressName": label,
                "pickedPOI": {**poi_obj, "address": None},
                "initialLat": gcj_lat,
                "initialLng": gcj_lng,
                "address": None,
            },
            ensure_ascii=False,
        )
        return (
            "(() => {"
            "  try {"
            "    if (location.hostname && location.hostname.endsWith('meituan.com')) {"
            f"      localStorage.setItem('geopoi', {json.dumps(geopoi_str)});"
            f"      localStorage.setItem('param', {json.dumps(param_str)});"
            "    }"
            "  } catch (e) {}"
            "})();"
        )

    def _apply_location_to_context(self, ctx: Any) -> None:
        if ctx is None:
            return
        with self._state_lock:
            loc = dict(self._location)
        gcj_lat = float(loc.get("lat") or 39.9087)
        gcj_lng = float(loc.get("lng") or 116.4586)
        poi_label = str(loc.get("address") or "").strip()
        saved_cid = loc.get("cityId")
        saved_city = _short_city_name(str(loc.get("city") or ""))
        if saved_cid and saved_city:
            city_id, city_name = str(int(saved_cid)), saved_city
        else:
            city_id, city_name = resolve_city_meta(poi_label, gcj_lat, gcj_lng, city_id=saved_cid)
        if not poi_label:
            poi_label = city_name

        try:
            ctx.set_geolocation({"latitude": gcj_lat, "longitude": gcj_lng})
        except Exception:
            pass

        try:
            latlng_val = urllib.parse.quote(f"{gcj_lat:.6f},{gcj_lng:.6f},{int(time.time() * 1000)}", safe="")
            cityname_val = urllib.parse.quote(city_name, safe="")
            ctx.add_cookies(
                [
                    {"name": "latlng", "value": latlng_val, "domain": ".meituan.com", "path": "/"},
                    {"name": "ci", "value": city_id, "domain": ".meituan.com", "path": "/"},
                    {"name": "cityname", "value": cityname_val, "domain": ".meituan.com", "path": "/"},
                ]
            )
        except Exception:
            pass

        init_js = self._build_geopoi_init_script()
        try:
            for p in list(ctx.pages):
                try:
                    cur = (p.url or "").lower()
                    if "meituan.com" in cur:
                        p.evaluate(init_js)
                except Exception:
                    pass
        except Exception:
            pass

    def _ensure_context(self, headless: bool = False) -> Any:
        if self._context is not None:
            try:
                pages = self._context.pages
                if not pages:
                    self._cleanup_sync()
                else:
                    with self._state_lock:
                        browser_open = self._browser_open
                    # Asymmetry rule:
                    # - Need headed while currently headless -> recreate headed
                    # - Need headless while headed is open (checkout/verify window) -> REUSE headed context!
                    if not headless and not browser_open:
                        self._cleanup_sync()
                    else:
                        return self._context
            except Exception:
                self._cleanup_sync()

        # Release any native browser holding our profile directory lock before launching Playwright
        lockfile = self.profile_dir / "lockfile"
        singleton_lock = self.profile_dir / "SingletonLock"
        if self._is_native_browser_running() or lockfile.exists() or singleton_lock.exists():
            self._close_native_browser_tree()

        from playwright.sync_api import sync_playwright

        self.profile_dir.mkdir(parents=True, exist_ok=True)
        with self._state_lock:
            lat = float(self._location.get("lat") or 39.9087)
            lng = float(self._location.get("lng") or 116.4586)

        channel, _exe_path = _detect_browser_channel()
        launch_kwargs: dict[str, Any] = {
            "user_data_dir": str(self.profile_dir),
            "headless": headless,
            "viewport": {"width": 430, "height": 844},
            "device_scale_factor": 2,
            "is_mobile": True,
            "has_touch": True,
            "user_agent": MOBILE_UA,
            "locale": "zh-CN",
            "timezone_id": "Asia/Shanghai",
            "geolocation": {"latitude": lat, "longitude": lng},
            "permissions": ["geolocation"],
            "ignore_default_args": ["--enable-automation"],
            "args": [
                "--disable-blink-features=AutomationControlled",
                "--no-first-run",
                "--no-default-browser-check",
            ],
        }
        # NEVER silently fall back to bundled Playwright Chromium when Edge or Chrome exists
        # (switching binaries breaks Windows ABE v20 encrypted cookie decryption!)
        if channel is not None:
            launch_kwargs["channel"] = channel

        self._playwright = sync_playwright().start()
        try:
            self._context = self._playwright.chromium.launch_persistent_context(**launch_kwargs)
        except Exception:
            try:
                self._playwright.stop()
            except Exception:
                pass
            self._playwright = None
            self._context = None
            self._page = None
            with self._state_lock:
                self._browser_open = False
            raise

        # Do NOT monkey-patch navigator.webdriver via Object.defineProperty:
        # ignore_default_args=["--enable-automation"] + --disable-blink-features=AutomationControlled
        # already preserves native Edge navigator.webdriver=false, whereas defining an own property
        # triggers 403 Forbidden on Meituan home/shopList.
        self._apply_location_to_context(self._context)
        with self._state_lock:
            self._browser_open = not headless
        pages = self._context.pages
        self._page = pages[0] if pages else self._context.new_page()
        return self._context

    def _cleanup_sync(self) -> None:
        try:
            if self._context is not None:
                self._context.close()
        except Exception:
            pass
        try:
            if self._playwright is not None:
                self._playwright.stop()
        except Exception:
            pass
        self._context = None
        self._page = None
        self._playwright = None
        with self._state_lock:
            self._browser_open = False
            self._auto_close_on_login = False

    def shutdown(self) -> None:
        """Cleanly close Playwright context on process exit (strictly on worker thread)."""
        with self._state_lock:
            worker = self._worker
        if worker is None or not worker.is_alive():
            return
        try:
            self._submit(self._cleanup_sync, timeout=12.0)
        except Exception:
            pass

    def _has_real_auth_cookies(self, page: Any = None) -> bool:
        """
        Strict cookie check against Meituan domains:
        - Ignores expired cookies
        - Keeps non-empty values per name (prevents empty subdomain cookie overwriting .meituan.com)
        - Accepts positive numeric userId/waimai_userid/u (len >= 4) OR strong auth token
          (token/waimai_token/lt len >= 20), explicitly rejecting userTicket/logan_session_token alone.
        """
        if self._context is None:
            return False
        try:
            cookies = self._context.cookies(
                [
                    "https://h5.waimai.meituan.com",
                    "https://i.waimai.meituan.com",
                    "https://meituan.com",
                    "https://passport.meituan.com",
                ]
            )
            now = time.time()
            by_name: dict[str, str] = {}
            for c in cookies:
                exp = c.get("expires")
                if isinstance(exp, (int, float)) and exp > 0 and exp < now:
                    continue
                name = str(c.get("name") or "").strip()
                val = str(c.get("value") or "").strip()
                if not name or not val:
                    continue
                if name not in by_name or len(val) > len(by_name[name]):
                    by_name[name] = val

            has_valid_uid = any(
                (v := by_name.get(k, "")).isdigit() and len(v) >= 4 and int(v) > 0
                for k in ("userId", "userid", "waimai_userid", "u")
            )
            has_valid_token = any(
                len(v := by_name.get(k, "")) >= 20 and not v.lower().startswith("guest")
                for k in ("token", "waimai_token", "lt")
            )

            if not (has_valid_uid or has_valid_token):
                return False

            target_page = page if page is not None else self._page
            if target_page is not None:
                try:
                    cur_url = target_page.url or ""
                    if _is_login_url(cur_url):
                        return False
                except Exception:
                    pass

            return True
        except Exception:
            return False

    def _mark_session_verified(self) -> None:
        now_iso = _utc_iso()
        with self._state_lock:
            self._logged_in = True
            self._session_state = "verified_live"
            self._session_expired = False
            self._last_verified_at = now_iso
            self._last_synced_at = now_iso
            self._needs_verification = False
            self._verify_url = None
            self._last_error = None

    def _mark_session_expired(self) -> str:
        msg = "美团登录状态已过期，点一下重新连接即可恢复附近真店"
        with self._state_lock:
            self._logged_in = False
            self._session_state = "expired"
            self._session_expired = True
            self._needs_verification = False
            self._verify_url = None
            self._last_error = msg
            self._search_cache.clear()
        self._save_session_meta()
        return msg

    def _detect_session_expiry(
        self,
        page: Any,
        captured_payloads: list[Any] | None = None,
    ) -> bool:
        """Detect whether a cached or active Meituan session expired via URL, JSON responses, or cookies."""
        try:
            cur_url = (page.url or "") if page is not None else ""
        except Exception:
            cur_url = ""
        if _is_verify_url(cur_url):
            return False
        if _is_login_url(cur_url):
            return True

        expiry_phrases = ("未登录", "登录已过期", "请先登录", "token失效", "登录失效")
        for payload in captured_payloads or []:
            for node in _iter_json_dicts(payload, max_depth=4):
                code = node.get("code")
                if code in (401, "401"):
                    return True
                msg_val = node.get("msg") or node.get("message") or node.get("errorMsg")
                if isinstance(msg_val, str) and any(p in msg_val for p in expiry_phrases):
                    return True

        if not self._has_real_auth_cookies(page):
            return True
        return False

    def _sync_login_state_from_context(self) -> bool:
        if self._context is None:
            return self.is_logged_in()
        try:
            pages = self._context.pages
            if not pages:
                self._cleanup_sync()
                return self.is_logged_in()
        except Exception:
            self._cleanup_sync()
            return self.is_logged_in()

        matched = self._has_real_auth_cookies(self._page)
        with self._state_lock:
            was_logged_in = self._logged_in
            auto_close = self._auto_close_on_login
            browser_open = self._browser_open

        if matched:
            self._mark_session_verified()
            self._save_session_meta()
            if auto_close and browser_open and not was_logged_in:
                try:
                    self._pull_addresses_from_active_context()
                except Exception:
                    pass
                self._cleanup_sync()
        else:
            if was_logged_in:
                self._mark_session_expired()
        return self.is_logged_in()

    def _extract_addresses_from_dom(self, page: Any) -> list[dict[str, Any]]:
        try:
            raw_texts = page.evaluate(
                """() => {
                    const out = [];
                    const seen = new Set();
                    const nodes = document.querySelectorAll('[class*="addr"], [class*="address"], li, section');
                    for (const el of nodes) {
                        const text = (el.innerText || '').trim();
                        if (!text || text.length < 6 || text.length > 160) continue;
                        const lines = text.split('\\n').map(s => s.trim()).filter(Boolean);
                        if (lines.length < 1 || lines.length > 5) continue;
                        const first = lines[0];
                        if (/(新增|添加|管理|编辑|删除|我的收货地址|请选择|重新定位|定位中)/.test(first)) continue;
                        if (/(省|市|区|县|路|街|道|巷|号|大厦|广场|小区|花园|公寓|园区|中心|村|栋|室)/.test(first)) {
                            if (!seen.has(first)) {
                                seen.add(first);
                                out.push(first);
                                if (out.length >= 6) break;
                            }
                        }
                    }
                    return out;
                }"""
            )
        except Exception:
            return []

        found: list[dict[str, Any]] = []
        for addr_text in raw_texts or []:
            if not isinstance(addr_text, str):
                continue
            clean = addr_text.strip()
            if len(clean) < 4:
                continue
            lat_v: float | None = None
            lng_v: float | None = None
            try:
                geo = geocode_address(clean, fallback_city=str(self._location.get("city") or ""), timeout=3.0)
                if geo.get("resolved") and geo.get("lat") is not None and geo.get("lng") is not None:
                    lat_v = round(float(geo["lat"]), 6)
                    lng_v = round(float(geo["lng"]), 6)
            except Exception:
                pass
            found.append({"address": clean, "lat": lat_v, "lng": lng_v})
        return found

    def _apply_synced_addresses(self, found: list[dict[str, Any]], ctx: Any = None) -> None:
        if not found:
            return
        applied_new_loc = False
        should_auto_apply = False
        with self._state_lock:
            self._synced_addresses = found[:8]
            should_auto_apply = (
                self._location.get("source") in ("default", "ip")
                or not str(self._location.get("address") or "").strip()
            )
            fallback_city = str(self._location.get("city") or "")

        if should_auto_apply:
            first = found[0]
            addr_str = str(first.get("address") or "").strip()
            lat_v = first.get("lat")
            lng_v = first.get("lng")
            city_full = ""
            city_id: int | None = None
            if not (lat_v and lng_v) and addr_str:
                try:
                    geo = geocode_address(addr_str, fallback_city=fallback_city, timeout=3.5)
                    if geo.get("resolved") and geo.get("lat") is not None and geo.get("lng") is not None:
                        lat_v = float(geo["lat"])
                        lng_v = float(geo["lng"])
                        city_full = str(geo.get("city") or "").strip()
                        if geo.get("cityId"):
                            city_id = int(geo["cityId"])
                except Exception:
                    pass
            if lat_v and lng_v:
                lat_f = round(float(lat_v), 6)
                lng_f = round(float(lng_v), 6)
                if not city_full or not city_id:
                    try:
                        rgeo = reverse_geocode(lat_f, lng_f, coord_type="gcj02", timeout=3.0)
                        city_full = city_full or str(rgeo.get("city") or "").strip()
                        if rgeo.get("cityId"):
                            city_id = city_id or int(rgeo["cityId"])
                    except Exception:
                        pass
                if not city_full or not city_id:
                    ncid, _nshort, nfull = nearest_known_city(lat_f, lng_f)
                    city_full = city_full or nfull
                    city_id = city_id or int(ncid)
                new_loc = {
                    "lat": lat_f,
                    "lng": lng_f,
                    "address": addr_str or city_full,
                    "source": "meituan_synced",
                    "city": city_full,
                    "cityId": int(city_id),
                    "locationKey": _make_location_key(lat_f, lng_f),
                }
                with self._state_lock:
                    self._location = new_loc
                    self._menu_cache.clear()
                    self._search_cache.clear()
                applied_new_loc = True

        self._save_session_meta()
        active_ctx = ctx or self._context
        if applied_new_loc and active_ctx is not None:
            self._apply_location_to_context(active_ctx)

    def _pull_addresses_from_active_context(self, ctx: Any = None) -> list[dict[str, Any]]:
        """Best-effort saved-address pull (capped at 8s/step; never fails verify_session or flips _logged_in)."""
        active_ctx = ctx or self._context
        if active_ctx is None:
            with self._state_lock:
                return [dict(a) for a in self._synced_addresses]

        page = None
        try:
            page = active_ctx.new_page()
            captured: list[Any] = []

            def on_resp(resp: Any) -> None:
                try:
                    u = (resp.url or "").lower()
                    if any(
                        k in u
                        for k in (
                            "address/list",
                            "openh5/address",
                            "user/address",
                            "address/get",
                            "getaddresslist",
                            "tsp/open",
                            "address",
                            "addr",
                        )
                    ):
                        parsed = _extract_json_response(resp)
                        if parsed is not None:
                            captured.append(parsed)
                except Exception:
                    pass

            page.on("response", on_resp)
            for url in (MEITUAN_ADDRESS_URL, MEITUAN_HOME_URL):
                try:
                    page.goto(url, wait_until="domcontentloaded", timeout=8000)
                    page.wait_for_timeout(1500)
                except Exception as exc:
                    logger.warning("[pull_addresses] goto %s slow/skipped: %s", url, exc)
                    continue

                if captured:
                    for payload in list(captured):
                        try:
                            self._extract_addresses_from_payload(payload, ctx=active_ctx)
                        except Exception:
                            pass
                    with self._state_lock:
                        if self._synced_addresses:
                            break

                # DOM fallback on address page when API response wasn't intercepted
                if url == MEITUAN_ADDRESS_URL:
                    with self._state_lock:
                        has_addrs = bool(self._synced_addresses)
                    if not has_addrs:
                        dom_addrs = self._extract_addresses_from_dom(page)
                        if dom_addrs:
                            self._apply_synced_addresses(dom_addrs, ctx=active_ctx)
                            break
        except Exception as exc:
            logger.warning("[pull_addresses] skipped safely: %s", exc)
        finally:
            if page is not None:
                try:
                    page.close()
                except Exception:
                    pass

        with self._state_lock:
            return [dict(a) for a in self._synced_addresses]

    def _close_native_browser_tree(self) -> None:
        """
        Gracefully close the native Edge/Chrome window holding this isolated profile_dir
        so Chromium flushes Default\\Network\\Cookies SQLite cleanly, waiting up to 4.0s
        before force-terminating remaining processes, then wait until lockfile & Cookies
        are unlocked (up to 3.0s).
        """
        with self._state_lock:
            native_proc = self._native_proc

        if os.name == "nt":
            try:
                target = str(self.profile_dir.resolve()).replace("'", "''")
                tracked_pid = int(native_proc.pid) if native_proc is not None else 0
                ps_cmd = (
                    f"$target = '{target}'; "
                    f"$trackedPid = {tracked_pid}; "
                    "$findProcs = { "
                    "  Get-CimInstance Win32_Process | Where-Object { "
                    "    ($_.Name -eq 'msedge.exe' -or $_.Name -eq 'chrome.exe') -and "
                    "    (($_.CommandLine -and $_.CommandLine.IndexOf($target, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) "
                    "      -or ($trackedPid -gt 0 -and $_.ProcessId -eq $trackedPid)) "
                    "  } "
                    "}; "
                    "$procs = & $findProcs; "
                    "if ($procs) { "
                    "  foreach ($p in $procs) { "
                    "    try { "
                    "      $gp = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue; "
                    "      if ($gp -and $gp.MainWindowHandle -ne 0) { $gp.CloseMainWindow() | Out-Null } "
                    "    } catch {} "
                    "  } "
                    "  $deadline = (Get-Date).AddSeconds(4.0); "
                    "  while ((Get-Date) -lt $deadline) { "
                    "    Start-Sleep -Milliseconds 200; "
                    "    if (-not (& $findProcs)) { break } "
                    "  } "
                    "  $remaining = & $findProcs; "
                    "  if ($remaining) { "
                    "    foreach ($p in $remaining) { "
                    "      Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue "
                    "    } "
                    "  } "
                    "}"
                )
                subprocess.run(
                    ["powershell", "-NoProfile", "-Command", ps_cmd],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=10,
                )
            except Exception:
                pass

            if native_proc is not None and native_proc.poll() is None:
                try:
                    subprocess.run(
                        ["taskkill", "/F", "/T", "/PID", str(native_proc.pid)],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        timeout=5,
                    )
                except Exception:
                    try:
                        native_proc.kill()
                    except Exception:
                        pass
        else:
            if native_proc is not None and native_proc.poll() is None:
                try:
                    native_proc.terminate()
                    native_proc.wait(timeout=4.0)
                except Exception:
                    try:
                        native_proc.kill()
                    except Exception:
                        pass

        with self._state_lock:
            self._native_proc = None

        # Wait up to 3.0s until lockfile is gone AND Default\Network\Cookies is readable/writable
        lockfile = self.profile_dir / "lockfile"
        cookies_db = self.profile_dir / "Default" / "Network" / "Cookies"
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline:
            lock_ok = not lockfile.exists()
            if not lock_ok:
                try:
                    lockfile.unlink(missing_ok=True)
                    lock_ok = not lockfile.exists()
                except Exception:
                    lock_ok = False

            cookies_ok = True
            if cookies_db.exists():
                try:
                    with open(cookies_db, "r+b"):
                        pass
                except OSError:
                    cookies_ok = False

            if lock_ok and cookies_ok:
                break
            time.sleep(0.15)

    def _launch_native_app_window(self, url: str, width: int = 1040, height: int = 740) -> bool:
        if not _is_interactive_desktop():
            return False
        _channel, browser_exe = _detect_browser_channel()
        if not browser_exe:
            return False
        self._cleanup_sync()
        self._close_native_browser_tree()
        self.profile_dir.mkdir(parents=True, exist_ok=True)
        cmd = [
            browser_exe,
            f"--user-data-dir={self.profile_dir}",
            f"--app={url}",
            f"--window-size={width},{height}",
            "--disable-background-mode",
            "--no-first-run",
            "--no-default-browser-check",
        ]
        popen_kwargs: dict[str, Any] = {}
        if os.name == "nt":
            si = subprocess.STARTUPINFO()
            si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            si.wShowWindow = 1  # SW_SHOWNORMAL
            popen_kwargs["startupinfo"] = si
            popen_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
        proc = subprocess.Popen(cmd, **popen_kwargs)
        with self._state_lock:
            self._native_proc = proc
        return True

    def _verify_page_session(self, ctx: Any) -> dict[str, Any]:
        """
        Server-backed session verification against MEITUAN_MINE_URL.
        Captures openh5/account/center + address/list and explicitly detects verify.meituan.com.
        """
        page = ctx.new_page()
        account_center_resps: list[dict[str, Any]] = []
        address_resps: list[Any] = []

        def on_response(resp: Any) -> None:
            u = (resp.url or "").lower()
            if "openh5/account/center" in u or "account/center" in u:
                parsed = _extract_json_response(resp)
                if isinstance(parsed, dict):
                    account_center_resps.append(parsed)
            elif "address/list" in u:
                parsed = _extract_json_response(resp)
                if parsed is not None:
                    address_resps.append(parsed)

        page.on("response", on_response)
        try:
            page.goto(MEITUAN_MINE_URL, wait_until="domcontentloaded", timeout=22000)

            # Wait up to ~5s for /openh5/account/center or a login/verify redirect
            deadline = time.monotonic() + 5.0
            while time.monotonic() < deadline:
                cur = page.url or ""
                if _is_verify_url(cur) or _is_login_url(cur):
                    break
                if account_center_resps:
                    page.wait_for_timeout(300)
                    break
                page.wait_for_timeout(250)

            cur_url = page.url or ""
            if _is_verify_url(cur_url):
                msg = "美团需要完成一次安全滑块验证，点一下「打开验证窗口」滑完就能继续。"
                with self._state_lock:
                    self._logged_in = False
                    self._session_state = "needs_verification"
                    self._needs_verification = True
                    self._verify_url = cur_url
                    self._last_error = msg
                    addrs = [dict(a) for a in self._synced_addresses]
                self._save_session_meta()
                return {
                    "loggedIn": False,
                    "needsVerification": True,
                    "verifyUrl": cur_url,
                    "addresses": addrs,
                    "message": msg,
                }

            logged_in: bool | None = None
            if _is_login_url(cur_url):
                logged_in = False
            elif account_center_resps:
                resp_obj = account_center_resps[-1]
                code = resp_obj.get("code")
                msg_text = str(resp_obj.get("msg") or resp_obj.get("message") or "")
                raw_data = _unwrap_json_tree(resp_obj.get("data"))
                if code in (401, "401") or any(k in msg_text for k in ("未登录", "请先登录", "登录已过期", "登录失效")):
                    logged_in = False
                elif code in (0, "0"):
                    has_user_info = False
                    for d in _iter_json_dicts(raw_data):
                        for key in (
                            "userId", "user_id", "userid", "userName", "username",
                            "nickName", "nickname", "mobile", "phone", "headImg", "avatar", "avatarUrl",
                        ):
                            v = d.get(key)
                            if v not in (None, "", 0, "0", False):
                                has_user_info = True
                                break
                        if has_user_info:
                            break
                    if has_user_info:
                        logged_in = True

            if logged_in is None:
                try:
                    body_text = page.inner_text("body") or ""
                except Exception:
                    body_text = ""
                has_login_prompt = any(k in body_text for k in ("发送验证码", "立即登录", "登录/注册"))
                logged_in = (not has_login_prompt) and self._has_real_auth_cookies(page)

            if logged_in:
                self._mark_session_verified()
                for payload in address_resps:
                    try:
                        self._extract_addresses_from_payload(payload, ctx=ctx)
                    except Exception:
                        pass
                self._save_session_meta()
                try:
                    self._pull_addresses_from_active_context(ctx)
                except Exception as exc:
                    logger.warning("[verify_page_session] pull addresses skipped: %s", exc)
                # Ensure first synced address auto-applies when current location is still default or IP-based
                with self._state_lock:
                    need_apply = (
                        self._location.get("source") in ("default", "ip")
                        and bool(self._synced_addresses)
                    )
                    synced_copy = [dict(a) for a in self._synced_addresses]
                if need_apply and synced_copy:
                    self._apply_synced_addresses(synced_copy, ctx=ctx)
                with self._state_lock:
                    addrs = [dict(a) for a in self._synced_addresses]
                return {
                    "loggedIn": True,
                    "needsVerification": False,
                    "verifyUrl": None,
                    "addresses": addrs,
                    "message": "美团账号已连接！正在后台为你同步附近真店。",
                }

            with self._state_lock:
                was_logged = self._logged_in
                self._logged_in = False
                self._session_state = "expired" if was_logged else "disconnected"
                self._session_expired = bool(was_logged)
                self._needs_verification = False
                self._verify_url = None
                addrs = [dict(a) for a in self._synced_addresses]
            self._save_session_meta()
            return {
                "loggedIn": False,
                "needsVerification": False,
                "verifyUrl": None,
                "addresses": addrs,
                "message": "还没有检测到美团登录成功，请先在登录页完成登录再点一次核验。",
            }
        finally:
            try:
                page.close()
            except Exception:
                pass

    def verify_session(self) -> dict[str, Any]:
        """Active closed-loop check against Meituan `/mine` to guarantee session is genuinely authenticated."""
        def _verify() -> dict[str, Any]:
            with self._state_lock:
                self._last_error = None
            # Release our own Playwright context FIRST so _close_native_browser_tree never kills it
            self._cleanup_sync()
            self._close_native_browser_tree()

            ctx = self._ensure_context(headless=True)
            try:
                return self._verify_page_session(ctx)
            except Exception as exc:
                msg = friendly_error(exc, context="核验美团登录")
                with self._state_lock:
                    was_logged = self._logged_in
                    self._logged_in = False
                    self._session_state = "expired" if was_logged else "disconnected"
                    self._session_expired = bool(was_logged)
                    self._last_error = msg
                self._save_session_meta()
                return {
                    "loggedIn": False,
                    "needsVerification": False,
                    "verifyUrl": None,
                    "addresses": [],
                    "message": msg,
                }

        try:
            return self._submit(_verify, timeout=45.0)
        except Exception as exc:
            msg = friendly_error(exc, context="核验美团登录")
            with self._state_lock:
                self._last_error = msg
            return {
                "loggedIn": False,
                "needsVerification": False,
                "verifyUrl": None,
                "addresses": [],
                "message": msg,
            }

    def set_location(
        self,
        lat: float | None,
        lng: float | None,
        address: str = "",
        source: str = "manual",
        coord_type: str = "gcj02",
    ) -> dict[str, Any]:
        clean_addr = (address or "").strip()
        warning = ""
        method = "manual"
        city_full = ""
        city_id: int | None = None

        if lat is not None and lng is not None:
            resolved_lat = float(lat)
            resolved_lng = float(lng)
            ct = (coord_type or "").strip().lower()
            if ct == "wgs84" or (source == "gps" and ct != "gcj02"):
                resolved_lat, resolved_lng = wgs84_to_gcj02(resolved_lat, resolved_lng)
            else:
                resolved_lat, resolved_lng = round(resolved_lat, 6), round(resolved_lng, 6)

            if is_generic_gps_label(clean_addr):
                rgeo = reverse_geocode(resolved_lat, resolved_lng, coord_type="gcj02")
                city_full = str(rgeo.get("city") or "").strip()
                raw_cid = rgeo.get("cityId")
                city_id = int(raw_cid) if raw_cid else None
                final_addr = str(rgeo.get("address") or "").strip()
                method = str(rgeo.get("source") or "reverse_geocode")
                if not city_full or not city_id:
                    ncid, _nshort, nfull = nearest_known_city(resolved_lat, resolved_lng)
                    city_full = city_full or nfull
                    city_id = city_id or int(ncid)
                if not final_addr:
                    final_addr = f"{city_full}附近"
            else:
                # Match preset fast path first, else reverse-geocode for exact 340+ cityId
                for preset in PRESET_LOCATIONS:
                    if (
                        abs(float(preset["lat"]) - resolved_lat) < 0.002
                        and abs(float(preset["lng"]) - resolved_lng) < 0.002
                    ):
                        city_full = str(preset["city"])
                        city_id = int(preset["cityId"])
                        method = "preset_coords"
                        break
                if not city_id or not city_full:
                    try:
                        rgeo = reverse_geocode(resolved_lat, resolved_lng, coord_type="gcj02")
                        city_full = city_full or str(rgeo.get("city") or "").strip()
                        if rgeo.get("cityId"):
                            city_id = city_id or int(rgeo["cityId"])
                    except Exception:
                        pass
                if not city_id or not city_full:
                    ncid, _nshort, nfull = nearest_known_city(resolved_lat, resolved_lng)
                    city_full = city_full or nfull
                    city_id = city_id or int(ncid)
                final_addr = clean_addr
                if method == "manual":
                    method = "coords_direct"
        else:
            fallback_city = str(self.get_location().get("city") or "")
            geo = geocode_address(clean_addr, fallback_city=fallback_city)
            if not geo.get("resolved"):
                warn_msg = str(
                    geo.get("warning")
                    or "未能识别该地址的精确坐标，请加上城市名或从搜索下拉中选择一个地点"
                )
                return {
                    "ok": False,
                    "resolved": False,
                    "resolutionMethod": str(geo.get("method") or "unresolved"),
                    "warning": warn_msg,
                    "error": warn_msg,
                    "location": self.get_location(),
                    "status": self.get_status(),
                }
            resolved_lat = round(float(geo["lat"]), 6)
            resolved_lng = round(float(geo["lng"]), 6)
            city_full = str(geo.get("city") or "").strip()
            raw_cid = geo.get("cityId")
            city_id = int(raw_cid) if raw_cid else None
            if not city_full or not city_id:
                ncid, _nshort, nfull = nearest_known_city(resolved_lat, resolved_lng)
                city_full = city_full or nfull
                city_id = city_id or int(ncid)
            final_addr = clean_addr or str(geo.get("address") or city_full)
            method = str(geo.get("method") or "geocode")
            warning = str(geo.get("warning") or "")

        loc_key = _make_location_key(resolved_lat, resolved_lng)
        new_loc = {
            "lat": round(resolved_lat, 6),
            "lng": round(resolved_lng, 6),
            "address": final_addr,
            "source": source,
            "city": city_full,
            "cityId": int(city_id),
            "locationKey": loc_key,
        }
        with self._state_lock:
            self._location = new_loc
            self._menu_cache.clear()
            self._search_cache.clear()
            self._last_search_meta["locationKey"] = loc_key
            has_context = self._context is not None
        self._save_session_meta()
        if has_context:
            try:
                self._submit(lambda: self._apply_location_to_context(self._context), timeout=10.0)
            except Exception as exc:
                logger.warning("[set_location] sync context skipped: %s", exc)
        return {
            "ok": True,
            "resolved": True,
            "resolutionMethod": method,
            "warning": warning,
            "location": self.get_location(),
            "status": self.get_status(),
        }

    def is_logged_in(self) -> bool:
        with self._state_lock:
            return bool(self._logged_in)

    def _is_native_browser_running(self) -> bool:
        with self._state_lock:
            proc = self._native_proc
            if proc is None:
                return False
            if proc.poll() is None:
                return True
            self._native_proc = None
            return False

    def _find_native_browser(self) -> str | None:
        return _detect_browser_channel()[1]

    def get_status(self) -> dict[str, Any]:
        """Non-blocking <1ms status read from lock-protected state (never blocks on Playwright worker)."""
        native_running = self._is_native_browser_running()
        try:
            has_profile = self.profile_dir.exists() and any(self.profile_dir.iterdir())
        except Exception:
            has_profile = False
        with self._state_lock:
            loc = dict(self._location)
            loc_key = str(
                loc.get("locationKey")
                or _make_location_key(float(loc.get("lat") or 39.9087), float(loc.get("lng") or 116.4586))
            )
            return {
                "connected": self._logged_in,
                "loggedIn": self._logged_in,
                "sessionState": self._session_state,
                "lastVerifiedAt": self._last_verified_at,
                "sessionExpired": self._session_expired,
                "locationKey": loc_key,
                "browserOpen": self._browser_open or native_running,
                "nativeBrowserOpen": native_running,
                "desktopInteractive": _is_interactive_desktop(),
                "liveViewActive": self._live_view_active,
                "hasProfile": has_profile,
                "location": loc,
                "syncedAddresses": [dict(a) for a in self._synced_addresses],
                "presetLocations": PRESET_LOCATIONS,
                "lastSyncedAt": self._last_synced_at,
                "lastError": self._last_error,
                "needsVerification": self._needs_verification,
                "verifyUrl": self._verify_url,
                "cachedShopCount": self._cached_shop_count,
                "cachedOrderCount": self._cached_order_count,
                "cachedCouponCount": len(self._synced_coupons),
                "couponsSyncedAt": self._coupons_synced_at,
            }

    def open_login_window(self, auto_close: bool = True, prefill_phone: str = "") -> dict[str, Any]:
        """
        Launches a genuine native Edge/Chrome window pointing to the isolated per-user profile directory.
        """
        def _open() -> dict[str, Any]:
            with self._state_lock:
                self._last_error = None
                self._needs_verification = False
                self._verify_url = None

            if not _is_interactive_desktop():
                msg = "已为你切换到站内实时页面，可直接在页面里完成登录操作"
                return {
                    "browserOpen": False,
                    "nativeBrowserOpen": False,
                    "desktopInteractive": False,
                    "loggedIn": self.is_logged_in(),
                    "message": msg,
                }

            if self._launch_native_app_window(MEITUAN_PC_LOGIN_URL, width=1040, height=740):
                return {
                    "browserOpen": True,
                    "nativeBrowserOpen": True,
                    "desktopInteractive": True,
                    "loggedIn": self.is_logged_in(),
                    "message": "已打开美团官方登录窗口（支持扫码、手机验证码或微信/QQ登录），登录成功后回到这里点核验即可！",
                }

            self._ensure_context(headless=False)
            with self._state_lock:
                self._auto_close_on_login = auto_close
            assert self._page is not None
            try:
                self._page.bring_to_front()
                self._page.goto(MEITUAN_LOGIN_URL, wait_until="domcontentloaded", timeout=30000)
                if prefill_phone:
                    self._page.locator("#phoneNumInput").fill(prefill_phone)
            except Exception as exc:
                with self._state_lock:
                    self._last_error = friendly_error(exc, context="打开美团登录页")
            self._sync_login_state_from_context()
            with self._state_lock:
                browser_open = self._browser_open
            return {
                "browserOpen": browser_open,
                "nativeBrowserOpen": False,
                "loggedIn": self.is_logged_in(),
                "message": "已打开美团登录页，完成登录后回到这里点击核验即可同步附近真店。",
            }

        try:
            return self._submit(_open, timeout=45.0)
        except Exception as exc:
            msg = friendly_error(exc, context="打开美团登录页")
            with self._state_lock:
                self._last_error = msg
            return {
                "browserOpen": False,
                "nativeBrowserOpen": False,
                "desktopInteractive": _is_interactive_desktop(),
                "loggedIn": self.is_logged_in(),
                "message": msg,
            }

    def import_cookie_string(self, cookie_header: str) -> dict[str, Any]:
        raw = (cookie_header or "").strip()
        if raw.lower().startswith("cookie:"):
            raw = raw[7:].strip()
        pairs: list[tuple[str, str]] = []
        seen_names: set[str] = set()
        for part in raw.split(";"):
            if "=" not in part:
                continue
            name, value = part.split("=", 1)
            name, value = name.strip(), value.strip()
            if not name or not value:
                continue
            if name.lower() in SET_COOKIE_ATTRS:
                continue
            if name not in seen_names:
                seen_names.add(name)
                pairs.append((name, value))
        if not pairs:
            raise ValueError("未解析到有效 Cookie，请完整复制美团网页的 Cookie 字符串")

        def _import() -> dict[str, Any]:
            # Clean up Playwright context FIRST, then close native browser cleanly
            self._cleanup_sync()
            self._close_native_browser_tree()
            ctx = self._ensure_context(headless=True)
            cookie_objs = [
                {
                    "name": name,
                    "value": value,
                    "domain": ".meituan.com",
                    "path": "/",
                }
                for name, value in pairs
            ]
            try:
                ctx.add_cookies(cookie_objs)
            except Exception:
                # Fall back to injecting valid cookies one-by-one if a single entry is malformed
                for obj in cookie_objs:
                    try:
                        ctx.add_cookies([obj])
                    except Exception:
                        pass

            res = self._verify_page_session(ctx)
            if res.get("needsVerification"):
                return res
            if res.get("loggedIn"):
                return {
                    "loggedIn": True,
                    "needsVerification": False,
                    "verifyUrl": None,
                    "addresses": res.get("addresses") or [],
                    "message": "Cookie 验真通过！美团账号已成功连接并切入后台静默模式。",
                }
            raise RuntimeError("导入的 Cookie 已过期或未包含美团登录凭证，请重新登录美团后再复制")

        try:
            return self._submit(_import, timeout=45.0)
        except (ValueError, RuntimeError) as exc:
            msg = friendly_error(exc, context="导入登录凭证")
            with self._state_lock:
                self._last_error = msg
            raise RuntimeError(msg) from exc
        except Exception as exc:
            msg = friendly_error(exc, context="导入登录凭证")
            with self._state_lock:
                self._last_error = msg
            raise RuntimeError(msg) from exc

    @staticmethod
    def _has_visible_captcha(page: Any) -> tuple[bool, str]:
        """
        Check whether a REAL visible captcha/yoda widget is displayed on the page.
        Meituan H5 pre-mounts three EMPTY hidden placeholders (#secYodaRoot, #smdcodeYodaRoot,
        #thirdYodaRoot), so checking `.count() > 0` causes 100% false positives.
        """
        try:
            res = page.evaluate(
                """() => {
                    const isVis = (el) => {
                        if (!el) return false;
                        const st = window.getComputedStyle(el);
                        if (!st || st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
                        const r = el.getBoundingClientRect();
                        return r.width >= 30 && r.height >= 30;
                    };
                    const iframes = document.querySelectorAll('iframe[src*="verify.meituan.com"], iframe[src*="yoda"], iframe[src*="captcha"]');
                    for (const f of iframes) {
                        if (isVis(f)) return { active: true, url: f.getAttribute('src') || '' };
                    }
                    const roots = document.querySelectorAll('#secYodaRoot, #smdcodeYodaRoot, #thirdYodaRoot');
                    for (const root of roots) {
                        if (root.childElementCount > 0 && isVis(root)) {
                            const innerIframe = root.querySelector('iframe');
                            return { active: true, url: (innerIframe && innerIframe.getAttribute('src')) || '' };
                        }
                    }
                    const txt = (document.body && document.body.innerText) || '';
                    if (/拖动滑块|滑动拼图|点击与.*相同|请完成安全验证|滑动验证/.test(txt)) {
                        return { active: true, url: '' };
                    }
                    return { active: false, url: '' };
                }"""
            )
            if isinstance(res, dict) and res.get("active"):
                return True, str(res.get("url") or "")
        except Exception:
            pass
        return False, ""

    @staticmethod
    def _ensure_login_agreement_checked(page: Any) -> None:
        """Click the visible #iloginUserConfirm wrapper so iLoginComp's JS state registers agreement."""
        try:
            checked = page.evaluate(
                "() => { const cb = document.querySelector('#inputChecked'); return !!(cb && cb.checked); }"
            )
            if not checked:
                label = page.locator("#iloginUserConfirm")
                if label.count() > 0:
                    label.first.click(force=True)
                    page.wait_for_timeout(150)
                still_unchecked = page.evaluate(
                    "() => { const cb = document.querySelector('#inputChecked'); return !(cb && cb.checked); }"
                )
                if still_unchecked:
                    page.evaluate(
                        """() => {
                            const cb = document.querySelector('#inputChecked');
                            if (cb && !cb.checked) {
                                cb.checked = true;
                                cb.dispatchEvent(new Event('change', { bubbles: true }));
                                cb.dispatchEvent(new Event('click', { bubbles: true }));
                            }
                        }"""
                    )
        except Exception:
            pass

    @staticmethod
    def _read_visible_login_tip(page: Any) -> str:
        """Read ONLY visible error/toast tips (never hidden #confirmTip placeholders)."""
        try:
            tip = page.evaluate(
                """() => {
                    const isVis = (el) => {
                        if (!el) return false;
                        const st = window.getComputedStyle(el);
                        if (!st || st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
                        const r = el.getBoundingClientRect();
                        return r.width > 0 && r.height > 0;
                    };
                    const selectors = [
                        '#iLoginCompShowTip',
                        '#iLoginCompModel',
                        '#confirmTip',
                        '.iLoginComp-user-account-tip',
                        '[class*="toast"]',
                        '[class*="error"]',
                    ];
                    for (const sel of selectors) {
                        for (const el of document.querySelectorAll(sel)) {
                            if (isVis(el)) {
                                const t = (el.innerText || '').trim();
                                if (t && t.length <= 120) return t;
                            }
                        }
                    }
                    return '';
                }"""
            )
            return str(tip or "").strip()
        except Exception:
            return ""

    def send_sms_code(self, phone: str) -> dict[str, Any]:
        clean_phone = re.sub(r"\D", "", phone)
        if len(clean_phone) != 11:
            raise ValueError("请输入 11 位中国大陆手机号")

        def _send() -> dict[str, Any]:
            with self._state_lock:
                self._last_error = None
            if self._is_native_browser_running():
                self._close_native_browser_tree()
            with self._state_lock:
                want_headless = not self._browser_open
            self._ensure_context(headless=want_headless)
            assert self._page is not None

            sms_api_notes: list[dict[str, Any]] = []

            def on_resp(resp: Any) -> None:
                u = (resp.url or "").lower()
                if any(k in u for k in ("sendcode", "mobilecode", "smscode", "verifycode", "passport", "login")):
                    parsed = _extract_json_response(resp)
                    if isinstance(parsed, dict):
                        sms_api_notes.append(parsed)

            self._page.on("response", on_resp)
            try:
                # Ensure mobile UA & viewport before loading H5 SMS login page
                try:
                    cdp = self._context.new_cdp_session(self._page)
                    cdp.send(
                        "Emulation.setUserAgentOverride",
                        {"userAgent": MOBILE_UA, "acceptLanguage": "zh-CN,zh;q=0.9"},
                    )
                    cdp.detach()
                    self._page.set_viewport_size({"width": 430, "height": 844})
                except Exception:
                    pass
                self._page.goto(MEITUAN_LOGIN_URL, wait_until="domcontentloaded", timeout=30000)
                self._page.wait_for_timeout(1800)

                cur_url = self._page.url or ""
                if _is_verify_url(cur_url):
                    msg = "美团需要完成一次安全滑块验证，点一下「打开验证窗口」滑完再试。"
                    with self._state_lock:
                        self._session_state = "needs_verification"
                        self._needs_verification = True
                        self._verify_url = cur_url
                        self._last_error = msg
                    return {
                        "sent": False,
                        "alreadyLoggedIn": False,
                        "needsCaptcha": True,
                        "needsVerification": True,
                        "verifyUrl": cur_url,
                        "message": msg,
                    }

                if not _is_login_url(cur_url) and self._has_real_auth_cookies(self._page):
                    self._mark_session_verified()
                    self._save_session_meta()
                    return {
                        "sent": False,
                        "alreadyLoggedIn": True,
                        "needsCaptcha": False,
                        "needsVerification": False,
                        "verifyUrl": None,
                        "message": "你的美团账号已经处于登录状态，无需重复登录！",
                    }

                phone_input = self._page.locator("#phoneNumInput")
                phone_input.wait_for(state="visible", timeout=10000)
                phone_input.click()
                phone_input.fill(clean_phone)
                self._page.wait_for_timeout(200)

                self._ensure_login_agreement_checked(self._page)

                send_btn = self._page.locator("#sendCodeBtn")
                send_btn.wait_for(state="visible", timeout=6000)
                send_btn.click(force=True)

                # Poll up to 6s for countdown (SMS sent!), visible captcha, visible toast, or redirect
                deadline = time.monotonic() + 6.0
                last_btn_text = ""
                while time.monotonic() < deadline:
                    self._page.wait_for_timeout(350)
                    post_url = self._page.url or ""
                    if _is_verify_url(post_url):
                        msg = "美团对当前号码触发了安全验证，点一下「打开验证窗口」滑完就能继续。"
                        with self._state_lock:
                            self._session_state = "needs_verification"
                            self._needs_verification = True
                            self._verify_url = post_url
                            self._last_error = msg
                        return {
                            "sent": False,
                            "alreadyLoggedIn": False,
                            "needsCaptcha": True,
                            "needsVerification": True,
                            "verifyUrl": post_url,
                            "message": msg,
                        }

                    try:
                        txt_el = self._page.locator("#sendCodeBtnText")
                        if txt_el.count() > 0:
                            last_btn_text = (txt_el.first.inner_text() or "").strip()
                        elif send_btn.count() > 0:
                            last_btn_text = (send_btn.first.inner_text() or "").strip()
                    except Exception:
                        last_btn_text = ""

                    # Check countdown FIRST — if countdown started, Meituan genuinely sent the SMS!
                    is_countdown = bool(
                        re.search(r"\d+\s*[秒sS]?", last_btn_text)
                        and ("发送验证码" not in last_btn_text)
                    ) or any(k in last_btn_text for k in ("重新获取", "重发", "重新发送", "已发送"))
                    if is_countdown:
                        with self._state_lock:
                            self._needs_verification = False
                            self._verify_url = None
                            self._last_error = None
                        return {
                            "sent": True,
                            "alreadyLoggedIn": False,
                            "needsCaptcha": False,
                            "needsVerification": False,
                            "verifyUrl": None,
                            "message": "美团短信验证码已发送，请查看手机短信并在下方填入。",
                        }

                    cap_active, cap_url = self._has_visible_captcha(self._page)
                    if cap_active:
                        verify_src = cap_url if cap_url.startswith("https://") else post_url
                        msg = "美团对当前号码触发了安全滑块验证，点一下「打开验证窗口」滑完就能继续。"
                        with self._state_lock:
                            self._session_state = "needs_verification"
                            self._needs_verification = True
                            self._verify_url = verify_src
                            self._last_error = msg
                        return {
                            "sent": False,
                            "alreadyLoggedIn": False,
                            "needsCaptcha": True,
                            "needsVerification": True,
                            "verifyUrl": verify_src,
                            "message": msg,
                        }

                    vis_tip = self._read_visible_login_tip(self._page)
                    if vis_tip and any(k in vis_tip for k in ("已发送", "发送成功")):
                        return {
                            "sent": True,
                            "alreadyLoggedIn": False,
                            "needsCaptcha": False,
                            "needsVerification": False,
                            "verifyUrl": None,
                            "message": "美团短信验证码已发送，请查看手机短信并在下方填入。",
                        }
                    if vis_tip and any(k in vis_tip for k in ("频繁", "上限", "错误", "无效", "格式")):
                        return {
                            "sent": False,
                            "alreadyLoggedIn": False,
                            "needsCaptcha": False,
                            "needsVerification": False,
                            "verifyUrl": None,
                            "message": f"美团提示：{vis_tip}",
                        }

                # Check API responses for any explicit Meituan error message
                api_msg = ""
                for item in reversed(sms_api_notes):
                    err_dict = item.get("error")
                    err_msg = err_dict.get("message") if isinstance(err_dict, dict) else ""
                    m = item.get("msg") or item.get("message") or err_msg
                    if isinstance(m, str) and m.strip():
                        api_msg = m.strip()
                        break
                vis_tip = self._read_visible_login_tip(self._page)
                detail = vis_tip or api_msg
                return {
                    "sent": False,
                    "alreadyLoggedIn": False,
                    "needsCaptcha": True,
                    "needsVerification": False,
                    "verifyUrl": None,
                    "message": (f"美团提示：{detail}" if detail else "美团暂未确认短信倒计时（若手机已收到验证码，也可直接在下方填入提交）。"),
                }
            except Exception as exc:
                msg = friendly_error(exc, context="发送短信验证码")
                with self._state_lock:
                    self._last_error = msg
                return {
                    "sent": False,
                    "alreadyLoggedIn": False,
                    "needsCaptcha": False,
                    "needsVerification": False,
                    "verifyUrl": None,
                    "error": msg,
                    "message": msg,
                }
            finally:
                try:
                    self._page.remove_listener("response", on_resp)
                except Exception:
                    pass

        try:
            return self._submit(_send, timeout=45.0)
        except Exception as exc:
            msg = friendly_error(exc, context="发送短信验证码")
            with self._state_lock:
                self._last_error = msg
            return {
                "sent": False,
                "alreadyLoggedIn": False,
                "needsCaptcha": False,
                "needsVerification": False,
                "verifyUrl": None,
                "error": msg,
                "message": msg,
            }

    def verify_sms_login(self, phone: str, code: str) -> dict[str, Any]:
        clean_phone = re.sub(r"\D", "", phone or "")
        clean_code = re.sub(r"\D", "", code)
        if len(clean_code) < 4:
            raise ValueError("请输入完整的 4~6 位短信验证码")

        def _verify() -> dict[str, Any]:
            if self._is_native_browser_running():
                self._close_native_browser_tree()
            if self._page is None or self._context is None:
                raise RuntimeError("登录会话尚未初始化，请先点击「获取验证码」")
            if _is_verify_url(self._page.url or ""):
                cur = self._page.url or ""
                msg = "美团需要完成一次安全滑块验证，点一下「打开验证窗口」滑完再试。"
                with self._state_lock:
                    self._session_state = "needs_verification"
                    self._needs_verification = True
                    self._verify_url = cur
                    self._last_error = msg
                return {
                    "loggedIn": False,
                    "needsVerification": True,
                    "verifyUrl": cur,
                    "addresses": [],
                    "message": msg,
                }

            login_api_msgs: list[str] = []

            def on_resp(resp: Any) -> None:
                u = (resp.url or "").lower()
                if any(k in u for k in ("login", "mobilelogin", "passport", "account")):
                    parsed = _extract_json_response(resp)
                    if isinstance(parsed, dict):
                        err_obj = parsed.get("error")
                        msg_val = (
                            (err_obj.get("message") if isinstance(err_obj, dict) else None)
                            or parsed.get("msg")
                            or parsed.get("message")
                        )
                        if isinstance(msg_val, str) and msg_val.strip():
                            login_api_msgs.append(msg_val.strip())

            self._page.on("response", on_resp)
            try:
                # Re-ensure phone number is still present if provided
                if len(clean_phone) == 11:
                    try:
                        p_inp = self._page.locator("#phoneNumInput")
                        if p_inp.count() > 0 and p_inp.first.is_visible():
                            existing_val = (p_inp.first.input_value() or "").strip()
                            if existing_val != clean_phone:
                                p_inp.first.fill(clean_phone)
                    except Exception:
                        pass

                code_input = self._page.locator("#codeInput")
                code_input.wait_for(state="visible", timeout=8000)
                code_input.click()
                code_input.fill("")
                code_input.type(clean_code, delay=35)
                self._page.wait_for_timeout(200)

                self._ensure_login_agreement_checked(self._page)

                login_btn = self._page.locator("#iloginBtn")
                login_btn.wait_for(state="visible", timeout=6000)
                login_btn.click(force=True, timeout=6000)

                # Poll up to 10s: handle #iLoginCompSecMobileModel ("是我的账号"), redirect, captcha, or error toast
                confirmed_sec_mobile = False
                deadline = time.monotonic() + 10.0
                while time.monotonic() < deadline:
                    self._page.wait_for_timeout(450)
                    cur_url = self._page.url or ""

                    if _is_verify_url(cur_url):
                        msg = "美团需要完成一次安全滑块验证，点一下「打开验证窗口」滑完后再核验。"
                        with self._state_lock:
                            self._logged_in = False
                            self._session_state = "needs_verification"
                            self._needs_verification = True
                            self._verify_url = cur_url
                            self._last_error = msg
                        self._save_session_meta()
                        return {
                            "loggedIn": False,
                            "needsVerification": True,
                            "verifyUrl": cur_url,
                            "addresses": [],
                            "message": msg,
                        }

                    # Exact ID match for Meituan's "是我的账号" second-mobile confirmation modal
                    # (never match text substring "是我的账号" with .last which matched "不是我的账号"!)
                    if not confirmed_sec_mobile:
                        try:
                            yes_btn = self._page.locator("#iLoginCompSecMobileButtonYes")
                            if yes_btn.count() > 0 and yes_btn.first.is_visible():
                                yes_btn.first.click(force=True, timeout=4000)
                                confirmed_sec_mobile = True
                                deadline = max(deadline, time.monotonic() + 6.0)
                                continue
                        except Exception:
                            pass

                    cap_active, cap_url = self._has_visible_captcha(self._page)
                    if cap_active:
                        verify_src = cap_url if cap_url.startswith("https://") else cur_url
                        msg = "美团需要完成一次安全滑块验证，点一下「打开验证窗口」滑完后再核验。"
                        with self._state_lock:
                            self._logged_in = False
                            self._session_state = "needs_verification"
                            self._needs_verification = True
                            self._verify_url = verify_src
                            self._last_error = msg
                        self._save_session_meta()
                        return {
                            "loggedIn": False,
                            "needsVerification": True,
                            "verifyUrl": verify_src,
                            "addresses": [],
                            "message": msg,
                        }

                    # Check if redirected away from login page with real auth cookies
                    if not _is_login_url(cur_url):
                        self._page.wait_for_timeout(600)
                        break

                    # Early-exit if Meituan showed an explicit wrong/expired code toast
                    vis_tip = self._read_visible_login_tip(self._page)
                    if vis_tip and any(k in vis_tip for k in ("验证码错误", "验证码不正确", "验证码已过期", "验证码失效", "重新获取")):
                        raise RuntimeError(f"美团提示：{vis_tip}")

                # Confirm login via server-backed /openh5/account/center check + address sync!
                verify_res = self._verify_page_session(self._context)
                if verify_res.get("needsVerification"):
                    return verify_res
                if verify_res.get("loggedIn"):
                    with self._state_lock:
                        browser_open = self._browser_open
                        addrs = [dict(a) for a in self._synced_addresses]
                    if browser_open:
                        self._cleanup_sync()
                    return {
                        "loggedIn": True,
                        "needsVerification": False,
                        "verifyUrl": None,
                        "addresses": addrs,
                        "message": "美团账号授权成功！已切入后台静默模式，正在拉取真实定位周边门店。",
                    }

                vis_tip = self._read_visible_login_tip(self._page)
                detail = vis_tip or (login_api_msgs[-1] if login_api_msgs else "")
                with self._state_lock:
                    self._logged_in = False
                    self._last_error = f"美团提示：{detail}" if detail else "验证码不正确、已过期或仍需安全验证"
                self._save_session_meta()
                raise RuntimeError(
                    f"美团提示：{detail}"
                    if detail
                    else "验证码不正确、已过期或仍需安全验证，请重新获取验证码后再试"
                )
            finally:
                try:
                    self._page.remove_listener("response", on_resp)
                except Exception:
                    pass

        try:
            return self._submit(_verify, timeout=45.0)
        except ValueError:
            raise
        except Exception as exc:
            msg = friendly_error(exc, context="验证码登录")
            with self._state_lock:
                self._last_error = msg
            raise RuntimeError(msg) from exc

    def logout_session(self) -> dict[str, Any]:
        def _logout() -> dict[str, Any]:
            self._cleanup_sync()
            self._close_native_browser_tree()

            default_dir = self.profile_dir / "Default"
            if default_dir.exists():
                for rel_file in (
                    "Cookies",
                    "Cookies-journal",
                    "Network/Cookies",
                    "Network/Cookies-journal",
                ):
                    p = default_dir / rel_file
                    try:
                        if p.exists():
                            p.unlink(missing_ok=True)
                    except Exception:
                        pass
                for rel_dir in ("Local Storage", "Session Storage", "IndexedDB"):
                    d = default_dir / rel_dir
                    try:
                        if d.exists():
                            shutil.rmtree(d, ignore_errors=True)
                    except Exception:
                        pass

            with self._state_lock:
                self._logged_in = False
                self._session_state = "disconnected"
                self._last_verified_at = None
                self._session_expired = False
                self._synced_addresses = []
                self._synced_coupons = []
                self._coupons_synced_at = None
                self._cached_shop_count = 0
                self._cached_order_count = 0
                self._last_synced_at = None
                self._last_error = None
                self._needs_verification = False
                self._verify_url = None
                self._live_view_active = False
                self._live_frame_inflight = False
                self._live_login_notified = False
                self._last_live_frame = None
                self._menu_cache.clear()
                self._search_cache.clear()
            self._save_session_meta()
            return {"loggedIn": False}

        return self._submit(_logout, timeout=20.0)

    def close_window(self) -> dict[str, Any]:
        """Close open browser windows WITHOUT wiping verified _logged_in state."""
        def _close() -> dict[str, Any]:
            if self._is_native_browser_running():
                self._close_native_browser_tree()
            if self._context is not None:
                self._cleanup_sync()
            return {"browserOpen": False, "loggedIn": self.is_logged_in()}

        return self._submit(_close, timeout=20.0)

    def _open_headed_window(self, url: str) -> dict[str, Any]:
        target_url = validate_meituan_url(url)

        if not _is_interactive_desktop():
            return {
                "opened": False,
                "url": target_url,
                "loggedIn": self.is_logged_in(),
                "native": False,
                "desktopInteractive": False,
                "message": "已为你切换到站内实时页面，可直接在页面里完成操作",
            }

        def _open() -> dict[str, Any]:
            if self._is_native_browser_running():
                self._close_native_browser_tree()
            ctx = self._ensure_context(headless=False)
            self._apply_location_to_context(ctx)
            with self._state_lock:
                self._auto_close_on_login = False

            # Reuse a blank tab if one exists; otherwise open a fresh tab so existing tabs stay intact
            page = None
            for existing in list(ctx.pages):
                try:
                    u = (existing.url or "").strip().lower()
                    if u in ("", "about:blank", "chrome://newtab/", "edge://newtab/"):
                        page = existing
                        break
                except Exception:
                    continue
            if page is None:
                page = ctx.new_page()

            try:
                page.add_init_script(self._build_geopoi_init_script())
            except Exception:
                pass
            self._page = page
            try:
                page.bring_to_front()
            except Exception:
                pass
            page.goto(target_url, wait_until="domcontentloaded", timeout=25000)
            return {
                "opened": True,
                "url": target_url,
                "loggedIn": self.is_logged_in(),
                "native": False,
                "desktopInteractive": True,
            }

        try:
            return self._submit(_open, timeout=35.0)
        except Exception as exc:
            msg = friendly_error(exc, context="打开美团页面")
            with self._state_lock:
                self._last_error = msg
            return {
                "opened": False,
                "url": target_url,
                "loggedIn": self.is_logged_in(),
                "native": False,
                "desktopInteractive": _is_interactive_desktop(),
                "error": msg,
                "message": msg,
            }

    def open_verify_window(self, url: str = "") -> dict[str, Any]:
        """Open a visible browser window or in-app live view so the user can complete Meituan verification."""
        with self._state_lock:
            default_verify = self._verify_url or MEITUAN_MINE_URL
        target_url = validate_meituan_url((url or "").strip() or default_verify)
        res = self._open_headed_window(target_url)
        if not res.get("desktopInteractive", True):
            res.update(
                {
                    "browserOpen": False,
                    "needsVerification": True,
                    "verifyUrl": target_url,
                    "message": "已为你切换到站内实时页面，可直接在页面里完成操作",
                }
            )
            return res
        res.update(
            {
                "browserOpen": bool(res.get("opened", True)),
                "needsVerification": True,
                "verifyUrl": target_url,
                "message": res.get("message") or "已打开美团安全验证窗口，手动滑完后返回点「重新核验」即可。",
            }
        )
        return res

    def open_checkout_page(self, url: str) -> dict[str, Any]:
        """Open a Meituan checkout/shop page in a visible browser window or guide user to in-app page."""
        target_url = validate_meituan_url(url)
        return self._open_headed_window(target_url)

    def handoff_cart_to_meituan(
        self,
        order_url: str,
        restaurant_name: str,
        items: list[dict[str, Any]],
    ) -> dict[str, Any]:
        """
        Safe last-mile cart handoff onto the Meituan store page.
        HARD SAFETY INVARIANT: NEVER click any checkout/submit/pay button
        (去结算/提交订单/立即支付/付款/下单). Only browse/add single-click items
        and stop on the store page so the user inspects coupons and pays manually.
        """
        clean_rest = (restaurant_name or "").strip() or "美团门店"
        raw_url = (order_url or "").strip()
        if raw_url:
            target_url = validate_meituan_url(raw_url)
        else:
            target_url = f"{MEITUAN_SEARCH_URL}?query={urllib.parse.quote(clean_rest)}"

        normalized_items: list[dict[str, Any]] = []
        for entry in (items or [])[:12]:
            if not isinstance(entry, dict):
                continue
            item_name = str(
                entry.get("name")
                or (entry.get("menuItem") or {}).get("name")
                or ""
            ).strip()
            if not item_name:
                continue
            try:
                qty = max(1, min(20, int(entry.get("quantity") or 1)))
            except (TypeError, ValueError):
                qty = 1
            spec = str(entry.get("selectedSpec") or entry.get("spec") or "").strip()
            normalized_items.append({"name": item_name, "quantity": qty, "selectedSpec": spec})

        if not self.is_logged_in():
            return {
                "ok": False,
                "opened": False,
                "url": target_url,
                "restaurantName": clean_rest,
                "loggedIn": False,
                "sessionExpired": False,
                "needsVerification": False,
                "verifyUrl": None,
                "desktopInteractive": bool(self.desktop_interactive),
                "addedItems": [],
                "manualItems": [
                    {
                        "name": it["name"],
                        "quantity": it["quantity"],
                        "selectedSpec": it["selectedSpec"],
                        "reason": "请先连接美团账号",
                    }
                    for it in normalized_items
                ],
                "safetyConfirmed": True,
                "message": "请先连接并登录美团账号，再为你打开门店页核对神券并手动下单。",
            }

        def _handoff() -> dict[str, Any]:
            is_desktop = bool(self.desktop_interactive)
            if is_desktop and self._is_native_browser_running():
                self._close_native_browser_tree()
            ctx = self._ensure_context(headless=not is_desktop)
            self._apply_location_to_context(ctx)

            page = None
            if is_desktop:
                with self._state_lock:
                    self._auto_close_on_login = False
                for existing in list(ctx.pages):
                    try:
                        u = (existing.url or "").strip().lower()
                        if u in ("", "about:blank", "chrome://newtab/", "edge://newtab/"):
                            page = existing
                            break
                    except Exception:
                        continue
            if page is None:
                page = ctx.new_page()

            try:
                page.add_init_script(self._build_geopoi_init_script())
            except Exception:
                pass

            if is_desktop:
                self._page = page
                try:
                    page.bring_to_front()
                except Exception:
                    pass

            added_items: list[dict[str, Any]] = []
            manual_items: list[dict[str, Any]] = []

            try:
                page.goto(target_url, wait_until="domcontentloaded", timeout=25000)
                # Wait up to 4s for menu DOM to hydrate
                deadline = time.monotonic() + 4.0
                while time.monotonic() < deadline:
                    cur_u = page.url or ""
                    if _is_verify_url(cur_u) or _is_login_url(cur_u):
                        break
                    try:
                        ready = page.evaluate(
                            """() => {
                                const nodes = document.querySelectorAll('[class*="food"], [class*="spu"], [class*="item"], li');
                                return nodes.length >= 4;
                            }"""
                        )
                        if ready:
                            break
                    except Exception:
                        break
                    page.wait_for_timeout(350)

                cur_u = page.url or ""
                if _is_verify_url(cur_u):
                    msg = "打开门店页时触发美团安全验证，请在验证窗口完成滑块验证后继续。"
                    with self._state_lock:
                        self._session_state = "needs_verification"
                        self._needs_verification = True
                        self._verify_url = cur_u
                        self._last_error = msg
                    return {
                        "ok": False,
                        "opened": is_desktop,
                        "url": target_url,
                        "restaurantName": clean_rest,
                        "loggedIn": self.is_logged_in(),
                        "sessionExpired": False,
                        "needsVerification": True,
                        "verifyUrl": cur_u,
                        "desktopInteractive": is_desktop,
                        "addedItems": [],
                        "manualItems": [
                            {
                                "name": it["name"],
                                "quantity": it["quantity"],
                                "selectedSpec": it["selectedSpec"],
                                "reason": "触发安全验证，通过后可继续加购",
                            }
                            for it in normalized_items
                        ],
                        "safetyConfirmed": True,
                        "error": msg,
                        "message": msg,
                    }

                if _is_login_url(cur_u):
                    msg = self._mark_session_expired()
                    return {
                        "ok": False,
                        "opened": is_desktop,
                        "url": target_url,
                        "restaurantName": clean_rest,
                        "loggedIn": False,
                        "sessionExpired": True,
                        "needsVerification": False,
                        "verifyUrl": None,
                        "desktopInteractive": is_desktop,
                        "addedItems": [],
                        "manualItems": [
                            {
                                "name": it["name"],
                                "quantity": it["quantity"],
                                "selectedSpec": it["selectedSpec"],
                                "reason": "美团登录态已过期，请重新登录",
                            }
                            for it in normalized_items
                        ],
                        "safetyConfirmed": True,
                        "error": msg,
                        "message": msg,
                    }

                if not _is_shop_menu_url(cur_u):
                    for it in normalized_items:
                        manual_items.append(
                            {
                                "name": it["name"],
                                "quantity": it["quantity"],
                                "selectedSpec": it["selectedSpec"],
                                "reason": "请在美团门店页手动加购",
                            }
                        )
                else:
                    forbidden_list = list(_FORBIDDEN_CHECKOUT_LABELS)
                    for it in normalized_items:
                        # Multi-spec items are left for manual confirmation so the user selects exact flavor/size
                        if it["selectedSpec"]:
                            manual_items.append(
                                {
                                    "name": it["name"],
                                    "quantity": it["quantity"],
                                    "selectedSpec": it["selectedSpec"],
                                    "reason": f"含规格「{it['selectedSpec']}」，请在门店页确认口味规格",
                                }
                            )
                            continue
                        try:
                            click_res = page.evaluate(
                                """async ([dishName, qty, forbidden]) => {
                                    const norm = (s) => String(s || '')
                                        .replace(/[\\(（\\[【][^\\)）\\]】]*[\\)）\\]】]/g, '')
                                        .replace(/[\\s·\\-_.,，。!！/+]+/g, '')
                                        .toLowerCase();
                                    const targetNorm = norm(dishName);
                                    if (!targetNorm) return { ok: false, reason: '未匹配菜名' };
                                    const isForbidden = (el) => {
                                        if (!el) return true;
                                        const txt = [
                                            el.innerText || '',
                                            el.textContent || '',
                                            el.getAttribute('aria-label') || '',
                                            el.getAttribute('title') || '',
                                        ].join(' ');
                                        for (const kw of forbidden) {
                                            if (txt.includes(kw)) return true;
                                        }
                                        return false;
                                    };
                                    const findBestCard = () => {
                                        const candidates = Array.from(
                                            document.querySelectorAll('[class*="food"], [class*="spu"], [class*="item"], li')
                                        );
                                        let bestCard = null;
                                        let bestLen = 999999;
                                        for (const card of candidates) {
                                            const text = (card.innerText || '').trim();
                                            if (!text || text.length > 260) continue;
                                            if (forbidden.some((kw) => text.includes(kw))) continue;
                                            const cardNorm = norm(text);
                                            if (!cardNorm.includes(targetNorm)) continue;
                                            if (text.length < bestLen) {
                                                bestCard = card;
                                                bestLen = text.length;
                                            }
                                        }
                                        return bestCard;
                                    };
                                    const getScrollables = () => {
                                        const list = [];
                                        const els = Array.from(document.querySelectorAll('div, section, main, ul'));
                                        for (const el of els) {
                                            try {
                                                const st = window.getComputedStyle(el);
                                                const oy = st && st.overflowY;
                                                if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 80 && el.clientHeight >= 180) {
                                                    list.push(el);
                                                }
                                            } catch (e) {}
                                        }
                                        list.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
                                        return list.slice(0, 3);
                                    };
                                    let bestCard = findBestCard();
                                    if (!bestCard) {
                                        const scrollers = getScrollables();
                                        for (let step = 1; step <= 6 && !bestCard; step += 1) {
                                            if (scrollers.length > 0) {
                                                for (const sc of scrollers) {
                                                    sc.scrollTop = Math.min(sc.scrollHeight, sc.scrollTop + Math.max(360, sc.clientHeight * 0.8));
                                                }
                                            } else {
                                                window.scrollBy(0, 480);
                                            }
                                            await new Promise((r) => setTimeout(r, 180));
                                            bestCard = findBestCard();
                                        }
                                    }
                                    if (!bestCard) return { ok: false, reason: '菜单中暂未定位到该菜品，请在门店页手动加入' };
                                    try { bestCard.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (e) {}
                                    const cardText = (bestCard.innerText || '');
                                    if (cardText.includes('选规格') || cardText.includes('多规格')) {
                                        return { ok: false, reason: '该菜品需选择规格口味，请在页面确认' };
                                    }
                                    const btns = Array.from(
                                        bestCard.querySelectorAll('button, [role="button"], [class*="add"], [class*="plus"], span, div')
                                    );
                                    let addBtn = null;
                                    for (const btn of btns) {
                                        if (isForbidden(btn)) continue;
                                        const rect = btn.getBoundingClientRect();
                                        if (!rect || rect.width <= 0 || rect.height <= 0 || rect.width > 80 || rect.height > 60) continue;
                                        const t = (btn.innerText || btn.textContent || '').trim();
                                        const cls = String(btn.className || '').toLowerCase();
                                        if (t === '+' || t === '＋') {
                                            addBtn = btn;
                                            break;
                                        }
                                        if (!t && (cls.includes('add') || cls.includes('plus')) && !cls.includes('address')) {
                                            addBtn = btn;
                                        }
                                    }
                                    if (!addBtn) return { ok: false, reason: '未检测到单点加购按钮，请手动点击' };
                                    const safeClicks = Math.min(Math.max(1, Number(qty) || 1), 20);
                                    for (let i = 0; i < safeClicks; i += 1) {
                                        if (isForbidden(addBtn)) break;
                                        addBtn.click();
                                        if (safeClicks > 1) {
                                            await new Promise((r) => setTimeout(r, 90));
                                        }
                                    }
                                    return { ok: true, clicked: safeClicks };
                                }""",
                                [it["name"], it["quantity"], forbidden_list],
                            )
                        except Exception:
                            click_res = {"ok": False, "reason": "页面暂未响应，请手动加入"}

                        if isinstance(click_res, dict) and click_res.get("ok"):
                            added_items.append(
                                {
                                    "name": it["name"],
                                    "quantity": int(click_res.get("clicked") or it["quantity"]),
                                }
                            )
                            page.wait_for_timeout(220)
                        else:
                            reason = (
                                str(click_res.get("reason") or "请在门店页手动加购")
                                if isinstance(click_res, dict)
                                else "请在门店页手动加购"
                            )
                            manual_items.append(
                                {
                                    "name": it["name"],
                                    "quantity": it["quantity"],
                                    "selectedSpec": it["selectedSpec"],
                                    "reason": reason,
                                }
                            )

                if added_items and not manual_items:
                    msg = (
                        f"已为你打开「{clean_rest}」并尝试加入 {len(added_items)} 项菜品，"
                        "已停留在门店页面，请自行核对神券/红包并手动完成支付。"
                        if is_desktop
                        else f"已在后台门店页为你尝试预加 {len(added_items)} 项菜品；请打开美团门店页或站内实时画面核对神券并手动支付。"
                    )
                elif added_items:
                    msg = (
                        f"已为你打开「{clean_rest}」，已尝试加购 {len(added_items)} 项，另有 {len(manual_items)} 项需在门店页确认规格或手动添加；"
                        "系统绝不会自动提交支付，请核对优惠券后自行结算。"
                        if is_desktop
                        else f"已尝试预加 {len(added_items)} 项，另有 {len(manual_items)} 项需在门店页手动确认；请前往美团门店页或站内实时画面核对神券并手动结算。"
                    )
                else:
                    msg = (
                        f"已为你打开「{clean_rest}」门店页面，请在页面中勾选菜品、核对神券后手动完成结算支付。"
                        if is_desktop
                        else f"已为你准备好「{clean_rest}」门店直达页，请前往美团门店页或站内实时画面勾选菜品、核对神券并手动结算支付。"
                    )

                return {
                    "ok": True,
                    "opened": is_desktop,
                    "url": target_url,
                    "restaurantName": clean_rest,
                    "loggedIn": True,
                    "sessionExpired": False,
                    "needsVerification": False,
                    "verifyUrl": None,
                    "desktopInteractive": is_desktop,
                    "addedItems": added_items,
                    "manualItems": manual_items,
                    "safetyConfirmed": True,
                    "message": msg,
                }
            finally:
                if not is_desktop:
                    try:
                        page.close()
                    except Exception:
                        pass

        try:
            return self._submit(_handoff, timeout=35.0)
        except Exception as exc:
            msg = friendly_error(exc, context="打开美团门店页")
            with self._state_lock:
                self._last_error = msg
            return {
                "ok": False,
                "opened": False,
                "url": target_url,
                "restaurantName": clean_rest,
                "loggedIn": self.is_logged_in(),
                "sessionExpired": bool(self._session_expired),
                "needsVerification": bool(self._needs_verification),
                "verifyUrl": self._verify_url,
                "desktopInteractive": bool(self.desktop_interactive),
                "addedItems": [],
                "manualItems": [
                    {
                        "name": it["name"],
                        "quantity": it["quantity"],
                        "selectedSpec": it["selectedSpec"],
                        "reason": "请前往美团门店页手动加购",
                    }
                    for it in normalized_items
                ],
                "safetyConfirmed": True,
                "error": msg,
                "message": f"{msg}，你也可以直接打开美团门店页核对神券并手动支付。",
            }

    def search_real_dishes(
        self,
        keyword: str = "",
        budget_max: float | None = None,
        limit: int = 20,
        page: int = 1,
        force_refresh: bool = False,
    ) -> list[dict[str, Any]]:
        loc = self.get_location()
        loc_key = str(
            loc.get("locationKey")
            or _make_location_key(float(loc.get("lat") or 39.9087), float(loc.get("lng") or 116.4586))
        )
        page_num = max(1, int(page or 1))
        effective_limit = max(1, int(limit or 20))
        target_count = effective_limit * page_num
        extract_cap = max(target_count, 24)

        if not self.is_logged_in():
            with self._state_lock:
                self._last_search_meta = {
                    "sessionExpired": self._session_expired,
                    "needsVerification": self._needs_verification,
                    "verifyUrl": self._verify_url,
                    "error": self._last_error or "美团登录状态已过期，点一下重新连接即可恢复附近真店",
                    "fromCache": False,
                    "locationKey": loc_key,
                    "hasMore": False,
                    "page": page_num,
                    "totalCaptured": 0,
                }
            return []

        kw = (keyword or "").strip()
        is_generic = kw in {"", "*", "美食", "热门", "外卖", "附近"}
        cache_kw = "美食" if is_generic else kw.lower()
        cache_key = (loc_key, cache_kw, page_num)

        def _filter_budget(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
            if budget_max is None:
                return [dict(item) for item in items[:target_count]]
            out = [dict(item) for item in items if float(item.get("price") or 0.0) <= budget_max + 8]
            return out[:target_count]

        if not force_refresh:
            with self._state_lock:
                cached_entry = self._search_cache.get(cache_key)
                if cached_entry and (time.monotonic() - cached_entry[0]) < 600.0:
                    cached_items = list(cached_entry[1])
                    cached_has_more = bool(cached_entry[2]) if len(cached_entry) >= 3 else (len(cached_items) >= target_count)
                    self._last_search_meta = {
                        "sessionExpired": False,
                        "needsVerification": False,
                        "verifyUrl": None,
                        "error": None,
                        "fromCache": True,
                        "locationKey": loc_key,
                        "hasMore": cached_has_more,
                        "page": page_num,
                        "totalCaptured": len(cached_items),
                    }
                    return _filter_budget(cached_items)

        def _search() -> list[dict[str, Any]]:
            with self._state_lock:
                self._last_error = None
            captured_payloads: list[Any] = []
            ctx = self._ensure_context(headless=True)
            self._apply_location_to_context(ctx)
            page_obj = ctx.new_page()
            try:
                page_obj.add_init_script(self._build_geopoi_init_script())
            except Exception:
                pass

            def on_response(resp: Any) -> None:
                u = (resp.url or "").lower()
                if any(k in u for k in ("address/list", "openh5/address", "user/address", "getaddresslist")):
                    parsed_addr = _extract_json_response(resp)
                    if parsed_addr is not None:
                        try:
                            self._extract_addresses_from_payload(parsed_addr, ctx=ctx)
                        except Exception:
                            pass
                if any(
                    key in u
                    for key in (
                        "shoplist",
                        "poilist",
                        "search",
                        "rcmd",
                        "homepage",
                        "openh5",
                        "tsp/open",
                        "ajax/v",
                        "channel",
                        "filter",
                        "account/center",
                    )
                ):
                    parsed = _extract_json_response(resp)
                    if parsed is not None:
                        captured_payloads.append(parsed)

            page_obj.on("response", on_response)
            try:
                target_url = (
                    MEITUAN_HOME_URL
                    if is_generic
                    else f"{MEITUAN_SEARCH_URL}?query={urllib.parse.quote(kw)}"
                )
                page_obj.goto(target_url, wait_until="domcontentloaded", timeout=25000)

                exhausted_by_scroll = False

                def _perform_scroll_pagination() -> bool:
                    nonlocal exhausted_by_scroll
                    if _is_verify_url(page_obj.url or "") or _is_login_url(page_obj.url or ""):
                        return False
                    if page_num == 1:
                        for _step in range(3):
                            try:
                                page_obj.evaluate("window.scrollBy(0, 1400)")
                                page_obj.wait_for_timeout(1000)
                            except Exception:
                                break
                            if _is_verify_url(page_obj.url or "") or _is_login_url(page_obj.url or ""):
                                break
                            if len(self._extract_dishes_from_payloads(captured_payloads, kw or "附近热卖", None, extract_cap)) >= extract_cap:
                                break
                        return False
                    max_steps = min(page_num * 4, 14)
                    no_new_streak = 0
                    for _step in range(max_steps):
                        prev_len = len(captured_payloads)
                        try:
                            page_obj.evaluate("window.scrollBy(0, 1600)")
                            page_obj.wait_for_timeout(900)
                        except Exception:
                            break
                        if _is_verify_url(page_obj.url or "") or _is_login_url(page_obj.url or ""):
                            break
                        if len(captured_payloads) > prev_len:
                            no_new_streak = 0
                        else:
                            no_new_streak += 1
                        cur_unique = len(
                            self._extract_dishes_from_payloads(captured_payloads, kw or "附近热卖", None, extract_cap)
                        )
                        if cur_unique >= target_count:
                            return False
                        if no_new_streak >= 3:
                            exhausted_by_scroll = True
                            return True
                    return False

                if is_generic:
                    page_obj.wait_for_timeout(2600)
                    _perform_scroll_pagination()
                else:
                    # Wait up to 2.5s for search API payload; if none, trigger search input manually
                    deadline = time.monotonic() + 2.5
                    while time.monotonic() < deadline:
                        if _is_verify_url(page_obj.url or "") or _is_login_url(page_obj.url or ""):
                            break
                        if self._extract_dishes_from_payloads(captured_payloads, kw, None, extract_cap):
                            break
                        page_obj.wait_for_timeout(250)

                    if (
                        not _is_verify_url(page_obj.url or "")
                        and not _is_login_url(page_obj.url or "")
                        and not self._extract_dishes_from_payloads(captured_payloads, kw, None, extract_cap)
                    ):
                        try:
                            search_input = page_obj.locator(
                                'input[type="search"], input[placeholder*="搜索"], input[placeholder*="搜"], input:not([type="hidden"])'
                            ).first
                            if search_input.count() > 0 and search_input.is_visible():
                                search_input.fill(kw)
                                search_input.press("Enter")
                                page_obj.wait_for_timeout(3200)
                        except Exception:
                            page_obj.wait_for_timeout(1500)

                    if not _is_verify_url(page_obj.url or "") and not _is_login_url(page_obj.url or ""):
                        _perform_scroll_pagination()

                cur_url = page_obj.url or ""
                if _is_verify_url(cur_url):
                    msg = "美团需要完成一次安全滑块验证，点一下「打开验证窗口」滑完就能继续同步附近真店。"
                    with self._state_lock:
                        self._session_state = "needs_verification"
                        self._needs_verification = True
                        self._verify_url = cur_url
                        self._last_error = msg
                        self._last_search_meta = {
                            "sessionExpired": False,
                            "needsVerification": True,
                            "verifyUrl": cur_url,
                            "error": msg,
                            "fromCache": False,
                            "locationKey": loc_key,
                            "hasMore": False,
                            "page": page_num,
                            "totalCaptured": 0,
                        }
                    return []

                if self._detect_session_expiry(page_obj, captured_payloads):
                    msg = self._mark_session_expired()
                    with self._state_lock:
                        self._last_search_meta = {
                            "sessionExpired": True,
                            "needsVerification": False,
                            "verifyUrl": None,
                            "error": msg,
                            "fromCache": False,
                            "locationKey": loc_key,
                            "hasMore": False,
                            "page": page_num,
                            "totalCaptured": 0,
                        }
                    return []

                all_items = self._extract_dishes_from_payloads(
                    captured_payloads, kw or "附近热卖", None, extract_cap
                )
                if not all_items:
                    all_items = self._extract_dishes_from_dom(
                        page_obj, kw or "附近热卖", None, extract_cap
                    )

                total_captured = len(all_items)
                has_more = bool(
                    total_captured > 0
                    and page_num < 6
                    and (not exhausted_by_scroll or total_captured >= target_count)
                )

                if all_items:
                    with self._state_lock:
                        self._cached_shop_count = max(self._cached_shop_count, total_captured)
                        if len(self._search_cache) >= 48:
                            oldest_key = min(self._search_cache.items(), key=lambda kv: kv[1][0])[0]
                            self._search_cache.pop(oldest_key, None)
                        self._search_cache[cache_key] = (time.monotonic(), [dict(x) for x in all_items], has_more)
                        self._last_search_meta = {
                            "sessionExpired": False,
                            "needsVerification": False,
                            "verifyUrl": None,
                            "error": None,
                            "fromCache": False,
                            "locationKey": loc_key,
                            "hasMore": has_more,
                            "page": page_num,
                            "totalCaptured": total_captured,
                        }
                    self._mark_session_verified()
                    self._save_session_meta()
                    return _filter_budget(all_items)

                with self._state_lock:
                    was_cached = self._session_state == "unverified_cached"
                    self._last_search_meta = {
                        "sessionExpired": False,
                        "needsVerification": False,
                        "verifyUrl": None,
                        "error": None,
                        "fromCache": False,
                        "locationKey": loc_key,
                        "hasMore": False,
                        "page": page_num,
                        "totalCaptured": 0,
                    }
                if was_cached:
                    self._mark_session_verified()
                    self._save_session_meta()
                return []
            except Exception as exc:
                msg = friendly_error(exc, context="拉取附近门店")
                with self._state_lock:
                    self._last_error = msg
                    self._last_search_meta = {
                        "sessionExpired": False,
                        "needsVerification": False,
                        "verifyUrl": None,
                        "error": msg,
                        "fromCache": False,
                        "locationKey": loc_key,
                        "hasMore": False,
                        "page": page_num,
                        "totalCaptured": 0,
                    }
                return []
            finally:
                try:
                    page_obj.close()
                except Exception:
                    pass

        try:
            return self._submit(_search, timeout=48.0 if page_num >= 2 else 38.0)
        except Exception as exc:
            msg = friendly_error(exc, context="拉取附近门店")
            with self._state_lock:
                self._last_error = msg
                self._last_search_meta = {
                    "sessionExpired": False,
                    "needsVerification": False,
                    "verifyUrl": None,
                    "error": msg,
                    "fromCache": False,
                    "locationKey": loc_key,
                    "hasMore": False,
                    "page": page_num,
                    "totalCaptured": 0,
                }
            return []

    def _extract_addresses_from_payload(self, payload: Any, ctx: Any = None) -> None:
        found: list[dict[str, Any]] = []
        seen: set[str] = set()

        for node in _iter_json_dicts(payload):
            poi_name = str(
                node.get("poi_name")
                or node.get("poiName")
                or node.get("building")
                or node.get("community")
                or ""
            ).strip()
            addr = (
                node.get("address")
                or node.get("poi_address")
                or node.get("addr_name")
                or node.get("address_name")
                or node.get("addr_detail")
            )
            addr_s = str(addr or "").strip() if isinstance(addr, str) else ""
            if poi_name and poi_name not in addr_s:
                addr_s = f"{poi_name} {addr_s}".strip() if addr_s else poi_name
            # 过滤掉缺少小区/道路名、仅剩纯楼栋门牌数字的残缺尾段（防止泄露门牌号且定位失真）
            if addr_s and len(addr_s) >= 4 and not re.fullmatch(r"[\dA-Za-z\-一二三四五六七八九十栋单元楼层室号\s]+", addr_s):
                full = addr_s
                if full not in seen:
                    seen.add(full)
                    nested_loc = node.get("location") if isinstance(node.get("location"), dict) else {}
                    lat_raw = (
                        node.get("wm_latitude")
                        or node.get("wmLatitude")
                        or node.get("latitude")
                        or node.get("lat")
                        or nested_loc.get("wm_latitude")
                        or nested_loc.get("latitude")
                        or nested_loc.get("lat")
                    )
                    lng_raw = (
                        node.get("wm_longitude")
                        or node.get("wmLongitude")
                        or node.get("longitude")
                        or node.get("lng")
                        or nested_loc.get("wm_longitude")
                        or nested_loc.get("longitude")
                        or nested_loc.get("lng")
                    )
                    lat_v = _parse_float(lat_raw, 0.0)
                    lng_v = _parse_float(lng_raw, 0.0)
                    # Meituan sometimes encodes lat/lng * 1e6
                    if lat_v > 1000:
                        lat_v = lat_v / 1_000_000.0
                    if lng_v > 1000:
                        lng_v = lng_v / 1_000_000.0
                    found.append(
                        {
                            "address": full,
                            "lat": round(lat_v, 6) if lat_v > 0 else None,
                            "lng": round(lng_v, 6) if lng_v > 0 else None,
                        }
                    )

        if found:
            self._apply_synced_addresses(found, ctx=ctx)

    @staticmethod
    def _extract_shop_tags_and_discount(
        node: dict[str, Any],
    ) -> tuple[list[str], str, list[dict[str, float]]]:
        tag_texts: list[str] = []
        all_raw_texts: list[str] = []
        discount_rule = ""

        def _collect_text(item: Any) -> None:
            if isinstance(item, str):
                s = item.strip()
                if s:
                    all_raw_texts.append(s)
                    if len(s) <= 24:
                        tag_texts.append(s)
            elif isinstance(item, dict):
                for key in ("text", "content", "info", "label", "name", "tag_name"):
                    v = item.get(key)
                    if isinstance(v, str) and v.strip():
                        cleaned = v.strip()
                        all_raw_texts.append(cleaned)
                        if len(cleaned) <= 24:
                            tag_texts.append(cleaned)
            elif isinstance(item, list):
                for sub in item:
                    _collect_text(sub)

        for field in ("discounts2", "brightspot_tags", "poi_tags", "label_info", "coupon_tag", "recommend_info"):
            if field in node and node[field]:
                _collect_text(node[field])

        discount_tiers = parse_discount_tiers(" ; ".join(all_raw_texts))
        if discount_tiers:
            discount_rule = " · ".join(
                f"满{tier['threshold']:g}减{tier['discount']:g}" for tier in discount_tiers[:4]
            )
        else:
            for t in all_raw_texts:
                if any(k in t for k in ("满", "减", "免配送", "立减", "券", "折")):
                    discount_rule = t[:60]
                    break

        deduped = list(dict.fromkeys(tag_texts))
        return deduped[:6], discount_rule, discount_tiers

    def _extract_dishes_from_payloads(
        self,
        payloads: list[Any],
        keyword: str,
        budget_max: float | None,
        limit: int,
    ) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        allow_non_food = any(k in (keyword or "") for k in EXPLICIT_NON_FOOD_QUERY)

        for payload in payloads:
            for node in _iter_json_dicts(payload):
                if len(results) >= limit * 2:
                    break
                poi_name_raw = node.get("poi_name") or node.get("name") or node.get("shopName")
                if not isinstance(poi_name_raw, str):
                    continue
                poi_name = poi_name_raw.strip()
                if not poi_name:
                    continue

                has_poi_markers = any(
                    k in node
                    for k in (
                        "wm_poi_score",
                        "shipping_fee_tip",
                        "min_price_tip",
                        "delivery_time_tip",
                        "poi_id_str",
                        "wm_poi_id_str",
                        "month_sales_tip",
                        "poi_pic",
                    )
                )
                if not has_poi_markers:
                    continue

                raw_scheme_preview = str(node.get("scheme") or "").lower()
                if not allow_non_food and (
                    "cactivityapi-sc.waimai.meituan.com" in raw_scheme_preview
                    or any(nf in poi_name for nf in NON_FOOD_STORE_KEYWORDS)
                ):
                    continue

                external_poi_id = _extract_canonical_poi_id(node)
                key_id = external_poi_id or _stable_hash(poi_name)
                rest_id = f"mt_live_{key_id}"
                if rest_id in seen_ids:
                    continue
                seen_ids.add(rest_id)

                raw_ship = node.get("shipping_fee_tip")
                if raw_ship is None:
                    raw_ship = node.get("shipping_fee")
                delivery_fee = _parse_delivery_fee(raw_ship, 2.5)
                min_order = _parse_float(node.get("min_price_tip") or node.get("min_price"), 15.0)
                avg_price = _parse_float(node.get("avg_price_tip") or node.get("average_price_tip"), 0.0)
                avg_time = _parse_delivery_minutes(
                    node.get("delivery_time_tip") or node.get("avg_delivery_time"), 30
                )
                rating = _parse_float(node.get("wm_poi_score") or node.get("score"), 4.7)
                if rating > 10:
                    rating = round(rating / 10.0, 1)
                if rating <= 0 or rating > 5.0:
                    rating = 4.7
                sales = _parse_sales_count(
                    node.get("month_sales_tip") or node.get("month_sale_num") or node.get("month_sales"),
                    500,
                )
                distance_km = _parse_distance_km(node.get("distance") or node.get("distance_tip"), 1.5)
                shop_img = _normalize_img_url(
                    node.get("poi_pic") or node.get("pic_url") or node.get("picUrl") or node.get("logo") or ""
                )

                # Extract up to 3 real signature preview dishes from Meituan list/search payloads
                raw_spus: list[dict[str, Any]] = []
                for spu_key in (
                    "product_list",
                    "productList",
                    "spus",
                    "spu_list",
                    "recommend_products",
                    "recommendProducts",
                    "products",
                    "wm_product_list",
                    "food_list",
                    "search_product_list",
                    "act_product_list",
                ):
                    cand = node.get(spu_key)
                    if isinstance(cand, list) and cand:
                        raw_spus = [s for s in cand if isinstance(s, dict)]
                        if raw_spus:
                            break

                preview_items: list[dict[str, Any]] = []
                seen_dish_names: set[str] = set()
                for idx_spu, spu in enumerate(raw_spus):
                    raw_dname = (
                        spu.get("name")
                        or spu.get("product_name")
                        or spu.get("spu_name")
                        or spu.get("spuName")
                        or spu.get("productName")
                        or ""
                    )
                    dname = str(raw_dname).strip()
                    if not dname or dname in seen_dish_names:
                        continue
                    seen_dish_names.add(dname)

                    d_price = _parse_float(
                        spu.get("price")
                        if spu.get("price") is not None
                        else (spu.get("min_price") if spu.get("min_price") is not None else spu.get("minPrice")),
                        0.0,
                    )
                    if d_price <= 0:
                        d_price = max(avg_price, min_order) if avg_price > 0 else max(min_order, 20.0)

                    d_orig: float | None = None
                    raw_d_orig = _parse_float(
                        spu.get("origin_price")
                        or spu.get("original_price")
                        or spu.get("originPrice")
                        or spu.get("originalPrice"),
                        0.0,
                    )
                    if raw_d_orig > d_price:
                        d_orig = round(raw_d_orig, 2)

                    d_pic = _normalize_img_url(
                        spu.get("picture")
                        or spu.get("pic")
                        or spu.get("pic_url")
                        or spu.get("picUrl")
                        or spu.get("image")
                        or ""
                    ) or shop_img or FALLBACK_FOOD_IMAGE

                    raw_spu_id = str(spu.get("spu_id") or spu.get("spuId") or spu.get("id") or "").strip()
                    if len(preview_items) == 0:
                        preview_id = f"mt_live_item_{key_id}"
                    elif raw_spu_id and len(raw_spu_id) <= 24:
                        preview_id = f"mt_live_item_{key_id}_{raw_spu_id}"
                    else:
                        preview_id = f"mt_live_item_{key_id}_p{len(preview_items)}"

                    preview_items.append(
                        {
                            "id": preview_id,
                            "name": dname,
                            "price": round(d_price, 2),
                            "original_price": d_orig,
                            "image_url": d_pic,
                            "spice_level": "medium" if "辣" in f"{poi_name}{dname}" else "none",
                        }
                    )
                    if len(preview_items) >= 3:
                        break

                has_real_preview = len(preview_items) > 0
                if not preview_items:
                    fallback_price = max(avg_price, min_order) if avg_price > 0 else max(min_order, 20.0)
                    preview_items.append(
                        {
                            "id": f"mt_live_item_{key_id}",
                            "name": f"{poi_name} · 招牌热卖餐",
                            "price": round(fallback_price, 2),
                            "original_price": None,
                            "image_url": shop_img or FALLBACK_FOOD_IMAGE,
                            "spice_level": "medium" if "辣" in poi_name else "none",
                        }
                    )

                primary_preview = preview_items[0]
                dish_name = primary_preview["name"]
                price = float(primary_preview["price"])
                orig_price = primary_preview["original_price"]
                img = primary_preview["image_url"] or shop_img

                if budget_max is not None and price > budget_max + 8:
                    continue

                extracted_tags, discount_rule, discount_tiers = self._extract_shop_tags_and_discount(node)
                supports_shenquan = _detect_supports_shenquan(node, extracted_tags, discount_rule)
                raw_cat = str(node.get("category_name") or node.get("second_category_name") or "")
                category = _infer_food_category(poi_name, " ".join(extracted_tags), raw_cat)

                encoded_q = urllib.parse.quote(f"{poi_name} {dish_name}")
                order_url = ""
                scheme_raw = str(node.get("scheme") or node.get("poi_scheme") or "").strip()
                if scheme_raw.startswith("http://"):
                    scheme_raw = "https://" + scheme_raw[len("http://"):]
                if scheme_raw.startswith("https://"):
                    try:
                        validated_scheme = validate_meituan_url(scheme_raw)
                        if _is_shop_menu_url(validated_scheme):
                            order_url = validated_scheme
                    except ValueError:
                        order_url = ""

                if not order_url and external_poi_id:
                    order_url = (
                        "https://h5.waimai.meituan.com/waimai/mindex/menu?mtShopId=-100&poi_id_str="
                        + urllib.parse.quote(external_poi_id, safe="")
                    )
                if not order_url:
                    order_url = f"{MEITUAN_SEARCH_URL}?query={urllib.parse.quote(poi_name)}"

                url_type = "shop_menu" if _is_shop_menu_url(order_url) else "search"
                deeplink = f"imeituan://www.meituan.com/waimai/search?query={encoded_q}"
                estimated_payable = round(price + delivery_fee, 2)

                tags = ["真实周边门店", category]
                for t in extracted_tags[:3]:
                    if t not in tags:
                        tags.append(t)

                results.append(
                    {
                        "id": f"mt_live_item_{key_id}",
                        "restaurant_id": rest_id,
                        "external_poi_id": external_poi_id,
                        "url_type": url_type,
                        "restaurant_name": poi_name,
                        "name": str(dish_name).strip(),
                        "description": str(node.get("bulletin") or "").strip() or "来自你当前定位的真实美团周边门店",
                        "price": round(price, 2),
                        "original_price": orig_price,
                        "box_fee": 0.0,
                        "delivery_fee": round(delivery_fee, 2),
                        "min_order_amount": round(min_order, 2),
                        "avg_delivery_time": avg_time,
                        "distance_km": distance_km,
                        "rating": rating,
                        "sales_count": sales,
                        "image_url": img or FALLBACK_FOOD_IMAGE,
                        "shop_image_url": shop_img or img or FALLBACK_FOOD_IMAGE,
                        "preview_items": preview_items,
                        "has_real_preview": has_real_preview,
                        "category": category,
                        "spice_level": "medium" if "辣" in f"{poi_name}{dish_name}" else "none",
                        "tags": tags,
                        "discount_rule": discount_rule or "以美团实时结算为准",
                        "discount_tiers": discount_tiers,
                        "supports_shenquan": supports_shenquan,
                        "discount_amount": 0.0,
                        "estimated_payable": estimated_payable,
                        "savings": round(max(0.0, (orig_price - price)), 2) if orig_price else 0.0,
                        "search_score": 120.0,
                        "provider": {
                            "key": "meituan",
                            "name": "美团真实门店",
                            "orderUrl": order_url,
                            "deeplink": deeplink,
                            "badge": "真实定位周边",
                        },
                    }
                )
        return results[:limit]

    def _extract_dishes_from_dom(
        self,
        page: Any,
        keyword: str,
        budget_max: float | None,
        limit: int,
    ) -> list[dict[str, Any]]:
        try:
            raw_cards = page.evaluate(
                """() => {
                const cards = [];
                const nodes = document.querySelectorAll('[class*="poi"], [class*="shop"], article, li');
                for (const el of nodes) {
                    const text = (el.innerText || '').trim();
                    if (!text || text.length < 12 || text.length > 350) continue;
                    if (!/(起送|配送|月售|分钟)/.test(text)) continue;
                    const img = el.querySelector('img')?.src || '';
                    const lines = text.split('\\n').map(s => s.trim()).filter(Boolean);
                    if (lines.length < 2) continue;
                    cards.push({ name: lines[0], text, img });
                    if (cards.length >= 28) break;
                }
                return cards;
            }"""
            )
        except Exception:
            return []

        allow_non_food = any(k in (keyword or "") for k in EXPLICIT_NON_FOOD_QUERY)
        results: list[dict[str, Any]] = []
        seen: set[str] = set()
        for idx, card in enumerate(raw_cards or []):
            name = (card.get("name") or "").strip()
            if not name or name in seen:
                continue
            if not allow_non_food and any(nf in name for nf in NON_FOOD_STORE_KEYWORDS):
                continue
            seen.add(name)
            text = card.get("text") or ""
            min_order_m = re.search(r"起送\s*¥?(\d+(?:\.\d+)?)", text)
            deliv_m = re.search(r"(免配送费|免费配送|配送\s*约?[¥￥]?\d+(?:\.\d+)?)", text)
            time_m = re.search(r"(\d+\s*小时(?:\s*\d+\s*分钟)?|\d+\s*分钟)", text)
            dist_m = re.search(r"(\d+(?:\.\d+)?\s*(?:km|公里|m|米))", text, re.IGNORECASE)
            sales_m = re.search(r"月售\s*(\d+(?:\.\d+)?\s*[万千wWkK]?\+?)", text)

            price = float(min_order_m.group(1)) if min_order_m else 22.0
            if budget_max is not None and price > budget_max + 8:
                continue
            delivery_fee = _parse_delivery_fee(deliv_m.group(1), 2.5) if deliv_m else 2.5
            avg_time = _parse_delivery_minutes(time_m.group(1), 28) if time_m else 28
            distance_km = _parse_distance_km(dist_m.group(1), 1.5) if dist_m else 1.5
            sales_count = _parse_sales_count(sales_m.group(1), 500) if sales_m else 500
            category = _infer_food_category(name, text)
            poi_key = f"dom_{_stable_hash(name, 12)}"
            encoded_q = urllib.parse.quote(name)
            search_url = f"{MEITUAN_SEARCH_URL}?query={encoded_q}"
            img = _normalize_img_url(card.get("img") or "")
            dom_tiers = parse_discount_tiers(text)
            dom_discount_rule = (
                " · ".join(f"满{tier['threshold']:g}减{tier['discount']:g}" for tier in dom_tiers[:4])
                if dom_tiers
                else "以美团实时结算为准"
            )
            results.append(
                {
                    "id": f"mt_live_item_{poi_key}",
                    "restaurant_id": f"mt_live_{poi_key}",
                    "external_poi_id": "",
                    "url_type": "search",
                    "restaurant_name": name,
                    "name": f"{name} · 招牌热卖套餐",
                    "description": "来自你当前定位的真实美团周边门店",
                    "price": round(price, 2),
                    "original_price": None,
                    "box_fee": 0.0,
                    "delivery_fee": round(delivery_fee, 2),
                    "min_order_amount": round(price, 2),
                    "avg_delivery_time": avg_time,
                    "distance_km": distance_km,
                    "rating": 4.8,
                    "sales_count": sales_count,
                    "image_url": img or FALLBACK_FOOD_IMAGE,
                    "category": category,
                    "spice_level": "medium" if "辣" in name else "none",
                    "tags": ["真实周边门店", category],
                    "discount_rule": dom_discount_rule,
                    "discount_tiers": dom_tiers,
                    "supports_shenquan": any(m in text for m in _SHENQUAN_MARKERS),
                    "discount_amount": 0.0,
                    "estimated_payable": round(price + delivery_fee, 2),
                    "savings": 0.0,
                    "search_score": 115.0,
                    "provider": {
                        "key": "meituan",
                        "name": "美团真实门店",
                        "orderUrl": search_url,
                        "deeplink": f"imeituan://www.meituan.com/waimai/search?query={encoded_q}",
                        "badge": "真实定位周边",
                    },
                }
            )
            if len(results) >= limit:
                break
        return results

    def sync_real_orders(self) -> dict[str, Any]:
        """Sync real orders from Meituan H5 order list, returning a structured status dict."""
        if not self.is_logged_in():
            return {
                "orders": [],
                "needsVerification": False,
                "verifyUrl": None,
                "sessionExpired": True,
                "error": "请先完成美团账号登录授权",
            }

        def _sync() -> dict[str, Any]:
            with self._state_lock:
                self._last_error = None
            captured_payloads: list[Any] = []
            ctx = self._ensure_context(headless=True)
            self._apply_location_to_context(ctx)
            page = ctx.new_page()
            try:
                page.add_init_script(self._build_geopoi_init_script())
            except Exception:
                pass

            def on_response(resp: Any) -> None:
                u = (resp.url or "").lower()
                if any(
                    k in u
                    for k in ("order/manager", "orderlist", "order/list", "myuncompleteorder", "tsp/open", "order")
                ):
                    parsed = _extract_json_response(resp)
                    if parsed is not None:
                        captured_payloads.append(parsed)

            page.on("response", on_response)
            try:
                page.goto(MEITUAN_ORDERLIST_URL, wait_until="domcontentloaded", timeout=25000)
                page.wait_for_timeout(4000)

                cur_url = page.url or ""
                if _is_verify_url(cur_url):
                    msg = "同步美团订单时触发安全验证，点一下「打开验证窗口」滑完就能继续同步。"
                    with self._state_lock:
                        self._session_state = "needs_verification"
                        self._needs_verification = True
                        self._verify_url = cur_url
                        self._last_error = msg
                    return {
                        "orders": [],
                        "needsVerification": True,
                        "verifyUrl": cur_url,
                        "sessionExpired": False,
                        "error": msg,
                    }

                try:
                    body_text = page.inner_text("body") or ""
                except Exception:
                    body_text = ""

                if self._detect_session_expiry(page, captured_payloads) or any(
                    k in body_text for k in ("登录后查看订单", "请先登录", "立即登录", "登录/注册")
                ):
                    msg = self._mark_session_expired()
                    return {
                        "orders": [],
                        "needsVerification": False,
                        "verifyUrl": None,
                        "sessionExpired": True,
                        "error": msg,
                    }

                orders = self._extract_orders_from_payloads(captured_payloads)
                if not orders:
                    orders = self._extract_orders_from_dom(page)

                with self._state_lock:
                    self._cached_order_count = len(orders)
                self._mark_session_verified()
                self._save_session_meta()
                return {
                    "orders": orders,
                    "needsVerification": False,
                    "verifyUrl": None,
                    "sessionExpired": False,
                    "error": None,
                }
            except Exception as exc:
                msg = friendly_error(exc, context="同步美团订单")
                with self._state_lock:
                    self._last_error = msg
                return {
                    "orders": [],
                    "needsVerification": False,
                    "verifyUrl": None,
                    "sessionExpired": False,
                    "error": msg,
                }
            finally:
                try:
                    page.close()
                except Exception:
                    pass

        try:
            return self._submit(_sync, timeout=45.0)
        except Exception as exc:
            msg = friendly_error(exc, context="同步美团订单")
            with self._state_lock:
                self._last_error = msg
            return {
                "orders": [],
                "needsVerification": False,
                "verifyUrl": None,
                "sessionExpired": False,
                "error": msg,
            }

    def _extract_orders_from_payloads(self, payloads: list[Any]) -> list[dict[str, Any]]:
        orders: list[dict[str, Any]] = []
        seen_ids: set[str] = set()

        for payload in payloads:
            for node in _iter_json_dicts(payload):
                order_id = (
                    node.get("wm_order_id_view_str")
                    or node.get("wm_order_id_view")
                    or node.get("order_id")
                    or node.get("orderId")
                )
                poi_name = node.get("poi_name") or node.get("poiName") or node.get("shopName")
                if not (order_id and poi_name):
                    continue
                oid = str(order_id).strip()
                if not oid or oid in seen_ids:
                    continue
                seen_ids.add(oid)

                status_desc = str(
                    node.get("status_description")
                    or node.get("order_status_desc")
                    or node.get("status_text")
                    or node.get("statusDesc")
                    or "处理中"
                ).strip()
                total = _parse_float(
                    node.get("total")
                    or node.get("actual_pay")
                    or node.get("actualPay")
                    or node.get("pay_price"),
                    0.0,
                )
                raw_products = (
                    node.get("product_list")
                    or node.get("foodlist")
                    or node.get("productList")
                    or node.get("foodList")
                    or []
                )
                products: list[dict[str, Any]] = []
                if isinstance(raw_products, list):
                    for prod in raw_products:
                        if not isinstance(prod, dict):
                            continue
                        products.append(
                            {
                                "name": str(
                                    prod.get("product_name") or prod.get("name") or prod.get("spu_name") or "美团餐品"
                                ),
                                "quantity": max(
                                    1, _parse_int(prod.get("product_count") or prod.get("count") or prod.get("num"), 1)
                                ),
                                "price": round(_parse_float(prod.get("price"), 0.0), 2),
                            }
                        )
                if not products:
                    products = [{"name": f"{poi_name} 订单餐品", "quantity": 1, "price": round(total, 2)}]

                hash_id = str(node.get("hash_id") or node.get("hashId") or oid).strip()
                external_poi_id = _extract_canonical_poi_id(node) or None
                created_at = _parse_timestamp_iso(
                    node.get("create_time")
                    or node.get("order_time")
                    or node.get("createTime")
                    or node.get("orderTime")
                )
                delivery_info = node.get("delivery_info") if isinstance(node.get("delivery_info"), dict) else {}
                rider_name = (
                    node.get("courier_name")
                    or node.get("rider_name")
                    or node.get("riderName")
                    or delivery_info.get("courier_name")
                    or None
                )
                rider_status = (
                    node.get("delivery_status_desc")
                    or node.get("rider_status")
                    or node.get("riderStatus")
                    or delivery_info.get("status_desc")
                    or None
                )
                estimated_arrival_at = _parse_timestamp_iso(
                    node.get("estimate_arrival_time")
                    or node.get("estimated_arrival_time")
                    or node.get("expect_delivery_time")
                    or delivery_info.get("estimate_arrival_time")
                )

                orders.append(
                    {
                        "externalOrderId": oid,
                        "externalPoiId": external_poi_id,
                        "restaurantName": str(poi_name).strip(),
                        "status": _map_meituan_status(status_desc),
                        "statusText": status_desc,
                        "total": round(total, 2),
                        "items": products,
                        "createdAt": created_at,
                        "trackingUrl": (
                            "https://h5.waimai.meituan.com/waimai/mindex/orderdetail?hash_id="
                            + urllib.parse.quote(hash_id, safe="")
                        ),
                        "riderName": str(rider_name).strip() if rider_name else None,
                        "riderStatus": str(rider_status).strip() if rider_status else None,
                        "estimatedArrivalAt": estimated_arrival_at,
                    }
                )
                if len(orders) >= 20:
                    return orders
        return orders

    def _extract_orders_from_dom(self, page: Any) -> list[dict[str, Any]]:
        try:
            raw_cards = page.evaluate(
                """() => {
                const list = [];
                const nodes = document.querySelectorAll('[class*="order"], article, section, li');
                for (const el of nodes) {
                    const text = (el.innerText || '').trim();
                    if (!text || text.length < 15 || text.length > 400) continue;
                    if (!/(¥|￥)/.test(text)) continue;
                    const lines = text.split('\\n').map(s => s.trim()).filter(Boolean);
                    if (lines.length < 3) continue;
                    list.push({ lines, text });
                    if (list.length >= 12) break;
                }
                return list;
            }"""
            )
        except Exception:
            return []

        orders: list[dict[str, Any]] = []
        seen: set[str] = set()
        status_markers = (
            "待支付", "未支付", "已完成", "已送达", "待评价", "已评价", "交易成功",
            "配送中", "派送中", "已取消", "退款", "已接单", "制作中", "已取餐", "待取餐",
        )
        for card in raw_cards or []:
            lines = card.get("lines") or []
            text = card.get("text") or ""
            if any(k in text for k in ("登录后查看订单", "立即登录", "登录/注册")):
                continue
            poi_name = (lines[0] or "").strip()
            if not poi_name:
                continue
            price_m = re.search(r"[¥￥]\s*(\d+(?:\.\d+)?)", text)
            total = float(price_m.group(1)) if price_m else 0.0
            status_text = next(
                (line for line in lines if any(k in line for k in status_markers)),
                "美团同步订单",
            )
            dish_line = next(
                (line for line in lines[1:] if line != status_text and "¥" not in line and "￥" not in line),
                f"{poi_name} 餐品",
            )
            # Stable order ID: hash ONLY poi_name + price + first_dish (NO idx, NO status text!)
            oid = f"MTLIVE{_stable_hash(f'{poi_name}|{total:.2f}|{dish_line}', 10).upper()}"
            if oid in seen:
                continue
            seen.add(oid)
            orders.append(
                {
                    "externalOrderId": oid,
                    "externalPoiId": None,
                    "restaurantName": poi_name,
                    "status": _map_meituan_status(status_text),
                    "statusText": status_text,
                    "total": round(total, 2),
                    "items": [{"name": dish_line, "quantity": 1, "price": round(total, 2)}],
                    "createdAt": None,
                    "trackingUrl": MEITUAN_ORDERLIST_URL,
                    "riderName": None,
                    "riderStatus": None,
                    "estimatedArrivalAt": None,
                }
            )
        return orders

    @staticmethod
    def _extract_coupons_from_payloads(payloads: list[Any]) -> list[dict[str, Any]]:
        """Extract valid unused personal coupons (status == 1) with phone privacy redaction."""
        coupons: list[dict[str, Any]] = []
        seen_keys: set[tuple[str, float, float, str]] = set()
        list_keys = (
            "coupon_list",
            "couponList",
            "poi_coupon_list",
            "poiCouponList",
            "voucher_list",
            "voucherList",
        )
        for payload in payloads or []:
            for node in _iter_json_dicts(payload):
                for lkey in list_keys:
                    raw_list = node.get(lkey)
                    if not isinstance(raw_list, list):
                        continue
                    for item in raw_list:
                        if not isinstance(item, dict):
                            continue
                        raw_status = item.get("status") if "status" in item else item.get("coupon_status")
                        if raw_status is not None and str(raw_status).strip() != "1":
                            continue
                        if item.get("is_expired") or item.get("expired") or item.get("is_used"):
                            continue
                        amount = round(
                            _parse_float(
                                item.get("amount")
                                if item.get("amount") is not None
                                else (item.get("money") if item.get("money") is not None else item.get("coupon_amount")),
                                0.0,
                            ),
                            2,
                        )
                        if amount <= 0:
                            continue
                        title = str(
                            item.get("title") or item.get("name") or item.get("coupon_name") or "美团红包"
                        ).strip() or "美团红包"
                        price_limit = str(
                            item.get("price_limit") or item.get("priceLimit") or item.get("limit_desc") or "无门槛"
                        ).strip() or "无门槛"
                        use_limits_raw = str(
                            item.get("use_limits") or item.get("useLimits") or item.get("limit_tip") or ""
                        ).strip()
                        threshold = parse_coupon_threshold(price_limit, use_limits_raw)
                        use_limits = sanitize_coupon_limits(use_limits_raw)
                        valid_time_desc = str(
                            item.get("valid_time_desc")
                            or item.get("validTimeDesc")
                            or item.get("deadline_desc")
                            or item.get("valid_time")
                            or ""
                        ).strip()
                        raw_expire_time = (
                            item.get("expire_time")
                            or item.get("expireTime")
                            or item.get("valid_end_time")
                            or item.get("validEnd")
                            or item.get("end_time")
                            or item.get("endTime")
                        )
                        poi_raw = (
                            item.get("poi_id_str")
                            or item.get("poiIdStr")
                            or (item.get("poi_id") if item.get("poi_id") is not None else item.get("poiId"))
                        )
                        poi_id_str = str(poi_raw).strip() if poi_raw is not None else ""
                        is_shop_poi = bool(poi_id_str and poi_id_str not in ("-100", "0", "-1", "None", "null", ""))
                        shop_name = str(
                            item.get("poi_name") or item.get("shop_name") or item.get("shopName") or ""
                        ).strip()

                        if is_shop_poi:
                            scope = "shop"
                        elif (
                            item.get("is_premium_type")
                            or "神券" in title
                            or "神券" in use_limits_raw
                        ):
                            scope = "shenquan"
                        else:
                            scope = "platform"

                        cid = str(
                            item.get("coupon_view_id")
                            or item.get("view_id")
                            or item.get("id")
                            or item.get("coupon_id")
                            or ""
                        ).strip()
                        dedup_key = (cid or title, amount, threshold, valid_time_desc)
                        if dedup_key in seen_keys:
                            continue
                        seen_keys.add(dedup_key)

                        coupon_entry: dict[str, Any] = {
                            "id": cid or f"mt_cpn_{_stable_hash(f'{title}|{amount}|{threshold}|{valid_time_desc}', 10)}",
                            "title": title,
                            "amount": amount,
                            "threshold": threshold,
                            "priceLimit": price_limit,
                            "useLimits": use_limits,
                            "validTimeDesc": valid_time_desc,
                            "scope": scope,
                            "poiId": poi_id_str if is_shop_poi else "",
                            "shopName": shop_name,
                            "isPremium": bool(item.get("is_premium_type") or scope == "shenquan"),
                        }
                        if raw_expire_time not in (None, "", 0, "0"):
                            coupon_entry["expireTime"] = raw_expire_time
                        coupons.append(coupon_entry)
        coupons.sort(key=lambda c: (-float(c["amount"]), float(c["threshold"]), str(c["title"])))
        return coupons

    def _extract_coupons_from_dom(self, page: Any) -> list[dict[str, Any]]:
        """100% read-only DOM text fallback for visible valid coupons (never clicks anything)."""
        try:
            raw_cards = page.evaluate(
                """() => {
                const list = [];
                const nodes = document.querySelectorAll('[class*="coupon"], [class*="redpacket"], [class*="voucher"], li, section, article');
                for (const el of nodes) {
                    const text = (el.innerText || '').trim();
                    if (!text || text.length < 8 || text.length > 260) continue;
                    if (!/(¥|￥)\\s*\\d+/.test(text)) continue;
                    if (!/(有效期|无门槛|满\\s*\\d+|神券|红包|代金券)/.test(text)) continue;
                    const lines = text.split('\\n').map(s => s.trim()).filter(Boolean);
                    if (lines.length < 2) continue;
                    list.push({ lines, text });
                    if (list.length >= 30) break;
                }
                return list;
            }"""
            )
        except Exception:
            return []

        coupons: list[dict[str, Any]] = []
        seen_keys: set[tuple[str, float, float, str]] = set()
        skip_markers = ("已过期", "已使用", "已失效", "立即领取", "去领取", "点击膨胀", "去兑换")
        for card in raw_cards or []:
            text = str(card.get("text") or "")
            lines = [str(x).strip() for x in (card.get("lines") or []) if str(x).strip()]
            if not text or any(k in text for k in skip_markers):
                continue
            amt_m = re.search(r"[¥￥]\s*(\d+(?:\.\d+)?)", text)
            if not amt_m:
                continue
            try:
                amount = round(float(amt_m.group(1)), 2)
            except ValueError:
                continue
            if amount <= 0 or amount > 500:
                continue

            limit_m = re.search(r"(无门槛|满\s*\d+(?:\.\d+)?\s*(?:元)?(?:可用|使用)?)", text)
            price_limit = limit_m.group(1).strip() if limit_m else "无门槛"
            threshold = parse_coupon_threshold(price_limit, text)

            valid_m = re.search(r"(有效期至[^\n，。；;]{2,24}|仅剩[^\n，。；;]{1,16})", text)
            valid_time_desc = valid_m.group(1).strip() if valid_m else ""

            title = next(
                (
                    line
                    for line in lines
                    if not re.fullmatch(r"[¥￥]?\s*\d+(?:\.\d+)?", line)
                    and line != price_limit
                    and line != valid_time_desc
                    and not any(btn in line for btn in ("去使用", "使用规则", "展开", "有效期"))
                ),
                "美团红包",
            )[:40]
            scope = "shenquan" if ("神券" in title or "神券" in text) else "platform"
            dedup_key = (title, amount, threshold, valid_time_desc)
            if dedup_key in seen_keys:
                continue
            seen_keys.add(dedup_key)

            coupons.append(
                {
                    "id": f"mt_cpn_dom_{_stable_hash(f'{title}|{amount}|{threshold}|{valid_time_desc}', 10)}",
                    "title": title,
                    "amount": amount,
                    "threshold": threshold,
                    "priceLimit": price_limit,
                    "useLimits": sanitize_coupon_limits(
                        " ".join(l for l in lines if "限" in l or "仅" in l)
                    ),
                    "validTimeDesc": valid_time_desc,
                    "scope": scope,
                    "poiId": "",
                    "shopName": "",
                    "isPremium": scope == "shenquan",
                }
            )
        coupons.sort(key=lambda c: (-float(c["amount"]), float(c["threshold"]), str(c["title"])))
        return coupons

    def sync_real_coupons(self, force_refresh: bool = False) -> dict[str, Any]:
        """100% READ-ONLY sync of valid unused Meituan coupons (never clicks claim/redeem/pay)."""
        if not self.is_logged_in():
            with self._state_lock:
                expired = self._session_expired
            return {
                "ok": False,
                "coupons": [],
                "count": 0,
                "maxAmount": 0.0,
                "syncedAt": None,
                "sessionExpired": expired,
                "error": "请先连接美团账号后再同步神券红包",
            }

        if not force_refresh:
            with self._state_lock:
                cached = [dict(c) for c in self._synced_coupons]
                synced_at = self._coupons_synced_at
            if synced_at:
                try:
                    dt = datetime.fromisoformat(synced_at.replace("Z", "+00:00"))
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=timezone.utc)
                    if (datetime.now(timezone.utc) - dt).total_seconds() < 15 * 60:
                        return {
                            "ok": True,
                            "coupons": cached,
                            "count": len(cached),
                            "maxAmount": round(max((float(c.get("amount") or 0.0) for c in cached), default=0.0), 2),
                            "syncedAt": synced_at,
                            "sessionExpired": False,
                            "error": None,
                        }
                except Exception:
                    pass

        def _sync() -> dict[str, Any]:
            captured_payloads: list[Any] = []
            got_primary_api = False
            has_more_flag = False
            ctx = self._ensure_context(headless=True)
            self._apply_location_to_context(ctx)
            page = ctx.new_page()
            try:
                page.add_init_script(self._build_geopoi_init_script())
            except Exception:
                pass

            def on_response(resp: Any) -> None:
                nonlocal got_primary_api, has_more_flag
                u = (resp.url or "").lower()
                if any(
                    k in u
                    for k in ("openh5/coupon/list", "coupon/list", "poicoupon", "voucher", "redpacket")
                ):
                    parsed = _extract_json_response(resp)
                    if parsed is not None:
                        captured_payloads.append(parsed)
                        if "coupon/list" in u:
                            got_primary_api = True
                        for nd in _iter_json_dicts(parsed, max_depth=4):
                            hm = nd.get("has_more") if "has_more" in nd else nd.get("hasMore")
                            if hm in (1, True, "1", "true", "True"):
                                has_more_flag = True

            page.on("response", on_response)
            try:
                # READ-ONLY navigation only — NEVER click any claim/redeem/expand/use button.
                page.goto(MEITUAN_COUPONLIST_URL, wait_until="domcontentloaded", timeout=20000)
                waited_ms = 0
                while waited_ms < 3500:
                    page.wait_for_timeout(250)
                    waited_ms += 250
                    if got_primary_api and waited_ms >= 750:
                        break

                cur_url = page.url or ""
                if _is_verify_url(cur_url):
                    msg = "同步美团神券时触发安全验证，点一下「打开验证窗口」滑完就能继续同步。"
                    with self._state_lock:
                        self._needs_verification = True
                        self._verify_url = cur_url
                        self._last_error = msg
                    return {
                        "ok": False,
                        "coupons": self.get_synced_coupons(),
                        "count": len(self.get_synced_coupons()),
                        "maxAmount": round(
                            max((float(c.get("amount") or 0.0) for c in self.get_synced_coupons()), default=0.0), 2
                        ),
                        "syncedAt": self.get_coupons_synced_at(),
                        "sessionExpired": False,
                        "error": msg,
                    }

                # Optional read-only scroll once to fetch page 2 when has_more is truthy
                if has_more_flag:
                    try:
                        page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
                        page.wait_for_timeout(1200)
                    except Exception:
                        pass

                try:
                    body_text = page.inner_text("body") or ""
                except Exception:
                    body_text = ""

                if self._detect_session_expiry(page, captured_payloads) or any(
                    k in body_text for k in ("登录后查看", "请先登录", "立即登录", "登录/注册")
                ):
                    msg = self._mark_session_expired()
                    return {
                        "ok": False,
                        "coupons": [],
                        "count": 0,
                        "maxAmount": 0.0,
                        "syncedAt": None,
                        "sessionExpired": True,
                        "error": msg,
                    }

                coupons = self._extract_coupons_from_payloads(captured_payloads)
                if not coupons:
                    coupons = self._extract_coupons_from_dom(page)

                synced_at = _utc_iso()
                with self._state_lock:
                    self._synced_coupons = [dict(c) for c in coupons]
                    self._coupons_synced_at = synced_at
                self._mark_session_verified()
                self._save_session_meta()
                return {
                    "ok": True,
                    "coupons": [dict(c) for c in coupons],
                    "count": len(coupons),
                    "maxAmount": round(max((float(c["amount"]) for c in coupons), default=0.0), 2),
                    "syncedAt": synced_at,
                    "sessionExpired": False,
                    "error": None,
                }
            except Exception as exc:
                msg = friendly_error(exc, context="同步神券红包")
                with self._state_lock:
                    self._last_error = msg
                return {
                    "ok": False,
                    "coupons": self.get_synced_coupons(),
                    "count": len(self.get_synced_coupons()),
                    "maxAmount": round(
                        max((float(c.get("amount") or 0.0) for c in self.get_synced_coupons()), default=0.0), 2
                    ),
                    "syncedAt": self.get_coupons_synced_at(),
                    "sessionExpired": False,
                    "error": msg,
                }
            finally:
                try:
                    page.close()
                except Exception:
                    pass

        try:
            return self._submit(_sync, timeout=30.0)
        except Exception as exc:
            msg = friendly_error(exc, context="同步神券红包")
            with self._state_lock:
                self._last_error = msg
            return {
                "ok": False,
                "coupons": self.get_synced_coupons(),
                "count": len(self.get_synced_coupons()),
                "maxAmount": round(
                    max((float(c.get("amount") or 0.0) for c in self.get_synced_coupons()), default=0.0), 2
                ),
                "syncedAt": self.get_coupons_synced_at(),
                "sessionExpired": False,
                "error": msg,
            }

    def fetch_shop_menu(
        self,
        restaurant_id: str,
        shop_url: str | None = None,
        restaurant_name: str = "",
    ) -> dict[str, Any]:
        """Fetch live menu items for a genuine Meituan shop URL, returning a structured status dict."""
        if not self.is_logged_in():
            return {
                "items": [],
                "needsVerification": False,
                "verifyUrl": None,
                "sessionExpired": True,
                "error": "请先完成美团账号登录授权",
            }
        if not shop_url:
            return {
                "items": [],
                "needsVerification": False,
                "verifyUrl": None,
                "sessionExpired": False,
                "error": "该门店暂无可用的美团菜单直达链接",
            }
        try:
            validated_url = validate_meituan_url(shop_url)
        except ValueError as exc:
            return {
                "items": [],
                "needsVerification": False,
                "verifyUrl": None,
                "sessionExpired": False,
                "error": str(exc),
            }
        if not _is_shop_menu_url(validated_url):
            return {
                "items": [],
                "needsVerification": False,
                "verifyUrl": None,
                "sessionExpired": False,
                "error": "该门店暂无可用的美团菜单直达链接",
            }

        with self._state_lock:
            cached = self._menu_cache.get(restaurant_id)
            if cached and (time.monotonic() - cached[0]) < 300.0:
                return {
                    "items": list(cached[1]),
                    "needsVerification": False,
                    "verifyUrl": None,
                    "sessionExpired": False,
                    "error": None,
                }

        def _fetch() -> dict[str, Any]:
            captured_payloads: list[Any] = []
            ctx = self._ensure_context(headless=True)
            self._apply_location_to_context(ctx)
            page = ctx.new_page()
            try:
                page.add_init_script(self._build_geopoi_init_script())
            except Exception:
                pass

            def on_response(resp: Any) -> None:
                u = (resp.url or "").lower()
                if any(k in u for k in ("food", "spu", "menu", "sputag", "poi/", "tsp/open")):
                    parsed = _extract_json_response(resp)
                    if parsed is not None:
                        captured_payloads.append(parsed)

            page.on("response", on_response)
            try:
                page.goto(validated_url, wait_until="domcontentloaded", timeout=22000)
                page.wait_for_timeout(3500)

                cur_url = page.url or ""
                if _is_verify_url(cur_url):
                    msg = "拉取门店菜单时触发安全验证，点一下「打开验证窗口」滑完再试。"
                    with self._state_lock:
                        self._session_state = "needs_verification"
                        self._needs_verification = True
                        self._verify_url = cur_url
                        self._last_error = msg
                    return {
                        "items": [],
                        "needsVerification": True,
                        "verifyUrl": cur_url,
                        "sessionExpired": False,
                        "error": msg,
                    }

                if self._detect_session_expiry(page, captured_payloads):
                    msg = self._mark_session_expired()
                    return {
                        "items": [],
                        "needsVerification": False,
                        "verifyUrl": None,
                        "sessionExpired": True,
                        "error": msg,
                    }

                items = self._extract_menu_from_payloads(
                    captured_payloads,
                    restaurant_id,
                    restaurant_name=restaurant_name,
                )
                if not items:
                    items = self._extract_menu_from_dom(page, restaurant_id)

                if items:
                    with self._state_lock:
                        self._menu_cache[restaurant_id] = (time.monotonic(), items)
                    self._mark_session_verified()
                    self._save_session_meta()
                    return {
                        "items": items,
                        "needsVerification": False,
                        "verifyUrl": None,
                        "sessionExpired": False,
                        "error": None,
                    }

                return {
                    "items": [],
                    "needsVerification": False,
                    "verifyUrl": None,
                    "sessionExpired": False,
                    "error": "暂未解析到该门店菜单商品，可能已打烊或需在美团页查看",
                }
            except Exception as exc:
                msg = friendly_error(exc, context="读取门店菜单")
                with self._state_lock:
                    self._last_error = msg
                return {
                    "items": [],
                    "needsVerification": False,
                    "verifyUrl": None,
                    "sessionExpired": False,
                    "error": msg,
                }
            finally:
                try:
                    page.close()
                except Exception:
                    pass

        try:
            return self._submit(_fetch, timeout=35.0)
        except Exception as exc:
            msg = friendly_error(exc, context="读取门店菜单")
            with self._state_lock:
                self._last_error = msg
            return {
                "items": [],
                "needsVerification": False,
                "verifyUrl": None,
                "sessionExpired": False,
                "error": msg,
            }

    def _extract_menu_from_payloads(
        self,
        payloads: list[Any],
        restaurant_id: str,
        restaurant_name: str = "",
    ) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        seen: set[str] = set()
        shop_names: set[str] = set()
        if isinstance(restaurant_name, str) and restaurant_name.strip():
            shop_names.add(re.sub(r"\s+", "", restaurant_name.strip()).lower())

        _SKIP_CONTAINER_KEYS = {
            "poi_info",
            "poiInfo",
            "poi_info_v2",
            "shop_info",
            "shopInfo",
            "shopping_cart",
            "cart_info",
        }

        def _collect_shop_names(node: Any) -> None:
            if isinstance(node, list):
                for entry in node:
                    _collect_shop_names(entry)
                return
            if not isinstance(node, dict):
                return
            for pkey in ("poi_info", "poiInfo", "poi_info_v2", "shop_info", "shopInfo"):
                pnode = node.get(pkey)
                if isinstance(pnode, dict):
                    for nkey in ("name", "poi_name", "poiName", "shopName"):
                        nval = pnode.get(nkey)
                        if isinstance(nval, str) and nval.strip():
                            shop_names.add(re.sub(r"\s+", "", nval.strip()).lower())
            for val in node.values():
                if isinstance(val, (dict, list)):
                    _collect_shop_names(val)

        def _is_invalid_spu_id(raw_id: Any) -> bool:
            if raw_id is None:
                return False
            s = str(raw_id).strip()
            if s in {"-100", "0", "-1"}:
                return True
            if re.fullmatch(r"-?\d+", s):
                try:
                    return int(s) <= 0
                except ValueError:
                    return False
            return False

        def _calc_box_fee(src: dict[str, Any], fallback_node: dict[str, Any]) -> float:
            raw_bp = src.get("box_price")
            if raw_bp is None:
                raw_bp = src.get("boxPrice")
            if raw_bp is None:
                raw_bp = fallback_node.get("box_price")
            if raw_bp is None:
                raw_bp = fallback_node.get("boxPrice")
            bp = _parse_float(raw_bp, 0.0)
            if isinstance(raw_bp, (int, float)) and float(raw_bp) < 0:
                return 0.0
            if isinstance(raw_bp, str) and raw_bp.strip().startswith("-"):
                return 0.0
            raw_bn = src.get("box_num")
            if raw_bn is None:
                raw_bn = src.get("boxNum")
            if raw_bn is None:
                raw_bn = fallback_node.get("box_num")
            if raw_bn is None:
                raw_bn = fallback_node.get("boxNum")
            bn = max(1, int(_parse_float(raw_bn, 1.0))) if raw_bn is not None else 1
            fee = round(bp * bn, 2)
            if fee < 0 or fee > 50.0:
                return 0.0
            return fee

        def _parse_sku_stock(sku: dict[str, Any]) -> int:
            raw_stock = sku.get("real_stock")
            if raw_stock is None:
                raw_stock = sku.get("stock")
            if raw_stock is None or isinstance(raw_stock, bool):
                return 99
            try:
                val = int(float(raw_stock))
                return val if val >= 0 else 99
            except (TypeError, ValueError):
                return 99

        def walk(node: Any, current_cat: str = "招牌推荐") -> None:
            if len(items) >= 500:
                return
            if isinstance(node, list):
                for entry in node:
                    walk(entry, current_cat)
                return
            if not isinstance(node, dict):
                return

            # Category container (supports both snake_case and camelCase)
            cat_label = node.get("name") or node.get("tagName") or node.get("tag_name")
            for list_key in ("spus", "spuList", "products", "productList"):
                if isinstance(node.get(list_key), list):
                    next_cat = cat_label.strip() if isinstance(cat_label, str) and cat_label.strip() else current_cat
                    for spu in node[list_key]:
                        walk(spu, next_cat)
                    # Don't accidentally parse the category container itself as an SPU
                    return

            for tags_key in ("food_spu_tags", "foodSpuTags"):
                if isinstance(node.get(tags_key), list):
                    for tag in node[tags_key]:
                        walk(tag, current_cat)

            # Skip store-level poi_info / shop_info nodes (which carry id=-100 & min_price and pollute menus)
            if (
                any(k in node for k in ("wm_poi_score", "shipping_fee_tip", "min_price_tip", "poi_id_str", "poi_type_icon"))
                and not (node.get("skus") or node.get("skuList"))
            ):
                for pkey in ("name", "poi_name", "poiName"):
                    pval = node.get(pkey)
                    if isinstance(pval, str) and pval.strip():
                        shop_names.add(re.sub(r"\s+", "", pval.strip()).lower())
                return

            spu_name = node.get("name") or node.get("spu_name") or node.get("spuName") or node.get("productName")
            skus = node.get("skus") or node.get("skuList")
            first_sku = skus[0] if isinstance(skus, list) and skus and isinstance(skus[0], dict) else None

            raw_price = (
                node.get("min_price")
                if node.get("min_price") is not None
                else (
                    node.get("minPrice")
                    if node.get("minPrice") is not None
                    else (
                        node.get("price")
                        if node.get("price") is not None
                        else (first_sku.get("price") if first_sku else None)
                    )
                )
            )
            has_spu_marker = any(
                k in node
                for k in (
                    "spu_id", "spuId", "skus", "skuList", "picture", "pic", "pic_url", "picUrl",
                    "month_saled", "monthSaled", "month_saled_content", "monthSaledContent",
                    "min_price", "minPrice",
                )
            )
            if isinstance(spu_name, str) and spu_name.strip() and raw_price is not None and has_spu_marker:
                raw_spu_id = (
                    node.get("id")
                    if node.get("id") is not None
                    else (
                        node.get("spu_id")
                        if node.get("spu_id") is not None
                        else node.get("spuId")
                    )
                )
                norm_spu_name = re.sub(r"\s+", "", spu_name.strip()).lower()
                if _is_invalid_spu_id(raw_spu_id) or (shop_names and norm_spu_name in shop_names):
                    return
                price = _parse_float(raw_price, 0.0)
                if price > 0:
                    spu_id = str(
                        raw_spu_id if raw_spu_id is not None and str(raw_spu_id).strip() else _stable_hash(spu_name)
                    )
                    rest_hash = hashlib.md5(restaurant_id.encode("utf-8")).hexdigest()[:10]
                    spu_clean = re.sub(r"[^a-zA-Z0-9_-]", "", spu_id)
                    if not spu_clean or len(spu_clean) > 36:
                        spu_clean = _stable_hash(spu_id or spu_name, 16)
                    if _is_invalid_spu_id(spu_clean) or spu_clean.endswith("-100"):
                        return
                    item_id = f"mt_spu_{rest_hash}_{spu_clean}"
                    if item_id not in seen:
                        seen.add(item_id)
                        raw_orig = (
                            node.get("origin_price")
                            or node.get("originPrice")
                            or node.get("original_price")
                            or (first_sku.get("origin_price") or first_sku.get("originPrice") if first_sku else None)
                        )
                        orig = _parse_float(raw_orig, 0.0)
                        sales = _parse_sales_count(
                            node.get("month_saled")
                            or node.get("monthSaled")
                            or node.get("month_saled_content")
                            or node.get("monthSaledContent"),
                            0,
                        )
                        img = _normalize_img_url(
                            node.get("picture")
                            or node.get("pic")
                            or node.get("pic_url")
                            or node.get("picUrl")
                            or node.get("image")
                            or (first_sku.get("picture") if first_sku else "")
                        )

                        parsed_skus: list[dict[str, Any]] = []
                        if isinstance(skus, list):
                            for idx, sku in enumerate(skus):
                                if not isinstance(sku, dict):
                                    continue
                                raw_sku_price = (
                                    sku.get("price")
                                    if sku.get("price") is not None
                                    else (sku.get("min_price") if sku.get("min_price") is not None else price)
                                )
                                sku_price = _parse_float(raw_sku_price, price)
                                if sku_price <= 0:
                                    sku_price = price
                                sku_orig = _parse_float(
                                    sku.get("origin_price")
                                    or sku.get("originPrice")
                                    or sku.get("original_price"),
                                    0.0,
                                )
                                sku_box_fee = _calc_box_fee(sku, node)
                                sku_stock = _parse_sku_stock(sku)
                                spec_text = str(
                                    sku.get("spec") or sku.get("name") or sku.get("sku_name") or "标准份"
                                ).strip() or "标准份"
                                spec_text = re.sub(r"(\([^)]+\))\1+", r"\1", spec_text)
                                parsed_skus.append(
                                    {
                                        "id": str(sku.get("id") or sku.get("sku_id") or sku.get("skuId") or f"sku_{idx}"),
                                        "spec": spec_text,
                                        "price": round(sku_price, 2),
                                        "originalPrice": round(sku_orig, 2) if sku_orig > sku_price else None,
                                        "boxFee": round(sku_box_fee, 2),
                                        "stock": sku_stock,
                                    }
                                )

                        raw_attrs = node.get("attrs") or node.get("attrList") or node.get("spu_attrs")
                        parsed_attrs: list[dict[str, Any]] = []
                        if isinstance(raw_attrs, list):
                            for attr in raw_attrs:
                                if not isinstance(attr, dict):
                                    continue
                                attr_name = str(attr.get("name") or attr.get("attrName") or "").strip()
                                vals = attr.get("values") or attr.get("valueList") or []
                                if not attr_name or not isinstance(vals, list):
                                    continue
                                parsed_vals = [
                                    {
                                        "id": str(v.get("id") or v.get("valueId") or f"v_{vi}"),
                                        "value": str(v.get("value") or v.get("name") or "").strip(),
                                    }
                                    for vi, v in enumerate(vals)
                                    if isinstance(v, dict) and str(v.get("value") or v.get("name") or "").strip()
                                ]
                                if parsed_vals:
                                    parsed_attrs.append({"name": attr_name, "values": parsed_vals})

                        first_sku_box_fee = (
                            parsed_skus[0]["boxFee"] if parsed_skus else _calc_box_fee(node, node)
                        )
                        specs_obj = (
                            {"skus": parsed_skus, "attrs": parsed_attrs}
                            if (len(parsed_skus) > 1 or parsed_attrs)
                            else None
                        )

                        items.append(
                            {
                                "id": item_id,
                                "restaurant_id": restaurant_id,
                                "name": spu_name.strip(),
                                "description": str(node.get("description") or node.get("desc") or "").strip(),
                                "price": round(price, 2),
                                "original_price": round(orig, 2) if orig > price else None,
                                "box_fee": round(first_sku_box_fee, 2),
                                "specs": specs_obj,
                                "category": current_cat,
                                "spice_level": "medium" if "辣" in spu_name else "none",
                                "tags": [current_cat],
                                "sales_count": sales,
                                "rating": 4.8,
                                "image_url": img or FALLBACK_FOOD_IMAGE,
                            }
                        )
                    return

            for key, val in node.items():
                if key in ("food_spu_tags", "foodSpuTags") or key in _SKIP_CONTAINER_KEYS:
                    continue
                if isinstance(val, (dict, list)):
                    walk(val, current_cat)

        for payload in payloads:
            unwrapped = _unwrap_json_tree(payload, max_depth=10)
            _collect_shop_names(unwrapped)
            walk(unwrapped)
        return items[:500]

    def _extract_menu_from_dom(self, page: Any, restaurant_id: str) -> list[dict[str, Any]]:
        try:
            raw = page.evaluate(
                """() => {
                const list = [];
                const nodes = document.querySelectorAll('[class*="food"], [class*="spu"], [class*="item"], li');
                for (const el of nodes) {
                    const text = (el.innerText || '').trim();
                    if (!text || text.length < 6 || text.length > 220) continue;
                    if (!/[¥￥]\\s*\\d/.test(text)) continue;
                    const lines = text.split('\\n').map(s => s.trim()).filter(Boolean);
                    if (lines.length < 2) continue;
                    const img = el.querySelector('img')?.src || '';
                    list.push({ name: lines[0], text, img });
                    if (list.length >= 200) break;
                }
                return list;
            }"""
            )
        except Exception:
            return []

        chrome_reject = (
            "领券", "神券", "红包", "津贴", "会员", "起送", "配送费", "去结算",
            "购物车", "已选", "满减", "折扣券", "店铺券", "关注领", "超值券",
        )
        items: list[dict[str, Any]] = []
        seen: set[str] = set()
        for idx, entry in enumerate(raw or []):
            name = (entry.get("name") or "").strip()
            text = entry.get("text") or ""
            if not name or len(name) < 2 or len(name) > 45 or name in seen:
                continue
            if name[0] in ("¥", "￥") or re.search(r"满\s*[¥￥]?\d+\s*减\s*\d+", name):
                continue
            if any(k in name for k in chrome_reject):
                continue
            if re.search(r"^满\s*[¥￥]?\d+\s*减\s*\d+", text.strip()):
                continue

            # Extract a real dish price (avoid matching coupon thresholds like "满¥30减5")
            cleaned_text = re.sub(r"满\s*[¥￥]?\d+(?:\.\d+)?\s*减\s*[¥￥]?\d+(?:\.\d+)?", "", text)
            m = re.search(r"[¥￥]\s*(\d+(?:\.\d+)?)", cleaned_text)
            if not m:
                continue
            price = float(m.group(1))
            if price <= 0:
                continue
            seen.add(name)
            img = _normalize_img_url(entry.get("img") or "")
            rest_hash = hashlib.md5(restaurant_id.encode("utf-8")).hexdigest()[:10]
            items.append(
                {
                    "id": f"mt_dom_{rest_hash}_{_stable_hash(name, 12)}",
                    "restaurant_id": restaurant_id,
                    "name": name,
                    "description": "",
                    "price": round(price, 2),
                    "original_price": None,
                    "box_fee": 0.0,
                    "specs": None,
                    "category": "门店在售",
                    "spice_level": "medium" if "辣" in name else "none",
                    "tags": ["门店在售"],
                    "sales_count": 100,
                    "rating": 4.8,
                    "image_url": img or FALLBACK_FOOD_IMAGE,
                }
            )
            if len(items) >= 200:
                break
        return items

    def _reset_live_view_page_sync(self) -> None:
        """Reset CDP User-Agent override & viewport back to mobile so H5 crawls never inherit Desktop UA."""
        if self._context is None:
            self._page = None
            return
        old_page = self._page
        if old_page is not None:
            try:
                if not old_page.is_closed():
                    cdp = self._context.new_cdp_session(old_page)
                    cdp.send(
                        "Emulation.setUserAgentOverride",
                        {"userAgent": MOBILE_UA, "acceptLanguage": "zh-CN,zh;q=0.9"},
                    )
                    cdp.detach()
            except Exception:
                pass
            try:
                if not old_page.is_closed():
                    old_page.set_viewport_size({"width": 430, "height": 844})
            except Exception:
                pass

        with self._state_lock:
            was_pc = self._live_view_mode == "pc"
        if was_pc and old_page is not None:
            try:
                clean_page = self._context.new_page()
                self._page = clean_page
                if not old_page.is_closed():
                    old_page.close()
            except Exception:
                pass

    def _capture_live_frame_sync(self, auto_verify: bool = True) -> dict[str, Any]:
        if self._page is None or self._context is None:
            with self._state_lock:
                self._live_view_active = False
                self._last_live_frame = None
            return {
                "active": False,
                "loggedIn": self.is_logged_in(),
                "justLoggedIn": False,
                "image": None,
                "width": self._live_view_size[0],
                "height": self._live_view_size[1],
                "url": "",
                "mode": self._live_view_mode,
                "message": "实时登录画面尚未启动",
            }
        try:
            if self._page.is_closed():
                pages = self._context.pages
                if pages:
                    self._page = pages[-1]
                else:
                    with self._state_lock:
                        self._live_view_active = False
                        self._last_live_frame = None
                    return {
                        "active": False,
                        "loggedIn": self.is_logged_in(),
                        "justLoggedIn": False,
                        "image": None,
                        "width": self._live_view_size[0],
                        "height": self._live_view_size[1],
                        "url": "",
                        "mode": self._live_view_mode,
                        "message": "页面已关闭",
                    }
        except Exception:
            pass

        # Follow newly opened OAuth/login popups (e.g., WeChat/QQ QR tab) automatically
        try:
            open_pages = [p for p in self._context.pages if not p.is_closed()]
            if open_pages and open_pages[-1] is not self._page:
                latest_u = (open_pages[-1].url or "").strip()
                if latest_u and latest_u != "about:blank":
                    self._page = open_pages[-1]
        except Exception:
            pass

        cur_url = self._page.url or ""
        with self._state_lock:
            live_mode = self._live_view_mode
            needs_ver = self._needs_verification
        is_interactive_non_login = live_mode in {"verify", "handoff"}

        if auto_verify and cur_url and (not _is_login_url(cur_url)) and (not _is_verify_url(cur_url)):
            if live_mode == "verify":
                with self._state_lock:
                    self._needs_verification = False
                    self._verify_url = None
                    if self._logged_in:
                        self._session_state = "verified_live"
                    self._live_view_active = False
                    self._last_live_frame = None
                    addrs = [dict(a) for a in self._synced_addresses]
                return {
                    "active": False,
                    "loggedIn": self.is_logged_in(),
                    "justLoggedIn": False,
                    "needsVerification": False,
                    "image": None,
                    "width": self._live_view_size[0],
                    "height": self._live_view_size[1],
                    "url": cur_url,
                    "mode": live_mode,
                    "addresses": addrs,
                    "message": "美团安全验证已通过，可以继续刷新门店或菜单。",
                }
            if (not is_interactive_non_login) and (not needs_ver) and self._has_real_auth_cookies(self._page):
                verify_res = self._verify_page_session(self._context)
                if verify_res.get("loggedIn"):
                    self._reset_live_view_page_sync()
                    with self._state_lock:
                        self._live_view_active = False
                        self._last_live_frame = None
                        just_logged_in = not self._live_login_notified
                        self._live_login_notified = True
                        addrs = [dict(a) for a in self._synced_addresses]
                    return {
                        "active": False,
                        "loggedIn": True,
                        "justLoggedIn": just_logged_in,
                        "needsVerification": False,
                        "image": None,
                        "width": self._live_view_size[0],
                        "height": self._live_view_size[1],
                        "url": cur_url,
                        "mode": live_mode,
                        "addresses": addrs,
                        "message": "美团账号登录成功！正在为你同步附近真实门店。",
                    }

        vp = self._page.viewport_size or {"width": self._live_view_size[0], "height": self._live_view_size[1]}
        w = int(vp.get("width") or self._live_view_size[0])
        h = int(vp.get("height") or self._live_view_size[1])
        raw = self._page.screenshot(type="jpeg", quality=76, timeout=10000)
        b64 = "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")
        frame = {
            "active": True,
            "loggedIn": self.is_logged_in(),
            "justLoggedIn": False,
            "needsVerification": bool(self._needs_verification or _is_verify_url(cur_url)),
            "image": b64,
            "width": w,
            "height": h,
            "url": cur_url,
            "mode": live_mode,
            "message": "",
        }
        with self._state_lock:
            self._last_live_frame = dict(frame)
        return frame

    def start_live_view(self, mode: str = "h5", url: str = "") -> dict[str, Any]:
        """Start an in-app interactive Meituan viewport (works with zero desktop popup needed!)."""
        clean_mode = (mode or "h5").strip().lower()
        if clean_mode not in {"h5", "pc", "verify", "current", "handoff", "login"}:
            clean_mode = "h5"

        with self._state_lock:
            self._live_login_notified = False
            self._last_live_frame = None

        def _start() -> dict[str, Any]:
            if self._is_native_browser_running():
                self._close_native_browser_tree()
            ctx = self._ensure_context(headless=True)
            if self._page is None or self._page.is_closed():
                self._page = ctx.new_page()

            def _set_page_ua(ua: str) -> None:
                try:
                    cdp = ctx.new_cdp_session(self._page)
                    cdp.send("Emulation.setUserAgentOverride", {"userAgent": ua, "acceptLanguage": "zh-CN,zh;q=0.9"})
                    cdp.detach()
                except Exception:
                    pass

            if clean_mode == "current":
                cur_u = (self._page.url or "").strip()
                if not cur_u or cur_u == "about:blank":
                    _set_page_ua(MOBILE_UA)
                    w, h = 430, 640
                    self._page.set_viewport_size({"width": w, "height": h})
                    self._page.goto(MEITUAN_LOGIN_URL, wait_until="domcontentloaded", timeout=25000)
                    self._page.wait_for_timeout(1500)
                else:
                    vp = self._page.viewport_size or {"width": 430, "height": 640}
                    w, h = int(vp.get("width") or 430), int(vp.get("height") or 640)
            elif clean_mode == "pc":
                _set_page_ua(DESKTOP_UA)
                # Clear stale passport redirect cookies (LREF/SERV) that cause 400 Bad Request on unitivelogin
                for cname in ("LREF", "SERV", "com.sankuai.passport.login.component_strategy"):
                    try:
                        ctx.clear_cookies(name=cname)
                    except Exception:
                        pass
                w, h = 880, 600
                self._page.set_viewport_size({"width": w, "height": h})
                self._page.goto(MEITUAN_PC_LOGIN_URL, wait_until="domcontentloaded", timeout=25000)
                self._page.wait_for_timeout(1800)
            elif clean_mode == "verify":
                _set_page_ua(MOBILE_UA)
                with self._state_lock:
                    fallback_v = self._verify_url or MEITUAN_MINE_URL
                clean_target = validate_meituan_url((url or "").strip() or fallback_v)
                w, h = 430, 680
                self._page.set_viewport_size({"width": w, "height": h})
                self._page.goto(clean_target, wait_until="domcontentloaded", timeout=25000)
                self._page.wait_for_timeout(1800)
            elif clean_mode == "handoff":
                _set_page_ua(MOBILE_UA)
                clean_target = validate_meituan_url((url or "").strip() or MEITUAN_MINE_URL)
                w, h = 430, 720
                self._page.set_viewport_size({"width": w, "height": h})
                self._page.goto(clean_target, wait_until="domcontentloaded", timeout=25000)
                self._page.wait_for_timeout(1800)
            else:
                _set_page_ua(MOBILE_UA)
                w, h = 430, 640
                self._page.set_viewport_size({"width": w, "height": h})
                target_u = validate_meituan_url(url) if (url or "").strip() else MEITUAN_LOGIN_URL
                self._page.goto(target_u, wait_until="domcontentloaded", timeout=25000)
                self._page.wait_for_timeout(1600)

            with self._state_lock:
                self._live_view_active = True
                self._live_view_mode = clean_mode
                self._live_view_size = (w, h)
            return self._capture_live_frame_sync(auto_verify=True)

        try:
            return self._submit(_start, timeout=40.0)
        except ValueError:
            raise
        except Exception as exc:
            msg = friendly_error(exc, context="启动美团实时页面")
            with self._state_lock:
                self._last_error = msg
            raise RuntimeError(msg) from exc

    def get_live_view_frame(self) -> dict[str, Any]:
        with self._state_lock:
            keep_open_for_verify_or_handoff = (
                self._live_view_mode in {"verify", "handoff"} or self._needs_verification
            )
            if self._logged_in and not keep_open_for_verify_or_handoff:
                just_logged_in = not self._live_login_notified
                self._live_login_notified = True
                self._live_view_active = False
                return {
                    "active": False,
                    "loggedIn": True,
                    "justLoggedIn": just_logged_in,
                    "needsVerification": False,
                    "image": None,
                    "width": self._live_view_size[0],
                    "height": self._live_view_size[1],
                    "url": "",
                    "mode": self._live_view_mode,
                    "addresses": [dict(a) for a in self._synced_addresses],
                    "message": "美团账号登录成功！正在为你同步附近真实门店。" if just_logged_in else "美团账号已连接。",
                }
            if self._live_frame_inflight:
                if self._last_live_frame is not None:
                    cached = dict(self._last_live_frame)
                    cached["justLoggedIn"] = False
                    cached["inFlight"] = True
                    return cached
                return {
                    "active": self._live_view_active,
                    "loggedIn": False,
                    "justLoggedIn": False,
                    "inFlight": True,
                    "image": None,
                    "width": self._live_view_size[0],
                    "height": self._live_view_size[1],
                    "url": "",
                    "mode": self._live_view_mode,
                    "message": "",
                }
            self._live_frame_inflight = True

        def _frame() -> dict[str, Any]:
            return self._capture_live_frame_sync(auto_verify=True)

        try:
            return self._submit(_frame, timeout=18.0)
        except Exception as exc:
            msg = friendly_error(exc, context="刷新美团实时画面")
            with self._state_lock:
                self._last_error = msg
                if self._last_live_frame is not None:
                    cached = dict(self._last_live_frame)
                    cached["justLoggedIn"] = False
                    cached["message"] = msg
                    return cached
                return {
                    "active": self._live_view_active,
                    "loggedIn": self._logged_in,
                    "justLoggedIn": False,
                    "image": None,
                    "width": self._live_view_size[0],
                    "height": self._live_view_size[1],
                    "url": "",
                    "mode": self._live_view_mode,
                    "error": msg,
                    "message": msg,
                }
        finally:
            with self._state_lock:
                self._live_frame_inflight = False

    def send_live_view_input(self, action: dict[str, Any]) -> dict[str, Any]:
        """Forward the user's own mouse click/drag/scroll or keyboard input to the visible login screen."""
        kind = str(action.get("type") or "").strip().lower()

        def _act() -> dict[str, Any]:
            if self._page is None or self._page.is_closed():
                return self._capture_live_frame_sync(auto_verify=False)
            vp = self._page.viewport_size or {"width": self._live_view_size[0], "height": self._live_view_size[1]}
            max_w = max(1, int(vp.get("width") or 430))
            max_h = max(1, int(vp.get("height") or 640))

            def _clamp(val: Any, hi: int) -> float:
                try:
                    return max(1.0, min(float(hi - 1), float(val)))
                except Exception:
                    return 1.0

            if kind == "click":
                x = _clamp(action.get("x"), max_w)
                y = _clamp(action.get("y"), max_h)
                self._page.mouse.click(x, y)
                self._page.wait_for_timeout(450)
            elif kind == "drag":
                x1 = _clamp(action.get("x"), max_w)
                y1 = _clamp(action.get("y"), max_h)
                x2 = _clamp(action.get("toX"), max_w)
                y2 = _clamp(action.get("toY"), max_h)
                self._page.mouse.move(x1, y1)
                self._page.mouse.down()
                self._page.mouse.move(x2, y2, steps=18)
                self._page.mouse.up()
                self._page.wait_for_timeout(600)
            elif kind == "text":
                text = str(action.get("text") or "")
                if text:
                    self._page.keyboard.insert_text(text[:120])
                    self._page.wait_for_timeout(200)
            elif kind == "key":
                key = str(action.get("key") or "").strip()
                allowed_keys = {
                    "Backspace", "Enter", "Tab", "Escape", "Delete",
                    "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Space",
                }
                if key in allowed_keys:
                    self._page.keyboard.press(key)
                    self._page.wait_for_timeout(300)
            elif kind == "wheel":
                dx = _parse_float(action.get("deltaX"), 0.0)
                dy = _parse_float(action.get("deltaY"), 240.0)
                self._page.mouse.wheel(dx, dy)
                self._page.wait_for_timeout(250)
            elif kind == "reload":
                self._page.reload(wait_until="domcontentloaded", timeout=20000)
                self._page.wait_for_timeout(1200)

            return self._capture_live_frame_sync(auto_verify=True)

        try:
            return self._submit(_act, timeout=25.0)
        except Exception as exc:
            msg = friendly_error(exc, context="发送页面操作")
            with self._state_lock:
                self._last_error = msg
            raise RuntimeError(msg) from exc

    def stop_live_view(self) -> dict[str, Any]:
        with self._state_lock:
            self._live_view_active = False
            self._last_live_frame = None
        return {"active": False, "loggedIn": self.is_logged_in()}


_bridge_registry_lock = threading.Lock()
_bridge_registry: dict[str, MeituanPlaywrightBridge] = {}


def get_meituan_bridge(user_id: str | None = None) -> MeituanPlaywrightBridge:
    """
    Per-user isolated Meituan bridge registry: ensures Account A and Account B never share
    cookies, real home addresses, or synced Meituan orders.
    """
    safe_key = re.sub(r"[^a-zA-Z0-9_-]", "_", (user_id or "default").strip())[:48] or "default"
    with _bridge_registry_lock:
        bridge = _bridge_registry.get(safe_key)
        if bridge is None:
            bridge = MeituanPlaywrightBridge(profile_dir=PROFILE_DIR / safe_key)
            _bridge_registry[safe_key] = bridge
        return bridge


def close_all_bridges() -> None:
    """Cleanly shut down all active Playwright bridge contexts on server exit."""
    with _bridge_registry_lock:
        bridges = list(_bridge_registry.values())
    for bridge in bridges:
        try:
            bridge.shutdown()
        except Exception:
            pass


atexit.register(close_all_bridges)


class _LazyDefaultBridgeProxy:
    """Lazy proxy preserving module-level `meituan_bridge` without spawning a default thread at import time."""

    def __getattr__(self, name: str) -> Any:
        return getattr(get_meituan_bridge("default"), name)


meituan_bridge: Any = _LazyDefaultBridgeProxy()
