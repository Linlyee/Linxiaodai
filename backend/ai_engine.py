"""Hybrid AI engine for Linxiaodai 2.0 ("护短又会算账的本地吃货损友").

Supports:
1. User-configured OpenAI-compatible Chat Completions endpoints (DeepSeek, Qwen/DashScope,
   Zhipu GLM, OpenAI, Gemini OpenAI-compat, local Ollama, or custom URL).
2. Zero-config local buddy engine fallback with time-of-day awareness, real coupon-math
   commentary, and authentic local foodie personality — never crashes or blocks ordering.
"""

from __future__ import annotations

import ipaddress
import json
import logging
import re
import socket
import time
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlparse

import httpx

logger = logging.getLogger("linxiaodai.ai_engine")

CHINA_TZ = timezone(timedelta(hours=8))

AI_PROVIDER_PRESETS: list[dict[str, Any]] = [
    {
        "id": "deepseek",
        "label": "DeepSeek",
        "baseUrl": "https://api.deepseek.com/v1",
        "defaultModel": "deepseek-chat",
        "requiresKey": True,
        "hint": "性价比极高、中文吃货口语自然",
    },
    {
        "id": "qwen",
        "label": "通义千问 (DashScope)",
        "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "defaultModel": "qwen-plus",
        "requiresKey": True,
        "hint": "阿里云百炼 OpenAI 兼容接口",
    },
    {
        "id": "zhipu",
        "label": "智谱 GLM",
        "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
        "defaultModel": "glm-4-flash",
        "requiresKey": True,
        "hint": "响应快，glm-4-flash 免费/低价好用",
    },
    {
        "id": "gemini",
        "label": "Google Gemini",
        "baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai",
        "defaultModel": "gemini-2.5-flash",
        "requiresKey": True,
        "hint": "Gemini OpenAI 兼容端点",
    },
    {
        "id": "openai",
        "label": "OpenAI",
        "baseUrl": "https://api.openai.com/v1",
        "defaultModel": "gpt-4o-mini",
        "requiresKey": True,
        "hint": "OpenAI 官方或兼容中转",
    },
    {
        "id": "ollama",
        "label": "本机 Ollama（免 Key）",
        "baseUrl": "http://127.0.0.1:11434/v1",
        "defaultModel": "qwen2.5:7b",
        "requiresKey": False,
        "hint": "调用本机 Ollama，无需填 API Key",
    },
]

_PRESET_MAP = {p["id"]: p for p in AI_PROVIDER_PRESETS}

_LLM_HTTP_TIMEOUT = httpx.Timeout(connect=4.0, read=12.0, write=5.0, pool=4.0)
_CGNAT_NETWORK = ipaddress.ip_network("100.64.0.0/10")


def _is_blocked_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """Block loopback, private, link-local, CGNAT, reserved, multicast, and unspecified IPs."""
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return _is_blocked_ip(ip_obj.ipv4_mapped)
    if (
        ip_obj.is_loopback
        or ip_obj.is_private
        or ip_obj.is_link_local
        or ip_obj.is_reserved
        or ip_obj.is_multicast
        or ip_obj.is_unspecified
    ):
        return True
    if isinstance(ip_obj, ipaddress.IPv4Address) and ip_obj in _CGNAT_NETWORK:
        return True
    return False


def _looks_like_obfuscated_ip(hostname: str) -> bool:
    """Reject numeric/hex/octal IPv4 obfuscation tricks like 2130706433, 0x7f000001, 0177.0.0.1."""
    if not hostname:
        return True
    if re.fullmatch(r"\d+", hostname) or re.fullmatch(r"0x[0-9a-f]+", hostname, flags=re.IGNORECASE):
        return True
    parts = hostname.split(".")
    if len(parts) in {2, 3, 4} and all(
        re.fullmatch(r"(?:0x[0-9a-f]+|\d+)", p, flags=re.IGNORECASE) for p in parts
    ):
        # Plain canonical IPv4 would already be parsed by ipaddress.ip_address; remaining dotted numbers are obfuscated
        return True
    return False


