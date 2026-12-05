import { type MouseEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertCircle,
  Clock3,
  Dice5,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Star,
  Store,
  TicketPercent,
  Utensils,
  X,
} from 'lucide-react';
import type {
  BlindBoxFortune,
  BlindBoxOpenResult,
  MenuItem,
  RecommendationResult,
  Restaurant,
} from '../../types';
import { formatMoney } from '../constants';
import { BlindBoxIllustration, BrandLogoMark, DishImage } from '../illustrations';
import { EXPO_OUT, SPRING_DELIGHT, SPRING_SMOOTH } from '../motion';
import { RollingNumber } from '../motionPrimitives';
import {
  lockBodyScroll,
  TactileButton,
  unlockBodyScroll,
  useEscapeStack,
  useFocusTrap,
} from '../primitives';

export interface BlindBoxRerollHint {
  cheaper?: boolean;
  changeCuisine?: boolean;
  fastOnly?: boolean;
}

export interface BlindBoxStageModalProps {
  open: boolean;
  loading: boolean;
  error: string;
  result: BlindBoxOpenResult | null;
  meituanLoggedIn?: boolean;
  onClose: () => void;
  onReroll: () => void;
  onRerollWithHint?: (hint: BlindBoxRerollHint) => void;
  onAddCombo: (restaurant: Restaurant, items: MenuItem[], sourceEl?: HTMLElement | null) => void;
  onOpenCart?: () => void;
  onOpenShop: (restaurantId: string, restaurantName: string) => void;
  onViewInChat: () => void;
  onRefreshLiveShops?: () => Promise<void> | void;
}

const SHAKING_LINES = [
  '正在翻你家附近真店，顺便把手头神券也算进去…',
  '避开评分拉胯和套路满减，锁定口碑热销狠货…',
  '正在摇今日食运签，顺手帮你配齐满券绝配套餐…',
  '热气腾腾的今日天选正在开盖，马上揭晓…',
] as const;

interface BurstParticle {
  id: number;
  x: number;
  y: number;
  scale: number;
  rotate: number;
  color: string;
  isStar: boolean;
  delay: number;
}

const BURST_PARTICLES: readonly BurstParticle[] = [
  { id: 0, x: -136, y: -64, scale: 1.15, rotate: -48, color: '#EA580C', isStar: true, delay: 0 },
  { id: 1, x: -96, y: -98, scale: 0.9, rotate: 35, color: '#F59E0B', isStar: false, delay: 0.03 },
  { id: 2, x: -54, y: -116, scale: 1.05, rotate: -22, color: '#FB7185', isStar: true, delay: 0.01 },
  { id: 3, x: -12, y: -124, scale: 0.85, rotate: 42, color: '#FBBF24', isStar: false, delay: 0.04 },
  { id: 4, x: 34, y: -120, scale: 1.18, rotate: -34, color: '#FB923C', isStar: true, delay: 0.02 },
  { id: 5, x: 82, y: -102, scale: 0.92, rotate: 54, color: '#F43F5E', isStar: false, delay: 0.05 },
  { id: 6, x: 128, y: -72, scale: 1.12, rotate: -60, color: '#D97706', isStar: true, delay: 0.01 },
  { id: 7, x: -148, y: -18, scale: 0.82, rotate: 28, color: '#FDBA74', isStar: false, delay: 0.06 },
  { id: 8, x: 148, y: -22, scale: 0.88, rotate: -40, color: '#F97316', isStar: false, delay: 0.04 },
  { id: 9, x: 6, y: -92, scale: 1.0, rotate: 18, color: '#FBBF24', isStar: true, delay: 0.03 },
];

type RarityTier = 'SSR' | 'SR' | 'R';

function resolveRarityTier(raw?: string): RarityTier {
  const upper = (raw || '').trim().toUpperCase();
  if (upper === 'SSR') return 'SSR';
  if (upper === 'SR') return 'SR';
  return 'R';
}

const RARITY_STYLES: Record<
  RarityTier,
  {
    badgeLabel: string;
    badgeBg: string;
    badgeText: string;
    tagBg: string;
    spotlight: string;
    ringColor: string;
    cardSurface: string;
    omenColor: string;
    fortuneLabelColor: string;
  }
> = {
  SSR: {
    badgeLabel: 'SSR · 神券暴击',
    badgeBg:
      'bg-gradient-to-r from-[#EA580C] via-[#F43F5E] to-[#F59E0B] shadow-[0_6px_16px_-6px_rgba(234,88,12,0.48)]',
    badgeText: 'text-white',
    tagBg: 'border-rose-200/85 bg-white/90 text-rose-700',
    spotlight:
      'radial-gradient(68% 58% at 50% -6%, rgba(251, 146, 60, 0.28), rgba(251, 113, 133, 0.14) 50%, transparent 78%)',
    ringColor: 'border-orange-200/85',
    cardSurface: 'bg-gradient-to-br from-orange-50/90 via-amber-50/70 to-white',
    omenColor: 'text-orange-950',
    fortuneLabelColor: 'text-rose-700',
  },
  SR: {
    badgeLabel: 'SR · 高分宝藏',
    badgeBg:
      'bg-gradient-to-r from-[#D97706] via-[#EA580C] to-[#F59E0B] shadow-[0_6px_16px_-6px_rgba(217,119,6,0.42)]',
    badgeText: 'text-white',
    tagBg: 'border-amber-200/90 bg-white/90 text-amber-800',
    spotlight:
      'radial-gradient(68% 58% at 50% -6%, rgba(245, 158, 11, 0.24), rgba(254, 215, 170, 0.16) 55%, transparent 78%)',
    ringColor: 'border-amber-200/85',
    cardSurface: 'bg-gradient-to-br from-amber-50/85 via-orange-50/60 to-white',
    omenColor: 'text-amber-950',
    fortuneLabelColor: 'text-amber-800',
  },
  R: {
    badgeLabel: 'R · 稳妥天菜',
    badgeBg:
      'bg-gradient-to-r from-[#C26D3A] via-[#D97706] to-[#B45309] shadow-[0_6px_16px_-6px_rgba(180,83,9,0.34)]',
    badgeText: 'text-white',
    tagBg: 'border-orange-200/80 bg-white/90 text-orange-800',
    spotlight:
      'radial-gradient(68% 58% at 50% -6%, rgba(251, 146, 60, 0.2), rgba(253, 230, 138, 0.14) 55%, transparent 78%)',
    ringColor: 'border-orange-200/75',
    cardSurface: 'bg-gradient-to-br from-[#FFF9F2] via-amber-50/60 to-white',
    omenColor: 'text-slate-900',
    fortuneLabelColor: 'text-orange-800',
  },
};

