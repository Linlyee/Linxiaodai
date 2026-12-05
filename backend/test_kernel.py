"""Permanent backend kernel regression tests for Linxiaodai (stdlib unittest + FastAPI TestClient).

Tests critical seams without brittle private-implementation coupling:
1. Location service: WGS-84->GCJ-02, generic GPS label normalization, explicit city extraction
   (preventing '上海南京西路'->南京 / '武汉市朝阳路'->北京 collisions), unresolved address honesty.
2. Auth & Beginner Onboarding: `POST /api/auth/demo` 1-click demo login + seeded demo account.
3. Location API seams: `/api/location/reverse-geocode`, `/api/location/search`,
   `POST /api/meituan/location` (generic GPS expansion, unresolved address rejection, warm cache).
4. Kernel Linkage: `GET /api/restaurants`, `POST /api/blind-box`, `POST /api/chat` strict
   `live_real` isolation when logged in + spice soft-ranking + multi-turn cuisine reset.
5. Cart & Checkout Integrity: `mt_live_item_*` -> `mt_spu_*` transparent remapping when full
   menu loads, demo shop `platformOrderUrl=None`, cross-user ownership guard, out-of-range copy.
6. Bridge Hygiene: `friendly_error` sanitizing Playwright/timeout/jargon strings, UTC+8 timestamps,
   short `mt_spu_*` IDs, live-view `justLoggedIn` single-trigger guard.
"""

from __future__ import annotations

import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

# Isolate test database before importing backend.app
_TMP_DIR = tempfile.TemporaryDirectory(prefix="linxiaodai_kernel_test_")
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_TMP_DIR.name) / 'test_kernel.db'}"

from fastapi.testclient import TestClient  # noqa: E402

import backend.app as app_mod  # noqa: E402
from backend.location_service import (  # noqa: E402
    extract_explicit_city,
    is_generic_gps_label,
    wgs84_to_gcj02,
)
import backend.meituan_bridge as bridge_mod  # noqa: E402
from backend.meituan_bridge import (  # noqa: E402
    MeituanPlaywrightBridge,
    _parse_timestamp_iso,
    compute_best_coupon,
    friendly_error,
    parse_coupon_threshold,
    parse_discount_tiers,
    sanitize_coupon_limits,
)

# Isolate Meituan bridge profile directory so unit tests never touch local real-user cookies
bridge_mod.PROFILE_DIR = Path(_TMP_DIR.name) / "meituan_profiles"
bridge_mod._bridge_registry.clear()


class _FakeBridge:
    """Minimal seam adapter simulating MeituanPlaywrightBridge for deterministic kernel tests."""

    def __init__(self, logged_in: bool = False):
        self._logged_in = logged_in
        self._location = {
            "lat": 39.9087,
            "lng": 116.4586,
            "address": "北京市朝阳区国贸三期",
            "city": "北京市",
            "cityId": 1,
            "source": "default",
            "locationKey": "39.909,116.459",
        }
        self._last_meta = {
            "sessionExpired": False,
            "needsVerification": False,
            "verifyUrl": "",
            "error": "",
            "fromCache": False,
            "locationKey": self._location["locationKey"],
            "hasMore": True,
            "page": 1,
            "totalCaptured": 1,
        }
        self._search_calls = 0
        self._order_sync_calls = 0
        self._coupon_sync_calls = 0
        self._handoff_calls: list[dict] = []
        self._live_notified = False
        self._cached_shops = 0
        self._cached_orders = 0
        self._coupons: list[dict] = []
        self._coupons_synced_at: str | None = "2026-12-04T12:00:00Z" if logged_in else None

    def is_logged_in(self) -> bool:
        return self._logged_in

    def get_location(self) -> dict:
        return dict(self._location)

    def get_status(self) -> dict:
        return {
            "loggedIn": self._logged_in,
            "sessionState": "verified_live" if self._logged_in else "disconnected",
            "sessionExpired": bool(self._last_meta.get("sessionExpired")),
            "lastVerifiedAt": "2026-12-04T12:00:00Z" if self._logged_in else None,
            "location": dict(self._location),
            "locationKey": self._location["locationKey"],
            "cachedShopCount": self._cached_shops,
            "cachedOrderCount": self._cached_orders,
            "cachedCouponCount": len(self._coupons),
            "couponsSyncedAt": self._coupons_synced_at,
            "syncedAddresses": [],
            "presetLocations": [],
            "desktopInteractive": False,
        }

    def sync_cached_counts(self, shop_count=None, order_count=None):
        if shop_count is not None:
            self._cached_shops = int(shop_count)
        if order_count is not None:
            self._cached_orders = int(order_count)

    def get_last_search_meta(self) -> dict:
        return dict(self._last_meta)

    def set_location(self, lat, lng, address="", source="manual", coord_type="gcj02"):
        if lat is None and lng is None and address == "asdfghjkl_unresolved_xyz":
            return {
                "ok": False,
                "resolved": False,
                "resolutionMethod": "unresolved",
                "warning": "未能识别该地址的精确坐标，请加上城市名或从搜索下拉中选择一个地点",
                "error": "未能识别该地址的精确坐标，请加上城市名或从搜索下拉中选择一个地点",
                "location": self.get_location(),
                "status": self.get_status(),
            }
        if lat is not None and lng is not None:
            if is_generic_gps_label(address):
                address = "杭州市拱墅区 · 西湖文化广场"
            self._location = {
                "lat": float(lat),
                "lng": float(lng),
                "address": address,
                "city": "杭州市" if float(lat) < 31 else "北京市",
                "cityId": 50 if float(lat) < 31 else 1,
                "source": source,
                "locationKey": f"{round(float(lat), 3):.3f},{round(float(lng), 3):.3f}",
            }
        else:
            self._location = {
                "lat": 30.2755,
                "lng": 120.1221,
                "address": address,
                "city": "杭州市",
                "cityId": 50,
                "source": source,
                "locationKey": "30.276,120.122",
            }
        return {
            "ok": True,
            "resolved": True,
            "resolutionMethod": "fake",
            "warning": "",
            "location": self.get_location(),
            "status": self.get_status(),
        }

    def search_real_dishes(self, keyword="", limit=20, page=1, force_refresh=False, **kwargs):
        self._search_calls += 1
        self._last_meta["page"] = int(page or 1)
        self._last_meta["hasMore"] = int(page or 1) < 3
        self._last_meta["totalCaptured"] = 1
        return [
            {
                "id": "mt_live_item_hz_001",
                "restaurant_id": "mt_live_hz_shop_001",
                "restaurant_name": "杭州真店·川味小馆",
                "name": "水煮肉片套餐",
                "description": "招牌热卖",
                "category": "川菜",
                "price": 32.0,
                "original_price": 38.0,
                "box_fee": 1.0,
                "delivery_fee": 3.0,
                "min_order_amount": 20.0,
                "rating": 4.8,
                "sales_count": 520,
                "avg_delivery_time": 28,
                "distance_km": 1.2,
                "discount_rule": "满25减3 · 满40减6",
                "discount_tiers": [
                    {"threshold": 25.0, "discount": 3.0},
                    {"threshold": 40.0, "discount": 6.0},
                ],
                "spice_level": "medium",
                "address": "杭州市西湖区文三路 88 号",
                "provider": {
                    "key": "meituan",
                    "name": "美团外卖",
                    "orderUrl": "https://h5.waimai.meituan.com/waimai/mindex/menu?dpShopId=hz001",
                },
                "url_type": "shop_menu",
                "source_type": "live_real",
                "location_key": self._location["locationKey"],
            }
        ]

    def handoff_cart_to_meituan(self, order_url: str, restaurant_name: str, items: list[dict]):
        call = {"orderUrl": order_url, "restaurantName": restaurant_name, "items": list(items)}
        self._handoff_calls.append(call)
        return {
            "opened": False,
            "url": order_url,
            "restaurantName": restaurant_name,
            "loggedIn": self._logged_in,
            "desktopInteractive": False,
            "addedItems": [{"name": it.get("name", ""), "quantity": it.get("quantity", 1)} for it in items],
            "manualItems": [],
            "safetyConfirmed": True,
            "message": "已停留在门店页面，请核对神券后手动支付。",
        }

    def get_live_view_frame(self):
        just = not self._live_notified
        self._live_notified = True
        self._logged_in = True
        return {
            "ok": True,
            "loggedIn": True,
            "justLoggedIn": just,
            "frame": "",
            "url": "https://h5.waimai.meituan.com/waimai/mindex/home",
            "mode": "pc",
            "status": self.get_status(),
        }

    def sync_real_orders(self, max_orders=12):
        self._order_sync_calls += 1
        return {"ok": True, "orders": [], "sessionExpired": False}

    def fetch_shop_menu(self, restaurant_id: str, shop_url: str | None = None, restaurant_name: str = "") -> dict:
        return {
            "items": [],
            "needsVerification": False,
            "verifyUrl": None,
            "sessionExpired": False,
            "error": None,
        }

    def get_synced_coupons(self) -> list[dict]:
        return [dict(c) for c in self._coupons]

    def get_coupons_synced_at(self) -> str | None:
        return self._coupons_synced_at

    def sync_real_coupons(self, force_refresh: bool = False) -> dict:
        self._coupon_sync_calls += 1
        if not self._logged_in:
            return {
                "ok": False,
                "coupons": [],
                "count": 0,
                "maxAmount": 0.0,
                "syncedAt": None,
                "sessionExpired": False,
                "error": "请先连接美团账号后再同步神券红包",
            }
        self._coupons_synced_at = "2026-12-04T12:05:00Z"
        return {
            "ok": True,
            "coupons": [dict(c) for c in self._coupons],
            "count": len(self._coupons),
            "maxAmount": round(max((float(c.get("amount") or 0.0) for c in self._coupons), default=0.0), 2),
            "syncedAt": self._coupons_synced_at,
            "sessionExpired": False,
            "error": None,
        }


class KernelRegressionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app_mod.init_db()
        cls.client = TestClient(app_mod.app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        app_mod.engine.dispose()
        _TMP_DIR.cleanup()

    def test_01_location_primitives_and_anti_collision(self):
        self.assertTrue(is_generic_gps_label("当前 GPS 定位"))
        self.assertTrue(is_generic_gps_label("自动定位"))
        self.assertFalse(is_generic_gps_label("北京市朝阳区国贸三期"))
        self.assertEqual(extract_explicit_city("上海南京西路"), "上海")
        self.assertEqual(extract_explicit_city("武汉市朝阳路"), "武汉")
        self.assertEqual(extract_explicit_city("惠州西湖"), "惠州")
        self.assertEqual(extract_explicit_city("东莞松山湖"), "东莞")
        gcj_lat, gcj_lng = wgs84_to_gcj02(30.2741, 120.1551)
        self.assertNotEqual((gcj_lat, gcj_lng), (30.2741, 120.1551))
        self.assertAlmostEqual(gcj_lat, 30.271, delta=0.01)

    def test_02_friendly_error_and_utc8_timestamps(self):
        msg = friendly_error(RuntimeError("Page.goto: Timeout 25000ms exceeded. Call log: ..."))
        self.assertNotIn("Timeout 25000ms", msg)
        self.assertNotIn("Call log", msg)
        self.assertTrue(len(msg) >= 6)
        jargon_msg = friendly_error("当前后端运行在无桌面/受限后台终端，请使用原装 Edge 免风控")
        self.assertNotIn("无桌面", jargon_msg)
        self.assertNotIn("原装 Edge", jargon_msg)
        # 20:00 China time (UTC+8) converts cleanly to 12:00 UTC
        iso = _parse_timestamp_iso("2026-12-04 20:00:00")
        self.assertIsNotNone(iso)
        self.assertTrue(iso.startswith("2026-12-04T12:00:00"), f"Unexpected ISO: {iso}")

    def test_03_one_click_demo_auth_and_location_endpoints(self):
        resp = self.client.post("/api/auth/demo")
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["success"])
        self.assertEqual(body["data"]["email"], "demo@linxiaodai.com")

        # Unresolved address should NOT silently move to Beijing
        fake_bridge = _FakeBridge(logged_in=False)
        with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
            r_bad = self.client.post(
                "/api/meituan/location",
                json={"address": "asdfghjkl_unresolved_xyz", "source": "manual"},
            )
            self.assertEqual(r_bad.status_code, 200)
            self.assertFalse(r_bad.json()["data"]["resolved"])

            # Generic GPS label gets expanded to real readable address
            r_gps = self.client.post(
                "/api/meituan/location",
                json={"lat": 30.2741, "lng": 120.1551, "address": "当前 GPS 定位", "source": "gps", "coordType": "gcj02"},
            )
            self.assertEqual(r_gps.status_code, 200)
            loc = r_gps.json()["data"]["location"]
            self.assertNotEqual(loc["address"], "当前 GPS 定位")
            self.assertIn("杭州", loc["address"])

    def test_04_real_shop_isolation_blindbox_spice_and_cart_spu_remapping(self):
        self.client.post("/api/auth/demo")
        fake_bridge = _FakeBridge(logged_in=True)
        fake_bridge.set_location(30.2755, 120.1221, "杭州西湖文三路", "manual")

        with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
            # 1. BlindBox cold-starts real nearby shops even with empty message & isolates from demo shops
            r_box = self.client.post("/api/blind-box", json={"budget": {"max": 50}, "spiceLevel": "mild"})
            self.assertEqual(r_box.status_code, 200)
            payload = r_box.json()["data"]
            primary = payload["recommendation"]
            real_rest_id = primary["restaurant"]["id"]
            real_item_id = primary["menuItems"][0]["id"]
            self.assertIn("hz_shop_001", real_rest_id)
            self.assertEqual(primary["restaurant"]["sourceType"], "live_real")

            # 2. GET /api/restaurants strictly returns live_real when logged in and live shops exist
            r_rests = self.client.get("/api/restaurants")
            self.assertEqual(r_rests.status_code, 200)
            rest_ids = [r["id"] for r in r_rests.json()["data"]]
            self.assertEqual(rest_ids, [real_rest_id])

            # 3. Simulate ShopMenuDrawer replacing mt_live_item_* with real mt_spu_* item
            db = app_mod.SessionLocal()
            try:
                old_item = db.get(app_mod.MenuItem, real_item_id)
                self.assertIsNotNone(old_item)
                old_item.is_available = False
                new_spu = app_mod.MenuItem(
                    id="mt_spu_abc1234567_9901",
                    restaurant_id=real_rest_id,
                    name="水煮肉片套餐",
                    description="升级后真实菜单SPU",
                    category="川菜",
                    price=32.0,
                    rating=4.8,
                    sales_count=520,
                    spice_level="medium",
                    is_available=True,
                )
                db.merge(new_spu)
                db.commit()
            finally:
                db.close()

            # 4. Quoting cart with the OLD mt_live_item_* MUST transparently remap instead of failing!
            r_quote = self.client.post(
                "/api/orders/quote",
                json={
                    "items": [
                        {
                            "menuItem": primary["menuItems"][0],
                            "restaurant": primary["restaurant"],
                            "quantity": 1,
                        }
                    ]
                },
            )
            self.assertEqual(r_quote.status_code, 200)
            q_data = r_quote.json()["data"]
            self.assertTrue(q_data["canCheckout"], f"Expected canCheckout=True, got: {q_data}")
            self.assertTrue(bool(q_data["platformOrderUrl"]))

            # 5. Demo shop checkout quote MUST NOT expose fake platformOrderUrl
            r_demo_quote = self.client.post(
                "/api/orders/quote",
                json={
                    "items": [
                        {
                            "menuItem": {"id": "item-1", "name": "demo", "price": 25},
                            "restaurant": {"id": "rest-1", "name": "demo"},
                            "quantity": 1,
                        }
                    ]
                },
            )
            self.assertEqual(r_demo_quote.status_code, 200)
            self.assertIsNone(r_demo_quote.json()["data"]["platformOrderUrl"])

            # 6. Live-view frame polling only triggers post-login sync ONCE (`justLoggedIn=True` once)
            before_calls = fake_bridge._search_calls
            f1 = self.client.get("/api/meituan/live-view/frame")
            f2 = self.client.get("/api/meituan/live-view/frame")
            self.assertTrue(f1.json()["data"]["justLoggedIn"])
            self.assertFalse(f2.json()["data"]["justLoggedIn"])
            self.assertLessEqual(fake_bridge._search_calls - before_calls, 1)

    def test_05_parse_discount_tiers_and_shop_extraction(self):
        tiers = parse_discount_tiers("满25减3 · 满40减6 · 满60减10")
        self.assertEqual(
            tiers,
            [
                {"threshold": 25.0, "discount": 3.0},
                {"threshold": 40.0, "discount": 6.0},
                {"threshold": 60.0, "discount": 10.0},
            ],
        )
        # Unsorted, duplicate, yen-prefixed, and invalid (discount >= threshold) inputs
        messy = parse_discount_tiers("满60减10, 满¥25减¥3, 满25减2, 满20减25, 满40.5减5.5")
        self.assertEqual(
            messy,
            [
                {"threshold": 25.0, "discount": 3.0},
                {"threshold": 40.5, "discount": 5.5},
                {"threshold": 60.0, "discount": 10.0},
            ],
        )
        self.assertEqual(parse_discount_tiers(""), [])

        tags, rule, extracted_tiers = MeituanPlaywrightBridge._extract_shop_tags_and_discount(
            {
                "discounts2": [{"info": "满25减3;满40减6;满60减10"}],
                "brightspot_tags": [{"text": "点评高分"}, {"text": "满25减3"}],
            }
        )
        self.assertEqual(len(extracted_tiers), 3)
        self.assertIn("满25减3", rule)
        self.assertIn("满60减10", rule)
        self.assertIn("点评高分", tags)

    def test_06_full_menu_skus_attrs_box_fee_and_no_80_truncation(self):
        bridge_stub = MeituanPlaywrightBridge.__new__(MeituanPlaywrightBridge)
        spus = [
            {
                "id": "spu_multi_1",
                "name": "招牌酸菜鱼",
                "min_price": 24.0,
                "month_saled": 680,
                "skus": [
                    {
                        "id": "sku_std",
                        "spec": "标准份",
                        "price": 24.0,
                        "origin_price": 28.0,
                        "box_price": 1.0,
                        "box_num": 1,
                        "stock": 15,
                    },
                    {
                        "id": "sku_big",
                        "spec": "大份",
                        "price": 36.0,
                        "box_price": 1.5,
                        "box_num": 2,
                        "stock": -1,
                    },
                ],
                "attrs": [
                    {
                        "name": "辣度",
                        "values": [{"id": "a1", "value": "微辣"}, {"id": "a2", "value": "中辣"}],
                    },
                    {
                        "name": "加料",
                        "values": [{"id": "b1", "value": "加粉丝"}],
                    },
                ],
            },
            {
                "id": "spu_single_1",
                "name": "米饭",
                "min_price": 3.0,
                "skus": [{"id": "sku_rice", "spec": "一碗", "price": 3.0, "box_price": 2.0, "box_num": 1, "stock": 50}],
            },
            {
                "id": "spu_absurd_box",
                "name": "异常餐盒费菜品",
                "min_price": 18.0,
                "skus": [{"id": "sku_absurd", "spec": "标准份", "price": 18.0, "box_price": 999.0, "box_num": 1}],
            },
        ]
        # Add 117 more items => 120 total SPU items (must NOT be truncated at 80!)
        for idx in range(117):
            spus.append(
                {
                    "id": f"spu_extra_{idx}",
                    "name": f"门店热销菜品{idx}",
                    "min_price": 15.0 + (idx % 10),
                    "skus": [{"id": f"sku_e_{idx}", "spec": "标准份", "price": 15.0 + (idx % 10), "box_price": 0.5}],
                }
            )

        payload = {"data": {"food_spu_tags": [{"name": "招牌主菜", "spus": spus}]}}
        parsed = bridge_stub._extract_menu_from_payloads([payload], "mt_live_big_chain")
        self.assertEqual(len(parsed), 120)

        first = parsed[0]
        self.assertEqual(first["name"], "招牌酸菜鱼")
        self.assertEqual(first["box_fee"], 1.0)
        self.assertIsNotNone(first["specs"])
        self.assertEqual(len(first["specs"]["skus"]), 2)
        self.assertEqual(first["specs"]["skus"][0]["originalPrice"], 28.0)
        self.assertEqual(first["specs"]["skus"][1]["price"], 36.0)
        self.assertEqual(first["specs"]["skus"][1]["boxFee"], 3.0)
        self.assertEqual(first["specs"]["skus"][1]["stock"], 99)
        self.assertEqual(len(first["specs"]["attrs"]), 2)
        self.assertEqual(first["specs"]["attrs"][0]["name"], "辣度")
        self.assertEqual([v["value"] for v in first["specs"]["attrs"][0]["values"]], ["微辣", "中辣"])

        second = parsed[1]
        self.assertIsNone(second["specs"])
        self.assertEqual(second["box_fee"], 2.0)

        third = parsed[2]
        self.assertEqual(third["box_fee"], 0.0)

    def test_07_checkout_quote_and_order_box_fee_promo_and_sku_pricing(self):
        auth_resp = self.client.post("/api/auth/demo")
        self.assertEqual(auth_resp.status_code, 200)
        user_id = auth_resp.json()["data"]["id"]

        rest_id = "mt_live_promo_sku_rest"
        item_id = "mt_spu_promo_sku_001"
        specs_payload = {
            "skus": [
                {"id": "sku_std", "spec": "标准份", "price": 24.0, "boxFee": 1.0, "stock": 20},
                {"id": "sku_large", "spec": "大份", "price": 32.0, "boxFee": 2.0, "stock": 10},
            ],
            "attrs": [{"name": "辣度", "values": [{"id": "v1", "value": "微辣"}]}],
        }
        tiers_payload = [
            {"threshold": 25.0, "discount": 3.0},
            {"threshold": 40.0, "discount": 6.0},
        ]

        db = app_mod.SessionLocal()
        try:
            db.merge(
                app_mod.Restaurant(
                    id=rest_id,
                    name="满减测试川菜馆",
                    description="测试餐盒与满减核算",
                    rating=4.9,
                    rating_count=200,
                    categories_json=app_mod.json_value(["川菜"]),
                    address="杭州市西湖区",
                    delivery_fee=3.0,
                    min_order_amount=20.0,
                    avg_delivery_time=25,
                    distance_km=0.8,
                    discount_rule="满25减3 · 满40减6",
                    discounts_json=app_mod.json_value(tiers_payload),
                    is_open=True,
                    source_type="live_real",
                    owner_user_id=user_id,
                    expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
                )
            )
            db.merge(
                app_mod.MenuItem(
                    id=item_id,
                    restaurant_id=rest_id,
                    name="沸腾鱼",
                    description="多规格测试菜品",
                    price=24.0,
                    box_fee=1.0,
                    specs_json=app_mod.json_value(specs_payload),
                    category="川菜",
                    sales_count=300,
                    rating=4.9,
                    stock=50,
                    is_available=True,
                )
            )
            db.commit()
        finally:
            db.close()

        fake_bridge = _FakeBridge(logged_in=True)
        with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
            # 1. Quote with SKU 'sku_large' and tampered client unitPrice=1.0 => authoritative DB SKU price 32.0
            r_quote = self.client.post(
                "/api/orders/quote",
                json={
                    "items": [
                        {
                            "menuItem": {"id": item_id, "name": "沸腾鱼", "price": 24.0},
                            "restaurant": {"id": rest_id, "name": "满减测试川菜馆", "deliveryFee": 3.0},
                            "quantity": 1,
                            "selectedSkuId": "sku_large",
                            "selectedSpec": "大份",
                            "unitPrice": 1.0,
                        }
                    ]
                },
            )
            self.assertEqual(r_quote.status_code, 200)
            q = r_quote.json()["data"]
            self.assertTrue(q["canCheckout"])
            self.assertTrue(q["priceChanged"])
            self.assertEqual(q["currentSubtotal"], 32.0)
            self.assertEqual(q["boxFee"], 2.0)
            self.assertEqual(q["deliveryFee"], 3.0)
            self.assertEqual(q["promoDiscount"], 3.0)
            self.assertEqual(q["appliedPromoLabel"], "已享满25减3")
            self.assertEqual(q["nextPromoHint"], "再凑 ¥8 可享满40减6")
            # 32 + 2 + 3 - 3 = 34.0
            self.assertEqual(q["currentTotal"], 34.0)

            # 2. Higher tier (qty=2 => subtotal=64.0 >= 40 => promoDiscount=6.0, no next hint)
            r_quote2 = self.client.post(
                "/api/orders/quote",
                json={
                    "items": [
                        {
                            "menuItem": {"id": item_id, "name": "沸腾鱼", "price": 24.0},
                            "restaurant": {"id": rest_id, "name": "满减测试川菜馆", "deliveryFee": 3.0},
                            "quantity": 2,
                            "selectedSkuId": "sku_large",
                            "selectedSpec": "大份",
                            "unitPrice": 32.0,
                        }
                    ]
                },
            )
            self.assertEqual(r_quote2.status_code, 200)
            q2 = r_quote2.json()["data"]
            self.assertEqual(q2["currentSubtotal"], 64.0)
            self.assertEqual(q2["boxFee"], 4.0)
            self.assertEqual(q2["promoDiscount"], 6.0)
            self.assertEqual(q2["appliedPromoLabel"], "已享满40减6")
            self.assertEqual(q2["nextPromoHint"], "")
            self.assertEqual(q2["currentTotal"], 65.0)

            # 3. Create order applies identical SKU unit price + box_fee - promo_discount
            r_order = self.client.post(
                "/api/orders",
                json={
                    "items": [
                        {
                            "menuItem": {"id": item_id, "name": "沸腾鱼", "price": 24.0},
                            "restaurant": {"id": rest_id, "name": "满减测试川菜馆", "deliveryFee": 3.0},
                            "quantity": 1,
                            "selectedSkuId": "sku_large",
                            "selectedSpec": "大份",
                            "unitPrice": 32.0,
                        }
                    ],
                    "address": "杭州市西湖区文三路 88 号",
                },
            )
            self.assertEqual(r_order.status_code, 201, r_order.text)
            order_data = r_order.json()["data"]
            self.assertEqual(order_data["subtotal"], 32.0)
            self.assertEqual(order_data["total"], 34.0)
            self.assertIn("大份", order_data["items"][0]["name"])

    def test_08_marketplace_feed_filters_distance_sort_and_cart_handoff(self):
        auth_resp = self.client.post("/api/auth/demo")
        self.assertEqual(auth_resp.status_code, 200)
        user_id = auth_resp.json()["data"]["id"]
        exp = datetime.now(timezone.utc) + timedelta(hours=1)

        shops_spec = [
            # id, name, delivery_fee, avg_time, rating, distance_km, discount_rule, tiers
            ("mt_live_flt_a", "免配神速高分店", 0.0, 22, 4.9, 1.4, "满30减5", [{"threshold": 30.0, "discount": 5.0}]),
            ("mt_live_flt_b", "最近普通无优惠店", 4.0, 42, 4.4, 0.5, "以美团实时结算为准", []),
            ("mt_live_flt_c", "稍远高分有满减店", 2.5, 29, 4.8, 2.3, "满20减2", [{"threshold": 20.0, "discount": 2.0}]),
        ]
        db = app_mod.SessionLocal()
        try:
            # Close other live_real shops for this user so filter assertions stay deterministic
            for existing in db.scalars(
                app_mod.select(app_mod.Restaurant).where(
                    app_mod.Restaurant.source_type == "live_real",
                    app_mod.Restaurant.owner_user_id == user_id,
                )
            ).all():
                existing.is_open = False

            for rid, rname, dfee, atime, rating, dist, drule, dtiers in shops_spec:
                db.merge(
                    app_mod.Restaurant(
                        id=rid,
                        name=rname,
                        description="筛选测试门店",
                        rating=rating,
                        rating_count=120,
                        categories_json=app_mod.json_value(["主食"]),
                        address="测试地址",
                        delivery_fee=dfee,
                        min_order_amount=15.0,
                        avg_delivery_time=atime,
                        distance_km=dist,
                        discount_rule=drule,
                        discounts_json=app_mod.json_value(dtiers),
                        is_open=True,
                        source_type="live_real",
                        owner_user_id=user_id,
                        expires_at=exp,
                    )
                )
                db.merge(
                    app_mod.MenuItem(
                        id=f"mt_spu_{rid}_1",
                        restaurant_id=rid,
                        name=f"{rname}招牌餐",
                        price=25.0,
                        category="主食",
                        sales_count=100,
                        rating=rating,
                        stock=50,
                        is_available=True,
                    )
                )
                existing_link = db.scalar(
                    app_mod.select(app_mod.ProviderRestaurantLink).where(
                        app_mod.ProviderRestaurantLink.provider_key == "meituan",
                        app_mod.ProviderRestaurantLink.restaurant_id == rid,
                    )
                )
                if not existing_link:
                    db.add(
                        app_mod.ProviderRestaurantLink(
                            id=app_mod.new_id(),
                            provider_key="meituan",
                            restaurant_id=rid,
                            external_restaurant_id=rid,
                            order_url=f"https://h5.waimai.meituan.com/waimai/mindex/menu?poi_id_str={rid}",
                            url_type="shop_menu",
                        )
                    )
            # Another user's live_real shop to verify ownership guard on cart-handoff
            db.merge(
                app_mod.Restaurant(
                    id="mt_live_other_user_shop",
                    name="他人私密门店",
                    description="",
                    rating=4.8,
                    categories_json="[]",
                    address="",
                    delivery_fee=0.0,
                    min_order_amount=10.0,
                    avg_delivery_time=20,
                    is_open=True,
                    source_type="live_real",
                    owner_user_id="someone-else-id",
                    expires_at=exp,
                )
            )
            db.commit()
        finally:
            db.close()

        fake_bridge = _FakeBridge(logged_in=True)
        with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
            # Sort by distance ascending: b (0.5km) -> a (1.4km) -> c (2.3km)
            r_dist = self.client.get("/api/marketplace/feed?sort=distance&page=1")
            self.assertEqual(r_dist.status_code, 200)
            body_dist = r_dist.json()["data"]
            self.assertEqual(body_dist["page"], 1)
            self.assertIn("hasMore", body_dist)
            ids_dist = [s["restaurant"]["id"] for s in body_dist["shops"]]
            self.assertEqual(ids_dist, ["mt_live_flt_b", "mt_live_flt_a", "mt_live_flt_c"])
            self.assertEqual(body_dist["shops"][0]["distanceKm"], 0.5)

            # freeDelivery filter => only a
            r_free = self.client.get("/api/marketplace/feed?freeDelivery=true")
            self.assertEqual([s["restaurant"]["id"] for s in r_free.json()["data"]["shops"]], ["mt_live_flt_a"])

            # fastDelivery filter (<= 30 min) => a (22m) and c (29m)
            r_fast = self.client.get("/api/marketplace/feed?fastDelivery=true&sort=distance")
            self.assertEqual(
                [s["restaurant"]["id"] for s in r_fast.json()["data"]["shops"]],
                ["mt_live_flt_a", "mt_live_flt_c"],
            )

            # highRating filter (>= 4.7) => a (4.9) and c (4.8)
            r_rate = self.client.get("/api/marketplace/feed?highRating=true&sort=distance")
            self.assertEqual(
                [s["restaurant"]["id"] for s in r_rate.json()["data"]["shops"]],
                ["mt_live_flt_a", "mt_live_flt_c"],
            )

            # hasDiscount filter => excludes b ("以美团实时结算为准", empty tiers)
            r_disc = self.client.get("/api/marketplace/feed?hasDiscount=true&sort=distance")
            self.assertEqual(
                [s["restaurant"]["id"] for s in r_disc.json()["data"]["shops"]],
                ["mt_live_flt_a", "mt_live_flt_c"],
            )

            # Safe cart-handoff endpoint works and respects ownership
            r_handoff = self.client.post(
                "/api/meituan/cart-handoff",
                json={
                    "restaurantId": "mt_live_flt_a",
                    "items": [{"name": "免配神速高分店招牌餐", "quantity": 1}],
                },
            )
            self.assertEqual(r_handoff.status_code, 200)
            h_data = r_handoff.json()["data"]
            self.assertTrue(h_data["safetyConfirmed"])
            self.assertEqual(len(fake_bridge._handoff_calls), 1)
            self.assertIn("mt_live_flt_a", fake_bridge._handoff_calls[0]["orderUrl"])

            r_forbidden = self.client.post(
                "/api/meituan/cart-handoff",
                json={"restaurantId": "mt_live_other_user_shop", "items": []},
            )
            self.assertEqual(r_forbidden.status_code, 404)

    def test_09_coupon_threshold_redaction_stacking_and_quote(self):
        # 1. Pure threshold parsing
        self.assertEqual(parse_coupon_threshold("无门槛"), 0.0)
        self.assertEqual(parse_coupon_threshold("满35可用"), 35.0)
        self.assertEqual(parse_coupon_threshold("", "在线支付订单满28.5元使用"), 28.5)

        # 2. Privacy phone redaction
        cleaned = sanitize_coupon_limits("仅限在线支付使用；限登录手机号为132****8758使用。  限外卖")
        self.assertNotIn("132****8758", cleaned)
        self.assertNotIn("限登录手机号为", cleaned)
        self.assertIn("仅限在线支付使用", cleaned)

        # 3. Read-only payload extraction filters status == 1, deduplicates, and redacts phones
        raw_coupon_payload = {
            "code": 0,
            "data": {
                "coupon_list": [
                    {
                        "id": "cpn_sq_3",
                        "title": "吃喝玩乐神券",
                        "amount": 3,
                        "price_limit": "无门槛",
                        "use_limits": "适用于神券商家，限登录手机号为132****8758使用。",
                        "valid_time_desc": "有效期至2026-12-31",
                        "status": 1,
                        "is_premium_type": 1,
                        "poi_id": -100,
                    },
                    # Duplicate entry should be deduped
                    {
                        "id": "cpn_sq_3",
                        "title": "吃喝玩乐神券",
                        "amount": 3,
                        "price_limit": "无门槛",
                        "use_limits": "适用于神券商家",
                        "valid_time_desc": "有效期至2026-12-31",
                        "status": 1,
                        "is_premium_type": 1,
                        "poi_id": -100,
                    },
                    {
                        "id": "cpn_return_16",
                        "title": "老朋友回归礼",
                        "amount": 16,
                        "price_limit": "满35可用",
                        "use_limits": "天天神券专属，限登录手机号为132****8758使用。",
                        "valid_time_desc": "有效期至2026-12-20",
                        "status": 1,
                        "is_premium_type": 1,
                        "poi_id": -100,
                    },
                    # Expired/used coupons (status != 1) MUST be ignored
                    {
                        "id": "cpn_expired",
                        "title": "已过期大额券",
                        "amount": 50,
                        "price_limit": "无门槛",
                        "status": 3,
                        "poi_id": -100,
                    },
                ]
            },
        }
        extracted_coupons = MeituanPlaywrightBridge._extract_coupons_from_payloads([raw_coupon_payload])
        self.assertEqual(len(extracted_coupons), 2)
        for c in extracted_coupons:
            self.assertNotIn("132****8758", c["useLimits"])
            self.assertEqual(c["scope"], "shenquan")

        # 4. compute_best_coupon real Meituan stacking scenario
        res_34 = compute_best_coupon(extracted_coupons, eligible_base=34.0, supports_shenquan=True)
        self.assertIsNotNone(res_34["appliedCoupon"])
        self.assertEqual(res_34["appliedCoupon"]["title"], "吃喝玩乐神券")
        self.assertEqual(res_34["couponDiscount"], 3.0)
        self.assertEqual(
            res_34["nextCouponHint"],
            "再凑 ¥1 可用「老朋友回归礼」满35减16（多省 ¥13）",
        )

        res_35 = compute_best_coupon(extracted_coupons, eligible_base=35.0, supports_shenquan=True)
        self.assertIsNotNone(res_35["appliedCoupon"])
        self.assertEqual(res_35["appliedCoupon"]["title"], "老朋友回归礼")
        self.assertEqual(res_35["couponDiscount"], 16.0)
        self.assertIsNone(res_35["nextCouponHint"])

        # Non-Shenquan shop MUST NOT falsely apply shenquan-scoped coupons
        res_non_sq = compute_best_coupon(extracted_coupons, eligible_base=40.0, supports_shenquan=False)
        self.assertIsNone(res_non_sq["appliedCoupon"])
        self.assertEqual(res_non_sq["couponDiscount"], 0.0)
        self.assertIsNone(res_non_sq["nextCouponHint"])
        self.assertEqual(res_non_sq["applicableCount"], 0)

        # Shop-scoped & platform-scoped coupons still work on non-Shenquan shop + "立省" when applied is None
        only_high_platform = [
            {
                "id": "cpn_plat_12",
                "title": "全平台满减红包",
                "amount": 12.0,
                "threshold": 30.0,
                "priceLimit": "满30可用",
                "scope": "platform",
            }
        ]
        res_no_applied = compute_best_coupon(only_high_platform, eligible_base=24.0, supports_shenquan=False)
        self.assertIsNone(res_no_applied["appliedCoupon"])
        self.assertEqual(res_no_applied["couponDiscount"], 0.0)
        self.assertEqual(
            res_no_applied["nextCouponHint"],
            "再凑 ¥6 可用「全平台满减红包」满30减12（立省 ¥12）",
        )

        shop_voucher = [
            {
                "id": "cpn_shop_5",
                "title": "川味小馆代金券",
                "amount": 5.0,
                "threshold": 20.0,
                "priceLimit": "满20可用",
                "scope": "shop",
                "poiId": "poi_sq_9001",
                "shopName": "神券叠加测试",
            }
        ]
        res_shop_match = compute_best_coupon(
            shop_voucher,
            eligible_base=25.0,
            supports_shenquan=False,
            external_poi_id="poi_sq_9001",
            shop_name="神券叠加测试餐厅",
        )
        self.assertEqual(res_shop_match["couponDiscount"], 5.0)
        res_shop_other = compute_best_coupon(
            shop_voucher,
            eligible_base=25.0,
            supports_shenquan=False,
            external_poi_id="poi_other_888",
            shop_name="另一家店",
        )
        self.assertEqual(res_shop_other["couponDiscount"], 0.0)
        self.assertIsNone(res_shop_other["appliedCoupon"])

        # 5. Shop extraction detects supports_shenquan from coupon_tag / discounts2
        bridge_stub = MeituanPlaywrightBridge.__new__(MeituanPlaywrightBridge)
        parsed_shops = bridge_stub._extract_dishes_from_payloads(
            [
                {
                    "data": {
                        "poilist": [
                            {
                                "poi_id_str": "poi_sq_9001",
                                "poi_name": "天天神券川菜馆",
                                "wm_poi_score": 4.9,
                                "min_price_tip": "起送¥20",
                                "shipping_fee_tip": "配送¥3",
                                "delivery_time_tip": "30分钟",
                                "coupon_tag": [{"text": "天天神券"}],
                                "discounts2": [{"info": "满25减3"}],
                            }
                        ]
                    }
                }
            ],
            keyword="川菜",
            budget_max=None,
            limit=5,
        )
        self.assertEqual(len(parsed_shops), 1)
        self.assertTrue(parsed_shops[0]["supports_shenquan"])

        # 6. End-to-end API tests: /api/meituan/coupons, /api/meituan/sync-coupons, /api/marketplace/feed, /api/orders/quote
        auth_resp = self.client.post("/api/auth/demo")
        self.assertEqual(auth_resp.status_code, 200)
        user_id = auth_resp.json()["data"]["id"]
        exp = datetime.now(timezone.utc) + timedelta(hours=1)

        sq_rest_id = "mt_live_sq_quote_shop"
        non_sq_rest_id = "mt_live_nonsq_quote_shop"
        main_item_id = "mt_spu_sq_main_35"
        side_item_id = "mt_spu_sq_side_1"
        non_sq_item_id = "mt_spu_nonsq_main_40"

        db = app_mod.SessionLocal()
        try:
            for existing in db.scalars(
                app_mod.select(app_mod.Restaurant).where(
                    app_mod.Restaurant.source_type == "live_real",
                    app_mod.Restaurant.owner_user_id == user_id,
                )
            ).all():
                existing.is_open = False

            db.merge(
                app_mod.Restaurant(
                    id=sq_rest_id,
                    name="神券叠加测试餐厅",
                    description="支持天天神券",
                    rating=4.9,
                    rating_count=300,
                    categories_json=app_mod.json_value(["川菜"]),
                    address="杭州市西湖区",
                    delivery_fee=3.0,
                    min_order_amount=20.0,
                    avg_delivery_time=28,
                    distance_km=1.1,
                    discount_rule="满25减3",
                    discounts_json=app_mod.json_value([{"threshold": 25.0, "discount": 3.0}]),
                    supports_shenquan=True,
                    is_open=True,
                    source_type="live_real",
                    owner_user_id=user_id,
                    expires_at=exp,
                )
            )
            db.merge(
                app_mod.Restaurant(
                    id=non_sq_rest_id,
                    name="普通无神券小馆",
                    description="不支持神券",
                    rating=4.6,
                    rating_count=80,
                    categories_json=app_mod.json_value(["主食"]),
                    address="杭州市西湖区",
                    delivery_fee=3.0,
                    min_order_amount=15.0,
                    avg_delivery_time=30,
                    distance_km=1.5,
                    discount_rule="",
                    discounts_json="[]",
                    supports_shenquan=False,
                    is_open=True,
                    source_type="live_real",
                    owner_user_id=user_id,
                    expires_at=exp,
                )
            )
            db.merge(
                app_mod.MenuItem(
                    id=main_item_id,
                    restaurant_id=sq_rest_id,
                    name="招牌水煮牛肉",
                    price=35.0,
                    box_fee=2.0,
                    category="川菜",
                    sales_count=500,
                    rating=4.9,
                    stock=50,
                    is_available=True,
                )
            )
            db.merge(
                app_mod.MenuItem(
                    id=side_item_id,
                    restaurant_id=sq_rest_id,
                    name="加一份米饭",
                    price=1.0,
                    box_fee=0.0,
                    category="主食",
                    sales_count=400,
                    rating=4.8,
                    stock=50,
                    is_available=True,
                )
            )
            db.merge(
                app_mod.MenuItem(
                    id=non_sq_item_id,
                    restaurant_id=non_sq_rest_id,
                    name="普通盖饭",
                    price=40.0,
                    box_fee=1.0,
                    category="主食",
                    sales_count=100,
                    rating=4.6,
                    stock=50,
                    is_available=True,
                )
            )
            for rid, ext_id in ((sq_rest_id, "poi_sq_9001"), (non_sq_rest_id, "poi_nonsq_9002")):
                if not db.scalar(
                    app_mod.select(app_mod.ProviderRestaurantLink).where(
                        app_mod.ProviderRestaurantLink.provider_key == "meituan",
                        app_mod.ProviderRestaurantLink.restaurant_id == rid,
                    )
                ):
                    db.add(
                        app_mod.ProviderRestaurantLink(
                            id=app_mod.new_id(),
                            provider_key="meituan",
                            restaurant_id=rid,
                            external_restaurant_id=ext_id,
                            order_url=f"https://h5.waimai.meituan.com/waimai/mindex/menu?poi_id_str={ext_id}",
                            url_type="shop_menu",
                        )
                    )
            db.commit()
        finally:
            db.close()

        fake_bridge = _FakeBridge(logged_in=True)
        fake_bridge._coupons = extracted_coupons

        with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
            # GET /api/meituan/coupons & POST /api/meituan/sync-coupons
            r_cpn = self.client.get("/api/meituan/coupons")
            self.assertEqual(r_cpn.status_code, 200)
            cpn_data = r_cpn.json()["data"]
            self.assertTrue(cpn_data["ok"])
            self.assertEqual(cpn_data["count"], 2)
            self.assertEqual(cpn_data["maxAmount"], 16.0)

            r_sync_cpn = self.client.post("/api/meituan/sync-coupons")
            self.assertEqual(r_sync_cpn.status_code, 200)
            self.assertEqual(r_sync_cpn.json()["data"]["count"], 2)
            self.assertGreaterEqual(fake_bridge._coupon_sync_calls, 1)

            # GET /api/marketplace/feed exposes availableCoupons + per-shop supportsShenquan & bestCoupon
            r_feed = self.client.get("/api/marketplace/feed")
            self.assertEqual(r_feed.status_code, 200)
            feed_data = r_feed.json()["data"]
            self.assertEqual(len(feed_data["availableCoupons"]), 2)
            by_id = {s["restaurant"]["id"]: s for s in feed_data["shops"]}
            self.assertTrue(by_id[sq_rest_id]["supportsShenquan"])
            self.assertIsNotNone(by_id[sq_rest_id]["bestCoupon"])
            self.assertEqual(by_id[sq_rest_id]["bestCoupon"]["title"], "老朋友回归礼")
            self.assertEqual(by_id[sq_rest_id]["bestCoupon"]["amount"], 16.0)
            self.assertFalse(by_id[non_sq_rest_id]["supportsShenquan"])
            self.assertIsNone(by_id[non_sq_rest_id]["bestCoupon"])

            # POST /api/orders/quote at eligible_base = 35 + 2 - 3 = 34.0 (delivery fee 3 excluded!)
            # preCouponTotal = 35 + 2 + 3 - 3 = 37.0 -> applies ¥3 -> estimatedAfterCoupon = 34.0
            r_q34 = self.client.post(
                "/api/orders/quote",
                json={
                    "items": [
                        {
                            "menuItem": {"id": main_item_id, "name": "招牌水煮牛肉", "price": 35.0, "boxFee": 2.0},
                            "restaurant": {"id": sq_rest_id, "name": "神券叠加测试餐厅", "deliveryFee": 3.0},
                            "quantity": 1,
                        }
                    ]
                },
            )
            self.assertEqual(r_q34.status_code, 200)
            q34 = r_q34.json()["data"]
            self.assertEqual(q34["preCouponTotal"], 37.0)
            self.assertEqual(q34["currentTotal"], 37.0)
            self.assertEqual(q34["couponDiscount"], 3.0)
            self.assertEqual(q34["appliedCoupon"]["title"], "吃喝玩乐神券")
            self.assertEqual(
                q34["nextCouponHint"],
                "再凑 ¥1 可用「老朋友回归礼」满35减16（多省 ¥13）",
            )
            self.assertEqual(q34["estimatedAfterCoupon"], 34.0)

            # Adding ¥1 side reaches eligible_base = 36 + 2 - 3 = 35.0 -> unlocks ¥16 coupon!
            # preCouponTotal = 36 + 2 + 3 - 3 = 38.0 -> estimatedAfterCoupon = 22.0
            r_q35 = self.client.post(
                "/api/orders/quote",
                json={
                    "items": [
                        {
                            "menuItem": {"id": main_item_id, "name": "招牌水煮牛肉", "price": 35.0, "boxFee": 2.0},
                            "restaurant": {"id": sq_rest_id, "name": "神券叠加测试餐厅", "deliveryFee": 3.0},
                            "quantity": 1,
                        },
                        {
                            "menuItem": {"id": side_item_id, "name": "加一份米饭", "price": 1.0, "boxFee": 0.0},
                            "restaurant": {"id": sq_rest_id, "name": "神券叠加测试餐厅", "deliveryFee": 3.0},
                            "quantity": 1,
                        },
                    ]
                },
            )
            self.assertEqual(r_q35.status_code, 200)
            q35 = r_q35.json()["data"]
            self.assertEqual(q35["preCouponTotal"], 38.0)
            self.assertEqual(q35["couponDiscount"], 16.0)
            self.assertEqual(q35["appliedCoupon"]["title"], "老朋友回归礼")
            self.assertIsNone(q35["nextCouponHint"])
            self.assertEqual(q35["estimatedAfterCoupon"], 22.0)

            # Opting out via useCoupon=False disables coupon deduction cleanly
            r_no_cpn = self.client.post(
                "/api/orders/quote",
                json={
                    "items": [
                        {
                            "menuItem": {"id": main_item_id, "name": "招牌水煮牛肉", "price": 35.0, "boxFee": 2.0},
                            "restaurant": {"id": sq_rest_id, "name": "神券叠加测试餐厅", "deliveryFee": 3.0},
                            "quantity": 1,
                        }
                    ],
                    "useCoupon": False,
                },
            )
            self.assertEqual(r_no_cpn.status_code, 200)
            q_no = r_no_cpn.json()["data"]
            self.assertEqual(q_no["couponDiscount"], 0.0)
            self.assertIsNone(q_no["appliedCoupon"])
            self.assertEqual(q_no["estimatedAfterCoupon"], q_no["preCouponTotal"])

            # Non-Shenquan shop quote does NOT falsely apply shenquan coupons
            r_q_non_sq = self.client.post(
                "/api/orders/quote",
                json={
                    "items": [
                        {
                            "menuItem": {"id": non_sq_item_id, "name": "普通盖饭", "price": 40.0, "boxFee": 1.0},
                            "restaurant": {"id": non_sq_rest_id, "name": "普通无神券小馆", "deliveryFee": 3.0},
                            "quantity": 1,
                        }
                    ]
                },
            )
            self.assertEqual(r_q_non_sq.status_code, 200)
            q_non_sq = r_q_non_sq.json()["data"]
            self.assertEqual(q_non_sq["preCouponTotal"], 44.0)
            self.assertEqual(q_non_sq["couponDiscount"], 0.0)
            self.assertIsNone(q_non_sq["appliedCoupon"])
            self.assertEqual(q_non_sq["estimatedAfterCoupon"], 44.0)

    def test_10_weekly_recap_non_passport_cuisines_and_numeric_budget_compat(self):
        # 1. Numeric budget in dining-rooms / blind-box must never raise 500 AttributeError
        r_demo = self.client.post("/api/auth/demo")
        self.assertEqual(r_demo.status_code, 200)
        r_dr = self.client.post(
            "/api/dining-rooms",
            json={"title": "数字预算兼容测试", "requirements": {"budget": 40, "spiceLevel": "mild"}},
        )
        self.assertEqual(r_dr.status_code, 201)
        self.assertTrue(r_dr.json()["success"])
        self.assertGreaterEqual(len(r_dr.json()["data"]["candidates"]), 2)

        # 2. Weekly recap counts real non-passport cuisines (e.g. 快餐 / 饮品) so distinctCuisineCount is never 0 when orders exist
        with app_mod.SessionLocal() as db:
            user = db.scalar(app_mod.select(app_mod.User).where(app_mod.User.email == "demo@linxiaodai.com"))
            self.assertIsNotNone(user)
            fast_rest = app_mod.Restaurant(
                id="rest_recap_fast_test",
                name="测试炸鸡快餐店",
                description="测试",
                categories_json=app_mod.json.dumps(["快餐", "饮品"], ensure_ascii=False),
                address="测试商圈88号",
                delivery_fee=2.0,
                min_order_amount=15.0,
                avg_delivery_time=20,
                is_open=True,
                source_type="mock_crawler",
            )
            db.merge(fast_rest)
            order = app_mod.Order(
                id="order_recap_fast_test",
                customer_id=user.id,
                restaurant_id=fast_rest.id,
                status="completed",
                subtotal=22.0,
                delivery_fee=2.0,
                total=24.0,
                address_snapshot="测试地址",
                note="",
                created_at=app_mod.utc_now(),
                updated_at=app_mod.utc_now(),
            )
            db.merge(order)
            db.commit()

        r_recap = self.client.get("/api/user/weekly-taste-recap?weekOffset=0")
        self.assertEqual(r_recap.status_code, 200)
        recap = r_recap.json()["data"]
        self.assertTrue(recap["hasData"])
        self.assertGreaterEqual(recap["orderCount"], 1)
        self.assertGreaterEqual(recap["distinctCuisineCount"], 2)
        self.assertIn(recap["topCuisine"], {"快餐", "饮品"})

    def test_11_linxiaodai_2_0_ai_config_coupon_combo_addons_and_showcase(self):
        # 1. AI config CRUD & secret masking
        r_demo = self.client.post("/api/auth/demo")
        self.assertEqual(r_demo.status_code, 200)

        r_cfg0 = self.client.get("/api/ai/config")
        self.assertEqual(r_cfg0.status_code, 200)
        cfg0 = r_cfg0.json()["data"]
        self.assertEqual(cfg0["activeEngine"], "local_buddy")
        self.assertGreaterEqual(len(cfg0["presets"]), 6)

        r_put = self.client.put(
            "/api/ai/config",
            json={
                "enabled": True,
                "provider": "deepseek",
                "baseUrl": "https://api.deepseek.com/v1",
                "model": "deepseek-chat",
                "apiKey": "sk-test-secret-9876543210",
            },
        )
        self.assertEqual(r_put.status_code, 200)
        cfg1 = r_put.json()["data"]
        self.assertTrue(cfg1["hasApiKey"])
        self.assertEqual(cfg1["activeEngine"], "llm")
        self.assertNotIn("9876543210", cfg1["apiKeyMasked"])
        self.assertIn("••••", cfg1["apiKeyMasked"])

        # Clear key restores local_buddy safely
        r_clr = self.client.put(
            "/api/ai/config",
            json={
                "enabled": False,
                "provider": "deepseek",
                "baseUrl": "https://api.deepseek.com/v1",
                "model": "deepseek-chat",
                "clearApiKey": True,
            },
        )
        self.assertEqual(r_clr.status_code, 200)
        self.assertFalse(r_clr.json()["data"]["hasApiKey"])
        self.assertEqual(r_clr.json()["data"]["activeEngine"], "local_buddy")

        # 2. Automatic coupon-combo pairing + smart add-ons endpoint
        with app_mod.SessionLocal() as db:
            rest = app_mod.Restaurant(
                id="rest_combo_test_20",
                name="神券绝配测试馆",
                description="测试",
                categories_json=app_mod.json.dumps(["快餐"], ensure_ascii=False),
                address="测试路1号",
                delivery_fee=2.0,
                min_order_amount=15.0,
                avg_delivery_time=20,
                is_open=True,
                source_type="mock_crawler",
                supports_shenquan=True,
                discount_rule="",
                discounts_json="[]",
            )
            main_dish = app_mod.MenuItem(
                id="item_combo_main_20",
                restaurant_id=rest.id,
                name="招牌双层鸡腿堡",
                description="主菜",
                price=22.0,
                original_price=28.0,
                box_fee=1.0,
                category="主食",
                spice_level="none",
                ingredients_json="[]",
                allergens_json="[]",
                tags_json='["汉堡"]',
                calories=500,
                sales_count=900,
                rating=4.9,
                stock=99,
                is_available=True,
            )
            side_dish = app_mod.MenuItem(
                id="item_combo_side_20",
                restaurant_id=rest.id,
                name="冰爽柠檬茶",
                description="凑单饮品",
                price=13.0,
                original_price=15.0,
                box_fee=0.0,
                category="饮品",
                spice_level="none",
                ingredients_json="[]",
                allergens_json="[]",
                tags_json='["饮品"]',
                calories=120,
                sales_count=620,
                rating=4.8,
                stock=99,
                is_available=True,
            )
            db.merge(rest)
            db.merge(main_dish)
            db.merge(side_dish)
            db.commit()

            combo = app_mod._evaluate_shop_coupon_combo(
                restaurant=rest,
                primary_item=main_dish,
                sibling_items=[main_dish, side_dish],
                available_coupons=[
                    {
                        "id": "cpn_35_16",
                        "title": "老朋友回归礼",
                        "amount": 16.0,
                        "threshold": 35.0,
                        "priceLimit": "满35可用",
                        "scope": "shenquan",
                    }
                ],
            )
            self.assertTrue(combo["isCouponCombo"])
            self.assertEqual(len(combo["selectedItems"]), 2)
            self.assertEqual(combo["couponDiscount"], 16.0)
            # 22 + 13 + 1(box) + 2(delivery) - 16(coupon) = 22.0!
            self.assertEqual(combo["estimatedAfterCoupon"], 22.0)

        r_addons = self.client.get(
            "/api/marketplace/shop/rest_combo_test_20/addons?gap=12&excludeIds=item_combo_main_20"
        )
        self.assertEqual(r_addons.status_code, 200)
        addon_items = r_addons.json()["data"]["items"]
        self.assertEqual(len(addon_items), 1)
        self.assertTrue(addon_items[0]["meetsGap"])
        self.assertEqual(addon_items[0]["item"]["id"], "item_combo_side_20")

        # 3. Marketplace coupon_value sort + Home showcase + BlindBox fortune rarity
        r_feed = self.client.get("/api/marketplace/feed?sort=coupon_value")
        self.assertEqual(r_feed.status_code, 200)
        self.assertTrue(r_feed.json()["success"])

        r_show = self.client.get("/api/home/showcase")
        self.assertEqual(r_show.status_code, 200)
        show_data = r_show.json()["data"]
        self.assertIn("greeting", show_data)
        self.assertGreaterEqual(len(show_data["cards"]), 2)

        r_bb = self.client.post("/api/blind-box", json={"budget": {"max": 50}})
        self.assertEqual(r_bb.status_code, 200)
        bb_data = r_bb.json()["data"]
        self.assertIn("fortune", bb_data)
        self.assertIn(bb_data["fortune"]["rarity"], {"SSR", "SR", "R"})

        # 4. Cross-user isolation guard: deactivating user B must NOT close user A's expired live_real snapshot
        with app_mod.SessionLocal() as db:
            stale_rest = app_mod.Restaurant(
                id="rest_cross_user_guard_a",
                name="用户A隔夜真店快照",
                description="",
                rating=4.8,
                rating_count=120,
                categories_json='["主食"]',
                address="测试地址",
                delivery_fee=0.0,
                min_order_amount=20.0,
                avg_delivery_time=25,
                opening_hours="09:00-22:00",
                phone="",
                is_open=True,
                source_type="live_real",
                owner_user_id="user_a_iso",
                location_key="30.596,114.206",
                expires_at=datetime.now(timezone.utc) - timedelta(hours=3),
            )
            db.merge(stale_rest)
            db.commit()
            app_mod.deactivate_stale_live_shops(db, user_id="user_b_iso")
            refreshed = db.get(app_mod.Restaurant, "rest_cross_user_guard_a")
            self.assertIsNotNone(refreshed)
            self.assertTrue(refreshed.is_open)

    def test_12_full_kernel_wiring_closure(self):
        # 1. Security P0: profile(user) NEVER leaks plaintext aiConfig.apiKey across /api/auth/me, /api/auth/demo, /api/auth/login
        r_demo = self.client.post("/api/auth/demo")
        self.assertEqual(r_demo.status_code, 200)
        user_id = r_demo.json()["data"]["id"]
        secret_key = "sk-super-secret-leak-check-123456789"
        r_cfg = self.client.put(
            "/api/ai/config",
            json={
                "enabled": True,
                "provider": "deepseek",
                "baseUrl": "https://api.deepseek.com/v1",
                "model": "deepseek-chat",
                "apiKey": secret_key,
            },
        )
        self.assertEqual(r_cfg.status_code, 200)

        for auth_call in (
            lambda: self.client.get("/api/auth/me"),
            lambda: self.client.post("/api/auth/demo"),
        ):
            r_auth = auth_call()
            self.assertEqual(r_auth.status_code, 200)
            self.assertNotIn(secret_key, r_auth.text)
            ai_pub = r_auth.json()["data"]["preferences"]["aiConfig"]
            self.assertNotIn("apiKey", ai_pub)
            self.assertTrue(ai_pub["hasApiKey"])
            self.assertIn("••••", ai_pub["apiKeyMasked"])

        # Turn off external LLM before chat tests so chat deterministically runs local_buddy without external HTTP
        self.client.put(
            "/api/ai/config",
            json={"enabled": False, "provider": "deepseek", "clearApiKey": True},
        )

        # 2. PUT /api/user/profile persists taste preferences & returns sanitized profile
        r_prof = self.client.put(
            "/api/user/profile",
            json={
                "spicePreference": "mild",
                "budgetMax": 42,
                "favoriteCuisines": ["川菜", "日料", "美团历史订单"],
                "allergies": ["花生"],
                "dislikedIngredients": ["香菜"],
            },
        )
        self.assertEqual(r_prof.status_code, 200)
        prof_prefs = r_prof.json()["data"]["preferences"]
        self.assertEqual(prof_prefs["spicePreference"], "mild")
        self.assertEqual(prof_prefs["budgetMax"], 42.0)
        self.assertEqual(prof_prefs["favoriteCuisines"], ["川菜", "日料"])
        self.assertEqual(prof_prefs["allergies"], ["花生"])
        self.assertEqual(prof_prefs["dislikedIngredients"], ["香菜"])
        self.assertNotIn("apiKey", prof_prefs.get("aiConfig", {}))

        # 3. Overnight (expired TTL) live_real shops stay visible when mt_logged_in=True & ghost items (*_-100) are filtered everywhere
        expired_ts = datetime.now(timezone.utc) - timedelta(hours=18)
        with app_mod.SessionLocal() as db:
            for existing in db.scalars(
                app_mod.select(app_mod.Restaurant).where(
                    app_mod.Restaurant.source_type == "live_real",
                    app_mod.Restaurant.owner_user_id == user_id,
                )
            ).all():
                existing.is_open = False

            # Create 3 overnight live_real shops for this user (for blind-box dedup, dining room, quiz, orders, ghost filter)
            overnight_shops = [
                (
                    "mt_live_ov_shop_1",
                    "隔夜神券川菜馆",
                    ["川菜"],
                    "满25减3",
                    [{"threshold": 25.0, "discount": 3.0}],
                    True,
                    "https://img.example.com/shop1.jpg",
                ),
                (
                    "mt_live_ov_shop_2",
                    "隔夜高分面馆",
                    ["面食"],
                    "满30减4",
                    [{"threshold": 30.0, "discount": 4.0}],
                    True,
                    "https://img.example.com/shop2.jpg",
                ),
                (
                    "mt_live_ov_shop_3",
                    "隔夜脆香炸鸡店",
                    ["快餐"],
                    "",
                    [],
                    False,
                    "https://img.example.com/shop3.jpg",
                ),
            ]
            for rid, rname, rcats, drule, dtiers, sq, rimg in overnight_shops:
                db.merge(
                    app_mod.Restaurant(
                        id=rid,
                        name=rname,
                        description="隔夜真实门店快照",
                        rating=4.9,
                        rating_count=260,
                        categories_json=app_mod.json_value(rcats),
                        address="杭州市西湖区测试路",
                        delivery_fee=2.0,
                        min_order_amount=15.0,
                        avg_delivery_time=24,
                        distance_km=1.0,
                        discount_rule=drule,
                        discounts_json=app_mod.json_value(dtiers),
                        supports_shenquan=sq,
                        image_url=rimg,
                        is_open=True,
                        source_type="live_real",
                        owner_user_id=user_id,
                        location_key="30.276,120.122",
                        expires_at=expired_ts,
                    )
                )
                if not db.scalar(
                    app_mod.select(app_mod.ProviderRestaurantLink).where(
                        app_mod.ProviderRestaurantLink.provider_key == "meituan",
                        app_mod.ProviderRestaurantLink.restaurant_id == rid,
                    )
                ):
                    db.add(
                        app_mod.ProviderRestaurantLink(
                            id=app_mod.new_id(),
                            provider_key="meituan",
                            restaurant_id=rid,
                            external_restaurant_id=rid,
                            order_url=f"https://h5.waimai.meituan.com/waimai/mindex/menu?poi_id_str={rid}",
                            url_type="shop_menu",
                        )
                    )

            # Shop 1: real multi-SKU main + side + GHOST ITEM (mt_spu_ov1_-100) + placeholder (mt_live_item_ov1)
            sku_specs = {
                "skus": [
                    {"id": "sku_ov_std", "spec": "标准份", "price": 24.0, "boxFee": 1.0, "stock": 20},
                    {"id": "sku_ov_big", "spec": "大份", "price": 32.0, "boxFee": 2.0, "stock": 12},
                ],
                "attrs": [{"name": "辣度", "values": [{"id": "a1", "value": "微辣"}]}],
            }
            db.merge(
                app_mod.MenuItem(
                    id="mt_spu_ov1_main",
                    restaurant_id="mt_live_ov_shop_1",
                    name="招牌水煮牛肉",
                    description="真实主菜",
                    price=24.0,
                    original_price=30.0,
                    box_fee=1.0,
                    specs_json=app_mod.json_value(sku_specs),
                    category="川菜",
                    spice_level="mild",
                    sales_count=600,
                    rating=4.9,
                    stock=30,
                    is_available=True,
                    image_url="https://img.example.com/beef.jpg",
                )
            )
            db.merge(
                app_mod.MenuItem(
                    id="mt_spu_ov1_side",
                    restaurant_id="mt_live_ov_shop_1",
                    name="冰粉解辣小碗",
                    description="凑单甜品",
                    price=9.0,
                    box_fee=1.0,
                    category="甜品",
                    spice_level="none",
                    sales_count=420,
                    rating=4.8,
                    stock=30,
                    is_available=True,
                    image_url="https://img.example.com/bingfen.jpg",
                )
            )
            db.merge(
                app_mod.MenuItem(
                    id="mt_spu_ov1_-100",
                    restaurant_id="mt_live_ov_shop_1",
                    name="隔夜神券川菜馆",
                    description="幽灵门店条目",
                    price=20.0,
                    category="招牌推荐",
                    sales_count=9999,
                    rating=5.0,
                    stock=99,
                    is_available=True,
                )
            )
            db.merge(
                app_mod.MenuItem(
                    id="mt_live_item_ov1_placeholder",
                    restaurant_id="mt_live_ov_shop_1",
                    name="隔夜神券川菜馆招牌热卖餐",
                    description="旧占位菜",
                    price=24.0,
                    category="川菜",
                    sales_count=100,
                    rating=4.8,
                    stock=10,
                    is_available=True,
                )
            )
            db.merge(
                app_mod.MenuItem(
                    id="mt_spu_ov2_main",
                    restaurant_id="mt_live_ov_shop_2",
                    name="番茄肥牛面",
                    description="热汤面",
                    price=26.0,
                    box_fee=1.0,
                    category="面食",
                    spice_level="none",
                    sales_count=510,
                    rating=4.8,
                    stock=40,
                    is_available=True,
                    image_url="https://img.example.com/noodle.jpg",
                )
            )
            db.merge(
                app_mod.MenuItem(
                    id="mt_spu_ov3_main",
                    restaurant_id="mt_live_ov_shop_3",
                    name="脆皮手枪腿堡",
                    description="快餐",
                    price=22.0,
                    box_fee=1.0,
                    category="快餐",
                    spice_level="none",
                    sales_count=450,
                    rating=4.7,
                    stock=40,
                    is_available=True,
                    image_url="https://img.example.com/burger.jpg",
                )
            )
            db.commit()

        # Verify source-level ghost filtering in MeituanPlaywrightBridge._extract_menu_from_payloads
        bridge_stub = MeituanPlaywrightBridge.__new__(MeituanPlaywrightBridge)
        menu_payload_with_poi = {
            "data": {
                "poi_info": {
                    "id": -100,
                    "name": "幽灵测试烧烤店",
                    "min_price": 20.0,
                    "pic_url": "https://img.example.com/poi.jpg",
                },
                "food_spu_tags": [
                    {
                        "name": "主菜",
                        "spus": [
                            {"id": -100, "name": "负ID幽灵菜", "min_price": 20.0},
                            {"id": 0, "name": "零ID幽灵菜", "min_price": 15.0},
                            {"id": 88801, "name": "幽灵测试烧烤店", "min_price": 20.0},
                            {"id": 88802, "name": "炭烤羊肉串", "min_price": 28.0},
                        ],
                    }
                ],
            }
        }
        extracted_menu = bridge_stub._extract_menu_from_payloads(
            [menu_payload_with_poi], "mt_live_ghost_test", restaurant_name="幽灵测试烧烤店"
        )
        self.assertEqual([m["name"] for m in extracted_menu], ["炭烤羊肉串"])

        # Verify live-view slider deadlock guard: verify mode stays active even when _logged_in=True
        bridge_stub._state_lock = app_mod.RLock()
        bridge_stub._logged_in = True
        bridge_stub._live_view_mode = "verify"
        bridge_stub._needs_verification = True
        bridge_stub._live_view_active = True
        bridge_stub._live_frame_inflight = True
        bridge_stub._live_view_size = (430, 680)
        bridge_stub._last_live_frame = {"active": True, "loggedIn": True, "mode": "verify", "image": "data:image/jpeg;base64,abc"}
        lv_frame = bridge_stub.get_live_view_frame()
        self.assertTrue(lv_frame["active"])
        self.assertEqual(lv_frame["mode"], "verify")

        fake_bridge = _FakeBridge(logged_in=True)
        fake_bridge.set_location(30.2755, 120.1221, "杭州西湖文三路", "manual")
        fake_bridge._coupons_synced_at = app_mod.utc_iso(app_mod.utc_now())
        fake_bridge._coupons = [
            {
                "id": "cpn_ov_30_12",
                "title": "满30减12神券",
                "amount": 12.0,
                "threshold": 30.0,
                "priceLimit": "满30可用",
                "scope": "shenquan",
                "count": 2,
            },
            {
                "id": "cpn_ov_99_30",
                "title": "大额满99减30券",
                "amount": 30.0,
                "threshold": 99.0,
                "priceLimit": "满99可用",
                "scope": "shenquan",
                "count": 1,
            },
        ]

        with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
            # Overnight live_real shops MUST stay visible in /api/restaurants (NOT falling back to demo!)
            r_rests = self.client.get("/api/restaurants")
            self.assertEqual(r_rests.status_code, 200)
            rest_list = r_rests.json()["data"]
            rest_ids = {r["id"] for r in rest_list}
            self.assertEqual(rest_ids, {"mt_live_ov_shop_1", "mt_live_ov_shop_2", "mt_live_ov_shop_3"})
            shop1_obj = next(r for r in rest_list if r["id"] == "mt_live_ov_shop_1")
            self.assertEqual(shop1_obj["imageUrl"], "https://img.example.com/shop1.jpg")

            # platform=all MUST also keep live_real shops instead of dropping to demo/mock!
            r_feed_all = self.client.get("/api/marketplace/feed?platform=all")
            self.assertEqual(r_feed_all.status_code, 200)
            self.assertEqual(r_feed_all.json()["data"]["dataMode"], "live_real")
            feed_item_ids = [
                it["id"]
                for s in r_feed_all.json()["data"]["shops"]
                for it in s["featuredItems"]
            ]
            self.assertFalse(any(mid.endswith("_-100") for mid in feed_item_ids))
            self.assertNotIn("mt_live_item_ov1_placeholder", feed_item_ids)

            # Ghost item (*_-100) and placeholder filtered on /api/menu-items and /api/meituan/shop/{id}/menu
            r_mi = self.client.get("/api/menu-items?restaurantId=mt_live_ov_shop_1")
            self.assertEqual(r_mi.status_code, 200)
            mi_ids = {it["id"] for it in r_mi.json()["data"]}
            self.assertEqual(mi_ids, {"mt_spu_ov1_main", "mt_spu_ov1_side"})

            r_shop_menu = self.client.get("/api/meituan/shop/mt_live_ov_shop_1/menu")
            self.assertEqual(r_shop_menu.status_code, 200)
            sm_ids = {it["id"] for it in r_shop_menu.json()["data"]["items"]}
            self.assertNotIn("mt_spu_ov1_-100", sm_ids)
            self.assertNotIn("mt_live_item_ov1_placeholder", sm_ids)

            # Coupon count unified by total ticket count (2 + 1 = 3)
            r_cpn = self.client.get("/api/meituan/coupons")
            self.assertEqual(r_cpn.status_code, 200)
            self.assertEqual(r_cpn.json()["data"]["count"], 3)

            # 4. _evaluate_shop_coupon_combo traverses ALL coupons (unlocking ¥30->12 even though ¥99->30 exists!)
            with app_mod.SessionLocal() as db:
                r1 = db.get(app_mod.Restaurant, "mt_live_ov_shop_1")
                m_main = db.get(app_mod.MenuItem, "mt_spu_ov1_main")
                m_side = db.get(app_mod.MenuItem, "mt_spu_ov1_side")
                m_ghost = db.get(app_mod.MenuItem, "mt_spu_ov1_-100")
                combo = app_mod._evaluate_shop_coupon_combo(
                    restaurant=r1,
                    primary_item=m_main,
                    sibling_items=[m_main, m_side, m_ghost],
                    available_coupons=fake_bridge._coupons,
                    budget_max=30.0,
                )
                self.assertTrue(combo["isCouponCombo"])
                self.assertEqual(combo["couponDiscount"], 12.0)
                self.assertEqual([it.id for it in combo["selectedItems"]], ["mt_spu_ov1_main", "mt_spu_ov1_side"])
                # 24 + 9 + 2(box) + 2(delivery) - 3(promo) - 12(coupon) = 22.0 <= budget 30.0
                self.assertEqual(combo["estimatedAfterCoupon"], 22.0)

            # 5. POST /api/orders persists full accounting + coupon + SKU fields matching /api/orders/quote
            order_lines_payload = [
                {
                    "menuItem": {"id": "mt_spu_ov1_main", "name": "招牌水煮牛肉", "price": 24.0},
                    "restaurant": {"id": "mt_live_ov_shop_1", "name": "隔夜神券川菜馆", "deliveryFee": 2.0},
                    "quantity": 1,
                    "selectedSkuId": "sku_ov_big",
                    "selectedSpec": "大份",
                    "unitPrice": 32.0,
                    "boxFee": 2.0,
                }
            ]
            # eligible_base = 32 + 2 - 3(满25减3) = 31.0 >= 30 -> unlocks 满30减12!
            # preCouponTotal = 32 + 2 + 2 - 3 = 33.0; afterCoupon = 21.0
            r_quote = self.client.post("/api/orders/quote", json={"items": order_lines_payload, "useCoupon": True})
            self.assertEqual(r_quote.status_code, 200)
            q_data = r_quote.json()["data"]
            self.assertEqual(q_data["boxFee"], 2.0)
            self.assertEqual(q_data["promoDiscount"], 3.0)
            self.assertEqual(q_data["couponDiscount"], 12.0)
            self.assertEqual(q_data["estimatedAfterCoupon"], 21.0)

            r_order = self.client.post(
                "/api/orders",
                json={"items": order_lines_payload, "address": "杭州市西湖区测试路", "useCoupon": True},
            )
            self.assertEqual(r_order.status_code, 201, r_order.text)
            o_data = r_order.json()["data"]
            self.assertEqual(o_data["boxFee"], q_data["boxFee"])
            self.assertEqual(o_data["promoDiscount"], q_data["promoDiscount"])
            self.assertEqual(o_data["couponDiscount"], q_data["couponDiscount"])
            self.assertEqual(o_data["total"], q_data["estimatedAfterCoupon"])
            self.assertIsNotNone(o_data["appliedCoupon"])
            self.assertEqual(o_data["appliedCoupon"]["title"], "满30减12神券")
            self.assertEqual(o_data["items"][0]["selectedSpec"], "大份")
            self.assertEqual(o_data["items"][0]["selectedSkuId"], "sku_ov_big")
            self.assertEqual(o_data["items"][0]["boxFee"], 2.0)

            # Reorder preview restores spec/sku/boxFee + recomputes promo & coupon
            r_reorder = self.client.get(f"/api/orders/{o_data['id']}/reorder-preview")
            self.assertEqual(r_reorder.status_code, 200)
            ro_data = r_reorder.json()["data"]
            self.assertEqual(ro_data["boxFee"], 2.0)
            self.assertEqual(ro_data["promoDiscount"], 3.0)
            self.assertEqual(ro_data["couponDiscount"], 12.0)
            self.assertEqual(ro_data["items"][0]["selectedSpec"], "大份")
            self.assertEqual(ro_data["items"][0]["selectedSkuId"], "sku_ov_big")

            # 6. POST /api/craving-quiz returns real recommendations with coupon pricing & supports saveToProfile
            r_quiz = self.client.post(
                "/api/craving-quiz",
                json={
                    "hunger": "starving",
                    "mood": "stressed",
                    "vibe": "spicy",
                    "budgetMax": 45,
                    "saveToProfile": True,
                },
            )
            self.assertEqual(r_quiz.status_code, 200)
            quiz_data = r_quiz.json()["data"]
            self.assertTrue(quiz_data["savedToProfile"])
            self.assertIn("title", quiz_data["profile"])
            self.assertGreaterEqual(len(quiz_data["recommendations"]), 2)
            self.assertIn("pricing", quiz_data["recommendations"][0])
            self.assertEqual(quiz_data["user"]["preferences"]["budgetMax"], 45.0)

            # 7. POST /api/blind-box consumes BlindBoxFeedback (disliked shops are deprioritized/excluded on next roll)
            r_bb1 = self.client.post("/api/blind-box", json={"budget": {"max": 50}})
            self.assertEqual(r_bb1.status_code, 200)
            bb1 = r_bb1.json()["data"]
            first_bb_rest = bb1["recommendation"]["restaurant"]["id"]
            bb1_conv_id = bb1["conversationId"]

            # Verify Message persisted blindBoxId
            r_conv_bb = self.client.get(f"/api/chat?id={bb1_conv_id}")
            self.assertEqual(r_conv_bb.status_code, 200)
            bb_msgs = r_conv_bb.json()["data"]["messages"]
            self.assertTrue(any(m.get("blindBoxId") == bb1["boxId"] for m in bb_msgs))

            # Mark first shop disliked -> next blind-box roll MUST pick a different shop!
            r_fb = self.client.post(f"/api/blind-box/{bb1['boxId']}/feedback", json={"action": "disliked"})
            self.assertEqual(r_fb.status_code, 200)
            r_bb2 = self.client.post("/api/blind-box", json={"budget": {"max": 50}})
            self.assertEqual(r_bb2.status_code, 200)
            second_bb_rest = r_bb2.json()["data"]["recommendation"]["restaurant"]["id"]
            self.assertNotEqual(second_bb_rest, first_bb_rest)

            # Also verify POST /api/recommendations/feedback endpoint
            r_rec_fb = self.client.post(
                "/api/recommendations/feedback",
                json={"restaurantId": second_bb_rest, "action": "disliked", "reason": "今天不想吃这家"},
            )
            self.assertEqual(r_rec_fb.status_code, 200)
            self.assertTrue(r_rec_fb.json()["data"]["ok"])

            # 8. DELETE /api/chat/{id}/requirements clears persisted requirements + Message persists aiEngine
            r_chat = self.client.post("/api/chat", json={"message": "想吃40元以内微辣川菜"})
            self.assertEqual(r_chat.status_code, 200)
            chat_data = r_chat.json()["data"]
            conv_id = chat_data["conversationId"]
            self.assertEqual(chat_data["message"]["aiEngine"], "local_buddy")
            self.assertTrue(bool(chat_data["extractedRequirements"]))

            r_del_req = self.client.delete(f"/api/chat/{conv_id}/requirements")
            self.assertEqual(r_del_req.status_code, 200)
            self.assertEqual(r_del_req.json()["data"]["requirements"], {})
            r_conv_after = self.client.get(f"/api/chat?id={conv_id}")
            self.assertEqual(r_conv_after.json()["data"]["extractedRequirements"], {})
            self.assertEqual(r_conv_after.json()["data"]["messages"][-1]["aiEngine"], "local_buddy")

            # 9. _persist_synced_meituan_orders infers real food cuisines (never polluting with "美团历史订单")
            with app_mod.SessionLocal() as db:
                app_mod._persist_synced_meituan_orders(
                    db,
                    user_id,
                    [
                        {
                            "externalOrderId": "mt_ext_cat_infer_001",
                            "restaurantName": "塔斯汀中国汉堡（西湖店）",
                            "status": "completed",
                            "statusText": "已完成",
                            "totalAmount": 26.5,
                            "createdAt": app_mod.utc_iso(app_mod.utc_now()),
                            "items": [{"name": "藤椒鸡腿汉堡套餐", "price": 26.5, "quantity": 1}],
                        },
                        {
                            "externalOrderId": "mt_ext_cat_infer_002",
                            "restaurantName": "霸王茶姬（文三路店）",
                            "status": "completed",
                            "statusText": "已完成",
                            "totalAmount": 18.0,
                            "createdAt": app_mod.utc_iso(app_mod.utc_now()),
                            "items": [{"name": "伯牙绝弦大杯", "price": 18.0, "quantity": 1}],
                        },
                    ],
                )
                db.commit()
                synced_rests = db.scalars(
                    app_mod.select(app_mod.Restaurant).where(
                        app_mod.Restaurant.source_type == "order_history",
                        app_mod.Restaurant.owner_user_id == user_id,
                    )
                ).all()
                self.assertGreaterEqual(len(synced_rests), 2)
                for sr in synced_rests:
                    cats = app_mod.parse_json(sr.categories_json, [])
                    self.assertNotIn("美团历史订单", cats)
                    self.assertNotIn("美团同步", cats)

            r_pass = self.client.get("/api/user/taste-passport")
            self.assertEqual(r_pass.status_code, 200)
            stamps_by_cuisine = {s["cuisine"]: s for s in r_pass.json()["data"]["stamps"]}
            self.assertTrue(stamps_by_cuisine["快餐"]["unlocked"])
            self.assertTrue(stamps_by_cuisine["饮品"]["unlocked"])

            r_recap = self.client.get("/api/user/weekly-taste-recap?weekOffset=0")
            self.assertEqual(r_recap.status_code, 200)
            self.assertNotEqual(r_recap.json()["data"]["topCuisine"], "美团历史订单")

            # 10. Dining rooms preserve full pricing/provider/dataStatus & POST /decide breaks ties cleanly
            r_room = self.client.post(
                "/api/dining-rooms",
                json={"title": "平票拍板测试房", "requirements": {"budget": {"max": 50}}},
            )
            self.assertEqual(r_room.status_code, 201)
            room_data = r_room.json()["data"]
            room_id = room_data["id"]
            room_code = room_data["code"]
            self.assertGreaterEqual(len(room_data["candidates"]), 2)
            cand0 = room_data["candidates"][0]
            self.assertIn("pricing", cand0)
            self.assertIn("provider", cand0)
            self.assertIn("dataStatus", cand0)
            self.assertIn("supportsShenquan", cand0["restaurant"])

            # Host votes candidate 0
            self.client.post(f"/api/dining-rooms/{room_id}/vote", json={"candidateIndex": 0})
            # Second user registers, joins room, votes candidate 1 -> 1:1 tie!
            client2 = TestClient(app_mod.app)
            try:
                r_reg2 = client2.post(
                    "/api/auth/register",
                    json={"name": "饭搭子小王", "email": "buddy2@linxiaodai.com", "password": "password123"},
                )
                self.assertEqual(r_reg2.status_code, 201)
                r_join = client2.post("/api/dining-rooms/join", json={"code": room_code})
                self.assertEqual(r_join.status_code, 200)
                r_vote2 = client2.post(f"/api/dining-rooms/{room_id}/vote", json={"candidateIndex": 1})
                self.assertEqual(r_vote2.status_code, 200)
                self.assertIsNone(r_vote2.json()["data"]["consensusIndex"])

                # Cross-member read-only access allowed for room's live_real shop menu
                shared_rid = cand0["restaurant"]["id"]
                r_shared_menu = client2.get(f"/api/meituan/shop/{shared_rid}/menu")
                self.assertEqual(r_shared_menu.status_code, 200)

                # Ownership guard: client2 MUST NOT be able to save host's live_real shop
                r_save_forbidden = client2.post(
                    "/api/saved-meals",
                    json={"restaurantId": "mt_live_ov_shop_1", "menuItemIds": ["mt_spu_ov1_main"]},
                )
                self.assertEqual(r_save_forbidden.status_code, 404)
            finally:
                client2.close()

            # SavedMeal transparent remapping when mt_live_item_* is archived in favor of mt_spu_*
            with app_mod.SessionLocal() as db:
                old_ph = db.get(app_mod.MenuItem, "mt_live_item_ov1_placeholder")
                if old_ph:
                    old_ph.is_available = False
                    db.commit()
            r_save_ok = self.client.post(
                "/api/saved-meals",
                json={
                    "restaurantId": "mt_live_ov_shop_1",
                    "menuItemIds": ["mt_live_item_ov1_placeholder"],
                    "title": "常吃川菜收藏",
                    "totalPrice": 24.0,
                },
            )
            self.assertEqual(r_save_ok.status_code, 201)
            saved_payload = r_save_ok.json()["data"]
            self.assertTrue(saved_payload["isAvailable"])
            self.assertNotIn("mt_live_item_ov1_placeholder", saved_payload["menuItemIds"])

            # Resolve tie via POST /api/dining-rooms/{id}/decide (mode=ai)
            r_decide = self.client.post(f"/api/dining-rooms/{room_id}/decide", json={"mode": "ai"})
            self.assertEqual(r_decide.status_code, 200)
            dec_data = r_decide.json()["data"]
            self.assertEqual(dec_data["room"]["status"], "decided")
            self.assertIsNotNone(dec_data["chosen"])
            self.assertIsNotNone(dec_data["room"]["consensusIndex"])

        # 11. AI engine strips <think>...</think> tags cleanly
        from backend.ai_engine import _extract_json_block

        parsed_think = _extract_json_block(
            '<think>内部思考推理...</think>```json\n{"reply": "就吃这家川菜！", "cardNotes": ["省12块真香"]}\n```'
        )
        self.assertIsNotNone(parsed_think)
        self.assertEqual(parsed_think["reply"], "就吃这家川菜！")
        self.assertEqual(parsed_think["cardNotes"], ["省12块真香"])

    def _register_isolated_client(self, email: str, name: str = "测试用户") -> tuple[TestClient, str]:
        c = TestClient(app_mod.app)
        r = c.post("/api/auth/register", json={"name": name, "email": email, "password": "password123"})
        self.assertEqual(r.status_code, 201, r.text)
        return c, r.json()["data"]["id"]

    def test_13_providers_source_truth_and_showcase_brand_dedup(self):
        client_u, uid = self._register_isolated_client("prov_showcase_13@linxiaodai.com", "画报源测试")
        try:
            fake_bridge = _FakeBridge(logged_in=True)
            fake_bridge.set_location(30.2755, 120.1221, "杭州西湖文三路", "manual")

            with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
                # 1. Logged in with ZERO live_real shops -> meituan MUST honestly report syncing + 0, NOT mock_crawler count, and keep demo fallback
                r_prov0 = client_u.get("/api/providers")
                self.assertEqual(r_prov0.status_code, 200)
                provs0 = r_prov0.json()["data"]
                mt0 = next(p for p in provs0 if p["key"] == "meituan")
                self.assertEqual(mt0["status"], "syncing")
                self.assertEqual(mt0["restaurantCount"], 0)
                self.assertTrue(any(p["key"] == "demo" for p in provs0))

                # 2. Seed 4 stale live_real shops (3 same chain brand "窑鸡王" + 1 "霸王茶姬") at old location_key
                expired_ts = datetime.now(timezone.utc) - timedelta(hours=16)
                with app_mod.SessionLocal() as db:
                    shops_spec = [
                        ("mt_live_t13_yjw1", "窑鸡王（西湖店）", 4.9, "香烤童子鸡", 48.0),
                        ("mt_live_t13_yjw2", "窑鸡王（拱墅店）", 4.8, "招牌秘制窑鸡", 46.0),
                        ("mt_live_t13_yjw3", "窑鸡王（滨江店）", 4.7, "半只窑鸡套餐", 35.0),
                        ("mt_live_t13_bwcj", "霸王茶姬（文三路店）", 4.9, "伯牙绝弦大杯", 20.0),
                    ]
                    for rid, rname, rating, dish_name, price in shops_spec:
                        db.merge(
                            app_mod.Restaurant(
                                id=rid,
                                name=rname,
                                description="真实门店",
                                rating=rating,
                                rating_count=500,
                                categories_json='["快餐"]',
                                address="杭州市西湖区",
                                delivery_fee=2.0,
                                min_order_amount=15.0,
                                avg_delivery_time=25,
                                opening_hours="09:00-23:00",
                                phone="",
                                is_open=True,
                                source_type="live_real",
                                owner_user_id=uid,
                                location_key="30.276,120.122",
                                expires_at=expired_ts,
                            )
                        )
                        db.merge(
                            app_mod.ProviderRestaurantLink(
                                id=f"lnk_{rid}",
                                provider_key="meituan",
                                restaurant_id=rid,
                                external_restaurant_id=f"ext_{rid}",
                                order_url=f"https://h5.waimai.meituan.com/waimai/mindex/menu?dpShopId={rid}",
                                url_type="shop_menu",
                            )
                        )
                        db.merge(
                            app_mod.MenuItem(
                                id=f"spu_{rid}_main",
                                restaurant_id=rid,
                                name=dish_name,
                                description="热卖主菜",
                                price=price,
                                original_price=price + 4,
                                box_fee=1.0,
                                category="快餐",
                                spice_level="none",
                                ingredients_json="[]",
                                allergens_json="[]",
                                tags_json="[]",
                                calories=400,
                                sales_count=800,
                                rating=rating,
                                stock=50,
                                is_available=True,
                                image_url="https://img.example.com/hero.jpg",
                            )
                        )
                    # Add collector-welfare noise item with huge sales to ensure it NEVER becomes showcase hero
                    db.merge(
                        app_mod.MenuItem(
                            id="spu_t13_yjw1_welfare",
                            restaurant_id="mt_live_t13_yjw1",
                            name="【收藏福利】脆皮烤肠",
                            description="单点不送",
                            price=0.1,
                            category="福利",
                            spice_level="none",
                            ingredients_json="[]",
                            allergens_json="[]",
                            tags_json="[]",
                            calories=50,
                            sales_count=99999,
                            rating=5.0,
                            stock=99,
                            is_available=True,
                            image_url="https://img.example.com/welfare.jpg",
                        )
                    )
                    db.commit()

                # /api/providers: meituan MUST be first, authorized, count strictly 4, and demo MUST be hidden
                r_prov1 = client_u.get("/api/providers")
                self.assertEqual(r_prov1.status_code, 200)
                provs1 = r_prov1.json()["data"]
                self.assertEqual(provs1[0]["key"], "meituan")
                self.assertEqual(provs1[0]["status"], "authorized")
                self.assertEqual(provs1[0]["restaurantCount"], 4)
                self.assertFalse(any(p["key"] == "demo" for p in provs1))

                # Drift GPS location slightly so exact location_key has 0 hits -> showcase smoothly falls back to user's open live_real shops
                fake_bridge.set_location(30.2899, 120.1499, "杭州轻微漂移点", "gps")
                r_show = client_u.get("/api/home/showcase?limit=6")
                self.assertEqual(r_show.status_code, 200)
                show_data = r_show.json()["data"]
                self.assertTrue(show_data["isRealMode"])
                self.assertTrue(show_data["staleRealCache"])
                cards = show_data["cards"]
                self.assertEqual(len(cards), 2)
                norm_brands = [app_mod._normalize_restaurant_name(c["restaurant"]["name"]) for c in cards]
                self.assertEqual(len(norm_brands), len(set(norm_brands)))
                self.assertEqual(norm_brands.count("窑鸡王"), 1)
                self.assertTrue(all("收藏福利" not in c["menuItem"]["name"] for c in cards))
        finally:
            client_u.close()

    def test_14_dietary_redline_allergen_and_disliked_hard_filter(self):
        client_u, uid = self._register_isolated_client("dietary_14@linxiaodai.com", "过敏原红线测试")
        try:
            r_prof = client_u.put(
                "/api/user/profile",
                json={"allergies": ["花生", "Peanut"], "dislikedIngredients": ["香菜"]},
            )
            self.assertEqual(r_prof.status_code, 200)

            fake_bridge = _FakeBridge(logged_in=True)
            fake_bridge.set_location(30.2755, 120.1221, "杭州西湖文三路", "manual")
            fake_bridge._coupons = [
                {"id": "cpn_t14", "title": "满30减10", "amount": 10.0, "threshold": 30.0, "priceLimit": "满30可用", "scope": "shenquan"}
            ]

            with app_mod.SessionLocal() as db:
                rests = [
                    ("mt_live_t14_peanut", "川香小馆", "宫保鸡丁（脆花生米）", "经典川味", 28.0),
                    ("mt_live_t14_cilantro", "地道兰州牛肉面", "招牌牛肉面", "汤鲜味美，撒满新鲜香菜提味", 25.0),
                    ("mt_live_t14_en_peanut", "泰式风味屋", "Spicy PEANUT Pad Thai", "招牌泰面", 32.0),
                    ("mt_live_t14_shop_name", "老张香菜水饺馆", "猪肉大葱饺子", "手工水饺", 26.0),
                    ("mt_live_t14_safe1", "安心轻食工坊", "照烧鸡胸肉能量碗", "高蛋白低脂无坚果", 24.0),
                    ("mt_live_t14_safe2", "元气日式食堂", "日式肥牛盖饭", "温泉蛋配嫩肥牛", 27.0),
                ]
                for rid, rname, iname, idesc, price in rests:
                    db.merge(
                        app_mod.Restaurant(
                            id=rid,
                            name=rname,
                            description="真店",
                            rating=4.9,
                            rating_count=400,
                            categories_json='["主食"]',
                            address="杭州市",
                            delivery_fee=2.0,
                            min_order_amount=15.0,
                            avg_delivery_time=22,
                            opening_hours="09:00-23:00",
                            phone="",
                            is_open=True,
                            source_type="live_real",
                            owner_user_id=uid,
                            location_key="30.276,120.122",
                            supports_shenquan=True,
                            expires_at=datetime.now(timezone.utc) + timedelta(hours=6),
                        )
                    )
                    db.merge(
                        app_mod.MenuItem(
                            id=f"spu_{rid}_main",
                            restaurant_id=rid,
                            name=iname,
                            description=idesc,
                            price=price,
                            box_fee=1.0,
                            category="主食",
                            spice_level="none",
                            ingredients_json="[]",
                            allergens_json="[]",
                            tags_json="[]",
                            calories=450,
                            sales_count=500,
                            rating=4.9,
                            stock=30,
                            is_available=True,
                        )
                    )
                # Add a peanut side dish inside the safe restaurant to ensure combo pairing NEVER attaches allergen sides!
                db.merge(
                    app_mod.MenuItem(
                        id="spu_t14_safe1_peanut_side",
                        restaurant_id="mt_live_t14_safe1",
                        name="五香卤花生米",
                        description="下酒小菜",
                        price=8.0,
                        box_fee=0.0,
                        category="小菜",
                        spice_level="none",
                        ingredients_json="[]",
                        allergens_json="[]",
                        tags_json="[]",
                        calories=200,
                        sales_count=900,
                        rating=4.9,
                        stock=30,
                        is_available=True,
                    )
                )
                db.commit()

            with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
                caller_req = {"budget": {"max": 50}}
                with app_mod.SessionLocal() as db:
                    recs = app_mod.recommendations(db, caller_req, limit=6, user_id=uid)
                # Must NOT mutate caller's input dictionary
                self.assertEqual(caller_req, {"budget": {"max": 50}})
                rec_rids = {r["restaurant"]["id"] for r in recs}
                self.assertEqual(rec_rids, {"mt_live_t14_safe1", "mt_live_t14_safe2"})
                for rec in recs:
                    for mi in rec["menuItems"]:
                        self.assertNotIn("花生", mi["name"])
                        self.assertNotIn("香菜", mi["name"])

                # BlindBox & DiningRoom also strictly respect dietary redlines
                r_bb = client_u.post("/api/blind-box", json={"budget": {"max": 50}})
                self.assertEqual(r_bb.status_code, 200)
                self.assertIn(r_bb.json()["data"]["recommendation"]["restaurant"]["id"], {"mt_live_t14_safe1", "mt_live_t14_safe2"})

                r_room = client_u.post("/api/dining-rooms", json={"title": "无过敏测试房", "requirements": {}})
                self.assertEqual(r_room.status_code, 201)
                room_rids = {c["restaurant"]["id"] for c in r_room.json()["data"]["candidates"]}
                self.assertEqual(room_rids, {"mt_live_t14_safe1", "mt_live_t14_safe2"})
        finally:
            client_u.close()

    def test_15_ai_engine_no_double_savings_contextual_opener_and_timeout(self):
        from backend.ai_engine import _LLM_HTTP_TIMEOUT, build_local_buddy_chat_reply

        # 1. Timeout fine-grained configuration check
        self.assertEqual(_LLM_HTTP_TIMEOUT.connect, 4.0)
        self.assertEqual(_LLM_HTTP_TIMEOUT.read, 12.0)
        self.assertEqual(_LLM_HTTP_TIMEOUT.write, 5.0)
        self.assertEqual(_LLM_HTTP_TIMEOUT.pool, 4.0)

        # 2. Savings MUST NOT be double-counted when pricing["savings"] already includes promoDiscount + couponDiscount
        rec_promo_only = {
            "restaurant": {"name": "实惠烧腊铺"},
            "menuItems": [{"name": "叉烧双拼饭"}],
            "totalPrice": 28.0,
            "estimatedDeliveryTime": 24,
            "pricing": {
                "couponDiscount": 0.0,
                "promoDiscount": 6.0,
                "savings": 6.0,
                "estimatedAfterCoupon": 24.0,
                "estimatedPayable": 24.0,
                "isCouponCombo": False,
            },
        }
        reply_no_double = build_local_buddy_chat_reply(
            user_message="想省钱便宜点吃顿午饭",
            requirements={},
            recommendations=[rec_promo_only],
        )
        self.assertIn("省了 ¥6", reply_no_double)
        self.assertNotIn("省了 ¥12", reply_no_double)

        # 3. Distinct contextual openers for user intents
        r_cheap = build_local_buddy_chat_reply(user_message="今天想省钱凑满减", requirements={}, recommendations=[rec_promo_only])
        r_light = build_local_buddy_chat_reply(user_message="减脂期想吃清淡轻食", requirements={}, recommendations=[rec_promo_only])
        r_fast = build_local_buddy_chat_reply(user_message="加班赶时间快一点送到", requirements={}, recommendations=[rec_promo_only])
        r_night = build_local_buddy_chat_reply(user_message="半夜想吃顿夜宵烧烤", requirements={}, recommendations=[rec_promo_only])
        r_swap = build_local_buddy_chat_reply(user_message="吃腻了换一家换口味", requirements={}, recommendations=[rec_promo_only])
        r_spicy = build_local_buddy_chat_reply(user_message="今天好想吃辣的重口下饭菜", requirements={}, recommendations=[rec_promo_only])

        openers = {r_cheap[:18], r_light[:18], r_fast[:18], r_night[:18], r_swap[:18], r_spicy[:18]}
        self.assertEqual(len(openers), 6, f"Expected 6 distinct intent openers, got: {openers}")

    def test_16_security_ssrf_ownership_and_callback_url_validation(self):
        from backend.ai_engine import validate_llm_base_url

        # 1. SSRF validation rules
        blocked_cases = [
            ("deepseek", "http://api.deepseek.com/v1"),
            ("deepseek", "https://127.0.0.1/v1"),
            ("deepseek", "https://127.0.0.1:8080/v1"),
            ("deepseek", "https://localhost/v1"),
            ("deepseek", "https://10.0.0.8/v1"),
            ("deepseek", "https://172.16.5.4/v1"),
            ("deepseek", "https://192.168.1.1/v1"),
            ("deepseek", "https://169.254.169.254/latest/meta-data"),
            ("deepseek", "https://[::1]/v1"),
            ("deepseek", "https://[fc00::1]/v1"),
            ("custom", "https://user:pass@api.openai.com/v1"),
            ("ollama", "https://127.0.0.1:11434/v1"),
            ("ollama", "http://192.168.1.10:11434/v1"),
            ("ollama", "http://169.254.169.254/v1"),
            ("ollama", "http://evil.example.com:11434/v1"),
        ]
        for prov, url in blocked_cases:
            ok, reason = validate_llm_base_url(prov, url)
            self.assertFalse(ok, f"Expected SSRF block for ({prov}, {url}), got ok=True")
            self.assertTrue(bool(reason))

        # Ollama local loopback allowed
        self.assertTrue(validate_llm_base_url("ollama", "http://127.0.0.1:11434/v1")[0])
        self.assertTrue(validate_llm_base_url("ollama", "http://localhost:11434/v1")[0])

        # DNS resolving to private/loopback IP must be blocked; public IP allowed
        with patch("backend.ai_engine.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("127.0.0.1", 443))]):
            self.assertFalse(validate_llm_base_url("custom", "https://rebind.evil.test/v1")[0])
        with patch("backend.ai_engine.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("1.1.1.1", 443))]):
            self.assertTrue(validate_llm_base_url("deepseek", "https://api.deepseek.com/v1")[0])

        # Endpoints PUT /api/ai/config & POST /api/ai/test enforce SSRF block
        client_a, uid_a = self._register_isolated_client("sec_a_16@linxiaodai.com", "安全测试A")
        client_b, _uid_b = self._register_isolated_client("sec_b_16@linxiaodai.com", "安全测试B")
        try:
            r_put_ssrf = client_a.put(
                "/api/ai/config",
                json={"enabled": True, "provider": "custom", "baseUrl": "https://169.254.169.254/v1", "model": "x", "apiKey": "k"},
            )
            self.assertEqual(r_put_ssrf.status_code, 400)

            r_test_ssrf = client_a.post(
                "/api/ai/test",
                json={"provider": "deepseek", "baseUrl": "https://127.0.0.1:9000/v1", "model": "deepseek-chat", "apiKey": "k"},
            )
            self.assertEqual(r_test_ssrf.status_code, 400)

            # Switching provider to ollama without explicit baseUrl resets cleanly to ollama preset
            r_put_ollama = client_a.put(
                "/api/ai/config",
                json={"enabled": True, "provider": "ollama", "model": "qwen2.5:7b"},
            )
            self.assertEqual(r_put_ollama.status_code, 200, r_put_ollama.text)
            self.assertEqual(r_put_ollama.json()["data"]["baseUrl"], "http://127.0.0.1:11434/v1")

            # 2. POST /api/meituan/open-checkout cross-user ownership guard
            with app_mod.SessionLocal() as db:
                db.merge(
                    app_mod.Restaurant(
                        id="mt_live_t16_owner_a",
                        name="用户A私有真店",
                        description="",
                        rating=4.8,
                        rating_count=100,
                        categories_json='["主食"]',
                        address="测试",
                        delivery_fee=2.0,
                        min_order_amount=15.0,
                        avg_delivery_time=25,
                        opening_hours="09:00-22:00",
                        phone="",
                        is_open=True,
                        source_type="live_real",
                        owner_user_id=uid_a,
                    )
                )
                db.merge(
                    app_mod.ProviderRestaurantLink(
                        id="lnk_t16_owner_a",
                        provider_key="meituan",
                        restaurant_id="mt_live_t16_owner_a",
                        external_restaurant_id="ext_t16_a",
                        order_url="https://h5.waimai.meituan.com/waimai/mindex/menu?dpShopId=t16a",
                        url_type="shop_menu",
                    )
                )
                db.commit()

            fake_bridge_b = _FakeBridge(logged_in=True)
            with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge_b):
                r_checkout_b = client_b.post(
                    "/api/meituan/open-checkout",
                    json={"restaurantId": "mt_live_t16_owner_a"},
                )
                self.assertEqual(r_checkout_b.status_code, 404)

            # 3. ProviderOrderCallback trackingUrl protocol validation
            for bad_url in ("javascript:alert(1)", "file:///etc/passwd", "data:text/html,<script>1</script>", "ftp://example.com/x"):
                with self.assertRaises(app_mod.ValidationError):
                    app_mod.ProviderOrderCallback(status="delivering", trackingUrl=bad_url)
            good_cb = app_mod.ProviderOrderCallback(status="delivering", trackingUrl="https://h5.waimai.meituan.com/track/1")
            self.assertEqual(good_cb.trackingUrl, "https://h5.waimai.meituan.com/track/1")
        finally:
            client_a.close()
            client_b.close()

    def test_17_addons_promo_backlash_stock_noise_min_order_and_budget_coupon(self):
        client_u, uid = self._register_isolated_client("algo_17@linxiaodai.com", "算法核心测试")
        try:
            with app_mod.SessionLocal() as db:
                # 1. Restaurant with cross-tier promo backlash: 满35减8
                rest_bl = app_mod.Restaurant(
                    id="mt_live_t17_backlash",
                    name="满减反噬验证店",
                    description="测试",
                    rating=4.8,
                    rating_count=300,
                    categories_json='["快餐"]',
                    address="杭州",
                    delivery_fee=2.0,
                    min_order_amount=20.0,
                    avg_delivery_time=25,
                    opening_hours="09:00-23:00",
                    phone="",
                    is_open=True,
                    source_type="live_real",
                    owner_user_id=uid,
                    location_key="30.276,120.122",
                    discount_rule="满35减8",
                    discounts_json='[{"threshold": 35.0, "discount": 8.0}]',
                    supports_shenquan=True,
                    expires_at=datetime.now(timezone.utc) + timedelta(hours=6),
                )
                db.merge(rest_bl)
                # 7 yuan side triggers 满35减8 -> eligible drops from 29 to 28 (<35) => MUST NOT be meetsGap=True!
                m_trap = app_mod.MenuItem(
                    id="spu_t17_trap7", restaurant_id=rest_bl.id, name="黄金鸡块", description="小食",
                    price=7.0, box_fee=0.0, category="小食", spice_level="none",
                    ingredients_json="[]", allergens_json="[]", tags_json="[]", calories=200,
                    sales_count=900, rating=4.8, stock=20, is_available=True,
                )
                # 15 yuan side -> subtotal=43, promo=8, eligible=43+1-8=36 >= 35 => meetsGap=True!
                m_true = app_mod.MenuItem(
                    id="spu_t17_true15", restaurant_id=rest_bl.id, name="脆皮大鸡排", description="小食",
                    price=15.0, box_fee=0.0, category="小食", spice_level="none",
                    ingredients_json="[]", allergens_json="[]", tags_json="[]", calories=350,
                    sales_count=800, rating=4.8, stock=20, is_available=True,
                )
                # Stock=0 item & all-SKU-sold-out item & welfare/bag noise items
                m_oos = app_mod.MenuItem(
                    id="spu_t17_oos", restaurant_id=rest_bl.id, name="售罄小食", description="",
                    price=15.0, box_fee=0.0, category="小食", spice_level="none",
                    ingredients_json="[]", allergens_json="[]", tags_json="[]", calories=100,
                    sales_count=999, rating=4.9, stock=0, is_available=True,
                )
                m_sku_oos = app_mod.MenuItem(
                    id="spu_t17_sku_oos", restaurant_id=rest_bl.id, name="多规格全售罄奶茶", description="",
                    price=15.0, box_fee=0.0, category="饮品", spice_level="none",
                    specs_json='{"skus": [{"id": "s1", "spec": "中杯", "price": 15, "stock": 0}, {"id": "s2", "spec": "大杯", "price": 18, "stock": 0}]}',
                    ingredients_json="[]", allergens_json="[]", tags_json="[]", calories=150,
                    sales_count=999, rating=4.9, stock=10, is_available=True,
                )
                m_welfare = app_mod.MenuItem(
                    id="spu_t17_welfare", restaurant_id=rest_bl.id, name="【收藏福利】卤蛋", description="单点不送",
                    price=0.5, box_fee=0.0, category="福利", spice_level="none",
                    ingredients_json="[]", allergens_json="[]", tags_json="[]", calories=80,
                    sales_count=9999, rating=5.0, stock=99, is_available=True,
                )
                m_bag = app_mod.MenuItem(
                    id="spu_t17_bag", restaurant_id=rest_bl.id, name="环保打包袋", description="不单独打包",
                    price=1.0, box_fee=0.0, category="打包袋", spice_level="none",
                    ingredients_json="[]", allergens_json="[]", tags_json="[]", calories=0,
                    sales_count=9999, rating=5.0, stock=99, is_available=True,
                )
                m_rice = app_mod.MenuItem(
                    id="spu_t17_rice", restaurant_id=rest_bl.id, name="东北五常米饭", description="香软米饭",
                    price=2.0, box_fee=0.0, category="主食", spice_level="none",
                    ingredients_json="[]", allergens_json="[]", tags_json="[]", calories=220,
                    sales_count=500, rating=4.8, stock=50, is_available=True,
                )
                # Closed restaurant for is_open guard
                rest_closed = app_mod.Restaurant(
                    id="mt_live_t17_closed", name="已歇业门店", description="", rating=4.9, rating_count=100,
                    categories_json='["快餐"]', address="杭州", delivery_fee=1.0, min_order_amount=15.0,
                    avg_delivery_time=20, opening_hours="09:00-20:00", phone="", is_open=False,
                    source_type="live_real", owner_user_id=uid,
                )
                db.merge(rest_closed)
                for m in (m_trap, m_true, m_oos, m_sku_oos, m_welfare, m_bag, m_rice):
                    db.merge(m)
                db.commit()

                # Verify noise filter: blocks welfare/bag/<=0.5, keeps normal rice for addon
                self.assertTrue(app_mod._is_addon_noise_item(m_welfare, for_addon=True))
                self.assertTrue(app_mod._is_addon_noise_item(m_bag, for_addon=True))
                self.assertFalse(app_mod._is_addon_noise_item(m_rice, for_addon=True))

                # Verify promo-backlash simulation via _find_smart_addons
                addons = app_mod._find_smart_addons(
                    [m_trap, m_true, m_oos, m_sku_oos, m_welfare, m_bag, m_rice],
                    gap=6.0,
                    exclude_ids=set(),
                    restaurant=rest_bl,
                    current_subtotal=28.0,
                    current_box_fee=1.0,
                    target_threshold=35.0,
                )
                addon_by_id = {a["item"]["id"]: a for a in addons}
                self.assertNotIn("spu_t17_oos", addon_by_id)
                self.assertNotIn("spu_t17_sku_oos", addon_by_id)
                self.assertNotIn("spu_t17_welfare", addon_by_id)
                self.assertNotIn("spu_t17_bag", addon_by_id)
                self.assertIn("spu_t17_true15", addon_by_id)
                self.assertTrue(addon_by_id["spu_t17_true15"]["meetsGap"])
                self.assertIn("spu_t17_trap7", addon_by_id)
                self.assertFalse(addon_by_id["spu_t17_trap7"]["meetsGap"])

                # Verify box_fee counted in addon netEligibleGain
                m_box_side = app_mod.MenuItem(
                    id="spu_t17_box5", restaurant_id="r_noback", name="炖汤", description="",
                    price=5.0, box_fee=1.0, category="汤品", spice_level="none",
                    ingredients_json="[]", allergens_json="[]", tags_json="[]", calories=120,
                    sales_count=300, rating=4.8, stock=10, is_available=True,
                )
                box_addons = app_mod._find_smart_addons([m_box_side], gap=6.0, exclude_ids=set())
                self.assertTrue(box_addons[0]["meetsGap"])
                self.assertEqual(box_addons[0]["netEligibleGain"], 6.0)

            # Verify closed shop addons returns empty items & isOpen=False
            r_closed_addons = client_u.get("/api/marketplace/shop/mt_live_t17_closed/addons?gap=10")
            self.assertEqual(r_closed_addons.status_code, 200)
            self.assertEqual(r_closed_addons.json()["data"]["items"], [])
            self.assertFalse(r_closed_addons.json()["data"]["isOpen"])

            # Verify list_menu_items filters out stock=0 & all-SKU-sold-out
            fake_bridge = _FakeBridge(logged_in=True)
            fake_bridge.set_location(30.2755, 120.1221, "杭州西湖文三路", "manual")
            with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
                r_menu = client_u.get("/api/menu-items?restaurantId=mt_live_t17_backlash")
                self.assertEqual(r_menu.status_code, 200)
                returned_ids = {m["id"] for m in r_menu.json()["data"]}
                self.assertNotIn("spu_t17_oos", returned_ids)
                self.assertNotIn("spu_t17_sku_oos", returned_ids)
                self.assertIn("spu_t17_true15", returned_ids)

            # 2. Verify delivered budget includes box_fee + coupon reservation prevents false rejection of ¥38-¥16=¥22 under ¥30 budget + min_order_amount ranking
            self.assertFalse(
                app_mod._candidate_passes_requirements(
                    requirements={"budget": {"max": 30}, "budgetScope": "delivered"},
                    item_price=27.0,
                    delivery_fee=2.0,
                    box_fee=3.0,
                    delivery_time=25,
                    spice_level="none",
                    restaurant_name="测试店",
                    item_name="牛肉面",
                    description="",
                    categories=["面食"],
                    item_category="面食",
                    ingredients=[],
                    allergens=[],
                    tags=[],
                )
            )

            # Seed coupon killer dish (¥38 - ¥16 coupon = ¥22 <= ¥30 budget) & two shops differing in min_order_amount
            with app_mod.SessionLocal() as db:
                for rid, rname, min_ord, price, sq in (
                    ("mt_live_t17_killer", "神券王炸牛排馆", 20.0, 38.0, True),
                    ("mt_live_t17_highmin", "高起送小菜馆", 45.0, 22.0, False),
                    ("mt_live_t17_lowmin", "低起送盖饭馆", 15.0, 22.0, False),
                ):
                    db.merge(
                        app_mod.Restaurant(
                            id=rid, name=rname, description="", rating=4.8, rating_count=200,
                            categories_json='["主食"]', address="杭州", delivery_fee=2.0,
                            min_order_amount=min_ord, avg_delivery_time=25, opening_hours="09:00-23:00",
                            phone="", is_open=True, source_type="live_real", owner_user_id=uid,
                            location_key="30.276,120.122", supports_shenquan=sq,
                            expires_at=datetime.now(timezone.utc) + timedelta(hours=6),
                        )
                    )
                    db.merge(
                        app_mod.MenuItem(
                            id=f"spu_{rid}_m", restaurant_id=rid, name=f"{rname}招牌餐", description="",
                            price=price, box_fee=1.0, category="主食", spice_level="none",
                            ingredients_json="[]", allergens_json="[]", tags_json="[]",
                            calories=500, sales_count=400, rating=4.8, stock=20, is_available=True,
                        )
                    )
                db.commit()

            fake_bridge._coupons = [
                {"id": "cpn_t17_35_16", "title": "神券满35减16", "amount": 16.0, "threshold": 35.0, "priceLimit": "满35可用", "scope": "shenquan"}
            ]
            with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
                with app_mod.SessionLocal() as db:
                    recs_killer = app_mod.recommendations(
                        db,
                        {"budget": {"max": 30}, "budgetScope": "delivered"},
                        limit=5,
                        user_id=uid,
                    )
                killer_ids = [r["restaurant"]["id"] for r in recs_killer]
                self.assertIn("mt_live_t17_killer", killer_ids)
                self.assertIn("mt_live_t17_lowmin", killer_ids)
                self.assertIn("mt_live_t17_highmin", killer_ids)
                # Satisfying min_order_amount ranks above failing min_order_amount
                self.assertLess(killer_ids.index("mt_live_t17_lowmin"), killer_ids.index("mt_live_t17_highmin"))
        finally:
            client_u.close()

    def test_18_feedback_chronological_override_brand_penalty_sort_and_blindbox_alternatives(self):
        client_u, uid = self._register_isolated_client("fb_18@linxiaodai.com", "反馈排序测试")
        try:
            fake_bridge = _FakeBridge(logged_in=True)
            fake_bridge.set_location(30.2755, 120.1221, "杭州西湖文三路", "manual")
            now = app_mod.utc_now()

            with app_mod.SessionLocal() as db:
                # Chain brand "超级烤肉" branch A (disliked) & branch B (super high sales & super cheap), plus 3 clean shops
                specs = [
                    ("mt_live_t18_bbq_a", "超级烤肉（西湖店）", 9000, 12.0),
                    ("mt_live_t18_bbq_b", "超级烤肉（滨江店）", 12000, 10.0),
                    ("mt_live_t18_flip", "反转好店（文三店）", 500, 22.0),
                    ("mt_live_t18_ok1", "清风江南面馆", 400, 24.0),
                    ("mt_live_t18_ok2", "南山小炒黄牛肉", 450, 26.0),
                    ("mt_live_t18_ok3", "暖胃砂锅粥铺", 380, 20.0),
                ]
                for rid, rname, sales, price in specs:
                    db.merge(
                        app_mod.Restaurant(
                            id=rid, name=rname, description="", rating=4.8, rating_count=300,
                            categories_json='["主食"]', address="杭州", delivery_fee=2.0,
                            min_order_amount=10.0, avg_delivery_time=25, opening_hours="09:00-23:00",
                            phone="", is_open=True, source_type="live_real", owner_user_id=uid,
                            location_key="30.276,120.122",
                            expires_at=now + timedelta(hours=6),
                        )
                    )
                    db.merge(
                        app_mod.MenuItem(
                            id=f"spu_{rid}_m", restaurant_id=rid, name=f"{rname}招牌", description="",
                            price=price, box_fee=0.0, category="主食", spice_level="none",
                            ingredients_json="[]", allergens_json="[]", tags_json="[]",
                            calories=450, sales_count=sales, rating=4.8, stock=50, is_available=True,
                        )
                    )
                # Chronological override:
                # 1. bbq_a: liked 5 days ago -> disliked 3 days ago (in 2-7d window => half weight 0.5, brand disliked!)
                db.add(app_mod.RecommendationFeedback(
                    id=app_mod.new_id(), user_id=uid, restaurant_id="mt_live_t18_bbq_a",
                    action="liked", created_at=now - timedelta(days=5),
                ))
                db.add(app_mod.RecommendationFeedback(
                    id=app_mod.new_id(), user_id=uid, restaurant_id="mt_live_t18_bbq_a",
                    action="disliked", created_at=now - timedelta(days=3),
                ))
                # 2. flip: disliked 10h ago -> liked 1h ago => newer liked overrides older disliked!
                db.add(app_mod.RecommendationFeedback(
                    id=app_mod.new_id(), user_id=uid, restaurant_id="mt_live_t18_flip",
                    action="disliked", created_at=now - timedelta(hours=10),
                ))
                db.add(app_mod.RecommendationFeedback(
                    id=app_mod.new_id(), user_id=uid, restaurant_id="mt_live_t18_flip",
                    action="liked", created_at=now - timedelta(hours=1),
                ))
                # 3. Ancient 10-day old dislike on ok1 -> expired, MUST be ignored
                db.add(app_mod.RecommendationFeedback(
                    id=app_mod.new_id(), user_id=uid, restaurant_id="mt_live_t18_ok1",
                    action="disliked", created_at=now - timedelta(days=10),
                ))
                db.commit()

                sigs = app_mod._load_recent_feedback_signals(db, uid)
                self.assertIn("mt_live_t18_bbq_a", sigs["disliked_rest_ids"])
                self.assertNotIn("mt_live_t18_bbq_a", sigs["liked_rest_ids"])
                self.assertEqual(sigs["rest_weights"]["mt_live_t18_bbq_a"], 0.5)
                self.assertIn("超级烤肉", sigs["disliked_brand_names"])
                self.assertIn("mt_live_t18_flip", sigs["liked_rest_ids"])
                self.assertNotIn("mt_live_t18_flip", sigs["disliked_rest_ids"])
                self.assertNotIn("mt_live_t18_ok1", sigs["disliked_rest_ids"])

            with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
                # Even with sortBy="sales" or sortBy="value", disliked chain brand ("超级烤肉" branch A & B) MUST NOT take #1!
                for sort_mode in ("sales", "rating", "speed", "value"):
                    with app_mod.SessionLocal() as db:
                        recs = app_mod.recommendations(db, {"sortBy": sort_mode}, limit=4, user_id=uid)
                    top_names = [r["restaurant"]["name"] for r in recs[:3]]
                    self.assertFalse(
                        any("超级烤肉" in nm for nm in top_names),
                        f"Disliked chain brand ranked in top3 under sortBy={sort_mode}: {top_names}",
                    )

                # BlindBox: single feedback load + alternatives exclude disliked chain brand
                load_counter = {"n": 0}
                orig_loader = app_mod._load_recent_feedback_signals

                def _counting_loader(*args, **kwargs):
                    load_counter["n"] += 1
                    return orig_loader(*args, **kwargs)

                with patch.object(app_mod, "_load_recent_feedback_signals", side_effect=_counting_loader):
                    r_bb = client_u.post("/api/blind-box", json={})
                    self.assertEqual(r_bb.status_code, 200)
                self.assertEqual(load_counter["n"], 1)
                bb_data = r_bb.json()["data"]
                picked_names = [bb_data["recommendation"]["restaurant"]["name"]] + [
                    a["restaurant"]["name"] for a in bb_data["alternatives"]
                ]
                self.assertFalse(any("超级烤肉" in nm for nm in picked_names), f"Disliked brand leaked into blind_box: {picked_names}")
        finally:
            client_u.close()

    def test_19_sqlite_indexes_pragma_and_batch_orders_saved_meals(self):
        # 1. Verify SQLite PRAGMA synchronous=NORMAL (1) and all 7 groups (8 composite indexes) exist
        with app_mod.engine.connect() as conn:
            sync_val = conn.execute(app_mod.text("PRAGMA synchronous")).scalar()
            self.assertEqual(sync_val, 1)
            idx_names = {
                row[0]
                for row in conn.execute(
                    app_mod.text("SELECT name FROM sqlite_master WHERE type='index'")
                ).fetchall()
            }
            expected_indexes = {
                "idx_restaurants_vis",
                "idx_menu_items_rest_avail_sales",
                "idx_orders_cust_status_created",
                "idx_messages_conv_created",
                "idx_order_events_order_created",
                "idx_bb_fb_user_created",
                "idx_rec_fb_user_created",
                "idx_fulfillment_prov_ext",
            }
            self.assertTrue(expected_indexes.issubset(idx_names), f"Missing indexes: {expected_indexes - idx_names}")

        # 2. Verify batched GET /api/orders & GET /api/saved-meals return accurate data with constant-order SQL queries
        client_u, uid = self._register_isolated_client("perf_19@linxiaodai.com", "批量查询性能测试")
        try:
            # Create 4 demo orders & 4 saved meals
            with app_mod.SessionLocal() as db:
                demo_rests = list(
                    db.scalars(
                        app_mod.select(app_mod.Restaurant).where(
                            app_mod.Restaurant.source_type == "demo",
                            app_mod.Restaurant.is_open.is_(True),
                        ).limit(4)
                    ).all()
                )
                demo_rids = [r.id for r in demo_rests]
                demo_items = list(
                    db.scalars(
                        app_mod.select(app_mod.MenuItem).where(
                            app_mod.MenuItem.restaurant_id.in_(demo_rids),
                            app_mod.MenuItem.is_available.is_(True),
                            app_mod.MenuItem.stock > 0,
                        )
                    ).all()
                )
                by_r: dict[str, tuple[app_mod.Restaurant, app_mod.MenuItem]] = {}
                rest_map = {r.id: r for r in demo_rests}
                for it in demo_items:
                    r_obj = rest_map.get(it.restaurant_id)
                    if r_obj and it.price >= r_obj.min_order_amount and it.restaurant_id not in by_r:
                        by_r[it.restaurant_id] = (r_obj, it)
                for it in demo_items:
                    r_obj = rest_map.get(it.restaurant_id)
                    if r_obj and it.restaurant_id not in by_r:
                        by_r[it.restaurant_id] = (r_obj, it)
            self.assertGreaterEqual(len(by_r), 3)
            created_count = 0
            for rid, (r_obj, mi) in list(by_r.items())[:4]:
                qty = max(1, int((r_obj.min_order_amount + mi.price - 0.01) // mi.price)) if mi.price > 0 else 1
                r_o = client_u.post(
                    "/api/orders",
                    json={
                        "items": [{"menuItem": {"id": mi.id, "name": mi.name, "price": mi.price}, "restaurant": {"id": rid, "deliveryFee": r_obj.delivery_fee}, "quantity": qty}],
                        "address": "测试地址",
                    },
                )
                self.assertEqual(r_o.status_code, 201, r_o.text)
                r_s = client_u.post(
                    "/api/saved-meals",
                    json={"restaurantId": rid, "menuItemIds": [mi.id], "title": f"收藏_{rid}", "totalPrice": mi.price},
                )
                self.assertEqual(r_s.status_code, 201, r_s.text)
                created_count += 1

            sql_counts = {"orders": 0, "saved": 0}
            active_bucket = {"key": ""}

            def _count_sql(_conn, _cursor, statement, _params, _ctx, _executemany):
                if active_bucket["key"] and statement.lstrip().upper().startswith("SELECT"):
                    sql_counts[active_bucket["key"]] += 1

            app_mod.event.listen(app_mod.engine, "before_cursor_execute", _count_sql)
            try:
                active_bucket["key"] = "orders"
                r_orders = client_u.get("/api/orders")
                self.assertEqual(r_orders.status_code, 200)
                self.assertEqual(len(r_orders.json()["data"]), created_count)
                for o in r_orders.json()["data"]:
                    self.assertIn("fulfillment", o)
                    self.assertIn("events", o)
                    self.assertTrue(bool(o["restaurantName"]))

                active_bucket["key"] = "saved"
                r_saved = client_u.get("/api/saved-meals")
                self.assertEqual(r_saved.status_code, 200)
                self.assertEqual(len(r_saved.json()["data"]), created_count)
                for sm in r_saved.json()["data"]:
                    self.assertTrue(sm["isAvailable"])
                    self.assertIsNotNone(sm["restaurant"])
            finally:
                app_mod.event.remove(app_mod.engine, "before_cursor_execute", _count_sql)

            # Batched queries should stay tightly bounded (well below N+1 explosion)
            self.assertLessEqual(sql_counts["orders"], 14, f"Too many SELECTs for /api/orders: {sql_counts['orders']}")
            self.assertLessEqual(sql_counts["saved"], 8, f"Too many SELECTs for /api/saved-meals: {sql_counts['saved']}")
        finally:
            client_u.close()

    def test_20_value_first_showcase_and_cheapest_marketplace(self):
        client_u, uid = self._register_isolated_client("value_20@linxiaodai.com", "极致省钱验收")
        try:
            # 0. Newly registered user defaults to budgetMin=10, budgetMax=20
            r_me = client_u.get("/api/auth/me")
            self.assertEqual(r_me.status_code, 200)
            me_prefs = r_me.json()["data"]["preferences"]
            self.assertEqual(me_prefs["budgetMin"], 10)
            self.assertEqual(me_prefs["budgetMax"], 20)

            now = app_mod.utc_now()
            exp = now + timedelta(hours=6)
            fake_bridge = _FakeBridge(logged_in=True)
            fake_bridge.set_location(30.2755, 120.1221, "杭州西湖文三路", "manual")
            fake_bridge._coupons = [
                {
                    "id": "cpn_t20_35_16",
                    "title": "老朋友回归礼",
                    "amount": 16.0,
                    "threshold": 35.0,
                    "priceLimit": "满35可用",
                    "scope": "shenquan",
                },
                {
                    "id": "cpn_t20_0_3",
                    "title": "吃喝玩乐神券",
                    "amount": 3.0,
                    "threshold": 0.0,
                    "priceLimit": "无门槛",
                    "scope": "shenquan",
                },
            ]

            with app_mod.SessionLocal() as db:
                # 1) Mixed shop: top-selling ¥68 whole roast chicken + budget ¥15.8 braised rice + ¥10 cola
                #    Showcase MUST pick the budget meal (NOT ¥68 chicken, NOT ¥10 cola)!
                # 2) Coupon killer shop: ¥36 roast combo + 满35减16 => ¥20 after coupon!
                # 3) Everyday cheap meal shop: ¥13.5 noodle bowl (no delivery fee) => ¥13.5
                # 4) Ultra-expensive shop: ONLY ¥68 deluxe dish => MUST rank AFTER all <= ¥20 shops & excluded by maxAfterCoupon=20
                # 5) Grocery condiment shop: ¥11.5 bottled sauce => non-meal, MUST rank behind real meals
                shop_rows = [
                    ("mt_live_t20_mixed", "窑鸡大王（测试店）", 4.9, 1.0, 15.0, True, "快餐", "神券"),
                    ("mt_live_t20_killer", "神券烤肉拌饭馆", 4.8, 0.0, 20.0, True, "主食", "神券"),
                    ("mt_live_t20_noodle", "实惠老碗面馆", 4.7, 0.0, 12.0, False, "面食", ""),
                    ("mt_live_t20_expensive", "豪华整鸡高价馆", 4.9, 2.0, 50.0, False, "川菜", ""),
                    ("mt_live_t20_grocery", "小象超市（测试店）", 4.9, 2.0, 10.0, False, "美食", ""),
                ]
                for rid, rname, rating, dfee, min_ord, sq, cat, drule in shop_rows:
                    db.merge(
                        app_mod.Restaurant(
                            id=rid,
                            name=rname,
                            description="省钱算法验证门店",
                            rating=rating,
                            rating_count=400,
                            categories_json=app_mod.json_value([cat]),
                            address="杭州市西湖区",
                            delivery_fee=dfee,
                            min_order_amount=min_ord,
                            avg_delivery_time=25,
                            opening_hours="09:00-23:00",
                            phone="",
                            is_open=True,
                            source_type="live_real",
                            owner_user_id=uid,
                            location_key="30.276,120.122",
                            discount_rule=drule,
                            discounts_json="[]",
                            supports_shenquan=sq,
                            expires_at=exp,
                        )
                    )
                    if not db.scalar(
                        app_mod.select(app_mod.ProviderRestaurantLink).where(
                            app_mod.ProviderRestaurantLink.provider_key == "meituan",
                            app_mod.ProviderRestaurantLink.restaurant_id == rid,
                        )
                    ):
                        db.add(
                            app_mod.ProviderRestaurantLink(
                                id=app_mod.new_id(),
                                provider_key="meituan",
                                restaurant_id=rid,
                                external_restaurant_id=f"ext_{rid}",
                                order_url=f"https://h5.waimai.meituan.com/waimai/mindex/menu?poi_id_str=ext_{rid}",
                                url_type="shop_menu",
                            )
                        )

                menu_rows = [
                    # Mixed shop items
                    ("spu_t20_mix_exp", "mt_live_t20_mixed", "招牌整只大窑鸡", 68.0, 2000, "快餐"),
                    ("spu_t20_mix_cola", "mt_live_t20_mixed", "冰柠可乐", 10.0, 1500, "饮品"),
                    ("spu_t20_mix_rice", "mt_live_t20_mixed", "招牌腊味拌饭", 15.8, 300, "快餐"),
                    # Coupon killer: 36 - 16 = 20.0
                    ("spu_t20_killer_36", "mt_live_t20_killer", "招牌烤肉拌饭豪华单人套餐", 36.0, 600, "主食"),
                    # Cheap noodle: 13.5
                    ("spu_t20_noodle_135", "mt_live_t20_noodle", "招牌红烧牛肉面", 13.5, 500, "面食"),
                    # Expensive only: 68 + 2 = 70
                    ("spu_t20_exp_68", "mt_live_t20_expensive", "秘制豪华大盘鸡", 68.0, 3000, "川菜"),
                    # Grocery condiment: 11.5
                    ("spu_t20_groc_sauce", "mt_live_t20_grocery", "川娃子双椒拌饭酱230g", 11.5, 5000, "美食"),
                ]
                for mid, rid, mname, price, sales, cat in menu_rows:
                    db.merge(
                        app_mod.MenuItem(
                            id=mid,
                            restaurant_id=rid,
                            name=mname,
                            description="测试菜品",
                            price=price,
                            original_price=price + 3.0,
                            box_fee=0.0,
                            category=cat,
                            spice_level="none",
                            ingredients_json="[]",
                            allergens_json="[]",
                            tags_json="[]",
                            calories=500,
                            sales_count=sales,
                            rating=4.8,
                            stock=50,
                            is_available=True,
                            image_url="https://img.example.com/dish.jpg",
                        )
                    )
                db.commit()

            with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
                # 1. GET /api/home/showcase?maxPrice=20
                r_show = client_u.get("/api/home/showcase?maxPrice=20&limit=6")
                self.assertEqual(r_show.status_code, 200)
                show_data = r_show.json()["data"]
                self.assertEqual(show_data["appliedMaxPrice"], 20.0)
                self.assertGreaterEqual(show_data["withinBudgetCount"], 3)
                cards = show_data["cards"]
                card_ids = [c["restaurant"]["id"] for c in cards]
                # Top 3 MUST be the 3 <= ¥20 real meal shops (mixed, killer, noodle), ahead of ¥68 expensive shop & grocery sauce!
                top3_ids = set(card_ids[:3])
                self.assertEqual(
                    top3_ids,
                    {"mt_live_t20_mixed", "mt_live_t20_killer", "mt_live_t20_noodle"},
                    f"Unexpected showcase top 3 order: {[(c['restaurant']['id'], c['menuItem']['name'], c['estimatedAfterCoupon']) for c in cards]}",
                )
                for c in cards[:3]:
                    self.assertLessEqual(c["estimatedAfterCoupon"], 20.01)
                # Mixed shop MUST pick 腊味拌饭 (15.8 + 1 - 3 = 13.8), NOT 68 chicken or cola
                mixed_card = next(c for c in cards if c["restaurant"]["id"] == "mt_live_t20_mixed")
                self.assertEqual(mixed_card["menuItem"]["id"], "spu_t20_mix_rice")
                self.assertLessEqual(mixed_card["estimatedAfterCoupon"], 20.0)
                # Coupon killer shop (36 - 16 = 20) MUST show 神券到手 badge
                killer_card = next(c for c in cards if c["restaurant"]["id"] == "mt_live_t20_killer")
                self.assertEqual(killer_card["estimatedAfterCoupon"], 20.0)
                self.assertIn("神券到手", killer_card["dealBadge"])
                # Expensive ¥68 shop MUST rank after all <= ¥20 meal shops
                self.assertGreater(card_ids.index("mt_live_t20_expensive"), 2)

                # 2. GET /api/marketplace/feed?maxAfterCoupon=20&sortBy=cheapest
                r_feed = client_u.get("/api/marketplace/feed?maxAfterCoupon=20&sortBy=cheapest")
                self.assertEqual(r_feed.status_code, 200)
                feed_data = r_feed.json()["data"]
                self.assertEqual(feed_data["appliedMaxAfterCoupon"], 20.0)
                self.assertEqual(feed_data["sort"], "cheapest")
                feed_shops = feed_data["shops"]
                feed_ids = [s["restaurant"]["id"] for s in feed_shops]
                self.assertNotIn("mt_live_t20_expensive", feed_ids)
                self.assertNotIn("mt_live_t20_grocery", feed_ids)
                self.assertEqual(set(feed_ids), {"mt_live_t20_noodle", "mt_live_t20_mixed", "mt_live_t20_killer"})
                after_prices = [s["dealPreview"]["afterCouponTotal"] for s in feed_shops]
                self.assertTrue(all(p <= 20.01 for p in after_prices), f"Over-budget leak: {after_prices}")
                self.assertEqual(after_prices, sorted(after_prices), f"Not sorted cheapest ascending: {after_prices}")
                # Expected ascending order: noodle (13.5) -> mixed (13.8) -> killer (20.0)
                self.assertEqual(feed_ids, ["mt_live_t20_noodle", "mt_live_t20_mixed", "mt_live_t20_killer"])

                # 3. POST /api/chat with budgetScope="delivered", budget={"max": 20}
                r_chat = client_u.post(
                    "/api/chat",
                    json={
                        "message": "帮我选一顿划算能吃饱的正餐",
                        "requirements": {"budgetScope": "delivered", "budget": {"max": 20}},
                        "resetRequirements": True,
                    },
                )
                self.assertEqual(r_chat.status_code, 200)
                chat_recs = r_chat.json()["data"]["message"]["recommendations"]
                self.assertGreaterEqual(len(chat_recs), 2)
                for rec in chat_recs:
                    self.assertLessEqual(
                        rec["pricing"]["estimatedAfterCoupon"],
                        20.01,
                        f"Chat returned over-budget rec: {rec['restaurant']['name']} ¥{rec['pricing']['estimatedAfterCoupon']}",
                    )
                    self.assertNotEqual(rec["restaurant"]["id"], "mt_live_t20_expensive")
                    self.assertNotEqual(rec["restaurant"]["id"], "mt_live_t20_grocery")
        finally:
            client_u.close()

    def test_21_min_order_closure_fee_transparency_and_coupon_sprint(self):
        """验证 P0 起送价硬闭环自动搭子 + 打包配送刺客/实诚检测 + 临期神券急救 + 神券卡点王炸专场。"""
        client_u, uid = self._register_isolated_client("savings_21@linxiaodai.com", "极致省钱测试")
        try:
            fake_bridge = _FakeBridge(logged_in=True)
            fake_bridge.set_location(30.2755, 120.1221, "杭州西湖文三路", "manual")
            now = app_mod.utc_now()
            cn_today = now.astimezone(app_mod._CN_TZ).strftime("%Y.%m.%d")
            cn_future = (now.astimezone(app_mod._CN_TZ) + timedelta(days=5)).strftime("%Y.%m.%d")
            exp = now + timedelta(hours=6)

            fake_bridge._coupons = [
                {
                    "id": "cpn_t21_urgent_35_16",
                    "title": "老朋友回归礼",
                    "amount": 16.0,
                    "threshold": 35.0,
                    "priceLimit": "满35可用",
                    "validTimeDesc": f"有效期至{cn_today}",
                    "scope": "shenquan",
                },
                {
                    "id": "cpn_t21_future_3",
                    "title": "无门槛神券",
                    "amount": 3.0,
                    "threshold": 0.0,
                    "priceLimit": "无门槛",
                    "validTimeDesc": f"有效期至{cn_future}",
                    "scope": "shenquan",
                },
            ]

            with app_mod.SessionLocal() as db:
                # 1) 起送自动搭子店：主菜鸡排堡 ¥11.5 < ¥20 起送，搭 ¥9.5 鸡块 => ¥21 叠 ¥3 券 + ¥0.5 配送 = ¥18.5（可下单!）
                # 2) 零溢出卡点神券王炸店：招牌饭 ¥22 + 盐酥鸡 ¥13 = ¥35.0 精准卡点 35-16 => ¥19.0（免配低打包!）
                # 3) 无法起送诱饵店：全店只有 ¥8.5 鸡排，但起送 ¥30 => meetsMinOrder=False 必须大幅降权!
                # 4) 刺客运费店：正餐 ¥14 + 打包 ¥2 + 配送 ¥4 = 额外费 ¥6 >= 5 => assassin!
                shops = [
                    ("mt_live_t21_dicos", "德克士测试店", 4.8, 0.5, 20.0, True, "快餐", "神券"),
                    ("mt_live_t21_sprint", "卡点烤肉拌饭", 4.9, 0.0, 20.0, True, "主食", "神券"),
                    ("mt_live_t21_bait", "高起送诱饵炸鸡", 4.9, 0.0, 30.0, False, "快餐", ""),
                    ("mt_live_t21_assassin", "刺客配送面馆", 4.7, 4.0, 12.0, False, "面食", ""),
                ]
                for rid, rname, rating, dfee, min_ord, sq, cat, drule in shops:
                    db.merge(
                        app_mod.Restaurant(
                            id=rid, name=rname, description="", rating=rating, rating_count=500,
                            categories_json=app_mod.json_value([cat]), address="杭州西湖",
                            delivery_fee=dfee, min_order_amount=min_ord, avg_delivery_time=25,
                            opening_hours="09:00-23:00", phone="", is_open=True,
                            source_type="live_real", owner_user_id=uid, location_key="30.276,120.122",
                            discount_rule=drule, discounts_json="[]", supports_shenquan=sq, expires_at=exp,
                        )
                    )
                    if not db.scalar(
                        app_mod.select(app_mod.ProviderRestaurantLink).where(
                            app_mod.ProviderRestaurantLink.provider_key == "meituan",
                            app_mod.ProviderRestaurantLink.restaurant_id == rid,
                        )
                    ):
                        db.add(
                            app_mod.ProviderRestaurantLink(
                                id=app_mod.new_id(), provider_key="meituan", restaurant_id=rid,
                                external_restaurant_id=f"ext_{rid}",
                                order_url=f"https://h5.waimai.meituan.com/waimai/mindex/menu?poi_id_str=ext_{rid}",
                                url_type="shop_menu",
                            )
                        )

                menus = [
                    ("spu_t21_dicos_burger", "mt_live_t21_dicos", "经典香酥鸡排堡", 11.5, 0.0, 900, "快餐"),
                    ("spu_t21_dicos_nugget", "mt_live_t21_dicos", "黄金脆皮鸡块", 9.5, 0.0, 600, "快餐"),
                    ("spu_t21_sprint_main", "mt_live_t21_sprint", "招牌肥牛烤肉拌饭", 22.0, 0.0, 800, "主食"),
                    ("spu_t21_sprint_side", "mt_live_t21_sprint", "脆骨盐酥鸡", 13.0, 0.0, 500, "快餐"),
                    ("spu_t21_bait_only", "mt_live_t21_bait", "迷你鸡排汉堡", 8.5, 0.0, 2000, "快餐"),
                    ("spu_t21_assassin_noodle", "mt_live_t21_assassin", "招牌牛肉面", 14.0, 2.0, 700, "面食"),
                ]
                for mid, rid, mname, price, bfee, sales, cat in menus:
                    db.merge(
                        app_mod.MenuItem(
                            id=mid, restaurant_id=rid, name=mname, description="实测菜品",
                            price=price, original_price=price + 2.0, box_fee=bfee, category=cat,
                            spice_level="none", ingredients_json="[]", allergens_json="[]", tags_json="[]",
                            calories=500, sales_count=sales, rating=4.8, stock=50, is_available=True,
                            image_url="https://img.example.com/t21.jpg",
                        )
                    )
                db.commit()

            with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
                # 1. GET /api/meituan/coupons exposes expiringSoon
                r_cpn = client_u.get("/api/meituan/coupons")
                self.assertEqual(r_cpn.status_code, 200)
                cpn_data = r_cpn.json()["data"]
                self.assertIsNotNone(cpn_data["expiringSoon"])
                self.assertEqual(cpn_data["expiringSoon"]["amount"], 16.0)
                self.assertEqual(cpn_data["expiringSoon"]["threshold"], 35.0)
                self.assertTrue(cpn_data["expiringSoon"]["expireLabel"])
                self.assertIsNotNone(cpn_data["expiringSoon"]["hoursLeft"])

                # 2. GET /api/home/showcase?mode=value&maxPrice=20
                r_show = client_u.get("/api/home/showcase?mode=value&maxPrice=20&limit=6")
                self.assertEqual(r_show.status_code, 200)
                s_data = r_show.json()["data"]
                self.assertEqual(s_data["mode"], "value")
                self.assertIsNotNone(s_data["couponBanner"]["expiringSoon"])
                cards = s_data["cards"]
                ids_order = [c["restaurant"]["id"] for c in cards]
                # 德克士自动配搭子跨过 ¥20 起送，且所有能起送的店都必须排在无法起送诱饵店前面！
                dicos_card = next(c for c in cards if c["restaurant"]["id"] == "mt_live_t21_dicos")
                self.assertTrue(dicos_card["meetsMinOrder"])
                self.assertEqual(dicos_card["minOrderGap"], 0.0)
                self.assertEqual(len(dicos_card["comboItems"]), 2)
                self.assertEqual(dicos_card["comboReason"], "min_order")
                self.assertEqual(dicos_card["estimatedAfterCoupon"], 18.5)

                sprint_card = next(c for c in cards if c["restaurant"]["id"] == "mt_live_t21_sprint")
                self.assertTrue(sprint_card["meetsMinOrder"])
                self.assertEqual(sprint_card["feeTag"]["level"], "honest")
                self.assertEqual(sprint_card["feeTag"]["label"], "免配低打包")

                assassin_card = next(c for c in cards if c["restaurant"]["id"] == "mt_live_t21_assassin")
                self.assertEqual(assassin_card["extraFeeTotal"], 6.0)
                self.assertEqual(assassin_card["feeTag"]["level"], "assassin")
                self.assertIn("6", assassin_card["feeTag"]["label"])

                bait_card = next(c for c in cards if c["restaurant"]["id"] == "mt_live_t21_bait")
                self.assertFalse(bait_card["meetsMinOrder"])
                self.assertEqual(bait_card["minOrderGap"], 21.5)
                self.assertIn("起送", bait_card["dealBadge"])
                self.assertEqual(ids_order[-1], "mt_live_t21_bait")

                # 3. GET /api/home/showcase?mode=coupon_sprint
                r_sp = client_u.get("/api/home/showcase?mode=coupon_sprint&limit=6")
                self.assertEqual(r_sp.status_code, 200)
                sp_data = r_sp.json()["data"]
                self.assertEqual(sp_data["mode"], "coupon_sprint")
                self.assertGreaterEqual(len(sp_data["cards"]), 1)
                top_sp = sp_data["cards"][0]
                self.assertEqual(top_sp["restaurant"]["id"], "mt_live_t21_sprint")
                self.assertTrue(top_sp["isCouponSprint"])
                self.assertEqual(top_sp["sprintOverspend"], 0.0)
                self.assertEqual(top_sp["estimatedAfterCoupon"], 19.0)
                self.assertEqual(top_sp["couponDiscount"], 16.0)

                # 4. GET /api/marketplace/feed?couponSprint=true & ?maxAfterCoupon=20&sortBy=cheapest
                r_mp_sp = client_u.get("/api/marketplace/feed?couponSprint=true")
                self.assertEqual(r_mp_sp.status_code, 200)
                mp_sp = r_mp_sp.json()["data"]
                self.assertTrue(mp_sp["couponSprint"])
                self.assertEqual(len(mp_sp["shops"]), 1)
                self.assertEqual(mp_sp["shops"][0]["restaurant"]["id"], "mt_live_t21_sprint")
                self.assertEqual(mp_sp["shops"][0]["dealPreview"]["sprintOverspend"], 0.0)

                r_mp_ch = client_u.get("/api/marketplace/feed?maxAfterCoupon=20&sortBy=cheapest")
                self.assertEqual(r_mp_ch.status_code, 200)
                ch_ids = [s["restaurant"]["id"] for s in r_mp_ch.json()["data"]["shops"]]
                # 无法起送的 ¥8.5 诱饵店绝不能混入「券后 ¥20 内」!
                self.assertNotIn("mt_live_t21_bait", ch_ids)
                self.assertIn("mt_live_t21_dicos", ch_ids)

                # 5. POST /api/orders/quote returns feeTag & meetsMinOrder
                r_q = client_u.post(
                    "/api/orders/quote",
                    json={
                        "items": [
                            {
                                "menuItem": {"id": "spu_t21_assassin_noodle", "name": "招牌牛肉面", "price": 14.0, "boxFee": 2.0},
                                "restaurant": {"id": "mt_live_t21_assassin", "name": "刺客配送面馆", "deliveryFee": 4.0},
                                "quantity": 1,
                            }
                        ],
                        "useCoupon": True,
                    },
                )
                self.assertEqual(r_q.status_code, 200)
                q_d = r_q.json()["data"]
                self.assertEqual(q_d["extraFeeTotal"], 6.0)
                self.assertEqual(q_d["feeTag"]["level"], "assassin")
                self.assertTrue(q_d["meetsMinOrder"])
        finally:
            client_u.close()

    def test_22_savings_summary_honest_order_source_and_analytics_consistency(self):
        """验证省钱账本接口、订单真实来源标注（防演示单冒充美团真单）、以及周报与护照菜系口径统一。"""
        client_u, uid = self._register_isolated_client("ledger_22@linxiaodai.com", "省钱账本测试")
        try:
            fake_bridge = _FakeBridge(logged_in=True)
            now = app_mod.utc_now()
            cn_today = now.astimezone(app_mod._CN_TZ).strftime("%Y.%m.%d")
            fake_bridge._coupons = [
                {
                    "id": "cpn_t22_16",
                    "title": "老朋友回归礼",
                    "amount": 16.0,
                    "threshold": 35.0,
                    "priceLimit": "满35可用",
                    "validTimeDesc": f"有效期至{cn_today}",
                    "scope": "shenquan",
                },
                {
                    "id": "cpn_t22_5",
                    "title": "吃货红包",
                    "amount": 5.0,
                    "threshold": 20.0,
                    "priceLimit": "满20可用",
                    "validTimeDesc": "有效期至2026.12.31",
                    "scope": "platform",
                },
            ]

            with app_mod.SessionLocal() as db:
                # 1) 演示精选单（provider_key='meituan' 但 fulfillment_origin='simulated'）
                demo_rest = app_mod.Restaurant(
                    id="mt_rest_demo_t22", name="瑞幸咖啡 (演示精选)", description="",
                    rating=4.8, rating_count=100, categories_json='["饮品"]', address="演示",
                    delivery_fee=2.0, min_order_amount=15.0, avg_delivery_time=20,
                    is_open=True, source_type="mock_crawler",
                )
                db.merge(demo_rest)
                demo_order = app_mod.Order(
                    id="ord_t22_demo", customer_id=uid, restaurant_id=demo_rest.id, status="completed",
                    subtotal=20.0, delivery_fee=2.0, box_fee=0.0, promo_discount=2.0, coupon_discount=0.0,
                    total=20.0, address_snapshot="测试", note="", created_at=now, updated_at=now,
                )
                db.merge(demo_order)
                db.merge(
                    app_mod.OrderFulfillmentSnapshot(
                        id="snap_t22_demo", order_id=demo_order.id, provider_key="meituan",
                        external_order_id="DEMO123", fulfillment_origin="simulated", last_synced_at=now,
                    )
                )
                # 2) 一家在线 live_real 真店，使系统处于已连美团真店态
                db.merge(
                    app_mod.Restaurant(
                        id="mt_live_t22_shop", name="真实川菜馆", description="", rating=4.8, rating_count=300,
                        categories_json='["川菜"]', address="杭州", delivery_fee=0.0, min_order_amount=15.0,
                        avg_delivery_time=25, is_open=True, source_type="live_real", owner_user_id=uid,
                        expires_at=now + timedelta(hours=4),
                    )
                )
                db.commit()

            with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
                # 1) 仅演示单时：/api/orders 必须诚实标 isRealMeituan=False, isDemoOrder=True
                r_ord = client_u.get("/api/orders")
                self.assertEqual(r_ord.status_code, 200)
                ords = r_ord.json()["data"]
                self.assertEqual(len(ords), 1)
                self.assertFalse(ords[0]["isRealMeituan"])
                self.assertTrue(ords[0]["isDemoOrder"])

                # 2) 无真单时：savings-summary 兼容演示单并标 hasRealOrders=False，且聚合手头神券总额 21.0 & 临期券
                r_sav0 = client_u.get("/api/user/savings-summary")
                self.assertEqual(r_sav0.status_code, 200)
                sav0 = r_sav0.json()["data"]
                self.assertFalse(sav0["hasRealOrders"])
                self.assertEqual(sav0["orderCount"], 1)
                self.assertEqual(sav0["totalSaved"], 2.0)
                self.assertEqual(sav0["activeCouponTotalValue"], 21.0)
                self.assertEqual(sav0["expiringSoonCoupon"]["amount"], 16.0)

                # 3) 已连美团真店态且无真单时，周报与护照自动屏蔽演示单，不再把「瑞幸咖啡 (演示精选)」列为最常光顾
                r_wk0 = client_u.get("/api/user/weekly-taste-recap?weekOffset=0")
                r_pp0 = client_u.get("/api/user/taste-passport")
                self.assertFalse(r_wk0.json()["data"]["hasData"])
                self.assertEqual(r_pp0.json()["data"]["completedOrderCount"], 0)

                # 4) 写入 2 笔真实美团同步单（川菜 + 面食，分别省 ¥16 和 ¥14 => 累计省 ¥30）
                with app_mod.SessionLocal() as db:
                    r_real_1 = app_mod.Restaurant(
                        id="mt_order_rest_t22_1", name="真实水煮鱼", description="", rating=4.8, rating_count=200,
                        categories_json='["川菜"]', address="美团", delivery_fee=0.0, min_order_amount=0.0,
                        avg_delivery_time=30, is_open=False, source_type="order_history", owner_user_id=uid,
                    )
                    r_real_2 = app_mod.Restaurant(
                        id="mt_order_rest_t22_2", name="真实老碗面", description="", rating=4.8, rating_count=200,
                        categories_json='["面食"]', address="美团", delivery_fee=0.0, min_order_amount=0.0,
                        avg_delivery_time=30, is_open=False, source_type="order_history", owner_user_id=uid,
                    )
                    db.merge(r_real_1)
                    db.merge(r_real_2)
                    o1 = app_mod.Order(
                        id="ord_t22_real_1", customer_id=uid, restaurant_id=r_real_1.id, status="completed",
                        subtotal=35.0, delivery_fee=0.0, box_fee=0.0, promo_discount=0.0, coupon_discount=16.0,
                        total=19.0, address_snapshot="美团", note="", created_at=now, updated_at=now,
                    )
                    o2 = app_mod.Order(
                        id="ord_t22_real_2", customer_id=uid, restaurant_id=r_real_2.id, status="completed",
                        subtotal=29.0, delivery_fee=0.0, box_fee=0.0, promo_discount=4.0, coupon_discount=10.0,
                        total=15.0, address_snapshot="美团", note="", created_at=now, updated_at=now,
                    )
                    db.merge(o1)
                    db.merge(o2)
                    db.merge(
                        app_mod.OrderFulfillmentSnapshot(
                            id="snap_t22_real_1", order_id=o1.id, provider_key="meituan",
                            external_order_id="REAL001", fulfillment_origin="synced_meituan", last_synced_at=now,
                        )
                    )
                    db.merge(
                        app_mod.OrderFulfillmentSnapshot(
                            id="snap_t22_real_2", order_id=o2.id, provider_key="meituan",
                            external_order_id="REAL002", fulfillment_origin="synced_meituan", last_synced_at=now,
                        )
                    )
                    db.commit()

                # 有真单后：savings-summary 与 taste-profile.savingsSummary 优先聚合 2 笔真单
                r_tp = client_u.get("/api/user/taste-profile")
                self.assertEqual(r_tp.status_code, 200)
                sav1 = r_tp.json()["data"]["savingsSummary"]
                self.assertTrue(sav1["hasRealOrders"])
                self.assertEqual(sav1["orderCount"], 2)
                self.assertEqual(sav1["totalSaved"], 30.0)
                self.assertEqual(sav1["avgMealSpend"], 17.0)
                self.assertGreater(sav1["equivalentFreeMeals"], 1.5)

                # 周报与护照菜系数量口径完全一致（均 = 2）
                wk1 = client_u.get("/api/user/weekly-taste-recap?weekOffset=0").json()["data"]
                pp1 = client_u.get("/api/user/taste-passport").json()["data"]
                self.assertEqual(wk1["orderCount"], 2)
                self.assertEqual(wk1["distinctCuisineCount"], 2)
                self.assertEqual(pp1["weeklyDistinctCount"], 2)
                self.assertNotIn("演示精选", str(wk1.get("topRestaurant") or ""))
        finally:
            client_u.close()

    def test_23_critic_guards_noise_specs_alcohol_nospice_and_fake_discount(self):
        """回归验证 @critic 挑出的全部后端硬伤：0.1元声明品、规格重复去重、禁凑啤酒、不辣红线、假满减清洗与泛词提速。"""
        client_u, uid = self._register_isolated_client("critic_23@linxiaodai.com", "挑刺防护测试")
        try:
            # 1. 规格去重与括号清洗（含 dict 形式 attr value）
            cleaned_1 = app_mod._normalize_menu_specs(
                {
                    "skus": [
                        {"id": "s1", "spec": "1串(1串)", "price": 4.9},
                        {"id": "s2", "spec": "2串(2串)", "price": 9.0},
                    ],
                    "attrs": [{"name": "份量", "values": ["2串", "1串"]}, {"name": "口味", "values": ["原味", "香辣"]}],
                }
            )
            self.assertEqual([s["spec"] for s in cleaned_1["skus"]], ["1串", "2串"])
            self.assertEqual([a["name"] for a in cleaned_1["attrs"]], ["口味"])

            cleaned_2 = app_mod._normalize_menu_specs(
                {
                    "skus": [{"id": "s3", "spec": "(3片)", "price": 4.8}],
                    "attrs": [{"name": "份量", "values": [{"id": "a1", "value": "3片"}]}],
                }
            )
            self.assertEqual(cleaned_2["skus"][0]["spec"], "3片")
            self.assertNotIn("attrs", cleaned_2)

            # 2. 0.1 元商家声明噪声拦截
            self.assertTrue(app_mod._is_addon_noise_item({"name": "特此声明!!!", "price": 0.1}, for_addon=False))
            self.assertTrue(app_mod._is_addon_noise_item({"name": "【仅做声明 拍下不发货】", "price": 0.1}, for_addon=True))
            self.assertTrue(app_mod._is_addon_noise_item({"name": "尽量拿冰的请拍下", "price": 1.0}, for_addon=False))

            # 3. 假满减清洗 + 保留 supportsShenquan
            self.assertEqual(app_mod._clean_discount_rule("以美团实时结算为准", []), "")
            self.assertEqual(app_mod._clean_discount_rule("神券", []), "")
            self.assertEqual(app_mod._clean_discount_rule("神券;满30减5", [{"threshold": 30, "discount": 5}]), "满30减5")

            # 4. 泛觅食提问关键词净化，不触发无意义外部搜索词
            self.assertEqual(app_mod._extract_meituan_search_keyword("帮我挑一顿最管饱最省钱的晚饭", {}), "美食")

            # 5. 禁凑啤酒 + 首页不辣偏好拦截 + ¥35 档不出现硬编码「十几块」
            fake_bridge = _FakeBridge(logged_in=True)
            fake_bridge.set_location(30.2755, 120.1221, "杭州西湖文三路", "manual")
            fake_bridge._coupons = [
                {"id": "cpn_t23_35_16", "title": "老朋友回归礼", "amount": 16.0, "threshold": 35.0, "priceLimit": "满35可用", "scope": "shenquan"},
            ]
            exp = app_mod.utc_now() + timedelta(hours=6)

            with app_mod.SessionLocal() as db:
                # 设置用户不吃辣偏好
                u_obj = db.get(app_mod.User, uid)
                u_obj.preferences_json = app_mod.json_value({"spicePreference": "none", "dislikedIngredients": ["不辣"]})
                # 噪声声明店（全店只有 0.1 元公告）
                db.merge(
                    app_mod.Restaurant(
                        id="mt_live_t23_notice", name="万象臻选公告店", description="", rating=4.9, rating_count=100,
                        categories_json='["美食"]', address="杭州", delivery_fee=0.0, min_order_amount=0.0,
                        avg_delivery_time=20, is_open=True, source_type="live_real", owner_user_id=uid,
                        location_key="30.276,120.122", discount_rule="以美团实时结算为准", expires_at=exp,
                    )
                )
                db.merge(
                    app_mod.MenuItem(
                        id="spu_t23_notice_1", restaurant_id="mt_live_t23_notice", name="特此声明!!!", description="拍下不发货",
                        price=0.1, box_fee=0.0, category="声明", spice_level="none", stock=99, is_available=True,
                        image_url="https://img.example.com/notice.jpg",
                    )
                )
                # 炒河粉店：配菜有「勇闯天涯啤酒 ¥15」与「原味蒸蛋 ¥15」，绝不能配啤酒！另有一道重辣菜应被「不辣」拦截
                db.merge(
                    app_mod.Restaurant(
                        id="mt_live_t23_noodle", name="深夜炒粉铺", description="", rating=4.8, rating_count=400,
                        categories_json='["主食"]', address="杭州", delivery_fee=0.0, min_order_amount=20.0,
                        avg_delivery_time=25, is_open=True, source_type="live_real", owner_user_id=uid,
                        location_key="30.276,120.122", discount_rule="神券", supports_shenquan=True, expires_at=exp,
                    )
                )
                for mid, mname, price, sp in (
                    ("spu_t23_hefen", "鸡蛋肉丝炒河粉", 20.0, "none"),
                    ("spu_t23_beer", "勇闯天涯啤酒", 15.0, "none"),
                    ("spu_t23_egg", "原味虾仁肉饼汤", 15.0, "none"),
                    ("spu_t23_spicy", "特辣红油麻辣牛肉粉", 16.0, "hot"),
                ):
                    db.merge(
                        app_mod.MenuItem(
                            id=mid, restaurant_id="mt_live_t23_noodle", name=mname, description="",
                            price=price, box_fee=0.0, category="主食", spice_level=sp, stock=50, is_available=True,
                            image_url="https://img.example.com/dish.jpg",
                        )
                    )
                for rid in ("mt_live_t23_notice", "mt_live_t23_noodle"):
                    if not db.scalar(
                        app_mod.select(app_mod.ProviderRestaurantLink).where(
                            app_mod.ProviderRestaurantLink.provider_key == "meituan",
                            app_mod.ProviderRestaurantLink.restaurant_id == rid,
                        )
                    ):
                        db.add(
                            app_mod.ProviderRestaurantLink(
                                id=app_mod.new_id(), provider_key="meituan", restaurant_id=rid,
                                external_restaurant_id=f"ext_{rid}",
                                order_url=f"https://h5.waimai.meituan.com/waimai/mindex/menu?poi_id_str=ext_{rid}",
                                url_type="shop_menu",
                            )
                        )
                db.commit()

            with patch.object(app_mod, "get_meituan_bridge", return_value=fake_bridge):
                # 逛店「券后 ¥20 内 + 到手最低」及默认逛店列表均必须屏蔽万象臻选 0.1 元声明店，且进店菜单也不吐声明品
                r_feed_default = client_u.get("/api/marketplace/feed")
                self.assertEqual(r_feed_default.status_code, 200)
                self.assertNotIn("mt_live_t23_notice", [s["restaurant"]["id"] for s in r_feed_default.json()["data"]["shops"]])

                r_menu_notice = client_u.get("/api/meituan/shop/mt_live_t23_notice/menu")
                self.assertEqual(r_menu_notice.status_code, 200)
                self.assertEqual(r_menu_notice.json()["data"]["items"], [])

                r_feed = client_u.get("/api/marketplace/feed?maxAfterCoupon=20&sortBy=cheapest")
                self.assertEqual(r_feed.status_code, 200)
                f_shops = r_feed.json()["data"]["shops"]
                self.assertNotIn("mt_live_t23_notice", [s["restaurant"]["id"] for s in f_shops])
                noodle_shop = next(s for s in f_shops if s["restaurant"]["id"] == "mt_live_t23_noodle")
                self.assertEqual(noodle_shop["discountRule"], "")
                self.assertTrue(noodle_shop["supportsShenquan"])
                self.assertNotIn("啤酒", noodle_shop["dealPreview"]["comboSummary"])

                # 首页画报：不辣偏好绝不推出辣牛肉粉、绝不配啤酒；¥35 档文案不写「十几块」
                r_show = client_u.get("/api/home/showcase?maxPrice=35&limit=6")
                self.assertEqual(r_show.status_code, 200)
                s_cards = r_show.json()["data"]["cards"]
                self.assertEqual(len(s_cards), 1)
                c0 = s_cards[0]
                self.assertEqual(c0["menuItem"]["id"], "spu_t23_hefen")
                self.assertNotIn("啤酒", c0["comboSummary"])
                self.assertNotIn("十几块", c0["buddyLine"])
        finally:
            client_u.close()

    def test_24_bearer_token_auth_for_miniprogram(self):
        """验证微信小程序无 Cookie 场景下 Authorization: Bearer 与 X-Session-Token 鉴权及登出失效全闭环。"""
        mp_client = TestClient(app_mod.app)
        created_order_id: str | None = None
        try:
            # 1. POST /api/auth/demo 返回顶层 token 与 X-Session-Token 响应头，同时保留原有 data 结构与 Set-Cookie
            r_demo = mp_client.post("/api/auth/demo")
            self.assertEqual(r_demo.status_code, 200)
            body = r_demo.json()
            self.assertTrue(body["success"])
            self.assertIn("token", body)
            token = body["token"]
            self.assertTrue(isinstance(token, str) and len(token) >= 20)
            self.assertEqual(r_demo.headers.get("x-session-token"), token)
            self.assertEqual(body["data"]["email"], "demo@linxiaodai.com")

            # 彻底清空客户端 Cookie，模拟微信小程序无 Cookie 容器环境
            mp_client.cookies.clear()
            bearer_headers = {"Authorization": f"Bearer {token}"}
            header_alt = {"X-Session-Token": token}

            # 2. 不带 Cookie 且无 Header 访问受保护接口必须 401
            self.assertEqual(mp_client.get("/api/auth/me").status_code, 401)

            # 3. 仅凭 Authorization: Bearer 走通全链路核心接口
            r_me = mp_client.get("/api/auth/me", headers=bearer_headers)
            self.assertEqual(r_me.status_code, 200)
            self.assertEqual(r_me.json()["data"]["email"], "demo@linxiaodai.com")

            # 同时验证 X-Session-Token 请求头兼容
            r_me_alt = mp_client.get("/api/auth/me", headers=header_alt)
            self.assertEqual(r_me_alt.status_code, 200)
            self.assertEqual(r_me_alt.json()["data"]["email"], "demo@linxiaodai.com")

            r_show = mp_client.get("/api/home/showcase?maxPrice=20", headers=bearer_headers)
            self.assertEqual(r_show.status_code, 200)
            self.assertTrue(r_show.json()["success"])
            self.assertIn("cards", r_show.json()["data"])

            r_feed = mp_client.get("/api/marketplace/feed?maxAfterCoupon=20&sortBy=cheapest", headers=bearer_headers)
            self.assertEqual(r_feed.status_code, 200)
            self.assertTrue(r_feed.json()["success"])
            self.assertIn("shops", r_feed.json()["data"])

            r_sav = mp_client.get("/api/user/savings-summary", headers=bearer_headers)
            self.assertEqual(r_sav.status_code, 200)
            self.assertTrue(r_sav.json()["success"])
            self.assertIn("totalSaved", r_sav.json()["data"])

            # 准备一家测试隔离演示门店，用于走通 /api/shops/{id}/addons、/api/orders/quote、/api/orders（不触碰真实美团）
            with app_mod.SessionLocal() as db:
                db.merge(
                    app_mod.Restaurant(
                        id="rest_mp_t24_demo", name="小程序联调测试小馆", description="Bearer 鉴权联调",
                        rating=4.8, rating_count=200, categories_json='["主食"]', address="测试商圈",
                        delivery_fee=0.0, min_order_amount=15.0, avg_delivery_time=20,
                        opening_hours="00:00-23:59", phone="", is_open=True, source_type="demo",
                    )
                )
                db.merge(
                    app_mod.MenuItem(
                        id="item_mp_t24_main", restaurant_id="rest_mp_t24_demo", name="招牌卤肉饭",
                        description="联调测试主食", price=16.0, original_price=19.0, box_fee=1.0,
                        category="主食", spice_level="none", ingredients_json="[]", allergens_json="[]",
                        tags_json='["主食"]', calories=520, sales_count=300, rating=4.8, stock=50, is_available=True,
                    )
                )
                db.merge(
                    app_mod.MenuItem(
                        id="item_mp_t24_side", restaurant_id="rest_mp_t24_demo", name="卤蛋加料",
                        description="联调凑单小食", price=3.0, box_fee=0.0, category="小吃",
                        spice_level="none", ingredients_json="[]", allergens_json="[]",
                        tags_json='["小吃"]', calories=90, sales_count=120, rating=4.7, stock=50, is_available=True,
                    )
                )
                db.commit()

            r_addons_alias = mp_client.get("/api/shops/rest_mp_t24_demo/addons?gap=3", headers=bearer_headers)
            self.assertEqual(r_addons_alias.status_code, 200)
            self.assertTrue(r_addons_alias.json()["success"])

            order_lines = [
                {
                    "menuItem": {"id": "item_mp_t24_main", "name": "招牌卤肉饭", "price": 16.0, "boxFee": 1.0},
                    "restaurant": {"id": "rest_mp_t24_demo", "name": "小程序联调测试小馆", "deliveryFee": 0.0},
                    "quantity": 1,
                }
            ]
            r_quote = mp_client.post("/api/orders/quote", json={"items": order_lines, "useCoupon": True}, headers=bearer_headers)
            self.assertEqual(r_quote.status_code, 200)
            self.assertTrue(r_quote.json()["data"]["canCheckout"])
            self.assertEqual(r_quote.json()["data"]["currentSubtotal"], 16.0)

            r_order = mp_client.post(
                "/api/orders",
                json={"items": order_lines, "address": "测试配送地址", "note": "小程序测试单"},
                headers=bearer_headers,
            )
            self.assertEqual(r_order.status_code, 201)
            created_order_id = r_order.json()["data"]["id"]
            self.assertTrue(bool(created_order_id))

            # 4. 仅凭 Bearer token 登出，登出后该 token 立即失效返回 401
            r_logout = mp_client.post("/api/auth/logout", headers=bearer_headers)
            self.assertEqual(r_logout.status_code, 200)
            self.assertEqual(mp_client.get("/api/auth/me", headers=bearer_headers).status_code, 401)
            self.assertEqual(mp_client.get("/api/auth/me", headers=header_alt).status_code, 401)
        finally:
            if created_order_id:
                with app_mod.SessionLocal() as db:
                    for model in (app_mod.OrderFulfillmentSnapshot, app_mod.OrderEvent, app_mod.OrderItem):
                        for row in db.scalars(app_mod.select(model).where(model.order_id == created_order_id)).all():
                            db.delete(row)
                    ord_obj = db.get(app_mod.Order, created_order_id)
                    if ord_obj:
                        db.delete(ord_obj)
                    db.commit()
            mp_client.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
