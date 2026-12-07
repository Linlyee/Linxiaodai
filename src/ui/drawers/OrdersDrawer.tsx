import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowRight,
  Bike,
  CheckCircle2,
  ChefHat,
  ChevronDown,
  CircleAlert,
  Clock3,
  CreditCard,
  ExternalLink,
  Flame,
  Heart,
  Link2,
  Loader2,
  MapPin,
  Package,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShoppingBag,
  Store,
  TicketPercent,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type { MealMood, MeituanOpenTarget, Order, TasteTag } from '../../types';
import { formatMoney, statusLabel } from '../constants';
import { EXPO_OUT, SPRING_SMOOTH, SPRING_SNAPPY } from '../motion';
import { CollapsePresence } from '../motionPrimitives';
import { TactileButton } from '../primitives';
import { MealReflectionModal } from '../modals/MealReflectionModal';

type OrderFilter = 'active' | 'all' | 'completed' | 'meituan';

function isRealSyncedOrder(order: Order): boolean {
  const ext = order as Order & {
    isRealMeituan?: boolean;
    isDemoOrder?: boolean;
    fulfillment: Order['fulfillment'] & { isRealMeituan?: boolean };
  };
  if (typeof ext.isRealMeituan === 'boolean') return ext.isRealMeituan;
  if (typeof ext.fulfillment?.isRealMeituan === 'boolean') return ext.fulfillment.isRealMeituan;
  if (ext.isDemoOrder === true) return false;
  return Boolean(
    order.fulfillment.isRealOrder || order.fulfillment.fulfillmentOrigin === 'synced_meituan',
  );
}