function buildFallbackFortune(rec: RecommendationResult): BlindBoxFortune {
  const couponDiscount = rec.pricing?.couponDiscount ?? 0;
  const totalSavings = rec.pricing?.savings ?? 0;
  if (couponDiscount > 0 || totalSavings >= 8) {
    return {
      rarity: 'SSR',
      rarityLabel: 'SSR · 神券暴击',
      omen: '今日宜薅大券，这单直接把性价比拉满',
      luckyTag: '神券天选',
      quip: `小呆帮你把 ${rec.restaurant.name} 翻出来了，算完优惠不吃真的亏。`,
    };
  }
  if ((rec.restaurant.rating || 0) >= 4.7) {
    return {
      rarity: 'SR',
      rarityLabel: 'SR · 高分宝藏',
      omen: '口碑护体，闭眼下单不踩雷',
      luckyTag: '高分稳赢',
      quip: `这家 ${rec.restaurant.name} 附近评价够硬，别再刷外卖刷到饿晕了。`,
    };
  }
  return {
    rarity: 'R',
    rarityLabel: 'R · 稳妥天菜',
    omen: '踏实热乎，刚刚好抚慰今天这顿胃',
    luckyTag: '今日稳选',
    quip: rec.reason || `今天直接锁定 ${rec.restaurant.name}，热乎送到手里。`,
  };
}

