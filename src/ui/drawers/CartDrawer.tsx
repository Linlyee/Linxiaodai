import { type FormEvent, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  Bike,
  Check,
  CheckCircle2,
  CircleAlert,
  Copy,
  ExternalLink,
  Loader2,
  LocateFixed,
  LockKeyhole,
  Minus,
  Package,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store,
  TicketPercent,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  AUTH_EXPIRED_EVENT,
  humanizeErrorMessage,
  type MeituanCartHandoffEntry,
  type MeituanCartHandoffResponse,
} from '../../api';
import type {
  ApiResponse,
  CartItem,
  CheckoutQuote,
  DiscountTier,
  MeituanCoupon,
  MeituanOpenTarget,
  MenuItem,
  Order,
  Restaurant,
  SavedAddressEntry,
  ShopAddonsResponse,
  ShopAddonSuggestion,
} from '../../types';
import { formatMoney } from '../constants';
import { DishImage } from '../illustrations';
import { EXPO_OUT, SPRING_SMOOTH, SPRING_SNAPPY } from '../motion';
import { CollapsePresence, RollingNumber, useFlyToBag } from '../motionPrimitives';
import { EmptyState, TactileButton } from '../primitives';

function getLineUnitPrice(line: CartItem): number {
  return line.unitPrice ?? line.menuItem.price;
}

function getLineBoxFee(line: CartItem): number {
  const perUnit = line.boxFee ?? line.menuItem.boxFee ?? 0;
  return perUnit > 0 ? perUnit * line.quantity : 0;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function mapQuoteItemsToCart(sourceItems: CartItem[], nextQuote: CheckoutQuote): CartItem[] {
  if (!nextQuote.restaurant) return sourceItems;
  return nextQuote.items.map((line, index) => {
    const matched =
      sourceItems.find(
        item =>
          item.menuItem.id === line.menuItem.id &&
          (line.selectedSkuId ? item.selectedSkuId === line.selectedSkuId : true) &&
          (line.selectedSpec ? item.selectedSpec === line.selectedSpec : true),
      ) || sourceItems[index];
    return {
      id: matched?.id || `${line.menuItem.id}-${index}`,
      menuItem: line.menuItem,
      restaurant: nextQuote.restaurant!,
      quantity: line.quantity,
      unitPrice: line.currentPrice ?? matched?.unitPrice ?? line.menuItem.price,
      selectedSpec: line.selectedSpec ?? matched?.selectedSpec,
      selectedSkuId: line.selectedSkuId ?? matched?.selectedSkuId,
      boxFee: line.boxFee ?? matched?.boxFee ?? line.menuItem.boxFee,
    };
  });
}

function hasSelectableSpecs(item: MenuItem): boolean {
  return (item.specs?.skus?.length ?? 0) > 1 || (item.specs?.attrs?.length ?? 0) > 0;
}

const CART_API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '';

async function fetchShopAddonsWithAbort(
  restaurantId: string,
  gap: number,
  excludeIds: string[],
  limit: number,
  signal: AbortSignal,
): Promise<ShopAddonsResponse> {
  const qs = new URLSearchParams({
    gap: String(Math.max(0.5, Number(gap.toFixed(2)))),
    limit: String(limit),
  });
  if (excludeIds.length > 0) {
    qs.set('excludeIds', excludeIds.join(','));
  }
  const response = await fetch(
    `${CART_API_BASE_URL}/api/marketplace/shop/${encodeURIComponent(restaurantId)}/addons?${qs.toString()}`,
    {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      signal,
    },
  );
  if (response.status === 401 && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));
  }
  const payload = (await response.json()) as ApiResponse<ShopAddonsResponse>;
  if (!response.ok || !payload.success) {
    throw new Error(humanizeErrorMessage(payload.error || '加载凑单推荐失败'));
  }
  return payload.data;
}

function formatHandoffEntry(entry: MeituanCartHandoffEntry): string {
  if (typeof entry === 'string') return entry;
  const name = (entry?.name || '').trim();
  if (!name) return '';
  const base = entry.quantity && entry.quantity > 1 ? `${name} ×${entry.quantity}` : name;
  return entry.reason ? `${base}（${entry.reason}）` : base;
}

function HandoffReceiptCard({ result }: { result: MeituanCartHandoffResponse | null }) {
  const addedLabels = result ? result.addedItems.map(formatHandoffEntry).filter(Boolean) : [];
  const manualLabels = result ? result.manualItems.map(formatHandoffEntry).filter(Boolean) : [];
  return (
    <CollapsePresence show={Boolean(result)}>
      <div className="pt-4">
        {result && (
          <div
            role="status"
            className="space-y-2 rounded-[22px] border border-emerald-200/80 bg-emerald-50/80 p-3.5 text-xs text-emerald-950"
          >
            <div className="flex items-start gap-2 font-bold">
              <CheckCircle2
                size={15}
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-emerald-700"
              />
              <span>{result.message}</span>
            </div>
            {addedLabels.length > 0 && (
              <p className="text-emerald-900">已匹配带入：{addedLabels.join('、')}</p>
            )}
            {manualLabels.length > 0 && (
              <p className="rounded-2xl bg-[#FFFBF2] px-3 py-2 font-medium text-amber-950 ring-1 ring-amber-200/80">
                以下菜品需在美团页面手动确认或补选：{manualLabels.join('、')}
              </p>
            )}
          </div>
        )}
      </div>
    </CollapsePresence>
  );
}

function extractGapFromHint(hint?: string | null): number {
  if (!hint) return 0;
  const match = hint.match(/(?:再凑|还差)\s*¥?\s*(\d+(?:\.\d+)?)/);
  if (!match) return 0;
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? roundMoney(parsed) : 0;
}

type CartAddonKind = 'coupon' | 'promo' | 'min_order';

