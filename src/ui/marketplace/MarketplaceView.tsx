import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, motion, useAnimate, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  Bike,
  CheckCircle2,
  ChevronDown,
  ChevronsDown,
  Clock3,
  ExternalLink,
  Flame,
  Loader2,
  MapPin,
  Navigation,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Star,
  Store,
  TicketPercent,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import {
  api,
  API_HEALTH_EVENT,
  AUTH_EXPIRED_EVENT,
  humanizeErrorMessage,
  type ApiHealthDetail,
  type MarketplaceFeedResponse,
} from '../../api';
import type {
  ApiResponse,
  CartItem,
  DiscountTier,
  MeituanCoupon,
  MenuItem,
  Restaurant,
  SpecSelection,
} from '../../types';
import { formatMoney } from '../constants';
import { CategoryGraphic, DishImage } from '../illustrations';
import { EXPO_OUT, SPRING_DELIGHT, SPRING_SMOOTH, staggerDelay } from '../motion';
import {
  CollapsePresence,
  QuantityMorphControl,
  RollingNumber,
  useFlyToBag,
  useFlyToBagTarget,
} from '../motionPrimitives';
import { EmptyState, TactileButton, useHasHover } from '../primitives';

type SortMode =
  | 'comprehensive'
  | 'coupon_value'
  | 'cheapest'
  | 'sales'
  | 'rating'
  | 'speed'
  | 'min_order'
  | 'distance';
type MarketplaceShop = MarketplaceFeedResponse['shops'][number];

const HOT_KEYWORDS = ['汉堡', '奶茶', '螺蛳粉', '猪脚饭', '轻食', '冒菜', '咖啡'];

const SORT_OPTIONS: Array<{ key: SortMode; label: string }> = [
  { key: 'comprehensive', label: '综合排序' },
  { key: 'coupon_value', label: '神券最值' },
  { key: 'cheapest', label: '到手最低' },
  { key: 'distance', label: '距离最近' },
  { key: 'sales', label: '销量最高' },
  { key: 'rating', label: '评分最高' },
  { key: 'speed', label: '配送最快' },
  { key: 'min_order', label: '起送最低' },
];

const MARKETPLACE_API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '';

function emitMarketplaceApiHealth(detail: ApiHealthDetail) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<ApiHealthDetail>(API_HEALTH_EVENT, { detail }));
  }
}

async function fetchMarketplaceFeedWithAbort(
  params: {
    platform?: string;
    category?: string;
    q?: string;
    sort?: string;
    refresh?: boolean;
    page?: number;
    loadMore?: boolean;
    freeDelivery?: boolean;
    fastDelivery?: boolean;
    highRating?: boolean;
    hasDiscount?: boolean;
    maxAfterCoupon?: number;
    couponSprint?: boolean;
  },
  signal: AbortSignal,
): Promise<MarketplaceFeedResponse> {
  const qs = new URLSearchParams();
  if (params.platform) qs.set('platform', params.platform);
  if (params.category) qs.set('category', params.category);
  if (params.q) qs.set('q', params.q);
  if (params.sort) qs.set('sort', params.sort);
  if (params.refresh) qs.set('refresh', 'true');
  if (params.page && params.page > 0) qs.set('page', String(params.page));
  if (params.loadMore) qs.set('loadMore', 'true');
  if (params.freeDelivery) qs.set('freeDelivery', 'true');
  if (params.fastDelivery) qs.set('fastDelivery', 'true');
  if (params.highRating) qs.set('highRating', 'true');
  if (params.hasDiscount) qs.set('hasDiscount', 'true');
  if (params.couponSprint) qs.set('couponSprint', 'true');
  if (
    typeof params.maxAfterCoupon === 'number' &&
    Number.isFinite(params.maxAfterCoupon) &&
    params.maxAfterCoupon > 0
  ) {
    qs.set('maxAfterCoupon', String(params.maxAfterCoupon));
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';

  const isSlowFeed = Boolean(params.refresh || params.q || params.loadMore);
  const timeoutMs = isSlowFeed ? 60000 : 12000;
  const internalController = new AbortController();
  let timedOut = false;

  const onCallerAbort = () => internalController.abort();
  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  signal.addEventListener('abort', onCallerAbort, { once: true });
  const timeoutId = globalThis.setTimeout(() => {
    timedOut = true;
    internalController.abort();
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetch(`${MARKETPLACE_API_BASE_URL}/api/marketplace/feed${suffix}`, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      signal: internalController.signal,
    });
  } catch (reason) {
    if (signal.aborted && !timedOut) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (isOffline) {
      emitMarketplaceApiHealth({ state: 'offline', message: '当前网络不可用' });
    } else if (!(timedOut && isSlowFeed)) {
      emitMarketplaceApiHealth({
        state: 'degraded',
        message: timedOut ? '请求超时' : '服务暂时不可达',
      });
    }
    if (timedOut) {
      throw new Error(
        isSlowFeed
          ? '美团直连响应超时，请稍后重试或检查美团窗口是否需要完成验证'
          : '请求超时，请检查网络后重试',
      );
    }
    throw new Error(
      isOffline
        ? '当前网络不可用，已为你保留现有内容'
        : reason instanceof Error && /[\u4e00-\u9fa5]/.test(reason.message)
          ? reason.message
          : '暂时无法连接服务，请稍后重试',
    );
  } finally {
    globalThis.clearTimeout(timeoutId);
    signal.removeEventListener('abort', onCallerAbort);
  }

  if (response.status === 401 && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));
  }
  emitMarketplaceApiHealth({ state: response.status >= 500 ? 'degraded' : 'online' });

  let payload: ApiResponse<MarketplaceFeedResponse>;
  try {
    payload = (await response.json()) as ApiResponse<MarketplaceFeedResponse>;
  } catch {
    emitMarketplaceApiHealth({ state: 'degraded', message: '服务返回异常' });
    throw new Error('服务返回异常，请稍后重试');
  }
  if (!response.ok || !payload.success) {
    throw new Error(humanizeErrorMessage(payload.error || '加载美团门店列表失败，请重试'));
  }
  return payload.data;
}

function hasSelectableSpecs(item: MenuItem): boolean {
  return (item.specs?.skus?.length ?? 0) > 1 || (item.specs?.attrs?.length ?? 0) > 0;
}

function pickDishBadge(tags?: string[]): string | null {
  if (!tags || tags.length === 0) return null;
  const preferred = tags.find(tag => /(招牌|热销|推荐|必点|人气|新品|爆款)/.test(tag));
  return preferred || tags[0] || null;
}

const FAKE_PROMO_BADGE_RE =
  /^(无|暂无|暂无优惠|神券|红包|优惠|满减|外卖神券)$|以美团.*为准|实时结算为准|实际结算为准|以门店为准|最终以.*为准|详见店铺/;

function getPromoBadges(
  tiers?: DiscountTier[],
  rule?: string,
): string[] {
  if (tiers && tiers.length > 0) {
    return [...tiers]
      .filter(t => t.threshold > 0 && t.discount > 0)
      .sort((a, b) => a.threshold - b.threshold)
      .slice(0, 3)
      .map(t => `满${formatMoney(t.threshold)}减${formatMoney(t.discount)}`);
  }
  const trimmed = (rule || '').trim();
  if (!trimmed || FAKE_PROMO_BADGE_RE.test(trimmed)) return [];
  return trimmed
    .split(/[，,、;；/|]+/)
    .map(part => part.trim())
    .filter(part => Boolean(part) && !FAKE_PROMO_BADGE_RE.test(part))
    .slice(0, 3);
}