export function OrdersDrawerContent({
  orders,
  busyOrderId,
  hasCartItems,
  isRefreshing,
  isInitialLoading,
  isSyncingMeituan,
  meituanLoggedIn,
  syncError,
  meituanSyncError,
  needsVerification,
  verifyUrl,
  availableShopIds,
  onRefresh,
  onSyncMeituan,
  onOpenRealMeituan,
  onOpenMeituanVerify,
  onOpenMarketplace,
  onOpenShopById,
  onOpenMeituanAuth,
  onOrderAction,
  onReorder,
  onSaveReflection,
}: {
  orders: Order[];
  busyOrderId: string | null;
  hasCartItems: boolean;
  isRefreshing: boolean;
  isInitialLoading?: boolean;
  isSyncingMeituan?: boolean;
  meituanLoggedIn?: boolean;
  syncError: string;
  meituanSyncError?: string;
  needsVerification?: boolean;
  verifyUrl?: string;
  availableShopIds?: Set<string> | string[];
  onRefresh: () => void;
  onSyncMeituan?: () => void;
  onOpenRealMeituan?: (target: MeituanOpenTarget) => Promise<void> | void;
  onOpenMeituanVerify?: (url?: string) => Promise<void> | void;
  onOpenMarketplace?: () => void;
  onOpenShopById?: (restaurantId: string) => void;
  onOpenMeituanAuth?: () => void;
  onOrderAction: (id: string, action: 'pay' | 'cancel') => void;
  onReorder: (id: string) => Promise<void>;
  onSaveReflection: (
    id: string,
    mood: MealMood,
    tags: TasteTag[],
    note: string,
  ) => Promise<void>;
}) {
  const uniqueOrders = useMemo(() => {
    const seen = new Set<string>();
    return orders.filter(order => {
      if (seen.has(order.id)) return false;
      seen.add(order.id);
      return true;
    });
  }, [orders]);

  const activeOrders = uniqueOrders.filter(order => !['completed', 'cancelled'].includes(order.status));
  const completedOrders = uniqueOrders.filter(order => order.status === 'completed');
  const realOrders = uniqueOrders.filter(isRealSyncedOrder);
  const availableShopIdSet = useMemo(() => {
    if (!availableShopIds) return null;
    return availableShopIds instanceof Set ? availableShopIds : new Set(availableShopIds);
  }, [availableShopIds]);

  const [filter, setFilter] = useState<OrderFilter>(() =>
    activeOrders.length ? 'active' : 'all',
  );
  const [openingVerify, setOpeningVerify] = useState(false);
  const reduced = useReducedMotion();

  const prevOrderIdsRef = useRef<Set<string>>(new Set(uniqueOrders.map(o => o.id)));
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  // Auto-switch filter to 'all' when newly synced/loaded orders aren't in 'active'
  useEffect(() => {
    const prevIds = prevOrderIdsRef.current;
    const newlyAdded = uniqueOrders.filter(o => !prevIds.has(o.id));
    prevOrderIdsRef.current = new Set(uniqueOrders.map(o => o.id));
    if (
      newlyAdded.length > 0 &&
      filter === 'active' &&
      newlyAdded.every(o => ['completed', 'cancelled'].includes(o.status))
    ) {
      setFilter('all');
    }
  }, [uniqueOrders, filter]);

  useEffect(() => {
    if (filter === 'meituan' && realOrders.length === 0) {
      setFilter('all');
    }
  }, [filter, realOrders.length]);

  const filterTabs: Array<{ id: OrderFilter; label: string; count: number }> = [
    { id: 'active', label: '进行中', count: activeOrders.length },
    { id: 'all', label: '全部', count: uniqueOrders.length },
    { id: 'completed', label: '已完成', count: completedOrders.length },
    ...(realOrders.length > 0
      ? [{ id: 'meituan' as const, label: '美团真单', count: realOrders.length }]
      : []),
  ];

  const visibleOrders =
    filter === 'active'
      ? activeOrders
      : filter === 'completed'
        ? completedOrders
        : filter === 'meituan'
          ? realOrders
          : uniqueOrders;

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = filterTabs.findIndex(tab => tab.id === filter);
    if (idx < 0) return;
    let nextIdx = -1;
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % filterTabs.length;
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + filterTabs.length) % filterTabs.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = filterTabs.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      const nextTab = filterTabs[nextIdx];
      setFilter(nextTab.id);
      tabRefs.current[nextTab.id]?.focus();
    }
  };

  const handleOpenVerify = async () => {
    if (!onOpenMeituanVerify || openingVerify) return;
    setOpeningVerify(true);
    try {
      await onOpenMeituanVerify(verifyUrl);
    } catch {
      // Toast already surfaced by parent openMeituanVerify
    } finally {
      setOpeningVerify(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="订单筛选"
            onKeyDown={handleTabKeyDown}
            className="no-scrollbar flex max-w-full flex-1 items-center gap-0.5 overflow-x-auto rounded-full bg-[#F4EFE8] p-1 text-xs font-semibold ring-1 ring-orange-900/[0.05] sm:flex-initial"
          >
            {filterTabs.map(tab => {
              const selected = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={el => {
                    tabRefs.current[tab.id] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setFilter(tab.id)}
                  className={`pressable relative z-10 inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full px-2.5 py-1 transition-colors ${
                    selected ? 'text-slate-900' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {selected && (
                    <motion.span
                      layoutId="orders-filter-pill"
                      transition={SPRING_SNAPPY}
                      aria-hidden="true"
                      className="absolute inset-0 -z-10 rounded-full bg-white shadow-xs ring-1 ring-slate-900/[0.05]"
                    />
                  )}
                  <span>{tab.label}</span>
                  <span className="tabular-nums">{tab.count}</span>
                </button>
              );
            })}
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {onSyncMeituan && (
              <TactileButton
                type="button"
                disabled={isSyncingMeituan}
                onClick={onSyncMeituan}
                className="btn-meituan-soft inline-flex min-h-[34px] items-center gap-1 rounded-full px-3 py-1 text-xs font-bold transition-colors disabled:opacity-60"
              >
                {isSyncingMeituan ? (
                  <Loader2 size={12} aria-hidden="true" className="motion-safe:animate-spin" />
                ) : meituanLoggedIn ? (
                  <Store size={12} aria-hidden="true" />
                ) : (
                  <Link2 size={12} aria-hidden="true" />
                )}
                <span>{isSyncingMeituan ? '拉取中…' : '同步美团'}</span>
              </TactileButton>
            )}
            <TactileButton
              type="button"
              disabled={isRefreshing}
              aria-label="刷新订单与配送进度"
              onClick={onRefresh}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-slate-900/[0.08] bg-white/95 px-3 py-1 text-xs font-semibold text-slate-700 shadow-2xs transition-colors hover:border-orange-200 hover:bg-[#FAF7F2] hover:text-slate-900 disabled:opacity-60"
            >
              <RefreshCw
                size={12}
                aria-hidden="true"
                className={isRefreshing ? 'motion-safe:animate-spin' : ''}
              />
              <span>{isRefreshing ? '同步中' : '刷新'}</span>
            </TactileButton>
          </div>
        </div>

        <CollapsePresence show={Boolean(needsVerification)}>
          <div className="pt-3.5">
            <div
              className="space-y-2.5 rounded-[22px] border border-amber-200/80 bg-[#FFFBF2] p-4 text-xs text-amber-950 shadow-2xs"
              role="alert"
            >
              <div className="flex items-start gap-2">
                <ShieldAlert
                  size={16}
                  aria-hidden="true"
                  className="mt-0.5 shrink-0 text-amber-700"
                />
                <div>
                  <strong className="block font-bold">同步美团订单需要先完成安全验证</strong>
                  <p className="text-pretty mt-0.5 text-amber-900">
                    点下面按钮完成一次验证，完成后点「验证后重新同步」即可查看最新美团订单。
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {onOpenMeituanVerify && (
                  <TactileButton
                    type="button"
                    disabled={openingVerify}
                    onClick={handleOpenVerify}
                    className="btn-meituan-soft inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-2xl px-3.5 py-2 font-bold transition-colors disabled:opacity-60"
                  >
                    {openingVerify ? (
                      <Loader2 size={13} aria-hidden="true" className="motion-safe:animate-spin" />
                    ) : (
                      <ExternalLink size={13} aria-hidden="true" />
                    )}
                    <span>{openingVerify ? '正在打开…' : '去完成安全验证'}</span>
                  </TactileButton>
                )}
                {onSyncMeituan && (
                  <button
                    type="button"
                    disabled={isSyncingMeituan}
                    onClick={onSyncMeituan}
                    className="pressable min-h-[40px] rounded-2xl border border-amber-900/15 bg-white px-3.5 py-2 font-semibold text-amber-950 transition-colors hover:bg-amber-50/70 disabled:opacity-60"
                  >
                    验证后重新同步
                  </button>
                )}
              </div>
            </div>
          </div>
        </CollapsePresence>

        <CollapsePresence show={Boolean(meituanSyncError)}>
          <div className="pt-3.5">
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-[20px] border border-rose-200/80 bg-rose-50/90 px-3.5 py-2.5 text-xs text-rose-800"
              role="alert"
            >
              <span className="inline-flex items-center gap-1.5">
                <CircleAlert size={15} aria-hidden="true" className="shrink-0 text-rose-700" />
                <span>{meituanSyncError}</span>
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {onOpenMeituanAuth &&
                  meituanSyncError &&
                  /(过期|失效|未登录|重新登录|重新连接)/.test(meituanSyncError) && (
                    <button
                      type="button"
                      onClick={onOpenMeituanAuth}
                      className="btn-accent-primary pressable rounded-full px-3 py-1 font-semibold shadow-2xs"
                    >
                      重新连接美团
                    </button>
                  )}
                {onSyncMeituan && (
                  <button
                    type="button"
                    disabled={isSyncingMeituan}
                    onClick={onSyncMeituan}
                    className="pressable rounded-full bg-white px-3 py-1 font-semibold text-rose-800 shadow-2xs ring-1 ring-rose-200/70 transition-colors hover:bg-rose-100/70 disabled:opacity-60"
                  >
                    重试
                  </button>
                )}
              </div>
            </div>
          </div>
        </CollapsePresence>

        <CollapsePresence show={Boolean(syncError)}>
          <div className="pt-3.5">
            <div
              className="flex items-center justify-between gap-2 rounded-[20px] border border-amber-200/80 bg-[#FFFBF2] px-3.5 py-2.5 text-xs text-amber-950"
              role="alert"
            >
              <span className="inline-flex items-center gap-1.5">
                <CircleAlert size={15} aria-hidden="true" className="shrink-0 text-amber-700" />
                <span>{syncError}</span>
              </span>
              <button
                type="button"
                disabled={isRefreshing}
                onClick={onRefresh}
                className="pressable shrink-0 rounded-full bg-white px-3 py-1 font-semibold text-amber-950 shadow-2xs ring-1 ring-amber-200/80 transition-colors hover:bg-amber-50 disabled:opacity-60"
              >
                重试
              </button>
            </div>
          </div>
        </CollapsePresence>
      </div>

      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={isInitialLoading && orders.length === 0 ? 'initial-loading' : filter}
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          transition={reduced ? { duration: 0.01 } : { duration: 0.16, ease: EXPO_OUT }}
        >
          {isInitialLoading && orders.length === 0 ? (
            <div className="space-y-3.5" aria-busy="true" aria-label="正在加载订单列表">
              {[1, 2, 3].map(n => (
                <div
                  key={n}
                  className="overflow-hidden rounded-[24px] border border-slate-900/[0.07] bg-white p-4 shadow-[0_6px_22px_-12px_rgba(15,23,42,0.08)]"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 space-y-2">
                      <div className="flex items-center gap-1.5">
                        <div className="skeleton-shimmer h-5 w-14 rounded-full" />
                        <div className="skeleton-shimmer h-5 w-16 rounded-full" />
                      </div>
                      <div className="skeleton-shimmer h-4 w-40 rounded-lg" />
                      <div className="skeleton-shimmer h-3 w-32 rounded-lg" />
                    </div>
                    <div className="skeleton-shimmer h-5 w-14 shrink-0 rounded-lg" />
                  </div>
                  <div className="mt-3.5 space-y-2 rounded-[18px] border border-orange-900/[0.04] bg-[#FAF7F2] px-3.5 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="skeleton-shimmer h-3.5 w-36 rounded-md" />
                      <div className="skeleton-shimmer h-3.5 w-12 rounded-md" />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="skeleton-shimmer h-3.5 w-28 rounded-md" />
                      <div className="skeleton-shimmer h-3.5 w-12 rounded-md" />
                    </div>
                  </div>
                  <div className="mt-3 flex gap-2.5">
                    <div className="skeleton-shimmer h-10 flex-1 rounded-2xl" />
                    <div className="skeleton-shimmer h-10 flex-1 rounded-2xl" />
                  </div>
                </div>
              ))}
            </div>
          ) : visibleOrders.length ? (
            <div className="space-y-3.5">
              {visibleOrders.map(order => (
                <OrderCard
                  key={order.id}
                  order={order}
                  busy={busyOrderId === order.id}
                  hasCartItems={hasCartItems}
                  meituanLoggedIn={meituanLoggedIn}
                  isSyncingMeituan={isSyncingMeituan}
                  canOpenInAppShop={Boolean(
                    onOpenShopById &&
                      order.restaurantId &&
                      availableShopIdSet?.has(order.restaurantId),
                  )}
                  action={onOrderAction}
                  onReorder={onReorder}
                  onSyncMeituan={onSyncMeituan}
                  onOpenRealMeituan={onOpenRealMeituan}
                  onOpenShopById={onOpenShopById}
                  onSaveReflection={onSaveReflection}
                />
              ))}
            </div>
          ) : filter !== 'all' && orders.length ? (
            <div className="rounded-[24px] border border-slate-900/[0.07] bg-white px-5 py-8 text-center shadow-[0_6px_22px_-12px_rgba(15,23,42,0.1)]">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70">
                {filter === 'meituan' ? (
                  <Store size={22} aria-hidden="true" />
                ) : (
                  <CheckCircle2 size={22} aria-hidden="true" />
                )}
              </div>
              <h3 className="mt-3 text-sm font-bold text-slate-900">
                {filter === 'active'
                  ? '当前没有进行中的订单'
                  : filter === 'completed'
                    ? '还没有已完成的订单'
                    : '当前没有匹配筛选的订单'}
              </h3>
              <p className="mt-1 text-xs text-slate-600">全部订单记录都保存在这里。</p>
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="btn-ink-warm pressable mt-3.5 inline-flex min-h-[40px] items-center rounded-full px-4.5 py-2 text-xs font-semibold transition-colors"
              >
                查看全部订单
              </button>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center rounded-[24px] border border-dashed border-orange-900/15 bg-[#FCFBF9] px-6 py-9 text-center">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-50 text-orange-700 shadow-2xs ring-1 ring-orange-200/70">
                <ReceiptText size={24} aria-hidden="true" />
              </div>
              <strong className="text-sm font-bold text-slate-900">还没有订单</strong>
              <span className="text-pretty mt-1 max-w-xs text-xs leading-relaxed text-slate-600">
                选好喜欢的餐品下单后，会在这里实时展示配送进度。
              </span>
              {onOpenMarketplace && (
                <TactileButton
                  type="button"
                  onClick={onOpenMarketplace}
                  className="btn-ink-warm mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-4.5 py-2 text-xs font-semibold transition-colors"
                >
                  <Store size={14} aria-hidden="true" />
                  <span>去逛附近美食</span>
                </TactileButton>
              )}
            </div>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

function OrderCard({
  order,
  busy,
  hasCartItems,
  meituanLoggedIn,
  isSyncingMeituan,
  canOpenInAppShop,
  action,
  onReorder,
  onSyncMeituan,
  onOpenRealMeituan,
  onOpenShopById,
  onSaveReflection,
}: {
  order: Order;
  busy: boolean;
  hasCartItems: boolean;
  meituanLoggedIn?: boolean;
  isSyncingMeituan?: boolean;
  canOpenInAppShop?: boolean;
  action: (id: string, action: 'pay' | 'cancel') => void;
  onReorder: (id: string) => Promise<void>;
  onSyncMeituan?: () => void;
  onOpenRealMeituan?: (target: MeituanOpenTarget) => Promise<void> | void;
  onOpenShopById?: (restaurantId: string) => void;
  onSaveReflection: (
    id: string,
    mood: MealMood,
    tags: TasteTag[],
    note: string,
  ) => Promise<void>;
}) {
  const [reflectionOpen, setReflectionOpen] = useState(false);
  const [cancelConfirming, setCancelConfirming] = useState(false);
  const [reorderConfirming, setReorderConfirming] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [openingReal, setOpeningReal] = useState(false);
  const [clock, setClock] = useState(() => Date.now());

  const realOrder = isRealSyncedOrder(order);
  const isSyncedSyntheticRestaurant = Boolean(order.restaurantId?.startsWith('mt_order_rest_'));
  const canInAppRevisit = Boolean(realOrder && canOpenInAppShop && onOpenShopById && order.restaurantId);
  const useExternalMeituanReorder = isSyncedSyntheticRestaurant || canInAppRevisit;
  const isTerminal = ['completed', 'cancelled'].includes(order.status);

  useEffect(() => {
    if (isTerminal || order.status === 'pending_payment') return;
    const timer = window.setInterval(() => setClock(Date.now()), 10000);
    return () => window.clearInterval(timer);
  }, [isTerminal, order.status]);

  useEffect(() => {
    if (order.status !== 'pending_payment' && order.status !== 'paid') {
      setCancelConfirming(false);
    }
  }, [order.status]);

  const handleOpenInMeituan = async () => {
    if (!onOpenRealMeituan || openingReal) return;
    setOpeningReal(true);
    try {
      await onOpenRealMeituan({
        orderId: order.id,
        url: order.fulfillment.trackingUrl || undefined,
      });
    } catch {
      // Toast already surfaced by parent openRealMeituan
    } finally {
      setOpeningReal(false);
    }
  };

  const deliveryStages = [
    { label: '下单', icon: ReceiptText },
    { label: '接单', icon: ChefHat },
    { label: '制作', icon: Flame },
    { label: '配送', icon: Bike },
    { label: '送达', icon: CheckCircle2 },
  ] as const;
  const stageIndexByStatus: Record<string, number> = {
    paid: 0,
    accepted: 1,
    preparing: 2,
    ready_for_pickup: 2,
    picked_up: 3,
    delivering: 3,
    completed: 4,
  };
  const progressIndex = stageIndexByStatus[order.status] ?? -1;
  const stageTrackScale =
    progressIndex <= 0 ? 0 : Math.min(1, progressIndex / (deliveryStages.length - 1));
  const latestEvent = order.events?.[order.events.length - 1];
  const statusMessage =
    latestEvent?.note ||
    (order.status === 'pending_payment'
      ? realOrder
        ? '请在美团完成支付，付完后点同步即可更新配送进度'
        : '完成支付后，商家才会开始备餐'
      : statusLabel[order.status]);

  const estimatedArrival = order.fulfillment.estimatedArrivalAt
    ? new Date(order.fulfillment.estimatedArrivalAt)
    : null;
  const remainingMinutes = estimatedArrival
    ? Math.max(0, Math.ceil((estimatedArrival.getTime() - clock) / 60000))
    : order.estimatedDeliveryTime;
  const arrivalTime =
    estimatedArrival && !Number.isNaN(estimatedArrival.getTime())
      ? estimatedArrival.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
      : null;
  const remainingLabel =
    order.status === 'pending_payment'
      ? realOrder
        ? '等待美团付款'
        : '等待操作'
      : order.fulfillment.delayStatus === 'delayed'
        ? '预计稍有延迟'
        : remainingMinutes <= 1
          ? '即将送达'
          : `约 ${remainingMinutes} 分钟`;

  const syncedAt = new Date(order.fulfillment.lastSyncedAt);
  const syncAgeSeconds = Number.isNaN(syncedAt.getTime())
    ? 0
    : Math.max(0, Math.floor((clock - syncedAt.getTime()) / 1000));
  const syncLabel =
    syncAgeSeconds < 20
      ? '刚刚同步'
      : syncAgeSeconds < 60
        ? `${syncAgeSeconds} 秒前同步`
        : syncAgeSeconds < 3600
          ? `${Math.floor(syncAgeSeconds / 60)} 分钟前同步`
          : `${syncedAt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 同步`;

  const clampedProgress = Math.min(100, Math.max(0, Math.round(order.fulfillment.progressPercent)));
  const progressScale = Math.min(1, Math.max(0.08, clampedProgress / 100));

  const canCancelDemoOrder =
    !realOrder && (order.status === 'pending_payment' || order.status === 'paid');
  const hasActions =
    order.status === 'pending_payment' ||
    (order.status === 'paid' && !realOrder) ||
    order.status === 'completed';

  const orderBoxFee = typeof order.boxFee === 'number' && order.boxFee > 0 ? order.boxFee : 0;
  const orderPromoDiscount =
    typeof order.promoDiscount === 'number' && order.promoDiscount > 0 ? order.promoDiscount : 0;
  const orderCouponDiscount =
    typeof order.couponDiscount === 'number' && order.couponDiscount > 0 ? order.couponDiscount : 0;

  return (
    <article className="overflow-hidden rounded-[24px] border border-slate-900/[0.07] bg-white shadow-[0_6px_22px_-12px_rgba(15,23,42,0.1)]">
      <div>
        {/* Header + Active Progress */}
        <div className="space-y-3 px-4 pt-4 pb-3">
          <header className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    order.status === 'pending_payment'
                      ? 'bg-orange-50 text-orange-700 ring-1 ring-orange-200/70'
                      : order.status === 'completed'
                        ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70'
                        : order.status === 'cancelled'
                          ? 'bg-[#F4EFE8] text-slate-600 ring-1 ring-slate-900/[0.06]'
                          : 'bg-gradient-to-r from-[#C2410C] to-[#EA580C] text-white'
                  }`}
                >
                  {statusLabel[order.status]}
                </span>
                <span
                  className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    realOrder
                      ? 'badge-meituan-soft'
                      : 'bg-[#F4EFE8] text-slate-700 ring-1 ring-slate-900/[0.06]'
                  }`}
                >
                  {realOrder ? '美团真单' : '演示订单'}
                </span>
              </div>
              <h3 className="mt-1.5 truncate text-sm font-bold text-slate-900">
                {order.restaurantName}
              </h3>
              <small className="block text-xs text-slate-600 tabular-nums">
                {order.fulfillment.externalOrderId
                  ? `订单号 ${order.fulfillment.externalOrderId}`
                  : `订单号 #${order.id.slice(0, 8)}`}{' '}
                ·{' '}
                {new Date(order.createdAt).toLocaleString('zh-CN', {
                  month: 'numeric',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </small>
            </div>
            <b className="shrink-0 text-base font-extrabold text-slate-900 tabular-nums">
              ¥{formatMoney(order.total)}
            </b>
          </header>

          {!isTerminal && (
            <div className="space-y-3 rounded-[20px] border border-orange-200/55 bg-gradient-to-br from-[#FFF9F2] via-orange-50/70 to-amber-50/45 p-3.5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white text-orange-700 shadow-2xs">
                    <Clock3 size={16} aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <small className="block text-slate-600 tabular-nums">
                      {order.status === 'pending_payment'
                        ? '等待支付'
                        : arrivalTime
                          ? `预计 ${arrivalTime} 送达`
                          : '预计送达'}
                    </small>
                    <strong className="block text-sm font-bold text-slate-900 tabular-nums">
                      {remainingLabel}
                    </strong>
                    <p className="text-pretty mt-0.5 text-slate-700">
                      {order.fulfillment.currentAction || statusMessage}
                    </p>
                  </div>
                </div>
                {order.status !== 'pending_payment' && (
                  <b className="shrink-0 rounded-xl bg-white px-2.5 py-1 font-extrabold text-orange-700 shadow-2xs tabular-nums">
                    {clampedProgress}%
                  </b>
                )}
              </div>

              {/* GPU-only animated rider route track */}
              <div className="px-0.5 pt-1">
                <div
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={clampedProgress}
                  aria-label="订单配送进度"
                  className="relative h-2 w-full rounded-full bg-orange-200/70"
                >
                  <div className="h-full w-full overflow-hidden rounded-full">
                    <motion.div
                      initial={false}
                      animate={{ scaleX: progressScale }}
                      transition={SPRING_SMOOTH}
                      className="h-full w-full origin-left rounded-full bg-gradient-to-r from-orange-600 to-amber-500"
                    />
                  </div>
                  <div className="pointer-events-none absolute inset-y-0 left-3 right-3">
                    <motion.div
                      initial={false}
                      animate={{ x: `${clampedProgress}%` }}
                      transition={SPRING_SMOOTH}
                      className="relative h-full w-full"
                    >
                      <span className="absolute left-0 top-1/2 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-orange-700 text-white shadow-sm">
                        <Bike size={12} aria-hidden="true" />
                      </span>
                    </motion.div>
                  </div>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1 text-xs text-slate-600 tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <Store size={12} aria-hidden="true" className="text-slate-600" />
                    {syncLabel}
                  </span>
                  {order.fulfillment.nextMilestone && (
                    <span className="inline-flex items-center gap-1 font-medium text-orange-700">
                      <MapPin size={12} aria-hidden="true" />
                      下一步：{order.fulfillment.nextMilestone}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Items + 5-Stage Progress */}
        <div className="space-y-3.5 px-4 pb-3.5">
          <div className="space-y-2.5 rounded-[18px] border border-orange-900/[0.04] bg-[#FAF7F2] px-3.5 py-3 text-xs">
            <div className="space-y-2">
              {order.items.map(item => {
                const itemBoxFee =
                  typeof item.boxFee === 'number' && item.boxFee > 0
                    ? item.boxFee * item.quantity
                    : 0;
                return (
                  <div key={item.id} className="flex items-start justify-between gap-2.5">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      {item.imageUrl && (
                        <img
                          src={item.imageUrl}
                          alt={item.name}
                          loading="lazy"
                          className="h-8 w-8 shrink-0 rounded-lg border border-orange-900/[0.06] bg-white object-cover"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <span className="inline-flex max-w-full items-center gap-1.5 text-slate-800">
                          <span className="truncate font-medium">{item.name}</span>
                          <small className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-white/85 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-orange-900/[0.06] tabular-nums">
                            <X size={9} aria-hidden="true" />
                            {item.quantity}
                          </small>
                        </span>
                        {(item.selectedSpec || itemBoxFee > 0) && (
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            {item.selectedSpec && (
                              <span className="inline-flex max-w-full items-center truncate rounded-full bg-white/95 px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-orange-900/[0.07]">
                                {item.selectedSpec}
                              </span>
                            )}
                            {itemBoxFee > 0 && (
                              <span className="inline-flex items-center gap-0.5 text-[11px] text-slate-500 tabular-nums">
                                <Package size={10} aria-hidden="true" />
                                餐盒 ¥{formatMoney(itemBoxFee)}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                    <b className="shrink-0 font-semibold text-slate-900 tabular-nums">
                      ¥{formatMoney(item.price * item.quantity)}
                    </b>
                  </div>
                );
              })}
            </div>

            <div className="space-y-1 border-t border-orange-900/[0.06] pt-2.5 text-slate-600 tabular-nums">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
                <span>商品小计</span>
                <span className="font-medium text-slate-800">¥{formatMoney(order.subtotal)}</span>
              </div>
              {orderBoxFee > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1">
                    <Package size={12} aria-hidden="true" className="text-slate-500" />
                    <span>餐盒费</span>
                  </span>
                  <span className="font-medium text-slate-800">¥{formatMoney(orderBoxFee)}</span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span>配送费</span>
                {order.deliveryFee === 0 ? (
                  <span className="font-semibold text-emerald-700">免配送费</span>
                ) : (
                  <span className="font-medium text-slate-800">
                    ¥{formatMoney(order.deliveryFee)}
                  </span>
                )}
              </div>
              {orderPromoDiscount > 0 && (
                <div className="flex items-center justify-between gap-2 text-rose-700">
                  <span className="inline-flex items-center gap-1 font-semibold">
                    <TicketPercent size={12} aria-hidden="true" />
                    <span>门店满减</span>
                  </span>
                  <span className="font-bold">-¥{formatMoney(orderPromoDiscount)}</span>
                </div>
              )}
              {orderCouponDiscount > 0 && (
                <div className="flex items-center justify-between gap-2 text-rose-700">
                  <span className="inline-flex min-w-0 items-center gap-1 font-semibold">
                    <TicketPercent size={12} aria-hidden="true" className="shrink-0" />
                    <span className="truncate">
                      美团神券抵扣
                      {order.appliedCoupon?.title ? `（${order.appliedCoupon.title}）` : ''}
                    </span>
                  </span>
                  <span className="shrink-0 font-bold">-¥{formatMoney(orderCouponDiscount)}</span>
                </div>
              )}
              <div className="flex items-baseline justify-between gap-2 border-t border-orange-900/[0.06] pt-2 text-slate-900">
                <span className="font-semibold">实付金额</span>
                <b className="text-sm font-extrabold">¥{formatMoney(order.total)}</b>
              </div>
            </div>
          </div>

          {progressIndex >= 0 && (
            <ol
              aria-label="配送阶段"
              className="relative grid grid-cols-5 gap-1 pt-0.5 text-center"
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-[10%] right-[10%] top-[13px] h-0.5 rounded-full bg-[#EAE3D8]"
              />
              {stageTrackScale > 0 && (
                <span
                  aria-hidden="true"
                  style={{ transform: `scaleX(${stageTrackScale})` }}
                  className="pointer-events-none absolute left-[10%] right-[10%] top-[13px] h-0.5 origin-left rounded-full bg-emerald-600/80 transition-transform duration-300"
                />
              )}
              {deliveryStages.map((stage, index) => {
                const StageIcon = stage.icon;
                const done = index < progressIndex;
                const current = index === progressIndex;
                return (
                  <li
                    key={stage.label}
                    aria-current={current ? 'step' : undefined}
                    className="relative z-10 flex flex-col items-center gap-1.5"
                  >
                    <span
                      className={`flex h-6 w-6 items-center justify-center rounded-full transition-colors ${
                        current
                          ? 'bg-orange-700 text-white shadow-2xs ring-4 ring-orange-100'
                          : done
                            ? 'bg-emerald-700 text-white'
                            : 'bg-[#F4EFE8] text-slate-500 ring-1 ring-orange-900/[0.08]'
                      }`}
                    >
                      <StageIcon size={11} aria-hidden="true" />
                    </span>
                    <span
                      className={`whitespace-nowrap text-[11px] leading-tight ${
                        current
                          ? 'font-bold text-orange-700'
                          : done
                            ? 'font-semibold text-emerald-700'
                            : 'font-medium text-slate-600'
                      }`}
                    >
                      {stage.label}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        {/* Flattened Fulfillment Meta (Rider + Provider + Address/Note) */}
        <div className="space-y-2 border-t border-slate-900/[0.05] px-4 py-3 text-xs text-slate-600">
          {order.fulfillment.rider && (
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 font-semibold text-slate-800">
                <Bike size={14} aria-hidden="true" className="shrink-0 text-orange-700" />
                <span>{order.fulfillment.rider.displayName}</span>
                <small className="font-normal text-slate-600">
                  {order.fulfillment.rider.status}
                </small>
              </span>
              <em className="shrink-0 not-italic text-slate-600">
                {order.fulfillment.rider.vehicle}
              </em>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-slate-600">
              {realOrder ? (
                <Store size={14} aria-hidden="true" className="shrink-0 text-amber-700" />
              ) : (
                <ReceiptText size={14} aria-hidden="true" className="shrink-0 text-slate-600" />
              )}
              <span>
                {realOrder
                  ? `${order.fulfillment.providerName || '美团外卖'} · 美团同步真单`
                  : '林小呆体验 · 演示订单'}
              </span>
            </span>
            {realOrder &&
              (meituanLoggedIn && onOpenRealMeituan ? (
                <button
                  type="button"
                  disabled={openingReal}
                  onClick={handleOpenInMeituan}
                  className="pressable inline-flex items-center gap-1 font-semibold text-orange-700 hover:underline disabled:opacity-60"
                >
                  {openingReal && (
                    <Loader2 size={12} aria-hidden="true" className="motion-safe:animate-spin" />
                  )}
                  <span>{openingReal ? '打开中…' : '在美团查看'}</span>
                  {!openingReal && <ExternalLink size={12} aria-hidden="true" />}
                </button>
              ) : order.fulfillment.trackingUrl ? (
                <a
                  href={order.fulfillment.trackingUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-orange-700 hover:underline"
                >
                  <span>在美团查看</span>
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
              ) : null)}
          </div>

          {(order.address || order.note) && (
            <div className="space-y-1 pt-0.5 text-slate-600">
              {order.address && (
                <div className="flex items-start gap-1.5">
                  <MapPin size={13} aria-hidden="true" className="mt-0.5 shrink-0 text-orange-700" />
                  <span>
                    <b className="mr-1.5 font-semibold text-slate-800">送达地址</b>
                    {order.address}
                  </span>
                </div>
              )}
              {order.note && (
                <div className="pl-5 text-slate-600">
                  <b className="mr-1.5 font-semibold text-slate-800">订单备注</b>
                  {order.note}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Flattened Events Accordion */}
        {order.events?.length ? (
          <div
            className={`border-t border-slate-900/[0.05] bg-[#FAF7F2]/80 text-xs ${
              hasActions ? '' : 'rounded-b-[24px]'
            }`}
          >
            <button
              type="button"
              aria-expanded={timelineOpen}
              onClick={() => setTimelineOpen(v => !v)}
              className="pressable flex min-h-[40px] w-full items-center justify-between px-4 py-2.5 font-semibold text-slate-700 transition-colors hover:bg-[#F3ECE2]/75"
            >
              <span className="tabular-nums">完整配送轨迹（{order.events.length} 条）</span>
              <ChevronDown
                size={14}
                aria-hidden="true"
                className={`text-slate-600 transition-transform ${timelineOpen ? 'rotate-180' : ''}`}
              />
            </button>
            <CollapsePresence show={timelineOpen}>
              <div className="space-y-2.5 border-t border-orange-900/[0.06] px-4 py-3">
                {order.events
                  .slice()
                  .reverse()
                  .map((event, index) => (
                    <div key={`${event.createdAt}-${index}`} className="flex items-start gap-2.5">
                      <span
                        aria-hidden="true"
                        className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                          index === 0 ? 'bg-orange-700 ring-4 ring-orange-100' : 'bg-stone-300'
                        }`}
                      />
                      <div className="min-w-0 flex-1">
                        <p
                          className={
                            index === 0 ? 'font-semibold text-slate-900' : 'text-slate-700'
                          }
                        >
                          {event.note || statusLabel[event.status]}
                        </p>
                        <span className="text-xs text-slate-600 tabular-nums">
                          {new Date(event.createdAt).toLocaleTimeString('zh-CN', {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </span>
                      </div>
                    </div>
                  ))}
              </div>
            </CollapsePresence>
          </div>
        ) : null}

        {/* Actions */}
        {hasActions && (
          <div className="border-t border-slate-900/[0.05] px-4 py-3.5">
            {/* Pending Payment Actions: Real Meituan Order vs Simulated Demo Order */}
            {order.status === 'pending_payment' && realOrder && (
              <div className="flex flex-wrap items-center gap-2">
                {onOpenRealMeituan ? (
                  <TactileButton
                    type="button"
                    disabled={openingReal}
                    onClick={handleOpenInMeituan}
                    className="btn-meituan-soft flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-2xl px-3.5 py-2 text-xs font-extrabold transition-colors disabled:opacity-60"
                  >
                    {openingReal ? (
                      <Loader2 size={14} aria-hidden="true" className="motion-safe:animate-spin" />
                    ) : (
                      <ExternalLink size={14} aria-hidden="true" />
                    )}
                    <span>{openingReal ? '打开美团中…' : '去美团完成支付'}</span>
                  </TactileButton>
                ) : order.fulfillment.trackingUrl ? (
                  <a
                    href={order.fulfillment.trackingUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-meituan-soft pressable flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-2xl px-3.5 py-2 text-xs font-extrabold transition-colors"
                  >
                    <ExternalLink size={14} aria-hidden="true" />
                    <span>去美团完成支付</span>
                  </a>
                ) : null}
                {onSyncMeituan && (
                  <TactileButton
                    type="button"
                    disabled={isSyncingMeituan}
                    onClick={onSyncMeituan}
                    className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-2xl border border-slate-900/10 bg-[#FAF7F2] px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-orange-50/70 disabled:opacity-60"
                  >
                    <RefreshCw
                      size={13}
                      aria-hidden="true"
                      className={isSyncingMeituan ? 'motion-safe:animate-spin' : ''}
                    />
                    <span>已付款？同步状态</span>
                  </TactileButton>
                )}
              </div>
            )}

            {canCancelDemoOrder && (
              <div>
                <CollapsePresence show={!cancelConfirming}>
                  <div className="flex flex-wrap items-center gap-2">
                    {order.status === 'pending_payment' && (
                      <TactileButton
                        type="button"
                        disabled={busy}
                        onClick={() => action(order.id, 'pay')}
                        className="btn-ink-warm flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-2xl px-3.5 py-2 text-xs font-semibold transition-colors disabled:opacity-60"
                      >
                        <CreditCard size={14} aria-hidden="true" />
                        <span className="tabular-nums">
                          {busy ? '处理中…' : `演示支付 ¥${formatMoney(order.total)}`}
                        </span>
                      </TactileButton>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setCancelConfirming(true)}
                      className={`pressable min-h-[42px] rounded-2xl border border-slate-900/10 bg-[#FAF7F2] px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-orange-50/70 disabled:opacity-60 ${
                        order.status === 'paid' ? 'w-full' : ''
                      }`}
                    >
                      {order.status === 'paid' ? '取消订单' : '取消'}
                    </button>
                  </div>
                </CollapsePresence>

                <CollapsePresence show={cancelConfirming}>
                  <div
                    className="space-y-2.5 rounded-[18px] bg-rose-50/90 p-3.5 text-xs ring-1 ring-rose-200/60"
                    role="alert"
                  >
                    <strong className="block font-bold text-rose-900">
                      {order.status === 'paid'
                        ? '商家尚未接单，确定取消这笔订单吗？'
                        : '确定取消这笔订单吗？'}
                    </strong>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setCancelConfirming(false)}
                        className="pressable min-h-[40px] flex-1 rounded-2xl border border-slate-900/10 bg-white py-2 font-semibold text-slate-700 shadow-2xs transition-colors hover:bg-[#FAF7F2]"
                      >
                        保留订单
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => action(order.id, 'cancel')}
                        className="pressable min-h-[40px] flex-1 rounded-2xl bg-rose-700 py-2 font-semibold text-white transition-colors hover:bg-rose-800 disabled:opacity-60"
                      >
                        {busy ? '取消中…' : '确定取消'}
                      </button>
                    </div>
                  </div>
                </CollapsePresence>
              </div>
            )}

            {order.status === 'completed' && (
              <div>
                <CollapsePresence show={!reorderConfirming}>
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-2.5">
                      {useExternalMeituanReorder ? (
                        onOpenRealMeituan && meituanLoggedIn ? (
                          <TactileButton
                            type="button"
                            disabled={openingReal}
                            onClick={handleOpenInMeituan}
                            className="btn-meituan-soft flex min-h-[42px] items-center justify-center gap-1.5 rounded-2xl px-3.5 py-2 text-xs font-bold transition-colors disabled:opacity-60"
                          >
                            {openingReal ? (
                              <Loader2
                                size={14}
                                aria-hidden="true"
                                className="motion-safe:animate-spin"
                              />
                            ) : (
                              <ExternalLink size={14} aria-hidden="true" />
                            )}
                            <span>去美团查看/再买</span>
                          </TactileButton>
                        ) : order.fulfillment.trackingUrl ? (
                          <a
                            href={order.fulfillment.trackingUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="btn-meituan-soft pressable flex min-h-[42px] items-center justify-center gap-1.5 rounded-2xl px-3.5 py-2 text-xs font-bold transition-colors"
                          >
                            <ExternalLink size={14} aria-hidden="true" />
                            <span>去美团查看/再买</span>
                          </a>
                        ) : (
                          <TactileButton
                            type="button"
                            disabled={!onOpenRealMeituan}
                            onClick={handleOpenInMeituan}
                            className="btn-meituan-soft flex min-h-[42px] items-center justify-center gap-1.5 rounded-2xl px-3.5 py-2 text-xs font-bold transition-colors disabled:opacity-50"
                          >
                            <ExternalLink size={14} aria-hidden="true" />
                            <span>去美团查看/再买</span>
                          </TactileButton>
                        )
                      ) : (
                        <TactileButton
                          type="button"
                          disabled={busy}
                          onClick={() => (hasCartItems ? setReorderConfirming(true) : onReorder(order.id))}
                          className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-2xl border border-slate-900/10 bg-[#FAF7F2] px-3.5 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-orange-50/70 disabled:opacity-60"
                        >
                          <RotateCcw size={14} aria-hidden="true" />
                          <span>{busy ? '核对中…' : '再来一单'}</span>
                        </TactileButton>
                      )}

                      <TactileButton
                        type="button"
                        onClick={() => setReflectionOpen(true)}
                        className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-2xl px-3.5 py-2 text-xs font-semibold transition-colors ${
                          order.reflection
                            ? 'bg-orange-50 text-orange-700 ring-1 ring-orange-200/70 hover:bg-orange-100/80'
                            : 'btn-ink-warm'
                        }`}
                      >
                        {order.reflection ? (
                          <>
                            <Heart size={14} aria-hidden="true" fill="currentColor" />
                            <span>已留回味</span>
                          </>
                        ) : (
                          <>
                            <UtensilsCrossed size={14} aria-hidden="true" />
                            <span>写餐后回味</span>
                            <ArrowRight size={13} aria-hidden="true" />
                          </>
                        )}
                      </TactileButton>
                    </div>

                    {(() => {
                      const revisitShopId = canInAppRevisit ? order.restaurantId : undefined;
                      if (!revisitShopId || !onOpenShopById) return null;
                      return (
                        <TactileButton
                          type="button"
                          onClick={() => onOpenShopById(revisitShopId)}
                          className="flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-2xl border border-orange-200/80 bg-orange-50/75 px-3.5 py-2 text-xs font-bold text-orange-800 transition-colors hover:bg-orange-100/80"
                        >
                          <Store size={13} aria-hidden="true" />
                          <span>站内进店复购（选菜凑券）</span>
                          <ArrowRight size={12} aria-hidden="true" />
                        </TactileButton>
                      );
                    })()}
                  </div>
                </CollapsePresence>

                <CollapsePresence show={!useExternalMeituanReorder && reorderConfirming}>
                  <div
                    className="space-y-2.5 rounded-[18px] bg-[#FFFBF2] p-3.5 text-xs ring-1 ring-amber-200/70"
                    role="alert"
                  >
                    <div className="flex items-center gap-2 font-bold text-amber-950">
                      <ShoppingBag size={15} aria-hidden="true" />
                      <span>替换当前购物袋？</span>
                    </div>
                    <p className="text-amber-900">复购会先核对价格和库存，再替换当前购物袋商品。</p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setReorderConfirming(false)}
                        className="pressable min-h-[40px] flex-1 rounded-2xl border border-slate-900/10 bg-white py-2 font-semibold text-slate-700 shadow-2xs transition-colors hover:bg-[#FAF7F2]"
                      >
                        保留购物袋
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          await onReorder(order.id);
                          setReorderConfirming(false);
                        }}
                        className="btn-ink-warm pressable min-h-[40px] flex-1 rounded-2xl py-2 font-semibold transition-colors disabled:opacity-60"
                      >
                        {busy ? '核对中…' : '替换并复购'}
                      </button>
                    </div>
                  </div>
                </CollapsePresence>
              </div>
            )}
          </div>
        )}
      </div>

      <MealReflectionModal
        open={reflectionOpen}
        order={order}
        onClose={() => setReflectionOpen(false)}
        onSave={async (mood, tags, note) => {
          await onSaveReflection(order.id, mood, tags, note);
          setReflectionOpen(false);
        }}
      />
    </article>
  );
}