function resolveQuickPrice(rec: RecommendationResult): number {
  const pricing = rec.pricing;
  if (pricing) {
    if ((pricing.couponDiscount ?? 0) > 0 && typeof pricing.estimatedAfterCoupon === 'number') {
      return pricing.estimatedAfterCoupon;
    }
    if (typeof pricing.estimatedPayable === 'number') {
      return pricing.estimatedPayable;
    }
  }
  return roundMoney((rec.totalPrice ?? 0) + (rec.deliveryFee ?? 0));
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export function BlindBoxStageModal({
  open,
  loading,
  error,
  result,
  meituanLoggedIn = false,
  onClose,
  onReroll,
  onRerollWithHint,
  onAddCombo,
  onOpenCart,
  onOpenShop,
  onViewInChat,
  onRefreshLiveShops,
}: BlindBoxStageModalProps) {
  const modalRef = useRef<HTMLElement>(null);
  const autoCloseTimerRef = useRef<number | null>(null);
  const titleId = useId();
  const reduced = useReducedMotion();
  const [lineIndex, setLineIndex] = useState(0);
  const [selectedCandidateIndex, setSelectedCandidateIndex] = useState(0);
  const [addedToBag, setAddedToBag] = useState(false);
  const [refreshingLiveShops, setRefreshingLiveShops] = useState(false);

  const clearAutoCloseTimer = useCallback(() => {
    if (autoCloseTimerRef.current !== null) {
      window.clearTimeout(autoCloseTimerRef.current);
      autoCloseTimerRef.current = null;
    }
  }, []);

  useFocusTrap(modalRef, open);
  useEscapeStack(open, onClose);

  // 接入全局引用计数背景滚动锁，避免与外层抽屉/弹层互相覆盖
  useEffect(() => {
    if (!open) return;
    lockBodyScroll();
    return () => {
      unlockBodyScroll();
    };
  }, [open]);

  // 每次新开出盲盒结果或重新打开时默认聚焦主推荐方案
  useEffect(() => {
    setSelectedCandidateIndex(0);
  }, [result?.boxId, open]);

  // 重开盲盒、切换备选或关闭舞台时重置原地加购完成态与延时器
  useEffect(() => {
    clearAutoCloseTimer();
    setAddedToBag(false);
  }, [open, loading, result?.boxId, selectedCandidateIndex, clearAutoCloseTimer]);

  useEffect(() => () => clearAutoCloseTimer(), [clearAutoCloseTimer]);

  // 蓄力摇盒态轮播损友文案
  useEffect(() => {
    if (!open || !loading) {
      setLineIndex(0);
      return;
    }
    const timer = window.setInterval(() => {
      setLineIndex(prev => (prev + 1) % SHAKING_LINES.length);
    }, 1550);
    return () => window.clearInterval(timer);
  }, [open, loading]);

  const candidates = useMemo(() => {
    if (!result?.recommendation) return [] as RecommendationResult[];
    const extra = Array.isArray(result.alternatives)
      ? result.alternatives.filter(alt => Boolean(alt?.restaurant && alt?.menuItems?.length)).slice(0, 2)
      : [];
    return [result.recommendation, ...extra];
  }, [result]);

  const safeCandidateIndex =
    selectedCandidateIndex >= 0 && selectedCandidateIndex < candidates.length
      ? selectedCandidateIndex
      : 0;

  const revealView = useMemo(() => {
    const rec = candidates[safeCandidateIndex];
    if (!rec) return null;
    const items = rec.menuItems || [];
    const primaryItem = items[0] || null;
    if (!primaryItem) return null;

    const fortune =
      safeCandidateIndex === 0 && result?.fortune ? result.fortune : buildFallbackFortune(rec);
    const tier = resolveRarityTier(fortune.rarity);
    const rarityStyle = RARITY_STYLES[tier];

    const itemSubtotal =
      rec.pricing?.itemPrice ??
      rec.totalPrice ??
      roundMoney(items.reduce((sum, item) => sum + item.price, 0));
    const originalItemSubtotal =
      rec.pricing?.originalItemPrice ??
      roundMoney(items.reduce((sum, item) => sum + (item.originalPrice || item.price), 0));
    const deliveryFee = rec.pricing?.deliveryFee ?? rec.deliveryFee ?? 0;
    const boxFee = rec.pricing?.boxFee ?? 0;
    const promoDiscount = Math.max(0, rec.pricing?.promoDiscount ?? 0);
    const couponDiscount = Math.max(0, rec.pricing?.couponDiscount ?? 0);
    const estimatedPayable =
      rec.pricing?.estimatedPayable ??
      Math.max(0, roundMoney(itemSubtotal + deliveryFee + boxFee - promoDiscount));
    const hasCouponDiscount = couponDiscount > 0;
    const finalPrice = hasCouponDiscount
      ? (rec.pricing?.estimatedAfterCoupon ??
        Math.max(0, roundMoney(estimatedPayable - couponDiscount)))
      : estimatedPayable;
    const originalTotal = roundMoney(
      Math.max(originalItemSubtotal, itemSubtotal) + deliveryFee + boxFee,
    );
    const totalSavings = roundMoney(
      Math.max(
        rec.pricing?.savings ?? 0,
        originalTotal > finalPrice ? originalTotal - finalPrice : 0,
        promoDiscount + couponDiscount,
      ),
    );
    const isCombo = items.length > 1;
    const singleNeedsSpec =
      !isCombo &&
      Boolean(
        primaryItem.specs &&
          ((primaryItem.specs.skus && primaryItem.specs.skus.length > 1) ||
            (primaryItem.specs.attrs && primaryItem.specs.attrs.length > 0)),
      );
    const isRealShop =
      rec.restaurant.sourceType === 'live_real' || rec.dataStatus === 'synced';
    const extPricing = rec.pricing as
      | (NonNullable<RecommendationResult['pricing']> & {
          meetsMinOrder?: boolean;
          minOrderGap?: number;
          minOrderAmount?: number;
          extraFeeTotal?: number;
          extraFeeRatio?: number;
          feeTag?: { level: 'honest' | 'normal' | 'assassin'; label: string } | null;
          comboReason?: '' | 'min_order' | 'coupon' | 'min_order_and_coupon' | 'coupon_sprint';
        })
      | undefined;
    const minOrderAmount = extPricing?.minOrderAmount ?? rec.restaurant.minOrderAmount ?? 0;
    const minOrderGap =
      typeof extPricing?.minOrderGap === 'number'
        ? extPricing.minOrderGap
        : roundMoney(Math.max(0, minOrderAmount - itemSubtotal));
    const meetsMinOrder =
      typeof extPricing?.meetsMinOrder === 'boolean'
        ? extPricing.meetsMinOrder
        : minOrderGap <= 0.01;
    const extraFeeTotal =
      typeof extPricing?.extraFeeTotal === 'number'
        ? extPricing.extraFeeTotal
        : roundMoney(Math.max(0, boxFee) + Math.max(0, deliveryFee));
    const extraFeeRatio =
      typeof extPricing?.extraFeeRatio === 'number'
        ? extPricing.extraFeeRatio
        : itemSubtotal > 0
          ? extraFeeTotal / itemSubtotal
          : 0;
    const feeLevel: 'honest' | 'normal' | 'assassin' =
      extPricing?.feeTag?.level ||
      (deliveryFee === 0 && boxFee <= 1
        ? 'honest'
        : extraFeeTotal >= 5 || extraFeeRatio >= 0.3
          ? 'assassin'
          : 'normal');
    const feeTagLabel = extPricing?.feeTag?.label || '';
    const comboReason = extPricing?.comboReason || '';

    return {
      rec,
      items,
      primaryItem,
      fortune,
      tier,
      rarityStyle,
      deliveryFee,
      boxFee,
      promoDiscount,
      couponDiscount,
      hasCouponDiscount,
      finalPrice,
      originalTotal,
      totalSavings,
      isCombo,
      singleNeedsSpec,
      isRealShop,
      minOrderAmount,
      minOrderGap,
      meetsMinOrder,
      extraFeeTotal,
      feeLevel,
      feeTagLabel,
      comboReason,
      appliedCouponTitle: rec.pricing?.appliedCouponTitle || null,
      comboNote: rec.pricing?.comboNote || '',
    };
  }, [candidates, safeCandidateIndex, result?.fortune]);

  const stagePhase: 'loading' | 'error' | 'reveal' = loading
    ? 'loading'
    : error
      ? 'error'
      : revealView
        ? 'reveal'
        : 'loading';

  const spotlightGradient =
    stagePhase === 'reveal' && revealView
      ? revealView.rarityStyle.spotlight
      : stagePhase === 'error'
        ? 'radial-gradient(68% 56% at 50% -6%, rgba(251, 113, 133, 0.18), rgba(254, 215, 170, 0.12) 52%, transparent 76%)'
        : 'radial-gradient(68% 58% at 50% -6%, rgba(251, 146, 60, 0.24), rgba(254, 215, 170, 0.14) 55%, transparent 78%)';

  const handlePrimaryAdd = (event: MouseEvent<HTMLButtonElement>) => {
    if (!revealView) return;
    if (addedToBag) {
      clearAutoCloseTimer();
      onClose();
      onOpenCart?.();
      return;
    }
    onAddCombo(revealView.rec.restaurant, revealView.items, event.currentTarget);
    if (navigator.vibrate) navigator.vibrate([10, 26, 14]);
    // 单菜含必选规格时外层会立即打开门店规格面板，需让出舞台避免遮挡
    if (revealView.singleNeedsSpec) {
      onClose();
      return;
    }
    setAddedToBag(true);
    if (!onOpenCart) {
      clearAutoCloseTimer();
      autoCloseTimerRef.current = window.setTimeout(() => {
        autoCloseTimerRef.current = null;
        onClose();
      }, 900);
    }
  };

  const handleRerollClick = () => {
    clearAutoCloseTimer();
    setAddedToBag(false);
    onReroll();
  };

  const handleHintReroll = (hint: BlindBoxRerollHint) => {
    clearAutoCloseTimer();
    setAddedToBag(false);
    if (onRerollWithHint) {
      onRerollWithHint(hint);
    } else {
      onReroll();
    }
  };

  const handleRefreshLiveShops = async () => {
    if (refreshingLiveShops) return;
    clearAutoCloseTimer();
    setAddedToBag(false);
    if (!onRefreshLiveShops) {
      onReroll();
      return;
    }
    setRefreshingLiveShops(true);
    try {
      await onRefreshLiveShops();
    } finally {
      setRefreshingLiveShops(false);
    }
  };

  const handleOpenShopClick = () => {
    if (!revealView) return;
    clearAutoCloseTimer();
    onOpenShop(revealView.rec.restaurant.id, revealView.rec.restaurant.name);
    onClose();
  };

  const handleViewInChatClick = () => {
    clearAutoCloseTimer();
    onViewInChat();
    onClose();
  };

  const modalContent = (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-[72] flex items-end justify-center p-0 sm:items-center sm:p-4"
          onMouseDown={event => {
            if (event.target === event.currentTarget) onClose();
          }}
        >
          {/* 柔和明亮磨砂遮罩 */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0.01 : 0.2, ease: EXPO_OUT }}
            aria-hidden="true"
            onClick={onClose}
            className="fixed inset-0 bg-slate-900/32 backdrop-blur-[6px]"
          />

          {/* 奶油暖瓷日光大圆角盲盒礼盒舞台 */}
          <motion.section
            ref={modalRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.95, y: 18 }}
            animate={reduced ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 14 }}
            transition={reduced ? { duration: 0.01 } : SPRING_SMOOTH}
            className="relative z-10 flex max-h-[92dvh] w-full max-w-[496px] flex-col overflow-hidden rounded-t-[32px] border border-orange-200/80 bg-gradient-to-b from-[#FFFDF9] via-[#FFF9F2] to-[#FFFFFF] text-slate-900 shadow-[0_30px_80px_-20px_rgba(15,23,42,0.28),0_0_0_1px_rgba(255,255,255,0.9)_inset] outline-none sm:rounded-[32px]"
          >
            {/* 顶部温柔晨曦杏金径向柔光 */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-72 transition-opacity duration-300"
              style={{ background: spotlightGradient }}
            />
            {/* 极细顶沿暖金高光发丝线 */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-orange-300/65 to-transparent"
            />

            {/* 顶部暖瓷标题栏 */}
            <header className="relative z-20 flex shrink-0 items-center justify-between gap-3 px-4 pt-3.5 pb-1.5 sm:px-5 sm:pt-4">
              <div className="flex min-w-0 items-center gap-2.5">
                <BrandLogoMark size={30} />
                <div className="min-w-0">
                  <h2
                    id={titleId}
                    className="display-heading truncate text-sm font-extrabold tracking-tight text-slate-900"
                  >
                    林小呆 · 盲盒拆箱舞台
                  </h2>
                  <p className="truncate text-[11px] text-slate-600">
                    {stagePhase === 'loading'
                      ? '日光开箱台已就位 · 正在摇取今日食运'
                      : stagePhase === 'error'
                        ? '盲盒刚才卡了一下'
                        : revealView?.isRealShop
                          ? '已结合附近真实门店与可用神券开出'
                          : '今日灵感盲盒已揭晓'}
                  </p>
                </div>
              </div>

              <TactileButton
                type="button"
                aria-label="关闭盲盒舞台"
                onClick={onClose}
                className="hit-expand flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-900/10 bg-white/90 text-slate-600 shadow-2xs transition-colors hover:border-orange-200 hover:bg-orange-50 hover:text-orange-800"
              >
                <X size={17} aria-hidden="true" />
              </TactileButton>
            </header>

            {/* 舞台主体区域（中段可滚动，揭晓态底部主操作栏独立 shrink-0 吸底绝不截断） */}
            <div
              className={`relative z-10 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1.5 sm:px-5 ${
                stagePhase === 'reveal' && revealView
                  ? 'pb-3'
                  : 'pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-6'
              }`}
            >
              <AnimatePresence mode="wait" initial={false}>
                {/* 阶段 1：蓄力摇盒态 */}
                {stagePhase === 'loading' && (
                  <motion.div
                    key="stage-loading"
                    initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
                    transition={{ duration: reduced ? 0.01 : 0.2, ease: EXPO_OUT }}
                    className="flex flex-col items-center py-8 text-center sm:py-10"
                  >
                    {/* 柔和奶油金脉动光环 + 3D 暖瓷盲盒插画 */}
                    <div className="relative mb-7 flex h-44 w-44 items-center justify-center">
                      <motion.div
                        aria-hidden="true"
                        animate={
                          reduced
                            ? undefined
                            : { scale: [0.92, 1.1, 0.92], opacity: [0.42, 0.78, 0.42] }
                        }
                        transition={
                          reduced
                            ? undefined
                            : { duration: 1.5, repeat: Infinity, ease: 'easeInOut' }
                        }
                        className="absolute inset-2 rounded-full bg-gradient-to-tr from-orange-300/50 via-amber-200/65 to-rose-200/40 blur-2xl will-change-transform"
                      />
                      <motion.div
                        aria-hidden="true"
                        animate={
                          reduced
                            ? undefined
                            : { scale: [0.96, 1.07, 0.96], opacity: [0.5, 0.85, 0.5] }
                        }
                        transition={
                          reduced
                            ? undefined
                            : { duration: 1.2, repeat: Infinity, ease: 'easeInOut' }
                        }
                        className="absolute inset-4 rounded-full border border-orange-200/90 bg-white/60 shadow-[0_14px_34px_-16px_rgba(234,88,12,0.22)] will-change-transform"
                      />
                      <div className="relative z-10 scale-[1.28]">
                        <BlindBoxIllustration opening />
                      </div>
                    </div>

                    <span className="inline-flex items-center gap-1.5 rounded-full border border-orange-200/90 bg-orange-50/95 px-3.5 py-1 text-[11px] font-bold text-orange-800 shadow-2xs">
                      <Dice5
                        size={12}
                        aria-hidden="true"
                        className={reduced ? '' : 'motion-safe:animate-spin'}
                      />
                      <span>摇盒蓄力中</span>
                    </span>

                    <div className="mt-4 flex min-h-[3.25rem] max-w-sm items-center justify-center px-2">
                      <AnimatePresence mode="wait" initial={false}>
                        <motion.p
                          key={lineIndex}
                          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
                          transition={{ duration: reduced ? 0.01 : 0.22, ease: EXPO_OUT }}
                          className="text-pretty text-sm font-semibold leading-relaxed text-slate-800"
                        >
                          {SHAKING_LINES[lineIndex]}
                        </motion.p>
                      </AnimatePresence>
                    </div>

                    <TactileButton
                      type="button"
                      onClick={onClose}
                      className="mt-7 inline-flex min-h-[40px] items-center justify-center rounded-full border border-slate-900/10 bg-white/95 px-5 py-2 text-xs font-semibold text-slate-700 shadow-2xs transition-colors hover:border-orange-200 hover:bg-orange-50 hover:text-orange-800"
                    >
                      先取消，我自己逛逛
                    </TactileButton>
                  </motion.div>
                )}

                {/* 阶段 3：出错态 */}
                {stagePhase === 'error' && (
                  <motion.div
                    key="stage-error"
                    initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, y: -8 }}
                    transition={{ duration: reduced ? 0.01 : 0.2, ease: EXPO_OUT }}
                    className="flex flex-col items-center py-9 text-center"
                  >
                    <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-rose-200/90 bg-rose-50 text-rose-600 shadow-2xs">
                      <AlertCircle size={26} aria-hidden="true" />
                    </div>
                    <strong className="text-base font-extrabold text-slate-900">这盒暂时没摇开</strong>
                    <p className="text-pretty mt-2 max-w-xs text-xs leading-relaxed text-slate-600">
                      {error}
                    </p>
                    <div className="mt-6 flex w-full max-w-xs gap-2.5">
                      <TactileButton
                        type="button"
                        onClick={onReroll}
                        className="btn-accent-primary flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-2xl px-4 py-2.5 text-sm font-bold text-white"
                      >
                        <RotateCcw size={15} aria-hidden="true" />
                        <span>重试摇盒</span>
                      </TactileButton>
                      <TactileButton
                        type="button"
                        onClick={onClose}
                        className="inline-flex min-h-[44px] items-center justify-center rounded-2xl border border-slate-900/10 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 shadow-2xs transition-colors hover:border-orange-200 hover:bg-orange-50 hover:text-orange-800"
                      >
                        关闭
                      </TactileButton>
                    </div>
                  </motion.div>
                )}

                {/* 阶段 2：揭盖微粒绽放 & 暖瓷揭晓态 */}
                {stagePhase === 'reveal' && revealView && (
                  <motion.div
                    key={`stage-reveal-${result?.boxId || revealView.primaryItem.id}`}
                    initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 12 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.97 }}
                    transition={reduced ? { duration: 0.01 } : SPRING_DELIGHT}
                    className="relative space-y-2.5 pt-0.5"
                  >
                    {/* 10 颗轻量 GPU-only 星芒微粒（仅 transform + opacity，0.7s 一次性绽放） */}
                    {!reduced && (
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute top-16 left-1/2 z-30 h-0 w-0"
                      >
                        {BURST_PARTICLES.map(particle => (
                          <motion.span
                            key={particle.id}
                            initial={{ x: 0, y: 0, scale: 0.25, rotate: 0, opacity: 1 }}
                            animate={{
                              x: particle.x,
                              y: particle.y,
                              scale: [0.3, particle.scale, 0.2],
                              rotate: particle.rotate,
                              opacity: [1, 1, 0],
                            }}
                            transition={{
                              duration: 0.7,
                              delay: particle.delay,
                              ease: EXPO_OUT,
                            }}
                            className="absolute top-0 left-0 will-change-transform"
                          >
                            {particle.isStar ? (
                              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                                <path
                                  d="M7 0.5L8.55 5.45L13.5 7L8.55 8.55L7 13.5L5.45 8.55L0.5 7L5.45 5.45L7 0.5Z"
                                  fill={particle.color}
                                />
                              </svg>
                            ) : (
                              <span
                                className="block h-2 w-2 rounded-full"
                                style={{ backgroundColor: particle.color }}
                              />
                            )}
                          </motion.span>
                        ))}
                      </div>
                    )}

                    {/* 顶部稀有度食运签卡（暖瓷杏金渐变 + 今日食运 + 小呆损友评语） */}
                    <div
                      className={`rounded-[20px] border ${revealView.rarityStyle.ringColor} ${revealView.rarityStyle.cardSurface} px-3.5 py-2.5 shadow-[0_10px_24px_-16px_rgba(194,65,12,0.2)]`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-black tracking-wide ${revealView.rarityStyle.badgeBg} ${revealView.rarityStyle.badgeText}`}
                          >
                            <Sparkles size={11} aria-hidden="true" />
                            <span>{revealView.rarityStyle.badgeLabel}</span>
                          </span>
                          <span
                            className={`text-[11px] font-extrabold tracking-wide ${revealView.rarityStyle.fortuneLabelColor}`}
                          >
                            今日食运
                          </span>
                        </div>

                        {revealView.fortune.luckyTag && (
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold shadow-2xs ${revealView.rarityStyle.tagBg}`}
                          >
                            # {revealView.fortune.luckyTag}
                          </span>
                        )}
                      </div>

                      <p
                        className={`mt-1.5 text-[13px] font-extrabold leading-snug ${revealView.rarityStyle.omenColor}`}
                      >
                        「{revealView.fortune.omen}」
                      </p>

                      {revealView.fortune.quip && (
                        <p className="text-pretty mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-600">
                          {revealView.fortune.quip}
                        </p>
                      )}
                    </div>

                    {/* 核心美食主图大卡（纯白暖瓷食欲画报卡） */}
                    <article className="overflow-hidden rounded-[22px] border border-slate-900/[0.08] bg-white text-slate-900 shadow-sm">
                      {/* 顶部宽幅美食图 + 门店浮标 + 柔和暖珊瑚立省徽章 */}
                      <div className="relative h-28 w-full overflow-hidden bg-orange-50 sm:h-36">
                        <DishImage
                          src={revealView.primaryItem.imageUrl || revealView.rec.restaurant.imageUrl}
                          alt={revealView.primaryItem.name}
                          category={
                            revealView.primaryItem.category ||
                            revealView.rec.restaurant.categories[0] ||
                            '主食'
                          }
                          iconSize={36}
                          priority
                          className="h-full w-full"
                        />
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 z-[1] bg-gradient-to-t from-[#1C1917]/70 via-[#1C1917]/15 to-[#1C1917]/25"
                        />

                        {/* 顶部门店胶囊与柔和暖珊瑚立省贴纸（390px 窄屏严格留白防碰撞） */}
                        <div className="absolute inset-x-2.5 top-2.5 z-10 flex items-center justify-between gap-2">
                          <div className="flex min-w-0 max-w-[58%] items-center gap-1 rounded-full border border-white/20 bg-[#1C1917]/74 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur-md sm:max-w-[62%]">
                            <Store size={11} aria-hidden="true" className="shrink-0 text-amber-300" />
                            <span className="min-w-0 truncate">{revealView.rec.restaurant.name}</span>
                            <span className="inline-flex shrink-0 items-center gap-0.5 text-amber-300 tabular-nums">
                              <Star size={10} fill="currentColor" aria-hidden="true" />
                              {(revealView.rec.restaurant.rating || 4.7).toFixed(1)}
                            </span>
                            <span className="hidden shrink-0 items-center gap-0.5 text-orange-100 tabular-nums sm:inline-flex">
                              <Clock3 size={10} aria-hidden="true" />
                              {revealView.rec.estimatedDeliveryTime}分
                            </span>
                          </div>

                          {revealView.totalSavings > 0 ? (
                            <div className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-gradient-to-r from-[#EA580C] via-[#E11D48] to-[#F97316] px-2.5 py-1 text-[11px] font-extrabold text-white shadow-[0_6px_16px_-4px_rgba(225,29,72,0.38)] tabular-nums">
                              <TicketPercent size={11} aria-hidden="true" className="shrink-0" />
                              <span className="sm:hidden">
                                {revealView.hasCouponDiscount
                                  ? `神券省 ¥${formatMoney(revealView.totalSavings)}`
                                  : `省 ¥${formatMoney(revealView.totalSavings)}`}
                              </span>
                              <span className="hidden sm:inline">
                                {revealView.hasCouponDiscount
                                  ? `神券暴击 · 立省 ¥${formatMoney(revealView.totalSavings)}`
                                  : `立省 ¥${formatMoney(revealView.totalSavings)}`}
                              </span>
                            </div>
                          ) : (
                            <div className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-white/25 bg-[#1C1917]/68 px-2.5 py-1 text-[11px] font-bold text-amber-100 backdrop-blur-md">
                              <Sparkles size={11} aria-hidden="true" className="shrink-0" />
                              <span>{revealView.isRealShop ? '附近真店' : '小呆严选'}</span>
                            </div>
                          )}
                        </div>

                        {/* 左下角主菜标题叠层 */}
                        <div className="absolute right-3 bottom-2.5 left-3 z-10">
                          <h3 className="display-heading line-clamp-1 text-base font-extrabold text-white drop-shadow-sm sm:text-lg">
                            {revealView.isCombo
                              ? `${revealView.primaryItem.name} 等 ${revealView.items.length} 件绝配套餐`
                              : revealView.primaryItem.name}
                          </h3>
                        </div>
                      </div>

                      {/* 卡片内容区 */}
                      <div className="space-y-2.5 p-3 sm:p-3.5">
                        {/* 多菜满券绝配套餐明细 vs 单菜详情 */}
                        {revealView.isCombo ? (
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 rounded-full bg-orange-100/90 px-2.5 py-0.5 text-[11px] font-extrabold text-orange-800">
                                <Utensils size={11} aria-hidden="true" />
                                <span>
                                  {revealView.comboReason === 'coupon_sprint'
                                    ? '神券卡点王炸 · 自动配齐'
                                    : revealView.comboReason === 'min_order_and_coupon'
                                      ? '主菜 + 搭子 · 过起送兼吃满神券'
                                      : revealView.hasCouponDiscount
                                        ? '已自动配齐满券绝配套餐'
                                        : revealView.meetsMinOrder
                                          ? '主菜 + 搭子 · 刚好过起送'
                                          : '主菜 + 搭子组合'}
                                </span>
                              </span>
                              {revealView.comboNote && (
                                <span className="text-[11px] font-medium text-slate-600">
                                  {revealView.comboNote}
                                </span>
                              )}
                            </div>

                            <ul className="divide-y divide-slate-900/[0.06] rounded-2xl border border-slate-900/[0.06] bg-[#FAF7F2]/90 px-3 py-1">
                              {revealView.items.map((item, idx) => (
                                <li
                                  key={`${item.id}-${idx}`}
                                  className="flex items-center justify-between gap-2 py-1.5 text-xs"
                                >
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <span
                                      className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                                        idx === 0
                                          ? 'bg-orange-600 text-white'
                                          : 'badge-meituan-soft'
                                      }`}
                                    >
                                      {idx === 0 ? '主菜' : '凑单搭子'}
                                    </span>
                                    <span className="truncate font-semibold text-slate-800">
                                      {item.name}
                                    </span>
                                  </div>
                                  <span className="shrink-0 font-bold text-slate-700 tabular-nums">
                                    ¥{formatMoney(item.price)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            {revealView.primaryItem.description && (
                              <p className="text-pretty line-clamp-2 text-xs leading-relaxed text-slate-600">
                                {revealView.primaryItem.description}
                              </p>
                            )}
                            {revealView.primaryItem.tags.length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {revealView.primaryItem.tags.slice(0, 4).map(tag => (
                                  <span
                                    key={tag}
                                    className="rounded-full bg-orange-50 px-2 py-0.5 text-[11px] font-semibold text-orange-800 ring-1 ring-orange-200/70"
                                  >
                                    {tag}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        {/* 价格与省钱区 */}
                        <div className="rounded-2xl border border-orange-200/75 bg-gradient-to-r from-[#FFF7ED] via-[#FFFBEB]/85 to-[#FFF1F2]/50 px-3.5 py-3">
                          <div className="flex flex-wrap items-end justify-between gap-2">
                            <div>
                              <span className="block text-[11px] font-bold text-orange-900/80">
                                {revealView.hasCouponDiscount ? '券后约' : '预计到手'}
                              </span>
                              <div className="mt-0.5 flex items-baseline gap-2">
                                <RollingNumber
                                  value={formatMoney(revealView.finalPrice)}
                                  prefix="¥"
                                  className="text-2xl font-black tracking-tight text-orange-700"
                                />
                                {revealView.originalTotal > revealView.finalPrice + 0.01 && (
                                  <span className="text-xs font-medium text-slate-500 line-through tabular-nums">
                                    ¥{formatMoney(revealView.originalTotal)}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex flex-wrap justify-end gap-1.5 text-[11px] tabular-nums">
                              {revealView.couponDiscount > 0 && (
                                <span className="rounded-full bg-gradient-to-r from-orange-600 to-rose-500 px-2 py-0.5 font-bold text-white shadow-2xs">
                                  {revealView.appliedCouponTitle
                                    ? `${revealView.appliedCouponTitle} -¥${formatMoney(revealView.couponDiscount)}`
                                    : `神券 -¥${formatMoney(revealView.couponDiscount)}`}
                                </span>
                              )}
                              {revealView.promoDiscount > 0 && (
                                <span className="badge-meituan-soft rounded-full px-2 py-0.5 font-bold">
                                  满减 -¥{formatMoney(revealView.promoDiscount)}
                                </span>
                              )}
                              {revealView.meetsMinOrder ? (
                                <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-2 py-0.5 font-bold text-emerald-800 ring-1 ring-emerald-200/80">
                                  <span>可直接下单</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-50 px-2 py-0.5 font-bold text-amber-900 ring-1 ring-amber-300/80">
                                  <span>还差 ¥{formatMoney(revealView.minOrderGap)} 起送</span>
                                </span>
                              )}
                              {revealView.feeLevel === 'honest' ? (
                                <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50/90 px-2 py-0.5 font-bold text-emerald-800 ring-1 ring-emerald-200/80">
                                  <span>{revealView.feeTagLabel || '免配低打包'}</span>
                                </span>
                              ) : revealView.feeLevel === 'assassin' ? (
                                <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-50 px-2 py-0.5 font-bold text-amber-900 ring-1 ring-amber-300/80">
                                  <span>
                                    {revealView.feeTagLabel ||
                                      `打包+配送 ¥${formatMoney(revealView.extraFeeTotal)}`}
                                  </span>
                                </span>
                              ) : (
                                <span className="rounded-full bg-white/90 px-2 py-0.5 font-semibold text-slate-600 ring-1 ring-slate-900/8">
                                  {revealView.deliveryFee === 0
                                    ? revealView.boxFee > 0
                                      ? `免配 · 打包 ¥${formatMoney(revealView.boxFee)}`
                                      : '免配送费'
                                    : `配送 ¥${formatMoney(revealView.deliveryFee)}${
                                        revealView.boxFee > 0
                                          ? ` + 打包 ¥${formatMoney(revealView.boxFee)}`
                                          : ''
                                      }`}
                                </span>
                              )}
                            </div>
                          </div>

                          <p className="mt-2 flex items-center gap-1 text-[11px] text-slate-600">
                            <ShieldCheck
                              size={12}
                              aria-hidden="true"
                              className="shrink-0 text-emerald-700"
                            />
                            <span>实际用券在美团确认 · 绝不提前核销或代付</span>
                          </p>
                        </div>
                      </div>
                    </article>

                    {/* 底部备选方案零等待切换胶囊 */}
                    {candidates.length > 1 && (
                      <div
                        role="tablist"
                        aria-label="盲盒备选方案切换"
                        className="rounded-[20px] border border-orange-200/65 bg-white/85 p-2 shadow-2xs"
                      >
                        <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5 text-[11px]">
                          <span className="font-bold text-orange-900">
                            另外 {candidates.length - 1} 个备选 · 点选零等待切换
                          </span>
                          <span className="text-slate-500 tabular-nums">
                            {safeCandidateIndex + 1} / {candidates.length}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {candidates.map((cand, idx) => {
                            const active = idx === safeCandidateIndex;
                            const quickPrice = resolveQuickPrice(cand);
                            const hasAltCoupon = (cand.pricing?.couponDiscount ?? 0) > 0;
                            return (
                              <button
                                key={`${cand.restaurant.id}-${idx}`}
                                type="button"
                                role="tab"
                                aria-selected={active}
                                onClick={() => setSelectedCandidateIndex(idx)}
                                className={`pressable flex min-w-0 flex-col items-start rounded-xl border px-2 py-1.5 text-left transition-colors ${
                                  active
                                    ? 'border-orange-400 bg-gradient-to-br from-orange-50 to-amber-50 text-orange-950 shadow-2xs ring-1 ring-orange-200'
                                    : 'border-slate-900/[0.07] bg-[#FAF7F2] text-slate-700 hover:border-orange-200 hover:bg-orange-50/40 hover:text-slate-900'
                                }`}
                              >
                                <div className="flex w-full items-center justify-between gap-1 text-[10px]">
                                  <span
                                    className={`font-extrabold ${
                                      active ? 'text-orange-700' : 'text-slate-500'
                                    }`}
                                  >
                                    {idx === 0 ? '主揭晓' : `备选 ${idx}`}
                                  </span>
                                  <span
                                    className={`shrink-0 font-bold tabular-nums ${
                                      hasAltCoupon ? 'text-rose-600' : 'text-orange-700'
                                    }`}
                                  >
                                    ¥{formatMoney(quickPrice)}
                                  </span>
                                </div>
                                <span className="mt-0.5 w-full truncate text-[11px] font-bold">
                                  {cand.restaurant.name}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* 已连美团但回退演示店时的诚实衔接 */}
                    {meituanLoggedIn && !revealView.isRealShop && (
                      <div className="flex justify-center">
                        <button
                          type="button"
                          disabled={refreshingLiveShops}
                          onClick={() => void handleRefreshLiveShops()}
                          className="pressable inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-amber-200/90 bg-amber-50/85 px-3 py-1 text-[11px] font-semibold text-amber-900 transition-colors hover:border-amber-300 hover:bg-amber-100/80 disabled:opacity-60"
                        >
                          <RefreshCw
                            size={11}
                            aria-hidden="true"
                            className={`shrink-0 text-amber-700 ${
                              refreshingLiveShops ? 'motion-safe:animate-spin' : ''
                            }`}
                          />
                          <span>
                            {refreshingLiveShops
                              ? '正在同步附近真店并重拆…'
                              : '当前定位真店未就绪，点此同步真店重拆'}
                          </span>
                        </button>
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* 揭晓态独立吸底操作栏（shrink-0 固定可见，1440px 与 390px 首屏绝不截断！） */}
            {stagePhase === 'reveal' && revealView && (
              <footer className="relative z-20 shrink-0 space-y-2 border-t border-orange-900/[0.07] bg-[#FCFBF9]/96 px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-10px_28px_-16px_rgba(15,23,42,0.14)] backdrop-blur-md sm:px-5 sm:pb-3.5">
                <div className="grid grid-cols-2 gap-2">
                  <TactileButton
                    type="button"
                    onClick={handlePrimaryAdd}
                    className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-2xl px-3 py-2 text-xs font-extrabold text-white transition-colors sm:text-sm ${
                      addedToBag
                        ? 'border border-emerald-400/65 bg-gradient-to-r from-emerald-600 via-emerald-600 to-teal-600 shadow-[0_10px_24px_-10px_rgba(5,150,105,0.52)] hover:from-emerald-700 hover:to-teal-700'
                        : 'btn-accent-primary'
                    }`}
                  >
                    {addedToBag ? (
                      <span className="truncate">✓ 已入袋 · 去算神券 →</span>
                    ) : (
                      <>
                        <ShoppingBag size={15} aria-hidden="true" className="shrink-0" />
                        <span className="truncate">
                          {revealView.isCombo
                            ? '一键整套加购'
                            : revealView.singleNeedsSpec
                              ? '选规格加购'
                              : '立即加入购物袋'}
                        </span>
                      </>
                    )}
                  </TactileButton>

                  <TactileButton
                    type="button"
                    onClick={handleRerollClick}
                    className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-2xl border border-orange-200/90 bg-white px-3 py-2 text-xs font-bold text-orange-800 shadow-2xs transition-colors hover:border-orange-300 hover:bg-orange-50 sm:text-sm"
                  >
                    <Dice5 size={15} aria-hidden="true" className="shrink-0" />
                    <span className="truncate">再摇一盒</span>
                  </TactileButton>
                </div>

                {/* 紧凑微调重摇 + 进店 / 对话入口 */}
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                  <div
                    className="flex flex-wrap items-center gap-1"
                    aria-label="带微调条件重新摇盒"
                  >
                    {(
                      [
                        { key: 'cheaper', label: '再便宜点', hint: { cheaper: true } },
                        { key: 'changeCuisine', label: '换个品类', hint: { changeCuisine: true } },
                        { key: 'fastOnly', label: '30分内', hint: { fastOnly: true } },
                      ] as const
                    ).map(chip => (
                      <button
                        key={chip.key}
                        type="button"
                        onClick={() => handleHintReroll(chip.hint)}
                        className="pressable inline-flex min-h-[26px] items-center rounded-full border border-orange-200/85 bg-[#FFFBF5] px-2.5 py-0.5 text-[11px] font-bold text-orange-800 transition-colors hover:border-orange-300 hover:bg-orange-50"
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleOpenShopClick}
                      className="pressable inline-flex min-h-[26px] items-center gap-1 rounded-full px-2 py-0.5 font-semibold text-slate-600 transition-colors hover:bg-orange-50 hover:text-orange-800"
                    >
                      <Store size={12} aria-hidden="true" />
                      <span>进店</span>
                    </button>
                    <span aria-hidden="true" className="h-3 w-px bg-slate-900/12" />
                    <button
                      type="button"
                      onClick={handleViewInChatClick}
                      className="pressable inline-flex min-h-[26px] items-center gap-1 rounded-full px-2 py-0.5 font-semibold text-slate-600 transition-colors hover:bg-orange-50 hover:text-orange-800"
                    >
                      <MessageSquareText size={12} aria-hidden="true" />
                      <span>细看</span>
                    </button>
                  </div>
                </div>
              </footer>
            )}
          </motion.section>
        </div>
      )}
    </AnimatePresence>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
