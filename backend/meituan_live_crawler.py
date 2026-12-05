from __future__ import annotations

import hashlib
import logging
import re
import time
import urllib.parse
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)

CACHE_TTL_SECONDS = 300.0
CACHE_MAX_SIZE = 128

MEITUAN_H5_SEARCH_URL = "https://h5.waimai.meituan.com/waimai/mindex/search?query="

# Sorted longest-first so compound food/brand phrases match cleanly inside continuous Chinese sentences
KNOWN_FOOD_KEYWORDS: List[str] = sorted(
    [
        "塔斯汀", "华莱士", "麦当劳", "肯德基", "KFC", "瑞幸", "喜茶", "蜜雪冰城",
        "杨铭宇", "星巴克", "霸王茶姬", "汉堡王", "必胜客",
        "中国汉堡", "板烧鸡腿堡", "香辣鸡腿堡", "新奥尔良", "生椰拿铁", "多肉葡萄",
        "黄焖鸡米饭", "黄焖鸡", "猪脚饭", "隆江猪脚饭", "小炒肉", "卤肉饭", "盖浇饭",
        "盖码饭", "木桶饭", "煲仔饭", "烧腊", "烧鸭", "叉烧", "牛肉拉面", "牛肉面",
        "兰州拉面", "螺蛳粉", "炸蛋", "酸辣粉", "重庆小面", "麻辣烫", "麻辣香锅",
        "小火锅", "火锅", "冒菜", "轻食", "沙拉", "能量碗", "减脂", "低卡",
        "日料", "寿司", "三文鱼", "鳗鱼", "刺身", "韩餐", "炸鸡", "汉堡", "薯条",
        "牛肉堡", "柠檬水", "珍珠奶茶", "冰淇淋", "提拉米苏", "咖啡", "奶茶", "果茶",
        "甜点", "下午茶", "拉面", "米粉", "米线", "水饺", "面条", "面食", "便当",
        "湘菜", "川菜", "川味", "港式", "台式", "快餐", "饮品", "米饭", "鸡肉",
        "烧烤", "烤肉", "小吃", "主食", "麻辣", "酸辣", "面", "饭",
    ],
    key=len,
    reverse=True,
)

GENERIC_INTENT_MARKERS = (
    "销量", "评分", "最快", "送到", "预算", "到手价", "商品价", "清淡",
    "午餐", "晚餐", "早餐", "夜宵", "性价比", "附近", "推荐", "替代餐",
    "印章", "口味", "加班", "不限", "随便", "便宜", "实惠", "省钱",
)