def validate_llm_base_url(provider: str | None, base_url: str | None) -> tuple[bool, str]:
    """Validate LLM endpoint URL against SSRF rules.

    - `ollama`: only allows `http://127.0.0.1[:port]` or `http://localhost[:port]`
    - All other providers: requires `https://` and blocks localhost/loopback/private/link-local/reserved IPs
      (both IP literals and resolved DNS addresses).
    """
    prov = str(provider or "").strip().lower()
    raw = str(base_url or "").strip()
    if not raw:
        return False, "请填写合法的接口地址（Base URL）"
    if any(ch.isspace() for ch in raw):
        return False, "接口地址不能包含空白字符"

    try:
        parsed = urlparse(raw)
        # Validate port range explicitly (raises ValueError on malformed port)
        _ = parsed.port
    except ValueError:
        return False, "接口地址格式或端口号无效"

    if parsed.username is not None or parsed.password is not None:
        return False, "接口地址不允许包含用户名或密码凭证"

    scheme = (parsed.scheme or "").lower()
    hostname = (parsed.hostname or "").strip().lower().rstrip(".")
    if not hostname:
        return False, "接口地址缺少有效主机名"

    if prov == "ollama":
        if scheme != "http":
            return False, "本机 Ollama 仅允许使用 http://127.0.0.1 或 http://localhost"
        if hostname not in {"127.0.0.1", "localhost"}:
            return False, "本机 Ollama 仅允许连接 127.0.0.1 或 localhost"
        return True, ""

    if scheme != "https":
        return False, "外部模型接口必须使用 https:// 安全协议"

    if (
        hostname in {"localhost", "localhost.localdomain", "ip6-localhost", "ip6-loopback"}
        or hostname.endswith(".localhost")
        or hostname.endswith(".local")
        or hostname.endswith(".internal")
    ):
        return False, "外部模型接口禁止指向本机或内网域名"

    try:
        ip_literal = ipaddress.ip_address(hostname)
    except ValueError:
        ip_literal = None

    if ip_literal is not None:
        if _is_blocked_ip(ip_literal):
            return False, "外部模型接口禁止指向回环、私网或保留 IP 地址"
        return True, ""

    if _looks_like_obfuscated_ip(hostname):
        return False, "接口地址主机名格式非法"

    try:
        addr_infos = socket.getaddrinfo(hostname, parsed.port or 443, type=socket.SOCK_STREAM)
    except socket.gaierror:
        # Offline or transient DNS environments: domain literal already passed static checks
        return True, ""
    except OSError:
        return False, "无法解析模型接口主机地址"

    for info in addr_infos:
        sockaddr = info[4]
        if not sockaddr:
            continue
        ip_str = str(sockaddr[0]).split("%", 1)[0]
        try:
            resolved_ip = ipaddress.ip_address(ip_str)
        except ValueError:
            continue
        if _is_blocked_ip(resolved_ip):
            return False, "外部模型接口域名解析到了回环、私网或保留地址，已拦截"

    return True, ""


def mask_api_key(key: str | None) -> str:
    raw = (key or "").strip()
    if not raw:
        return ""
    if len(raw) <= 8:
        return "•" * len(raw)
    return f"{raw[:4]}••••{raw[-4:]}"


def normalize_ai_config(raw: dict[str, Any] | None) -> dict[str, Any]:
    cfg = raw if isinstance(raw, dict) else {}
    provider = str(cfg.get("provider") or "deepseek").strip().lower()
    if provider not in _PRESET_MAP and provider != "custom":
        provider = "deepseek"
    preset = _PRESET_MAP.get(provider) or _PRESET_MAP["deepseek"]
    base_url = str(cfg.get("baseUrl") or preset["baseUrl"]).strip().rstrip("/")
    model = str(cfg.get("model") or preset["defaultModel"]).strip() or preset["defaultModel"]
    api_key = str(cfg.get("apiKey") or "").strip()
    enabled = bool(cfg.get("enabled", False))
    return {
        "enabled": enabled,
        "provider": provider,
        "baseUrl": base_url,
        "model": model,
        "apiKey": api_key,
    }


def is_llm_ready(cfg: dict[str, Any]) -> bool:
    if not cfg.get("enabled"):
        return False
    if not cfg.get("baseUrl") or not cfg.get("model"):
        return False
    if cfg.get("provider") == "ollama":
        return True
    return bool(cfg.get("apiKey"))


def public_ai_config(raw: dict[str, Any] | None) -> dict[str, Any]:
    cfg = normalize_ai_config(raw)
    llm_active = is_llm_ready(cfg)
    return {
        "enabled": cfg["enabled"],
        "provider": cfg["provider"],
        "baseUrl": cfg["baseUrl"],
        "model": cfg["model"],
        "hasApiKey": bool(cfg["apiKey"]),
        "apiKeyMasked": mask_api_key(cfg["apiKey"]),
        "activeEngine": "llm" if llm_active else "local_buddy",
        "presets": AI_PROVIDER_PRESETS,
    }


