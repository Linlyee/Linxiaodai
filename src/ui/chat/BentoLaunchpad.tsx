import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock3,
  Compass,
  Cpu,
  Flame,
  Gift,
  Link2,
  MapPin,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Star,
  Store,
  TicketPercent,
  Wallet,
  Zap,
} from 'lucide-react';
import { DiningSquadIcon, MeituanBagIcon } from '../NavIcons';
import { humanizeErrorMessage } from '../../api';
import type {
  ApiResponse,
  ComboReason,
  ExtractedRequirements,
  HomeShowcaseCard,
  HomeShowcaseMode,
  HomeShowcaseResponse,
  MenuItem,
  Restaurant,
  TasteProfile,
} from '../../types';
import { formatMoney, getMealMoment } from '../constants';
import { BrandLogoMark, DishImage } from '../illustrations';
import { SPRING_SNAPPY, STAGGER_CONTAINER, STAGGER_ITEM } from '../motion';
import { CollapsePresence, useFlyToBag } from '../motionPrimitives';
import { SpotlightCard, TactileButton, useHasHover } from '../primitives';

function getLocalBuddyGreeting(hour = new Date().getHours()) {
  if (hour >= 5 && hour < 10) {
    return {
      key: 'breakfast',
      meal: '早餐',
      tag: '早安清醒局',
      greeting: '早啊！热乎碳水配杯咖啡才是开机键，附近能用券的早餐热店已拎出。',
      sub: '先筛高分营业真店，叠完神券算清到手价。',
    };
  }
  if (hour >= 10 && hour < 14) {
    return {
      key: 'lunch',
      meal: '午餐',
      tag: '午饭回血局',
      greeting: '到饭点还在纠结？附近真店和手头神券已帮你一次性算透。',
      sub: '拒绝花 35 吃顿将就的——有神券就踩满门槛狠狠省。',
    };
  }
  if (hour >= 14 && hour < 17) {
    return {
      key: 'afternoon',
      meal: '下午茶',
      tag: '下午续命局',
      greeting: '下午三点续个命！附近出餐快的宝藏小食和冰饮都替你翻好了。',
      sub: '手头券别放过期，小呆优先帮你把满减压榨干净。',
    };
  }
  if (hour >= 17 && hour < 21) {
    return {
      key: 'dinner',
      meal: '晚餐',
      tag: '下班犒劳局',
      greeting: '忙了一天晚饭别糊弄自己，附近高分真店与满减神券已盯紧。',
      sub: '凑满神券这一顿比单点香太多。',
    };
  }
  return {
    key: 'late_night',
    meal: '夜宵',
    tag: '深夜放毒局',
    greeting: '又开始馋热乎的了吧？还在营业的好店和满减神券已算清。',
    sub: '吃都吃了，就得吃得又香又划算。',
  };
}