function formatCouponSyncedTime(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return '刚刚同步';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前同步`;
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return `${date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 同步`;
  }
  return `${date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })} ${date.toLocaleTimeString(
    'zh-CN',
    { hour: '2-digit', minute: '2-digit' },
  )} 同步`;
}

type ExtendedCouponFields = MeituanCoupon & {
  isExpiringSoon?: boolean;
  expiringSoon?: boolean;
  expireLabel?: string;
  hoursLeft?: number | null;
};

function getCouponExpiringStatus(coupon: MeituanCoupon): {
  isTodayOrSoon: boolean;
  label: string;
} {
  const ext = coupon as ExtendedCouponFields;
  if (ext.isExpiringSoon || ext.expiringSoon) {
    return { isTodayOrSoon: true, label: ext.expireLabel || '今天到期' };
  }
  if (
    typeof ext.hoursLeft === 'number' &&
    Number.isFinite(ext.hoursLeft) &&
    ext.hoursLeft >= 0 &&
    ext.hoursLeft <= 24
  ) {
    return { isTodayOrSoon: true, label: ext.expireLabel || '今天到期' };
  }
  const desc = (coupon.validTimeDesc || '').trim();
  if (!desc) return { isTodayOrSoon: false, label: '' };
  if (/(今日到期|今天到期|今晚到期|仅限今日|今日有效|今天有效|当日有效|24小时内|将过期|剩\s*\d+\s*小时)/.test(desc)) {
    return { isTodayOrSoon: true, label: '今天到期' };
  }
  const now = new Date();
  const limitMs = now.getTime() + 24 * 60 * 60 * 1000;
  const fullDates = Array.from(desc.matchAll(/(\d{4})[./-](\d{1,2})[./-](\d{1,2})/g));
  if (fullDates.length > 0) {
    const last = fullDates[fullDates.length - 1];
    const endDate = new Date(
      Number(last[1]),
      Number(last[2]) - 1,
      Number(last[3]),
      23,
      59,
      59,
      999,
    );
    if (
      !Number.isNaN(endDate.getTime()) &&
      endDate.getTime() >= now.getTime() - 2 * 60 * 60 * 1000 &&
      endDate.getTime() <= limitMs
    ) {
      const sameDay =
        endDate.getFullYear() === now.getFullYear() &&
        endDate.getMonth() === now.getMonth() &&
        endDate.getDate() === now.getDate();
      return { isTodayOrSoon: true, label: sameDay ? '今天到期' : '24h内到期' };
    }
  }
  const mdDates = Array.from(desc.matchAll(/(?:^|[^\d])(\d{1,2})[./月-](\d{1,2})日?(?:[^\d]|$)/g));
  if (mdDates.length > 0 && fullDates.length === 0) {
    const last = mdDates[mdDates.length - 1];
    if (Number(last[1]) === now.getMonth() + 1 && Number(last[2]) === now.getDate()) {
      return { isTodayOrSoon: true, label: '今天到期' };
    }
  }
  return { isTodayOrSoon: false, label: '' };
}

type ExtendedDealPreview = NonNullable<MarketplaceShop['dealPreview']> & {
  meetsMinOrder?: boolean;
  minOrderGap?: number;
  minOrderAmount?: number;
  extraFeeTotal?: number;
  extraFeeRatio?: number;
  feeTag?: { level: 'honest' | 'normal' | 'assassin'; label: string } | null;
  comboReason?: '' | 'min_order' | 'coupon' | 'min_order_and_coupon' | 'coupon_sprint';
  comboNote?: string;
  isCouponSprint?: boolean;
  sprintOverspend?: number | null;
  isMinOrderCombo?: boolean;
  itemCount?: number;
  boxFee?: number;
  deliveryFee?: number;
};

function resolveShopFeeBadge(
  restaurant: Restaurant,
  featuredItems: MenuItem[],
  deal?: ExtendedDealPreview | null,
): { level: 'honest' | 'normal' | 'assassin'; label: string } | null {
  const deliveryFee = deal?.deliveryFee ?? restaurant.deliveryFee ?? 0;
  const estimatedBoxFee =
    deal?.boxFee ??
    (featuredItems[0]?.boxFee !== undefined ? featuredItems[0].boxFee : 0);
  const extraFeeTotal =
    typeof deal?.extraFeeTotal === 'number'
      ? deal.extraFeeTotal
      : Math.round((Math.max(0, deliveryFee) + Math.max(0, estimatedBoxFee)) * 100) / 100;
  if (deal?.feeTag?.level && deal.feeTag.label) {
    if (deal.feeTag.level === 'normal') {
      return extraFeeTotal > 0
        ? { level: 'normal', label: `打包+配送 ¥${formatMoney(extraFeeTotal)}` }
        : { level: 'honest', label: '免配低打包' };
    }
    return deal.feeTag;
  }
  const subtotalBase = deal?.originalTotal || featuredItems[0]?.price || 0;
  const extraFeeRatio =
    typeof deal?.extraFeeRatio === 'number'
      ? deal.extraFeeRatio
      : subtotalBase > 0
        ? extraFeeTotal / subtotalBase
        : 0;
  if (deliveryFee === 0 && estimatedBoxFee <= 1) {
    return { level: 'honest', label: '免配低打包' };
  }
  if (extraFeeTotal >= 5 || (subtotalBase > 0 && extraFeeRatio >= 0.3)) {
    return { level: 'assassin', label: `打包+配送偏高 ¥${formatMoney(extraFeeTotal)}` };
  }
  if (extraFeeTotal > 0) {
    return { level: 'normal', label: `打包+配送 ¥${formatMoney(extraFeeTotal)}` };
  }
  return null;
}

export function MarketplaceView({
  cart,
  meituanLoggedIn,
  deliveryAddress,
  refreshKey = 0,
  couponRefreshKey = 0,
  forceRefreshNonce = 0,
  pendingForceRefresh = false,
  initialCouponSprint = false,
  onConsumedForceRefresh,
  onMeituanStatusChange,
  onSessionExpired,
  onMeituanSessionExpired,
  onCouponsSynced,
  onOpenAddress,
  onOpenShop,
  onAddItem,
  onUpdateCartQuantity,
  onOpenCart,
  onOpenPlatformSettings,
  onOpenMeituanVerify,
}: {
  cart: CartItem[];
  meituanLoggedIn?: boolean;
  deliveryAddress?: string;
  refreshKey?: number;
  couponRefreshKey?: number;
  forceRefreshNonce?: number;
  pendingForceRefresh?: boolean;
  initialCouponSprint?: boolean;
  onConsumedForceRefresh?: () => void;
  onMeituanStatusChange?: (loggedIn: boolean) => void;
  onSessionExpired?: () => void;
  onMeituanSessionExpired?: (reason?: string) => void;
  onCouponsSynced?: () => void;
  onOpenAddress?: () => void;
  onOpenShop: (restaurantId: string, restaurantName: string, initialSpecItemId?: string) => void;
  onAddItem: (restaurant: Restaurant, item: MenuItem, specSelection?: SpecSelection) => void;
  onUpdateCartQuantity: (lineId: string, quantity: number) => void;
  onOpenCart: () => void;
  onOpenPlatformSettings: () => void;
  onOpenMeituanVerify?: (url?: string) => Promise<void> | void;
}) {
  const [category, setCategory] = useState('全部');
  const [sort, setSort] = useState<SortMode>(initialCouponSprint ? 'coupon_value' : 'comprehensive');
  const [under20Only, setUnder20Only] = useState(false);
  const [couponSprint, setCouponSprint] = useState(Boolean(initialCouponSprint));
  const [freeDelivery, setFreeDelivery] = useState(false);
  const [fastDelivery, setFastDelivery] = useState(false);
  const [highRating, setHighRating] = useState(false);
  const [hasDiscount, setHasDiscount] = useState(false);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchDraft, setSearchDraft] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [categories, setCategories] = useState<string[]>(['全部']);
  const [shops, setShops] = useState<MarketplaceShop[]>([]);
  const [mtLoggedIn, setMtLoggedIn] = useState(Boolean(meituanLoggedIn));
  const [dataMode, setDataMode] = useState<'live_real' | 'demo_catalog'>('demo_catalog');
  const [sessionExpired, setSessionExpired] = useState(false);
  const [syncWarning, setSyncWarning] = useState('');
  const [lastError, setLastError] = useState('');
  const [needsVerification, setNeedsVerification] = useState(false);
  const [verifyUrl, setVerifyUrl] = useState('');
  const [feedAddress, setFeedAddress] = useState('');
  const [openingVerify, setOpeningVerify] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [availableCoupons, setAvailableCoupons] = useState<MeituanCoupon[]>([]);
  const [couponsSyncedAt, setCouponsSyncedAt] = useState<string | null>(null);
  const [syncingCoupons, setSyncingCoupons] = useState(false);
  const [couponSyncFeedback, setCouponSyncFeedback] = useState('');
  const [walletCollapsed, setWalletCollapsed] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false,
  );

  const reduced = useReducedMotion();
  const hasHover = useHasHover();
  const { flyFromElement } = useFlyToBag();
  const { ref: miniBagRef, arrivedTick: miniBagArrivedTick } =
    useFlyToBagTarget<HTMLDivElement>('marketplace-bag', 60);
  const [bagIconScope, animateBagIcon] = useAnimate<HTMLSpanElement>();

  const seqRef = useRef(0);
  const feedAbortRef = useRef<AbortController | null>(null);
  const prevRefreshKeyRef = useRef(refreshKey);
  const prevCouponRefreshKeyRef = useRef(couponRefreshKey);
  const prevForceNonceRef = useRef(forceRefreshNonce);
  const mtLoggedInRef = useRef(Boolean(meituanLoggedIn));
  const feedProvidedCouponsRef = useRef(false);
  const prevBatchLenRef = useRef(0);
  const shopsCountRef = useRef(0);
  const searchId = useId();

  shopsCountRef.current = shops.length;

  useEffect(() => {
    if (reduced || miniBagArrivedTick === 0 || !bagIconScope.current) return;
    let active = true;
    void (async () => {
      try {
        await animateBagIcon(
          bagIconScope.current,
          { scale: 1.24 },
          { duration: 0.09, ease: EXPO_OUT },
        );
        if (!active || !bagIconScope.current) return;
        await animateBagIcon(bagIconScope.current, { scale: 1 }, SPRING_DELIGHT);
      } catch {
        // 卸载期间忽略被中断的弹跳动画
      }
    })();
    return () => {
      active = false;
    };
  }, [miniBagArrivedTick, reduced, animateBagIcon, bagIconScope]);

  useEffect(() => {
    if (meituanLoggedIn !== undefined) {
      setMtLoggedIn(meituanLoggedIn);
      mtLoggedInRef.current = meituanLoggedIn;
    }
  }, [meituanLoggedIn]);

  useEffect(() => {
    return () => {
      feedAbortRef.current?.abort();
      feedAbortRef.current = null;
    };
  }, []);

  const loadFeed = useCallback(
    async (opts: {
      cat?: string;
      q?: string;
      sortBy?: SortMode;
      refresh?: boolean;
      silent?: boolean;
      page?: number;
      loadMore?: boolean;
      freeDelivery?: boolean;
      fastDelivery?: boolean;
      highRating?: boolean;
      hasDiscount?: boolean;
      under20Only?: boolean;
      couponSprint?: boolean;
    } = {}) => {
      feedAbortRef.current?.abort();
      const controller = new AbortController();
      feedAbortRef.current = controller;
      const seq = ++seqRef.current;
      const nextCat = opts.cat ?? category;
      const nextQ = opts.q ?? activeQuery;
      const nextSort = opts.sortBy ?? sort;
      const nextPage = opts.page ?? 1;
      const isLoadMore = Boolean(opts.loadMore);
      const isSilent = Boolean(opts.silent);
      const nextUnder20Only = opts.under20Only ?? under20Only;
      const nextCouponSprint = opts.couponSprint ?? couponSprint;
      const nextFreeDelivery = opts.freeDelivery ?? freeDelivery;
      const nextFastDelivery = opts.fastDelivery ?? fastDelivery;
      const nextHighRating = opts.highRating ?? highRating;
      const nextHasDiscount = opts.hasDiscount ?? hasDiscount;

      if (isLoadMore) {
        setLoadingMore(true);
      } else if (opts.refresh) {
        setRefreshing(true);
      } else if (!isSilent) {
        setLoading(true);
      }
      if (!isLoadMore && !isSilent) setError('');
      try {
        const res = await fetchMarketplaceFeedWithAbort(
          {
            platform: 'meituan',
            category: nextCat,
            q: nextQ,
            sort: nextSort,
            refresh: opts.refresh,
            page: nextPage,
            loadMore: isLoadMore,
            freeDelivery: nextFreeDelivery || undefined,
            fastDelivery: nextFastDelivery || undefined,
            highRating: nextHighRating || undefined,
            hasDiscount: nextHasDiscount || undefined,
            maxAfterCoupon: nextUnder20Only ? 20 : undefined,
            couponSprint: nextCouponSprint || undefined,
          },
          controller.signal,
        );
        if (controller.signal.aborted || seq !== seqRef.current) return;

        const nextCategories = res.categories.length ? res.categories : ['全部'];
        setCategories(nextCategories);
        if (nextCat !== '全部' && !nextCategories.includes(nextCat)) {
          setCategory('全部');
        }

        let addedCount = res.shops.length;
        if (isLoadMore) {
          prevBatchLenRef.current = shopsCountRef.current;
          setShops(previous => {
            const byId = new Map<string, MarketplaceShop>();
            const order: string[] = [];
            for (const s of previous) {
              byId.set(s.restaurant.id, s);
              order.push(s.restaurant.id);
            }
            let newlyAdded = 0;
            for (const s of res.shops) {
              if (!byId.has(s.restaurant.id)) {
                order.push(s.restaurant.id);
                newlyAdded += 1;
              }
              byId.set(s.restaurant.id, s);
            }
            addedCount = newlyAdded;
            return order.map(id => byId.get(id)!);
          });
        } else {
          prevBatchLenRef.current = 0;
          setShops(res.shops);
        }

        setPage(typeof res.page === 'number' && res.page > 0 ? res.page : nextPage);
        const nextMode = res.dataMode === 'live_real' ? 'live_real' : 'demo_catalog';
        setHasMore(
          res.hasMore !== undefined
            ? Boolean(res.hasMore)
            : isLoadMore
              ? addedCount > 0
              : nextMode === 'live_real',
        );

        const nextLoggedIn = Boolean(res.meituanStatus?.loggedIn);
        const prevLoggedIn = mtLoggedInRef.current;
        mtLoggedInRef.current = nextLoggedIn;
        setMtLoggedIn(nextLoggedIn);
        const expired = Boolean(res.sessionExpired || res.meituanStatus?.sessionExpired);
        setSessionExpired(expired);
        if (expired) {
          onSessionExpired?.();
          onMeituanSessionExpired?.(
            res.syncWarning || res.meituanStatus?.lastError || '美团登录态已过期，请重新连接',
          );
        }
        if (nextLoggedIn !== prevLoggedIn) {
          onMeituanStatusChange?.(nextLoggedIn);
        }
        setDataMode(nextMode);
        if (!nextLoggedIn || nextMode !== 'live_real') {
          setAvailableCoupons([]);
          setCouponsSyncedAt(null);
          setCouponSyncFeedback('');
          feedProvidedCouponsRef.current = false;
        } else {
          if (res.couponsSyncedAt !== undefined) {
            setCouponsSyncedAt(res.couponsSyncedAt ?? null);
          }
          if (Array.isArray(res.availableCoupons)) {
            feedProvidedCouponsRef.current = true;
            if (!isLoadMore || res.availableCoupons.length > 0) {
              setAvailableCoupons(res.availableCoupons);
            }
          }
        }
        setSyncWarning(res.syncWarning || '');
        setLastError(res.meituanStatus?.lastError || '');
        setNeedsVerification(Boolean(res.meituanStatus?.needsVerification));
        setVerifyUrl(res.meituanStatus?.verifyUrl || '');
        if (res.meituanStatus?.location?.address) {
          setFeedAddress(res.meituanStatus.location.address);
        }
      } catch (reason) {
        if (
          controller.signal.aborted ||
          (reason instanceof DOMException && reason.name === 'AbortError') ||
          seq !== seqRef.current
        ) {
          return;
        }
        const msg = reason instanceof Error ? reason.message : '加载美团门店列表失败，请重试';
        if (isLoadMore) {
          setSyncWarning(msg);
        } else if (!isSilent) {
          setError(msg);
        }
      } finally {
        if (feedAbortRef.current === controller) {
          feedAbortRef.current = null;
        }
        if (!controller.signal.aborted && seq === seqRef.current) {
          setLoading(false);
          setRefreshing(false);
          setLoadingMore(false);
        }
      }
    },
    [
      activeQuery,
      category,
      fastDelivery,
      freeDelivery,
      hasDiscount,
      highRating,
      onMeituanSessionExpired,
      onMeituanStatusChange,
      onSessionExpired,
      sort,
      under20Only,
      couponSprint,
    ],
  );

  useEffect(() => {
    const refreshKeyChanged = prevRefreshKeyRef.current !== refreshKey;
    const forceNonceChanged = prevForceNonceRef.current !== forceRefreshNonce;
    prevRefreshKeyRef.current = refreshKey;
    prevForceNonceRef.current = forceRefreshNonce;

    const loggedInNow = Boolean(meituanLoggedIn ?? mtLoggedInRef.current);
    const shouldLiveRefresh =
      loggedInNow && (refreshKeyChanged || forceNonceChanged || pendingForceRefresh);

    if (pendingForceRefresh && onConsumedForceRefresh) {
      onConsumedForceRefresh();
    }

    setPage(1);
    void loadFeed({
      cat: category,
      q: activeQuery,
      sortBy: sort,
      refresh: shouldLiveRefresh,
      page: 1,
      loadMore: false,
      under20Only,
      couponSprint,
      freeDelivery,
      fastDelivery,
      highRating,
      hasDiscount,
    });
  }, [
    category,
    activeQuery,
    sort,
    under20Only,
    couponSprint,
    freeDelivery,
    fastDelivery,
    highRating,
    hasDiscount,
    deliveryAddress,
    refreshKey,
    forceRefreshNonce,
    pendingForceRefresh,
  ]);

  useEffect(() => {
    if (!mtLoggedIn || dataMode !== 'live_real') return;
    if (feedProvidedCouponsRef.current) return;
    let cancelled = false;
    api
      .meituanCoupons(false)
      .then(res => {
        if (cancelled) return;
        if (Array.isArray(res.coupons)) {
          setAvailableCoupons(res.coupons);
        }
        if (res.syncedAt !== undefined) {
          setCouponsSyncedAt(res.syncedAt ?? null);
        }
        if (res.error) {
          setCouponSyncFeedback(`神券缓存未更新（${res.error}），可点右侧重试`);
        }
      })
      .catch(reason => {
        if (cancelled) return;
        const msg = reason instanceof Error && reason.message ? reason.message : '';
        setCouponSyncFeedback(
          msg ? `神券状态暂未同步（${msg}），可点右侧重试` : '神券状态暂未读取，可点右侧重试',
        );
      });
    return () => {
      cancelled = true;
    };
  }, [mtLoggedIn, dataMode]);

  // 监听跨视图神券同步信号：静默刷新本地神券缓存并无闪重拉本地 feed（绝不带 refresh: true 重爬美团）
  useEffect(() => {
    if (prevCouponRefreshKeyRef.current === couponRefreshKey) return;
    prevCouponRefreshKeyRef.current = couponRefreshKey;
    if (!mtLoggedInRef.current) return;
    let cancelled = false;
    api
      .meituanCoupons(false)
      .then(res => {
        if (cancelled) return;
        if (Array.isArray(res.coupons)) {
          setAvailableCoupons(res.coupons);
          feedProvidedCouponsRef.current = true;
        }
        if (res.syncedAt !== undefined) {
          setCouponsSyncedAt(res.syncedAt ?? null);
        }
        if (res.error) {
          setCouponSyncFeedback(`神券状态暂未更新（${res.error}），可点右侧重试`);
        } else {
          setCouponSyncFeedback('');
        }
      })
      .catch(reason => {
        if (cancelled) return;
        const msg = reason instanceof Error && reason.message ? reason.message : '';
        setCouponSyncFeedback(
          msg ? `神券同步提示：${msg}，可点右侧重试` : '神券缓存刷新未完成，可点右侧重试',
        );
      });
    void loadFeed({ refresh: false, silent: true });
    return () => {
      cancelled = true;
    };
  }, [couponRefreshKey, loadFeed]);

  const handleSyncCoupons = async () => {
    if (syncingCoupons) return;
    setSyncingCoupons(true);
    setCouponSyncFeedback('');
    try {
      const res = await api.meituanSyncCoupons();
      if (res.sessionExpired) {
        const syncWarning = (res as { syncWarning?: string | null }).syncWarning;
        const msg = syncWarning || res.error || '美团登录已过期，请重新连接后再同步神券';
        setSessionExpired(true);
        onSessionExpired?.();
        onMeituanSessionExpired?.(msg);
        setCouponSyncFeedback(msg);
        return;
      }
      const nextCoupons = Array.isArray(res.coupons) ? res.coupons : [];
      setAvailableCoupons(nextCoupons);
      setCouponsSyncedAt(res.syncedAt ?? new Date().toISOString());
      feedProvidedCouponsRef.current = true;
      onCouponsSynced?.();
      if (nextCoupons.length > 0) {
        const count = res.count || nextCoupons.reduce((sum, c) => sum + (c.count || 1), 0);
        const maxAmt =
          res.maxAmount || nextCoupons.reduce((max, c) => Math.max(max, c.amount || 0), 0);
        setCouponSyncFeedback(`已同步 ${count} 张可用神券，最高可减 ¥${formatMoney(maxAmt)}`);
        setWalletCollapsed(false);
        void loadFeed({ refresh: false, silent: true });
      } else {
        setCouponSyncFeedback(res.error || '当前美团账户暂无可用外卖神券/红包');
      }
    } catch (reason) {
      setCouponSyncFeedback(
        reason instanceof Error ? reason.message : '同步美团神券失败，请稍后重试',
      );
    } finally {
      setSyncingCoupons(false);
    }
  };

  const handleLoadMore = () => {
    if (loadingMore || loading || refreshing || hasMore === false) return;
    void loadFeed({
      page: page + 1,
      loadMore: true,
    });
  };

  const resetAllFilters = () => {
    setUnder20Only(false);
    setCouponSprint(false);
    setFreeDelivery(false);
    setFastDelivery(false);
    setHighRating(false);
    setHasDiscount(false);
  };

  const hasActiveQuickFilters =
    under20Only || couponSprint || freeDelivery || fastDelivery || highRating || hasDiscount;

  const handleSearchSubmit = (event: FormEvent) => {
    event.preventDefault();
    setActiveQuery(searchDraft.trim());
  };

  const handleOpenVerify = async () => {
    if (openingVerify) return;
    setOpeningVerify(true);
    try {
      if (onOpenMeituanVerify) {
        await onOpenMeituanVerify(verifyUrl);
      } else {
        await api.meituanOpenVerify(verifyUrl);
      }
    } catch (reason) {
      setSyncWarning(reason instanceof Error ? reason.message : '打开美团验证窗口失败，请重试');
    } finally {
      setOpeningVerify(false);
    }
  };

  const cartLineByItemId = new Map<string, CartItem>();
  const cartQtyByItemId = new Map<string, number>();
  let cartTotal = 0;
  let cartCount = 0;
  for (const line of cart) {
    if (!cartLineByItemId.has(line.menuItem.id)) {
      cartLineByItemId.set(line.menuItem.id, line);
    }
    cartQtyByItemId.set(line.menuItem.id, (cartQtyByItemId.get(line.menuItem.id) || 0) + line.quantity);
    cartTotal += (line.unitPrice ?? line.menuItem.price) * line.quantity;
    cartCount += line.quantity;
  }

  const locationDisplay = deliveryAddress || feedAddress || '设置找店位置';
  const warningMessage = syncWarning || lastError;
  const totalCouponTickets = availableCoupons.reduce((sum, c) => sum + Math.max(1, c.count || 1), 0);
  const maxCouponAmount = availableCoupons.reduce((max, c) => Math.max(max, c.amount || 0), 0);
  const expiringSoonCoupons = availableCoupons.filter(
    c => getCouponExpiringStatus(c).isTodayOrSoon,
  );
  const couponsSyncedLabel = formatCouponSyncedTime(couponsSyncedAt);
  const hasUsableCoupons =
    availableCoupons.length > 0 || shops.some(s => (s.dealPreview?.couponAmount ?? 0) > 0);
  const sortOptions = SORT_OPTIONS;
  const showInitialSkeleton = loading && shops.length === 0;
  const isRefetchingList = loading && shops.length > 0;

  return (
    <section
      className={`w-full flex-1 overflow-y-auto px-4 py-5 sm:px-6 ${
        cartCount > 0 ? 'pb-24 sm:pb-16 lg:pb-10' : 'pb-16 sm:pb-10 lg:pb-8'
      }`}
    >
      <div className="mx-auto w-full max-w-5xl">
        {/* Storefront Search & Platform Connection Header */}
        <div className="card-elevated rounded-[24px] border border-amber-200/75 bg-gradient-to-br from-[#FFFBF2] via-white to-orange-50/35 p-3.5 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
            <div className="flex items-center gap-2.5 sm:gap-3">
              <span className="badge-meituan-soft flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl shadow-2xs sm:h-11 sm:w-11">
                <Store size={20} aria-hidden="true" />
              </span>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="display-heading text-base font-extrabold text-slate-900 sm:text-lg">
                    美团外卖 · 站内逛店
                  </h2>
                  {showInitialSkeleton ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#F4EFE8] px-2.5 py-0.5 text-xs font-semibold text-slate-600">
                      <Loader2 size={11} aria-hidden="true" className="motion-safe:animate-spin text-orange-700" />
                      <span>正在加载附近门店…</span>
                    </span>
                  ) : dataMode === 'live_real' ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-200">
                      <CheckCircle2 size={12} aria-hidden="true" />
                      <span>附近真实美团门店</span>
                    </span>
                  ) : mtLoggedIn ? (
                    <button
                      type="button"
                      disabled={refreshing}
                      onClick={() => void loadFeed({ refresh: true })}
                      className="pressable inline-flex items-center gap-1 rounded-full border border-orange-300/80 bg-orange-50 px-2.5 py-0.5 text-xs font-semibold text-orange-800 transition-colors hover:bg-orange-100 disabled:opacity-60"
                    >
                      <RefreshCw
                        size={11}
                        aria-hidden="true"
                        className={refreshing ? 'motion-safe:animate-spin' : ''}
                      />
                      <span>
                        {refreshing
                          ? '正在同步当前定位真店…'
                          : '当前定位待同步真店 · 点此立即刷新'}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onOpenPlatformSettings}
                      className="badge-meituan-soft pressable inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold transition-colors hover:brightness-95"
                    >
                      <span>演示推荐门店 · 连美团看真店</span>
                      <ArrowRight size={12} aria-hidden="true" />
                    </button>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                  {onOpenAddress ? (
                    <button
                      type="button"
                      onClick={onOpenAddress}
                      className="pressable inline-flex max-w-[260px] items-center gap-1 rounded-full border border-slate-900/10 bg-white/95 px-2.5 py-0.5 font-semibold text-slate-800 hover:border-orange-300 hover:text-orange-700"
                    >
                      <MapPin size={12} aria-hidden="true" className="shrink-0 text-orange-700" />
                      <span className="truncate">{locationDisplay}</span>
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                      <MapPin size={12} aria-hidden="true" className="text-orange-700" />
                      {locationDisplay}
                    </span>
                  )}
                  <span aria-hidden="true" className="hidden text-slate-500 sm:inline">
                    ·
                  </span>
                  <span className="hidden sm:inline">
                    站内搜店、看全菜单、加购下单，与 AI 对话和顶部灵动岛实时同步
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <TactileButton
                type="button"
                disabled={refreshing}
                onClick={() => loadFeed({ refresh: true })}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-slate-900/10 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50 disabled:opacity-60"
              >
                <RefreshCw
                  size={13}
                  aria-hidden="true"
                  className={refreshing ? 'motion-safe:animate-spin' : ''}
                />
                <span>{refreshing ? '更新中…' : '刷新门店'}</span>
              </TactileButton>
              <TactileButton
                type="button"
                onClick={onOpenPlatformSettings}
                className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold shadow-2xs transition-colors ${
                  mtLoggedIn
                    ? 'border border-emerald-200 bg-emerald-50/90 text-emerald-800 hover:bg-emerald-100'
                    : 'btn-meituan-soft'
                }`}
              >
                {mtLoggedIn ? (
                  <>
                    <SlidersHorizontal size={12} aria-hidden="true" />
                    <span>美团与定位</span>
                  </>
                ) : (
                  <>
                    <span>连接美团看真店</span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </>
                )}
              </TactileButton>
            </div>
          </div>

          <form onSubmit={handleSearchSubmit} className="mt-3 flex gap-2 sm:mt-4">
            <div className="relative flex-1">
              <label htmlFor={searchId} className="sr-only">
                搜索门店或招牌菜
              </label>
              <Search
                size={16}
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-slate-500"
              />
              <input
                id={searchId}
                type="search"
                value={searchDraft}
                onChange={event => setSearchDraft(event.target.value)}
                placeholder="搜门店、菜品（汉堡/粉面）"
                className="min-h-[42px] w-full rounded-2xl border border-slate-900/14 bg-white py-2 pr-9 pl-9 text-sm text-slate-900 shadow-2xs placeholder:text-slate-500 focus:border-orange-600 focus:ring-2 focus:ring-orange-600/30 focus:outline-none focus-visible:border-orange-600 focus-visible:ring-2 focus-visible:ring-orange-600/30 sm:min-h-[44px] sm:py-2.5 sm:pr-10 sm:pl-10"
              />
              {searchDraft && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => {
                    setSearchDraft('');
                    setActiveQuery('');
                  }}
                  className="hit-expand pressable absolute top-1/2 right-2.5 -translate-y-1/2 rounded-full p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>
            <TactileButton
              type="submit"
              className="btn-ink-warm min-h-[42px] shrink-0 rounded-2xl px-4 py-2 text-xs font-semibold transition-colors sm:min-h-[44px] sm:px-5 sm:py-2.5"
            >
              搜索
            </TactileButton>
          </form>

          <div className="no-scrollbar scroll-fade-x mt-2.5 flex flex-nowrap items-center gap-1.5 overflow-x-auto pr-5 text-xs sm:mt-3 sm:flex-wrap sm:overflow-visible sm:pr-0">
            <span className="shrink-0 font-medium text-slate-600">大家都在搜：</span>
            {HOT_KEYWORDS.map(kw => (
              <button
                key={kw}
                type="button"
                onClick={() => {
                  setSearchDraft(kw);
                  setActiveQuery(kw);
                }}
                className={`pressable min-h-[28px] shrink-0 rounded-full px-2.5 py-0.5 font-semibold transition-colors ${
                  activeQuery === kw
                    ? 'bg-orange-700 text-white'
                    : 'bg-white/95 text-slate-700 ring-1 ring-slate-900/10 hover:bg-orange-50 hover:text-orange-700'
                }`}
              >
                {kw}
              </button>
            ))}
          </div>

          {/* Personal Meituan Coupon Wallet Strip (Read-Only Preview) */}
          <CollapsePresence show={mtLoggedIn && dataMode === 'live_real'}>
            <div className="pt-3.5">
              <div
                aria-label="我的美团神券与红包"
                className="rounded-2xl border border-rose-200/80 bg-gradient-to-r from-rose-50/90 via-amber-50/65 to-orange-50/60 px-3.5 py-2.5 text-xs"
              >
                {availableCoupons.length > 0 ? (
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 font-extrabold text-rose-700">
                          <TicketPercent size={14} aria-hidden="true" className="shrink-0" />
                          <span>我的美团神券/红包</span>
                        </span>
                        <span className="rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-bold text-rose-700 ring-1 ring-rose-200/80 tabular-nums">
                          {totalCouponTickets} 张 · 最高减 ¥{formatMoney(maxCouponAmount)}
                        </span>
                        {expiringSoonCoupons.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setCouponSprint(true);
                              setSort('coupon_value');
                            }}
                            className="pressable inline-flex items-center gap-1 rounded-full bg-rose-100/95 px-2 py-0.5 text-[11px] font-extrabold text-rose-800 ring-1 ring-rose-300/85 transition-colors hover:bg-rose-200/80"
                          >
                            <span
                              aria-hidden="true"
                              className={`h-1.5 w-1.5 rounded-full bg-rose-600 ${
                                reduced ? '' : 'pulse-soft-rose'
                              }`}
                            />
                            <span>
                              {expiringSoonCoupons.length} 张今天到期 · 筛选卡点店
                            </span>
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={syncingCoupons}
                          onClick={() => void handleSyncCoupons()}
                          className="pressable inline-flex min-h-[30px] items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-bold text-rose-700 ring-1 ring-rose-200/90 transition-colors hover:bg-rose-50 disabled:opacity-60"
                        >
                          <RefreshCw
                            size={11}
                            aria-hidden="true"
                            className={syncingCoupons ? 'motion-safe:animate-spin' : ''}
                          />
                          <span>{syncingCoupons ? '同步中…' : '同步红包'}</span>
                        </button>
                        <button
                          type="button"
                          aria-expanded={!walletCollapsed}
                          aria-label={walletCollapsed ? '展开神券列表' : '收起神券列表'}
                          onClick={() => setWalletCollapsed(v => !v)}
                          className="hit-expand pressable flex h-7 w-7 items-center justify-center rounded-full bg-white/80 text-slate-600 ring-1 ring-slate-900/10 transition-colors hover:bg-white hover:text-slate-900"
                        >
                          <motion.span
                            animate={{ rotate: walletCollapsed ? 0 : 180 }}
                            transition={reduced ? { duration: 0.01 } : { duration: 0.2, ease: EXPO_OUT }}
                            className="inline-flex items-center justify-center"
                          >
                            <ChevronDown size={14} aria-hidden="true" />
                          </motion.span>
                        </button>
                      </div>
                    </div>

                    <CollapsePresence show={!walletCollapsed}>
                      <div className="no-scrollbar scroll-fade-x flex gap-2 overflow-x-auto pt-2 pr-4 pb-0.5">
                        {availableCoupons.map(coupon => {
                          const limitText =
                            coupon.priceLimit?.trim() ||
                            (coupon.threshold > 0
                              ? `满${formatMoney(coupon.threshold)}可用`
                              : '无门槛');
                          const expiringMeta = getCouponExpiringStatus(coupon);
                          const tooltip = [
                            coupon.title,
                            `减 ¥${formatMoney(coupon.amount)}`,
                            limitText,
                            expiringMeta.isTodayOrSoon ? expiringMeta.label : '',
                            coupon.validTimeDesc,
                            coupon.useLimits,
                          ]
                            .filter(Boolean)
                            .join(' · ');
                          return (
                            <div
                              key={coupon.id}
                              title={tooltip}
                              className={`relative flex shrink-0 items-center gap-2 rounded-xl border px-2.5 py-1.5 shadow-2xs ${
                                expiringMeta.isTodayOrSoon
                                  ? 'border-rose-300/95 bg-gradient-to-br from-rose-50/85 via-white to-white ring-1 ring-rose-200/70'
                                  : 'border-rose-200/90 bg-white/95'
                              }`}
                            >
                              <div className="flex flex-col items-start border-r border-dashed border-rose-200 pr-2 tabular-nums">
                                <span className="text-sm leading-tight font-extrabold text-rose-700">
                                  减 ¥{formatMoney(coupon.amount)}
                                </span>
                                <span className="mt-0.5 text-[10px] font-semibold text-orange-700">
                                  {limitText}
                                </span>
                              </div>
                              <div className="min-w-0 max-w-[164px]">
                                <div className="flex items-center gap-1">
                                  <span className="truncate font-bold text-slate-900">
                                    {coupon.title}
                                  </span>
                                  {coupon.count && coupon.count > 1 && (
                                    <span className="shrink-0 rounded bg-rose-50 px-1 py-0.5 text-[10px] font-extrabold text-rose-700 tabular-nums">
                                      ×{coupon.count}
                                    </span>
                                  )}
                                  {expiringMeta.isTodayOrSoon && (
                                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-rose-100/95 px-1.5 py-0.5 text-[10px] font-extrabold text-rose-800 ring-1 ring-rose-300/80">
                                      <span
                                        aria-hidden="true"
                                        className={`h-1.5 w-1.5 rounded-full bg-rose-600 ${
                                          reduced ? '' : 'pulse-soft-rose'
                                        }`}
                                      />
                                      <span>{expiringMeta.label}</span>
                                    </span>
                                  )}
                                </div>
                                <span className="mt-0.5 block truncate text-[10px] text-slate-600">
                                  {coupon.validTimeDesc ||
                                    (coupon.scope === 'shop' && coupon.shopName
                                      ? `限 ${coupon.shopName}`
                                      : '美团神券/红包')}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </CollapsePresence>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] text-slate-600">
                      <span>
                        已按你美团账户可用神券试算 · 实际用券与付款在美团确认，绝不提前核销
                      </span>
                      <div className="flex flex-wrap items-center gap-2 tabular-nums">
                        {couponsSyncedLabel && (
                          <span className="text-slate-500">{couponsSyncedLabel}</span>
                        )}
                        {couponSyncFeedback && (
                          <span className="font-semibold text-rose-700">{couponSyncFeedback}</span>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                        <TicketPercent
                          size={15}
                          aria-hidden="true"
                          className="shrink-0 text-rose-700"
                        />
                        <span>同步你美团账户里的神券/红包，逛店与购物袋自动试算券后价</span>
                      </span>
                      <TactileButton
                        type="button"
                        disabled={syncingCoupons}
                        onClick={() => void handleSyncCoupons()}
                        className="btn-accent-primary inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-bold shadow-2xs transition-colors disabled:opacity-60"
                      >
                        <RefreshCw
                          size={11}
                          aria-hidden="true"
                          className={syncingCoupons ? 'motion-safe:animate-spin' : ''}
                        />
                        <span>{syncingCoupons ? '同步中…' : '同步我的神券'}</span>
                      </TactileButton>
                    </div>
                    <CollapsePresence show={Boolean(couponSyncFeedback || couponsSyncedLabel)}>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-600">
                        {couponSyncFeedback ? (
                          <span className="font-medium text-slate-600">{couponSyncFeedback}</span>
                        ) : (
                          <span />
                        )}
                        {couponsSyncedLabel && (
                          <span className="text-slate-500 tabular-nums">{couponsSyncedLabel}</span>
                        )}
                      </div>
                    </CollapsePresence>
                  </div>
                )}
              </div>
            </div>
          </CollapsePresence>
        </div>

        {/* Conditional Status & Recovery Banners (smooth height collapse without jump) */}
        <div>
          {/* Session Expired Recovery Banner */}
          <CollapsePresence show={sessionExpired}>
            <div className="pt-4">
              <button
                type="button"
                onClick={onOpenPlatformSettings}
                className="pressable flex w-full flex-wrap items-center justify-between gap-2 rounded-2xl border border-orange-300 bg-orange-50/95 px-4 py-3 text-left text-xs text-orange-950 transition-colors hover:bg-orange-100/80"
              >
                <span className="inline-flex items-center gap-2 font-semibold">
                  <AlertTriangle size={15} aria-hidden="true" className="shrink-0 text-orange-700" />
                  <span>美团登录已过期，点这里重新连一下即可继续看附近真店</span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-orange-700 px-3 py-1 font-bold text-white">
                  <span>重新连一下</span>
                  <ArrowRight size={12} aria-hidden="true" />
                </span>
              </button>
            </div>
          </CollapsePresence>

          {/* Live Crawl Progress Banner */}
          <CollapsePresence show={refreshing}>
            <div className="pt-4">
              <div
                role="status"
                aria-live="polite"
                className="flex items-center gap-2.5 rounded-2xl border border-orange-200 bg-orange-50/90 px-4 py-3 text-xs font-medium text-orange-950"
              >
                <Loader2
                  size={15}
                  aria-hidden="true"
                  className="shrink-0 motion-safe:animate-spin text-orange-700"
                />
                <span>
                  正在更新「{locationDisplay}」附近的真实美团门店与招牌菜，通常需要 5～25 秒，请稍候…
                </span>
              </div>
            </div>
          </CollapsePresence>

          {/* Meituan Human Verification Recovery Banner */}
          <CollapsePresence show={needsVerification}>
            <div className="pt-4">
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-[22px] border border-amber-200/80 bg-[#FFFBF2] px-4 py-3.5 text-xs text-amber-950"
              >
                <div className="flex items-start gap-2">
                  <ShieldAlert size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-700" />
                  <div>
                    <strong className="block font-bold">美团需要完成一次安全验证</strong>
                    <p className="mt-0.5 text-amber-900">
                      点右侧按钮完成滑块/图形验证后，再点「刷新门店」即可恢复附近真店。
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <TactileButton
                    type="button"
                    disabled={openingVerify}
                    onClick={handleOpenVerify}
                    className="btn-meituan-soft inline-flex min-h-[38px] items-center gap-1.5 rounded-2xl px-3.5 py-2 font-bold transition-colors disabled:opacity-60"
                  >
                    <ExternalLink size={13} aria-hidden="true" />
                    <span>{openingVerify ? '打开中…' : '去完成验证'}</span>
                  </TactileButton>
                  <button
                    type="button"
                    disabled={refreshing}
                    onClick={() => loadFeed({ refresh: true })}
                    className="pressable min-h-[38px] rounded-2xl border border-amber-900/15 bg-white px-3.5 py-2 font-semibold text-amber-950 transition-colors hover:bg-amber-50/70 disabled:opacity-60"
                  >
                    验证后刷新
                  </button>
                </div>
              </div>
            </div>
          </CollapsePresence>

          {/* Sync Warning / Last Error Strip */}
          <CollapsePresence show={Boolean(warningMessage && !needsVerification)}>
            <div className="pt-4">
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-[20px] border border-amber-200/80 bg-[#FFFBF2] px-4 py-2.5 text-xs text-amber-950"
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle size={14} aria-hidden="true" className="shrink-0 text-amber-700" />
                  <span>{warningMessage}</span>
                </span>
                <button
                  type="button"
                  onClick={onOpenPlatformSettings}
                  className="pressable shrink-0 font-semibold text-amber-950 underline transition-colors hover:text-orange-700"
                >
                  检查美团连接
                </button>
              </div>
            </div>
          </CollapsePresence>
        </div>

        {/* Expressive Culinary Category Strip with right-edge scroll fade */}
        <div className="mt-3.5 space-y-2.5 sm:mt-5 sm:space-y-3">
          <div className="no-scrollbar scroll-fade-x flex gap-1.5 overflow-x-auto pr-6 pb-0.5 sm:gap-2 sm:pb-1">
            {categories.map(cat => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setCategory(cat)}
                  className={`pressable inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-2xl px-3 py-1.5 text-xs font-bold transition-colors sm:min-h-[40px] sm:gap-2 sm:px-3.5 sm:py-2 ${
                    active
                      ? 'bg-gradient-to-r from-orange-100 to-amber-100 text-orange-950 shadow-2xs ring-1 ring-orange-300/80'
                      : 'border border-slate-900/[0.08] bg-white text-slate-700 hover:border-orange-200 hover:text-slate-900'
                  }`}
                >
                  <CategoryGraphic category={cat} size={15} />
                  <span>{cat}</span>
                </button>
              );
            })}
          </div>

          {/* Meituan-Style Multi-Select Quick Filter Strip (mobile single-row horizontal scroll) */}
          <div
            className="no-scrollbar scroll-fade-x flex flex-nowrap items-center gap-1.5 overflow-x-auto pr-5 sm:flex-wrap sm:overflow-visible sm:pr-0"
            role="group"
            aria-label="门店快捷筛选"
          >
            {(
              [
                {
                  key: 'under20Only',
                  label: '券后 ¥20 内',
                  active: under20Only,
                  toggle: () => setUnder20Only(v => !v),
                  icon: Wallet,
                  featured: true,
                },
                {
                  key: 'couponSprint',
                  label: expiringSoonCoupons.length > 0 ? '临期神券卡点' : '神券卡点凑单',
                  active: couponSprint,
                  toggle: () => setCouponSprint(v => !v),
                  icon: Sparkles,
                  featured: true,
                },
                {
                  key: 'freeDelivery',
                  label: '免配送费',
                  active: freeDelivery,
                  toggle: () => setFreeDelivery(v => !v),
                  icon: Bike,
                  featured: false,
                },
                {
                  key: 'fastDelivery',
                  label: '30分钟内',
                  active: fastDelivery,
                  toggle: () => setFastDelivery(v => !v),
                  icon: Zap,
                  featured: false,
                },
                {
                  key: 'highRating',
                  label: '高分 4.7+',
                  active: highRating,
                  toggle: () => setHighRating(v => !v),
                  icon: Award,
                  featured: false,
                },
                {
                  key: 'hasDiscount',
                  label: '满减优惠',
                  active: hasDiscount,
                  toggle: () => setHasDiscount(v => !v),
                  icon: TicketPercent,
                  featured: false,
                },
              ] as const
            ).map(filter => {
              const Icon = filter.icon;
              return (
                <button
                  key={filter.key}
                  type="button"
                  aria-pressed={filter.active}
                  onClick={filter.toggle}
                  className={`pressable inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold tabular-nums transition-colors sm:min-h-[34px] ${
                    filter.featured
                      ? filter.active
                        ? 'bg-gradient-to-r from-orange-600 to-rose-600 font-bold text-white shadow-2xs ring-1 ring-rose-500/40'
                        : 'border border-rose-200/90 bg-gradient-to-r from-rose-50/80 to-orange-50/75 font-bold text-rose-800 hover:border-rose-300 hover:from-rose-50 hover:to-orange-100/75'
                      : filter.active
                        ? 'bg-orange-50 text-orange-800 ring-1 ring-orange-300'
                        : 'border border-slate-900/[0.08] bg-white text-slate-700 hover:border-orange-200 hover:text-slate-900'
                  }`}
                >
                  <Icon size={13} aria-hidden="true" />
                  <span>{filter.label}</span>
                </button>
              );
            })}

            <AnimatePresence>
              {hasActiveQuickFilters && (
                <motion.button
                  key="reset-quick-filters"
                  type="button"
                  initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.9 }}
                  animate={reduced ? { opacity: 1 } : { opacity: 1, scale: 1 }}
                  exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.9 }}
                  transition={reduced ? { duration: 0.01 } : { duration: 0.16, ease: EXPO_OUT }}
                  onClick={resetAllFilters}
                  className="pressable inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-200 hover:text-slate-900 sm:min-h-[34px]"
                >
                  <X size={12} aria-hidden="true" />
                  <span>重置筛选</span>
                </motion.button>
              )}
            </AnimatePresence>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="no-scrollbar scroll-fade-x flex min-w-0 flex-1 flex-nowrap gap-1 overflow-x-auto pr-5 sm:flex-wrap sm:gap-1.5 sm:overflow-visible sm:pr-0">
              {sortOptions.map(option => {
                const active = sort === option.key;
                const isCouponSort = option.key === 'coupon_value';
                const isCheapestSort = option.key === 'cheapest';
                return (
                  <button
                    key={option.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSort(option.key)}
                    className={`pressable inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-xl px-2.5 py-1 text-xs font-semibold transition-colors sm:min-h-[34px] sm:px-3 sm:py-1.5 ${
                      active
                        ? isCouponSort
                          ? 'bg-gradient-to-r from-rose-50 via-orange-50 to-amber-50 font-bold text-rose-700 shadow-2xs ring-1 ring-rose-300/90'
                          : isCheapestSort
                            ? 'bg-gradient-to-r from-orange-50 via-amber-50 to-rose-50/70 font-bold text-orange-800 shadow-2xs ring-1 ring-orange-300/90'
                            : 'bg-orange-50 text-orange-800 shadow-2xs ring-1 ring-orange-200'
                        : isCouponSort
                          ? 'text-rose-700 hover:bg-rose-50/75 hover:text-rose-800'
                          : isCheapestSort
                            ? 'text-orange-800 hover:bg-orange-50/80 hover:text-orange-900'
                            : 'text-slate-600 hover:bg-white/80 hover:text-slate-900'
                    }`}
                  >
                    {isCouponSort && (
                      <TicketPercent
                        size={12}
                        aria-hidden="true"
                        className={active || hasUsableCoupons ? 'text-rose-700' : 'text-rose-600'}
                      />
                    )}
                    {isCheapestSort && (
                      <Wallet size={12} aria-hidden="true" className="text-orange-700" />
                    )}
                    {option.key === 'distance' && <Navigation size={12} aria-hidden="true" />}
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>
            {!showInitialSkeleton && (
              <span className="shrink-0 text-xs font-semibold text-slate-600 tabular-nums">
                共 {shops.length} 家
                <span className="hidden sm:inline">营业门店</span>
              </span>
            )}
          </div>

          {/* Subtle 2px warm terracotta progress shimmer while keeping previous shops visible */}
          <CollapsePresence show={isRefetchingList}>
            <div
              role="status"
              aria-live="polite"
              aria-label="正在更新门店列表"
              className="pt-0.5"
            >
              <div className="relative h-0.5 w-full overflow-hidden rounded-full bg-orange-100/90">
                <motion.div
                  aria-hidden="true"
                  initial={reduced ? false : { x: '-100%' }}
                  animate={reduced ? { opacity: 1 } : { x: '260%' }}
                  transition={
                    reduced
                      ? { duration: 0.01 }
                      : { duration: 1.05, repeat: Infinity, ease: 'easeInOut' }
                  }
                  className="h-full w-2/5 rounded-full bg-gradient-to-r from-orange-400 via-orange-600 to-amber-400 will-change-transform"
                />
              </div>
            </div>
          </CollapsePresence>
        </div>

        {/* Shop Feed */}
        <div className="mt-5">
          {error ? (
            <EmptyState
              title="门店加载失败"
              description={error}
              actionLabel="重新加载"
              onAction={() => loadFeed({ refresh: false })}
            />
          ) : showInitialSkeleton ? (
            <div className="space-y-4">
              {[1, 2, 3].map(n => (
                <div key={n} className="card-elevated rounded-[24px] p-5">
                  <div className="flex items-center gap-3.5">
                    <div className="skeleton-shimmer h-18 w-18 rounded-2xl" />
                    <div className="flex-1 space-y-2">
                      <div className="skeleton-shimmer h-4 w-44 rounded-lg" />
                      <div className="skeleton-shimmer h-3 w-64 rounded-lg" />
                    </div>
                  </div>
                  <div className="mt-4 grid gap-2.5 sm:grid-cols-3">
                    <div className="skeleton-shimmer h-20 rounded-[18px]" />
                    <div className="skeleton-shimmer h-20 rounded-[18px]" />
                    <div className="skeleton-shimmer h-20 rounded-[18px]" />
                  </div>
                </div>
              ))}
            </div>
          ) : shops.length === 0 ? (
            <EmptyState
              title="没有找到匹配的门店"
              description="试试清空搜索词、放宽快捷筛选、切换其他品类，或刷新周边门店。"
              actionLabel="查看全部门店"
              onAction={() => {
                setCategory('全部');
                setSearchDraft('');
                setActiveQuery('');
                resetAllFilters();
              }}
            />
          ) : (
            <div
              className={`space-y-4 transition-opacity duration-200 ${
                isRefetchingList ? 'pointer-events-none opacity-65' : 'opacity-100'
              }`}
            >
              {shops.map((shop, index) => {
                const { restaurant, featuredItems } = shop;
                const coverImg = featuredItems[0]?.imageUrl || restaurant.imageUrl;
                const primaryCat = restaurant.categories[0] || featuredItems[0]?.category || '主食';
                const isClosed = restaurant.isOpen === false;
                const isLiveShop =
                  dataMode === 'live_real' &&
                  (!restaurant.sourceType || restaurant.sourceType === 'live_real');
                const distanceKm = shop.distanceKm ?? restaurant.distanceKm;
                const promoBadges = getPromoBadges(
                  shop.discountTiers?.length ? shop.discountTiers : restaurant.discountTiers,
                  shop.discountRule || restaurant.discountRule,
                );
                const dealPreview = shop.dealPreview as ExtendedDealPreview | null | undefined;
                const showDealStrip = Boolean(
                  dealPreview && (dealPreview.totalSavings > 0 || dealPreview.comboSummary),
                );
                const isCouponDeal = Boolean(dealPreview && dealPreview.couponAmount > 0);
                const dealHighlightTag = dealPreview
                  ? dealPreview.highlightTag?.trim() ||
                    (dealPreview.totalSavings > 0
                      ? isCouponDeal
                        ? `叠券立省 ¥${formatMoney(dealPreview.totalSavings)}`
                        : `满减省 ¥${formatMoney(dealPreview.totalSavings)}`
                      : dealPreview.isCouponCombo || dealPreview.isMinOrderCombo
                        ? '过起送组合'
                        : '起送方案')
                  : '';
                const feeBadge = resolveShopFeeBadge(restaurant, featuredItems, dealPreview);
                const dealMeetsMinOrder =
                  typeof dealPreview?.meetsMinOrder === 'boolean'
                    ? dealPreview.meetsMinOrder
                    : dealPreview
                      ? dealPreview.originalTotal >= (restaurant.minOrderAmount || 0) - 0.01
                      : null;
                const dealMinOrderGap =
                  typeof dealPreview?.minOrderGap === 'number'
                    ? dealPreview.minOrderGap
                    : dealPreview && dealMeetsMinOrder === false
                      ? Math.round(
                          Math.max(0, (restaurant.minOrderAmount || 0) - dealPreview.originalTotal) *
                            100,
                        ) / 100
                      : 0;
                const dealSchemeBadge = dealPreview
                  ? dealPreview.comboReason === 'coupon_sprint' || dealPreview.isCouponSprint
                    ? '自动配齐 · 神券卡点套餐'
                    : dealPreview.comboReason === 'min_order_and_coupon'
                      ? '自动配齐 · 过起送兼满券'
                      : dealPreview.comboReason === 'min_order' || dealPreview.isMinOrderCombo
                        ? '自动配齐 · 刚好过起送'
                        : dealPreview.comboReason === 'coupon' || dealPreview.isCouponCombo
                          ? '自动配齐 · 满券套餐'
                          : '单品直享'
                  : '';
                const bestShopCouponExt = shop.bestCoupon as
                  | (NonNullable<MarketplaceShop['bestCoupon']> & {
                      isExpiringSoon?: boolean;
                      expireLabel?: string;
                    })
                  | null
                  | undefined;
                const localIdx =
                  index >= prevBatchLenRef.current ? index - prevBatchLenRef.current : 0;

                return (
                  <motion.article
                    key={restaurant.id}
                    id={`shop-${restaurant.id}`}
                    initial={reduced ? false : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={
                      reduced
                        ? { duration: 0.01 }
                        : {
                            duration: 0.22,
                            delay: staggerDelay(localIdx, 5, 0.028),
                            ease: EXPO_OUT,
                          }
                    }
                    className={`card-elevated hover-lift scroll-mt-20 overflow-hidden rounded-[24px] p-4 sm:p-5 ${
                      isClosed ? 'opacity-80' : ''
                    }`}
                  >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <button
                      type="button"
                      onClick={() => onOpenShop(restaurant.id, restaurant.name)}
                      className="flex min-w-0 flex-1 items-start gap-3.5 text-left"
                    >
                      <div className="h-18 w-18 shrink-0 overflow-hidden rounded-2xl border border-orange-900/[0.07]">
                        <DishImage
                          src={coverImg}
                          alt={restaurant.name}
                          category={primaryCat}
                          iconSize={26}
                          priority={index < 2}
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                              isLiveShop
                                ? 'badge-meituan-soft'
                                : 'bg-[#F4EFE8] text-slate-700 ring-1 ring-orange-900/[0.06]'
                            }`}
                          >
                            {isLiveShop ? shop.providerName || '美团外卖' : '演示推荐'}
                          </span>
                          {isClosed && (
                            <span className="rounded-full bg-[#F4EFE8] px-2 py-0.5 text-[11px] font-bold text-slate-700">
                              休息中
                            </span>
                          )}
                          {restaurant.categories.slice(0, 2).map(cat => (
                            <span
                              key={cat}
                              className="rounded-full bg-[#F4EFE8] px-2 py-0.5 text-[11px] font-semibold text-slate-700"
                            >
                              {cat}
                            </span>
                          ))}
                        </div>

                        <h3 className="display-heading mt-1 line-clamp-2 text-base font-extrabold text-slate-900 sm:truncate">
                          {restaurant.name}
                        </h3>

                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 tabular-nums">
                          <span className="inline-flex items-center gap-1 font-bold text-amber-700">
                            <Star size={13} aria-hidden="true" fill="currentColor" />
                            {restaurant.rating}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Flame size={13} aria-hidden="true" className="text-orange-700" />
                            月售 {shop.totalSales}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Clock3 size={13} aria-hidden="true" className="text-slate-600" />
                            约 {restaurant.avgDeliveryTime} 分钟
                          </span>
                          {typeof distanceKm === 'number' && Number.isFinite(distanceKm) && (
                            <span className="inline-flex items-center gap-1">
                              <Navigation size={12} aria-hidden="true" className="text-slate-600" />
                              距你 {distanceKm.toFixed(1)}km
                            </span>
                          )}
                          <span>起送 ¥{formatMoney(restaurant.minOrderAmount)}</span>
                          {feeBadge ? (
                            feeBadge.level === 'honest' ? (
                              <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800 ring-1 ring-emerald-200/80">
                                <ShieldCheck size={11} aria-hidden="true" />
                                <span>{feeBadge.label}</span>
                              </span>
                            ) : feeBadge.level === 'assassin' ? (
                              <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-900 ring-1 ring-amber-300/80">
                                <AlertTriangle size={10} aria-hidden="true" className="text-amber-700" />
                                <span>{feeBadge.label}</span>
                              </span>
                            ) : (
                              <span className="rounded-full bg-[#F4EFE8] px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                                {feeBadge.label}
                              </span>
                            )
                          ) : restaurant.deliveryFee === 0 ? (
                            <span className="font-semibold text-emerald-700">免配送费</span>
                          ) : (
                            <span>配送 ¥{formatMoney(restaurant.deliveryFee)}</span>
                          )}
                        </div>

                        {(promoBadges.length > 0 || (isLiveShop && shop.bestCoupon)) && (
                          <div
                            className="mt-1.5 flex flex-wrap items-center gap-1.5"
                            aria-label="满减与个人神券优惠"
                          >
                            {isLiveShop && shop.bestCoupon && (
                              <span
                                title={`${shop.bestCoupon.title} · ${shop.bestCoupon.priceLimit}（已按你美团账户可用神券试算，实际用券在美团确认）`}
                                className="inline-flex items-center gap-1 rounded-md bg-gradient-to-r from-rose-50 via-amber-50/90 to-orange-50 px-2 py-0.5 text-[11px] font-extrabold text-rose-700 ring-1 ring-rose-300/90 tabular-nums"
                              >
                                <TicketPercent size={11} aria-hidden="true" className="shrink-0" />
                                <span>
                                  {shop.bestCoupon.threshold > 0
                                    ? `可用你的 ¥${formatMoney(shop.bestCoupon.amount)} 神券（满${formatMoney(shop.bestCoupon.threshold)}）`
                                    : `可用你的 ¥${formatMoney(shop.bestCoupon.amount)} 无门槛神券`}
                                </span>
                                {bestShopCouponExt?.isExpiringSoon && (
                                  <span className="ml-0.5 rounded-full bg-rose-600 px-1.5 py-0 text-[10px] font-extrabold text-white">
                                    {bestShopCouponExt.expireLabel || '今天到期'}
                                  </span>
                                )}
                              </span>
                            )}
                            {promoBadges.map(badge => (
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
                    </button>

                    <TactileButton
                      type="button"
                      onClick={() => onOpenShop(restaurant.id, restaurant.name)}
                      className="inline-flex min-h-[40px] w-full shrink-0 items-center justify-center gap-1 rounded-full border border-orange-200 bg-orange-50 px-3.5 py-2 text-xs font-bold text-orange-800 transition-colors hover:bg-orange-100 sm:w-auto sm:justify-start"
                    >
                      <span className="tabular-nums">
                        {isLiveShop && shop.hasFullMenu === false
                          ? '进店看全菜单'
                          : shop.itemCount > 0
                            ? `进店选菜 (${shop.itemCount})`
                            : '进店选菜'}
                      </span>
                      <ArrowRight size={13} aria-hidden="true" />
                    </TactileButton>
                  </div>

                  {/* Post-Coupon / Promo Deal Preview Impact Strip */}
                  {showDealStrip && dealPreview && (
                    <button
                      type="button"
                      onClick={() => onOpenShop(restaurant.id, restaurant.name)}
                      aria-label={`${restaurant.name} ${dealHighlightTag}，原价 ¥${formatMoney(dealPreview.originalTotal)}，${isCouponDeal ? '券后约' : '满减约'} ¥${formatMoney(dealPreview.afterCouponTotal)}`}
                      className={`pressable mt-3 flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-2xl border px-3 py-2 text-left transition-colors ${
                        isCouponDeal
                          ? 'border-rose-200/90 bg-gradient-to-r from-rose-50/95 via-orange-50/75 to-amber-50/60 hover:border-rose-300'
                          : 'border-orange-200/80 bg-gradient-to-r from-orange-50/80 via-amber-50/50 to-white hover:border-orange-300'
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-extrabold text-white shadow-2xs tabular-nums ${
                            isCouponDeal
                              ? 'bg-gradient-to-r from-rose-600 to-orange-600'
                              : 'bg-gradient-to-r from-orange-600 to-amber-600'
                          }`}
                        >
                          <TicketPercent size={11} aria-hidden="true" className="shrink-0" />
                          <span>{dealHighlightTag}</span>
                        </span>
                        {dealSchemeBadge && (
                          <span className="inline-flex shrink-0 items-center rounded-md bg-white/90 px-1.5 py-0.5 text-[10px] font-bold text-orange-900 ring-1 ring-orange-200/80">
                            {dealSchemeBadge}
                          </span>
                        )}
                        {dealMeetsMinOrder === true && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 ring-1 ring-emerald-200/80">
                            <CheckCircle2 size={10} aria-hidden="true" />
                            <span>可直接下单</span>
                          </span>
                        )}
                        {dealMeetsMinOrder === false && dealMinOrderGap > 0 && (
                          <span className="inline-flex shrink-0 items-center rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 ring-1 ring-amber-300/80 tabular-nums">
                            还差 ¥{formatMoney(dealMinOrderGap)} 起送
                          </span>
                        )}
                        {dealPreview.comboSummary && (
                          <span className="min-w-0 truncate text-xs font-semibold text-slate-700">
                            {dealPreview.isCouponCombo || dealPreview.isMinOrderCombo
                              ? `套餐：${dealPreview.comboSummary}`
                              : dealPreview.comboSummary}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-baseline gap-1.5 tabular-nums">
                        {dealPreview.originalTotal > dealPreview.afterCouponTotal && (
                          <>
                            <span className="text-xs font-medium text-slate-500 line-through">
                              ¥{formatMoney(dealPreview.originalTotal)}
                            </span>
                            <span
                              aria-hidden="true"
                              className="text-[11px] font-bold text-rose-400"
                            >
                              →
                            </span>
                          </>
                        )}
                        <span className="inline-flex items-baseline gap-0.5 text-rose-700">
                          <span className="text-[11px] font-bold">
                            {isCouponDeal
                              ? '券后约'
                              : dealPreview.totalSavings > 0
                                ? '满减约'
                                : '到手约'}
                          </span>
                          <strong className="text-sm font-extrabold sm:text-[15px]">
                            ¥{formatMoney(dealPreview.afterCouponTotal)}
                          </strong>
                        </span>
                      </div>
                    </button>
                  )}

                  {/* Signature Dishes Strip with Appetizing Large Thumbnails & Touch-Friendly − / + Stepper */}
                  {featuredItems.length > 0 && (
                    <div className="mt-3.5 grid grid-cols-1 gap-2.5 border-t border-slate-900/[0.06] pt-3.5 sm:grid-cols-2 lg:grid-cols-3">
                      {featuredItems.map(item => {
                        const cartLine = cartLineByItemId.get(item.id);
                        const qty = cartQtyByItemId.get(item.id) || 0;
                        const multiSpec = hasSelectableSpecs(item);
                        const unavailable = item.isAvailable === false;
                        const disabledAdd = isClosed || unavailable;
                        const dishBadge = pickDishBadge(item.tags);
                        return (
                          <div
                            key={item.id}
                            className={`group flex items-center gap-3 rounded-[18px] border bg-[#FAF7F2]/90 p-2.5 transition-colors hover:border-orange-200 hover:bg-white ${
                              qty > 0
                                ? 'border-orange-300/80 ring-1 ring-orange-100'
                                : 'border-orange-900/[0.06]'
                            } ${unavailable ? 'opacity-65' : ''}`}
                          >
                            <div className="relative h-[72px] w-[72px] shrink-0 overflow-hidden rounded-[14px] border border-orange-900/[0.06] bg-orange-50/40 shadow-2xs sm:h-[80px] sm:w-[80px]">
                              <div
                                className={`h-full w-full ${
                                  hasHover && !reduced
                                    ? 'transition-transform duration-300 ease-[var(--ease-out-expo)] group-hover:scale-[1.04]'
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
                                <span className="absolute inset-x-0 bottom-0 bg-slate-900/70 py-0.5 text-center text-[10px] font-bold text-white">
                                  已售罄
                                </span>
                              )}
                            </div>
                            <div className="flex min-h-[72px] min-w-0 flex-1 flex-col justify-between py-0.5 sm:min-h-[80px]">
                              <div>
                                <strong className="block line-clamp-1 text-xs font-bold text-slate-900 sm:text-[13px]">
                                  {item.name}
                                </strong>
                                {(dishBadge || item.salesCount > 0) && (
                                  <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-slate-600 tabular-nums">
                                    {dishBadge && (
                                      <span className="inline-flex items-center gap-0.5 rounded bg-orange-50 px-1.5 py-0.5 font-bold text-orange-700 ring-1 ring-orange-200/70">
                                        <Sparkles size={9} aria-hidden="true" />
                                        {dishBadge}
                                      </span>
                                    )}
                                    {item.salesCount > 0 && (
                                      <span className="inline-flex items-center gap-0.5 text-slate-500">
                                        <Flame
                                          size={10}
                                          aria-hidden="true"
                                          className="text-orange-600"
                                        />
                                        月售 {item.salesCount}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                              <div className="mt-1.5 flex items-center justify-between gap-1.5">
                                <div className="flex flex-wrap items-baseline gap-1 tabular-nums">
                                  <span className="text-sm font-extrabold text-orange-700">
                                    ¥{formatMoney(item.price)}
                                  </span>
                                  {item.originalPrice && item.originalPrice > item.price && (
                                    <span className="text-[11px] text-slate-500 line-through">
                                      ¥{formatMoney(item.originalPrice)}
                                    </span>
                                  )}
                                </div>

                                {multiSpec ? (
                                  <TactileButton
                                    type="button"
                                    disabled={disabledAdd}
                                    onClick={() => onOpenShop(restaurant.id, restaurant.name, item.id)}
                                    className={`hit-expand relative inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold transition-colors ${
                                      disabledAdd
                                        ? 'bg-[#ECE7DF] text-slate-500'
                                        : 'btn-ink-warm'
                                    }`}
                                  >
                                    <span>选规格</span>
                                    {qty > 0 && (
                                      <span className="flex h-4 min-w-[16px] items-center justify-center rounded-full bg-orange-600 px-1 text-[10px] font-extrabold text-white tabular-nums">
                                        {qty}
                                      </span>
                                    )}
                                  </TactileButton>
                                ) : (
                                  <QuantityMorphControl
                                    quantity={cartLine ? qty : 0}
                                    variant="compact"
                                    tone="accent"
                                    disabled={disabledAdd}
                                    itemName={item.name}
                                    onAdd={sourceEl => {
                                      onAddItem(restaurant, item);
                                      flyFromElement(sourceEl, {
                                        preferredTarget: 'marketplace-bag',
                                      });
                                    }}
                                    onIncrement={sourceEl => {
                                      onAddItem(restaurant, item);
                                      flyFromElement(sourceEl, {
                                        preferredTarget: 'marketplace-bag',
                                      });
                                    }}
                                    onDecrement={() => {
                                      if (cartLine) {
                                        onUpdateCartQuantity(cartLine.id, qty - 1);
                                      }
                                    }}
                                  />
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}

                      {isLiveShop && shop.hasFullMenu === false && featuredItems.length < 3 && (
                        <button
                          type="button"
                          onClick={() => onOpenShop(restaurant.id, restaurant.name)}
                          className={`pressable group flex items-center justify-between gap-3 rounded-[18px] border border-dashed border-orange-200/90 bg-orange-50/45 px-4 py-3 text-left transition-colors hover:border-orange-400 hover:bg-orange-50 ${
                            featuredItems.length === 1
                              ? 'sm:col-span-1 lg:col-span-2'
                              : 'sm:col-span-2 lg:col-span-1'
                          }`}
                        >
                          <div className="min-w-0">
                            <strong className="block text-xs font-extrabold text-orange-900">
                              进店查看完整菜单
                            </strong>
                            <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-600">
                              列表仅先展示美团招牌预览 · 点此实时加载店内全部菜品与规格
                            </span>
                          </div>
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-orange-700 shadow-2xs ring-1 ring-orange-200 transition-transform group-hover:translate-x-0.5">
                            <ArrowRight size={14} aria-hidden="true" />
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </motion.article>
              );
            })}

            {/* Real Pagination Control for Live Meituan Shops */}
            {dataMode === 'live_real' && (
              <div className="flex flex-col items-center gap-2 pt-2 pb-1 text-center">
                {hasMore !== false ? (
                  <>
                    <TactileButton
                      type="button"
                      disabled={loadingMore || refreshing}
                      onClick={handleLoadMore}
                      className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-full border border-slate-900/12 bg-white px-6 py-2.5 text-xs font-bold text-slate-900 shadow-xs transition-colors hover:border-orange-300 hover:bg-orange-50 hover:text-orange-800 disabled:opacity-60"
                    >
                      {loadingMore ? (
                        <Loader2
                          size={15}
                          aria-hidden="true"
                          className="motion-safe:animate-spin text-orange-700"
                        />
                      ) : (
                        <ChevronsDown size={15} aria-hidden="true" className="text-orange-700" />
                      )}
                      <span>{loadingMore ? '正在拉取更多附近门店…' : '加载更多附近门店'}</span>
                    </TactileButton>
                    <span className="text-xs text-slate-600 tabular-nums">
                      已展示 {shops.length} 家附近真店 · 点此继续向美团拉取更多
                    </span>
                  </>
                ) : (
                  <p className="rounded-full bg-[#F4EFE8] px-4 py-2 text-xs font-medium text-slate-600 tabular-nums">
                    已拉取当前定位附近全部可展示门店（共 {shops.length} 家）
                  </p>
                )}
              </div>
            )}
          </div>
          )}
        </div>

        {/* Floating Mini Cart Bar when browsing Marketplace */}
        <AnimatePresence>
          {cartCount > 0 && (
            <motion.div
              key="marketplace-mini-bag"
              ref={miniBagRef}
              initial={reduced ? { opacity: 0 } : { opacity: 0, y: 24, scale: 0.96 }}
              animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, y: 20, scale: 0.96 }}
              transition={reduced ? { duration: 0.01 } : SPRING_SMOOTH}
              className="glass-dock sticky bottom-3 z-20 mx-auto mt-4 flex max-w-md items-center justify-between gap-3 rounded-full px-4 py-2.5 shadow-xl lg:bottom-4"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  ref={bagIconScope}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-orange-700 text-white shadow-xs will-change-transform"
                >
                  <ShoppingBag size={16} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <strong className="block text-sm font-extrabold text-slate-900 tabular-nums">
                    <RollingNumber value={formatMoney(cartTotal)} prefix="¥" />
                  </strong>
                  <span className="flex items-center gap-1 truncate text-xs text-slate-600 tabular-nums">
                    <span className="inline-flex shrink-0 items-baseline">
                      已选&nbsp;
                      <RollingNumber value={cartCount} />
                      &nbsp;件
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{cart[0]?.restaurant.name}</span>
                  </span>
                </div>
              </div>
              <TactileButton
                type="button"
                onClick={onOpenCart}
                className="btn-ink-warm inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-full px-4 py-2 text-xs font-bold transition-colors"
              >
                <span>去结算</span>
                <ArrowRight size={14} aria-hidden="true" />
              </TactileButton>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </section>
  );
}