def get_cn_meal_moment(now: datetime | None = None) -> dict[str, str]:
    dt = (now or datetime.now(timezone.utc)).astimezone(CHINA_TZ)
    hour = dt.hour
    if 5 <= hour < 10:
        return {
            "key": "breakfast",
            "meal": "早餐",
            "tag": "早安清醒局",
            "greeting": "早啊！别空腹硬撑，热乎碳水配杯咖啡才是人类开机键。",
            "sub": "小呆顺手把你附近能用券的早餐热店先拎出来了，挑一眼就能炫。",
        }
    if 10 <= hour < 14:
        return {
            "key": "lunch",
            "meal": "午餐",
            "tag": "午饭回血局",
            "greeting": "到饭点了还刷菜单？放着我来，帮你把附近真店和手头神券一次性算透。",
            "sub": "拒绝花 35 吃顿将就的——有神券就必须踩满门槛狠狠省。",
        }
    if 14 <= hour < 17:
        return {
            "key": "afternoon",
            "meal": "下午茶",
            "tag": "下午续命局",
            "greeting": "下午三点灵魂出窍了吧？来杯冰饮或脆香小食续个命，顺便把小额券花掉。",
            "sub": "手头券别放过期了，小呆先给你翻出附近几家出餐最快的宝藏店。",
        }
    if 17 <= hour < 21:
        return {
            "key": "dinner",
            "meal": "晚餐",
            "tag": "下班犒劳局",
            "greeting": "忙了一天晚饭别糊弄自己，我帮你盯紧了附近高分真店和满减神券。",
            "sub": "想吃重口还是清淡直接喊我，凑满神券这一顿比你自己单点香太多。",
        }
    return {
        "key": "late_night",
        "meal": "夜宵",
        "tag": "深夜放毒局",
        "greeting": "大半夜还没睡、又开始馋热乎的了吧？行吧，这顿夜宵我替你把神券压榨干净。",
        "sub": "吃都吃了，就得吃得又香又划算——附近还在营业的真店我都给你翻好了。",
    }


def _fmt_money(v: float) -> str:
    r = round(float(v or 0), 2)
    if abs(r - int(r)) < 0.005:
        return str(int(r))
    return f"{r:.2f}".rstrip("0").rstrip(".")


