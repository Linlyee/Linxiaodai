import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion, useAnimate, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock3,
  ExternalLink,
  Flame,
  Loader2,
  Minus,
  Navigation,
  Package,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Star,
  Store,
  TicketPercent,
  Trash2,
  X,
} from 'lucide-react';
import { api, AUTH_EXPIRED_EVENT, humanizeErrorMessage, type ShopMenuResponse } from '../../api';
import type {
  ApiResponse,
  BestShopCoupon,
  CartItem,
  DiscountTier,
  MeituanCoupon,
  MeituanOpenTarget,
  MenuItem,
  Restaurant,
  ShopAddonSuggestion,
  SpecSelection,
} from '../../types';
import { formatMoney } from '../constants';
import { DishImage } from '../illustrations';
import {
  EXPO_OUT,
  SHEET_TRANSITION,
  SPRING_DELIGHT,
  SPRING_SMOOTH,
  SPRING_SNAPPY,
  staggerDelay,
} from '../motion';
import {
  CollapsePresence,
  QuantityMorphControl,
  RollingNumber,
  useFlyToBag,
  useFlyToBagTarget,
} from '../motionPrimitives';
import {
  EmptyState,
  TactileButton,
  useEscapeStack,
  useFocusTrap,
  useHasHover,
} from '../primitives';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '';

/**
 * 带 AbortSignal 支持的门店菜单拉取：切换门店、重复刷新或关闭抽屉时立刻取消在途旧请求。
 */
async function fetchShopMenuWithAbort(
  restaurantId: string,
  forceRefresh: boolean,
  externalSignal: AbortSignal,
): Promise<ShopMenuResponse> {
  if (externalSignal.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
  const query = forceRefresh ? '?refresh=true' : '';
  const path = `/api/meituan/shop/${encodeURIComponent(restaurantId)}/menu${query}`;
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal.reason);
  };
  externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  const timeoutId = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Request timed out', 'AbortError'));
  }, 60000);

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
    });
  } catch (reason) {
    if (!timedOut && externalSignal.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (timedOut) {
      throw new Error('美团直连响应超时，请稍后重试或检查美团窗口是否需要完成验证');
    }
    throw new Error(
      isOffline ? '当前网络不可用，已为你保留现有内容' : '暂时无法连接服务，请稍后重试',
    );
  } finally {
    globalThis.clearTimeout(timeoutId);
    externalSignal.removeEventListener('abort', onExternalAbort);
  }

  if (response.status === 401 && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));
  }

  let payload: ApiResponse<ShopMenuResponse>;
  try {
    payload = (await response.json()) as ApiResponse<ShopMenuResponse>;
  } catch {
    throw new Error('服务返回异常，请稍后重试');
  }
  if (!response.ok || !payload.success) {
    throw new Error(humanizeErrorMessage(payload.error || '加载门店菜单失败，请稍后重试'));
  }
  return payload.data;
}

function extractAttrValueText(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim();
  if (raw && typeof raw === 'object' && 'value' in raw) {
    const val = (raw as { value?: unknown }).value;
    if (typeof val === 'string') return val.trim();
    if (val != null) return String(val).trim();
  }
  return '';
}

function getDeduplicatedAttrGroups(item: MenuItem | null): NonNullable<MenuItem['specs']>['attrs'] {
  if (!Array.isArray(item?.specs?.attrs) || item.specs.attrs.length === 0) return [];
  const skus = Array.isArray(item.specs.skus) ? item.specs.skus : [];
  const skuTexts = skus
    .map(s => (typeof s?.spec === 'string' ? s.spec : '').trim().toLowerCase().replace(/\s+/g, ''))
    .filter(Boolean);
  const skuPortionRe = /(份量|分量|规格|数量|大小|杯型|串数|重量|尺寸)/;

  const normalizedGroups: NonNullable<MenuItem['specs']>['attrs'] = [];
  for (const rawGroup of item.specs.attrs) {
    if (!rawGroup || typeof rawGroup !== 'object') continue;
    const groupName = typeof rawGroup.name === 'string' ? rawGroup.name.trim() : '';
    const rawValues = Array.isArray(rawGroup.values) ? rawGroup.values : [];
    const normalizedValues: Array<{ id: string; value: string }> = [];
    const seenVal = new Set<string>();
    for (let idx = 0; idx < rawValues.length; idx += 1) {
      const entry = rawValues[idx] as unknown;
      const text = extractAttrValueText(entry);
      if (!text || seenVal.has(text)) continue;
      seenVal.add(text);
      const id =
        entry && typeof entry === 'object' && 'id' in entry && typeof (entry as { id?: unknown }).id === 'string' && (entry as { id: string }).id
          ? (entry as { id: string }).id
          : `${groupName || 'attr'}-${idx}-${text}`;
      normalizedValues.push({ id, value: text });
    }
    if (normalizedValues.length === 0) continue;

    if (skuTexts.length > 0) {
      const vals = normalizedValues.map(v => v.value.toLowerCase().replace(/\s+/g, ''));
      const overlapCount = vals.filter(val =>
        skuTexts.some(skuText => skuText === val || skuText.includes(val) || val.includes(skuText)),
      ).length;
      if (
        skuPortionRe.test(groupName) &&
        overlapCount > 0 &&
        overlapCount >= Math.ceil(vals.length * 0.5)
      ) {
        continue;
      }
      if (vals.length === 1 && overlapCount === 1) {
        continue;
      }
    }

    normalizedGroups.push({
      name: groupName || '口味',
      values: normalizedValues,
    });
  }
  return normalizedGroups;
}

function hasSelectableSpecs(item: MenuItem): boolean {
  return (item.specs?.skus?.length ?? 0) > 1 || getDeduplicatedAttrGroups(item).length > 0;
}

function buildDefaultSpecSelection(item: MenuItem): SpecSelection | undefined {
  if (!hasSelectableSpecs(item)) return undefined;
  const skus = item.specs?.skus || [];
  const attrs = getDeduplicatedAttrGroups(item);
  const defaultSku = skus.find(sku => sku.stock !== 0) || skus[0] || null;
  const parts: string[] = [];
  const skuText = (defaultSku?.spec || '').trim();
  if (
    skuText &&
    (skus.length > 1 || (attrs.length === 0 && !/^(默认|标准|常规)$/.test(skuText)))
  ) {
    parts.push(skuText);
  }
  for (const group of attrs) {
    const firstVal = (group.values?.[0]?.value || '').trim();
    if (firstVal && !parts.includes(firstVal)) {
      parts.push(firstVal);
    }
  }
  return {
    selectedSpec: parts.join(' · ') || undefined,
    selectedSkuId: defaultSku?.id || undefined,
    unitPrice: defaultSku?.price ?? item.price,
    boxFee: defaultSku?.boxFee ?? item.boxFee ?? 0,
  };
}

interface NormalizedAvoidTerm {
  raw: string;
  lower: string;
}

function normalizeAvoidTerms(rawTerms?: string[]): NormalizedAvoidTerm[] {
  if (!Array.isArray(rawTerms) || rawTerms.length === 0) return [];
  const seen = new Set<string>();
  const list: NormalizedAvoidTerm[] = [];
  for (const entry of rawTerms) {
    const cleaned = typeof entry === 'string' ? entry.trim() : '';
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    list.push({ raw: cleaned, lower });
  }
  return list;
}

function findMatchedAvoidTerms(item: MenuItem, terms: NormalizedAvoidTerm[]): string[] {
  if (terms.length === 0) return [];
  const haystack = [
    item.name || '',
    item.description || '',
    Array.isArray(item.ingredients) ? item.ingredients.join(' ') : '',
    Array.isArray(item.allergens) ? item.allergens.join(' ') : '',
  ]
    .join(' ')
    .toLowerCase();
  if (!haystack.trim()) return [];
  const hits: string[] = [];
  for (const term of terms) {
    if (haystack.includes(term.lower)) {
      hits.push(term.raw);
    }
  }
  return hits;
}

interface GoldenCouponTarget {
  title: string;
  amount: number;
  threshold: number;
  isExpiringSoon?: boolean;
  expireLabel?: string;
}

interface GoldenCouponComboPlan {
  mode: 'single' | 'combo';
  coupon: GoldenCouponTarget;
  items: MenuItem[];
  subtotal: number;
  couponDiscount: number;
  promoDiscount: number;
  afterCouponTotal: number;
  totalSavings: number;
  meetsMinOrder: boolean;
  minOrderGap: number;
}

function getCouponExpiringMeta(coupon: MeituanCoupon): {
  isExpiringSoon: boolean;
  expireLabel: string;
} {
  const anyCoupon = coupon as MeituanCoupon & {
    isExpiringSoon?: boolean;
    expiringSoon?: boolean;
    expireLabel?: string;
    hoursLeft?: number | null;
  };
  if (anyCoupon.isExpiringSoon || anyCoupon.expiringSoon) {
    return {
      isExpiringSoon: true,
      expireLabel: anyCoupon.expireLabel || '今天到期',
    };
  }
  if (
    typeof anyCoupon.hoursLeft === 'number' &&
    Number.isFinite(anyCoupon.hoursLeft) &&
    anyCoupon.hoursLeft >= 0 &&
    anyCoupon.hoursLeft <= 24
  ) {
    return {
      isExpiringSoon: true,
      expireLabel: anyCoupon.expireLabel || (anyCoupon.hoursLeft <= 6 ? '即将过期' : '今天到期'),
    };
  }
  const desc = (coupon.validTimeDesc || '').trim();
  if (!desc) return { isExpiringSoon: false, expireLabel: '' };
  if (/(今日到期|今天到期|今晚到期|仅限今日|今日有效|今天有效|当日有效|24小时内|将过期|剩\s*\d+\s*小时)/.test(desc)) {
    return { isExpiringSoon: true, expireLabel: '今天到期' };
  }
  const now = new Date();
  const endOfTomorrow = now.getTime() + 24 * 60 * 60 * 1000;
  // 提取区间末尾日期，例如 2026.12.01-2026.12.05 或 有效期至 2026.12.05
  const fullDates = Array.from(desc.matchAll(/(\d{4})[./-](\d{1,2})[./-](\d{1,2})/g));
  if (fullDates.length > 0) {
    const last = fullDates[fullDates.length - 1];
    const year = Number(last[1]);
    const month = Number(last[2]);
    const day = Number(last[3]);
    const endDate = new Date(year, month - 1, day, 23, 59, 59, 999);
    if (
      !Number.isNaN(endDate.getTime()) &&
      endDate.getTime() >= now.getTime() - 2 * 60 * 60 * 1000 &&
      endDate.getTime() <= endOfTomorrow
    ) {
      const sameDay =
        endDate.getFullYear() === now.getFullYear() &&
        endDate.getMonth() === now.getMonth() &&
        endDate.getDate() === now.getDate();
      return { isExpiringSoon: true, expireLabel: sameDay ? '今天到期' : '24h内到期' };
    }
  }
  const mdDates = Array.from(desc.matchAll(/(?:^|[^\d])(\d{1,2})[./月-](\d{1,2})日?(?:[^\d]|$)/g));
  if (mdDates.length > 0 && fullDates.length === 0) {
    const last = mdDates[mdDates.length - 1];
    const month = Number(last[1]);
    const day = Number(last[2]);
    if (month === now.getMonth() + 1 && day === now.getDate()) {
      return { isExpiringSoon: true, expireLabel: '今天到期' };
    }
  }
  return { isExpiringSoon: false, expireLabel: '' };
}

const SNACK_OR_DRINK_RE =
  /(小食|小吃|饮品|饮料|加料|配菜|甜品|汤|茶|水|豆浆|可乐|米饭|炸|烤|卤|蛋|肠|奶茶|咖啡)/;

function scoreMainDish(item: MenuItem): number {
  const salesScore = Math.min(35, Math.log10(Math.max(1, (item.salesCount || 0) + 1)) * 12);
  const ratingScore = (item.rating || 4.5) * 6;
  const tagBonus = (item.tags || []).some(t => /(招牌|热销|推荐|必点|人气|爆款)/.test(t)) ? 16 : 0;
  const isSnack = SNACK_OR_DRINK_RE.test(`${item.category || ''} ${item.name}`);
  const specPenalty = hasSelectableSpecs(item) ? -4 : 4;
  return salesScore + ratingScore + tagBonus + (isSnack ? -12 : 14) + specPenalty;
}

const GOLDEN_NOISE_ITEM_RE =
  /福利|赠品|薅羊毛|限一份|限1份|限购|多点不送|单点不送|不单点|不单独打包|餐具|打包袋|塑料袋|纸巾|湿巾|运费|差价|单片|单根|特此声明|郑重声明|拍下不发货|仅做声明|请拍下|尽量拿冰|广告法|公告|声明|随机菜|盲盒福利|啤酒|白酒|红酒|勇闯天涯|雪花|青岛|百威|嘉士伯/i;

const DEMOTE_PROMO_ITEM_RE =
  /福利|赠品|薅羊毛|限一份|限1份|限购|多点不送|单点不送|不单点|特此声明|郑重声明|拍下不发货|仅做声明|请拍下|尽量拿冰|广告法|公告|声明|随机菜|餐具|打包袋|塑料袋/i;

const FAKE_STORE_PROMO_RE =
  /^(无|暂无|暂无优惠|神券|红包|优惠|满减|外卖神券)$|以美团.*为准|实时结算为准|实际结算为准|以门店为准|最终以.*为准|详见店铺/;

function buildGoldenCouponCombo(
  allItems: MenuItem[],
  coupon: GoldenCouponTarget | null,
  restaurant: Restaurant | null,
  avoidHitsByItemId: Map<string, string[]>,
): GoldenCouponComboPlan | null {
  if (!coupon || !(coupon.threshold > 0) || !(coupon.amount > 0) || !restaurant) return null;
  const available = allItems.filter(
    item =>
      item.isAvailable !== false &&
      item.price > 1.0 &&
      !GOLDEN_NOISE_ITEM_RE.test(`${item.category || ''} ${item.name} ${item.description || ''}`),
  );
  if (available.length === 0) return null;

  // 严格避开用户忌口/过敏原菜品，若没有安全菜品则不推荐组合
  const safePool = available.filter(item => !(avoidHitsByItemId.get(item.id)?.length));
  if (safePool.length === 0) return null;

  const threshold = coupon.threshold;
  const deliveryFee = restaurant.deliveryFee ?? 0;

  const evaluatePlan = (picked: MenuItem[]) => {
    const subtotal = roundMoney(picked.reduce((sum, it) => sum + it.price, 0));
    const boxFee = roundMoney(picked.reduce((sum, it) => sum + (it.boxFee ?? 0), 0));
    const promoDiscount = evaluateStorePromo(subtotal, restaurant.discountTiers).applied?.discount || 0;
    const eligibleBase = Math.max(0, roundMoney(subtotal + boxFee - promoDiscount));
    const meetsThreshold = eligibleBase + 1e-6 >= threshold;
    const preCouponTotal = Math.max(0, roundMoney(subtotal + boxFee + deliveryFee - promoDiscount));
    const maxDeductible = preCouponTotal > 0 ? roundMoney(Math.max(0, preCouponTotal - 0.01)) : 0;
    const couponDiscount = meetsThreshold ? roundMoney(Math.min(coupon.amount, maxDeductible)) : 0;
    const afterCouponTotal =
      preCouponTotal > 0 && couponDiscount > 0
        ? Math.max(0.01, roundMoney(preCouponTotal - couponDiscount))
        : Math.max(0, roundMoney(preCouponTotal - couponDiscount));
    const overThreshold = roundMoney(Math.max(0, eligibleBase - threshold));
    const minOrderAmount = restaurant.minOrderAmount || 0;
    const minOrderGap = roundMoney(Math.max(0, minOrderAmount - subtotal));
    const meetsMinOrder = minOrderGap <= 0.01;
    return {
      subtotal,
      promoDiscount,
      eligibleBase,
      meetsThreshold,
      couponDiscount,
      afterCouponTotal,
      totalSavings: roundMoney(promoDiscount + couponDiscount),
      overThreshold,
      meetsMinOrder,
      minOrderGap,
    };
  };

  const rankedMains = [...safePool].sort((a, b) => scoreMainDish(b) - scoreMainDish(a));

  // 1) 单件主菜直接达标方案
  let bestSingle: { plan: GoldenCouponComboPlan; score: number; overThreshold: number } | null = null;
  for (const dish of rankedMains.slice(0, 12)) {
    const evalRes = evaluatePlan([dish]);
    if (!evalRes.meetsThreshold || evalRes.couponDiscount <= 0) continue;
    const score =
      scoreMainDish(dish) -
      evalRes.overThreshold * 2.2 +
      (evalRes.overThreshold <= 8 ? 14 : 0) +
      (evalRes.meetsMinOrder ? 40 : -35);
    if (!bestSingle || score > bestSingle.score) {
      bestSingle = {
        plan: {
          mode: 'single',
          coupon,
          items: [dish],
          subtotal: evalRes.subtotal,
          couponDiscount: evalRes.couponDiscount,
          promoDiscount: evalRes.promoDiscount,
          afterCouponTotal: evalRes.afterCouponTotal,
          totalSavings: evalRes.totalSavings,
          meetsMinOrder: evalRes.meetsMinOrder,
          minOrderGap: evalRes.minOrderGap,
        },
        score,
        overThreshold: evalRes.overThreshold,
      };
    }
  }

  // 若存在溢出合理（≤ ¥12 或 ≤ 门槛 35%）且已过起送价的单件主菜直接跨门槛，优先推荐单件直享神券，省心不硬凑
  if (
    bestSingle &&
    bestSingle.plan.meetsMinOrder &&
    bestSingle.overThreshold <= Math.max(12, threshold * 0.35)
  ) {
    return bestSingle.plan;
  }

  // 2) 主菜 + 搭子 2 件满券黄金组合（主菜需为正经单品 price >= 8）
  const underThresholdMains = rankedMains
    .filter(dish => dish.price >= 8 && !evaluatePlan([dish]).meetsThreshold)
    .slice(0, 6);

  let bestCombo: { plan: GoldenCouponComboPlan; score: number } | null = null;
  for (const main of underThresholdMains) {
    for (const addon of safePool) {
      if (addon.id === main.id) continue;
      const evalRes = evaluatePlan([main, addon]);
      if (!evalRes.meetsThreshold || evalRes.couponDiscount <= 0) continue;
      const isSnackOrDrink = SNACK_OR_DRINK_RE.test(`${addon.category || ''} ${addon.name}`);
      const addonSpecPenalty = hasSelectableSpecs(addon) ? -4 : 4;
      const score =
        scoreMainDish(main) * 0.7 +
        Math.min(20, Math.log10(Math.max(1, (addon.salesCount || 0) + 1)) * 7) +
        (isSnackOrDrink ? 20 : 0) +
        addonSpecPenalty -
        evalRes.overThreshold * 4.5 +
        (evalRes.meetsMinOrder ? 40 : -35);
      if (!bestCombo || score > bestCombo.score) {
        bestCombo = {
          plan: {
            mode: 'combo',
            coupon,
            items: [main, addon],
            subtotal: evalRes.subtotal,
            couponDiscount: evalRes.couponDiscount,
            promoDiscount: evalRes.promoDiscount,
            afterCouponTotal: evalRes.afterCouponTotal,
            totalSavings: evalRes.totalSavings,
            meetsMinOrder: evalRes.meetsMinOrder,
            minOrderGap: evalRes.minOrderGap,
          },
          score,
        };
      }
    }
  }

  if (bestCombo) return bestCombo.plan;
  if (bestSingle) return bestSingle.plan;
  return null;
}

