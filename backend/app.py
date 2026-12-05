from __future__ import annotations

import copy
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import RLock, Thread
from typing import Any, Literal
from urllib.parse import urlparse

import asyncio
from backend.ai_engine import (
    build_blind_box_fortune,
    generate_chat_reply_hybrid,
    get_cn_meal_moment,
    is_llm_ready,
    normalize_ai_config,
    public_ai_config,
    test_ai_connection,
    validate_llm_base_url,
)
from backend.location_service import (
    detect_location_by_ip,
    extract_explicit_city,
    is_generic_gps_label,
    reverse_geocode,
    search_places,
)
from backend.meituan_live_crawler import meituan_live_crawler
from backend.meituan_bridge import _infer_food_category, compute_best_coupon, get_meituan_bridge, parse_discount_tiers

from fastapi import Cookie, Depends, FastAPI, Header, HTTPException, Query, Request, Response, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, ValidationError, field_validator
from sqlalchemy import DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint, create_engine, event, func, select, text
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker

try:
    from backend.meituan_bridge import close_all_bridges
except ImportError:  # pragma: no cover
    def close_all_bridges() -> None:
        return None


logger = logging.getLogger("linxiaodai.backend")

_DEFAULT_DB_PATH = (Path(__file__).resolve().parent / "linxiaodai.db").as_posix()
DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{_DEFAULT_DB_PATH}")
SESSION_DAYS = 14
engine = create_engine(
    DATABASE_URL,
    connect_args={"check_same_thread": False, "timeout": 30} if DATABASE_URL.startswith("sqlite") else {},
    pool_pre_ping=True,
)
if DATABASE_URL.startswith("sqlite"):
    @event.listens_for(engine, "connect")
    def _configure_sqlite_connection(dbapi_connection: Any, _connection_record: Any) -> None:
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA journal_mode=WAL;")
            cursor.execute("PRAGMA synchronous=NORMAL;")
            cursor.execute("PRAGMA busy_timeout=30000;")
        finally:
            cursor.close()

SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
write_lock = RLock()
_POST_LOGIN_SYNC_GUARD = RLock()
_POST_LOGIN_SYNC_ACTIVE: set[str] = set()
_POST_LOGIN_PENDING_LOC: dict[str, tuple[bool, bool, str | None]] = {}
_COUPON_SYNC_ACTIVE: set[str] = set()


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(20), default="customer", index=True)
    preferences_json: Mapped[str] = mapped_column(Text, default="{}")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now())


class UserSession(Base):
    __tablename__ = "user_sessions"

    token: Mapped[str] = mapped_column(String(96), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class Restaurant(Base):
    __tablename__ = "restaurants"

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    owner_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(120), index=True)
    description: Mapped[str] = mapped_column(Text)
    rating: Mapped[float] = mapped_column(Float, default=4.5)
    rating_count: Mapped[int] = mapped_column(Integer, default=0)
    categories_json: Mapped[str] = mapped_column(Text, default="[]")
    address: Mapped[str] = mapped_column(String(255))
    delivery_fee: Mapped[float] = mapped_column(Float, default=0)
    min_order_amount: Mapped[float] = mapped_column(Float, default=0)
    avg_delivery_time: Mapped[int] = mapped_column(Integer, default=30)
    opening_hours: Mapped[str] = mapped_column(String(50), default="10:00-22:00")
    phone: Mapped[str] = mapped_column(String(40), default="")
    is_open: Mapped[bool] = mapped_column(default=True, index=True)
    source_type: Mapped[str] = mapped_column(String(24), default="demo", index=True)
    owner_user_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    location_key: Mapped[str | None] = mapped_column(String(48), nullable=True, index=True)
    distance_km: Mapped[float | None] = mapped_column(Float, nullable=True, default=None)
    discount_rule: Mapped[str] = mapped_column(String(255), default="")
    discounts_json: Mapped[str] = mapped_column(Text, default="[]")
    supports_shenquan: Mapped[bool] = mapped_column(default=False)
    image_url: Mapped[str] = mapped_column(Text, default="")
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now())


class MenuItem(Base):
    __tablename__ = "menu_items"

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    restaurant_id: Mapped[str] = mapped_column(String(128), ForeignKey("restaurants.id"), index=True)
    name: Mapped[str] = mapped_column(String(120), index=True)
    description: Mapped[str] = mapped_column(Text, default="")
    price: Mapped[float] = mapped_column(Float)
    original_price: Mapped[float | None] = mapped_column(Float, nullable=True)
    box_fee: Mapped[float] = mapped_column(Float, default=0.0)
    specs_json: Mapped[str] = mapped_column(Text, default="")
    category: Mapped[str] = mapped_column(String(50), default="主食")
    spice_level: Mapped[str] = mapped_column(String(20), default="none")
    ingredients_json: Mapped[str] = mapped_column(Text, default="[]")
    allergens_json: Mapped[str] = mapped_column(Text, default="[]")
    tags_json: Mapped[str] = mapped_column(Text, default="[]")
    calories: Mapped[int] = mapped_column(Integer, default=0)
    sales_count: Mapped[int] = mapped_column(Integer, default=0)
    rating: Mapped[float] = mapped_column(Float, default=4.5)
    stock: Mapped[int] = mapped_column(Integer, default=50)
    is_available: Mapped[bool] = mapped_column(default=True, index=True)
    image_url: Mapped[str] = mapped_column(Text, default="")


class Conversation(Base):
    __tablename__ = "conversations"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    title: Mapped[str] = mapped_column(String(120))
    requirements_json: Mapped[str] = mapped_column(Text, default="{}")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now(), index=True)


class Message(Base):
    __tablename__ = "messages"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversations.id"), index=True)
    role: Mapped[str] = mapped_column(String(20))
    content: Mapped[str] = mapped_column(Text)
    recommendations_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    ai_engine: Mapped[str | None] = mapped_column(String(32), nullable=True)
    ai_model: Mapped[str | None] = mapped_column(String(120), nullable=True)
    blind_box_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    fallback_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now())


class Order(Base):
    __tablename__ = "orders"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    customer_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    restaurant_id: Mapped[str] = mapped_column(String(128), ForeignKey("restaurants.id"), index=True)
    status: Mapped[str] = mapped_column(String(30), default="pending_payment", index=True)
    subtotal: Mapped[float] = mapped_column(Float)
    delivery_fee: Mapped[float] = mapped_column(Float)
    box_fee: Mapped[float] = mapped_column(Float, default=0.0)
    promo_discount: Mapped[float] = mapped_column(Float, default=0.0)
    coupon_discount: Mapped[float] = mapped_column(Float, default=0.0)
    applied_coupon_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    total: Mapped[float] = mapped_column(Float)
    address_snapshot: Mapped[str] = mapped_column(String(255), default="")
    note: Mapped[str] = mapped_column(String(300), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now(), index=True)


class OrderItem(Base):
    __tablename__ = "order_items"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    menu_item_id: Mapped[str] = mapped_column(String(128), ForeignKey("menu_items.id"))
    name: Mapped[str] = mapped_column(String(120))
    price: Mapped[float] = mapped_column(Float)
    quantity: Mapped[int] = mapped_column(Integer)
    selected_spec: Mapped[str] = mapped_column(String(200), default="")
    selected_sku_id: Mapped[str] = mapped_column(String(120), default="")
    box_fee: Mapped[float] = mapped_column(Float, default=0.0)


class OrderEvent(Base):
    __tablename__ = "order_events"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), index=True)
    status: Mapped[str] = mapped_column(String(30))
    actor_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    note: Mapped[str] = mapped_column(String(300), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now())


class MealReflection(Base):
    __tablename__ = "meal_reflections"
    __table_args__ = (UniqueConstraint("order_id", name="uq_meal_reflection_order"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), unique=True, index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    mood: Mapped[str] = mapped_column(String(30))
    tags_json: Mapped[str] = mapped_column(Text, default="[]")
    note: Mapped[str] = mapped_column(String(160), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now(), index=True)


class DiningRoom(Base):
    __tablename__ = "dining_rooms"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    code: Mapped[str] = mapped_column(String(8), unique=True, index=True)
    host_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    title: Mapped[str] = mapped_column(String(80), default="今晚吃什么")
    requirements_json: Mapped[str] = mapped_column(Text, default="{}")
    candidates_json: Mapped[str] = mapped_column(Text, default="[]")
    status: Mapped[str] = mapped_column(String(20), default="open", index=True)
    decided_index: Mapped[int | None] = mapped_column(Integer, nullable=True)
    decision_note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class DiningRoomMember(Base):
    __tablename__ = "dining_room_members"
    __table_args__ = (UniqueConstraint("room_id", "user_id", name="uq_dining_room_member"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    room_id: Mapped[str] = mapped_column(ForeignKey("dining_rooms.id"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now())


class DiningRoomVote(Base):
    __tablename__ = "dining_room_votes"
    __table_args__ = (UniqueConstraint("room_id", "user_id", name="uq_dining_room_vote"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    room_id: Mapped[str] = mapped_column(ForeignKey("dining_rooms.id"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    candidate_index: Mapped[int] = mapped_column(Integer)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now())


class BlindBoxRecord(Base):
    __tablename__ = "blind_box_records"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    requirements_json: Mapped[str] = mapped_column(Text, default="{}")
    result_json: Mapped[str] = mapped_column(Text)
    data_source: Mapped[str] = mapped_column(String(50), default="demo")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now(), index=True)


class BlindBoxFeedback(Base):
    __tablename__ = "blind_box_feedback"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    box_id: Mapped[str] = mapped_column(ForeignKey("blind_box_records.id"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    action: Mapped[str] = mapped_column(String(30))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now())


class RecommendationFeedback(Base):
    __tablename__ = "recommendation_feedback"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    restaurant_id: Mapped[str] = mapped_column(String(128), index=True)
    menu_item_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    action: Mapped[str] = mapped_column(String(30), index=True)
    reason: Mapped[str] = mapped_column(String(200), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now(), index=True)


class SavedMeal(Base):
    __tablename__ = "saved_meals"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    restaurant_id: Mapped[str] = mapped_column(String(128), ForeignKey("restaurants.id"), index=True)
    menu_item_ids_json: Mapped[str] = mapped_column(Text)
    title: Mapped[str] = mapped_column(String(80))
    occasion: Mapped[str] = mapped_column(String(30), default="anytime", index=True)
    reason_snapshot: Mapped[str] = mapped_column(String(300), default="")
    total_price_snapshot: Mapped[float] = mapped_column(Float, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now(), index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now())
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)


class ProviderSource(Base):
    __tablename__ = "provider_sources"

    key: Mapped[str] = mapped_column(String(50), primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    status: Mapped[str] = mapped_column(String(30), default="demo", index=True)
    sync_mode: Mapped[str] = mapped_column(String(30), default="manual")
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(String(300), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now())


class ProviderRestaurantLink(Base):
    __tablename__ = "provider_restaurant_links"
    __table_args__ = (UniqueConstraint("provider_key", "restaurant_id", name="uq_provider_restaurant_link"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    provider_key: Mapped[str] = mapped_column(ForeignKey("provider_sources.key"), index=True)
    restaurant_id: Mapped[str] = mapped_column(String(128), ForeignKey("restaurants.id"), index=True)
    external_restaurant_id: Mapped[str] = mapped_column(String(128))
    order_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    url_type: Mapped[str] = mapped_column(String(24), default="search")
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class OrderFulfillmentSnapshot(Base):
    __tablename__ = "order_fulfillment_snapshots"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"), unique=True, index=True)
    provider_key: Mapped[str] = mapped_column(ForeignKey("provider_sources.key"), index=True)
    external_order_id: Mapped[str | None] = mapped_column(String(120), nullable=True)
    tracking_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    rider_name: Mapped[str | None] = mapped_column(String(80), nullable=True)
    rider_vehicle: Mapped[str | None] = mapped_column(String(80), nullable=True)
    rider_status: Mapped[str | None] = mapped_column(String(120), nullable=True)
    estimated_arrival_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    fulfillment_origin: Mapped[str] = mapped_column(String(24), default="simulated")
    last_synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: utc_now())


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def new_id() -> str:
    return str(uuid.uuid4())


def json_value(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


def parse_json(value: str | None, fallback: Any) -> Any:
    try:
        return json.loads(value or "")
    except json.JSONDecodeError:
        return fallback


def hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1)
    return f"scrypt${salt.hex()}${derived.hex()}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        _, salt_hex, hash_hex = encoded.split("$", 2)
        actual = hash_password(password, bytes.fromhex(salt_hex)).split("$", 2)[2]
        return hmac.compare_digest(actual, hash_hex)
    except (TypeError, ValueError):
        return False


def profile(user: User) -> dict[str, Any]:
    raw_prefs = parse_json(user.preferences_json, {})
    safe_prefs = copy.deepcopy(raw_prefs) if isinstance(raw_prefs, dict) else {}
    # 安全红线：绝不允许任何明文 aiConfig.apiKey 随用户信息响应泄露到前端
    if "aiConfig" in safe_prefs:
        safe_prefs["aiConfig"] = public_ai_config(safe_prefs.get("aiConfig"))
    return {
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "role": user.role,
        "preferences": safe_prefs,
    }


def infer_url_type(url: str | None, explicit: str | None = None) -> str:
    if explicit in {"shop_menu", "search", "order_detail"}:
        return explicit
    u = (url or "").strip().lower()
    if "/mindex/menu" in u or "/pages/restaurant/" in u:
        return "shop_menu"
    if "/orderdetail" in u or "/order/" in u:
        return "order_detail"
    return "search"


def _user_namespace_tag(user_id: str) -> str:
    return hashlib.md5(user_id.encode("utf-8")).hexdigest()[:6]


def _namespace_live_item(m_item: dict[str, Any], owner_user_id: str | None) -> tuple[str, str]:
    rest_id = str(m_item["restaurant_id"])
    item_id = str(m_item["id"])
    if owner_user_id and rest_id.startswith("mt_live_"):
        tag = _user_namespace_tag(owner_user_id)
        rest_prefix = f"mt_live_{tag}_"
        if not rest_id.startswith(rest_prefix):
            raw_suffix = rest_id[len("mt_live_"):]
            rest_id = f"{rest_prefix}{raw_suffix}"
        item_prefix = f"mt_live_item_{tag}_"
        if item_id.startswith("mt_live_item_") and not item_id.startswith(item_prefix):
            item_id = f"{item_prefix}{item_id[len('mt_live_item_'):]}"
        elif (
            not item_id.startswith(item_prefix)
            and not item_id.startswith(f"mt_spu_{rest_id}_")
            and not item_id.startswith(f"mt_dom_{rest_id}_")
            and not item_id.startswith(f"mt_u{tag}_")
        ):
            item_id = f"mt_u{tag}_{item_id}"
        if len(rest_id) > 120:
            rest_id = f"{rest_prefix}{hashlib.md5(rest_id.encode('utf-8')).hexdigest()[:16]}"
        if len(item_id) > 120:
            item_id = f"{item_prefix}{hashlib.md5(item_id.encode('utf-8')).hexdigest()[:16]}"
        m_item["restaurant_id"] = rest_id
        m_item["id"] = item_id
    return rest_id, item_id


def _is_expired(dt: datetime | None, now: datetime | None = None) -> bool:
    if dt is None:
        return False
    ref = now or utc_now()
    aware = dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)
    return aware < ref


def _parse_iso_datetime(value: Any) -> datetime | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
    if isinstance(value, (int, float)):
        ts = float(value)
        if ts > 1e12:
            ts = ts / 1000.0
        if ts > 0:
            try:
                return datetime.fromtimestamp(ts, tz=timezone.utc)
            except (OverflowError, OSError, ValueError):
                return None
        return None
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        if raw.isdigit():
            return _parse_iso_datetime(int(raw))
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)
        except ValueError:
            for fmt in ("%Y-%m-%d %H:%M:%S", "%Y/%m/%d %H:%M:%S", "%Y-%m-%d %H:%M"):
                try:
                    dt = datetime.strptime(raw, fmt)
                    return dt.replace(tzinfo=timezone(timedelta(hours=8))).astimezone(timezone.utc)
                except ValueError:
                    continue
    return None


def _friendly_api_error(exc: Exception, ctx: str = "服务处理") -> str:
    """将底层异常/Playwright 报错转化为新手友好的简体中文提示。"""
    raw = str(exc or "").strip()
    low = raw.lower()

    if any(k in low for k in ("timeout", "timed out", "ms exceeded", "deadline")):
        return f"{ctx}等待响应超时，请稍后再试"
    if any(k in low for k in ("target page, context or browser has been closed", "targetclosederror", "browser has been closed", "browser closed")):
        return f"{ctx}时美团页面已关闭，请重新打开美团窗口后再试"
    if any(k in low for k in ("executable doesn't exist", "playwright", "chromium", "msedge.exe", "browsertype")):
        return "本机浏览器组件尚未就绪，请确认系统已安装 Edge 或 Chrome 浏览器"
    if any(k in low for k in ("err_name_not_resolved", "err_connection", "err_internet_disconnected", "connection refused", "connection reset", "urlopen error", "network error", "remotedisconnected")):
        return f"{ctx}时网络连接不稳定，请检查网络设置后重试"
    if any(k in low for k in ("database is locked", "sqlite3.operationalerror", "operationalerror")):
        return "本地数据正在保存中，请稍等 1 秒后再试"
    if any(k in low for k in ("captcha", "verify", "滑块", "风控", "安全验证")):
        return "美团触发了安全验证，请先完成滑块验证后再试"

    # 若本身是干净简洁的中文业务提示（无英文堆栈/技术符号），直接保留
    has_chinese = bool(re.search(r"[\u4e00-\u9fa5]", raw))
    looks_technical = any(
        tok in low
        for tok in (
            "traceback",
            "exception",
            "error:",
            "errno",
            "call log:",
            "waiting for",
            "locator.",
            "page.",
            "http ",
            "ssl:",
            "sqlalchemy",
            "attributeerror",
            "keyerror",
            "typeerror",
            "valueerror",
        )
    )
    if raw and has_chinese and not looks_technical and len(raw) <= 90 and "\n" not in raw:
        return raw
    return f"{ctx}暂时遇到了一点小问题，请稍后重试"


def _make_location_key(lat: Any, lng: Any) -> str:
    try:
        lat_f = float(lat)
        lng_f = float(lng)
    except (TypeError, ValueError):
        return ""
    if not (lat_f or lng_f):
        return ""
    return f"{round(lat_f, 3):.3f},{round(lng_f, 3):.3f}"


def _bridge_location_key(bridge: Any, status_override: dict[str, Any] | None = None) -> str:
    st = status_override if isinstance(status_override, dict) else (bridge.get_status() if bridge else {})
    if isinstance(st, dict):
        explicit = str(st.get("locationKey") or "").strip()
        if explicit:
            return explicit
        loc = st.get("location")
        if isinstance(loc, dict):
            return _make_location_key(loc.get("lat"), loc.get("lng"))
    return ""


def _normalize_restaurant_name(name: str) -> str:
    cleaned = (name or "").strip().lower()
    cleaned = re.sub(r"[\(（][^)）]*[\)）]", "", cleaned)
    cleaned = re.sub(r"[\s·\-_.,，。!！]+", "", cleaned)
    return cleaned


def _normalize_menu_item_name(name: str) -> str:
    cleaned = (name or "").strip().lower()
    cleaned = re.sub(r"[\(（\[【][^\)）\]】]*[\)）\]】]", "", cleaned)
    cleaned = re.sub(r"[\s·\-_.,，。!！/+]+", "", cleaned)
    return cleaned


def _is_placeholder_live_item(item_id: str, item_name: str) -> bool:
    name = (item_name or "").strip()
    return item_id.startswith("mt_live_item_") and (
        "招牌热卖餐" in name
        or "热卖推荐" in name
        or "门店热销" in name
        or "招牌推荐" in name
        or "· 招牌" in name
    )


def _is_ghost_menu_item_id(item_id: str | None) -> bool:
    sid = str(item_id or "").strip()
    return sid.endswith("_-100") or sid == "-100"


def _has_available_stock(item: MenuItem) -> bool:
    """检查商品库存及多规格 SKU 库存：主库存 > 0 且若存在多规格 SKU 则至少 1 个 SKU 有库存。"""
    if int(getattr(item, "stock", 0) or 0) <= 0:
        return False
    raw_specs = parse_json(getattr(item, "specs_json", "") or "", None)
    if isinstance(raw_specs, dict):
        skus = raw_specs.get("skus")
        if isinstance(skus, list) and skus:
            any_in_stock = False
            for sku in skus:
                if not isinstance(sku, dict):
                    continue
                raw_sku_stock = sku.get("stock")
                if raw_sku_stock is None:
                    any_in_stock = True
                    break
                try:
                    sku_stock_val = int(raw_sku_stock)
                except (TypeError, ValueError):
                    any_in_stock = True
                    break
                # 美团常以 -1 表示无限库存；仅明确为 0 视为该 SKU 售罄
                if sku_stock_val != 0:
                    any_in_stock = True
                    break
            if not any_in_stock:
                return False
    return True


_ADDON_NOISE_HARD_TOKENS: tuple[str, ...] = (
    "收藏福利",
    "打卡福利",
    "下单福利",
    "进店福利",
    "福利款",
    "福利价",
    "【福利",
    "（福利",
    "(福利",
    "福利",
    "赠品",
    "免费赠",
    "不单独打包",
    "不单送",
    "单点不送",
    "单拍不发",
    "单点不发",
    "不单卖",
    "勿单拍",
    "拍此无效",
    "补差价",
    "运费差价",
    "打包袋",
    "塑料袋",
    "手提袋",
    "环保袋",
    "保温袋",
    "一次性餐具",
    "餐具包",
    "不需要餐具",
    "无需餐具",
    "特此声明",
    "郑重声明",
    "仅做声明",
    "仅作声明",
    "拍下不发货",
    "拍下不发",
    "不发货",
    "请拍下",
    "尽量拿冰",
    "广告法",
    "商家公告",
    "店铺公告",
    "温馨提示",
    "仅做展示",
    "仅作展示",
    "展示用",
    "切勿拍下",
    "不要拍",
    "勿拍",
    "公告",
    "声明",
    "必看",
)

_MAIN_NOISE_EXTRA_TOKENS: tuple[str, ...] = (
    "餐具",
    "筷子",
    "勺子",
    "纸巾",
    "湿巾",
    "牙签",
    "调料包",
    "蘸料包",
    "辣椒包",
    "醋包",
    "酱油包",
    "每单限一份",
    "每单限1份",
    "每单限购",
    "限一份",
    "限购一份",
    "多点不送",
    "不单点",
    "单片",
    "单根",
    "加料专区",
    "仅限加购",
)

_MAIN_NOISE_CATEGORIES: tuple[str, ...] = ("餐具", "打包袋", "福利", "赠品", "加料", "辅料")


def _is_addon_noise_item(item: MenuItem | dict[str, Any], *, for_addon: bool = False) -> bool:
    """识别收藏福利/赠品/打包袋/餐具/<=0.5元等伪菜品，防止污染主菜、画报、套餐与凑单列表。

    - 无论主菜还是凑单：一律过滤 `price <= 0.5` 及明确标有福利/赠品/不单送/单点不送/不单独打包/打包袋/一次性餐具的项；
    - 仅当 `for_addon=False`（主菜推荐、画报、神券套餐搭子）时，额外过滤纯餐具/每单限一份/单片加料/调料包等非主食噪音；
    - `for_addon=True`（智能凑单）时保留正常米饭/加蛋/小食/饮品。
    """
    if isinstance(item, dict):
        price = float(item.get("price") or 0.0)
        name = str(item.get("name") or "").strip()
        desc = str(item.get("description") or "").strip()
        category = str(item.get("category") or "").strip()
    else:
        price = float(getattr(item, "price", 0.0) or 0.0)
        name = str(getattr(item, "name", "") or "").strip()
        desc = str(getattr(item, "description", "") or "").strip()
        category = str(getattr(item, "category", "") or "").strip()

    if price < 1.0 - 1e-9:
        return True
    text_pool = f"{name} {desc}".lower()
    if any(tok in text_pool for tok in _ADDON_NOISE_HARD_TOKENS):
        return True
    if not for_addon:
        if any(tok in text_pool for tok in _MAIN_NOISE_EXTRA_TOKENS):
            return True
        if price < 3.0 and any(cat_tok in category for cat_tok in _MAIN_NOISE_CATEGORIES):
            return True
    return False


_ALCOHOL_ITEM_TOKENS: tuple[str, ...] = (
    "啤酒", "白酒", "红酒", "洋酒", "勇闯天涯", "雪花", "青岛", "乌苏", "百威",
    "科罗娜", "嘉士伯", "1664", "哈啤", "哈尔滨", "精酿", "果酒", "梅酒", "米酒",
    "江小白", "二锅头", "伏特加", "威士忌", "清酒", "烧酒", "锐澳", "rio", "微醺",
    "毛铺", "劲酒", "喜力", "燕京", "珠江纯生", "纯生", "气泡啤", "生啤", "扎啤",
)

_BBQ_SIDE_OR_COLD_DISH_TOKENS: tuple[str, ...] = (
    "卤水花生", "水煮花生", "油炸花生", "花生米", "拍黄瓜", "刀拍黄瓜", "凉拌黄瓜",
    "蒜蓉茄子", "烤茄子", "烤韭菜", "蒜蓉金针菇", "烤金针菇", "烤土豆", "烤藕片",
    "烤玉米", "烤馒头", "毛豆", "盐水毛豆", "卤毛豆", "凉拌木耳", "凉拌海带",
    "皮蛋", "烤豆皮", "烤面筋", "烤青椒", "烤香菇", "烤娃娃菜", "烤尖椒", "烤千页豆腐",
)

_SPICY_DISH_GUARD_TOKENS: tuple[str, ...] = (
    "麻辣", "香辣", "重辣", "爆辣", "特辣", "红油", "藤椒", "泡椒", "剁椒",
    "酸辣", "水煮", "毛血旺", "火鸡面", "辣子", "魔鬼辣", "小米辣", "干锅辣", "香锅辣", "变态辣",
)


_MERCHANT_ANNOUNCEMENT_TOKENS: tuple[str, ...] = (
    "特此声明",
    "郑重声明",
    "仅做声明",
    "仅作声明",
    "拍下不发货",
    "拍下不发",
    "不发货",
    "请拍下",
    "尽量拿冰",
    "广告法",
    "商家公告",
    "店铺公告",
    "温馨提示",
    "仅做展示",
    "仅作展示",
    "展示用",
    "切勿拍下",
    "不要拍",
    "勿拍",
    "公告",
    "声明",
    "必看",
)


def _is_merchant_announcement_item(item: MenuItem | dict[str, Any]) -> bool:
    """识别商家公告/免责声明/拍下不发货等非商品项，全站菜单与逛店卡片一律屏蔽。"""
    if isinstance(item, dict):
        price = float(item.get("price") or 0.0)
        name = str(item.get("name") or "").strip()
        desc = str(item.get("description") or "").strip()
        cat = str(item.get("category") or "").strip()
    else:
        price = float(getattr(item, "price", 0.0) or 0.0)
        name = str(getattr(item, "name", "") or "").strip()
        desc = str(getattr(item, "description", "") or "").strip()
        cat = str(getattr(item, "category", "") or "").strip()
    text_pool = f"{name} {desc} {cat}".lower()
    if any(tok in text_pool for tok in _MERCHANT_ANNOUNCEMENT_TOKENS):
        return True
    # 极端 ¥0.10 以下无意义空项（且非餐具/打包袋）也按伪公告品拦截
    if price <= 0.15 + 1e-9 and not any(k in text_pool for k in ("餐具", "打包袋", "福利", "赠品", "塑料袋", "手提袋", "加料", "小料")):
        return True
    return False


def _is_bbq_side_or_cold_dish(item: MenuItem | dict[str, Any]) -> bool:
    name = str(item.get("name") if isinstance(item, dict) else getattr(item, "name", "") or "").strip().lower()
    return any(tok in name for tok in _BBQ_SIDE_OR_COLD_DISH_TOKENS)


def _is_alcohol_item(item: MenuItem | dict[str, Any]) -> bool:
    if isinstance(item, dict):
        name = str(item.get("name") or "").strip().lower()
        cat = str(item.get("category") or "").strip().lower()
    else:
        name = str(getattr(item, "name", "") or "").strip().lower()
        cat = str(getattr(item, "category", "") or "").strip().lower()
    if any(k in cat for k in ("酒水", "啤酒", "酒类")):
        return True
    return any(tok in name for tok in _ALCOHOL_ITEM_TOKENS)


def _is_synthetic_placeholder_dish(item: MenuItem | dict[str, Any]) -> bool:
    if isinstance(item, dict):
        mid = str(item.get("id") or "")
        name = str(item.get("name") or "")
    else:
        mid = str(getattr(item, "id", "") or "")
        name = str(getattr(item, "name", "") or "")
    return mid.startswith("mt_live_item_") or "招牌热卖餐" in name or " · 招牌" in name


_GROCERY_SHOP_TOKENS: tuple[str, ...] = (
    "超市", "便利店", "百货", "生鲜", "买菜", "小卖部", "菜市场", "零食店", "副食",
    "鲜果", "水果", "果切", "果园", "百果园", "药房", "大药房", "鲜花", "花店",
)

_GROCERY_OR_CONDIMENT_ITEM_TOKENS: tuple[str, ...] = (
    "拌饭酱", "双椒酱", "辣椒酱", "香菜酱", "洋葱酱", "芥末酱", "番茄酱", "沙拉酱",
    "蒜蓉酱", "牛肉酱", "豆瓣酱", "甜面酱", "蘸碟", "蘸料", "调料", "酱料", "辣椒粉",
    "下饭菜", "调味酱", "调味料", "瓶装", "调味粉", "酱（", "酱(",
)

_NON_MEAL_PREFIX_OR_BASE_TOKENS: tuple[str, ...] = (
    "起炒", "骨汤煮", "分装", "加一份", "加一个", "加四个", "加两份", "另加", "单加",
    "锅底", "汤底", "蘸水", "尝鲜装", "尝鲜",
)

_PURE_PLAIN_STAPLE_NAMES: set[str] = {
    "米饭", "白米饭", "大米饭", "东北米饭", "五常米饭", "东北五常米饭", "香米饭",
    "馒头", "花卷", "白粥", "矿泉水", "纸巾",
}

_PURE_DRINK_SHOP_TOKENS: tuple[str, ...] = (
    "霸王茶姬", "茶百道", "蜜雪冰城", "喜茶", "奈雪", "古茗", "瑞幸", "星巴克",
    "库迪", "一点点", "沪上阿姨", "书亦", "益禾堂", "coco都可", "甜啦啦", "茶颜悦色",
)

_HEARTY_MEAL_STRONG_TOKENS: tuple[str, ...] = (
    "盖饭", "盖浇饭", "盖码饭", "拌饭", "炒饭", "煲仔饭", "焖饭", "泡饭", "猪脚饭",
    "鸡腿饭", "卤肉饭", "烧腊饭", "腊味饭", "格子饭", "木桶饭", "便当", "烤肉饭",
    "黄焖鸡", "鸡公煲", "牛腩煲", "蛙蛙煲", "排骨煲", "砂锅饭", "焗饭", "咖喱饭",
    "鳗鱼饭", "套餐", "单人餐", "双人餐", "件套", "汉堡", "鸡排堡", "鸡腿堡", "牛肉堡",
    "肉夹馍", "鸡肉卷", "拌面", "拉面", "焖面", "炒面", "汤面", "炸酱面", "牛肉面",
    "热干面", "小面", "刀削面", "火鸡面", "意面", "炒河粉", "河粉", "米粉", "米线",
    "螺蛳粉", "酸辣粉", "拌粉", "肠粉", "麻辣烫", "冒菜", "小火锅", "火锅菜", "烤鸡",
    "招牌窑鸡", "整只窑鸡", "烤鸭", "半鸡", "半只", "手枪腿", "披萨",
    "烤鱼", "烤鲫鱼", "炭烤鲫鱼", "烤全鸡", "烤羊排", "牛肉饭", "肥牛饭", "鸡排饭", "排骨饭", "烤鸡腿", "炸鸡腿",
    "比萨", "寿司", "饺子", "云饺", "水饺", "馄饨", "抄手", "锅贴", "包子", "砂锅粥",
    "皮蛋瘦肉粥", "海鲜粥", "凉皮", "小碗菜", "现炒", "水煮肉片", "水煮牛肉", "水煮鱼",
    "小炒肉", "辣椒炒肉", "毛血旺", "回锅肉", "麻婆豆腐", "宫保鸡丁", "锅包肉",
    "招牌热卖餐", "招牌餐", "吃饱饱", "管饱", "全家桶", "大顺桶", "翅根桶",
)

_PURE_DRINK_OR_LIQUOR_TOKENS: tuple[str, ...] = (
    "可乐", "雪碧", "七喜", "芬达", "王老吉", "加多宝", "矿泉水", "纯净水", "苏打水",
    "汽水", "啤酒", "乌苏", "勇闯天涯", "雪花", "百威", "毛铺", "白酒", "风味饮",
    "鲜柠水", "柠檬茶", "冰红茶", "绿茶", "红茶", "阿萨姆", "脉动", "维他奶", "元气森林",
    "乳酸菌", "热香橙", "热牛奶", "橙汁", "青柠饮", "酸梅汤", "乌梅汁", "乌梅饮", "五黑饮",
    "奶茶", "拿铁", "美式", "咖啡", "气泡啤", "椰奶", "豆奶", "果茶", "豆浆",
)

_PURE_SOUP_OR_DESSERT_OR_SIDE_TOKENS: tuple[str, ...] = (
    "紫菜", "芙蓉汤", "蛋花汤", "海带汤", "虫草花鸡汤", "龙骨藕汤", "银耳", "雪梨羹",
    "米酒", "奶冻", "芝士球", "蛋糕", "鲷鱼烧", "蛋挞", "地瓜丸", "花生米", "皮蛋拌豆腐",
    "虾仁蒸蛋", "布丁", "冰淇淋", "甜筒", "双皮奶",
)

_TINY_SKEWER_OR_HOTPOT_SIDE_TOKENS: tuple[str, ...] = (
    "娃娃菜", "土豆片", "金针菇", "花菜", "平菇", "黄瓜", "西葫芦", "香菇", "萝卜丸子",
    "鱼籽烧", "蟹柳", "玉米肠", "火腿肠", "撒尿肉丸", "牛筋丸", "鱼籽包", "福袋",
    "脆骨串", "鞭炮笋", "午餐肉", "多汁番茄", "馓子", "豆扣结", "大面筋", "小腊肠",
    "小香肠", "千层", "巴沙鱼", "虎皮凤爪", "猪肝（50", "肉片(50", "肉片（50",
)

_MEAL_MAIN_CATEGORIES: set[str] = {
    "主食", "快餐", "面食", "川菜", "湘菜", "粤菜", "日料", "韩餐", "火锅", "烧烤",
    "东北菜", "轻食", "盖浇饭", "猪脚饭", "麻辣烫", "汉堡", "披萨", "米粉",
}


def _classify_meal_tier(
    item: MenuItem | dict[str, Any],
    restaurant: Restaurant | dict[str, Any] | None = None,
) -> int:
    """将菜品划分为 3 档：
    - 2：正经管饱正餐/主食/套餐（盖饭/拌饭/面/粉/汉堡/麻辣烫/烧烤/烤鸡/炸鸡腿/饺子/套餐等）
    - 1：有肉或一定分量的副主食/炸鸡小吃/炒菜（鸡翅/鸡柳/鸡块/鸡架/薯条/热炒素菜等）
    - 0：纯饮品/酒水/奶茶/咖啡/超市调味酱与杂货/纯清汤/纯白米饭/麻辣烫单点蔬菜丸子/锅底料
    """
    if isinstance(item, dict):
        name = str(item.get("name") or "").strip()
        desc = str(item.get("description") or "").strip()
        category = str(item.get("category") or "").strip()
        price = float(item.get("price") or 0.0)
    else:
        name = str(getattr(item, "name", "") or "").strip()
        desc = str(getattr(item, "description", "") or "").strip()
        category = str(getattr(item, "category", "") or "").strip()
        price = float(getattr(item, "price", 0.0) or 0.0)

    if isinstance(restaurant, dict):
        rest_name = str(restaurant.get("name") or "").strip()
        rest_cats = [str(c or "").strip() for c in (restaurant.get("categories") or [])]
    elif restaurant is not None:
        rest_name = str(getattr(restaurant, "name", "") or "").strip()
        rest_cats = [str(c or "").strip() for c in parse_json(getattr(restaurant, "categories_json", "[]"), [])]
    else:
        rest_name = ""
        rest_cats = []

    name_lower = name.lower()
    rest_lower = rest_name.lower()
    compact_name = re.sub(r"[\s（）()\[\]【】*·\-]", "", name_lower)

    # 1. 硬排除：超市便利店/调味酱/底料/加菜/纯白米饭/纯茶饮店
    if rest_lower and any(tok in rest_lower for tok in _GROCERY_SHOP_TOKENS):
        return 0
    if any(tok in name_lower for tok in _GROCERY_OR_CONDIMENT_ITEM_TOKENS):
        return 0
    if any(tok in name_lower for tok in _NON_MEAL_PREFIX_OR_BASE_TOKENS):
        return 0
    if compact_name in _PURE_PLAIN_STAPLE_NAMES:
        return 0
    if rest_lower and any(tok in rest_lower for tok in _PURE_DRINK_SHOP_TOKENS):
        return 0
    if category in {"饮品", "茶饮", "咖啡", "奶茶", "酒水"} and not any(
        tok in name_lower for tok in _HEARTY_MEAL_STRONG_TOKENS
    ):
        return 0
    if any(w in category for w in ("福利", "赠品", "收臧有礼", "收藏有礼", "宠粉")):
        return 0

    # 2. 强正餐命中（先排除“纯汤/纯饮料/鸡翅尖”单品干扰；套餐里附带“+饮料/汤品”仍属于正餐）
    if any(tok in name_lower for tok in _HEARTY_MEAL_STRONG_TOKENS):
        return 2
    if price >= 10.0 and any(tok in name_lower for tok in ("炸鸡腿", "鸡腿排", "大鸡腿")):
        return 2

    # 3. 明确纯饮料/酒水/纯汤/纯甜品/小配菜 -> 0；下酒小凉菜/素烧烤配菜 -> 1（不当管饱正餐）
    if _is_alcohol_item(item):
        return 0
    if any(tok in name_lower for tok in _PURE_DRINK_OR_LIQUOR_TOKENS):
        return 0
    if any(tok in name_lower for tok in _PURE_SOUP_OR_DESSERT_OR_SIDE_TOKENS):
        return 0
    if any(tok in name_lower for tok in _BBQ_SIDE_OR_COLD_DISH_TOKENS):
        return 1 if price >= 6.0 else 0
    if price < 12.0 and (
        any(tok in name_lower for tok in _TINY_SKEWER_OR_HOTPOT_SIDE_TOKENS)
        or re.search(r"[（(]\s*(?:1串|1根|1片|2个|2厚片|30[g克]|50[g克]|70[g克])\s*[）)]", name_lower)
    ):
        return 0

    # 4. 单品门店占位招牌菜（名称与店名高度重合，且门店本身是餐饮正餐店）-> 2
    norm_rest = _normalize_restaurant_name(rest_name).lower() if rest_name else ""
    if norm_rest and len(norm_rest) >= 2 and norm_rest in name_lower and price >= 10.0:
        if any(tok in rest_lower for tok in ("烧烤", "烤肉", "火锅", "麻辣烫", "冒菜", "拌饭", "盖饭", "猪脚", "饺子", "烤鸭", "烤鸡", "炸鸡", "汉堡", "披萨", "拉面", "拌粉", "泡饭", "牛蛙", "大虾", "鸡柳", "现捞", "面", "饭", "馆", "煲", "小炒", "鸭脖", "排骨")):
            return 2
        if any(c in _MEAL_MAIN_CATEGORIES or c == "美食" for c in rest_cats) or category in _MEAL_MAIN_CATEGORIES or category == "美食":
            return 2

    # 5. 正餐大类且定价合理的完整单品/主菜（如“招牌”“双拼”“鸡排”等）
    if price >= 10.0 and ("招牌" in name_lower or "双拼" in name_lower or "鸡排" in name_lower or "排骨" in name_lower or "牛蛙" in name_lower or "小鱼干" in name_lower):
        return 2
    if price >= 14.0 and (category in _MEAL_MAIN_CATEGORIES or any(c in _MEAL_MAIN_CATEGORIES for c in rest_cats)):
        # 炸鸡店小食（薯条/鸡块/鸡米花/鸡翅/小酥肉/臭豆腐/鸡脖/炸素菜）归为 1 档，其余正餐主菜归为 2 档
        if any(snack in name_lower for snack in ("薯条", "粗薯", "卷卷薯", "薯饼", "鸡块", "鸡米花", "鸡翅", "全翅", "大全翅", "翅尖", "翅根", "鸡脖", "小酥肉", "臭豆腐", "鸡柳", "鸡架", "烤肠", "香肠", "杏鲍菇", "鸡贝贝", "薯小方", "土豆", "包菜", "鸭肠", "牛肉串", "鸡肉串", "里脊", "平菇", "藕片", "掌中宝", "鸡锁骨", "鸡叉骨", "香菇", "年糕")):
            return 1
        return 2

    # 6. 其余有一定分量的炸鸡/小吃/热菜 -> 1
    if price >= 7.0:
        return 1
    return 0


def _filter_real_menu_items(rows: list[MenuItem], *, require_stock: bool = False) -> list[MenuItem]:
    """统一过滤幽灵菜 (`_-100`) 与商家声明/公告伪菜品；可选过滤无库存及全部 SKU 售罄商品；若同店已有真实 SPU，则屏蔽 `mt_live_item_` 占位项。"""
    cleaned = [
        m for m in rows
        if not _is_ghost_menu_item_id(getattr(m, "id", ""))
        and not _is_merchant_announcement_item(m)
    ]
    if require_stock:
        cleaned = [m for m in cleaned if _has_available_stock(m)]
    spu_rows = [m for m in cleaned if not str(getattr(m, "id", "") or "").startswith("mt_live_item_")]
    return spu_rows if spu_rows else cleaned


def _merge_user_dietary_redlines(
    db: Session,
    user_id: str | None,
    requirements: dict[str, Any] | None,
) -> dict[str, Any]:
    """浅拷贝需求并将用户长期过敏原（allergies）与忌口食材（dislikedIngredients）硬合并至 mustAvoid。"""
    merged_req = dict(requirements) if isinstance(requirements, dict) else {}
    existing_avoid = merged_req.get("mustAvoid")
    combined: list[str] = []
    seen_lower: set[str] = set()

    def _add_words(raw_words: Any) -> None:
        if isinstance(raw_words, str):
            raw_words = [raw_words]
        if not isinstance(raw_words, (list, tuple, set)):
            return
        for w in raw_words:
            s = str(w or "").strip()
            if not s:
                continue
            key = s.lower()
            if key not in seen_lower:
                seen_lower.add(key)
                combined.append(s)

    _add_words(existing_avoid)
    if user_id:
        u = db.get(User, user_id)
        if u:
            prefs = parse_json(u.preferences_json, {})
            if isinstance(prefs, dict):
                _add_words(prefs.get("allergies"))
                _add_words(prefs.get("dislikedIngredients"))

    if combined:
        merged_req["mustAvoid"] = combined
    return merged_req


def _find_replacement_menu_item(
    old_item_id: str,
    old_item_name: str,
    old_item_price: float,
    active_items: list[MenuItem],
) -> MenuItem | None:
    """将已归档的 `mt_live_item_*` 映射到同一门店在售的真实 `mt_spu_*` 菜品。"""
    pool = _filter_real_menu_items(active_items)
    if not pool:
        return None

    is_placeholder = _is_placeholder_live_item(old_item_id, old_item_name)
    old_norm = _normalize_menu_item_name(old_item_name)
    if old_norm and not is_placeholder:
        for cand in pool:
            if _normalize_menu_item_name(cand.name) == old_norm:
                return cand
        contained = [
            cand for cand in pool
            if (cand_norm := _normalize_menu_item_name(cand.name))
            and (old_norm in cand_norm or cand_norm in old_norm)
        ]
        if contained:
            contained.sort(key=lambda c: (abs(c.price - old_item_price), -c.sales_count))
            return contained[0]

    if is_placeholder:
        return pool[0]

    if old_item_id.startswith("mt_live_item_"):
        ordered = sorted(pool, key=lambda c: (abs(c.price - old_item_price), -c.sales_count))
        return ordered[0]
    return None


def _resolve_cart_menu_item(
    db: Session,
    item_id: str,
    restaurant: Restaurant | None,
    fallback_name: str = "",
    fallback_price: float = 0.0,
    active_items_cache: dict[str, list[MenuItem]] | None = None,
) -> tuple[MenuItem | None, bool]:
    """解析购物车菜品；若为已归档的 `mt_live_item_*` 且门店仍营业，透明重映射到活跃 SPU。"""
    if _is_ghost_menu_item_id(item_id):
        return None, False
    item = db.get(MenuItem, item_id) if item_id else None
    if (
        item
        and restaurant
        and item.restaurant_id == restaurant.id
        and item.is_available
        and item.stock >= 1
    ):
        return item, False

    if (
        restaurant
        and restaurant.is_open
        and item_id.startswith("mt_live_item_")
        and (item is None or item.restaurant_id == restaurant.id)
    ):
        if active_items_cache is not None and restaurant.id in active_items_cache:
            active_items = active_items_cache[restaurant.id]
        else:
            raw_active = list(
                db.scalars(
                    select(MenuItem)
                    .where(
                        MenuItem.restaurant_id == restaurant.id,
                        MenuItem.is_available.is_(True),
                        MenuItem.stock >= 1,
                    )
                    .order_by(MenuItem.sales_count.desc())
                ).all()
            )
            active_items = _filter_real_menu_items(raw_active)
            if active_items_cache is not None:
                active_items_cache[restaurant.id] = active_items

        spu_items = [it for it in active_items if not it.id.startswith("mt_live_item_")]
        if spu_items:
            mapped = _find_replacement_menu_item(
                item_id,
                item.name if item else fallback_name,
                item.price if item else fallback_price,
                spu_items,
            )
            if mapped:
                return mapped, True

    return item, False


def _extract_city(loc: dict[str, Any] | None) -> str:
    if not isinstance(loc, dict):
        return ""
    city = str(loc.get("city") or "").strip()
    if city:
        parsed = extract_explicit_city(city)
        return parsed or city.rstrip("市")
    addr = str(loc.get("address") or "").strip()
    if addr and not is_generic_gps_label(addr):
        parsed = extract_explicit_city(addr)
        if parsed:
            return parsed
    return ""


def is_restaurant_visible_to_user(
    restaurant: Restaurant,
    user_id: str | None,
    mt_logged_in: bool,
    now: datetime | None = None,
) -> bool:
    if not restaurant.is_open:
        return False
    source_type = getattr(restaurant, "source_type", "demo") or "demo"
    if source_type == "order_history" or restaurant.id.startswith("mt_order_rest_"):
        return False
    if restaurant.id.startswith("mt_rest_dyn_"):
        return False
    if source_type == "live_real" or restaurant.id.startswith("mt_live_"):
        if not user_id or not mt_logged_in:
            return False
        if restaurant.owner_user_id != user_id:
            return False
        # 隔夜 SWR 策略：已登录用户的同定位营业真店快照不再因 TTL 过期被隐藏，
        # 避免静默回落到 demo/mock 假店，由后台 SWR 按需刷新最新数据。
        return True
    return True


def _is_valid_http_image(url: str | None) -> bool:
    u = str(url or "").strip()
    return u.startswith("http://") or u.startswith("https://")


_FAKE_DISCOUNT_RULE_TOKENS: tuple[str, ...] = (
    "以美团实时结算为准",
    "实时结算",
    "暂无满减",
    "暂无优惠",
    "暂无活动",
    "暂无",
    "天天神券",
    "支持神券",
    "神抢手",
    "神券",
)


def _clean_discount_rule(raw_rule: str, discount_tiers: list[dict[str, Any]] | None = None) -> str:
    """清洗假满减占位文案（如「以美团实时结算为准」「神券」），保留真实满减/折扣规则。"""
    text = str(raw_rule or "").strip()
    if not text:
        return ""
    if discount_tiers:
        # 已有结构化满减档位时，清洗掉混在其中的无意义占位段
        parts = [p.strip() for p in re.split(r"[;；,，|·/]+", text) if p.strip()]
        kept = [
            p for p in parts
            if p not in _FAKE_DISCOUNT_RULE_TOKENS and not any(tok in p for tok in ("以美团实时结算为准", "实时结算", "暂无"))
        ]
        return "；".join(kept)
    parts = [p.strip() for p in re.split(r"[;；,，|·/]+", text) if p.strip()]
    kept: list[str] = []
    for p in parts:
        if p in _FAKE_DISCOUNT_RULE_TOKENS:
            continue
        if any(tok in p for tok in ("以美团实时结算为准", "实时结算", "暂无")):
            continue
        # 若只是纯文字“神券/满减”且不含任何数字，视为假满减标签，交由 supportsShenquan 字段独立表达
        if not re.search(r"\d", p) and any(k in p for k in ("神券", "满减", "红包", "券")):
            continue
        kept.append(p)
    return "；".join(kept)


_PORTION_ATTR_NAMES: set[str] = {"份量", "分量", "规格", "大小", "数量", "套餐", "人数", "规格选择"}


def _clean_spec_label(label: Any) -> str:
    if isinstance(label, dict):
        raw_text = str(label.get("value") or label.get("name") or label.get("label") or "").strip()
    else:
        raw_text = str(label or "").strip()
    if not raw_text:
        return ""
    # 剥离仅由外层一对括号包裹的标签，如 "(3片)" -> "3片"
    m_wrap = re.fullmatch(r"[（(]\s*([^()（）]+?)\s*[)）]", raw_text)
    if m_wrap:
        raw_text = m_wrap.group(1).strip()
    # 消除如「1串(1串)」「1人份（1人份）」的重复括号后缀
    m = re.fullmatch(r"(.+?)\s*[（(]\s*(.+?)\s*[)）]", raw_text)
    if m and m.group(1).strip().lower() == m.group(2).strip().lower():
        return m.group(1).strip()
    return raw_text


def _normalize_menu_specs(raw_specs: dict[str, Any] | None) -> dict[str, Any] | None:
    """归一化商品规格：清洗 SKU 重复括号后缀与 dict 格式值，并剔除已被 SKU 覆盖的重复份量/规格 attrs 组。"""
    if not isinstance(raw_specs, dict):
        return None
    raw_skus = raw_specs.get("skus")
    raw_attrs = raw_specs.get("attrs")
    cleaned_skus: list[dict[str, Any]] = []
    sku_norms: set[str] = set()
    if isinstance(raw_skus, list):
        for sku in raw_skus:
            if not isinstance(sku, dict):
                continue
            s_copy = dict(sku)
            spec_clean = _clean_spec_label(s_copy.get("spec"))
            if spec_clean:
                s_copy["spec"] = spec_clean
                sku_norms.add(re.sub(r"\s+", "", spec_clean).lower())
            cleaned_skus.append(s_copy)

    cleaned_attrs: list[dict[str, Any]] = []
    if isinstance(raw_attrs, list):
        for grp in raw_attrs:
            if not isinstance(grp, dict):
                continue
            g_name = str(grp.get("name") or "").strip()
            raw_vals = grp.get("values") or []
            if not isinstance(raw_vals, list):
                continue
            dedup_vals: list[str] = []
            seen_v: set[str] = set()
            for v in raw_vals:
                v_clean = _clean_spec_label(v)
                v_norm = re.sub(r"\s+", "", v_clean).lower()
                if v_clean and v_norm not in seen_v:
                    dedup_vals.append(v_clean)
                    seen_v.add(v_norm)
            if not dedup_vals:
                continue
            if sku_norms:
                overlap = sum(
                    1
                    for v in dedup_vals
                    if re.sub(r"\s+", "", v).lower() in sku_norms
                    or any(re.sub(r"\s+", "", v).lower() in sn or sn in re.sub(r"\s+", "", v).lower() for sn in sku_norms if len(sn) >= 2)
                )
                # 组内选项大半已被 SKU 覆盖，或是份量/规格类且与 SKU 重叠 -> 剔除重复属性组
                if overlap >= max(1, (len(dedup_vals) + 1) // 2):
                    continue
                if g_name in _PORTION_ATTR_NAMES and overlap >= 1:
                    continue
            cleaned_attrs.append({"name": g_name or "规格", "values": dedup_vals})

    if not cleaned_skus and not cleaned_attrs:
        return None
    out: dict[str, Any] = {}
    if cleaned_skus:
        out["skus"] = cleaned_skus
    if cleaned_attrs:
        out["attrs"] = cleaned_attrs
    return out


def restaurant_data(
    restaurant: Restaurant,
    db: Session | None = None,
    image_url: str | None = None,
) -> dict[str, Any]:
    raw_discount_rule = str(getattr(restaurant, "discount_rule", "") or "").strip()
    raw_tiers = parse_json(getattr(restaurant, "discounts_json", "[]"), [])
    discount_tiers = raw_tiers if isinstance(raw_tiers, list) else []
    if not discount_tiers and raw_discount_rule:
        discount_tiers = parse_discount_tiers(raw_discount_rule)
    raw_dist = getattr(restaurant, "distance_km", None)
    distance_km = round(float(raw_dist), 2) if raw_dist is not None else None
    supports_shenquan = bool(
        getattr(restaurant, "supports_shenquan", False)
        or any(k in raw_discount_rule for k in ("神券", "天天神券", "神抢手"))
    )
    discount_rule = _clean_discount_rule(raw_discount_rule, discount_tiers)
    resolved_img: str | None = None
    if _is_valid_http_image(image_url):
        resolved_img = str(image_url).strip()
    elif _is_valid_http_image(getattr(restaurant, "image_url", "")):
        resolved_img = str(getattr(restaurant, "image_url", "")).strip()
    elif db is not None:
        menu_candidates = list(
            db.scalars(
                select(MenuItem)
                .where(
                    MenuItem.restaurant_id == restaurant.id,
                    MenuItem.is_available.is_(True),
                )
                .order_by(MenuItem.sales_count.desc())
                .limit(18)
            ).all()
        )
        real_cands = _filter_real_menu_items(menu_candidates)
        clean_cands = [m for m in real_cands if not _is_addon_noise_item(m, for_addon=False)]
        for m in (clean_cands or real_cands):
            if _is_valid_http_image(getattr(m, "image_url", "")):
                resolved_img = str(m.image_url).strip()
                break
    return {
        "id": restaurant.id,
        "name": restaurant.name,
        "description": restaurant.description,
        "rating": restaurant.rating,
        "ratingCount": restaurant.rating_count,
        "categories": parse_json(restaurant.categories_json, []),
        "address": restaurant.address,
        "deliveryFee": restaurant.delivery_fee,
        "minOrderAmount": restaurant.min_order_amount,
        "avgDeliveryTime": restaurant.avg_delivery_time,
        "distanceKm": distance_km,
        "discountRule": discount_rule,
        "discountTiers": discount_tiers,
        "supportsShenquan": supports_shenquan,
        "openingHours": restaurant.opening_hours,
        "phone": restaurant.phone,
        "isOpen": restaurant.is_open,
        "sourceType": getattr(restaurant, "source_type", "demo") or "demo",
        "imageUrl": resolved_img,
    }


def menu_data(item: MenuItem) -> dict[str, Any]:
    cat = item.category or "主食"
    cat_image_map = {
        "主食": "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=600&q=80",
        "川菜": "https://images.unsplash.com/photo-1563245372-f21724e3856d?auto=format&fit=crop&w=600&q=80",
        "面食": "https://images.unsplash.com/photo-1569718212165-3a8278d5f624?auto=format&fit=crop&w=600&q=80",
        "快餐": "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=600&q=80",
        "轻食": "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=600&q=80",
        "日料": "https://images.unsplash.com/photo-1579871494447-9811cf80d66c?auto=format&fit=crop&w=600&q=80",
        "火锅": "https://images.unsplash.com/photo-1582878826629-29b7ad1cdc43?auto=format&fit=crop&w=600&q=80",
        "饮品": "https://images.unsplash.com/photo-1556679343-c7306c1976bc?auto=format&fit=crop&w=600&q=80",
        "解腻饮品": "https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=600&q=80",
        "人气小食": "https://images.unsplash.com/photo-1576107232684-1279f390859f?auto=format&fit=crop&w=600&q=80",
    }
    stored_img = (getattr(item, "image_url", "") or "").strip()
    image_url = stored_img or cat_image_map.get(cat, "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=600&q=80")
    raw_specs = (getattr(item, "specs_json", "") or "").strip()
    parsed_specs = parse_json(raw_specs, None) if raw_specs else None
    parsed_specs = _normalize_menu_specs(parsed_specs) if isinstance(parsed_specs, dict) else None
    return {
        "id": item.id,
        "restaurantId": item.restaurant_id,
        "name": item.name,
        "description": item.description,
        "price": item.price,
        "originalPrice": item.original_price,
        "boxFee": round(max(0.0, float(getattr(item, "box_fee", 0.0) or 0.0)), 2),
        "specs": parsed_specs,
        "category": item.category,
        "spiceLevel": item.spice_level,
        "ingredients": parse_json(item.ingredients_json, []),
        "allergens": parse_json(item.allergens_json, []),
        "tags": parse_json(item.tags_json, []),
        "calories": item.calories,
        "salesCount": item.sales_count,
        "rating": item.rating,
        "stock": item.stock,
        "isAvailable": item.is_available,
        "imageUrl": image_url,
    }


def provider_data(source: ProviderSource, restaurant_count: int) -> dict[str, Any]:
    return {
        "key": source.key,
        "name": source.name,
        "status": source.status,
        "syncMode": source.sync_mode,
        "lastSyncedAt": utc_iso(source.last_synced_at) if source.last_synced_at else None,
        "lastError": source.last_error,
        "restaurantCount": restaurant_count,
        "orderRedirectEnabled": source.status == "authorized",
    }


def saved_meal_data(
    db: Session,
    saved: SavedMeal,
    *,
    restaurants_by_id: dict[str, Restaurant] | None = None,
    menu_items_by_id: dict[str, MenuItem] | None = None,
    active_items_cache: dict[str, list[MenuItem]] | None = None,
) -> dict[str, Any]:
    restaurant = (
        restaurants_by_id.get(saved.restaurant_id)
        if restaurants_by_id is not None
        else db.get(Restaurant, saved.restaurant_id)
    )
    item_ids = parse_json(saved.menu_item_ids_json, [])
    local_active_cache: dict[str, list[MenuItem]] = active_items_cache if active_items_cache is not None else {}
    menu_items: list[MenuItem] = []
    resolved_ids: list[str] = []
    unavailable_count = 0
    for item_id in item_ids:
        raw_item = (
            menu_items_by_id.get(str(item_id))
            if (menu_items_by_id is not None and item_id)
            else (db.get(MenuItem, item_id) if item_id else None)
        )
        fallback_name = raw_item.name if raw_item else ""
        fallback_price = float(raw_item.price) if raw_item else 0.0
        # Fast path when preloaded item is already a live non-placeholder SPU
        if (
            raw_item is not None
            and restaurant is not None
            and raw_item.restaurant_id == saved.restaurant_id
            and raw_item.is_available
            and not str(raw_item.id or "").startswith("mt_live_item_")
        ):
            resolved_item = raw_item
        else:
            resolved_item, _remapped = _resolve_cart_menu_item(
                db,
                str(item_id),
                restaurant,
                fallback_name=fallback_name,
                fallback_price=fallback_price,
                active_items_cache=local_active_cache,
            )
        if resolved_item and resolved_item.restaurant_id == saved.restaurant_id:
            menu_items.append(resolved_item)
            resolved_ids.append(resolved_item.id)
            if not resolved_item.is_available or resolved_item.stock < 1:
                unavailable_count += 1
        else:
            unavailable_count += 1
    current_total = round(sum(item.price for item in menu_items), 2)
    is_available = bool(restaurant and restaurant.is_open and menu_items and unavailable_count == 0 and len(menu_items) == len(item_ids))
    first_img = next((m.image_url for m in menu_items if _is_valid_http_image(getattr(m, "image_url", ""))), None)
    if not first_img and restaurant and restaurant.id in local_active_cache:
        first_img = next(
            (m.image_url for m in local_active_cache[restaurant.id] if _is_valid_http_image(getattr(m, "image_url", ""))),
            None,
        )
    rest_db_arg = None if active_items_cache is not None else db
    return {
        "id": saved.id,
        "title": saved.title,
        "occasion": saved.occasion,
        "reason": saved.reason_snapshot,
        "restaurant": restaurant_data(restaurant, db=rest_db_arg, image_url=first_img) if restaurant else None,
        "menuItemIds": resolved_ids or item_ids,
        "menuItems": [menu_data(item) for item in menu_items],
        "snapshotTotal": saved.total_price_snapshot,
        "currentTotal": current_total,
        "priceChanged": abs(current_total - saved.total_price_snapshot) >= 0.01,
        "isAvailable": is_available,
        "unavailableCount": unavailable_count,
        "createdAt": utc_iso(saved.created_at),
        "updatedAt": utc_iso(saved.updated_at),
        "deletedAt": utc_iso(saved.deleted_at) if saved.deleted_at else None,
    }


def order_provider_data(
    db: Session,
    restaurant_id: str,
    preferred_provider_key: str | None = None,
    *,
    links_by_rest: dict[str, list[ProviderRestaurantLink]] | None = None,
    sources_by_key: dict[str, ProviderSource] | None = None,
) -> tuple[ProviderSource | None, ProviderRestaurantLink | None]:
    links = (
        links_by_rest.get(restaurant_id, [])
        if links_by_rest is not None
        else db.scalars(
            select(ProviderRestaurantLink).where(ProviderRestaurantLink.restaurant_id == restaurant_id)
        ).all()
    )
    candidates = [
        (
            sources_by_key.get(link.provider_key)
            if sources_by_key is not None
            else db.get(ProviderSource, link.provider_key),
            link,
        )
        for link in links
    ]
    if preferred_provider_key:
        preferred = next(
            ((source, link) for source, link in candidates if source and source.key == preferred_provider_key),
            None,
        )
        if preferred:
            return preferred
    authorized = next(((source, link) for source, link in candidates if source and source.status == "authorized"), None)
    if authorized:
        return authorized
    meituan = next(((source, link) for source, link in candidates if source and source.key == "meituan"), None)
    return meituan or (candidates[0] if candidates else (None, None))


ORDER_DELIVERY_COPY: dict[str, tuple[int, str, str | None]] = {
    "pending_payment": (0, "完成支付后，门店才会开始处理", "提交给商家"),
    "paid": (8, "订单正在发送给商家，请稍候", "等待商家接单"),
    "accepted": (24, "商家已接单，马上开始准备餐品", "开始制作"),
    "preparing": (46, "餐品正在制作，完成后会匹配配送员", "等待取餐"),
    "ready_for_pickup": (64, "餐品已经备好，正在匹配配送员", "配送员取餐"),
    "picked_up": (78, "配送员已取餐，正在前往收货地址", "开始配送"),
    "delivering": (90, "配送员正在送往收货地址", "送达"),
    "completed": (100, "订单已经送达，祝你用餐愉快", None),
    "cancelled": (0, "订单已取消", None),
}


def order_fulfillment_data(
    db: Session,
    order: Order,
    restaurant: Restaurant | None,
    events: list[OrderEvent],
    mt_logged_in: bool | None = None,
    *,
    snapshot: OrderFulfillmentSnapshot | None = None,
    snapshot_preloaded: bool = False,
    links_by_rest: dict[str, list[ProviderRestaurantLink]] | None = None,
    sources_by_key: dict[str, ProviderSource] | None = None,
) -> dict[str, Any]:
    if not snapshot_preloaded:
        snapshot = db.scalar(select(OrderFulfillmentSnapshot).where(OrderFulfillmentSnapshot.order_id == order.id))
    source, link = order_provider_data(
        db,
        order.restaurant_id,
        snapshot.provider_key if snapshot else None,
        links_by_rest=links_by_rest,
        sources_by_key=sources_by_key,
    )
    origin = (getattr(snapshot, "fulfillment_origin", None) or "simulated") if snapshot else "simulated"
    if origin not in {"simulated", "synced_meituan", "webhook"}:
        origin = "simulated"
    is_real_order = origin in {"synced_meituan", "webhook"}

    if origin == "synced_meituan":
        mode = "platform"
        is_live = True
        tracking_mode = "live_synced"
    elif origin == "webhook":
        mode = "platform"
        is_live = True
        tracking_mode = "provider_callback"
    else:
        mode = "demo"
        is_live = False
        tracking_mode = "simulated"

    paid_event = next((event for event in events if event.status == "paid"), None)
    eta_base = paid_event.created_at if paid_event else order.updated_at
    if eta_base.tzinfo is None:
        eta_base = eta_base.replace(tzinfo=timezone.utc)
    terminal = order.status in {"completed", "cancelled", "pending_payment"}
    estimated_arrival_at = (
        None
        if terminal
        else snapshot.estimated_arrival_at
        if snapshot and snapshot.estimated_arrival_at
        else eta_base + timedelta(minutes=restaurant.avg_delivery_time if restaurant else 30)
    )
    if estimated_arrival_at and estimated_arrival_at.tzinfo is None:
        estimated_arrival_at = estimated_arrival_at.replace(tzinfo=timezone.utc)
    progress_percent, current_action, next_milestone = ORDER_DELIVERY_COPY.get(
        order.status,
        (0, "正在读取最新配送状态", None),
    )
    is_delayed = bool(estimated_arrival_at and utc_now() > estimated_arrival_at)
    rider = None
    if origin in {"synced_meituan", "webhook"}:
        if snapshot and order.status in {"picked_up", "delivering"} and any((snapshot.rider_name, snapshot.rider_vehicle, snapshot.rider_status)):
            rider = {
                "displayName": snapshot.rider_name or "平台配送员",
                "vehicle": snapshot.rider_vehicle or "平台配送",
                "status": snapshot.rider_status or current_action,
            }
    elif order.status in {"picked_up", "delivering"}:
        rider = {
            "displayName": "演示配送员",
            "vehicle": "模拟配送",
            "status": "已取餐，准备出发" if order.status == "picked_up" else "正送往收货地址",
        }

    if origin == "synced_meituan":
        notice = "订单与配送进度已从美团真实同步"
    elif origin == "webhook":
        notice = "订单与配送进度由平台实时同步"
    else:
        notice = "当前为演示体验订单，不会发起真实扣款或配送"

    tracking_url = (
        snapshot.tracking_url
        if snapshot and snapshot.tracking_url
        else link.order_url if link and (is_live or (source and source.key == "meituan")) else None
    )

    provider_key_val = source.key if source else "demo"
    is_real_meituan = bool(origin == "synced_meituan" or (origin == "webhook" and provider_key_val == "meituan"))
    return {
        "providerKey": provider_key_val,
        "providerName": source.name if source else "本地演示数据",
        "externalOrderId": snapshot.external_order_id if snapshot else None,
        "fulfillmentOrigin": origin,
        "isRealOrder": is_real_order,
        "isRealMeituan": is_real_meituan,
        "mode": mode,
        "isLive": is_live,
        "trackingMode": tracking_mode,
        "trackingUrl": tracking_url,
        "notice": notice,
        "lastSyncedAt": utc_iso(snapshot.last_synced_at) if snapshot else utc_iso(order.updated_at),
        "estimatedArrivalAt": utc_iso(estimated_arrival_at) if estimated_arrival_at else None,
        "progressPercent": progress_percent,
        "currentAction": current_action,
        "nextMilestone": next_milestone,
        "delayStatus": "delayed" if is_delayed else "on_time",
        "rider": rider,
    }


DEMO_ORDER_STAGES = [
    (0, "paid", "演示下单成功，正在通知商家接单"),
    (4, "accepted", "商家已接单"),
    (9, "preparing", "餐品正在准备中"),
    (16, "ready_for_pickup", "餐品已准备好，正在匹配配送"),
    (24, "picked_up", "配送员已取餐"),
    (28, "delivering", "配送员正在送往收货地址"),
    (42, "completed", "订单已送达"),
]


def refresh_demo_order(db: Session, order: Order) -> bool:
    if order.status in {"pending_payment", "cancelled", "completed"}:
        return False
    snapshot = db.scalar(select(OrderFulfillmentSnapshot).where(OrderFulfillmentSnapshot.order_id == order.id))
    if snapshot and getattr(snapshot, "fulfillment_origin", "simulated") in {"synced_meituan", "webhook"}:
        return False
    source, _ = order_provider_data(db, order.restaurant_id)
    if source and source.status == "authorized" and os.getenv("PROVIDER_MEITUAN_WEBHOOK_SECRET"):
        return False
    stages = DEMO_ORDER_STAGES
    paid_event = db.scalar(
        select(OrderEvent)
        .where(OrderEvent.order_id == order.id, OrderEvent.status == "paid")
        .order_by(OrderEvent.created_at)
    )
    if not paid_event:
        return False
    started_at = paid_event.created_at
    if started_at.tzinfo is None:
        started_at = started_at.replace(tzinfo=timezone.utc)
    elapsed = max(0, int((utc_now() - started_at).total_seconds()))
    current_index = next((index for index, (_, value, _) in enumerate(stages) if value == order.status), 0)
    target_index = max(index for index, (seconds, _, _) in enumerate(stages) if elapsed >= seconds)
    if target_index <= current_index:
        return False
    for index in range(current_index + 1, target_index + 1):
        _, next_status, note = stages[index]
        order.status = next_status
        order.updated_at = utc_now()
        add_order_event(db, order, None, note)
    return True


def order_data(
    db: Session,
    order: Order,
    include_events: bool = False,
    mt_logged_in: bool | None = None,
    *,
    restaurant: Restaurant | None = None,
    restaurant_preloaded: bool = False,
    order_items: list[OrderItem] | None = None,
    reflection: MealReflection | None = None,
    reflection_preloaded: bool = False,
    events: list[OrderEvent] | None = None,
    snapshot: OrderFulfillmentSnapshot | None = None,
    snapshot_preloaded: bool = False,
    links_by_rest: dict[str, list[ProviderRestaurantLink]] | None = None,
    sources_by_key: dict[str, ProviderSource] | None = None,
) -> dict[str, Any]:
    if not restaurant_preloaded:
        restaurant = db.get(Restaurant, order.restaurant_id)
    rows = (
        order_items
        if order_items is not None
        else db.scalars(select(OrderItem).where(OrderItem.order_id == order.id)).all()
    )
    if not reflection_preloaded:
        reflection = db.scalar(select(MealReflection).where(MealReflection.order_id == order.id))
    events_list = (
        events
        if events is not None
        else list(db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id).order_by(OrderEvent.created_at)).all())
    )
    box_fee_val = round(float(getattr(order, "box_fee", 0.0) or 0.0), 2)
    promo_discount_val = round(float(getattr(order, "promo_discount", 0.0) or 0.0), 2)
    coupon_discount_val = round(float(getattr(order, "coupon_discount", 0.0) or 0.0), 2)
    applied_coupon_val = parse_json(getattr(order, "applied_coupon_json", None), None)
    if not isinstance(applied_coupon_val, dict):
        applied_coupon_val = None
    pre_coupon_total_val = round(
        max(0.01, float(order.subtotal or 0.0) + box_fee_val + float(order.delivery_fee or 0.0) - promo_discount_val),
        2,
    )
    fulfillment_payload = order_fulfillment_data(
        db,
        order,
        restaurant,
        events_list,
        mt_logged_in=mt_logged_in,
        snapshot=snapshot,
        snapshot_preloaded=snapshot_preloaded,
        links_by_rest=links_by_rest,
        sources_by_key=sources_by_key,
    )
    rest_source_type = str(getattr(restaurant, "source_type", "") or "unknown") if restaurant else "unknown"
    is_real_meituan_order = bool(fulfillment_payload.get("isRealMeituan"))
    is_demo_order = bool(
        not is_real_meituan_order
        and (
            fulfillment_payload.get("fulfillmentOrigin") == "simulated"
            or rest_source_type in {"demo", "mock_crawler"}
        )
    )
    data: dict[str, Any] = {
        "id": order.id,
        "restaurantId": order.restaurant_id,
        "restaurantName": restaurant.name if restaurant else "已下线店铺",
        "restaurantSourceType": rest_source_type,
        "providerKey": fulfillment_payload.get("providerKey") or "demo",
        "isRealMeituan": is_real_meituan_order,
        "isDemoOrder": is_demo_order,
        "items": [
            {
                "id": row.id,
                "menuItemId": row.menu_item_id,
                "name": row.name,
                "price": row.price,
                "quantity": row.quantity,
                "selectedSpec": str(getattr(row, "selected_spec", "") or ""),
                "selectedSkuId": str(getattr(row, "selected_sku_id", "") or ""),
                "boxFee": round(float(getattr(row, "box_fee", 0.0) or 0.0), 2),
            }
            for row in rows
        ],
        "subtotal": order.subtotal,
        "deliveryFee": order.delivery_fee,
        "boxFee": box_fee_val,
        "promoDiscount": promo_discount_val,
        "couponDiscount": coupon_discount_val,
        "appliedCoupon": applied_coupon_val,
        "preCouponTotal": pre_coupon_total_val,
        "estimatedAfterCoupon": order.total,
        "total": order.total,
        "status": order.status,
        "estimatedDeliveryTime": restaurant.avg_delivery_time if restaurant else 30,
        "address": order.address_snapshot,
        "note": order.note,
        "fulfillment": fulfillment_payload,
        "createdAt": utc_iso(order.created_at),
        "updatedAt": utc_iso(order.updated_at),
        "reflection": {
            "mood": reflection.mood,
            "tags": parse_json(reflection.tags_json, []),
            "note": reflection.note,
            "createdAt": utc_iso(reflection.created_at),
        } if reflection else None,
    }
    if include_events:
        data["events"] = [{"status": event.status, "note": event.note, "createdAt": utc_iso(event.created_at)} for event in events_list]
    return data


def add_order_event(
    db: Session,
    order: Order,
    actor_id: str | None,
    note: str = "",
    created_at: datetime | None = None,
) -> None:
    db.add(
        OrderEvent(
            id=new_id(),
            order_id=order.id,
            status=order.status,
            actor_id=actor_id,
            note=note,
            created_at=created_at or utc_now(),
        )
    )


_IGNORED_GENERIC_CATEGORIES = {"全部", "其他", "其它", "综合", "美食", "外卖", "精选外卖", "品质专送", "美团历史订单", "美团同步"}


def savings_summary_data(db: Session, user: User) -> dict[str, Any]:
    """聚合用户历史有效订单与当前手头神券，生成「我的省钱账本」汇总数据。"""
    now = utc_now()
    valid_orders = list(
        db.scalars(
            select(Order)
            .where(
                Order.customer_id == user.id,
                Order.status != "cancelled",
            )
            .order_by(Order.created_at.desc())
        ).all()
    )
    order_ids = [o.id for o in valid_orders]
    snaps_by_order: dict[str, OrderFulfillmentSnapshot] = {}
    if order_ids:
        for sn in db.scalars(
            select(OrderFulfillmentSnapshot).where(OrderFulfillmentSnapshot.order_id.in_(order_ids))
        ).all():
            snaps_by_order[sn.order_id] = sn

    def _order_is_real_meituan(ord_obj: Order) -> bool:
        sn = snaps_by_order.get(ord_obj.id)
        if not sn:
            return False
        origin = getattr(sn, "fulfillment_origin", None) or "simulated"
        return bool(origin == "synced_meituan" or (origin == "webhook" and sn.provider_key == "meituan"))

    real_orders = [o for o in valid_orders if _order_is_real_meituan(o)]
    has_real_orders = len(real_orders) > 0
    active_orders = real_orders if has_real_orders else valid_orders

    total_saved = 0.0
    total_spend = 0.0
    for ord_obj in active_orders:
        spend_val = round(max(0.0, float(ord_obj.total or 0.0)), 2)
        promo_val = round(max(0.0, float(getattr(ord_obj, "promo_discount", 0.0) or 0.0)), 2)
        cpn_val = round(max(0.0, float(getattr(ord_obj, "coupon_discount", 0.0) or 0.0)), 2)
        explicit_saved = round(promo_val + cpn_val, 2)
        gross_est = round(
            max(0.0, float(ord_obj.subtotal or 0.0))
            + max(0.0, float(getattr(ord_obj, "box_fee", 0.0) or 0.0))
            + max(0.0, float(ord_obj.delivery_fee or 0.0)),
            2,
        )
        implicit_saved = round(max(0.0, gross_est - spend_val), 2)
        total_saved += max(explicit_saved, implicit_saved)
        total_spend += spend_val

    order_count = len(active_orders)
    total_saved = round(total_saved, 2)
    total_spend = round(total_spend, 2)
    avg_meal_spend = round(total_spend / order_count, 2) if order_count > 0 else 0.0
    meal_divisor = avg_meal_spend if avg_meal_spend >= 8.0 else 15.0
    equivalent_free_meals = round(total_saved / meal_divisor, 1) if total_saved > 0 else 0.0

    bridge = get_meituan_bridge(user.id)
    mt_logged_in = bool(bridge and bridge.is_logged_in())
    raw_coupons = (
        bridge.get_synced_coupons()
        if (mt_logged_in and hasattr(bridge, "get_synced_coupons"))
        else []
    )
    annotated_coupons = _annotate_coupons_list(raw_coupons, now=now) if mt_logged_in else []
    active_coupon_count = _count_available_coupons(annotated_coupons)
    active_coupon_total_value = round(
        sum(
            max(0.0, float(c.get("amount") or 0.0)) * max(1, int(c.get("count") or 1))
            for c in annotated_coupons
        ),
        2,
    )
    max_single_coupon = round(
        max((float(c.get("amount") or 0.0) for c in annotated_coupons), default=0.0),
        2,
    )
    expiring_soon_cpn = _find_expiring_soon_coupon(annotated_coupons, now=now) if mt_logged_in else None

    return {
        "totalSaved": total_saved,
        "totalSpend": total_spend,
        "avgMealSpend": avg_meal_spend,
        "equivalentFreeMeals": equivalent_free_meals,
        "orderCount": order_count,
        "realOrderCount": len(real_orders),
        "hasRealOrders": has_real_orders,
        "dataSource": "real_meituan" if has_real_orders else ("demo_orders" if order_count > 0 else "empty"),
        "activeCouponCount": active_coupon_count,
        "activeCouponTotalValue": active_coupon_total_value,
        "maxSingleCouponAmount": max_single_coupon,
        "expiringSoonCoupon": expiring_soon_cpn,
    }


def taste_profile_data(db: Session, user: User, check_in_count: int | None = None) -> dict[str, Any]:
    preferences = parse_json(user.preferences_json, {})
    reflections = db.scalars(select(MealReflection).where(MealReflection.user_id == user.id).order_by(MealReflection.created_at.desc())).all()
    tag_counts: dict[str, int] = {}
    mood_counts: dict[str, int] = {}
    for reflection in reflections:
        mood_counts[reflection.mood] = mood_counts.get(reflection.mood, 0) + 1
        for tag in parse_json(reflection.tags_json, []):
            tag_counts[tag] = tag_counts.get(tag, 0) + 1
    raw_favs = preferences.get("favoriteCuisines", []) if isinstance(preferences, dict) else []
    favorite_cuisines = [
        str(c).strip()
        for c in (raw_favs if isinstance(raw_favs, list) else [])
        if str(c or "").strip() and str(c).strip() not in _IGNORED_GENERIC_CATEGORIES
    ]
    count = len(reflections) if check_in_count is None else int(check_in_count)
    level = 1 + min(count // 3, 4)
    level_names = ["初尝者", "寻味人", "风味收藏家", "味觉策展人", "懂吃生活家"]
    return {
        "checkInCount": count,
        "level": level,
        "levelName": level_names[level - 1],
        "nextLevelAt": level * 3 if level < 5 else None,
        "favoriteCuisines": favorite_cuisines[:8],
        "spicePreference": preferences.get("spicePreference") or preferences.get("spiceLevel") if isinstance(preferences, dict) else None,
        "budgetMax": preferences.get("budgetMax") if isinstance(preferences, dict) else None,
        "allergies": list(preferences.get("allergies") or []) if isinstance(preferences, dict) else [],
        "dislikedIngredients": list(preferences.get("dislikedIngredients") or []) if isinstance(preferences, dict) else [],
        "topTags": [key for key, _ in sorted(tag_counts.items(), key=lambda item: (-item[1], item[0]))[:4]],
        "dominantMood": max(mood_counts, key=mood_counts.get) if mood_counts else None,
        "savingsSummary": savings_summary_data(db, user),
    }


PASSPORT_STAMPS = [
    {"cuisine": "川菜", "label": "热烈川味", "description": "麻辣鲜香，把胃口彻底叫醒"},
    {"cuisine": "日料", "label": "清鲜日和", "description": "清爽细腻，收藏一份克制的鲜"},
    {"cuisine": "韩餐", "label": "韩味分享", "description": "热闹浓郁，适合和饭搭子一起吃"},
    {"cuisine": "面食", "label": "碳水故乡", "description": "一碗踏实主食，稳稳接住今天"},
    {"cuisine": "轻食", "label": "轻盈绿洲", "description": "吃得满足，也保留身体的轻快"},
    {"cuisine": "快餐", "label": "脆香解馋", "description": "炸鸡汉堡窑鸡，快节奏里的直球快乐"},
    {"cuisine": "饮品", "label": "续命微醺", "description": "奶茶咖啡甜品，把下午三点稳稳点亮"},
    {"cuisine": "火锅", "label": "热辣聚会", "description": "火锅烧烤麻辣烫，热气腾腾治愈一切"},
]

_PASSPORT_CUISINE_ALIASES: dict[str, tuple[str, ...]] = {
    "川菜": ("川菜", "湘菜", "川湘", "水煮", "毛血旺", "酸菜鱼", "冒菜", "干锅", "辣子鸡", "江湖菜"),
    "日料": ("日料", "寿司", "刺身", "日式", "丼", "拉面", "居酒屋", "鳗鱼"),
    "韩餐": ("韩餐", "韩式", "部队锅", "石锅拌饭", "年糕", "泡菜"),
    "面食": ("面食", "面", "粉", "米粉", "米线", "螺蛳粉", "饺子", "馄饨", "抄手", "包子", "粥", "主食", "米饭", "拌饭", "盖饭", "炒饭", "煲仔饭", "简餐", "卤肉饭", "木桶饭", "粤菜", "江浙菜", "本帮菜"),
    "轻食": ("轻食", "沙拉", "减脂", "健康餐", "波奇", "三明治", "低卡", "鸡胸"),
    "快餐": ("快餐", "汉堡", "炸鸡", "窑鸡", "手撕鸡", "披萨", "鸡排", "肯德基", "麦当劳", "塔斯汀", "华莱士", "烤鸭", "卤味", "便当"),
    "饮品": ("饮品", "奶茶", "咖啡", "甜品", "茶饮", "果茶", "霸王茶姬", "瑞幸", "星巴克", "喜茶", "奈雪", "蜜雪", "茶百道", "古茗", "沪上阿姨", "蛋糕", "烘焙", "面包", "糖水"),
    "火锅": ("火锅", "麻辣烫", "麻辣拌", "烧烤", "烤肉", "串串", "烤鱼", "小龙虾", "羊蝎子", "烫捞", "夜宵"),
}


def _match_passport_cuisines(categories: list[Any], fallback_name: str = "") -> set[str]:
    matched: set[str] = set()
    clean_cats = [
        str(c).strip()
        for c in (categories or [])
        if str(c or "").strip() and str(c).strip() not in _IGNORED_GENERIC_CATEGORIES
    ]
    hay = " ".join(clean_cats)
    if not hay and fallback_name:
        inferred = _infer_food_category(fallback_name)
        if inferred and inferred not in _IGNORED_GENERIC_CATEGORIES:
            clean_cats = [inferred]
            hay = f"{inferred} {fallback_name}"
    for stamp_cuisine, aliases in _PASSPORT_CUISINE_ALIASES.items():
        if stamp_cuisine in clean_cats or any(alias in hay for alias in aliases):
            matched.add(stamp_cuisine)
    return matched


def _select_user_analytics_orders(
    db: Session,
    user: User,
    *,
    since: datetime | None = None,
    until: datetime | None = None,
) -> tuple[list[Order], dict[str, Restaurant], bool]:
    """统一为风味护照与一周饭感周报筛选已完成订单，避免演示单在美团真店态下污染统计口径。"""
    stmt = select(Order).where(Order.customer_id == user.id, Order.status == "completed")
    if since is not None:
        stmt = stmt.where(Order.created_at >= since)
    if until is not None:
        stmt = stmt.where(Order.created_at < until)
    all_orders = list(db.scalars(stmt.order_by(Order.created_at)).all())
    if not all_orders:
        return [], {}, False

    order_ids = [o.id for o in all_orders]
    rest_ids = list({o.restaurant_id for o in all_orders if o.restaurant_id})
    rests_by_id = {
        r.id: r
        for r in (db.scalars(select(Restaurant).where(Restaurant.id.in_(rest_ids))).all() if rest_ids else [])
    }
    snaps_by_order = {
        sn.order_id: sn
        for sn in db.scalars(
            select(OrderFulfillmentSnapshot).where(OrderFulfillmentSnapshot.order_id.in_(order_ids))
        ).all()
    }

    def _is_real_mt(ord_obj: Order) -> bool:
        sn = snaps_by_order.get(ord_obj.id)
        if not sn:
            return False
        origin = getattr(sn, "fulfillment_origin", None) or "simulated"
        return bool(origin == "synced_meituan" or (origin == "webhook" and sn.provider_key == "meituan"))

    real_orders = [o for o in all_orders if _is_real_mt(o)]
    if real_orders:
        return real_orders, rests_by_id, True

    # 当用户已连美团且拥有真实周边门店快照时，过滤掉模拟演示单（防止「瑞幸咖啡 (演示精选)」污染真店态周报/护照）
    bridge = get_meituan_bridge(user.id)
    mt_logged_in = bool(bridge and bridge.is_logged_in())
    if mt_logged_in:
        has_live_shops = bool(
            db.scalar(
                select(func.count(Restaurant.id)).where(
                    Restaurant.source_type == "live_real",
                    Restaurant.owner_user_id == user.id,
                    Restaurant.is_open.is_(True),
                )
            )
            or 0
        )
        if has_live_shops:
            return [], rests_by_id, False

    return all_orders, rests_by_id, False


def taste_passport_data(db: Session, user: User) -> dict[str, Any]:
    completed_orders, rests_by_id, has_real_orders = _select_user_analytics_orders(db, user)
    china_timezone = timezone(timedelta(hours=8))
    local_now = utc_now().astimezone(china_timezone)
    local_week_start = (local_now - timedelta(days=local_now.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
    week_start = local_week_start.astimezone(timezone.utc)
    cuisine_orders: dict[str, list[datetime]] = {stamp["cuisine"]: [] for stamp in PASSPORT_STAMPS}
    weekly_cuisines: set[str] = set()
    for order in completed_orders:
        restaurant = rests_by_id.get(order.restaurant_id)
        categories = parse_json(restaurant.categories_json, []) if restaurant else []
        order_time = order.created_at if order.created_at.tzinfo else order.created_at.replace(tzinfo=timezone.utc)
        matched_stamps = _match_passport_cuisines(categories, restaurant.name if restaurant else "")
        for cuisine in matched_stamps:
            if cuisine in cuisine_orders:
                cuisine_orders[cuisine].append(order_time)
                if order_time >= week_start:
                    weekly_cuisines.add(cuisine)
    stamps = [
        {
            **stamp,
            "unlocked": bool(cuisine_orders[stamp["cuisine"]]),
            "orderCount": len(cuisine_orders[stamp["cuisine"]]),
            "unlockedAt": utc_iso(cuisine_orders[stamp["cuisine"]][0]) if cuisine_orders[stamp["cuisine"]] else None,
        }
        for stamp in PASSPORT_STAMPS
    ]
    unlocked_count = sum(1 for stamp in stamps if stamp["unlocked"])
    reflection_count = db.scalar(select(func.count(MealReflection.id)).where(MealReflection.user_id == user.id)) or 0
    suggested = next((stamp["cuisine"] for stamp in stamps if not stamp["unlocked"]), None)
    weekly_goal = 3
    return {
        "stamps": stamps,
        "unlockedCount": unlocked_count,
        "totalStamps": len(stamps),
        "completedOrderCount": len(completed_orders),
        "reflectionCount": int(reflection_count),
        "hasRealOrders": has_real_orders,
        "explorerPoints": unlocked_count * 100 + len(completed_orders) * 20 + int(reflection_count) * 10,
        "weeklyDistinctCount": min(len(weekly_cuisines), weekly_goal),
        "weeklyActualDistinctCount": len(weekly_cuisines),
        "weeklyGoal": weekly_goal,
        "weeklyCompleted": len(weekly_cuisines) >= weekly_goal,
        "suggestedCuisine": suggested,
    }


def weekly_taste_recap_data(db: Session, user: User, week_offset: int = 0) -> dict[str, Any]:
    china_timezone = timezone(timedelta(hours=8))
    local_now = utc_now().astimezone(china_timezone)
    current_week_start = (local_now - timedelta(days=local_now.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
    local_start = current_week_start - timedelta(weeks=week_offset)
    local_end = local_start + timedelta(days=7)
    utc_start, utc_end = local_start.astimezone(timezone.utc), local_end.astimezone(timezone.utc)
    orders, rests_by_id, has_real_orders = _select_user_analytics_orders(
        db, user, since=utc_start, until=utc_end
    )

    cuisine_counts: dict[str, int] = {}
    passport_cuisine_counts: dict[str, int] = {}
    ignored_generic_categories = _IGNORED_GENERIC_CATEGORIES
    restaurant_counts: dict[str, int] = {}
    mood_counts: dict[str, int] = {}
    tag_counts: dict[str, int] = {}
    active_days: set[str] = set()
    item_count = 0
    total_spent = 0.0
    moment_counts = {"lunch": 0, "dinner": 0, "late": 0}
    for order in orders:
        restaurant = rests_by_id.get(order.restaurant_id)
        categories = parse_json(restaurant.categories_json, []) if restaurant else []
        matched_stamps = _match_passport_cuisines(categories, restaurant.name if restaurant else "")
        for matched_stamp in matched_stamps:
            passport_cuisine_counts[matched_stamp] = passport_cuisine_counts.get(matched_stamp, 0) + 1
            cuisine_counts[matched_stamp] = cuisine_counts.get(matched_stamp, 0) + 1
        if not matched_stamps:
            matched_any_category = False
            for raw_cuisine in categories:
                cuisine = str(raw_cuisine or "").strip()
                if not cuisine or cuisine in ignored_generic_categories:
                    continue
                matched_any_category = True
                cuisine_counts[cuisine] = cuisine_counts.get(cuisine, 0) + 1
            if not matched_any_category:
                inferred = _infer_food_category(restaurant.name) if restaurant else ""
                if inferred and inferred not in ignored_generic_categories:
                    cuisine_counts[inferred] = cuisine_counts.get(inferred, 0) + 1
                else:
                    cuisine_counts["精选外卖"] = cuisine_counts.get("精选外卖", 0) + 1
        restaurant_name = restaurant.name if restaurant else "已下线店铺"
        restaurant_counts[restaurant_name] = restaurant_counts.get(restaurant_name, 0) + 1
        order_time = order.created_at if order.created_at.tzinfo else order.created_at.replace(tzinfo=timezone.utc)
        local_order_time = order_time.astimezone(china_timezone)
        active_days.add(local_order_time.date().isoformat())
        if 11 <= local_order_time.hour < 15:
            moment_counts["lunch"] += 1
        elif 17 <= local_order_time.hour < 22:
            moment_counts["dinner"] += 1
        else:
            moment_counts["late"] += 1
        total_spent += order.total
        item_count += sum(row.quantity for row in db.scalars(select(OrderItem).where(OrderItem.order_id == order.id)).all())
        reflection = db.scalar(select(MealReflection).where(MealReflection.order_id == order.id))
        if reflection:
            mood_counts[reflection.mood] = mood_counts.get(reflection.mood, 0) + 1
            for tag in parse_json(reflection.tags_json, []):
                tag_counts[tag] = tag_counts.get(tag, 0) + 1

    top_cuisine = max(cuisine_counts, key=cuisine_counts.get) if cuisine_counts else None
    top_restaurant = max(restaurant_counts, key=restaurant_counts.get) if restaurant_counts else None
    dominant_mood = max(mood_counts, key=mood_counts.get) if mood_counts else None
    top_tags = [tag for tag, _ in sorted(tag_counts.items(), key=lambda item: (-item[1], item[0]))[:3]]
    moment_key = max(moment_counts, key=moment_counts.get) if orders else None
    moment_labels = {"lunch": "午间能量站", "dinner": "晚餐仪式派", "late": "错峰觅食家"}
    available_cuisines = [stamp["cuisine"] for stamp in PASSPORT_STAMPS]
    challenge_cuisine = next(
        (cuisine for cuisine in available_cuisines if cuisine not in passport_cuisine_counts),
        top_cuisine or available_cuisines[0],
    )
    if len(cuisine_counts) >= 3:
        persona = {"title": "味觉漫游家", "summary": f"这一周走过 {len(cuisine_counts)} 种风味，你没有把胃口困在熟悉答案里。"}
    elif len(orders) >= 3 and top_cuisine:
        persona = {"title": f"{top_cuisine}坚定派", "summary": f"这一周你把喜欢投给了 {top_cuisine}，稳定的偏爱也很有力量。"}
    elif orders:
        persona = {"title": "认真吃饭的人", "summary": "哪怕生活很忙，你仍然为自己留出了好好吃饭的时刻。"}
    else:
        persona = {"title": "等待开席的探索者", "summary": "这一周的味觉页面还是空白，下一餐可以从一个新选择开始。"}
    label = f"{local_start.month}月{local_start.day}日—{(local_end - timedelta(days=1)).month}月{(local_end - timedelta(days=1)).day}日"
    challenge = {
        "cuisine": challenge_cuisine,
        "title": f"下一周，去遇见一次{challenge_cuisine}",
        "description": "让熟悉之外的味道，为普通的一天留下一点新鲜记忆。",
        "prompt": f"帮我完成下周饭感任务：想尝试一次{challenge_cuisine}，请结合我的口味推荐一餐",
    }
    share_text = None if not orders else f"我的林小呆一周饭感：{persona['title']}。这一周认真吃了 {len(orders)} 餐，走过 {len(cuisine_counts)} 种风味。下周想去遇见一次{challenge_cuisine}。"
    return {
        "weekOffset": week_offset,
        "period": {"start": utc_iso(utc_start), "end": utc_iso(utc_end), "label": label},
        "hasData": bool(orders),
        "hasRealOrders": has_real_orders,
        "orderCount": len(orders),
        "itemCount": item_count,
        "totalSpent": round(total_spent, 2),
        "averageOrderValue": round(total_spent / len(orders), 2) if orders else 0,
        "activeDays": len(active_days),
        "distinctCuisineCount": len(cuisine_counts),
        "topCuisine": top_cuisine,
        "topRestaurant": top_restaurant,
        "dominantMood": dominant_mood,
        "topTags": top_tags,
        "mealMoment": {"key": moment_key, "label": moment_labels[moment_key]} if moment_key else None,
        "persona": persona,
        "challenge": challenge,
        "shareText": share_text,
    }


def dining_room_data(db: Session, room: DiningRoom, user: User) -> dict[str, Any]:
    candidates = parse_json(room.candidates_json, [])
    members = db.scalars(select(DiningRoomMember).where(DiningRoomMember.room_id == room.id).order_by(DiningRoomMember.joined_at)).all()
    votes = db.scalars(select(DiningRoomVote).where(DiningRoomVote.room_id == room.id)).all()
    counts = [0 for _ in candidates]
    for vote in votes:
        if 0 <= vote.candidate_index < len(counts):
            counts[vote.candidate_index] += 1
    my_vote = next((vote.candidate_index for vote in votes if vote.user_id == user.id), None)
    participant_data = []
    for member in members:
        member_user = db.get(User, member.user_id)
        participant_data.append({
            "id": member.user_id,
            "name": member_user.name if member_user else "饭搭子",
            "isHost": member.user_id == room.host_id,
            "hasVoted": any(vote.user_id == member.user_id for vote in votes),
        })
    candidate_data = []
    for index, candidate in enumerate(candidates):
        candidate_data.append({**candidate, "votes": counts[index], "index": index})
    leaders = [index for index, count in enumerate(counts) if count == max(counts, default=0) and count > 0]
    decided_index = getattr(room, "decided_index", None)
    if decided_index is not None and 0 <= decided_index < len(candidates):
        consensus_index = decided_index
    else:
        consensus_index = leaders[0] if len(leaders) == 1 else None
    return {
        "id": room.id,
        "code": room.code,
        "title": room.title,
        "status": "expired" if dining_room_expired(room) else room.status,
        "isHost": room.host_id == user.id,
        "participants": participant_data,
        "candidates": candidate_data,
        "myVote": my_vote,
        "totalVotes": len(votes),
        "consensusIndex": consensus_index,
        "decidedIndex": decided_index,
        "decisionNote": str(getattr(room, "decision_note", "") or ""),
        "createdAt": utc_iso(room.created_at),
        "expiresAt": utc_iso(room.expires_at),
    }


def unique_room_code(db: Session) -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    for _ in range(12):
        code = "".join(secrets.choice(alphabet) for _ in range(6))
        if not db.scalar(select(DiningRoom.id).where(DiningRoom.code == code)):
            return code
    raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "暂时无法创建选餐房，请稍后再试")


def dining_room_expired(room: DiningRoom) -> bool:
    now = utc_now()
    expires_at = room.expires_at
    if expires_at.tzinfo is None:
        now = now.replace(tzinfo=None)
    return expires_at < now


def utc_iso(value: datetime) -> str:
    """Serialize SQLite's naive UTC datetimes consistently for browser clients."""
    return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).astimezone(timezone.utc).isoformat()


def _ensure_demo_user(db: Session) -> User:
    """始终确保演示消费者账号 `demo@linxiaodai.com` 存在（即使其他用户已先注册）。"""
    demo_user = db.scalar(select(User).where(User.email == "demo@linxiaodai.com"))
    if demo_user:
        if demo_user.role != "customer":
            demo_user.role = "customer"
        return demo_user

    demo_id = "customer-demo" if not db.get(User, "customer-demo") else new_id()
    demo_user = User(
        id=demo_id,
        name="林小呆用户",
        email="demo@linxiaodai.com",
        password_hash=hash_password("demo123"),
        role="customer",
        preferences_json=json_value(
            {
                "spiceLevel": "medium",
                "allergies": [],
                "dislikedIngredients": [],
                "budgetMin": 10,
                "budgetMax": 20,
                "favoriteCuisines": ["川菜", "日料"],
            }
        ),
    )
    db.add(demo_user)
    db.flush()
    return demo_user


def seed_database() -> None:
    with SessionLocal.begin() as db:
        _ensure_demo_user(db)

        catalog_owner = db.scalar(select(User).where(User.email == "catalog@internal.linxiaodai"))
        if not catalog_owner:
            catalog_id = "catalog-demo" if not db.get(User, "catalog-demo") else new_id()
            catalog_owner = User(
                id=catalog_id,
                name="演示商品目录",
                email="catalog@internal.linxiaodai",
                password_hash=hash_password("demo123"),
                role="system",
                preferences_json="{}",
            )
            db.add(catalog_owner)
            db.flush()

        if db.get(Restaurant, "r-sichuan"):
            return

        restaurants = [
            Restaurant(id="r-sichuan", owner_id=catalog_owner.id, name="蜀香小馆", description="川味家常菜，麻辣鲜香，适合想吃辣的一餐。", rating=4.8, rating_count=2356, categories_json=json_value(["川菜", "中餐", "辣味"]), address="朝阳区建国路 88 号", delivery_fee=5, min_order_amount=25, avg_delivery_time=28, opening_hours="10:00-22:00", phone="010-10000001"),
            Restaurant(id="r-japanese", name="樱花日料", description="寿司、鳗鱼饭和日式拉面，口味清爽。", rating=4.7, rating_count=1823, categories_json=json_value(["日料", "海鲜", "清淡"]), address="朝阳区光华路 50 号", delivery_fee=8, min_order_amount=35, avg_delivery_time=35, opening_hours="11:00-21:30", phone="010-10000002"),
            Restaurant(id="r-korean", name="韩式炸鸡屋", description="酥脆炸鸡和拌饭，适合多人分享。", rating=4.5, rating_count=1205, categories_json=json_value(["韩餐", "快餐", "炸鸡"]), address="朝阳区望京街 10 号", delivery_fee=4, min_order_amount=20, avg_delivery_time=25, opening_hours="10:30-23:00", phone="010-10000003"),
            Restaurant(id="r-noodle", name="老北京面馆", description="炸酱面、打卤面和家常小菜，实惠快送。", rating=4.4, rating_count=3156, categories_json=json_value(["面食", "中餐", "快餐"]), address="东城区鼓楼大街 25 号", delivery_fee=3, min_order_amount=15, avg_delivery_time=20, opening_hours="08:00-21:00", phone="010-10000004"),
            Restaurant(id="r-light", name="轻食主义", description="沙拉、三明治和低卡餐，适合想吃轻一点。", rating=4.3, rating_count=756, categories_json=json_value(["轻食", "沙拉", "健康"]), address="朝阳区国贸三期 B1", delivery_fee=5, min_order_amount=25, avg_delivery_time=22, opening_hours="09:00-20:00", phone="010-10000008"),
        ]
        for r in restaurants:
            if not db.get(Restaurant, r.id):
                db.add(r)
        db.flush()

        seed_items = [
            MenuItem(id="m-mapo", restaurant_id="r-sichuan", name="麻婆豆腐", description="麻辣下饭，豆腐嫩滑。", price=22, original_price=28, category="主菜", spice_level="hot", ingredients_json=json_value(["豆腐", "牛肉末", "花椒", "辣椒"]), tags_json=json_value(["招牌", "下饭"]), calories=280, sales_count=1800, rating=4.7, stock=80),
            MenuItem(id="m-kungpao", restaurant_id="r-sichuan", name="宫保鸡丁", description="经典川菜，酸甜微辣。", price=32, category="主菜", spice_level="medium", ingredients_json=json_value(["鸡肉", "花生", "干辣椒"]), allergens_json=json_value(["花生"]), tags_json=json_value(["经典", "人气"]), calories=420, sales_count=2100, rating=4.7, stock=60),
            MenuItem(id="m-salmon", restaurant_id="r-japanese", name="三文鱼寿司拼盘", description="新鲜寿司拼盘，清爽不腻。", price=58, category="寿司", spice_level="none", ingredients_json=json_value(["三文鱼", "米饭", "海苔"]), allergens_json=json_value(["鱼"]), tags_json=json_value(["清爽", "日料"]), calories=360, sales_count=1200, rating=4.8, stock=30),
            MenuItem(id="m-unagi", restaurant_id="r-japanese", name="蒲烧鳗鱼饭", description="甜咸酱汁，米饭饱满。", price=52, category="主食", spice_level="none", ingredients_json=json_value(["鳗鱼", "米饭", "照烧汁"]), allergens_json=json_value(["鱼"]), tags_json=json_value(["招牌", "饱腹"]), calories=550, sales_count=890, rating=4.7, stock=25),
            MenuItem(id="m-chicken", restaurant_id="r-korean", name="甜辣酱炸鸡", description="外酥里嫩，甜辣开胃。", price=42, category="炸鸡", spice_level="medium", ingredients_json=json_value(["鸡肉", "韩式辣酱", "蜂蜜"]), tags_json=json_value(["人气", "分享"]), calories=680, sales_count=2100, rating=4.7, stock=40),
            MenuItem(id="m-bibimbap", restaurant_id="r-korean", name="韩式拌饭", description="蔬菜丰富，营养均衡。", price=28, category="主食", spice_level="mild", ingredients_json=json_value(["米饭", "牛肉", "蔬菜", "鸡蛋"]), allergens_json=json_value(["鸡蛋"]), tags_json=json_value(["营养", "快餐"]), calories=480, sales_count=670, rating=4.4, stock=50),
            MenuItem(id="m-zhajiang", restaurant_id="r-noodle", name="老北京炸酱面", description="地道京味，酱香浓郁。", price=18, category="主食", spice_level="none", ingredients_json=json_value(["面条", "猪肉末", "黄酱", "黄瓜"]), tags_json=json_value(["实惠", "快送"]), calories=450, sales_count=3200, rating=4.5, stock=100),
            MenuItem(id="m-caesar", restaurant_id="r-light", name="凯撒鸡胸沙拉", description="高蛋白低负担，适合工作餐。", price=32, category="沙拉", spice_level="none", ingredients_json=json_value(["生菜", "鸡胸肉", "面包丁", "凯撒酱"]), allergens_json=json_value(["乳制品"]), tags_json=json_value(["低卡", "健康"]), calories=280, sales_count=780, rating=4.3, stock=35),
        ]
        for item in seed_items:
            if not db.get(MenuItem, item.id):
                db.add(item)


def sync_meituan_items_to_db(
    db: Session,
    items: list[dict[str, Any]],
    owner_user_id: str | None = None,
    location_key: str | None = None,
) -> list[str]:
    if not items:
        return []
    now = utc_now()
    resolved_loc_key = (location_key or "").strip()
    if not resolved_loc_key and owner_user_id:
        try:
            resolved_loc_key = _bridge_location_key(get_meituan_bridge(owner_user_id))
        except Exception:
            resolved_loc_key = ""

    meituan_source = db.get(ProviderSource, "meituan")
    has_webhook = bool(os.getenv("PROVIDER_MEITUAN_WEBHOOK_SECRET"))
    if not meituan_source:
        meituan_source = ProviderSource(
            key="meituan",
            name="美团外卖",
            status="authorized" if has_webhook else "demo",
            sync_mode="live_crawler",
            last_synced_at=now,
        )
        db.add(meituan_source)
    else:
        meituan_source.last_synced_at = now

    synced_rest_ids: list[str] = []
    for m_item in items:
        raw_rest_id = str(m_item.get("restaurant_id") or "")
        if not raw_rest_id or m_item.get("is_synthetic") or raw_rest_id.startswith("mt_rest_dyn_"):
            continue

        rest_id, item_id = _namespace_live_item(m_item, owner_user_id)
        is_live_real = rest_id.startswith("mt_live_")
        source_type = "live_real" if is_live_real else ("mock_crawler" if rest_id.startswith("mt_rest_") or m_item.get("is_demo") else "demo")
        rest_owner = owner_user_id if is_live_real else None
        expires_at = (now + timedelta(hours=12)) if is_live_real else None
        item_loc_key = (
            str(m_item.get("location_key") or m_item.get("locationKey") or resolved_loc_key or "").strip()
            if is_live_real
            else None
        ) or None

        raw_cats = m_item.get("categories")
        if isinstance(raw_cats, list) and raw_cats:
            categories = [str(c) for c in raw_cats if c]
        else:
            categories = [str(m_item.get("category") or "主食")]
        address = str(m_item.get("address") or "").strip() or f"美团外卖商家 (距你 {m_item.get('distance_km', 1.5)}km)"
        raw_dist = m_item.get("distance_km")
        try:
            distance_km = round(float(raw_dist), 2) if raw_dist is not None else None
        except (TypeError, ValueError):
            distance_km = None
        discount_rule = str(m_item.get("discount_rule") or "").strip()[:255]
        raw_tiers = m_item.get("discount_tiers")
        discount_tiers = (
            raw_tiers
            if isinstance(raw_tiers, list) and raw_tiers
            else parse_discount_tiers(discount_rule)
        )
        discounts_json = json_value(discount_tiers)
        raw_tags = m_item.get("tags") or []
        tags_joined = " ".join(str(t) for t in raw_tags) if isinstance(raw_tags, list) else str(raw_tags)
        supports_shenquan = bool(
            m_item.get("supports_shenquan")
            or m_item.get("supportsShenquan")
            or any(k in discount_rule for k in ("神券", "天天神券", "神抢手"))
            or any(k in tags_joined for k in ("神券", "天天神券", "神抢手"))
        )

        raw_rest_img = str(m_item.get("restaurant_image_url") or m_item.get("image_url") or "").strip()
        if not _is_valid_http_image(raw_rest_img):
            raw_previews_for_img = m_item.get("preview_items")
            if isinstance(raw_previews_for_img, list):
                for _pe in raw_previews_for_img:
                    if isinstance(_pe, dict) and _is_valid_http_image(_pe.get("image_url")):
                        raw_rest_img = str(_pe.get("image_url")).strip()
                        break
        rest_img_val = raw_rest_img if _is_valid_http_image(raw_rest_img) else ""

        restaurant = db.get(Restaurant, rest_id)
        if not restaurant:
            restaurant = Restaurant(
                id=rest_id,
                name=m_item["restaurant_name"],
                description=m_item.get("description", ""),
                rating=float(m_item.get("rating", 4.8)),
                rating_count=999,
                categories_json=json_value(categories),
                address=address,
                delivery_fee=float(m_item.get("delivery_fee", 2.5)),
                min_order_amount=float(m_item.get("min_order_amount", 15.0)),
                avg_delivery_time=int(m_item.get("avg_delivery_time", 25)),
                distance_km=distance_km,
                discount_rule=discount_rule,
                discounts_json=discounts_json,
                supports_shenquan=supports_shenquan,
                image_url=rest_img_val,
                opening_hours="00:00-23:59",
                phone="",
                is_open=True,
                source_type=source_type,
                owner_user_id=rest_owner,
                location_key=item_loc_key,
                expires_at=expires_at,
            )
            db.add(restaurant)
            db.flush()
        else:
            restaurant.name = m_item["restaurant_name"]
            if m_item.get("description"):
                restaurant.description = str(m_item["description"])
            restaurant.address = address
            restaurant.categories_json = json_value(categories)
            restaurant.rating = float(m_item.get("rating", restaurant.rating))
            restaurant.delivery_fee = float(m_item.get("delivery_fee", restaurant.delivery_fee))
            restaurant.min_order_amount = float(m_item.get("min_order_amount", restaurant.min_order_amount))
            restaurant.avg_delivery_time = int(m_item.get("avg_delivery_time", restaurant.avg_delivery_time))
            if distance_km is not None:
                restaurant.distance_km = distance_km
            if discount_rule:
                restaurant.discount_rule = discount_rule
            if discount_tiers or not (restaurant.discounts_json and restaurant.discounts_json != "[]"):
                restaurant.discounts_json = discounts_json
            if "supports_shenquan" in m_item or "supportsShenquan" in m_item or supports_shenquan:
                restaurant.supports_shenquan = supports_shenquan
            if rest_img_val:
                restaurant.image_url = rest_img_val
            restaurant.is_open = True
            restaurant.source_type = source_type
            restaurant.owner_user_id = rest_owner
            if item_loc_key:
                restaurant.location_key = item_loc_key
            restaurant.expires_at = expires_at

        # If this live shop already has a freshly loaded full real menu (mt_spu_*),
        # keep those real SPUs intact instead of re-activating preview placeholders.
        has_active_full_menu = False
        if is_live_real:
            has_active_full_menu = (
                db.scalar(
                    select(MenuItem.id).where(
                        MenuItem.restaurant_id == rest_id,
                        MenuItem.is_available.is_(True),
                        MenuItem.id.notlike("mt_live_item_%"),
                        MenuItem.id.notlike("%_-100"),
                    ).limit(1)
                )
                is not None
            )

        if not has_active_full_menu:
            raw_previews = m_item.get("preview_items")
            preview_entries: list[dict[str, Any]] = (
                [p for p in raw_previews if isinstance(p, dict) and p.get("name")]
                if isinstance(raw_previews, list) and raw_previews
                else [
                    {
                        "id": item_id,
                        "name": m_item["name"],
                        "price": float(m_item["price"]),
                        "original_price": m_item.get("original_price"),
                        "image_url": m_item.get("image_url") or "",
                        "spice_level": m_item.get("spice_level") or "none",
                    }
                ]
            )
            tag = _user_namespace_tag(owner_user_id) if (owner_user_id and is_live_real) else ""
            item_prefix = f"mt_live_item_{tag}_" if tag else "mt_live_item_"

            for p_idx, p_entry in enumerate(preview_entries[:3]):
                raw_pid = str(p_entry.get("id") or (item_id if p_idx == 0 else f"{item_id}_p{p_idx}"))
                if p_idx == 0:
                    pid = item_id
                elif tag and raw_pid.startswith("mt_live_item_") and not raw_pid.startswith(item_prefix):
                    pid = f"{item_prefix}{raw_pid[len('mt_live_item_'):]}"
                else:
                    pid = raw_pid
                if len(pid) > 120:
                    pid = f"{item_prefix}{hashlib.md5(pid.encode('utf-8')).hexdigest()[:16]}"

                p_orig = float(p_entry["original_price"]) if p_entry.get("original_price") is not None else None
                p_price = float(p_entry.get("price") or m_item["price"])
                p_box_fee = round(max(0.0, float(p_entry.get("box_fee") if p_entry.get("box_fee") is not None else (m_item.get("box_fee") or 0.0))), 2)
                p_specs = p_entry.get("specs") if isinstance(p_entry.get("specs"), dict) else (m_item.get("specs") if isinstance(m_item.get("specs"), dict) else None)
                p_specs_json = json_value(p_specs) if isinstance(p_specs, dict) else ""
                p_img = str(p_entry.get("image_url") or m_item.get("image_url") or "")
                p_spice = str(p_entry.get("spice_level") or m_item.get("spice_level") or "none")
                p_sales = max(1, int(m_item.get("sales_count", 100)) - p_idx)

                menu_item = db.get(MenuItem, pid)
                if not menu_item:
                    menu_item = MenuItem(
                        id=pid,
                        restaurant_id=rest_id,
                        name=str(p_entry["name"]).strip(),
                        description=m_item.get("description", ""),
                        price=p_price,
                        original_price=p_orig,
                        box_fee=p_box_fee,
                        specs_json=p_specs_json,
                        category=m_item.get("category") or "主食",
                        spice_level=p_spice,
                        ingredients_json="[]",
                        allergens_json="[]",
                        tags_json=json_value(m_item.get("tags") or []),
                        calories=0,
                        sales_count=p_sales,
                        rating=float(m_item.get("rating", 4.8)),
                        stock=99,
                        is_available=True,
                        image_url=p_img,
                    )
                    db.add(menu_item)
                    db.flush()
                else:
                    menu_item.name = str(p_entry["name"]).strip()
                    menu_item.description = str(m_item.get("description", menu_item.description or ""))
                    menu_item.price = p_price
                    menu_item.original_price = p_orig
                    menu_item.box_fee = p_box_fee
                    if p_specs_json:
                        menu_item.specs_json = p_specs_json
                    menu_item.category = str(m_item.get("category") or menu_item.category or "主食")
                    menu_item.spice_level = p_spice or menu_item.spice_level or "none"
                    menu_item.tags_json = json_value(m_item.get("tags") or parse_json(menu_item.tags_json, []))
                    menu_item.sales_count = p_sales
                    menu_item.rating = float(m_item.get("rating", menu_item.rating or 4.8))
                    menu_item.is_available = True
                    if p_img:
                        menu_item.image_url = p_img
                    if menu_item.stock <= 0:
                        menu_item.stock = 99

        order_url = (m_item.get("provider") or {}).get("orderUrl")
        url_type = infer_url_type(order_url, m_item.get("url_type"))
        external_poi_id = str(m_item.get("external_poi_id") or "").strip()
        link = db.scalar(
            select(ProviderRestaurantLink).where(
                ProviderRestaurantLink.provider_key == "meituan",
                ProviderRestaurantLink.restaurant_id == rest_id,
            )
        )
        if not link:
            db.add(
                ProviderRestaurantLink(
                    id=new_id(),
                    provider_key="meituan",
                    restaurant_id=rest_id,
                    external_restaurant_id=external_poi_id,
                    order_url=order_url,
                    url_type=url_type,
                    last_synced_at=now,
                )
            )
            db.flush()
        else:
            link.external_restaurant_id = external_poi_id
            if order_url:
                link.order_url = order_url
            link.url_type = url_type
            link.last_synced_at = now

        if rest_id not in synced_rest_ids:
            synced_rest_ids.append(rest_id)
    db.flush()
    return synced_rest_ids


SHOP_COMPLEMENT_ITEMS: list[tuple[str, str, float, str, str, str]] = [
    ("side_1", "招牌脆薯 / 小吃拼盘", 9.9, "人气小食", "现炸外酥里嫩，搭配主餐刚刚好", "https://images.unsplash.com/photo-1576107232684-1279f390859f?auto=format&fit=crop&w=600&q=80"),
    ("side_2", "溏心卤蛋 / 秘制加料", 3.5, "人气小食", "入味软嫩，加一份更满足", "https://images.unsplash.com/photo-1582169296194-e4d644c48063?auto=format&fit=crop&w=600&q=80"),
    ("drink_1", "冰镇鲜柠茶 (大杯)", 7.9, "解腻饮品", "清爽解腻，门店现调冷饮", "https://images.unsplash.com/photo-1556679343-c7306c1976bc?auto=format&fit=crop&w=600&q=80"),
    ("drink_2", "无糖乌龙茶 / 气泡可乐", 4.5, "解腻饮品", "冰爽畅饮，点餐热门搭配", "https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=600&q=80"),
]


def ensure_shop_menu_items(db: Session, restaurant: Restaurant) -> None:
    if (getattr(restaurant, "source_type", "demo") or "demo") not in {"demo", "mock_crawler"}:
        return
    if restaurant.id.startswith(("mt_live_", "mt_order_rest_", "mt_rest_dyn_")):
        return
    existing_items = db.scalars(
        select(MenuItem).where(MenuItem.restaurant_id == restaurant.id, MenuItem.is_available.is_(True))
    ).all()
    if len(existing_items) >= 3:
        return

    cats_str = " ".join(parse_json(restaurant.categories_json, []) + [restaurant.name])
    if any(k in cats_str for k in ("饮品", "咖啡", "茶", "喜茶", "瑞幸", "蜜雪")):
        complements = [
            ("drink_pastry", "法式可颂 / 提拉米苏小蛋糕", 12.9, "烘焙甜点", "外酥里软，搭配咖啡果茶绝配", "https://images.unsplash.com/photo-1555507036-ab1f4038808a?auto=format&fit=crop&w=600&q=80"),
            ("drink_top", "黑糖波波 / 脆波波加料", 3.0, "灵魂小料", "Q弹爽滑，口感加倍", "https://images.unsplash.com/photo-1556679343-c7306c1976bc?auto=format&fit=crop&w=600&q=80"),
            ("drink_alt", "冰萃美式 / 茉莉绿茶 (大杯)", 9.9, "清爽茶饮", "零糖轻负担，冰爽解渴", "https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=600&q=80"),
        ]
    elif any(k in cats_str for k in ("日料", "寿司")):
        complements = [
            ("jp_miso", "鲜浓海带豆腐味噌汤", 6.0, "暖胃汤品", "日式白味噌现煮，鲜甜暖胃", "https://images.unsplash.com/photo-1547592166-23ac45744acd?auto=format&fit=crop&w=600&q=80"),
            ("jp_side", "日式芥末章鱼 / 盐煮毛豆", 9.9, "精致前菜", "清爽开胃，日料经典搭配", "https://images.unsplash.com/photo-1579871494447-9811cf80d66c?auto=format&fit=crop&w=600&q=80"),
            ("jp_tea", "无糖玄米茶 (冰/热)", 5.5, "解腻饮品", "烘焙米香浓郁，清新解腻", "https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=600&q=80"),
        ]
    elif any(k in cats_str for k in ("轻食", "沙拉")):
        complements = [
            ("salad_soup", "奶油南瓜浓汤 (热)", 9.9, "暖胃汤品", "现打绵密南瓜汤，低卡饱腹", "https://images.unsplash.com/photo-1547592166-23ac45744acd?auto=format&fit=crop&w=600&q=80"),
            ("salad_egg", "低温慢煮鸡胸 / 溏心蛋加料", 7.5, "蛋白加餐", "高蛋白低脂肪，健身增肌优选", "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=600&q=80"),
            ("salad_tea", "冷泡白桃乌龙茶 (0糖)", 6.5, "清爽茶饮", "清甜桃香，0糖0脂轻负担", "https://images.unsplash.com/photo-1556679343-c7306c1976bc?auto=format&fit=crop&w=600&q=80"),
        ]
    elif any(k in cats_str for k in ("快餐", "汉堡", "塔斯汀", "麦当劳", "肯德基", "华莱士")):
        complements = [
            ("ff_fries", "金黄脆薯 + 黄金鸡块拼盘", 11.9, "人气小食", "现炸金黄酥脆，蘸番茄酱绝配", "https://images.unsplash.com/photo-1576107232684-1279f390859f?auto=format&fit=crop&w=600&q=80"),
            ("ff_wings", "香辣烤鸡翅 (2只装)", 9.9, "人气小食", "外焦里嫩，鲜辣多汁", "https://images.unsplash.com/photo-1567620832903-9fc6debc209f?auto=format&fit=crop&w=600&q=80"),
            ("ff_cola", "冰爽气泡可乐 / 鲜柠茶", 5.9, "解腻饮品", "加冰畅爽，汉堡炸鸡标配", "https://images.unsplash.com/photo-1556679343-c7306c1976bc?auto=format&fit=crop&w=600&q=80"),
        ]
    elif any(k in cats_str for k in ("面", "粉", "火锅", "冒菜", "川菜")):
        complements = [
            ("noodle_egg", "虎皮凤爪 / 吸汁大炸蛋", 5.5, "灵魂加料", "吸满浓郁汤汁，一口爆汁", "https://images.unsplash.com/photo-1582169296194-e4d644c48063?auto=format&fit=crop&w=600&q=80"),
            ("noodle_side", "爽口拍黄瓜 / 酸辣海带丝", 6.9, "解辣凉菜", "清脆酸爽，解辣开胃神器", "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=600&q=80"),
            ("noodle_drink", "冰镇酸梅汤 / 豆奶", 5.0, "解辣饮品", "冰爽解辣，重口好搭档", "https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=600&q=80"),
        ]
    else:
        complements = SHOP_COMPLEMENT_ITEMS

    for suffix, name, price, category, desc, img_url in complements:
        comp_id = f"{restaurant.id}_{suffix}"
        if not db.get(MenuItem, comp_id):
            db.add(
                MenuItem(
                    id=comp_id,
                    restaurant_id=restaurant.id,
                    name=name,
                    description=desc,
                    price=price,
                    original_price=round(price + 3.0, 2),
                    category=category,
                    spice_level="none",
                    ingredients_json="[]",
                    allergens_json="[]",
                    tags_json=json_value([category, "热门加购"]),
                    calories=0,
                    sales_count=420,
                    rating=4.8,
                    stock=99,
                    is_available=True,
                    image_url=img_url,
                )
            )
    db.flush()


def seed_provider_sources(initial_meituan: list[dict[str, Any]] | None = None) -> None:
    has_webhook = bool(os.getenv("PROVIDER_MEITUAN_WEBHOOK_SECRET"))
    with SessionLocal.begin() as db:
        source = db.get(ProviderSource, "demo")
        if not source:
            source = ProviderSource(
                key="demo",
                name="本地演示数据",
                status="demo",
                sync_mode="manual",
                last_synced_at=utc_now(),
            )
            db.add(source)
        meituan = db.get(ProviderSource, "meituan")
        if not meituan:
            meituan = ProviderSource(
                key="meituan",
                name="美团外卖",
                status="authorized" if has_webhook else "demo",
                sync_mode="live_crawler",
                last_synced_at=utc_now(),
            )
            db.add(meituan)
        else:
            meituan.status = "authorized" if has_webhook else "demo"
        db.flush()
        try:
            if initial_meituan is None:
                initial_meituan = asyncio.run(meituan_live_crawler.search_live_dishes("*", limit=30))
            if initial_meituan:
                sync_meituan_items_to_db(db, initial_meituan, owner_user_id=None)
        except Exception as exc:
            print("Warning: initial meituan sync skipped:", exc)
        restaurant_ids = db.scalars(select(Restaurant.id)).all()
        linked_demo = set(
            db.scalars(
                select(ProviderRestaurantLink.restaurant_id).where(ProviderRestaurantLink.provider_key == "demo")
            ).all()
        )
        linked_meituan = set(
            db.scalars(
                select(ProviderRestaurantLink.restaurant_id).where(ProviderRestaurantLink.provider_key == "meituan")
            ).all()
        )
        for restaurant_id in restaurant_ids:
            if restaurant_id not in linked_demo and restaurant_id not in linked_meituan:
                db.add(
                    ProviderRestaurantLink(
                        id=new_id(),
                        provider_key="demo",
                        restaurant_id=restaurant_id,
                        external_restaurant_id=restaurant_id,
                        url_type="search",
                        last_synced_at=utc_now(),
                    )
                )
        # Ensure every open demo/mock Meituan restaurant has a lush 3+ item storefront menu
        for mt_rest_id in db.scalars(
            select(ProviderRestaurantLink.restaurant_id).where(ProviderRestaurantLink.provider_key == "meituan")
        ).all():
            rest_obj = db.get(Restaurant, mt_rest_id)
            if (
                rest_obj
                and rest_obj.is_open
                and (getattr(rest_obj, "source_type", "demo") in {"demo", "mock_crawler"})
                and not rest_obj.id.startswith(("mt_live_", "mt_order_rest_", "mt_rest_dyn_"))
            ):
                ensure_shop_menu_items(db, rest_obj)


def ensure_schema_columns() -> None:
    if not DATABASE_URL.startswith("sqlite"):
        return
    with engine.begin() as conn:
        menu_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(menu_items)")).fetchall()}
        if "image_url" not in menu_cols:
            conn.execute(text("ALTER TABLE menu_items ADD COLUMN image_url TEXT DEFAULT ''"))
        if "box_fee" not in menu_cols:
            conn.execute(text("ALTER TABLE menu_items ADD COLUMN box_fee REAL DEFAULT 0.0"))
        if "specs_json" not in menu_cols:
            conn.execute(text("ALTER TABLE menu_items ADD COLUMN specs_json TEXT DEFAULT ''"))

        rest_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(restaurants)")).fetchall()}
        if "source_type" not in rest_cols:
            conn.execute(text("ALTER TABLE restaurants ADD COLUMN source_type VARCHAR(24) DEFAULT 'demo'"))
        if "owner_user_id" not in rest_cols:
            conn.execute(text("ALTER TABLE restaurants ADD COLUMN owner_user_id VARCHAR(36)"))
        if "location_key" not in rest_cols:
            conn.execute(text("ALTER TABLE restaurants ADD COLUMN location_key VARCHAR(48)"))
        if "distance_km" not in rest_cols:
            conn.execute(text("ALTER TABLE restaurants ADD COLUMN distance_km REAL"))
        if "discount_rule" not in rest_cols:
            conn.execute(text("ALTER TABLE restaurants ADD COLUMN discount_rule VARCHAR(255) DEFAULT ''"))
        if "discounts_json" not in rest_cols:
            conn.execute(text("ALTER TABLE restaurants ADD COLUMN discounts_json TEXT DEFAULT '[]'"))
        if "supports_shenquan" not in rest_cols:
            conn.execute(text("ALTER TABLE restaurants ADD COLUMN supports_shenquan BOOLEAN DEFAULT 0"))
        if "image_url" not in rest_cols:
            conn.execute(text("ALTER TABLE restaurants ADD COLUMN image_url TEXT DEFAULT ''"))
        if "expires_at" not in rest_cols:
            conn.execute(text("ALTER TABLE restaurants ADD COLUMN expires_at DATETIME"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_restaurants_source_type ON restaurants (source_type)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_restaurants_owner_user_id ON restaurants (owner_user_id)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_restaurants_location_key ON restaurants (location_key)"))

        msg_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(messages)")).fetchall()}
        if "ai_engine" not in msg_cols:
            conn.execute(text("ALTER TABLE messages ADD COLUMN ai_engine VARCHAR(32)"))
        if "ai_model" not in msg_cols:
            conn.execute(text("ALTER TABLE messages ADD COLUMN ai_model VARCHAR(120)"))
        if "blind_box_id" not in msg_cols:
            conn.execute(text("ALTER TABLE messages ADD COLUMN blind_box_id VARCHAR(64)"))
        if "fallback_reason" not in msg_cols:
            conn.execute(text("ALTER TABLE messages ADD COLUMN fallback_reason TEXT"))

        order_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(orders)")).fetchall()}
        if "box_fee" not in order_cols:
            conn.execute(text("ALTER TABLE orders ADD COLUMN box_fee FLOAT DEFAULT 0"))
        if "promo_discount" not in order_cols:
            conn.execute(text("ALTER TABLE orders ADD COLUMN promo_discount FLOAT DEFAULT 0"))
        if "coupon_discount" not in order_cols:
            conn.execute(text("ALTER TABLE orders ADD COLUMN coupon_discount FLOAT DEFAULT 0"))
        if "applied_coupon_json" not in order_cols:
            conn.execute(text("ALTER TABLE orders ADD COLUMN applied_coupon_json TEXT"))

        oi_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(order_items)")).fetchall()}
        if "selected_spec" not in oi_cols:
            conn.execute(text("ALTER TABLE order_items ADD COLUMN selected_spec VARCHAR(200) DEFAULT ''"))
        if "selected_sku_id" not in oi_cols:
            conn.execute(text("ALTER TABLE order_items ADD COLUMN selected_sku_id VARCHAR(120) DEFAULT ''"))
        if "box_fee" not in oi_cols:
            conn.execute(text("ALTER TABLE order_items ADD COLUMN box_fee FLOAT DEFAULT 0"))

        dr_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(dining_rooms)")).fetchall()}
        if "decided_index" not in dr_cols:
            conn.execute(text("ALTER TABLE dining_rooms ADD COLUMN decided_index INTEGER"))
        if "decision_note" not in dr_cols:
            conn.execute(text("ALTER TABLE dining_rooms ADD COLUMN decision_note TEXT DEFAULT ''"))

        # Idempotent cleanup: disable legacy ghost menu items (mt_spu_*_-100 / *_-100)
        conn.execute(text("UPDATE menu_items SET is_available = 0 WHERE id LIKE 'mt_spu_%_-100' OR id LIKE '%_-100'"))

        link_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(provider_restaurant_links)")).fetchall()}
        if "url_type" not in link_cols:
            conn.execute(text("ALTER TABLE provider_restaurant_links ADD COLUMN url_type VARCHAR(24) DEFAULT 'search'"))

        snap_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(order_fulfillment_snapshots)")).fetchall()}
        if "fulfillment_origin" not in snap_cols:
            conn.execute(text("ALTER TABLE order_fulfillment_snapshots ADD COLUMN fulfillment_origin VARCHAR(24) DEFAULT 'simulated'"))

        # 7 组高频查询复合索引，加速门店可见性、菜单排序、订单流、消息、反馈与履约查询
        conn.execute(text("CREATE INDEX IF NOT EXISTS idx_restaurants_vis ON restaurants (source_type, owner_user_id, is_open, location_key)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS idx_menu_items_rest_avail_sales ON menu_items (restaurant_id, is_available, sales_count DESC)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS idx_orders_cust_status_created ON orders (customer_id, status, created_at DESC)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON messages (conversation_id, created_at)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS idx_order_events_order_created ON order_events (order_id, created_at)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS idx_bb_fb_user_created ON blind_box_feedback (user_id, created_at DESC)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS idx_rec_fb_user_created ON recommendation_feedback (user_id, created_at DESC)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS idx_fulfillment_prov_ext ON order_fulfillment_snapshots (provider_key, external_order_id)"))


def cleanup_legacy_data() -> None:
    has_webhook = bool(os.getenv("PROVIDER_MEITUAN_WEBHOOK_SECRET"))
    with SessionLocal.begin() as db:
        # 1. Mark mt_rest_dyn_% as closed mock_crawler and disable their menu items
        dyn_rests = db.scalars(select(Restaurant).where(Restaurant.id.like("mt_rest_dyn_%"))).all()
        if dyn_rests:
            dyn_ids = [r.id for r in dyn_rests]
            for r in dyn_rests:
                r.is_open = False
                r.source_type = "mock_crawler"
            for item in db.scalars(select(MenuItem).where(MenuItem.restaurant_id.in_(dyn_ids))).all():
                item.is_available = False

        # 2. Mark mt_order_rest_% as closed order_history and disable their menu items
        order_rests = db.scalars(select(Restaurant).where(Restaurant.id.like("mt_order_rest_%"))).all()
        if order_rests:
            order_rest_ids = [r.id for r in order_rests]
            for r in order_rests:
                r.is_open = False
                r.source_type = "order_history"
            for item in db.scalars(select(MenuItem).where(MenuItem.restaurant_id.in_(order_rest_ids))).all():
                item.is_available = False

        # 3. Mark non-dyn mt_rest_% as mock_crawler
        mock_rests = db.scalars(
            select(Restaurant).where(
                Restaurant.id.like("mt_rest_%"),
                ~Restaurant.id.like("mt_rest_dyn_%"),
            )
        ).all()
        for r in mock_rests:
            r.source_type = "mock_crawler"

        # 4. Mark mt_live_% as live_real
        live_rests = db.scalars(select(Restaurant).where(Restaurant.id.like("mt_live_%"))).all()
        for r in live_rests:
            r.source_type = "live_real"

        # Fill any NULL/empty source_type safely
        null_source_rests = db.scalars(
            select(Restaurant).where((Restaurant.source_type.is_(None)) | (Restaurant.source_type == ""))
        ).all()
        for r in null_source_rests:
            r.source_type = "demo"

        # 5. Keep ProviderSource("meituan").status honest
        mt_source = db.get(ProviderSource, "meituan")
        if mt_source:
            mt_source.status = "authorized" if has_webhook else "demo"

        # 6. Backfill ProviderRestaurantLink.url_type
        for link in db.scalars(select(ProviderRestaurantLink)).all():
            inferred = infer_url_type(link.order_url)
            if not link.url_type or (link.url_type == "search" and inferred != "search"):
                link.url_type = inferred

        # 7. Backfill OrderFulfillmentSnapshot.fulfillment_origin
        for snap in db.scalars(select(OrderFulfillmentSnapshot)).all():
            if snap.fulfillment_origin == "webhook":
                continue
            order = db.get(Order, snap.order_id)
            note_synced = bool(order and "真实同步" in (order.note or ""))
            ext_synced = bool(snap.external_order_id and not snap.external_order_id.startswith("MT20"))
            if note_synced or ext_synced:
                snap.fulfillment_origin = "synced_meituan"
            elif not snap.fulfillment_origin:
                snap.fulfillment_origin = "simulated"

        # 8. Idempotent cleanup of ghost menu items (*_-100)
        ghost_items = db.scalars(
            select(MenuItem).where(
                MenuItem.is_available.is_(True),
                MenuItem.id.like("%_-100"),
            )
        ).all()
        for gi in ghost_items:
            gi.is_available = False

        # 9. Re-infer real food cuisines for legacy order_history shops polluted with "美团历史订单"
        polluted_rests = db.scalars(
            select(Restaurant).where(Restaurant.categories_json.like("%美团历史订单%"))
        ).all()
        for pr in polluted_rests:
            item_names = " ".join(
                str(n or "")
                for n in db.scalars(
                    select(MenuItem.name).where(MenuItem.restaurant_id == pr.id).limit(6)
                ).all()
            )
            inferred = _infer_food_category(pr.name, item_names) or "主食"
            if inferred in _IGNORED_GENERIC_CATEGORIES:
                inferred = "主食"
            pr.categories_json = json_value([inferred])
            for mi in db.scalars(
                select(MenuItem).where(MenuItem.restaurant_id == pr.id, MenuItem.category == "美团同步")
            ).all():
                mi.category = inferred


def init_db(initial_meituan: list[dict[str, Any]] | None = None) -> None:
    Base.metadata.create_all(engine)
    ensure_schema_columns()
    seed_database()
    seed_provider_sources(initial_meituan=initial_meituan)
    cleanup_legacy_data()


@asynccontextmanager
async def lifespan(_: FastAPI):
    initial_meituan: list[dict[str, Any]] | None = None
    try:
        initial_meituan = await meituan_live_crawler.search_live_dishes("*", limit=30)
    except Exception as exc:
        print("Warning: initial meituan sync skipped:", exc)
    init_db(initial_meituan=initial_meituan)
    try:
        yield
    finally:
        try:
            close_all_bridges()
        except Exception as exc:
            print("Warning: close_all_bridges failed:", exc)


app = FastAPI(title="Linxiaodai API", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
    allow_origin_regex=r"^https?://(127\.0\.0\.1|localhost|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Session-Token"],
)


def _resolve_session_token(
    cookie_token: str | None = None,
    authorization: str | None = None,
    x_session_token: str | None = None,
) -> str | None:
    """统一提取会话令牌：优先读 Web Cookie，缺省回退读 Authorization: Bearer 与 X-Session-Token（供微信小程序无 Cookie 鉴权）。"""
    if cookie_token and cookie_token.strip():
        return cookie_token.strip()
    if authorization:
        auth_val = authorization.strip()
        if auth_val.lower().startswith("bearer "):
            bearer_tok = auth_val[7:].strip()
            if bearer_tok:
                return bearer_tok
    if x_session_token and x_session_token.strip():
        return x_session_token.strip()
    return None


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def current_user(
    linxiaodai_session: str | None = Cookie(default=None),
    authorization: str | None = Header(default=None),
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    db: Session = Depends(get_db),
) -> User:
    token = _resolve_session_token(linxiaodai_session, authorization, x_session_token)
    if not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "请先登录")
    session = db.get(UserSession, token)
    expires_at = (
        session.expires_at.replace(tzinfo=timezone.utc)
        if session and session.expires_at.tzinfo is None
        else session.expires_at.astimezone(timezone.utc)
        if session
        else None
    )
    if not session or (expires_at is not None and expires_at < utc_now()):
        if session:
            with write_lock:
                stale = db.get(UserSession, token)
                if stale:
                    db.delete(stale)
                    db.commit()
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "登录已过期，请重新登录")
    user = db.get(User, session.user_id)
    if not user:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "账户不存在")
    if user.role != "customer":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "当前产品仅面向消费者")
    return user


def optional_current_user(
    linxiaodai_session: str | None = Cookie(default=None),
    authorization: str | None = Header(default=None),
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    db: Session = Depends(get_db),
) -> User | None:
    token = _resolve_session_token(linxiaodai_session, authorization, x_session_token)
    if not token:
        return None
    session = db.get(UserSession, token)
    if not session:
        return None
    expires_at = (
        session.expires_at.replace(tzinfo=timezone.utc)
        if session.expires_at.tzinfo is None
        else session.expires_at.astimezone(timezone.utc)
    )
    if expires_at < utc_now():
        with write_lock:
            stale = db.get(UserSession, token)
            if stale:
                db.delete(stale)
                db.commit()
        return None
    user = db.get(User, session.user_id)
    if not user or user.role != "customer":
        return None
    return user


class Credentials(BaseModel):
    email: str
    password: str = Field(min_length=6, max_length=128)


class Registration(Credentials):
    name: str = Field(min_length=1, max_length=80)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    conversationId: str | None = None
    requirements: dict[str, Any] | None = None
    resetRequirements: bool = False


class CartLine(BaseModel):
    menuItem: dict[str, Any]
    restaurant: dict[str, Any]
    quantity: int = Field(ge=1, le=20)
    selectedSpec: str = ""
    selectedSkuId: str = ""
    unitPrice: float | None = None
    boxFee: float | None = None


class CreateOrderRequest(BaseModel):
    items: list[CartLine] = Field(min_length=1, max_length=30)
    address: str = Field(default="默认配送地址", max_length=255)
    note: str = Field(default="", max_length=300)
    useCoupon: bool = True


class CartQuoteRequest(BaseModel):
    items: list[CartLine] = Field(min_length=1, max_length=30)
    useCoupon: bool = True


class ActionRequest(BaseModel):
    action: str
    note: str = Field(default="", max_length=300)


def _sanitize_external_http_url(url: str | None) -> str | None:
    if url is None:
        return None
    cleaned = str(url).strip()
    if not cleaned:
        return None
    parsed = urlparse(cleaned)
    if (parsed.scheme or "").lower() not in {"http", "https"} or not parsed.netloc:
        raise ValueError("外链 URL 仅支持 http:// 或 https:// 协议")
    return cleaned


class ProviderOrderCallback(BaseModel):
    status: Literal["accepted", "preparing", "ready_for_pickup", "picked_up", "delivering", "completed", "cancelled"]
    externalOrderId: str | None = Field(default=None, max_length=120)
    trackingUrl: str | None = Field(default=None, max_length=1000)
    estimatedArrivalAt: datetime | None = None
    riderName: str | None = Field(default=None, max_length=80)
    riderVehicle: str | None = Field(default=None, max_length=80)
    riderStatus: str | None = Field(default=None, max_length=120)
    note: str = Field(default="", max_length=300)
    occurredAt: datetime | None = None

    @field_validator("trackingUrl")
    @classmethod
    def _validate_tracking_url(cls, value: str | None) -> str | None:
        return _sanitize_external_http_url(value)


PROVIDER_ORDER_STATUS_RANK = {
    "paid": 0,
    "accepted": 1,
    "preparing": 2,
    "ready_for_pickup": 3,
    "picked_up": 4,
    "delivering": 5,
    "completed": 6,
}

PROVIDER_ORDER_STATUS_LABEL = {
    "accepted": "商家已接单",
    "preparing": "餐品正在准备中",
    "ready_for_pickup": "餐品已备好，等待取餐",
    "picked_up": "配送员已取餐",
    "delivering": "配送员正在送往收货地址",
    "completed": "订单已送达",
    "cancelled": "商家或平台已取消订单",
}


class BlindBoxFeedbackRequest(BaseModel):
    action: Literal["liked", "disliked", "reopened", "platform_opened"]


class MealReflectionRequest(BaseModel):
    mood: Literal["delighted", "comforted", "satisfied", "not_for_me"]
    tags: list[Literal["flavorful", "just_right", "fresh", "generous", "fast", "surprising", "reorder"]] = Field(default_factory=list, max_length=4)
    note: str = Field(default="", max_length=160)


SAVED_MEAL_OCCASIONS = {"anytime", "workday", "reward", "together", "light"}


class SaveMealRequest(BaseModel):
    restaurantId: str
    menuItemIds: list[str] = Field(min_length=1, max_length=6)
    title: str = Field(default="", max_length=80)
    occasion: str = Field(default="anytime", max_length=30)
    reason: str = Field(default="", max_length=300)
    totalPrice: float = Field(default=0, ge=0)


class UpdateSavedMealRequest(BaseModel):
    title: str | None = Field(default=None, max_length=80)
    occasion: str | None = Field(default=None, max_length=30)
    restore: bool = False


class CreateDiningRoomRequest(BaseModel):
    title: str = Field(default="今晚吃什么", max_length=80)
    requirements: dict[str, Any] = Field(default_factory=dict)


class JoinDiningRoomRequest(BaseModel):
    code: str = Field(min_length=6, max_length=8)


class DiningRoomVoteRequest(BaseModel):
    candidateIndex: int = Field(ge=0, le=2)


class DecideDiningRoomRequest(BaseModel):
    candidateIndex: int | None = Field(default=None, ge=0, le=10)
    mode: Literal["host", "ai"] = "host"


class RecommendationFeedbackRequest(BaseModel):
    restaurantId: str = Field(min_length=1, max_length=128)
    menuItemId: str | None = Field(default=None, max_length=128)
    action: Literal["liked", "disliked"]
    reason: str = Field(default="", max_length=200)


class UpdateUserProfileRequest(BaseModel):
    spicePreference: str | None = Field(default=None, max_length=32)
    spiceLevel: str | None = Field(default=None, max_length=32)
    budgetMax: float | None = Field(default=None, ge=0, le=2000)
    favoriteCuisines: list[str] | None = None
    allergies: list[str] | None = None
    dislikedIngredients: list[str] | None = None


class CravingQuizRequest(BaseModel):
    hunger: str = Field(default="normal", max_length=40)
    mood: str = Field(default="comfort", max_length=40)
    vibe: str = Field(default="savory", max_length=40)
    budgetMax: float | None = Field(default=None, ge=5, le=500)
    saveToProfile: bool = False


def extract_requirements(message: str, existing: dict[str, Any] | None = None) -> dict[str, Any]:
    req = dict(existing or {})
    clear_spice = any(phrase in message for phrase in ["口味不限", "辣度不限", "不限辣度"])
    if any(phrase in message for phrase in ["不限菜系", "菜系不限", "取消菜系限制"]):
        req.pop("cuisines", None)
    if clear_spice:
        req.pop("spiceLevel", None)
    if any(phrase in message for phrase in ["商品价", "菜品价", "配送费另算"]):
        req["budgetScope"] = "item"
    elif any(phrase in message for phrase in ["到手价", "实付", "含配送", "连配送", "算上配送"]):
        req["budgetScope"] = "delivered"
    people = re.search(r"(\d+)\s*(?:个)?人", message)
    if people:
        req["peopleCount"] = int(people.group(1))
    else:
        for word, count in {"一": 1, "两": 2, "二": 2, "三": 3, "四": 4, "五": 5}.items():
            if f"{word}个人" in message or f"{word}人" in message:
                req["peopleCount"] = count
                break
    budget = re.search(r"(\d+)\s*(?:元|块)\s*(?:以内|以下|之内|内|左右)", message)
    if budget:
        req["budget"] = {"min": 0, "max": int(budget.group(1))}
    range_budget = re.search(r"(\d+)\s*(?:-|到|至|~)\s*(\d+)\s*(?:元|块)", message)
    if range_budget:
        req["budget"] = {"min": int(range_budget.group(1)), "max": int(range_budget.group(2))}
    cuisine_map: list[tuple[str, str]] = [
        ("麻辣烫", "麻辣烫"),
        ("麻辣香锅", "麻辣烫"),
        ("盖浇饭", "盖浇饭"),
        ("猪脚饭", "猪脚饭"),
        ("东北菜", "东北菜"),
        ("螺蛳粉", "米粉"),
        ("炸酱面", "面食"),
        ("牛肉面", "面食"),
        ("重庆小面", "面食"),
        ("热干面", "面食"),
        ("刀削面", "面食"),
        ("拌面", "面食"),
        ("拉面", "面食"),
        ("面条", "面食"),
        ("面食", "面食"),
        ("川菜", "川菜"),
        ("湘菜", "湘菜"),
        ("粤菜", "粤菜"),
        ("日料", "日料"),
        ("寿司", "日料"),
        ("韩餐", "韩餐"),
        ("炸鸡", "炸鸡"),
        ("汉堡", "汉堡"),
        ("烧烤", "烧烤"),
        ("烤肉", "烧烤"),
        ("披萨", "披萨"),
        ("比萨", "披萨"),
        ("奶茶", "奶茶"),
        ("果茶", "奶茶"),
        ("咖啡", "咖啡"),
        ("米粉", "米粉"),
        ("米线", "米粉"),
        ("肠粉", "粤菜"),
        ("烧腊", "粤菜"),
        ("火锅", "火锅"),
        ("冒菜", "麻辣烫"),
        ("轻食", "轻食"),
        ("沙拉", "轻食"),
    ]
    cuisines_found: list[str] = []
    for key, value in cuisine_map:
        if key in message and value not in cuisines_found:
            cuisines_found.append(value)
    if not cuisines_found and re.search(r"(?:吃|来碗|一碗|汤|炒|小|烩|捞|干拌)面", message):
        cuisines_found.append("面食")

    if cuisines_found:
        # 新消息明确提到菜系/品类时，直接替换上一轮遗留菜系，避免多轮对话卡死在旧菜系
        req["cuisines"] = sorted(set(cuisines_found))
    elif req.get("cuisines"):
        # 若新消息提到明确食物/品牌词且与上一轮菜系无关，或明确表达换口味，则清除旧菜系
        explicit_food_token = next((tok for tok in MEITUAN_SEARCH_TOKENS if tok in message), None)
        if explicit_food_token:
            prev_cuisines = req.get("cuisines") or []
            matches_prev = any(
                explicit_food_token == c
                or any(h in explicit_food_token or explicit_food_token in h for h in CUISINE_MATCH_HINTS.get(c, (c,)))
                for c in prev_cuisines
            )
            if not matches_prev:
                req.pop("cuisines", None)
        elif any(phrase in message for phrase in ["换个", "换一家", "换别的", "吃点别的", "不想吃", "随便吃"]):
            req.pop("cuisines", None)
    if not clear_spice:
        if any(word in message for word in ["不辣", "清淡", "少油"]):
            req["spiceLevel"] = "none"
        elif any(word in message for word in ["微辣", "一点辣"]):
            req["spiceLevel"] = "mild"
        elif any(word in message for word in ["重辣", "很辣", "特辣"]):
            req["spiceLevel"] = "hot"
        elif "辣" in message:
            req["spiceLevel"] = "medium"
    avoid = set(req.get("mustAvoid", []))
    for word in ["海鲜", "鱼", "花生", "鸡蛋", "乳制品", "香菜"]:
        if f"不吃{word}" in message or f"不要{word}" in message or f"{word}过敏" in message:
            avoid.add(word)
    if avoid:
        req["mustAvoid"] = sorted(avoid)
    delivery = re.search(r"(\d+)\s*分钟", message)
    if delivery:
        req["deliveryTimeLimit"] = int(delivery.group(1))
    if any(word in message for word in ["销量", "月售", "热销", "卖得最好"]):
        req["sortBy"] = "sales"
    elif any(word in message for word in ["评分", "好评", "口碑最好"]):
        req["sortBy"] = "rating"
    elif any(word in message for word in ["最快", "尽快", "送得快"]):
        req["sortBy"] = "speed"
    elif any(word in message for word in ["性价比", "最划算", "实惠", "省钱", "便宜", "划算"]):
        req["sortBy"] = "value"
    if (
        not budget
        and not range_budget
        and not req.get("budget")
        and any(phrase in message for phrase in ["十几块", "十几元", "十来块", "二十以内", "二十块以内"])
    ):
        req["budget"] = {"min": 0, "max": 20}
        req.setdefault("budgetScope", "delivered")
    if "早餐" in message:
        req["mealTime"] = "breakfast"
    elif "午餐" in message or "中饭" in message:
        req["mealTime"] = "lunch"
    elif "晚餐" in message or "晚饭" in message:
        req["mealTime"] = "dinner"

    if any(phrase in message for phrase in ["不限平台", "随便平台", "全部平台", "取消平台限制", "不限定平台"]):
        req.pop("onlyMeituan", None)
    elif "美团" in message:
        req["onlyMeituan"] = True

    return req


MEITUAN_SEARCH_TOKENS: list[str] = sorted(
    [
        "塔斯汀", "麦当劳", "肯德基", "汉堡王", "华莱士", "必胜客", "达美乐", "瑞幸", "星巴克", "库迪",
        "喜茶", "奈雪", "霸王茶姬", "蜜雪冰城", "茶百道", "一点点", "古茗", "沪上阿姨",
        "海底捞", "杨国福", "张亮", "老乡鸡", "乡村基", "大米先生", "西贝", "太二",
        "费大厨", "紫光园", "南城香", "袁记云饺", "和府捞面", "味千拉面", "吉野家", "萨莉亚",
        "杨铭宇", "隆江猪脚饭", "猪脚饭", "黄焖鸡", "小炒肉", "酸菜鱼", "麻辣烫", "麻辣香锅",
        "螺蛳粉", "麻婆豆腐", "宫保鸡丁", "水煮鱼", "回锅肉", "炸酱面", "牛肉面", "重庆小面",
        "热干面", "刀削面", "鳗鱼饭", "卤肉饭", "煲仔饭", "盖浇饭", "咖喱饭", "石锅拌饭",
        "东北菜", "锅包肉", "面条", "米粉",
        "冒菜", "烧烤", "烤肉", "炸鸡", "汉堡", "披萨", "寿司", "拉面", "米线", "肠粉",
        "包子", "饺子", "馄饨", "锅贴", "煎饼", "手抓饼", "肉夹馍", "凉皮", "拌饭", "烧腊",
        "炒饭", "炒面", "烤鱼", "小龙虾", "火锅", "串串", "沙拉", "轻食", "三明治", "贝果",
        "奶茶", "咖啡", "果茶", "甜品", "蛋糕", "湘菜", "粤菜", "川菜", "日料", "韩餐", "面食", "快餐", "粥",
    ],
    key=len,
    reverse=True,
)

CUISINE_MATCH_HINTS: dict[str, tuple[str, ...]] = {
    "川菜": ("川菜", "川味", "麻辣", "冒菜", "火锅", "水煮", "麻婆", "宫保", "香锅"),
    "湘菜": ("湘菜", "湖南", "小炒肉", "剁椒", "农家", "费大厨"),
    "粤菜": ("粤菜", "广式", "烧腊", "肠粉", "早茶", "白切鸡", "煲仔饭", "茶餐厅", "云吞"),
    "东北菜": ("东北", "锅包肉", "铁锅炖", "饺子", "杀猪菜", "地三鲜"),
    "日料": ("日料", "日式", "寿司", "鳗鱼", "拉面", "刺身", "照烧", "寿喜烧"),
    "韩餐": ("韩餐", "韩式", "炸鸡", "拌饭", "年糕", "石锅", "部队锅"),
    "炸鸡": ("炸鸡", "鸡翅", "鸡排", "汉堡", "快餐", "肯德基", "华莱士", "塔斯汀", "德克士"),
    "汉堡": ("汉堡", "堡", "麦当劳", "肯德基", "汉堡王", "塔斯汀", "华莱士", "快餐", "薯条"),
    "披萨": ("披萨", "比萨", "必胜客", "达美乐", "意面", "西餐"),
    "麻辣烫": ("麻辣烫", "冒菜", "串串", "杨国福", "张亮", "关东煮", "香锅"),
    "烧烤": ("烧烤", "烤串", "烤肉", "撸串", "羊肉串", "烤鱼", "小龙虾", "夜宵"),
    "火锅": ("火锅", "海底捞", "毛肚", "串串", "冒菜", "小火锅"),
    "奶茶": ("奶茶", "果茶", "茶饮", "饮品", "喜茶", "奈雪", "霸王茶姬", "蜜雪冰城", "茶百道", "一点点", "古茗", "沪上阿姨", "柠檬茶"),
    "咖啡": ("咖啡", "拿铁", "美式", "瑞幸", "星巴克", "库迪", "饮品", "烘焙"),
    "盖浇饭": ("盖浇饭", "盖饭", "木桶饭", "炒饭", "快餐", "简餐", "黄焖鸡", "卤肉饭", "拌饭", "米饭"),
    "猪脚饭": ("猪脚饭", "隆江", "烧腊", "卤味", "快餐", "盖饭"),
    "面食": ("面食", "面条", "面", "拉面", "炸酱面", "小面", "刀削面", "热干面", "牛肉面", "拌面", "馄饨", "饺子"),
    "米粉": ("米粉", "米线", "螺蛳粉", "河粉", "肠粉", "桂林米粉", "酸辣粉"),
    "轻食": ("轻食", "沙拉", "健康", "低卡", "减脂", "三明治", "波奇", "鸡胸", "贝果"),
}

_SPICY_TEXT_HINTS = ("麻辣", "香辣", "重辣", "特辣", "爆辣", "酸辣", "剁椒", "红油", "藤椒", "水煮鱼", "水煮肉", "麻辣烫", "麻辣香锅", "冒菜", "川菜", "湘菜", "辣子鸡", "毛血旺")


def _extract_meituan_search_keyword(message: str, requirements: dict[str, Any]) -> str:
    text_msg = (message or "").strip()
    if text_msg:
        for token in MEITUAN_SEARCH_TOKENS:
            if token in text_msg:
                return token
    cuisines = requirements.get("cuisines") or []
    if cuisines:
        return str(cuisines[0])
    if text_msg:
        cleaned = re.sub(r"\d+\s*(?:-|到|至|~)\s*\d+\s*(?:元|块)", " ", text_msg)
        cleaned = re.sub(r"\d+\s*(?:元|块|分钟|个人|人)", " ", cleaned)
        for noise in (
            "不限平台", "随便平台", "全部平台", "不限菜系", "菜系不限", "口味不限", "辣度不限",
            "帮我推荐", "帮我找", "帮我选", "帮我点", "帮我挑", "给我挑", "给我选", "帮我", "给我",
            "我想吃", "我要吃", "想吃点", "想吃", "要吃", "来一份", "找一份", "挑一顿", "选一顿", "点一顿", "吃一顿", "吃顿好的", "吃顿",
            "推荐一下", "求推荐", "推荐", "搜一下", "搜索", "附近有没有", "有没有",
            "附近", "美团外卖", "美团", "外卖", "预算", "到手价", "券后到手", "券后", "商品价", "含配送", "配送费",
            "以内", "以下", "之内", "左右", "送到", "送达", "最快", "送得快", "尽快", "性价比", "最划算", "划算",
            "最实惠", "实惠", "最省钱", "省钱", "最省", "最值", "最便宜", "便宜", "最管饱", "管饱", "吃饱",
            "用神券", "叠神券", "叠券", "用券", "神券", "优惠券", "红包", "凑单", "卡点", "满减",
            "销量高", "销量", "热销", "热门", "人气", "评分高", "评分", "好评", "口碑",
            "不辣", "清淡", "少油", "微辣", "重辣", "特辣", "一点辣", "好吃的", "好吃", "下饭", "解馋", "开胃",
            "早餐", "午餐", "中饭", "晚餐", "晚饭", "夜宵", "今晚", "今天", "中午", "晚上", "早上", "明天",
            "现在", "待会", "等会", "加班", "工作餐", "单人餐", "双人餐", "大餐", "正餐", "打工人", "单人", "双人", "多人",
            "一个人", "两个人", "一家", "一份", "一顿", "一餐", "一点", "什么", "吃啥", "吃什么", "随便吃", "随便", "可以", "好的", "挑", "选", "的",
        ):
            cleaned = cleaned.replace(noise, " ")
        for avoid_word in ("海鲜", "鱼", "花生", "鸡蛋", "乳制品", "香菜"):
            cleaned = cleaned.replace(f"不吃{avoid_word}", " ").replace(f"不要{avoid_word}", " ").replace(f"{avoid_word}过敏", " ")
        parts = [p for p in re.findall(r"[\u4e00-\u9fa5A-Za-z]{2,8}", cleaned) if p not in {"最", "好的", "一个", "一些", "顿饭", "饭感", "任务", "完成", "结合", "口味"}]
        if parts:
            return parts[0]
    return "美食"


def _candidate_passes_requirements(
    *,
    requirements: dict[str, Any],
    item_price: float,
    delivery_fee: float,
    delivery_time: int,
    spice_level: str,
    restaurant_name: str,
    item_name: str,
    description: str,
    categories: list[str],
    item_category: str,
    ingredients: list[str],
    allergens: list[str],
    tags: list[str],
    strict_db_cuisine: bool = False,
    is_live_real: bool = False,
    box_fee: float = 0.0,
    promo_discount: float = 0.0,
    max_coupon_discount: float = 0.0,
) -> bool:
    cuisines = requirements.get("cuisines") or []
    if cuisines:
        if strict_db_cuisine:
            if not any(c in categories for c in cuisines):
                return False
        else:
            cat_pool = " ".join([*categories, item_category, restaurant_name, item_name, *tags])
            matched = False
            for c in cuisines:
                hints = CUISINE_MATCH_HINTS.get(c, (c,))
                if c in categories or any(h in cat_pool for h in hints):
                    matched = True
                    break
            if not matched:
                return False

    delivery_limit = requirements.get("deliveryTimeLimit")
    if delivery_limit and delivery_time > int(delivery_limit):
        return False

    avoided = list(requirements.get("mustAvoid") or [])
    haystack = " ".join([restaurant_name, item_name, description, *categories, *ingredients, *allergens, *tags])
    haystack_lower = haystack.lower()
    explicit_no_spicy = False
    if avoided:
        for raw_word in avoided:
            word = str(raw_word or "").strip()
            if not word:
                continue
            if word == "不辣":
                explicit_no_spicy = True
                continue
            if word.lower() in haystack_lower:
                return False

    spice = requirements.get("spiceLevel")
    wants_no_spice = spice == "none" or explicit_no_spicy
    if is_live_real:
        # 美团真实门店缺乏结构化辣度字段（多默认为 "none"）：
        # - 若用户明确要「不辣」/ avoid:["不辣"]，仅剔除明确带重辣/辣味标签的店与菜；
        # - 若用户要 mild/medium/hot，不做硬拒绝（改由排序加权把辣味店排前面），防止 100% 真实门店被误杀。
        if wants_no_spice:
            explicitly_marked_mild_free = any(tok in haystack for tok in ("不辣", "免辣", "清汤", "原味"))
            if spice_level in {"medium", "hot"}:
                return False
            if not explicitly_marked_mild_free and any(tok in haystack for tok in _SPICY_TEXT_HINTS):
                return False
    else:
        if wants_no_spice and spice_level != "none":
            return False
        if spice and spice != "none" and spice_level != spice:
            return False

    budget = requirements.get("budget")
    budget_scope = requirements.get("budgetScope", "item")
    if isinstance(budget, (int, float)) and not isinstance(budget, bool):
        budget = {"max": float(budget)}
    if isinstance(budget, dict) and budget:
        b_min = float(budget.get("min", 0) or 0)
        b_max = budget.get("max")
        safe_box = max(0.0, float(box_fee or 0.0))
        safe_promo = max(0.0, float(promo_discount or 0.0))
        safe_coupon = max(0.0, float(max_coupon_discount or 0.0))
        effective_price = round(item_price + safe_box + delivery_fee, 2) if budget_scope == "delivered" else item_price
        if effective_price < b_min:
            return False
        if b_max is not None:
            # 预留用户可用神券与满减潜在抵扣，避免原价 38 减 16 后仅 22 的神券王炸在预筛阶段被预算 30 误杀；
            # 后续进入 _evaluate_shop_coupon_combo 真实试算后再按实付价复核预算上限。
            potential_payable = round(max(0.0, effective_price - safe_promo - safe_coupon), 2)
            if potential_payable > float(b_max) + 1e-6:
                return False

    return True


def _load_recent_feedback_signals(
    db: Session,
    user_id: str | None,
    hours: int = 168,
) -> dict[str, Any]:
    """Aggregate recent (default 7d: 48h full weight, 2-7d half weight) blind-box & recommendation feedback.

    Processes events chronologically (oldest -> newest) so newer feedback overrides older opposite feedback
    at restaurant, menu-item, and normalized chain-brand levels. Uses batch IN queries to avoid N+1.
    """
    signals: dict[str, Any] = {
        "disliked_rest_ids": set(),
        "reopened_rest_ids": set(),
        "disliked_item_ids": set(),
        "liked_rest_ids": set(),
        "liked_cuisines": {},
        "disliked_brand_names": set(),
        "reopened_brand_names": set(),
        "rest_weights": {},
        "brand_weights": {},
        "item_weights": {},
    }
    if not user_id:
        return signals

    now = utc_now()
    window_hours = max(1, int(hours or 168))
    cutoff = now - timedelta(hours=window_hours)
    full_weight_cutoff = now - timedelta(hours=48)

    def _to_utc(dt: datetime | None) -> datetime:
        if dt is None:
            return now
        return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)

    bb_rows = [
        fb
        for fb in db.scalars(
            select(BlindBoxFeedback)
            .where(BlindBoxFeedback.user_id == user_id)
            .order_by(BlindBoxFeedback.created_at.desc())
            .limit(120)
        ).all()
        if _to_utc(fb.created_at) >= cutoff
    ]
    rec_fb_rows = [
        rfb
        for rfb in db.scalars(
            select(RecommendationFeedback)
            .where(RecommendationFeedback.user_id == user_id)
            .order_by(RecommendationFeedback.created_at.desc())
            .limit(120)
        ).all()
        if _to_utc(rfb.created_at) >= cutoff
    ]

    # Batch load BlindBoxRecord & Restaurant objects in 2 IN queries (zero N+1 db.get loops)
    box_ids = list({fb.box_id for fb in bb_rows if fb.box_id})
    boxes_by_id = {
        b.id: b
        for b in (
            db.scalars(select(BlindBoxRecord).where(BlindBoxRecord.id.in_(box_ids))).all()
            if box_ids
            else []
        )
    }

    parsed_box_meta: dict[str, tuple[str, str, list[str], str]] = {}
    needed_rest_ids: set[str] = {str(rfb.restaurant_id or "").strip() for rfb in rec_fb_rows if rfb.restaurant_id}
    for bid, rec_row in boxes_by_id.items():
        res_obj = parse_json(rec_row.result_json, {})
        rest_obj = res_obj.get("restaurant") if isinstance(res_obj, dict) else None
        rid = str((rest_obj or {}).get("id") or "").strip()
        rname = str((rest_obj or {}).get("name") or "").strip()
        cats = (rest_obj or {}).get("categories") if isinstance(res_obj, dict) else []
        m_items = res_obj.get("menuItems") if isinstance(res_obj, dict) else []
        first_mid = str((m_items[0] or {}).get("id") or "").strip() if isinstance(m_items, list) and m_items else ""
        parsed_box_meta[bid] = (rid, rname, list(cats or []), first_mid)
        if rid:
            needed_rest_ids.add(rid)

    needed_rest_ids.discard("")
    rests_by_id = {
        r.id: r
        for r in (
            db.scalars(select(Restaurant).where(Restaurant.id.in_(list(needed_rest_ids)))).all()
            if needed_rest_ids
            else []
        )
    }

    # Build unified chronological event stream (oldest -> newest)
    events: list[tuple[datetime, str, str, str, list[str], str, float]] = []
    for fb in bb_rows:
        meta = parsed_box_meta.get(fb.box_id)
        if not meta:
            continue
        rid, rname, cats, first_mid = meta
        if not rname and rid in rests_by_id:
            rname = rests_by_id[rid].name
        if not cats and rid in rests_by_id:
            cats = parse_json(rests_by_id[rid].categories_json, [])
        ts = _to_utc(fb.created_at)
        weight = 1.0 if ts >= full_weight_cutoff else 0.5
        events.append((ts, rid, first_mid, rname, cats, fb.action, weight))

    for rfb in rec_fb_rows:
        rid = str(rfb.restaurant_id or "").strip()
        mid = str(rfb.menu_item_id or "").strip()
        rest_obj = rests_by_id.get(rid)
        rname = rest_obj.name if rest_obj else ""
        cats = parse_json(rest_obj.categories_json, []) if rest_obj else []
        ts = _to_utc(rfb.created_at)
        weight = 1.0 if ts >= full_weight_cutoff else 0.5
        events.append((ts, rid, mid, rname, cats, rfb.action, weight))

    events.sort(key=lambda ev: ev[0])

    rest_state: dict[str, tuple[str, float]] = {}
    item_state: dict[str, tuple[str, float]] = {}
    brand_state: dict[str, tuple[str, float]] = {}

    for _ts, rid, mid, rname, cats, action, weight in events:
        brand_key = _normalize_restaurant_name(rname)
        if action == "disliked":
            if rid:
                rest_state[rid] = ("disliked", weight)
            if mid:
                item_state[mid] = ("disliked", weight)
            if brand_key:
                brand_state[brand_key] = ("disliked", weight)
        elif action == "reopened":
            if rid:
                rest_state[rid] = ("reopened", weight)
            if brand_key and brand_state.get(brand_key, ("", 0.0))[0] != "disliked":
                brand_state[brand_key] = ("reopened", weight)
        elif action == "liked":
            if rid:
                rest_state[rid] = ("liked", weight)
            if mid:
                item_state[mid] = ("liked", weight)
            if brand_key:
                brand_state[brand_key] = ("liked", weight)
            for c in cats:
                cs = str(c or "").strip()
                if cs and cs not in _IGNORED_GENERIC_CATEGORIES:
                    signals["liked_cuisines"][cs] = signals["liked_cuisines"].get(cs, 0.0) + 8.0 * weight

    for rid, (st, w) in rest_state.items():
        signals["rest_weights"][rid] = w
        if st == "disliked":
            signals["disliked_rest_ids"].add(rid)
        elif st == "reopened":
            signals["reopened_rest_ids"].add(rid)
        elif st == "liked":
            signals["liked_rest_ids"].add(rid)

    for mid, (st, w) in item_state.items():
        signals["item_weights"][mid] = w
        if st == "disliked":
            signals["disliked_item_ids"].add(mid)

    for bkey, (st, w) in brand_state.items():
        signals["brand_weights"][bkey] = w
        if st == "disliked":
            signals["disliked_brand_names"].add(bkey)
        elif st == "reopened":
            signals["reopened_brand_names"].add(bkey)

    return signals


def _is_restaurant_shared_via_dining_room(db: Session, user_id: str | None, restaurant_id: str) -> bool:
    """Allow read-only access to a live_real shop when it is a candidate in an active DiningRoom the user joined."""
    if not user_id or not restaurant_id:
        return False
    room_ids = list(
        db.scalars(select(DiningRoomMember.room_id).where(DiningRoomMember.user_id == user_id)).all()
    )
    if not room_ids:
        return False
    rooms = db.scalars(select(DiningRoom).where(DiningRoom.id.in_(room_ids))).all()
    for room in rooms:
        if dining_room_expired(room):
            continue
        for cand in parse_json(room.candidates_json, []):
            if isinstance(cand, dict) and str((cand.get("restaurant") or {}).get("id") or "") == restaurant_id:
                return True
    return False


def recommendations(
    db: Session,
    requirements: dict[str, Any],
    limit: int = 3,
    user_id: str | None = None,
    message: str = "",
    defer_sync: list[dict[str, Any]] | None = None,
    feedback_signals: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    now = utc_now()
    # 饮食安全红线：浅拷贝入参并硬注入用户的长期过敏原（allergies）与忌口食材（dislikedIngredients）
    requirements = _merge_user_dietary_redlines(db, user_id, requirements)
    raw_budget = requirements.get("budget")
    if isinstance(raw_budget, dict):
        budget_max = raw_budget.get("max")
    elif isinstance(raw_budget, (int, float)) and not isinstance(raw_budget, bool):
        budget_max = float(raw_budget)
    else:
        budget_max = None
    budget_scope = requirements.get("budgetScope", "item")
    sort_by = requirements.get("sortBy")
    only_meituan = bool(requirements.get("onlyMeituan"))
    search_kw = _extract_meituan_search_keyword(message, requirements) if message else ""
    req_cuisines = list(requirements.get("cuisines") or [])
    wants_drink_or_dessert = bool(
        any(c in {"奶茶", "咖啡", "饮品", "甜品"} for c in req_cuisines)
        or any(
            k in (message or "")
            for k in ("奶茶", "咖啡", "果茶", "饮品", "喝杯", "喝点", "甜品", "蛋糕", "冰淇淋")
        )
    )

    user_bridge = get_meituan_bridge(user_id) if user_id else None
    mt_logged_in = bool(user_bridge.is_logged_in()) if user_bridge else False
    available_coupons = (
        user_bridge.get_synced_coupons()
        if (mt_logged_in and user_bridge and hasattr(user_bridge, "get_synced_coupons"))
        else []
    )
    if feedback_signals is None:
        feedback_signals = _load_recent_feedback_signals(db, user_id, hours=168)
    disliked_brands = set(feedback_signals.get("disliked_brand_names") or set())
    reopened_brands = set(feedback_signals.get("reopened_brand_names") or set())
    rest_weights: dict[str, float] = feedback_signals.get("rest_weights") or {}
    brand_weights: dict[str, float] = feedback_signals.get("brand_weights") or {}
    item_weights: dict[str, float] = feedback_signals.get("item_weights") or {}

    def _effective_budget_price(combo_item_price: float, promo_disc: float, coupon_disc: float, after_coupon: float) -> float:
        if budget_scope == "delivered":
            return after_coupon
        if coupon_disc > 0 or promo_disc > 0:
            return round(max(0.0, combo_item_price - promo_disc - coupon_disc), 2)
        return combo_item_price

    def _potential_shop_coupon_discount(supports_shenquan: bool, ext_poi_id: str, shop_name: str) -> float:
        if not available_coupons:
            return 0.0
        best_c = _best_coupon_for_shop(
            available_coupons,
            supports_shenquan=supports_shenquan,
            external_poi_id=ext_poi_id,
            shop_name=shop_name,
        )
        return round(float(best_c.get("amount") or 0.0), 2) if best_c else 0.0

    results: list[dict[str, Any]] = []
    used_ids: set[str] = set()
    used_names: set[str] = set()

    def _is_duplicate(rest_id: str, rest_name: str) -> bool:
        norm_name = _normalize_restaurant_name(rest_name)
        return rest_id in used_ids or (bool(norm_name) and norm_name in used_names)

    def _mark_used(rest_id: str, rest_name: str) -> None:
        used_ids.add(rest_id)
        norm_name = _normalize_restaurant_name(rest_name)
        if norm_name:
            used_names.add(norm_name)

    def _build_external_rec(m_item: dict[str, Any], is_real_live: bool) -> dict[str, Any]:
        rest_id = str(m_item["restaurant_id"])
        rest_name = str(m_item["restaurant_name"])
        item_price = float(m_item["price"])
        raw_orig = m_item.get("original_price")
        original_price = float(raw_orig) if raw_orig is not None and float(raw_orig) > item_price else item_price
        delivery_fee = float(m_item.get("delivery_fee", 2.5))
        box_fee = round(max(0.0, float(m_item.get("box_fee") or 0.0)), 2)
        discount_rule = str(m_item.get("discount_rule") or "").strip()
        raw_tiers = m_item.get("discount_tiers")
        discount_tiers = (
            raw_tiers
            if isinstance(raw_tiers, list) and raw_tiers
            else parse_discount_tiers(discount_rule)
        )
        raw_tags = m_item.get("tags") or []
        tags_joined = " ".join(str(t) for t in raw_tags) if isinstance(raw_tags, list) else str(raw_tags)
        supports_shenquan = bool(
            m_item.get("supports_shenquan")
            or m_item.get("supportsShenquan")
            or any(k in discount_rule for k in ("神券", "天天神券", "神抢手"))
            or any(k in tags_joined for k in ("神券", "天天神券", "神抢手"))
        )
        sales_count = int(m_item.get("sales_count", 100))
        avg_delivery_time = int(m_item.get("avg_delivery_time", 25))
        category = str(m_item.get("category") or "主食")
        raw_img = str(m_item.get("image_url") or "").strip()

        raw_provider = dict(m_item.get("provider") or {})
        ext_poi_id = str(
            m_item.get("external_restaurant_id")
            or raw_provider.get("externalRestaurantId")
            or ""
        ).strip()

        # Run unified coupon + promo combo evaluation for Step 1 real live search results too!
        combo_eval: dict[str, Any] | None = None
        eval_rest_payload: dict[str, Any] | None = None
        selected_serialized_items: list[dict[str, Any]] | None = None

        if is_real_live:
            db_rest = db.get(Restaurant, rest_id)
            if db_rest is not None:
                if not ext_poi_id:
                    lk = db.scalar(
                        select(ProviderRestaurantLink).where(
                            ProviderRestaurantLink.restaurant_id == rest_id,
                            ProviderRestaurantLink.provider_key == "meituan",
                        )
                    )
                    if lk and lk.external_restaurant_id:
                        ext_poi_id = str(lk.external_restaurant_id).strip()
                db_menu_rows = list(
                    db.scalars(
                        select(MenuItem)
                        .where(MenuItem.restaurant_id == rest_id, MenuItem.is_available.is_(True), MenuItem.stock > 0)
                        .order_by(MenuItem.sales_count.desc())
                    ).all()
                )
                clean_db_items = _filter_real_menu_items(db_menu_rows)
            else:
                clean_db_items = []

            if db_rest is not None and clean_db_items and any(not it.id.startswith("mt_live_item_") for it in clean_db_items):
                eval_rest = db_rest
                target_norm = _normalize_menu_item_name(str(m_item.get("name") or ""))
                primary_mi = next(
                    (it for it in clean_db_items if target_norm and target_norm in _normalize_menu_item_name(it.name)),
                    next((it for it in clean_db_items if float(it.price or 0.0) >= 8.0), clean_db_items[0]),
                )
                sibling_mis = clean_db_items
            else:
                eval_rest = Restaurant(
                    id=rest_id,
                    name=rest_name,
                    description=str(m_item.get("description") or ""),
                    rating=float(m_item.get("rating", 4.8)),
                    rating_count=999,
                    categories_json=json_value([category]),
                    address=str(m_item.get("address") or f"美团外卖商家 (距你 {m_item.get('distance_km', 1.5)}km)"),
                    delivery_fee=delivery_fee,
                    min_order_amount=float(m_item.get("min_order_amount", 15.0)),
                    avg_delivery_time=avg_delivery_time,
                    distance_km=float(m_item["distance_km"]) if m_item.get("distance_km") is not None else None,
                    discount_rule=discount_rule,
                    discounts_json=json_value(discount_tiers),
                    supports_shenquan=supports_shenquan,
                    image_url=raw_img if _is_valid_http_image(raw_img) else "",
                    opening_hours="00:00-23:59",
                    phone="",
                    is_open=True,
                    source_type="live_real",
                )
                primary_mi = MenuItem(
                    id=str(m_item["id"]),
                    restaurant_id=rest_id,
                    name=str(m_item["name"]),
                    description=str(m_item.get("description") or ""),
                    price=item_price,
                    original_price=original_price if original_price > item_price else None,
                    box_fee=box_fee,
                    specs_json=json_value(m_item["specs"]) if isinstance(m_item.get("specs"), dict) else "",
                    category=category,
                    spice_level=str(m_item.get("spice_level") or "none"),
                    ingredients_json="[]",
                    allergens_json="[]",
                    tags_json=json_value(list(m_item.get("tags") or [])),
                    calories=0,
                    sales_count=sales_count,
                    rating=float(m_item.get("rating", 4.5)),
                    stock=99,
                    is_available=True,
                    image_url=raw_img,
                )
                sibling_mis = [primary_mi]
                raw_previews = m_item.get("preview_items")
                if isinstance(raw_previews, list):
                    for p_idx, pe in enumerate(raw_previews):
                        if not isinstance(pe, dict) or not pe.get("name"):
                            continue
                        pid = str(pe.get("id") or f"{m_item['id']}_p{p_idx}")
                        if pid == primary_mi.id or _is_ghost_menu_item_id(pid):
                            continue
                        p_price = float(pe.get("price") or 0.0)
                        if p_price <= 0:
                            continue
                        p_orig = float(pe["original_price"]) if pe.get("original_price") is not None else None
                        sibling_mis.append(
                            MenuItem(
                                id=pid,
                                restaurant_id=rest_id,
                                name=str(pe["name"]).strip(),
                                description="",
                                price=p_price,
                                original_price=p_orig,
                                box_fee=round(max(0.0, float(pe.get("box_fee") or 0.0)), 2),
                                specs_json=json_value(pe["specs"]) if isinstance(pe.get("specs"), dict) else "",
                                category=category,
                                spice_level=str(pe.get("spice_level") or "none"),
                                ingredients_json="[]",
                                allergens_json="[]",
                                tags_json="[]",
                                calories=0,
                                sales_count=max(1, sales_count - p_idx - 1),
                                rating=float(m_item.get("rating", 4.5)),
                                stock=99,
                                is_available=True,
                                image_url=str(pe.get("image_url") or raw_img),
                            )
                        )
                if clean_db_items:
                    seen_ids = {it.id for it in sibling_mis}
                    for dbi in clean_db_items:
                        if dbi.id not in seen_ids:
                            sibling_mis.append(dbi)
                            seen_ids.add(dbi.id)

            combo_eval = _evaluate_shop_coupon_combo(
                restaurant=eval_rest,
                primary_item=primary_mi,
                sibling_items=sibling_mis,
                available_coupons=available_coupons,
                external_poi_id=ext_poi_id,
                budget_max=budget_max,
                must_avoid=requirements.get("mustAvoid"),
            )
            selected_serialized_items = [menu_data(mi) for mi in combo_eval["selectedItems"]]
            first_img = next(
                (it.get("imageUrl") for it in selected_serialized_items if _is_valid_http_image(it.get("imageUrl"))),
                raw_img if _is_valid_http_image(raw_img) else None,
            )
            eval_rest_payload = restaurant_data(eval_rest, image_url=first_img)

        if combo_eval and selected_serialized_items and eval_rest_payload:
            combo_item_price = combo_eval["itemPrice"]
            combo_orig_price = combo_eval["originalItemPrice"]
            combo_box_fee = combo_eval["boxFee"]
            combo_promo_disc = combo_eval["promoDiscount"]
            combo_coupon_disc = combo_eval["couponDiscount"]
            combo_applied_coupon = combo_eval["appliedCoupon"]
            estimated_payable = round(
                max(0.01, combo_item_price + combo_box_fee + delivery_fee - combo_promo_disc),
                2,
            )
            estimated_after_coupon = combo_eval["estimatedAfterCoupon"]
            savings = round(
                max(0.0, (combo_orig_price - combo_item_price) + combo_promo_disc + combo_coupon_disc),
                2,
            )
            matched_price = _effective_budget_price(
                combo_item_price, combo_promo_disc, combo_coupon_disc, estimated_after_coupon
            )
            combo_summary = combo_eval.get("comboSummary") or " + ".join(
                str(it.get("name") or "") for it in selected_serialized_items[:2] if it.get("name")
            )
            if combo_eval["isCouponCombo"] and combo_eval["comboNote"]:
                fee_breakdown_reason = combo_eval["comboNote"]
            elif combo_coupon_disc > 0 and combo_applied_coupon:
                fee_breakdown_reason = (
                    f"叠上你的「{combo_applied_coupon.get('title', '神券')}」立减 ¥{combo_coupon_disc:g}，"
                    f"券后预计到手 ¥{estimated_after_coupon:g}"
                )
            else:
                reason_prefix = "美团真实周边："
                if sort_by == "sales":
                    reason_prefix = f"销量领先：{selected_serialized_items[0]['name']} 已售 {sales_count} 份"
                elif sort_by == "value":
                    reason_prefix = f"高性价比：{selected_serialized_items[0]['name']} ¥{combo_item_price:g}"
                elif sort_by == "speed":
                    reason_prefix = f"送达优先：预计 {avg_delivery_time} 分钟"
                elif sort_by == "rating":
                    reason_prefix = f"口碑优先：{selected_serialized_items[0]['name']} 评分 {m_item.get('rating', 4.8)}"
                fee_breakdown_reason = f"{reason_prefix}，商品 ¥{combo_item_price:g} + 配送 ¥{delivery_fee:g} = 预计到手 ¥{estimated_payable:g}"
            if not combo_eval.get("meetsMinOrder") and float(combo_eval.get("minOrderGap") or 0.0) > 0:
                fee_breakdown_reason = f"{fee_breakdown_reason}（单点还差 ¥{combo_eval['minOrderGap']:g} 起送）"

            provider_payload = {
                "key": raw_provider.get("key") or "meituan",
                "name": raw_provider.get("name") or "美团外卖",
                "orderUrl": raw_provider.get("orderUrl"),
                "urlType": infer_url_type(raw_provider.get("orderUrl"), m_item.get("url_type")),
            }
            return {
                "restaurant": eval_rest_payload,
                "menuItems": selected_serialized_items,
                "totalPrice": combo_item_price,
                "deliveryFee": delivery_fee,
                "estimatedDeliveryTime": avg_delivery_time,
                "reason": fee_breakdown_reason,
                "score": round(99.0 + combo_coupon_disc * 1.4, 1),
                "heatScore": min(99, round(sales_count / 35 + float(m_item.get("rating", 4.5)) * 12)),
                "dataStatus": "synced",
                "syncedAt": utc_iso(now),
                "pricing": {
                    "itemPrice": combo_item_price,
                    "originalItemPrice": combo_orig_price,
                    "deliveryFee": delivery_fee,
                    "boxFee": combo_box_fee,
                    "promoDiscount": combo_promo_disc,
                    "couponDiscount": combo_coupon_disc,
                    "appliedCoupon": combo_applied_coupon,
                    "appliedCouponTitle": combo_applied_coupon.get("title") if isinstance(combo_applied_coupon, dict) else None,
                    "estimatedPayable": estimated_payable,
                    "estimatedAfterCoupon": estimated_after_coupon,
                    "isCouponCombo": bool(combo_eval["isCouponCombo"]),
                    "comboReason": str(combo_eval.get("comboReason") or ""),
                    "comboNote": combo_eval.get("comboNote") or "",
                    "comboSummary": combo_summary,
                    "selectedItems": selected_serialized_items,
                    "savings": savings,
                    "budgetScope": budget_scope,
                    "matchedPrice": matched_price,
                    "meetsMinOrder": bool(combo_eval.get("meetsMinOrder")),
                    "minOrderGap": round(float(combo_eval.get("minOrderGap") or 0.0), 2),
                    "minOrderAmount": round(float(combo_eval.get("minOrderAmount") or 0.0), 2),
                    "extraFeeTotal": round(float(combo_eval.get("extraFeeTotal") or 0.0), 2),
                    "extraFeeRatio": round(float(combo_eval.get("extraFeeRatio") or 0.0), 3),
                    "feeTag": combo_eval.get("feeTag") or {"level": "normal", "label": "费率正常"},
                    "disclaimer": (
                        "已按账户神券试算，最终用券与付款在美团确认"
                        if combo_coupon_disc > 0
                        else f"站内核价与下单金额严格一致；美团原端参考活动：{discount_rule or '以门店结算为准'}"
                    ),
                },
                "freshness": {
                    "status": "live",
                    "label": "美团真实周边",
                    "syncedAt": utc_iso(now),
                },
                "provider": provider_payload,
            }

        estimated_payable = round(item_price + box_fee + delivery_fee, 2)
        savings = round(max(0.0, original_price - item_price), 2)
        matched_price = estimated_payable if budget_scope == "delivered" else item_price
        fallback_min_ord = float(m_item.get("min_order_amount", 15.0))
        fallback_fee = _compute_fee_transparency(
            subtotal=item_price,
            box_fee=box_fee,
            delivery_fee=delivery_fee,
            min_order_amount=fallback_min_ord,
        )
        reason_prefix = "本地演示精选："
        if sort_by == "sales":
            reason_prefix = f"销量领先：{m_item['name']} 已售 {sales_count} 份"
        elif sort_by == "value":
            reason_prefix = f"高性价比：{m_item['name']} ¥{item_price:g}"
        elif sort_by == "speed":
            reason_prefix = f"送达优先：预计 {avg_delivery_time} 分钟"
        elif sort_by == "rating":
            reason_prefix = f"口碑优先：{m_item['name']} 评分 {m_item.get('rating', 4.8)}"
        fee_breakdown_reason = f"{reason_prefix}，商品 ¥{item_price:g} + 配送 ¥{delivery_fee:g} = 预计到手 ¥{estimated_payable:g}"
        if not fallback_fee["meetsMinOrder"] and fallback_fee["minOrderGap"] > 0:
            fee_breakdown_reason = f"{fee_breakdown_reason}（单点还差 ¥{fallback_fee['minOrderGap']:g} 起送）"

        fallback_item = {
            "id": m_item["id"],
            "restaurantId": rest_id,
            "name": m_item["name"],
            "description": str(m_item.get("description") or ""),
            "price": item_price,
            "originalPrice": original_price,
            "boxFee": box_fee,
            "category": category,
            "spiceLevel": str(m_item.get("spice_level") or "none"),
            "ingredients": [],
            "allergens": [],
            "tags": list(m_item.get("tags") or []),
            "calories": 0,
            "salesCount": sales_count,
            "rating": float(m_item.get("rating", 4.5)),
            "stock": 99,
            "isAvailable": True,
            "imageUrl": raw_img or "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=600&q=80",
        }
        return {
            "restaurant": {
                "id": rest_id,
                "name": rest_name,
                "description": str(m_item.get("description") or ""),
                "rating": float(m_item.get("rating", 4.8)),
                "ratingCount": 999,
                "categories": [category],
                "address": str(m_item.get("address") or f"美团外卖商家 (距你 {m_item.get('distance_km', 1.5)}km)"),
                "deliveryFee": delivery_fee,
                "minOrderAmount": fallback_min_ord,
                "avgDeliveryTime": avg_delivery_time,
                "distanceKm": round(float(m_item["distance_km"]), 2) if m_item.get("distance_km") is not None else None,
                "discountRule": discount_rule,
                "discountTiers": discount_tiers,
                "supportsShenquan": supports_shenquan,
                "openingHours": "00:00-23:59",
                "phone": "",
                "isOpen": True,
                "sourceType": "mock_crawler",
                "imageUrl": raw_img if _is_valid_http_image(raw_img) else None,
            },
            "menuItems": [fallback_item],
            "totalPrice": item_price,
            "deliveryFee": delivery_fee,
            "estimatedDeliveryTime": avg_delivery_time,
            "reason": fee_breakdown_reason,
            "score": 85.0,
            "heatScore": min(99, round(sales_count / 35 + float(m_item.get("rating", 4.5)) * 12)),
            "dataStatus": "demo",
            "syncedAt": utc_iso(now),
            "pricing": {
                "itemPrice": item_price,
                "originalItemPrice": original_price,
                "deliveryFee": delivery_fee,
                "boxFee": box_fee,
                "promoDiscount": 0.0,
                "couponDiscount": 0.0,
                "appliedCoupon": None,
                "appliedCouponTitle": None,
                "estimatedPayable": estimated_payable,
                "estimatedAfterCoupon": estimated_payable,
                "isCouponCombo": False,
                "comboReason": "",
                "comboNote": "",
                "comboSummary": m_item["name"],
                "selectedItems": [fallback_item],
                "savings": savings,
                "budgetScope": budget_scope,
                "matchedPrice": matched_price,
                "meetsMinOrder": fallback_fee["meetsMinOrder"],
                "minOrderGap": fallback_fee["minOrderGap"],
                "minOrderAmount": fallback_fee["minOrderAmount"],
                "extraFeeTotal": fallback_fee["extraFeeTotal"],
                "extraFeeRatio": fallback_fee["extraFeeRatio"],
                "feeTag": fallback_fee["feeTag"],
                "disclaimer": "当前为本地演示精选参考价，请以实际门店价格为准",
            },
            "freshness": {
                "status": "demo",
                "label": "本地演示精选",
                "syncedAt": utc_iso(now),
            },
            "provider": {
                "key": "demo",
                "name": "本地演示精选",
                "orderUrl": None,
                "urlType": "search",
            },
        }

    # 0. When logged into Meituan and called without a chat message (e.g. BlindBox / DiningRoom),
    #    use existing open same-location live_real shops immediately (SWR in background if stale)
    #    and only warm-sync blocking when user has zero open live_real shops in DB.
    if not message and user_bridge and mt_logged_in and user_id:
        cur_loc_key_bb = _bridge_location_key(user_bridge)
        existing_live_rows = db.scalars(
            select(Restaurant).where(
                Restaurant.source_type == "live_real",
                Restaurant.owner_user_id == user_id,
                Restaurant.is_open.is_(True),
            )
        ).all()
        same_loc_open_live = [
            r
            for r in existing_live_rows
            if not cur_loc_key_bb or not r.location_key or r.location_key == cur_loc_key_bb
        ]
        has_open_live = len(same_loc_open_live) > 0
        if not has_open_live:
            sync_probe: dict[str, Any] = {}
            _sync_initial_nearby_shops(user_bridge, db, user_id, sync_probe)
            mt_logged_in = bool(user_bridge.is_logged_in()) and not bool(sync_probe.get("sessionExpired"))
        elif all(_is_expired(r.expires_at, now) for r in same_loc_open_live):
            _trigger_background_post_login_sync(
                user_id,
                sync_shops=True,
                sync_orders=False,
                expected_location_key=cur_loc_key_bb or None,
            )

    # 1. Real Meituan live search (runs OUTSIDE write_lock!)
    #    性能优化：若本地 DB 已有同定位营业中的 live_real 真店缓存且本次是通用觅食需求
    #    （未指定特定陌生菜名/店名），直接跳过同步阻塞浏览器搜索，走高速本地真店试算(<200ms)！
    real_items_to_sync: list[dict[str, Any]] = []
    should_live_search = bool(message and user_bridge and mt_logged_in)
    if should_live_search and user_id:
        cur_loc_key_chat = _bridge_location_key(user_bridge)
        cached_live_rests = db.scalars(
            select(Restaurant).where(
                Restaurant.source_type == "live_real",
                Restaurant.owner_user_id == user_id,
                Restaurant.is_open.is_(True),
            )
        ).all()
        same_loc_live = [
            r for r in cached_live_rests
            if not cur_loc_key_chat or not r.location_key or r.location_key == cur_loc_key_chat
        ]
        if len(same_loc_live) >= 5:
            is_generic_query = not search_kw or search_kw == "美食"
            if is_generic_query:
                should_live_search = False
            else:
                kw_low = search_kw.lower()
                local_kw_hits = sum(
                    1
                    for r in same_loc_live
                    if kw_low in (r.name or "").lower()
                    or any(kw_low in str(c).lower() for c in parse_json(r.categories_json, []))
                )
                if local_kw_hits >= max(limit, 3):
                    should_live_search = False
            if not should_live_search and all(_is_expired(r.expires_at, now) for r in same_loc_live):
                _trigger_background_post_login_sync(
                    user_id,
                    sync_shops=True,
                    sync_orders=False,
                    expected_location_key=cur_loc_key_chat or None,
                )

    if should_live_search:
        try:
            real_matches = user_bridge.search_real_dishes(
                search_kw or "美食",
                budget_max=budget_max,
                limit=max(limit * 2, 6),
            )
        except Exception:
            logger.exception("Live Meituan search failed during recommendations")
            real_matches = []
        search_meta = getattr(user_bridge, "get_last_search_meta", lambda: {})() or {}
        if search_meta.get("sessionExpired"):
            mt_logged_in = False
            if user_id:
                with write_lock:
                    deactivate_stale_live_shops(db, user_id=user_id)
            real_matches = []

        valid_real: list[dict[str, Any]] = []
        for m_item in real_matches or []:
            if m_item.get("is_synthetic") or str(m_item.get("restaurant_id") or "").startswith("mt_rest_dyn_"):
                continue
            item_copy = dict(m_item)
            _namespace_live_item(item_copy, user_id)
            real_items_to_sync.append(item_copy)
            if _is_addon_noise_item(item_copy, for_addon=False):
                continue
            wants_grocery_live = any(
                tok in f"{message or ''} {search_kw or ''}".lower()
                for tok in ("超市", "便利店", "牛奶", "零食", "水果", "鲜果", "买菜", "日用", "酒水")
            )
            if not wants_grocery_live and any(tok in str(item_copy.get("restaurant_name") or "") for tok in _GROCERY_SHOP_TOKENS):
                continue
            if not wants_drink_or_dessert and not wants_grocery_live and _classify_meal_tier(item_copy, {"name": item_copy.get("restaurant_name")}) == 0 and float(item_copy.get("price", 0) or 0) < 8.0:
                continue
            item_price_val = float(item_copy.get("price", 0))
            item_box_val = round(max(0.0, float(item_copy.get("box_fee") or 0.0)), 2)
            raw_d_rule = str(item_copy.get("discount_rule") or "")
            raw_tags_c = item_copy.get("tags") or []
            tags_str_c = " ".join(str(t) for t in raw_tags_c) if isinstance(raw_tags_c, list) else str(raw_tags_c)
            sup_sq = bool(
                item_copy.get("supports_shenquan")
                or item_copy.get("supportsShenquan")
                or any(k in raw_d_rule for k in ("神券", "天天神券", "神抢手"))
                or any(k in tags_str_c for k in ("神券", "天天神券", "神抢手"))
            )
            ext_poi_c = str(
                item_copy.get("external_restaurant_id")
                or (item_copy.get("provider") or {}).get("externalRestaurantId")
                or ""
            ).strip()
            pot_cpn = _potential_shop_coupon_discount(sup_sq, ext_poi_c, str(item_copy.get("restaurant_name") or ""))
            if _candidate_passes_requirements(
                requirements=requirements,
                item_price=item_price_val,
                delivery_fee=float(item_copy.get("delivery_fee", 0)),
                delivery_time=int(item_copy.get("avg_delivery_time", 30)),
                spice_level=str(item_copy.get("spice_level") or "none"),
                restaurant_name=str(item_copy.get("restaurant_name") or ""),
                item_name=str(item_copy.get("name") or ""),
                description=str(item_copy.get("description") or ""),
                categories=[str(item_copy.get("category") or "主食")],
                item_category=str(item_copy.get("category") or "主食"),
                ingredients=[],
                allergens=[],
                tags=[str(t) for t in (item_copy.get("tags") or [])],
                strict_db_cuisine=False,
                is_live_real=True,
                box_fee=item_box_val,
                max_coupon_discount=pot_cpn,
            ):
                valid_real.append(item_copy)

        if sort_by == "sales":
            valid_real.sort(key=lambda x: (int(x.get("sales_count", 0)), float(x.get("rating", 0))), reverse=True)
        elif sort_by == "rating":
            valid_real.sort(key=lambda x: (float(x.get("rating", 0)), int(x.get("sales_count", 0))), reverse=True)
        elif sort_by == "speed":
            valid_real.sort(key=lambda x: (int(x.get("avg_delivery_time", 30)), -float(x.get("rating", 0))))
        elif sort_by == "value":
            valid_real.sort(key=lambda x: (float(x.get("price", 999)) / max(float(x.get("rating", 4.5)), 0.1), -int(x.get("sales_count", 0))))

        # Deprioritize recently disliked / reopened shops & chain brands even in live search results
        def _live_feedback_tier(x: dict[str, Any]) -> int:
            rid = str(x.get("restaurant_id") or "")
            mid = str(x.get("id") or "")
            bkey = _normalize_restaurant_name(str(x.get("restaurant_name") or ""))
            if rid in feedback_signals["disliked_rest_ids"] or mid in feedback_signals["disliked_item_ids"] or (bkey and bkey in disliked_brands):
                return -2
            if rid in feedback_signals["reopened_rest_ids"] or (bkey and bkey in reopened_brands):
                return -1
            if rid in feedback_signals["liked_rest_ids"]:
                return 1
            return 0

        valid_real.sort(key=_live_feedback_tier, reverse=True)

        live_evaluated: list[tuple[tuple[Any, ...], dict[str, Any], dict[str, Any]]] = []
        seen_live_rests: set[str] = set()
        for item_copy in valid_real:
            rid_c = str(item_copy["restaurant_id"])
            rname_c = str(item_copy["restaurant_name"])
            if rid_c in seen_live_rests or _is_duplicate(rid_c, rname_c):
                continue
            seen_live_rests.add(rid_c)
            built_rec = _build_external_rec(item_copy, is_real_live=True)
            pricing_b = built_rec.get("pricing") or {}
            after_cpn_b = float(pricing_b.get("estimatedAfterCoupon") or built_rec.get("totalPrice") or 0.0)
            matched_b = float(pricing_b.get("matchedPrice") or built_rec.get("totalPrice") or 0.0)
            check_p = after_cpn_b if budget_scope == "delivered" else matched_b
            if budget_max is not None and check_p > float(budget_max) + 0.01:
                continue
            primary_mi_b = (built_rec.get("menuItems") or [item_copy])[0]
            meal_tier_b = _classify_meal_tier(primary_mi_b, built_rec.get("restaurant"))
            savings_b = float(pricing_b.get("savings") or 0.0)
            orig_b = float(pricing_b.get("originalItemPrice") or built_rec.get("totalPrice") or 1.0) + float(pricing_b.get("boxFee") or 0.0) + float(pricing_b.get("deliveryFee") or 0.0)
            disc_rate_b = savings_b / max(1.0, orig_b)
            fb_tier_b = _live_feedback_tier(item_copy)
            meal_pref_b = 1 if (wants_drink_or_dessert or meal_tier_b >= 2) else 0
            non_junk_b = 1 if (wants_drink_or_dessert or meal_tier_b >= 1) else 0
            meets_min_b = 1 if pricing_b.get("meetsMinOrder", True) else 0
            fee_lvl_b = ((pricing_b.get("feeTag") or {}).get("level") or "normal")
            fee_adj_b = 2.0 if fee_lvl_b == "honest" else (-4.0 if fee_lvl_b == "assassin" else 0.0)
            anchor_b = float(budget_max) if budget_max is not None else 22.0
            val_score_b = (
                disc_rate_b * 35.0
                + min(savings_b, 18.0) * 1.4
                + (12.0 if 8.0 <= after_cpn_b <= anchor_b else 0.0)
                - (max(0.0, after_cpn_b - anchor_b) * 1.1 if (budget_max is None or float(budget_max) <= 25.0) else 0.0)
                + float((built_rec.get("restaurant") or {}).get("rating") or 4.5) * 2.0
                + fee_adj_b
            )
            if sort_by == "sales":
                l_key: tuple[Any, ...] = (fb_tier_b, meets_min_b, non_junk_b, int(item_copy.get("sales_count", 0)), val_score_b)
            elif sort_by == "rating":
                l_key = (fb_tier_b, meets_min_b, non_junk_b, float(item_copy.get("rating", 0)), val_score_b)
            elif sort_by == "speed":
                l_key = (fb_tier_b, meets_min_b, non_junk_b, -int(item_copy.get("avg_delivery_time", 30)), val_score_b)
            elif sort_by == "value":
                l_key = (fb_tier_b, meets_min_b, meal_pref_b, non_junk_b, 1 if after_cpn_b >= 7.0 else 0, round(val_score_b - after_cpn_b * 0.6, 3))
            else:
                l_key = (fb_tier_b, meets_min_b, meal_pref_b, non_junk_b, round(val_score_b, 3))
            live_evaluated.append((l_key, item_copy, built_rec))

        live_evaluated.sort(key=lambda row: row[0], reverse=True)
        for _lk, item_copy, built_rec in live_evaluated:
            if _is_duplicate(item_copy["restaurant_id"], item_copy["restaurant_name"]):
                continue
            results.append(built_rec)
            _mark_used(item_copy["restaurant_id"], item_copy["restaurant_name"])
            if len(results) >= limit:
                break

    if real_items_to_sync:
        loc_key = _bridge_location_key(user_bridge) if user_bridge else ""
        if defer_sync is not None:
            defer_sync.extend(real_items_to_sync)
        else:
            with write_lock:
                sync_meituan_items_to_db(db, real_items_to_sync, owner_user_id=user_id, location_key=loc_key)
                db.commit()

    # 2. Local DB ranked candidates (strictly isolate live_real shops when mt_logged_in & live shops exist!)
    has_live_real_pool = False
    if len(results) < limit:
        raw_open_restaurants = db.scalars(select(Restaurant).where(Restaurant.is_open.is_(True))).all()
        visible_restaurants = {
            r.id: r
            for r in raw_open_restaurants
            if is_restaurant_visible_to_user(r, user_id, mt_logged_in, now)
        }
        sources = {source.key: source for source in db.scalars(select(ProviderSource)).all()}
        links: dict[str, ProviderRestaurantLink] = {}
        meituan_linked_ids: set[str] = set()
        for link in db.scalars(select(ProviderRestaurantLink)).all():
            if link.provider_key == "meituan":
                meituan_linked_ids.add(link.restaurant_id)
            existing = links.get(link.restaurant_id)
            existing_source = sources.get(existing.provider_key) if existing else None
            candidate_source = sources.get(link.provider_key)
            if not existing or (
                candidate_source
                and candidate_source.status == "authorized"
                and (not existing_source or existing_source.status != "authorized")
            ) or (link.provider_key == "meituan" and (not existing_source or existing_source.status != "authorized")):
                links[link.restaurant_id] = link

        if only_meituan:
            visible_restaurants = {rid: r for rid, r in visible_restaurants.items() if rid in meituan_linked_ids}

        live_restaurants = {
            rid: r
            for rid, r in visible_restaurants.items()
            if r.source_type == "live_real" and r.owner_user_id == user_id
        }
        non_live_restaurants = {
            rid: r for rid, r in visible_restaurants.items() if rid not in live_restaurants
        }
        has_live_real_pool = bool(mt_logged_in and (live_restaurants or results))

        learned_cuisines: dict[str, float] = {}
        if user_id:
            reflections = db.scalars(select(MealReflection).where(MealReflection.user_id == user_id)).all()
            refl_order_ids = list({r.order_id for r in reflections if r.order_id})
            refl_orders_by_id = {
                o.id: o
                for o in (
                    db.scalars(select(Order).where(Order.id.in_(refl_order_ids))).all()
                    if refl_order_ids
                    else []
                )
            }
            refl_rest_ids = list({o.restaurant_id for o in refl_orders_by_id.values() if o.restaurant_id})
            refl_rests_by_id = {
                r.id: r
                for r in (
                    db.scalars(select(Restaurant).where(Restaurant.id.in_(refl_rest_ids))).all()
                    if refl_rest_ids
                    else []
                )
            }
            for reflection in reflections:
                order = refl_orders_by_id.get(reflection.order_id)
                rest_ref = refl_rests_by_id.get(order.restaurant_id) if order else None
                if not rest_ref:
                    continue
                weight = {"delighted": 8.0, "comforted": 6.0, "satisfied": 3.0, "not_for_me": -9.0}.get(reflection.mood, 0.0)
                if "reorder" in parse_json(reflection.tags_json, []):
                    weight += 5.0
                for category in parse_json(rest_ref.categories_json, []):
                    learned_cuisines[category] = learned_cuisines.get(category, 0.0) + weight

        spice = requirements.get("spiceLevel")
        specific_kw = search_kw.lower() if search_kw and search_kw != "美食" else ""
        potential_coupon_cache: dict[str, float] = {}

        def _append_from_pool(pool: dict[str, Restaurant], *, allow_budget_fallback: bool = True) -> None:
            if not pool or len(results) >= limit:
                return
            raw_items = list(
                db.scalars(
                    select(MenuItem).where(
                        MenuItem.restaurant_id.in_(list(pool.keys())),
                        MenuItem.is_available.is_(True),
                        MenuItem.stock > 0,
                    )
                ).all()
            )
            raw_by_rest: dict[str, list[MenuItem]] = {}
            for mi in raw_items:
                raw_by_rest.setdefault(mi.restaurant_id, []).append(mi)
            siblings_by_rest: dict[str, list[MenuItem]] = {}
            items: list[MenuItem] = []
            for rid, r_items in raw_by_rest.items():
                filtered = _filter_real_menu_items(r_items, require_stock=True)
                if filtered:
                    siblings_by_rest[rid] = filtered
                    items.extend(filtered)

            def _collect_ranked_candidates(req_for_filter: dict[str, Any]) -> list[tuple[int, float, float, int, MenuItem, Restaurant, bool]]:
                out_ranked: list[tuple[int, float, float, int, MenuItem, Restaurant, bool]] = []
                for item in items:
                    restaurant = pool.get(item.restaurant_id)
                    if not restaurant:
                        continue
                    if _is_addon_noise_item(item, for_addon=False):
                        continue
                    wants_alcohol = any(tok in f"{message or ''} {specific_kw}".lower() for tok in ("啤酒", "酒", "微醺", "喝酒"))
                    if not wants_alcohol and _is_alcohol_item(item):
                        continue
                    wants_grocery = any(
                        tok in f"{message or ''} {specific_kw}".lower()
                        for tok in ("超市", "便利店", "牛奶", "零食", "水果", "买菜", "日用", "酒水")
                    )
                    if not wants_grocery and any(tok in (restaurant.name or "") for tok in _GROCERY_SHOP_TOKENS):
                        continue
                    early_meal_tier = _classify_meal_tier(item, restaurant)
                    if not wants_drink_or_dessert and not wants_grocery and early_meal_tier == 0 and float(item.price or 0.0) < 8.0:
                        continue
                    rest_cats = parse_json(restaurant.categories_json, [])
                    item_tags = parse_json(item.tags_json, [])
                    item_ingredients = parse_json(item.ingredients_json, [])
                    item_allergens = parse_json(item.allergens_json, [])
                    is_rest_live = restaurant.source_type == "live_real"
                    item_box = round(max(0.0, float(getattr(item, "box_fee", 0.0) or 0.0)), 2)
                    item_promo, _, _ = _compute_promo_discount(restaurant, float(item.price or 0.0))
                    pot_cpn = 0.0
                    if is_rest_live and mt_logged_in and available_coupons:
                        if restaurant.id not in potential_coupon_cache:
                            lk_c = links.get(restaurant.id)
                            ext_poi_c = str(lk_c.external_restaurant_id or "").strip() if lk_c else ""
                            sup_sq_c = bool(
                                getattr(restaurant, "supports_shenquan", False)
                                or any(k in str(getattr(restaurant, "discount_rule", "") or "") for k in ("神券", "天天神券", "神抢手"))
                            )
                            potential_coupon_cache[restaurant.id] = _potential_shop_coupon_discount(
                                sup_sq_c, ext_poi_c, restaurant.name
                            )
                        pot_cpn = potential_coupon_cache[restaurant.id]
                    if not _candidate_passes_requirements(
                        requirements=req_for_filter,
                        item_price=item.price,
                        delivery_fee=restaurant.delivery_fee,
                        delivery_time=restaurant.avg_delivery_time,
                        spice_level=item.spice_level,
                        restaurant_name=restaurant.name,
                        item_name=item.name,
                        description=item.description or "",
                        categories=rest_cats,
                        item_category=item.category or "",
                        ingredients=item_ingredients,
                        allergens=item_allergens,
                        tags=item_tags,
                        strict_db_cuisine=(restaurant.source_type == "demo"),
                        is_live_real=is_rest_live,
                        box_fee=item_box,
                        promo_discount=item_promo,
                        max_coupon_discount=pot_cpn,
                    ):
                        continue

                    kw_hit = 0
                    hay_text = " ".join([restaurant.name, item.name, item.category or "", *rest_cats, *item_tags])
                    if specific_kw and specific_kw in hay_text.lower():
                        kw_hit = 1

                    brand_key = _normalize_restaurant_name(restaurant.name)
                    rest_disliked = restaurant.id in feedback_signals["disliked_rest_ids"]
                    item_disliked = item.id in feedback_signals["disliked_item_ids"]
                    brand_disliked = bool(brand_key and brand_key in disliked_brands)
                    is_disliked = bool(rest_disliked or item_disliked or brand_disliked)

                    meal_tier = _classify_meal_tier(item, restaurant)
                    base_score = item.rating * 12 + restaurant.rating * 10 + min(item.sales_count / 300, 10)
                    if is_rest_live:
                        base_score += 25.0
                    base_score += max((learned_cuisines.get(category, 0.0) for category in rest_cats), default=0.0)
                    base_score += max((feedback_signals["liked_cuisines"].get(category, 0.0) for category in rest_cats), default=0.0)
                    if restaurant.id in feedback_signals["liked_rest_ids"]:
                        base_score += 15.0 * rest_weights.get(restaurant.id, 1.0)
                    if rest_disliked or item_disliked:
                        w = max(rest_weights.get(restaurant.id, 0.0), item_weights.get(item.id, 0.0)) or 1.0
                        base_score -= 65.0 * w
                    elif brand_disliked:
                        base_score -= 45.0 * brand_weights.get(brand_key, 1.0)
                    elif restaurant.id in feedback_signals["reopened_rest_ids"]:
                        base_score -= 35.0 * rest_weights.get(restaurant.id, 1.0)
                    elif brand_key and brand_key in reopened_brands:
                        base_score -= 22.0 * brand_weights.get(brand_key, 1.0)
                    # 起送价考量：单品即达起送价加分，低于起送价适度降权
                    min_order_amt = float(getattr(restaurant, "min_order_amount", 0.0) or 0.0)
                    if min_order_amt > 0:
                        if item.price + 1e-6 >= min_order_amt:
                            base_score += 8.0
                        else:
                            base_score -= min(14.0, 4.0 + (min_order_amt - item.price) * 0.6)
                    if requirements.get("budget"):
                        base_score += 18
                    if requirements.get("cuisines") and any(c in rest_cats for c in requirements["cuisines"]):
                        base_score += 20
                    if spice == item.spice_level:
                        base_score += 14
                    elif is_rest_live and spice in {"mild", "medium", "hot"} and any(tok in hay_text for tok in _SPICY_TEXT_HINTS):
                        base_score += 14
                    elif spice == "none" and item.spice_level != "none":
                        base_score -= 22
                    if requirements.get("deliveryTimeLimit") and restaurant.avg_delivery_time <= requirements["deliveryTimeLimit"]:
                        base_score += 10
                    # 非饮品/甜品需求时，正经管饱正餐加权、超市调味酱与纯单品饮料明显降权
                    if not wants_drink_or_dessert:
                        if meal_tier >= 2:
                            base_score += 12.0
                        elif meal_tier == 0:
                            base_score -= 30.0

                    # 粗排估算省钱分（帮助每店先挑出最划算的 1~3 道正餐进真实神券试算）
                    est_net = round(max(0.01, float(item.price or 0.0) + item_box + float(restaurant.delivery_fee or 0.0) - item_promo - pot_cpn), 2)
                    rough_score = base_score
                    if sort_by in (None, "", "value"):
                        comfort_anchor = float(budget_max) if budget_max is not None else 22.0
                        rough_score += min(16.0, (item_promo + pot_cpn) * 0.65)
                        if 8.0 <= est_net <= comfort_anchor:
                            rough_score += 16.0
                        elif budget_max is None or float(budget_max) <= 25.0:
                            rough_score -= min(34.0, max(0.0, est_net - max(comfort_anchor, 24.0)) * 0.95)
                    out_ranked.append((kw_hit, rough_score, base_score, meal_tier, item, restaurant, is_disliked))

                # 所有排序方式均以 is_disliked 作为前置降级位，防止点踩店靠销量/低价霸榜第一
                if sort_by == "sales":
                    out_ranked.sort(key=lambda row: (0 if row[6] else 1, row[0], row[4].sales_count, row[4].rating, row[1]), reverse=True)
                elif sort_by == "rating":
                    out_ranked.sort(key=lambda row: (0 if row[6] else 1, row[0], row[4].rating, row[5].rating, row[4].sales_count), reverse=True)
                elif sort_by == "speed":
                    out_ranked.sort(key=lambda row: (1 if row[6] else 0, -row[0], row[5].avg_delivery_time, -row[1]))
                elif sort_by == "value":
                    out_ranked.sort(
                        key=lambda row: (
                            0 if row[6] else 1,
                            row[0],
                            1 if (wants_drink_or_dessert or row[3] >= 2) else 0,
                            1 if float(row[4].price or 0.0) >= 7.0 else 0,
                            row[1],
                        ),
                        reverse=True,
                    )
                else:
                    out_ranked.sort(
                        key=lambda row: (
                            0 if row[6] else 1,
                            row[0],
                            1 if (wants_drink_or_dessert or row[3] >= 2) else 0,
                            row[1],
                        ),
                        reverse=True,
                    )
                return out_ranked

            def _evaluate_candidates(
                ranked_rows: list[tuple[int, float, float, int, MenuItem, Restaurant, bool]],
                *,
                relaxed_notice: bool = False,
            ) -> tuple[list[tuple[tuple[Any, ...], str, str, dict[str, Any]]], list[tuple[tuple[Any, ...], str, str, dict[str, Any]]]]:
                # 保证每家不重复门店至少第 1 名进入试算，再按粗排顺序补充每店第 2~3 名（最多 3 道/店）
                first_pass: list[tuple[int, float, float, int, MenuItem, Restaurant, bool]] = []
                extra_pass: list[tuple[int, float, float, int, MenuItem, Restaurant, bool]] = []
                per_rest_cnt: dict[str, int] = {}
                for row in ranked_rows:
                    rid_k = row[5].id
                    cnt_k = per_rest_cnt.get(rid_k, 0)
                    if cnt_k == 0:
                        first_pass.append(row)
                        per_rest_cnt[rid_k] = 1
                    elif cnt_k < 3:
                        extra_pass.append(row)
                        per_rest_cnt[rid_k] = cnt_k + 1
                eval_cap = max(limit * 16, 96)
                to_eval = (first_pass + extra_pass)[:eval_cap]

                strict_evals: list[tuple[tuple[Any, ...], str, str, dict[str, Any]]] = []
                relaxed_evals: list[tuple[tuple[Any, ...], str, str, dict[str, Any]]] = []

                for kw_hit, _rough_score, base_score, meal_tier, item, restaurant, is_disliked in to_eval:
                    if _is_duplicate(restaurant.id, restaurant.name):
                        continue
                    link = links.get(restaurant.id)
                    source = sources.get(link.provider_key if link else "demo")
                    is_real_live = bool(restaurant.source_type == "live_real" and mt_logged_in and restaurant.owner_user_id == user_id)
                    is_authorized = bool(is_real_live or (source and source.status == "authorized"))
                    synced_at = link.last_synced_at if link and link.last_synced_at else source.last_synced_at if source else None
                    freshness_status = "demo"
                    freshness_label = "本地演示精选"
                    if is_authorized and synced_at:
                        aware_synced_at = synced_at.replace(tzinfo=timezone.utc) if synced_at.tzinfo is None else synced_at
                        age_minutes = max(0, int((now - aware_synced_at).total_seconds() // 60))
                        if age_minutes <= 15:
                            freshness_status, freshness_label = "live", "美团真实周边" if is_real_live else "15 分钟内已同步"
                        elif age_minutes <= 60:
                            freshness_status, freshness_label = "recent", f"{age_minutes} 分钟前同步"
                        else:
                            freshness_status, freshness_label = "stale", "价格更新较早"
                    shop_coupons = available_coupons if is_real_live else []
                    ext_poi_id = str(link.external_restaurant_id or "").strip() if link else ""
                    combo_eval = _evaluate_shop_coupon_combo(
                        restaurant=restaurant,
                        primary_item=item,
                        sibling_items=siblings_by_rest.get(restaurant.id, [item]),
                        available_coupons=shop_coupons,
                        external_poi_id=ext_poi_id,
                        budget_max=None if relaxed_notice else budget_max,
                        must_avoid=requirements.get("mustAvoid"),
                    )
                    selected_menu_items = combo_eval["selectedItems"]
                    combo_item_price = combo_eval["itemPrice"]
                    combo_orig_price = combo_eval["originalItemPrice"]
                    combo_box_fee = combo_eval["boxFee"]
                    combo_promo_disc = combo_eval["promoDiscount"]
                    combo_coupon_disc = combo_eval["couponDiscount"]
                    combo_applied_coupon = combo_eval["appliedCoupon"]
                    estimated_payable = round(
                        max(0.01, combo_item_price + combo_box_fee + restaurant.delivery_fee - combo_promo_disc),
                        2,
                    )
                    estimated_after_coupon = combo_eval["estimatedAfterCoupon"]
                    savings = round(
                        max(0.0, (combo_orig_price - combo_item_price) + combo_promo_disc + combo_coupon_disc),
                        2,
                    )
                    matched_price = _effective_budget_price(
                        combo_item_price, combo_promo_disc, combo_coupon_disc, estimated_after_coupon
                    )
                    check_price = estimated_after_coupon if budget_scope == "delivered" else matched_price
                    within_budget = True if budget_max is None else (check_price <= float(budget_max) + 0.01)

                    orig_total = round(combo_orig_price + combo_box_fee + float(restaurant.delivery_fee or 0.0), 2)
                    real_disc_rate = savings / max(1.0, orig_total)
                    meets_min_ok = 1 if combo_eval.get("meetsMinOrder") else 0
                    fee_tag_eval = combo_eval.get("feeTag") or {"level": "normal", "label": "费率正常"}
                    fee_lvl_eval = fee_tag_eval.get("level") or "normal"
                    final_score = base_score + combo_coupon_disc * 1.4 + combo_promo_disc * 0.8
                    if meets_min_ok:
                        final_score += 8.0
                    elif float(combo_eval.get("minOrderGap") or 0.0) > 0:
                        final_score -= min(24.0, 10.0 + float(combo_eval["minOrderGap"]) * 0.6)
                    if fee_lvl_eval == "honest":
                        final_score += 2.5
                    elif fee_lvl_eval == "assassin":
                        final_score -= 4.5

                    if sort_by in (None, "", "value"):
                        price_anchor = float(budget_max) if budget_max is not None else 22.0
                        final_score += real_disc_rate * 26.0
                        if 8.0 <= estimated_after_coupon <= price_anchor:
                            final_score += 16.0 + max(0.0, price_anchor - estimated_after_coupon) * 0.35
                        elif estimated_after_coupon < 8.0:
                            final_score += 4.0
                        elif budget_max is None or float(budget_max) <= 25.0:
                            final_score -= min(38.0, max(0.0, estimated_after_coupon - price_anchor) * 1.15)
                        else:
                            final_score -= min(14.0, max(0.0, estimated_after_coupon - price_anchor) * 0.35)

                    if combo_eval["isCouponCombo"] and combo_eval["comboNote"]:
                        reason_text = combo_eval["comboNote"]
                    elif combo_coupon_disc > 0 and combo_applied_coupon:
                        reason_text = (
                            f"叠上你的「{combo_applied_coupon.get('title', '神券')}」立减 ¥{combo_coupon_disc:g}，"
                            f"券后预计到手 ¥{estimated_after_coupon:g}"
                        )
                    else:
                        reason_prefix = {
                            "sales": f"销量硬核：{item.name} 月售 {item.sales_count}+",
                            "rating": f"高分稳妥：{item.name} 口碑 {item.rating} 分",
                            "speed": f"送达飞快：约 {restaurant.avg_delivery_time} 分钟就能炫上",
                            "value": f"省钱实在：{item.name} 券后到手 ¥{estimated_after_coupon:g}",
                        }.get(sort_by, f"吃货严选：{item.name}")
                        reason_text = f"{reason_prefix}，预计到手 ¥{estimated_after_coupon:g}"
                    if not meets_min_ok and float(combo_eval.get("minOrderGap") or 0.0) > 0:
                        reason_text = f"{reason_text}（单点还差 ¥{combo_eval['minOrderGap']:g} 起送）"
                    if (not within_budget or relaxed_notice) and budget_max is not None:
                        reason_text = f"附近暂未找到 ¥{float(budget_max):g} 内直达方案，为你挑出最接近预算的实惠餐：{reason_text}"

                    serialized_selected = [menu_data(mi) for mi in selected_menu_items]
                    first_img = next(
                        (it.get("imageUrl") for it in serialized_selected if _is_valid_http_image(it.get("imageUrl"))),
                        None,
                    )
                    combo_summary = combo_eval.get("comboSummary") or " + ".join(
                        str(mi.name) for mi in selected_menu_items[:2] if mi.name
                    )
                    rec_payload = {
                        "restaurant": restaurant_data(restaurant, image_url=first_img),
                        "menuItems": serialized_selected,
                        "totalPrice": combo_item_price,
                        "deliveryFee": restaurant.delivery_fee,
                        "estimatedDeliveryTime": restaurant.avg_delivery_time,
                        "reason": reason_text,
                        "score": round(max(final_score, 0), 1),
                        "heatScore": min(99, round(item.sales_count / 35 + item.rating * 12)),
                        "dataStatus": "synced" if is_authorized else "demo",
                        "syncedAt": utc_iso(synced_at) if synced_at else None,
                        "pricing": {
                            "itemPrice": combo_item_price,
                            "originalItemPrice": combo_orig_price,
                            "deliveryFee": restaurant.delivery_fee,
                            "boxFee": combo_box_fee,
                            "promoDiscount": combo_promo_disc,
                            "couponDiscount": combo_coupon_disc,
                            "appliedCoupon": combo_applied_coupon,
                            "appliedCouponTitle": combo_applied_coupon.get("title") if combo_applied_coupon else None,
                            "estimatedPayable": estimated_payable,
                            "estimatedAfterCoupon": estimated_after_coupon,
                            "isCouponCombo": combo_eval["isCouponCombo"],
                            "comboReason": str(combo_eval.get("comboReason") or ""),
                            "comboNote": combo_eval["comboNote"],
                            "comboSummary": combo_summary,
                            "selectedItems": serialized_selected,
                            "savings": savings,
                            "budgetScope": budget_scope,
                            "matchedPrice": matched_price,
                            "meetsMinOrder": bool(meets_min_ok),
                            "minOrderGap": round(float(combo_eval.get("minOrderGap") or 0.0), 2),
                            "minOrderAmount": round(float(combo_eval.get("minOrderAmount") or 0.0), 2),
                            "extraFeeTotal": round(float(combo_eval.get("extraFeeTotal") or 0.0), 2),
                            "extraFeeRatio": round(float(combo_eval.get("extraFeeRatio") or 0.0), 3),
                            "feeTag": fee_tag_eval,
                            "disclaimer": (
                                "已按账户神券试算，最终用券与付款在美团确认"
                                if combo_coupon_disc > 0
                                else "预计到手价不含平台专属红包，下单前会再次校验"
                            ),
                        },
                        "freshness": {
                            "status": freshness_status,
                            "label": freshness_label,
                            "syncedAt": utc_iso(synced_at) if synced_at else None,
                        },
                        "provider": {
                            "key": source.key if source else "demo",
                            "name": source.name if source else "本地演示精选",
                            "orderUrl": link.order_url if link and is_authorized else None,
                            "urlType": infer_url_type(link.order_url, getattr(link, "url_type", None)) if link else "search",
                        },
                    }
                    meal_ok = 1 if (wants_drink_or_dessert or meal_tier >= 2) else 0
                    non_junk_ok = 1 if (wants_drink_or_dessert or meal_tier >= 1) else 0
                    concrete_dish_ok = 0 if _is_synthetic_placeholder_dish(item) else 1
                    if sort_by == "sales":
                        sort_key: tuple[Any, ...] = (0 if is_disliked else 1, meets_min_ok, kw_hit, non_junk_ok, item.sales_count, item.rating, final_score)
                    elif sort_by == "rating":
                        sort_key = (0 if is_disliked else 1, meets_min_ok, kw_hit, non_junk_ok, item.rating, restaurant.rating, final_score)
                    elif sort_by == "speed":
                        sort_key = (0 if is_disliked else 1, meets_min_ok, kw_hit, non_junk_ok, -restaurant.avg_delivery_time, final_score)
                    elif sort_by == "value":
                        val_rank = round(
                            real_disc_rate * 35.0
                            + min(savings, 18.0) * 1.3
                            - estimated_after_coupon * 1.15
                            + item.rating * 3.0
                            + (2.5 if fee_lvl_eval == "honest" else (-4.5 if fee_lvl_eval == "assassin" else 0.0)),
                            3,
                        )
                        sort_key = (0 if is_disliked else 1, meets_min_ok, kw_hit, meal_ok, non_junk_ok, concrete_dish_ok, 1 if estimated_after_coupon >= 7.0 else 0, val_rank, final_score)
                    else:
                        sort_key = (0 if is_disliked else 1, meets_min_ok, kw_hit, meal_ok, non_junk_ok, concrete_dish_ok, round(final_score, 3))

                    if within_budget:
                        strict_evals.append((sort_key, restaurant.id, restaurant.name, rec_payload))
                    else:
                        gap_over = round(max(0.0, check_price - float(budget_max or 0.0)), 2)
                        rel_key: tuple[Any, ...] = (0 if is_disliked else 1, meets_min_ok, kw_hit, meal_ok, non_junk_ok, -gap_over, round(final_score, 3))
                        relaxed_evals.append((rel_key, restaurant.id, restaurant.name, rec_payload))

                strict_evals.sort(key=lambda row: row[0], reverse=True)
                relaxed_evals.sort(key=lambda row: row[0], reverse=True)
                return strict_evals, relaxed_evals

            ranked = _collect_ranked_candidates(requirements)
            strict_evals, relaxed_evals = _evaluate_candidates(ranked, relaxed_notice=False)

            for _sk, rid_ok, rname_ok, rec_ok in strict_evals:
                if _is_duplicate(rid_ok, rname_ok):
                    continue
                results.append(rec_ok)
                _mark_used(rid_ok, rname_ok)
                if len(results) >= limit:
                    break

            # 若预算内严格辣度命中不足 limit 家，优先保留预算与忌口红线、温和放宽辣度以补齐同预算正餐（绝不拿超市杂货凑数）
            if len(results) < limit and requirements.get("spiceLevel") and requirements.get("spiceLevel") != "none":
                spice_relaxed_req = {k: v for k, v in requirements.items() if k != "spiceLevel"}
                sr_ranked = _collect_ranked_candidates(spice_relaxed_req)
                sr_strict, _ = _evaluate_candidates(sr_ranked, relaxed_notice=False)
                for _sk, rid_ok, rname_ok, rec_ok in sr_strict:
                    if _is_duplicate(rid_ok, rname_ok):
                        continue
                    results.append(rec_ok)
                    _mark_used(rid_ok, rname_ok)
                    if len(results) >= limit:
                        break

            # 温和预算兜底：仅当完全找不到 1 个预算内候选时，按最接近预算的正餐温和放宽（严格保留所有过敏原/忌口/辣度红线）
            if allow_budget_fallback and not results and budget_max is not None:
                fallback_evals = relaxed_evals
                if not fallback_evals:
                    relaxed_req = {k: v for k, v in requirements.items() if k != "budget"}
                    relaxed_ranked = _collect_ranked_candidates(relaxed_req)
                    strict_r, relaxed_r = _evaluate_candidates(relaxed_ranked, relaxed_notice=True)
                    fallback_evals = strict_r + relaxed_r
                for _rk, rid_f, rname_f, rec_f in fallback_evals:
                    if _is_duplicate(rid_f, rname_f):
                        continue
                    results.append(rec_f)
                    _mark_used(rid_f, rname_f)
                    if len(results) >= limit:
                        break

        if mt_logged_in and live_restaurants:
            # 优先严格只从 live_real 真实周边门店中筛选与排序（若连 1 个预算内也没有则先就地温和放宽真店预算）
            _append_from_pool(live_restaurants, allow_budget_fallback=True)
            # 仅在真实周边门店完全 0 命中时才回退至本地演示门店
            if not results:
                _append_from_pool(non_live_restaurants, allow_budget_fallback=True)
        elif not has_live_real_pool:
            _append_from_pool(visible_restaurants, allow_budget_fallback=True)

    # 3. Fallback crawler ONLY when NOT already returning real Meituan stores
    if message and len(results) < limit and not (mt_logged_in and results):
        try:
            fallback_matches = asyncio.run(
                meituan_live_crawler.search_live_dishes(
                    search_kw or message,
                    budget_max=budget_max,
                    sort_by=sort_by,
                    limit=max(limit * 2, 6),
                )
            )
        except Exception:
            fallback_matches = []
        for m_item in fallback_matches or []:
            rest_id = str(m_item.get("restaurant_id") or "")
            rest_name = str(m_item.get("restaurant_name") or "")
            if not rest_id or _is_duplicate(rest_id, rest_name):
                continue
            if _is_addon_noise_item(m_item, for_addon=False):
                continue
            if not _candidate_passes_requirements(
                requirements=requirements,
                item_price=float(m_item.get("price", 0)),
                delivery_fee=float(m_item.get("delivery_fee", 0)),
                delivery_time=int(m_item.get("avg_delivery_time", 30)),
                spice_level=str(m_item.get("spice_level") or "none"),
                restaurant_name=rest_name,
                item_name=str(m_item.get("name") or ""),
                description=str(m_item.get("description") or ""),
                categories=[str(m_item.get("category") or "主食")],
                item_category=str(m_item.get("category") or "主食"),
                ingredients=[],
                allergens=[],
                tags=[str(t) for t in (m_item.get("tags") or [])],
                strict_db_cuisine=False,
                is_live_real=False,
                box_fee=round(max(0.0, float(m_item.get("box_fee") or 0.0)), 2),
            ):
                continue
            # NEVER persist mt_rest_dyn_* or synthetic items; always label crawler fallback as demo
            results.append(_build_external_rec(m_item, is_real_live=False))
            _mark_used(rest_id, rest_name)
            if len(results) >= limit:
                break

    return results


def message_data(message: Message) -> dict[str, Any]:
    data: dict[str, Any] = {
        "id": message.id,
        "role": message.role,
        "content": message.content,
        "aiEngine": getattr(message, "ai_engine", None),
        "aiModel": getattr(message, "ai_model", None),
        "blindBoxId": getattr(message, "blind_box_id", None),
        "fallbackReason": getattr(message, "fallback_reason", None),
        "createdAt": utc_iso(message.created_at),
    }
    if message.recommendations_json:
        data["recommendations"] = parse_json(message.recommendations_json, [])
    return data


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {"success": True, "data": {"status": "ok", "time": utc_now().isoformat(), "database": DATABASE_URL.split(":", 1)[0]}}


@app.post("/api/auth/login")
def login(payload: Credentials, response: Response, db: Session = Depends(get_db)) -> dict[str, Any]:
    user = db.scalar(select(User).where(User.email == payload.email.lower().strip()))
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "邮箱或密码不正确")
    if user.role != "customer":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "林小呆现在仅面向消费者，请使用用户账号")
    token = secrets.token_urlsafe(48)
    with write_lock:
        db.add(UserSession(token=token, user_id=user.id, expires_at=utc_now() + timedelta(days=SESSION_DAYS)))
        db.commit()
    response.set_cookie("linxiaodai_session", token, httponly=True, samesite="lax", max_age=SESSION_DAYS * 86400)
    response.headers["X-Session-Token"] = token
    return {"success": True, "data": profile(user), "token": token}


@app.post("/api/auth/register", status_code=status.HTTP_201_CREATED)
def register(payload: Registration, response: Response, db: Session = Depends(get_db)) -> dict[str, Any]:
    email = payload.email.lower().strip()
    with write_lock:
        if db.scalar(select(User.id).where(User.email == email)):
            raise HTTPException(status.HTTP_409_CONFLICT, "这个邮箱已经注册")
        user = User(id=new_id(), name=payload.name.strip(), email=email, password_hash=hash_password(payload.password), preferences_json=json_value({"spiceLevel": "medium", "allergies": [], "dislikedIngredients": [], "budgetMin": 10, "budgetMax": 20, "favoriteCuisines": []}))
        token = secrets.token_urlsafe(48)
        db.add_all([user, UserSession(token=token, user_id=user.id, expires_at=utc_now() + timedelta(days=SESSION_DAYS))])
        db.commit()
    response.set_cookie("linxiaodai_session", token, httponly=True, samesite="lax", max_age=SESSION_DAYS * 86400)
    response.headers["X-Session-Token"] = token
    return {"success": True, "data": profile(user), "token": token}


@app.post("/api/auth/demo")
def login_demo(response: Response, db: Session = Depends(get_db)) -> dict[str, Any]:
    token = secrets.token_urlsafe(48)
    with write_lock:
        user = _ensure_demo_user(db)
        db.add(UserSession(token=token, user_id=user.id, expires_at=utc_now() + timedelta(days=SESSION_DAYS)))
        db.commit()
    response.set_cookie("linxiaodai_session", token, httponly=True, samesite="lax", max_age=SESSION_DAYS * 86400)
    response.headers["X-Session-Token"] = token
    return {"success": True, "data": profile(user), "token": token}


@app.post("/api/auth/logout")
def logout(
    response: Response,
    linxiaodai_session: str | None = Cookie(default=None),
    authorization: str | None = Header(default=None),
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    token = _resolve_session_token(linxiaodai_session, authorization, x_session_token)
    if token:
        with write_lock:
            session = db.get(UserSession, token)
            if session:
                db.delete(session)
                db.commit()
    response.delete_cookie("linxiaodai_session")
    return {"success": True, "data": {"ok": True}}


@app.get("/api/auth/me")
def me(user: User = Depends(current_user)) -> dict[str, Any]:
    return {"success": True, "data": profile(user)}


@app.get("/api/location/ip")
def location_by_ip(
    refresh: bool = False,
    _user: User | None = Depends(optional_current_user),
) -> dict[str, Any]:
    try:
        result = detect_location_by_ip(force_refresh=refresh)
        return {"success": True, "data": result}
    except Exception as exc:
        logger.exception("IP location detection failed")
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "自动识别城市"))


@app.get("/api/location/reverse-geocode")
def location_reverse_geocode(
    lat: float = Query(..., ge=-90.0, le=90.0),
    lng: float = Query(..., ge=-180.0, le=180.0),
    coordType: str = Query(default="wgs84"),
    _user: User | None = Depends(optional_current_user),
) -> dict[str, Any]:
    try:
        result = reverse_geocode(lat, lng, coord_type=coordType or "wgs84")
        return {"success": True, "data": result}
    except Exception as exc:
        logger.exception("Reverse geocode failed for lat=%s lng=%s", lat, lng)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "解析定位地址"))


@app.get("/api/location/search")
def location_search(
    q: str = Query(default=""),
    city: str = Query(default=""),
    limit: int = Query(default=8, ge=1, le=20),
    _user: User | None = Depends(optional_current_user),
) -> dict[str, Any]:
    query_text = (q or "").strip()
    if not query_text:
        return {"success": True, "data": {"items": []}}
    try:
        items = search_places(query_text, city=city or "", limit=limit)
        return {"success": True, "data": {"items": items}}
    except Exception as exc:
        logger.exception("Location search failed for q=%s city=%s", query_text, city)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "搜索地点"))


@app.get("/api/restaurants")
def list_restaurants(
    user: User | None = Depends(optional_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    now = utc_now()
    user_id = user.id if user else None
    mt_logged_in = bool(get_meituan_bridge(user_id).is_logged_in()) if user_id else False
    rows = db.scalars(select(Restaurant).where(Restaurant.is_open.is_(True)).order_by(Restaurant.rating.desc())).all()
    visible = [row for row in rows if is_restaurant_visible_to_user(row, user_id, mt_logged_in, now)]
    if mt_logged_in and user_id:
        live_only = [row for row in visible if row.source_type == "live_real" and row.owner_user_id == user_id]
        if live_only:
            visible = live_only
    return {"success": True, "data": [restaurant_data(row, db=db) for row in visible]}


@app.get("/api/menu-items")
def list_menu_items(
    restaurantId: str | None = None,
    user: User | None = Depends(optional_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    now = utc_now()
    mt_logged_in = bool(get_meituan_bridge(user.id).is_logged_in()) if user else False
    user_id = user.id if user else None
    if restaurantId:
        rest = db.get(Restaurant, restaurantId)
        if not rest or not is_restaurant_visible_to_user(rest, user_id, mt_logged_in, now):
            return {"success": True, "data": []}
        rows = list(
            db.scalars(
                select(MenuItem).where(
                    MenuItem.restaurant_id == restaurantId,
                    MenuItem.is_available.is_(True),
                    MenuItem.stock > 0,
                )
            ).all()
        )
        rows = _filter_real_menu_items(rows, require_stock=True)
        return {"success": True, "data": [menu_data(row) for row in rows]}

    visible_rest_ids = [
        row.id
        for row in db.scalars(select(Restaurant).where(Restaurant.is_open.is_(True))).all()
        if is_restaurant_visible_to_user(row, user_id, mt_logged_in, now)
    ]
    if not visible_rest_ids:
        return {"success": True, "data": []}
    raw_rows = list(
        db.scalars(
            select(MenuItem).where(
                MenuItem.restaurant_id.in_(visible_rest_ids),
                MenuItem.is_available.is_(True),
                MenuItem.stock > 0,
            )
        ).all()
    )
    by_rest: dict[str, list[MenuItem]] = {}
    for row in raw_rows:
        by_rest.setdefault(row.restaurant_id, []).append(row)
    filtered_rows: list[MenuItem] = []
    for r_items in by_rest.values():
        filtered_rows.extend(_filter_real_menu_items(r_items, require_stock=True))
    return {"success": True, "data": [menu_data(row) for row in filtered_rows]}


def deactivate_stale_live_shops(
    db: Session,
    user_id: str | None = None,
    commit: bool = True,
    exclude_location_key: str | None = None,
) -> int:
    """
    Soft-close previously synced `live_real` shops for a user (plus any expired live_real shops),
    preserving foreign keys for existing historical orders.
    """
    now = utc_now()
    open_live = db.scalars(
        select(Restaurant).where(
            Restaurant.source_type == "live_real",
            Restaurant.is_open.is_(True),
        )
    ).all()
    count = 0
    for rest in open_live:
        if user_id is not None and rest.owner_user_id != user_id:
            # 严格遵守用户数据隔离：按 user_id 清理时绝不误杀其他用户的历史同定位快照
            continue
        expired = _is_expired(rest.expires_at, now)
        if exclude_location_key and rest.location_key == exclude_location_key:
            continue
        if user_id is not None or expired:
            rest.is_open = False
            count += 1
    if count and commit:
        db.commit()
    return count


def _activate_cached_shops_for_location(db: Session, user_id: str, location_key: str) -> int:
    """若 DB 中已缓存 `(user_id, location_key)` 的真实门店（含超过 TTL 的隔夜快照），在 <5ms 内直接重新激活。"""
    if not user_id or not location_key:
        return 0
    candidates = db.scalars(
        select(Restaurant).where(
            Restaurant.source_type == "live_real",
            Restaurant.owner_user_id == user_id,
            Restaurant.location_key == location_key,
        )
    ).all()
    if not candidates:
        return 0
    rest_ids_with_menu = set(
        db.scalars(
            select(MenuItem.restaurant_id)
            .where(
                MenuItem.restaurant_id.in_([r.id for r in candidates]),
                MenuItem.is_available.is_(True),
                MenuItem.stock > 0,
                MenuItem.id.notlike("%_-100"),
            )
            .distinct()
        ).all()
    )
    warm = [r for r in candidates if r.id in rest_ids_with_menu]
    if not warm:
        return 0

    deactivate_stale_live_shops(db, user_id=user_id, commit=False, exclude_location_key=location_key)
    for rest in warm:
        rest.is_open = True
    db.commit()
    return len(warm)


def _sync_bridge_db_counts(db: Session, user_id: str, bridge: Any) -> tuple[int, int]:
    """用本地 DB 中已缓存的真实门店与同步订单数回填 bridge 计数，避免重启/隔夜后显示 0/0。"""
    live_rows = db.scalars(
        select(Restaurant).where(
            Restaurant.source_type == "live_real",
            Restaurant.owner_user_id == user_id,
            Restaurant.is_open.is_(True),
        )
    ).all()
    shop_count = len(live_rows)
    order_count = int(
        db.scalar(
            select(func.count(OrderFulfillmentSnapshot.id))
            .join(Order, Order.id == OrderFulfillmentSnapshot.order_id)
            .where(
                Order.customer_id == user_id,
                OrderFulfillmentSnapshot.provider_key == "meituan",
                OrderFulfillmentSnapshot.fulfillment_origin.in_(["synced_meituan", "webhook"]),
            )
        )
        or 0
    )
    sync_fn = getattr(bridge, "sync_cached_counts", None)
    if callable(sync_fn):
        try:
            sync_fn(shop_count=shop_count, order_count=order_count)
        except Exception:
            logger.debug("sync_cached_counts skipped for user %s", user_id, exc_info=True)
    return shop_count, order_count


@app.get("/api/providers")
def list_provider_sources(user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    now = utc_now()
    sources = db.scalars(select(ProviderSource).order_by(ProviderSource.name)).all()
    bridge = get_meituan_bridge(user.id)
    bridge_status = bridge.get_status()
    mt_bridge_logged = bool(bridge_status.get("loggedIn"))
    has_webhook = bool(os.getenv("PROVIDER_MEITUAN_WEBHOOK_SECRET"))

    # Batch load all provider links and restaurants to avoid N+1 queries
    all_links = db.scalars(select(ProviderRestaurantLink)).all()
    rest_ids_by_provider: dict[str, list[str]] = {}
    all_linked_rest_ids: set[str] = set()
    for lk in all_links:
        rest_ids_by_provider.setdefault(lk.provider_key, []).append(lk.restaurant_id)
        all_linked_rest_ids.add(lk.restaurant_id)
    rests_by_id = {
        r.id: r
        for r in (
            db.scalars(select(Restaurant).where(Restaurant.id.in_(list(all_linked_rest_ids)))).all()
            if all_linked_rest_ids
            else []
        )
    }

    has_live_meituan = False
    payload: list[dict[str, Any]] = []
    for source in sources:
        linked_rest_ids = rest_ids_by_provider.get(source.key, [])
        visible_rests = [
            rests_by_id[rid]
            for rid in linked_rest_ids
            if rid in rests_by_id and is_restaurant_visible_to_user(rests_by_id[rid], user.id, mt_bridge_logged, now)
        ]
        if source.key == "meituan":
            if mt_bridge_logged:
                live_rests = [
                    r for r in visible_rests
                    if r.source_type == "live_real" and r.owner_user_id == user.id
                ]
                count = len(live_rests)
                if count > 0:
                    has_live_meituan = True
                    mt_status = "authorized"
                    mt_redirect = True
                else:
                    # 如实汇报同步中且真店数为 0，禁止拿 mock_crawler 演示店充数
                    mt_status = "syncing"
                    mt_redirect = has_webhook
            else:
                count = len(visible_rests)
                mt_status = "authorized" if has_webhook else "demo"
                mt_redirect = has_webhook
            item = provider_data(source, count)
            item["status"] = mt_status
            item["orderRedirectEnabled"] = mt_redirect
            item["lastSyncedAt"] = bridge_status.get("lastSyncedAt") or item["lastSyncedAt"]
            item["lastError"] = bridge_status.get("lastError")
        else:
            count = len(visible_rests)
            item = provider_data(source, count)
        payload.append(item)

    if mt_bridge_logged and has_live_meituan:
        # 已有可见美团真店时隐藏本地演示源，并将美团置顶
        payload = [p for p in payload if p["key"] != "demo"]
        payload.sort(key=lambda p: (0 if p["key"] == "meituan" else 1, str(p.get("name") or "")))
    elif mt_bridge_logged:
        # 已连美团但真店尚在同步：保留演示源托底，仍将美团排在前面方便查看同步状态
        payload.sort(key=lambda p: (0 if p["key"] == "meituan" else 1, str(p.get("name") or "")))

    return {"success": True, "data": payload}


class MeituanCheckoutRequest(BaseModel):
    url: str = ""
    restaurantId: str | None = None
    orderId: str | None = None


class MeituanCartHandoffRequest(BaseModel):
    restaurantId: str = Field(min_length=1, max_length=128)
    items: list[dict[str, Any]] = Field(default_factory=list, max_length=30)


class MeituanVerifyWindowRequest(BaseModel):
    url: str = ""


class MeituanLoginWindowRequest(BaseModel):
    prefillPhone: str = ""


class MeituanLocationRequest(BaseModel):
    lat: float | None = None
    lng: float | None = None
    address: str = ""
    source: str = "manual"
    coordType: str = "gcj02"


class MeituanSendCodeRequest(BaseModel):
    phone: str = Field(min_length=11, max_length=20)


class MeituanVerifyCodeRequest(BaseModel):
    phone: str = Field(min_length=11, max_length=20)
    code: str = Field(min_length=4, max_length=8)


class MeituanImportCookieRequest(BaseModel):
    cookie: str = Field(min_length=8)


def _sync_initial_nearby_shops(bridge: Any, db: Session, user_id: str, res: dict[str, Any]) -> None:
    try:
        loc_key = _bridge_location_key(bridge)
        live_items = bridge.search_real_dishes("美食", limit=10)
        search_meta = getattr(bridge, "get_last_search_meta", lambda: {})() or {}
        st = bridge.get_status()
        if search_meta.get("sessionExpired") or st.get("sessionExpired"):
            with write_lock:
                deactivate_stale_live_shops(db, user_id=user_id)
            res["syncedShops"] = 0
            res["sessionExpired"] = True
            res["syncWarning"] = search_meta.get("error") or st.get("lastError") or "美团登录态已过期，请重新连接美团账号"
            _sync_bridge_db_counts(db, user_id, bridge)
            return

        if live_items:
            effective_loc_key = str(search_meta.get("locationKey") or loc_key or _bridge_location_key(bridge, st))
            with write_lock:
                try:
                    sync_meituan_items_to_db(db, live_items, owner_user_id=user_id, location_key=effective_loc_key)
                    db.commit()
                except Exception:
                    db.rollback()
                    raise
        res["syncedShops"] = len(live_items or [])
        res.setdefault("sessionExpired", False)
        _sync_bridge_db_counts(db, user_id, bridge)
        if st.get("needsVerification") or search_meta.get("needsVerification"):
            res["needsVerification"] = True
            res["verifyUrl"] = search_meta.get("verifyUrl") or st.get("verifyUrl")
            res["syncWarning"] = search_meta.get("error") or st.get("lastError") or "美团触发安全验证，请先完成滑块或风控验证后再刷新门店"
        elif not live_items and (search_meta.get("error") or st.get("lastError")):
            res["syncWarning"] = search_meta.get("error") or st.get("lastError")
        else:
            res.setdefault("needsVerification", False)
            res.setdefault("verifyUrl", st.get("verifyUrl"))
    except Exception as exc:
        logger.exception("Initial nearby Meituan shop sync failed for user %s", user_id)
        try:
            db.rollback()
        except Exception:
            pass
        res["syncedShops"] = 0
        st = bridge.get_status()
        res["syncWarning"] = st.get("lastError") or _friendly_api_error(exc, "同步附近美团门店")
        res["needsVerification"] = bool(st.get("needsVerification") or res.get("needsVerification"))
        res["verifyUrl"] = st.get("verifyUrl") or res.get("verifyUrl")


def _trigger_background_post_login_sync(
    user_id: str,
    *,
    sync_shops: bool = True,
    sync_orders: bool = True,
    expected_location_key: str | None = None,
) -> bool:
    """使用每用户单飞锁 + 最新目标队列在守护线程中平滑同步附近门店与历史订单，解决连续切城竞态。"""
    if not user_id:
        return False
    with _POST_LOGIN_SYNC_GUARD:
        if user_id in _POST_LOGIN_SYNC_ACTIVE:
            prev = _POST_LOGIN_PENDING_LOC.get(user_id)
            if prev is not None:
                _POST_LOGIN_PENDING_LOC[user_id] = (
                    bool(prev[0] or sync_shops),
                    bool(prev[1] or sync_orders),
                    expected_location_key if expected_location_key is not None else prev[2],
                )
            else:
                _POST_LOGIN_PENDING_LOC[user_id] = (sync_shops, sync_orders, expected_location_key)
            return True
        _POST_LOGIN_SYNC_ACTIVE.add(user_id)

    def _run_once(run_shops: bool, run_orders: bool, target_loc: str | None) -> None:
        db = SessionLocal()
        try:
            bridge = get_meituan_bridge(user_id)
            if not bridge.is_logged_in():
                return

            if run_shops:
                cur_loc_key = _bridge_location_key(bridge)
                if target_loc and cur_loc_key and cur_loc_key != target_loc:
                    return
                try:
                    live_items = bridge.search_real_dishes("美食", limit=10)
                except Exception:
                    logger.exception("Background shop sync failed for user %s", user_id)
                    live_items = []
                search_meta = getattr(bridge, "get_last_search_meta", lambda: {})() or {}
                if search_meta.get("sessionExpired"):
                    with write_lock:
                        deactivate_stale_live_shops(db, user_id=user_id)
                    _sync_bridge_db_counts(db, user_id, bridge)
                    return
                after_loc_key = _bridge_location_key(bridge)
                if target_loc and after_loc_key and after_loc_key != target_loc:
                    # 同步期间用户已再次切换定位，放弃旧位置结果避免污染新定位（由最新目标补跑）
                    return
                if live_items:
                    effective_loc_key = str(search_meta.get("locationKey") or after_loc_key or target_loc or "")
                    with write_lock:
                        try:
                            sync_meituan_items_to_db(
                                db,
                                live_items,
                                owner_user_id=user_id,
                                location_key=effective_loc_key,
                            )
                            db.commit()
                        except Exception:
                            db.rollback()
                            logger.exception("Background shop DB commit failed for user %s", user_id)

            if run_orders and bridge.is_logged_in():
                try:
                    sync_res = bridge.sync_real_orders()
                except Exception:
                    logger.exception("Background order sync failed for user %s", user_id)
                    sync_res = None
                if isinstance(sync_res, dict):
                    real_orders = sync_res.get("orders") or []
                    session_expired = bool(sync_res.get("sessionExpired"))
                elif isinstance(sync_res, list):
                    real_orders = sync_res
                    session_expired = False
                else:
                    real_orders = []
                    session_expired = False

                if session_expired:
                    with write_lock:
                        deactivate_stale_live_shops(db, user_id=user_id)
                elif real_orders:
                    with write_lock:
                        try:
                            _persist_synced_meituan_orders(db, user_id, real_orders)
                            db.commit()
                        except Exception:
                            db.rollback()
                            logger.exception("Background order DB commit failed for user %s", user_id)

            if bridge.is_logged_in() and hasattr(bridge, "sync_real_coupons"):
                try:
                    bridge.sync_real_coupons(force_refresh=True)
                except Exception:
                    logger.exception("Background coupon sync failed for user %s", user_id)

            _sync_bridge_db_counts(db, user_id, bridge)
        except Exception:
            logger.exception("Unhandled error in background Meituan sync for user %s", user_id)
        finally:
            db.close()

    def _worker() -> None:
        cur_shops, cur_orders, cur_target = sync_shops, sync_orders, expected_location_key
        try:
            while True:
                _run_once(cur_shops, cur_orders, cur_target)
                with _POST_LOGIN_SYNC_GUARD:
                    nxt = _POST_LOGIN_PENDING_LOC.pop(user_id, None)
                    if nxt is None:
                        _POST_LOGIN_SYNC_ACTIVE.discard(user_id)
                        break
                    cur_shops, cur_orders, cur_target = nxt
        except BaseException:
            with _POST_LOGIN_SYNC_GUARD:
                _POST_LOGIN_PENDING_LOC.pop(user_id, None)
                _POST_LOGIN_SYNC_ACTIVE.discard(user_id)
            raise

    Thread(target=_worker, name=f"mt-sync-{user_id[:8]}", daemon=True).start()
    return True


_CN_TZ = timezone(timedelta(hours=8))


def _count_available_coupons(coupons: list[dict[str, Any]] | None) -> int:
    return sum(max(1, int(c.get("count") or 1)) for c in (coupons or []) if isinstance(c, dict))


def _compute_fee_transparency(
    *,
    subtotal: float,
    box_fee: float,
    delivery_fee: float,
    min_order_amount: float = 0.0,
) -> dict[str, Any]:
    """统一计算打包+配送费刺客/实诚店标签与起送价闭环字段。"""
    sub = round(max(0.0, float(subtotal or 0.0)), 2)
    bf = round(max(0.0, float(box_fee or 0.0)), 2)
    df = round(max(0.0, float(delivery_fee or 0.0)), 2)
    min_ord = round(max(0.0, float(min_order_amount or 0.0)), 2)
    extra_fee_total = round(bf + df, 2)
    extra_fee_ratio = round(extra_fee_total / max(1.0, sub), 3)
    min_order_gap = round(max(0.0, min_ord - sub), 2) if min_ord > 0 else 0.0
    meets_min_order = min_order_gap <= 0.01

    if extra_fee_total <= 0.01:
        fee_tag = {"level": "honest", "label": "免配低打包"}
    elif extra_fee_total >= 5.0 or (sub > 0 and extra_fee_ratio >= 0.30):
        fee_tag = {"level": "assassin", "label": f"打包+配送偏高 ¥{extra_fee_total:g}"}
    elif df <= 0.01 and bf <= 1.0 + 1e-6:
        fee_tag = {"level": "honest", "label": "免配低打包"}
    else:
        fee_tag = {"level": "normal", "label": "费率正常"}

    return {
        "extraFeeTotal": extra_fee_total,
        "extraFeeRatio": extra_fee_ratio,
        "feeTag": fee_tag,
        "minOrderAmount": min_ord,
        "minOrderGap": min_order_gap,
        "meetsMinOrder": meets_min_order,
    }


def _parse_coupon_expiry(coupon: dict[str, Any], now: datetime | None = None) -> datetime | None:
    """解析美团神券的有效期，统一返回北京时间(UTC+8) aware datetime。"""
    if not isinstance(coupon, dict):
        return None
    ref_utc = now or utc_now()
    if ref_utc.tzinfo is None:
        ref_utc = ref_utc.replace(tzinfo=timezone.utc)
    now_cn = ref_utc.astimezone(_CN_TZ)

    # 1) 优先尝试显式时间戳或日期时间字段 (expireTime / validEnd / endTime 等)
    for key in ("expireTime", "expire_time", "validEnd", "valid_end", "endTime", "end_time", "validEndTime", "valid_end_time"):
        raw_val = coupon.get(key)
        if raw_val is None or raw_val == "":
            continue
        if isinstance(raw_val, (int, float)) and not isinstance(raw_val, bool):
            ts = float(raw_val)
            if ts > 1e12:
                ts = ts / 1000.0
            if ts > 1e8:
                try:
                    return datetime.fromtimestamp(ts, tz=_CN_TZ)
                except (OSError, OverflowError, ValueError):
                    pass
        elif isinstance(raw_val, str):
            s_val = raw_val.strip()
            if s_val.isdigit():
                ts = float(s_val)
                if ts > 1e12:
                    ts = ts / 1000.0
                if ts > 1e8:
                    try:
                        return datetime.fromtimestamp(ts, tz=_CN_TZ)
                    except (OSError, OverflowError, ValueError):
                        pass
            dt_iso = _parse_iso_datetime(s_val)
            if dt_iso is not None:
                return dt_iso.astimezone(_CN_TZ)
            # YYYY.MM.DD 或 YYYY-MM-DD（可选时间）
            m_full = re.search(r"(\d{4})[.\-/年](\d{1,2})[.\-/月](\d{1,2})(?:日)?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?", s_val)
            if m_full:
                try:
                    yr, mo, dy = int(m_full.group(1)), int(m_full.group(2)), int(m_full.group(3))
                    hh = int(m_full.group(4)) if m_full.group(4) else 23
                    mm = int(m_full.group(5)) if m_full.group(5) else 59
                    ss = int(m_full.group(6)) if m_full.group(6) else 59
                    return datetime(yr, mo, dy, hh, mm, ss, tzinfo=_CN_TZ)
                except ValueError:
                    pass

    # 2) 解析 validTimeDesc / deadlineDesc 等人类可读文本
    desc = str(
        coupon.get("validTimeDesc")
        or coupon.get("valid_time_desc")
        or coupon.get("deadlineDesc")
        or coupon.get("expireDesc")
        or ""
    ).strip()
    if not desc:
        return None

    # 相对剩余时间：「仅剩3小时」「仅剩45分钟」「剩余2.5小时」
    m_hr = re.search(r"(?:仅剩|剩余|还有)\s*(\d+(?:\.\d+)?)\s*(?:个)?小时", desc)
    if m_hr:
        try:
            return now_cn + timedelta(hours=float(m_hr.group(1)))
        except ValueError:
            pass
    m_min = re.search(r"(?:仅剩|剩余|还有)\s*(\d+)\s*分钟", desc)
    if m_min:
        try:
            return now_cn + timedelta(minutes=int(m_min.group(1)))
        except ValueError:
            pass

    # 显式今日/明日关键词
    if any(tok in desc for tok in ("今日到期", "今天到期", "仅限今日", "今日有效", "今晚到期", "今晚失效", "当日有效")):
        return datetime(now_cn.year, now_cn.month, now_cn.day, 23, 59, 59, tzinfo=_CN_TZ)
    if any(tok in desc for tok in ("明日到期", "明天到期", "仅剩1天")):
        tmr = now_cn + timedelta(days=1)
        return datetime(tmr.year, tmr.month, tmr.day, 23, 59, 59, tzinfo=_CN_TZ)

    # 完整日期（如果出现区间 2026.12.01-2026.12.05，取最后一个日期作为截止日！）
    full_matches = list(
        re.finditer(r"(\d{4})[.\-/年](\d{1,2})[.\-/月](\d{1,2})(?:日)?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?", desc)
    )
    if full_matches:
        m_last = full_matches[-1]
        try:
            yr, mo, dy = int(m_last.group(1)), int(m_last.group(2)), int(m_last.group(3))
            hh = int(m_last.group(4)) if m_last.group(4) else 23
            mm = int(m_last.group(5)) if m_last.group(5) else 59
            ss = int(m_last.group(6)) if m_last.group(6) else 59
            return datetime(yr, mo, dy, hh, mm, ss, tzinfo=_CN_TZ)
        except ValueError:
            pass

    # 无年份短日期（如「12.05」「12月5日」）
    short_matches = list(re.finditer(r"(?<!\d)(\d{1,2})[.\-/月](\d{1,2})(?:日)?(?:\s+(\d{1,2}):(\d{2}))?", desc))
    if short_matches:
        m_last = short_matches[-1]
        try:
            mo, dy = int(m_last.group(1)), int(m_last.group(2))
            if 1 <= mo <= 12 and 1 <= dy <= 31:
                hh = int(m_last.group(3)) if m_last.group(3) else 23
                mm = int(m_last.group(4)) if m_last.group(4) else 59
                cand = datetime(now_cn.year, mo, dy, hh, mm, 59, tzinfo=_CN_TZ)
                if (now_cn - cand).days > 180:
                    cand = datetime(now_cn.year + 1, mo, dy, hh, mm, 59, tzinfo=_CN_TZ)
                return cand
        except ValueError:
            pass

    return None


def _annotate_coupon_expiry(coupon: dict[str, Any], now: datetime | None = None) -> dict[str, Any]:
    """返回附带 isExpiringSoon / hoursLeft / expireLabel 的神券副本，保持原字段完全不变。"""
    out = dict(coupon)
    ref_utc = now or utc_now()
    if ref_utc.tzinfo is None:
        ref_utc = ref_utc.replace(tzinfo=timezone.utc)
    now_cn = ref_utc.astimezone(_CN_TZ)
    exp_dt = _parse_coupon_expiry(out, now=ref_utc)
    is_expiring_soon = False
    hours_left: float | None = None
    expire_label = ""
    if exp_dt is not None:
        diff_sec = (exp_dt - now_cn).total_seconds()
        if diff_sec >= -300:  # 未过期（允许 5 分钟宽容）
            hours_left = round(max(0.1, diff_sec / 3600.0), 1)
            if exp_dt.date() == now_cn.date() or diff_sec <= 24 * 3600:
                is_expiring_soon = True
                if hours_left <= 2.0:
                    expire_label = f"仅剩{hours_left:g}小时"
                elif exp_dt.date() == now_cn.date():
                    expire_label = "今晚到期"
                else:
                    expire_label = f"约{max(1, int(round(hours_left)))}小时后到期"
    out["isExpiringSoon"] = is_expiring_soon
    out["hoursLeft"] = hours_left
    out["expireLabel"] = expire_label
    return out


def _annotate_coupons_list(coupons: list[dict[str, Any]] | None, now: datetime | None = None) -> list[dict[str, Any]]:
    return [_annotate_coupon_expiry(c, now=now) for c in (coupons or []) if isinstance(c, dict)]


def _find_expiring_soon_coupon(
    coupons: list[dict[str, Any]] | None,
    now: datetime | None = None,
) -> dict[str, Any] | None:
    """选出今日或 24 小时内即将过期的最高价值神券，返回标准 expiringSoon 对象。"""
    annotated = _annotate_coupons_list(coupons, now=now)
    urgent = [c for c in annotated if c.get("isExpiringSoon") and float(c.get("amount") or 0.0) > 0]
    if not urgent:
        return None
    urgent.sort(
        key=lambda c: (
            -round(float(c.get("amount") or 0.0), 2),
            float(c.get("hoursLeft") if c.get("hoursLeft") is not None else 999.0),
            round(float(c.get("threshold") or 0.0), 2),
        )
    )
    top = urgent[0]
    thr = round(float(top.get("threshold") or 0.0), 2)
    amt = round(float(top.get("amount") or 0.0), 2)
    return {
        "id": str(top.get("id") or ""),
        "title": str(top.get("title") or "美团神券"),
        "amount": amt,
        "threshold": thr,
        "priceLimit": str(top.get("priceLimit") or ("无门槛" if thr <= 0 else f"满{thr:g}可用")),
        "validTimeDesc": str(top.get("validTimeDesc") or ""),
        "expireLabel": str(top.get("expireLabel") or "今晚到期"),
        "hoursLeft": top.get("hoursLeft"),
        "scope": str(top.get("scope") or "platform"),
    }


def _pick_sprint_target_coupon(
    coupons: list[dict[str, Any]] | None,
    now: datetime | None = None,
) -> dict[str, Any] | None:
    """选出最适合「神券卡点王炸」专场的目标大额满减神券（优先临期有门槛神券，次选最大有门槛神券）。"""
    annotated = _annotate_coupons_list(coupons, now=now)
    threshold_cpns = [
        c
        for c in annotated
        if float(c.get("amount") or 0.0) > 0 and float(c.get("threshold") or 0.0) > 0
    ]
    if not threshold_cpns:
        return None
    threshold_cpns.sort(
        key=lambda c: (
            0 if c.get("isExpiringSoon") else 1,
            -round(float(c.get("amount") or 0.0), 2),
            float(c.get("hoursLeft") if c.get("hoursLeft") is not None else 999.0),
            round(float(c.get("threshold") or 0.0), 2),
        )
    )
    top = threshold_cpns[0]
    thr = round(float(top.get("threshold") or 0.0), 2)
    amt = round(float(top.get("amount") or 0.0), 2)
    return {
        "id": str(top.get("id") or ""),
        "title": str(top.get("title") or "美团神券"),
        "amount": amt,
        "threshold": thr,
        "priceLimit": str(top.get("priceLimit") or f"满{thr:g}可用"),
        "validTimeDesc": str(top.get("validTimeDesc") or ""),
        "isExpiringSoon": bool(top.get("isExpiringSoon")),
        "expireLabel": str(top.get("expireLabel") or ""),
        "hoursLeft": top.get("hoursLeft"),
        "scope": str(top.get("scope") or "platform"),
        "poiId": str(top.get("poiId") or ""),
        "shopName": str(top.get("shopName") or ""),
    }


def _coupon_matches_shop(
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
        if external_poi_id and c_poi and c_poi == external_poi_id:
            return True
        c_shop = _normalize_restaurant_name(str(coupon.get("shopName") or coupon.get("shop_name") or ""))
        norm_shop = _normalize_restaurant_name(shop_name)
        return bool(c_shop and norm_shop and (c_shop in norm_shop or norm_shop in c_shop))
    return False


def _is_coupons_stale(synced_at: str | None, now: datetime | None = None, ttl_minutes: int = 15) -> bool:
    if not synced_at:
        return True
    dt = _parse_iso_datetime(synced_at)
    if dt is None:
        return True
    ref = now or utc_now()
    return (ref - dt) > timedelta(minutes=ttl_minutes)


def _trigger_background_coupon_sync(user_id: str, bridge: Any, force_refresh: bool = False) -> bool:
    """Trigger a lightweight non-blocking read-only coupon sync once per user when uncached or stale."""
    if not user_id or not hasattr(bridge, "sync_real_coupons"):
        return False
    with _POST_LOGIN_SYNC_GUARD:
        if user_id in _COUPON_SYNC_ACTIVE:
            return False
        _COUPON_SYNC_ACTIVE.add(user_id)

    def _worker() -> None:
        try:
            if bridge.is_logged_in():
                bridge.sync_real_coupons(force_refresh=force_refresh)
        except Exception:
            logger.exception("Background coupon sync failed for user %s", user_id)
        finally:
            with _POST_LOGIN_SYNC_GUARD:
                _COUPON_SYNC_ACTIVE.discard(user_id)

    Thread(target=_worker, name=f"mt-cpn-{user_id[:8]}", daemon=True).start()
    return True


def _best_coupon_for_shop(
    coupons: list[dict[str, Any]],
    *,
    supports_shenquan: bool,
    external_poi_id: str,
    shop_name: str,
    now: datetime | None = None,
) -> dict[str, Any] | None:
    if not coupons:
        return None
    res = compute_best_coupon(
        coupons,
        eligible_base=1e9,
        supports_shenquan=supports_shenquan,
        external_poi_id=external_poi_id,
        shop_name=shop_name,
    )
    applied = res.get("appliedCoupon")
    if not isinstance(applied, dict):
        return None
    annotated = _annotate_coupon_expiry(applied, now=now)
    return {
        "id": str(annotated.get("id") or ""),
        "title": str(annotated.get("title") or "美团红包"),
        "amount": round(float(annotated.get("amount") or 0.0), 2),
        "threshold": round(float(annotated.get("threshold") or 0.0), 2),
        "priceLimit": str(annotated.get("priceLimit") or "无门槛"),
        "scope": str(annotated.get("scope") or "platform"),
        "validTimeDesc": str(annotated.get("validTimeDesc") or ""),
        "isExpiringSoon": bool(annotated.get("isExpiringSoon")),
        "expireLabel": str(annotated.get("expireLabel") or ""),
        "hoursLeft": annotated.get("hoursLeft"),
    }


def _has_required_multi_specs(item: MenuItem) -> bool:
    raw = parse_json(getattr(item, "specs_json", "") or "", None)
    norm = _normalize_menu_specs(raw) if isinstance(raw, dict) else None
    if not isinstance(norm, dict):
        return False
    skus = norm.get("skus") or []
    attrs = norm.get("attrs") or []
    return len(skus) > 1 or len(attrs) > 0


def _evaluate_shop_coupon_combo(
    *,
    restaurant: Restaurant,
    primary_item: MenuItem,
    sibling_items: list[MenuItem],
    available_coupons: list[dict[str, Any]],
    external_poi_id: str = "",
    budget_max: float | None = None,
    must_avoid: list[str] | None = None,
    sprint_mode: bool = False,
    target_coupon: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compute real stacked promo+coupon price for a dish, enforce min-order closure by
    auto-pairing 1 clean side/drink when below min_order_amount, and auto-pair to unlock
    a larger coupon threshold (or hit exact coupon sprint threshold in sprint_mode)."""
    rest_payload = restaurant_data(restaurant)
    supports_shenquan = bool(rest_payload.get("supportsShenquan"))
    delivery_fee = round(float(restaurant.delivery_fee or 0.0), 2)
    min_order_amount = round(max(0.0, float(getattr(restaurant, "min_order_amount", 0.0) or 0.0)), 2)
    avoid_lower = [
        str(w).strip().lower()
        for w in (must_avoid or [])
        if str(w or "").strip() and str(w).strip() != "不辣"
    ]

    sprint_thr = round(float(target_coupon.get("threshold") or 0.0), 2) if isinstance(target_coupon, dict) else 0.0
    sprint_amt = round(float(target_coupon.get("amount") or 0.0), 2) if isinstance(target_coupon, dict) else 0.0

    def _cand_hits_avoid(cand_item: MenuItem) -> bool:
        if not avoid_lower:
            return False
        hay = " ".join([
            cand_item.name or "",
            cand_item.description or "",
            *parse_json(getattr(cand_item, "ingredients_json", "[]"), []),
            *parse_json(getattr(cand_item, "allergens_json", "[]"), []),
        ]).lower()
        return any(tok in hay for tok in avoid_lower)

    def _calc(items_seq: list[MenuItem]) -> dict[str, Any]:
        sub = round(sum(float(it.price or 0.0) for it in items_seq), 2)
        orig = round(
            sum(
                float(it.original_price)
                if (it.original_price and float(it.original_price) > float(it.price or 0.0))
                else float(it.price or 0.0)
                for it in items_seq
            ),
            2,
        )
        bf = round(sum(max(0.0, float(getattr(it, "box_fee", 0.0) or 0.0)) for it in items_seq), 2)
        promo_disc, promo_label, _ = _compute_promo_discount(restaurant, sub)
        eligible = round(max(0.0, sub + bf - promo_disc), 2)
        cpn_eval = (
            compute_best_coupon(
                available_coupons,
                eligible_base=eligible,
                supports_shenquan=supports_shenquan,
                external_poi_id=external_poi_id,
                shop_name=restaurant.name,
            )
            if available_coupons
            else {"appliedCoupon": None, "couponDiscount": 0.0, "nextCouponHint": None}
        )
        cpn_disc = round(float(cpn_eval.get("couponDiscount") or 0.0), 2)
        pre_cpn = round(max(0.01, sub + bf + delivery_fee - promo_disc), 2)
        after_cpn = round(max(0.01, pre_cpn - cpn_disc), 2)
        fee_info = _compute_fee_transparency(
            subtotal=sub,
            box_fee=bf,
            delivery_fee=delivery_fee,
            min_order_amount=min_order_amount,
        )
        is_sprint_hit = False
        sprint_over: float | None = None
        if sprint_mode and sprint_thr > 0 and sprint_amt > 0:
            if fee_info["meetsMinOrder"] and cpn_disc >= sprint_amt - 0.01 and eligible >= sprint_thr - 0.01:
                ov = round(max(0.0, eligible - sprint_thr), 2)
                if ov <= 8.0:
                    is_sprint_hit = True
                    sprint_over = ov
        return {
            "selectedItems": list(items_seq),
            "itemPrice": sub,
            "originalItemPrice": orig,
            "boxFee": bf,
            "deliveryFee": delivery_fee,
            "promoDiscount": promo_disc,
            "promoLabel": promo_label,
            "couponDiscount": cpn_disc,
            "appliedCoupon": cpn_eval.get("appliedCoupon"),
            "estimatedAfterCoupon": after_cpn,
            "eligibleBase": eligible,
            "meetsMinOrder": fee_info["meetsMinOrder"],
            "minOrderGap": fee_info["minOrderGap"],
            "minOrderAmount": fee_info["minOrderAmount"],
            "extraFeeTotal": fee_info["extraFeeTotal"],
            "extraFeeRatio": fee_info["extraFeeRatio"],
            "feeTag": fee_info["feeTag"],
            "totalSavings": round(max(0.0, (orig - sub) + promo_disc + cpn_disc), 2),
            "comboReason": "",
            "isCouponSprint": is_sprint_hit,
            "sprintOverspend": sprint_over,
        }

    base = _calc([primary_item])
    base["isCouponCombo"] = False
    base["comboNote"] = ""
    base["comboSummary"] = str(primary_item.name or "")

    clean_siblings = _filter_real_menu_items(list(sibling_items or []), require_stock=True)
    if len(clean_siblings) <= 1:
        return base

    primary_is_alcohol = _is_alcohol_item(primary_item)
    # 1) 神券卡点王炸专场模式：若单品已经完美卡在 [sprint_thr, sprint_thr + 3.5] 且达起送，直接返回单品大餐
    if sprint_mode and sprint_thr > 0 and sprint_amt > 0:
        if base["isCouponSprint"] and base["sprintOverspend"] is not None and base["sprintOverspend"] <= 3.5:
            return base
        sprint_cands: list[tuple[tuple[Any, ...], MenuItem, dict[str, Any], float]] = []
        for cand in clean_siblings:
            if cand.id == primary_item.id or not cand.is_available:
                continue
            if not _has_available_stock(cand):
                continue
            if _is_addon_noise_item(cand, for_addon=False):
                continue
            if not primary_is_alcohol and _is_alcohol_item(cand):
                continue
            if _cand_hits_avoid(cand):
                continue
            p = float(cand.price or 0.0)
            if p <= 0.5:
                continue
            trial = _calc([primary_item, cand])
            if not trial["meetsMinOrder"]:
                continue
            if trial["couponDiscount"] < sprint_amt - 0.01:
                continue
            if budget_max is not None and trial["estimatedAfterCoupon"] > float(budget_max) + 0.01:
                continue
            overspend = round(max(0.0, trial["eligibleBase"] - sprint_thr), 2)
            if overspend > 8.0:
                continue
            # 黄金卡点：超过门槛 <= 3.5 元
            ov_tier = 0 if overspend <= 3.5 else 1
            spec_pen = 1.5 if _has_required_multi_specs(cand) else 0.0
            fee_pen = 2.0 if trial["feeTag"]["level"] == "assassin" else (-0.8 if trial["feeTag"]["level"] == "honest" else 0.0)
            s_key = (
                ov_tier,
                round(trial["estimatedAfterCoupon"] + spec_pen * 0.4 + fee_pen * 0.4, 2),
                overspend,
                spec_pen,
                -float(cand.sales_count or 0),
            )
            sprint_cands.append((s_key, cand, trial, overspend))
        if sprint_cands:
            sprint_cands.sort(key=lambda row: row[0])
            _, best_addon, best_trial, matched_ov = sprint_cands[0]
            # 若单品本身也在宽容卡点且比 2 件套更省钱/溢出更小，保留单品
            if base["isCouponSprint"] and base["sprintOverspend"] is not None:
                base_tier = 0 if base["sprintOverspend"] <= 3.5 else 1
                best_tier = 0 if matched_ov <= 3.5 else 1
                if (base_tier, base["estimatedAfterCoupon"], base["sprintOverspend"]) <= (
                    best_tier,
                    best_trial["estimatedAfterCoupon"],
                    matched_ov,
                ):
                    return base
            cpn_title = str((best_trial.get("appliedCoupon") or {}).get("title") or (target_coupon or {}).get("title") or "美团神券")
            best_trial["isCouponCombo"] = True
            best_trial["isCouponSprint"] = True
            best_trial["sprintOverspend"] = matched_ov
            best_trial["comboReason"] = "min_order_and_coupon" if not base["meetsMinOrder"] else "coupon_sprint"
            best_trial["comboSummary"] = f"{primary_item.name} + {best_addon.name}"
            best_trial["comboNote"] = (
                f"自动搭上「{best_addon.name}」刚好卡点 ¥{best_trial['eligibleBase']:g}，"
                f"吃满「{cpn_title}」满{sprint_thr:g}减{sprint_amt:g}，整套到手仅 ¥{best_trial['estimatedAfterCoupon']:g}！"
            )
            return best_trial
        return base

    # 2) 常规模式：收集可达的更高门槛神券，同时如果单品未达起送价，无神券也要主动配 1 件搭子过起送！
    need_min_order_fix = not base["meetsMinOrder"] and min_order_amount > 0
    norm_shop_name = _normalize_restaurant_name(restaurant.name)
    target_thresholds: dict[float, float] = {}
    for cpn in available_coupons or []:
        if not isinstance(cpn, dict):
            continue
        amt = round(float(cpn.get("amount") or 0.0), 2)
        thr = round(float(cpn.get("threshold") or 0.0), 2)
        if amt <= base["couponDiscount"] + 0.5 or thr <= base["eligibleBase"]:
            continue
        scope = str(cpn.get("scope") or "platform").strip().lower()
        if scope == "shenquan" and not supports_shenquan:
            continue
        if scope == "shop":
            c_poi = str(cpn.get("poiId") or "").strip()
            c_shop = _normalize_restaurant_name(str(cpn.get("shopName") or ""))
            poi_match = bool(external_poi_id and c_poi and c_poi == external_poi_id)
            name_match = bool(c_shop and norm_shop_name and (c_shop in norm_shop_name or norm_shop_name in c_shop))
            if not (poi_match or name_match):
                continue
        gap_val = round(thr - base["eligibleBase"], 2)
        if gap_val <= 0 or gap_val > 30.0:
            continue
        if thr not in target_thresholds or amt > target_thresholds[thr]:
            target_thresholds[thr] = amt

    if not need_min_order_fix and not target_thresholds:
        return base

    # Evaluate every valid in-stock sibling add-on for:
    # (a) bridging min_order_amount cleanly (bonus if it also unlocks a bigger coupon!), and/or
    # (b) unlocking a larger coupon threshold cleanly within budget_max.
    candidates: list[tuple[tuple[Any, ...], MenuItem, dict[str, Any], float, str]] = []
    min_cpn_gap = min((round(thr - base["eligibleBase"], 2) for thr in target_thresholds), default=0.0)
    max_cpn_gap = max((round(thr - base["eligibleBase"], 2) for thr in target_thresholds), default=0.0)
    min_ord_gap_val = float(base["minOrderGap"] or 0.0)

    for cand in clean_siblings:
        if cand.id == primary_item.id or not cand.is_available:
            continue
        if not _has_available_stock(cand):
            continue
        if _is_addon_noise_item(cand, for_addon=False):
            continue
        if not primary_is_alcohol and _is_alcohol_item(cand):
            continue
        if _cand_hits_avoid(cand):
            continue
        p = float(cand.price or 0.0)
        cand_bf = max(0.0, float(getattr(cand, "box_fee", 0.0) or 0.0))
        if p <= 0.5:
            continue

        # 粗剪枝：既够不到起送差额、也够不到神券门槛差额的搭子直接跳过
        can_reach_min_ord = need_min_order_fix and p >= max(0.5, min_ord_gap_val - 0.01)
        can_reach_cpn = bool(target_thresholds) and (p + cand_bf) >= max(0.5, min_cpn_gap * 0.75) and p <= max_cpn_gap + 18.0
        if not can_reach_min_ord and not can_reach_cpn:
            continue

        trial = _calc([primary_item, cand])
        unlocks_coupon = trial["couponDiscount"] > base["couponDiscount"] + 0.5
        fixes_min_order = need_min_order_fix and trial["meetsMinOrder"]

        if not fixes_min_order and not unlocks_coupon:
            continue

        # Strictly respect user budget ceiling when specified
        if budget_max is not None and trial["estimatedAfterCoupon"] > float(budget_max) + 0.01:
            continue

        extra_net = round(trial["estimatedAfterCoupon"] - base["estimatedAfterCoupon"], 2)
        if fixes_min_order:
            # 单品原本起送不了：允许搭子合理增加实付以跨过起送价，但无预算上限时防止为了凑 3 元起送硬搭超贵大菜
            if budget_max is None and not unlocks_coupon and p > max(min_ord_gap_val + 16.0, 22.0):
                continue
            reason_code = "min_order_and_coupon" if unlocks_coupon else "min_order"
        else:
            # 单品本身已达起送（或搭子未跨起送仅踩神券）：沿用原有神券凑单净增不超过 ¥5 约束
            if extra_net > 5.0:
                continue
            reason_code = "coupon"

        applied_thr = round(float((trial.get("appliedCoupon") or {}).get("threshold") or 0.0), 2)
        overspend = max(0.0, round(trial["eligibleBase"] - applied_thr, 2)) if applied_thr > 0 else 0.0
        min_overshoot = max(0.0, round(trial["itemPrice"] - min_order_amount, 2)) if min_order_amount > 0 else 0.0
        spec_penalty = 1.5 if _has_required_multi_specs(cand) else 0.0
        fee_pen = 2.0 if trial["feeTag"]["level"] == "assassin" else (-0.8 if trial["feeTag"]["level"] == "honest" else 0.0)

        # 满足起送价的方案永远绝对前置（0 优于 1）
        min_order_rank = 0 if trial["meetsMinOrder"] else 1
        min_order_pen = 0.0 if trial["meetsMinOrder"] else min(6.0, 2.0 + trial["minOrderGap"] * 0.3)
        if fixes_min_order:
            # 既跨起送又踩满神券的方案，若券后价格低则极度靠前
            rank_key: tuple[Any, ...] = (
                min_order_rank,
                round(trial["estimatedAfterCoupon"] + spec_penalty * 0.4 + fee_pen * 0.3 - (2.5 if unlocks_coupon else 0.0), 2),
                0 if unlocks_coupon else 1,
                round(min_overshoot * 0.5 + (overspend * 0.4 if unlocks_coupon else 0.0) - trial["couponDiscount"] * 0.35 + spec_penalty, 3),
                min_overshoot,
                -float(cand.sales_count or 0),
            )
        else:
            rank_key = (
                min_order_rank,
                round(trial["estimatedAfterCoupon"] + spec_penalty * 0.4 + min_order_pen * 0.5 + fee_pen * 0.25, 2),
                0 if unlocks_coupon else 1,
                round(extra_net * 2.0 + overspend * 0.6 - trial["couponDiscount"] * 0.35 + spec_penalty + min_order_pen, 3),
                overspend,
                -float(cand.sales_count or 0),
            )
        candidates.append((rank_key, cand, trial, applied_thr, reason_code))

    if not candidates:
        return base

    candidates.sort(key=lambda row: row[0])
    _, best_addon, best_trial, matched_thr, best_reason = candidates[0]
    cpn_title = str((best_trial.get("appliedCoupon") or {}).get("title") or "美团神券")
    best_trial["isCouponCombo"] = True
    best_trial["comboReason"] = best_reason
    best_trial["comboSummary"] = f"{primary_item.name} + {best_addon.name}"
    thr_desc = f" ¥{matched_thr:g} 门槛" if matched_thr > 0 else "神券门槛"
    if best_reason == "min_order_and_coupon":
        best_trial["comboNote"] = (
            f"单点差 ¥{base['minOrderGap']:g} 起送，自动搭上「{best_addon.name}」刚好过起送且踩中{thr_desc}，"
            f"叠「{cpn_title}」立减 ¥{best_trial['couponDiscount']:g}，整套券后约 ¥{best_trial['estimatedAfterCoupon']:g}！"
        )
    elif best_reason == "min_order":
        cpn_part = (
            f"叠「{cpn_title}」省 ¥{best_trial['couponDiscount']:g}后"
            if best_trial["couponDiscount"] > 0
            else ""
        )
        best_trial["comboNote"] = (
            f"单点差 ¥{base['minOrderGap']:g} 起送，自动搭上「{best_addon.name}」刚好跨过 ¥{min_order_amount:g} 起送，"
            f"{cpn_part}整套到手约 ¥{best_trial['estimatedAfterCoupon']:g}，可直接下单！"
        )
    else:
        best_trial["comboNote"] = (
            f"自动搭上「{best_addon.name}」刚好踩中{thr_desc}，"
            f"叠「{cpn_title}」立减 ¥{best_trial['couponDiscount']:g}，整套券后约 ¥{best_trial['estimatedAfterCoupon']:g}！"
        )
    return best_trial


def _select_best_value_deal(
    *,
    restaurant: Restaurant,
    safe_rows: list[MenuItem],
    available_coupons: list[dict[str, Any]],
    external_poi_id: str = "",
    max_price: float | None = None,
    prefer_cheapest: bool = False,
    must_avoid: list[str] | None = None,
    candidate_limit: int = 10,
    sprint_mode: bool = False,
    target_coupon: dict[str, Any] | None = None,
) -> tuple[MenuItem, dict[str, Any], int] | None:
    """从门店菜单中筛选多达 candidate_limit 道实惠正餐与神券门槛候选菜，逐一试算
    `_evaluate_shop_coupon_combo`，择优挑出「真正达起送可下单 + 预算内 + 管饱正餐 + 折扣省钱最大 + 实诚低费」的最佳方案。"""
    clean_pool_raw = [m for m in safe_rows if not _is_addon_noise_item(m, for_addon=False)]
    if not clean_pool_raw:
        return None
    non_alcohol_pool = [m for m in clean_pool_raw if not _is_alcohol_item(m)]
    clean_pool = non_alcohol_pool if non_alcohol_pool else clean_pool_raw
    if sprint_mode:
        # 神券卡点吃大餐专场：优先排除纯下酒素小菜（蒜蓉茄子/拍黄瓜/卤水花生等）当主菜，保留它们作为搭子候选
        non_cold_side_pool = [m for m in clean_pool if not _is_bbq_side_or_cold_dish(m)]
        if non_cold_side_pool:
            clean_pool = non_cold_side_pool

    rest_payload = restaurant_data(restaurant)
    supports_shenquan = bool(rest_payload.get("supportsShenquan"))
    min_order_amount = round(max(0.0, float(getattr(restaurant, "min_order_amount", 0.0) or 0.0)), 2)
    best_cpn = (
        target_coupon
        if (sprint_mode and isinstance(target_coupon, dict))
        else (
            _best_coupon_for_shop(
                available_coupons,
                supports_shenquan=supports_shenquan,
                external_poi_id=external_poi_id,
                shop_name=restaurant.name,
            )
            if available_coupons
            else None
        )
    )
    max_cpn_amt = round(float(best_cpn.get("amount") or 0.0), 2) if isinstance(best_cpn, dict) else 0.0
    max_cpn_thr = round(float(best_cpn.get("threshold") or 0.0), 2) if isinstance(best_cpn, dict) else 0.0

    annotated: list[tuple[MenuItem, int, int, float, int]] = []
    for m in clean_pool:
        tier = _classify_meal_tier(m, restaurant)
        has_img = 1 if _is_valid_http_image(getattr(m, "image_url", "")) else 0
        price = round(float(m.price or 0.0), 2)
        sales = int(m.sales_count or 0)
        annotated.append((m, tier, has_img, price, sales))

    if sprint_mode and max_cpn_thr > 0:
        price_floor = max(6.0, round(max_cpn_thr * 0.32, 2))
        price_ceiling = round(max_cpn_thr + 9.0, 2)
    elif max_price is not None:
        price_floor = min(7.0, float(max_price))
        price_ceiling = max(float(max_price) + 18.0, float(max_price) + max_cpn_amt + 4.0, min_order_amount + 8.0)
    else:
        price_floor = 7.0
        price_ceiling = max(46.0, max_cpn_thr + 12.0, min_order_amount + 12.0)

    in_band = [row for row in annotated if price_floor <= row[3] <= price_ceiling]
    chosen: list[tuple[MenuItem, int]] = []
    seen_ids: set[str] = set()

    def _add_rows(rows: list[tuple[MenuItem, int, int, float, int]], cap: int) -> None:
        added = 0
        for m, tier, _img, _p, _s in rows:
            if m.id in seen_ids:
                continue
            chosen.append((m, tier))
            seen_ids.add(m.id)
            added += 1
            if added >= cap or len(chosen) >= candidate_limit:
                break

    band_meals = [r for r in in_band if r[1] >= 2]
    if sprint_mode and max_cpn_thr > 0:
        # 专场桶 1：本身就卡在 [thr - 1, thr + 4] 的单品大餐
        direct_sprint = sorted(
            [r for r in band_meals if max_cpn_thr - 1.5 <= r[3] <= max_cpn_thr + 6.0],
            key=lambda r: (0 if r[3] >= max_cpn_thr else 1, abs(r[3] - max_cpn_thr), -r[2], -r[4]),
        )
        _add_rows(direct_sprint, 4)
        # 专场桶 2：主菜价位在 [thr * 0.45, thr - 2]，最容易配 1 个小食/饮品刚好卡点满门槛的正餐
        pairable_sprint = sorted(
            [r for r in band_meals if r[3] < max_cpn_thr - 1.0],
            key=lambda r: (-r[2], abs(r[3] - max_cpn_thr * 0.65), -r[4]),
        )
        _add_rows(pairable_sprint, 4)
    else:
        # 桶 1a：优先已经直接达起送价的实惠主力正餐（避免全挑低于起送价的诱饵单品）
        if min_order_amount > 0:
            band_meals_ready = sorted(
                [r for r in band_meals if r[3] + 0.01 >= min_order_amount],
                key=lambda r: (-r[2], r[3], -r[4]),
            )
            _add_rows(band_meals_ready, 3)

        # 桶 1b：目标价格带内最实惠的主力正餐（即使低于起送也可由 _evaluate_shop_coupon_combo 配 1 件搭子过起送）
        band_meals_cheap = sorted(band_meals, key=lambda r: (-r[2], r[3], -r[4]))
        _add_rows(band_meals_cheap, 3)

        # 桶 2：目标价格带内接近神券门槛/高人气的正餐王炸（例如 35~36 元叠满35减16变19~20元）
        if len(chosen) < candidate_limit and band_meals:
            coupon_target = max_cpn_thr if max_cpn_thr > 0 else (float(max_price) + 15.0 if max_price is not None else 35.0)
            band_meals_coupon = sorted(
                band_meals,
                key=lambda r: (-r[2], 0 if r[3] >= coupon_target - 1.0 else 1, abs(r[3] - coupon_target), -r[4]),
            )
            _add_rows(band_meals_coupon, 2)

    # 桶 3：区间内其余正餐/有分量主菜（含 tier >= 1，优先已达起送价）
    if len(chosen) < candidate_limit and in_band:
        band_rest = sorted(
            [r for r in in_band if r[1] >= 1],
            key=lambda r: (0 if (min_order_amount <= 0 or r[3] + 0.01 >= min_order_amount) else 1, -r[1], -r[2], r[3], -r[4]),
        )
        _add_rows(band_rest, candidate_limit - len(chosen))

    # 桶 4：若门店无价格带内正餐（如纯奶茶店或全是高价硬菜），从全菜单回补
    if len(chosen) < candidate_limit:
        fallback_rows = sorted(
            annotated,
            key=lambda r: (
                0 if (min_order_amount <= 0 or r[3] + 0.01 >= min_order_amount) else 1,
                -r[1],
                -r[2],
                0 if r[3] >= 8.0 else 1,
                r[3] if (max_price is not None or prefer_cheapest) else -r[4],
                -r[4],
            ),
        )
        _add_rows(fallback_rows, candidate_limit - len(chosen))

    best_tuple: tuple[tuple[Any, ...], MenuItem, dict[str, Any], int] | None = None
    delivery_fee = round(float(restaurant.delivery_fee or 0.0), 2)
    shop_has_real_food = any(t >= 1 for _, t in chosen)

    for cand, tier in chosen:
        combo = _evaluate_shop_coupon_combo(
            restaurant=restaurant,
            primary_item=cand,
            sibling_items=safe_rows,
            available_coupons=available_coupons,
            external_poi_id=external_poi_id,
            budget_max=max_price,
            must_avoid=must_avoid,
            sprint_mode=sprint_mode,
            target_coupon=target_coupon if sprint_mode else None,
        )
        after_price = round(float(combo["estimatedAfterCoupon"]), 2)
        orig_price = round(combo["originalItemPrice"] + combo["boxFee"] + delivery_fee, 2)
        total_save = round(max(0.0, orig_price - after_price), 2)
        discount_rate = total_save / max(1.0, orig_price)
        has_img = 1 if _is_valid_http_image(getattr(cand, "image_url", "")) else 0
        is_meal = 1 if tier >= 2 else 0
        is_food = 1 if (tier >= 1 or not shop_has_real_food) else 0
        filling_price = 1 if after_price >= 7.0 else 0
        meets_min = 1 if combo.get("meetsMinOrder") else 0
        fee_level = (combo.get("feeTag") or {}).get("level") or "normal"
        fee_bonus = 2.0 if fee_level == "honest" else (-4.0 if fee_level == "assassin" else 0.0)

        if sprint_mode and max_cpn_thr > 0:
            is_sprint = 1 if combo.get("isCouponSprint") else 0
            sp_ov = float(combo["sprintOverspend"]) if combo.get("sprintOverspend") is not None else 99.0
            is_golden_sprint = 1 if (is_sprint and sp_ov <= 3.5) else 0
            rank_key: tuple[Any, ...] = (
                is_food,
                meets_min,
                is_sprint,
                is_golden_sprint,
                is_meal,
                has_img,
                round(
                    -after_price * 1.4
                    - sp_ov * 1.2
                    + total_save * 0.9
                    + fee_bonus
                    + min(float(cand.sales_count or 0) / 500.0, 3.0),
                    3,
                ),
            )
        elif max_price is not None:
            eff_max = float(max_price)
            within_budget = 1 if after_price <= eff_max + 0.01 else 0
            if prefer_cheapest:
                rank_key = (
                    is_food,
                    meets_min,
                    within_budget,
                    is_meal,
                    filling_price,
                    tier,
                    -after_price,
                    total_save,
                    has_img,
                )
            else:
                rank_key = (
                    is_food,
                    meets_min,
                    within_budget,
                    is_meal,
                    filling_price,
                    tier,
                    has_img,
                    round(
                        discount_rate * 40.0
                        + min(total_save, 18.0) * 1.5
                        + (6.0 if 9.0 <= after_price <= eff_max else 0.0)
                        + fee_bonus
                        + min(float(cand.sales_count or 0) / 500.0, 4.0)
                        - max(0.0, after_price - eff_max) * 3.0
                        - (after_price * 0.12 if within_budget else 0.0),
                        3,
                    ),
                )
        elif prefer_cheapest:
            rank_key = (
                meets_min,
                is_meal,
                filling_price,
                tier,
                -after_price,
                total_save,
                has_img,
            )
        else:
            rank_key = (
                meets_min,
                is_meal,
                filling_price,
                tier,
                has_img,
                round(
                    discount_rate * 35.0
                    + min(total_save, 18.0) * 1.6
                    + (5.0 if 9.0 <= after_price <= 25.0 else 0.0)
                    + fee_bonus
                    + min(float(cand.sales_count or 0) / 500.0, 4.0)
                    - max(0.0, after_price - 28.0) * 0.5,
                    3,
                ),
            )

        if best_tuple is None or rank_key > best_tuple[0]:
            best_tuple = (rank_key, cand, combo, tier)

    if best_tuple is None:
        return None
    return best_tuple[1], best_tuple[2], best_tuple[3]


def _find_smart_addons(
    menu_rows: list[MenuItem],
    *,
    gap: float,
    exclude_ids: set[str],
    limit: int = 5,
    restaurant: Restaurant | None = None,
    current_subtotal: float | None = None,
    current_box_fee: float = 0.0,
    target_threshold: float | None = None,
    gap_mode: str = "coupon",
) -> list[dict[str, Any]]:
    """Select the cleanest 3-5 same-shop add-on dishes to bridge a coupon / promo / min-order gap.

    Accounts for:
    - Stock > 0 & multi-SKU stock availability;
    - Filtering <= ¥0.5 collector-welfare / non-standalone pseudo-items while keeping normal rice/egg/drinks/sides;
    - Real box_fee inclusion and store promo-tier step simulation so cross-tier promo jumps never cause
      false `meetsGap=True` claims when `eligible_base = subtotal + box_fee - promo_discount` drops back below threshold.
    """
    safe_gap = round(max(0.5, float(gap or 0.0)), 2)
    mode = str(gap_mode or "coupon").strip().lower()
    cur_sub = round(max(0.0, float(current_subtotal)), 2) if current_subtotal is not None else None
    cur_box = round(max(0.0, float(current_box_fee or 0.0)), 2)
    cur_promo = 0.0
    cur_eligible = 0.0
    max_promo_jump = 0.0
    if mode == "coupon" and restaurant is not None and cur_sub is not None:
        cur_promo, _, _ = _compute_promo_discount(restaurant, cur_sub)
        cur_eligible = round(max(0.0, cur_sub + cur_box - cur_promo), 2)
        if target_threshold is not None and target_threshold > 0:
            safe_gap = round(max(0.01, float(target_threshold) - cur_eligible), 2)
        # 估算可能跨过的最高满减增量，放宽价格搜索天花板以便找到真正越过满减反噬区的凑单菜
        raw_tiers = parse_json(getattr(restaurant, "discounts_json", "[]"), [])
        if not raw_tiers and getattr(restaurant, "discount_rule", ""):
            raw_tiers = parse_discount_tiers(str(restaurant.discount_rule))
        if isinstance(raw_tiers, list):
            for t in raw_tiers:
                if isinstance(t, dict):
                    try:
                        d_val = float(t.get("discount") or 0.0)
                        if d_val > cur_promo:
                            max_promo_jump = max(max_promo_jump, round(d_val - cur_promo, 2))
                    except (TypeError, ValueError):
                        pass

    candidate_rows = _filter_real_menu_items(list(menu_rows or []), require_stock=True)
    price_ceiling = max(safe_gap + 22.0 + max_promo_jump, safe_gap * 2.4 + max_promo_jump)
    scored: list[tuple[tuple[int, float, float], MenuItem, bool, float, float, str]] = []
    for item in candidate_rows:
        if not item.is_available or item.id in exclude_ids:
            continue
        if not _has_available_stock(item):
            continue
        if _is_addon_noise_item(item, for_addon=True):
            continue
        price = round(float(item.price or 0.0), 2)
        item_box = round(max(0.0, float(getattr(item, "box_fee", 0.0) or 0.0)), 2)
        if price <= 0.5 or price > price_ceiling:
            continue
        # Exclude tiny <¥1 items when gap is much larger unless nothing else exists
        if price < 1.0 and safe_gap >= 3.0:
            continue

        promo_backlash = False
        if mode == "coupon":
            if restaurant is not None and cur_sub is not None:
                new_sub = round(cur_sub + price, 2)
                new_promo, _, _ = _compute_promo_discount(restaurant, new_sub)
                new_eligible = round(max(0.0, new_sub + cur_box + item_box - new_promo), 2)
                net_gain = round(new_eligible - cur_eligible, 2)
                if target_threshold is not None and target_threshold > 0:
                    meets = new_eligible + 1e-6 >= float(target_threshold)
                else:
                    meets = net_gain + 1e-6 >= safe_gap
                if (price + item_box) + 1e-6 >= safe_gap and not meets and new_promo > cur_promo:
                    promo_backlash = True
            else:
                net_gain = round(price + item_box, 2)
                meets = net_gain + 1e-6 >= safe_gap
        else:
            net_gain = price
            meets = net_gain + 1e-6 >= safe_gap

        extra = round(max(0.0, net_gain - safe_gap), 2) if meets else round(max(0.0, safe_gap - net_gain), 2)
        is_multi = _has_required_multi_specs(item)
        # Tier 0: meets gap with <= 8 overspend; Tier 1: meets gap with <= 16 overspend; Tier 2: close below gap
        if meets and extra <= 8.0:
            tier = 0
            reason = (
                "精准踩线！加它直接吃满优惠"
                if extra <= 2.5
                else f"只多 ¥{extra:g}，顺手带一份把券榨干"
            )
        elif meets and extra <= 16.0:
            tier = 1
            reason = "人气凑单搭子 · 加它立解锁优惠"
        elif meets:
            tier = 2
            reason = "加购后可稳稳吃满优惠门槛"
        elif promo_backlash:
            tier = 3
            reason = f"触发门店满减后神券门槛仍差 ¥{extra:g}（建议再搭一个小食）"
        elif net_gain >= safe_gap * 0.45:
            tier = 3
            reason = f"加一份还差 ¥{extra:g}（可搭配或点 2 份）"
        else:
            tier = 4
            reason = "高分凑单配菜"
        spec_pen = 1.0 if is_multi else 0.0
        scored.append(
            ((tier, extra + spec_pen * 1.5, -float(item.sales_count or 0)), item, meets, extra, net_gain, reason)
        )

    scored.sort(key=lambda row: row[0])
    out: list[dict[str, Any]] = []
    for _, item, meets, extra, net_gain, reason in scored[:limit]:
        out.append(
            {
                "item": menu_data(item),
                "meetsGap": meets,
                "extraOverGap": extra if meets else 0.0,
                "remainingAfterAdd": 0.0 if meets else extra,
                "netEligibleGain": round(net_gain, 2),
                "reason": reason,
            }
        )
    return out


@app.get("/api/meituan/status")
def meituan_session_status(
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    try:
        bridge = get_meituan_bridge(user.id)
        _sync_bridge_db_counts(db, user.id, bridge)
        return {"success": True, "data": bridge.get_status()}
    except Exception as exc:
        logger.exception("Failed to read Meituan status for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "获取美团连接状态"))


@app.post("/api/meituan/open-verify")
def meituan_open_verify(
    payload: MeituanVerifyWindowRequest | None = None,
    user: User = Depends(current_user),
) -> dict[str, Any]:
    try:
        bridge = get_meituan_bridge(user.id)
        target_url = (payload.url if payload else "").strip() or str(bridge.get_status().get("verifyUrl") or "")
        res = bridge.open_verify_window(target_url)
        return {"success": True, "data": res}
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, _friendly_api_error(exc, "打开安全验证窗口"))
    except Exception as exc:
        logger.exception("Failed to open Meituan verify window for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "打开美团安全验证窗口"))


@app.post("/api/meituan/verify")
def meituan_verify_session(
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    bridge = get_meituan_bridge(user.id)
    try:
        res = dict(bridge.verify_session())
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, _friendly_api_error(exc, "校验美团登录态"))
    except Exception as exc:
        logger.exception("Failed to verify Meituan session for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "校验美团登录态"))

    if res.get("loggedIn"):
        _sync_initial_nearby_shops(bridge, db, user.id, res)
        _trigger_background_post_login_sync(user.id, sync_shops=False, sync_orders=True)
    else:
        with write_lock:
            deactivate_stale_live_shops(db, user_id=user.id)
        _sync_bridge_db_counts(db, user.id, bridge)
        st = bridge.get_status()
        res.setdefault("syncedShops", 0)
        res.setdefault("needsVerification", bool(st.get("needsVerification")))
        res.setdefault("verifyUrl", st.get("verifyUrl"))
    return {"success": True, "data": res}


@app.post("/api/meituan/import-cookie")
def meituan_import_cookie(
    payload: MeituanImportCookieRequest,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    bridge = get_meituan_bridge(user.id)
    try:
        res = dict(bridge.import_cookie_string(payload.cookie))
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, _friendly_api_error(exc, "导入美团 Cookie"))
    except Exception as exc:
        logger.exception("Failed to import Meituan cookie for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "导入美团 Cookie"))

    if res.get("loggedIn"):
        _sync_initial_nearby_shops(bridge, db, user.id, res)
        _trigger_background_post_login_sync(user.id, sync_shops=False, sync_orders=True)
    else:
        st = bridge.get_status()
        res.setdefault("syncedShops", 0)
        res.setdefault("needsVerification", bool(st.get("needsVerification")))
        res.setdefault("verifyUrl", st.get("verifyUrl"))
    return {"success": True, "data": res}


@app.post("/api/meituan/location")
def meituan_set_location(
    payload: MeituanLocationRequest,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    try:
        bridge = get_meituan_bridge(user.id)
        prev_status = bridge.get_status()
        prev_loc = prev_status.get("location") or {}
        prev_lat = float(prev_loc.get("lat") or 0.0)
        prev_lng = float(prev_loc.get("lng") or 0.0)
        prev_city = _extract_city(prev_loc)
        prev_loc_key = _bridge_location_key(bridge, prev_status)

        try:
            res = dict(
                bridge.set_location(
                    payload.lat,
                    payload.lng,
                    payload.address or "",
                    payload.source or "manual",
                    coord_type=payload.coordType or "gcj02",
                )
            )
        except TypeError:
            res = dict(
                bridge.set_location(
                    payload.lat,
                    payload.lng,
                    payload.address or "",
                    payload.source or "manual",
                )
            )

        # 地址无法识别时，直接返回诚实提示，绝不关闭现有门店或重置到北京！
        if res.get("ok") is False or res.get("resolved") is False:
            return {"success": True, "data": res}

        new_loc = res.get("location") or {}
        new_lat = float(new_loc.get("lat") or 0.0)
        new_lng = float(new_loc.get("lng") or 0.0)
        new_city = _extract_city(new_loc)
        new_status = res.get("status") if isinstance(res.get("status"), dict) else None
        new_loc_key = _bridge_location_key(bridge, new_status) or _make_location_key(new_lat, new_lng)

        moved = abs(new_lat - prev_lat) > 0.003 or abs(new_lng - prev_lng) > 0.003
        city_changed = bool(prev_city and new_city and prev_city != new_city)
        key_changed = bool(prev_loc_key and new_loc_key and prev_loc_key != new_loc_key)

        if moved or city_changed or key_changed:
            warm_count = 0
            if new_loc_key:
                with write_lock:
                    warm_count = _activate_cached_shops_for_location(db, user.id, new_loc_key)

            if warm_count > 0:
                res["warmCacheHit"] = True
                res["cachedShops"] = warm_count
                _sync_bridge_db_counts(db, user.id, bridge)
                # If reactivated same-location snapshots are older than TTL, silently refresh in background (SWR)
                if bridge.is_logged_in():
                    now_loc = utc_now()
                    warm_rows = db.scalars(
                        select(Restaurant).where(
                            Restaurant.source_type == "live_real",
                            Restaurant.owner_user_id == user.id,
                            Restaurant.location_key == new_loc_key,
                            Restaurant.is_open.is_(True),
                        )
                    ).all()
                    if warm_rows and all(_is_expired(r.expires_at, now_loc) for r in warm_rows):
                        res["refreshStarted"] = _trigger_background_post_login_sync(
                            user.id,
                            sync_shops=True,
                            sync_orders=False,
                            expected_location_key=new_loc_key or None,
                        )
            else:
                res["warmCacheHit"] = False
                with write_lock:
                    deactivate_stale_live_shops(db, user_id=user.id)
                if hasattr(bridge, "invalidate_menu_cache"):
                    bridge.invalidate_menu_cache()
                _sync_bridge_db_counts(db, user.id, bridge)
                if bridge.is_logged_in():
                    res["refreshStarted"] = _trigger_background_post_login_sync(
                        user.id,
                        sync_shops=True,
                        sync_orders=False,
                        expected_location_key=new_loc_key or None,
                    )

        return {"success": True, "data": res}
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, _friendly_api_error(exc, "更新美团定位"))
    except Exception as exc:
        logger.exception("Failed to update Meituan location for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "更新美团定位"))


@app.post("/api/meituan/auth/send-code")
def meituan_auth_send_code(payload: MeituanSendCodeRequest, user: User = Depends(current_user)) -> dict[str, Any]:
    try:
        return {"success": True, "data": get_meituan_bridge(user.id).send_sms_code(payload.phone)}
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, _friendly_api_error(exc, "发送美团验证码"))
    except Exception as exc:
        logger.exception("Failed to send Meituan SMS code for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "发送美团验证码"))


@app.post("/api/meituan/auth/verify-code")
def meituan_auth_verify_code(
    payload: MeituanVerifyCodeRequest,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    bridge = get_meituan_bridge(user.id)
    try:
        res = dict(bridge.verify_sms_login(payload.phone, payload.code))
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, _friendly_api_error(exc, "美团验证码登录"))
    except Exception as exc:
        logger.exception("Failed to verify Meituan SMS login for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "美团验证码登录"))

    if res.get("loggedIn"):
        _sync_initial_nearby_shops(bridge, db, user.id, res)
        _trigger_background_post_login_sync(user.id, sync_shops=False, sync_orders=True)
    else:
        st = bridge.get_status()
        res.setdefault("syncedShops", 0)
        res.setdefault("needsVerification", bool(st.get("needsVerification")))
        res.setdefault("verifyUrl", st.get("verifyUrl"))
    return {"success": True, "data": res}


@app.post("/api/meituan/logout")
def meituan_logout(user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    try:
        bridge = get_meituan_bridge(user.id)
        res = bridge.logout_session()
        with write_lock:
            deactivate_stale_live_shops(db, user_id=user.id)
        _sync_bridge_db_counts(db, user.id, bridge)
        return {"success": True, "data": res}
    except Exception as exc:
        logger.exception("Failed to logout Meituan account for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "退出美团账号"))


@app.post("/api/meituan/login")
def meituan_open_login(
    payload: MeituanLoginWindowRequest | None = None,
    user: User = Depends(current_user),
) -> dict[str, Any]:
    try:
        prefill = payload.prefillPhone if payload else ""
        data = get_meituan_bridge(user.id).open_login_window(auto_close=True, prefill_phone=prefill)
        return {"success": True, "data": data}
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, _friendly_api_error(exc, "打开美团登录窗口"))
    except Exception as exc:
        logger.exception("Failed to open Meituan login window for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "打开美团登录窗口"))


class MeituanLiveViewStartRequest(BaseModel):
    mode: str = "h5"
    url: str = ""


class MeituanLiveViewInputRequest(BaseModel):
    type: str
    x: float | None = None
    y: float | None = None
    toX: float | None = None
    toY: float | None = None
    text: str | None = None
    key: str | None = None
    deltaX: float | None = None
    deltaY: float | None = None


@app.post("/api/meituan/live-view/start")
def meituan_live_view_start(
    payload: MeituanLiveViewStartRequest | None = None,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    bridge = get_meituan_bridge(user.id)
    try:
        mode = payload.mode if payload else "h5"
        url = payload.url if payload else ""
        res = dict(bridge.start_live_view(mode=mode, url=url))
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, _friendly_api_error(exc, "启动美团实时画面"))
    except Exception as exc:
        logger.exception("Failed to start Meituan live-view for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "启动站内美团实时画面"))
    if res.get("justLoggedIn"):
        _sync_initial_nearby_shops(bridge, db, user.id, res)
        _trigger_background_post_login_sync(user.id, sync_shops=False, sync_orders=True)
    return {"success": True, "data": res}


@app.get("/api/meituan/live-view/frame")
def meituan_live_view_frame(
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    bridge = get_meituan_bridge(user.id)
    try:
        res = dict(bridge.get_live_view_frame())
    except Exception as exc:
        logger.exception("Failed to read Meituan live-view frame for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "读取美团实时画面"))
    # 仅在首次检测到刚刚登录成功（justLoggedIn=True）时触发一次同步，绝不在重复轮询中重复同步！
    if res.get("justLoggedIn"):
        _sync_initial_nearby_shops(bridge, db, user.id, res)
        _trigger_background_post_login_sync(user.id, sync_shops=False, sync_orders=True)
    return {"success": True, "data": res}


@app.post("/api/meituan/live-view/input")
def meituan_live_view_input(
    payload: MeituanLiveViewInputRequest,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    bridge = get_meituan_bridge(user.id)
    try:
        res = dict(bridge.send_live_view_input(payload.model_dump(exclude_none=True)))
    except Exception as exc:
        logger.exception("Failed to send Meituan live-view input for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "发送页面交互操作"))
    if res.get("justLoggedIn"):
        _sync_initial_nearby_shops(bridge, db, user.id, res)
        _trigger_background_post_login_sync(user.id, sync_shops=False, sync_orders=True)
    return {"success": True, "data": res}


@app.post("/api/meituan/live-view/stop")
def meituan_live_view_stop(user: User = Depends(current_user)) -> dict[str, Any]:
    try:
        return {"success": True, "data": get_meituan_bridge(user.id).stop_live_view()}
    except Exception as exc:
        logger.exception("Failed to stop Meituan live-view for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "关闭美团实时画面"))


@app.post("/api/meituan/close")
def meituan_close_window(user: User = Depends(current_user)) -> dict[str, Any]:
    try:
        return {"success": True, "data": get_meituan_bridge(user.id).close_window()}
    except Exception as exc:
        logger.exception("Failed to close Meituan window for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "关闭美团窗口"))


@app.post("/api/meituan/open-checkout")
def meituan_open_checkout(
    payload: MeituanCheckoutRequest,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    bridge = get_meituan_bridge(user.id)
    if not bridge.is_logged_in():
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "请先连接并登录美团账号后再打开真实下单页")

    target_url = ""
    if payload.orderId:
        order = db.get(Order, payload.orderId)
        if not order or order.customer_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "订单不存在")
        snap = db.scalar(select(OrderFulfillmentSnapshot).where(OrderFulfillmentSnapshot.order_id == order.id))
        if snap and snap.tracking_url:
            target_url = snap.tracking_url.strip()
        if not target_url:
            link = db.scalar(
                select(ProviderRestaurantLink).where(
                    ProviderRestaurantLink.restaurant_id == order.restaurant_id,
                    ProviderRestaurantLink.provider_key == "meituan",
                )
            )
            if link and link.order_url:
                target_url = link.order_url.strip()
    if not target_url and payload.restaurantId:
        rest = db.get(Restaurant, payload.restaurantId)
        if not rest:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该门店")
        if (
            rest.source_type in {"live_real", "order_history"}
            and rest.owner_user_id
            and rest.owner_user_id != user.id
        ):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该门店")
        link = db.scalar(
            select(ProviderRestaurantLink).where(
                ProviderRestaurantLink.restaurant_id == payload.restaurantId,
                ProviderRestaurantLink.provider_key == "meituan",
            )
        )
        if link and link.order_url:
            target_url = link.order_url.strip()
    if not target_url:
        target_url = (payload.url or "").strip()
    if not target_url:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "缺少可用的美团跳转链接")
    try:
        target_url = _sanitize_external_http_url(target_url) or ""
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    try:
        return {"success": True, "data": bridge.open_checkout_page(target_url)}
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, _friendly_api_error(exc, "打开美团页面"))
    except Exception as exc:
        logger.exception("Failed to open Meituan checkout page for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "打开美团页面"))


@app.post("/api/meituan/cart-handoff")
def meituan_cart_handoff(
    payload: MeituanCartHandoffRequest,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    restaurant = db.get(Restaurant, payload.restaurantId)
    if not restaurant:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该门店")
    if (
        restaurant.source_type == "live_real"
        and restaurant.owner_user_id
        and restaurant.owner_user_id != user.id
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该门店")

    link = db.scalar(
        select(ProviderRestaurantLink).where(
            ProviderRestaurantLink.restaurant_id == restaurant.id,
            ProviderRestaurantLink.provider_key == "meituan",
        )
    )
    order_url = (link.order_url or "").strip() if link else ""
    bridge = get_meituan_bridge(user.id)
    try:
        res = bridge.handoff_cart_to_meituan(order_url, restaurant.name, payload.items)
        return {"success": True, "data": res}
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, _friendly_api_error(exc, "打开美团门店页"))
    except Exception as exc:
        logger.exception("Failed Meituan cart handoff for user %s rest=%s", user.id, restaurant.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "打开美团门店页"))


@app.get("/api/marketplace/feed")
def get_marketplace_feed(
    platform: str = "meituan",
    category: str = "全部",
    q: str = "",
    sort: str = "comprehensive",
    sortBy: str | None = None,
    maxAfterCoupon: float | None = Query(default=None, ge=5.0, le=200.0),
    couponSprint: bool = False,
    refresh: bool = False,
    page: int = 1,
    loadMore: bool = False,
    freeDelivery: bool = False,
    fastDelivery: bool = False,
    highRating: bool = False,
    hasDiscount: bool = False,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    effective_sort = (sortBy or sort or "comprehensive").strip().lower()
    bridge = get_meituan_bridge(user.id)
    initial_status = bridge.get_status()
    mt_logged_in = bool(initial_status.get("loggedIn"))
    session_expired = bool(initial_status.get("sessionExpired"))
    keyword = q.strip()
    page_num = max(1, int(page or 1))
    now = utc_now()
    sync_warning: str | None = None
    fresh_rest_ids: set[str] = set()
    search_triggered = False
    search_meta: dict[str, Any] = {}

    if session_expired:
        with write_lock:
            deactivate_stale_live_shops(db, user_id=user.id)
        mt_logged_in = False
        sync_warning = initial_status.get("lastError") or "美团登录态已过期，请重新连接美团账号"

    existing_live_count = 0
    stale_same_loc_count = 0
    if mt_logged_in:
        cur_loc_key_early = _bridge_location_key(bridge, initial_status)
        existing_live_rows = db.scalars(
            select(Restaurant).where(
                Restaurant.source_type == "live_real",
                Restaurant.owner_user_id == user.id,
                Restaurant.is_open.is_(True),
            )
        ).all()
        existing_live_count = sum(1 for r in existing_live_rows if not _is_expired(r.expires_at, now))
        stale_same_loc_count = sum(
            1
            for r in existing_live_rows
            if not cur_loc_key_early or not r.location_key or r.location_key == cur_loc_key_early
        )

    # SWR (Stale-While-Revalidate): if same-location real shop snapshots already exist,
    # serve them instantaneously (<50ms) on initial browse and refresh Meituan in background!
    should_sync_blocking = bool(
        platform in {"meituan", "all"}
        and mt_logged_in
        and (keyword or refresh or loadMore or (existing_live_count == 0 and stale_same_loc_count == 0))
    )
    if (
        platform in {"meituan", "all"}
        and mt_logged_in
        and not should_sync_blocking
        and existing_live_count == 0
        and stale_same_loc_count > 0
    ):
        _trigger_background_post_login_sync(
            user.id,
            sync_shops=True,
            sync_orders=False,
            expected_location_key=cur_loc_key_early or None,
        )

    if should_sync_blocking:
        search_triggered = True
        try:
            loc_key = _bridge_location_key(bridge, initial_status)
            live_items = bridge.search_real_dishes(
                keyword or "美食",
                limit=20,
                page=page_num,
                force_refresh=(refresh or loadMore),
            )
            search_meta = getattr(bridge, "get_last_search_meta", lambda: {})() or {}
            st_after = bridge.get_status()
            if search_meta.get("sessionExpired") or st_after.get("sessionExpired"):
                session_expired = True
                mt_logged_in = False
                with write_lock:
                    deactivate_stale_live_shops(db, user_id=user.id)
                sync_warning = search_meta.get("error") or st_after.get("lastError") or "美团登录态已过期，请重新连接美团账号"
            else:
                if live_items:
                    effective_loc_key = str(search_meta.get("locationKey") or loc_key or _bridge_location_key(bridge, st_after))
                    with write_lock:
                        try:
                            synced_ids = sync_meituan_items_to_db(
                                db,
                                live_items,
                                owner_user_id=user.id,
                                location_key=effective_loc_key,
                            )
                            db.commit()
                            fresh_rest_ids.update(synced_ids)
                        except Exception:
                            db.rollback()
                            raise
                mt_logged_in = bool(st_after.get("loggedIn"))
                if search_meta.get("needsVerification") or st_after.get("needsVerification"):
                    sync_warning = search_meta.get("error") or st_after.get("lastError") or "美团触发安全验证，请先完成滑块或风控验证后再刷新"
                elif not live_items and (search_meta.get("error") or st_after.get("lastError")):
                    sync_warning = search_meta.get("error") or st_after.get("lastError")
        except Exception as exc:
            logger.exception("Marketplace live Meituan search failed for user %s", user.id)
            try:
                db.rollback()
            except Exception:
                pass
            st_after = bridge.get_status()
            mt_logged_in = bool(st_after.get("loggedIn"))
            session_expired = bool(session_expired or st_after.get("sessionExpired"))
            if session_expired:
                with write_lock:
                    deactivate_stale_live_shops(db, user_id=user.id)
            sync_warning = st_after.get("lastError") or _friendly_api_error(exc, "拉取美团实时门店")

    link_stmt = select(ProviderRestaurantLink)
    if platform != "all":
        link_stmt = link_stmt.where(ProviderRestaurantLink.provider_key == platform)
    links = db.scalars(link_stmt).all()
    link_by_rest: dict[str, ProviderRestaurantLink] = {}
    for link in links:
        if link.restaurant_id not in link_by_rest or link.provider_key == "meituan":
            link_by_rest[link.restaurant_id] = link

    sources = {s.key: s for s in db.scalars(select(ProviderSource)).all()}
    now = utc_now()
    raw_restaurants = db.scalars(
        select(Restaurant).where(Restaurant.id.in_(list(link_by_rest.keys())), Restaurant.is_open.is_(True))
    ).all() if link_by_rest else []

    visible_restaurants = [
        r for r in raw_restaurants
        if is_restaurant_visible_to_user(r, user.id, mt_logged_in, now)
    ]

    live_only_restaurants = [
        r for r in visible_restaurants
        if r.source_type == "live_real" and r.owner_user_id == user.id
    ]
    if platform in {"meituan", "all"} and mt_logged_in and not session_expired and not live_only_restaurants:
        cur_loc_key = _bridge_location_key(bridge, initial_status)
        stale_same_loc = [
            r for r in raw_restaurants
            if r.source_type == "live_real"
            and r.owner_user_id == user.id
            and r.is_open
            and (not cur_loc_key or not r.location_key or r.location_key == cur_loc_key)
        ]
        if stale_same_loc:
            live_only_restaurants = stale_same_loc
            if not sync_warning:
                sync_warning = "当前为你保留最近一次同步的附近真实门店快照，点「刷新门店」可获取实时最新在售"
    use_real_only = bool(platform in {"meituan", "all"} and mt_logged_in and live_only_restaurants)
    restaurants = live_only_restaurants if use_real_only else visible_restaurants

    available_coupons: list[dict[str, Any]] = []
    coupons_synced_at: str | None = None
    if mt_logged_in:
        available_coupons = bridge.get_synced_coupons() if hasattr(bridge, "get_synced_coupons") else []
        coupons_synced_at = bridge.get_coupons_synced_at() if hasattr(bridge, "get_coupons_synced_at") else None
        if _is_coupons_stale(coupons_synced_at, now):
            _trigger_background_coupon_sync(user.id, bridge, force_refresh=(coupons_synced_at is not None))

    annotated_coupons = _annotate_coupons_list(available_coupons, now=now) if mt_logged_in else []
    expiring_soon_cpn = _find_expiring_soon_coupon(annotated_coupons, now=now) if mt_logged_in else None
    sprint_target_cpn = _pick_sprint_target_coupon(annotated_coupons, now=now) if mt_logged_in else None

    all_categories_set: list[str] = []
    shops_payload: list[dict[str, Any]] = []

    # 一次性批量加载所有候选门店可用且有库存的菜单项，彻底消除 79+1 N+1 查询风暴
    feed_rest_ids = [r.id for r in restaurants]
    menu_rows_by_rest: dict[str, list[MenuItem]] = {}
    if feed_rest_ids:
        all_feed_menu_rows = db.scalars(
            select(MenuItem)
            .where(
                MenuItem.restaurant_id.in_(feed_rest_ids),
                MenuItem.is_available.is_(True),
                MenuItem.stock > 0,
            )
            .order_by(MenuItem.sales_count.desc())
        ).all()
        for mi in all_feed_menu_rows:
            menu_rows_by_rest.setdefault(mi.restaurant_id, []).append(mi)

    primary_cat_order = ["快餐", "主食", "面食", "火锅", "饮品", "轻食", "日料", "川菜", "韩餐", "美食"]
    for rest in restaurants:
        rest_cats = parse_json(rest.categories_json, [])
        for c in rest_cats:
            if c and c not in all_categories_set:
                all_categories_set.append(c)

        raw_menu_rows = menu_rows_by_rest.get(rest.id) or []
        display_rows = _filter_real_menu_items(raw_menu_rows, require_stock=True)
        if not display_rows:
            continue
        non_noise_display = [m for m in display_rows if not _is_addon_noise_item(m, for_addon=False)]
        # 门店封面图严禁取 ¥0.10 声明/餐具/福利等噪声菜图片，优先取有分量的正常菜品图
        img_source_pool = non_noise_display if non_noise_display else display_rows
        first_shop_img = next(
            (m.image_url for m in img_source_pool if _is_valid_http_image(getattr(m, "image_url", "")) and _classify_meal_tier(m, rest) >= 1),
            next((m.image_url for m in img_source_pool if _is_valid_http_image(getattr(m, "image_url", ""))), None),
        )
        rest_payload = restaurant_data(rest, image_url=first_shop_img)
        discount_tiers = rest_payload["discountTiers"]
        discount_rule = rest_payload["discountRule"]

        if freeDelivery and float(rest.delivery_fee or 0.0) > 0.01:
            continue
        if fastDelivery and int(rest.avg_delivery_time or 99) > 30:
            continue
        if highRating and float(rest.rating or 0.0) < 4.7:
            continue
        if hasDiscount:
            has_valid_discount = bool(discount_tiers) or bool(
                discount_rule and "暂无" not in discount_rule and "实时结算" not in discount_rule
            )
            if not has_valid_discount:
                continue

        if category and category != "全部":
            cat_hit = any(category in c for c in rest_cats) or any(category in (m.category or "") for m in display_rows)
            if not cat_hit:
                continue

        if keyword and rest.id not in fresh_rest_ids:
            kw = keyword.lower()
            text_hit = (
                kw in rest.name.lower()
                or any(kw in c.lower() for c in rest_cats)
                or any(
                    kw in m.name.lower()
                    or kw in (m.description or "").lower()
                    or any(kw in str(t).lower() for t in parse_json(m.tags_json, []))
                    for m in display_rows
                )
            )
            if not text_hit:
                continue

        link = link_by_rest[rest.id]
        source = sources.get(link.provider_key)
        spu_rows = [m for m in display_rows if not m.id.startswith("mt_live_item_")]
        is_live_rest = rest.source_type == "live_real" or rest.id.startswith("mt_live_")
        has_full_menu = (len(spu_rows) > 0) if is_live_rest else True
        # 全店仅剩公告/声明/<¥1 噪声品的异常空壳店（如「万象臻选」）直接从逛店真店列表中排除
        if not non_noise_display:
            continue
        clean_preview_pool = non_noise_display
        main_preview_items = [m for m in clean_preview_pool if float(m.price or 0.0) >= 5.0]
        preview_picks: list[MenuItem] = list(main_preview_items[:3])
        if len(preview_picks) < 3:
            seen_pick_ids = {m.id for m in preview_picks}
            for cand in clean_preview_pool:
                if cand.id not in seen_pick_ids:
                    preview_picks.append(cand)
                    seen_pick_ids.add(cand.id)
                if len(preview_picks) >= 3:
                    break
        serialized_items = [menu_data(m) for m in preview_picks]
        total_sales = (
            max((m.sales_count for m in display_rows), default=0)
            if (is_live_rest and not has_full_menu)
            else sum(m.sales_count for m in display_rows)
        )

        supports_shenquan = bool(rest_payload.get("supportsShenquan"))
        external_poi_id = link.external_restaurant_id or ""
        best_coupon = (
            _best_coupon_for_shop(
                annotated_coupons,
                supports_shenquan=supports_shenquan,
                external_poi_id=external_poi_id,
                shop_name=rest.name,
                now=now,
            )
            if (is_live_rest and mt_logged_in and annotated_coupons)
            else None
        )

        # 神券卡点专场筛选：若开启 couponSprint，仅保留支持该目标大额/临期神券且可完美用掉的门店
        if couponSprint:
            if not (is_live_rest and mt_logged_in and sprint_target_cpn):
                continue
            if not _coupon_matches_shop(
                sprint_target_cpn,
                supports_shenquan=supports_shenquan,
                external_poi_id=external_poi_id,
                shop_name=rest.name,
            ):
                continue

        # 全店仅有 ¥0.10 声明/公告/福利等噪声品的异常店铺（如「万象臻选」）禁止进入正常推荐与低价榜
        if not non_noise_display:
            if maxAfterCoupon is not None or couponSprint or effective_sort in {"cheapest", "coupon_value"}:
                continue

        # Compute real post-coupon deal preview for Marketplace "神券最值 / 到手最低 / 20元内 / 神券卡点" view
        deal_preview = None
        deal_meal_tier = 1
        if non_noise_display:
            shop_coupons_feed = annotated_coupons if (is_live_rest and mt_logged_in) else []
            picked_deal = _select_best_value_deal(
                restaurant=rest,
                safe_rows=non_noise_display,
                available_coupons=shop_coupons_feed,
                external_poi_id=external_poi_id,
                max_price=maxAfterCoupon,
                prefer_cheapest=(effective_sort == "cheapest"),
                candidate_limit=10,
                sprint_mode=bool(couponSprint and sprint_target_cpn),
                target_coupon=sprint_target_cpn if couponSprint else None,
            )
            if picked_deal:
                preview_primary, combo_eval, deal_meal_tier = picked_deal
            else:
                preview_primary = next((m for m in clean_preview_pool if float(m.price or 0.0) >= 8.0), clean_preview_pool[0])
                deal_meal_tier = _classify_meal_tier(preview_primary, rest)
                combo_eval = _evaluate_shop_coupon_combo(
                    restaurant=rest,
                    primary_item=preview_primary,
                    sibling_items=non_noise_display,
                    available_coupons=shop_coupons_feed,
                    external_poi_id=external_poi_id,
                    budget_max=maxAfterCoupon,
                    sprint_mode=bool(couponSprint and sprint_target_cpn),
                    target_coupon=sprint_target_cpn if couponSprint else None,
                )
            applied_cpn = combo_eval.get("appliedCoupon")
            cpn_amt = round(float(combo_eval.get("couponDiscount") or 0.0), 2)
            promo_amt = round(float(combo_eval.get("promoDiscount") or 0.0), 2)
            orig_total = round(
                combo_eval["originalItemPrice"] + combo_eval["boxFee"] + float(rest.delivery_fee or 0.0),
                2,
            )
            after_total = round(float(combo_eval["estimatedAfterCoupon"]), 2)
            total_save = round(max(0.0, orig_total - after_total), 2)
            meets_min_dp = bool(combo_eval.get("meetsMinOrder"))
            min_gap_dp = round(float(combo_eval.get("minOrderGap") or 0.0), 2)
            is_sprint_dp = bool(combo_eval.get("isCouponSprint"))
            sprint_ov_dp = combo_eval.get("sprintOverspend")
            fee_tag_dp = combo_eval.get("feeTag") or {"level": "normal", "label": "费率正常"}
            if not meets_min_dp:
                hl_tag = f"还差 ¥{min_gap_dp:g} 起送"
            elif is_sprint_dp and sprint_target_cpn:
                s_thr = round(float(sprint_target_cpn.get("threshold") or 0.0), 2)
                s_amt = round(float(sprint_target_cpn.get("amount") or 0.0), 2)
                hl_tag = f"卡点满{s_thr:g}减{s_amt:g} · 到手¥{after_total:g}"
            elif cpn_amt >= 10 and (maxAfterCoupon is None or after_total <= float(maxAfterCoupon) + 0.01):
                hl_tag = f"神券到手 ¥{after_total:g} · 省¥{total_save:g}"
            elif cpn_amt > 0 and total_save >= 3:
                hl_tag = f"叠券立省 ¥{total_save:g}"
            elif promo_amt > 0:
                hl_tag = f"满减省 ¥{promo_amt:g}"
            elif 7.0 <= after_total <= 16.0 and deal_meal_tier >= 2:
                hl_tag = f"十几块管饱 · ¥{after_total:g}"
            elif best_coupon and best_coupon.get("amount", 0) > 0:
                hl_tag = f"神券减 ¥{best_coupon['amount']:g}"
            else:
                hl_tag = ""
            combo_names = " + ".join(it.name for it in combo_eval["selectedItems"][:2])
            deal_preview = {
                "originalTotal": orig_total,
                "afterCouponTotal": after_total,
                "totalSavings": total_save,
                "couponTitle": applied_cpn.get("title") if isinstance(applied_cpn, dict) else (best_coupon.get("title") if best_coupon else None),
                "couponAmount": cpn_amt,
                "promoDiscount": promo_amt,
                "isCouponCombo": bool(combo_eval.get("isCouponCombo")),
                "comboReason": str(combo_eval.get("comboReason") or ""),
                "comboNote": str(combo_eval.get("comboNote") or ""),
                "comboItems": [menu_data(it) for it in combo_eval["selectedItems"]],
                "highlightTag": hl_tag,
                "comboSummary": combo_names,
                "isMeal": bool(deal_meal_tier >= 2),
                "primaryItemName": preview_primary.name,
                "meetsMinOrder": meets_min_dp,
                "minOrderGap": min_gap_dp,
                "minOrderAmount": round(float(combo_eval.get("minOrderAmount") or 0.0), 2),
                "boxFee": round(float(combo_eval.get("boxFee") or 0.0), 2),
                "deliveryFee": round(float(combo_eval.get("deliveryFee") or 0.0), 2),
                "extraFeeTotal": round(float(combo_eval.get("extraFeeTotal") or 0.0), 2),
                "extraFeeRatio": round(float(combo_eval.get("extraFeeRatio") or 0.0), 3),
                "feeTag": fee_tag_dp,
                "isCouponSprint": is_sprint_dp,
                "sprintOverspend": sprint_ov_dp,
            }

        if couponSprint:
            if not (deal_preview and deal_preview.get("meetsMinOrder") and deal_preview.get("isCouponSprint")):
                continue

        if maxAfterCoupon is not None:
            cap_val = float(maxAfterCoupon) + 0.01
            allow_drink_cat = category in {"饮品", "奶茶", "咖啡", "甜品"}
            passes_cap = bool(
                deal_preview
                and deal_preview.get("meetsMinOrder")
                and float(deal_preview["afterCouponTotal"]) <= cap_val
                and (deal_meal_tier >= 1 or allow_drink_cat)
            )
            if not passes_cap:
                # 兜底检查店内是否存在满足起送价的单品正餐在满减+适用神券后 <= maxAfterCoupon
                shop_cpns_chk = annotated_coupons if (is_live_rest and mt_logged_in) else []
                df_chk = round(float(rest.delivery_fee or 0.0), 2)
                min_ord_chk = round(max(0.0, float(getattr(rest, "min_order_amount", 0.0) or 0.0)), 2)
                for cand_m in clean_preview_pool:
                    if _classify_meal_tier(cand_m, rest) < 1:
                        continue
                    c_price = float(cand_m.price or 0.0)
                    if min_ord_chk > 0 and c_price + 0.01 < min_ord_chk:
                        continue
                    c_box = max(0.0, float(getattr(cand_m, "box_fee", 0.0) or 0.0))
                    c_promo, _, _ = _compute_promo_discount(rest, c_price)
                    c_elig = max(0.0, c_price + c_box - c_promo)
                    c_cpn_disc = 0.0
                    if shop_cpns_chk:
                        c_eval = compute_best_coupon(
                            shop_cpns_chk,
                            eligible_base=c_elig,
                            supports_shenquan=supports_shenquan,
                            external_poi_id=external_poi_id,
                            shop_name=rest.name,
                        )
                        c_cpn_disc = float(c_eval.get("couponDiscount") or 0.0)
                    est_after = round(max(0.01, c_price + c_box + df_chk - c_promo - c_cpn_disc), 2)
                    if est_after <= cap_val:
                        passes_cap = True
                        break
            if not passes_cap:
                continue

        shops_payload.append(
            {
                "restaurant": rest_payload,
                "distanceKm": rest_payload["distanceKm"],
                "discountRule": discount_rule,
                "discountTiers": discount_tiers,
                "supportsShenquan": supports_shenquan,
                "bestCoupon": best_coupon,
                "dealPreview": deal_preview,
                "providerKey": link.provider_key,
                "providerName": source.name if source else "美团外卖",
                "orderUrl": link.order_url,
                "urlType": infer_url_type(link.order_url, getattr(link, "url_type", None)),
                "externalPoiId": external_poi_id,
                "totalSales": total_sales,
                "featuredItems": serialized_items,
                "itemCount": len(display_rows),
                "hasFullMenu": has_full_menu,
            }
        )

    def _sprint_overspend_val(shop_entry: dict[str, Any]) -> float:
        ov_raw = (shop_entry.get("dealPreview") or {}).get("sprintOverspend")
        return float(ov_raw) if ov_raw is not None else 99.0

    def _is_grocery_shop_entry(shop_entry: dict[str, Any]) -> bool:
        r_name = str((shop_entry.get("restaurant") or {}).get("name") or "")
        return any(tok in r_name for tok in _GROCERY_SHOP_TOKENS)

    allow_grocery_or_drink_sort = category in {"饮品", "奶茶", "咖啡", "甜品", "超市", "便利店"} or any(
        tok in keyword for tok in ("超市", "便利店", "牛奶", "水", "零食", "水果")
    )

    def _is_placeholder_shop_deal(shop_entry: dict[str, Any]) -> bool:
        dp_e = shop_entry.get("dealPreview") or {}
        pname = str(dp_e.get("primaryItemName") or "")
        return (not bool(shop_entry.get("hasFullMenu"))) or "招牌热卖餐" in pname or " · 招牌" in pname

    if couponSprint and effective_sort == "comprehensive":
        shops_payload.sort(
            key=lambda s: (
                0 if (s.get("dealPreview") or {}).get("meetsMinOrder") else 1,
                0 if _sprint_overspend_val(s) <= 3.5 else 1,
                0 if not _is_grocery_shop_entry(s) else 1,
                0 if not _is_placeholder_shop_deal(s) else 1,
                0 if (s.get("dealPreview") or {}).get("isMeal", True) else 1,
                round(float((s.get("dealPreview") or {}).get("afterCouponTotal") or 999.0), 2),
                _sprint_overspend_val(s),
                -round(float((s.get("dealPreview") or {}).get("totalSavings") or 0.0), 2),
                -float(s["restaurant"]["rating"] or 0.0),
            )
        )
    elif effective_sort == "cheapest":
        shops_payload.sort(
            key=lambda s: (
                0 if (s.get("dealPreview") or {}).get("meetsMinOrder") else 1,
                0 if (allow_grocery_or_drink_sort or not _is_grocery_shop_entry(s)) else 1,
                0 if not _is_placeholder_shop_deal(s) else 1,
                0 if (allow_grocery_or_drink_sort or (s.get("dealPreview") or {}).get("isMeal", True)) else 1,
                round(float((s.get("dealPreview") or {}).get("afterCouponTotal") or 999.0), 2),
                -round(float((s.get("dealPreview") or {}).get("totalSavings") or 0.0), 2),
                -float(s["restaurant"]["rating"] or 0.0),
            )
        )
    elif effective_sort == "coupon_value":
        shops_payload.sort(
            key=lambda s: (
                1 if (s.get("dealPreview") or {}).get("meetsMinOrder") else 0,
                1 if not _is_placeholder_shop_deal(s) else 0,
                round(float((s.get("dealPreview") or {}).get("couponAmount") or 0.0), 2),
                round(float((s.get("dealPreview") or {}).get("totalSavings") or 0.0), 2),
                1 if s.get("bestCoupon") else 0,
                -round(float((s.get("dealPreview") or {}).get("afterCouponTotal") or 999.0), 2),
                s["restaurant"]["rating"],
            ),
            reverse=True,
        )
    elif effective_sort == "sales":
        shops_payload.sort(key=lambda s: (s["totalSales"], s["restaurant"]["rating"]), reverse=True)
    elif effective_sort == "rating":
        shops_payload.sort(key=lambda s: (s["restaurant"]["rating"], s["totalSales"]), reverse=True)
    elif effective_sort == "speed":
        shops_payload.sort(key=lambda s: (s["restaurant"]["avgDeliveryTime"], -s["restaurant"]["rating"]))
    elif effective_sort == "distance":
        shops_payload.sort(
            key=lambda s: (
                s["restaurant"]["distanceKm"] if s["restaurant"].get("distanceKm") is not None else 99.0,
                s["restaurant"]["avgDeliveryTime"],
            )
        )
    elif effective_sort == "min_order":
        shops_payload.sort(key=lambda s: (s["restaurant"]["minOrderAmount"], s["restaurant"]["deliveryFee"]))
    else:
        shops_payload.sort(
            key=lambda s: (
                1 if s["restaurant"]["id"] in fresh_rest_ids else 0,
                1 if s["restaurant"].get("sourceType") == "live_real" or s["restaurant"]["id"].startswith("mt_live_") else 0,
                s["restaurant"]["rating"],
                s["totalSales"],
            ),
            reverse=True,
        )

    all_categories_set.sort(
        key=lambda c: primary_cat_order.index(c) if c in primary_cat_order else 99
    )

    if search_triggered:
        has_more = bool(search_meta.get("hasMore", False))
    elif use_real_only and mt_logged_in:
        last_meta = getattr(bridge, "get_last_search_meta", lambda: {})() or {}
        has_more = bool(last_meta.get("hasMore", page_num < 5))
    else:
        has_more = False

    _sync_bridge_db_counts(db, user.id, bridge)
    return {
        "success": True,
        "data": {
            "platform": platform,
            "dataMode": "live_real" if use_real_only else "demo_catalog",
            "sessionExpired": session_expired,
            "syncWarning": sync_warning,
            "meituanStatus": bridge.get_status(),
            "availableCoupons": annotated_coupons if mt_logged_in else [],
            "couponsSyncedAt": coupons_synced_at if mt_logged_in else None,
            "expiringSoon": expiring_soon_cpn,
            "sprintCoupon": sprint_target_cpn,
            "couponSprint": bool(couponSprint),
            "categories": ["全部", *all_categories_set[:9]],
            "shops": shops_payload,
            "totalShops": len(shops_payload),
            "page": page_num,
            "hasMore": has_more,
            "appliedMaxAfterCoupon": maxAfterCoupon,
            "sort": effective_sort,
        },
    }


@app.get("/api/meituan/shop/{restaurant_id}/menu")
def get_in_app_shop_menu(
    restaurant_id: str,
    refresh: bool = False,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    bridge = get_meituan_bridge(user.id)
    restaurant = db.get(Restaurant, restaurant_id)
    if not restaurant:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该门店")
    if (
        restaurant.source_type == "live_real"
        and restaurant.owner_user_id
        and restaurant.owner_user_id != user.id
        and not _is_restaurant_shared_via_dining_room(db, user.id, restaurant_id)
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该门店")

    link = db.scalar(
        select(ProviderRestaurantLink).where(
            ProviderRestaurantLink.restaurant_id == restaurant_id,
            ProviderRestaurantLink.provider_key == "meituan",
        )
    )
    url_type = infer_url_type(link.order_url if link else None, getattr(link, "url_type", None) if link else None)
    bridge_status = bridge.get_status()
    mt_logged_in = bool(bridge_status.get("loggedIn"))
    session_expired = bool(bridge_status.get("sessionExpired"))
    live_synced = False
    menu_error: str | None = None
    needs_verification = False
    verify_url: str | None = None
    archived_live_items: list[MenuItem] = []

    if session_expired:
        with write_lock:
            deactivate_stale_live_shops(db, user_id=user.id)
        mt_logged_in = False
        menu_error = bridge_status.get("lastError") or "美团登录态已过期，请重新登录美团账号"

    existing_spu_count = 0
    if not refresh and restaurant.is_open:
        existing_spu_count = int(
            db.scalar(
                select(func.count(MenuItem.id)).where(
                    MenuItem.restaurant_id == restaurant_id,
                    MenuItem.is_available.is_(True),
                    ~MenuItem.id.like("mt_live_item_%"),
                    ~MenuItem.id.like("%_-100"),
                )
            )
            or 0
        )

    if not restaurant.is_open:
        if restaurant.source_type == "live_real":
            menu_error = menu_error or "门店不在当前定位配送范围内，请换一家附近门店"
        else:
            menu_error = menu_error or "该门店当前暂停营业"
    elif mt_logged_in and link and link.order_url and url_type == "shop_menu" and (refresh or existing_spu_count < 3):
        if refresh and hasattr(bridge, "invalidate_menu_cache"):
            bridge.invalidate_menu_cache(restaurant_id)
        try:
            fetched = bridge.fetch_shop_menu(restaurant_id, link.order_url, restaurant.name)
        except Exception as exc:
            logger.exception("Failed to fetch Meituan shop menu for rest=%s user=%s", restaurant_id, user.id)
            fetched = {
                "items": [],
                "needsVerification": False,
                "verifyUrl": None,
                "sessionExpired": False,
                "error": _friendly_api_error(exc, "拉取门店菜单"),
            }

        if isinstance(fetched, dict):
            live_items = fetched.get("items") or []
            needs_verification = bool(fetched.get("needsVerification"))
            verify_url = fetched.get("verifyUrl")
            session_expired = bool(session_expired or fetched.get("sessionExpired"))
            fetch_error = fetched.get("error")
        else:
            live_items = list(fetched or [])
            fetch_error = None

        if session_expired:
            with write_lock:
                deactivate_stale_live_shops(db, user_id=user.id)
            mt_logged_in = False
            menu_error = fetch_error or "美团登录态已过期，请重新登录美团账号"
        elif needs_verification:
            menu_error = fetch_error or "美团触发安全验证，请先完成滑块或风控验证后再刷新菜单"
        elif fetch_error:
            menu_error = fetch_error

        if live_items:
            live_items = [
                entry for entry in live_items
                if isinstance(entry, dict) and not _is_ghost_menu_item_id(entry.get("id"))
            ]
        if live_items:
            live_synced = True
            live_ids = {str(entry["id"]) for entry in live_items if entry.get("id")}
            with write_lock:
                try:
                    existing_rest_items = db.scalars(
                        select(MenuItem).where(
                            MenuItem.restaurant_id == restaurant_id,
                            MenuItem.is_available.is_(True),
                        )
                    ).all()
                    for old_item in existing_rest_items:
                        if old_item.id in live_ids:
                            continue
                        if (
                            old_item.id.startswith("mt_live_item_")
                            or "_side_" in old_item.id
                            or old_item.id.startswith(f"{restaurant_id}_")
                        ):
                            old_item.is_available = False
                            if old_item.id.startswith("mt_live_item_"):
                                archived_live_items.append(old_item)

                    for entry in live_items:
                        entry_id = str(entry["id"])
                        orig_price = float(entry["original_price"]) if entry.get("original_price") is not None else None
                        entry_box_fee = round(max(0.0, float(entry.get("box_fee") or 0.0)), 2)
                        entry_specs = entry.get("specs")
                        entry_specs_json = json_value(entry_specs) if isinstance(entry_specs, dict) else ""
                        existing = db.get(MenuItem, entry_id)
                        if not existing:
                            db.add(
                                MenuItem(
                                    id=entry_id,
                                    restaurant_id=restaurant_id,
                                    name=entry["name"],
                                    description=entry.get("description", ""),
                                    price=float(entry["price"]),
                                    original_price=orig_price,
                                    box_fee=entry_box_fee,
                                    specs_json=entry_specs_json,
                                    category=entry.get("category", "门店在售"),
                                    spice_level=entry.get("spice_level", "none"),
                                    ingredients_json="[]",
                                    allergens_json="[]",
                                    tags_json=json_value(entry.get("tags", [])),
                                    calories=0,
                                    sales_count=int(entry.get("sales_count", 100)),
                                    rating=float(entry.get("rating", 4.8)),
                                    stock=99,
                                    is_available=True,
                                    image_url=str(entry.get("image_url") or ""),
                                )
                            )
                        else:
                            existing.name = entry["name"]
                            existing.description = str(entry.get("description", existing.description or ""))
                            existing.price = float(entry["price"])
                            existing.original_price = orig_price
                            existing.box_fee = entry_box_fee
                            existing.specs_json = entry_specs_json
                            existing.category = str(entry.get("category") or existing.category or "门店在售")
                            existing.sales_count = int(entry.get("sales_count", existing.sales_count or 100))
                            existing.is_available = True
                            existing.stock = max(existing.stock, 50)
                            if entry.get("image_url"):
                                existing.image_url = str(entry["image_url"])
                    db.commit()
                except Exception:
                    db.rollback()
                    raise

    raw_items = list(
        db.scalars(
            select(MenuItem)
            .where(MenuItem.restaurant_id == restaurant_id, MenuItem.is_available.is_(True))
            .order_by(MenuItem.sales_count.desc())
        ).all()
    )
    items = _filter_real_menu_items(raw_items)

    # NEVER inject synthetic complement items into real Meituan (live_real) or order_history restaurants!
    if (
        restaurant.is_open
        and restaurant.source_type in {"demo", "mock_crawler"}
        and len(items) < 3
    ):
        with write_lock:
            ensure_shop_menu_items(db, restaurant)
            db.commit()
        raw_items = list(
            db.scalars(
                select(MenuItem)
                .where(MenuItem.restaurant_id == restaurant_id, MenuItem.is_available.is_(True))
                .order_by(MenuItem.sales_count.desc())
            ).all()
        )
        items = _filter_real_menu_items(raw_items)

    # Build replacedItemMap so any mt_live_item_* already in the user's cart upgrades cleanly to real mt_spu_*
    replaced_item_map: dict[str, dict[str, Any]] = {}
    spu_items = [it for it in items if not it.id.startswith("mt_live_item_")]
    if spu_items:
        all_archived_live = db.scalars(
            select(MenuItem).where(
                MenuItem.restaurant_id == restaurant_id,
                MenuItem.id.like("mt_live_item_%"),
                MenuItem.is_available.is_(False),
            )
        ).all()
        seen_old_ids: set[str] = set()
        for old_item in [*archived_live_items, *all_archived_live]:
            if old_item.id in seen_old_ids:
                continue
            seen_old_ids.add(old_item.id)
            replacement = _find_replacement_menu_item(old_item.id, old_item.name, old_item.price, spu_items)
            if replacement:
                replaced_item_map[old_item.id] = menu_data(replacement)

    if restaurant.is_open and restaurant.source_type == "live_real" and not live_synced and not menu_error:
        if not mt_logged_in:
            menu_error = "请先登录美团账号以刷新真实门店菜单"
        elif url_type != "shop_menu":
            menu_error = "当前门店暂无直达菜单页链接，可点击跳转美团搜索查看"

    categories = list(dict.fromkeys([item.category for item in items if item.category]))
    first_menu_img = next((item.image_url for item in items if _is_valid_http_image(getattr(item, "image_url", ""))), None)
    return {
        "success": True,
        "data": {
            "restaurant": restaurant_data(restaurant, image_url=first_menu_img),
            "categories": categories,
            "items": [menu_data(item) for item in items],
            "replacedItemMap": replaced_item_map,
            "sourceMode": "live_headless" if live_synced else "synced_cache",
            "orderUrl": link.order_url if link else None,
            "urlType": url_type,
            "canOpenMeituan": bool(mt_logged_in and link and link.order_url),
            "menuError": menu_error,
            "sessionExpired": session_expired,
            "needsVerification": needs_verification,
            "verifyUrl": verify_url,
        },
    }


SYNC_ORDER_STATUS_RANK = {
    "pending_payment": -1,
    "paid": 0,
    "accepted": 1,
    "preparing": 2,
    "ready_for_pickup": 3,
    "picked_up": 4,
    "delivering": 5,
    "completed": 6,
}


def _persist_synced_meituan_orders(
    db: Session,
    user_id: str,
    real_orders: list[dict[str, Any]],
) -> int:
    """将从美团抓取到的真实订单写入或更新到当前用户订单表（调用方需持有 write_lock 并 commit）。"""
    now = utc_now()
    user_tag = _user_namespace_tag(user_id)
    synced_count = 0
    for raw in real_orders:
        ext_id = str(raw.get("externalOrderId") or "").strip()
        if not ext_id:
            continue
        existing_snap = db.scalar(
            select(OrderFulfillmentSnapshot)
            .join(Order, Order.id == OrderFulfillmentSnapshot.order_id)
            .where(
                Order.customer_id == user_id,
                OrderFulfillmentSnapshot.provider_key == "meituan",
                OrderFulfillmentSnapshot.external_order_id == ext_id,
            )
        )
        next_status = str(raw.get("status") or "paid")
        status_text = str(raw.get("statusText") or "美团实时同步")
        eta_dt = _parse_iso_datetime(raw.get("estimatedArrivalAt"))
        rider_status_val = raw.get("riderStatus")

        if existing_snap:
            order = db.get(Order, existing_snap.order_id)
            if order and order.customer_id == user_id:
                should_advance = False
                if order.status not in {"completed", "cancelled"}:
                    if next_status == "cancelled":
                        should_advance = True
                    elif SYNC_ORDER_STATUS_RANK.get(next_status, -99) > SYNC_ORDER_STATUS_RANK.get(order.status, -99):
                        should_advance = True
                if should_advance:
                    order.status = next_status
                    order.updated_at = now
                    add_order_event(db, order, None, f"美团实时同步：{status_text}")

                existing_snap.fulfillment_origin = "synced_meituan"
                existing_snap.last_synced_at = now
                if raw.get("riderName"):
                    existing_snap.rider_name = str(raw["riderName"])
                    existing_snap.rider_vehicle = existing_snap.rider_vehicle or "美团专送"
                if rider_status_val:
                    existing_snap.rider_status = str(rider_status_val)
                if raw.get("trackingUrl"):
                    existing_snap.tracking_url = str(raw["trackingUrl"])
                if eta_dt:
                    existing_snap.estimated_arrival_at = eta_dt
                synced_count += 1
                continue

        rest_name = str(raw.get("restaurantName") or "美团外卖门店").strip()
        raw_order_items = raw.get("items") or []
        order_items_text = " ".join(
            str(it.get("name") or "") for it in raw_order_items if isinstance(it, dict)
        )
        inferred_cat = _infer_food_category(rest_name, order_items_text) or "主食"
        if inferred_cat in _IGNORED_GENERIC_CATEGORIES:
            inferred_cat = "主食"
        rest_hash = hashlib.md5(rest_name.encode("utf-8")).hexdigest()[:10]
        rest_id = f"mt_order_rest_{user_tag}_{rest_hash}"
        restaurant = db.get(Restaurant, rest_id)
        if not restaurant:
            restaurant = Restaurant(
                id=rest_id,
                name=rest_name,
                description="美团账号历史同步门店",
                rating=4.8,
                rating_count=100,
                categories_json=json_value([inferred_cat]),
                address="美团外卖同步地址",
                delivery_fee=0.0,
                min_order_amount=0.0,
                avg_delivery_time=30,
                opening_hours="00:00-23:59",
                phone="",
                is_open=False,
                source_type="order_history",
                owner_user_id=user_id,
            )
            db.add(restaurant)
            db.flush()
        else:
            restaurant.is_open = False
            restaurant.source_type = "order_history"
            restaurant.owner_user_id = user_id
            existing_cats = parse_json(restaurant.categories_json, [])
            if not existing_cats or any(c in _IGNORED_GENERIC_CATEGORIES for c in existing_cats):
                restaurant.categories_json = json_value([inferred_cat])

        ext_poi_id = str(raw.get("externalPoiId") or "").strip()
        tracking_url = raw.get("trackingUrl")
        link = db.scalar(
            select(ProviderRestaurantLink).where(
                ProviderRestaurantLink.provider_key == "meituan",
                ProviderRestaurantLink.restaurant_id == rest_id,
            )
        )
        if not link:
            db.add(
                ProviderRestaurantLink(
                    id=new_id(),
                    provider_key="meituan",
                    restaurant_id=rest_id,
                    external_restaurant_id=ext_poi_id,
                    order_url=tracking_url,
                    url_type=infer_url_type(tracking_url, "order_detail"),
                    last_synced_at=now,
                )
            )
            db.flush()
        else:
            if ext_poi_id:
                link.external_restaurant_id = ext_poi_id
            if tracking_url:
                link.order_url = tracking_url
                link.url_type = infer_url_type(tracking_url, "order_detail")
            link.last_synced_at = now

        raw_total = raw.get("totalAmount") if raw.get("totalAmount") is not None else raw.get("total")
        total = float(raw_total or 0.0)
        order_created_at = _parse_iso_datetime(raw.get("createdAt")) or now
        order = Order(
            id=new_id(),
            customer_id=user_id,
            restaurant_id=rest_id,
            status=next_status,
            subtotal=total,
            delivery_fee=0.0,
            total=total,
            address_snapshot="美团账号默认收货地址",
            note="来自美团外卖真实同步",
            created_at=order_created_at,
            updated_at=now,
        )
        db.add(order)
        db.flush()

        ext_hash = hashlib.md5(ext_id.encode("utf-8")).hexdigest()[:12]
        for idx, item in enumerate(raw.get("items") or []):
            item_name = str(item.get("name") or f"{rest_name} 餐品")
            item_price = float(item.get("price") or 0.0)
            item_qty = max(1, int(item.get("quantity") or 1))
            menu_id = f"mt_order_item_{user_tag}_{ext_hash}_{idx}"
            if not db.get(MenuItem, menu_id):
                db.add(
                    MenuItem(
                        id=menu_id,
                        restaurant_id=rest_id,
                        name=item_name,
                        description="",
                        price=item_price,
                        category=inferred_cat,
                        spice_level="none",
                        ingredients_json="[]",
                        allergens_json="[]",
                        tags_json="[]",
                        calories=0,
                        sales_count=1,
                        rating=4.8,
                        stock=0,
                        is_available=False,
                    )
                )
                db.flush()
            db.add(
                OrderItem(
                    id=new_id(),
                    order_id=order.id,
                    menu_item_id=menu_id,
                    name=item_name,
                    price=item_price,
                    quantity=item_qty,
                )
            )

        db.add(
            OrderFulfillmentSnapshot(
                id=new_id(),
                order_id=order.id,
                provider_key="meituan",
                external_order_id=ext_id,
                tracking_url=tracking_url,
                rider_name=raw.get("riderName"),
                rider_vehicle="美团专送" if raw.get("riderName") else None,
                rider_status=str(rider_status_val) if rider_status_val else None,
                estimated_arrival_at=eta_dt,
                fulfillment_origin="synced_meituan",
                last_synced_at=now,
            )
        )
        add_order_event(db, order, None, f"从美团同步订单（{status_text}）", created_at=order_created_at)
        synced_count += 1
    return synced_count


@app.post("/api/meituan/sync-orders")
def meituan_sync_real_orders(user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    bridge = get_meituan_bridge(user.id)
    try:
        sync_res = bridge.sync_real_orders()
    except RuntimeError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, _friendly_api_error(exc, "同步美团订单"))
    except Exception as exc:
        logger.exception("Failed to sync Meituan orders for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "同步美团订单"))

    if isinstance(sync_res, dict):
        real_orders = sync_res.get("orders") or []
        needs_verification = bool(sync_res.get("needsVerification"))
        verify_url = sync_res.get("verifyUrl")
        session_expired = bool(sync_res.get("sessionExpired"))
        sync_warning = sync_res.get("error")
    else:
        real_orders = list(sync_res or [])
        needs_verification = False
        verify_url = None
        session_expired = False
        sync_warning = None

    if session_expired:
        with write_lock:
            deactivate_stale_live_shops(db, user_id=user.id)
        _sync_bridge_db_counts(db, user.id, bridge)
        all_orders = db.scalars(select(Order).where(Order.customer_id == user.id).order_by(Order.created_at.desc())).all()
        return {
            "success": True,
            "data": {
                "syncedCount": 0,
                "orders": [order_data(db, o, include_events=True, mt_logged_in=False) for o in all_orders],
                "sessionExpired": True,
                "needsVerification": needs_verification,
                "verifyUrl": verify_url,
                "syncWarning": sync_warning or "美团登录态已过期，请重新连接美团账号",
            },
        }

    with write_lock:
        synced_count = _persist_synced_meituan_orders(db, user.id, real_orders)
        db.commit()

    _sync_bridge_db_counts(db, user.id, bridge)
    mt_logged_in = bool(bridge.is_logged_in())
    all_orders = db.scalars(select(Order).where(Order.customer_id == user.id).order_by(Order.created_at.desc())).all()
    return {
        "success": True,
        "data": {
            "syncedCount": synced_count,
            "orders": [order_data(db, o, include_events=True, mt_logged_in=mt_logged_in) for o in all_orders],
            "sessionExpired": False,
            "needsVerification": needs_verification,
            "verifyUrl": verify_url,
            "syncWarning": sync_warning,
        },
    }


@app.get("/api/meituan/coupons")
def meituan_get_coupons(
    refresh: bool = False,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    now = utc_now()
    bridge = get_meituan_bridge(user.id)
    logged_in = bool(bridge.is_logged_in())
    coupons = bridge.get_synced_coupons() if hasattr(bridge, "get_synced_coupons") else []
    synced_at = bridge.get_coupons_synced_at() if hasattr(bridge, "get_coupons_synced_at") else None
    if logged_in and (refresh or synced_at is None) and hasattr(bridge, "sync_real_coupons"):
        try:
            sync_res = bridge.sync_real_coupons(force_refresh=True)
        except Exception as exc:
            logger.exception("Failed to sync Meituan coupons for user %s", user.id)
            raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "同步美团神券红包"))
        if isinstance(sync_res, dict):
            sync_res = dict(sync_res)
            if sync_res.get("sessionExpired"):
                with write_lock:
                    deactivate_stale_live_shops(db, user_id=user.id)
            raw_list = sync_res.get("coupons") or []
            annotated_sync = _annotate_coupons_list(raw_list, now=now)
            sync_res["coupons"] = annotated_sync
            sync_res["count"] = _count_available_coupons(annotated_sync)
            sync_res["expiringSoon"] = _find_expiring_soon_coupon(annotated_sync, now=now)
            sync_res["sprintCoupon"] = _pick_sprint_target_coupon(annotated_sync, now=now)
        return {"success": True, "data": sync_res}
    if logged_in and _is_coupons_stale(synced_at):
        _trigger_background_coupon_sync(user.id, bridge, force_refresh=True)
    annotated = _annotate_coupons_list(coupons, now=now) if logged_in else []
    return {
        "success": True,
        "data": {
            "ok": logged_in,
            "coupons": annotated,
            "count": _count_available_coupons(annotated) if logged_in else 0,
            "maxAmount": (
                round(max((float(c.get("amount") or 0.0) for c in annotated), default=0.0), 2)
                if logged_in
                else 0.0
            ),
            "expiringSoon": _find_expiring_soon_coupon(annotated, now=now) if logged_in else None,
            "sprintCoupon": _pick_sprint_target_coupon(annotated, now=now) if logged_in else None,
            "syncedAt": synced_at if logged_in else None,
            "sessionExpired": bool(bridge.get_status().get("sessionExpired")),
            "error": None if logged_in else "请先连接美团账号后再同步神券红包",
        },
    }


@app.post("/api/meituan/sync-coupons")
def meituan_sync_coupons(
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    now = utc_now()
    bridge = get_meituan_bridge(user.id)
    if not hasattr(bridge, "sync_real_coupons"):
        return {
            "success": True,
            "data": {
                "ok": False,
                "coupons": [],
                "count": 0,
                "maxAmount": 0.0,
                "expiringSoon": None,
                "sprintCoupon": None,
                "syncedAt": None,
                "sessionExpired": False,
                "error": "当前环境不支持同步神券红包",
            },
        }
    try:
        sync_res = bridge.sync_real_coupons(force_refresh=True)
    except Exception as exc:
        logger.exception("Failed to sync Meituan coupons for user %s", user.id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, _friendly_api_error(exc, "同步美团神券红包"))
    if isinstance(sync_res, dict):
        sync_res = dict(sync_res)
        if sync_res.get("sessionExpired"):
            with write_lock:
                deactivate_stale_live_shops(db, user_id=user.id)
        raw_list = sync_res.get("coupons") or []
        annotated_sync = _annotate_coupons_list(raw_list, now=now)
        sync_res["coupons"] = annotated_sync
        sync_res["count"] = _count_available_coupons(annotated_sync)
        sync_res["expiringSoon"] = _find_expiring_soon_coupon(annotated_sync, now=now)
        sync_res["sprintCoupon"] = _pick_sprint_target_coupon(annotated_sync, now=now)
    return {"success": True, "data": sync_res}


def _process_provider_order_callback(
    provider_key: str,
    order_id: str,
    payload: ProviderOrderCallback,
) -> dict[str, Any]:
    db = SessionLocal()
    try:
        with write_lock:
            source = db.get(ProviderSource, provider_key)
            if not source or source.status != "authorized":
                raise HTTPException(status.HTTP_403_FORBIDDEN, "配送渠道尚未授权")
            order = db.get(Order, order_id)
            if not order:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "订单不存在")
            link = db.scalar(
                select(ProviderRestaurantLink).where(
                    ProviderRestaurantLink.provider_key == provider_key,
                    ProviderRestaurantLink.restaurant_id == order.restaurant_id,
                )
            )
            if not link:
                raise HTTPException(status.HTTP_403_FORBIDDEN, "配送渠道与当前门店未绑定")

            received_at = utc_now()
            callback_time = payload.occurredAt or received_at
            callback_time = (
                callback_time.replace(tzinfo=timezone.utc)
                if callback_time.tzinfo is None
                else callback_time.astimezone(timezone.utc)
            )
            order_updated_at = (
                order.updated_at.replace(tzinfo=timezone.utc)
                if order.updated_at.tzinfo is None
                else order.updated_at.astimezone(timezone.utc)
            )
            if payload.occurredAt and callback_time < order_updated_at:
                return {
                    "success": True,
                    "data": {
                        "acknowledged": True,
                        "stale": True,
                        "order": order_data(db, order, include_events=True),
                    },
                }

            current_status = order.status
            if current_status == "pending_payment":
                raise HTTPException(status.HTTP_409_CONFLICT, "订单尚未支付，不能同步履约进度")
            if current_status in {"completed", "cancelled"} and payload.status != current_status:
                raise HTTPException(status.HTTP_409_CONFLICT, "订单已结束，不能变更履约状态")
            if payload.status != "cancelled" and payload.status != current_status:
                current_rank = PROVIDER_ORDER_STATUS_RANK.get(current_status)
                next_rank = PROVIDER_ORDER_STATUS_RANK.get(payload.status)
                if current_rank is None or next_rank is None or next_rank < current_rank:
                    raise HTTPException(status.HTTP_409_CONFLICT, "配送状态不能回退")

            snapshot = db.scalar(
                select(OrderFulfillmentSnapshot).where(OrderFulfillmentSnapshot.order_id == order.id)
            )
            if snapshot and snapshot.provider_key != provider_key:
                raise HTTPException(status.HTTP_409_CONFLICT, "订单已由其他履约渠道接管")
            if not snapshot:
                snapshot = OrderFulfillmentSnapshot(
                    id=new_id(),
                    order_id=order.id,
                    provider_key=provider_key,
                    fulfillment_origin="webhook",
                )
                db.add(snapshot)
            else:
                snapshot.fulfillment_origin = "webhook"

            callback_fields = {
                "externalOrderId": "external_order_id",
                "trackingUrl": "tracking_url",
                "estimatedArrivalAt": "estimated_arrival_at",
                "riderName": "rider_name",
                "riderVehicle": "rider_vehicle",
                "riderStatus": "rider_status",
            }
            for payload_field, snapshot_field in callback_fields.items():
                if payload_field in payload.model_fields_set:
                    field_val = getattr(payload, payload_field)
                    if payload_field == "trackingUrl":
                        try:
                            field_val = _sanitize_external_http_url(field_val)
                        except ValueError:
                            field_val = None
                    setattr(snapshot, snapshot_field, field_val)

            status_changed = payload.status != current_status
            order.status = payload.status
            order.updated_at = max(order_updated_at, callback_time)
            snapshot.last_synced_at = received_at
            source.last_synced_at = received_at
            source.last_error = None
            link.last_synced_at = received_at
            if status_changed:
                note = payload.note.strip() or f"{source.name}同步：{PROVIDER_ORDER_STATUS_LABEL[payload.status]}"
                add_order_event(db, order, None, note, created_at=callback_time)
            db.commit()
            return {
                "success": True,
                "data": {
                    "acknowledged": True,
                    "stale": False,
                    "order": order_data(db, order, include_events=True),
                },
            }
    finally:
        db.close()


@app.post("/api/provider-callbacks/{provider_key}/orders/{order_id}")
async def receive_provider_order_callback(
    provider_key: str,
    order_id: str,
    request: Request,
    x_provider_signature: str | None = Header(default=None, alias="X-Provider-Signature"),
) -> dict[str, Any]:
    env_key = re.sub(r"[^A-Za-z0-9]", "_", provider_key).upper()
    secret = os.getenv(f"PROVIDER_{env_key}_WEBHOOK_SECRET") or os.getenv("PROVIDER_WEBHOOK_SECRET")
    if not secret:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "配送回调密钥未配置")

    raw_body = await request.body()
    supplied_signature = (x_provider_signature or "").strip().lower()
    if supplied_signature.startswith("sha256="):
        supplied_signature = supplied_signature.removeprefix("sha256=")
    expected_signature = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    if not supplied_signature or not hmac.compare_digest(supplied_signature, expected_signature):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "配送回调签名无效")

    try:
        payload = ProviderOrderCallback.model_validate_json(raw_body)
    except ValidationError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "配送回调数据格式无效") from error

    return await asyncio.to_thread(_process_provider_order_callback, provider_key, order_id, payload)


@app.get("/api/chat")
def list_or_get_conversations(id: str | None = None, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    if id:
        conversation = db.get(Conversation, id)
        if not conversation or conversation.user_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "对话不存在")
        messages = db.scalars(select(Message).where(Message.conversation_id == id).order_by(Message.created_at)).all()
        return {"success": True, "data": {"id": conversation.id, "title": conversation.title, "messages": [message_data(message) for message in messages], "extractedRequirements": parse_json(conversation.requirements_json, {})}}
    rows = db.scalars(select(Conversation).where(Conversation.user_id == user.id).order_by(Conversation.updated_at.desc())).all()
    return {"success": True, "data": [{"id": row.id, "title": row.title, "createdAt": utc_iso(row.created_at), "updatedAt": utc_iso(row.updated_at)} for row in rows]}


@app.delete("/api/chat/{conversation_id}")
def delete_conversation(conversation_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    with write_lock:
        conversation = db.get(Conversation, conversation_id)
        if not conversation or conversation.user_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "对话不存在")
        for msg in db.scalars(select(Message).where(Message.conversation_id == conversation_id)).all():
            db.delete(msg)
        db.delete(conversation)
        db.commit()
    return {"success": True, "data": {"id": conversation_id, "deleted": True}}


@app.delete("/api/chat/{conversation_id}/requirements")
def clear_conversation_requirements(
    conversation_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    with write_lock:
        conversation = db.get(Conversation, conversation_id)
        if not conversation or conversation.user_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "对话不存在")
        conversation.requirements_json = "{}"
        conversation.updated_at = utc_now()
        db.commit()
    return {"success": True, "data": {"requirements": {}}}


@app.post("/api/chat")
def chat(payload: ChatRequest, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    existing_conv = db.get(Conversation, payload.conversationId) if payload.conversationId else None
    if existing_conv and existing_conv.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "对话不存在")
    existing_req = {} if payload.resetRequirements else (parse_json(existing_conv.requirements_json, {}) if existing_conv else {})
    if isinstance(payload.requirements, dict):
        merged_req = dict(existing_req)
        for rk, rv in payload.requirements.items():
            if rv is None or rv == "" or rv == []:
                merged_req.pop(rk, None)
            else:
                merged_req[rk] = rv
        existing_req = merged_req
    requirements = extract_requirements(payload.message, existing_req)

    # Run external Meituan search & recommendations OUTSIDE write_lock!
    pending_sync: list[dict[str, Any]] = []
    recs = recommendations(
        db,
        requirements,
        user_id=user.id,
        message=payload.message,
        defer_sync=pending_sync,
    )

    # Hybrid AI Buddy Reply (uses user-configured OpenAI-compatible LLM when enabled, or rich local foodie buddy)
    user_prefs = parse_json(user.preferences_json, {})
    ai_cfg = user_prefs.get("aiConfig") if isinstance(user_prefs, dict) else None
    bridge_for_coupons = get_meituan_bridge(user.id)
    avail_coupons = (
        bridge_for_coupons.get_synced_coupons()
        if bridge_for_coupons and bridge_for_coupons.is_logged_in() and hasattr(bridge_for_coupons, "get_synced_coupons")
        else []
    )
    recent_hist: list[dict[str, str]] = []
    if existing_conv:
        prev_msgs = db.scalars(
            select(Message)
            .where(Message.conversation_id == existing_conv.id)
            .order_by(Message.created_at.desc())
            .limit(4)
        ).all()
        recent_hist = [{"role": m.role, "content": m.content} for m in reversed(prev_msgs)]

    taste_ctx = {
        "favoriteCuisines": [
            c for c in (user_prefs.get("favoriteCuisines") or [])
            if str(c or "").strip() and str(c).strip() not in _IGNORED_GENERIC_CATEGORIES
        ] if isinstance(user_prefs, dict) else [],
        "allergies": list(user_prefs.get("allergies") or []) if isinstance(user_prefs, dict) else [],
        "dislikedIngredients": list(user_prefs.get("dislikedIngredients") or []) if isinstance(user_prefs, dict) else [],
        "spiceLevel": (user_prefs.get("spicePreference") or user_prefs.get("spiceLevel")) if isinstance(user_prefs, dict) else None,
        "budgetMax": user_prefs.get("budgetMax") if isinstance(user_prefs, dict) else None,
    }

    ai_result = generate_chat_reply_hybrid(
        ai_config=ai_cfg,
        user_message=payload.message,
        requirements=requirements,
        recommendations=recs,
        available_coupons=avail_coupons,
        recent_history=recent_hist,
        taste_profile=taste_ctx,
    )
    reply = ai_result["reply"]
    card_reasons = ai_result.get("cardReasons") or {}
    for idx, note in card_reasons.items():
        if isinstance(idx, int) and 0 <= idx < len(recs) and note:
            recs[idx]["reason"] = note

    ai_engine_val = str(ai_result.get("engine") or "local_buddy")
    ai_model_val = str(ai_result.get("model") or "")
    fallback_reason_val = ai_result.get("fallbackReason")

    with write_lock:
        if pending_sync:
            chat_loc_key = _bridge_location_key(get_meituan_bridge(user.id))
            sync_meituan_items_to_db(db, pending_sync, owner_user_id=user.id, location_key=chat_loc_key)
        conversation = db.get(Conversation, payload.conversationId) if payload.conversationId else None
        if conversation and conversation.user_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "对话不存在")
        if not conversation:
            conversation = Conversation(id=new_id(), user_id=user.id, title=payload.message[:24])
            db.add(conversation)
            db.flush()
        user_message = Message(id=new_id(), conversation_id=conversation.id, role="user", content=payload.message)
        assistant_message = Message(
            id=new_id(),
            conversation_id=conversation.id,
            role="assistant",
            content=reply,
            recommendations_json=json_value(recs),
            ai_engine=ai_engine_val,
            ai_model=ai_model_val,
            fallback_reason=fallback_reason_val,
        )
        conversation.requirements_json = json_value(requirements)
        conversation.updated_at = utc_now()
        db.add_all([user_message, assistant_message])
        db.commit()
        msg_out = message_data(assistant_message)
        return {
            "success": True,
            "data": {
                "conversationId": conversation.id,
                "message": msg_out,
                "extractedRequirements": requirements,
                "aiEngine": ai_engine_val,
                "aiModel": ai_model_val,
                "fallbackReason": fallback_reason_val,
            },
        }


class AppendPickRequest(BaseModel):
    conversationId: str | None = None
    title: str = "饭搭子共识推荐"
    content: str
    recommendation: dict[str, Any]


@app.post("/api/chat/append-pick")
def append_chat_pick(payload: AppendPickRequest, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    with write_lock:
        conversation = db.get(Conversation, payload.conversationId) if payload.conversationId else None
        if conversation and conversation.user_id != user.id:
            conversation = None
        if not conversation:
            conversation = Conversation(id=new_id(), user_id=user.id, title=payload.title[:24])
            db.add(conversation)
            db.flush()
        msg = Message(
            id=new_id(),
            conversation_id=conversation.id,
            role="assistant",
            content=payload.content,
            recommendations_json=json_value([payload.recommendation]),
        )
        conversation.updated_at = utc_now()
        db.add(msg)
        db.commit()
        return {"success": True, "data": {"conversationId": conversation.id, "message": message_data(msg)}}


@app.post("/api/blind-box")
def blind_box(requirements: dict[str, Any], user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    req_copy = dict(requirements) if isinstance(requirements, dict) else {}
    conv_id = req_copy.pop("conversationId", None)
    # 盲盒传预算时默认按券后实际到手价把关，避免超预算贵菜漏网
    if req_copy.get("budget") is not None and not req_copy.get("budgetScope"):
        req_copy["budgetScope"] = "delivered"
    # 仅加载一次近期反馈信号并透传给 recommendations，避免同请求重复查库
    fb_signals = _load_recent_feedback_signals(db, user.id, hours=168)
    recs = recommendations(db, req_copy, limit=8, user_id=user.id, feedback_signals=fb_signals)
    if not recs:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "没有符合条件的可售商品")
    avoid_rest_ids = set(fb_signals["disliked_rest_ids"]) | set(fb_signals["reopened_rest_ids"])
    avoid_brands = set(fb_signals.get("disliked_brand_names") or set()) | set(fb_signals.get("reopened_brand_names") or set())
    fresh_candidates = [
        r for r in recs
        if str((r.get("restaurant") or {}).get("id") or "") not in avoid_rest_ids
        and (_normalize_restaurant_name(str((r.get("restaurant") or {}).get("name") or "")) not in avoid_brands)
    ]
    pick_pool = fresh_candidates if fresh_candidates else recs
    primary_index = secrets.randbelow(min(3, len(pick_pool)))
    primary = pick_pool[primary_index]
    primary_rid = str((primary.get("restaurant") or {}).get("id") or "")
    # 优先从过滤后的 pick_pool 中挑备选，防止刚点踩/重摇的店被塞进备选区；不足 2 个时再从 recs 回补
    alternatives = [r for r in pick_pool if str((r.get("restaurant") or {}).get("id") or "") != primary_rid][:2]
    if len(alternatives) < 2:
        chosen_rids = {primary_rid} | {str((a.get("restaurant") or {}).get("id") or "") for a in alternatives}
        for r in recs:
            rid = str((r.get("restaurant") or {}).get("id") or "")
            if rid and rid not in chosen_rids:
                alternatives.append(r)
                chosen_rids.add(rid)
                if len(alternatives) >= 2:
                    break
    is_live_rec = primary.get("dataStatus") == "synced"
    bb_bridge = get_meituan_bridge(user.id)
    bb_coupons = (
        bb_bridge.get_synced_coupons()
        if bb_bridge and bb_bridge.is_logged_in() and hasattr(bb_bridge, "get_synced_coupons")
        else []
    )
    fortune = build_blind_box_fortune(primary, bb_coupons)
    with write_lock:
        record = BlindBoxRecord(
            id=new_id(),
            user_id=user.id,
            requirements_json=json_value(req_copy),
            result_json=json_value(primary),
            data_source="synced" if is_live_rec else "demo",
        )
        db.add(record)
        db.flush()
        conversation = db.get(Conversation, conv_id) if isinstance(conv_id, str) and conv_id else None
        if conversation and conversation.user_id != user.id:
            conversation = None
        if not conversation:
            conversation = Conversation(
                id=new_id(),
                user_id=user.id,
                title=f"盲盒 · {primary['restaurant']['name']}"[:24],
                requirements_json=json_value(req_copy),
            )
            db.add(conversation)
            db.flush()
        else:
            conversation.requirements_json = json_value(req_copy)
            conversation.updated_at = utc_now()
        box_msg = Message(
            id=new_id(),
            conversation_id=conversation.id,
            role="assistant",
            content=f"【{fortune['rarityLabel']} · {fortune['omen']}】{fortune['quip']}",
            recommendations_json=json_value([primary]),
            ai_engine="local_buddy",
            ai_model="林小呆吃货盲盒",
            blind_box_id=record.id,
        )
        db.add(box_msg)
        db.commit()
        return {
            "success": True,
            "data": {
                "boxId": record.id,
                "conversationId": conversation.id,
                "messageId": box_msg.id,
                "recommendation": primary,
                "alternatives": alternatives,
                "fortune": fortune,
                "dataStatus": "synced" if is_live_rec else "demo",
                "message": "盲盒已保存至对话历史。",
            },
        }


@app.post("/api/blind-box/{box_id}/feedback")
def blind_box_feedback(box_id: str, payload: BlindBoxFeedbackRequest, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    with write_lock:
        record = db.get(BlindBoxRecord, box_id)
        if not record or record.user_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "盲盒记录不存在")
        db.add(BlindBoxFeedback(id=new_id(), box_id=box_id, user_id=user.id, action=payload.action))
        db.commit()
    return {"success": True, "data": {"ok": True}}


@app.post("/api/recommendations/feedback")
def submit_recommendation_feedback(
    payload: RecommendationFeedbackRequest,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    with write_lock:
        entry = RecommendationFeedback(
            id=new_id(),
            user_id=user.id,
            restaurant_id=payload.restaurantId.strip(),
            menu_item_id=payload.menuItemId.strip() if payload.menuItemId else None,
            action=payload.action,
            reason=payload.reason.strip(),
        )
        db.add(entry)
        db.commit()
    return {
        "success": True,
        "data": {
            "ok": True,
            "recorded": True,
            "id": entry.id,
            "restaurantId": entry.restaurant_id,
            "menuItemId": entry.menu_item_id,
            "action": entry.action,
        },
    }


@app.get("/api/blind-box/history")
def blind_box_history(user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    records = db.scalars(
        select(BlindBoxRecord).where(BlindBoxRecord.user_id == user.id).order_by(BlindBoxRecord.created_at.desc()).limit(20)
    ).all()
    return {
        "success": True,
        "data": [
            {"id": record.id, "recommendation": parse_json(record.result_json, {}), "dataStatus": record.data_source, "createdAt": utc_iso(record.created_at)}
            for record in records
        ],
    }


@app.get("/api/orders")
def list_orders(user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    mt_logged_in = bool(get_meituan_bridge(user.id).is_logged_in())
    with write_lock:
        rows = db.scalars(select(Order).where(Order.customer_id == user.id).order_by(Order.created_at.desc())).all()
        changed = False
        for row in rows:
            changed = refresh_demo_order(db, row) or changed
        if changed:
            db.commit()

    if not rows:
        return {"success": True, "data": []}

    # 批量预加载全部关联表，消除 GET /api/orders 的 N+1 查询风暴
    order_ids = [r.id for r in rows]
    rest_ids = list({r.restaurant_id for r in rows if r.restaurant_id})

    rests_by_id = {
        r.id: r
        for r in (
            db.scalars(select(Restaurant).where(Restaurant.id.in_(rest_ids))).all()
            if rest_ids
            else []
        )
    }
    items_by_order: dict[str, list[OrderItem]] = {}
    for oi in db.scalars(select(OrderItem).where(OrderItem.order_id.in_(order_ids))).all():
        items_by_order.setdefault(oi.order_id, []).append(oi)
    reflections_by_order = {
        rf.order_id: rf
        for rf in db.scalars(select(MealReflection).where(MealReflection.order_id.in_(order_ids))).all()
    }
    events_by_order: dict[str, list[OrderEvent]] = {}
    for ev in db.scalars(
        select(OrderEvent).where(OrderEvent.order_id.in_(order_ids)).order_by(OrderEvent.created_at)
    ).all():
        events_by_order.setdefault(ev.order_id, []).append(ev)
    snapshots_by_order = {
        sn.order_id: sn
        for sn in db.scalars(
            select(OrderFulfillmentSnapshot).where(OrderFulfillmentSnapshot.order_id.in_(order_ids))
        ).all()
    }
    links_by_rest: dict[str, list[ProviderRestaurantLink]] = {}
    if rest_ids:
        for lk in db.scalars(
            select(ProviderRestaurantLink).where(ProviderRestaurantLink.restaurant_id.in_(rest_ids))
        ).all():
            links_by_rest.setdefault(lk.restaurant_id, []).append(lk)
    sources_by_key = {src.key: src for src in db.scalars(select(ProviderSource)).all()}

    return {
        "success": True,
        "data": [
            order_data(
                db,
                row,
                include_events=True,
                mt_logged_in=mt_logged_in,
                restaurant=rests_by_id.get(row.restaurant_id),
                restaurant_preloaded=True,
                order_items=items_by_order.get(row.id, []),
                reflection=reflections_by_order.get(row.id),
                reflection_preloaded=True,
                events=events_by_order.get(row.id, []),
                snapshot=snapshots_by_order.get(row.id),
                snapshot_preloaded=True,
                links_by_rest=links_by_rest,
                sources_by_key=sources_by_key,
            )
            for row in rows
        ],
    }


@app.get("/api/orders/{order_id}/reorder-preview")
def reorder_preview(order_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    order = db.get(Order, order_id)
    if not order or order.customer_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "订单不存在")
    restaurant = db.get(Restaurant, order.restaurant_id)
    lines = db.scalars(select(OrderItem).where(OrderItem.order_id == order.id)).all()
    active_items_cache: dict[str, list[MenuItem]] = {}
    preview_items: list[dict[str, Any]] = []
    unavailable_items: list[dict[str, str]] = []
    quantity_adjustments: list[dict[str, Any]] = []
    price_changed = False
    for line in lines:
        item, _was_remapped = _resolve_cart_menu_item(
            db,
            line.menu_item_id,
            restaurant,
            fallback_name=line.name,
            fallback_price=line.price,
            active_items_cache=active_items_cache,
        )
        if not item or item.restaurant_id != order.restaurant_id:
            unavailable_items.append({"name": line.name, "reason": "商品已下线"})
            continue
        if not item.is_available:
            unavailable_items.append({"name": line.name, "reason": "当前暂不可售"})
            continue
        unit_price, unit_box_fee, effective_stock, resolved_sku_id, resolved_spec = _resolve_line_sku_pricing(
            item,
            selected_sku_id=str(getattr(line, "selected_sku_id", "") or ""),
            selected_spec=str(getattr(line, "selected_spec", "") or ""),
        )
        if effective_stock < 1:
            unavailable_items.append({"name": line.name, "reason": "当前已售罄"})
            continue
        quantity = min(line.quantity, effective_stock, 20)
        if quantity < line.quantity:
            quantity_adjustments.append({"name": item.name, "fromQuantity": line.quantity, "toQuantity": quantity})
        if abs(unit_price - line.price) >= 0.01:
            price_changed = True
        preview_items.append({
            "menuItem": menu_data(item),
            "quantity": quantity,
            "previousPrice": line.price,
            "currentPrice": unit_price,
            "boxFee": unit_box_fee,
            "selectedSpec": resolved_spec,
            "selectedSkuId": resolved_sku_id,
        })
    current_subtotal = round(sum(row["currentPrice"] * row["quantity"] for row in preview_items), 2)
    box_fee = round(sum(row["boxFee"] * row["quantity"] for row in preview_items), 2)
    delivery_fee = restaurant.delivery_fee if restaurant else 0.0
    delivery_fee_changed = bool(restaurant and abs(delivery_fee - order.delivery_fee) >= 0.01)
    promo_discount, applied_promo_label, next_promo_hint = _compute_promo_discount(restaurant, current_subtotal)
    pre_coupon_total = (
        round(max(0.01, current_subtotal + box_fee + delivery_fee - promo_discount), 2)
        if preview_items
        else 0.0
    )

    coupon_discount = 0.0
    applied_coupon: dict[str, Any] | None = None
    next_coupon_hint: str | None = None
    rest_payload = restaurant_data(restaurant, db=db) if restaurant else None
    is_real_shop = bool(restaurant and restaurant.source_type == "live_real")
    if is_real_shop and preview_items:
        bridge = get_meituan_bridge(user.id)
        if bridge and bridge.is_logged_in() and hasattr(bridge, "get_synced_coupons"):
            avail_cpns = bridge.get_synced_coupons()
            if avail_cpns:
                mt_link = db.scalar(
                    select(ProviderRestaurantLink).where(
                        ProviderRestaurantLink.restaurant_id == restaurant.id,
                        ProviderRestaurantLink.provider_key == "meituan",
                    )
                )
                eligible_base = round(max(0.0, current_subtotal + box_fee - promo_discount), 2)
                cpn_eval = compute_best_coupon(
                    avail_cpns,
                    eligible_base=eligible_base,
                    supports_shenquan=bool(rest_payload and rest_payload.get("supportsShenquan")),
                    external_poi_id=str(mt_link.external_restaurant_id or "").strip() if mt_link else "",
                    shop_name=restaurant.name if restaurant else "",
                )
                applied_coupon = cpn_eval["appliedCoupon"]
                coupon_discount = float(cpn_eval["couponDiscount"])
                next_coupon_hint = cpn_eval["nextCouponHint"]

    estimated_after_coupon = (
        round(max(0.01, pre_coupon_total - coupon_discount), 2)
        if preview_items
        else 0.0
    )
    can_reorder = bool(restaurant and restaurant.is_open and preview_items)
    if not restaurant:
        notice = "原门店已下线，暂时无法复购"
    elif restaurant.source_type == "order_history":
        notice = "该订单来自美团历史同步，请在美团页面复购"
    elif not restaurant.is_open:
        notice = "原门店当前暂停营业，请稍后再试"
    elif not preview_items:
        notice = "原订单商品当前都不可售，已为你保留订单记录"
    elif unavailable_items or quantity_adjustments:
        notice = "已按当前可售商品和库存调整后加入购物车"
    elif price_changed:
        notice = "商品价格有变化，已按当前价格加入购物车"
    else:
        notice = "原订单商品已按当前价格加入购物车"
    return {
        "success": True,
        "data": {
            "orderId": order.id,
            "restaurant": rest_payload,
            "items": preview_items,
            "unavailableItems": unavailable_items,
            "quantityAdjustments": quantity_adjustments,
            "originalSubtotal": order.subtotal,
            "originalDeliveryFee": order.delivery_fee,
            "originalTotal": order.total,
            "currentSubtotal": current_subtotal,
            "boxFee": box_fee,
            "deliveryFee": delivery_fee,
            "promoDiscount": promo_discount,
            "appliedPromoLabel": applied_promo_label,
            "nextPromoHint": next_promo_hint,
            "couponDiscount": coupon_discount,
            "appliedCoupon": applied_coupon,
            "nextCouponHint": next_coupon_hint,
            "preCouponTotal": pre_coupon_total,
            "estimatedAfterCoupon": estimated_after_coupon,
            "currentTotal": pre_coupon_total,
            "priceChanged": price_changed,
            "deliveryFeeChanged": delivery_fee_changed,
            "canReorder": can_reorder,
            "notice": notice,
        },
    }


def _resolve_line_sku_pricing(
    item: MenuItem,
    selected_sku_id: str = "",
    selected_spec: str = "",
) -> tuple[float, float, int, str, str]:
    """Resolve authoritative (unit_price, unit_box_fee, effective_stock, sku_id, spec_label) from DB."""
    base_price = round(float(item.price), 2)
    base_box_fee = round(max(0.0, float(getattr(item, "box_fee", 0.0) or 0.0)), 2)
    sku_id = (selected_sku_id or "").strip()
    spec_label = (selected_spec or "").strip()

    raw_specs = (getattr(item, "specs_json", "") or "").strip()
    specs = parse_json(raw_specs, None) if raw_specs else None
    skus = specs.get("skus") if isinstance(specs, dict) and isinstance(specs.get("skus"), list) else []

    matched_sku: dict[str, Any] | None = None
    if sku_id:
        for sku in skus:
            if isinstance(sku, dict) and str(sku.get("id") or "").strip() == sku_id:
                matched_sku = sku
                break
    elif spec_label:
        spec_matches = [
            sku for sku in skus
            if isinstance(sku, dict) and str(sku.get("spec") or "").strip() == spec_label
        ]
        if len(spec_matches) == 1:
            matched_sku = spec_matches[0]

    if matched_sku is not None:
        try:
            sku_price = round(float(matched_sku.get("price", base_price)), 2)
        except (TypeError, ValueError):
            sku_price = base_price
        if sku_price <= 0:
            sku_price = base_price
        try:
            sku_box_fee = round(max(0.0, float(matched_sku.get("boxFee", base_box_fee))), 2)
        except (TypeError, ValueError):
            sku_box_fee = base_box_fee
        raw_stock = matched_sku.get("stock")
        try:
            sku_stock = int(raw_stock) if raw_stock is not None else item.stock
        except (TypeError, ValueError):
            sku_stock = item.stock
        effective_stock = min(item.stock, sku_stock) if sku_stock >= 0 else item.stock
        resolved_sku_id = str(matched_sku.get("id") or sku_id).strip()
        resolved_spec = spec_label or str(matched_sku.get("spec") or "").strip()
        return sku_price, sku_box_fee, effective_stock, resolved_sku_id, resolved_spec

    return base_price, base_box_fee, item.stock, sku_id, spec_label


def _compute_promo_discount(restaurant: Restaurant | None, subtotal: float) -> tuple[float, str, str]:
    """Compute best full-reduction promo discount, applied label, and next-tier gap hint."""
    if not restaurant or subtotal <= 0:
        if restaurant:
            raw_tiers = parse_json(getattr(restaurant, "discounts_json", "[]"), [])
            tiers = raw_tiers if isinstance(raw_tiers, list) else []
            if not tiers and getattr(restaurant, "discount_rule", ""):
                tiers = parse_discount_tiers(str(restaurant.discount_rule))
            valid_empty = sorted(
                [
                    {"threshold": float(t["threshold"]), "discount": float(t["discount"])}
                    for t in tiers
                    if isinstance(t, dict)
                    and t.get("threshold") is not None
                    and t.get("discount") is not None
                    and float(t["threshold"]) > 0
                    and float(t["discount"]) > 0
                ],
                key=lambda x: x["threshold"],
            )
            if valid_empty:
                nxt = valid_empty[0]
                gap_str = f"{nxt['threshold']:.2f}".rstrip("0").rstrip(".")
                return 0.0, "", f"再凑 ¥{gap_str} 可享满{nxt['threshold']:g}减{nxt['discount']:g}"
        return 0.0, "", ""

    raw_tiers = parse_json(getattr(restaurant, "discounts_json", "[]"), [])
    tiers = raw_tiers if isinstance(raw_tiers, list) else []
    if not tiers and getattr(restaurant, "discount_rule", ""):
        tiers = parse_discount_tiers(str(restaurant.discount_rule))

    valid_tiers: list[dict[str, float]] = []
    for t in tiers:
        if not isinstance(t, dict):
            continue
        try:
            threshold = round(float(t.get("threshold", 0)), 2)
            discount = round(float(t.get("discount", 0)), 2)
        except (TypeError, ValueError):
            continue
        if threshold > 0 and discount > 0 and discount < threshold:
            valid_tiers.append({"threshold": threshold, "discount": discount})

    if not valid_tiers:
        return 0.0, "", ""

    valid_tiers.sort(key=lambda x: x["threshold"])

    promo_discount = 0.0
    applied_label = ""
    eligible = [t for t in valid_tiers if subtotal + 1e-6 >= t["threshold"]]
    if eligible:
        best = max(eligible, key=lambda x: (x["discount"], x["threshold"]))
        promo_discount = round(best["discount"], 2)
        applied_label = f"已享满{best['threshold']:g}减{best['discount']:g}"

    next_hint = ""
    higher = [t for t in valid_tiers if t["threshold"] > subtotal + 1e-6]
    if higher:
        nxt = min(higher, key=lambda x: x["threshold"])
        gap = round(max(0.01, nxt["threshold"] - subtotal), 2)
        gap_str = f"{gap:.2f}".rstrip("0").rstrip(".")
        next_hint = f"再凑 ¥{gap_str} 可享满{nxt['threshold']:g}减{nxt['discount']:g}"

    return promo_discount, applied_label, next_hint


def build_checkout_quote(
    lines: list[CartLine],
    db: Session,
    user_id: str | None = None,
    use_coupon: bool = True,
) -> dict[str, Any]:
    requested_restaurant_ids = {str(line.restaurant.get("id") or "") for line in lines}
    requested_restaurant_ids.discard("")
    restaurant = db.get(Restaurant, next(iter(requested_restaurant_ids))) if len(requested_restaurant_ids) == 1 else None
    if (
        restaurant
        and restaurant.owner_user_id not in (None, user_id)
        and not _is_restaurant_shared_via_dining_room(db, user_id, restaurant.id)
    ):
        restaurant = None

    active_items_cache: dict[str, list[MenuItem]] = {}
    resolved_items_by_id: dict[str, MenuItem] = {}
    preview_items: list[dict[str, Any]] = []
    unavailable_items: list[dict[str, str]] = []
    quantity_adjustments: list[dict[str, Any]] = []
    previous_subtotal = 0.0
    previous_box_fee = 0.0
    price_changed = False

    # Resolve archived mt_live_item_* transparently to active mt_spu_* & aggregate per (item_id, sku_id, spec)
    aggregated_lines: list[dict[str, Any]] = []
    agg_index_by_key: dict[tuple[str, str, str], int] = {}
    for line in lines:
        raw_item_id = str(line.menuItem.get("id") or "")
        fallback_name = str(line.menuItem.get("name") or "未知商品")
        try:
            previous_price = (
                float(line.unitPrice)
                if line.unitPrice is not None
                else float(line.menuItem.get("price", 0))
            )
        except (TypeError, ValueError):
            previous_price = 0.0
        try:
            prev_line_box = (
                float(line.boxFee)
                if line.boxFee is not None
                else float(line.menuItem.get("boxFee", 0) or 0)
            )
        except (TypeError, ValueError):
            prev_line_box = 0.0
        previous_subtotal += previous_price * line.quantity
        previous_box_fee += max(0.0, prev_line_box) * line.quantity

        resolved_item, _was_remapped = _resolve_cart_menu_item(
            db,
            raw_item_id,
            restaurant,
            fallback_name=fallback_name,
            fallback_price=previous_price,
            active_items_cache=active_items_cache,
        )
        effective_id = resolved_item.id if resolved_item else raw_item_id
        if resolved_item:
            resolved_items_by_id[resolved_item.id] = resolved_item
            auth_price, auth_box_fee, auth_stock, resolved_sku_id, resolved_spec = _resolve_line_sku_pricing(
                resolved_item,
                selected_sku_id=line.selectedSkuId,
                selected_spec=line.selectedSpec,
            )
        else:
            auth_price = previous_price
            auth_box_fee = max(0.0, prev_line_box)
            auth_stock = 0
            resolved_sku_id = (line.selectedSkuId or "").strip()
            resolved_spec = (line.selectedSpec or "").strip()

        line_mismatch = bool(resolved_item and abs(auth_price - previous_price) >= 0.01)
        agg_key = (effective_id, resolved_sku_id, resolved_spec)
        if effective_id and agg_key in agg_index_by_key:
            idx = agg_index_by_key[agg_key]
            aggregated_lines[idx]["quantity"] += line.quantity
            aggregated_lines[idx]["line_mismatch"] = aggregated_lines[idx]["line_mismatch"] or line_mismatch
        else:
            if effective_id:
                agg_index_by_key[agg_key] = len(aggregated_lines)
            aggregated_lines.append(
                {
                    "item_id": effective_id,
                    "fallback_name": fallback_name,
                    "quantity": line.quantity,
                    "previous_price": previous_price,
                    "unit_price": auth_price,
                    "unit_box_fee": auth_box_fee,
                    "effective_stock": auth_stock,
                    "selected_sku_id": resolved_sku_id,
                    "selected_spec": resolved_spec,
                    "line_mismatch": line_mismatch,
                }
            )

    for entry in aggregated_lines:
        item_id = entry["item_id"]
        fallback_name = entry["fallback_name"]
        requested_qty = entry["quantity"]
        previous_price = entry["previous_price"]
        unit_price = entry["unit_price"]
        unit_box_fee = entry["unit_box_fee"]
        effective_stock = entry["effective_stock"]
        line_mismatch = entry["line_mismatch"]
        item = resolved_items_by_id.get(item_id)
        if not item:
            unavailable_items.append({"name": fallback_name, "reason": "商品已下线"})
            continue
        if not restaurant or item.restaurant_id != restaurant.id:
            unavailable_items.append({"name": item.name, "reason": "商品不属于当前门店"})
            continue
        if not item.is_available:
            unavailable_items.append({"name": item.name, "reason": "当前暂不可售"})
            continue
        if effective_stock < 1:
            unavailable_items.append({"name": item.name, "reason": "当前已售罄"})
            continue
        quantity = min(requested_qty, effective_stock, 20)
        if quantity < requested_qty:
            quantity_adjustments.append({"name": item.name, "fromQuantity": requested_qty, "toQuantity": quantity})
        if line_mismatch or abs(unit_price - previous_price) >= 0.01:
            price_changed = True
        preview_items.append({
            "menuItem": menu_data(item),
            "requestedQuantity": requested_qty,
            "quantity": quantity,
            "previousPrice": previous_price,
            "currentPrice": unit_price,
            "boxFee": unit_box_fee,
            "selectedSkuId": entry["selected_sku_id"],
            "selectedSpec": entry["selected_spec"],
        })

    previous_subtotal = round(previous_subtotal, 2)
    previous_box_fee = round(previous_box_fee, 2)
    current_subtotal = round(sum(row["currentPrice"] * row["quantity"] for row in preview_items), 2)
    box_fee = round(sum(row["boxFee"] * row["quantity"] for row in preview_items), 2)
    try:
        previous_delivery_fee = float(lines[0].restaurant.get("deliveryFee", 0))
    except (TypeError, ValueError):
        previous_delivery_fee = 0.0
    delivery_fee = restaurant.delivery_fee if restaurant else 0.0
    delivery_fee_changed = bool(restaurant and abs(delivery_fee - previous_delivery_fee) >= 0.01)
    promo_discount, applied_promo_label, next_promo_hint = _compute_promo_discount(restaurant, current_subtotal)
    total_amount = (
        round(max(0.01, current_subtotal + box_fee + delivery_fee - promo_discount), 2)
        if preview_items
        else 0.0
    )
    min_order_gap = round(max(0.0, (restaurant.min_order_amount if restaurant else 0.0) - current_subtotal), 2)
    has_single_restaurant = len(requested_restaurant_ids) == 1
    can_checkout = bool(
        has_single_restaurant
        and restaurant
        and restaurant.is_open
        and preview_items
        and not unavailable_items
        and not quantity_adjustments
        and min_order_gap <= 0
    )
    if not has_single_restaurant:
        notice = "购物车门店信息有冲突，请重新选择商品"
    elif not restaurant:
        notice = "当前门店已下线，请让小呆重新推荐"
    elif not restaurant.is_open:
        if restaurant.source_type == "live_real":
            notice = "门店不在当前定位配送范围内，请换一家附近门店"
        else:
            notice = "当前门店暂停营业，请让小呆换一份"
    elif not preview_items:
        notice = "购物车商品当前都不可售，请重新选择"
    elif unavailable_items or quantity_adjustments:
        notice = "部分商品状态有变化，请先更新购物车"
    elif min_order_gap > 0:
        notice = f"实时商品金额还差 ¥{min_order_gap:g} 起送"
    elif price_changed or delivery_fee_changed:
        notice = "价格信息有变化，请确认后再提交"
    else:
        notice = "价格与库存已实时核对"

    # ONLY expose platformOrderUrl on genuine live_real Meituan stores (NEVER on demo / mock_crawler shops!)
    is_real_shop = bool(restaurant and restaurant.source_type == "live_real")
    mt_link = (
        db.scalar(
            select(ProviderRestaurantLink).where(
                ProviderRestaurantLink.restaurant_id == restaurant.id,
                ProviderRestaurantLink.provider_key == "meituan",
            )
        )
        if is_real_shop
        else None
    )
    bridge = get_meituan_bridge(user_id) if (is_real_shop and user_id) else None
    platform_ready = bool(bridge and bridge.is_logged_in())
    first_preview_img = next(
        (
            (row.get("menuItem") or {}).get("imageUrl")
            for row in preview_items
            if _is_valid_http_image((row.get("menuItem") or {}).get("imageUrl"))
        ),
        None,
    )
    rest_payload = restaurant_data(restaurant, db=db, image_url=first_preview_img) if restaurant else None

    available_coupons: list[dict[str, Any]] = []
    applied_coupon: dict[str, Any] | None = None
    coupon_discount = 0.0
    next_coupon_hint: str | None = None
    if is_real_shop and bridge and platform_ready and hasattr(bridge, "get_synced_coupons"):
        available_coupons = bridge.get_synced_coupons()
        if use_coupon and preview_items and available_coupons:
            # Official Meituan stacking base: subtotal + box_fee - promo_discount (excluding delivery fee)
            eligible_base = round(max(0.0, current_subtotal + box_fee - promo_discount), 2)
            supports_shenquan = bool(rest_payload and rest_payload.get("supportsShenquan"))
            ext_poi_id = str(mt_link.external_restaurant_id or "").strip() if mt_link else ""
            coupon_eval = compute_best_coupon(
                available_coupons,
                eligible_base=eligible_base,
                supports_shenquan=supports_shenquan,
                external_poi_id=ext_poi_id,
                shop_name=restaurant.name if restaurant else "",
            )
            applied_coupon = coupon_eval["appliedCoupon"]
            coupon_discount = float(coupon_eval["couponDiscount"])
            next_coupon_hint = coupon_eval["nextCouponHint"]

    pre_coupon_total = total_amount
    estimated_after_coupon = (
        round(max(0.01, pre_coupon_total - coupon_discount), 2)
        if preview_items
        else 0.0
    )
    quote_now = utc_now()
    annotated_quote_coupons = _annotate_coupons_list(available_coupons, now=quote_now)
    quote_fee_info = _compute_fee_transparency(
        subtotal=current_subtotal,
        box_fee=box_fee,
        delivery_fee=delivery_fee,
        min_order_amount=float(restaurant.min_order_amount or 0.0) if restaurant else 0.0,
    )

    return {
        "restaurant": rest_payload,
        "platformOrderUrl": mt_link.order_url if (is_real_shop and mt_link) else None,
        "urlType": infer_url_type(mt_link.order_url, getattr(mt_link, "url_type", None)) if (is_real_shop and mt_link) else None,
        "platformReady": platform_ready,
        "items": preview_items,
        "unavailableItems": unavailable_items,
        "quantityAdjustments": quantity_adjustments,
        "previousSubtotal": previous_subtotal,
        "currentSubtotal": current_subtotal,
        "boxFee": box_fee,
        "previousDeliveryFee": previous_delivery_fee,
        "deliveryFee": delivery_fee,
        "extraFeeTotal": quote_fee_info["extraFeeTotal"],
        "extraFeeRatio": quote_fee_info["extraFeeRatio"],
        "feeTag": quote_fee_info["feeTag"],
        "promoDiscount": promo_discount,
        "appliedPromoLabel": applied_promo_label,
        "nextPromoHint": next_promo_hint,
        "previousTotal": round(previous_subtotal + previous_box_fee + previous_delivery_fee, 2),
        "preCouponTotal": pre_coupon_total,
        "currentTotal": total_amount,
        "couponDiscount": coupon_discount,
        "appliedCoupon": applied_coupon,
        "nextCouponHint": next_coupon_hint,
        "estimatedAfterCoupon": estimated_after_coupon,
        "availableCoupons": annotated_quote_coupons,
        "expiringSoon": _find_expiring_soon_coupon(annotated_quote_coupons, now=quote_now),
        "minOrderGap": min_order_gap,
        "meetsMinOrder": quote_fee_info["meetsMinOrder"],
        "priceChanged": price_changed,
        "deliveryFeeChanged": delivery_fee_changed,
        "canCheckout": can_checkout,
        "notice": notice,
        "quotedAt": quote_now.isoformat(),
    }


@app.post("/api/orders/quote")
def checkout_quote(payload: CartQuoteRequest, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    return {
        "success": True,
        "data": build_checkout_quote(payload.items, db, user_id=user.id, use_coupon=payload.useCoupon),
    }


@app.post("/api/orders", status_code=status.HTTP_201_CREATED)
def create_order(payload: CreateOrderRequest, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    with write_lock:
        requested_rest_ids = {str(line.restaurant.get("id") or "") for line in payload.items}
        requested_rest_ids.discard("")
        if len(requested_rest_ids) != 1:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "一次订单只能选择一家餐厅")
        restaurant = db.get(Restaurant, next(iter(requested_rest_ids)))
        if not restaurant or restaurant.owner_user_id not in (None, user.id):
            raise HTTPException(status.HTTP_409_CONFLICT, "当前门店不可用，请重新核对")
        if not restaurant.is_open:
            closed_msg = (
                "门店不在当前定位配送范围内，请换一家附近门店"
                if restaurant.source_type == "live_real"
                else "门店营业状态已变化，请重新核对"
            )
            raise HTTPException(status.HTTP_409_CONFLICT, closed_msg)

        active_items_cache: dict[str, list[MenuItem]] = {}
        menu_items: dict[str, MenuItem] = {}
        aggregated_item_qty: dict[str, int] = {}
        order_lines: dict[tuple[str, str, str], dict[str, Any]] = {}
        for line in payload.items:
            raw_mid = str(line.menuItem.get("id") or "")
            fallback_name = str(line.menuItem.get("name") or "未知商品")
            try:
                expected_price = (
                    float(line.unitPrice)
                    if line.unitPrice is not None
                    else float(line.menuItem.get("price"))
                )
            except (TypeError, ValueError):
                raise HTTPException(status.HTTP_409_CONFLICT, "商品价格信息已过期，请重新核对")

            item, _was_remapped = _resolve_cart_menu_item(
                db,
                raw_mid,
                restaurant,
                fallback_name=fallback_name,
                fallback_price=expected_price,
                active_items_cache=active_items_cache,
            )
            if not item:
                raise HTTPException(status.HTTP_409_CONFLICT, "购物车商品已下线，请重新核对")
            if item.restaurant_id != restaurant.id:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "一次订单只能选择一家餐厅")

            unit_price, unit_box_fee, effective_stock, resolved_sku_id, resolved_spec = _resolve_line_sku_pricing(
                item,
                selected_sku_id=line.selectedSkuId,
                selected_spec=line.selectedSpec,
            )
            if abs(expected_price - unit_price) >= 0.01:
                raise HTTPException(status.HTTP_409_CONFLICT, f"{item.name} 价格已变化，请重新核对")

            menu_items[item.id] = item
            aggregated_item_qty[item.id] = aggregated_item_qty.get(item.id, 0) + line.quantity
            line_key = (item.id, resolved_sku_id, resolved_spec)
            if line_key not in order_lines:
                order_lines[line_key] = {
                    "item": item,
                    "unit_price": unit_price,
                    "unit_box_fee": unit_box_fee,
                    "effective_stock": effective_stock,
                    "selected_sku_id": resolved_sku_id,
                    "selected_spec": resolved_spec,
                    "quantity": line.quantity,
                }
            else:
                order_lines[line_key]["quantity"] += line.quantity

        for mid, total_qty in aggregated_item_qty.items():
            item = menu_items[mid]
            if not item.is_available or item.stock < total_qty:
                raise HTTPException(status.HTTP_409_CONFLICT, f"{item.name} 库存已变化，请重新核对")
        for entry in order_lines.values():
            if entry["effective_stock"] < entry["quantity"]:
                raise HTTPException(status.HTTP_409_CONFLICT, f"{entry['item'].name} 库存已变化，请重新核对")

        try:
            expected_delivery_fee = float(payload.items[0].restaurant.get("deliveryFee"))
        except (TypeError, ValueError):
            raise HTTPException(status.HTTP_409_CONFLICT, "配送费信息已过期，请重新核对")
        if abs(expected_delivery_fee - restaurant.delivery_fee) >= 0.01:
            raise HTTPException(status.HTTP_409_CONFLICT, "配送费已变化，请重新核对")

        subtotal = round(sum(entry["unit_price"] * entry["quantity"] for entry in order_lines.values()), 2)
        box_fee = round(sum(entry["unit_box_fee"] * entry["quantity"] for entry in order_lines.values()), 2)
        if subtotal < restaurant.min_order_amount:
            raise HTTPException(status.HTTP_409_CONFLICT, f"当前起送价为 ¥{restaurant.min_order_amount:g}，请重新核对")
        promo_discount, _applied_promo, _next_promo = _compute_promo_discount(restaurant, subtotal)
        pre_coupon_total = round(max(0.01, subtotal + box_fee + restaurant.delivery_fee - promo_discount), 2)

        # Apply the exact same coupon evaluation logic as /api/orders/quote
        coupon_discount = 0.0
        applied_coupon: dict[str, Any] | None = None
        is_real_shop = bool(restaurant.source_type == "live_real")
        if payload.useCoupon and is_real_shop:
            order_bridge = get_meituan_bridge(user.id)
            if order_bridge and order_bridge.is_logged_in() and hasattr(order_bridge, "get_synced_coupons"):
                avail_coupons = order_bridge.get_synced_coupons()
                if avail_coupons:
                    mt_link = db.scalar(
                        select(ProviderRestaurantLink).where(
                            ProviderRestaurantLink.restaurant_id == restaurant.id,
                            ProviderRestaurantLink.provider_key == "meituan",
                        )
                    )
                    rest_payload = restaurant_data(restaurant)
                    eligible_base = round(max(0.0, subtotal + box_fee - promo_discount), 2)
                    cpn_eval = compute_best_coupon(
                        avail_coupons,
                        eligible_base=eligible_base,
                        supports_shenquan=bool(rest_payload.get("supportsShenquan")),
                        external_poi_id=str(mt_link.external_restaurant_id or "").strip() if mt_link else "",
                        shop_name=restaurant.name,
                    )
                    applied_coupon = cpn_eval["appliedCoupon"]
                    coupon_discount = round(float(cpn_eval["couponDiscount"] or 0.0), 2)

        total_amount = round(max(0.01, pre_coupon_total - coupon_discount), 2)

        order = Order(
            id=new_id(),
            customer_id=user.id,
            restaurant_id=restaurant.id,
            status="pending_payment",
            subtotal=subtotal,
            delivery_fee=restaurant.delivery_fee,
            box_fee=box_fee,
            promo_discount=promo_discount,
            coupon_discount=coupon_discount,
            applied_coupon_json=json_value(applied_coupon) if applied_coupon else None,
            total=total_amount,
            address_snapshot=payload.address,
            note=payload.note,
        )
        db.add(order)
        for entry in order_lines.values():
            item = entry["item"]
            spec_text = entry["selected_spec"]
            display_name = f"{item.name} ({spec_text})"[:120] if spec_text else item.name
            db.add(
                OrderItem(
                    id=new_id(),
                    order_id=order.id,
                    menu_item_id=item.id,
                    name=display_name,
                    price=entry["unit_price"],
                    quantity=entry["quantity"],
                    selected_spec=spec_text,
                    selected_sku_id=entry["selected_sku_id"],
                    box_fee=entry["unit_box_fee"],
                )
            )
        source, link = order_provider_data(db, restaurant.id)
        db.add(
            OrderFulfillmentSnapshot(
                id=new_id(),
                order_id=order.id,
                provider_key=source.key if source else "demo",
                external_order_id=None,
                tracking_url=(
                    link.order_url
                    if (restaurant.source_type == "live_real" and source and source.key == "meituan" and link)
                    else None
                ),
                fulfillment_origin="simulated",
                last_synced_at=utc_now(),
            )
        )
        add_order_event(db, order, user.id, "订单已创建，等待支付")
        db.commit()
        return {"success": True, "data": order_data(db, order, include_events=True)}


@app.post("/api/orders/{order_id}")
def update_customer_order(order_id: str, payload: ActionRequest, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    with write_lock:
        order = db.get(Order, order_id)
        if not order or order.customer_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "订单不存在")
        snapshot = db.scalar(select(OrderFulfillmentSnapshot).where(OrderFulfillmentSnapshot.order_id == order.id))
        if snapshot and getattr(snapshot, "fulfillment_origin", "simulated") == "synced_meituan":
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "该订单来自美团真实同步，请在美团页面中操作支付或取消",
            )
        if payload.action == "pay":
            if order.status != "pending_payment":
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "当前订单不能支付")
            lines = db.scalars(select(OrderItem).where(OrderItem.order_id == order.id)).all()
            needed_qty: dict[str, int] = {}
            name_by_id: dict[str, str] = {}
            for line in lines:
                needed_qty[line.menu_item_id] = needed_qty.get(line.menu_item_id, 0) + line.quantity
                name_by_id[line.menu_item_id] = line.name
            items_to_update: list[tuple[MenuItem, int]] = []
            for mid, qty in needed_qty.items():
                item = db.get(MenuItem, mid)
                if not item or not item.is_available or item.stock < qty:
                    raise HTTPException(status.HTTP_400_BAD_REQUEST, f"{name_by_id[mid]} 库存不足，请重新下单")
                items_to_update.append((item, qty))
            for item, qty in items_to_update:
                item.stock -= qty
                item.sales_count += qty
            order.status = "paid"
            order.updated_at = utc_now()
            add_order_event(db, order, user.id, "演示下单成功，正在通知商家接单")
        elif payload.action == "cancel":
            if order.status not in {"pending_payment", "paid"}:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "当前订单不能取消")
            was_paid = order.status == "paid"
            if was_paid:
                lines = db.scalars(select(OrderItem).where(OrderItem.order_id == order.id)).all()
                for line in lines:
                    item = db.get(MenuItem, line.menu_item_id)
                    if item:
                        item.stock += line.quantity
                        item.sales_count = max(0, item.sales_count - line.quantity)
            order.status = "cancelled"
            order.updated_at = utc_now()
            add_order_event(db, order, user.id, payload.note or "用户取消订单")
        else:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "不支持的订单操作")
        db.commit()
        return {"success": True, "data": order_data(db, order, include_events=True)}


@app.post("/api/orders/{order_id}/reflection", status_code=status.HTTP_201_CREATED)
def save_meal_reflection(order_id: str, payload: MealReflectionRequest, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    with write_lock:
        order = db.get(Order, order_id)
        if not order or order.customer_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "订单不存在")
        if order.status != "completed":
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "订单完成后才能记录回味")
        reflection = db.scalar(select(MealReflection).where(MealReflection.order_id == order.id))
        is_new_reflection = reflection is None
        if reflection:
            reflection.mood = payload.mood
            reflection.tags_json = json_value(list(dict.fromkeys(payload.tags)))
            reflection.note = payload.note.strip()
        else:
            reflection = MealReflection(
                id=new_id(),
                order_id=order.id,
                user_id=user.id,
                mood=payload.mood,
                tags_json=json_value(list(dict.fromkeys(payload.tags))),
                note=payload.note.strip(),
            )
            db.add(reflection)

        restaurant = db.get(Restaurant, order.restaurant_id)
        preferences = parse_json(user.preferences_json, {})
        favorite_cuisines = [
            c for c in list(preferences.get("favoriteCuisines", []))
            if str(c or "").strip() and str(c).strip() not in _IGNORED_GENERIC_CATEGORIES
        ]
        if payload.mood in {"delighted", "comforted"} and restaurant:
            for category in parse_json(restaurant.categories_json, []):
                clean_cat = str(category or "").strip()
                if clean_cat and clean_cat not in _IGNORED_GENERIC_CATEGORIES and clean_cat not in favorite_cuisines:
                    favorite_cuisines.append(clean_cat)
        preferences["favoriteCuisines"] = favorite_cuisines[:8]
        preferences["tasteCheckInCount"] = int(preferences.get("tasteCheckInCount", 0)) + (1 if is_new_reflection else 0)
        preferences["lastMealMood"] = payload.mood
        preferences["lastTasteTags"] = list(dict.fromkeys(payload.tags))
        user.preferences_json = json_value(preferences)
        db.commit()

        count = db.scalar(select(func.count(MealReflection.id)).where(MealReflection.user_id == user.id)) or 0
        return {"success": True, "data": {"order": order_data(db, order, include_events=True), "tasteProfile": taste_profile_data(db, user, count)}}


@app.put("/api/user/profile")
def update_user_profile(
    payload: UpdateUserProfileRequest,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    with write_lock:
        db_user = db.get(User, user.id)
        if not db_user:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "用户不存在")
        raw_prefs = parse_json(db_user.preferences_json, {})
        prefs = dict(raw_prefs) if isinstance(raw_prefs, dict) else {}

        spice_val = payload.spicePreference if payload.spicePreference is not None else payload.spiceLevel
        if spice_val is not None:
            clean_spice = spice_val.strip()
            prefs["spicePreference"] = clean_spice
            prefs["spiceLevel"] = clean_spice
        if payload.budgetMax is not None:
            prefs["budgetMax"] = round(float(payload.budgetMax), 2)
        if payload.favoriteCuisines is not None:
            cleaned_favs = list(
                dict.fromkeys(
                    str(c).strip()
                    for c in payload.favoriteCuisines
                    if str(c or "").strip() and str(c).strip() not in _IGNORED_GENERIC_CATEGORIES
                )
            )
            prefs["favoriteCuisines"] = cleaned_favs[:12]
        if payload.allergies is not None:
            prefs["allergies"] = list(
                dict.fromkeys(str(a).strip() for a in payload.allergies if str(a or "").strip())
            )[:12]
        if payload.dislikedIngredients is not None:
            prefs["dislikedIngredients"] = list(
                dict.fromkeys(str(x).strip() for x in payload.dislikedIngredients if str(x or "").strip())
            )[:12]

        db_user.preferences_json = json_value(prefs)
        db.commit()
        db.refresh(db_user)
        return {"success": True, "data": profile(db_user)}


@app.post("/api/craving-quiz")
def submit_craving_quiz(
    payload: CravingQuizRequest,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    hunger = (payload.hunger or "normal").strip().lower()
    mood = (payload.mood or "comfort").strip().lower()
    vibe = (payload.vibe or "savory").strip().lower()

    raw_prefs = parse_json(user.preferences_json, {})
    prefs = dict(raw_prefs) if isinstance(raw_prefs, dict) else {}

    vibe_profiles: dict[str, dict[str, Any]] = {
        "spicy": {
            "title": "热辣解压战神",
            "badge": "重口爽辣派",
            "summary": "此刻需要一记直冲天灵盖的鲜香麻辣，把疲惫一口气冲散。",
            "spice": "medium",
            "cuisines": ["川菜", "火锅"],
        },
        "light": {
            "title": "轻盈自律生活家",
            "badge": "清爽低负担",
            "summary": "不想被油腻压垮胃口，来一份干净利落的轻食或清鲜日料最舒服。",
            "spice": "none",
            "cuisines": ["轻食", "日料"],
        },
        "sweet": {
            "title": "多巴胺续命专家",
            "badge": "甜蜜治愈系",
            "summary": "血糖和情绪都需要温柔托举，冰饮奶茶配脆香小食就是今日良药。",
            "spice": "none",
            "cuisines": ["饮品", "快餐"],
        },
        "hearty": {
            "title": "碳水硬核干饭王",
            "badge": "大口满足派",
            "summary": "肚子已经在抗议了，分量扎实的热乎米面和硬菜才能把魂拉回来。",
            "spice": "mild",
            "cuisines": ["面食", "快餐", "主食"],
        },
        "noodle": {
            "title": "热汤嗦粉灵魂派",
            "badge": "一口热汤治愈",
            "summary": "没有什么烦心事是一碗热腾腾的粉面解决不了的。",
            "spice": "mild",
            "cuisines": ["面食"],
        },
    }

    chosen_tpl = vibe_profiles.get(vibe)
    if chosen_tpl is None:
        if any(k in vibe for k in ("辣", "川", "湘", "火")):
            chosen_tpl = vibe_profiles["spicy"]
        elif any(k in vibe for k in ("轻", "淡", "健康", "减脂")):
            chosen_tpl = vibe_profiles["light"]
        elif any(k in vibe for k in ("甜", "茶", "奶", "咖")):
            chosen_tpl = vibe_profiles["sweet"]
        elif any(k in vibe for k in ("面", "粉", "汤")):
            chosen_tpl = vibe_profiles["noodle"]
        elif any(k in hunger for k in ("starv", "饿", "大", "狠")):
            chosen_tpl = vibe_profiles["hearty"]
        else:
            chosen_tpl = {
                "title": "烟火味觉寻宝家",
                "badge": "稳妥懂吃派",
                "summary": "今天想要一份有滋有味、闭眼不踩雷的高分好饭，顺手把神券省到位。",
                "spice": str(prefs.get("spicePreference") or "mild"),
                "cuisines": ["川菜", "面食", "快餐"],
            }

    if any(k in mood for k in ("stress", "压力", "累", "疲", "烦")) and chosen_tpl["spice"] == "mild":
        subtitle = "辛苦了，今天用热乎高分饭 + 神券省钱双重治愈自己"
    elif any(k in mood for k in ("happy", "开心", "庆祝", "爽")):
        subtitle = "好心情配好饭，挑一家口碑尖子生狠狠犒劳自己"
    else:
        subtitle = "小呆已按你此刻的饥饿度、心情和手头神券挑出最契合的 3 家真店"

    effective_budget = payload.budgetMax
    if effective_budget is None and prefs.get("budgetMax") is not None:
        try:
            bv = float(prefs["budgetMax"])
            if bv > 0:
                effective_budget = bv
        except (TypeError, ValueError):
            effective_budget = None

    quiz_reqs: dict[str, Any] = {
        "cuisines": list(chosen_tpl["cuisines"]),
        "spiceLevel": chosen_tpl["spice"],
    }
    if effective_budget is not None:
        quiz_reqs["budget"] = {"max": float(effective_budget)}
    if isinstance(prefs.get("allergies"), list) and prefs["allergies"]:
        quiz_reqs["allergies"] = list(prefs["allergies"])
    if isinstance(prefs.get("dislikedIngredients"), list) and prefs["dislikedIngredients"]:
        quiz_reqs["dislikedIngredients"] = list(prefs["dislikedIngredients"])

    recs = recommendations(db, quiz_reqs, limit=3, user_id=user.id)
    if len(recs) < 2:
        relaxed_reqs = {k: v for k, v in quiz_reqs.items() if k != "cuisines"}
        fallback_recs = recommendations(db, relaxed_reqs, limit=3, user_id=user.id)
        seen_rids = {str((r.get("restaurant") or {}).get("id") or "") for r in recs}
        for fr in fallback_recs:
            frid = str((fr.get("restaurant") or {}).get("id") or "")
            if frid and frid not in seen_rids:
                recs.append(fr)
                seen_rids.add(frid)
            if len(recs) >= 3:
                break
    if len(recs) < 2:
        open_recs = recommendations(db, {}, limit=3, user_id=user.id)
        seen_rids = {str((r.get("restaurant") or {}).get("id") or "") for r in recs}
        for fr in open_recs:
            frid = str((fr.get("restaurant") or {}).get("id") or "")
            if frid and frid not in seen_rids:
                recs.append(fr)
                seen_rids.add(frid)
            if len(recs) >= 3:
                break

    quiz_profile = {
        "title": chosen_tpl["title"],
        "subtitle": subtitle,
        "badge": chosen_tpl["badge"],
        "summary": chosen_tpl["summary"],
        "hunger": payload.hunger,
        "mood": payload.mood,
        "vibe": payload.vibe,
        "spicePreference": chosen_tpl["spice"],
        "suggestedCuisines": list(chosen_tpl["cuisines"]),
        "budgetMax": effective_budget,
    }

    updated_user_profile: dict[str, Any] | None = None
    if payload.saveToProfile:
        with write_lock:
            db_user = db.get(User, user.id)
            if db_user:
                u_prefs = parse_json(db_user.preferences_json, {})
                u_prefs = dict(u_prefs) if isinstance(u_prefs, dict) else {}
                u_prefs["spicePreference"] = chosen_tpl["spice"]
                u_prefs["spiceLevel"] = chosen_tpl["spice"]
                existing_favs = [
                    str(c).strip()
                    for c in (u_prefs.get("favoriteCuisines") or [])
                    if str(c or "").strip() and str(c).strip() not in _IGNORED_GENERIC_CATEGORIES
                ]
                for c in chosen_tpl["cuisines"]:
                    if c not in existing_favs:
                        existing_favs.insert(0, c)
                u_prefs["favoriteCuisines"] = existing_favs[:10]
                if effective_budget is not None:
                    u_prefs["budgetMax"] = round(float(effective_budget), 2)
                u_prefs["lastQuizProfile"] = quiz_profile
                db_user.preferences_json = json_value(u_prefs)
                db.commit()
                db.refresh(db_user)
                updated_user_profile = profile(db_user)

    return {
        "success": True,
        "data": {
            "profile": quiz_profile,
            "recommendations": recs[:3],
            "savedToProfile": bool(payload.saveToProfile),
            "user": updated_user_profile,
        },
    }


@app.get("/api/user/taste-profile")
def taste_profile(user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    count = db.scalar(select(func.count(MealReflection.id)).where(MealReflection.user_id == user.id)) or 0
    return {"success": True, "data": taste_profile_data(db, user, count)}


@app.get("/api/user/savings-summary")
def user_savings_summary(user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    return {"success": True, "data": savings_summary_data(db, user)}


@app.get("/api/user/taste-passport")
def taste_passport(user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    return {"success": True, "data": taste_passport_data(db, user)}


@app.get("/api/user/weekly-taste-recap")
def weekly_taste_recap(
    week_offset: int = Query(default=0, alias="weekOffset", ge=0, le=12),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    return {"success": True, "data": weekly_taste_recap_data(db, user, week_offset)}


@app.get("/api/saved-meals")
def list_saved_meals(user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    rows = db.scalars(
        select(SavedMeal)
        .where(SavedMeal.user_id == user.id, SavedMeal.deleted_at.is_(None))
        .order_by(SavedMeal.updated_at.desc())
    ).all()
    if not rows:
        return {"success": True, "data": []}

    # 批量预加载关联门店与菜单项，消除 N+1 查询
    rest_ids = list({r.restaurant_id for r in rows if r.restaurant_id})
    all_item_ids: set[str] = set()
    for row in rows:
        for mid in parse_json(row.menu_item_ids_json, []):
            if mid:
                all_item_ids.add(str(mid))

    restaurants_by_id = {
        r.id: r
        for r in (
            db.scalars(select(Restaurant).where(Restaurant.id.in_(rest_ids))).all()
            if rest_ids
            else []
        )
    }
    menu_items_by_id = {
        m.id: m
        for m in (
            db.scalars(select(MenuItem).where(MenuItem.id.in_(list(all_item_ids)))).all()
            if all_item_ids
            else []
        )
    }
    raw_active_by_rest: dict[str, list[MenuItem]] = {}
    if rest_ids:
        for mi in db.scalars(
            select(MenuItem)
            .where(MenuItem.restaurant_id.in_(rest_ids), MenuItem.is_available.is_(True))
            .order_by(MenuItem.sales_count.desc())
        ).all():
            raw_active_by_rest.setdefault(mi.restaurant_id, []).append(mi)
    active_items_cache: dict[str, list[MenuItem]] = {
        rid: _filter_real_menu_items(raw_active_by_rest.get(rid, []))
        for rid in rest_ids
    }

    return {
        "success": True,
        "data": [
            saved_meal_data(
                db,
                row,
                restaurants_by_id=restaurants_by_id,
                menu_items_by_id=menu_items_by_id,
                active_items_cache=active_items_cache,
            )
            for row in rows
        ],
    }


@app.post("/api/saved-meals", status_code=status.HTTP_201_CREATED)
def create_saved_meal(payload: SaveMealRequest, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    with write_lock:
        occasion = payload.occasion if payload.occasion in SAVED_MEAL_OCCASIONS else "anytime"
        restaurant = db.get(Restaurant, payload.restaurantId)
        if not restaurant:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "收藏内容包含无效餐厅或菜品")
        # Ownership guard: disallow saving another user's live_real or order_history restaurant
        if (
            restaurant.source_type in {"live_real", "order_history"}
            and restaurant.owner_user_id != user.id
        ):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该门店")
        unique_item_ids = list(dict.fromkeys(payload.menuItemIds))
        items = db.scalars(select(MenuItem).where(MenuItem.id.in_(unique_item_ids), MenuItem.restaurant_id == payload.restaurantId)).all()
        if len(items) != len(unique_item_ids):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "收藏内容包含无效餐厅或菜品")
        existing = db.scalar(select(SavedMeal).where(SavedMeal.user_id == user.id, SavedMeal.restaurant_id == restaurant.id, SavedMeal.menu_item_ids_json == json_value(unique_item_ids), SavedMeal.deleted_at.is_(None)))
        if existing:
            return {"success": True, "data": saved_meal_data(db, existing)}
        saved = SavedMeal(
            id=new_id(), user_id=user.id, restaurant_id=restaurant.id,
            menu_item_ids_json=json_value(unique_item_ids), title=payload.title.strip() or f"{restaurant.name}心动搭配",
            occasion=occasion, reason_snapshot=payload.reason.strip(), total_price_snapshot=payload.totalPrice,
        )
        db.add(saved); db.commit()
        return {"success": True, "data": saved_meal_data(db, saved)}


@app.patch("/api/saved-meals/{saved_id}")
def update_saved_meal(saved_id: str, payload: UpdateSavedMealRequest, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    with write_lock:
        saved = db.get(SavedMeal, saved_id)
        if not saved or saved.user_id != user.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "没有找到这份收藏")
        if payload.restore:
            active_duplicate = db.scalar(select(SavedMeal).where(
                SavedMeal.id != saved.id,
                SavedMeal.user_id == user.id,
                SavedMeal.restaurant_id == saved.restaurant_id,
                SavedMeal.menu_item_ids_json == saved.menu_item_ids_json,
                SavedMeal.deleted_at.is_(None),
            ))
            if active_duplicate:
                return {"success": True, "data": saved_meal_data(db, active_duplicate)}
            saved.deleted_at = None
        if payload.title is not None:
            saved.title = payload.title.strip() or saved.title
        if payload.occasion is not None:
            if payload.occasion not in SAVED_MEAL_OCCASIONS:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "收藏场景不支持")
            saved.occasion = payload.occasion
        saved.updated_at = utc_now(); db.commit()
        return {"success": True, "data": saved_meal_data(db, saved)}


@app.delete("/api/saved-meals/{saved_id}")
def delete_saved_meal(saved_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    with write_lock:
        saved = db.get(SavedMeal, saved_id)
        if not saved or saved.user_id != user.id or saved.deleted_at is not None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "没有找到这份收藏")
        saved.deleted_at = utc_now(); saved.updated_at = utc_now(); db.commit()
        return {"success": True, "data": {"id": saved.id, "deleted": True}}


@app.post("/api/dining-rooms", status_code=status.HTTP_201_CREATED)
def create_dining_room(payload: CreateDiningRoomRequest, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    recs = recommendations(db, payload.requirements, limit=3, user_id=user.id)
    if len(recs) < 2:
        recs = recommendations(db, {}, limit=3, user_id=user.id)
    if len(recs) < 2:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "当前可选餐厅不足，暂时无法创建选餐房")
    candidates = []
    for rec in recs[:3]:
        pricing_obj = dict(rec.get("pricing") or {})
        combo_summary = (
            rec.get("comboSummary")
            or pricing_obj.get("comboSummary")
            or " + ".join(str(m.get("name") or "") for m in (rec.get("menuItems") or [])[:2] if m.get("name"))
        )
        is_coupon_combo = bool(rec.get("isCouponCombo") or pricing_obj.get("isCouponCombo"))
        candidates.append(
            {
                "restaurant": rec["restaurant"],
                "menuItems": rec["menuItems"],
                "totalPrice": rec["totalPrice"],
                "deliveryFee": rec["deliveryFee"],
                "estimatedDeliveryTime": rec["estimatedDeliveryTime"],
                "reason": rec["reason"],
                "pricing": pricing_obj,
                "provider": rec.get("provider"),
                "dataStatus": rec.get("dataStatus", "demo"),
                "syncedAt": rec.get("syncedAt"),
                "freshness": rec.get("freshness"),
                "comboSummary": combo_summary,
                "isCouponCombo": is_coupon_combo,
            }
        )
    with write_lock:
        room = DiningRoom(
            id=new_id(),
            code=unique_room_code(db),
            host_id=user.id,
            title=payload.title.strip() or "今晚吃什么",
            requirements_json=json_value(payload.requirements),
            candidates_json=json_value(candidates),
            expires_at=utc_now() + timedelta(hours=24),
        )
        db.add(room)
        db.add(DiningRoomMember(id=new_id(), room_id=room.id, user_id=user.id))
        db.commit()
        return {"success": True, "data": dining_room_data(db, room, user)}


@app.post("/api/dining-rooms/join")
def join_dining_room(payload: JoinDiningRoomRequest, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    with write_lock:
        room = db.scalar(select(DiningRoom).where(DiningRoom.code == payload.code.strip().upper()))
        if not room or dining_room_expired(room):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "选餐房不存在或已经过期")
        member = db.scalar(select(DiningRoomMember).where(DiningRoomMember.room_id == room.id, DiningRoomMember.user_id == user.id))
        if not member:
            db.add(DiningRoomMember(id=new_id(), room_id=room.id, user_id=user.id))
            db.commit()
        return {"success": True, "data": dining_room_data(db, room, user)}


@app.get("/api/dining-rooms/{room_id}")
def get_dining_room(room_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    room = db.get(DiningRoom, room_id)
    member = db.scalar(select(DiningRoomMember).where(DiningRoomMember.room_id == room_id, DiningRoomMember.user_id == user.id)) if room else None
    if not room or not member:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "你还没有加入这个选餐房")
    return {"success": True, "data": dining_room_data(db, room, user)}


@app.post("/api/dining-rooms/{room_id}/vote")
def vote_dining_room(room_id: str, payload: DiningRoomVoteRequest, user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    with write_lock:
        room = db.get(DiningRoom, room_id)
        member = db.scalar(select(DiningRoomMember).where(DiningRoomMember.room_id == room_id, DiningRoomMember.user_id == user.id)) if room else None
        candidates = parse_json(room.candidates_json, []) if room else []
        if not room or not member:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "你还没有加入这个选餐房")
        if dining_room_expired(room) or room.status != "open":
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "这个选餐房已经结束")
        if payload.candidateIndex >= len(candidates):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "候选餐厅不存在")
        vote = db.scalar(select(DiningRoomVote).where(DiningRoomVote.room_id == room_id, DiningRoomVote.user_id == user.id))
        if vote:
            vote.candidate_index = payload.candidateIndex
            vote.updated_at = utc_now()
        else:
            db.add(DiningRoomVote(id=new_id(), room_id=room_id, user_id=user.id, candidate_index=payload.candidateIndex))
        db.commit()
        return {"success": True, "data": dining_room_data(db, room, user)}


@app.post("/api/dining-rooms/{room_id}/decide")
def decide_dining_room(
    room_id: str,
    payload: DecideDiningRoomRequest,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    with write_lock:
        room = db.get(DiningRoom, room_id)
        member = db.scalar(
            select(DiningRoomMember).where(DiningRoomMember.room_id == room_id, DiningRoomMember.user_id == user.id)
        ) if room else None
        if not room or not member:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "你还没有加入这个选餐房")
        if dining_room_expired(room):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "这个选餐房已经过期")
        candidates = parse_json(room.candidates_json, [])
        if not candidates:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "当前房间没有候选餐厅")

        if payload.mode == "host" and room.host_id != user.id:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "仅房主可以手动拍板，你可以使用 AI 裁决模式")

        members = db.scalars(select(DiningRoomMember).where(DiningRoomMember.room_id == room.id)).all()
        votes = db.scalars(select(DiningRoomVote).where(DiningRoomVote.room_id == room.id)).all()
        counts = [0 for _ in candidates]
        for v in votes:
            if 0 <= v.candidate_index < len(counts):
                counts[v.candidate_index] += 1

        chosen_idx: int
        decision_note: str
        if payload.mode == "host" and payload.candidateIndex is not None:
            if payload.candidateIndex >= len(candidates):
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "候选餐厅不存在")
            chosen_idx = int(payload.candidateIndex)
            rest_name = str((candidates[chosen_idx].get("restaurant") or {}).get("name") or "该方案")
            decision_note = f"房主已拍板选定「{rest_name}」"
        else:
            # AI / auto tie-breaker: prioritize top-voted candidates, breaking ties by coupon discount, rating & speed
            max_votes = max(counts, default=0)
            top_indices = (
                [i for i, c in enumerate(counts) if c == max_votes]
                if max_votes > 0
                else list(range(len(candidates)))
            )

            def _candidate_ai_score(idx: int) -> tuple[int, float, float, float, float]:
                cand = candidates[idx]
                pricing = cand.get("pricing") or {}
                rest = cand.get("restaurant") or {}
                cpn_disc = float(pricing.get("couponDiscount") or 0.0)
                promo_disc = float(pricing.get("promoDiscount") or 0.0)
                after_price = float(
                    pricing.get("estimatedAfterCoupon")
                    or pricing.get("estimatedPayable")
                    or cand.get("totalPrice")
                    or 999.0
                )
                rating = float(rest.get("rating") or 4.5)
                delivery_time = float(cand.get("estimatedDeliveryTime") or rest.get("avgDeliveryTime") or 30)
                return (
                    counts[idx],
                    round(cpn_disc + promo_disc, 2),
                    rating,
                    -after_price,
                    -delivery_time,
                )

            chosen_idx = max(top_indices, key=_candidate_ai_score)
            chosen_cand = candidates[chosen_idx]
            rest_name = str((chosen_cand.get("restaurant") or {}).get("name") or "这家店")
            cpn_disc = round(float((chosen_cand.get("pricing") or {}).get("couponDiscount") or 0.0), 2)
            tie_desc = "平票" if len(top_indices) > 1 and max_votes > 0 else f"全房 {len(members)} 人"
            if cpn_disc > 0:
                decision_note = f"林小呆 AI 结合{tie_desc}与神券最值拍板：「{rest_name}」（神券立减 ¥{cpn_disc:g}）"
            else:
                decision_note = f"林小呆 AI 结合{tie_desc}口碑与性价比拍板：「{rest_name}」"

        room.status = "decided"
        room.decided_index = chosen_idx
        room.decision_note = decision_note
        db.commit()
        room_payload = dining_room_data(db, room, user)
        chosen_payload = room_payload["candidates"][chosen_idx]
        return {
            "success": True,
            "data": {
                "room": room_payload,
                "chosen": chosen_payload,
                "decidedIndex": chosen_idx,
                "decisionNote": decision_note,
            },
        }


# =============================================================================
# Linxiaodai 2.0: Hybrid AI Config, Smart Coupon Add-ons & Home Food Showcase
# =============================================================================


class AiConfigUpdateRequest(BaseModel):
    enabled: bool = False
    provider: str = Field(default="deepseek", max_length=32)
    baseUrl: str = Field(default="", max_length=300)
    model: str = Field(default="", max_length=120)
    apiKey: str | None = Field(default=None, max_length=300)
    clearApiKey: bool = False


class AiConfigTestRequest(BaseModel):
    provider: str | None = Field(default=None, max_length=32)
    baseUrl: str | None = Field(default=None, max_length=300)
    model: str | None = Field(default=None, max_length=120)
    apiKey: str | None = Field(default=None, max_length=300)


@app.get("/api/ai/config")
def get_ai_config(user: User = Depends(current_user)) -> dict[str, Any]:
    prefs = parse_json(user.preferences_json, {})
    raw_cfg = prefs.get("aiConfig") if isinstance(prefs, dict) else None
    return {"success": True, "data": public_ai_config(raw_cfg)}


@app.put("/api/ai/config")
def update_ai_config(
    payload: AiConfigUpdateRequest,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    with write_lock:
        db_user = db.get(User, user.id)
        if not db_user:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "用户不存在")
        prefs = parse_json(db_user.preferences_json, {})
        if not isinstance(prefs, dict):
            prefs = {}
        prev_cfg = normalize_ai_config(prefs.get("aiConfig"))
        if payload.clearApiKey:
            next_key = ""
        elif payload.apiKey is not None and payload.apiKey.strip():
            next_key = payload.apiKey.strip()
        else:
            next_key = prev_cfg["apiKey"]
        provider_changed = (payload.provider or "").strip().lower() != prev_cfg["provider"]
        raw_base_url = (payload.baseUrl or "").strip()
        raw_model = (payload.model or "").strip()
        next_cfg = normalize_ai_config(
            {
                "enabled": payload.enabled,
                "provider": payload.provider,
                "baseUrl": raw_base_url if raw_base_url else ("" if provider_changed else prev_cfg["baseUrl"]),
                "model": raw_model if raw_model else ("" if provider_changed else prev_cfg["model"]),
                "apiKey": next_key,
            }
        )
        url_ok, url_err = validate_llm_base_url(next_cfg["provider"], next_cfg["baseUrl"])
        if not url_ok:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, url_err)
        prefs["aiConfig"] = next_cfg
        db_user.preferences_json = json_value(prefs)
        db.commit()
        return {"success": True, "data": public_ai_config(next_cfg)}


@app.post("/api/ai/test")
def test_ai_config_endpoint(
    payload: AiConfigTestRequest | None = None,
    user: User = Depends(current_user),
) -> dict[str, Any]:
    prefs = parse_json(user.preferences_json, {})
    saved = normalize_ai_config(prefs.get("aiConfig") if isinstance(prefs, dict) else None)
    probe_cfg = dict(saved)
    if payload:
        provider_changed = bool(payload.provider and payload.provider.strip().lower() != saved["provider"])
        if payload.provider:
            probe_cfg["provider"] = payload.provider
        if payload.baseUrl is not None and payload.baseUrl.strip():
            probe_cfg["baseUrl"] = payload.baseUrl.strip()
        elif provider_changed:
            probe_cfg["baseUrl"] = ""
        if payload.model is not None and payload.model.strip():
            probe_cfg["model"] = payload.model.strip()
        elif provider_changed:
            probe_cfg["model"] = ""
        if payload.apiKey is not None and payload.apiKey.strip():
            probe_cfg["apiKey"] = payload.apiKey.strip()
    norm_probe = normalize_ai_config(probe_cfg)
    url_ok, url_err = validate_llm_base_url(norm_probe["provider"], norm_probe["baseUrl"])
    if not url_ok:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, url_err)
    result = test_ai_connection(norm_probe)
    return {"success": True, "data": result}


@app.get("/api/marketplace/shop/{restaurant_id}/addons")
@app.get("/api/shops/{restaurant_id}/addons")
def get_shop_smart_addons(
    restaurant_id: str,
    gap: float = Query(default=10.0, ge=0.1, le=200.0),
    excludeIds: str = Query(default=""),
    limit: int = Query(default=5, ge=1, le=10),
    currentSubtotal: float | None = Query(default=None, ge=0.0),
    currentBoxFee: float = Query(default=0.0, ge=0.0),
    targetThreshold: float | None = Query(default=None, ge=0.0),
    gapMode: str = Query(default="coupon"),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Return 3-5 same-shop add-on dishes tailored to bridge a coupon / promo / min-order gap."""
    restaurant = db.get(Restaurant, restaurant_id)
    if not restaurant:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该门店")
    if (
        restaurant.source_type == "live_real"
        and restaurant.owner_user_id
        and restaurant.owner_user_id != user.id
        and not _is_restaurant_shared_via_dining_room(db, user.id, restaurant_id)
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该门店")
    if not restaurant.is_open:
        return {
            "success": True,
            "data": {
                "restaurantId": restaurant_id,
                "restaurantName": restaurant.name,
                "gap": round(float(gap), 2),
                "isOpen": False,
                "items": [],
            },
        }

    menu_rows = list(
        db.scalars(
            select(MenuItem)
            .where(
                MenuItem.restaurant_id == restaurant_id,
                MenuItem.is_available.is_(True),
                MenuItem.stock > 0,
            )
            .order_by(MenuItem.sales_count.desc())
        ).all()
    )
    active_rows = _filter_real_menu_items(menu_rows, require_stock=True)
    excluded = {tok.strip() for tok in (excludeIds or "").split(",") if tok.strip()}
    suggestions = _find_smart_addons(
        active_rows,
        gap=gap,
        exclude_ids=excluded,
        limit=limit,
        restaurant=restaurant,
        current_subtotal=currentSubtotal,
        current_box_fee=currentBoxFee,
        target_threshold=targetThreshold,
        gap_mode=gapMode,
    )
    return {
        "success": True,
        "data": {
            "restaurantId": restaurant_id,
            "restaurantName": restaurant.name,
            "gap": round(float(gap), 2),
            "isOpen": True,
            "items": suggestions,
        },
    }


@app.get("/api/home/showcase")
def get_home_food_showcase(
    limit: int = Query(default=6, ge=2, le=10),
    maxPrice: float | None = Query(default=20.0, ge=8.0, le=200.0),
    mode: str = Query(default="value"),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Fast value-first food-magazine showcase for the home launchpad (real stores + coupon-adjusted prices + coupon sprint mode)."""
    now = utc_now()
    moment = get_cn_meal_moment()
    effective_mode = "coupon_sprint" if str(mode or "").strip().lower() == "coupon_sprint" else "value"
    effective_max_price = round(float(maxPrice if maxPrice is not None else 20.0), 2)
    prefs = parse_json(user.preferences_json, {})
    ai_pub = public_ai_config(prefs.get("aiConfig") if isinstance(prefs, dict) else None)
    redline_req = _merge_user_dietary_redlines(db, user.id, {})
    raw_avoid_list = [str(w).strip() for w in (redline_req.get("mustAvoid") or []) if str(w).strip()]
    pref_spice = str(
        (prefs.get("spicePreference") or prefs.get("spiceLevel") or "")
        if isinstance(prefs, dict)
        else ""
    ).strip().lower()
    prefers_no_spice = bool(pref_spice == "none" or "不辣" in raw_avoid_list or "不要辣" in raw_avoid_list or "免辣" in raw_avoid_list)
    avoid_words = [w.lower() for w in raw_avoid_list if w not in {"不辣", "不要辣", "免辣"}]

    bridge = get_meituan_bridge(user.id)
    mt_logged_in = bool(bridge and bridge.is_logged_in())
    raw_coupons = (
        bridge.get_synced_coupons()
        if (mt_logged_in and hasattr(bridge, "get_synced_coupons"))
        else []
    )
    available_coupons = _annotate_coupons_list(raw_coupons, now=now) if mt_logged_in else []
    expiring_soon_cpn = _find_expiring_soon_coupon(available_coupons, now=now) if mt_logged_in else None
    sprint_target_cpn = _pick_sprint_target_coupon(available_coupons, now=now) if mt_logged_in else None
    loc_key = _bridge_location_key(bridge) if mt_logged_in else ""

    live_rests: list[Restaurant] = []
    if mt_logged_in:
        base_live_q = select(Restaurant).where(
            Restaurant.is_open.is_(True),
            Restaurant.source_type == "live_real",
            Restaurant.owner_user_id == user.id,
        )
        if loc_key:
            exact_q = base_live_q.where(
                (Restaurant.location_key == loc_key)
                | (Restaurant.location_key.is_(None))
                | (Restaurant.location_key == "")
            )
            live_rests = list(db.scalars(exact_q.order_by(Restaurant.rating.desc()).limit(100)).all())
        # 若精确 location_key 0 命中，平滑回退到同用户任意营业中的 live_real 真店（与 list_restaurants 的隔夜 SWR 规则统一）
        if not live_rests:
            live_rests = list(db.scalars(base_live_q.order_by(Restaurant.rating.desc()).limit(100)).all())

    use_real = len(live_rests) > 0
    stale_real_cache = bool(use_real and all(_is_expired(r.expires_at, now) for r in live_rests))
    pool = live_rests
    if not pool:
        pool = list(
            db.scalars(
                select(Restaurant)
                .where(
                    Restaurant.is_open.is_(True),
                    Restaurant.source_type != "live_real",
                )
                .order_by(Restaurant.rating.desc())
                .limit(80)
            ).all()
        )

    rest_ids = [r.id for r in pool]
    links_by_rest: dict[str, ProviderRestaurantLink] = {}
    menu_by_rest: dict[str, list[MenuItem]] = {}
    if rest_ids:
        for lk in db.scalars(
            select(ProviderRestaurantLink).where(
                ProviderRestaurantLink.restaurant_id.in_(rest_ids),
                ProviderRestaurantLink.provider_key == "meituan",
            )
        ).all():
            links_by_rest[lk.restaurant_id] = lk

        # 一次批量 IN 查询加载所有候选门店可用且有库存的菜单项，消除 N+1 风暴
        all_menu_rows = db.scalars(
            select(MenuItem)
            .where(
                MenuItem.restaurant_id.in_(rest_ids),
                MenuItem.is_available.is_(True),
                MenuItem.stock > 0,
            )
            .order_by(MenuItem.sales_count.desc())
        ).all()
        for mi in all_menu_rows:
            bucket = menu_by_rest.setdefault(mi.restaurant_id, [])
            if len(bucket) < 48:
                bucket.append(mi)

    buddy_quips_coupon = [
        "刚好把你手头的神券榨干，算完直接真香",
        "叠完神券这价格，自己做饭都没这么省",
        "帮你想好了，这波用券立省一大截",
        "神券暴击区尖子生，闭眼冲不肉疼",
    ]
    buddy_quips_value_low = [
        "十几块吃饱还不用动脑，打工人天菜",
        "实打实管饱不虚标，花小钱吃好饭",
        "附近口碑稳得一批，盲选不踩雷",
        "出餐利索分量实在，省钱也能吃香",
    ]
    buddy_quips_value_std = [
        "实打实管饱不虚标，花小钱吃好饭",
        "附近口碑稳得一批，盲选不踩雷",
        "分量扎实吃得痛快，省钱不将就",
        "出餐利索性价比拉满，闭眼点不出错",
    ]

    def _hits_user_avoid(rest_obj: Restaurant, item_obj: MenuItem) -> bool:
        hay = " ".join([
            rest_obj.name or "",
            item_obj.name or "",
            item_obj.description or "",
            *parse_json(item_obj.ingredients_json, []),
            *parse_json(item_obj.allergens_json, []),
        ]).lower()
        if avoid_words and any(w in hay for w in avoid_words):
            return True
        if prefers_no_spice:
            item_sp = str(getattr(item_obj, "spice_level", "none") or "none").strip().lower()
            if item_sp in {"mild", "medium", "hot"}:
                return True
            item_text = f"{item_obj.name or ''} {item_obj.description or ''}".lower()
            if any(tok in item_text for tok in _SPICY_DISH_GUARD_TOKENS):
                return True
        return False

    is_sprint_active = bool(effective_mode == "coupon_sprint" and use_real and sprint_target_cpn)
    sprint_thr_val = round(float(sprint_target_cpn.get("threshold") or 0.0), 2) if sprint_target_cpn else 0.0
    sprint_amt_val = round(float(sprint_target_cpn.get("amount") or 0.0), 2) if sprint_target_cpn else 0.0

    scored_cards: list[tuple[tuple[Any, ...], str, int, int, dict[str, Any]]] = []
    for idx_r, rest in enumerate(pool):
        menu_rows = menu_by_rest.get(rest.id) or []
        if not menu_rows:
            continue
        rows = _filter_real_menu_items(menu_rows, require_stock=True)
        if not rows:
            continue
        safe_rows = [m for m in rows if not _hits_user_avoid(rest, m)]
        if not safe_rows:
            continue
        lk = links_by_rest.get(rest.id)
        ext_poi_id = str(lk.external_restaurant_id or "").strip() if lk else ""
        rest_payload_chk = restaurant_data(rest)
        if is_sprint_active and sprint_target_cpn:
            if not _coupon_matches_shop(
                sprint_target_cpn,
                supports_shenquan=bool(rest_payload_chk.get("supportsShenquan")),
                external_poi_id=ext_poi_id,
                shop_name=rest.name,
            ):
                continue

        picked = _select_best_value_deal(
            restaurant=rest,
            safe_rows=safe_rows,
            available_coupons=available_coupons if use_real else [],
            external_poi_id=ext_poi_id,
            max_price=None if is_sprint_active else effective_max_price,
            prefer_cheapest=False,
            must_avoid=redline_req.get("mustAvoid"),
            candidate_limit=10,
            sprint_mode=is_sprint_active,
            target_coupon=sprint_target_cpn if is_sprint_active else None,
        )
        if not picked:
            continue
        hero, combo, meal_tier = picked
        cpn_disc = round(float(combo.get("couponDiscount") or 0.0), 2)
        orig_price = round(combo["originalItemPrice"] + combo["boxFee"] + float(rest.delivery_fee or 0.0), 2)
        after_price = round(float(combo["estimatedAfterCoupon"]), 2)
        total_save = round(max(0.0, orig_price - after_price), 2)
        has_img = 1 if _is_valid_http_image(getattr(hero, "image_url", "")) else 0
        meets_min = 1 if combo.get("meetsMinOrder") else 0
        min_gap_val = round(float(combo.get("minOrderGap") or 0.0), 2)
        fee_tag_card = combo.get("feeTag") or {"level": "normal", "label": "费率正常"}
        fee_lvl_card = fee_tag_card.get("level") or "normal"
        is_sprint_hit = bool(combo.get("isCouponSprint"))
        sprint_ov = combo.get("sprintOverspend")
        combo_reason = str(combo.get("comboReason") or "")

        if is_sprint_active:
            # 卡点专场模式：严格过滤必须真正吃满目标神券且满足起送价的方案
            if not (meets_min and cpn_disc >= sprint_amt_val - 0.01):
                continue
            within_budget = 1 if is_sprint_hit else 0
        else:
            within_budget = 1 if after_price <= effective_max_price + 0.01 else 0

        is_meal = 1 if meal_tier >= 2 else 0
        filling_price = 1 if after_price >= 7.0 else 0
        discount_rate = total_save / max(1.0, orig_price)

        if not meets_min:
            badge = f"还差 ¥{min_gap_val:g} 起送"
        elif is_sprint_hit and sprint_target_cpn:
            badge = f"卡点满{sprint_thr_val:g}减{sprint_amt_val:g} · 到手¥{after_price:g}"
        elif cpn_disc >= 10 and after_price <= effective_max_price + 0.01:
            badge = f"神券到手 ¥{after_price:g} · 省¥{total_save:g}"
        elif cpn_disc > 0:
            badge = f"叠券省 ¥{total_save:g}"
        elif total_save >= 3:
            badge = f"满减省 ¥{total_save:g}"
        elif after_price <= 16:
            badge = f"十几块管饱 · ¥{after_price:g}"
        elif hero.sales_count >= 500:
            badge = f"月售 {hero.sales_count}+"
        else:
            badge = f"评分 {rest.rating:.1f}"

        value_quip_pool = (
            buddy_quips_value_low
            if (effective_max_price <= 20.5 and after_price <= 20.5)
            else buddy_quips_value_std
        )
        buddy_line = (
            buddy_quips_coupon[idx_r % len(buddy_quips_coupon)]
            if cpn_disc > 0
            else value_quip_pool[idx_r % len(value_quip_pool)]
        )
        if not meets_min:
            buddy_line = f"单点还差 ¥{min_gap_val:g} 达 ¥{combo['minOrderAmount']:g} 起送，进店可加份小食"
        elif is_sprint_hit and sprint_target_cpn:
            if combo.get("isCouponCombo") and len(combo["selectedItems"]) > 1:
                buddy_line = f"配好「{combo['selectedItems'][1].name}」刚好卡点 ¥{combo['eligibleBase']:g}，吃满 -{sprint_amt_val:g} 到手 ¥{after_price:g}"
            else:
                buddy_line = f"刚好卡在 ¥{combo['eligibleBase']:g} 吃满 -{sprint_amt_val:g} 神券，原价 ¥{orig_price:g} 到手 ¥{after_price:g}"
        elif combo.get("isCouponCombo") and len(combo["selectedItems"]) > 1:
            if combo_reason == "min_order_and_coupon":
                buddy_line = f"配好「{combo['selectedItems'][1].name}」刚好过起送又踩满神券，整套省 ¥{total_save:g}"
            elif combo_reason == "min_order":
                buddy_line = f"配好「{combo['selectedItems'][1].name}」刚好过 ¥{combo['minOrderAmount']:g} 起送，整套到手 ¥{after_price:g}"
            else:
                buddy_line = f"配好「{combo['selectedItems'][1].name}」踩满神券，整套省 ¥{total_save:g}"

        fee_adj = 2.0 if fee_lvl_card == "honest" else (-4.5 if fee_lvl_card == "assassin" else 0.0)
        is_concrete_dish = 0 if _is_synthetic_placeholder_dish(hero) else 1
        value_score = (
            discount_rate * 35.0
            + min(total_save, 18.0) * 1.4
            + (8.0 if 9.0 <= after_price <= effective_max_price else 0.0)
            + float(rest.rating or 0.0) * 2.0
            + fee_adj
            - max(0.0, after_price - effective_max_price) * 3.0
        )

        card = {
            "restaurant": restaurant_data(rest, image_url=hero.image_url),
            "menuItem": menu_data(hero),
            "comboItems": [menu_data(it) for it in combo["selectedItems"]],
            "isCouponCombo": bool(combo.get("isCouponCombo")),
            "comboReason": combo_reason,
            "comboNote": str(combo.get("comboNote") or ""),
            "comboSummary": str(combo.get("comboSummary") or hero.name),
            "originalPrice": orig_price,
            "estimatedAfterCoupon": after_price,
            "couponDiscount": cpn_disc,
            "savings": total_save,
            "dealBadge": badge,
            "buddyLine": buddy_line,
            "isRealShop": use_real,
            "meetsMinOrder": bool(meets_min),
            "minOrderGap": min_gap_val,
            "minOrderAmount": round(float(combo.get("minOrderAmount") or 0.0), 2),
            "boxFee": round(float(combo.get("boxFee") or 0.0), 2),
            "deliveryFee": round(float(combo.get("deliveryFee") or 0.0), 2),
            "extraFeeTotal": round(float(combo.get("extraFeeTotal") or 0.0), 2),
            "extraFeeRatio": round(float(combo.get("extraFeeRatio") or 0.0), 3),
            "feeTag": fee_tag_card,
            "isCouponSprint": is_sprint_hit,
            "sprintOverspend": sprint_ov,
        }
        brand_key = _normalize_restaurant_name(rest.name) or rest.id
        if is_sprint_active:
            golden = 1 if (is_sprint_hit and sprint_ov is not None and float(sprint_ov) <= 3.5) else 0
            sp_pen = float(sprint_ov) if sprint_ov is not None else 99.0
            rank_tuple: tuple[Any, ...] = (
                meets_min,
                1 if is_sprint_hit else 0,
                golden,
                is_concrete_dish,
                is_meal,
                has_img,
                round(-after_price * 2.4 - sp_pen * 1.8 + min(total_save, 22.0) * 0.35 + fee_adj + float(rest.rating or 0.0), 3),
            )
        else:
            rank_tuple = (
                meets_min,
                within_budget,
                is_meal,
                is_concrete_dish,
                has_img,
                filling_price,
                meal_tier,
                round(value_score, 3),
            )
        scored_cards.append((rank_tuple, brand_key, within_budget, meets_min, card))

    scored_cards.sort(key=lambda row: row[0], reverse=True)
    # 按归一化品牌名去重：每连锁品牌最多占 1 张画报卡，同时统计全城达起送且达标真店总数
    cards: list[dict[str, Any]] = []
    seen_brands: set[str] = set()
    within_budget_count = 0
    for _, brand_key, wb_flag, min_ok_flag, card in scored_cards:
        if brand_key in seen_brands:
            continue
        seen_brands.add(brand_key)
        if wb_flag and min_ok_flag:
            within_budget_count += 1
        if len(cards) < limit:
            cards.append(card)

    coupon_banner = None
    if mt_logged_in and available_coupons:
        top_c = max(available_coupons, key=lambda c: float(c.get("amount") or 0.0))
        coupon_banner = {
            "count": _count_available_coupons(available_coupons),
            "maxAmount": round(float(top_c.get("amount") or 0.0), 2),
            "topTitle": str(top_c.get("title") or "美团神券"),
            "priceLimit": str(top_c.get("priceLimit") or ""),
            "expiringSoon": expiring_soon_cpn,
            "sprintTargetCoupon": sprint_target_cpn,
        }

    return {
        "success": True,
        "data": {
            "greeting": moment,
            "mode": effective_mode,
            "sprintCoupon": sprint_target_cpn,
            "couponBanner": coupon_banner,
            "aiEngine": ai_pub["activeEngine"],
            "aiModel": ai_pub["model"] if ai_pub["activeEngine"] == "llm" else "林小呆本地吃货引擎",
            "isRealMode": use_real,
            "staleRealCache": stale_real_cache,
            "appliedMaxPrice": effective_max_price,
            "withinBudgetCount": within_budget_count,
            "cards": cards,
        },
    }


@app.exception_handler(HTTPException)
async def http_exception_handler(_, exc: HTTPException):
    return JSONResponse(
        status_code=exc.status_code,
        content={"success": False, "data": None, "error": str(exc.detail)},
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    logger.exception("Unhandled exception on %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=500,
        content={"success": False, "data": None, "error": _friendly_api_error(exc, "服务处理请求")},
    )