def build_local_buddy_chat_reply(
    *,
    user_message: str,
    requirements: dict[str, Any],
    recommendations: list[dict[str, Any]],
    available_coupons: list[dict[str, Any]] | None = None,
) -> str:
    """Rich, human, protective & frugal local foodie buddy reply when no LLM key is configured."""
    moment = get_cn_meal_moment()
    coupons = available_coupons or []
    max_coupon = max((float(c.get("amount") or 0) for c in coupons), default=0.0)

    if not recommendations:
        hints = []
        if requirements.get("budget"):
            b = requirements["budget"]
            bmax = b.get("max") if isinstance(b, dict) else b
            if bmax:
                hints.append(f"预算稍微放宽几块（现在卡在 ¥{_fmt_money(float(bmax))}）")
        if requirements.get("cuisines"):
            hints.append("放开菜系限制")
        if requirements.get("spiceLevel"):
            hints.append("调一下辣度")
        tip = "或者".join(hints[:2]) if hints else "换个关键词试试"
        return f"哎呀，这波条件卡得有点太死，附近在售门店里暂时没抠出完全命中的——要不点下面快捷按钮{tip}，我立马重新给你翻一轮！"

    top = recommendations[0]
    rest_name = str(top.get("restaurant", {}).get("name") or "这家店")
    items = top.get("menuItems") or []
    dish_names = " + ".join(str(it.get("name") or "") for it in items[:2] if it.get("name"))
    pricing = top.get("pricing") or {}
    coupon_disc = float(pricing.get("couponDiscount") or 0.0)
    promo_disc = float(pricing.get("promoDiscount") or 0.0)
    total_saved = round(max(float(pricing.get("savings") or 0.0), coupon_disc + promo_disc), 2)
    after_coupon = float(pricing.get("estimatedAfterCoupon") or pricing.get("estimatedPayable") or top.get("totalPrice") or 0.0)
    is_combo = bool(pricing.get("isCouponCombo"))
    coupon_title = str(pricing.get("appliedCouponTitle") or "手头神券")

    msg_clean = str(user_message or "").strip().lower()
    req_spice = str(requirements.get("spiceLevel") or "").lower()
    req_dietary = requirements.get("dietary") or []
    req_dietary_text = " ".join(str(x).lower() for x in (req_dietary if isinstance(req_dietary, list) else [req_dietary]))

    openers = {
        "late_night": "大半夜还馋这口？行吧，吃就吃顿值的！",
        "breakfast": "早饭必须吃热乎的，别省这点力气！",
        "lunch": "午饭时间紧，我直接帮你挑了最稳、最划算的几家：",
        "afternoon": "下午茶续命安排上了，顺手把能薅的券也给你算进去了：",
        "dinner": "忙了一天晚饭别将就，我把附近高分真店和神券都给你算了一遍：",
    }

    if any(k in msg_clean for k in ("换一家", "换个", "换口味", "不想吃", "吃腻", "腻了", "别推荐", "重新推", "换一批")):
        opener = "收到，马上给你换个新口味！挑了几家口碑稳、不重样的附近好店："
    elif any(k in msg_clean for k in ("省钱", "便宜", "实惠", "性价比", "划算", "薅羊毛", "凑满减", "凑单", "用券", "神券", "穷鬼", "省一点", "省点")):
        opener = "懂你！这顿咱主打精打细算、把满减和神券薅到极致："
    elif any(k in msg_clean for k in ("减脂", "清淡", "轻食", "低卡", "健康", "少油", "沙拉", "养胃", "减肥", "控糖", "不油腻")) or any(
        k in req_dietary_text for k in ("light", "healthy", "low_cal", "清淡", "减脂")
    ):
        opener = "明白，这顿走清爽无负担路线！吃得舒坦还不怕有负罪感："
    elif any(k in msg_clean for k in ("加班", "赶时间", "快一点", "快点", "饿死", "好饿", "急", "马上", "来不及", "速达", "最快")):
        opener = "饿肚子可不能等！我优先盯紧出餐和配送速度，给你拎出最快能炫上的："
    elif any(k in msg_clean for k in ("夜宵", "宵夜", "深夜", "半夜", "睡不着", "烧烤", "小龙虾", "撸串")):
        opener = "深夜放毒局开张！吃都吃了，必须挑热乎过瘾又能把券压榨干净的："
    elif any(k in msg_clean for k in ("吃辣", "重口", "爆辣", "麻辣", "特辣", "香辣", "过瘾", "下饭", "重辣")) or req_spice in {"medium", "hot"}:
        opener = "想吃口过瘾下饭的重辣？安排！把附近热辣口碑王都给你翻出来了："
    else:
        opener = openers.get(moment["key"], "帮你把附近能点的高分店全过了一遍：")

    if is_combo and coupon_disc > 0:
        body = (
            f"首推「{rest_name}」——我直接从他家菜单里给你配齐了「{dish_names}」，"
            f"刚好踩中「{coupon_title}」门槛立减 ¥{_fmt_money(coupon_disc)}"
            f"{f'再叠门店满减 ¥{_fmt_money(promo_disc)}' if promo_disc > 0 else ''}，"
            f"券后预计到手才 ¥{_fmt_money(after_coupon)}！点卡片里的「一键整套加购」直接就能走。"
        )
    elif coupon_disc > 0:
        body = (
            f"第一眼锁定「{rest_name}」的「{dish_names}」——叠上你手头的「{coupon_title}」立减 ¥{_fmt_money(coupon_disc)}，"
            f"券后约 ¥{_fmt_money(after_coupon)}，约 {top.get('estimatedDeliveryTime', 25)} 分钟就能到。"
        )
    elif total_saved >= 5:
        body = (
            f"先看「{rest_name}」的「{dish_names}」，折扣算下来直接省了 ¥{_fmt_money(total_saved)}，"
            f"预计到手 ¥{_fmt_money(after_coupon)}，口碑和出餐速度都在线。"
        )
    else:
        tail = (
            f"（你账户里还有最高 ¥{_fmt_money(max_coupon)} 的神券，进店多加个小食就能直接触发满减省钱！）"
            if max_coupon >= 5
            else "另外两家备选也挺能打，你可以滑一眼直接加购。"
        )
        body = (
            f"首推「{rest_name}」的「{dish_names}」，预计到手 ¥{_fmt_money(after_coupon)}、"
            f"约 {top.get('estimatedDeliveryTime', 25)} 分钟送达。{tail}"
        )

    return f"{opener}{body}"


