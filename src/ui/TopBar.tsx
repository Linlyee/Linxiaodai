import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useAnimationControls, useReducedMotion } from 'motion/react';
import {
  ChevronDown,
  CircleHelp,
  Link2,
  MapPin,
  Menu,
  ReceiptText,
  ShoppingBag,
  Store,
} from 'lucide-react';
import type { MeituanOpenTarget, Order } from '../types';
import { isStaticDemoMode } from '../api';
import { formatMoney } from './constants';
import { LiveOrderPill } from './LiveOrderPill';
import type { MainView } from './Sidebar';
import { EXPO_OUT, SPRING_DELIGHT, SPRING_SNAPPY } from './motion';
import { CollapsePresence, RollingNumber, useFlyToBagTarget } from './motionPrimitives';
import { TactileButton } from './primitives';

export type RightDrawerTab = 'cart' | 'orders' | 'decision' | null;

const viewTitles: Record<MainView, string> = {
  chat: '今天吃点什么',
  marketplace: '美团外卖逛店',
  taste: '我的口味档案',
  saved: '心动收藏夹',
};

function useIsDesktopIsland(): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 768px)').matches
      : true,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  return matches;
}

export function TopBar({
  activeView,
  deliveryAddress,
  cartCount,
  cartSubtotal,
  activeOrders,
  connectionState,
  meituanLoggedIn,
  busyOrderId,
  onOpenMobileSidebar,
  onOpenAddress,
  onRetryConnection,
  onOpenDrawer,
  onOpenMeituanAuth,
  onOpenGuide,
  showGuideDot = false,
  onPayOrder,
  onOpenRealMeituan,
}: {
  activeView: MainView;
  deliveryAddress: string;
  cartCount: number;
  cartSubtotal: number;
  activeOrders: Order[];
  connectionState: 'online' | 'offline' | 'degraded' | 'checking';
  meituanLoggedIn?: boolean;
  busyOrderId?: string | null;
  onOpenMobileSidebar: () => void;
  onOpenAddress: () => void;
  onRetryConnection: () => void;
  onOpenDrawer: (tab: Exclude<RightDrawerTab, null>) => void;
  onOpenMeituanAuth?: () => void;
  onOpenGuide?: () => void;
  showGuideDot?: boolean;
  onPayOrder?: (id: string) => void;
  onOpenRealMeituan?: (target: MeituanOpenTarget) => Promise<void> | void;
}) {
  const reduced = useReducedMotion();
  const isDesktopIsland = useIsDesktopIsland();
  const { ref: bagRef, arrivedTick } = useFlyToBagTarget<HTMLButtonElement>('topbar-bag', 20);
  const bagControls = useAnimationControls();

  useEffect(() => {
    if (arrivedTick === 0 || reduced) return;
    void bagControls.start({
      scale: [1, 1.18, 0.96, 1],
      transition: { duration: 0.38, times: [0, 0.35, 0.72, 1], ease: EXPO_OUT },
    });
  }, [arrivedTick, reduced, bagControls]);

  const showMobileLiveStrip = activeOrders.length > 0 || connectionState !== 'online';
  const ordersAriaLabel =
    activeOrders.length > 0
      ? `订单与配送，${activeOrders.length} 笔进行中`
      : '查看订单与配送';
  const cartAriaLabel =
    cartCount > 0
      ? `购物袋，共 ${cartCount} 件，合计 ¥${formatMoney(cartSubtotal)}`
      : '打开购物袋';

  return (
    <header className="glass-bar sticky top-0 z-30 border-b px-2.5 py-2 sm:px-6 sm:py-2.5">
      <div className="relative mx-auto flex max-w-6xl items-center justify-between gap-1.5 sm:gap-2.5">
        {/* Left: Menu (mobile) + Title + Always-Accessible Address Pill */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:flex-initial sm:gap-3">
          <button
            type="button"
            aria-label="打开导航菜单"
            onClick={onOpenMobileSidebar}
            className="hit-expand pressable flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-900/10 bg-white text-slate-700 hover:bg-slate-50 sm:h-10 sm:w-10 lg:hidden"
          >
            <Menu size={18} aria-hidden="true" />
          </button>

          <div className="sr-only overflow-hidden sm:not-sr-only sm:block">
            <AnimatePresence mode="wait" initial={false}>
              <motion.h1
                key={activeView}
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
                transition={reduced ? { duration: 0.01 } : { duration: 0.14, ease: EXPO_OUT }}
                className="display-heading truncate text-base font-extrabold text-slate-900 sm:text-lg"
              >
                {viewTitles[activeView]}
              </motion.h1>
            </AnimatePresence>
          </div>

          {/* Visible on BOTH mobile and desktop so delivery address is never hidden */}
          <TactileButton
            type="button"
            data-tour="address-pill"
            onClick={onOpenAddress}
            aria-label={deliveryAddress ? `当前送到：${deliveryAddress}，点击修改` : '设置送达地址'}
            className={`inline-flex min-h-[38px] min-w-0 max-w-full items-center gap-1 rounded-full border px-2.5 py-1.5 text-xs font-medium shadow-2xs transition-colors sm:min-h-[40px] sm:gap-1.5 sm:px-3 ${
              deliveryAddress
                ? 'border-slate-900/10 bg-white text-slate-800 hover:border-orange-300'
                : 'border-orange-200 bg-orange-50/90 text-orange-900 hover:bg-orange-100/80'
            }`}
          >
            <MapPin
              size={13}
              aria-hidden="true"
              className="shrink-0 text-orange-700 sm:h-[14px] sm:w-[14px]"
            />
            <span className="max-w-[168px] truncate font-semibold sm:max-w-[180px]">
              {deliveryAddress || '设置送达地址'}
            </span>
            <ChevronDown size={12} aria-hidden="true" className="shrink-0 text-slate-500" />
          </TactileButton>
        </div>

        {/* Center: Floating Light Dynamic Island (single mounted instance when viewport >= 768px) */}
        {isDesktopIsland && (
          <div
            data-tour="live-island"
            className="flex min-h-[38px] min-w-0 shrink items-center justify-center lg:absolute lg:top-1/2 lg:left-1/2 lg:min-w-[140px] lg:-translate-x-1/2 lg:-translate-y-1/2"
          >
            <LiveOrderPill
              orders={activeOrders}
              connectionState={connectionState}
              meituanLoggedIn={meituanLoggedIn}
              busyOrderId={busyOrderId}
              onRetryConnection={onRetryConnection}
              onOpenOrders={() => onOpenDrawer('orders')}
              onPayOrder={onPayOrder}
              onOpenRealMeituan={onOpenRealMeituan}
            />
          </div>
        )}

        {/* Right: Meituan Bridge Status + Guide + Orders + Live Cart Island */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          {isStaticDemoMode() ? (
            <TactileButton
              type="button"
              data-tour="meituan-ai-btn"
              onClick={() => onOpenDrawer('decision')}
              aria-label="GitHub Pages 在线体验版，点击查看偏好与省钱设置"
              title="GitHub Pages 在线体验模式（数据保存在本地浏览器），本地克隆运行可直连真实美团"
              className="hit-expand inline-flex min-h-[38px] items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50/90 px-2 py-1.5 text-xs font-semibold text-emerald-800 shadow-2xs transition-colors hover:bg-emerald-100/80 sm:min-h-[40px] sm:gap-1.5 sm:px-3"
            >
              <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-emerald-600" />
              <Store size={14} aria-hidden="true" className="shrink-0" />
              <span className="hidden lg:inline">在线体验</span>
            </TactileButton>
          ) : (
            <TactileButton
              type="button"
              data-tour="meituan-ai-btn"
              onClick={() => {
                if (!meituanLoggedIn && onOpenMeituanAuth) {
                  onOpenMeituanAuth();
                } else {
                  onOpenDrawer('decision');
                }
              }}
              aria-label={meituanLoggedIn ? '已连接美团账号，点击管理' : '连接美团账号看附近真店'}
              title={meituanLoggedIn ? '管理美团账号与点餐偏好' : '一键连接美团账号'}
              className={`hit-expand inline-flex min-h-[38px] items-center gap-1 rounded-full border px-2 py-1.5 text-xs font-semibold shadow-2xs transition-colors sm:min-h-[40px] sm:gap-1.5 sm:px-3 ${
                meituanLoggedIn
                  ? 'border-emerald-200 bg-emerald-50/90 text-emerald-800 hover:bg-emerald-100/80'
                  : 'border-amber-300/80 bg-amber-50/90 text-amber-950 hover:bg-amber-100/80'
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 shrink-0 rounded-full ${
                  meituanLoggedIn ? 'bg-emerald-600' : 'bg-amber-600'
                }`}
              />
              {meituanLoggedIn ? (
                <Store size={14} aria-hidden="true" className="shrink-0" />
              ) : (
                <Link2 size={14} aria-hidden="true" className="shrink-0" />
              )}
              <span className="hidden lg:inline">{meituanLoggedIn ? '已连美团' : '连接美团'}</span>
            </TactileButton>
          )}

          {onOpenGuide && (
            <TactileButton
              type="button"
              onClick={onOpenGuide}
              aria-label="打开交互式新手使用指南"
              title="30 秒交互式新手指南"
              className="hit-expand relative hidden min-h-[40px] items-center gap-1.5 rounded-full border border-orange-200/80 bg-orange-50/75 px-2.5 py-1.5 text-xs font-semibold text-orange-800 shadow-2xs transition-colors hover:border-orange-300 hover:bg-orange-100/80 sm:inline-flex sm:px-3"
            >
              <CircleHelp size={14} aria-hidden="true" className="shrink-0 text-orange-600" />
              <span className="hidden lg:inline">指南</span>
              {showGuideDot && (
                <span
                  aria-hidden="true"
                  className="absolute -top-0.5 -right-0.5 flex h-2.5 w-2.5"
                >
                  {!reduced && (
                    <span className="absolute inline-flex h-full w-full motion-safe:animate-ping rounded-full bg-orange-400 opacity-75" />
                  )}
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-orange-600 ring-2 ring-white" />
                </span>
              )}
            </TactileButton>
          )}

          <TactileButton
            type="button"
            onClick={() => onOpenDrawer('orders')}
            aria-label={ordersAriaLabel}
            title="查看订单与配送"
            className="hit-expand relative inline-flex min-h-[38px] items-center gap-1 rounded-full border border-slate-900/10 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 sm:min-h-[40px] sm:gap-1.5 sm:px-3"
          >
            <ReceiptText size={14} aria-hidden="true" />
            <span className="hidden sm:inline">订单</span>
            {activeOrders.length > 0 && (
              <span className="rounded-full bg-orange-700 px-1.5 text-[11px] font-bold text-white tabular-nums">
                {activeOrders.length}
              </span>
            )}
          </TactileButton>

          <motion.button
            ref={bagRef}
            type="button"
            data-tour="cart-bag-btn"
            animate={bagControls}
            whileTap={{ scale: 0.97 }}
            transition={SPRING_SNAPPY}
            onClick={() => onOpenDrawer('cart')}
            aria-label={cartAriaLabel}
            title="打开购物袋"
            className={`hit-expand relative inline-flex min-h-[38px] items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-semibold shadow-xs transition-colors sm:min-h-[40px] sm:gap-1.5 sm:px-3.5 ${
              cartCount > 0
                ? 'btn-accent-primary'
                : 'btn-ink-warm'
            }`}
          >
            <motion.span
              key={arrivedTick}
              initial={arrivedTick > 0 && !reduced ? { scale: 1.2, rotate: -8 } : false}
              animate={{ scale: 1, rotate: 0 }}
              transition={SPRING_DELIGHT}
              className="inline-flex shrink-0"
            >
              <ShoppingBag size={14} aria-hidden="true" />
            </motion.span>
            <span className="hidden tabular-nums sm:inline">
              {cartCount > 0 ? (
                <RollingNumber value={formatMoney(cartSubtotal)} prefix="¥" />
              ) : (
                '购物袋'
              )}
            </span>
            <AnimatePresence initial={false}>
              {cartCount > 0 && (
                <motion.span
                  key="topbar-cart-badge"
                  initial={reduced ? { opacity: 0 } : { scale: 0.4, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={reduced ? { opacity: 0 } : { scale: 0.4, opacity: 0 }}
                  transition={reduced ? { duration: 0.01 } : SPRING_DELIGHT}
                  className="inline-flex items-center justify-center rounded-full bg-white px-1.5 text-[11px] font-extrabold text-orange-700 tabular-nums"
                >
                  <RollingNumber value={cartCount} />
                </motion.span>
              )}
            </AnimatePresence>
          </motion.button>
        </div>
      </div>

      {/* Mobile Compact Secondary Strip for Active Order / Connection Status (single mounted instance when viewport < 768px) */}
      <CollapsePresence show={!isDesktopIsland && showMobileLiveStrip} className="md:hidden">
        <div className="mt-2 flex items-center justify-center border-t border-slate-900/[0.06] pt-2">
          {!isDesktopIsland && (
            <LiveOrderPill
              orders={activeOrders}
              connectionState={connectionState}
              meituanLoggedIn={meituanLoggedIn}
              busyOrderId={busyOrderId}
              onRetryConnection={onRetryConnection}
              onOpenOrders={() => onOpenDrawer('orders')}
              onPayOrder={onPayOrder}
              onOpenRealMeituan={onOpenRealMeituan}
            />
          )}
        </div>
      </CollapsePresence>
    </header>
  );
}
