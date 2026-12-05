import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock3,
  Plus,
  Sparkles,
  Star,
  Store,
  TicketPercent,
} from 'lucide-react';
import type { MenuItem, RecommendationResult } from '../../types';
import { formatMoney } from '../constants';
import { useFlyToBag } from '../motionPrimitives';
import { TactileButton, useHasHover } from '../primitives';

function itemNeedsSpec(item?: MenuItem): boolean {
  return Boolean(
    item?.specs &&
      ((item.specs.skus && item.specs.skus.length > 1) ||
        (item.specs.attrs && item.specs.attrs.length > 0)),
  );
}

export function RecommendationOverview({
  messageId,
  recommendations,
  onSelectRecommendation,
  onQuickAdd,
}: {
  messageId?: string;
  recommendations: RecommendationResult[];
  onSelectRecommendation?: (domId: string) => void;
  onQuickAdd?: (rec: RecommendationResult) => void;
}) {
  const hasHover = useHasHover();
  const { flyFromElement } = useFlyToBag();
  const [addedIndex, setAddedIndex] = useState<number | null>(null);
  const addedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (addedTimerRef.current) window.clearTimeout(addedTimerRef.current);
    };
  }, []);

  if (recommendations.length < 2) return null;

  // 优先采用券后价，保证「到手更省」与实付预期严格一致
  const effectivePrice = (recommendation: RecommendationResult) => {
    if (typeof recommendation.pricing?.estimatedAfterCoupon === 'number') {
      return recommendation.pricing.estimatedAfterCoupon;
    }
    if (typeof recommendation.pricing?.estimatedPayable === 'number') {
      return recommendation.pricing.estimatedPayable;
    }
    const fallbackTotal = recommendation.totalPrice + recommendation.deliveryFee;
    return Number.isFinite(fallbackTotal) && fallbackTotal > 0
      ? fallbackTotal
      : (recommendation.menuItems[0]?.price ?? 0);
  };

  const savingsAmount = (recommendation: RecommendationResult) => {
    const coupon = recommendation.pricing?.couponDiscount ?? 0;
    const promo = recommendation.pricing?.promoDiscount ?? 0;
    const stacked = coupon + promo;
    return stacked > 0 ? stacked : (recommendation.pricing?.savings ?? 0);
  };

  const fastest = Math.min(...recommendations.map(r => r.estimatedDeliveryTime));
  const lowest = Math.min(...recommendations.map(effectivePrice));
  const highestSales = Math.max(...recommendations.map(r => r.menuItems[0]?.salesCount || 0));

  const strength = (recommendation: RecommendationResult, index: number) => {
    const signals: string[] = [];
    if (index === 0) signals.push('综合首选');
    if (Math.abs(effectivePrice(recommendation) - lowest) < 0.005) signals.push('到手更省');
    if (recommendation.estimatedDeliveryTime === fastest) signals.push('送得最快');
    if ((recommendation.menuItems[0]?.salesCount || 0) === highestSales) signals.push('销量领先');
    return signals.slice(0, 2).join(' · ') || '值得比较';
  };

  const reveal = (restaurantId: string) => {
    const domId = messageId
      ? `recommendation-${messageId}-${restaurantId}`
      : `recommendation-${restaurantId}`;
    document.getElementById(domId)?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'center',
    });
    onSelectRecommendation?.(domId);
  };

  const hasAnyCouponPrice = recommendations.some(
    rec =>
      (rec.pricing?.couponDiscount ?? 0) > 0 ||
      Boolean(rec.pricing?.isCouponCombo),
  );

  return (
    <section className="card-elevated rounded-2xl p-4" aria-label="推荐候选横评速览">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles size={15} aria-hidden="true" className="text-orange-700" />
          <h3 className="text-sm font-bold text-slate-900">先看差异，再决定吃哪份</h3>
        </div>
        <span className="rounded-full bg-orange-50/90 px-2.5 py-0.5 text-xs font-semibold text-orange-900 ring-1 ring-orange-200/75 tabular-nums">
          {recommendations.length} 个候选 · {hasAnyCouponPrice ? '按券后到手价对比' : '按预计到手价对比'}
        </span>
      </header>

      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {recommendations.map((recommendation, index) => {
          const item = recommendation.menuItems[0];
          if (!item) return null;

          const finalPrice = effectivePrice(recommendation);
          const isCheapest = Math.abs(finalPrice - lowest) < 0.005;
          const totalSave = savingsAmount(recommendation);
          const deliveryFee = recommendation.pricing?.deliveryFee ?? recommendation.deliveryFee;
          const boxFee = recommendation.pricing?.boxFee ?? 0;
          const extraFeeTotal =
            typeof recommendation.pricing?.extraFeeTotal === 'number'
              ? recommendation.pricing.extraFeeTotal
              : Number((deliveryFee + boxFee).toFixed(2));
          const meetsMinOrder = recommendation.pricing?.meetsMinOrder !== false;
          const minOrderGap = recommendation.pricing?.minOrderGap ?? 0;
          const showMinOrderGap = !meetsMinOrder && minOrderGap > 0.01;
          const feeLevel = recommendation.pricing?.feeTag?.level ?? 'normal';
          const rating = Number(item.rating || recommendation.restaurant.rating || 4.8);
          const isMultiItem = recommendation.menuItems.length > 1;
          const needsSpec = !isMultiItem && itemNeedsSpec(item);
          const isJustAdded = addedIndex === index;

          return (
            <article
              key={`${recommendation.restaurant.id}-${index}`}
              className={`group flex flex-col justify-between gap-2.5 rounded-2xl border p-3 transition-[background-color,border-color,box-shadow] ${
                isCheapest
                  ? 'border-orange-200/90 bg-gradient-to-b from-orange-50/55 via-white to-white shadow-2xs'
                  : 'border-slate-900/[0.08] bg-[#FAF7F2]/75 hover:border-orange-200/80 hover:bg-white'
              }`}
            >
              <div className="space-y-2.5">
                {/* 卡片头部：序号 + 菜名 + 店名 + 核心优势标签 */}
                <button
                  type="button"
                  onClick={() => reveal(recommendation.restaurant.id)}
                  className="flex w-full items-start gap-2.5 text-left focus-visible:outline-2 focus-visible:outline-orange-600"
                >
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-xs font-bold tabular-nums ${
                      index === 0
                        ? 'bg-orange-700 text-white'
                        : 'bg-orange-100 text-orange-800'
                    }`}
                  >
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <div className="min-w-0 flex-1">
                    <strong className="block truncate text-xs font-extrabold text-slate-900 transition-colors group-hover:text-orange-800">
                      {item.name}
                      {isMultiItem ? ` 等${recommendation.menuItems.length}件` : ''}
                    </strong>
                    <div className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-600">
                      <Store size={11} aria-hidden="true" className="shrink-0 text-orange-700/80" />
                      <span className="truncate">{recommendation.restaurant.name}</span>
                    </div>
                  </div>
                </button>

                <div className="flex flex-wrap items-center gap-1 tabular-nums">
                  <span className="inline-flex items-center rounded-md bg-orange-50 px-1.5 py-0.5 text-[10px] font-bold text-orange-800 ring-1 ring-orange-200/70">
                    {strength(recommendation, index)}
                  </span>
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

                {/* 4 项横向关键决策指标严格对齐网格 */}
                <dl className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-900/[0.06] bg-white/95 p-2 text-[11px] tabular-nums">
                  <div className="flex flex-col">
                    <dt className="text-[10px] font-medium text-slate-500">
                      {(recommendation.pricing?.couponDiscount ?? 0) > 0 ? '券后到手' : '预计到手'}
                    </dt>
                    <dd
                      className={`mt-0.5 text-sm leading-tight font-extrabold ${
                        isCheapest ? 'text-orange-700' : 'text-slate-900'
                      }`}
                    >
                      ¥{formatMoney(finalPrice)}
                    </dd>
                  </div>

                  <div className="flex flex-col">
                    <dt className="text-[10px] font-medium text-slate-500">神券满减省</dt>
                    <dd className="mt-0.5 flex items-center gap-0.5 text-xs leading-tight font-bold">
                      {totalSave > 0 ? (
                        <span className="inline-flex items-center gap-0.5 text-rose-700">
                          <TicketPercent size={11} aria-hidden="true" className="shrink-0" />
                          省 ¥{formatMoney(totalSave)}
                        </span>
                      ) : (
                        <span className="font-medium text-slate-500">暂无叠券</span>
                      )}
                    </dd>
                  </div>

                  <div className="flex flex-col border-t border-slate-900/[0.05] pt-1.5">
                    <dt className="text-[10px] font-medium text-slate-500">配送打包与时长</dt>
                    <dd className="mt-0.5 inline-flex items-center gap-1 font-semibold text-slate-700">
                      <Clock3 size={10} aria-hidden="true" className="shrink-0 text-slate-500" />
                      <span className="truncate">
                        {extraFeeTotal <= 0
                          ? '免配免包'
                          : boxFee > 0
                            ? `配+包¥${formatMoney(extraFeeTotal)}`
                            : `配¥${formatMoney(deliveryFee)}`}{' '}
                        · {recommendation.estimatedDeliveryTime}分
                      </span>
                    </dd>
                  </div>

                  <div className="flex flex-col border-t border-slate-900/[0.05] pt-1.5">
                    <dt className="text-[10px] font-medium text-slate-500">菜品评分</dt>
                    <dd className="mt-0.5 inline-flex items-center gap-0.5 font-bold text-slate-800">
                      <Star
                        size={11}
                        aria-hidden="true"
                        fill="currentColor"
                        className="shrink-0 text-amber-500"
                      />
                      <span>{rating.toFixed(1)}</span>
                    </dd>
                  </div>
                </dl>
              </div>

              {/* 底部直达详情 + 一键加购 */}
              <div className="flex items-center gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => reveal(recommendation.restaurant.id)}
                  className="pressable inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-xl border border-slate-900/10 bg-white px-2.5 py-1.5 text-[11px] font-bold whitespace-nowrap text-slate-700 transition-colors hover:border-orange-200 hover:bg-orange-50 hover:text-orange-800"
                >
                  <span>跳到详情</span>
                  <ArrowRight
                    size={12}
                    aria-hidden="true"
                    className={
                      hasHover ? 'transition-transform group-hover:translate-x-0.5' : ''
                    }
                  />
                </button>

                {onQuickAdd && (
                  <TactileButton
                    type="button"
                    aria-label={`一键加购 ${item.name}`}
                    onClick={event => {
                      if (!needsSpec) {
                        flyFromElement(event.currentTarget);
                      }
                      onQuickAdd(recommendation);
                      if (needsSpec) return;
                      setAddedIndex(index);
                      if (addedTimerRef.current) window.clearTimeout(addedTimerRef.current);
                      addedTimerRef.current = window.setTimeout(() => {
                        setAddedIndex(prev => (prev === index ? null : prev));
                      }, 1400);
                    }}
                    className={`inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-bold whitespace-nowrap text-white shadow-2xs transition-colors ${
                      isJustAdded
                        ? 'bg-emerald-700 hover:bg-emerald-800'
                        : isCheapest
                          ? 'btn-accent-primary'
                          : 'btn-ink-warm'
                    }`}
                  >
                    {isJustAdded ? (
                      <>
                        <Check size={12} strokeWidth={2.6} aria-hidden="true" />
                        <span>已加购</span>
                      </>
                    ) : (
                      <>
                        <Plus size={12} strokeWidth={2.6} aria-hidden="true" />
                        <span>{needsSpec ? '选规格' : isMultiItem ? '加整套' : '一键加购'}</span>
                      </>
                    )}
                  </TactileButton>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