interface CartAddonGoal {
  kind: CartAddonKind;
  gap: number;
  label: string;
  restaurant: Restaurant;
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

function evaluateLocalPersonalCoupon(
  eligibleBase: number,
  preCouponTotal: number,
  restaurant: Restaurant | null,
  coupons: MeituanCoupon[],
) {
  if (!restaurant || coupons.length === 0 || eligibleBase <= 0) {
    return {
      appliedCoupon: null as MeituanCoupon | null,
      couponDiscount: 0,
      nextCouponHint: null as string | null,
      nextCouponGap: 0,
      estimatedAfterCoupon: preCouponTotal,
    };
  }
  const applicable = coupons.filter(c => couponAppliesToShop(c, restaurant));
  if (applicable.length === 0) {
    return {
      appliedCoupon: null as MeituanCoupon | null,
      couponDiscount: 0,
      nextCouponHint: null as string | null,
      nextCouponGap: 0,
      estimatedAfterCoupon: preCouponTotal,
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
  const maxDeductible = preCouponTotal > 0 ? roundMoney(Math.max(0, preCouponTotal - 0.01)) : 0;
  const couponDiscount = appliedCoupon
    ? roundMoney(Math.min(appliedCoupon.amount, maxDeductible))
    : 0;
  const estimatedAfterCoupon =
    preCouponTotal > 0 && couponDiscount > 0
      ? Math.max(0.01, roundMoney(preCouponTotal - couponDiscount))
      : Math.max(0, roundMoney(preCouponTotal - couponDiscount));

  const betterLocked = applicable
    .filter(c => (c.threshold || 0) > eligibleBase + 1e-6 && c.amount > appliedAmount + 1e-6)
    .sort((a, b) => {
      const gapA = a.threshold - eligibleBase;
      const gapB = b.threshold - eligibleBase;
      if (Math.abs(gapA - gapB) > 0.01) return gapA - gapB;
      return b.amount - a.amount;
    });

  const nextCoupon = betterLocked[0] || null;
  let nextCouponHint: string | null = null;
  let nextCouponGap = 0;
  if (nextCoupon) {
    nextCouponGap = Math.max(0.01, roundMoney(nextCoupon.threshold - eligibleBase));
    const extraSave = Math.max(0, roundMoney(nextCoupon.amount - appliedAmount));
    nextCouponHint = `再凑 ¥${formatMoney(nextCouponGap)} 可用「${nextCoupon.title}」满${formatMoney(nextCoupon.threshold)}减${formatMoney(nextCoupon.amount)}${
      appliedCoupon && extraSave > 0 ? `（多省 ¥${formatMoney(extraSave)}）` : ''
    }`;
  }

  return {
    appliedCoupon,
    couponDiscount,
    nextCouponHint,
    nextCouponGap,
    estimatedAfterCoupon,
  };
}

function evaluateLocalPromo(subtotal: number, tiers?: DiscountTier[]) {
  if (!tiers || tiers.length === 0) {
    return {
      discount: 0,
      appliedLabel: null as string | null,
      nextHint: null as string | null,
      nextGap: 0,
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
  const nextGap = next ? Math.max(0.01, roundMoney(next.threshold - subtotal)) : 0;
  return {
    discount: applied ? applied.discount : 0,
    appliedLabel: applied
      ? `满${formatMoney(applied.threshold)}减${formatMoney(applied.discount)}`
      : null,
    nextHint: next
      ? `再凑 ¥${formatMoney(nextGap)} 可享满${formatMoney(next.threshold)}减${formatMoney(next.discount)}`
      : null,
    nextGap,
  };
}

function InlineAddonTray({
  goal,
  loading,
  items,
  fallbackNotice,
  canSelectSpec = false,
  onPickAddon,
  onClose,
  onOpenFullMenu,
}: {
  goal: CartAddonGoal | null;
  loading: boolean;
  items: ShopAddonSuggestion[];
  fallbackNotice?: string;
  canSelectSpec?: boolean;
  onPickAddon: (addon: ShopAddonSuggestion, sourceEl?: HTMLElement | null) => void;
  onClose: () => void;
  onOpenFullMenu?: () => void;
}) {
  return (
    <CollapsePresence show={Boolean(goal)}>
      <div className="pt-2">
        {goal && (
          <div
            aria-label="小呆原地凑单神器"
            className="rounded-[20px] border border-orange-200/80 bg-gradient-to-br from-[#FFFBF5] via-orange-50/75 to-amber-50/50 p-3 shadow-2xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-gradient-to-r from-orange-600 to-rose-600 px-1.5 py-0.5 text-[10px] font-extrabold text-white shadow-2xs">
                  <Sparkles size={10} aria-hidden="true" />
                  <span>小呆原地凑单神器</span>
                </span>
                <span className="min-w-0 truncate text-[11px] font-bold text-orange-950 tabular-nums">
                  {goal.label}
                </span>
              </div>
              <button
                type="button"
                aria-label="收起原地凑单推荐"
                onClick={onClose}
                className="hit-expand pressable flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/90 text-slate-600 ring-1 ring-orange-200/80 transition-colors hover:bg-white hover:text-slate-900"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>

            {loading && items.length === 0 ? (
              <div
                className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1 pt-2 pb-0.5"
                aria-busy="true"
              >
                {[0, 1, 2].map(n => (
                  <div
                    key={n}
                    className="flex w-[204px] shrink-0 items-center gap-2 rounded-xl border border-orange-200/70 bg-white/90 p-2"
                  >
                    <div className="skeleton-shimmer h-11 w-11 shrink-0 rounded-xl" />
                    <div className="flex-1 space-y-1.5">
                      <div className="skeleton-shimmer h-3.5 w-24 rounded-md" />
                      <div className="skeleton-shimmer h-2.5 w-28 rounded-md" />
                      <div className="skeleton-shimmer h-5 w-14 rounded-full" />
                    </div>
                  </div>
                ))}
              </div>
            ) : items.length > 0 ? (
              <div className="no-scrollbar scroll-fade-x -mx-1 flex gap-2 overflow-x-auto px-1 pt-2 pr-4 pb-0.5">
                {items.map(addon => {
                  const needsSpec = canSelectSpec && hasSelectableSpecs(addon.item);
                  return (
                    <div
                      key={addon.item.id}
                      className="flex w-[212px] shrink-0 items-center gap-2 rounded-xl border border-orange-200/80 bg-white/95 p-2 shadow-2xs transition-colors hover:border-orange-300"
                    >
                      <div className="h-11 w-11 shrink-0 overflow-hidden rounded-xl border border-slate-900/[0.06] bg-orange-50/40">
                        <DishImage
                          src={addon.item.imageUrl}
                          alt={addon.item.name}
                          category={addon.item.category}
                          iconSize={16}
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
                        <div className="mt-1 flex items-center justify-between gap-1.5 tabular-nums">
                          <span className="text-xs font-extrabold text-slate-900">
                            ¥{formatMoney(addon.item.price)}
                            {needsSpec && (
                              <span className="ml-0.5 text-[10px] font-medium text-slate-500">
                                起
                              </span>
                            )}
                          </span>
                          <TactileButton
                            type="button"
                            aria-label={
                              needsSpec
                                ? `为 ${addon.item.name} 选择规格并凑单`
                                : `原地凑单加购 ${addon.item.name}`
                            }
                            onClick={event => onPickAddon(addon, event.currentTarget)}
                            className="btn-accent-primary hit-expand inline-flex min-h-[26px] shrink-0 items-center gap-0.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold shadow-2xs transition-colors"
                          >
                            {!needsSpec && <Plus size={11} strokeWidth={2.6} aria-hidden="true" />}
                            <span>{needsSpec ? '选规格' : '凑单'}</span>
                          </TactileButton>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="pt-2 text-[11px] text-slate-600">
                {fallbackNotice || '该门店暂未找到合适的凑单小食，可逛完整菜单自由挑选。'}
              </p>
            )}

            <div className="mt-2 flex items-center justify-between gap-2 border-t border-orange-200/60 pt-1.5 text-[11px]">
              <span className="truncate text-slate-600">
                加购后实时重算优惠，凑满自动收起
              </span>
              {onOpenFullMenu && (
                <button
                  type="button"
                  onClick={onOpenFullMenu}
                  className="pressable inline-flex shrink-0 items-center gap-0.5 font-bold text-orange-700 transition-colors hover:text-orange-800"
                >
                  <span>逛完整菜单</span>
                  <ArrowRight size={11} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </CollapsePresence>
  );
}

function PriceBreakdown({
  subtotal,
  boxFee,
  deliveryFee,
  promoDiscount,
  appliedPromoLabel,
  nextPromoHint,
  total,
  totalLabel = '预计到手',
  restaurantId,
  restaurantName,
  onReturnToShop,
  onSmartAddon,
  activeAddonKind = null,
  nextPromoGap = 0,
  nextCouponGap = 0,
  showCouponControls = false,
  usePersonalCoupon = true,
  onTogglePersonalCoupon,
  couponCount = 0,
  isSyncingCoupons = false,
  couponSyncNote = '',
  onSyncCoupons,
  preCouponTotal,
  couponDiscount = 0,
  appliedCoupon = null,
  nextCouponHint = null,
  estimatedAfterCoupon,
  hideAddonHints = false,
  backendFeeTag = null,
}: {
  subtotal: number;
  boxFee: number;
  deliveryFee: number;
  promoDiscount: number;
  appliedPromoLabel?: string | null;
  nextPromoHint?: string | null;
  total: number;
  totalLabel?: string;
  restaurantId: string;
  restaurantName: string;
  onReturnToShop?: (restaurantId: string, restaurantName: string) => void;
  onSmartAddon?: (kind: 'coupon' | 'promo', gap: number, label: string) => void;
  activeAddonKind?: CartAddonKind | null;
  nextPromoGap?: number;
  nextCouponGap?: number;
  showCouponControls?: boolean;
  usePersonalCoupon?: boolean;
  onTogglePersonalCoupon?: () => void;
  couponCount?: number;
  isSyncingCoupons?: boolean;
  couponSyncNote?: string;
  onSyncCoupons?: () => void;
  preCouponTotal?: number;
  couponDiscount?: number;
  appliedCoupon?: MeituanCoupon | null;
  nextCouponHint?: string | null;
  estimatedAfterCoupon?: number;
  hideAddonHints?: boolean;
  backendFeeTag?: { level: 'honest' | 'normal' | 'assassin'; label: string } | null;
}) {
  const reduced = useReducedMotion();
  const effectivePreCouponTotal = preCouponTotal ?? total;
  const effectiveCouponDiscount = usePersonalCoupon ? Math.max(0, couponDiscount) : 0;
  const effectiveAfterCoupon =
    effectiveCouponDiscount > 0
      ? (estimatedAfterCoupon ??
        (effectivePreCouponTotal > 0
          ? Math.max(0.01, roundMoney(effectivePreCouponTotal - effectiveCouponDiscount))
          : 0))
      : effectivePreCouponTotal;
  const showAppliedCouponRow = Boolean(
    usePersonalCoupon && effectiveCouponDiscount > 0 && appliedCoupon,
  );

  return (
    <div>
      {showCouponControls && (
        <div className="mb-2 rounded-xl border border-rose-200/80 bg-gradient-to-r from-rose-50/85 via-amber-50/55 to-orange-50/50 px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-bold text-rose-700">
              <TicketPercent size={13} aria-hidden="true" className="shrink-0" />
              <span className="truncate">试算我的美团神券</span>
              {couponCount > 0 && (
                <span className="shrink-0 rounded-full bg-white/90 px-1.5 py-0.5 text-[10px] font-extrabold text-rose-700 ring-1 ring-rose-200/80 tabular-nums">
                  {couponCount} 张
                </span>
              )}
            </span>

            <div className="flex shrink-0 items-center gap-1.5">
              {couponCount === 0 && onSyncCoupons ? (
                <button
                  type="button"
                  disabled={isSyncingCoupons}
                  onClick={onSyncCoupons}
                  className="pressable inline-flex min-h-[28px] items-center gap-1 rounded-full bg-orange-700 px-2.5 py-1 text-[11px] font-bold text-white transition-colors hover:bg-orange-800 disabled:opacity-60"
                >
                  <RefreshCw
                    size={11}
                    aria-hidden="true"
                    className={isSyncingCoupons ? 'motion-safe:animate-spin' : ''}
                  />
                  <span>{isSyncingCoupons ? '同步中…' : '同步美团神券'}</span>
                </button>
              ) : (
                <>
                  {onSyncCoupons && (
                    <button
                      type="button"
                      disabled={isSyncingCoupons}
                      aria-label="刷新美团神券"
                      title="刷新美团神券"
                      onClick={onSyncCoupons}
                      className="hit-expand pressable flex h-7 w-7 items-center justify-center rounded-full bg-white/90 text-rose-700 ring-1 ring-rose-200/80 transition-colors hover:bg-rose-50 disabled:opacity-60"
                    >
                      <RefreshCw
                        size={12}
                        aria-hidden="true"
                        className={isSyncingCoupons ? 'motion-safe:animate-spin' : ''}
                      />
                    </button>
                  )}
                  {onTogglePersonalCoupon && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={usePersonalCoupon}
                      aria-label="试算我的美团神券"
                      onClick={onTogglePersonalCoupon}
                      className={`hit-expand relative inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200 ${
                        usePersonalCoupon
                          ? 'justify-end bg-orange-700'
                          : 'justify-start bg-slate-300'
                      }`}
                    >
                      <motion.span
                        layout={!reduced}
                        transition={SPRING_SNAPPY}
                        aria-hidden="true"
                        className="inline-block h-4 w-4 rounded-full bg-white shadow-2xs will-change-transform"
                      />
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
          <CollapsePresence show={Boolean(couponSyncNote)}>
            <p className="pt-1 text-[11px] font-medium text-slate-600">{couponSyncNote}</p>
          </CollapsePresence>
        </div>
      )}

      <div className="flex items-center justify-between text-slate-600 tabular-nums">
        <span>商品小计</span>
        <RollingNumber
          value={formatMoney(subtotal)}
          prefix="¥"
          className="font-semibold text-slate-800"
        />
      </div>

      <CollapsePresence show={boxFee > 0}>
        <div className="flex items-center justify-between pt-1.5 text-slate-600 tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <Package size={13} aria-hidden="true" className="text-slate-600" />
            <span>餐盒打包费</span>
          </span>
          <RollingNumber
            value={formatMoney(boxFee)}
            prefix="¥"
            className="font-semibold text-slate-800"
          />
        </div>
      </CollapsePresence>

      <div className="mt-1.5 flex items-center justify-between text-slate-600 tabular-nums">
        <span className="inline-flex items-center gap-1.5">
          <Bike
            size={13}
            aria-hidden="true"
            className={deliveryFee === 0 ? 'text-emerald-700' : 'text-slate-600'}
          />
          <span>配送费</span>
        </span>
        {deliveryFee === 0 ? (
          <b className="font-bold text-emerald-700">免配送费</b>
        ) : (
          <RollingNumber
            value={formatMoney(deliveryFee)}
            prefix="¥"
            className="font-semibold text-slate-800"
          />
        )}
      </div>

      {/* 打包费 + 配送费防刺客实诚度拆解 */}
      {subtotal > 0 &&
        (() => {
          const extraFeeTotal = roundMoney(Math.max(0, boxFee) + Math.max(0, deliveryFee));
          const extraFeeRatio = subtotal > 0 ? extraFeeTotal / subtotal : 0;
          const extraFeePct = Math.round(extraFeeRatio * 100);
          const isHonestLowFee = backendFeeTag
            ? backendFeeTag.level === 'honest'
            : deliveryFee === 0 && boxFee <= 1;
          const isFeeHigh = backendFeeTag
            ? backendFeeTag.level === 'assassin'
            : !isHonestLowFee && (extraFeeTotal >= 5 || extraFeeRatio >= 0.3);

          if (isHonestLowFee) {
            return (
              <div
                aria-label="附加费用实诚度"
                className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-emerald-200/75 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] tabular-nums"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-emerald-900">
                  <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-600/12 px-2 py-0.5 text-[10px] font-extrabold text-emerald-800 ring-1 ring-emerald-300/70">
                    <ShieldCheck size={10} aria-hidden="true" />
                    <span>实诚低费</span>
                  </span>
                  <span className="truncate text-emerald-800/90">免配送低打包，吃得实在</span>
                </span>
                <span className="shrink-0 font-bold text-emerald-800">
                  {extraFeeTotal === 0
                    ? '附加费 ¥0'
                    : `打包+配 ¥${formatMoney(extraFeeTotal)}（${extraFeePct}%）`}
                </span>
              </div>
            );
          }

          if (isFeeHigh) {
            return (
              <div
                role="note"
                aria-label="附加费用偏高提醒"
                className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-amber-200/85 bg-[#FFFBF2] px-2.5 py-1.5 text-[11px] tabular-nums"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-amber-950">
                  <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-900 ring-1 ring-amber-300/75">
                    <CircleAlert size={10} aria-hidden="true" className="text-amber-700" />
                    <span>运费/打包略高</span>
                  </span>
                  <span className="truncate text-amber-900/90">
                    建议顺手凑单摊薄或换低费店
                  </span>
                </span>
                <span className="shrink-0 font-bold text-amber-900">
                  ¥{formatMoney(extraFeeTotal)} · 占 {extraFeePct}%
                </span>
              </div>
            );
          }

          return (
            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
              <span>打包+配送费合计</span>
              <span className="font-semibold text-slate-600">
                ¥{formatMoney(extraFeeTotal)}（占商品 {extraFeePct}%）
              </span>
            </div>
          );
        })()}

      <CollapsePresence show={promoDiscount > 0}>
        <div className="pt-1.5">
          <div
            key={appliedPromoLabel || `promo-${promoDiscount}`}
            className={`flex items-center justify-between gap-2 text-rose-700 tabular-nums ${
              !appliedPromoLabel ? 'promo-unlock-shimmer rounded-md' : ''
            }`}
          >
            <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold">
              <TicketPercent size={13} aria-hidden="true" className="shrink-0" />
              <span>门店满减</span>
              {appliedPromoLabel && (
                <span className="promo-unlock-shimmer truncate rounded bg-rose-50 px-1.5 py-0.5 text-[11px] font-bold text-rose-700 ring-1 ring-rose-200/80">
                  {appliedPromoLabel}
                </span>
              )}
            </span>
            <RollingNumber
              value={formatMoney(promoDiscount)}
              prefix="-¥"
              className="shrink-0 font-bold text-rose-700"
            />
          </div>
        </div>
      </CollapsePresence>

      <CollapsePresence show={showAppliedCouponRow}>
        <div className="pt-1.5">
          {appliedCoupon && (
            <div
              key={`${appliedCoupon.id}-${effectiveCouponDiscount}`}
              className="promo-unlock-shimmer flex items-center justify-between gap-2 rounded-lg bg-rose-50/85 px-2.5 py-1.5 text-rose-700 ring-1 ring-rose-200/80 tabular-nums"
            >
              <span className="inline-flex min-w-0 items-center gap-1.5 font-bold">
                <TicketPercent size={13} aria-hidden="true" className="shrink-0 text-rose-700" />
                <span className="truncate">美团个人神券（{appliedCoupon.title}）</span>
              </span>
              <RollingNumber
                value={formatMoney(effectiveCouponDiscount)}
                prefix="-¥"
                className="shrink-0 font-bold text-rose-700"
              />
            </div>
          )}
        </div>
      </CollapsePresence>

      <CollapsePresence show={!hideAddonHints && Boolean(nextPromoHint)}>
        <div className="pt-1.5">
          <div className="flex items-center justify-between gap-2 rounded-xl bg-rose-50/90 px-3 py-1.5 text-xs text-rose-800 ring-1 ring-rose-200/70">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold tabular-nums">
              <TicketPercent size={13} aria-hidden="true" className="shrink-0 text-rose-700" />
              <span className="truncate">{nextPromoHint}</span>
            </span>
            {(onSmartAddon || onReturnToShop) && (
              <button
                type="button"
                aria-expanded={onSmartAddon ? activeAddonKind === 'promo' : undefined}
                onClick={() => {
                  if (onSmartAddon) {
                    const resolvedGap = nextPromoGap || extractGapFromHint(nextPromoHint);
                    onSmartAddon(
                      'promo',
                      resolvedGap,
                      resolvedGap > 0
                        ? `还差 ¥${formatMoney(resolvedGap)} 享门店满减`
                        : '挑个搭子享下一档满减',
                    );
                  } else {
                    onReturnToShop?.(restaurantId, restaurantName);
                  }
                }}
                className={`pressable shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold transition-colors ${
                  onSmartAddon && activeAddonKind === 'promo'
                    ? 'bg-white text-rose-700 ring-1 ring-rose-300 hover:bg-rose-50'
                    : 'bg-rose-700 text-white hover:bg-rose-800'
                }`}
              >
                {onSmartAddon && activeAddonKind === 'promo' ? '收起' : '去凑单'}
              </button>
            )}
          </div>
        </div>
      </CollapsePresence>

      <CollapsePresence show={!hideAddonHints && Boolean(usePersonalCoupon && nextCouponHint)}>
        <div className="pt-1.5">
          <div className="flex items-center justify-between gap-2 rounded-xl bg-gradient-to-r from-rose-50 to-orange-50/90 px-3 py-1.5 text-xs text-rose-900 ring-1 ring-rose-300/80">
            <span className="inline-flex min-w-0 items-start gap-1.5 leading-snug font-bold tabular-nums">
              <TicketPercent
                size={13}
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-rose-700"
              />
              <span>{nextCouponHint}</span>
            </span>
            {(onSmartAddon || onReturnToShop) && (
              <button
                type="button"
                aria-expanded={onSmartAddon ? activeAddonKind === 'coupon' : undefined}
                onClick={() => {
                  if (onSmartAddon) {
                    const resolvedGap = nextCouponGap || extractGapFromHint(nextCouponHint);
                    onSmartAddon(
                      'coupon',
                      resolvedGap,
                      resolvedGap > 0
                        ? `还差 ¥${formatMoney(resolvedGap)} 解锁更大美团神券`
                        : '挑个搭子吃满神券优惠',
                    );
                  } else {
                    onReturnToShop?.(restaurantId, restaurantName);
                  }
                }}
                className={`pressable shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold transition-colors ${
                  onSmartAddon && activeAddonKind === 'coupon'
                    ? 'bg-white text-orange-800 ring-1 ring-orange-300 hover:bg-orange-50'
                    : 'bg-orange-700 text-white hover:bg-orange-800'
                }`}
              >
                {onSmartAddon && activeAddonKind === 'coupon' ? '收起' : '去凑单'}
              </button>
            )}
          </div>
        </div>
      </CollapsePresence>

      <div className="mt-2 border-t border-slate-900/[0.06] pt-2">
        {effectiveCouponDiscount > 0 ? (
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm font-extrabold text-slate-900 tabular-nums">
            <span>叠券预计实付</span>
            <div className="flex items-baseline gap-1.5">
              <RollingNumber
                value={formatMoney(effectivePreCouponTotal)}
                prefix="用券前 ¥"
                className="text-xs font-medium text-slate-600 line-through"
              />
              <RollingNumber
                value={formatMoney(effectiveAfterCoupon)}
                prefix="¥"
                className="text-lg font-extrabold text-rose-700"
              />
            </div>
          </div>
        ) : (
          <div className="flex items-baseline justify-between text-sm font-extrabold text-slate-900 tabular-nums">
            <span>{totalLabel}</span>
            <RollingNumber
              value={formatMoney(effectivePreCouponTotal)}
              prefix="¥"
              className="text-lg font-extrabold text-slate-900"
            />
          </div>
        )}
        <CollapsePresence show={effectiveCouponDiscount > 0}>
          <p className="text-pretty flex items-start gap-1 pt-1 text-[11px] leading-relaxed text-slate-600">
            <ShieldCheck
              size={12}
              aria-hidden="true"
              className="mt-0.5 shrink-0 text-emerald-700"
            />
            <span>按账户可用神券试算 · 最终用券在美团确认，绝不提前核销</span>
          </p>
        </CollapsePresence>
      </div>
    </div>
  );
}

export function CartDrawerContent({
  items,
  address,
  recentAddresses = [],
  recentAddressEntries,
  note,
  isSubmitting,
  meituanLoggedIn,
  couponRefreshKey = 0,
  onAddressChange,
  onAddressCommit,
  onSelectAddressEntry,
  onOpenAddressDialog,
  onNoteChange,
  onQuantityChange,
  onClearCart,
  onAddAddonItem,
  onSelectAddonSpec,
  onReturnToShop,
  onOpenRealMeituan,
  onHandoffToMeituan,
  onOpenMeituanAuth,
  onOpenMarketplace,
  onSyncRealOrders,
  onCouponsSynced,
  onMeituanSessionExpired,
  onQuote,
  onApplyQuote,
  onFindAlternatives,
  onSubmitOrder,
  onCheckout,
}: {
  items: CartItem[];
  address: string;
  recentAddresses?: string[];
  recentAddressEntries?: SavedAddressEntry[];
  note: string;
  isSubmitting: boolean;
  meituanLoggedIn?: boolean;
  couponRefreshKey?: number;
  onAddressChange: (value: string) => void;
  onAddressCommit?: (value: string) => void;
  onSelectAddressEntry?: (entry: SavedAddressEntry) => void;
  onOpenAddressDialog?: () => void;
  onNoteChange: (value: string) => void;
  onQuantityChange: (id: string, quantity: number) => void;
  onClearCart?: () => void;
  onAddAddonItem?: (restaurant: Restaurant, item: MenuItem) => void;
  onSelectAddonSpec?: (restaurant: Restaurant, item: MenuItem) => void;
  onReturnToShop?: (restaurantId: string, restaurantName: string) => void;
  onOpenRealMeituan?: (target: MeituanOpenTarget) => Promise<void>;
  onHandoffToMeituan?: (
    restaurantId: string,
    lines: CartItem[],
  ) => Promise<MeituanCartHandoffResponse | undefined | void>;
  onOpenMeituanAuth?: () => void;
  onOpenMarketplace?: () => void;
  onSyncRealOrders?: () => Promise<void>;
  onCouponsSynced?: () => void;
  onMeituanSessionExpired?: (reason?: string) => void;
  onQuote?: (items: CartItem[], useCoupon?: boolean) => Promise<CheckoutQuote>;
  onApplyQuote: (quote: CheckoutQuote) => void;
  onFindAlternatives: () => void;
  onSubmitOrder?: (
    items: CartItem[],
    address: string,
    note: string,
    useCoupon?: boolean,
  ) => Promise<Order | void>;
  onCheckout?: (items: CartItem[], useCoupon?: boolean) => Promise<void>;
}) {
  const reduced = useReducedMotion();
  const { flyFromElement } = useFlyToBag();
  const [step, setStep] = useState<'edit' | 'review'>('edit');
  const [stepDirection, setStepDirection] = useState<1 | -1>(1);
  const [addressTouched, setAddressTouched] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [bridgeError, setBridgeError] = useState('');
  const [quote, setQuote] = useState<CheckoutQuote | null>(null);
  const [isQuoting, setIsQuoting] = useState(false);
  const [isSimulatingOrder, setIsSimulatingOrder] = useState(false);
  const [isOpeningMeituan, setIsOpeningMeituan] = useState(false);
  const [isHandingOff, setIsHandingOff] = useState(false);
  const [handoffResult, setHandoffResult] = useState<MeituanCartHandoffResponse | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [isSyncingOrders, setIsSyncingOrders] = useState(false);
  const [personalCoupons, setPersonalCoupons] = useState<MeituanCoupon[]>([]);
  const [isSyncingCoupons, setIsSyncingCoupons] = useState(false);
  const [couponSyncNote, setCouponSyncNote] = useState('');
  const [usePersonalCoupon, setUsePersonalCoupon] = useState(true);
  const [addonGoal, setAddonGoal] = useState<CartAddonGoal | null>(null);
  const [addonLoading, setAddonLoading] = useState(false);
  const [addonItems, setAddonItems] = useState<ShopAddonSuggestion[]>([]);
  const [addonFallbackNotice, setAddonFallbackNotice] = useState('');
  const [confirmClearCart, setConfirmClearCart] = useState(false);
  const addressRef = useRef<HTMLInputElement>(null);
  const smartAddonAnchorRef = useRef<HTMLDivElement>(null);
  const quoteSeqRef = useRef(0);
  const keepReviewOnNextCartChangeRef = useRef(false);
  const stepRef = useRef<'edit' | 'review'>('edit');
  const usePersonalCouponRef = useRef(true);
  const itemsRef = useRef(items);
  const onQuoteRef = useRef(onQuote);
  const prevCartSignatureRef = useRef('');
  const addonSeqRef = useRef(0);
  const addonLastKeyRef = useRef('');
  const addonAbortRef = useRef<AbortController | null>(null);
  const addonDebounceTimerRef = useRef<number | null>(null);
  const copyResetTimerRef = useRef<number | null>(null);
  const addonBaselineRef = useRef<{
    restaurantId: string;
    promoDiscount: number;
    couponDiscount: number;
  }>({ restaurantId: '', promoDiscount: 0, couponDiscount: 0 });

  const clearPendingAddonRequest = () => {
    if (addonDebounceTimerRef.current !== null) {
      window.clearTimeout(addonDebounceTimerRef.current);
      addonDebounceTimerRef.current = null;
    }
    addonAbortRef.current?.abort();
    addonAbortRef.current = null;
  };

  const clearCopyResetTimer = () => {
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearPendingAddonRequest();
      clearCopyResetTimer();
    };
  }, []);

  stepRef.current = step;
  usePersonalCouponRef.current = usePersonalCoupon;
  itemsRef.current = items;
  onQuoteRef.current = onQuote;

  const goToStep = (next: 'edit' | 'review') => {
    setStepDirection(next === 'review' ? 1 : -1);
    setStep(next);
  };

  const firstRestaurant = items[0]?.restaurant ?? null;
  const isRealShopNow = Boolean(
    firstRestaurant?.sourceType === 'live_real' || quote?.restaurant?.sourceType === 'live_real',
  );

  const subtotal = items.reduce((sum, line) => sum + getLineUnitPrice(line) * line.quantity, 0);
  const estimatedBoxFee = items.reduce((sum, line) => sum + getLineBoxFee(line), 0);
  const deliveryFee = items[0]?.restaurant.deliveryFee || 0;
  const localPromo = evaluateLocalPromo(subtotal, items[0]?.restaurant.discountTiers);
  const minOrderGap = Math.max(0, (items[0]?.restaurant.minOrderAmount || 0) - subtotal);
  const total = Math.max(0, roundMoney(subtotal + estimatedBoxFee + deliveryFee - localPromo.discount));
  const localEligibleBase = Math.max(0, roundMoney(subtotal + estimatedBoxFee - localPromo.discount));
  const localPersonalCoupon =
    meituanLoggedIn && isRealShopNow && usePersonalCoupon && personalCoupons.length > 0
      ? evaluateLocalPersonalCoupon(localEligibleBase, total, firstRestaurant, personalCoupons)
      : {
          appliedCoupon: null as MeituanCoupon | null,
          couponDiscount: 0,
          nextCouponHint: null as string | null,
          nextCouponGap: 0,
          estimatedAfterCoupon: total,
        };
  const step1EffectiveTotal =
    localPersonalCoupon.couponDiscount > 0 ? localPersonalCoupon.estimatedAfterCoupon : total;
  const step1TotalSaved = roundMoney(localPromo.discount + localPersonalCoupon.couponDiscount);
  const totalItemCount = items.reduce((sum, line) => sum + line.quantity, 0);
  const isSimulateBusy = isSubmitting || isSimulatingOrder;

  useEffect(() => {
    if (!meituanLoggedIn || !isRealShopNow) {
      setPersonalCoupons([]);
      setCouponSyncNote('');
      return;
    }
    let cancelled = false;
    api
      .meituanCoupons(false)
      .then(res => {
        if (cancelled) return;
        setPersonalCoupons(Array.isArray(res.coupons) ? res.coupons : []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [meituanLoggedIn, isRealShopNow, couponRefreshKey]);

  const cartSignature = items
    .map(
      line =>
        `${line.id}:${line.menuItem.id}:${line.quantity}:${getLineUnitPrice(line)}:${line.selectedSkuId || ''}:${line.selectedSpec || ''}:${line.boxFee ?? line.menuItem.boxFee ?? 0}:${line.restaurant.deliveryFee}`,
    )
    .join('|');

  const quotedItems: CartItem[] = quote?.restaurant ? mapQuoteItemsToCart(items, quote) : items;

  const reviewSubtotal = quote?.currentSubtotal ?? subtotal;
  const reviewBoxFee = quote?.boxFee ?? estimatedBoxFee;
  const reviewDeliveryFee = quote?.deliveryFee ?? deliveryFee;
  const reviewPromoDiscount = quote?.promoDiscount ?? localPromo.discount;
  const reviewAppliedPromoLabel = quote?.appliedPromoLabel ?? localPromo.appliedLabel;
  const reviewNextPromoHint = quote?.nextPromoHint ?? localPromo.nextHint;
  const reviewTotal =
    quote?.preCouponTotal ??
    quote?.totalAmount ??
    quote?.currentTotal ??
    Math.max(0, roundMoney(reviewSubtotal + reviewBoxFee + reviewDeliveryFee - reviewPromoDiscount));

  const reviewEligibleBase = Math.max(
    0,
    roundMoney(reviewSubtotal + reviewBoxFee - reviewPromoDiscount),
  );
  const quoteHasCouponFields = Boolean(
    quote &&
      (quote.appliedCoupon !== undefined ||
        quote.couponDiscount !== undefined ||
        quote.nextCouponHint !== undefined ||
        quote.estimatedAfterCoupon !== undefined),
  );
  const reviewFallbackCoupon =
    meituanLoggedIn && isRealShopNow && usePersonalCoupon && personalCoupons.length > 0
      ? evaluateLocalPersonalCoupon(
          reviewEligibleBase,
          reviewTotal,
          quote?.restaurant ?? firstRestaurant,
          personalCoupons,
        )
      : {
          appliedCoupon: null as MeituanCoupon | null,
          couponDiscount: 0,
          nextCouponHint: null as string | null,
          nextCouponGap: 0,
          estimatedAfterCoupon: reviewTotal,
        };
  const reviewAppliedCoupon =
    meituanLoggedIn && isRealShopNow && usePersonalCoupon
      ? quoteHasCouponFields
        ? (quote?.appliedCoupon ?? null)
        : reviewFallbackCoupon.appliedCoupon
      : null;
  const reviewCouponDiscount =
    meituanLoggedIn && isRealShopNow && usePersonalCoupon
      ? quoteHasCouponFields
        ? Math.max(0, quote?.couponDiscount ?? 0)
        : reviewFallbackCoupon.couponDiscount
      : 0;
  const reviewNextCouponHint =
    meituanLoggedIn && isRealShopNow && usePersonalCoupon
      ? quoteHasCouponFields
        ? (quote?.nextCouponHint ?? null)
        : reviewFallbackCoupon.nextCouponHint
      : null;
  const reviewEstimatedAfterCoupon =
    reviewCouponDiscount > 0
      ? quoteHasCouponFields && quote?.estimatedAfterCoupon !== undefined
        ? quote.estimatedAfterCoupon
        : reviewTotal > 0
          ? Math.max(0.01, roundMoney(reviewTotal - reviewCouponDiscount))
          : 0
      : reviewTotal;

  const couponDisplayCount = personalCoupons.reduce(
    (sum, c) => sum + Math.max(1, c.count || 1),
    0,
  );

  const reviewNextPromoGap = reviewNextPromoHint
    ? extractGapFromHint(reviewNextPromoHint) || localPromo.nextGap
    : 0;
  const reviewNextCouponGap = reviewNextCouponHint
    ? extractGapFromHint(reviewNextCouponHint) || reviewFallbackCoupon.nextCouponGap
    : 0;

  const cartItemIdsKey = Array.from(new Set(items.map(line => line.menuItem.id)))
    .sort()
    .join(',');

  const activeCartRestaurantId = firstRestaurant?.id ?? '';

  const liveGoalGap = (() => {
    if (!addonGoal) return 0;
    if (addonGoal.kind === 'coupon') {
      return step === 'review'
        ? usePersonalCoupon
          ? reviewNextCouponGap
          : 0
        : usePersonalCoupon
          ? localPersonalCoupon.nextCouponGap
          : 0;
    }
    if (addonGoal.kind === 'promo') {
      return step === 'review' ? reviewNextPromoGap : localPromo.nextGap;
    }
    return step === 'review' ? (quote?.minOrderGap ?? minOrderGap) : minOrderGap;
  })();

  const activePromoDiscountNow = step === 'review' ? reviewPromoDiscount : localPromo.discount;
  const activeCouponDiscountNow =
    step === 'review' ? reviewCouponDiscount : localPersonalCoupon.couponDiscount;

  const loadInlineAddons = (
    targetRestaurant: Restaurant,
    kind: CartAddonKind,
    gapAmount: number,
    label: string,
    fallbackToShopOnEmpty: boolean,
  ) => {
    clearPendingAddonRequest();
    const controller = new AbortController();
    addonAbortRef.current = controller;
    const seq = ++addonSeqRef.current;
    const normalizedGap = Math.max(0.01, roundMoney(gapAmount));
    const excludeIds = cartItemIdsKey ? cartItemIdsKey.split(',') : [];
    addonLastKeyRef.current = `${targetRestaurant.id}|${kind}|${normalizedGap.toFixed(2)}|${cartItemIdsKey}`;
    setAddonGoal({ kind, gap: normalizedGap, label, restaurant: targetRestaurant });
    setAddonFallbackNotice('');
    setAddonLoading(true);

    fetchShopAddonsWithAbort(targetRestaurant.id, normalizedGap, excludeIds, 5, controller.signal)
      .then(res => {
        if (controller.signal.aborted || seq !== addonSeqRef.current) return;
        if (Array.isArray(res.items) && res.items.length > 0) {
          setAddonItems(res.items);
          return;
        }
        setAddonItems([]);
        if (fallbackToShopOnEmpty && onReturnToShop) {
          setAddonGoal(null);
          onReturnToShop(targetRestaurant.id, targetRestaurant.name);
        } else {
          setAddonFallbackNotice('这家店暂未缓存小食凑单列表，点右下角逛完整菜单挑选吧。');
        }
      })
      .catch(reason => {
        if (
          controller.signal.aborted ||
          (reason instanceof DOMException && reason.name === 'AbortError') ||
          seq !== addonSeqRef.current
        ) {
          return;
        }
        setAddonItems([]);
        if (fallbackToShopOnEmpty && onReturnToShop) {
          setAddonGoal(null);
          onReturnToShop(targetRestaurant.id, targetRestaurant.name);
        } else {
          setAddonFallbackNotice('暂时没拉到凑单推荐，点右下角逛完整菜单挑选吧。');
        }
      })
      .finally(() => {
        if (addonAbortRef.current === controller) {
          addonAbortRef.current = null;
        }
        if (!controller.signal.aborted && seq === addonSeqRef.current) {
          setAddonLoading(false);
        }
      });
  };

  const handleTriggerSmartAddon = (
    kind: CartAddonKind,
    gap: number,
    label: string,
    targetRestaurant?: Restaurant | null,
  ) => {
    const rest = targetRestaurant ?? quote?.restaurant ?? firstRestaurant;
    if (!rest) return;
    if (!onAddAddonItem) {
      onReturnToShop?.(rest.id, rest.name);
      return;
    }
    if (addonGoal && addonGoal.kind === kind && addonGoal.restaurant.id === rest.id) {
      clearPendingAddonRequest();
      addonSeqRef.current += 1;
      addonLastKeyRef.current = '';
      setAddonGoal(null);
      setAddonLoading(false);
      return;
    }
    addonBaselineRef.current = {
      restaurantId: rest.id,
      promoDiscount: activePromoDiscountNow,
      couponDiscount: activeCouponDiscountNow,
    };
    setAddonItems([]);
    loadInlineAddons(rest, kind, gap > 0 ? gap : 5, label, true);
  };

  const handlePickCartAddon = (addon: ShopAddonSuggestion, sourceEl?: HTMLElement | null) => {
    if (!addonGoal) return;
    if (hasSelectableSpecs(addon.item) && onSelectAddonSpec) {
      onSelectAddonSpec(addonGoal.restaurant, addon.item);
      return;
    }
    if (!onAddAddonItem) return;
    if (step === 'review') {
      keepReviewOnNextCartChangeRef.current = true;
    }
    onAddAddonItem(addonGoal.restaurant, addon.item);
    flyFromElement(sourceEl);
    if (addon.meetsGap) {
      clearPendingAddonRequest();
      addonSeqRef.current += 1;
      addonLastKeyRef.current = '';
      setAddonGoal(null);
      setAddonLoading(false);
    }
  };

  // Auto-collapse or silently refresh inline add-on tray when cart items/discounts update (200ms debounced + AbortController)
  useEffect(() => {
    if (!addonGoal) return;
    if (
      !items.length ||
      !activeCartRestaurantId ||
      addonGoal.restaurant.id !== activeCartRestaurantId
    ) {
      clearPendingAddonRequest();
      addonSeqRef.current += 1;
      addonLastKeyRef.current = '';
      setAddonGoal(null);
      setAddonItems([]);
      setAddonLoading(false);
      return;
    }
    const unlockedCoupon =
      addonGoal.kind === 'coupon' &&
      activeCouponDiscountNow > addonBaselineRef.current.couponDiscount + 1e-6;
    const unlockedPromo =
      addonGoal.kind === 'promo' &&
      activePromoDiscountNow > addonBaselineRef.current.promoDiscount + 1e-6;

    if (liveGoalGap <= 0 || unlockedCoupon || unlockedPromo) {
      clearPendingAddonRequest();
      addonSeqRef.current += 1;
      addonLastKeyRef.current = '';
      setAddonGoal(null);
      setAddonLoading(false);
      return;
    }

    const nextFetchKey = `${addonGoal.restaurant.id}|${addonGoal.kind}|${roundMoney(liveGoalGap).toFixed(2)}|${cartItemIdsKey}`;
    if (nextFetchKey !== addonLastKeyRef.current) {
      const nextLabel =
        addonGoal.kind === 'coupon'
          ? `还差 ¥${formatMoney(liveGoalGap)} 解锁更大美团神券`
          : addonGoal.kind === 'promo'
            ? `还差 ¥${formatMoney(liveGoalGap)} 享门店满减`
            : `还差 ¥${formatMoney(liveGoalGap)} 达到起送价`;
      if (addonDebounceTimerRef.current !== null) {
        window.clearTimeout(addonDebounceTimerRef.current);
      }
      addonDebounceTimerRef.current = window.setTimeout(() => {
        addonDebounceTimerRef.current = null;
        loadInlineAddons(addonGoal.restaurant, addonGoal.kind, liveGoalGap, nextLabel, false);
      }, 200);
      return () => {
        if (addonDebounceTimerRef.current !== null) {
          window.clearTimeout(addonDebounceTimerRef.current);
          addonDebounceTimerRef.current = null;
        }
      };
    }
  }, [
    addonGoal,
    items.length,
    activeCartRestaurantId,
    liveGoalGap,
    activeCouponDiscountNow,
    activePromoDiscountNow,
    cartItemIdsKey,
  ]);

  const runQuoteRequest = async (
    targetItems: CartItem[],
    nextUseCoupon: boolean,
    opts?: { silent?: boolean; stayInReview?: boolean },
  ) => {
    const seq = ++quoteSeqRef.current;
    if (!opts?.silent) {
      setIsQuoting(true);
    }
    try {
      const fn = onQuoteRef.current;
      const nextQuote = fn
        ? await fn(targetItems, nextUseCoupon)
        : await api.checkoutQuote(targetItems, nextUseCoupon);
      if (seq !== quoteSeqRef.current) return null;
      setQuote(nextQuote);
      if (Array.isArray(nextQuote.availableCoupons) && nextQuote.availableCoupons.length > 0) {
        setPersonalCoupons(nextQuote.availableCoupons);
      }
      if (opts?.stayInReview) {
        if (!nextQuote.canCheckout) {
          goToStep('edit');
        }
      } else if (!opts?.silent && nextQuote.canCheckout) {
        goToStep('review');
      }
      return nextQuote;
    } catch (reason) {
      if (seq !== quoteSeqRef.current) return null;
      if (!opts?.silent) {
        setSubmitError(
          reason instanceof Error
            ? `${reason.message}，请稍后重新核对。`
            : '暂时无法核对价格与库存，请稍后重试。',
        );
      }
      return null;
    } finally {
      if (!opts?.silent && seq === quoteSeqRef.current) {
        setIsQuoting(false);
      }
    }
  };

  // 当跨视图同步了神券且正处于核对页时，静默刷新核价以同步最新神券试算
  const prevCouponRefreshKeyRef = useRef(couponRefreshKey);
  useEffect(() => {
    if (prevCouponRefreshKeyRef.current === couponRefreshKey) return;
    prevCouponRefreshKeyRef.current = couponRefreshKey;
    if (stepRef.current === 'review' && isRealShopNow && itemsRef.current.length > 0) {
      void runQuoteRequest(itemsRef.current, usePersonalCouponRef.current, { silent: true });
    }
  }, [couponRefreshKey, isRealShopNow]);

  const handleSyncCoupons = async () => {
    if (isSyncingCoupons) return;
    if (!meituanLoggedIn) {
      onOpenMeituanAuth?.();
      return;
    }
    setIsSyncingCoupons(true);
    setCouponSyncNote('');
    try {
      const res = await api.meituanSyncCoupons();
      if (res.sessionExpired) {
        const syncWarning = (res as { syncWarning?: string | null }).syncWarning;
        const msg = syncWarning || res.error || '美团登录已过期，请先重新连接美团';
        setCouponSyncNote(msg);
        onMeituanSessionExpired?.(msg);
        return;
      }
      const nextCoupons = Array.isArray(res.coupons) ? res.coupons : [];
      setPersonalCoupons(nextCoupons);
      onCouponsSynced?.();
      if (nextCoupons.length > 0) {
        const count = res.count || nextCoupons.reduce((sum, c) => sum + Math.max(1, c.count || 1), 0);
        const maxAmt =
          res.maxAmount || nextCoupons.reduce((max, c) => Math.max(max, c.amount || 0), 0);
        setCouponSyncNote(`已同步 ${count} 张可用神券，最高可减 ¥${formatMoney(maxAmt)}`);
        if (step === 'review' && quotedItems.length > 0) {
          void runQuoteRequest(quotedItems, usePersonalCoupon, { silent: true });
        }
      } else {
        setCouponSyncNote(res.error || '当前美团账户暂无可用外卖红包');
      }
    } catch (reason) {
      setCouponSyncNote(reason instanceof Error ? reason.message : '同步美团神券失败，请稍后重试');
    } finally {
      setIsSyncingCoupons(false);
    }
  };

  const handleTogglePersonalCoupon = () => {
    const nextEnabled = !usePersonalCoupon;
    setUsePersonalCoupon(nextEnabled);
    if (step === 'review' && isRealShopNow && quotedItems.length > 0) {
      void runQuoteRequest(quotedItems, nextEnabled, { silent: true });
    }
  };

  useEffect(() => {
    if (!prevCartSignatureRef.current) {
      prevCartSignatureRef.current = cartSignature;
      return;
    }
    if (prevCartSignatureRef.current === cartSignature) return;
    prevCartSignatureRef.current = cartSignature;
    setConfirmClearCart(false);

    if (
      keepReviewOnNextCartChangeRef.current &&
      stepRef.current === 'review' &&
      itemsRef.current.length > 0
    ) {
      keepReviewOnNextCartChangeRef.current = false;
      setSubmitError('');
      setBridgeError('');
      setHandoffResult(null);
      clearCopyResetTimer();
      setCopyState('idle');
      void runQuoteRequest(itemsRef.current, usePersonalCouponRef.current, { stayInReview: true });
      return;
    }

    keepReviewOnNextCartChangeRef.current = false;
    quoteSeqRef.current += 1;
    setIsQuoting(false);
    setIsSimulatingOrder(false);
    setStepDirection(-1);
    setStep('edit');
    setSubmitError('');
    setBridgeError('');
    setQuote(null);
    setHandoffResult(null);
    clearCopyResetTimer();
    setCopyState('idle');
  }, [cartSignature]);

  const handleOpenMeituanAction = async (target: MeituanOpenTarget) => {
    setBridgeError('');
    if (!meituanLoggedIn) {
      onOpenMeituanAuth?.();
      return;
    }
    if (!onOpenRealMeituan || isOpeningMeituan) return;
    setIsOpeningMeituan(true);
    try {
      await onOpenRealMeituan(target);
    } catch (reason) {
      setBridgeError(reason instanceof Error ? reason.message : '打开美团门店页失败，请稍后重试');
    } finally {
      setIsOpeningMeituan(false);
    }
  };

  // Safe last-mile handoff to Meituan cart — NEVER auto-pays!
  const handleHandoffToMeituanAction = async () => {
    setBridgeError('');
    if (!meituanLoggedIn) {
      onOpenMeituanAuth?.();
      return;
    }
    const targetRestaurantId = quote?.restaurant?.id || items[0]?.restaurant.id;
    if (!targetRestaurantId) return;

    if (onHandoffToMeituan) {
      if (isHandingOff) return;
      setIsHandingOff(true);
      try {
        const res = await onHandoffToMeituan(targetRestaurantId, quotedItems);
        if (res) {
          setHandoffResult(res);
          if (res.sessionExpired) {
            onMeituanSessionExpired?.(res.message || '美团登录态已过期，请重新连接');
          }
        }
      } catch (reason) {
        setBridgeError(
          reason instanceof Error ? reason.message : '带入美团购物车失败，请稍后重试',
        );
      } finally {
        setIsHandingOff(false);
      }
      return;
    }

    await handleOpenMeituanAction({
      url: quote?.platformOrderUrl || undefined,
      restaurantId: targetRestaurantId,
    });
  };

  const handleCopyChecklist = async () => {
    const restName = quote?.restaurant?.name || items[0]?.restaurant.name || '美团门店';
    const dishLines = quotedItems.map((line, index) => {
      const unit = getLineUnitPrice(line);
      const specPart = line.selectedSpec ? `（${line.selectedSpec}）` : '';
      return `${index + 1}. ${line.menuItem.name}${specPart} ×${line.quantity}（¥${formatMoney(unit * line.quantity)}）`;
    });
    const feeDetails = [
      reviewDeliveryFee === 0 ? '免配送费' : `配送 ¥${formatMoney(reviewDeliveryFee)}`,
      ...(reviewBoxFee > 0 ? [`餐盒 ¥${formatMoney(reviewBoxFee)}`] : []),
      ...(reviewPromoDiscount > 0 ? [`门店满减 -¥${formatMoney(reviewPromoDiscount)}`] : []),
      ...(reviewCouponDiscount > 0 && reviewAppliedCoupon
        ? [`神券试算（${reviewAppliedCoupon.title}） -¥${formatMoney(reviewCouponDiscount)}`]
        : []),
    ].join(' · ');
    const blocks = [
      `【${restName}】点单清单`,
      ...dishLines,
      reviewCouponDiscount > 0
        ? `叠券预计实付：¥${formatMoney(reviewEstimatedAfterCoupon)}（用券前 ¥${formatMoney(reviewTotal)}，${feeDetails}；最终用券以美团确认页为准）`
        : `预计到手：¥${formatMoney(reviewTotal)}（${feeDetails}）`,
    ];
    if (address.trim()) blocks.push(`送达地址：${address.trim()}`);
    if (note.trim()) blocks.push(`订单备注：${note.trim()}`);
    try {
      if (!navigator.clipboard?.writeText) {
        setCopyState('failed');
        return;
      }
      await navigator.clipboard.writeText(blocks.join('\n'));
      setCopyState('copied');
      clearCopyResetTimer();
      copyResetTimerRef.current = window.setTimeout(() => {
        copyResetTimerRef.current = null;
        setCopyState('idle');
      }, 2600);
    } catch {
      clearCopyResetTimer();
      setCopyState('failed');
    }
  };

  const handleSyncOrdersAction = async () => {
    setBridgeError('');
    if (!meituanLoggedIn) {
      onOpenMeituanAuth?.();
      return;
    }
    if (!onSyncRealOrders || isSyncingOrders) return;
    setIsSyncingOrders(true);
    try {
      await onSyncRealOrders();
    } catch (reason) {
      setBridgeError(reason instanceof Error ? reason.message : '同步美团订单失败，请稍后重试');
    } finally {
      setIsSyncingOrders(false);
    }
  };

  const reviewOrder = async (event: FormEvent) => {
    event.preventDefault();
    if (isQuoting || isSimulateBusy) return;
    setAddressTouched(true);
    setSubmitError('');
    setBridgeError('');
    setQuote(null);
    if (!address.trim()) {
      addressRef.current?.focus();
      return;
    }
    if (minOrderGap > 0) return;
    await runQuoteRequest(items, usePersonalCoupon);
  };

  const handleSimulateCheckoutFromEdit = async () => {
    if (isSimulateBusy || isQuoting) return;
    setAddressTouched(true);
    setSubmitError('');
    setBridgeError('');
    if (!address.trim()) {
      addressRef.current?.focus();
      return;
    }
    if (minOrderGap > 0) return;

    const seq = ++quoteSeqRef.current;
    setIsSimulatingOrder(true);
    try {
      let resolvedItems = items;
      if (quote?.canCheckout && quote.restaurant) {
        resolvedItems = mapQuoteItemsToCart(items, quote);
      } else {
        const fn = onQuoteRef.current;
        const nextQuote = fn
          ? await fn(items, usePersonalCoupon)
          : await api.checkoutQuote(items, usePersonalCoupon);
        if (seq !== quoteSeqRef.current) return;
        setQuote(nextQuote);
        if (Array.isArray(nextQuote.availableCoupons) && nextQuote.availableCoupons.length > 0) {
          setPersonalCoupons(nextQuote.availableCoupons);
        }
        if (!nextQuote.canCheckout) {
          return;
        }
        resolvedItems = mapQuoteItemsToCart(items, nextQuote);
      }

      if (onSubmitOrder) {
        await onSubmitOrder(resolvedItems, address.trim(), note.trim(), usePersonalCoupon);
      } else if (onCheckout) {
        await onCheckout(resolvedItems, usePersonalCoupon);
      }
    } catch (reason) {
      if (seq !== quoteSeqRef.current) return;
      const message = reason instanceof Error ? reason.message : '模拟下单没有提交成功，请稍后重试。';
      setSubmitError(`${message}，请检查后重试。`);
    } finally {
      if (seq === quoteSeqRef.current) {
        setIsSimulatingOrder(false);
      }
    }
  };

  const placeOrder = async () => {
    if (isSimulateBusy) return;
    setAddressTouched(true);
    setSubmitError('');
    setBridgeError('');
    if (!address.trim()) {
      goToStep('edit');
      window.setTimeout(() => addressRef.current?.focus(), 60);
      return;
    }
    try {
      if (onSubmitOrder) {
        await onSubmitOrder(quotedItems, address.trim(), note.trim(), usePersonalCoupon);
      } else if (onCheckout) {
        await onCheckout(quotedItems, usePersonalCoupon);
      }
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '订单没有提交成功，请稍后重试。';
      if (message.includes('重新核对') || message.includes('已变化')) {
        goToStep('edit');
        setQuote(null);
        setSubmitError(`${message}，已返回购物袋。`);
      } else {
        setSubmitError(`${message}，请检查后重试。`);
      }
    }
  };

  if (!items.length) {
    return (
      <EmptyState
        title="购物袋还是空的"
        description="从小呆推荐或美团逛店里选一份喜欢的吧。"
        actionLabel={onOpenMarketplace ? '去美团逛店' : undefined}
        onAction={onOpenMarketplace}
      />
    );
  }

  const currentRestaurant = items[0].restaurant;
  // Rely on sourceType === 'live_real' (never treat demo/mock shops as real Meituan checkout!)
  const isRealMeituanShop =
    currentRestaurant.sourceType === 'live_real' || quote?.restaurant?.sourceType === 'live_real';
  const hasRealMeituanCheckout =
    isRealMeituanShop && Boolean(onHandoffToMeituan || quote?.platformOrderUrl);
  const isRealMeituanCart = Boolean(
    hasRealMeituanCheckout && (onHandoffToMeituan || onOpenRealMeituan || onOpenMeituanAuth),
  );

  const addressInvalid = addressTouched && !address.trim();

  // Determine whether quote differences actually warrant "按实时信息更新"
  const quoteStoreOpen = quote?.restaurant?.isOpen !== false;
  const quoteHasRealDiff = Boolean(
    quote &&
      (quote.unavailableItems.length > 0 ||
        quote.quantityAdjustments.length > 0 ||
        quote.priceChanged ||
        quote.deliveryFeeChanged),
  );
  const canApplyQuoteDiff = Boolean(
    quote && quote.restaurant && quote.items.length > 0 && quoteStoreOpen && quoteHasRealDiff,
  );
  const quoteMinOrderGap = quote?.minOrderGap ?? 0;

  const stepVariants = {
    enter: (dir: number) => (reduced ? { opacity: 0 } : { opacity: 0, x: dir * 20 }),
    center: reduced ? { opacity: 1 } : { opacity: 1, x: 0 },
    exit: (dir: number) => (reduced ? { opacity: 0 } : { opacity: 0, x: -dir * 20 }),
  };

  return (
    <div className="-mx-5 flex min-h-full flex-col gap-4 overflow-x-clip px-5">
      {/* 2-step indicator with GPU scaleX connecting bar */}
      <div
        className="flex items-center gap-2 rounded-full bg-[#F4EFE8] px-3.5 py-2 text-xs font-semibold ring-1 ring-orange-900/[0.05]"
        aria-label="结算进度"
      >
        <span
          className={`inline-flex items-center gap-1.5 transition-colors duration-200 ${
            step === 'edit' ? 'text-slate-900' : 'text-emerald-700'
          }`}
        >
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white shadow-2xs tabular-nums">
            <AnimatePresence mode="wait" initial={false}>
              {step === 'review' ? (
                <motion.span
                  key="step1-done"
                  initial={reduced ? { opacity: 0 } : { scale: 0.65, opacity: 0 }}
                  animate={reduced ? { opacity: 1 } : { scale: 1, opacity: 1 }}
                  exit={reduced ? { opacity: 0 } : { scale: 0.65, opacity: 0 }}
                  transition={reduced ? { duration: 0.01 } : SPRING_SNAPPY}
                  className="inline-flex items-center justify-center"
                >
                  <CheckCircle2 size={13} aria-hidden="true" />
                </motion.span>
              ) : (
                <motion.span
                  key="step1-num"
                  initial={reduced ? { opacity: 0 } : { scale: 0.75, opacity: 0 }}
                  animate={reduced ? { opacity: 1 } : { scale: 1, opacity: 1 }}
                  exit={reduced ? { opacity: 0 } : { scale: 0.75, opacity: 0 }}
                  transition={reduced ? { duration: 0.01 } : SPRING_SNAPPY}
                >
                  1
                </motion.span>
              )}
            </AnimatePresence>
          </span>
          编辑订单
        </span>
        <span
          className="relative h-0.5 flex-1 overflow-hidden rounded-full bg-orange-900/[0.12]"
          aria-hidden="true"
        >
          <motion.div
            initial={false}
            animate={{ scaleX: step === 'review' ? 1 : 0 }}
            transition={reduced ? { duration: 0.01 } : SPRING_SMOOTH}
            className="absolute inset-0 origin-left rounded-full bg-gradient-to-r from-emerald-500 to-orange-600 will-change-transform"
          />
        </span>
        <span
          className={`inline-flex items-center gap-1.5 transition-colors duration-200 ${
            step === 'review' ? 'text-slate-900' : 'text-slate-600'
          }`}
        >
          <span
            className={`flex h-5 w-5 items-center justify-center rounded-full shadow-2xs transition-colors duration-200 tabular-nums ${
              step === 'review' ? 'bg-orange-600 text-white' : 'bg-white text-slate-600'
            }`}
          >
            2
          </span>
          核对提交
        </span>
      </div>

      <AnimatePresence mode="wait" initial={false} custom={stepDirection}>
        {step === 'edit' ? (
          <motion.form
            key="cart-step-edit"
            custom={stepDirection}
            variants={stepVariants}
            initial="enter"
            animate="center"
            exit="exit"
            transition={reduced ? { duration: 0.01 } : { duration: 0.18, ease: EXPO_OUT }}
            onSubmit={reviewOrder}
            noValidate
            className="flex flex-1 flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between gap-2 rounded-[22px] border border-slate-900/[0.07] bg-white px-4 py-3 text-xs shadow-[0_4px_16px_-10px_rgba(15,23,42,0.08)]">
                <span className="inline-flex min-w-0 items-center gap-1.5 font-bold text-slate-900">
                  <Store size={14} aria-hidden="true" className="shrink-0 text-orange-700" />
                  <span className="truncate">{currentRestaurant.name}</span>
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <small className="text-slate-600 tabular-nums">
                    起送 ¥{formatMoney(currentRestaurant.minOrderAmount)}
                  </small>
                  {onClearCart &&
                    (confirmClearCart ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-2.5 py-0.5 ring-1 ring-rose-200/80">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmClearCart(false);
                            onClearCart();
                          }}
                          className="pressable font-bold text-rose-700 transition-colors hover:text-rose-800"
                        >
                          确认清空
                        </button>
                        <span aria-hidden="true" className="text-rose-300">
                          ·
                        </span>
                        <button
                          type="button"
                          onClick={() => setConfirmClearCart(false)}
                          className="pressable font-medium text-slate-600 transition-colors hover:text-slate-900"
                        >
                          取消
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        aria-label="清空购物袋"
                        onClick={() => setConfirmClearCart(true)}
                        className="pressable inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-700"
                      >
                        <Trash2 size={11} aria-hidden="true" />
                        <span>清空</span>
                      </button>
                    ))}
                </div>
              </div>

              <div className="mt-4 -mb-2">
                <AnimatePresence initial={false}>
                  {items.map(line => {
                    const isLastUnit = line.quantity <= 1;
                    const unitPrice = getLineUnitPrice(line);
                    const lineBoxFee = getLineBoxFee(line);
                    return (
                      <motion.div
                        key={line.id}
                        initial={reduced ? false : { opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={
                          reduced
                            ? { opacity: 0 }
                            : { opacity: 0, height: 0, scale: 0.97 }
                        }
                        transition={
                          reduced ? { duration: 0.01 } : { duration: 0.2, ease: EXPO_OUT }
                        }
                        className="overflow-hidden"
                      >
                        <div className="pb-2">
                          <div className="flex items-center gap-3 rounded-[22px] border border-slate-900/[0.07] bg-white p-3 shadow-[0_4px_16px_-10px_rgba(15,23,42,0.08)]">
                            <div className="h-12 w-12 shrink-0 overflow-hidden rounded-2xl border border-orange-900/[0.06] bg-[#FAF7F2]">
                              <DishImage
                                src={line.menuItem.imageUrl}
                                alt={line.menuItem.name}
                                category={line.menuItem.category}
                                iconSize={18}
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <strong className="block truncate text-xs font-bold text-slate-900">
                                {line.menuItem.name}
                              </strong>
                              {line.selectedSpec && (
                                <span className="mt-0.5 inline-flex max-w-full items-center truncate rounded-full bg-[#FAF7F2] px-2 py-0.5 text-[11px] font-medium text-slate-700 ring-1 ring-orange-900/[0.06]">
                                  {line.selectedSpec}
                                </span>
                              )}
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600 tabular-nums">
                                <RollingNumber
                                  value={formatMoney(unitPrice * line.quantity)}
                                  prefix="¥"
                                  className="font-semibold text-slate-800"
                                />
                                {lineBoxFee > 0 && (
                                  <span className="inline-flex items-center gap-0.5 text-[11px] text-slate-600">
                                    <Package size={11} aria-hidden="true" />
                                    <RollingNumber
                                      value={formatMoney(lineBoxFee)}
                                      prefix="餐盒 ¥"
                                    />
                                  </span>
                                )}
                              </div>
                            </div>
                            <div
                              className="flex items-center gap-1.5 rounded-full border border-orange-900/[0.08] bg-[#FAF7F2] p-1"
                              aria-label={`${line.menuItem.name}${line.selectedSpec ? `（${line.selectedSpec}）` : ''}数量`}
                            >
                              <motion.button
                                type="button"
                                whileTap={reduced ? undefined : { scale: 0.88 }}
                                transition={SPRING_SNAPPY}
                                aria-label={
                                  isLastUnit
                                    ? `移除 ${line.menuItem.name}`
                                    : `减少 ${line.menuItem.name} 数量`
                                }
                                onClick={() => onQuantityChange(line.id, line.quantity - 1)}
                                className={`hit-expand flex h-8 w-8 items-center justify-center rounded-full bg-white shadow-2xs transition-colors ${
                                  isLastUnit
                                    ? 'text-rose-600 hover:bg-rose-50 hover:text-rose-700'
                                    : 'text-slate-700 hover:bg-orange-50/70'
                                }`}
                              >
                                <AnimatePresence mode="wait" initial={false}>
                                  {isLastUnit ? (
                                    <motion.span
                                      key="trash"
                                      initial={
                                        reduced
                                          ? false
                                          : { scale: 0.72, rotate: -22, opacity: 0 }
                                      }
                                      animate={{ scale: 1, rotate: 0, opacity: 1 }}
                                      exit={
                                        reduced
                                          ? { opacity: 0 }
                                          : { scale: 0.72, rotate: 18, opacity: 0 }
                                      }
                                      transition={
                                        reduced
                                          ? { duration: 0.01 }
                                          : { duration: 0.14, ease: EXPO_OUT }
                                      }
                                      className="flex items-center justify-center"
                                    >
                                      <Trash2 size={14} aria-hidden="true" />
                                    </motion.span>
                                  ) : (
                                    <motion.span
                                      key="minus"
                                      initial={
                                        reduced
                                          ? false
                                          : { scale: 0.72, rotate: 22, opacity: 0 }
                                      }
                                      animate={{ scale: 1, rotate: 0, opacity: 1 }}
                                      exit={
                                        reduced
                                          ? { opacity: 0 }
                                          : { scale: 0.72, rotate: -18, opacity: 0 }
                                      }
                                      transition={
                                        reduced
                                          ? { duration: 0.01 }
                                          : { duration: 0.14, ease: EXPO_OUT }
                                      }
                                      className="flex items-center justify-center"
                                    >
                                      <Minus size={14} aria-hidden="true" />
                                    </motion.span>
                                  )}
                                </AnimatePresence>
                              </motion.button>
                              <RollingNumber
                                value={line.quantity}
                                className="min-w-[22px] justify-center text-xs font-bold text-slate-900"
                              />
                              <motion.button
                                type="button"
                                whileTap={reduced ? undefined : { scale: 0.88 }}
                                transition={SPRING_SNAPPY}
                                aria-label={`增加 ${line.menuItem.name} 数量`}
                                onClick={() => onQuantityChange(line.id, line.quantity + 1)}
                                className="btn-ink-warm hit-expand flex h-8 w-8 items-center justify-center rounded-full transition-colors"
                              >
                                <Plus size={14} aria-hidden="true" />
                              </motion.button>
                            </div>
                          </div>
                        </div>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
              </div>

              {/* 单一合并「智能凑单卡」+ 原地凑单托盘（移入可滚动主区，绝不挤占底栏视口） */}
              {(() => {
                const showMinOrderAddon = minOrderGap > 0;
                const showCouponAddon =
                  !showMinOrderAddon &&
                  Boolean(usePersonalCoupon && localPersonalCoupon.nextCouponHint);
                const showPromoAddon =
                  !showMinOrderAddon && !showCouponAddon && Boolean(localPromo.nextHint);
                const hasSingleAddonCard =
                  showMinOrderAddon || showCouponAddon || showPromoAddon || Boolean(addonGoal);
                if (!hasSingleAddonCard) return null;

                const canChaseCouponWithMinOrder =
                  showMinOrderAddon &&
                  usePersonalCoupon &&
                  localPersonalCoupon.nextCouponGap > minOrderGap + 0.01 &&
                  localPersonalCoupon.nextCouponGap - minOrderGap <= 18;

                return (
                  <div ref={smartAddonAnchorRef} className="mt-4">
                    {showMinOrderAddon && (
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[22px] border border-amber-200/85 bg-[#FFFBF2] px-3.5 py-2.5 text-xs text-amber-950 shadow-2xs"
                        role="alert"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="inline-flex items-baseline gap-0.5 font-bold tabular-nums">
                            <span>还差</span>
                            <RollingNumber value={formatMoney(minOrderGap)} prefix="¥" />
                            <span>达起送价</span>
                          </span>
                          {canChaseCouponWithMinOrder && (
                            <span className="mt-0.5 block text-[11px] font-medium text-rose-700 tabular-nums">
                              多凑 ¥
                              {formatMoney(roundMoney(localPersonalCoupon.nextCouponGap - minOrderGap))}{' '}
                              还能顺手吃满美团神券
                            </span>
                          )}
                        </div>
                        {(onAddAddonItem || onReturnToShop) && (
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              aria-expanded={
                                onAddAddonItem ? addonGoal?.kind === 'min_order' : undefined
                              }
                              onClick={() => {
                                if (onAddAddonItem) {
                                  handleTriggerSmartAddon(
                                    'min_order',
                                    minOrderGap,
                                    `还差 ¥${formatMoney(minOrderGap)} 达到起送价`,
                                    currentRestaurant,
                                  );
                                } else {
                                  onReturnToShop?.(currentRestaurant.id, currentRestaurant.name);
                                }
                              }}
                              className={`pressable inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-full px-3 py-1 font-bold transition-colors ${
                                onAddAddonItem && addonGoal?.kind === 'min_order'
                                  ? 'bg-white text-amber-900 ring-1 ring-amber-300/80 hover:bg-amber-50'
                                  : 'btn-meituan-soft'
                              }`}
                            >
                              {!(onAddAddonItem && addonGoal?.kind === 'min_order') && (
                                <Sparkles size={11} aria-hidden="true" />
                              )}
                              <span>
                                {onAddAddonItem
                                  ? addonGoal?.kind === 'min_order'
                                    ? '收起'
                                    : '一键凑起送'
                                  : '去门店凑单'}
                              </span>
                            </button>
                            {onAddAddonItem && canChaseCouponWithMinOrder && (
                              <button
                                type="button"
                                aria-expanded={addonGoal?.kind === 'coupon'}
                                onClick={() =>
                                  handleTriggerSmartAddon(
                                    'coupon',
                                    localPersonalCoupon.nextCouponGap,
                                    `凑满 ¥${formatMoney(localPersonalCoupon.nextCouponGap)} 过起送兼吃神券`,
                                    currentRestaurant,
                                  )
                                }
                                className={`pressable inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold transition-colors ${
                                  addonGoal?.kind === 'coupon'
                                    ? 'bg-white text-rose-700 ring-1 ring-rose-300 hover:bg-rose-50'
                                    : 'bg-orange-700 text-white hover:bg-orange-800'
                                }`}
                              >
                                <span>{addonGoal?.kind === 'coupon' ? '收起' : '顺手踩神券'}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {showCouponAddon && localPersonalCoupon.nextCouponHint && (
                      <div className="flex items-center justify-between gap-2 rounded-[22px] bg-gradient-to-r from-rose-50 to-orange-50/90 px-3.5 py-2.5 text-xs text-rose-900 ring-1 ring-rose-300/80">
                        <span className="inline-flex min-w-0 items-start gap-1.5 leading-snug font-bold tabular-nums">
                          <TicketPercent
                            size={13}
                            aria-hidden="true"
                            className="mt-0.5 shrink-0 text-rose-700"
                          />
                          <span>{localPersonalCoupon.nextCouponHint}</span>
                        </span>
                        {(onAddAddonItem || onReturnToShop) && (
                          <button
                            type="button"
                            aria-expanded={onAddAddonItem ? addonGoal?.kind === 'coupon' : undefined}
                            onClick={() => {
                              if (onAddAddonItem) {
                                const resolvedGap =
                                  localPersonalCoupon.nextCouponGap ||
                                  extractGapFromHint(localPersonalCoupon.nextCouponHint);
                                handleTriggerSmartAddon(
                                  'coupon',
                                  resolvedGap,
                                  resolvedGap > 0
                                    ? `还差 ¥${formatMoney(resolvedGap)} 解锁更大美团神券`
                                    : '挑个搭子吃满神券优惠',
                                  currentRestaurant,
                                );
                              } else {
                                onReturnToShop?.(currentRestaurant.id, currentRestaurant.name);
                              }
                            }}
                            className={`pressable shrink-0 rounded-full px-3 py-1 text-[11px] font-bold transition-colors ${
                              onAddAddonItem && addonGoal?.kind === 'coupon'
                                ? 'bg-white text-orange-800 ring-1 ring-orange-300 hover:bg-orange-50'
                                : 'bg-orange-700 text-white hover:bg-orange-800'
                            }`}
                          >
                            {onAddAddonItem && addonGoal?.kind === 'coupon' ? '收起' : '去凑单'}
                          </button>
                        )}
                      </div>
                    )}

                    {showPromoAddon && localPromo.nextHint && (
                      <div className="flex items-center justify-between gap-2 rounded-[22px] bg-rose-50/90 px-3.5 py-2.5 text-xs text-rose-800 ring-1 ring-rose-200/75">
                        <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold tabular-nums">
                          <TicketPercent
                            size={13}
                            aria-hidden="true"
                            className="shrink-0 text-rose-700"
                          />
                          <span className="truncate">{localPromo.nextHint}</span>
                        </span>
                        {(onAddAddonItem || onReturnToShop) && (
                          <button
                            type="button"
                            aria-expanded={onAddAddonItem ? addonGoal?.kind === 'promo' : undefined}
                            onClick={() => {
                              if (onAddAddonItem) {
                                const resolvedGap =
                                  localPromo.nextGap || extractGapFromHint(localPromo.nextHint);
                                handleTriggerSmartAddon(
                                  'promo',
                                  resolvedGap,
                                  resolvedGap > 0
                                    ? `还差 ¥${formatMoney(resolvedGap)} 享门店满减`
                                    : '挑个搭子享下一档满减',
                                  currentRestaurant,
                                );
                              } else {
                                onReturnToShop?.(currentRestaurant.id, currentRestaurant.name);
                              }
                            }}
                            className={`pressable shrink-0 rounded-full px-3 py-1 text-[11px] font-bold transition-colors ${
                              onAddAddonItem && addonGoal?.kind === 'promo'
                                ? 'bg-white text-rose-700 ring-1 ring-rose-300 hover:bg-rose-50'
                                : 'bg-rose-700 text-white hover:bg-rose-800'
                            }`}
                          >
                            {onAddAddonItem && addonGoal?.kind === 'promo' ? '收起' : '去凑单'}
                          </button>
                        )}
                      </div>
                    )}

                    <InlineAddonTray
                      goal={addonGoal}
                      loading={addonLoading}
                      items={addonItems}
                      fallbackNotice={addonFallbackNotice}
                      canSelectSpec={Boolean(onSelectAddonSpec)}
                      onPickAddon={handlePickCartAddon}
                      onClose={() => {
                        clearPendingAddonRequest();
                        addonSeqRef.current += 1;
                        setAddonGoal(null);
                        setAddonLoading(false);
                      }}
                      onOpenFullMenu={
                        onReturnToShop
                          ? () => onReturnToShop(currentRestaurant.id, currentRestaurant.name)
                          : undefined
                      }
                    />
                  </div>
                );
              })()}

              {/* 费用明细 + 防刺客拆解（置于可滚动主区，保证 390px 首屏清晰看到商品与明细） */}
              <div className="mt-4 rounded-[22px] border border-slate-900/[0.07] bg-white p-4 text-xs shadow-[0_4px_16px_-10px_rgba(15,23,42,0.08)]">
                <PriceBreakdown
                  subtotal={subtotal}
                  boxFee={estimatedBoxFee}
                  deliveryFee={deliveryFee}
                  promoDiscount={localPromo.discount}
                  appliedPromoLabel={localPromo.appliedLabel}
                  nextPromoHint={localPromo.nextHint}
                  nextPromoGap={localPromo.nextGap}
                  total={total}
                  preCouponTotal={total}
                  couponDiscount={localPersonalCoupon.couponDiscount}
                  appliedCoupon={localPersonalCoupon.appliedCoupon}
                  nextCouponHint={localPersonalCoupon.nextCouponHint}
                  nextCouponGap={localPersonalCoupon.nextCouponGap}
                  estimatedAfterCoupon={localPersonalCoupon.estimatedAfterCoupon}
                  totalLabel="预计到手"
                  restaurantId={currentRestaurant.id}
                  restaurantName={currentRestaurant.name}
                  onReturnToShop={onReturnToShop}
                  activeAddonKind={addonGoal?.kind ?? null}
                  showCouponControls={Boolean(meituanLoggedIn && isRealMeituanShop)}
                  usePersonalCoupon={usePersonalCoupon}
                  onTogglePersonalCoupon={handleTogglePersonalCoupon}
                  couponCount={couponDisplayCount}
                  isSyncingCoupons={isSyncingCoupons}
                  couponSyncNote={couponSyncNote}
                  onSyncCoupons={() => void handleSyncCoupons()}
                  hideAddonHints
                />
              </div>

              <div className="mt-4 space-y-3 rounded-[22px] border border-slate-900/[0.07] bg-white p-4 shadow-[0_4px_16px_-10px_rgba(15,23,42,0.08)]">
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2 font-semibold text-slate-700">
                  <label htmlFor="delivery-address" className="inline-flex items-center gap-1.5">
                    <span>配送地址</span>
                    <b className="text-orange-700">必填</b>
                  </label>
                  {onOpenAddressDialog && (
                    <button
                      type="button"
                      onClick={onOpenAddressDialog}
                      className="pressable inline-flex min-h-[28px] items-center gap-1 rounded-full bg-orange-50 px-2.5 py-0.5 text-xs font-semibold text-orange-700 ring-1 ring-orange-200/80 transition-colors hover:bg-orange-100"
                    >
                      <LocateFixed size={12} aria-hidden="true" />
                      <span>切换/定位</span>
                    </button>
                  )}
                </div>
                <input
                  ref={addressRef}
                  id="delivery-address"
                  value={address}
                  maxLength={255}
                  autoComplete="street-address"
                  aria-invalid={addressInvalid}
                  aria-describedby="delivery-address-help"
                  placeholder="例如：国贸三期 B 座 1208"
                  onBlur={() => {
                    setAddressTouched(true);
                    if (address.trim()) onAddressCommit?.(address.trim());
                  }}
                  onChange={event => {
                    onAddressChange(event.target.value);
                    setSubmitError('');
                  }}
                  className={`min-h-[44px] w-full rounded-2xl border px-3.5 py-2 text-base text-slate-900 transition-colors sm:text-sm ${
                    addressInvalid
                      ? 'border-rose-500 bg-rose-50/40 focus:border-rose-500 focus:ring-2 focus:ring-rose-500/35 focus-visible:border-rose-500 focus-visible:ring-2 focus-visible:ring-rose-500/35 focus-visible:outline-none'
                      : 'border-orange-900/[0.1] bg-[#FAF7F2] focus:border-orange-600 focus:bg-white focus:ring-2 focus:ring-orange-600/30 focus-visible:border-orange-600 focus-visible:bg-white focus-visible:ring-2 focus-visible:ring-orange-600/30 focus-visible:outline-none'
                  }`}
                />
              </div>
              <small
                id="delivery-address-help"
                className={`block text-xs ${
                  addressInvalid ? 'font-medium text-rose-700' : 'text-slate-600'
                }`}
              >
                {addressInvalid
                  ? '请填写详细地址，包含楼栋和房间号。'
                  : '点「切换/定位」可搜索全国小区或自动定位，修改后会同步到附近找店。'}
              </small>

              {recentAddressEntries && recentAddressEntries.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {recentAddressEntries.slice(0, 3).map(entry => (
                    <button
                      key={entry.address}
                      type="button"
                      onClick={() => {
                        if (onSelectAddressEntry) {
                          onSelectAddressEntry(entry);
                        } else {
                          onAddressChange(entry.address);
                        }
                      }}
                      className={`pressable max-w-full truncate rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                        address === entry.address
                          ? 'btn-ink-warm'
                          : 'bg-[#F4EFE8] text-slate-700 hover:bg-[#EBE3D8]'
                      }`}
                    >
                      {entry.address}
                    </button>
                  ))}
                </div>
              ) : recentAddresses.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {recentAddresses.slice(0, 3).map(recent => (
                    <button
                      key={recent}
                      type="button"
                      onClick={() => onAddressChange(recent)}
                      className={`pressable max-w-full truncate rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                        address === recent
                          ? 'btn-ink-warm'
                          : 'bg-[#F4EFE8] text-slate-700 hover:bg-[#EBE3D8]'
                      }`}
                    >
                      {recent}
                    </button>
                  ))}
                </div>
              ) : null}

              <label className="block space-y-1.5 text-xs" htmlFor="order-note">
                <span className="font-semibold text-slate-700">
                  订单备注 <small className="font-normal text-slate-600">选填</small>
                </span>
                <textarea
                  id="order-note"
                  value={note}
                  maxLength={300}
                  rows={2}
                  placeholder="例如：少盐，放前台即可"
                  onChange={event => onNoteChange(event.target.value)}
                  className="min-h-[44px] w-full resize-none rounded-2xl border border-orange-900/[0.1] bg-[#FAF7F2] px-3.5 py-2 text-base text-slate-900 transition-colors focus:border-orange-600 focus:bg-white focus:ring-2 focus:ring-orange-600/30 focus-visible:border-orange-600 focus-visible:bg-white focus-visible:ring-2 focus-visible:ring-orange-600/30 focus-visible:outline-none sm:text-sm"
                />
              </label>
            </div>

              {/* Smoothly collapsing quote issues & submission errors */}
              <CollapsePresence show={Boolean(quote && !quote.canCheckout)}>
                <div className="pt-4">
                  {quote && !quote.canCheckout && (
                    <div
                      className="space-y-2.5 rounded-[22px] border border-amber-200/80 bg-[#FFFBF2] p-4 text-xs text-amber-950"
                      role="alert"
                    >
                      <div className="flex items-start gap-2">
                        <CircleAlert
                          size={16}
                          aria-hidden="true"
                          className="mt-0.5 shrink-0 text-amber-700"
                        />
                        <div>
                          <strong className="block font-bold">{quote.notice}</strong>
                          <span className="text-amber-900 tabular-nums">
                            {!quoteStoreOpen
                              ? '该门店当前已休息或暂停接单。'
                              : quoteMinOrderGap > 0
                                ? `还差 ¥${formatMoney(quoteMinOrderGap)} 达到起送价。`
                                : '提交前发现商品状态与购物袋记录不一致。'}
                          </span>
                        </div>
                      </div>
                      {quote.unavailableItems.length > 0 && (
                        <ul className="space-y-1 rounded-xl bg-white/80 p-2.5">
                          {quote.unavailableItems.map(item => (
                            <li
                              key={`${item.name}-${item.reason}`}
                              className="flex justify-between gap-2"
                            >
                              <span>{item.name}</span>
                              <b className="text-rose-700">{item.reason}</b>
                            </li>
                          ))}
                        </ul>
                      )}
                      {quote.quantityAdjustments.length > 0 && (
                        <ul className="space-y-1 rounded-xl bg-white/80 p-2.5">
                          {quote.quantityAdjustments.map(item => (
                            <li key={item.name} className="flex items-center justify-between gap-2">
                              <span>{item.name}</span>
                              <b className="inline-flex items-center gap-1 tabular-nums">
                                <span>{item.fromQuantity} 份</span>
                                <ArrowRight size={12} aria-hidden="true" className="text-amber-700" />
                                <span>{item.toQuantity} 份</span>
                              </b>
                            </li>
                          ))}
                        </ul>
                      )}
                      <div className="flex flex-wrap gap-2">
                        {canApplyQuoteDiff && (
                          <button
                            type="button"
                            onClick={() => {
                              onApplyQuote(quote);
                              setQuote(null);
                              setSubmitError('');
                            }}
                            className="btn-ink-warm pressable min-h-[40px] flex-1 rounded-2xl px-3.5 py-2 font-semibold transition-colors"
                          >
                            按实时信息更新
                          </button>
                        )}
                        {quoteMinOrderGap > 0 && (onAddAddonItem || onReturnToShop) && (
                          <button
                            type="button"
                            onClick={() => {
                              if (onAddAddonItem) {
                                handleTriggerSmartAddon(
                                  'min_order',
                                  quoteMinOrderGap,
                                  `还差 ¥${formatMoney(quoteMinOrderGap)} 达到起送价`,
                                  currentRestaurant,
                                );
                              } else {
                                onReturnToShop?.(currentRestaurant.id, currentRestaurant.name);
                              }
                            }}
                            className="btn-meituan-soft pressable min-h-[40px] flex-1 rounded-2xl px-3.5 py-2 font-bold transition-colors"
                          >
                            {onAddAddonItem ? '一键原地凑单' : '去门店凑单'}
                          </button>
                        )}
                        {isRealMeituanShop &&
                          quote.platformOrderUrl &&
                          (onOpenRealMeituan || onOpenMeituanAuth) && (
                            <button
                              type="button"
                              disabled={isOpeningMeituan}
                              onClick={() =>
                                handleOpenMeituanAction({
                                  url: quote.platformOrderUrl || undefined,
                                  restaurantId: currentRestaurant.id,
                                })
                              }
                              className="btn-meituan-soft pressable inline-flex min-h-[40px] flex-1 items-center justify-center gap-1 rounded-2xl px-3.5 py-2 font-bold transition-colors disabled:opacity-60"
                            >
                              {isOpeningMeituan ? (
                                <Loader2
                                  size={13}
                                  aria-hidden="true"
                                  className="motion-safe:animate-spin"
                                />
                              ) : (
                                <ExternalLink size={13} aria-hidden="true" />
                              )}
                              <span>
                                {meituanLoggedIn ? '去美团原页查看' : '先连接美团再真实下单'}
                              </span>
                            </button>
                          )}
                        <button
                          type="button"
                          onClick={onFindAlternatives}
                          className="pressable min-h-[40px] flex-1 rounded-2xl border border-amber-900/15 bg-white px-3.5 py-2 font-semibold text-amber-950 transition-colors hover:bg-amber-50/70"
                        >
                          让小呆换一份
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </CollapsePresence>

              {/* Step 1 Handoff Receipt Card */}
              <HandoffReceiptCard result={handoffResult} />

              <CollapsePresence show={Boolean(submitError)}>
                <div className="pt-3">
                  <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-800" role="alert">
                    {submitError}
                  </p>
                </div>
              </CollapsePresence>

              <CollapsePresence show={Boolean(bridgeError)}>
                <div className="pt-3">
                  <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-800" role="alert">
                    {bridgeError}
                  </p>
                </div>
              </CollapsePresence>
            </div>

            {/* 纤薄精简吸底结账栏（实付汇总 + 模拟/真实双付款并排 + 1 行说明） */}
            <div className="sticky -bottom-5 -mx-5 -mb-5 mt-4 space-y-2 border-t border-orange-900/[0.07] bg-[#FCFBF9]/96 px-5 pt-3 pb-[max(0.875rem,env(safe-area-inset-bottom))] text-xs shadow-[0_-8px_24px_-12px_rgba(15,23,42,0.12)] backdrop-blur-md">
              <div className="flex items-center justify-between gap-2 tabular-nums">
                <div className="flex min-w-0 items-baseline gap-1.5">
                  <span className="shrink-0 text-[11px] font-bold text-slate-600">
                    {localPersonalCoupon.couponDiscount > 0 ? '叠券实付约' : '预计实付'}
                  </span>
                  <RollingNumber
                    value={formatMoney(step1EffectiveTotal)}
                    prefix="¥"
                    className={`text-lg font-black ${
                      localPersonalCoupon.couponDiscount > 0 ? 'text-rose-700' : 'text-slate-900'
                    }`}
                  />
                  {localPersonalCoupon.couponDiscount > 0 && (
                    <span className="truncate text-[11px] font-medium text-slate-500 line-through">
                      ¥{formatMoney(total)}
                    </span>
                  )}
                </div>

                {step1TotalSaved > 0 ? (
                  <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700 ring-1 ring-emerald-200/70">
                    已省 ¥{formatMoney(step1TotalSaved)}
                  </span>
                ) : (
                  <span className="shrink-0 text-[11px] font-medium text-slate-500">
                    共 {totalItemCount} 件
                  </span>
                )}
              </div>

              {minOrderGap > 0 ? (
                <TactileButton
                  type="button"
                  onClick={() => {
                    if (onAddAddonItem) {
                      if (addonGoal?.kind !== 'min_order') {
                        handleTriggerSmartAddon(
                          'min_order',
                          minOrderGap,
                          `还差 ¥${formatMoney(minOrderGap)} 达到起送价`,
                          currentRestaurant,
                        );
                      }
                      smartAddonAnchorRef.current?.scrollIntoView({
                        behavior: reduced ? 'auto' : 'smooth',
                        block: 'center',
                      });
                    } else {
                      onReturnToShop?.(currentRestaurant.id, currentRestaurant.name);
                    }
                  }}
                  className="btn-meituan-soft flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-2xl px-4 py-2.5 text-xs font-extrabold transition-colors"
                >
                  <Sparkles size={14} aria-hidden="true" className="shrink-0" />
                  <span className="inline-flex items-baseline whitespace-nowrap tabular-nums">
                    <span>还差&nbsp;</span>
                    <RollingNumber value={formatMoney(minOrderGap)} prefix="¥" />
                    <span>&nbsp;起送 · {onAddAddonItem ? '一键原地凑单' : '去门店凑单'}</span>
                  </span>
                </TactileButton>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <TactileButton
                    type="button"
                    disabled={isSimulateBusy || isQuoting}
                    onClick={() => void handleSimulateCheckoutFromEdit()}
                    title="站内模拟体验，不扣真钱"
                    aria-label="模拟付款（站内体验，不扣真钱）"
                    className="flex min-h-[44px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl border border-orange-200/90 bg-orange-50/90 px-3 py-2.5 text-xs font-bold text-orange-800 transition-colors hover:bg-orange-100/90 disabled:opacity-60"
                  >
                    {isSimulateBusy ? (
                      <Loader2
                        size={14}
                        aria-hidden="true"
                        className="shrink-0 motion-safe:animate-spin"
                      />
                    ) : (
                      <Sparkles size={14} aria-hidden="true" className="shrink-0 text-orange-600" />
                    )}
                    <span>{isSimulateBusy ? '体验下单中…' : '模拟付款'}</span>
                  </TactileButton>

                  <TactileButton
                    type="submit"
                    disabled={isQuoting || isSimulateBusy}
                    title="先核对实时价格与神券明细，再去美团本人确认付款"
                    aria-label="真实付款（先核对实时价格，再去美团本人确认）"
                    className="btn-accent-primary flex min-h-[44px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl px-3 py-2.5 text-xs font-bold transition-colors disabled:opacity-60"
                  >
                    {isQuoting ? (
                      <Loader2
                        size={14}
                        aria-hidden="true"
                        className="shrink-0 motion-safe:animate-spin"
                      />
                    ) : (
                      <ShoppingBag size={14} aria-hidden="true" className="shrink-0" />
                    )}
                    <span>{isQuoting ? '核价中…' : '真实付款'}</span>
                  </TactileButton>
                </div>
              )}

              <p className="text-center text-[11px] leading-snug text-pretty text-slate-600">
                {minOrderGap > 0
                  ? '凑满起送即可选择「模拟付款」体验或「真实付款」去美团确认'
                  : '模拟付款不扣钱（可体验灵动岛与追踪）· 真实付款去美团本人确认'}
              </p>
            </div>
          </motion.form>
        ) : (
          <motion.div
            key="cart-step-review"
            custom={stepDirection}
            variants={stepVariants}
            initial="enter"
            animate="center"
            exit="exit"
            transition={reduced ? { duration: 0.01 } : { duration: 0.18, ease: EXPO_OUT }}
            className="flex flex-1 flex-col justify-between"
            aria-live="polite"
          >
            <div>
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={isSimulateBusy || isHandingOff}
                    onClick={() => {
                      quoteSeqRef.current += 1;
                      setIsQuoting(false);
                      goToStep('edit');
                      setSubmitError('');
                      setBridgeError('');
                      setQuote(null);
                      setHandoffResult(null);
                      clearCopyResetTimer();
                      setCopyState('idle');
                    }}
                    className="pressable inline-flex min-h-[36px] items-center gap-1.5 text-xs font-semibold text-slate-700 transition-colors hover:text-slate-900"
                  >
                    <ArrowLeft size={14} aria-hidden="true" />
                    返回修改
                  </button>
                  {isQuoting && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 px-2.5 py-1 text-[11px] font-semibold text-orange-700 ring-1 ring-orange-200/80">
                      <Loader2 size={11} aria-hidden="true" className="motion-safe:animate-spin" />
                      <span>正在更新核价与神券…</span>
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-3 rounded-[22px] border border-emerald-200/80 bg-gradient-to-br from-emerald-50/80 via-white to-white p-4">
                  <CheckCircle2 size={20} aria-hidden="true" className="shrink-0 text-emerald-700" />
                  <div className="min-w-0">
                    <strong className="block truncate text-sm font-bold text-slate-900">
                      {quote?.restaurant?.name || currentRestaurant.name}
                    </strong>
                    <span className="text-xs text-slate-600 tabular-nums">
                      {quotedItems.reduce((sum, item) => sum + item.quantity, 0)} 份商品 · 预计{' '}
                      {quote?.restaurant?.avgDeliveryTime || currentRestaurant.avgDeliveryTime} 分钟
                    </span>
                  </div>
                </div>

                {quote && (quote.priceChanged || quote.deliveryFeeChanged) ? (
                  <div className="space-y-2 rounded-[22px] border border-amber-200/80 bg-[#FFFBF2] p-4 text-xs text-amber-950">
                    <div className="flex items-center gap-2 font-bold">
                      <RefreshCw size={15} aria-hidden="true" className="shrink-0 text-amber-700" />
                      <span>实时核价发现变化，请确认后提交</span>
                    </div>
                    <ul className="space-y-1">
                      {quote.items
                        .filter(item => Math.abs(item.previousPrice - item.currentPrice) >= 0.01)
                        .map(item => (
                          <li
                            key={item.menuItem.id}
                            className="flex items-center justify-between gap-2 tabular-nums"
                          >
                            <span className="truncate">{item.menuItem.name}</span>
                            <b className="inline-flex shrink-0 items-center gap-1">
                              <span>¥{formatMoney(item.previousPrice)}</span>
                              <ArrowRight size={12} aria-hidden="true" className="text-amber-700" />
                              <span>¥{formatMoney(item.currentPrice)}</span>
                            </b>
                          </li>
                        ))}
                      {quote.deliveryFeeChanged && (
                        <li className="flex items-center justify-between gap-2 tabular-nums">
                          <span>配送费</span>
                          <b className="inline-flex shrink-0 items-center gap-1">
                            <span>¥{formatMoney(quote.previousDeliveryFee)}</span>
                            <ArrowRight size={12} aria-hidden="true" className="text-amber-700" />
                            <span>¥{formatMoney(quote.deliveryFee)}</span>
                          </b>
                        </li>
                      )}
                    </ul>
                  </div>
                ) : (
                  <div className="flex items-center gap-2.5 rounded-[20px] border border-emerald-200/80 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900">
                    <CheckCircle2
                      size={15}
                      aria-hidden="true"
                      className="shrink-0 text-emerald-700"
                    />
                    <span>实时价格与库存已确认，提交时仍会再次校验。</span>
                  </div>
                )}

                <div className="space-y-2 rounded-[22px] border border-slate-900/[0.07] bg-white p-4 text-xs shadow-[0_4px_16px_-10px_rgba(15,23,42,0.08)]">
                  <span className="block font-semibold text-slate-600">商品明细</span>
                  {quotedItems.map(line => {
                    const unitPrice = getLineUnitPrice(line);
                    const lineBoxFee = getLineBoxFee(line);
                    return (
                      <div key={line.id} className="flex items-start justify-between gap-2 py-1">
                        <div className="min-w-0 flex-1">
                          <span className="inline-flex max-w-full items-center gap-1.5 text-slate-800">
                            <span className="truncate font-medium">{line.menuItem.name}</span>
                            <small className="inline-flex shrink-0 items-center gap-0.5 text-slate-600 tabular-nums">
                              <X size={10} aria-hidden="true" />
                              <RollingNumber value={line.quantity} />
                            </small>
                          </span>
                          {(line.selectedSpec || lineBoxFee > 0) && (
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                              {line.selectedSpec && (
                                <span className="inline-flex max-w-full items-center truncate rounded-full bg-[#FAF7F2] px-2 py-0.5 text-[11px] font-medium text-slate-700 ring-1 ring-orange-900/[0.06]">
                                  {line.selectedSpec}
                                </span>
                              )}
                              {lineBoxFee > 0 && (
                                <span className="inline-flex items-center gap-0.5 text-[11px] text-slate-600 tabular-nums">
                                  <Package size={10} aria-hidden="true" />
                                  <RollingNumber
                                    value={formatMoney(lineBoxFee)}
                                    prefix="餐盒 ¥"
                                  />
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <RollingNumber
                          value={formatMoney(unitPrice * line.quantity)}
                          prefix="¥"
                          className="shrink-0 font-bold text-slate-900"
                        />
                      </div>
                    );
                  })}
                </div>

                <div className="rounded-[22px] border border-slate-900/[0.07] bg-white p-4 text-xs shadow-[0_4px_16px_-10px_rgba(15,23,42,0.08)]">
                  <span className="block font-semibold text-slate-600">送达信息</span>
                  <p className="mt-1 font-medium text-slate-900">{address}</p>
                  <small className="text-slate-600">
                    {note.trim() ? `备注：${note.trim()}` : '无订单备注'}
                  </small>
                </div>

                {hasRealMeituanCheckout ? (
                  <div className="space-y-2 rounded-[22px] bg-[#FFFBF2] p-4 text-xs ring-1 ring-amber-200/70">
                    <div className="flex items-center gap-1.5 font-bold text-slate-900">
                      <ShieldCheck
                        size={15}
                        aria-hidden="true"
                        className="shrink-0 text-emerald-700"
                      />
                      <span>这是你附近的真实美团门店 · 本人手动付款更放心</span>
                    </div>
                    <p className="text-pretty leading-relaxed text-slate-700">
                      点「真实付款」会自动打开美团门店页并尽量带入已选菜品，不会自动扣款；你可以在美团核对神券红包后手动付款，付完点一下即可把真单同步回来追踪。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1.5 rounded-[22px] border border-orange-900/[0.05] bg-[#FAF7F2] p-4 text-xs">
                    <div className="flex items-center gap-1.5 font-bold text-slate-800">
                      <LockKeyhole size={14} aria-hidden="true" className="text-slate-600" />
                      <span>当前为演示体验门店（不扣款）</span>
                    </div>
                    <p className="text-pretty leading-relaxed text-slate-600">
                      点「模拟付款」会生成一笔演示订单，带你体验顶部灵动岛追踪与餐后味觉打卡；如果想点附近真店，点右侧即可连美团逛真店。
                    </p>
                  </div>
                )}
                {/* 核对页费用明细与防刺客拆解（移入可滚动主区，底栏仅保留 1 枚主 CTA） */}
                <div className="rounded-[22px] border border-slate-900/[0.07] bg-white p-4 text-xs shadow-[0_4px_16px_-10px_rgba(15,23,42,0.08)]">
                  <PriceBreakdown
                    subtotal={reviewSubtotal}
                    boxFee={reviewBoxFee}
                    deliveryFee={reviewDeliveryFee}
                    promoDiscount={reviewPromoDiscount}
                    appliedPromoLabel={reviewAppliedPromoLabel}
                    nextPromoHint={reviewNextPromoHint}
                    nextPromoGap={reviewNextPromoGap}
                    total={reviewTotal}
                    preCouponTotal={reviewTotal}
                    couponDiscount={reviewCouponDiscount}
                    appliedCoupon={reviewAppliedCoupon}
                    nextCouponHint={reviewNextCouponHint}
                    nextCouponGap={reviewNextCouponGap}
                    estimatedAfterCoupon={reviewEstimatedAfterCoupon}
                    totalLabel="预计到手"
                    restaurantId={quote?.restaurant?.id || currentRestaurant.id}
                    restaurantName={quote?.restaurant?.name || currentRestaurant.name}
                    onReturnToShop={onReturnToShop}
                    onSmartAddon={
                      onAddAddonItem
                        ? (kind, gap, label) =>
                            handleTriggerSmartAddon(
                              kind,
                              gap,
                              label,
                              quote?.restaurant || currentRestaurant,
                            )
                        : undefined
                    }
                    activeAddonKind={addonGoal?.kind ?? null}
                    showCouponControls={Boolean(meituanLoggedIn && isRealMeituanShop)}
                    usePersonalCoupon={usePersonalCoupon}
                    onTogglePersonalCoupon={handleTogglePersonalCoupon}
                    couponCount={couponDisplayCount}
                    isSyncingCoupons={isSyncingCoupons}
                    couponSyncNote={couponSyncNote}
                    onSyncCoupons={() => void handleSyncCoupons()}
                    backendFeeTag={
                      (
                        quote as
                          | (CheckoutQuote & {
                              feeTag?: {
                                level: 'honest' | 'normal' | 'assassin';
                                label: string;
                              } | null;
                            })
                          | null
                      )?.feeTag ?? null
                    }
                  />
                  <InlineAddonTray
                    goal={addonGoal}
                    loading={addonLoading}
                    items={addonItems}
                    fallbackNotice={addonFallbackNotice}
                    canSelectSpec={Boolean(onSelectAddonSpec)}
                    onPickAddon={handlePickCartAddon}
                    onClose={() => {
                      clearPendingAddonRequest();
                      addonSeqRef.current += 1;
                      setAddonGoal(null);
                      setAddonLoading(false);
                    }}
                    onOpenFullMenu={
                      onReturnToShop
                        ? () =>
                            onReturnToShop(
                              quote?.restaurant?.id || currentRestaurant.id,
                              quote?.restaurant?.name || currentRestaurant.name,
                            )
                        : undefined
                    }
                  />
                </div>

                {isRealMeituanCart && (
                  <div className={onSyncRealOrders ? 'grid grid-cols-2 gap-2' : 'flex'}>
                    <button
                      type="button"
                      onClick={() => void handleCopyChecklist()}
                      className="pressable flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-2xl border border-slate-900/10 bg-white px-3 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-orange-50/70"
                    >
                      {copyState === 'copied' ? (
                        <Check size={13} aria-hidden="true" className="shrink-0 text-emerald-700" />
                      ) : (
                        <Copy size={13} aria-hidden="true" className="shrink-0 text-slate-600" />
                      )}
                      <span className="truncate">
                        {copyState === 'copied'
                          ? '已复制清单'
                          : copyState === 'failed'
                            ? '请对照上方明细'
                            : '复制点单清单'}
                      </span>
                    </button>

                    {onSyncRealOrders && (
                      <button
                        type="button"
                        disabled={isSyncingOrders || isSimulateBusy}
                        onClick={handleSyncOrdersAction}
                        className="pressable flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-2xl border border-slate-900/10 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-orange-50/70 disabled:opacity-60"
                      >
                        <RefreshCw
                          size={13}
                          aria-hidden="true"
                          className={`shrink-0 ${isSyncingOrders ? 'motion-safe:animate-spin' : ''}`}
                        />
                        <span className="truncate">
                          {isSyncingOrders ? '同步进度中…' : '付完同步订单进度'}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Step 2 Handoff Receipt Card */}
              <HandoffReceiptCard result={handoffResult} />

              <CollapsePresence show={Boolean(submitError)}>
                <div className="pt-3">
                  <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-800" role="alert">
                    {submitError}
                  </p>
                </div>
              </CollapsePresence>

              <CollapsePresence show={Boolean(bridgeError)}>
                <div className="pt-3">
                  <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-800" role="alert">
                    {bridgeError}
                  </p>
                </div>
              </CollapsePresence>
            </div>

            {/* 纤薄精简吸底核对提交栏（模拟付款 + 真实付款双按钮） */}
            <div className="sticky -bottom-5 -mx-5 -mb-5 mt-4 space-y-2 border-t border-orange-900/[0.07] bg-[#FCFBF9]/96 px-5 pt-3 pb-[max(0.875rem,env(safe-area-inset-bottom))] text-xs shadow-[0_-8px_24px_-12px_rgba(15,23,42,0.12)] backdrop-blur-md">
              <div className="flex items-baseline justify-between gap-2 tabular-nums">
                <span className="text-[11px] font-bold text-slate-600">
                  {reviewCouponDiscount > 0 ? '叠券预计实付' : '预计实付'}
                </span>
                <div className="flex items-baseline gap-1.5">
                  {reviewCouponDiscount > 0 && (
                    <span className="text-[11px] font-medium text-slate-500 line-through">
                      ¥{formatMoney(reviewTotal)}
                    </span>
                  )}
                  <RollingNumber
                    value={formatMoney(
                      reviewCouponDiscount > 0 ? reviewEstimatedAfterCoupon : reviewTotal,
                    )}
                    prefix="¥"
                    className={`text-lg font-black ${
                      reviewCouponDiscount > 0 ? 'text-rose-700' : 'text-slate-900'
                    }`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <TactileButton
                  type="button"
                  disabled={isSimulateBusy || isHandingOff || isOpeningMeituan}
                  onClick={() => void placeOrder()}
                  title="站内模拟体验，不扣真钱"
                  aria-label="模拟付款（站内体验，不扣真钱）"
                  className="flex min-h-[44px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl border border-orange-200/90 bg-orange-50/90 px-3 py-2.5 text-xs font-bold text-orange-800 transition-colors hover:bg-orange-100/90 disabled:opacity-60"
                >
                  {isSimulateBusy ? (
                    <Loader2
                      size={14}
                      aria-hidden="true"
                      className="shrink-0 motion-safe:animate-spin"
                    />
                  ) : (
                    <Sparkles size={14} aria-hidden="true" className="shrink-0 text-orange-600" />
                  )}
                  <span>{isSimulateBusy ? '体验下单中…' : '模拟付款'}</span>
                </TactileButton>

                {isRealMeituanCart ? (
                  <TactileButton
                    type="button"
                    disabled={isSimulateBusy || isHandingOff || isOpeningMeituan}
                    onClick={() => void handleHandoffToMeituanAction()}
                    title={
                      meituanLoggedIn
                        ? '带入美团购物车，由本人核对付款'
                        : '先连接美团再带入购物车付款'
                    }
                    aria-label={
                      meituanLoggedIn
                        ? '真实付款（带入美团购物车由本人核对付款）'
                        : '连美团真实付款'
                    }
                    className="btn-meituan-soft flex min-h-[44px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl px-3 py-2.5 text-xs font-extrabold transition-colors disabled:opacity-60"
                  >
                    {isHandingOff || isOpeningMeituan ? (
                      <Loader2
                        size={14}
                        aria-hidden="true"
                        className="shrink-0 motion-safe:animate-spin"
                      />
                    ) : (
                      <ShoppingBag size={14} aria-hidden="true" className="shrink-0" />
                    )}
                    <span>
                      {isHandingOff || isOpeningMeituan
                        ? '带入美团中…'
                        : meituanLoggedIn
                          ? '真实付款'
                          : '连美团真付'}
                    </span>
                  </TactileButton>
                ) : (
                  <TactileButton
                    type="button"
                    disabled={isSimulateBusy || (!onOpenMeituanAuth && !onOpenMarketplace)}
                    onClick={() => {
                      if (!meituanLoggedIn && onOpenMeituanAuth) {
                        onOpenMeituanAuth();
                      } else if (onOpenMarketplace) {
                        onOpenMarketplace();
                      }
                    }}
                    title="当前为演示体验店，前往美团真店可真实下单"
                    className="btn-meituan-soft flex min-h-[44px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl px-3 py-2.5 text-xs font-extrabold transition-colors disabled:opacity-60"
                  >
                    <Store size={14} aria-hidden="true" className="shrink-0" />
                    <span>{meituanLoggedIn ? '去逛真店真付' : '去连美团真店'}</span>
                  </TactileButton>
                )}
              </div>

              {isRealMeituanCart ? (
                <p className="flex items-start justify-center gap-1 text-center text-[11px] leading-snug text-pretty text-amber-950/90">
                  <Sparkles
                    size={11}
                    aria-hidden="true"
                    className="mt-0.5 shrink-0 text-amber-700"
                  />
                  <span>模拟不扣钱；真付进美团点神券膨胀/店券，常再省 ¥2–¥5</span>
                </p>
              ) : (
                <p className="flex items-start justify-center gap-1 text-center text-[11px] leading-snug text-pretty text-slate-600">
                  <ShieldCheck
                    size={11}
                    aria-hidden="true"
                    className="mt-0.5 shrink-0 text-emerald-700"
                  />
                  <span>模拟不扣钱，可体验灵动岛与追踪；真单请去附近美团真店</span>
                </p>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