def build_blind_box_fortune(
    recommendation: dict[str, Any],
    available_coupons: list[dict[str, Any]] | None = None,
) -> dict[str, str]:
    """Generate collectible rarity tier + protective foodie buddy fortune copy for BlindBox stage."""
    moment = get_cn_meal_moment()
    pricing = recommendation.get("pricing") or {}
    rest = recommendation.get("restaurant") or {}
    coupon_disc = float(pricing.get("couponDiscount") or 0.0)
    promo_disc = float(pricing.get("promoDiscount") or 0.0)
    total_disc = round(coupon_disc + promo_disc, 2)
    rating = float(rest.get("rating") or 4.6)
    is_combo = bool(pricing.get("isCouponCombo"))
    after_coupon = float(
        pricing.get("estimatedAfterCoupon")
        or pricing.get("estimatedPayable")
        or recommendation.get("totalPrice")
        or 0.0
    )

    if coupon_disc >= 10 or (is_combo and total_disc >= 10):
        return {
            "rarity": "SSR",
            "rarityLabel": "SSR · 神券暴击",
            "omen": "今日食运 · 逢券必省",
            "luckyTag": f"狠省 ¥{_fmt_money(total_disc)}",
            "quip": (
                f"老实交代，是不是又纠结了二十分钟？这盒直接替你把 ¥{_fmt_money(coupon_disc)} 神券压榨干净，"
                f"整套到手约 ¥{_fmt_money(after_coupon)}，这波血赚，直接炫！"
            ),
        }
    if rating >= 4.8 or total_disc >= 3:
        return {
            "rarity": "SR",
            "rarityLabel": "SR · 高分宝藏",
            "omen": "今日食运 · 口福爆棚",
            "luckyTag": f"评分 {rating:.1f}" + (f" · 省¥{_fmt_money(total_disc)}" if total_disc > 0 else ""),
            "quip": (
                f"{moment['meal']}别将就！这家 {rating:.1f} 分硬菜口碑稳得很，"
                f"算完约 ¥{_fmt_money(after_coupon)}，不满意随时点下面「再摇一盒」我接着给你翻！"
            ),
        }
    return {
        "rarity": "R",
        "rarityLabel": "R · 稳妥天菜",
        "omen": "今日食运 · 顺心顺胃",
        "luckyTag": f"约 {recommendation.get('estimatedDeliveryTime', 25)} 分钟达",
        "quip": (
            f"今天走一个稳妥不踩雷路线，约 {recommendation.get('estimatedDeliveryTime', 25)} 分钟就能吃上热乎的。"
            "想换口味？再摇一盒也没关系！"
        ),
    }


def _strip_reasoning_tags(text: str) -> str:
    cleaned = str(text or "")
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", cleaned, flags=re.IGNORECASE)
    # Also strip unclosed trailing <think>... blocks when a reasoning model hits max_tokens
    cleaned = re.sub(r"<think>[\s\S]*$", "", cleaned, flags=re.IGNORECASE)
    return cleaned.strip()


def _extract_json_block(text: str) -> dict[str, Any] | None:
    cleaned = _strip_reasoning_tags(text)
    if not cleaned:
        return None
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        obj = json.loads(cleaned)
        return obj if isinstance(obj, dict) else None
    except Exception:
        pass
    m = re.search(r"\{[\s\S]*\}", cleaned)
    if m:
        try:
            obj = json.loads(m.group(0))
            return obj if isinstance(obj, dict) else None
        except Exception:
            pass
    # Rescue partial JSON when reply field itself finished before truncation
    m_reply = re.search(r'"reply"\s*:\s*"((?:\\.|[^"\\])*)"', cleaned)
    if m_reply:
        try:
            rescued_reply = json.loads(f'"{m_reply.group(1)}"')
            if isinstance(rescued_reply, str) and rescued_reply.strip():
                return {"reply": rescued_reply.strip(), "cardNotes": []}
        except Exception:
            pass
    return None


