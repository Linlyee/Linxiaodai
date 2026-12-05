import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  Clock3,
  Flame,
  Heart,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Store,
  TicketPercent,
  UtensilsCrossed,
  Wallet,
  X,
} from 'lucide-react';
import { api } from '../../api';
import type {
  MeituanCoupon,
  Order,
  SavingsSummary,
  SpiceLevel,
  TastePassport,
  TasteProfile,
  UserProfile,
  UserProfileUpdatePayload,
  WeeklyTasteRecap,
} from '../../types';
import { formatMoney, moodLabels, spiceLabel } from '../constants';
import { CollapsePresence, RollingNumber } from '../motionPrimitives';
import { EmptyState, TactileButton } from '../primitives';
import { TastePassportCard } from './TastePassportCard';
import { TasteProfileCard } from './TasteProfileCard';
import { WeeklyRecapEntry } from './WeeklyRecapDialog';

export interface ExpiringCouponSummary {
  title: string;
  amount: number;
  threshold: number;
  expireLabel?: string;
  hoursLeft?: number | null;
}

export interface SavingsSummaryData {
  totalSaved: number;
  totalSpend?: number;
  avgMealSpend: number;
  equivalentFreeMeals: number;
  orderCount: number;
  realOrderCount?: number;
  activeCouponTotalValue: number;
  activeCouponCount?: number;
  maxSingleCouponAmount?: number;
  hasRealOrders?: boolean;
  dataSource?: 'real_meituan' | 'demo_orders' | 'empty';
  expiringSoonCoupon?: ExpiringCouponSummary | null;
}

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

function detectExpiringCouponLocal(coupons: MeituanCoupon[]): ExpiringCouponSummary | null {
  if (!coupons.length) return null;
  const now = new Date();
  const limitMs = now.getTime() + 24 * 60 * 60 * 1000;
  const hits: Array<{ item: ExpiringCouponSummary; amount: number }> = [];

  for (const coupon of coupons) {
    if (!coupon || !(coupon.amount > 0)) continue;
    const ext = coupon as MeituanCoupon & {
      isExpiringSoon?: boolean;
      expiringSoon?: boolean;
      expireLabel?: string;
      hoursLeft?: number | null;
    };
    if (
      ext.isExpiringSoon ||
      ext.expiringSoon ||
      (typeof ext.hoursLeft === 'number' && ext.hoursLeft >= 0 && ext.hoursLeft <= 24)
    ) {
      hits.push({
        amount: coupon.amount,
        item: {
          title: coupon.title,
          amount: coupon.amount,
          threshold: coupon.threshold || 0,
          expireLabel: ext.expireLabel || '今天到期',
          hoursLeft: ext.hoursLeft ?? null,
        },
      });
      continue;
    }
    const desc = (coupon.validTimeDesc || '').trim();
    if (!desc) continue;
    if (/(今日到期|今天到期|今晚到期|仅限今日|今日有效|今天有效|当日有效|24小时内|将过期|剩\s*\d+\s*小时)/.test(desc)) {
      const hourMatch = desc.match(/剩\s*(\d+)\s*小时/);
      hits.push({
        amount: coupon.amount,
        item: {
          title: coupon.title,
          amount: coupon.amount,
          threshold: coupon.threshold || 0,
          expireLabel: '今天到期',
          hoursLeft: hourMatch ? Number(hourMatch[1]) : null,
        },
      });
      continue;
    }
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
        const hoursLeft = Math.max(1, Math.ceil((endDate.getTime() - now.getTime()) / 3600000));
        const sameDay =
          endDate.getFullYear() === now.getFullYear() &&
          endDate.getMonth() === now.getMonth() &&
          endDate.getDate() === now.getDate();
        hits.push({
          amount: coupon.amount,
          item: {
            title: coupon.title,
            amount: coupon.amount,
            threshold: coupon.threshold || 0,
            expireLabel: sameDay ? '今天到期' : '24h内到期',
            hoursLeft,
          },
        });
      }
    }
  }

  if (hits.length === 0) return null;
  hits.sort((a, b) => b.amount - a.amount);
  return hits[0].item;
}

function buildLocalSavingsSummary(
  orders: Order[],
  coupons: MeituanCoupon[],
  weeklyRecap: WeeklyTasteRecap | null,
): SavingsSummaryData {
  const validOrders = orders.filter(order => order.status !== 'cancelled');
  const realOrders = validOrders.filter(
    order =>
      order.fulfillment?.isRealOrder ||
      order.fulfillment?.fulfillmentOrigin === 'synced_meituan' ||
      order.fulfillment?.providerKey === 'meituan',
  );
  const pool = realOrders.length > 0 ? realOrders : validOrders;
  const hasRealOrders = realOrders.length > 0;

  let totalSaved = 0;
  let totalSpent = 0;
  for (const order of pool) {
    const promo = Math.max(0, order.promoDiscount ?? 0);
    const coupon = Math.max(0, order.couponDiscount ?? 0);
    const gross =
      Math.max(0, order.subtotal || 0) +
      Math.max(0, order.boxFee || 0) +
      Math.max(0, order.deliveryFee || 0);
    const paid = Math.max(0, order.total || 0);
    const impliedDiscount = gross > paid ? gross - paid : 0;
    totalSaved += Math.max(promo + coupon, impliedDiscount);
    totalSpent += paid;
  }

  const orderCount = pool.length || weeklyRecap?.orderCount || 0;
  const avgMealSpend =
    pool.length > 0
      ? roundTwo(totalSpent / pool.length)
      : roundTwo(weeklyRecap?.averageOrderValue || 0);
  const mealUnit = avgMealSpend >= 10 ? avgMealSpend : 15;
  const equivalentFreeMeals =
    totalSaved > 0 ? Math.round((totalSaved / mealUnit) * 10) / 10 : 0;

  const activeCouponTotalValue = roundTwo(
    coupons.reduce((sum, c) => sum + Math.max(0, c.amount || 0) * Math.max(1, c.count || 1), 0),
  );
  const activeCouponCount = coupons.reduce((sum, c) => sum + Math.max(1, c.count || 1), 0);

  return {
    totalSaved: roundTwo(totalSaved),
    avgMealSpend,
    equivalentFreeMeals,
    orderCount,
    activeCouponTotalValue,
    activeCouponCount,
    hasRealOrders,
    expiringSoonCoupon: detectExpiringCouponLocal(coupons),
  };
}

