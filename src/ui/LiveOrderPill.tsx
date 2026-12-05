import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowRight,
  Bike,
  CreditCard,
  ExternalLink,
  Loader2,
  MapPin,
  PackageCheck,
  RefreshCw,
  Store,
  WifiOff,
  X,
} from 'lucide-react';
import type { MeituanOpenTarget, Order } from '../types';
import { formatMoney, statusLabel } from './constants';
import { SPRING_DELIGHT, SPRING_SMOOTH, SPRING_SNAPPY } from './motion';
import { TactileButton, useEscapeStack, useFocusTrap, useHasHover } from './primitives';

/**
 * 校验外部追踪/支付链接是否使用安全的 http(s) 协议，杜绝 javascript: 等协议注入。
 */
export function isSafeHttpUrl(url?: string | null): url is string {
  if (typeof url !== 'string') return false;
  return /^https?:\/\//i.test(url.trim());
}

export function LiveOrderPill({
  orders,
  connectionState,
  meituanLoggedIn,
  busyOrderId,
  onRetryConnection,
  onOpenOrders,
  onPayOrder,
  onOpenRealMeituan,
}: {
  orders: Order[];
  connectionState: 'online' | 'offline' | 'degraded' | 'checking';
  meituanLoggedIn?: boolean;
  busyOrderId?: string | null;
  onRetryConnection: () => void;
  onOpenOrders: () => void;
  onPayOrder?: (id: string) => void;
  onOpenRealMeituan?: (target: MeituanOpenTarget) => Promise<void> | void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [openingReal, setOpeningReal] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const hasHover = useHasHover();
  const reduced = useReducedMotion();
  const closeExpanded = useCallback(() => setExpanded(false), []);

  useFocusTrap(panelRef, expanded);
  useEscapeStack(expanded, closeExpanded);

  const sortedOrders = useMemo(
    () =>
      [...orders].sort((left, right) => {
        const leftNeeds = left.status === 'pending_payment' ? 1 : 0;
        const rightNeeds = right.status === 'pending_payment' ? 1 : 0;
        return (
          rightNeeds - leftNeeds ||
          new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()
        );
      }),
    [orders],
  );

  useEffect(() => {
    if (selectedIndex >= sortedOrders.length) setSelectedIndex(0);
  }, [sortedOrders.length, selectedIndex]);

  useEffect(() => {
    if (!expanded) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) {
        setExpanded(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [expanded]);

  if (connectionState !== 'online') {
    const checking = connectionState === 'checking';
    const offline = connectionState === 'offline';
    return (
      <div
        role={offline ? 'alert' : 'status'}
        className="flex items-center gap-2 rounded-full border border-amber-300/80 bg-amber-50/95 px-3 py-1.5 text-xs font-medium text-amber-950 shadow-xs backdrop-blur-xl"
      >
        {checking ? (
          <RefreshCw size={13} aria-hidden="true" className="motion-safe:animate-spin text-amber-700" />
        ) : (
          <WifiOff size={13} aria-hidden="true" className="text-amber-700" />
        )}
        <span className="max-w-[160px] truncate sm:max-w-none">
          {checking ? '重连中…' : offline ? '已离线' : '同步波动'}
        </span>
        <button
          type="button"
          disabled={checking}
          onClick={onRetryConnection}
          className="pressable rounded-full bg-amber-700 px-2.5 py-0.5 text-xs font-semibold text-white transition-colors hover:bg-amber-800 disabled:opacity-50"
        >
          {checking ? '…' : '重连'}
        </button>
      </div>
    );
  }

  const primaryOrder = sortedOrders[selectedIndex] || sortedOrders[0];
  if (!primaryOrder) return null;

  const primaryExt = primaryOrder as Order & {
    isRealMeituan?: boolean;
    isDemoOrder?: boolean;
    fulfillment: Order['fulfillment'] & { isRealMeituan?: boolean };
  };
  const isRealOrder =
    typeof primaryExt.isRealMeituan === 'boolean'
      ? primaryExt.isRealMeituan
      : typeof primaryExt.fulfillment?.isRealMeituan === 'boolean'
        ? primaryExt.fulfillment.isRealMeituan
        : primaryExt.isDemoOrder === true
          ? false
          : Boolean(
              primaryOrder.fulfillment.isRealOrder ||
                primaryOrder.fulfillment.fulfillmentOrigin === 'synced_meituan',
            );
  const needsPayment = primaryOrder.status === 'pending_payment';
  const isPaying = busyOrderId === primaryOrder.id;
  const arrival = primaryOrder.fulfillment.estimatedArrivalAt
    ? new Date(primaryOrder.fulfillment.estimatedArrivalAt)
    : null;
  const hasValidArrival = arrival && !Number.isNaN(arrival.getTime());
  const progress = needsPayment ? 10 : Math.max(12, primaryOrder.fulfillment.progressPercent);
  const timingLabel = needsPayment
    ? `待支付 ¥${formatMoney(primaryOrder.total)}`
    : hasValidArrival
      ? `${arrival.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 达`
      : `约 ${primaryOrder.estimatedDeliveryTime}分`;

  const stageLabels = ['已支付', '已接单', '制作中', '配送中', '已送达'];
  const stageIndexByStatus: Record<string, number> = {
    paid: 0,
    accepted: 1,
    preparing: 2,
    ready_for_pickup: 2,
    picked_up: 3,
    delivering: 3,
    completed: 4,
  };
  const currentStage = stageIndexByStatus[primaryOrder.status] ?? -1;

  const safeTrackingUrl = isSafeHttpUrl(primaryOrder.fulfillment.trackingUrl)
    ? primaryOrder.fulfillment.trackingUrl.trim()
    : null;

  const handleOpenMeituanOrder = async () => {
    if (!onOpenRealMeituan || openingReal) return;
    setOpeningReal(true);
    try {
      await onOpenRealMeituan({
        orderId: primaryOrder.id,
        url: safeTrackingUrl || undefined,
      });
    } catch {
      // Toast already surfaced by parent openRealMeituan
    } finally {
      setOpeningReal(false);
    }
  };

  const expandedIsland = (
    <AnimatePresence>
      {expanded && (
        <div
          style={{ top: 'calc(0.625rem + env(safe-area-inset-top, 0px))' }}
          className="pointer-events-none fixed inset-x-0 z-[55] flex justify-center px-3"
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-label="进行中订单状态"
            tabIndex={-1}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.92 }}
            animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.94 }}
            transition={reduced ? { duration: 0.01 } : SPRING_DELIGHT}
            style={{ transformOrigin: 'top center' }}
            className="pointer-events-auto w-full max-w-[410px] overflow-hidden rounded-[28px] border border-orange-200/90 bg-white/97 shadow-[0_20px_54px_-12px_rgba(15,23,42,0.22),0_4px_16px_-4px_rgba(234,88,12,0.14)] backdrop-blur-2xl outline-none"
          >
            {/* Warm sunlit top route stage */}
            <div className="bg-gradient-to-br from-orange-50/95 via-amber-50/45 to-white px-4 pt-3.5 pb-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-bold ${
                        isRealOrder
                          ? 'badge-meituan-soft'
                          : 'bg-[#F4EFE8] text-slate-700 ring-1 ring-slate-900/[0.06]'
                      }`}
                    >
                      {isRealOrder ? '美团真单' : '演示订单'}
                    </span>
                    {primaryOrder.fulfillment.externalOrderId && (
                      <span className="text-xs font-medium text-slate-600 tabular-nums">
                        {primaryOrder.fulfillment.externalOrderId}
                      </span>
                    )}
                  </div>
                  <h3 className="mt-1.5 truncate text-sm font-extrabold text-slate-900">
                    {primaryOrder.restaurantName}
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {primaryOrder.fulfillment.currentAction || statusLabel[primaryOrder.status]}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="rounded-xl bg-white px-2.5 py-1 text-xs font-extrabold text-orange-700 shadow-2xs ring-1 ring-orange-200/80 tabular-nums">
                    {timingLabel}
                  </span>
                  <button
                    type="button"
                    aria-label="收起灵动岛"
                    onClick={() => setExpanded(false)}
                    className="hit-expand pressable flex h-8 w-8 items-center justify-center rounded-full bg-white/90 text-slate-600 ring-1 ring-slate-900/10 transition-colors hover:bg-slate-100 hover:text-slate-900"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Signature Dynamic Island Gliding Rider Route (GPU-only transform) */}
              <div className="mt-5 px-1">
                <div
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(progress)}
                  aria-label="订单配送进度"
                  className="relative h-2.5 w-full rounded-full bg-orange-100/90"
                >
                  <div className="h-full w-full overflow-hidden rounded-full">
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 right-2 left-2 my-auto h-0 border-t border-dashed border-orange-300/70"
                    />
                    <motion.div
                      initial={reduced ? false : { scaleX: 0 }}
                      animate={{ scaleX: progress / 100 }}
                      transition={reduced ? { duration: 0.01 } : SPRING_SMOOTH}
                      className="h-full w-full origin-left rounded-full bg-gradient-to-r from-orange-700 via-orange-600 to-amber-500"
                    />
                  </div>
                  <motion.div
                    initial={reduced ? false : { x: '8%' }}
                    animate={{ x: `${Math.min(93, Math.max(7, progress))}%` }}
                    transition={reduced ? { duration: 0.01 } : SPRING_DELIGHT}
                    className="pointer-events-none absolute inset-y-0 left-0 w-full"
                  >
                    <span className="absolute top-1/2 left-0 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-orange-700 text-white shadow-md">
                      {!reduced && (
                        <span
                          aria-hidden="true"
                          className="absolute inset-0 motion-safe:animate-ping rounded-full bg-orange-500 opacity-30"
                        />
                      )}
                      <Bike size={15} className="relative z-10" aria-hidden="true" />
                    </span>
                  </motion.div>
                </div>

                <div className="mt-3 flex items-center justify-between text-xs font-semibold">
                  <span className="inline-flex items-center gap-1 text-slate-600">
                    <Store size={12} className="text-slate-500" aria-hidden="true" />
                    商家出餐
                  </span>
                  <span className="text-orange-700 tabular-nums">{progress}%</span>
                  <span className="inline-flex items-center gap-1 text-slate-700">
                    <MapPin size={12} className="text-orange-700" aria-hidden="true" />
                    送达手中
                  </span>
                </div>

                {currentStage >= 0 && (
                  <div className="mt-3 grid grid-cols-5 gap-1 text-center text-xs">
                    {stageLabels.map((label, idx) => (
                      <span
                        key={label}
                        className={`rounded-lg py-1 font-semibold ${
                          idx === currentStage
                            ? 'bg-orange-700 text-white shadow-2xs'
                            : idx < currentStage
                              ? 'bg-emerald-50 text-emerald-800'
                              : 'bg-white/80 text-slate-600'
                        }`}
                      >
                        {label}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Details & Instant Actions */}
            <div className="space-y-3 border-t border-slate-900/[0.06] bg-white px-4 py-3.5">
              {primaryOrder.fulfillment.rider && (
                <div className="flex items-center justify-between rounded-xl border border-slate-900/[0.06] bg-slate-50/80 px-3 py-2 text-xs">
                  <span className="flex items-center gap-2 font-semibold text-slate-800">
                    <Bike size={14} className="text-orange-700" aria-hidden="true" />
                    {primaryOrder.fulfillment.rider.displayName}
                  </span>
                  <span className="text-slate-600">{primaryOrder.fulfillment.rider.vehicle}</span>
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                {sortedOrders.length > 1 ? (
                  <div className="flex items-center gap-1.5">
                    {sortedOrders.map((ord, idx) => (
                      <button
                        key={ord.id}
                        type="button"
                        onClick={() => setSelectedIndex(idx)}
                        aria-label={`切换到第 ${idx + 1} 笔订单`}
                        aria-pressed={idx === selectedIndex}
                        className={`hit-expand h-2 rounded-full transition-[width,background-color] duration-200 ease-[var(--ease-out-expo)] ${
                          idx === selectedIndex
                            ? 'w-5 bg-orange-700'
                            : 'w-2 bg-slate-300 hover:bg-slate-400'
                        }`}
                      />
                    ))}
                    <span className="ml-0.5 text-xs text-slate-600 tabular-nums">
                      {selectedIndex + 1}/{sortedOrders.length}
                    </span>
                  </div>
                ) : (
                  <span className="inline-flex min-w-0 items-center gap-1 truncate text-xs text-slate-600">
                    <PackageCheck size={13} className="shrink-0 text-slate-500" aria-hidden="true" />
                    <span className="truncate">
                      {primaryOrder.fulfillment.nextMilestone
                        ? `下一步：${primaryOrder.fulfillment.nextMilestone}`
                        : '点击查看完整明细'}
                    </span>
                  </span>
                )}

                <div className="flex shrink-0 items-center gap-1.5">
                  {(safeTrackingUrl || isRealOrder) && !needsPayment && (
                    meituanLoggedIn && onOpenRealMeituan ? (
                      <button
                        type="button"
                        disabled={openingReal}
                        onClick={handleOpenMeituanOrder}
                        className="pressable inline-flex min-h-[36px] items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-60"
                      >
                        {openingReal ? <Loader2 size={12} aria-hidden="true" className="motion-safe:animate-spin" /> : null}
                        <span>美团</span>
                        {!openingReal && <ExternalLink size={12} aria-hidden="true" />}
                      </button>
                    ) : safeTrackingUrl ? (
                      <a
                        href={safeTrackingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="pressable inline-flex min-h-[36px] items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100"
                      >
                        <span>美团</span>
                        <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    ) : null
                  )}
                  {needsPayment && isRealOrder ? (
                    onOpenRealMeituan ? (
                      <TactileButton
                        type="button"
                        disabled={openingReal}
                        onClick={handleOpenMeituanOrder}
                        className="btn-meituan-soft inline-flex min-h-[36px] items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold disabled:opacity-60"
                      >
                        {openingReal ? (
                          <Loader2 size={13} aria-hidden="true" className="motion-safe:animate-spin" />
                        ) : (
                          <ExternalLink size={13} aria-hidden="true" />
                        )}
                        <span>去美团完成支付</span>
                      </TactileButton>
                    ) : safeTrackingUrl ? (
                      <a
                        href={safeTrackingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="pressable btn-meituan-soft inline-flex min-h-[36px] items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold"
                      >
                        <ExternalLink size={13} aria-hidden="true" />
                        <span>去美团完成支付</span>
                      </a>
                    ) : null
                  ) : needsPayment && onPayOrder ? (
                    <TactileButton
                      type="button"
                      disabled={isPaying}
                      onClick={() => onPayOrder(primaryOrder.id)}
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-full bg-orange-700 px-3 py-1.5 text-xs font-semibold text-white shadow-2xs hover:bg-orange-800 disabled:opacity-60"
                    >
                      <CreditCard size={13} aria-hidden="true" />
                      <span>{isPaying ? '支付中…' : '立即支付'}</span>
                    </TactileButton>
                  ) : null}
                  <TactileButton
                    type="button"
                    onClick={() => {
                      setExpanded(false);
                      onOpenOrders();
                    }}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-slate-900/12 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    <span>详情</span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </TactileButton>
                </div>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );

  return (
    <>
      <motion.button
        type="button"
        whileHover={hasHover && !reduced ? { scale: 1.02 } : undefined}
        whileTap={reduced ? undefined : { scale: 0.97 }}
        transition={reduced ? { duration: 0.01 } : SPRING_SNAPPY}
        onClick={() => setExpanded(true)}
        aria-expanded={expanded}
        aria-label={`展开订单灵动岛：${primaryOrder.restaurantName}`}
        className="flex min-h-[38px] max-w-[calc(100vw-2rem)] items-center gap-2 rounded-full border border-orange-200/90 bg-white/95 px-3 text-xs shadow-[0_6px_22px_-6px_rgba(15,23,42,0.12),0_2px_6px_-2px_rgba(194,65,12,0.12)] backdrop-blur-xl transition-colors hover:border-orange-300 sm:max-w-[320px]"
      >
        <span aria-hidden="true" className="relative flex h-2 w-2 shrink-0">
          {!reduced && (
            <span
              className={`absolute inline-flex h-full w-full motion-safe:animate-ping rounded-full opacity-75 ${
                needsPayment ? 'bg-orange-500' : 'bg-emerald-500'
              }`}
            />
          )}
          <span
            className={`relative inline-flex h-2 w-2 rounded-full ${
              needsPayment ? 'bg-orange-700' : 'bg-emerald-600'
            }`}
          />
        </span>

        <span className="truncate font-bold text-slate-900">
          {primaryOrder.restaurantName}
        </span>

        {/* Mini gliding rider progress track inside collapsed island (GPU-only transform) */}
        <div
          aria-hidden="true"
          className="relative hidden h-1.5 w-14 shrink-0 rounded-full bg-orange-100 md:block"
        >
          <div className="h-full w-full overflow-hidden rounded-full">
            <motion.div
              animate={{ scaleX: progress / 100 }}
              transition={reduced ? { duration: 0.01 } : SPRING_SMOOTH}
              className="h-full w-full origin-left rounded-full bg-gradient-to-r from-orange-700 to-amber-500"
            />
          </div>
          <motion.div
            animate={{ x: `${Math.min(92, Math.max(8, progress))}%` }}
            transition={reduced ? { duration: 0.01 } : SPRING_SMOOTH}
            className="pointer-events-none absolute inset-y-0 left-0 w-full"
          >
            <span className="absolute top-1/2 left-0 flex h-4 w-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white bg-orange-700 text-white shadow-xs">
              <Bike size={9} aria-hidden="true" />
            </span>
          </motion.div>
        </div>

        <span className="shrink-0 font-semibold text-orange-700 tabular-nums">
          {timingLabel}
        </span>
      </motion.button>

      {typeof document !== 'undefined' ? createPortal(expandedIsland, document.body) : expandedIsland}
    </>
  );
}