def _format_requirements_for_prompt(requirements: dict[str, Any] | None) -> str:
    req = requirements if isinstance(requirements, dict) else {}
    parts: list[str] = []
    cuisines = req.get("cuisines")
    if isinstance(cuisines, list) and cuisines:
        parts.append(f"菜系={','.join(str(c) for c in cuisines[:4])}")
    budget = req.get("budget")
    if isinstance(budget, dict):
        bmax = budget.get("max")
        if bmax:
            parts.append(f"预算上限=¥{_fmt_money(float(bmax))}")
    elif isinstance(budget, (int, float)) and budget > 0:
        parts.append(f"预算上限=¥{_fmt_money(float(budget))}")
    spice = req.get("spiceLevel")
    if spice:
        spice_map = {"none": "不辣/清淡", "mild": "微辣", "medium": "中辣", "hot": "重辣/爆辣"}
        parts.append(f"辣度={spice_map.get(str(spice), str(spice))}")
    if req.get("dietary"):
        d = req["dietary"]
        parts.append(f"饮食偏好={','.join(d) if isinstance(d, list) else d}")
    if req.get("mealTime"):
        parts.append(f"餐段={req['mealTime']}")
    if req.get("peopleCount"):
        parts.append(f"人数={req['peopleCount']}人")
    return "；".join(parts) if parts else "无特殊限制"


def _format_taste_profile_for_prompt(taste_profile: dict[str, Any] | None) -> str:
    tp = taste_profile if isinstance(taste_profile, dict) else {}
    parts: list[str] = []
    favs = tp.get("favoriteCuisines") or tp.get("cuisines")
    if isinstance(favs, list) and favs:
        parts.append(f"偏好菜系={','.join(str(c) for c in favs[:5])}")
    spice = tp.get("spiceLevel") or tp.get("spicePreference")
    if spice:
        spice_map = {"none": "不辣", "mild": "微辣", "medium": "中辣", "hot": "重辣"}
        parts.append(f"常吃辣度={spice_map.get(str(spice), str(spice))}")
    budget_max = tp.get("budgetMax")
    if budget_max is not None:
        try:
            bv = float(budget_max)
            if bv > 0:
                parts.append(f"常点预算上限=¥{_fmt_money(bv)}")
        except (TypeError, ValueError):
            pass
    allergies = tp.get("allergies")
    if isinstance(allergies, list) and allergies:
        parts.append(f"过敏忌口={','.join(str(a) for a in allergies[:6])}")
    disliked = tp.get("dislikedIngredients") or tp.get("disliked")
    if isinstance(disliked, list) and disliked:
        parts.append(f"不吃食材={','.join(str(x) for x in disliked[:6])}")
    return "；".join(parts) if parts else "暂无额外长期忌口"