function normalizeSavingsSummary(raw: unknown): SavingsSummaryData | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const totalSaved = Number(obj.totalSaved);
  const avgMealSpend = Number(obj.avgMealSpend);
  const equivalentFreeMeals = Number(obj.equivalentFreeMeals);
  const orderCount = Number(obj.orderCount);
  const activeCouponTotalValue = Number(obj.activeCouponTotalValue);
  if (
    !Number.isFinite(totalSaved) &&
    !Number.isFinite(avgMealSpend) &&
    !Number.isFinite(activeCouponTotalValue)
  ) {
    return null;
  }
  const rawExp = (obj.expiringSoonCoupon || obj.expiringSoon) as
    | Record<string, unknown>
    | null
    | undefined;
  const expiringSoonCoupon: ExpiringCouponSummary | null =
    rawExp && typeof rawExp === 'object' && Number(rawExp.amount) > 0
      ? {
          title: String(rawExp.title || '美团神券'),
          amount: Number(rawExp.amount) || 0,
          threshold: Number(rawExp.threshold) || 0,
          expireLabel: typeof rawExp.expireLabel === 'string' ? rawExp.expireLabel : '今天到期',
          hoursLeft:
            typeof rawExp.hoursLeft === 'number' && Number.isFinite(rawExp.hoursLeft)
              ? rawExp.hoursLeft
              : null,
        }
      : null;

  return {
    totalSaved: Number.isFinite(totalSaved) ? roundTwo(Math.max(0, totalSaved)) : 0,
    totalSpend:
      typeof obj.totalSpend === 'number' && Number.isFinite(obj.totalSpend)
        ? roundTwo(Math.max(0, obj.totalSpend))
        : undefined,
    avgMealSpend: Number.isFinite(avgMealSpend) ? roundTwo(Math.max(0, avgMealSpend)) : 0,
    equivalentFreeMeals: Number.isFinite(equivalentFreeMeals)
      ? Math.round(Math.max(0, equivalentFreeMeals) * 10) / 10
      : 0,
    orderCount: Number.isFinite(orderCount) ? Math.max(0, Math.round(orderCount)) : 0,
    realOrderCount:
      typeof obj.realOrderCount === 'number' && Number.isFinite(obj.realOrderCount)
        ? Math.max(0, Math.round(obj.realOrderCount))
        : undefined,
    activeCouponTotalValue: Number.isFinite(activeCouponTotalValue)
      ? roundTwo(Math.max(0, activeCouponTotalValue))
      : 0,
    activeCouponCount:
      typeof obj.activeCouponCount === 'number' && Number.isFinite(obj.activeCouponCount)
        ? Math.max(0, Math.round(obj.activeCouponCount))
        : undefined,
    maxSingleCouponAmount:
      typeof obj.maxSingleCouponAmount === 'number' && Number.isFinite(obj.maxSingleCouponAmount)
        ? roundTwo(Math.max(0, obj.maxSingleCouponAmount))
        : undefined,
    hasRealOrders: typeof obj.hasRealOrders === 'boolean' ? obj.hasRealOrders : undefined,
    dataSource:
      obj.dataSource === 'real_meituan' ||
      obj.dataSource === 'demo_orders' ||
      obj.dataSource === 'empty'
        ? obj.dataSource
        : undefined,
    expiringSoonCoupon,
  };
}

