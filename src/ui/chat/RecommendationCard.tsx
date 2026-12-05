import { type MouseEvent, Suspense, lazy, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  Bike,
  Bookmark,
  Check,
  CheckCircle2,
  Clock3,
  ExternalLink,
  Flame,
  Plus,
  RotateCcw,
  ShoppingBag,
  ShoppingCart,
  Sparkles,
  Star,
  Store,
  ThumbsDown,
  ThumbsUp,
  TicketPercent,
} from 'lucide-react';
import { api } from '../../api';
import type { MeituanOpenTarget, MenuItem, RecommendationResult } from '../../types';
import { formatMoney } from '../constants';
import { DishImage } from '../illustrations';
import { SPRING_DELIGHT, SPRING_SMOOTH, SPRING_SNAPPY, staggerDelay } from '../motion';
import { useFlyToBag } from '../motionPrimitives';
import { TactileButton } from '../primitives';

const LazyMeituanPreviewModal = lazy(() =>
  import('./MeituanPreviewModal').then(m => ({ default: m.MeituanPreviewModal })),
);

function itemHasRequiredSpecs(item: MenuItem): boolean {
  return Boolean(
    item.specs &&
      ((item.specs.skus && item.specs.skus.length > 1) ||
        (item.specs.attrs && item.specs.attrs.length > 0)),
  );
}