def generate_chat_reply_hybrid(
    *,
    ai_config: dict[str, Any] | None,
    user_message: str,
    requirements: dict[str, Any],
    recommendations: list[dict[str, Any]],
    available_coupons: list[dict[str, Any]] | None = None,
    recent_history: list[dict[str, str]] | None = None,
    taste_profile: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Run user-configured OpenAI-compatible LLM if enabled & ready; fall back seamlessly to local buddy."""
    cfg = normalize_ai_config(ai_config)
    fallback_reply = build_local_buddy_chat_reply(
        user_message=user_message,
        requirements=requirements,
        recommendations=recommendations,
        available_coupons=available_coupons,
    )

    if not is_llm_ready(cfg):
        return {
            "reply": fallback_reply,
            "cardReasons": {},
            "engine": "local_buddy",
            "model": "林小呆本地吃货引擎",
            "fallbackReason": None,
        }

    url_ok, url_err = validate_llm_base_url(cfg["provider"], cfg["baseUrl"])
    if not url_ok:
        logger.warning("Blocked unsafe LLM baseUrl for provider=%s: %s", cfg["provider"], url_err)
        return {
            "reply": fallback_reply,
            "cardReasons": {},
            "engine": "local_buddy",
            "model": "林小呆本地吃货引擎",
            "fallbackReason": f"模型接口地址安全校验未通过（{url_err}），已自动切回本地引擎",
        }

    moment = get_cn_meal_moment()
    cand_lines = []
    for idx, rec in enumerate(recommendations[:3], 1):
        rest = rec.get("restaurant") or {}
        items = rec.get("menuItems") or []
        pricing = rec.get("pricing") or {}
        names = " + ".join(str(i.get("name") or "") for i in items[:3])
        combo_note = ""
        if pricing.get("isCouponCombo"):
            summary = str(pricing.get("comboSummary") or "").strip()
            combo_note = f" [自动凑满神券绝配套餐{f'：{summary}' if summary else ''}]"
        elif pricing.get("comboSummary"):
            combo_note = f" [{pricing.get('comboSummary')}]"
        cand_lines.append(
            f"{idx}. 门店：{rest.get('name')}（评分{rest.get('rating')}，约{rec.get('estimatedDeliveryTime')}分钟，配送¥{rec.get('deliveryFee')}）\n"
            f"   搭配：{names}\n"
            f"   原价/小计：¥{pricing.get('itemPrice', rec.get('totalPrice'))}，满减：¥{pricing.get('promoDiscount', 0)}，"
            f"神券抵扣：¥{pricing.get('couponDiscount', 0)}（{pricing.get('appliedCouponTitle') or '无'}），"
            f"券后预计到手：¥{pricing.get('estimatedAfterCoupon', pricing.get('estimatedPayable', rec.get('totalPrice')))}"
            + combo_note
        )

    coupon_summary = "、".join(
        f"{c.get('title')}（{c.get('priceLimit') or '可用'}减¥{c.get('amount')}）"
        for c in (available_coupons or [])[:4]
    ) or "暂无已同步神券"
    req_summary = _format_requirements_for_prompt(requirements)
    taste_summary = _format_taste_profile_for_prompt(taste_profile)

    system_prompt = (
        "你是「林小呆」，用户的本地吃货损友兼外卖省钱军师。"
        "性格：护短、懂吃、爱帮朋友精打细算、说话有烟火气带一点点俏皮吐槽，像微信里特别靠谱的好朋友，绝不说机械客服套话。"
        "硬性规则："
        "1. 只能基于下方提供的真实候选门店、菜品和价格点评，严禁编造不存在的店名、菜品或优惠金额；"
        "2. 严格尊重用户的过敏忌口与预算/辣度条件，若存在神券绝配套餐优先点出省了多少钱；"
        "3. 回复控制在 55~110 个汉字以内，自然口语，直接指出最划算/最馋的那一家为什么值得吃；"
        "4. 直接输出合法 JSON，不要输出思考过程或 markdown 代码块：{\"reply\": \"主回复\", \"cardNotes\": [\"给第1家的18~32字损友锐评\", \"第2家\", \"第3家\"]}。"
    )

    user_prompt = (
        f"当前时段：{moment['tag']}（{moment['meal']}）\n"
        f"本轮点餐条件：{req_summary}\n"
        f"用户长期口味画像与忌口：{taste_summary}\n"
        f"用户手头美团神券：{coupon_summary}\n"
        f"用户刚刚说：{user_message}\n"
        f"系统已筛出的真实候选方案：\n"
        + ("\n".join(cand_lines) if cand_lines else "（本次暂无完全匹配门店，请自然安抚并建议放宽一点预算或换口味）")
        + "\n请返回 JSON。"
    )

    messages: list[dict[str, str]] = [{"role": "system", "content": system_prompt}]
    for h in (recent_history or [])[-4:]:
        role = h.get("role")
        content = str(h.get("content") or "").strip()
        if role in ("user", "assistant") and content:
            messages.append({"role": role, "content": content[:260]})
    messages.append({"role": "user", "content": user_prompt})

    endpoint = f"{cfg['baseUrl']}/chat/completions"
    headers = {"Content-Type": "application/json"}
    if cfg["apiKey"]:
        headers["Authorization"] = f"Bearer {cfg['apiKey']}"

    fallback_reason = "模型返回内容为空，已自动切回本地引擎"
    try:
        with httpx.Client(timeout=_LLM_HTTP_TIMEOUT) as client:
            resp = client.post(
                endpoint,
                headers=headers,
                json={
                    "model": cfg["model"],
                    "messages": messages,
                    "temperature": 0.78,
                    "max_tokens": 600,
                },
            )
            if resp.status_code != 200:
                logger.warning("LLM HTTP %s from %s: %s", resp.status_code, endpoint, resp.text[:200])
                return {
                    "reply": fallback_reply,
                    "cardReasons": {},
                    "engine": "local_buddy",
                    "model": "林小呆本地吃货引擎",
                    "fallbackReason": f"模型接口返回 HTTP {resp.status_code}，已自动切回本地引擎",
                }
            data = resp.json()
            raw_content = (
                ((data.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
            ).strip()
            parsed = _extract_json_block(raw_content)
            if parsed and isinstance(parsed.get("reply"), str) and parsed["reply"].strip():
                notes_list = parsed.get("cardNotes")
                card_reasons: dict[int, str] = {}
                if isinstance(notes_list, list):
                    for idx, note in enumerate(notes_list[:3]):
                        if isinstance(note, str) and note.strip():
                            card_reasons[idx] = note.strip()[:90]
                return {
                    "reply": parsed["reply"].strip()[:320],
                    "cardReasons": card_reasons,
                    "engine": "llm",
                    "model": cfg["model"],
                    "fallbackReason": None,
                }
            plain_content = _strip_reasoning_tags(raw_content)
            # Never expose truncated/broken JSON syntax directly to the user
            looks_like_broken_json = (
                plain_content.startswith("{")
                or plain_content.startswith("```")
                or '"cardNotes"' in plain_content
                or '"reply"' in plain_content
            )
            if plain_content and not looks_like_broken_json:
                return {
                    "reply": plain_content[:320],
                    "cardReasons": {},
                    "engine": "llm",
                    "model": cfg["model"],
                    "fallbackReason": None,
                }
            fallback_reason = "模型返回 JSON 被截断或格式不完整，已自动切回本地引擎"
    except httpx.TimeoutException:
        logger.warning("LLM call timed out, falling back to local buddy engine")
        fallback_reason = "模型响应超时（>12秒），已自动切回本地引擎"
    except Exception as exc:
        logger.warning("LLM call failed (%s), falling back to local buddy engine", exc)
        fallback_reason = f"模型调用失败（{type(exc).__name__}），已自动切回本地引擎"

    return {
        "reply": fallback_reply,
        "cardReasons": {},
        "engine": "local_buddy",
        "model": "林小呆本地吃货引擎",
        "fallbackReason": fallback_reason,
    }


def test_ai_connection(ai_config: dict[str, Any]) -> dict[str, Any]:
    """Probe an OpenAI-compatible Chat Completions endpoint with a tiny ping prompt."""
    cfg = normalize_ai_config(ai_config)
    if not cfg["baseUrl"] or not cfg["model"]:
        return {"ok": False, "latencyMs": 0, "replyPreview": "", "error": "请先填写接口地址（Base URL）和模型名"}
    if cfg["provider"] != "ollama" and not cfg["apiKey"]:
        return {"ok": False, "latencyMs": 0, "replyPreview": "", "error": "请先填写 API Key"}
    url_ok, url_err = validate_llm_base_url(cfg["provider"], cfg["baseUrl"])
    if not url_ok:
        return {"ok": False, "latencyMs": 0, "replyPreview": "", "error": url_err}

    endpoint = f"{cfg['baseUrl']}/chat/completions"
    headers = {"Content-Type": "application/json"}
    if cfg["apiKey"]:
        headers["Authorization"] = f"Bearer {cfg['apiKey']}"

    started = time.perf_counter()
    try:
        with httpx.Client(timeout=_LLM_HTTP_TIMEOUT) as client:
            resp = client.post(
                endpoint,
                headers=headers,
                json={
                    "model": cfg["model"],
                    "messages": [
                        {"role": "system", "content": "你是林小呆，一个护短会算账的本地吃货损友。用一句话打个招呼。"},
                        {"role": "user", "content": "小呆在吗？"},
                    ],
                    "max_tokens": 60,
                    "temperature": 0.7,
                },
            )
            elapsed = int((time.perf_counter() - started) * 1000)
            if resp.status_code != 200:
                err_txt = resp.text[:180]
                try:
                    err_obj = resp.json()
                    if isinstance(err_obj, dict):
                        err_detail = err_obj.get("error")
                        if isinstance(err_detail, dict) and err_detail.get("message"):
                            err_txt = str(err_detail["message"])[:180]
                        elif isinstance(err_detail, str):
                            err_txt = err_detail[:180]
                except Exception:
                    pass
                return {
                    "ok": False,
                    "latencyMs": elapsed,
                    "replyPreview": "",
                    "error": f"接口返回 HTTP {resp.status_code}：{err_txt}",
                }
            data = resp.json()
            reply = (
                ((data.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
            ).strip()
            return {
                "ok": True,
                "latencyMs": elapsed,
                "replyPreview": reply[:140] or "连接成功，林小呆随时在线！",
                "error": "",
            }
    except httpx.TimeoutException:
        elapsed = int((time.perf_counter() - started) * 1000)
        return {"ok": False, "latencyMs": elapsed, "replyPreview": "", "error": "连接超时（>12秒），请检查接口地址或网络代理"}
    except Exception as exc:
        elapsed = int((time.perf_counter() - started) * 1000)
        return {"ok": False, "latencyMs": elapsed, "replyPreview": "", "error": f"连接失败：{str(exc)[:140]}"}