function getStorePromoBadges(tiers?: DiscountTier[], rule?: string): string[] {
  if (tiers && tiers.length > 0) {
    return [...tiers]
      .filter(t => t.threshold > 0 && t.discount > 0)
      .sort((a, b) => a.threshold - b.threshold)
      .slice(0, 4)
      .map(t => `满${formatMoney(t.threshold)}减${formatMoney(t.discount)}`);
  }
  const trimmed = (rule || '').trim();
  if (!trimmed || FAKE_STORE_PROMO_RE.test(trimmed)) return [];
  return trimmed
    .split(/[，,、;；/|]+/)
    .map(part => part.trim())
    .filter(part => Boolean(part) && !FAKE_STORE_PROMO_RE.test(part))
    .slice(0, 4);
}

function pickHighlightTag(tags?: string[]): string | null {
  if (!tags || tags.length === 0) return null;
  const preferred = tags.find(tag => /(招牌|热销|推荐|必点|人气|新品|爆款)/.test(tag));
  return preferred || tags[0] || null;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function buildLocalAddonSuggestions(
  allItems: MenuItem[],
  gap: number,
  excludeIds: string[],
  limit = 5,
  avoidHitsByItemId?: Map<string, string[]>,
): ShopAddonSuggestion[] {
  if (!allItems.length || gap <= 0) return [];
  const excluded = new Set(excludeIds);
  const available = allItems.filter(
    item =>
      item.isAvailable !== false &&
      item.price >= 1 &&
      !GOLDEN_NOISE_ITEM_RE.test(`${item.category || ''} ${item.name} ${item.description || ''}`) &&
      !(avoidHitsByItemId?.get(item.id)?.length),
  );
  if (!available.length) return [];

  const nonExcluded = available.filter(item => !excluded.has(item.id));
  const pool = nonExcluded.length >= 2 ? nonExcluded : available;
  const maxReasonablePrice = Math.max(gap + 14, gap * 2.2);

  const scored = pool.map(item => {
    const price = roundMoney(item.price);
    const meetsGap = price + 1e-6 >= gap;
    const extraOverGap = meetsGap ? roundMoney(price - gap) : 0;
    const remainingAfterAdd = meetsGap ? 0 : roundMoney(Math.max(0, gap - price));
    const isSnackOrDrink = /(小食|小吃|饮品|饮料|加料|配菜|甜品|汤|茶|水|豆浆|可乐|炸|烤|卤|蛋|肠|饭)/.test(
      `${item.category || ''} ${item.name}`,
    );
    const withinBudget = price <= maxReasonablePrice;

    let priority = 0;
    if (meetsGap && withinBudget) {
      priority = 300 - extraOverGap * 8 + (isSnackOrDrink ? 18 : 0);
    } else if (!meetsGap) {
      priority = 180 - remainingAfterAdd * 6 + (isSnackOrDrink ? 14 : 0);
    } else {
      priority = 80 - extraOverGap * 3;
    }
    priority += Math.min(25, Math.log10(Math.max(1, (item.salesCount || 0) + 1)) * 8);

    let reason = '高分人气搭子，顺手凑一单';
    if (meetsGap) {
      if (extraOverGap <= 2) {
        reason = '精准踩线！加它直接吃满优惠';
      } else if (extraOverGap <= 5) {
        reason = '刚好过线！顺手带一份超划算';
      } else {
        reason = '一口气跨门槛，直接解锁立减';
      }
    } else {
      reason = `高分人气搭子，加完仅差 ¥${formatMoney(remainingAfterAdd)}`;
    }

    return {
      suggestion: {
        item,
        meetsGap,
        extraOverGap,
        remainingAfterAdd,
        reason,
      },
      priority,
    };
  });

  scored.sort((a, b) => b.priority - a.priority);
  return scored.slice(0, limit).map(entry => entry.suggestion);
}

function couponAppliesToShop(coupon: MeituanCoupon, restaurant: Restaurant): boolean {
  if (!coupon || !(coupon.amount > 0)) return false;
  if (coupon.scope === 'shop') {
    const rawRestId = restaurant.id.replace(/^(mt_|meituan_)/i, '');
    if (coupon.poiId) {
      const normalizedPoi = String(coupon.poiId).replace(/^(mt_|meituan_)/i, '');
      if (normalizedPoi === rawRestId || normalizedPoi === restaurant.id) return true;
    }
    if (coupon.shopName && restaurant.name) {
      const a = coupon.shopName.trim().toLowerCase();
      const b = restaurant.name.trim().toLowerCase();
      if (a && b && (a === b || a.includes(b) || b.includes(a))) return true;
    }
    return false;
  }
  if (coupon.scope === 'shenquan' && restaurant.supportsShenquan === false) {
    return false;
  }
  return true;
}

function evaluatePersonalCoupons(
  eligibleBase: number,
  preCouponTotal: number,
  restaurant: Restaurant,
  coupons: MeituanCoupon[],
) {
  const applicable = coupons.filter(c => couponAppliesToShop(c, restaurant));
  if (applicable.length === 0) {
    return {
      bestOverall: null as MeituanCoupon | null,
      appliedCoupon: null as MeituanCoupon | null,
      couponDiscount: 0,
      nextCoupon: null as MeituanCoupon | null,
      nextGap: 0,
      extraSave: 0,
    };
  }

  const bestOverall = [...applicable].sort((a, b) => {
    if (b.amount !== a.amount) return b.amount - a.amount;
    return a.threshold - b.threshold;
  })[0];

  if (eligibleBase <= 0) {
    return {
      bestOverall,
      appliedCoupon: null as MeituanCoupon | null,
      couponDiscount: 0,
      nextCoupon: null as MeituanCoupon | null,
      nextGap: 0,
      extraSave: 0,
    };
  }

  const eligible = applicable
    .filter(c => eligibleBase + 1e-6 >= (c.threshold || 0))
    .sort((a, b) => {
      if (b.amount !== a.amount) return b.amount - a.amount;
      if (a.threshold !== b.threshold) return a.threshold - b.threshold;
      return (a.scope === 'shop' ? 0 : 1) - (b.scope === 'shop' ? 0 : 1);
    });

  const appliedCoupon = eligible[0] || null;
  const appliedAmount = appliedCoupon ? appliedCoupon.amount : 0;
  // 与 CartDrawer 及后端一致：减额上限按含餐盒费与配送费的用券前实付（preCouponTotal）计算，并保留 ¥0.01 下限
  const maxDeductible = preCouponTotal > 0 ? roundMoney(Math.max(0, preCouponTotal - 0.01)) : 0;
  const couponDiscount = appliedCoupon
    ? roundMoney(Math.min(appliedCoupon.amount, maxDeductible))
    : 0;

  const betterLocked = applicable
    .filter(c => (c.threshold || 0) > eligibleBase + 1e-6 && c.amount > appliedAmount + 1e-6)
    .sort((a, b) => {
      const gapA = a.threshold - eligibleBase;
      const gapB = b.threshold - eligibleBase;
      if (Math.abs(gapA - gapB) > 0.01) return gapA - gapB;
      return b.amount - a.amount;
    });

  const nextCoupon = betterLocked[0] || null;
  const nextGap = nextCoupon
    ? Math.max(0.01, roundMoney(nextCoupon.threshold - eligibleBase))
    : 0;
  const extraSave = nextCoupon ? Math.max(0, roundMoney(nextCoupon.amount - appliedAmount)) : 0;

  return {
    bestOverall,
    appliedCoupon,
    couponDiscount,
    nextCoupon,
    nextGap,
    extraSave,
  };
}

function evaluateStorePromo(subtotal: number, tiers?: DiscountTier[]) {
  if (!tiers || tiers.length === 0) {
    return {
      applied: null as DiscountTier | null,
      next: null as DiscountTier | null,
      appliedLabel: null as string | null,
      nextHint: null as string | null,
    };
  }
  const sorted = [...tiers]
    .filter(t => t.threshold > 0 && t.discount > 0)
    .sort((a, b) => a.threshold - b.threshold);
  let applied: DiscountTier | null = null;
  let next: DiscountTier | null = null;
  for (const tier of sorted) {
    if (subtotal >= tier.threshold) {
      applied = tier;
    } else if (!next) {
      next = tier;
    }
  }
  const appliedLabel = applied
    ? `满${formatMoney(applied.threshold)}减${formatMoney(applied.discount)}`
    : null;
  const nextHint = next
    ? `再凑 ¥${formatMoney(Math.max(0.01, next.threshold - subtotal))} 可享满${formatMoney(next.threshold)}减${formatMoney(next.discount)}`
    : null;
  return { applied, next, appliedLabel, nextHint };
}

const SKELETON_CARDS = [0, 1, 2, 3, 4, 5];
const SKELETON_RAIL_ROWS = [0, 1, 2, 3, 4, 5];

export interface ShopMenuDrawerContentProps {
  restaurantId: string;
  initialRestaurant?: Restaurant | null;
  initialSpecItemId?: string | null;
  onClearInitialSpec?: () => void;
  cart: CartItem[];
  meituanLoggedIn?: boolean;
  /** 用户的长期忌口与过敏原词表，用于菜品卡暖玫瑰安全提醒 */
  userAvoidTerms?: string[];
  /** 可选传入的门店可用神券列表（未传时自动读取账户神券） */
  shopCoupons?: MeituanCoupon[];
  /** 可选传入的门店最佳神券摘要（兜底 0 步满券黄金组合入口） */
  bestShopCoupon?: BestShopCoupon | null;
  onAddItem: (
    restaurant: Restaurant,
    item: MenuItem,
    specSelection?: SpecSelection,
    sourceEl?: HTMLElement | null,
    quantity?: number,
  ) => void;
  onUpdateCartQuantity: (lineId: string, quantity: number) => void;
  onMigrateCartItems?: (replacedItemMap: Record<string, MenuItem>) => void;
  onMenuLoaded?: (restaurantId: string, itemCount: number) => void;
  onGoToCart: () => void;
  onOpenRealMeituan?: (target: MeituanOpenTarget) => Promise<void> | void;
  onOpenMeituanVerify?: (url?: string) => Promise<void> | void;
  onOpenMeituanAuth?: () => void;
  onSessionExpired?: () => void;
}

export function ShopMenuDrawerContent({
  restaurantId,
  initialRestaurant = null,
  initialSpecItemId = null,
  onClearInitialSpec,
  cart,
  meituanLoggedIn,
  userAvoidTerms,
  shopCoupons,
  bestShopCoupon = null,
  onAddItem,
  onUpdateCartQuantity,
  onMigrateCartItems,
  onMenuLoaded,
  onGoToCart,
  onOpenRealMeituan,
  onOpenMeituanVerify,
  onOpenMeituanAuth,
  onSessionExpired,
}: ShopMenuDrawerContentProps) {
  const reduced = useReducedMotion();
  const hasHover = useHasHover();
  const { flyFromElement } = useFlyToBag();
  const { ref: bagTargetRef, arrivedTick } = useFlyToBagTarget<HTMLDivElement>('shop-menu-bag', 100);
  const [bagBadgeScope, animateBagBadge] = useAnimate<HTMLDivElement>();

  useEffect(() => {
    if (arrivedTick <= 0 || reduced || !bagBadgeScope.current) return;
    let active = true;
    (async () => {
      try {
        await animateBagBadge(
          bagBadgeScope.current,
          { scale: 1.24 },
          { duration: 0.1, ease: 'easeOut' },
        );
        if (!active || !bagBadgeScope.current) return;
        await animateBagBadge(bagBadgeScope.current, { scale: 1 }, SPRING_DELIGHT);
      } catch {
        // ignore if unmounted mid-bounce
      }
    })();
    return () => {
      active = false;
    };
  }, [arrivedTick, reduced, animateBagBadge, bagBadgeScope]);

  const [data, setData] = useState<ShopMenuResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('全部');
  const [dishSearch, setDishSearch] = useState('');
  const [isScrolled, setIsScrolled] = useState(false);
  const [specPickerItem, setSpecPickerItem] = useState<MenuItem | null>(null);
  const [selectedSkuId, setSelectedSkuId] = useState('');
  const [selectedAttrs, setSelectedAttrs] = useState<Record<string, string>>({});
  const [specQty, setSpecQty] = useState(1);
  const [openingMeituan, setOpeningMeituan] = useState(false);
  const [openingVerify, setOpeningVerify] = useState(false);
  const [mobileTabsScrollable, setMobileTabsScrollable] = useState(false);
  const [personalCoupons, setPersonalCoupons] = useState<MeituanCoupon[]>([]);
  const [couponsError, setCouponsError] = useState('');
  const [couponsRetrying, setCouponsRetrying] = useState(false);
  const [couponsErrorDismissed, setCouponsErrorDismissed] = useState(false);
  const [goldenComboDismissed, setGoldenComboDismissed] = useState(false);
  const [addonOpen, setAddonOpen] = useState(false);
  const [addonLoading, setAddonLoading] = useState(false);
  const [addonSuggestions, setAddonSuggestions] = useState<ShopAddonSuggestion[]>([]);
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);

  // One-shot shimmer highlight ticks when user crosses min-order, store promo, or personal coupon thresholds
  const [minOrderUnlockTick, setMinOrderUnlockTick] = useState(0);
  const [promoUnlockTick, setPromoUnlockTick] = useState(0);
  const [couponUnlockTick, setCouponUnlockTick] = useState(0);

  const dishSearchId = useId();
  const specTitleId = useId();
  const seqRef = useRef(0);
  const menuAbortRef = useRef<AbortController | null>(null);
  const couponsSeqRef = useRef(0);
  const addonSeqRef = useRef(0);
  const hasDataRef = useRef(false);
  const dishScrollRef = useRef<HTMLDivElement>(null);
  const dishCardRefs = useRef<Record<string, HTMLElement | null>>({});
  const mobileTabListRef = useRef<HTMLDivElement>(null);
  const mobileTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const desktopRailRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const specSheetRef = useRef<HTMLElement>(null);
  const prevUnlockRef = useRef<{
    initialized: boolean;
    restaurantId: string;
    metMinOrder: boolean;
    promoDiscount: number;
    couponDiscount: number;
    shopCartCount: number;
  }>({
    initialized: false,
    restaurantId: '',
    metMinOrder: false,
    promoDiscount: 0,
    couponDiscount: 0,
    shopCartCount: 0,
  });

  const onMigrateCartItemsRef = useRef(onMigrateCartItems);
  const onMenuLoadedRef = useRef(onMenuLoaded);
  const onSessionExpiredRef = useRef(onSessionExpired);
  const onClearInitialSpecRef = useRef(onClearInitialSpec);

  useEffect(() => {
    onMigrateCartItemsRef.current = onMigrateCartItems;
  }, [onMigrateCartItems]);

  useEffect(() => {
    onMenuLoadedRef.current = onMenuLoaded;
  }, [onMenuLoaded]);

  useEffect(() => {
    onSessionExpiredRef.current = onSessionExpired;
  }, [onSessionExpired]);

  useEffect(() => {
    onClearInitialSpecRef.current = onClearInitialSpec;
  }, [onClearInitialSpec]);

  const closeSpecPicker = useCallback(() => {
    setSpecPickerItem(null);
  }, []);

  useFocusTrap(specSheetRef, Boolean(specPickerItem));
  // 统一接入全局 LIFO Escape 栈：按 ESC 优先关闭规格面板，绝不误关外层门店抽屉
  useEscapeStack(Boolean(specPickerItem), closeSpecPicker);

  const fetchMenu = useCallback(
    async (forceRefresh = false) => {
      menuAbortRef.current?.abort();
      const controller = new AbortController();
      menuAbortRef.current = controller;

      const seq = ++seqRef.current;
      if (forceRefresh) {
        setRefreshing(true);
        setRefreshError('');
      } else {
        setLoading(true);
        setError('');
        setRefreshError('');
      }
      try {
        const res = await fetchShopMenuWithAbort(restaurantId, forceRefresh, controller.signal);
        if (controller.signal.aborted || seq !== seqRef.current) return;
        if (res.replacedItemMap && Object.keys(res.replacedItemMap).length > 0) {
          onMigrateCartItemsRef.current?.(res.replacedItemMap);
        }
        if (res.sessionExpired) {
          onSessionExpiredRef.current?.();
        }
        const dedupedCats = [
          '全部',
          ...Array.from(new Set(res.categories.filter(cat => Boolean(cat) && cat !== '全部'))),
        ];
        setData(res);
        hasDataRef.current = true;
        setActiveCategory(prev => (dedupedCats.includes(prev) ? prev : '全部'));
        if (res.items.length > 0) {
          onMenuLoadedRef.current?.(restaurantId, res.items.length);
        }
      } catch (reason) {
        if (controller.signal.aborted || seq !== seqRef.current) return;
        const msg = reason instanceof Error ? reason.message : '加载门店菜单失败，请稍后重试';
        if (forceRefresh && hasDataRef.current) {
          setRefreshError(msg);
        } else {
          setError(msg);
        }
      } finally {
        if (menuAbortRef.current === controller) {
          menuAbortRef.current = null;
        }
        if (seq === seqRef.current && !controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [restaurantId],
  );

  const loadPersonalCoupons = useCallback(
    async (forceRefresh = false) => {
      if (!meituanLoggedIn) {
        couponsSeqRef.current += 1;
        setPersonalCoupons([]);
        setCouponsError('');
        setCouponsRetrying(false);
        return;
      }
      const seq = ++couponsSeqRef.current;
      if (forceRefresh) {
        setCouponsRetrying(true);
      }
      setCouponsErrorDismissed(false);
      try {
        const res = await api.meituanCoupons(forceRefresh);
        if (seq !== couponsSeqRef.current) return;
        const list = Array.isArray(res.coupons) ? res.coupons : [];
        setPersonalCoupons(list);
        if (res.error && list.length === 0) {
          setCouponsError(res.error);
        } else {
          setCouponsError('');
        }
      } catch (reason) {
        if (seq !== couponsSeqRef.current) return;
        const msg =
          reason instanceof Error && reason.message
            ? reason.message
            : '神券暂时拉取失败，当前按门店价展示';
        setCouponsError(msg);
      } finally {
        if (seq === couponsSeqRef.current) {
          setCouponsRetrying(false);
        }
      }
    },
    [meituanLoggedIn],
  );

  useEffect(() => {
    void loadPersonalCoupons(false);
    return () => {
      couponsSeqRef.current += 1;
    };
  }, [loadPersonalCoupons]);

  useEffect(() => {
    hasDataRef.current = false;
    setData(null);
    setActiveCategory('全部');
    setDishSearch('');
    setIsScrolled(false);
    setSpecPickerItem(null);
    setSelectedSkuId('');
    setSelectedAttrs({});
    setSpecQty(1);
    setError('');
    setRefreshError('');
    setGoldenComboDismissed(false);
    addonSeqRef.current += 1;
    setAddonOpen(false);
    setAddonLoading(false);
    setAddonSuggestions([]);
    setMinOrderUnlockTick(0);
    setPromoUnlockTick(0);
    setCouponUnlockTick(0);
    prevUnlockRef.current = {
      initialized: false,
      restaurantId,
      metMinOrder: false,
      promoDiscount: 0,
      couponDiscount: 0,
      shopCartCount: 0,
    };
    if (dishScrollRef.current) {
      dishScrollRef.current.scrollTop = 0;
    }
    void fetchMenu(false);
    return () => {
      menuAbortRef.current?.abort();
      menuAbortRef.current = null;
    };
  }, [restaurantId, fetchMenu]);

  const openSpecPicker = useCallback((item: MenuItem) => {
    const skus = item.specs?.skus || [];
    const defaultSku = skus.find(sku => sku.stock !== 0) || skus[0];
    setSelectedSkuId(defaultSku?.id || '');
    const nextAttrs: Record<string, string> = {};
    for (const group of getDeduplicatedAttrGroups(item)) {
      const firstVal = group.values?.[0]?.value;
      if (firstVal) nextAttrs[group.name] = firstVal;
    }
    setSelectedAttrs(nextAttrs);
    setSpecQty(1);
    setSpecPickerItem(item);
  }, []);

  // 菜单加载完成后，如果传入了 initialSpecItemId，自动定位并展开该菜的规格弹窗
  useEffect(() => {
    if (!initialSpecItemId || loading || !data) return;
    const matchedItem = data.items.find(item => item.id === initialSpecItemId);
    if (!matchedItem) {
      onClearInitialSpecRef.current?.();
      return;
    }
    setDishSearch('');
    setActiveCategory('全部');
    setHighlightedItemId(matchedItem.id);
    if (hasSelectableSpecs(matchedItem)) {
      openSpecPicker(matchedItem);
    }
    onClearInitialSpecRef.current?.();

    const raf = window.requestAnimationFrame(() => {
      dishCardRefs.current[matchedItem.id]?.scrollIntoView({
        behavior: reduced ? 'auto' : 'smooth',
        block: 'center',
      });
    });
    const timer = window.setTimeout(() => {
      setHighlightedItemId(prev => (prev === matchedItem.id ? null : prev));
    }, 2600);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [initialSpecItemId, loading, data, openSpecPicker, reduced]);

  const displayRestaurant = data?.restaurant ?? initialRestaurant ?? null;
  const items = data?.items ?? [];
  const sourceMode = data?.sourceMode;
  const orderUrl = data?.orderUrl ?? null;
  const canOpenMeituan = data?.canOpenMeituan;
  const menuError = data?.menuError;
  const needsVerification = Boolean(data?.needsVerification);
  const sessionExpired = Boolean(data?.sessionExpired);

  const dedupedCategories = useMemo(
    () =>
      data
        ? [
            '全部',
            ...Array.from(
              new Set(data.categories.filter(cat => Boolean(cat) && cat !== '全部')),
            ),
          ]
        : ['全部'],
    [data],
  );

  const categoryItemCounts = useMemo(() => {
    const map = new Map<string, number>();
    map.set('全部', items.length);
    for (const item of items) {
      const cat = item.category || '其他';
      map.set(cat, (map.get(cat) || 0) + 1);
    }
    return map;
  }, [items]);

  const itemCategoryById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items) {
      map.set(item.id, item.category);
    }
    return map;
  }, [items]);

  const updateMobileTabsFade = useCallback(() => {
    const el = mobileTabListRef.current;
    if (!el) {
      setMobileTabsScrollable(false);
      return;
    }
    const canScrollRight =
      el.scrollWidth > el.clientWidth + 4 && el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setMobileTabsScrollable(canScrollRight);
  }, []);

  useEffect(() => {
    updateMobileTabsFade();
    const raf = window.requestAnimationFrame(updateMobileTabsFade);
    window.addEventListener('resize', updateMobileTabsFade);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', updateMobileTabsFade);
    };
  }, [dedupedCategories, updateMobileTabsFade]);

  const selectCategory = useCallback(
    (cat: string, opts?: { clearSearch?: boolean; source?: 'mobile' | 'desktop' }) => {
      if (opts?.clearSearch) {
        setDishSearch('');
      }
      setActiveCategory(cat);
      setIsScrolled(false);
      const behavior: ScrollBehavior = reduced ? 'auto' : 'smooth';
      if (dishScrollRef.current && dishScrollRef.current.scrollTop > 0) {
        dishScrollRef.current.scrollTo({ top: 0, behavior });
      }
      if (opts?.source === 'mobile') {
        mobileTabRefs.current[cat]?.scrollIntoView({
          behavior,
          inline: 'center',
          block: 'nearest',
        });
      } else if (opts?.source === 'desktop') {
        desktopRailRefs.current[cat]?.scrollIntoView({
          behavior,
          block: 'nearest',
        });
      }
    },
    [reduced],
  );

  const handleMobileCategoryKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = dedupedCategories.indexOf(activeCategory);
    if (idx < 0) return;
    let nextIdx = -1;
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % dedupedCategories.length;
    else if (event.key === 'ArrowLeft')
      nextIdx = (idx - 1 + dedupedCategories.length) % dedupedCategories.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = dedupedCategories.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      const nextCat = dedupedCategories[nextIdx];
      selectCategory(nextCat, { source: 'mobile' });
      mobileTabRefs.current[nextCat]?.focus();
    }
  };

  const handleDesktopCategoryKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = dedupedCategories.indexOf(activeCategory);
    if (idx < 0) return;
    let nextIdx = -1;
    if (event.key === 'ArrowDown') nextIdx = (idx + 1) % dedupedCategories.length;
    else if (event.key === 'ArrowUp')
      nextIdx = (idx - 1 + dedupedCategories.length) % dedupedCategories.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = dedupedCategories.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      const nextCat = dedupedCategories[nextIdx];
      selectCategory(nextCat, { clearSearch: Boolean(dishSearch.trim()), source: 'desktop' });
      desktopRailRefs.current[nextCat]?.focus();
    }
  };

  const handleDishScroll = () => {
    const top = dishScrollRef.current?.scrollTop ?? 0;
    if (!isScrolled && top > 36) {
      setIsScrolled(true);
    } else if (isScrolled && top < 14) {
      setIsScrolled(false);
    }
  };

  const handleOpenRealShop = async () => {
    if (!data || openingMeituan) return;
    if (onOpenRealMeituan) {
      setOpeningMeituan(true);
      setRefreshError('');
      try {
        await onOpenRealMeituan({
          url: data.orderUrl || undefined,
          restaurantId: data.restaurant.id,
        });
      } catch (reason) {
        setRefreshError(reason instanceof Error ? reason.message : '打开美团原页失败');
      } finally {
        setOpeningMeituan(false);
      }
    }
  };

  const handleOpenVerify = async () => {
    if (openingVerify) return;
    setOpeningVerify(true);
    setRefreshError('');
    try {
      const targetUrl = data?.verifyUrl || '';
      if (onOpenMeituanVerify) {
        await onOpenMeituanVerify(targetUrl);
      } else {
        await api.meituanOpenVerify(targetUrl);
      }
    } catch (reason) {
      setRefreshError(reason instanceof Error ? reason.message : '打开美团验证窗口失败');
    } finally {
      setOpeningVerify(false);
    }
  };

  const isAuthIssue = Boolean(
    sessionExpired || /(过期|失效|未登录|重新登录|重新连接)/.test(menuError || ''),
  );
  const isShopClosed = displayRestaurant?.isOpen === false;
  const storePromoBadges = getStorePromoBadges(
    displayRestaurant?.discountTiers,
    displayRestaurant?.discountRule,
  );

  // Shop-scoped cart totals & per-item / per-category counters (0ms ready even during menu loading)
  const activeRestaurantId = displayRestaurant?.id ?? restaurantId;
  const {
    cartLineByItemId,
    latestCartLineByItemId,
    cartQtyByItemId,
    categoryCartCounts,
    shopCartTotal,
    shopBoxFee,
    shopCartCount,
  } = useMemo(() => {
    const firstLineMap = new Map<string, CartItem>();
    const lastLineMap = new Map<string, CartItem>();
    const qtyMap = new Map<string, number>();
    const catQtyMap = new Map<string, number>();
    let total = 0;
    let boxFee = 0;
    let count = 0;

    for (const line of cart) {
      if (line.restaurant.id !== activeRestaurantId) continue;
      if (!firstLineMap.has(line.menuItem.id)) {
        firstLineMap.set(line.menuItem.id, line);
      }
      lastLineMap.set(line.menuItem.id, line);
      qtyMap.set(line.menuItem.id, (qtyMap.get(line.menuItem.id) || 0) + line.quantity);
      const cat = itemCategoryById.get(line.menuItem.id) || line.menuItem.category;
      if (cat) {
        catQtyMap.set(cat, (catQtyMap.get(cat) || 0) + line.quantity);
      }
      total += (line.unitPrice ?? line.menuItem.price) * line.quantity;
      boxFee += (line.boxFee ?? line.menuItem.boxFee ?? 0) * line.quantity;
      count += line.quantity;
    }
    catQtyMap.set('全部', count);

    return {
      cartLineByItemId: firstLineMap,
      latestCartLineByItemId: lastLineMap,
      cartQtyByItemId: qtyMap,
      categoryCartCounts: catQtyMap,
      shopCartTotal: roundMoney(total),
      shopBoxFee: roundMoney(boxFee),
      shopCartCount: count,
    };
  }, [cart, activeRestaurantId, itemCategoryById]);

  const promoStatus = evaluateStorePromo(shopCartTotal, displayRestaurant?.discountTiers);
  const shopPromoDiscount = promoStatus.applied?.discount || 0;
  const shopDeliveryFee = displayRestaurant?.deliveryFee ?? 0;
  const isLiveRealShop =
    displayRestaurant?.sourceType === 'live_real' ||
    (!displayRestaurant?.sourceType && sourceMode === 'live_headless');
  const eligibleCouponBase = Math.max(
    0,
    roundMoney(shopCartTotal + shopBoxFee - shopPromoDiscount),
  );
  const shopPreCouponTotal = Math.max(
    0,
    roundMoney(shopCartTotal + shopBoxFee + shopDeliveryFee - shopPromoDiscount),
  );
  const effectiveCoupons = useMemo(() => {
    const merged: MeituanCoupon[] = [];
    const seen = new Set<string>();
    const append = (list?: MeituanCoupon[]) => {
      if (!Array.isArray(list)) return;
      for (const c of list) {
        if (!c || !(c.amount > 0)) continue;
        const key = c.id || `${c.title}-${c.threshold}-${c.amount}-${c.scope}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(c);
      }
    };
    append(shopCoupons);
    if (meituanLoggedIn && isLiveRealShop) {
      append(personalCoupons);
    }
    return merged;
  }, [shopCoupons, meituanLoggedIn, isLiveRealShop, personalCoupons]);

  const personalCouponStatus =
    displayRestaurant && effectiveCoupons.length > 0
      ? evaluatePersonalCoupons(
          eligibleCouponBase,
          shopPreCouponTotal,
          displayRestaurant,
          effectiveCoupons,
        )
      : {
          bestOverall: null as MeituanCoupon | null,
          appliedCoupon: null as MeituanCoupon | null,
          couponDiscount: 0,
          nextCoupon: null as MeituanCoupon | null,
          nextGap: 0,
          extraSave: 0,
        };

  const normalizedAvoidTerms = useMemo(
    () => normalizeAvoidTerms(userAvoidTerms),
    [userAvoidTerms],
  );

  const avoidHitsByItemId = useMemo(() => {
    const map = new Map<string, string[]>();
    if (normalizedAvoidTerms.length === 0 || items.length === 0) return map;
    for (const item of items) {
      const hits = findMatchedAvoidTerms(item, normalizedAvoidTerms);
      if (hits.length > 0) {
        map.set(item.id, hits);
      }
    }
    return map;
  }, [items, normalizedAvoidTerms]);

  const goldenTargetCoupon = useMemo<GoldenCouponTarget | null>(() => {
    if (!displayRestaurant) return null;
    const thresholdCandidates = effectiveCoupons
      .filter(c => couponAppliesToShop(c, displayRestaurant) && c.threshold > 0 && c.amount > 0)
      .map(c => ({ coupon: c, expiring: getCouponExpiringMeta(c) }))
      .sort((a, b) => {
        // 临期神券绝对优先提醒用掉
        if (a.expiring.isExpiringSoon !== b.expiring.isExpiringSoon) {
          return a.expiring.isExpiringSoon ? -1 : 1;
        }
        if (b.coupon.amount !== a.coupon.amount) return b.coupon.amount - a.coupon.amount;
        return a.coupon.threshold - b.coupon.threshold;
      });
    if (thresholdCandidates.length > 0) {
      const best = thresholdCandidates[0];
      return {
        title: best.coupon.title,
        amount: best.coupon.amount,
        threshold: best.coupon.threshold,
        isExpiringSoon: best.expiring.isExpiringSoon,
        expireLabel: best.expiring.expireLabel,
      };
    }
    if (bestShopCoupon && bestShopCoupon.threshold > 0 && bestShopCoupon.amount > 0) {
      return {
        title: bestShopCoupon.title,
        amount: bestShopCoupon.amount,
        threshold: bestShopCoupon.threshold,
      };
    }
    return null;
  }, [displayRestaurant, effectiveCoupons, bestShopCoupon]);

  const goldenCombo = useMemo(() => {
    if (loading || Boolean(error) || !data || isShopClosed || shopCartCount > 0) return null;
    return buildGoldenCouponCombo(items, goldenTargetCoupon, displayRestaurant, avoidHitsByItemId);
  }, [
    loading,
    error,
    data,
    isShopClosed,
    shopCartCount,
    items,
    goldenTargetCoupon,
    displayRestaurant,
    avoidHitsByItemId,
  ]);

  const handleAddGoldenCombo = (sourceEl?: HTMLElement | null) => {
    const targetRestaurant = data?.restaurant ?? displayRestaurant;
    if (!targetRestaurant || !goldenCombo || isShopClosed) return;
    for (const dish of goldenCombo.items) {
      if (dish.isAvailable === false) continue;
      const defaultSpec = buildDefaultSpecSelection(dish);
      onAddItem(targetRestaurant, dish, defaultSpec, sourceEl, 1);
    }
    flyFromElement(sourceEl, { preferredTarget: 'shop-menu-bag' });
  };
  const estimatedAfterPersonalCoupon =
    shopPreCouponTotal > 0 && personalCouponStatus.couponDiscount > 0
      ? Math.max(0.01, roundMoney(shopPreCouponTotal - personalCouponStatus.couponDiscount))
      : Math.max(0, roundMoney(shopPreCouponTotal - personalCouponStatus.couponDiscount));
  const minOrderAmount = displayRestaurant?.minOrderAmount ?? 0;
  const minOrderGap = Math.max(0, roundMoney(minOrderAmount - shopCartTotal));
  const minOrderProgress =
    minOrderAmount > 0
      ? Math.min(100, Math.max(0, (shopCartTotal / minOrderAmount) * 100))
      : 100;
  const minOrderScale = Math.min(1, Math.max(0, minOrderProgress / 100));
  const metMinOrder = shopCartCount > 0 && minOrderGap <= 0;

  // Gap priority for one-click smart add-on: Personal Shenquan > Store Full-Reduction > Min-Order
  const promoGap =
    promoStatus.next && promoStatus.next.threshold > shopCartTotal
      ? Math.max(0.01, roundMoney(promoStatus.next.threshold - shopCartTotal))
      : 0;

  const activeGapInfo = useMemo(() => {
    if (isShopClosed || shopCartCount <= 0) return null;
    if (personalCouponStatus.nextCoupon && personalCouponStatus.nextGap > 0) {
      return {
        kind: 'coupon' as const,
        gap: personalCouponStatus.nextGap,
        prompt: `还差 ¥${formatMoney(personalCouponStatus.nextGap)} 就能解锁 ¥${formatMoney(personalCouponStatus.nextCoupon.amount)} 神券，顺手带一个：`,
      };
    }
    if (promoStatus.next && promoGap > 0) {
      return {
        kind: 'promo' as const,
        gap: promoGap,
        prompt: `还差 ¥${formatMoney(promoGap)} 就能享满${formatMoney(promoStatus.next.threshold)}减${formatMoney(promoStatus.next.discount)}，顺手带一个：`,
      };
    }
    if (minOrderGap > 0) {
      return {
        kind: 'min_order' as const,
        gap: minOrderGap,
        prompt: `还差 ¥${formatMoney(minOrderGap)} 就能起送，顺手带一个：`,
      };
    }
    return null;
  }, [
    isShopClosed,
    shopCartCount,
    personalCouponStatus.nextCoupon,
    personalCouponStatus.nextGap,
    promoStatus.next,
    promoGap,
    minOrderGap,
  ]);
  const targetGap = activeGapInfo?.gap ?? 0;

  const shopCartItemIdsKey = useMemo(
    () => Array.from(cartQtyByItemId.keys()).sort().join(','),
    [cartQtyByItemId],
  );

  // Auto-collapse add-on drawer when gap is resolved or shop closes
  useEffect(() => {
    if (targetGap <= 0 || shopCartCount <= 0 || isShopClosed) {
      addonSeqRef.current += 1;
      setAddonOpen(false);
      setAddonLoading(false);
    }
  }, [targetGap, shopCartCount, isShopClosed]);

  // Auto-collapse add-on drawer right after crossing a threshold unlock
  useEffect(() => {
    if (minOrderUnlockTick > 0 || promoUnlockTick > 0 || couponUnlockTick > 0) {
      setAddonOpen(false);
    }
  }, [minOrderUnlockTick, promoUnlockTick, couponUnlockTick]);

  // Fetch tailored add-ons from backend (with instant local fallback from loaded shop menu)
  useEffect(() => {
    if (!addonOpen || !activeRestaurantId || targetGap <= 0) return;
    const seq = ++addonSeqRef.current;
    const excludeIds = shopCartItemIdsKey ? shopCartItemIdsKey.split(',') : [];
    const localFallback = buildLocalAddonSuggestions(
      items,
      targetGap,
      excludeIds,
      5,
      avoidHitsByItemId,
    );
    if (localFallback.length > 0) {
      setAddonSuggestions(localFallback);
    }
    setAddonLoading(true);

    api
      .shopAddons(activeRestaurantId, targetGap, excludeIds, 5)
      .then(res => {
        if (seq !== addonSeqRef.current) return;
        if (Array.isArray(res.items) && res.items.length > 0) {
          setAddonSuggestions(res.items);
        } else {
          setAddonSuggestions(localFallback);
        }
      })
      .catch(() => {
        if (seq !== addonSeqRef.current) return;
        setAddonSuggestions(localFallback);
      })
      .finally(() => {
        if (seq === addonSeqRef.current) {
          setAddonLoading(false);
        }
      });
  }, [addonOpen, activeRestaurantId, targetGap, shopCartItemIdsKey, items, avoidHitsByItemId]);

  const handleToggleAddonPanel = () => {
    if (!activeGapInfo || targetGap <= 0) return;
    setAddonOpen(prev => !prev);
  };

  const handlePickAddon = (addon: ShopAddonSuggestion, sourceEl?: HTMLElement | null) => {
    const targetRestaurant = data?.restaurant ?? displayRestaurant;
    if (!targetRestaurant || isShopClosed || addon.item.isAvailable === false) return;
    if (hasSelectableSpecs(addon.item)) {
      openSpecPicker(addon.item);
      return;
    }
    onAddItem(targetRestaurant, addon.item);
    flyFromElement(sourceEl, { preferredTarget: 'shop-menu-bag' });
    if (addon.meetsGap) {
      setAddonOpen(false);
    }
  };

  // Detect positive threshold unlocks to trigger single-pass `.promo-unlock-shimmer` celebration
  useEffect(() => {
    const prev = prevUnlockRef.current;
    if (!prev.initialized || prev.restaurantId !== activeRestaurantId) {
      prevUnlockRef.current = {
        initialized: true,
        restaurantId: activeRestaurantId,
        metMinOrder,
        promoDiscount: shopPromoDiscount,
        couponDiscount: personalCouponStatus.couponDiscount,
        shopCartCount,
      };
      return;
    }

    if (shopCartCount > 0) {
      if (!prev.metMinOrder && metMinOrder && minOrderAmount > 0 && prev.shopCartCount > 0) {
        setMinOrderUnlockTick(t => t + 1);
      }
      if (shopPromoDiscount > prev.promoDiscount + 1e-6) {
        setPromoUnlockTick(t => t + 1);
      }
      if (personalCouponStatus.couponDiscount > prev.couponDiscount + 1e-6) {
        setCouponUnlockTick(t => t + 1);
      }
    }

    prevUnlockRef.current = {
      initialized: true,
      restaurantId: activeRestaurantId,
      metMinOrder,
      promoDiscount: shopPromoDiscount,
      couponDiscount: personalCouponStatus.couponDiscount,
      shopCartCount,
    };
  }, [
    activeRestaurantId,
    metMinOrder,
    minOrderAmount,
    shopPromoDiscount,
    personalCouponStatus.couponDiscount,
    shopCartCount,
  ]);

  const normalizedDishSearch = dishSearch.trim().toLowerCase();
  const visibleItems = useMemo(() => {
    if (normalizedDishSearch) {
      return items.filter(item => {
        if (typeof item?.name === 'string' && item.name.toLowerCase().includes(normalizedDishSearch)) {
          return true;
        }
        if (
          typeof item?.description === 'string' &&
          item.description.toLowerCase().includes(normalizedDishSearch)
        ) {
          return true;
        }
        if (
          typeof item?.category === 'string' &&
          item.category.toLowerCase().includes(normalizedDishSearch)
        ) {
          return true;
        }
        if (
          Array.isArray(item?.tags) &&
          item.tags.some(
            tag => typeof tag === 'string' && tag.toLowerCase().includes(normalizedDishSearch),
          )
        ) {
          return true;
        }
        if (
          Array.isArray(item?.specs?.skus) &&
          item.specs.skus.some(
            sku =>
              typeof sku?.spec === 'string' &&
              sku.spec.toLowerCase().includes(normalizedDishSearch),
          )
        ) {
          return true;
        }
        if (
          Array.isArray(item?.specs?.attrs) &&
          item.specs.attrs.some(group => {
            if (!group || typeof group !== 'object') return false;
            if (
              typeof group.name === 'string' &&
              group.name.toLowerCase().includes(normalizedDishSearch)
            ) {
              return true;
            }
            return (
              Array.isArray(group.values) &&
              group.values.some(v =>
                extractAttrValueText(v).toLowerCase().includes(normalizedDishSearch),
              )
            );
          })
        ) {
          return true;
        }
        return false;
      });
    }
    if (activeCategory === '全部') {
      // 默认「全部」列表将 1 分钱福利 / 限购 / 声明公告品沉底，避免首屏被福利噪声霸屏
      const normal: MenuItem[] = [];
      const demoted: MenuItem[] = [];
      for (const item of items) {
        const text = `${item.category || ''} ${item.name} ${item.description || ''}`;
        if (item.price <= 0.5 || DEMOTE_PROMO_ITEM_RE.test(text)) {
          demoted.push(item);
        } else {
          normal.push(item);
        }
      }
      return [...normal, ...demoted];
    }
    return items.filter(item => item.category === activeCategory);
  }, [items, normalizedDishSearch, activeCategory]);

  const canUseBridgeOpen = Boolean(onOpenRealMeituan && (meituanLoggedIn || canOpenMeituan));

  // Derived active spec selection state when the In-Drawer Spec Sheet is open
  const pickerSkus = specPickerItem?.specs?.skus || [];
  const pickerAttrs = useMemo(() => getDeduplicatedAttrGroups(specPickerItem), [specPickerItem]);
  const activeSku = pickerSkus.find(sku => sku.id === selectedSkuId) || pickerSkus[0] || null;
  const activeSpecPrice = activeSku?.price ?? specPickerItem?.price ?? 0;
  const activeSpecOriginalPrice = activeSku?.originalPrice ?? specPickerItem?.originalPrice ?? null;
  const activeSpecBoxFee = activeSku?.boxFee ?? specPickerItem?.boxFee ?? 0;
  const activeSkuOutOfStock = activeSku?.stock === 0;
  const activeSpecSummary = (() => {
    if (!specPickerItem) return '';
    const parts: string[] = [];
    const skuText = (activeSku?.spec || '').trim();
    if (
      skuText &&
      (pickerSkus.length > 1 ||
        (pickerAttrs.length === 0 && !/^(默认|标准|常规)$/.test(skuText)))
    ) {
      parts.push(skuText);
    }
    for (const group of pickerAttrs) {
      const val = (selectedAttrs[group.name] || group.values?.[0]?.value || '').trim();
      if (val && !parts.includes(val)) {
        parts.push(val);
      }
    }
    return parts.join(' · ');
  })();

  const specMaxAddQty = useMemo(() => {
    if (!specPickerItem || activeSkuOutOfStock) return 0;
    const rawStock =
      typeof activeSku?.stock === 'number' && activeSku.stock > 0
        ? activeSku.stock
        : specPickerItem.stock > 0
          ? specPickerItem.stock
          : 20;
    const maxLineQty = Math.min(rawStock, 20);
    const skuKey = activeSku?.id || '';
    const specKey = activeSpecSummary || '';
    const existingQty = cart
      .filter(
        line =>
          line.restaurant.id === activeRestaurantId &&
          line.menuItem.id === specPickerItem.id &&
          (line.selectedSkuId || '') === skuKey &&
          (line.selectedSpec || '') === specKey,
      )
      .reduce((sum, line) => sum + line.quantity, 0);
    return Math.max(0, maxLineQty - existingQty);
  }, [specPickerItem, activeSku, activeSkuOutOfStock, activeSpecSummary, cart, activeRestaurantId]);

  useEffect(() => {
    if (specMaxAddQty > 0 && specQty > specMaxAddQty) {
      setSpecQty(specMaxAddQty);
    }
  }, [specMaxAddQty, specQty]);

  const activeSpecUnitSubtotal = roundMoney(activeSpecPrice * specQty);
  const activeSpecTotalBoxFee = roundMoney(activeSpecBoxFee * specQty);
  const activeSpecGrandTotal = roundMoney(activeSpecUnitSubtotal + activeSpecTotalBoxFee);

  const confirmSpecSelection = (sourceEl?: HTMLElement | null) => {
    const targetRestaurant = data?.restaurant ?? displayRestaurant;
    if (!specPickerItem || !targetRestaurant || activeSkuOutOfStock || isShopClosed) return;
    if (specMaxAddQty <= 0) return;
    const countToAdd = Math.max(1, Math.min(specQty, specMaxAddQty));
    const selection: SpecSelection = {
      selectedSpec: activeSpecSummary || undefined,
      selectedSkuId: activeSku?.id || undefined,
      unitPrice: activeSpecPrice,
      boxFee: activeSpecBoxFee,
    };
    onAddItem(targetRestaurant, specPickerItem, selection, sourceEl, countToAdd);
    flyFromElement(sourceEl, { preferredTarget: 'shop-menu-bag' });
    setSpecPickerItem(null);
    if (addonOpen && activeSpecGrandTotal + 1e-6 >= targetGap) {
      setAddonOpen(false);
    }
  };

  const hasFatalError = !loading && (Boolean(error) || !data);
  const looksLikeAuthError = /(过期|失效|未登录|重新登录|重新连接)/.test(error);
  const primaryDisplayTotal =
    personalCouponStatus.couponDiscount > 0
      ? estimatedAfterPersonalCoupon
      : Math.max(0, roundMoney(shopCartTotal - shopPromoDiscount));

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[#FCFBFA]">
      {/* Invisible bottom-anchored drop target so even the very first 0->1 add-to-bag orb flies cleanly into the bag icon */}
      <div
        ref={bagTargetRef}
        aria-hidden="true"
        className="pointer-events-none absolute right-0 bottom-0 left-0 z-0 h-16"
      />

      {/* Main Drawer Content Shell (subtly recesses in depth when In-Drawer Spec Sheet opens) */}
      <motion.div
        animate={
          specPickerItem && !reduced
            ? { scale: 0.985, opacity: 0.88 }
            : { scale: 1, opacity: 1 }
        }
        transition={SHEET_TRANSITION}
        className="flex min-h-0 flex-1 flex-col overflow-hidden origin-top will-change-transform"
      >
        {/* Sticky Top Header: 0ms Warm-Up Store Hero + Fixed In-Store Search + Banners + Mobile Category Pills */}
        <div
          className={`relative z-10 shrink-0 border-b border-orange-900/[0.06] bg-[#FCFBF9]/95 backdrop-blur-md transition-shadow duration-200 ${
            isScrolled ? 'shadow-[0_10px_26px_-18px_rgba(15,23,42,0.2)]' : ''
          }`}
        >
          {/* Store Hero */}
          <div className="px-4 pt-3 pb-2.5 sm:px-5">
            {displayRestaurant ? (
              <div>
                <div className="flex items-start gap-3">
                  <div className="h-12 w-12 shrink-0 overflow-hidden rounded-2xl border border-orange-900/[0.07] bg-orange-50/50 shadow-2xs sm:h-[52px] sm:w-[52px]">
                    <DishImage
                      src={displayRestaurant.imageUrl}
                      alt={displayRestaurant.name}
                      category={displayRestaurant.categories?.[0] || '主食'}
                      iconSize={20}
                      priority
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="badge-meituan-soft inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold">
                          <Store size={11} aria-hidden="true" />
                          {sourceMode === 'live_headless' || displayRestaurant.sourceType === 'live_real'
                            ? '美团实时菜单'
                            : '门店菜单'}
                        </span>
                        {isShopClosed && (
                          <span className="rounded-full bg-[#F4EFE8] px-2.5 py-0.5 text-[11px] font-bold text-slate-700 ring-1 ring-orange-900/[0.06]">
                            暂停营业
                          </span>
                        )}
                        {loading && !data && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 px-2 py-0.5 text-[11px] font-semibold text-orange-700 ring-1 ring-orange-200/70">
                            <Loader2 size={10} aria-hidden="true" className="motion-safe:animate-spin" />
                            <span>同步菜品中…</span>
                          </span>
                        )}
                      </div>

                      {canUseBridgeOpen && (orderUrl || canOpenMeituan) ? (
                        <button
                          type="button"
                          disabled={openingMeituan}
                          onClick={handleOpenRealShop}
                          className="pressable inline-flex items-center gap-1 rounded-full bg-orange-50 px-2.5 py-1 text-[11px] font-semibold text-orange-700 ring-1 ring-orange-200/80 transition-colors hover:bg-orange-100/80 disabled:opacity-60"
                        >
                          {openingMeituan ? (
                            <Loader2 size={11} aria-hidden="true" className="motion-safe:animate-spin" />
                          ) : (
                            <ExternalLink size={11} aria-hidden="true" />
                          )}
                          <span>{openingMeituan ? '打开中…' : '在美团打开'}</span>
                        </button>
                      ) : orderUrl ? (
                        <a
                          href={orderUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition-colors hover:bg-orange-50 hover:text-orange-700"
                        >
                          <span>在美团打开</span>
                          <ExternalLink size={11} aria-hidden="true" />
                        </a>
                      ) : null}
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 tabular-nums">
                      <span className="inline-flex items-center gap-1 font-bold text-slate-900">
                        <Star
                          size={12}
                          aria-hidden="true"
                          className="text-amber-500"
                          fill="currentColor"
                        />
                        {displayRestaurant.rating}
                        {displayRestaurant.ratingCount > 0 && (
                          <span className="font-normal text-slate-500">
                            ({displayRestaurant.ratingCount}+)
                          </span>
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock3 size={12} aria-hidden="true" className="text-slate-500" />
                        约 {displayRestaurant.avgDeliveryTime} 分钟
                      </span>
                      {typeof displayRestaurant.distanceKm === 'number' &&
                        Number.isFinite(displayRestaurant.distanceKm) && (
                          <span className="inline-flex items-center gap-1">
                            <Navigation size={11} aria-hidden="true" className="text-slate-500" />
                            {displayRestaurant.distanceKm.toFixed(1)}km
                          </span>
                        )}
                      <span>起送 ¥{formatMoney(displayRestaurant.minOrderAmount)}</span>
                      {displayRestaurant.deliveryFee === 0 ? (
                        <span className="font-semibold text-emerald-700">免配送费</span>
                      ) : (
                        <span>配送 ¥{formatMoney(displayRestaurant.deliveryFee)}</span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Collapsible Secondary Store Notice & Promo Badges (gracefully folds when scrolling dishes) */}
                <CollapsePresence
                  show={
                    !isScrolled &&
                    Boolean(
                      storePromoBadges.length > 0 ||
                        personalCouponStatus.bestOverall ||
                        displayRestaurant.description ||
                        displayRestaurant.openingHours,
                    )
                  }
                >
                  <div className="mt-2.5 space-y-2 border-t border-slate-900/[0.06] pt-2">
                    {(displayRestaurant.description || displayRestaurant.openingHours) && (
                      <p className="truncate text-[11px] text-slate-500">
                        {displayRestaurant.openingHours
                          ? `营业 ${displayRestaurant.openingHours}`
                          : ''}
                        {displayRestaurant.openingHours && displayRestaurant.description ? ' · ' : ''}
                        {displayRestaurant.description || ''}
                      </p>
                    )}
                    {(storePromoBadges.length > 0 || personalCouponStatus.bestOverall) && (
                      <div
                        className="flex flex-wrap items-center gap-1.5"
                        aria-label="门店满减与个人神券"
                      >
                        {personalCouponStatus.bestOverall && (
                          <span
                            title={`${personalCouponStatus.bestOverall.title} · ${personalCouponStatus.bestOverall.priceLimit || (personalCouponStatus.bestOverall.threshold > 0 ? `满${formatMoney(personalCouponStatus.bestOverall.threshold)}可用` : '无门槛')}（仅只读试算，实际用券在美团确认）`}
                            className="inline-flex items-center gap-1 rounded-md bg-gradient-to-r from-rose-50 via-amber-50/90 to-orange-50 px-2 py-0.5 text-[11px] font-extrabold text-rose-700 ring-1 ring-rose-300/90 tabular-nums"
                          >
                            <TicketPercent size={11} aria-hidden="true" className="shrink-0" />
                            <span>
                              {personalCouponStatus.bestOverall.threshold > 0
                                ? `可用你的 ¥${formatMoney(personalCouponStatus.bestOverall.amount)} 神券（满${formatMoney(personalCouponStatus.bestOverall.threshold)}）`
                                : `可用你的 ¥${formatMoney(personalCouponStatus.bestOverall.amount)} 无门槛神券`}
                            </span>
                          </span>
                        )}
                        {storePromoBadges.map(badge => (
                          <span
                            key={badge}
                            className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-0.5 text-[11px] font-bold text-rose-700 ring-1 ring-rose-200/80 tabular-nums"
                          >
                            <TicketPercent size={11} aria-hidden="true" className="shrink-0" />
                            <span>{badge}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </CollapsePresence>

                {/* 0 步满券黄金组合快车道（有可用满减神券 + 购物袋为空 + 菜单就绪时展示，可随时收起） */}
                <CollapsePresence
                  show={Boolean(
                    !isScrolled &&
                      !loading &&
                      !hasFatalError &&
                      !isShopClosed &&
                      shopCartCount === 0 &&
                      goldenCombo &&
                      !goldenComboDismissed,
                  )}
                >
                  {goldenCombo && (
                    <div
                      aria-label="满券黄金组合快车道"
                      className="mt-2.5 rounded-2xl border border-orange-200/90 bg-gradient-to-r from-[#FFF9F2] via-[#FFF4E8] to-[#FFF1F2]/75 px-3 py-2.5 shadow-2xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] leading-snug">
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-gradient-to-r from-orange-600 to-rose-600 px-1.5 py-0.5 text-[10px] font-extrabold text-white shadow-2xs">
                              <TicketPercent size={10} aria-hidden="true" />
                              <span>神券快车道</span>
                            </span>
                            {goldenCombo.coupon.isExpiringSoon && (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-rose-100/95 px-2 py-0.5 text-[10px] font-extrabold text-rose-800 ring-1 ring-rose-300/80">
                                <span
                                  aria-hidden="true"
                                  className={`h-1.5 w-1.5 rounded-full bg-rose-600 ${
                                    reduced ? '' : 'pulse-soft-rose'
                                  }`}
                                />
                                <span>{goldenCombo.coupon.expireLabel || '今天到期'} · 优先用掉</span>
                              </span>
                            )}
                            {goldenCombo.meetsMinOrder ? (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800 ring-1 ring-emerald-200/80">
                                <CheckCircle2 size={10} aria-hidden="true" />
                                <span>已过起送价</span>
                              </span>
                            ) : (
                              <span className="inline-flex shrink-0 items-center rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900 ring-1 ring-amber-300/80 tabular-nums">
                                还差 ¥{formatMoney(goldenCombo.minOrderGap)} 起送
                              </span>
                            )}
                            <span className="font-extrabold text-orange-950 tabular-nums">
                              {goldenCombo.mode === 'single'
                                ? `用掉手头满 ${formatMoney(goldenCombo.coupon.threshold)} 减 ${formatMoney(goldenCombo.coupon.amount)} 神券：点这道主菜直享神券（立省 ¥${formatMoney(goldenCombo.couponDiscount)}）`
                                : `用掉手头满 ${formatMoney(goldenCombo.coupon.threshold)} 减 ${formatMoney(goldenCombo.coupon.amount)} 神券：小呆帮你配好 1 套满券黄金组合（立省 ¥${formatMoney(goldenCombo.couponDiscount)}）`}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          aria-label="收起满券黄金组合推荐"
                          onClick={() => setGoldenComboDismissed(true)}
                          className="hit-expand pressable flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/85 text-slate-500 ring-1 ring-orange-200/80 transition-colors hover:bg-white hover:text-slate-800"
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 flex-1 text-[11px] text-slate-700 tabular-nums">
                          <span className="block truncate font-semibold text-slate-800">
                            {goldenCombo.mode === 'single'
                              ? `招牌主菜：${goldenCombo.items[0].name}`
                              : `${goldenCombo.items[0].name} + ${goldenCombo.items[1].name}`}
                          </span>
                          <span className="mt-0.5 inline-flex items-baseline gap-1.5 text-[11px] text-slate-600">
                            <span>
                              券后约{' '}
                              <strong className="font-extrabold text-rose-700">
                                ¥{formatMoney(goldenCombo.afterCouponTotal)}
                              </strong>
                            </span>
                            <span className="text-slate-500 line-through">
                              ¥{formatMoney(goldenCombo.subtotal)}
                            </span>
                          </span>
                        </div>

                        <TactileButton
                          type="button"
                          onClick={event => handleAddGoldenCombo(event.currentTarget)}
                          className="btn-accent-primary inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full px-3 py-1 text-[11px] font-extrabold text-white shadow-2xs transition-colors"
                        >
                          <span>
                            {goldenCombo.mode === 'single' ? '一键直享入袋' : '一键整套入袋'}
                          </span>
                          <ArrowRight size={12} aria-hidden="true" />
                        </TactileButton>
                      </div>
                    </div>
                  )}
                </CollapsePresence>
              </div>
            ) : (
              <div className="flex items-center gap-3" aria-busy="true">
                <div className="skeleton-shimmer h-12 w-12 shrink-0 rounded-xl" />
                <div className="flex-1 space-y-2">
                  <div className="skeleton-shimmer h-4 w-36 rounded-md" />
                  <div className="skeleton-shimmer h-3 w-56 rounded-md" />
                </div>
              </div>
            )}
          </div>

          {/* Fixed In-Store Dish Search + Refresh Control */}
          <div className="flex items-center gap-2 px-4 pb-2.5 sm:px-5">
            <div className="relative flex-1">
              <label htmlFor={dishSearchId} className="sr-only">
                店内搜菜
              </label>
              <Search
                size={15}
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-slate-500"
              />
              <input
                id={dishSearchId}
                type="search"
                disabled={loading && !data}
                value={dishSearch}
                onChange={event => {
                  setDishSearch(event.target.value);
                  setIsScrolled(false);
                  if (dishScrollRef.current && dishScrollRef.current.scrollTop > 0) {
                    dishScrollRef.current.scrollTop = 0;
                  }
                }}
                placeholder={
                  loading && !data
                    ? '正在加载门店菜品…'
                    : items.length > 0
                      ? `搜本店菜品（${items.length}道）`
                      : '搜本店菜品'
                }
                className="min-h-[40px] w-full rounded-2xl border border-orange-900/[0.09] bg-[#FAF7F2] py-2 pr-24 pl-9 text-base text-slate-900 placeholder:text-slate-500 transition-colors focus:border-orange-600 focus:bg-white focus:ring-2 focus:ring-orange-600/20 focus:outline-none disabled:opacity-65 sm:text-sm"
              />
              <div className="absolute top-1/2 right-2 flex -translate-y-1/2 items-center gap-1">
                <AnimatePresence initial={false}>
                  {normalizedDishSearch && (
                    <motion.span
                      key="search-hit-pill"
                      initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.88 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.88 }}
                      transition={{ duration: 0.14, ease: EXPO_OUT }}
                      className="rounded-full bg-orange-100/90 px-2 py-0.5 text-[11px] font-bold text-orange-800 tabular-nums"
                    >
                      {visibleItems.length} 道
                    </motion.span>
                  )}
                  {dishSearch && (
                    <motion.button
                      key="search-clear-btn"
                      type="button"
                      aria-label="清空店内搜索"
                      initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.8 }}
                      transition={SPRING_SNAPPY}
                      onClick={() => setDishSearch('')}
                      className="hit-expand pressable flex h-6 w-6 items-center justify-center rounded-full bg-white text-slate-600 shadow-2xs ring-1 ring-slate-900/10 transition-colors hover:bg-slate-100 hover:text-slate-900"
                    >
                      <X size={13} aria-hidden="true" />
                    </motion.button>
                  )}
                </AnimatePresence>
              </div>
            </div>

            <TactileButton
              type="button"
              disabled={refreshing || (loading && !data)}
              aria-label="刷新门店最新菜单"
              title="刷新门店最新菜单"
              onClick={() => void fetchMenu(true)}
              className="hit-expand inline-flex h-10 shrink-0 items-center gap-1.5 rounded-2xl border border-orange-900/[0.09] bg-white px-3 text-xs font-semibold text-slate-700 shadow-2xs transition-colors hover:border-orange-200 hover:bg-orange-50/60 hover:text-orange-800 disabled:opacity-60"
            >
              <RefreshCw
                size={13}
                aria-hidden="true"
                className={
                  refreshing || (loading && !data) ? 'motion-safe:animate-spin text-orange-700' : ''
                }
              />
              <span className="hidden sm:inline">{refreshing ? '刷新中' : '刷新菜单'}</span>
            </TactileButton>
          </div>

          {/* Collapsible Alert / Verification / Recovery Banners */}
          <div className="px-4 sm:px-5">
            <CollapsePresence show={Boolean(isShopClosed && !hasFatalError)}>
              <div
                role="alert"
                className="mb-2.5 flex items-start gap-2 rounded-xl border border-slate-300 bg-slate-100/90 px-3 py-2 text-xs text-slate-700"
              >
                <AlertTriangle size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-700" />
                <span>该门店当前已打烊或休息中，暂不可加购下单。</span>
              </div>
            </CollapsePresence>

            {/* 个人神券加载失败温和提示（不再静默吞错） */}
            <CollapsePresence
              show={Boolean(
                meituanLoggedIn &&
                  isLiveRealShop &&
                  couponsError &&
                  personalCoupons.length === 0 &&
                  !couponsErrorDismissed &&
                  !hasFatalError,
              )}
            >
              <div
                role="status"
                className="mb-2.5 flex items-center justify-between gap-2 rounded-xl border border-amber-200/85 bg-[#FFFBF2] px-3 py-2 text-xs text-amber-950"
              >
                <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
                  <TicketPercent size={13} aria-hidden="true" className="shrink-0 text-amber-700" />
                  <span className="truncate">
                    个人神券暂未同步（{couponsError}），当前按门店价展示
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={couponsRetrying}
                    onClick={() => void loadPersonalCoupons(true)}
                    className="pressable inline-flex items-center gap-1 rounded-lg border border-amber-300/80 bg-white px-2 py-1 text-[11px] font-semibold text-amber-900 transition-colors hover:bg-amber-50 disabled:opacity-60"
                  >
                    <RefreshCw
                      size={11}
                      aria-hidden="true"
                      className={couponsRetrying ? 'motion-safe:animate-spin' : ''}
                    />
                    <span>{couponsRetrying ? '同步中' : '重试'}</span>
                  </button>
                  <button
                    type="button"
                    aria-label="忽略神券同步提示"
                    onClick={() => setCouponsErrorDismissed(true)}
                    className="hit-expand pressable flex h-6 w-6 items-center justify-center rounded-full text-amber-700 transition-colors hover:bg-amber-100/80 hover:text-amber-950"
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </CollapsePresence>

            <CollapsePresence show={Boolean(refreshError)}>
              <div
                role="alert"
                className="mb-2.5 flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <AlertTriangle size={14} aria-hidden="true" className="shrink-0 text-rose-700" />
                  <span className="truncate">刷新失败：{refreshError}（已保留当前菜单）</span>
                </span>
                <button
                  type="button"
                  disabled={refreshing}
                  onClick={() => void fetchMenu(true)}
                  className="pressable shrink-0 rounded-lg bg-white px-2.5 py-1 font-semibold text-rose-800 shadow-2xs transition-colors hover:bg-rose-100 disabled:opacity-60"
                >
                  重试
                </button>
              </div>
            </CollapsePresence>

            <CollapsePresence show={Boolean(data && isAuthIssue && !needsVerification)}>
              <div
                role="alert"
                className="mb-2.5 space-y-2 rounded-xl border border-orange-300 bg-orange-50/95 p-3 text-xs text-orange-950"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle
                    size={15}
                    aria-hidden="true"
                    className="mt-0.5 shrink-0 text-orange-700"
                  />
                  <div className="min-w-0 flex-1">
                    <strong className="block font-bold">美团登录状态已过期</strong>
                    <p className="mt-0.5 text-orange-900">
                      {menuError || '重新连一下美团账号即可查看这家店的完整实时菜单。'}
                    </p>
                  </div>
                </div>
                {onOpenMeituanAuth && (
                  <TactileButton
                    type="button"
                    onClick={onOpenMeituanAuth}
                    className="inline-flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-lg bg-orange-700 px-3 py-1.5 font-bold text-white transition-colors hover:bg-orange-800"
                  >
                    <Store size={13} aria-hidden="true" />
                    <span>重新连接美团</span>
                  </TactileButton>
                )}
              </div>
            </CollapsePresence>

            <CollapsePresence show={Boolean(data && needsVerification)}>
              <div
                role="alert"
                className="mb-2.5 space-y-2.5 rounded-[20px] border border-amber-200/80 bg-[#FFFBF2] p-3.5 text-xs text-amber-950"
              >
                <div className="flex items-start gap-2">
                  <ShieldAlert
                    size={15}
                    aria-hidden="true"
                    className="mt-0.5 shrink-0 text-amber-700"
                  />
                  <div className="min-w-0 flex-1">
                    <strong className="block font-bold">查看这家店菜单需要先完成美团安全验证</strong>
                    <p className="text-pretty mt-0.5 text-amber-900">
                      {menuError || '点下面按钮完成一次滑块验证，再点「重新加载菜单」即可。'}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <TactileButton
                    type="button"
                    disabled={openingVerify}
                    onClick={handleOpenVerify}
                    className="btn-meituan-soft inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-2xl px-3.5 py-1.5 font-bold transition-colors disabled:opacity-60"
                  >
                    {openingVerify ? (
                      <Loader2 size={13} aria-hidden="true" className="motion-safe:animate-spin" />
                    ) : (
                      <ExternalLink size={13} aria-hidden="true" />
                    )}
                    <span>{openingVerify ? '正在打开…' : '去完成安全验证'}</span>
                  </TactileButton>
                  <TactileButton
                    type="button"
                    disabled={refreshing}
                    onClick={() => void fetchMenu(true)}
                    className="btn-ink-warm inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-2xl px-3.5 py-1.5 font-semibold transition-colors disabled:opacity-60"
                  >
                    <RefreshCw
                      size={13}
                      aria-hidden="true"
                      className={refreshing ? 'motion-safe:animate-spin' : ''}
                    />
                    <span>{refreshing ? '加载中…' : '重新加载菜单'}</span>
                  </TactileButton>
                </div>
              </div>
            </CollapsePresence>

            <CollapsePresence
              show={Boolean(data && menuError && !needsVerification && !isAuthIssue)}
            >
              <div
                role="status"
                className="mb-2.5 space-y-2 rounded-[20px] border border-amber-200/80 bg-[#FFFBF2] p-3.5 text-xs text-amber-950"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle
                    size={14}
                    aria-hidden="true"
                    className="mt-0.5 shrink-0 text-amber-700"
                  />
                  <span>{menuError}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={refreshing}
                    onClick={() => void fetchMenu(true)}
                    className="pressable inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-amber-900/15 bg-white px-3 py-1 font-semibold text-amber-950 transition-colors hover:bg-amber-50 disabled:opacity-60"
                  >
                    <RefreshCw
                      size={12}
                      aria-hidden="true"
                      className={refreshing ? 'motion-safe:animate-spin' : ''}
                    />
                    <span>重新加载菜单</span>
                  </button>
                  {canUseBridgeOpen && (orderUrl || canOpenMeituan) && (
                    <button
                      type="button"
                      disabled={openingMeituan}
                      onClick={handleOpenRealShop}
                      className="btn-meituan-soft pressable inline-flex min-h-[34px] items-center gap-1 rounded-xl px-3 py-1 font-bold transition-colors disabled:opacity-60"
                    >
                      <ExternalLink size={12} aria-hidden="true" />
                      <span>在美团打开这家店</span>
                    </button>
                  )}
                </div>
              </div>
            </CollapsePresence>
          </div>

          {/* Mobile Horizontal Category Pill Rail (md:hidden) */}
          <div className="md:hidden">
            <CollapsePresence
              show={!loading && !hasFatalError && dedupedCategories.length > 1 && !normalizedDishSearch}
            >
              <div className="px-4 pb-2.5">
                <div
                  ref={mobileTabListRef}
                  role="tablist"
                  aria-label="菜品分类"
                  onScroll={updateMobileTabsFade}
                  onKeyDown={handleMobileCategoryKeyDown}
                  className={`no-scrollbar flex gap-1.5 overflow-x-auto pb-0.5 ${
                    mobileTabsScrollable ? 'scroll-fade-x pr-6' : ''
                  }`}
                >
                  {dedupedCategories.map(cat => {
                    const active = activeCategory === cat;
                    const catCartQty = categoryCartCounts.get(cat) || 0;
                    return (
                      <button
                        key={cat}
                        ref={el => {
                          mobileTabRefs.current[cat] = el;
                        }}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        tabIndex={active ? 0 : -1}
                        onClick={() => selectCategory(cat, { source: 'mobile' })}
                        className={`pressable relative z-10 inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                          active
                            ? 'text-white'
                            : 'bg-[#F3F0EB] text-slate-700 hover:bg-[#EAE5DC]'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="shop-menu-mobile-cat"
                            transition={SPRING_SNAPPY}
                            aria-hidden="true"
                            className="btn-ink-warm absolute inset-0 -z-10 rounded-full shadow-2xs"
                          />
                        )}
                        <span>{cat}</span>
                        <AnimatePresence initial={false}>
                          {catCartQty > 0 && (
                            <motion.span
                              key={`m-badge-${cat}`}
                              initial={reduced ? { opacity: 0 } : { scale: 0.4, opacity: 0 }}
                              animate={{ scale: 1, opacity: 1 }}
                              exit={reduced ? { opacity: 0 } : { scale: 0.4, opacity: 0 }}
                              transition={SPRING_DELIGHT}
                              aria-label={`已选 ${catCartQty} 份`}
                              className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-orange-600 px-1 text-[10px] font-extrabold text-white tabular-nums"
                            >
                              {catCartQty}
                            </motion.span>
                          )}
                        </AnimatePresence>
                      </button>
                    );
                  })}
                </div>
              </div>
            </CollapsePresence>
          </div>
        </div>

        {/* Main Split Body: Desktop Left Category Rail + Right Independent Dish Scroller */}
        {hasFatalError ? (
          <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-5 py-8">
            <div className="w-full max-w-sm space-y-3">
              <EmptyState
                title="门店菜单暂时打不开"
                description={error || '请稍后重试'}
                actionLabel="重新加载菜单"
                onAction={() => void fetchMenu(false)}
              />
              {looksLikeAuthError && onOpenMeituanAuth && (
                <TactileButton
                  type="button"
                  onClick={onOpenMeituanAuth}
                  className="btn-meituan-soft flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-2xl px-4 py-2.5 text-xs font-extrabold transition-colors"
                >
                  <Store size={14} aria-hidden="true" />
                  <span>重新连接美团</span>
                </TactileButton>
              )}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Desktop Fixed Left Category Rail */}
            <aside
              aria-label="菜品分类目录"
              className="hidden w-[156px] shrink-0 flex-col gap-1 overflow-y-auto overscroll-contain border-r border-orange-900/[0.06] bg-[#F6F2EC]/80 px-2 py-2.5 md:flex"
            >
              {loading && !data ? (
                SKELETON_RAIL_ROWS.map(row => (
                  <div
                    key={row}
                    className="rounded-xl px-2.5 py-2.5"
                    aria-hidden="true"
                  >
                    <div className="skeleton-shimmer h-3.5 w-20 rounded-md" />
                    <div className="skeleton-shimmer mt-1.5 h-2.5 w-10 rounded-md" />
                  </div>
                ))
              ) : (
                <div
                  role="tablist"
                  aria-orientation="vertical"
                  aria-label="菜品分类"
                  onKeyDown={handleDesktopCategoryKeyDown}
                  className="flex flex-col gap-1"
                >
                  {dedupedCategories.map(cat => {
                    const active = !normalizedDishSearch && activeCategory === cat;
                    const count = categoryItemCounts.get(cat) ?? 0;
                    const catCartQty = categoryCartCounts.get(cat) || 0;
                    return (
                      <button
                        key={cat}
                        ref={el => {
                          desktopRailRefs.current[cat] = el;
                        }}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        tabIndex={active ? 0 : -1}
                        onClick={() =>
                          selectCategory(cat, {
                            clearSearch: Boolean(normalizedDishSearch),
                            source: 'desktop',
                          })
                        }
                        className={`pressable relative z-10 flex w-full items-start justify-between gap-1.5 rounded-xl px-3 py-2.5 text-left transition-colors ${
                          active
                            ? 'text-slate-950'
                            : 'text-slate-600 hover:bg-white/60 hover:text-slate-900'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="shop-menu-desktop-rail"
                            transition={SPRING_SMOOTH}
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-xl bg-white shadow-[0_2px_10px_-4px_rgba(15,23,42,0.14)] ring-1 ring-slate-900/[0.06]"
                          >
                            <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r-full bg-orange-600" />
                          </motion.span>
                        )}
                        <span className="min-w-0 flex-1">
                          <span
                            className={`block line-clamp-2 text-xs leading-snug ${
                              active ? 'font-extrabold text-slate-950' : 'font-semibold'
                            }`}
                          >
                            {cat}
                          </span>
                          <span className="mt-0.5 block text-[10px] font-medium text-slate-500 tabular-nums">
                            {count} 道
                          </span>
                        </span>
                        <AnimatePresence initial={false}>
                          {catCartQty > 0 && (
                            <motion.span
                              key={`d-badge-${cat}`}
                              initial={reduced ? { opacity: 0 } : { scale: 0.4, opacity: 0 }}
                              animate={{ scale: 1, opacity: 1 }}
                              exit={reduced ? { opacity: 0 } : { scale: 0.4, opacity: 0 }}
                              transition={SPRING_DELIGHT}
                              aria-label={`${cat}已选 ${catCartQty} 份`}
                              className="mt-0.5 inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-orange-600 px-1 text-[10px] font-extrabold text-white shadow-2xs"
                            >
                              <RollingNumber value={catCartQty} />
                            </motion.span>
                          )}
                        </AnimatePresence>
                      </button>
                    );
                  })}
                </div>
              )}
            </aside>

            {/* Right Independent Scrollable Dish Area */}
            <div
              ref={dishScrollRef}
              onScroll={handleDishScroll}
              className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5"
            >
              {loading && !data ? (
                <div className="space-y-3" aria-busy="true" aria-label="正在加载门店菜单">
                  <div className="flex items-center justify-between">
                    <div className="skeleton-shimmer h-4 w-24 rounded-md" />
                    <div className="skeleton-shimmer h-3 w-16 rounded-md" />
                  </div>
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    {SKELETON_CARDS.map(idx => (
                      <div
                        key={idx}
                        className="flex items-start gap-3 rounded-[20px] border border-slate-900/[0.06] bg-white p-3"
                      >
                        <div className="skeleton-shimmer h-[84px] w-[84px] shrink-0 rounded-2xl" />
                        <div className="flex min-h-[84px] min-w-0 flex-1 flex-col justify-between py-0.5">
                          <div className="space-y-2">
                            <div className="skeleton-shimmer h-4 w-3/4 rounded-md" />
                            <div className="skeleton-shimmer h-3 w-1/2 rounded-md" />
                          </div>
                          <div className="flex items-center justify-between pt-2">
                            <div className="skeleton-shimmer h-5 w-14 rounded-md" />
                            <div className="skeleton-shimmer h-8 w-16 rounded-full" />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {/* Section / Search Context Header */}
                  {items.length > 0 && (
                    <div className="flex items-center justify-between gap-2 text-xs">
                      {normalizedDishSearch ? (
                        <>
                          <span className="min-w-0 truncate font-semibold text-slate-700 tabular-nums">
                            全店搜索「{dishSearch.trim()}」· 共 {visibleItems.length} 道
                          </span>
                          <button
                            type="button"
                            onClick={() => setDishSearch('')}
                            className="pressable shrink-0 font-semibold text-orange-700 hover:underline"
                          >
                            返回分类浏览
                          </button>
                        </>
                      ) : (
                        <>
                          <h3 className="display-heading text-sm font-extrabold text-slate-900">
                            {activeCategory}
                          </h3>
                          <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                            共 {visibleItems.length} 道菜品
                          </span>
                        </>
                      )}
                    </div>
                  )}

                  {/* Smooth Category / Search Transition Wrapper */}
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={`${activeCategory}|${normalizedDishSearch}`}
                      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
                      transition={{ duration: 0.14, ease: EXPO_OUT }}
                    >
                      {visibleItems.length === 0 ? (
                        items.length === 0 ? (
                          <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-slate-900/14 bg-white/80 px-6 py-8 text-center">
                            <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-50 text-orange-700 shadow-2xs ring-1 ring-orange-200/70">
                              <Store size={22} aria-hidden="true" />
                            </span>
                            <strong className="text-sm font-bold text-slate-900">
                              暂未获取到该店菜单
                            </strong>
                            <p className="text-pretty mt-1 max-w-xs text-xs leading-relaxed text-slate-600">
                              {menuError ||
                                '这家店的菜单暂时没有加载出来，你可以重试加载，或直接去美团打开这家店点单。'}
                            </p>
                            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                              <TactileButton
                                type="button"
                                disabled={refreshing}
                                onClick={() => {
                                  if (!refreshing) void fetchMenu(true);
                                }}
                                className="btn-ink-warm inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-4.5 py-2 text-xs font-semibold transition-colors disabled:opacity-60"
                              >
                                <RefreshCw
                                  size={13}
                                  aria-hidden="true"
                                  className={refreshing ? 'motion-safe:animate-spin' : ''}
                                />
                                <span>{refreshing ? '加载中…' : '重新加载菜单'}</span>
                              </TactileButton>
                              {canUseBridgeOpen && (orderUrl || canOpenMeituan) ? (
                                <TactileButton
                                  type="button"
                                  disabled={openingMeituan}
                                  onClick={handleOpenRealShop}
                                  className="btn-meituan-soft inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-4.5 py-2 text-xs font-bold transition-colors disabled:opacity-60"
                                >
                                  <ExternalLink size={13} aria-hidden="true" />
                                  <span>{openingMeituan ? '打开中…' : '在美团打开这家店'}</span>
                                </TactileButton>
                              ) : orderUrl ? (
                                <a
                                  href={orderUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="btn-meituan-soft pressable inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-4.5 py-2 text-xs font-bold transition-colors"
                                >
                                  <ExternalLink size={13} aria-hidden="true" />
                                  <span>在美团打开这家店</span>
                                </a>
                              ) : onOpenMeituanAuth && !meituanLoggedIn ? (
                                <TactileButton
                                  type="button"
                                  onClick={onOpenMeituanAuth}
                                  className="btn-meituan-soft inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-4.5 py-2 text-xs font-bold transition-colors"
                                >
                                  <Store size={13} aria-hidden="true" />
                                  <span>重新连接美团</span>
                                </TactileButton>
                              ) : null}
                            </div>
                          </div>
                        ) : normalizedDishSearch ? (
                          <EmptyState
                            title={`没找到「${dishSearch.trim()}」相关菜品`}
                            description="试试换个关键词，或清空搜索词浏览这家店全部菜品。"
                            actionLabel="清空搜索查看全部"
                            onAction={() => setDishSearch('')}
                          />
                        ) : (
                          <EmptyState
                            title="该分类下暂无菜品"
                            description="切换到「全部」查看该门店的其他可售商品。"
                            actionLabel="查看全部菜品"
                            onAction={() => selectCategory('全部')}
                          />
                        )
                      ) : (
                        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                          {visibleItems.map((item, idx) => {
                            const cartLine = cartLineByItemId.get(item.id);
                            const latestLine = latestCartLineByItemId.get(item.id);
                            const qty = cartQtyByItemId.get(item.id) || 0;
                            const multiSpec = hasSelectableSpecs(item);
                            const unavailable = item.isAvailable === false;
                            const addDisabled = isShopClosed || unavailable;
                            const hasBoxFee = typeof item.boxFee === 'number' && item.boxFee > 0;
                            const highlightTag = pickHighlightTag(item.tags);
                            const matchedAvoidTerms = avoidHitsByItemId.get(item.id) || [];
                            const targetRestaurant = data?.restaurant ?? displayRestaurant;
                            const isHighlighted = highlightedItemId === item.id;

                            return (
                              <motion.article
                                key={item.id}
                                ref={el => {
                                  dishCardRefs.current[item.id] = el;
                                }}
                                initial={reduced ? false : { opacity: 0, y: 8 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{
                                  duration: 0.2,
                                  delay: reduced ? 0 : staggerDelay(idx, 5, 0.025),
                                  ease: EXPO_OUT,
                                }}
                                className={`group hover-lift relative flex items-start gap-3 rounded-[20px] border bg-white p-3 shadow-[0_4px_16px_-10px_rgba(15,23,42,0.08)] transition-colors ${
                                  isHighlighted
                                    ? 'border-orange-500 ring-2 ring-orange-300/80'
                                    : qty > 0
                                      ? 'border-orange-300/75 ring-1 ring-orange-100'
                                      : matchedAvoidTerms.length > 0
                                        ? 'border-rose-200/85'
                                        : 'border-slate-900/[0.07]'
                                } ${unavailable ? 'opacity-65' : ''}`}
                              >
                                {/* 84x84 Rounded Dish Thumbnail */}
                                <div className="relative h-[84px] w-[84px] shrink-0 overflow-hidden rounded-2xl border border-orange-900/[0.06] bg-orange-50/40">
                                  <div
                                    className={`h-full w-full ${
                                      hasHover && !reduced
                                        ? 'transition-transform duration-300 ease-[var(--ease-out-expo)] group-hover:scale-[1.03]'
                                        : ''
                                    }`}
                                  >
                                    <DishImage
                                      src={item.imageUrl}
                                      alt={item.name}
                                      category={item.category}
                                      iconSize={24}
                                    />
                                  </div>
                                  {unavailable && (
                                    <span className="absolute inset-x-0 bottom-0 bg-[#241E1B]/75 py-0.5 text-center text-[10px] font-bold text-white">
                                      已售罄
                                    </span>
                                  )}
                                </div>

                                {/* Right Info & Action Column */}
                                <div className="flex min-h-[84px] min-w-0 flex-1 flex-col justify-between">
                                  <div>
                                    <strong className="block line-clamp-1 text-sm font-bold text-slate-900">
                                      {item.name}
                                    </strong>
                                    {matchedAvoidTerms.length > 0 && (
                                      <span
                                        role="note"
                                        title={`命中你的忌口/过敏原：${matchedAvoidTerms.join('、')}`}
                                        className="mt-1 inline-flex max-w-full items-center gap-1 rounded-md border border-rose-300/90 bg-rose-50 px-1.5 py-0.5 text-[10px] font-extrabold text-rose-700"
                                      >
                                        <ShieldAlert
                                          size={10}
                                          aria-hidden="true"
                                          className="shrink-0 text-rose-600"
                                        />
                                        <span className="truncate">
                                          含忌口/过敏原：{matchedAvoidTerms.slice(0, 2).join('、')}
                                          {matchedAvoidTerms.length > 2
                                            ? ` 等${matchedAvoidTerms.length}项`
                                            : ''}
                                        </span>
                                      </span>
                                    )}
                                    {item.description && (
                                      <p className="text-pretty mt-0.5 line-clamp-1 text-[11px] leading-relaxed text-slate-500">
                                        {item.description}
                                      </p>
                                    )}
                                    <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px] text-slate-600 tabular-nums">
                                      {highlightTag && (
                                        <span className="inline-flex items-center gap-0.5 rounded bg-orange-50 px-1.5 py-0.5 text-[10px] font-bold text-orange-700 ring-1 ring-orange-200/70">
                                          <Sparkles size={9} aria-hidden="true" />
                                          {highlightTag}
                                        </span>
                                      )}
                                      <span className="inline-flex items-center gap-0.5">
                                        <Flame size={10} aria-hidden="true" className="text-orange-600" />
                                        月售 {item.salesCount}
                                      </span>
                                      {item.rating > 0 && (
                                        <span className="inline-flex items-center gap-0.5 text-amber-700">
                                          <Star
                                            size={10}
                                            aria-hidden="true"
                                            className="text-amber-500"
                                            fill="currentColor"
                                          />
                                          {item.rating.toFixed(1)}
                                        </span>
                                      )}
                                      {hasBoxFee && (
                                        <span className="inline-flex items-center gap-0.5 rounded-md bg-[#F4EFE8] px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                          <Package size={9} aria-hidden="true" />
                                          打包 ¥{formatMoney(item.boxFee!)}
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  <div className="mt-2 flex items-end justify-between gap-2">
                                    <div className="flex flex-wrap items-baseline gap-1 tabular-nums">
                                      <strong className="text-[15px] font-extrabold text-slate-900">
                                        ¥{formatMoney(item.price)}
                                      </strong>
                                      {multiSpec && (
                                        <span className="text-[10px] font-semibold text-slate-500">
                                          起
                                        </span>
                                      )}
                                      {item.originalPrice && item.originalPrice > item.price && (
                                        <span className="text-[11px] text-slate-500 line-through">
                                          ¥{formatMoney(item.originalPrice)}
                                        </span>
                                      )}
                                    </div>

                                    {multiSpec ? (
                                      <div className="flex shrink-0 items-center gap-1.5">
                                        <AnimatePresence initial={false}>
                                          {qty > 0 && latestLine && !isShopClosed && (
                                            <motion.button
                                              key={`spec-dec-${item.id}`}
                                              type="button"
                                              initial={reduced ? { opacity: 0 } : { scale: 0.7, opacity: 0 }}
                                              animate={{ scale: 1, opacity: 1 }}
                                              exit={reduced ? { opacity: 0 } : { scale: 0.7, opacity: 0 }}
                                              transition={SPRING_SNAPPY}
                                              aria-label={
                                                qty === 1
                                                  ? `移除 ${item.name}`
                                                  : `快捷减少一份 ${item.name}`
                                              }
                                              title={
                                                latestLine.selectedSpec
                                                  ? `减一份（${latestLine.selectedSpec}）`
                                                  : '快捷减一份'
                                              }
                                              onClick={() =>
                                                onUpdateCartQuantity(
                                                  latestLine.id,
                                                  latestLine.quantity - 1,
                                                )
                                              }
                                              className="hit-expand pressable flex h-8 w-8 items-center justify-center rounded-full border border-orange-200 bg-orange-50 text-orange-700 transition-colors hover:bg-orange-100"
                                            >
                                              {qty === 1 ? (
                                                <Trash2 size={12} aria-hidden="true" />
                                              ) : (
                                                <Minus size={12} strokeWidth={2.5} aria-hidden="true" />
                                              )}
                                            </motion.button>
                                          )}
                                        </AnimatePresence>

                                        <TactileButton
                                          type="button"
                                          disabled={addDisabled}
                                          onClick={() => openSpecPicker(item)}
                                          className={`hit-expand relative inline-flex min-h-[34px] items-center justify-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                                            addDisabled
                                              ? 'bg-[#ECE7DF] text-slate-500'
                                              : 'btn-ink-warm'
                                          }`}
                                        >
                                          {!addDisabled && (
                                            <SlidersHorizontal size={11} aria-hidden="true" />
                                          )}
                                          <span>
                                            {isShopClosed ? '已打烊' : unavailable ? '已售罄' : '选规格'}
                                          </span>
                                          {qty > 0 && (
                                            <span
                                              aria-label={`已选 ${qty} 份`}
                                              className="absolute -top-1.5 -right-1.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-orange-600 px-1 text-[10px] font-extrabold text-white ring-2 ring-white"
                                            >
                                              <RollingNumber value={qty} />
                                            </span>
                                          )}
                                        </TactileButton>
                                      </div>
                                    ) : addDisabled ? (
                                      <span className="inline-flex min-h-[34px] shrink-0 items-center rounded-full bg-[#ECE7DF] px-3 py-1.5 text-xs font-semibold text-slate-500">
                                        {isShopClosed ? '已打烊' : '已售罄'}
                                      </span>
                                    ) : (
                                      <QuantityMorphControl
                                        quantity={qty}
                                        itemName={item.name}
                                        variant="pill"
                                        addLabel="加购"
                                        tone="accent"
                                        onAdd={sourceEl => {
                                          if (!targetRestaurant) return;
                                          onAddItem(targetRestaurant, item);
                                          flyFromElement(sourceEl, {
                                            preferredTarget: 'shop-menu-bag',
                                          });
                                        }}
                                        onIncrement={sourceEl => {
                                          if (!targetRestaurant) return;
                                          onAddItem(targetRestaurant, item);
                                          flyFromElement(sourceEl, {
                                            preferredTarget: 'shop-menu-bag',
                                          });
                                        }}
                                        onDecrement={() => {
                                          if (cartLine) {
                                            onUpdateCartQuantity(
                                              cartLine.id,
                                              cartLine.quantity - 1,
                                            );
                                          }
                                        }}
                                      />
                                    )}
                                  </div>
                                </div>
                              </motion.article>
                            );
                          })}
                        </div>
                      )}
                    </motion.div>
                  </AnimatePresence>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Fixed Elastic Bottom Bag Bar (smoothly slides in when shopCartCount > 0) */}
        <div className="relative z-20 shrink-0">
          <AnimatePresence initial={false}>
            {shopCartCount > 0 && (
              <motion.div
                key="shop-bag-bar"
                initial={reduced ? { opacity: 0 } : { y: '100%', opacity: 0.7 }}
                animate={{ y: 0, opacity: 1 }}
                exit={reduced ? { opacity: 0 } : { y: '100%', opacity: 0 }}
                transition={SHEET_TRANSITION}
                className="space-y-2 border-t border-orange-900/[0.07] bg-[#FCFBF9]/95 px-4 pt-3 pb-[max(0.875rem,env(safe-area-inset-bottom))] shadow-[0_-10px_28px_-14px_rgba(15,23,42,0.14)] backdrop-blur-md sm:px-5"
              >
                {/* Smart Add-On Horizontal Tray ("小呆凑单神器") */}
                <CollapsePresence show={Boolean(addonOpen && activeGapInfo)}>
                  <div
                    aria-label="小呆凑单神器推荐"
                    className="rounded-[20px] border border-orange-200/80 bg-gradient-to-br from-[#FFFBF5] via-orange-50/75 to-amber-50/50 p-3 shadow-2xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 rounded-md bg-gradient-to-r from-orange-600 to-rose-600 px-1.5 py-0.5 text-[10px] font-extrabold text-white shadow-2xs">
                            <Sparkles size={10} aria-hidden="true" />
                            <span>小呆凑单神器</span>
                          </span>
                          <span className="text-[11px] font-bold text-orange-950 tabular-nums">
                            {activeGapInfo?.prompt}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label="收起凑单推荐"
                        onClick={() => setAddonOpen(false)}
                        className="hit-expand pressable flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/90 text-slate-600 ring-1 ring-orange-200/80 transition-colors hover:bg-white hover:text-slate-900"
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </div>

                    {addonLoading && addonSuggestions.length === 0 ? (
                      <div
                        className="no-scrollbar -mx-1 flex gap-2.5 overflow-x-auto px-1 pt-2 pb-0.5"
                        aria-busy="true"
                      >
                        {[0, 1, 2].map(n => (
                          <div
                            key={n}
                            className="flex w-[216px] shrink-0 items-center gap-2.5 rounded-xl border border-orange-200/70 bg-white/90 p-2"
                          >
                            <div className="skeleton-shimmer h-12 w-12 shrink-0 rounded-xl" />
                            <div className="flex-1 space-y-1.5">
                              <div className="skeleton-shimmer h-3.5 w-24 rounded-md" />
                              <div className="skeleton-shimmer h-2.5 w-32 rounded-md" />
                              <div className="skeleton-shimmer h-5 w-16 rounded-full" />
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : addonSuggestions.length > 0 ? (
                      <div className="no-scrollbar scroll-fade-x -mx-1 flex gap-2.5 overflow-x-auto px-1 pt-2 pr-5 pb-0.5">
                        {addonSuggestions.map(addon => {
                          const multiSpec = hasSelectableSpecs(addon.item);
                          return (
                            <div
                              key={addon.item.id}
                              className="flex w-[224px] shrink-0 items-center gap-2.5 rounded-xl border border-orange-200/80 bg-white/95 p-2 shadow-2xs transition-colors hover:border-orange-300"
                            >
                              <div className="h-12 w-12 shrink-0 overflow-hidden rounded-xl border border-slate-900/[0.06] bg-orange-50/40">
                                <DishImage
                                  src={addon.item.imageUrl}
                                  alt={addon.item.name}
                                  category={addon.item.category}
                                  iconSize={18}
                                />
                              </div>
                              <div className="min-w-0 flex-1">
                                <strong className="block truncate text-xs font-bold text-slate-900">
                                  {addon.item.name}
                                </strong>
                                <span
                                  title={addon.reason}
                                  className={`mt-0.5 block truncate text-[10px] font-semibold ${
                                    addon.meetsGap ? 'text-rose-700' : 'text-orange-700'
                                  }`}
                                >
                                  {addon.reason}
                                </span>
                                <div className="mt-1.5 flex items-center justify-between gap-1.5 tabular-nums">
                                  <span className="text-xs font-extrabold text-slate-900">
                                    ¥{formatMoney(addon.item.price)}
                                    {multiSpec && (
                                      <span className="ml-0.5 text-[10px] font-medium text-slate-500">
                                        起
                                      </span>
                                    )}
                                  </span>
                                  <TactileButton
                                    type="button"
                                    aria-label={`凑单加购 ${addon.item.name}`}
                                    onClick={event => handlePickAddon(addon, event.currentTarget)}
                                    className="btn-accent-primary hit-expand inline-flex min-h-[26px] shrink-0 items-center gap-0.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold shadow-2xs transition-colors"
                                  >
                                    <Plus size={11} strokeWidth={2.6} aria-hidden="true" />
                                    <span>凑单</span>
                                  </TactileButton>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="pt-2 text-[11px] text-slate-600">
                        暂未找到更贴合的凑单小食，可以在上方菜品列表里自由挑选。
                      </p>
                    )}
                  </div>
                </CollapsePresence>

                {/* Min-Order Gap Progress Bar */}
                <CollapsePresence show={minOrderGap > 0}>
                  <div className="space-y-1.5 pb-0.5">
                    <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                      <span className="min-w-0 truncate font-semibold text-amber-800">
                        再凑 ¥{formatMoney(minOrderGap)} 即可起送
                      </span>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-slate-600">
                          起送 ¥{formatMoney(minOrderAmount)}
                        </span>
                        {activeGapInfo?.kind === 'min_order' && (
                          <button
                            type="button"
                            aria-expanded={addonOpen}
                            onClick={handleToggleAddonPanel}
                            className={`pressable inline-flex min-h-[26px] shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold transition-colors ${
                              addonOpen
                                ? 'bg-white text-orange-800 ring-1 ring-orange-300 hover:bg-orange-50'
                                : 'bg-orange-700 text-white hover:bg-orange-800'
                            }`}
                          >
                            {!addonOpen && <Sparkles size={10} aria-hidden="true" />}
                            <span>{addonOpen ? '收起' : '一键凑单'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <div
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(minOrderProgress)}
                      aria-label="起送门槛进度"
                      className="h-1.5 w-full overflow-hidden rounded-full bg-amber-100"
                    >
                      <div
                        className="h-full w-full origin-left rounded-full bg-amber-600 transition-transform duration-300 ease-[var(--ease-out-expo)]"
                        style={{ transform: `scaleX(${minOrderScale})` }}
                      />
                    </div>
                  </div>
                </CollapsePresence>

                {/* Newly Unlocked Min-Order Celebration Strip (when no promo/coupon strip is active) */}
                <CollapsePresence
                  show={
                    metMinOrder &&
                    minOrderUnlockTick > 0 &&
                    !promoStatus.appliedLabel &&
                    !personalCouponStatus.appliedCoupon
                  }
                >
                  <div className="relative flex items-center gap-1.5 overflow-hidden rounded-xl bg-emerald-50/90 px-3 py-1.5 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-200/80">
                    <span
                      key={`min-order-shimmer-${minOrderUnlockTick}`}
                      aria-hidden="true"
                      className="promo-unlock-shimmer pointer-events-none absolute inset-0 rounded-xl"
                    />
                    <CheckCircle2 size={13} aria-hidden="true" className="shrink-0 text-emerald-700" />
                    <span className="truncate">已达到起送门槛，可直接去购物袋结算</span>
                  </div>
                </CollapsePresence>

                {/* Store Full-Reduction Promo Strip */}
                <CollapsePresence show={Boolean(promoStatus.appliedLabel || promoStatus.nextHint)}>
                  <div className="relative flex items-center justify-between gap-2 overflow-hidden rounded-xl bg-rose-50/90 px-3 py-1.5 text-xs font-semibold text-rose-800 ring-1 ring-rose-200/70 tabular-nums">
                    {promoUnlockTick > 0 && (
                      <span
                        key={`promo-shimmer-${promoUnlockTick}`}
                        aria-hidden="true"
                        className="promo-unlock-shimmer pointer-events-none absolute inset-0 rounded-xl"
                      />
                    )}
                    <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
                      <TicketPercent
                        size={13}
                        aria-hidden="true"
                        className="shrink-0 text-rose-700"
                      />
                      <span className="truncate">
                        {promoStatus.appliedLabel && promoStatus.nextHint
                          ? `已享${promoStatus.appliedLabel} · ${promoStatus.nextHint}`
                          : promoStatus.appliedLabel
                            ? `已享${promoStatus.appliedLabel}（预计省 ¥${formatMoney(promoStatus.applied?.discount || 0)}）`
                            : promoStatus.nextHint}
                      </span>
                    </span>
                    {activeGapInfo?.kind === 'promo' && (
                      <button
                        type="button"
                        aria-expanded={addonOpen}
                        onClick={handleToggleAddonPanel}
                        className={`pressable relative z-10 inline-flex min-h-[26px] shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold transition-colors ${
                          addonOpen
                            ? 'bg-white text-rose-700 ring-1 ring-rose-300 hover:bg-rose-50'
                            : 'bg-rose-700 text-white hover:bg-rose-800'
                        }`}
                      >
                        {!addonOpen && <Sparkles size={10} aria-hidden="true" />}
                        <span>{addonOpen ? '收起' : '一键凑单'}</span>
                      </button>
                    )}
                  </div>
                </CollapsePresence>

                {/* Personal Meituan Shenquan Applied Strip */}
                <CollapsePresence
                  show={Boolean(
                    personalCouponStatus.appliedCoupon && personalCouponStatus.couponDiscount > 0,
                  )}
                >
                  <div className="relative flex items-center gap-1.5 overflow-hidden rounded-xl bg-emerald-50/90 px-3 py-1.5 text-xs font-bold text-emerald-800 ring-1 ring-emerald-200/80 tabular-nums">
                    {couponUnlockTick > 0 && (
                      <span
                        key={`coupon-shimmer-${couponUnlockTick}`}
                        aria-hidden="true"
                        className="promo-unlock-shimmer pointer-events-none absolute inset-0 rounded-xl"
                      />
                    )}
                    <TicketPercent
                      size={13}
                      aria-hidden="true"
                      className="shrink-0 text-emerald-700"
                    />
                    <span className="truncate">
                      预计叠你的「{personalCouponStatus.appliedCoupon?.title}」再减 ¥
                      {formatMoney(personalCouponStatus.couponDiscount)}
                    </span>
                  </div>
                </CollapsePresence>

                {/* Next Higher Personal Coupon Nudge */}
                <CollapsePresence
                  show={Boolean(
                    personalCouponStatus.nextCoupon && personalCouponStatus.nextGap > 0,
                  )}
                >
                  <div className="flex items-center justify-between gap-2 rounded-xl bg-gradient-to-r from-rose-50 to-orange-50/90 px-3 py-1.5 text-xs font-bold text-rose-700 ring-1 ring-rose-300/80 tabular-nums">
                    <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
                      <TicketPercent
                        size={13}
                        aria-hidden="true"
                        className="shrink-0 text-rose-700"
                      />
                      <span className="truncate">
                        再凑 ¥{formatMoney(personalCouponStatus.nextGap)} 可用你手头 ¥
                        {formatMoney(personalCouponStatus.nextCoupon?.amount || 0)} 神券！
                        {personalCouponStatus.appliedCoupon && personalCouponStatus.extraSave > 0
                          ? `（多省 ¥${formatMoney(personalCouponStatus.extraSave)}）`
                          : `（${personalCouponStatus.nextCoupon?.title || ''}）`}
                      </span>
                    </span>
                    {activeGapInfo?.kind === 'coupon' && (
                      <button
                        type="button"
                        aria-expanded={addonOpen}
                        onClick={handleToggleAddonPanel}
                        className={`pressable inline-flex min-h-[26px] shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold transition-colors ${
                          addonOpen
                            ? 'bg-white text-rose-700 ring-1 ring-rose-300 hover:bg-rose-50'
                            : 'bg-gradient-to-r from-rose-600 to-orange-600 text-white shadow-2xs hover:from-rose-700 hover:to-orange-700'
                        }`}
                      >
                        {!addonOpen && <Sparkles size={10} aria-hidden="true" />}
                        <span>{addonOpen ? '收起' : '一键凑单'}</span>
                      </button>
                    )}
                  </div>
                </CollapsePresence>

                {/* Main Checkout Row: Bouncing Bag Icon + Rolling Totals + Primary CTA */}
                <div className="flex items-center justify-between gap-3 pt-0.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <div
                      ref={bagBadgeScope}
                      className="btn-ink-warm relative flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl will-change-transform"
                    >
                      <ShoppingBag size={19} aria-hidden="true" />
                      <span
                        aria-label={`本店已选 ${shopCartCount} 件`}
                        className="absolute -top-1.5 -right-1.5 inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-orange-600 px-1.5 text-[11px] font-extrabold text-white shadow-xs ring-2 ring-white"
                      >
                        <RollingNumber value={shopCartCount} />
                      </span>
                    </div>

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline gap-1.5 tabular-nums">
                        {personalCouponStatus.couponDiscount > 0 ? (
                          <>
                            <span className="text-[11px] font-bold text-rose-700">券后约</span>
                            <RollingNumber
                              prefix="¥"
                              value={formatMoney(primaryDisplayTotal)}
                              className="text-lg font-extrabold text-rose-700"
                            />
                            <span className="text-xs font-medium text-slate-500 line-through">
                              ¥{formatMoney(shopPreCouponTotal)}
                            </span>
                          </>
                        ) : (
                          <>
                            <RollingNumber
                              prefix="¥"
                              value={formatMoney(primaryDisplayTotal)}
                              className="text-lg font-extrabold text-slate-900"
                            />
                            {promoStatus.applied && (
                              <span className="text-xs font-medium text-slate-500 line-through">
                                ¥{formatMoney(shopCartTotal)}
                              </span>
                            )}
                          </>
                        )}
                      </div>
                      <span className="block truncate text-[11px] text-slate-600 tabular-nums">
                        本店已选 {shopCartCount} 件
                        {shopBoxFee > 0 ? ` · 餐盒 ¥${formatMoney(shopBoxFee)}` : ''}
                        {personalCouponStatus.couponDiscount > 0
                          ? `${shopDeliveryFee > 0 ? ` · 含配送 ¥${formatMoney(shopDeliveryFee)}` : ' · 免配送费'} · 已按账户神券试算`
                          : ''}
                      </span>
                    </div>
                  </div>

                  <TactileButton
                    type="button"
                    onClick={onGoToCart}
                    className={`relative inline-flex min-h-[42px] shrink-0 items-center gap-1.5 overflow-hidden rounded-2xl px-4 py-2.5 text-xs font-bold shadow-xs transition-colors ${
                      minOrderGap > 0 ? 'btn-ink-warm' : 'btn-accent-primary'
                    }`}
                  >
                    {minOrderUnlockTick > 0 && minOrderGap <= 0 && (
                      <span
                        key={`cta-shimmer-${minOrderUnlockTick}`}
                        aria-hidden="true"
                        className="promo-unlock-shimmer pointer-events-none absolute inset-0 rounded-2xl"
                      />
                    )}
                    <span>{minOrderGap > 0 ? '先看购物袋' : '去购物袋结算'}</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </TactileButton>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.div>

      {/* Anchored In-Drawer Spec Picker Bottom Sheet (replaces floating SpringModal) */}
      <AnimatePresence>
        {specPickerItem && (
          <div className="absolute inset-0 z-30 flex flex-col justify-end">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16, ease: EXPO_OUT }}
              onClick={() => setSpecPickerItem(null)}
              aria-hidden="true"
              className="absolute inset-0 bg-slate-900/32 backdrop-blur-[2px]"
            />

            <motion.section
              ref={specSheetRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={specTitleId}
              tabIndex={-1}
              initial={reduced ? { opacity: 0 } : { y: '100%' }}
              animate={{ y: 0, opacity: 1 }}
              exit={reduced ? { opacity: 0 } : { y: '100%' }}
              transition={SHEET_TRANSITION}
              className="relative z-10 flex max-h-[84%] w-full flex-col overflow-hidden rounded-t-[28px] border-t border-orange-900/[0.08] bg-[#FCFBF9] shadow-[0_-16px_48px_-12px_rgba(15,23,42,0.22)] outline-none"
            >
              {/* Grab handle & Dish Header */}
              <div className="shrink-0 border-b border-orange-900/[0.06] bg-white/80 px-5 pt-2.5 pb-3.5 backdrop-blur-sm">
                <div
                  className="mx-auto mb-3 h-1 w-10 rounded-full bg-orange-900/15"
                  aria-hidden="true"
                />
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="h-14 w-14 shrink-0 overflow-hidden rounded-2xl border border-orange-900/[0.08] bg-[#FAF7F2]">
                      <DishImage
                        src={specPickerItem.imageUrl}
                        alt={specPickerItem.name}
                        category={specPickerItem.category}
                        iconSize={20}
                      />
                    </div>
                    <div className="min-w-0">
                      <h3
                        id={specTitleId}
                        className="display-heading truncate text-base font-extrabold text-slate-900"
                      >
                        {specPickerItem.name}
                      </h3>
                      <p className="mt-0.5 truncate text-xs text-slate-600">
                        {activeSpecSummary
                          ? `已选：${activeSpecSummary}`
                          : '请选择你喜欢的份量与口味'}
                      </p>
                      {(avoidHitsByItemId.get(specPickerItem.id)?.length ?? 0) > 0 && (
                        <span
                          role="note"
                          className="mt-1 inline-flex max-w-full items-center gap-1 rounded-md border border-rose-300/90 bg-rose-50 px-1.5 py-0.5 text-[10px] font-extrabold text-rose-700"
                        >
                          <ShieldAlert
                            size={10}
                            aria-hidden="true"
                            className="shrink-0 text-rose-600"
                          />
                          <span className="truncate">
                            含忌口/过敏原：
                            {(avoidHitsByItemId.get(specPickerItem.id) || []).join('、')}
                          </span>
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="关闭规格选择"
                    onClick={() => setSpecPickerItem(null)}
                    className="hit-expand pressable flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-slate-900/10 bg-white text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Scrollable SKU & Attribute Selection Groups */}
              <div className="flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-4">
                {pickerSkus.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-800">规格 / 份量</span>
                      <span className="rounded bg-orange-50 px-1.5 py-0.5 text-[10px] font-bold text-orange-700">
                        必选
                      </span>
                    </div>
                    <div
                      role="radiogroup"
                      aria-label="规格与份量"
                      className="flex flex-wrap gap-2"
                    >
                      {pickerSkus.map(sku => {
                        const active = activeSku?.id === sku.id;
                        const soldOut = sku.stock === 0;
                        const priceDelta = roundMoney(sku.price - specPickerItem.price);
                        return (
                          <button
                            key={sku.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            disabled={soldOut}
                            onClick={() => setSelectedSkuId(sku.id)}
                            className={`pressable inline-flex min-h-[38px] items-center gap-1.5 rounded-2xl px-3.5 py-1.5 text-xs font-semibold tabular-nums transition-colors ${
                              soldOut
                                ? 'cursor-not-allowed border border-orange-900/[0.08] bg-[#F4EFE8] text-slate-500 opacity-75 line-through'
                                : active
                                  ? 'bg-orange-50 text-orange-800 ring-1 ring-orange-400 shadow-2xs'
                                  : 'border border-orange-900/[0.1] bg-white text-slate-700 hover:border-orange-200 hover:bg-[#FAF7F2] hover:text-slate-900'
                            }`}
                          >
                            <span>{sku.spec || '标准'}</span>
                            <span
                              className={active ? 'font-extrabold text-orange-700' : 'text-slate-600'}
                            >
                              ¥{formatMoney(sku.price)}
                            </span>
                            {priceDelta > 0 && !soldOut && (
                              <span className="text-[10px] font-semibold text-orange-600/90">
                                +¥{formatMoney(priceDelta)}
                              </span>
                            )}
                            {sku.originalPrice && sku.originalPrice > sku.price && !soldOut && (
                              <span className="text-[11px] text-slate-500 line-through">
                                ¥{formatMoney(sku.originalPrice)}
                              </span>
                            )}
                            {soldOut && <span className="no-underline">售罄</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {pickerAttrs.map(group => {
                  const currentVal = selectedAttrs[group.name] || group.values?.[0]?.value || '';
                  return (
                    <div key={group.name} className="space-y-2">
                      <span className="block text-xs font-bold text-slate-800">{group.name}</span>
                      <div
                        role="radiogroup"
                        aria-label={group.name}
                        className="flex flex-wrap gap-2"
                      >
                        {group.values.map(opt => {
                          const active = currentVal === opt.value;
                          return (
                            <button
                              key={opt.id || opt.value}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              onClick={() =>
                                setSelectedAttrs(prev => ({ ...prev, [group.name]: opt.value }))
                              }
                              className={`pressable min-h-[36px] rounded-2xl px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                                active
                                  ? 'bg-orange-50 text-orange-800 ring-1 ring-orange-400 shadow-2xs'
                                  : 'border border-orange-900/[0.1] bg-white text-slate-700 hover:border-orange-200 hover:bg-[#FAF7F2] hover:text-slate-900'
                              }`}
                            >
                              {opt.value}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Sticky Spec Sheet Footer: Live Price / BoxFee RollingNumbers + Quantity Stepper + Confirm CTA */}
              <div className="shrink-0 space-y-3 border-t border-orange-900/[0.07] bg-[#FAF7F2]/95 px-5 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5 tabular-nums">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-xs text-slate-600">
                        {specQty > 1
                          ? `预计合计 (${specQty}份)`
                          : activeSpecBoxFee > 0
                            ? '含打包约'
                            : '当前单价'}
                      </span>
                      <RollingNumber
                        prefix="¥"
                        value={formatMoney(activeSpecGrandTotal)}
                        className="text-lg font-extrabold text-slate-900"
                      />
                      {activeSpecOriginalPrice && activeSpecOriginalPrice > activeSpecPrice && (
                        <span className="text-xs text-slate-500 line-through">
                          ¥{formatMoney(roundMoney(activeSpecOriginalPrice * specQty))}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                      {(specQty > 1 || activeSpecBoxFee > 0) && (
                        <span>单价 ¥{formatMoney(activeSpecPrice)}</span>
                      )}
                      {activeSpecBoxFee > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 font-semibold text-slate-700 ring-1 ring-orange-900/[0.07]">
                          <Package size={11} aria-hidden="true" />
                          含打包费 ¥{formatMoney(activeSpecTotalBoxFee)}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Spec Sheet Quantity Stepper */}
                  <div
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-orange-900/[0.08] bg-white p-1 shadow-2xs"
                    aria-label="选择加购份数"
                  >
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.9 }}
                      transition={SPRING_SNAPPY}
                      disabled={specQty <= 1 || activeSkuOutOfStock}
                      aria-label="减少份数"
                      onClick={() => setSpecQty(q => Math.max(1, q - 1))}
                      className="hit-expand flex h-7 w-7 items-center justify-center rounded-full bg-[#F4EFE8] text-slate-700 transition-colors hover:bg-orange-100 hover:text-orange-800 disabled:opacity-40"
                    >
                      <Minus size={12} strokeWidth={2.5} aria-hidden="true" />
                    </motion.button>
                    <RollingNumber
                      value={specQty}
                      className="min-w-[24px] justify-center text-xs font-extrabold text-slate-900"
                    />
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.9 }}
                      transition={SPRING_SNAPPY}
                      disabled={activeSkuOutOfStock || specQty >= specMaxAddQty}
                      aria-label="增加份数"
                      onClick={() => setSpecQty(q => Math.min(specMaxAddQty, q + 1))}
                      className="btn-ink-warm hit-expand flex h-7 w-7 items-center justify-center rounded-full transition-colors disabled:opacity-40"
                    >
                      <Plus size={12} strokeWidth={2.5} aria-hidden="true" />
                    </motion.button>
                  </div>
                </div>

                <TactileButton
                  type="button"
                  disabled={activeSkuOutOfStock || isShopClosed || specMaxAddQty <= 0}
                  onClick={event => confirmSpecSelection(event.currentTarget)}
                  className={`flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-xs font-bold shadow-xs transition-colors ${
                    activeSkuOutOfStock || isShopClosed || specMaxAddQty <= 0
                      ? 'bg-[#ECE7DF] text-slate-500'
                      : 'btn-accent-primary'
                  }`}
                >
                  <ShoppingBag size={15} aria-hidden="true" />
                  {activeSkuOutOfStock ? (
                    <span>该规格已售罄</span>
                  ) : specMaxAddQty <= 0 ? (
                    <span>该规格已达加购上限</span>
                  ) : (
                    <span className="inline-flex items-baseline gap-1">
                      <span>加入购物袋</span>
                      <RollingNumber
                        prefix="¥"
                        value={formatMoney(activeSpecGrandTotal)}
                        className="font-extrabold"
                      />
                    </span>
                  )}
                </TactileButton>
              </div>
            </motion.section>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