export function RecommendationCard({
  messageId,
  recommendation,
  rank,
  isSaved,
  savedMealId,
  highlighted = false,
  meituanLoggedIn,
  onRefreshLiveShops,
  onAdd,
  onAddAll,
  onSave,
  onUnsave,
  onOpenShop,
  onOpenRealMeituan,
  blindBoxId,
  onFeedback,
  onCardFeedback,
  onReopenBlindBox,
}: {
  messageId?: string;
  recommendation: RecommendationResult;
  rank: number;
  isSaved: boolean;
  savedMealId?: string;
  highlighted?: boolean;
  meituanLoggedIn?: boolean;
  onRefreshLiveShops?: () => void;
  onAdd: (recommendation: RecommendationResult, index?: number) => void;
  onAddAll?: (recommendation: RecommendationResult) => void;
  onSave: (recommendation: RecommendationResult) => Promise<void>;
  onUnsave?: (savedMealId: string) => Promise<void>;
  onOpenShop: (restaurantId: string, restaurantName: string, initialSpecItemId?: string) => void;
  onOpenRealMeituan?: (target: MeituanOpenTarget) => Promise<void> | void;
  blindBoxId?: string;
  onFeedback: (
    boxId: string,
    action: 'liked' | 'disliked' | 'reopened' | 'platform_opened',
  ) => void;
  onCardFeedback?: (
    recommendation: RecommendationResult,
    action: 'liked' | 'disliked',
  ) => Promise<void> | void;
  onReopenBlindBox?: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [justAdded, setJustAdded] = useState(false);
  const [justAddedItemIdx, setJustAddedItemIdx] = useState<number | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewEverOpened, setPreviewEverOpened] = useState(false);
  const [feedbackSent, setFeedbackSent] = useState<'liked' | 'disliked' | null>(null);
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const addedTimerRef = useRef<number | null>(null);
  const itemAddedTimerRef = useRef<number | null>(null);
  const reduced = useReducedMotion();
  const { flyFromElement } = useFlyToBag();

  const primaryItem = recommendation.menuItems[0];

  useEffect(() => {
    return () => {
      if (addedTimerRef.current) window.clearTimeout(addedTimerRef.current);
      if (itemAddedTimerRef.current) window.clearTimeout(itemAddedTimerRef.current);
    };
  }, []);

  if (!primaryItem) return null;

  const pricing = recommendation.pricing || {
    itemPrice: recommendation.totalPrice,
    originalItemPrice: recommendation.menuItems.reduce(
      (sum, item) => sum + (item.originalPrice || item.price),
      0,
    ),
    deliveryFee: recommendation.deliveryFee,
    boxFee: 0,
    promoDiscount: 0,
    couponDiscount: 0,
    appliedCouponTitle: null,
    estimatedPayable: recommendation.totalPrice + recommendation.deliveryFee,
    estimatedAfterCoupon: recommendation.totalPrice + recommendation.deliveryFee,
    isCouponCombo: false,
    comboNote: '',
    savings: recommendation.menuItems.reduce(
      (sum, item) => sum + Math.max(0, (item.originalPrice || item.price) - item.price),
      0,
    ),
    budgetScope: 'item' as const,
    matchedPrice: recommendation.totalPrice,
    disclaimer: '预计价格，下单前会再次校验',
  };

  const couponDiscount = pricing.couponDiscount ?? 0;
  const promoDiscount = pricing.promoDiscount ?? 0;
  const boxFee = pricing.boxFee ?? 0;
  const extraFeeTotal =
    typeof pricing.extraFeeTotal === 'number'
      ? pricing.extraFeeTotal
      : Number((boxFee + pricing.deliveryFee).toFixed(2));
  const meetsMinOrder = pricing.meetsMinOrder !== false;
  const minOrderGap = pricing.minOrderGap ?? 0;
  const showMinOrderGap = !meetsMinOrder && minOrderGap > 0.01;
  const feeLevel = pricing.feeTag?.level ?? 'normal';
  const comboReason = pricing.comboReason ?? '';
  const isCouponCombo = Boolean(pricing.isCouponCombo);
  const hasCouponDeal = isCouponCombo || couponDiscount > 0;
  const appliedCouponTitle = pricing.appliedCouponTitle || '美团神券';
  const estimatedAfterCoupon = pricing.estimatedAfterCoupon ?? pricing.estimatedPayable;
  const originalTotalWithFees = pricing.originalItemPrice + pricing.deliveryFee + boxFee;
  const strikePrice = Math.max(pricing.estimatedPayable, originalTotalWithFees);
  const hasStrikePrice = strikePrice > estimatedAfterCoupon + 0.005;
  const totalSavings = Math.max(
    pricing.savings || 0,
    Math.max(0, strikePrice - estimatedAfterCoupon),
  );
  const isMultiItem = recommendation.menuItems.length > 1;
  const comboHeaderLabel =
    comboReason === 'coupon_sprint' || pricing.isCouponSprint
      ? `主菜 + 搭子 · 神券卡点王炸${totalSavings > 0 ? `省 ¥${formatMoney(totalSavings)}` : ''}`
      : comboReason === 'min_order_and_coupon'
        ? `主菜 + 搭子 · 刚好过起送踩满券${totalSavings > 0 ? `省 ¥${formatMoney(totalSavings)}` : ''}`
        : comboReason === 'min_order'
          ? '主菜 + 搭子 · 刚好过起送价'
          : `神券绝配套餐 · 立省 ¥${formatMoney(totalSavings > 0 ? totalSavings : couponDiscount)}`;
  const bannerNote = (pricing.comboNote || recommendation.reason || '').trim();
  const showSeparateReason =
    Boolean(recommendation.reason?.trim()) &&
    (!hasCouponDeal || recommendation.reason.trim() !== bannerNote);

  const isLiveReal =
    recommendation.restaurant.sourceType === 'live_real' ||
    recommendation.dataStatus === 'synced';

  const freshness = recommendation.freshness || {
    status: isLiveReal ? ('recent' as const) : ('demo' as const),
    label: isLiveReal ? '实时信息' : '演示推荐',
    syncedAt: recommendation.syncedAt,
  };

  const toggleSave = async () => {
    if (saving) return;
    if (isSaved && savedMealId && onUnsave) {
      setSaving(true);
      try {
        await onUnsave(savedMealId);
      } finally {
        setSaving(false);
      }
      return;
    }
    if (isSaved) return;
    setSaving(true);
    try {
      await onSave(recommendation);
    } finally {
      setSaving(false);
    }
  };

  const singlePrimaryNeedsSpec = !isMultiItem && itemHasRequiredSpecs(primaryItem);

  const handlePrimaryCta = (event: MouseEvent<HTMLButtonElement>) => {
    if (!singlePrimaryNeedsSpec) {
      flyFromElement(event.currentTarget);
    }
    if (isMultiItem) {
      if (onAddAll) {
        onAddAll(recommendation);
      } else {
        recommendation.menuItems.forEach((_, idx) => onAdd(recommendation, idx));
      }
    } else {
      onAdd(recommendation, 0);
    }
    if (singlePrimaryNeedsSpec) return;
    setJustAdded(true);
    if (addedTimerRef.current) window.clearTimeout(addedTimerRef.current);
    addedTimerRef.current = window.setTimeout(() => setJustAdded(false), 1800);
    if (navigator.vibrate) navigator.vibrate(10);
  };

  const handleSingleItemAdd = (event: MouseEvent<HTMLButtonElement>, index: number) => {
    const targetItem = recommendation.menuItems[index];
    const needsSpec = Boolean(targetItem && itemHasRequiredSpecs(targetItem));
    if (!needsSpec) {
      flyFromElement(event.currentTarget);
    }
    onAdd(recommendation, index);
    if (needsSpec) return;
    setJustAddedItemIdx(index);
    if (itemAddedTimerRef.current) window.clearTimeout(itemAddedTimerRef.current);
    itemAddedTimerRef.current = window.setTimeout(() => {
      setJustAddedItemIdx(prev => (prev === index ? null : prev));
    }, 1400);
    if (navigator.vibrate) navigator.vibrate(8);
  };

  const handleRegularCardFeedback = async (action: 'liked' | 'disliked') => {
    if (submittingFeedback || feedbackSent === action) return;
    setSubmittingFeedback(true);
    setFeedbackSent(action);
    try {
      if (onCardFeedback) {
        await onCardFeedback(recommendation, action);
      } else {
        await api.recommendationFeedback({
          restaurantId: recommendation.restaurant.id,
          menuItemId: primaryItem.id,
          action,
        });
      }
    } catch {
      setFeedbackSent(null);
    } finally {
      setSubmittingFeedback(false);
    }
  };

  const cardDomId = messageId
    ? `recommendation-${messageId}-${recommendation.restaurant.id}`
    : `recommendation-${recommendation.restaurant.id}`;
  const isBlindBoxReveal = Boolean(blindBoxId);
  const entranceDelay = staggerDelay(rank, 4, 0.03);

  // 统一价格口径：所有推荐卡主加购按钮一律按预计到手价展示（与左侧价格基准严格一致）
  const ctaDisplayPrice = hasCouponDeal ? estimatedAfterCoupon : pricing.estimatedPayable;
  const ctaPricePrefix = hasCouponDeal ? '券后' : '到手';

  return (
    <motion.article
      id={cardDomId}
      initial={
        reduced
          ? { opacity: 0 }
          : isBlindBoxReveal
            ? { opacity: 0, y: 14, scale: 0.95 }
            : { opacity: 0, y: 12 }
      }
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={
        reduced
          ? { duration: 0.01 }
          : isBlindBoxReveal
            ? { ...SPRING_DELIGHT, delay: entranceDelay }
            : { ...SPRING_SMOOTH, delay: entranceDelay }
      }
      className={`card-elevated overflow-hidden rounded-3xl p-5 transition-[box-shadow,border-color] duration-300 ease-[var(--ease-out-expo)] ${
        hasCouponDeal ? 'border-orange-200/90' : ''
      } ${
        highlighted
          ? 'ring-2 ring-orange-500/75 shadow-[0_0_0_6px_rgba(234,88,12,0.12)]'
          : ''
      }`}
    >
      {/* 顶部神券绝配套餐 / 叠券立减 爽感头带 */}
      {hasCouponDeal && (
        <div className="promo-unlock-shimmer -mx-5 -mt-5 mb-4 border-b border-orange-200/80 bg-gradient-to-r from-orange-600/[0.11] via-rose-500/[0.08] to-amber-500/[0.1] px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-orange-600 via-rose-600 to-orange-500 px-2.5 py-0.5 text-[11px] font-extrabold text-white shadow-2xs tabular-nums">
              <TicketPercent size={12} aria-hidden="true" className="shrink-0" />
              <span>
                {isCouponCombo
                  ? comboHeaderLabel
                  : `叠你的「${appliedCouponTitle}」立减 ¥${formatMoney(couponDiscount)}`}
              </span>
            </span>
            {isCouponCombo && pricing.appliedCouponTitle && (
              <span className="rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-bold text-rose-700 ring-1 ring-rose-200/80">
                已叠「{pricing.appliedCouponTitle}」
              </span>
            )}
          </div>
          {bannerNote && (
            <p className="text-pretty mt-1.5 flex items-start gap-1.5 text-xs font-medium leading-relaxed text-slate-800">
              <Sparkles
                size={13}
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-orange-700"
              />
              <span>{bannerNote}</span>
            </p>
          )}
        </div>
      )}

      {/* Top: Dish Photo + Store Info + Save */}
      <header className="flex items-start gap-4">
        <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-2xl border border-slate-900/[0.08] sm:h-26 sm:w-26">
          <DishImage
            src={primaryItem.imageUrl}
            alt={primaryItem.name}
            category={primaryItem.category}
            iconSize={30}
            priority={rank === 0}
          />
          <span className="absolute top-1.5 left-1.5 rounded-lg bg-white/95 px-2 py-0.5 text-[11px] font-extrabold text-orange-700 shadow-xs ring-1 ring-orange-200/80 tabular-nums">
            {rank === 0 ? '首选' : `#${rank + 1}`}
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1 font-bold text-slate-800">
              <Store size={13} aria-hidden="true" className="text-orange-700" />
              {recommendation.restaurant.name}
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                isLiveReal
                  ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                  : 'bg-slate-100 text-slate-700'
              }`}
            >
              {isLiveReal ? '附近真店' : '演示推荐'}
            </span>
            {meituanLoggedIn &&
              !isLiveReal &&
              (onRefreshLiveShops ? (
                <button
                  type="button"
                  onClick={() => onRefreshLiveShops()}
                  className="pressable inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-200/90 transition-colors hover:bg-amber-100"
                >
                  <RotateCcw size={10} aria-hidden="true" className="shrink-0" />
                  <span>点此同步真店重推</span>
                </button>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50/85 px-2 py-0.5 text-[11px] font-medium text-amber-900 ring-1 ring-amber-200/75">
                  同步真店后可重推
                </span>
              ))}
          </div>

          <h3 className="display-heading mt-1 text-lg font-extrabold text-slate-900">
            {primaryItem.name}
            {isMultiItem && (
              <span className="ml-2 inline-flex align-middle rounded-full bg-orange-100/90 px-2 py-0.5 text-[11px] font-extrabold text-orange-800">
                +{recommendation.menuItems.length - 1} 凑单搭子
              </span>
            )}
          </h3>

          <p className="text-pretty mt-1 line-clamp-2 text-xs leading-relaxed text-slate-600">
            {primaryItem.description || recommendation.restaurant.description}
          </p>

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {primaryItem.tags.slice(0, 3).map(tag => (
              <span
                key={tag}
                className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700"
              >
                {tag}
              </span>
            ))}
          </div>
        </div>

        <TactileButton
          type="button"
          aria-label={
            isSaved
              ? savedMealId && onUnsave
                ? `取消收藏${primaryItem.name}`
                : `${primaryItem.name}已收藏`
              : `收藏${primaryItem.name}`
          }
          title={isSaved && savedMealId && onUnsave ? '点击取消收藏' : undefined}
          aria-pressed={isSaved}
          disabled={saving || (isSaved && !(savedMealId && onUnsave))}
          onClick={toggleSave}
          className={`hit-expand flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
            isSaved
              ? 'border-orange-200 bg-orange-50 text-orange-700 hover:border-orange-300 hover:bg-orange-100/80'
              : 'border-slate-900/10 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <motion.span
            key={isSaved ? 'saved' : 'unsaved'}
            initial={isSaved && !reduced ? { scale: 0.6 } : false}
            animate={{ scale: 1 }}
            transition={reduced ? { duration: 0.01 } : SPRING_DELIGHT}
            className="inline-flex shrink-0"
          >
            <Bookmark size={14} aria-hidden="true" fill={isSaved ? 'currentColor' : 'none'} />
          </motion.span>
          <span className="hidden sm:inline">
            {saving ? (isSaved ? '取消中' : '收藏中') : isSaved ? '已收藏' : '收藏'}
          </span>
        </TactileButton>
      </header>

      {/* Metrics Strip + 起送/费率诚实微标 */}
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-y border-slate-900/[0.06] py-2.5 text-xs text-slate-600 tabular-nums">
        <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
          <Star size={14} aria-hidden="true" className="text-amber-600" fill="currentColor" />
          评分 {primaryItem.rating}
        </span>
        <span className="inline-flex items-center gap-1">
          <Flame size={14} aria-hidden="true" className="text-orange-700" />
          已售 {primaryItem.salesCount}
        </span>
        <span className="inline-flex items-center gap-1">
          <Clock3 size={14} aria-hidden="true" className="text-slate-600" />
          约 {recommendation.estimatedDeliveryTime} 分钟送达
        </span>

        {showMinOrderGap ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-900 ring-1 ring-amber-300/85">
            <AlertCircle size={11} aria-hidden="true" className="shrink-0 text-amber-700" />
            <span>还差 ¥{formatMoney(minOrderGap)} 起送</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800 ring-1 ring-emerald-200/80">
            <CheckCircle2 size={11} aria-hidden="true" className="shrink-0 text-emerald-600" />
            <span>可直接下单</span>
          </span>
        )}

        {feeLevel === 'honest' ? (
          <span className="inline-flex items-center rounded-full bg-emerald-50/90 px-2 py-0.5 text-[11px] font-bold text-emerald-800 ring-1 ring-emerald-200/70">
            免配低打包
          </span>
        ) : feeLevel === 'assassin' ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50/95 px-2 py-0.5 text-[11px] font-bold text-amber-900 ring-1 ring-amber-300/85">
            <AlertTriangle size={11} aria-hidden="true" className="shrink-0 text-amber-700" />
            <span>打包+配送 ¥{formatMoney(extraFeeTotal)}</span>
          </span>
        ) : null}

        <span className="ml-auto inline-flex items-center gap-1 text-slate-600">
          <RotateCcw size={12} aria-hidden="true" />
          {freshness.label} · {pricing.budgetScope === 'delivered' ? '按到手价命中' : '按商品价命中'}
        </span>
      </div>

      {/* 小呆损友推荐理由（与顶部横幅不重复时展示） */}
      {showSeparateReason && (
        <p className="text-pretty mt-3 flex items-start gap-2 rounded-2xl bg-orange-50/70 px-3.5 py-2.5 text-xs leading-relaxed text-slate-700">
          <Sparkles size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-orange-700" />
          <span>{recommendation.reason}</span>
        </p>
      )}

      {/* 套餐明细区：主菜 + 凑单搭子（每件带价格与单独加购微按钮） */}
      {isMultiItem && (
        <div className="mt-3 rounded-2xl border border-orange-200/75 bg-orange-50/40 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-extrabold text-slate-900">
              <ShoppingBag size={13} aria-hidden="true" className="text-orange-700" />
              <span>
                {isCouponCombo
                  ? comboReason === 'min_order'
                    ? '主菜 + 搭子 · 刚好过起送'
                    : comboReason === 'min_order_and_coupon'
                      ? '主菜 + 搭子 · 刚好过起送/踩满券'
                      : '已配齐主菜 + 凑单搭子'
                  : '套餐组合明细'}
                （共 {recommendation.menuItems.length} 件）
              </span>
            </span>
            <span className="font-semibold text-slate-600 tabular-nums">
              商品小计 ¥{formatMoney(pricing.itemPrice)}
            </span>
          </div>

          <ul className="space-y-1.5">
            {recommendation.menuItems.map((item, idx) => {
              const isAddedSingle = justAddedItemIdx === idx;
              return (
                <li
                  key={`${item.id}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-xl border border-slate-900/[0.06] bg-white/95 px-3 py-2 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-extrabold ${
                        idx === 0
                          ? 'bg-orange-100 text-orange-800'
                          : 'bg-rose-50 text-rose-700 ring-1 ring-rose-200/80'
                      }`}
                    >
                      {idx === 0 ? '主菜' : '凑单搭子'}
                    </span>
                    <span className="truncate font-semibold text-slate-900">{item.name}</span>
                  </div>

                  <div className="flex shrink-0 items-center gap-2.5">
                    <div className="flex items-baseline gap-1 tabular-nums">
                      {item.originalPrice && item.originalPrice > item.price && (
                        <del className="text-[11px] text-slate-500">
                          ¥{formatMoney(item.originalPrice)}
                        </del>
                      )}
                      <b className="font-bold text-slate-900">¥{formatMoney(item.price)}</b>
                    </div>
                    <TactileButton
                      type="button"
                      aria-label={`单独加购 ${item.name}`}
                      onClick={event => handleSingleItemAdd(event, idx)}
                      className={`hit-expand inline-flex min-h-[28px] items-center gap-0.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold transition-colors ${
                        isAddedSingle
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                          : 'border-orange-200 bg-orange-50/70 text-orange-800 hover:bg-orange-100'
                      }`}
                    >
                      {isAddedSingle ? (
                        <>
                          <Check size={11} strokeWidth={2.6} aria-hidden="true" />
                          <span>已加</span>
                        </>
                      ) : (
                        <>
                          <Plus size={11} strokeWidth={2.6} aria-hidden="true" />
                          <span>{itemHasRequiredSpecs(item) ? '选规格' : '单加'}</span>
                        </>
                      )}
                    </TactileButton>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Pricing & Primary Actions */}
      <div className="mt-4 flex flex-col gap-3 border-t border-slate-900/[0.07] pt-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-2">
            {hasCouponDeal ? (
              <>
                <span className="text-xs font-bold text-orange-700">券后约</span>
                <strong className="text-2xl leading-none font-extrabold text-orange-700 tabular-nums">
                  ¥{formatMoney(estimatedAfterCoupon)}
                </strong>
                {hasStrikePrice && (
                  <del className="text-xs font-medium text-slate-500 tabular-nums">
                    ¥{formatMoney(strikePrice)}
                  </del>
                )}
                {totalSavings > 0 && (
                  <span className="rounded-full bg-rose-50 px-2 py-0.5 text-xs font-extrabold text-rose-700 ring-1 ring-rose-200/80 tabular-nums">
                    立省 ¥{formatMoney(totalSavings)}
                  </span>
                )}
              </>
            ) : (
              <>
                <span className="text-xs font-medium text-slate-600">预计到手</span>
                <strong className="text-xl font-extrabold text-slate-900 tabular-nums">
                  ¥{formatMoney(pricing.estimatedPayable)}
                </strong>
                {hasStrikePrice && (
                  <del className="text-xs font-medium text-slate-500 tabular-nums">
                    ¥{formatMoney(strikePrice)}
                  </del>
                )}
                {pricing.savings > 0 && (
                  <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-bold text-orange-800 tabular-nums">
                    已省 ¥{formatMoney(pricing.savings)}
                  </span>
                )}
              </>
            )}
          </div>

          <p className="mt-1 text-xs text-slate-600 tabular-nums">
            商品 ¥{formatMoney(pricing.itemPrice)}
            {boxFee > 0 ? ` + 打包 ¥${formatMoney(boxFee)}` : ''} + 配送 ¥
            {formatMoney(pricing.deliveryFee)}
            {promoDiscount > 0 ? ` - 满减 ¥${formatMoney(promoDiscount)}` : ''}
            {couponDiscount > 0 ? ` - 神券 ¥${formatMoney(couponDiscount)}` : ''} ·{' '}
            {hasCouponDeal ? '已按账户神券试算，最终在美团确认' : pricing.disclaimer}
          </p>
        </div>

        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
          <div className="order-2 flex w-full items-center gap-2 sm:order-1 sm:w-auto">
            <TactileButton
              type="button"
              onClick={() => onOpenShop(recommendation.restaurant.id, recommendation.restaurant.name)}
              className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-orange-200 bg-orange-50 px-3.5 py-2 text-xs font-bold whitespace-nowrap text-orange-800 transition-colors hover:bg-orange-100 sm:flex-initial"
            >
              <Store size={14} aria-hidden="true" className="shrink-0" />
              <span>进店选菜</span>
            </TactileButton>

            <TactileButton
              type="button"
              onClick={() => {
                setPreviewEverOpened(true);
                setPreviewOpen(true);
                if (blindBoxId) onFeedback(blindBoxId, 'platform_opened');
              }}
              title="去美团或大众点评查看这家店"
              className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1 rounded-xl border border-slate-900/12 bg-white px-3 py-2 text-xs font-semibold whitespace-nowrap text-slate-700 transition-colors hover:bg-slate-50 sm:flex-initial"
            >
              <ExternalLink size={13} aria-hidden="true" className="shrink-0" />
              <span>去美团看</span>
            </TactileButton>

            {/* App deeplink shown on mobile where URL schemes actually work */}
            {recommendation.provider?.deeplink && (
              <a
                href={recommendation.provider.deeplink}
                className="pressable inline-flex min-h-[40px] flex-1 items-center justify-center gap-1 rounded-xl border border-slate-900/12 bg-white px-2.5 py-2 text-xs font-semibold whitespace-nowrap text-slate-700 hover:bg-slate-50 sm:hidden"
              >
                <Bike size={13} aria-hidden="true" className="shrink-0" />
                <span>美团App</span>
              </a>
            )}
          </div>

          <TactileButton
            type="button"
            aria-label={
              isMultiItem
                ? `将${primaryItem.name}等${recommendation.menuItems.length}件整套加入购物袋`
                : `将${primaryItem.name}加入购物袋`
            }
            onClick={handlePrimaryCta}
            className={`order-1 inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-2xl px-4 py-2 text-xs font-bold whitespace-nowrap text-white shadow-xs transition-colors sm:order-2 sm:min-h-[40px] sm:w-auto ${
              justAdded
                ? 'bg-emerald-700 hover:bg-emerald-800'
                : isMultiItem || hasCouponDeal
                  ? 'btn-accent-primary'
                  : 'btn-ink-warm'
            }`}
          >
            <AnimatePresence mode="wait" initial={false}>
              {justAdded ? (
                <motion.span
                  key="added"
                  initial={reduced ? false : { scale: 0.55, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={reduced ? { opacity: 0 } : { scale: 0.75, opacity: 0 }}
                  transition={reduced ? { duration: 0.01 } : SPRING_DELIGHT}
                  className="inline-flex shrink-0"
                >
                  <CheckCircle2 size={15} aria-hidden="true" />
                </motion.span>
              ) : (
                <motion.span
                  key="cart"
                  initial={reduced ? false : { scale: 0.75, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={reduced ? { opacity: 0 } : { scale: 0.75, opacity: 0 }}
                  transition={reduced ? { duration: 0.01 } : SPRING_SNAPPY}
                  className="inline-flex shrink-0"
                >
                  <ShoppingCart size={15} aria-hidden="true" />
                </motion.span>
              )}
            </AnimatePresence>
            <span>
              {isMultiItem
                ? justAdded
                  ? '整套已加 · 再来一套'
                  : '一键整套加购'
                : singlePrimaryNeedsSpec
                  ? '选规格加入'
                  : justAdded
                    ? '已加入 · 再加一份'
                    : '加入购物袋'}
            </span>
            <b className="tabular-nums">
              {ctaPricePrefix} ¥{formatMoney(ctaDisplayPrice)}
            </b>
          </TactileButton>
        </div>
      </div>

      {/* 盲盒或普通推荐卡反馈条：回流影响后续排序 */}
      {blindBoxId ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-900/[0.06] pt-3 text-xs">
          <span className="font-medium text-slate-600">
            {feedbackSent === 'liked'
              ? '已记下你的偏爱，下次按这个方向继续挑！'
              : feedbackSent === 'disliked'
                ? '已记下，小呆马上帮你换一个方向'
                : '这次盲盒合胃口吗？'}
          </span>
          <div className="flex items-center gap-2">
            <TactileButton
              type="button"
              onClick={() => {
                setFeedbackSent('liked');
                onFeedback(blindBoxId, 'liked');
              }}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 py-1 font-semibold transition-colors ${
                feedbackSent === 'liked'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : 'border-slate-900/12 bg-white text-slate-700 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800'
              }`}
            >
              <ThumbsUp size={13} aria-hidden="true" />
              <span>喜欢</span>
            </TactileButton>
            <TactileButton
              type="button"
              onClick={() => {
                setFeedbackSent('disliked');
                onFeedback(blindBoxId, 'disliked');
                onReopenBlindBox?.();
              }}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 py-1 font-semibold transition-colors ${
                feedbackSent === 'disliked'
                  ? 'border-orange-300 bg-orange-50 text-orange-800'
                  : 'border-slate-900/12 bg-white text-slate-700 hover:border-orange-300 hover:bg-orange-50 hover:text-orange-800'
              }`}
            >
              <ThumbsDown size={13} aria-hidden="true" />
              <span>换一盒</span>
            </TactileButton>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-900/[0.06] pt-2.5 text-xs">
          <span className="text-slate-500">
            {feedbackSent === 'liked'
              ? '记下啦！下次会更偏向给你推这类好店'
              : feedbackSent === 'disliked'
                ? '收到，后续推荐排序会尽量避开这一类'
                : '这条推荐合你胃口吗？'}
          </span>
          <div className="flex items-center gap-1.5">
            <TactileButton
              type="button"
              disabled={submittingFeedback}
              aria-pressed={feedbackSent === 'liked'}
              onClick={() => void handleRegularCardFeedback('liked')}
              className={`inline-flex min-h-[30px] items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                feedbackSent === 'liked'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : 'border-slate-900/10 bg-white text-slate-600 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800'
              }`}
            >
              <ThumbsUp size={12} aria-hidden="true" />
              <span>喜欢</span>
            </TactileButton>
            <TactileButton
              type="button"
              disabled={submittingFeedback}
              aria-pressed={feedbackSent === 'disliked'}
              onClick={() => void handleRegularCardFeedback('disliked')}
              className={`inline-flex min-h-[30px] items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                feedbackSent === 'disliked'
                  ? 'border-orange-300 bg-orange-50 text-orange-800'
                  : 'border-slate-900/10 bg-white text-slate-600 hover:border-orange-300 hover:bg-orange-50 hover:text-orange-800'
              }`}
            >
              <ThumbsDown size={12} aria-hidden="true" />
              <span>不太想吃</span>
            </TactileButton>
          </div>
        </div>
      )}

      {previewEverOpened && (
        <Suspense fallback={null}>
          <LazyMeituanPreviewModal
            open={previewOpen}
            recommendation={recommendation}
            meituanLoggedIn={meituanLoggedIn}
            onOpenRealMeituan={onOpenRealMeituan}
            onClose={() => setPreviewOpen(false)}
          />
        </Suspense>
      )}
    </motion.article>
  );
}