function SavingsLedgerCard({
  summary,
  loading,
  meituanLoggedIn,
  onUseExpiringCoupon,
  onGoSaveNow,
}: {
  summary: SavingsSummaryData | null;
  loading: boolean;
  meituanLoggedIn: boolean;
  onUseExpiringCoupon: (coupon: ExpiringCouponSummary) => void;
  onGoSaveNow: () => void;
}) {
  const reduced = useReducedMotion();
  const data = summary;
  const totalSaved = data?.totalSaved ?? 0;
  const avgMealSpend = data?.avgMealSpend ?? 0;
  const equivalentFreeMeals = data?.equivalentFreeMeals ?? 0;
  const activeCouponTotalValue = data?.activeCouponTotalValue ?? 0;
  const orderCount = data?.orderCount ?? 0;
  const expiring = data?.expiringSoonCoupon ?? null;

  const freeMealsLabel =
    equivalentFreeMeals >= 1
      ? Number.isInteger(equivalentFreeMeals)
        ? String(equivalentFreeMeals)
        : equivalentFreeMeals.toFixed(1)
      : equivalentFreeMeals > 0
        ? equivalentFreeMeals.toFixed(1)
        : '0';

  return (
    <section
      aria-labelledby="savings-ledger-heading"
      className="surface-savings-gold relative overflow-hidden rounded-[28px] p-5 sm:p-6"
    >
      {/* 极细顶沿暖金高光发丝线 */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-amber-400/65 to-transparent"
      />

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="badge-meituan-soft flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl shadow-2xs">
            <Wallet size={21} aria-hidden="true" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3
                id="savings-ledger-heading"
                className="display-heading text-lg font-extrabold text-slate-900"
              >
                我的省钱战绩
              </h3>
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100/85 px-2.5 py-0.5 text-[11px] font-bold text-amber-900 ring-1 ring-amber-300/65">
                <Sparkles size={11} aria-hidden="true" className="text-amber-700" />
                <span>暖瓷省钱账本</span>
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-600 tabular-nums">
              {data?.hasRealOrders
                ? `已统计 ${orderCount} 笔真实外卖账单 · 帮你在满减与神券里把每一顿省到极致`
                : orderCount > 0
                  ? `已记录 ${orderCount} 笔点单账单${meituanLoggedIn ? ' · 同步美团真单后自动校准' : ''}`
                  : '点单与叠用美团神券后，小呆会自动为你记下每一笔省下的饭钱'}
            </p>
          </div>
        </div>

        <TactileButton
          type="button"
          onClick={onGoSaveNow}
          className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-full border border-amber-300/80 bg-white/95 px-3 py-1 text-xs font-bold text-amber-900 shadow-2xs transition-colors hover:border-orange-300 hover:bg-orange-50 hover:text-orange-800"
        >
          <span>去挑十几块神价餐</span>
          <ArrowRight size={12} aria-hidden="true" />
        </TactileButton>
      </div>

      {/* 4 格高定省钱指标卡 */}
      {loading && !data ? (
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3" aria-busy="true">
          {[0, 1, 2, 3].map(idx => (
            <div
              key={idx}
              className="rounded-2xl border border-amber-900/[0.06] bg-white/85 p-3.5"
            >
              <div className="skeleton-shimmer h-3 w-16 rounded-md" />
              <div className="skeleton-shimmer mt-2.5 h-6 w-20 rounded-md" />
              <div className="skeleton-shimmer mt-2 h-2.5 w-24 rounded-md" />
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3">
          {/* 1. 累计已省金额（主焦点） */}
          <div className="rounded-2xl border border-orange-200/85 bg-gradient-to-br from-[#FFF7ED] via-white to-[#FFFBEB] p-3.5 shadow-2xs">
            <span className="block text-[11px] font-bold text-orange-900/80">累计已省金额</span>
            <div className="mt-1 flex items-baseline gap-0.5 text-2xl font-black tracking-tight text-orange-700 tabular-nums">
              <RollingNumber value={formatMoney(totalSaved)} prefix="¥" />
            </div>
            <span className="mt-1 block truncate text-[11px] text-slate-600">
              {totalSaved > 0 ? '真金白银省进自己口袋' : '第一顿神券餐正在路上'}
            </span>
          </div>

          {/* 2. 平均每顿实付 */}
          <div className="rounded-2xl border border-amber-900/[0.07] bg-white/92 p-3.5 shadow-2xs">
            <span className="block text-[11px] font-semibold text-slate-600">平均每顿实付</span>
            <div className="mt-1 flex items-baseline gap-1 text-slate-900 tabular-nums">
              <strong className="text-xl font-extrabold sm:text-2xl">
                {avgMealSpend > 0 ? `¥${formatMoney(avgMealSpend)}` : '—'}
              </strong>
              {avgMealSpend > 0 && (
                <span className="text-[11px] font-medium text-slate-500">/ 顿</span>
              )}
            </div>
            <span className="mt-1 block truncate text-[11px] text-slate-500">
              {avgMealSpend > 0 && avgMealSpend <= 22
                ? '稳稳拿捏二十元内快乐'
                : avgMealSpend > 0
                  ? '叠用神券可继续压低均价'
                  : '完成订单后自动统计'}
            </span>
          </div>

          {/* 3. 相当于白吃几顿外卖 */}
          <div className="rounded-2xl border border-amber-900/[0.07] bg-white/92 p-3.5 shadow-2xs">
            <span className="block text-[11px] font-semibold text-slate-600">相当于白吃外卖</span>
            <div className="mt-1 flex items-baseline gap-1 text-emerald-800 tabular-nums">
              <strong className="text-xl font-extrabold sm:text-2xl">{freeMealsLabel}</strong>
              <span className="text-xs font-bold text-emerald-700">顿</span>
            </div>
            <span className="mt-1 block truncate text-[11px] text-slate-500">
              {equivalentFreeMeals >= 1
                ? '省出来的全都是免费干饭'
                : '按每顿实付均价折算'}
            </span>
          </div>

          {/* 4. 手头可用神券总面额 */}
          <div className="rounded-2xl border border-rose-200/70 bg-gradient-to-br from-rose-50/55 via-white to-white p-3.5 shadow-2xs">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-800">
              <TicketPercent size={12} aria-hidden="true" className="shrink-0 text-rose-700" />
              <span>手头可用神券</span>
            </span>
            <div className="mt-1 flex items-baseline gap-1 text-rose-700 tabular-nums">
              <strong className="text-xl font-extrabold sm:text-2xl">
                ¥{formatMoney(activeCouponTotalValue)}
              </strong>
            </div>
            <span className="mt-1 block truncate text-[11px] text-slate-500 tabular-nums">
              {activeCouponTotalValue > 0
                ? data?.activeCouponCount
                  ? `共 ${data.activeCouponCount} 张${
                      data.maxSingleCouponAmount && data.maxSingleCouponAmount > 0
                        ? ` · 最高减 ¥${formatMoney(data.maxSingleCouponAmount)}`
                        : '可用神券'
                    }`
                  : '点餐时自动帮你算最大减额'
                : meituanLoggedIn
                  ? '去逛店页一键同步神券'
                  : '连美团自动读可用红包'}
            </span>
          </div>
        </div>
      )}

      {/* 临期神券倒计时急救提醒 */}
      <CollapsePresence show={Boolean(expiring)}>
        {expiring && (
          <div className="pt-3.5">
            <div
              role="status"
              aria-label="临期神券倒计时提醒"
              className="flex flex-col items-stretch gap-3 rounded-2xl border border-rose-200/90 bg-gradient-to-r from-rose-50/95 via-[#FFF7ED]/90 to-white px-4 py-3 shadow-2xs sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-700 ring-1 ring-rose-200/80">
                  <Clock3 size={15} aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-extrabold text-white">
                      <span
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 rounded-full bg-white ${
                          reduced ? '' : 'pulse-soft-rose'
                        }`}
                      />
                      <span>{expiring.expireLabel || '今天到期'}</span>
                    </span>
                    <strong className="text-pretty text-xs font-extrabold text-slate-900 tabular-nums">
                      「{expiring.title}」
                      {expiring.threshold > 0
                        ? `满 ${formatMoney(expiring.threshold)} 减 ${formatMoney(expiring.amount)}`
                        : `无门槛减 ${formatMoney(expiring.amount)}`}
                    </strong>
                  </div>
                  <p className="text-pretty mt-1 text-[11px] leading-relaxed text-rose-900/90 tabular-nums">
                    {typeof expiring.hoursLeft === 'number' && expiring.hoursLeft > 0
                      ? `仅剩约 ${expiring.hoursLeft} 小时，卡点凑单吃大餐最划算`
                      : '今天内即将到期，一键卡点挑高性价比真店餐用掉'}
                  </p>
                </div>
              </div>

              <TactileButton
                type="button"
                onClick={() => onUseExpiringCoupon(expiring)}
                className="btn-accent-primary inline-flex min-h-[38px] w-full shrink-0 items-center justify-center gap-1 rounded-full px-4 py-2 text-xs font-bold shadow-2xs sm:w-auto"
              >
                <span>去用掉临期神券</span>
                <ArrowRight size={13} aria-hidden="true" />
              </TactileButton>
            </div>
          </div>
        )}
      </CollapsePresence>
    </section>
  );
}

const SPICE_OPTIONS: Array<{ value: SpiceLevel; label: string; hint: string }> = [
  { value: 'none', label: spiceLabel.none, hint: '清淡原味' },
  { value: 'mild', label: spiceLabel.mild, hint: '微微提香' },
  { value: 'medium', label: spiceLabel.medium, hint: '过瘾带感' },
  { value: 'hot', label: spiceLabel.hot, hint: '无辣不欢' },
];

const BUDGET_PRESETS = [15, 20, 25, 35, 50];

const CUISINE_PRESETS = [
  '川菜',
  '湘菜',
  '粤菜',
  '江浙菜',
  '日料',
  '韩餐',
  '西餐',
  '轻食',
  '面食',
  '快餐',
  '烧烤',
  '奶茶甜品',
];

const DISLIKE_SUGGESTIONS = ['香菜', '葱', '蒜', '折耳根', '内脏', '肥肉'];
const ALLERGY_SUGGESTIONS = ['海鲜', '花生', '坚果', '牛奶', '芒果', '鸡蛋'];

function normalizeTagList(list?: string[]): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const trimmed = String(raw || '').trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function sameStringList(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

function TastePreferencesEditor({
  userProfile,
  onUpdatePreferences,
}: {
  userProfile?: UserProfile | null;
  onUpdatePreferences?: (payload: UserProfileUpdatePayload) => Promise<void>;
}) {
  const budgetSliderId = useId();
  const dislikeInputId = useId();
  const allergyInputId = useId();

  const initialSpice: SpiceLevel = userProfile?.preferences?.spiceLevel || 'mild';
  const initialBudgetMax =
    typeof userProfile?.preferences?.budgetMax === 'number' &&
    userProfile.preferences.budgetMax > 0
      ? Math.min(100, Math.max(10, Math.round(userProfile.preferences.budgetMax)))
      : 20;
  const initialCuisines = useMemo(
    () => normalizeTagList(userProfile?.preferences?.favoriteCuisines),
    [userProfile?.preferences?.favoriteCuisines],
  );
  const initialDislikes = useMemo(
    () => normalizeTagList(userProfile?.preferences?.dislikedIngredients),
    [userProfile?.preferences?.dislikedIngredients],
  );
  const initialAllergies = useMemo(
    () => normalizeTagList(userProfile?.preferences?.allergies),
    [userProfile?.preferences?.allergies],
  );

  const [spiceLevel, setSpiceLevel] = useState<SpiceLevel>(initialSpice);
  const [budgetMax, setBudgetMax] = useState<number>(initialBudgetMax);
  const [favoriteCuisines, setFavoriteCuisines] = useState<string[]>(initialCuisines);
  const [dislikedIngredients, setDislikedIngredients] = useState<string[]>(initialDislikes);
  const [allergies, setAllergies] = useState<string[]>(initialAllergies);
  const [dislikeDraft, setDislikeDraft] = useState('');
  const [allergyDraft, setAllergyDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<'idle' | 'saved'>('idle');
  const [saveError, setSaveError] = useState('');
  const feedbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = null;
      }
    };
  }, []);

  // 当后端用户资料加载或刷新时，同步表单状态
  useEffect(() => {
    setSpiceLevel(initialSpice);
    setBudgetMax(initialBudgetMax);
    setFavoriteCuisines(initialCuisines);
    setDislikedIngredients(initialDislikes);
    setAllergies(initialAllergies);
  }, [initialSpice, initialBudgetMax, initialCuisines, initialDislikes, initialAllergies]);

  const cuisineOptions = useMemo(() => {
    const merged = [...CUISINE_PRESETS];
    for (const c of favoriteCuisines) {
      if (!merged.includes(c)) merged.push(c);
    }
    return merged;
  }, [favoriteCuisines]);

  const isDirty =
    spiceLevel !== initialSpice ||
    budgetMax !== initialBudgetMax ||
    !sameStringList(favoriteCuisines, initialCuisines) ||
    !sameStringList(dislikedIngredients, initialDislikes) ||
    !sameStringList(allergies, initialAllergies);
  const canSave = isDirty || Boolean(dislikeDraft.trim()) || Boolean(allergyDraft.trim());

  const toggleCuisine = (cuisine: string) => {
    setSaveFeedback('idle');
    setSaveError('');
    setFavoriteCuisines(prev =>
      prev.includes(cuisine) ? prev.filter(item => item !== cuisine) : [...prev, cuisine],
    );
  };

  const addTagsFromDraft = (
    raw: string,
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    clearDraft: () => void,
  ) => {
    const tokens = raw
      .split(/[，,、\s]+/)
      .map(s => s.trim())
      .filter(Boolean);
    if (!tokens.length) return;
    setSaveFeedback('idle');
    setSaveError('');
    setter(prev => normalizeTagList([...prev, ...tokens]));
    clearDraft();
  };

  const handleTagKeyDown = (
    event: KeyboardEvent<HTMLInputElement>,
    raw: string,
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    clearDraft: () => void,
  ) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addTagsFromDraft(raw, setter, clearDraft);
    }
  };

  const handleReset = () => {
    setSpiceLevel(initialSpice);
    setBudgetMax(initialBudgetMax);
    setFavoriteCuisines(initialCuisines);
    setDislikedIngredients(initialDislikes);
    setAllergies(initialAllergies);
    setDislikeDraft('');
    setAllergyDraft('');
    setSaveError('');
    setSaveFeedback('idle');
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError('');
    setSaveFeedback('idle');

    // 将输入框里尚未按回车的残留词也一并纳入保存
    const finalDislikes = dislikeDraft.trim()
      ? normalizeTagList([
          ...dislikedIngredients,
          ...dislikeDraft
            .split(/[，,、\s]+/)
            .map(s => s.trim())
            .filter(Boolean),
        ])
      : dislikedIngredients;
    const finalAllergies = allergyDraft.trim()
      ? normalizeTagList([
          ...allergies,
          ...allergyDraft
            .split(/[，,、\s]+/)
            .map(s => s.trim())
            .filter(Boolean),
        ])
      : allergies;

    if (dislikeDraft.trim()) {
      setDislikedIngredients(finalDislikes);
      setDislikeDraft('');
    }
    if (allergyDraft.trim()) {
      setAllergies(finalAllergies);
      setAllergyDraft('');
    }

    const payload: UserProfileUpdatePayload = {
      spicePreference: spiceLevel,
      budgetMin: userProfile?.preferences?.budgetMin ?? 0,
      budgetMax,
      favoriteCuisines,
      allergies: finalAllergies,
      dislikedIngredients: finalDislikes,
    };

    try {
      if (onUpdatePreferences) {
        await onUpdatePreferences(payload);
      } else {
        await api.updateUserProfile(payload);
      }
      setSaveFeedback('saved');
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
      feedbackTimerRef.current = window.setTimeout(() => {
        feedbackTimerRef.current = null;
        setSaveFeedback(prev => (prev === 'saved' ? 'idle' : prev));
      }, 3200);
    } catch (reason) {
      setSaveError(reason instanceof Error ? reason.message : '保存长期口味偏好失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-labelledby="taste-longterm-prefs-heading"
      className="card-elevated rounded-3xl p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-orange-50 text-orange-700 ring-1 ring-orange-200/70">
            <SlidersHorizontal size={20} aria-hidden="true" />
          </div>
          <div>
            <h3
              id="taste-longterm-prefs-heading"
              className="display-heading text-base font-extrabold text-slate-900"
            >
              我的长期口味设定
            </h3>
            <p className="text-xs text-slate-600">
              AI 推荐、盲盒与逛店排序都会自动避开你的忌口并贴合日常预算。
            </p>
          </div>
        </div>

        {isDirty && (
          <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800 ring-1 ring-amber-200/80">
            有未保存的改动
          </span>
        )}
      </div>

      <div className="mt-5 space-y-5">
        {/* 辣度偏好 4 档 */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-bold text-slate-800">
              <Flame size={14} aria-hidden="true" className="text-orange-600" />
              <span>辣度偏好</span>
            </span>
            <span className="font-semibold text-orange-700">{spiceLabel[spiceLevel]}</span>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="辣度偏好">
            {SPICE_OPTIONS.map(option => {
              const active = spiceLevel === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => {
                    setSpiceLevel(option.value);
                    setSaveFeedback('idle');
                    setSaveError('');
                  }}
                  className={`pressable flex min-h-[46px] flex-col items-start justify-center rounded-2xl border px-3.5 py-2 text-left transition-colors ${
                    active
                      ? 'border-orange-400 bg-orange-50/90 text-orange-950 ring-1 ring-orange-300/80'
                      : 'border-slate-900/[0.08] bg-white text-slate-700 hover:border-orange-200 hover:bg-orange-50/40'
                  }`}
                >
                  <strong className="text-xs font-extrabold">{option.label}</strong>
                  <span className="text-[11px] text-slate-500">{option.hint}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 常规预算上限滑块 + 快选 */}
        <div className="space-y-2.5 rounded-2xl border border-slate-900/[0.07] bg-slate-50/75 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <label
              htmlFor={budgetSliderId}
              className="inline-flex items-center gap-1.5 font-bold text-slate-800"
            >
              <Wallet size={14} aria-hidden="true" className="text-orange-600" />
              <span>常规单餐预算上限</span>
            </label>
            <strong className="rounded-full bg-white px-3 py-0.5 text-sm font-extrabold text-orange-700 shadow-2xs ring-1 ring-orange-200/80 tabular-nums">
              ¥{budgetMax} 以内
            </strong>
          </div>

          <input
            id={budgetSliderId}
            type="range"
            min={10}
            max={100}
            step={5}
            value={budgetMax}
            onChange={event => {
              setBudgetMax(Number(event.target.value));
              setSaveFeedback('idle');
              setSaveError('');
            }}
            className="h-2 w-full cursor-pointer appearance-none rounded-full bg-orange-100 accent-orange-600"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {BUDGET_PRESETS.map(amount => {
                const active = budgetMax === amount;
                return (
                  <button
                    key={amount}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setBudgetMax(amount);
                      setSaveFeedback('idle');
                      setSaveError('');
                    }}
                    className={`pressable min-h-[28px] rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums transition-colors ${
                      active
                        ? 'btn-ink-warm'
                        : 'bg-white text-slate-700 ring-1 ring-slate-900/10 hover:bg-orange-50 hover:text-orange-700'
                    }`}
                  >
                    ¥{amount}
                  </button>
                );
              })}
            </div>
            <span className="text-[11px] text-slate-500 tabular-nums">范围 ¥10 – ¥100</span>
          </div>
        </div>

        {/* 偏爱菜系多选标签 */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-bold text-slate-800">
              <UtensilsCrossed size={14} aria-hidden="true" className="text-orange-600" />
              <span>偏爱菜系（可多选）</span>
            </span>
            <span className="text-slate-500 tabular-nums">
              已选 {favoriteCuisines.length} 项
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {cuisineOptions.map(cuisine => {
              const selected = favoriteCuisines.includes(cuisine);
              return (
                <button
                  key={cuisine}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => toggleCuisine(cuisine)}
                  className={`pressable min-h-[32px] rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                    selected
                      ? 'bg-orange-50 text-orange-800 ring-1 ring-orange-300'
                      : 'border border-slate-900/[0.09] bg-white text-slate-700 hover:border-orange-200 hover:text-slate-900'
                  }`}
                >
                  {cuisine}
                </button>
              );
            })}
          </div>
        </div>

        {/* 忌口与过敏原 */}
        <div className="grid gap-4 sm:grid-cols-2">
          {/* 忌口食材 */}
          <div className="space-y-2 rounded-2xl border border-slate-900/[0.07] bg-white p-3.5">
            <label
              htmlFor={dislikeInputId}
              className="block text-xs font-bold text-slate-800"
            >
              不吃的忌口食材
            </label>
            <div className="flex gap-1.5">
              <input
                id={dislikeInputId}
                type="text"
                value={dislikeDraft}
                maxLength={32}
                placeholder="输入后回车，如：香菜、折耳根"
                onChange={event => setDislikeDraft(event.target.value)}
                onKeyDown={event =>
                  handleTagKeyDown(event, dislikeDraft, setDislikedIngredients, () =>
                    setDislikeDraft(''),
                  )
                }
                className="min-h-[36px] min-w-0 flex-1 rounded-xl border border-slate-900/12 bg-slate-50/70 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-500 focus:border-orange-500 focus:bg-white focus:outline-none"
              />
              <button
                type="button"
                aria-label="添加忌口食材"
                onClick={() =>
                  addTagsFromDraft(dislikeDraft, setDislikedIngredients, () => setDislikeDraft(''))
                }
                className="btn-ink-warm pressable inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold"
              >
                <Plus size={13} aria-hidden="true" />
                <span>添加</span>
              </button>
            </div>

            {dislikedIngredients.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {dislikedIngredients.map(tag => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900 ring-1 ring-amber-200/80"
                  >
                    <span>不吃 {tag}</span>
                    <button
                      type="button"
                      aria-label={`移除忌口 ${tag}`}
                      onClick={() => {
                        setDislikedIngredients(prev => prev.filter(item => item !== tag));
                        setSaveFeedback('idle');
                      }}
                      className="pressable flex h-4 w-4 items-center justify-center rounded-full text-amber-800 transition-colors hover:bg-amber-200/70"
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[11px] text-slate-500">
              <span>快捷添加：</span>
              {DISLIKE_SUGGESTIONS.filter(item => !dislikedIngredients.includes(item)).map(item => (
                <button
                  key={item}
                  type="button"
                  onClick={() => {
                    setDislikedIngredients(prev => normalizeTagList([...prev, item]));
                    setSaveFeedback('idle');
                  }}
                  className="pressable rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700 transition-colors hover:bg-amber-50 hover:text-amber-900"
                >
                  + {item}
                </button>
              ))}
            </div>
          </div>

          {/* 过敏原 */}
          <div className="space-y-2 rounded-2xl border border-slate-900/[0.07] bg-white p-3.5">
            <label
              htmlFor={allergyInputId}
              className="inline-flex items-center gap-1 text-xs font-bold text-slate-800"
            >
              <AlertTriangle size={13} aria-hidden="true" className="text-rose-600" />
              <span>食物过敏原（严格过滤）</span>
            </label>
            <div className="flex gap-1.5">
              <input
                id={allergyInputId}
                type="text"
                value={allergyDraft}
                maxLength={32}
                placeholder="输入后回车，如：海鲜、花生"
                onChange={event => setAllergyDraft(event.target.value)}
                onKeyDown={event =>
                  handleTagKeyDown(event, allergyDraft, setAllergies, () => setAllergyDraft(''))
                }
                className="min-h-[36px] min-w-0 flex-1 rounded-xl border border-slate-900/12 bg-slate-50/70 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-500 focus:border-orange-500 focus:bg-white focus:outline-none"
              />
              <button
                type="button"
                aria-label="添加过敏原"
                onClick={() =>
                  addTagsFromDraft(allergyDraft, setAllergies, () => setAllergyDraft(''))
                }
                className="btn-ink-warm pressable inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold"
              >
                <Plus size={13} aria-hidden="true" />
                <span>添加</span>
              </button>
            </div>

            {allergies.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {allergies.map(tag => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-800 ring-1 ring-rose-200/80"
                  >
                    <span>过敏 · {tag}</span>
                    <button
                      type="button"
                      aria-label={`移除过敏原 ${tag}`}
                      onClick={() => {
                        setAllergies(prev => prev.filter(item => item !== tag));
                        setSaveFeedback('idle');
                      }}
                      className="pressable flex h-4 w-4 items-center justify-center rounded-full text-rose-700 transition-colors hover:bg-rose-200/70"
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[11px] text-slate-500">
              <span>快捷添加：</span>
              {ALLERGY_SUGGESTIONS.filter(item => !allergies.includes(item)).map(item => (
                <button
                  key={item}
                  type="button"
                  onClick={() => {
                    setAllergies(prev => normalizeTagList([...prev, item]));
                    setSaveFeedback('idle');
                  }}
                  className="pressable rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700 transition-colors hover:bg-rose-50 hover:text-rose-800"
                >
                  + {item}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 保存结果与报错反馈 */}
        <CollapsePresence show={Boolean(saveError)}>
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
          >
            <CircleAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-rose-700" />
            <span>{saveError}</span>
          </div>
        </CollapsePresence>

        <CollapsePresence show={saveFeedback === 'saved'}>
          <div
            role="status"
            className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/90 px-3.5 py-2.5 text-xs font-semibold text-emerald-800"
          >
            <CheckCircle2 size={15} aria-hidden="true" className="shrink-0 text-emerald-700" />
            <span>长期口味偏好已保存，小呆下次帮你挑餐会自动记住</span>
          </div>
        </CollapsePresence>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-900/[0.06] pt-4">
          {isDirty && (
            <button
              type="button"
              disabled={saving}
              onClick={handleReset}
              className="pressable min-h-[40px] rounded-xl border border-slate-900/12 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              还原
            </button>
          )}
          <TactileButton
            type="button"
            disabled={saving || !canSave}
            onClick={() => void handleSave()}
            className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-5 py-2 text-xs font-bold transition-colors ${
              saving || !canSave
                ? 'border border-slate-900/[0.08] bg-[#EFECE6] text-slate-500'
                : 'btn-accent-primary shadow-2xs'
            }`}
          >
            {saving ? (
              <Loader2 size={14} aria-hidden="true" className="motion-safe:animate-spin" />
            ) : (
              <Save size={14} aria-hidden="true" />
            )}
            <span>{saving ? '保存中…' : canSave ? '保存偏好' : '暂无改动'}</span>
          </TactileButton>
        </div>
      </div>
    </section>
  );
}

export function TasteView({
  tasteProfile,
  tastePassport,
  weeklyRecap,
  savingsSummary: externalSavingsSummary = null,
  userProfile = null,
  loading = false,
  loadError = null,
  meituanLoggedIn = false,
  onSyncMeituanOrders,
  onRefresh,
  onUpdatePreferences,
  onStartPrompt,
  onExploreCuisine,
  onGoMarketplace,
}: {
  tasteProfile: TasteProfile | null;
  tastePassport: TastePassport | null;
  weeklyRecap: WeeklyTasteRecap | null;
  savingsSummary?: SavingsSummary | SavingsSummaryData | null;
  userProfile?: UserProfile | null;
  loading?: boolean;
  loadError?: string | null;
  meituanLoggedIn?: boolean;
  onSyncMeituanOrders?: () => Promise<void> | void;
  onRefresh?: () => void;
  onUpdatePreferences?: (payload: UserProfileUpdatePayload) => Promise<void>;
  onStartPrompt: (prompt: string) => void;
  onExploreCuisine: (cuisine: string) => void;
  onGoMarketplace?: (opts?: { couponSprint?: boolean }) => void;
}) {
  const [syncingOrders, setSyncingOrders] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState('');
  const [syncError, setSyncError] = useState('');
  const [fetchedSavings, setFetchedSavings] = useState<SavingsSummaryData | null>(null);
  const [savingsLoading, setSavingsLoading] = useState(false);
  const mountedRef = useRef(true);
  const syncFeedbackTimerRef = useRef<number | null>(null);

  const profileEmbeddedSavings = useMemo(() => {
    const raw = (tasteProfile as (TasteProfile & { savingsSummary?: unknown }) | null)
      ?.savingsSummary;
    return normalizeSavingsSummary(raw);
  }, [tasteProfile]);

  const effectiveSavingsSummary =
    externalSavingsSummary ?? profileEmbeddedSavings ?? fetchedSavings;

  // 拉取 /api/user/savings-summary（优先后端，失败或慢时静默安全降级到本地账单汇总，绝不白屏）
  useEffect(() => {
    if (externalSavingsSummary || profileEmbeddedSavings) {
      setSavingsLoading(false);
      return;
    }
    let cancelled = false;
    setSavingsLoading(true);

    const loadSummary = async () => {
      try {
        const remote = await api.savingsSummary();
        const parsed = normalizeSavingsSummary(remote);
        if (!cancelled && parsed) {
          setFetchedSavings(parsed);
          return;
        }
      } catch {
        // 静默降级到本地账单汇总，绝不因接口慢或旧版本而白屏
      }

      if (cancelled) return;
      try {
        const [ordersRes, couponsRes] = await Promise.all([
          api.orders().catch(() => [] as Order[]),
          meituanLoggedIn
            ? api.meituanCoupons(false).catch(() => ({ coupons: [] as MeituanCoupon[] }))
            : Promise.resolve({ coupons: [] as MeituanCoupon[] }),
        ]);
        if (cancelled) return;
        const localSummary = buildLocalSavingsSummary(
          Array.isArray(ordersRes) ? ordersRes : [],
          Array.isArray(couponsRes.coupons) ? couponsRes.coupons : [],
          weeklyRecap,
        );
        setFetchedSavings(localSummary);
      } catch {
        if (!cancelled) {
          setFetchedSavings(buildLocalSavingsSummary([], [], weeklyRecap));
        }
      } finally {
        if (!cancelled) setSavingsLoading(false);
      }
    };

    void loadSummary().finally(() => {
      if (!cancelled) setSavingsLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [
    externalSavingsSummary,
    profileEmbeddedSavings,
    meituanLoggedIn,
    weeklyRecap,
    tasteProfile?.checkInCount,
  ]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (syncFeedbackTimerRef.current !== null) {
        window.clearTimeout(syncFeedbackTimerRef.current);
        syncFeedbackTimerRef.current = null;
      }
    };
  }, []);

  const hasAny = Boolean(tasteProfile || tastePassport || weeklyRecap);
  const showSkeleton = loading && !hasAny;
  const showFatalError = !loading && Boolean(loadError) && !hasAny;
  const showWeeklyHighlights = Boolean(
    weeklyRecap?.hasData &&
      (weeklyRecap.topRestaurant || weeklyRecap.itemCount > 0 || weeklyRecap.dominantMood),
  );

  const completedOrders =
    tastePassport?.completedOrderCount ?? weeklyRecap?.orderCount ?? 0;
  const totalStamps = tastePassport?.totalStamps ?? 0;
  const unlockedCount = tastePassport?.unlockedCount ?? 0;
  const passportIncomplete =
    totalStamps === 0 || unlockedCount < Math.ceil(totalStamps * 0.6);
  const showMeituanSyncBanner = Boolean(
    meituanLoggedIn && !showSkeleton && (completedOrders < 3 || passportIncomplete),
  );

  const handleSyncMeituanOrders = async () => {
    if (syncingOrders) return;
    setSyncingOrders(true);
    setSyncError('');
    setSyncFeedback('');
    try {
      if (onSyncMeituanOrders) {
        await onSyncMeituanOrders();
      } else {
        await api.meituanSyncOrders();
        onRefresh?.();
      }
      if (!mountedRef.current) return;
      setSyncFeedback('已同步美团历史真单，菜系护照与口味档案已为你更新');
      if (syncFeedbackTimerRef.current !== null) {
        window.clearTimeout(syncFeedbackTimerRef.current);
      }
      syncFeedbackTimerRef.current = window.setTimeout(() => {
        syncFeedbackTimerRef.current = null;
        if (mountedRef.current) setSyncFeedback('');
      }, 4000);
    } catch (reason) {
      if (!mountedRef.current) return;
      setSyncError(
        reason instanceof Error ? reason.message : '同步美团历史订单失败，请稍后重试',
      );
    } finally {
      if (mountedRef.current) {
        setSyncingOrders(false);
      }
    }
  };

  return (
    <section className="w-full flex-1 overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-4xl space-y-5">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h2 className="display-heading text-2xl font-extrabold text-slate-900">
              吃过之后，也值得记住
            </h2>
            <p className="text-pretty text-sm text-slate-600">
              每次下单完成并写下回味打卡后，会自动点亮菜系护照印章与一周饭感周报，让小呆越来越懂你。
            </p>
          </div>
          {onRefresh && (
            <TactileButton
              type="button"
              disabled={loading}
              aria-label="刷新口味档案与护照数据"
              onClick={onRefresh}
              className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-full border border-slate-900/10 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs transition-colors hover:border-orange-200 hover:bg-orange-50/60 hover:text-orange-800 disabled:opacity-60"
            >
              <RefreshCw
                size={13}
                aria-hidden="true"
                className={loading ? 'motion-safe:animate-spin text-orange-700' : ''}
              />
              <span>{loading ? '刷新中…' : '刷新'}</span>
            </TactileButton>
          )}
        </header>

        {/* 有缓存数据时仍暴露非阻断错误提示 */}
        {loadError && hasAny && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-xs text-rose-800"
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <CircleAlert size={15} aria-hidden="true" className="shrink-0 text-rose-700" />
              <span>{loadError}</span>
            </span>
            {onRefresh && (
              <TactileButton
                type="button"
                disabled={loading}
                onClick={onRefresh}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-white px-3 py-1 font-semibold text-rose-800 shadow-2xs ring-1 ring-rose-200/80 transition-colors hover:bg-rose-100 disabled:opacity-60"
              >
                <RefreshCw
                  size={12}
                  aria-hidden="true"
                  className={loading ? 'motion-safe:animate-spin' : ''}
                />
                <span>重试</span>
              </TactileButton>
            )}
          </div>
        )}

        {/* 「我的省钱战绩」高定核心看板（位于口味档案页最上方） */}
        <SavingsLedgerCard
          summary={effectiveSavingsSummary}
          loading={savingsLoading && !effectiveSavingsSummary}
          meituanLoggedIn={meituanLoggedIn}
          onUseExpiringCoupon={coupon => {
            if (onGoMarketplace) {
              onGoMarketplace({ couponSprint: true });
              return;
            }
            const desc =
              coupon.threshold > 0
                ? `满${formatMoney(coupon.threshold)}减${formatMoney(coupon.amount)}`
                : `减${formatMoney(coupon.amount)}`;
            onStartPrompt(
              `我有一张今天到期的美团神券（${coupon.title}，${desc}），帮我卡点挑一套过起送且到手最省的附近真店餐把它用掉`,
            );
          }}
          onGoSaveNow={() => {
            if (onGoMarketplace) {
              onGoMarketplace({ couponSprint: false });
              return;
            }
            onStartPrompt('帮我挑一顿附近真店券后20元以内、免配送低打包且直接过起送价的高性价比餐');
          }}
        />

        {/* 美团历史真单同步引导条 */}
        {showMeituanSyncBanner && (
          <div
            role="region"
            aria-label="从美团历史真单同步品味"
            className="rounded-3xl border border-amber-200/85 bg-gradient-to-r from-[#FFFBEB] via-[#FFF7ED]/80 to-white px-5 py-4 shadow-2xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-3.5">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <span className="badge-meituan-soft flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl shadow-2xs">
                  <Sparkles size={18} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <strong className="block text-sm font-extrabold text-slate-900">
                    从美团历史真单同步品味，一键点亮菜系护照
                  </strong>
                  <p className="text-pretty mt-0.5 text-xs leading-relaxed text-slate-600">
                    {completedOrders < 3
                      ? '已连接美团账号，立即同步过往真实外卖订单，快速生成味觉等级、饭感周报与各菜系印章。'
                      : `已连接美团账号（当前已解锁 ${unlockedCount}/${totalStamps} 枚印章），同步最新历史真单即可继续点亮更多风味。`}
                  </p>
                </div>
              </div>
              <TactileButton
                type="button"
                disabled={syncingOrders || loading}
                onClick={() => void handleSyncMeituanOrders()}
                className="btn-ink-warm inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold transition-colors disabled:opacity-60"
              >
                {syncingOrders ? (
                  <Loader2
                    size={14}
                    aria-hidden="true"
                    className="motion-safe:animate-spin"
                  />
                ) : (
                  <RefreshCw size={13} aria-hidden="true" />
                )}
                <span>{syncingOrders ? '正在同步真单…' : '同步美团历史真单'}</span>
              </TactileButton>
            </div>

            {syncFeedback && (
              <p
                role="status"
                aria-live="polite"
                className="mt-3 flex items-center gap-1.5 rounded-xl border border-emerald-200/90 bg-emerald-50/90 px-3 py-2 text-xs font-semibold text-emerald-800"
              >
                <CheckCircle2 size={14} aria-hidden="true" className="shrink-0 text-emerald-700" />
                <span>{syncFeedback}</span>
              </p>
            )}

            {syncError && (
              <p
                role="alert"
                className="mt-3 flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/90 px-3 py-2 text-xs font-medium text-rose-800"
              >
                <CircleAlert size={14} aria-hidden="true" className="shrink-0 text-rose-700" />
                <span>{syncError}</span>
              </p>
            )}
          </div>
        )}

        {/* 骨架屏状态 */}
        {showSkeleton && (
          <div className="space-y-4" aria-busy="true" aria-label="正在加载口味档案">
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="card-elevated space-y-4 rounded-3xl p-6">
                <div className="flex items-center gap-3">
                  <div className="skeleton-shimmer h-12 w-12 rounded-2xl" />
                  <div className="flex-1 space-y-2">
                    <div className="skeleton-shimmer h-3 w-20 rounded-md" />
                    <div className="skeleton-shimmer h-5 w-32 rounded-md" />
                  </div>
                </div>
                <div className="skeleton-shimmer h-2 w-full rounded-full" />
                <div className="flex gap-2">
                  <div className="skeleton-shimmer h-6 w-20 rounded-full" />
                  <div className="skeleton-shimmer h-6 w-16 rounded-full" />
                </div>
              </div>
              <div className="card-elevated space-y-4 rounded-3xl p-6">
                <div className="flex items-center gap-3">
                  <div className="skeleton-shimmer h-12 w-12 rounded-2xl" />
                  <div className="flex-1 space-y-2">
                    <div className="skeleton-shimmer h-3 w-24 rounded-md" />
                    <div className="skeleton-shimmer h-5 w-36 rounded-md" />
                  </div>
                </div>
                <div className="skeleton-shimmer h-4 w-5/6 rounded-md" />
                <div className="skeleton-shimmer h-8 w-full rounded-xl" />
              </div>
            </div>
            <div className="card-elevated space-y-3 rounded-3xl p-6">
              <div className="skeleton-shimmer h-5 w-36 rounded-md" />
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[0, 1, 2, 3].map(n => (
                  <div key={n} className="skeleton-shimmer h-24 rounded-2xl" />
                ))}
              </div>
            </div>
          </div>
        )}

        {/* 错误重试态（绝不误导显示空态） */}
        {showFatalError && (
          <div
            role="alert"
            className="card-elevated flex flex-col items-center justify-center rounded-3xl border border-rose-200/80 bg-white px-6 py-12 text-center"
          >
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-50 text-rose-700 ring-1 ring-rose-200/70">
              <CircleAlert size={22} aria-hidden="true" />
            </div>
            <h3 className="text-base font-extrabold text-slate-900">口味档案加载失败</h3>
            <p className="text-pretty mt-1.5 max-w-md text-xs leading-relaxed text-slate-600">
              {loadError}
            </p>
            {onRefresh && (
              <TactileButton
                type="button"
                onClick={onRefresh}
                className="btn-accent-primary mt-5 inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-5 py-2 text-xs font-bold"
              >
                <RefreshCw size={13} aria-hidden="true" />
                <span>重新加载</span>
              </TactileButton>
            )}
          </div>
        )}

        {/* 真正空态 */}
        {!showSkeleton && !showFatalError && !hasAny && (
          <EmptyState
            title="口味档案正在准备中"
            description="完成一笔订单并留下回味后，这里会点亮你的味觉等级与护照印章。"
            actionLabel="去开今日盲盒"
            onAction={() => onStartPrompt('帮我推荐一顿今天的盲盒餐')}
          />
        )}

        {/* 味觉等级与一周饭感周报入口 */}
        {(tasteProfile || weeklyRecap) && (
          <div className="grid gap-4 lg:grid-cols-2 lg:items-stretch">
            {tasteProfile && <TasteProfileCard profile={tasteProfile} />}
            {weeklyRecap && <WeeklyRecapEntry recap={weeklyRecap} onStartPrompt={onStartPrompt} />}
          </div>
        )}

        {/* 周报关键亮点速览：最常逛门店 / 品尝菜品数 / 饭感主旋律 */}
        {showWeeklyHighlights && weeklyRecap && (
          <div
            aria-label="本周食记概览"
            className="grid gap-3 sm:grid-cols-3"
          >
            <div className="card-elevated flex items-center gap-3 rounded-2xl px-4 py-3.5">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700 ring-1 ring-amber-200/70">
                <Store size={18} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block text-[11px] font-semibold text-slate-500">本周最常光顾</span>
                <strong className="mt-0.5 block truncate text-sm font-extrabold text-slate-900">
                  {weeklyRecap.topRestaurant || '探索多家新店'}
                </strong>
                <span className="block text-[11px] text-slate-500 tabular-nums">
                  {weeklyRecap.orderCount} 餐 · 活跃 {weeklyRecap.activeDays} 天
                </span>
              </div>
            </div>

            <div className="card-elevated flex items-center gap-3 rounded-2xl px-4 py-3.5">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-50 text-orange-700 ring-1 ring-orange-200/70">
                <UtensilsCrossed size={18} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <span className="block text-[11px] font-semibold text-slate-500">本周品尝菜品</span>
                <strong className="mt-0.5 block text-sm font-extrabold text-slate-900 tabular-nums">
                  {weeklyRecap.itemCount} 道美味
                </strong>
                <span className="block text-[11px] text-slate-500 tabular-nums">
                  遇见 {weeklyRecap.distinctCuisineCount} 种风味
                </span>
              </div>
            </div>

            <div className="card-elevated flex items-center gap-3 rounded-2xl px-4 py-3.5">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-700 ring-1 ring-rose-200/70">
                <Heart size={18} aria-hidden="true" fill="currentColor" />
              </span>
              <div className="min-w-0">
                <span className="block text-[11px] font-semibold text-slate-500">本周饭感主旋律</span>
                <strong className="mt-0.5 block truncate text-sm font-extrabold text-slate-900">
                  {weeklyRecap.dominantMood
                    ? moodLabels[weeklyRecap.dominantMood]
                    : '稳稳干饭中'}
                </strong>
                <span className="block text-[11px] text-slate-500 tabular-nums">
                  均价 ¥{weeklyRecap.averageOrderValue.toFixed(0)} / 餐
                </span>
              </div>
            </div>
          </div>
        )}

        {/* 我的长期口味设定面板 */}
        {(userProfile || onUpdatePreferences) && (
          <TastePreferencesEditor
            userProfile={userProfile}
            onUpdatePreferences={onUpdatePreferences}
          />
        )}

        {/* 菜系护照印章 */}
        {tastePassport && (
          <TastePassportCard
            passport={tastePassport}
            onExplore={onExploreCuisine}
            isRealMeituan={meituanLoggedIn}
          />
        )}
      </div>
    </section>
  );
}