function ShowcaseSkeletonGrid() {
  return (
    <div
      aria-label="正在加载附近高分神券热菜"
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
    >
      {[0, 1, 2].map(idx => (
        <div
          key={idx}
          className="card-elevated overflow-hidden rounded-3xl bg-white"
        >
          <div className="skeleton-shimmer aspect-[16/9] w-full" />
          <div className="space-y-2 p-3">
            <div className="skeleton-shimmer h-4 w-3/4 rounded-full" />
            <div className="skeleton-shimmer h-5 w-2/3 rounded-full" />
            <div className="flex items-center justify-between pt-1">
              <div className="skeleton-shimmer h-5 w-20 rounded-full" />
              <div className="skeleton-shimmer h-8 w-20 rounded-full" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

const BASE_BUDGET_PRESETS = [15, 20, 25, 35] as const;
const SHOWCASE_API_BASE = import.meta.env.VITE_API_BASE_URL || '';

export interface LaunchpadUserPreferences {
  budgetMax?: number;
  spiceLevel?: string;
  allergies?: string[];
  dislikedIngredients?: string[];
  favoriteCuisines?: string[];
}

export interface PendingReflectionPrompt {
  id: string;
  restaurantName: string;
  itemTitle?: string;
}

export interface LastFavoriteMealShortcut {
  title: string;
  restaurantName: string;
  onReorder: () => void;
}

async function fetchHomeShowcaseWithAbort(
  limit: number,
  maxPrice: number | undefined,
  mode: HomeShowcaseMode,
  signal: AbortSignal,
): Promise<HomeShowcaseResponse> {
  if (signal.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
  const innerController = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => innerController.abort(signal.reason);
  signal.addEventListener('abort', onExternalAbort, { once: true });

  const timeoutId = window.setTimeout(() => {
    timedOut = true;
    innerController.abort(new DOMException('Request timed out', 'AbortError'));
  }, 12000);

  try {
    const qs = new URLSearchParams({ limit: String(limit), mode });
    if (typeof maxPrice === 'number' && Number.isFinite(maxPrice) && maxPrice > 0) {
      qs.set('maxPrice', String(maxPrice));
    }
    const response = await fetch(`${SHOWCASE_API_BASE}/api/home/showcase?${qs.toString()}`, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      signal: innerController.signal,
    });
    let payload: ApiResponse<HomeShowcaseResponse>;
    try {
      payload = (await response.json()) as ApiResponse<HomeShowcaseResponse>;
    } catch {
      throw new Error('服务返回异常，请稍后重试');
    }
    if (!response.ok || !payload.success) {
      throw new Error(humanizeErrorMessage(payload.error || '精选热菜加载失败，请稍后重试'));
    }
    return payload.data;
  } catch (reason) {
    const isAborted =
      !timedOut &&
      (signal.aborted ||
        (reason instanceof DOMException && reason.name === 'AbortError') ||
        (reason instanceof Error && reason.name === 'AbortError'));
    if (isAborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    if (timedOut) {
      throw new Error('精选热菜加载超时，请稍后重试');
    }
    throw new Error(
      reason instanceof Error
        ? humanizeErrorMessage(reason.message)
        : '精选热菜加载失败，请检查网络后重试',
    );
  } finally {
    window.clearTimeout(timeoutId);
    signal.removeEventListener('abort', onExternalAbort);
  }
}

function mapPreferenceSpiceToMood(spiceLevel?: string): 'any' | 'spicy' | 'light' | null {
  if (!spiceLevel) return null;
  if (spiceLevel === 'heavy' || spiceLevel === 'hot' || spiceLevel === 'medium') {
    return 'spicy';
  }
  if (spiceLevel === 'none') {
    return 'light';
  }
  return 'any';
}

function hasRequiredSpecs(item: MenuItem): boolean {
  return Boolean(
    item.specs &&
      ((item.specs.skus && item.specs.skus.length > 1) ||
        (item.specs.attrs && item.specs.attrs.length > 0)),
  );
}

function getComboBadgeMeta(reason?: ComboReason, isSprint?: boolean): { badge: string; goal: string } {
  if (reason === 'coupon_sprint' || isSprint) {
    return { badge: '卡点2件套', goal: '刚好踩满大额神券' };
  }
  if (reason === 'min_order_and_coupon') {
    return { badge: '过起送·踩满券', goal: '过起送又踩满神券' };
  }
  if (reason === 'min_order') {
    return { badge: '过起送2件套', goal: '刚好凑过起送价' };
  }
  return { badge: '主菜+搭子', goal: '刚好踩满神券' };
}

export function BentoLaunchpad({
  requirements,
  restaurantCount,
  deliveryAddress,
  meituanLoggedIn,
  tasteProfile,
  userPreferences,
  opening,
  showcaseRefreshKey = 0,
  onRefreshLiveShops,
  isRefreshingLiveShops = false,
  pendingReflectionOrder = null,
  onOpenPendingReflection,
  lastFavoriteMeal = null,
  onOpenCart: _onOpenCart,
  onOpen,
  onAsk,
  onLaunchpadRequirementsChange,
  onOpenAddress,
  onOpenQuiz,
  onOpenMarketplace,
  onOpenDiningRoom,
  onOpenMeituanBridge,
  onOpenShop,
  onAddComboToCart,
  onOpenAiSettings,
  examples: _examples,
}: {
  requirements: ExtractedRequirements;
  restaurantCount: number;
  deliveryAddress: string;
  meituanLoggedIn?: boolean;
  tasteProfile: TasteProfile | null;
  userPreferences?: LaunchpadUserPreferences;
  opening: boolean;
  showcaseRefreshKey?: number;
  onRefreshLiveShops?: () => Promise<void> | void;
  isRefreshingLiveShops?: boolean;
  pendingReflectionOrder?: PendingReflectionPrompt | null;
  onOpenPendingReflection?: (orderId: string) => void;
  lastFavoriteMeal?: LastFavoriteMealShortcut | null;
  onOpenCart?: () => void;
  onOpen: (requirements: ExtractedRequirements) => void;
  onAsk: (message: string, overrideRequirements?: ExtractedRequirements) => void;
  onLaunchpadRequirementsChange?: (requirements: ExtractedRequirements) => void;
  onOpenAddress: () => void;
  onOpenQuiz: () => void;
  onOpenMarketplace: () => void;
  onOpenDiningRoom: () => void;
  onOpenMeituanBridge: () => void;
  onOpenShop?: (restaurantId: string, restaurantName: string, initialSpecItemId?: string) => void;
  onAddComboToCart?: (restaurant: Restaurant, items: MenuItem[]) => void;
  onOpenAiSettings?: () => void;
  examples: string[];
}) {
  const normalizedProfileBudget =
    typeof userPreferences?.budgetMax === 'number' &&
    Number.isFinite(userPreferences.budgetMax) &&
    userPreferences.budgetMax >= 10 &&
    userPreferences.budgetMax <= 50
      ? Math.round(userPreferences.budgetMax)
      : null;
  const derivedProfileMood = mapPreferenceSpiceToMood(userPreferences?.spiceLevel);

  const [budget, setBudget] = useState<number>(() => normalizedProfileBudget ?? 20);
  const [mood, setMood] = useState<'any' | 'spicy' | 'light'>(() => derivedProfileMood ?? 'any');
  const [showcaseMode, setShowcaseMode] = useState<HomeShowcaseMode>('value');
  const [showcase, setShowcase] = useState<HomeShowcaseResponse | null>(null);
  const [loadingShowcase, setLoadingShowcase] = useState(true);
  const [updatingShowcase, setUpdatingShowcase] = useState(false);
  const [showcaseError, setShowcaseError] = useState('');
  const [showcaseRetryNonce, setShowcaseRetryNonce] = useState(0);
  const [localRefreshingLive, setLocalRefreshingLive] = useState(false);
  const [justAddedKey, setJustAddedKey] = useState<string | null>(null);

  const addedTimerRef = useRef<number | null>(null);
  const hasLoadedOnceRef = useRef(false);
  const lastRetryNonceRef = useRef(0);
  const showcaseAbortRef = useRef<AbortController | null>(null);
  const showcaseCoalesceTimerRef = useRef<number | null>(null);
  const showcaseSectionRef = useRef<HTMLDivElement | null>(null);
  const userTouchedBudgetRef = useRef(false);
  const userTouchedMoodRef = useRef(false);
  const hasHover = useHasHover();
  const reduced = useReducedMotion();
  const { flyFromElement } = useFlyToBag();

  const [guideDismissed, setGuideDismissed] = useState(() => {
    try {
      return sessionStorage.getItem('linxiaodai:beginner-guide-dismissed') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!userTouchedBudgetRef.current && normalizedProfileBudget !== null) {
      setBudget(normalizedProfileBudget);
    }
  }, [normalizedProfileBudget]);

  useEffect(() => {
    if (!userTouchedMoodRef.current && derivedProfileMood !== null) {
      setMood(derivedProfileMood);
    }
  }, [derivedProfileMood]);

  useEffect(() => {
    return () => {
      if (addedTimerRef.current) window.clearTimeout(addedTimerRef.current);
      if (showcaseCoalesceTimerRef.current) {
        window.clearTimeout(showcaseCoalesceTimerRef.current);
      }
      showcaseAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (showcaseCoalesceTimerRef.current) {
      window.clearTimeout(showcaseCoalesceTimerRef.current);
      showcaseCoalesceTimerRef.current = null;
    }
    showcaseAbortRef.current?.abort();

    const isExplicitRetry = showcaseRetryNonce !== lastRetryNonceRef.current;
    lastRetryNonceRef.current = showcaseRetryNonce;
    const shouldImmediate = !hasLoadedOnceRef.current || isExplicitRetry;
    const coalesceDelay = shouldImmediate ? 0 : 80;

    if (!hasLoadedOnceRef.current || isExplicitRetry) {
      setLoadingShowcase(true);
    } else {
      setUpdatingShowcase(true);
    }
    setShowcaseError('');

    let disposed = false;
    const runFetch = () => {
      if (disposed) return;
      const controller = new AbortController();
      showcaseAbortRef.current = controller;
      fetchHomeShowcaseWithAbort(6, budget, showcaseMode, controller.signal)
        .then(data => {
          if (disposed || controller.signal.aborted) return;
          hasLoadedOnceRef.current = true;
          setShowcase(data);
          setShowcaseError('');
        })
        .catch(reason => {
          if (
            disposed ||
            controller.signal.aborted ||
            (reason instanceof Error && reason.name === 'AbortError')
          ) {
            return;
          }
          hasLoadedOnceRef.current = true;
          setShowcaseError(
            reason instanceof Error ? reason.message : '精选热菜加载失败，请检查网络后重试',
          );
        })
        .finally(() => {
          if (!disposed && showcaseAbortRef.current === controller) {
            setLoadingShowcase(false);
            setUpdatingShowcase(false);
          }
        });
    };

    if (coalesceDelay === 0) {
      runFetch();
    } else {
      showcaseCoalesceTimerRef.current = window.setTimeout(runFetch, coalesceDelay);
    }

    return () => {
      disposed = true;
      if (showcaseCoalesceTimerRef.current) {
        window.clearTimeout(showcaseCoalesceTimerRef.current);
        showcaseCoalesceTimerRef.current = null;
      }
      showcaseAbortRef.current?.abort();
    };
  }, [showcaseRefreshKey, showcaseRetryNonce, meituanLoggedIn, deliveryAddress, budget, showcaseMode]);

  const dismissGuide = () => {
    setGuideDismissed(true);
    try {
      sessionStorage.setItem('linxiaodai:beginner-guide-dismissed', '1');
    } catch {
      // ignore storage errors
    }
  };

  const showBeginnerGuide = (!deliveryAddress || !meituanLoggedIn) && !guideDismissed;

  const profileAvoidItems = Array.from(
    new Set(
      [
        ...(userPreferences?.allergies ?? []),
        ...(userPreferences?.dislikedIngredients ?? []),
      ]
        .map(item => item.trim())
        .filter(Boolean),
    ),
  );
  const profileAvoidKey = profileAvoidItems.join('|');
  const mergedMustAvoid = Array.from(
    new Set([...(requirements.mustAvoid ?? []), ...profileAvoidItems]),
  );

  const resolvedSpiceLevel =
    mood === 'spicy'
      ? userPreferences?.spiceLevel === 'hot' || userPreferences?.spiceLevel === 'heavy'
        ? ('hot' as const)
        : ('medium' as const)
      : mood === 'light'
        ? ('none' as const)
        : requirements.spiceLevel;

  const boxRequirements: ExtractedRequirements = {
    ...requirements,
    budget: { min: 0, max: budget },
    budgetScope: 'delivered',
    ...(resolvedSpiceLevel ? { spiceLevel: resolvedSpiceLevel } : {}),
    ...(mergedMustAvoid.length > 0 ? { mustAvoid: mergedMustAvoid } : {}),
  };

  // 将首页当前选中的到手预算、口味与档案忌口同步给 ChatView，确保直接发消息或点快捷词均可继承
  useEffect(() => {
    const syncedAvoid = Array.from(
      new Set([
        ...(requirements.mustAvoid ?? []),
        ...(profileAvoidKey ? profileAvoidKey.split('|') : []),
      ]),
    );
    onLaunchpadRequirementsChange?.({
      ...requirements,
      budget: { min: 0, max: budget },
      budgetScope: 'delivered',
      ...(resolvedSpiceLevel ? { spiceLevel: resolvedSpiceLevel } : {}),
      ...(syncedAvoid.length > 0 ? { mustAvoid: syncedAvoid } : {}),
    });
  }, [budget, resolvedSpiceLevel, profileAvoidKey, requirements, onLaunchpadRequirementsChange]);

  // 预算档位保持最多 4 枚胶囊：若档案预算在 10..50 且不在预设里，则替换掉最接近的一档并升序排列
  const budgetOptions: number[] = (() => {
    const base: number[] = [...BASE_BUDGET_PRESETS];
    if (normalizedProfileBudget === null || base.includes(normalizedProfileBudget)) {
      return base;
    }
    let replaceIdx = base.length - 1;
    let minDiff = Number.POSITIVE_INFINITY;
    base.forEach((preset, idx) => {
      const diff = Math.abs(preset - normalizedProfileBudget);
      if (diff <= minDiff) {
        minDiff = diff;
        replaceIdx = idx;
      }
    });
    base[replaceIdx] = normalizedProfileBudget;
    return base.sort((a, b) => a - b);
  })();

  const moment = getMealMoment();
  const localGreeting = getLocalBuddyGreeting();
  const greeting = showcase?.greeting || localGreeting;
  const couponBanner = showcase?.couponBanner ?? null;
  const expiringCoupon = couponBanner?.expiringSoon ?? null;
  const sprintCoupon =
    showcase?.sprintCoupon ?? couponBanner?.sprintTargetCoupon ?? expiringCoupon ?? null;
  const sprintThreshold = sprintCoupon?.threshold ?? 0;
  const sprintAmount = sprintCoupon?.amount ?? couponBanner?.maxAmount ?? 0;
  const sprintEstimatedMealPrice =
    sprintThreshold > 0 && sprintAmount > 0
      ? Math.max(1, Math.round(sprintThreshold - sprintAmount))
      : null;
  const hasCouponSprintOption = Boolean(
    isRealShowcaseCheck(showcase) && (sprintCoupon || (couponBanner && couponBanner.maxAmount > 0)),
  );
  const showcaseCards = showcase?.cards ?? [];
  const isLlmActive = showcase?.aiEngine === 'llm';
  const favoriteCuisine =
    tasteProfile?.favoriteCuisines[0] || userPreferences?.favoriteCuisines?.[0];
  const realShopCount = showcase
    ? showcase.cards.filter(card => card.isRealShop).length
    : 0;
  const isRealShowcase = Boolean(
    showcase?.isRealMode && (showcase.cards.length === 0 || realShopCount > 0),
  );
  const isAwaitingRealSync = Boolean(meituanLoggedIn && showcase !== null && !isRealShowcase);
  const refreshingLive = Boolean(isRefreshingLiveShops || localRefreshingLive);
  const hasInlineQuickPills = Boolean(pendingReflectionOrder || lastFavoriteMeal);

  const handleActivateCouponSprint = () => {
    setShowcaseMode('coupon_sprint');
    window.requestAnimationFrame(() => {
      showcaseSectionRef.current?.scrollIntoView({
        behavior: reduced ? 'auto' : 'smooth',
        block: 'nearest',
      });
    });
  };

  const handleRefreshLiveShopsClick = async () => {
    if (refreshingLive) return;
    if (onRefreshLiveShops) {
      setLocalRefreshingLive(true);
      try {
        await onRefreshLiveShops();
      } finally {
        setLocalRefreshingLive(false);
      }
      setShowcaseRetryNonce(n => n + 1);
    } else {
      onOpenMarketplace();
    }
  };

  const handleOpenShowcaseShop = (card: HomeShowcaseCard, initialSpecItemId?: string) => {
    if (onOpenShop) {
      onOpenShop(card.restaurant.id, card.restaurant.name, initialSpecItemId);
    } else {
      onOpenMarketplace();
    }
  };

  const handleAddShowcaseCard = (
    card: HomeShowcaseCard,
    cardKey: string,
    sourceEl: HTMLElement | null,
  ) => {
    const itemsToAdd =
      card.isCouponCombo && card.comboItems.length > 0 ? card.comboItems : [card.menuItem];
    const singleNeedsSpec = itemsToAdd.length === 1 && hasRequiredSpecs(itemsToAdd[0]);
    if (!singleNeedsSpec) {
      flyFromElement(sourceEl);
    }
    if (onAddComboToCart) {
      onAddComboToCart(card.restaurant, itemsToAdd);
    } else {
      handleOpenShowcaseShop(card, singleNeedsSpec ? itemsToAdd[0].id : undefined);
      return;
    }
    if (singleNeedsSpec) return;
    setJustAddedKey(cardKey);
    if (addedTimerRef.current) window.clearTimeout(addedTimerRef.current);
    addedTimerRef.current = window.setTimeout(() => {
      setJustAddedKey(prev => (prev === cardKey ? null : prev));
    }, 1500);
    if (navigator.vibrate) navigator.vibrate(10);
  };

  const quickPrompts = [
    {
      label: '¥15 内管饱',
      icon: Wallet,
      accent: 'text-emerald-700',
      prompt: `到手价 15 元以内帮我挑最管饱、最划算的${moment.meal}`,
    },
    {
      label: '¥20 内热销王',
      icon: Flame,
      accent: 'text-orange-700',
      prompt: `到手价 20 元以内销量最高、最省钱的${moment.meal}`,
    },
    {
      label: '帮我凑满神券',
      icon: TicketPercent,
      accent: 'text-rose-700',
      prompt: favoriteCuisine
        ? `想吃${favoriteCuisine}，帮我把账户里的神券凑满门槛，推荐一套券后最省的${moment.meal}`
        : `帮我把账户里能用的神券凑满门槛，推荐一套券后最省的${moment.meal}`,
    },
    {
      label: '30 分钟内最省',
      icon: Zap,
      accent: 'text-amber-700',
      prompt: `想吃${moment.meal}，30 分钟内送到、券后到手最省的真店`,
    },
  ];

  const handleFindBestDeal = () => {
    const moodLabel =
      mood === 'spicy' ? '，想吃点辣' : mood === 'light' ? '，想要清淡些' : '';
    const overrideRequirements: ExtractedRequirements = {
      ...boxRequirements,
      budget: { min: 0, max: budget },
      budgetScope: 'delivered',
      sortBy: 'value',
    };
    onAsk(
      `到手价 ${budget} 元以内${moodLabel}，帮我算上神券和满减挑附近最省钱、吃得饱的真店`,
      overrideRequirements,
    );
  };

  return (
    <motion.section
      variants={STAGGER_CONTAINER}
      initial="hidden"
      animate="visible"
      aria-labelledby="launch-title"
      aria-busy={opening}
      className="mx-auto w-full max-w-4xl space-y-2.5"
    >
      {/* 1. 顶部紧凑状态条：分时段开场白 + 临期神券急救行动胶囊 + AI微标 */}
      <div className="space-y-2">
        <motion.div
          variants={STAGGER_ITEM}
          className="flex flex-col gap-2 rounded-2xl border border-orange-200/70 bg-gradient-to-r from-white via-orange-50/40 to-amber-50/30 px-3 py-2 shadow-2xs backdrop-blur-sm sm:flex-row sm:items-center sm:justify-between sm:gap-2.5 sm:px-3.5"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div className="shrink-0">
              <BrandLogoMark size={30} />
            </div>

            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 sm:flex-nowrap">
              <span className="inline-flex shrink-0 items-center rounded-full bg-orange-100/90 px-2 py-0.5 text-[11px] font-extrabold whitespace-nowrap text-orange-800">
                {greeting.tag}
              </span>
              <p className="text-pretty line-clamp-1 text-xs font-semibold text-slate-800">
                {greeting.greeting}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => onOpenAiSettings?.()}
              disabled={!onOpenAiSettings}
              title={
                isLlmActive
                  ? `当前已接入 ${showcase?.aiModel || '大模型'}，点击调整 AI 配置`
                  : '点击接入 DeepSeek / 通义千问 / Gemini / Ollama 等真 AI 大脑'
              }
              className={`pressable hit-expand inline-flex min-h-[28px] items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold transition-colors disabled:cursor-default ${
                isLlmActive
                  ? 'bg-orange-50 text-orange-800 ring-1 ring-orange-200/80 hover:bg-orange-100'
                  : 'bg-white/95 text-slate-700 ring-1 ring-slate-900/10 hover:bg-orange-50/70 hover:text-orange-800'
              }`}
            >
              {isLlmActive ? (
                <Sparkles size={11} aria-hidden="true" className="shrink-0 text-orange-600" />
              ) : (
                <Cpu size={11} aria-hidden="true" className="shrink-0 text-slate-500" />
              )}
              <span className="max-w-[116px] truncate">
                {isLlmActive ? `真 AI · ${showcase?.aiModel || '已接入'}` : '配置 AI'}
              </span>
            </button>

            {expiringCoupon && isRealShowcase ? (
              <button
                type="button"
                onClick={handleActivateCouponSprint}
                className={`pressable hit-expand inline-flex min-h-[28px] items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-extrabold tabular-nums transition-colors ${
                  showcaseMode === 'coupon_sprint'
                    ? 'bg-rose-600 text-white shadow-2xs hover:bg-rose-700'
                    : 'bg-rose-50 text-rose-800 ring-1 ring-rose-300/90 hover:bg-rose-100'
                }`}
              >
                <Clock3
                  size={11}
                  aria-hidden="true"
                  className={showcaseMode === 'coupon_sprint' ? 'shrink-0 text-rose-100' : 'shrink-0 text-rose-600'}
                />
                <span className="whitespace-nowrap">
                  临期：满{formatMoney(expiringCoupon.threshold)}减{formatMoney(expiringCoupon.amount)}
                  {expiringCoupon.expireLabel ? ` ${expiringCoupon.expireLabel}` : ' 今晚到期'}
                </span>
                <span aria-hidden="true" className="opacity-55">
                  ·
                </span>
                <span className="whitespace-nowrap underline decoration-current/45 underline-offset-2">
                  {showcaseMode === 'coupon_sprint'
                    ? '已开卡点专场'
                    : sprintEstimatedMealPrice !== null
                      ? `卡点凑神券(¥${sprintEstimatedMealPrice}吃大餐)`
                      : '卡点凑神券'}
                </span>
              </button>
            ) : (
              <button
                type="button"
                disabled={isAwaitingRealSync && refreshingLive}
                onClick={() => {
                  if (isAwaitingRealSync) {
                    void handleRefreshLiveShopsClick();
                  } else if (meituanLoggedIn) {
                    onOpenMarketplace();
                  } else {
                    onOpenMeituanBridge();
                  }
                }}
                className={`pressable hit-expand inline-flex min-h-[28px] items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold transition-colors disabled:opacity-65 ${
                  isAwaitingRealSync
                    ? 'bg-amber-50 text-amber-950 ring-1 ring-amber-300/90 hover:bg-amber-100'
                    : couponBanner
                      ? 'bg-rose-50 text-rose-700 ring-1 ring-rose-200/90 hover:bg-rose-100'
                      : meituanLoggedIn && isRealShowcase
                        ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200/80 hover:bg-emerald-100'
                        : 'bg-amber-50 text-amber-950 ring-1 ring-amber-200/90 hover:bg-amber-100'
                }`}
              >
                {isAwaitingRealSync ? (
                  <>
                    <RefreshCw
                      size={11}
                      aria-hidden="true"
                      className={`shrink-0 text-amber-800 ${refreshingLive ? 'motion-safe:animate-spin' : ''}`}
                    />
                    <span>{refreshingLive ? '正在同步真店…' : '待同步真店'}</span>
                  </>
                ) : couponBanner ? (
                  <>
                    <TicketPercent size={11} aria-hidden="true" className="shrink-0 text-rose-600" />
                    <span className="tabular-nums">
                      {couponBanner.count}张神券·最高减¥{formatMoney(couponBanner.maxAmount)}
                    </span>
                  </>
                ) : meituanLoggedIn && isRealShowcase ? (
                  <>
                    <Store size={11} aria-hidden="true" className="shrink-0 text-emerald-700" />
                    <span className="tabular-nums">
                      附近真店 · {Math.max(realShopCount, restaurantCount)}家
                    </span>
                  </>
                ) : meituanLoggedIn ? (
                  <>
                    <Store size={11} aria-hidden="true" className="shrink-0 text-amber-800" />
                    <span>检测附近真店…</span>
                  </>
                ) : (
                  <>
                    <Link2 size={11} aria-hidden="true" className="shrink-0 text-amber-800" />
                    <span>连美团看真店</span>
                    <ArrowRight size={11} aria-hidden="true" />
                  </>
                )}
              </button>
            )}
          </div>
        </motion.div>

        {/* 真实单触发时才出现的紧凑内联胶囊条（合并 24h 打卡与老规矩再来一单，零演示单污染） */}
        <CollapsePresence show={hasInlineQuickPills}>
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {pendingReflectionOrder && (
              <button
                type="button"
                onClick={() => onOpenPendingReflection?.(pendingReflectionOrder.id)}
                className="pressable group inline-flex max-w-full min-h-[32px] items-center gap-1.5 rounded-full border border-orange-200/80 bg-gradient-to-r from-orange-50/90 via-amber-50/55 to-white px-3 py-1 text-xs font-semibold text-orange-950 shadow-2xs transition-colors hover:border-orange-300 hover:from-orange-100/80"
              >
                <Sparkles size={12} aria-hidden="true" className="shrink-0 text-orange-600" />
                <span className="truncate">
                  回味「{pendingReflectionOrder.itemTitle || pendingReflectionOrder.restaurantName}」
                </span>
                <span className="shrink-0 font-bold text-orange-700">3秒打卡</span>
                <ArrowRight
                  size={12}
                  aria-hidden="true"
                  className={`shrink-0 text-orange-700 ${
                    hasHover ? 'transition-transform group-hover:translate-x-0.5' : ''
                  }`}
                />
              </button>
            )}

            {lastFavoriteMeal && (
              <TactileButton
                type="button"
                onClick={lastFavoriteMeal.onReorder}
                className="inline-flex max-w-full min-h-[32px] items-center gap-1.5 rounded-full border border-orange-200/80 bg-white/95 px-3 py-1 text-xs font-bold text-orange-950 shadow-2xs transition-colors hover:border-orange-300 hover:bg-orange-50/70"
              >
                <RotateCcw size={12} aria-hidden="true" className="shrink-0 text-orange-700" />
                <span className="shrink-0 text-orange-700">老规矩再来一单</span>
                <span aria-hidden="true" className="text-orange-300">
                  ·
                </span>
                <span className="max-w-[180px] truncate font-semibold text-slate-800">
                  {lastFavoriteMeal.title}
                </span>
                <ArrowRight size={11} aria-hidden="true" className="shrink-0 text-orange-700" />
              </TactileButton>
            )}
          </div>
        </CollapsePresence>

        {/* 可平滑折叠的 2 步新手引导卡 */}
        <CollapsePresence show={showBeginnerGuide}>
          <div className="pt-1">
            <motion.div
              variants={STAGGER_ITEM}
              className="card-elevated rounded-2xl border-orange-200/80 bg-gradient-to-r from-orange-50/85 via-white to-amber-50/65 p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-orange-700 text-white">
                    <Compass size={13} aria-hidden="true" />
                  </span>
                  <strong className="text-xs font-extrabold text-slate-900">
                    2 步开启你附近的真实外卖与神券试算
                  </strong>
                </div>
                <button
                  type="button"
                  onClick={dismissGuide}
                  className="pressable rounded-full px-2.5 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  先逛演示门店
                </button>
              </div>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-900/[0.07] bg-white/95 px-3 py-1.5 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    {deliveryAddress ? (
                      <CheckCircle2
                        size={15}
                        aria-hidden="true"
                        className="shrink-0 text-emerald-700"
                      />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-orange-100 text-orange-800"
                      >
                        <MapPin size={11} aria-hidden="true" />
                      </span>
                    )}
                    <div className="min-w-0">
                      <strong className="block font-bold text-slate-900">1. 确认你在哪</strong>
                      <span className="block truncate text-slate-600">
                        {deliveryAddress || '定位后优先推荐你身边的店'}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenAddress}
                    className={`pressable shrink-0 rounded-full px-3 py-1 font-semibold transition-colors ${
                      deliveryAddress
                        ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        : 'bg-orange-700 text-white hover:bg-orange-800'
                    }`}
                  >
                    {deliveryAddress ? '修改' : '去定位'}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-900/[0.07] bg-white/95 px-3 py-1.5 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    {meituanLoggedIn ? (
                      <CheckCircle2
                        size={15}
                        aria-hidden="true"
                        className="shrink-0 text-emerald-700"
                      />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-900"
                      >
                        <Store size={11} aria-hidden="true" />
                      </span>
                    )}
                    <div className="min-w-0">
                      <strong className="block font-bold text-slate-900">2. 连接美团看附近真店</strong>
                      <span className="block truncate text-slate-600">
                        {meituanLoggedIn ? '已连接，可逛真实外卖与神券' : '登录一次即可同步附近真店与神券'}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenMeituanBridge}
                    className={`pressable shrink-0 rounded-full px-3 py-1 font-semibold transition-colors ${
                      meituanLoggedIn
                        ? 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                        : 'btn-meituan-soft font-bold'
                    }`}
                  >
                    {meituanLoggedIn ? '已连接' : '去连接'}
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        </CollapsePresence>
      </div>

      {/* 2. 上半区：精炼高质感省钱 Hero 主卡 + 紧凑 3 入口工具条 */}
      <div className="space-y-2.5">
        <motion.div variants={STAGGER_ITEM} data-tour="blindbox-card">
          <SpotlightCard className="card-elevated surface-porcelain-warm rounded-3xl p-4 sm:px-5 sm:py-4">
            <div className="flex flex-col gap-3">
              {/* 标题区：严防 390px 孤字/断词折行 */}
              <div className="space-y-1">
                <h2
                  id="launch-title"
                  className="display-heading text-[20px] font-extrabold leading-[1.24] text-slate-900 sm:text-[26px] sm:leading-[1.18]"
                >
                  <span className="inline-block">
                    {budget <= 22 ? '花十几块吃顿好的？' : `预算 ¥${budget} 内吃顿好的？`}
                  </span>{' '}
                  <span className="inline-block text-orange-700">交给小呆帮你算最省。</span>
                </h2>
                <p className="text-pretty text-xs leading-relaxed text-slate-600 sm:text-[13px]">
                  {couponBanner ? (
                    <>
                      自动叠上你手头 ¥{formatMoney(couponBanner.maxAmount)} 神券和门店满减，按
                      <strong className="whitespace-nowrap font-bold text-slate-800">
                        券后到手价
                      </strong>
                      翻出附近最划算的真店！
                    </>
                  ) : (
                    <>
                      按
                      <strong className="whitespace-nowrap font-bold text-slate-800">
                        券后到手价
                      </strong>
                      比全城门店满减与优惠，帮你在预算内挑出最香的一顿！
                    </>
                  )}
                </p>
              </div>

              {/* 预算 + 口味紧凑双栏（暖瓷分段槽，取消无图例小橙点） */}
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-700">到手预算（含配减券）</span>
                    {normalizedProfileBudget !== null && (
                      <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                        档案默认 ¥{normalizedProfileBudget}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-4 gap-1 rounded-2xl bg-[#EFECE6]/85 p-1">
                    {budgetOptions.map(value => {
                      const active = budget === value;
                      return (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            userTouchedBudgetRef.current = true;
                            setBudget(value);
                            if (showcaseMode === 'coupon_sprint') {
                              setShowcaseMode('value');
                            }
                          }}
                          className={`pressable relative z-10 flex min-h-[34px] items-center justify-center rounded-xl px-1 py-1 text-[11px] font-bold whitespace-nowrap tabular-nums transition-colors sm:text-xs ${
                            active ? 'text-slate-900' : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="launchpad-budget-pill"
                              transition={SPRING_SNAPPY}
                              className="absolute inset-0 -z-10 rounded-xl bg-white shadow-xs ring-1 ring-slate-900/[0.06]"
                            />
                          )}
                          <span>¥{value}内</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1">
                  <span className="block text-xs font-semibold text-slate-700">今日口味</span>
                  <div className="grid grid-cols-3 gap-1 rounded-2xl bg-[#EFECE6]/85 p-1">
                    {(
                      [
                        { key: 'any', label: '随意' },
                        { key: 'spicy', label: '来点辣' },
                        { key: 'light', label: '清淡些' },
                      ] as const
                    ).map(item => {
                      const active = mood === item.key;
                      return (
                        <button
                          key={item.key}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            userTouchedMoodRef.current = true;
                            setMood(item.key);
                          }}
                          className={`pressable relative z-10 min-h-[34px] rounded-xl py-1 text-xs font-bold whitespace-nowrap transition-colors ${
                            active ? 'text-slate-900' : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="launchpad-mood-pill"
                              transition={SPRING_SNAPPY}
                              className="absolute inset-0 -z-10 rounded-xl bg-white shadow-xs ring-1 ring-slate-900/[0.06]"
                            />
                          )}
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* 行动按钮行：双端并排完整露出 + 桌面同行内联信任短句（零冗余底栏） */}
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <TactileButton
                  type="button"
                  disabled={opening}
                  onClick={handleFindBestDeal}
                  className="btn-accent-primary flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-2xl px-4 py-2 text-[13px] font-bold whitespace-nowrap transition-[background,opacity,box-shadow] disabled:opacity-60 sm:flex-initial sm:min-w-[214px] sm:px-5 sm:text-sm"
                >
                  <TicketPercent size={16} aria-hidden="true" className="shrink-0" />
                  <span>帮我找今天最省的</span>
                  <ArrowRight size={15} aria-hidden="true" className="shrink-0" />
                </TactileButton>

                <TactileButton
                  type="button"
                  disabled={opening}
                  onClick={() => onOpen({ ...boxRequirements, budgetScope: 'delivered' })}
                  className="flex min-h-[42px] shrink-0 items-center justify-center gap-1.5 rounded-2xl border border-orange-200/90 bg-[#FFFDF9] px-3.5 py-2 text-[13px] font-bold whitespace-nowrap text-orange-800 shadow-2xs transition-colors hover:border-orange-300 hover:bg-orange-50/90 disabled:opacity-60 sm:px-4 sm:text-sm"
                >
                  <motion.span
                    aria-hidden="true"
                    animate={
                      opening && !reduced
                        ? { rotate: [-12, 12, -10, 10, -4, 0], scale: [1, 1.12, 0.96, 1.1, 1] }
                        : { rotate: 0, scale: 1 }
                    }
                    transition={
                      opening && !reduced
                        ? { duration: 0.6, repeat: Infinity, ease: 'easeInOut' }
                        : SPRING_SNAPPY
                    }
                    className="inline-flex shrink-0 text-orange-600"
                  >
                    <Gift size={15} aria-hidden="true" />
                  </motion.span>
                  <span>{opening ? '拆盒中…' : '拆个盲盒'}</span>
                </TactileButton>

                <span className="ml-auto hidden items-center gap-1.5 text-xs text-slate-500 md:inline-flex">
                  <ShieldCheck size={13} aria-hidden="true" className="shrink-0 text-emerald-700" />
                  <span>先筛在售高分店 · 下单前实时核价与过起送试算</span>
                </span>
              </div>

              {/* 暖心档案记忆条：仅当用户设置了过敏原或忌口时展示 */}
              {profileAvoidItems.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-orange-200/70 bg-orange-50/70 px-3 py-1 text-[11px] text-orange-950">
                  <Sparkles size={11} aria-hidden="true" className="shrink-0 text-orange-600" />
                  <span className="font-semibold">
                    已自动避开档案忌口：{profileAvoidItems.slice(0, 5).join('、')}
                    {profileAvoidItems.length > 5 ? ` 等 ${profileAvoidItems.length} 项` : ''}
                  </span>
                </div>
              )}
            </div>
          </SpotlightCard>
        </motion.div>

        {/* 轻巧 3 入口功能条：移动端垂直居中 3 宫格杜绝文字截断，桌面端横向紧凑单行 */}
        <motion.div
          variants={STAGGER_ITEM}
          data-tour="quick-entries"
          className="grid grid-cols-3 gap-2"
        >
          <TactileButton
            type="button"
            onClick={onOpenMarketplace}
            className="card-elevated hover-lift group flex flex-col items-center justify-center gap-1.5 rounded-2xl border-amber-200/80 bg-gradient-to-r from-amber-50/70 via-white to-white px-2 py-2.5 text-center sm:flex-row sm:justify-between sm:gap-2 sm:px-3.5 sm:py-2 sm:text-left"
          >
            <div className="flex min-w-0 flex-col items-center gap-1.5 sm:flex-row sm:gap-2">
              <span className="badge-meituan-soft flex h-8 w-8 shrink-0 items-center justify-center rounded-xl shadow-2xs">
                <MeituanBagIcon size={17} active />
              </span>
              <div className="min-w-0">
                <strong className="block whitespace-nowrap text-[11px] font-extrabold text-slate-900 sm:truncate sm:text-xs">
                  逛美团真店
                </strong>
                <small className="hidden truncate text-[11px] text-slate-600 sm:block">
                  券后十几块 · 自由凑券
                </small>
              </div>
            </div>
            <ArrowRight
              size={13}
              aria-hidden="true"
              className={`hidden shrink-0 text-amber-700 sm:block ${
                hasHover ? 'transition-transform group-hover:translate-x-0.5' : ''
              }`}
            />
          </TactileButton>

          <TactileButton
            type="button"
            onClick={onOpenQuiz}
            className="card-elevated hover-lift group flex flex-col items-center justify-center gap-1.5 rounded-2xl bg-gradient-to-r from-rose-50/65 via-white to-white px-2 py-2.5 text-center sm:flex-row sm:justify-between sm:gap-2 sm:px-3.5 sm:py-2 sm:text-left"
          >
            <div className="flex min-w-0 flex-col items-center gap-1.5 sm:flex-row sm:gap-2">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-700">
                <Sparkles size={16} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <strong className="block whitespace-nowrap text-[11px] font-extrabold text-slate-900 sm:truncate sm:text-xs">
                  食欲人格签
                </strong>
                <small className="hidden truncate text-[11px] text-slate-600 sm:block">
                  3 题测出今日吃饭签
                </small>
              </div>
            </div>
            <ArrowRight
              size={13}
              aria-hidden="true"
              className={`hidden shrink-0 text-rose-600 sm:block ${
                hasHover ? 'transition-transform group-hover:translate-x-0.5' : ''
              }`}
            />
          </TactileButton>

          <TactileButton
            type="button"
            onClick={onOpenDiningRoom}
            className="card-elevated hover-lift group flex flex-col items-center justify-center gap-1.5 rounded-2xl border-orange-200/70 bg-gradient-to-r from-orange-50/70 via-white to-white px-2 py-2.5 text-center sm:flex-row sm:justify-between sm:gap-2 sm:px-3.5 sm:py-2 sm:text-left"
          >
            <div className="flex min-w-0 flex-col items-center gap-1.5 sm:flex-row sm:gap-2">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-orange-100 text-orange-700">
                <DiningSquadIcon size={17} active />
              </span>
              <div className="min-w-0">
                <strong className="block whitespace-nowrap text-[11px] font-extrabold text-slate-900 sm:truncate sm:text-xs">
                  饭搭子投票
                </strong>
                <small className="hidden truncate text-[11px] text-slate-600 sm:block">
                  发口令拉好友实时票选
                </small>
              </div>
            </div>
            <ArrowRight
              size={13}
              aria-hidden="true"
              className={`hidden shrink-0 text-orange-600 sm:block ${
                hasHover ? 'transition-transform group-hover:translate-x-0.5' : ''
              }`}
            />
          </TactileButton>
        </motion.div>
      </div>

      {/* 3. 下半区核心主角：双模式实时省钱神价榜（1440×900 首屏完整露出第一排卡片） */}
      <motion.div ref={showcaseSectionRef} variants={STAGGER_ITEM} className="space-y-2.5 pt-0.5">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-xl text-white shadow-2xs ${
                showcaseMode === 'coupon_sprint'
                  ? 'bg-gradient-to-br from-rose-600 to-orange-500'
                  : 'bg-gradient-to-br from-orange-600 to-rose-500'
              }`}
            >
              {showcaseMode === 'coupon_sprint' ? (
                <TicketPercent size={15} aria-hidden="true" />
              ) : (
                <Flame size={15} aria-hidden="true" />
              )}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="display-heading text-[15px] font-extrabold text-slate-900 tabular-nums sm:text-base">
                  {showcaseMode === 'coupon_sprint'
                    ? sprintEstimatedMealPrice !== null
                      ? `神券卡点王炸 · ¥${sprintEstimatedMealPrice}起吃大餐`
                      : '神券卡点王炸 · 凑满大券吃大餐'
                    : isRealShowcase
                      ? `券后 ¥${budget} 内 · 今日最省真店榜`
                      : `¥${budget} 内精选美食（示例）`}
                </h3>
                {updatingShowcase ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 px-2 py-0.5 text-[11px] font-bold text-orange-800 ring-1 ring-orange-200/80">
                    <RefreshCw size={10} aria-hidden="true" className="motion-safe:animate-spin" />
                    <span>算价中…</span>
                  </span>
                ) : isRealShowcase ? (
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800 ring-1 ring-emerald-200/80">
                    {showcaseMode === 'coupon_sprint' && sprintCoupon
                      ? `满${formatMoney(sprintCoupon.threshold)}减${formatMoney(sprintCoupon.amount)}`
                      : '实时可点'}
                  </span>
                ) : isAwaitingRealSync ? (
                  <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-900 ring-1 ring-amber-300/80">
                    待同步附近真店
                  </span>
                ) : (
                  <span className="rounded-full bg-orange-50 px-2 py-0.5 text-[11px] font-bold text-orange-800 ring-1 ring-orange-200/80">
                    精选画报
                  </span>
                )}
              </div>
              <p className="hidden text-[11px] text-slate-600 sm:block">
                {isAwaitingRealSync
                  ? '已连美团，点右侧按钮立即拉取你当前定位附近的真实门店与神券'
                  : showcaseMode === 'coupon_sprint'
                    ? '专挑刚好卡满最大神券门槛且过起送价的整套大餐，绝不浪费临期券'
                    : '优先满足门店起送价、剔除隐形高打包费，按实际到手价排真店'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* 双模式极速 Tab：十几块直选 | 神券卡点王炸 */}
            {hasCouponSprintOption && (
              <div
                role="tablist"
                aria-label="今日省钱榜模式切换"
                className="inline-flex items-center gap-0.5 rounded-full bg-[#EFECE6]/90 p-0.5 ring-1 ring-slate-900/[0.06]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={showcaseMode === 'value'}
                  onClick={() => setShowcaseMode('value')}
                  className={`pressable rounded-full px-2.5 py-1 text-[11px] font-bold whitespace-nowrap transition-colors ${
                    showcaseMode === 'value'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  十几块直选
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={showcaseMode === 'coupon_sprint'}
                  onClick={() => setShowcaseMode('coupon_sprint')}
                  className={`pressable inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold whitespace-nowrap transition-colors ${
                    showcaseMode === 'coupon_sprint'
                      ? 'bg-gradient-to-r from-rose-600 to-orange-600 text-white shadow-2xs'
                      : 'text-rose-700 hover:bg-rose-50/80'
                  }`}
                >
                  <TicketPercent size={11} aria-hidden="true" className="shrink-0" />
                  <span>神券卡点王炸</span>
                  {expiringCoupon && showcaseMode !== 'coupon_sprint' && (
                    <span className="rounded-full bg-rose-100 px-1.5 py-0 text-[10px] font-extrabold text-rose-700">
                      临期
                    </span>
                  )}
                </button>
              </div>
            )}

            {isAwaitingRealSync ? (
              <TactileButton
                type="button"
                disabled={refreshingLive}
                onClick={() => void handleRefreshLiveShopsClick()}
                className="btn-accent-primary hit-expand inline-flex min-h-[32px] items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold text-white shadow-xs transition-opacity disabled:opacity-65"
              >
                <RefreshCw
                  size={12}
                  aria-hidden="true"
                  className={refreshingLive ? 'motion-safe:animate-spin' : ''}
                />
                <span>{refreshingLive ? '同步中…' : '立即同步真店'}</span>
              </TactileButton>
            ) : (
              <button
                type="button"
                onClick={onOpenMarketplace}
                className="pressable hit-expand inline-flex min-h-[30px] items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-bold text-orange-700 ring-1 ring-orange-200/80 transition-colors hover:bg-orange-50"
              >
                <span>{isRealShowcase ? '看全部真店' : '去逛好店'}</span>
                <ArrowRight size={12} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {loadingShowcase && showcaseCards.length === 0 ? (
          <ShowcaseSkeletonGrid />
        ) : showcaseCards.length > 0 ? (
          <div
            className={`grid grid-cols-1 gap-3 transition-opacity duration-200 sm:grid-cols-2 lg:grid-cols-3 ${
              updatingShowcase ? 'opacity-65' : 'opacity-100'
            }`}
          >
            {showcaseCards.map((card, idx) => {
              const cardKey = `${card.restaurant.id}-${card.menuItem.id}-${idx}`;
              const isAdded = justAddedKey === cardKey;
              const hasSavings =
                card.savings > 0 && card.originalPrice > card.estimatedAfterCoupon;
              const isBigCouponDeal = card.couponDiscount > 0;
              const companionNames = card.isCouponCombo
                ? card.comboItems
                    .slice(1)
                    .map(it => it.name)
                    .join(' + ')
                : '';
              const meetsMinOrder = card.meetsMinOrder !== false;
              const minOrderGap = card.minOrderGap ?? 0;
              const showMinOrderGap = !meetsMinOrder && minOrderGap > 0.01;
              const extraFeeTotal =
                typeof card.extraFeeTotal === 'number'
                  ? card.extraFeeTotal
                  : Number(
                      ((card.boxFee ?? 0) + (card.deliveryFee ?? card.restaurant.deliveryFee ?? 0)).toFixed(2),
                    );
              const feeLevel = card.feeTag?.level ?? 'normal';
              const comboMeta = getComboBadgeMeta(card.comboReason, card.isCouponSprint);
              const mergedLine = card.isCouponCombo && companionNames
                ? `配好「${companionNames}」· ${comboMeta.goal}${card.savings > 0 ? `省 ¥${formatMoney(card.savings)}` : ''}`
                : card.buddyLine;

              return (
                <article
                  key={cardKey}
                  className="card-elevated hover-lift group flex flex-col overflow-hidden rounded-3xl bg-white"
                >
                  {/* 顶部 16:9 美食大图（点击直达门店全菜单） */}
                  <button
                    type="button"
                    onClick={() => handleOpenShowcaseShop(card)}
                    aria-label={`进店查看 ${card.restaurant.name} 的 ${card.menuItem.name}`}
                    className="relative aspect-[16/9] w-full overflow-hidden bg-orange-50/60 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-orange-600"
                  >
                    <div
                      className={`h-full w-full ${
                        hasHover && !reduced
                          ? 'transition-transform duration-300 ease-[var(--ease-out-expo)] group-hover:scale-[1.04]'
                          : ''
                      }`}
                    >
                      <DishImage
                        src={card.menuItem.imageUrl || card.restaurant.imageUrl}
                        alt={card.menuItem.name}
                        category={card.menuItem.category || card.restaurant.categories[0] || '主食'}
                        iconSize={34}
                        priority={idx < 3}
                        className="h-full w-full"
                      />
                    </div>

                    {/* 底部渐暗蒙层，保证门店胶囊清晰可读 */}
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[#1C1917]/75 via-[#1C1917]/25 to-transparent"
                    />

                    {/* 左上角悬浮贴纸：未达起送诚实提示，否则展示神券/到手好价 */}
                    {showMinOrderGap ? (
                      <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-amber-50/95 px-2.5 py-0.5 text-[11px] font-extrabold text-amber-900 shadow-sm ring-1 ring-amber-300/90 tabular-nums">
                        <AlertCircle size={11} aria-hidden="true" className="shrink-0 text-amber-700" />
                        <span>还差 ¥{formatMoney(minOrderGap)} 起送</span>
                      </span>
                    ) : card.dealBadge ? (
                      <span
                        className={`absolute top-2 left-2 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-extrabold shadow-sm tabular-nums ${
                          isBigCouponDeal || card.isCouponSprint
                            ? 'bg-gradient-to-r from-orange-600 via-rose-600 to-orange-500 text-white'
                            : card.savings >= 4
                              ? 'badge-meituan-soft'
                              : 'btn-ink-warm backdrop-blur-sm'
                        }`}
                      >
                        {isBigCouponDeal || card.isCouponSprint ? (
                          <TicketPercent size={11} aria-hidden="true" className="shrink-0" />
                        ) : (
                          <Flame size={11} aria-hidden="true" className="shrink-0" />
                        )}
                        <span>{card.dealBadge}</span>
                      </span>
                    ) : null}

                    {/* 左下角半透明暖深褐圆角胶囊：门店名 + 评分 + 送达时长 */}
                    <div className="absolute right-2 bottom-2 left-2 flex items-center justify-between gap-2">
                      <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[#1C1917]/72 px-2.5 py-0.5 text-[11px] font-semibold text-white backdrop-blur-md">
                        <Store size={10} aria-hidden="true" className="shrink-0 text-amber-300" />
                        <span className="truncate">{card.restaurant.name}</span>
                        <span aria-hidden="true" className="text-white/40">
                          ·
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-0.5 text-amber-300 tabular-nums">
                          <Star size={10} aria-hidden="true" fill="currentColor" />
                          {Number(card.restaurant.rating || 4.8).toFixed(1)}
                        </span>
                        <span aria-hidden="true" className="text-white/40">
                          ·
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-0.5 text-white/90 tabular-nums">
                          <Clock3 size={10} aria-hidden="true" />
                          {card.restaurant.avgDeliveryTime || 30}分
                        </span>
                      </span>
                    </div>
                  </button>

                  {/* 卡片内容区（精炼高密不拥挤） */}
                  <div className="flex flex-1 flex-col justify-between gap-2 p-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleOpenShowcaseShop(card)}
                          className="min-w-0 text-left"
                        >
                          <h4 className="display-heading line-clamp-1 text-[14px] font-extrabold text-slate-900 transition-colors hover:text-orange-700">
                            {card.menuItem.name}
                          </h4>
                        </button>
                        {card.isCouponCombo && (
                          <span className="shrink-0 rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-extrabold whitespace-nowrap text-rose-700 ring-1 ring-rose-200/90">
                            {comboMeta.badge}
                          </span>
                        )}
                      </div>

                      {/* 起送诚实度 + 打包配送费微标行 */}
                      <div className="flex flex-wrap items-center gap-1 tabular-nums">
                        {showMinOrderGap ? (
                          <span className="inline-flex items-center gap-0.5 rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 ring-1 ring-amber-300/80">
                            <AlertCircle size={10} aria-hidden="true" className="shrink-0 text-amber-700" />
                            <span>还差 ¥{formatMoney(minOrderGap)} 起送</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-0.5 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 ring-1 ring-emerald-200/80">
                            <CheckCircle2 size={10} aria-hidden="true" className="shrink-0 text-emerald-600" />
                            <span>可直接下单</span>
                          </span>
                        )}

                        {feeLevel === 'honest' ? (
                          <span className="inline-flex items-center rounded-md bg-emerald-50/90 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 ring-1 ring-emerald-200/70">
                            免配低打包
                          </span>
                        ) : feeLevel === 'assassin' ? (
                          <span className="inline-flex items-center gap-0.5 rounded-md bg-amber-50/95 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 ring-1 ring-amber-300/85">
                            <AlertTriangle size={10} aria-hidden="true" className="shrink-0 text-amber-700" />
                            <span>打包+配送 ¥{formatMoney(extraFeeTotal)}</span>
                          </span>
                        ) : null}
                      </div>

                      {/* 合并后的一行搭子/损友点评（杜绝两行复读） */}
                      {mergedLine && (
                        <p className="line-clamp-1 flex items-center gap-1 rounded-lg bg-orange-50/60 px-2 py-1 text-[11px] font-medium text-slate-700">
                          <Sparkles
                            size={11}
                            aria-hidden="true"
                            className="shrink-0 text-orange-600"
                          />
                          <span className="truncate">{mergedLine}</span>
                        </p>
                      )}
                    </div>

                    {/* 底部强对比价格行：突出「券后约 ¥XX」与「立省 ¥XX」 */}
                    <div className="flex items-end justify-between gap-2 border-t border-slate-900/[0.06] pt-2">
                      <div className="min-w-0">
                        {hasSavings && (
                          <div className="mb-0.5 flex items-center gap-1 tabular-nums">
                            <span className="inline-flex items-center rounded-md bg-rose-50 px-1.5 py-0.5 text-[10px] font-extrabold text-rose-700 ring-1 ring-rose-200/90">
                              立省 ¥{formatMoney(card.savings)}
                            </span>
                            <del className="text-[11px] font-medium text-slate-500">
                              ¥{formatMoney(card.originalPrice)}
                            </del>
                          </div>
                        )}
                        <div className="flex items-baseline gap-1 text-orange-700">
                          <span className="text-[10px] font-extrabold text-rose-700">
                            {isBigCouponDeal || hasSavings ? '券后约' : '到手约'}
                          </span>
                          <strong className="text-lg leading-none font-black tracking-tight tabular-nums">
                            ¥{formatMoney(card.estimatedAfterCoupon || card.menuItem.price)}
                          </strong>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleOpenShowcaseShop(card)}
                          className="pressable hit-expand inline-flex min-h-[32px] items-center rounded-full border border-slate-900/10 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 transition-colors hover:border-orange-200 hover:bg-orange-50 hover:text-orange-800"
                        >
                          进店
                        </button>
                        <TactileButton
                          type="button"
                          aria-label={
                            card.isCouponCombo
                              ? `将${card.menuItem.name}神券绝配套餐加入购物袋`
                              : hasRequiredSpecs(card.menuItem)
                                ? `选择${card.menuItem.name}规格`
                                : `将${card.menuItem.name}加入购物袋`
                          }
                          onClick={event => {
                            event.stopPropagation();
                            handleAddShowcaseCard(card, cardKey, event.currentTarget);
                          }}
                          className={`hit-expand inline-flex min-h-[32px] items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold text-white shadow-xs transition-colors ${
                            isAdded
                              ? 'bg-emerald-700 hover:bg-emerald-800'
                              : 'btn-accent-primary'
                          }`}
                        >
                          {isAdded ? (
                            <>
                              <Check size={12} strokeWidth={2.6} aria-hidden="true" />
                              <span>已加</span>
                            </>
                          ) : (
                            <>
                              <Plus size={12} strokeWidth={2.6} aria-hidden="true" />
                              <span>
                                {card.isCouponCombo
                                  ? '加整套'
                                  : hasRequiredSpecs(card.menuItem)
                                    ? '选规格'
                                    : '加购'}
                              </span>
                            </>
                          )}
                        </TactileButton>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : showcaseError ? (
          <div
            role="alert"
            className="card-elevated flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200/80 bg-amber-50/75 px-4 py-3 text-xs text-amber-950"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <AlertCircle size={16} aria-hidden="true" className="shrink-0 text-amber-700" />
              <div className="min-w-0">
                <strong className="block font-bold text-slate-900">
                  今日精选热菜暂时没加载出来
                </strong>
                <span className="block text-slate-700">{showcaseError}</span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setShowcaseRetryNonce(n => n + 1)}
                className="btn-ink-warm pressable inline-flex min-h-[34px] items-center gap-1 rounded-full px-3.5 py-1.5 font-bold text-white transition-colors"
              >
                <RefreshCw size={12} aria-hidden="true" />
                <span>重试</span>
              </button>
              <button
                type="button"
                onClick={onOpenMarketplace}
                className="pressable inline-flex min-h-[34px] items-center gap-1 rounded-full border border-amber-300/80 bg-white px-3 py-1.5 font-bold text-amber-950 transition-colors hover:bg-amber-50"
              >
                <span>去逛好店</span>
                <ArrowRight size={12} aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : (
          <div className="card-elevated flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white/90 px-4 py-3 text-xs text-slate-600">
            <span>
              {showcaseMode === 'coupon_sprint'
                ? '当前附近暂无刚好卡满大额神券的套餐，可切回「十几块直选」或去逛全部附近真店。'
                : '当前暂未匹配到精选热菜，你可以点重试刷新，或先去站内逛店、直接告诉小呆想吃什么。'}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              {showcaseMode === 'coupon_sprint' && (
                <button
                  type="button"
                  onClick={() => setShowcaseMode('value')}
                  className="pressable inline-flex min-h-[32px] items-center gap-1 rounded-full bg-orange-50 px-3 py-1 font-bold text-orange-800 transition-colors hover:bg-orange-100"
                >
                  <span>切回十几块直选</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowcaseRetryNonce(n => n + 1)}
                className="pressable inline-flex min-h-[32px] items-center gap-1 rounded-full border border-slate-900/10 bg-white px-3 py-1 font-bold text-slate-700 transition-colors hover:bg-slate-50"
              >
                <RefreshCw size={12} aria-hidden="true" />
                <span>刷新</span>
              </button>
              <button
                type="button"
                onClick={onOpenMarketplace}
                className="pressable inline-flex min-h-[32px] items-center gap-1 rounded-full bg-orange-50 px-3 py-1 font-bold text-orange-800 transition-colors hover:bg-orange-100"
              >
                <span>逛附近好店</span>
                <ArrowRight size={12} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </motion.div>

      {/* 4. 底部精炼一行：4 枚快捷灵感词 */}
      <motion.div
        variants={STAGGER_ITEM}
        className="flex flex-wrap items-center gap-2 pt-0.5"
        aria-label="快捷灵感词"
      >
        <span className="text-xs font-bold text-slate-600">快捷灵感：</span>
        {quickPrompts.map(item => {
          const Icon = item.icon;
          return (
            <TactileButton
              key={item.label}
              type="button"
              onClick={() => onAsk(item.prompt, boxRequirements)}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-slate-900/10 bg-white/90 px-3 py-1 text-xs font-bold text-slate-800 shadow-2xs transition-colors hover:border-orange-300 hover:bg-orange-50 hover:text-orange-800"
            >
              <Icon size={12} aria-hidden="true" className={`shrink-0 ${item.accent}`} />
              <span>{item.label}</span>
            </TactileButton>
          );
        })}
      </motion.div>
    </motion.section>
  );
}

function isRealShowcaseCheck(showcase: HomeShowcaseResponse | null): boolean {
  if (!showcase) return false;
  return Boolean(
    showcase.isRealMode &&
      (showcase.cards.length === 0 || showcase.cards.some(card => card.isRealShop)),
  );
}