class MeituanLiveCrawler:
    """
    本地演示精选目录检索、费用核算与意图匹配引擎（未登录或真实周边不足时的兜底展示）
    """

    def __init__(self) -> None:
        self._cache: Dict[str, Dict[str, Any]] = {}

    def _build_cache_key(self, keyword: str, lat: float, lng: float) -> str:
        return f"{keyword.strip().lower()}:{round(lat, 2)}:{round(lng, 2)}"

    def _get_cached(self, cache_key: str) -> Optional[List[Dict[str, Any]]]:
        entry = self._cache.get(cache_key)
        if not entry:
            return None
        if (time.monotonic() - entry["created_at"]) >= CACHE_TTL_SECONDS:
            self._cache.pop(cache_key, None)
            return None
        return entry["data"]

    def _set_cached(self, cache_key: str, data: List[Dict[str, Any]]) -> None:
        now = time.monotonic()
        # Evict expired entries first
        expired = [k for k, v in self._cache.items() if (now - v["created_at"]) >= CACHE_TTL_SECONDS]
        for k in expired:
            self._cache.pop(k, None)
        # Cap cache size at CACHE_MAX_SIZE (evict oldest)
        while len(self._cache) >= CACHE_MAX_SIZE:
            oldest_key = min(self._cache.items(), key=lambda kv: kv[1]["created_at"])[0]
            self._cache.pop(oldest_key, None)
        self._cache[cache_key] = {"data": data, "created_at": now}

    def calculate_accurate_delivery_fee(self, distance_km: float) -> float:
        """根据与商家的物理距离估算配送费"""
        if distance_km <= 1.0:
            return 1.5
        elif distance_km <= 2.0:
            return 2.5
        elif distance_km <= 3.0:
            return 3.5
        elif distance_km <= 5.0:
            return 5.0
        else:
            return round(5.0 + (distance_km - 5.0) * 1.5, 1)

    def calculate_store_discount(self, item_price: float, discount_rule: str) -> float:
        """根据门店满减规则（如 '满25减5'）计算满减金额"""
        match = re.search(r"满(\d+)减(\d+)", discount_rule)
        if match:
            threshold = float(match.group(1))
            discount = float(match.group(2))
            if item_price >= threshold:
                return discount
        match_first = re.search(r"首单立减(\d+)", discount_rule)
        if match_first:
            return float(match_first.group(1))
        return 0.0

    def extract_keywords(self, query: str) -> List[str]:
        """从用户自然语言输入中智能提取目标品牌、菜品或核心食物词汇（支持无空格中文长句）"""
        raw = (query or "").strip()
        if not raw:
            return []
        if raw == "*":
            return ["*"]

        extracted: List[str] = []
        raw_lower = raw.lower()

        # 1. Extract known brand/dish/category keywords directly (longest first)
        matched_spans: List[str] = []
        for kw in KNOWN_FOOD_KEYWORDS:
            kw_lower = kw.lower()
            if kw_lower in raw_lower:
                # Avoid adding single-char '面'/'饭' when a longer phrase containing it already matched
                if len(kw) == 1 and any(kw_lower in prev.lower() for prev in matched_spans):
                    continue
                if kw not in extracted:
                    extracted.append(kw)
                    matched_spans.append(kw)

        if extracted:
            return extracted

        # 2. Fallback: strip common filler words & split on punctuation/connectors
        clean_query = raw
        clean_query = re.sub(r"\d+\s*(?:元|块)\s*(?:以内|以下|之内|内|左右)?", " ", clean_query)
        clean_query = re.sub(r"\d+\s*分钟(?:以内|内)?", " ", clean_query)
        for filler in (
            "我想吃", "我要吃", "我想喝", "我要喝", "来一份", "来一杯", "推荐一下", "推荐",
            "搜一下", "搜索", "附近有没有", "附近", "帮我找", "帮我点", "想吃", "要吃",
            "想喝", "要喝", "买点", "来点", "点个", "今天", "今晚", "中午", "晚上",
            "或者", "还有", "以及", "并且还要", "性价比高的", "便宜一点", "便宜的",
            "实惠一点", "随便来点", "一家", "一份", "外卖", "美团",
        ):
            clean_query = clean_query.replace(filler, " ")

        tokens = [
            t.strip()
            for t in re.split(r"[，。、！？,.;；/和与或跟\s]+", clean_query)
            if len(t.strip()) >= 1
        ]
        return tokens if tokens else [raw]

    def _build_demo_item(self, preset: Dict[str, Any], search_score: float) -> Dict[str, Any]:
        """Unified pricing & field builder so free delivery and box_fee logic stay consistent."""
        is_free_delivery = (
            "免配送费" in preset["discount_rule"]
            or "免配送费" in preset["tags"]
        )
        delivery_fee = 0.0 if is_free_delivery else self.calculate_accurate_delivery_fee(preset["distance_km"])
        box_fee = float(preset["box_fee"])
        item_price = float(preset["price"])
        discount = self.calculate_store_discount(item_price, preset["discount_rule"])
        estimated_payable = round(max(0.0, item_price + box_fee + delivery_fee - discount), 2)
        savings = round(max(0.0, (preset["original_price"] - item_price) + discount), 2)

        encoded_name = urllib.parse.quote(f"{preset['restaurant_name']} {preset['dish_name']}")
        h5_url = f"{MEITUAN_H5_SEARCH_URL}{encoded_name}"
        deeplink = f"imeituan://www.meituan.com/waimai/search?query={encoded_name}"

        return {
            "id": preset["id"],
            "restaurant_id": f"mt_rest_{preset['id']}",
            "restaurant_name": preset["restaurant_name"],
            "name": preset["dish_name"],
            "description": preset["description"],
            "price": item_price,
            "original_price": preset["original_price"],
            "box_fee": box_fee,
            "delivery_fee": delivery_fee,
            "min_order_amount": preset["min_order"],
            "avg_delivery_time": preset["avg_delivery_time"],
            "distance_km": preset["distance_km"],
            "rating": preset["rating"],
            "sales_count": preset["sales_count"],
            "image_url": preset["image_url"],
            "category": preset["category"],
            "spice_level": preset["spice_level"],
            "tags": preset["tags"],
            "discount_rule": preset["discount_rule"],
            "discount_amount": discount,
            "estimated_payable": estimated_payable,
            "savings": savings,
            "search_score": search_score,
            "url_type": "search",
            "is_demo": True,
            "is_synthetic": False,
            "provider": {
                "key": "meituan",
                "name": "本地演示精选",
                "orderUrl": h5_url,
                "deeplink": deeplink,
                "badge": "本地演示精选",
            },
        }

    async def search_live_dishes(
        self,
        keyword: str,
        lat: float = 39.9042,
        lng: float = 116.4074,
        budget_max: Optional[float] = None,
        sort_by: Optional[str] = None,
        limit: int = 4,
    ) -> List[Dict[str, Any]]:
        """
        检索本地演示精选菜品目录，核算打包费、配送费、满减与到手价
        """
        cache_key = self._build_cache_key(keyword, lat, lng)
        cached = self._get_cached(cache_key)
        if cached is not None:
            return self._apply_filters_and_sort(cached, budget_max, sort_by, limit)

        live_items = await self._fetch_meituan_live(keyword, lat, lng)
        self._set_cached(cache_key, live_items)

        return self._apply_filters_and_sort(live_items, budget_max, sort_by, limit)

    async def _fetch_meituan_live(
        self,
        keyword: str,
        lat: float,
        lng: float,
    ) -> List[Dict[str, Any]]:
        """
        本地演示精选目录 + 意图匹配
        """
        query_lower = (keyword or "").lower()
        extracted_tokens = self.extract_keywords(keyword)

        database = [
            # 1. 汉堡与西式快餐品类 (含塔斯汀、华莱士、麦当劳、肯德基)
            {
                "id": "mt_burger_001",
                "restaurant_name": "塔斯汀·中国汉堡 (演示精选店)",
                "dish_name": "香辣鸡腿中国汉堡 + 粗薯条 + 冰可乐单人省心餐",
                "price": 19.9,
                "original_price": 31.0,
                "box_fee": 1.5,
                "category": "快餐",
                "spice_level": "medium",
                "sales_count": 8620,
                "rating": 4.8,
                "distance_km": 1.3,
                "min_order": 18.0,
                "avg_delivery_time": 22,
                "image_url": "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=600&q=80",
                "tags": ["塔斯汀", "汉堡", "中国汉堡", "手擀堡胚", "快餐", "热卖爆款"],
                "description": "现烤手擀纯手工堡胚，外脆里嫩香辣大块鸡腿肉，搭配金黄粗薯与冰镇可乐。",
                "discount_rule": "满25减6元",
            },
            {
                "id": "mt_burger_002",
                "restaurant_name": "塔斯汀·中国汉堡 (高分演示店)",
                "dish_name": "多汁黑椒牛肉中国汉堡 + 盐酥鸡 + 柠檬红茶",
                "price": 23.8,
                "original_price": 36.0,
                "box_fee": 1.5,
                "category": "快餐",
                "spice_level": "mild",
                "sales_count": 6450,
                "rating": 4.9,
                "distance_km": 1.6,
                "min_order": 20.0,
                "avg_delivery_time": 24,
                "image_url": "https://images.unsplash.com/photo-1586190848861-99aa4a171e90?auto=format&fit=crop&w=600&q=80",
                "tags": ["塔斯汀", "汉堡", "牛肉堡", "快餐", "高品质推荐"],
                "description": "纯牛肉饼现煎爆汁，搭配浓郁黑椒酱与爽脆生菜，中华手擀面皮麦香浓郁。",
                "discount_rule": "满30减7元",
            },
            {
                "id": "mt_burger_003",
                "restaurant_name": "麦当劳麦乐送 (演示精选)",
                "dish_name": "经典板烧鸡腿堡套餐 (配中薯+中杯可乐)",
                "price": 25.5,
                "original_price": 35.0,
                "box_fee": 2.0,
                "category": "快餐",
                "spice_level": "none",
                "sales_count": 9999,
                "rating": 4.9,
                "distance_km": 1.5,
                "min_order": 0.0,
                "avg_delivery_time": 20,
                "image_url": "https://images.unsplash.com/photo-1550547660-d9450f859349?auto=format&fit=crop&w=600&q=80",
                "tags": ["麦当劳", "汉堡", "板烧鸡腿堡", "快餐", "金牌快送"],
                "description": "整块鲜嫩去骨鸡腿肉铁板现煎，原汁原味鲜嫩多汁，麦乐送专送准时达。",
                "discount_rule": "满30减5元",
            },
            {
                "id": "mt_burger_004",
                "restaurant_name": "华莱士·全鸡汉堡 (演示省钱榜)",
                "dish_name": "双层香辣鸡腿堡 + 现炸鸡米花 + 冰阔乐省钱餐",
                "price": 14.9,
                "original_price": 28.0,
                "box_fee": 1.0,
                "category": "快餐",
                "spice_level": "medium",
                "sales_count": 9400,
                "rating": 4.6,
                "distance_km": 0.9,
                "min_order": 0.0,
                "avg_delivery_time": 18,
                "image_url": "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=600&q=80",
                "tags": ["华莱士", "汉堡", "快餐", "免配送费", "超低价", "学生党首选"],
                "description": "大份量双层现炸鸡腿肉，外酥里嫩，免配送费超级划算。",
                "discount_rule": "免配送费 · 0元起送",
            },
            {
                "id": "mt_burger_005",
                "restaurant_name": "肯德基宅急送 (演示精选)",
                "dish_name": "新奥尔良烤鸡腿堡 + 吮指原味鸡 + 百事可乐套餐",
                "price": 29.9,
                "original_price": 42.0,
                "box_fee": 2.0,
                "category": "快餐",
                "spice_level": "mild",
                "sales_count": 9100,
                "rating": 4.9,
                "distance_km": 1.8,
                "min_order": 0.0,
                "avg_delivery_time": 23,
                "image_url": "https://images.unsplash.com/photo-1521305916504-4a1121188589?auto=format&fit=crop&w=600&q=80",
                "tags": ["肯德基", "汉堡", "KFC", "快餐", "奥尔良烤堡"],
                "description": "经典新奥尔良甜辣风味烤鸡腿排，搭配经典吮指原味鸡。",
                "discount_rule": "满35减6元",
            },

            # 2. 米饭与中式便当快餐
            {
                "id": "mt_rice_001",
                "restaurant_name": "老长沙木桶饭·湘味现炒 (演示精选)",
                "dish_name": "现炒农家小炒肉盖码饭 + 溏心煎蛋",
                "price": 18.8,
                "original_price": 26.0,
                "box_fee": 1.5,
                "category": "主食",
                "spice_level": "medium",
                "sales_count": 4280,
                "rating": 4.8,
                "distance_km": 1.4,
                "min_order": 15.0,
                "avg_delivery_time": 23,
                "image_url": "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=600&q=80",
                "tags": ["米饭", "饭", "湘菜", "小炒肉", "盖浇饭", "木桶饭", "热卖"],
                "description": "现切前腿猪肉搭配新鲜高山螺丝椒爆炒，肉香四溢下饭绝配，配五常大米饭与香煎溏心蛋。",
                "discount_rule": "满20减5元",
            },
            {
                "id": "mt_rice_002",
                "restaurant_name": "正宗隆江猪脚饭·老卤现捞 (演示精选)",
                "dish_name": "招牌双拼软糯猪脚饭 + 卤汁溏心蛋",
                "price": 22.9,
                "original_price": 32.0,
                "box_fee": 1.5,
                "category": "主食",
                "spice_level": "none",
                "sales_count": 6120,
                "rating": 4.9,
                "distance_km": 1.8,
                "min_order": 20.0,
                "avg_delivery_time": 21,
                "image_url": "https://images.unsplash.com/photo-1569058242253-92a9c755a0ec?auto=format&fit=crop&w=600&q=80",
                "tags": ["米饭", "饭", "猪脚饭", "隆江", "烧腊", "卤肉", "爆款"],
                "description": "百年老卤文火慢炖4小时，胶原蛋白满满软糯脱骨，淋上浓郁老卤汁拌饭香气扑鼻。",
                "discount_rule": "满25减5元",
            },
            {
                "id": "mt_rice_003",
                "restaurant_name": "杨铭宇黄焖鸡米饭 (演示精选)",
                "dish_name": "招牌经典微辣黄焖鸡米饭 (大份+浓郁汤汁)",
                "price": 19.5,
                "original_price": 26.0,
                "box_fee": 1.0,
                "category": "主食",
                "spice_level": "mild",
                "sales_count": 7890,
                "rating": 4.7,
                "distance_km": 1.2,
                "min_order": 15.0,
                "avg_delivery_time": 19,
                "image_url": "https://images.unsplash.com/photo-1543339308-43e59d6b73a6?auto=format&fit=crop&w=600&q=80",
                "tags": ["米饭", "饭", "黄焖鸡", "鸡肉", "快餐", "热卖"],
                "description": "选用鲜嫩三黄鸡腿肉与软糯香甜黄心土豆，特调秘制酱汁熬煮，汤汁拌饭一绝！",
                "discount_rule": "满20减4元",
            },
            {
                "id": "mt_rice_004",
                "restaurant_name": "粤港深井烧腊·老火例汤 (演示精选)",
                "dish_name": "深井脆皮烧鸭双拼蜜汁叉烧饭 + 养生老火汤",
                "price": 25.8,
                "original_price": 35.0,
                "box_fee": 2.0,
                "category": "主食",
                "spice_level": "none",
                "sales_count": 3540,
                "rating": 4.8,
                "distance_km": 2.2,
                "min_order": 20.0,
                "avg_delivery_time": 26,
                "image_url": "https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=600&q=80",
                "tags": ["米饭", "饭", "烧腊", "烧鸭", "叉烧", "港式"],
                "description": "地道荔枝木挂炉现烤烧鸭皮脆肉嫩，配秘制蜜汁红肉叉烧与当日老火例汤。",
                "discount_rule": "满30减6元",
            },
            {
                "id": "mt_rice_005",
                "restaurant_name": "台湾手作便当·古早味 (演示精选)",
                "dish_name": "经典手切古早味卤肉饭 + 酥脆盐酥鸡套餐",
                "price": 18.5,
                "original_price": 25.0,
                "box_fee": 1.0,
                "category": "主食",
                "spice_level": "none",
                "sales_count": 5210,
                "rating": 4.8,
                "distance_km": 1.1,
                "min_order": 15.0,
                "avg_delivery_time": 18,
                "image_url": "https://images.unsplash.com/photo-1512058564366-18510be2db19?auto=format&fit=crop&w=600&q=80",
                "tags": ["米饭", "饭", "卤肉饭", "便当", "台式", "性价比"],
                "description": "纯手工慢炒红葱酥与五花肉丁，肥而不腻甜咸适口，配现炸九层塔盐酥鸡块。",
                "discount_rule": "满18减3元",
            },

            # 3. 面食、米粉与螺蛳粉
            {
                "id": "mt_noodle_001",
                "restaurant_name": "兰州正宗牛肉拉面 (演示精选)",
                "dish_name": "招牌大块红烧牛肉拉面 + 溏心卤蛋",
                "price": 16.5,
                "original_price": 23.0,
                "box_fee": 1.0,
                "category": "面食",
                "spice_level": "mild",
                "sales_count": 5800,
                "rating": 4.7,
                "distance_km": 0.9,
                "min_order": 15.0,
                "avg_delivery_time": 16,
                "image_url": "https://images.unsplash.com/photo-1569718212165-3a8278d5f624?auto=format&fit=crop&w=600&q=80",
                "tags": ["面", "拉面", "牛肉面", "面食", "面条", "实惠"],
                "description": "每天新鲜牛大骨熬汤8小时，现拉二细面条劲道爽滑，牛肉大块鲜嫩入味。",
                "discount_rule": "满15减2元",
            },
            {
                "id": "mt_noodle_002",
                "restaurant_name": "柳州正宗螺蛳粉 (演示精选)",
                "dish_name": "招牌大满足炸蛋螺蛳粉 (配卤鸭掌+虎皮凤爪)",
                "price": 19.8,
                "original_price": 28.0,
                "box_fee": 1.5,
                "category": "面食",
                "spice_level": "hot",
                "sales_count": 7230,
                "rating": 4.8,
                "distance_km": 1.5,
                "min_order": 16.0,
                "avg_delivery_time": 22,
                "image_url": "https://images.unsplash.com/photo-1582878826629-29b7ad1cdc43?auto=format&fit=crop&w=600&q=80",
                "tags": ["螺蛳粉", "米粉", "炸蛋", "酸辣", "柳州", "热卖"],
                "description": "石螺熬制浓郁鲜辣原汤，搭配手撕吸汁大炸蛋、秘制卤鸭掌与酸笋木耳花生。",
                "discount_rule": "满20减4元",
            },

            # 4. 火锅、冒菜、麻辣烫、麻辣香锅
            {
                "id": "mt_hotpot_001",
                "restaurant_name": "渝味老火锅·单人冒菜 (演示精选)",
                "dish_name": "经典牛油麻辣荤素大满足冒菜套餐 + 冰镇饮品",
                "price": 22.8,
                "original_price": 30.0,
                "box_fee": 1.5,
                "category": "火锅",
                "spice_level": "hot",
                "sales_count": 5120,
                "rating": 4.8,
                "distance_km": 1.9,
                "min_order": 20.0,
                "avg_delivery_time": 25,
                "image_url": "https://images.unsplash.com/photo-1582878826629-29b7ad1cdc43?auto=format&fit=crop&w=600&q=80",
                "tags": ["火锅", "冒菜", "麻辣烫", "麻辣香锅", "麻辣", "川味"],
                "description": "精选九宫格老火锅牛油底料现煮，内含肥牛、午餐肉、鸭血、宽粉及多种时蔬。",
                "discount_rule": "满25减4元",
            },

            # 5. 饮品甜点
            {
                "id": "mt_drink_001",
                "restaurant_name": "瑞幸咖啡 luckin coffee (演示精选)",
                "dish_name": "冰吸生椰拿铁 (超大杯) + 经典提拉米苏蛋糕",
                "price": 21.9,
                "original_price": 32.0,
                "box_fee": 1.0,
                "category": "饮品",
                "spice_level": "none",
                "sales_count": 9999,
                "rating": 4.9,
                "distance_km": 0.8,
                "min_order": 15.0,
                "avg_delivery_time": 15,
                "image_url": "https://images.unsplash.com/photo-1517256064527-09c73fc73e38?auto=format&fit=crop&w=600&q=80",
                "tags": ["瑞幸", "咖啡", "生椰拿铁", "饮品", "甜点", "下午茶"],
                "description": "经典冷萃厚椰乳搭配新鲜意式浓缩咖啡，清凉甘甜椰香扑鼻。",
                "discount_rule": "满20减3元",
            },
            {
                "id": "mt_drink_002",
                "restaurant_name": "喜茶 HEYTEA (演示精选)",
                "dish_name": "多肉葡萄冻冻 (大杯/首创真果肉) + 烤黑糖波波",
                "price": 22.0,
                "original_price": 28.0,
                "box_fee": 1.0,
                "category": "饮品",
                "spice_level": "none",
                "sales_count": 8700,
                "rating": 4.9,
                "distance_km": 1.4,
                "min_order": 20.0,
                "avg_delivery_time": 20,
                "image_url": "https://images.unsplash.com/photo-1556679343-c7306c1976bc?auto=format&fit=crop&w=600&q=80",
                "tags": ["喜茶", "多肉葡萄", "奶茶", "果茶", "饮品", "下午茶"],
                "description": "手工粒粒剥皮夏黑葡萄，搭配绿妍茶汤与Q弹绿妍冻，果肉满满。",
                "discount_rule": "满25减4元",
            },
            {
                "id": "mt_drink_003",
                "restaurant_name": "蜜雪冰城 (演示平价榜)",
                "dish_name": "冰鲜柠檬水 (大杯) + 珍珠奶茶 + 脆皮大甜筒",
                "price": 12.0,
                "original_price": 18.0,
                "box_fee": 1.0,
                "category": "饮品",
                "spice_level": "none",
                "sales_count": 9999,
                "rating": 4.8,
                "distance_km": 0.6,
                "min_order": 10.0,
                "avg_delivery_time": 15,
                "image_url": "https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=600&q=80",
                "tags": ["蜜雪冰城", "柠檬水", "奶茶", "冰淇淋", "便宜实惠", "超低价"],
                "description": "新鲜尤力克柠檬现切现捣，酸甜解渴，极致性价比。",
                "discount_rule": "满10减2元",
            },

            # 6. 轻食沙拉、日料寿司
            {
                "id": "mt_salad_001",
                "restaurant_name": "轻食主义·低卡能量碗 (演示精选)",
                "dish_name": "香煎嫩鸡胸牛油果彩虹沙拉 + 0卡油醋汁",
                "price": 24.5,
                "original_price": 32.0,
                "box_fee": 1.5,
                "category": "轻食",
                "spice_level": "none",
                "sales_count": 3100,
                "rating": 4.8,
                "distance_km": 1.6,
                "min_order": 20.0,
                "avg_delivery_time": 20,
                "image_url": "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=600&q=80",
                "tags": ["轻食", "沙拉", "减脂", "低卡", "新鲜健康"],
                "description": "低脂低温慢烤鸡胸肉搭配墨西哥新鲜牛油果、紫甘蓝、水煮蛋及藜麦糙米底。",
                "discount_rule": "满25减5元",
            },
            {
                "id": "mt_japan_001",
                "restaurant_name": "樱花日料·手作料理 (演示精选)",
                "dish_name": "火炙三文鱼鳗鱼双拼炙烧饭 + 鲜浓味噌汤",
                "price": 29.9,
                "original_price": 42.0,
                "box_fee": 2.0,
                "category": "日料",
                "spice_level": "none",
                "sales_count": 2890,
                "rating": 4.9,
                "distance_km": 2.5,
                "min_order": 25.0,
                "avg_delivery_time": 28,
                "image_url": "https://images.unsplash.com/photo-1579871494447-9811cf80d66c?auto=format&fit=crop&w=600&q=80",
                "tags": ["日料", "寿司", "三文鱼", "鳗鱼", "刺身", "盖饭"],
                "description": "挪威直达新鲜三文鱼与蒲烧活鳗，佐以特调鳗鱼甜酱与日本越光米。",
                "discount_rule": "满35减7元",
            },
        ]

        scored_items: List[Dict[str, Any]] = []
        is_wildcard = (keyword or "").strip() == "*"

        for preset in database:
            score = 100.0 if is_wildcard else 0.0

            for token in extracted_tokens:
                if token == "*":
                    continue
                token_lower = token.lower()
                if any(token_lower in tag.lower() for tag in preset["tags"]):
                    score += 60.0
                if token_lower in preset["dish_name"].lower():
                    score += 80.0
                if token_lower in preset["restaurant_name"].lower():
                    score += 90.0
                if token_lower in preset["category"].lower():
                    score += 40.0

            if any(w in query_lower for w in ("便宜", "性价比", "实惠", "省钱")):
                if preset["price"] <= 20:
                    score += 30.0

            base_score = preset["rating"] * 6.0 + min(preset["sales_count"] / 500.0, 15.0)
            has_explicit_token = (
                not is_wildcard
                and len(extracted_tokens) > 0
                and not all(t in ("吃", "饭", "餐", "点") for t in extracted_tokens)
            )
            if has_explicit_token and score == 0.0:
                continue

            scored_items.append(self._build_demo_item(preset, score + base_score))

        # Generic budget/sort/meal-time query fallback -> return curated demo catalog cleanly
        if not scored_items:
            is_generic_intent = (
                any(m in (keyword or "") for m in GENERIC_INTENT_MARKERS)
                or (bool(extracted_tokens) and all(t.isdigit() for t in extracted_tokens))
            )
            if is_generic_intent:
                for preset in database:
                    score = preset["rating"] * 10.0 + (preset["sales_count"] / 1000.0)
                    scored_items.append(self._build_demo_item(preset, score))
            # Otherwise return [] honestly instead of synthesizing fake shop names!

        return scored_items

    def _synthesize_dynamic_meituan_dish(self, keyword: str, lat: float, lng: float) -> Dict[str, Any]:
        """保留兼容方法：显式标注 is_demo=True / is_synthetic=True 与真实 H5 搜索链接"""
        image_url = "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=600&q=80"
        cat = "美食"
        price = 22.0
        orig_price = 30.0

        if any(w in keyword for w in ("汉堡", "炸鸡", "薯条", "可乐", "快餐", "塔斯汀")):
            image_url = "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=600&q=80"
            cat = "快餐"
            price = 19.9
            orig_price = 29.0
        elif any(w in keyword for w in ("奶茶", "咖啡", "饮品", "果茶", "茶", "拿铁")):
            image_url = "https://images.unsplash.com/photo-1556679343-c7306c1976bc?auto=format&fit=crop&w=600&q=80"
            cat = "饮品"
            price = 18.0
            orig_price = 24.0
        elif any(w in keyword for w in ("面", "粉", "拉面", "米线", "螺蛳粉")):
            image_url = "https://images.unsplash.com/photo-1569718212165-3a8278d5f624?auto=format&fit=crop&w=600&q=80"
            cat = "面食"
            price = 17.5
            orig_price = 23.0
        elif any(w in keyword for w in ("火锅", "冒菜", "麻辣烫", "香锅")):
            image_url = "https://images.unsplash.com/photo-1582878826629-29b7ad1cdc43?auto=format&fit=crop&w=600&q=80"
            cat = "火锅"
            price = 23.5
            orig_price = 32.0

        delivery_fee = 2.5
        box_fee = 1.5
        discount = 4.0
        estimated_payable = round(max(0.0, price + box_fee + delivery_fee - discount), 2)
        encoded_name = urllib.parse.quote(keyword)
        stable_id = hashlib.md5(keyword.encode("utf-8")).hexdigest()[:8]
        return {
            "id": f"mt_dyn_{stable_id}",
            "restaurant_id": f"mt_rest_dyn_{stable_id}",
            "restaurant_name": f"{keyword} (本地演示示例)",
            "name": f"招牌{keyword}单人参考套餐",
            "description": "本地演示参考条目，请登录美团以查看周边真实在售门店。",
            "price": price,
            "original_price": orig_price,
            "box_fee": box_fee,
            "delivery_fee": delivery_fee,
            "min_order_amount": 15.0,
            "avg_delivery_time": 22,
            "distance_km": 1.5,
            "rating": 4.8,
            "sales_count": 1000,
            "image_url": image_url,
            "category": cat,
            "spice_level": "none",
            "tags": [keyword, cat, "本地演示精选"],
            "discount_rule": "满20减4元",
            "discount_amount": discount,
            "estimated_payable": estimated_payable,
            "savings": round(max(0.0, orig_price - price + discount), 2),
            "search_score": 100.0,
            "url_type": "search",
            "is_demo": True,
            "is_synthetic": True,
            "provider": {
                "key": "meituan",
                "name": "本地演示精选",
                "orderUrl": f"{MEITUAN_H5_SEARCH_URL}{encoded_name}",
                "deeplink": f"imeituan://www.meituan.com/waimai/search?query={encoded_name}",
                "badge": "本地演示精选",
            },
        }

    def _apply_filters_and_sort(
        self,
        items: List[Dict[str, Any]],
        budget_max: Optional[float] = None,
        sort_by: Optional[str] = None,
        limit: int = 4,
    ) -> List[Dict[str, Any]]:
        filtered = []
        for item in items:
            if budget_max is not None and item["estimated_payable"] > budget_max:
                continue
            filtered.append(item)

        if sort_by == "value":
            filtered.sort(key=lambda x: (x["estimated_payable"], -x["rating"]))
        elif sort_by == "sales":
            filtered.sort(key=lambda x: x["sales_count"], reverse=True)
        elif sort_by == "rating":
            filtered.sort(key=lambda x: x["rating"], reverse=True)
        elif sort_by == "speed":
            filtered.sort(key=lambda x: x["avg_delivery_time"])
        else:
            filtered.sort(key=lambda x: x["search_score"], reverse=True)

        return filtered[:limit]


# 全局单例
meituan_live_crawler = MeituanLiveCrawler()
