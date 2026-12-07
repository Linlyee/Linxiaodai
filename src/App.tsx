import {
  type FormEvent,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import {
  AlertTriangle,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  DiningSquadIcon,
  MeituanBagIcon,
  OrderBowlSparkIcon,
  SavedHeartBoxIcon,
  TastePassportIcon,
} from './ui/NavIcons';
import {
  API_HEALTH_EVENT,
  AUTH_EXPIRED_EVENT,
  api,
  type ApiHealthDetail,
  type MeituanCartHandoffResponse,
} from './api';
import type {
  BlindBoxOpenResult,
  CartItem,
  ChatMessage,
  CheckoutQuote,
  ConversationSummary,
  DiningRoomCandidate,
  ExtractedRequirements,
  MealMood,
  MeituanOpenTarget,
  MenuItem,
  Order,
  ProviderSource,
  RecommendationResult,
  Restaurant,
  SavedAddressEntry,
  SavedMeal,
  SpecSelection,
  TastePassport,
  TasteProfile,
  TasteTag,
  UserProfile,
  UserProfileUpdatePayload,
  WeeklyTasteRecap,
} from './types';
import { AuthScreen, SessionLoadingScreen } from './ui/AuthScreen';
import { SectionErrorBoundary } from './ui/ErrorBoundary';
import { type MainView, Sidebar } from './ui/Sidebar';
import { type RightDrawerTab, TopBar } from './ui/TopBar';
import type {
  LastFavoriteMealShortcut,
  PendingReflectionPrompt,
} from './ui/chat/BentoLaunchpad';
import { ChatView } from './ui/chat/ChatView';
import type { AddressSaveCoords, AddressSaveResult } from './ui/modals/AddressDialog';
import type { BlindBoxRerollHint } from './ui/modals/BlindBoxStageModal';
import type { MeituanAuthSuccessOptions } from './ui/modals/MeituanAuthModal';
import { formatMoney } from './ui/constants';
import { EXPO_OUT, SPRING_SNAPPY, VIEW_TRANSITION } from './ui/motion';
import { CollapsePresence, FlyToBagProvider, useFlyToBag } from './ui/motionPrimitives';
import { GlassDrawer, ToastBanner } from './ui/primitives';

// 按需懒加载 13 个重型视图/抽屉/弹层 + 餐后回味弹层，极致压缩首屏主包体积
const ShopMenuDrawerContent = lazy(() =>
  import('./ui/drawers/ShopMenuDrawer').then(m => ({ default: m.ShopMenuDrawerContent })),
);
const CartDrawerContent = lazy(() =>
  import('./ui/drawers/CartDrawer').then(m => ({ default: m.CartDrawerContent })),
);
const MarketplaceView = lazy(() =>
  import('./ui/marketplace/MarketplaceView').then(m => ({ default: m.MarketplaceView })),
);
const MeituanAuthModal = lazy(() =>
  import('./ui/modals/MeituanAuthModal').then(m => ({ default: m.MeituanAuthModal })),
);
const OrdersDrawerContent = lazy(() =>
  import('./ui/drawers/OrdersDrawer').then(m => ({ default: m.OrdersDrawerContent })),
);
const TasteView = lazy(() =>
  import('./ui/taste/TasteView').then(m => ({ default: m.TasteView })),
);
const OnboardingGuide = lazy(() =>
  import('./ui/modals/OnboardingGuide').then(m => ({ default: m.OnboardingGuide })),
);
const DecisionDrawerContent = lazy(() =>
  import('./ui/drawers/DecisionDrawer').then(m => ({ default: m.DecisionDrawerContent })),
);
const BlindBoxStageModal = lazy(() =>
  import('./ui/modals/BlindBoxStageModal').then(m => ({ default: m.BlindBoxStageModal })),
);
const DiningRoomModal = lazy(() =>
  import('./ui/modals/DiningRoomModal').then(m => ({ default: m.DiningRoomModal })),
);
const AppetiteQuizModal = lazy(() =>
  import('./ui/modals/AppetiteQuizModal').then(m => ({ default: m.AppetiteQuizModal })),
);
const SavedMealsView = lazy(() =>
  import('./ui/saved/SavedMealsView').then(m => ({ default: m.SavedMealsView })),
);
const AddressDialog = lazy(() =>
  import('./ui/modals/AddressDialog').then(m => ({ default: m.AddressDialog })),
);
const MealReflectionModal = lazy(() =>
  import('./ui/modals/MealReflectionModal').then(m => ({ default: m.MealReflectionModal })),
);

/**
 * 弹层首次打开保活 Hook：未打开前不下载 chunk 也不挂载，首次打开后保持挂载以便 SpringModal 完整播放退场动画。
 */
function useEverOpened(open: boolean): boolean {
  const [everOpened, setEverOpened] = useState(open);
  useEffect(() => {
    if (open && !everOpened) {
      setEverOpened(true);
    }
  }, [open, everOpened]);
  return everOpened || open;
}

/** 暖瓷风格轻盈骨架：主视图按需 Chunk 加载态 */
function ViewChunkFallback() {
  return (
    <section
      role="status"
      aria-busy="true"
      aria-label="正在加载页面内容"
      className="w-full flex-1 overflow-y-auto px-4 py-6 sm:px-6"
    >
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="space-y-2.5">
          <div className="skeleton-shimmer h-7 w-48 rounded-full" />
          <div className="skeleton-shimmer h-4 w-80 max-w-full rounded-full" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map(idx => (
            <div
              key={idx}
              className="card-elevated overflow-hidden rounded-3xl border border-orange-900/[0.06] bg-white p-4"
            >
              <div className="skeleton-shimmer aspect-[16/10] w-full rounded-2xl" />
              <div className="mt-3.5 space-y-2.5">
                <div className="skeleton-shimmer h-4 w-3/4 rounded-full" />
                <div className="skeleton-shimmer h-3.5 w-1/2 rounded-full" />
                <div className="flex items-center justify-between pt-1">
                  <div className="skeleton-shimmer h-5 w-16 rounded-full" />
                  <div className="skeleton-shimmer h-8 w-20 rounded-full" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/** 暖瓷风格轻盈骨架：右侧抽屉按需 Chunk 加载态 */
function DrawerChunkFallback({ padded = false }: { padded?: boolean }) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="正在加载面板内容"
      className={padded ? 'space-y-4 p-5' : 'space-y-4 py-1'}
    >
      <div className="rounded-2xl border border-orange-900/[0.06] bg-[#FAF7F2]/80 p-4">
        <div className="skeleton-shimmer h-4 w-32 rounded-full" />
        <div className="skeleton-shimmer mt-2.5 h-3.5 w-3/4 rounded-full" />
      </div>
      {[0, 1, 2].map(idx => (
        <div
          key={idx}
          className="flex items-center gap-3 rounded-2xl border border-slate-900/[0.06] bg-white p-3.5"
        >
          <div className="skeleton-shimmer h-14 w-14 shrink-0 rounded-2xl" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="skeleton-shimmer h-4 w-2/3 rounded-full" />
            <div className="skeleton-shimmer h-3 w-1/2 rounded-full" />
          </div>
          <div className="skeleton-shimmer h-8 w-16 shrink-0 rounded-full" />
        </div>
      ))}
    </div>
  );
}

/** 暖瓷轻盈浮层骨架：首次点开重型弹窗且 chunk 尚未就绪时提供柔和反馈 */
function ModalChunkFallback({ open }: { open: boolean }) {
  if (!open) return null;
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="正在打开窗口"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[#1C1917]/20 px-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-sm rounded-[28px] border border-orange-200/80 bg-[#FFFFFF] p-5 shadow-xl">
        <div className="flex items-center gap-3">
          <div className="skeleton-shimmer h-10 w-10 shrink-0 rounded-2xl" />
          <div className="flex-1 space-y-2">
            <div className="skeleton-shimmer h-4 w-28 rounded-full" />
            <div className="skeleton-shimmer h-3 w-44 rounded-full" />
          </div>
        </div>
        <div className="skeleton-shimmer mt-4 h-24 w-full rounded-2xl" />
      </div>
    </div>
  );
}

function parseSavedAddressEntry(raw: unknown): SavedAddressEntry | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? { address: trimmed, lat: null, lng: null, source: 'manual' } : null;
  }
  if (raw && typeof raw === 'object' && 'address' in raw) {
    const obj = raw as Record<string, unknown>;
    const address = typeof obj.address === 'string' ? obj.address.trim() : '';
    if (!address) return null;
    const lat = typeof obj.lat === 'number' && Number.isFinite(obj.lat) ? obj.lat : null;
    const lng = typeof obj.lng === 'number' && Number.isFinite(obj.lng) ? obj.lng : null;
    const source =
      obj.source === 'gps' ||
      obj.source === 'manual' ||
      obj.source === 'meituan_synced' ||
      obj.source === 'ip'
        ? obj.source
        : 'manual';
    return { address, lat, lng, source };
  }
  return null;
}

function loadRecentAddresses(userId: string): SavedAddressEntry[] {
  const current = (localStorage.getItem(`linxiaodai:address:${userId}`) || '').trim();
  const deduped = new Map<string, SavedAddressEntry>();
  try {
    const stored = JSON.parse(localStorage.getItem(`linxiaodai:recent-addresses:${userId}`) || '[]');
    if (Array.isArray(stored)) {
      for (const item of stored) {
        const parsed = parseSavedAddressEntry(item);
        if (parsed && !deduped.has(parsed.address)) {
          deduped.set(parsed.address, parsed);
        }
      }
    }
  } catch {
    // ignore corrupted localStorage
  }

  const ordered: SavedAddressEntry[] = [];
  if (current) {
    const existing = deduped.get(current);
    ordered.push(existing || { address: current, lat: null, lng: null, source: 'manual' });
    deduped.delete(current);
  }
  for (const entry of deduped.values()) {
    ordered.push(entry);
  }
  return ordered.slice(0, 4);
}

function loadSavedCart(userId: string): CartItem[] {
  try {
    const saved = JSON.parse(localStorage.getItem(`linxiaodai:cart:${userId}`) || '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function hasRequiredSpecs(item: MenuItem): boolean {
  return Boolean(
    item.specs &&
      ((item.specs.skus && item.specs.skus.length > 1) ||
        (item.specs.attrs && item.specs.attrs.length > 0)),
  );
}

function resolveDefaultSpecSelection(item: MenuItem): SpecSelection | undefined {
  const skus = item.specs?.skus || [];
  const attrs = item.specs?.attrs || [];
  const defaultSku = skus.find(sku => sku.stock !== 0) || skus[0];
  const parts: string[] = [];
  const skuText = (defaultSku?.spec || '').trim();
  if (
    skuText &&
    (skus.length > 1 || (attrs.length === 0 && !/^(默认|标准|常规)$/.test(skuText)))
  ) {
    parts.push(skuText);
  }
  for (const group of attrs) {
    const firstVal = (group.values?.[0]?.value || '').trim();
    if (firstVal && !parts.includes(firstVal)) {
      parts.push(firstVal);
    }
  }
  if (!defaultSku && parts.length === 0) return undefined;
  return {
    selectedSkuId: defaultSku?.id || undefined,
    selectedSpec: parts.join(' · ') || undefined,
    unitPrice: defaultSku?.price ?? item.price,
    boxFee: defaultSku?.boxFee ?? item.boxFee,
  };
}

export function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [authError, setAuthError] = useState('');
  const [isCheckingSession, setIsCheckingSession] = useState(true);
  const [sessionNetworkError, setSessionNetworkError] = useState('');
  const [isRetryingSession, setIsRetryingSession] = useState(false);
  const [isAuthenticating, setIsAuthenticating] = useState(false);

  const checkSession = useCallback(async (isRetry = false) => {
    if (isRetry) {
      setIsRetryingSession(true);
    }
    try {
      if (isRetry) {
        await api.health().catch(() => undefined);
      }
      const profile = await api.me();
      setUser(profile);
      setSessionNetworkError('');
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status === 401) {
        // 仅明确 401 未登录才跳登录页
        setUser(null);
        setSessionNetworkError('');
      } else {
        // 网络抖动或 5xx 故障：保留友好重连提示而非误踢登录
        setSessionNetworkError(
          error instanceof Error ? error.message : '暂时连不上服务，请稍后重试连接',
        );
      }
    } finally {
      setIsCheckingSession(false);
      setIsRetryingSession(false);
    }
  }, []);

  useEffect(() => {
    void checkSession(false);
  }, [checkSession]);

  useEffect(() => {
    const handleAuthExpired = () => {
      setUser(null);
      setSessionNetworkError('');
      setAuthError('登录状态已过期，请重新进入');
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
  }, []);

  const logout = async () => {
    await api.logout().catch(() => undefined);
    setUser(null);
    setSessionNetworkError('');
  };

  const handleQuickDemoLogin = async () => {
    setAuthError('');
    setIsAuthenticating(true);
    try {
      const profile = await api.quickDemoLogin();
      setUser(profile);
      setSessionNetworkError('');
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : '快速体验启动失败，请稍后再试');
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleAuth = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setAuthError('');
    setIsAuthenticating(true);
    try {
      const email = String(form.get('email') || '');
      const password = String(form.get('password') || '');
      const profile =
        authMode === 'login'
          ? await api.login(email, password)
          : await api.register(String(form.get('name') || ''), email, password);
      setUser(profile);
      setSessionNetworkError('');
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : '登录失败，请稍后重试');
    } finally {
      setIsAuthenticating(false);
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <FlyToBagProvider>
        {isCheckingSession ? (
          <SessionLoadingScreen />
        ) : !user && sessionNetworkError ? (
          <main className="canvas-dot-grid flex min-h-dvh items-center justify-center px-4 py-10">
            <section
              role="alert"
              className="card-elevated w-full max-w-md rounded-3xl border border-slate-900/[0.08] bg-white p-6 text-center shadow-sm"
            >
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-700 ring-1 ring-amber-200/80">
                <AlertTriangle size={22} aria-hidden="true" />
              </div>
              <h1 className="display-heading mt-4 text-xl font-extrabold text-slate-900">
                暂时连不上林小呆服务
              </h1>
              <p className="text-pretty mt-2 text-xs leading-relaxed text-slate-600">
                {sessionNetworkError}。这通常只是网络波动或本地服务正在启动，不会清空你的登录状态。
              </p>
              <div className="mt-5 flex flex-col gap-2.5 sm:flex-row">
                <button
                  type="button"
                  disabled={isRetryingSession}
                  onClick={() => void checkSession(true)}
                  className="btn-accent-primary pressable inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-2xl px-4 py-2.5 text-sm font-bold text-white transition-colors disabled:opacity-60"
                >
                  <RefreshCw
                    size={15}
                    aria-hidden="true"
                    className={isRetryingSession ? 'motion-safe:animate-spin' : ''}
                  />
                  <span>{isRetryingSession ? '正在重新连接…' : '重新连接'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSessionNetworkError('')}
                  className="pressable inline-flex min-h-[44px] items-center justify-center rounded-2xl border border-slate-900/12 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
                >
                  去登录页
                </button>
              </div>
            </section>
          </main>
        ) : !user ? (
          <AuthScreen
            mode={authMode}
            setMode={setAuthMode}
            error={authError}
            onClearError={() => setAuthError('')}
            isSubmitting={isAuthenticating}
            onSubmit={handleAuth}
            onQuickDemoLogin={handleQuickDemoLogin}
          />
        ) : (
          <CustomerWorkspace key={user.id} user={user} onUserChange={setUser} onLogout={logout} />
        )}
      </FlyToBagProvider>
    </MotionConfig>
  );
}

function CustomerWorkspace({
  user,
  onUserChange,
  onLogout,
}: {
  user: UserProfile;
  onUserChange: (next: UserProfile) => void;
  onLogout: () => void;
}) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [requirements, setRequirements] = useState<ExtractedRequirements>({});
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [providers, setProviders] = useState<ProviderSource[]>([]);
  const [meituanLoggedIn, setMeituanLoggedIn] = useState(false);
  const [cart, setCart] = useState<CartItem[]>(() => loadSavedCart(user.id));
  const [orders, setOrders] = useState<Order[]>([]);
  const [tasteProfile, setTasteProfile] = useState<TasteProfile | null>(null);
  const [tastePassport, setTastePassport] = useState<TastePassport | null>(null);
  const [weeklyRecap, setWeeklyRecap] = useState<WeeklyTasteRecap | null>(null);
  const [tasteLoading, setTasteLoading] = useState(true);
  const [tasteLoadError, setTasteLoadError] = useState<string | null>(null);
  const [savedMeals, setSavedMeals] = useState<SavedMeal[]>([]);
  const [savedMealsError, setSavedMealsError] = useState<string | null>(null);

  // Orthogonal navigation states (drawers are mutually exclusive!)
  const [activeView, setActiveView] = useState<MainView>('chat');
  const [activeDrawer, setActiveDrawer] = useState<RightDrawerTab>(null);
  const [activeShop, setActiveShop] = useState<{ id: string; name: string } | null>(null);
  const [initialSpecItemId, setInitialSpecItemId] = useState<string | null>(null);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  const [deliveryAddress, setDeliveryAddress] = useState(
    () => (localStorage.getItem(`linxiaodai:address:${user.id}`) || '').trim(),
  );
  const [recentAddresses, setRecentAddresses] = useState<SavedAddressEntry[]>(() =>
    loadRecentAddresses(user.id),
  );
  const [isAddressDialogOpen, setIsAddressDialogOpen] = useState(false);
  const [orderNote, setOrderNote] = useState('');
  const [diningRoomOpen, setDiningRoomOpen] = useState(false);
  const [quizOpen, setQuizOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideSeen, setGuideSeen] = useState(() => {
    try {
      return localStorage.getItem('linxiaodai:guide_seen:v1') === '1';
    } catch {
      return false;
    }
  });
  const [meituanAuthOpen, setMeituanAuthOpen] = useState(false);
  const [meituanAuthLaunch, setMeituanAuthLaunch] = useState<{
    initialTab: 'live' | 'sms';
    initialVerifyUrl: string;
  }>({ initialTab: 'live', initialVerifyUrl: '' });
  const [meituanSessionExpired, setMeituanSessionExpired] = useState(false);
  const [sessionExpiredReason, setSessionExpiredReason] = useState('');
  const [sessionBannerDismissed, setSessionBannerDismissed] = useState(false);
  const [marketplaceRefreshKey, setMarketplaceRefreshKey] = useState(0);
  const [marketplaceInitialCouponSprint, setMarketplaceInitialCouponSprint] = useState(false);
  const [showcaseRefreshKey, setShowcaseRefreshKey] = useState(0);
  const [couponRefreshKey, setCouponRefreshKey] = useState(0);
  const [marketplaceForceRefreshNonce, setMarketplaceForceRefreshNonce] = useState(0);
  const [pendingMarketplaceLiveRefresh, setPendingMarketplaceLiveRefresh] = useState(false);

  const [isSending, setIsSending] = useState(false);
  const [isOpeningBox, setIsOpeningBox] = useState(false);
  const [isRefreshingLiveShops, setIsRefreshingLiveShops] = useState(false);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [isOrdersInitialLoading, setIsOrdersInitialLoading] = useState(true);
  const [ordersInitialized, setOrdersInitialized] = useState(false);
  const [isSavedMealsInitialLoading, setIsSavedMealsInitialLoading] = useState(true);
  const [reflectionModalOrder, setReflectionModalOrder] = useState<Order | null>(null);
  const [blindBoxStageOpen, setBlindBoxStageOpen] = useState(false);
  const [blindBoxStageResult, setBlindBoxStageResult] = useState<BlindBoxOpenResult | null>(null);
  const [blindBoxStageError, setBlindBoxStageError] = useState('');
  const [blindBoxLastReqs, setBlindBoxLastReqs] = useState<ExtractedRequirements | undefined>(
    undefined,
  );
  const [isCreatingOrder, setIsCreatingOrder] = useState(false);
  const [isRefreshingOrders, setIsRefreshingOrders] = useState(false);
  const [isSyncingMeituan, setIsSyncingMeituan] = useState(false);
  const [ordersSyncError, setOrdersSyncError] = useState('');
  const [meituanOrdersSyncError, setMeituanOrdersSyncError] = useState('');
  const [ordersVerifyState, setOrdersVerifyState] = useState<{ needed: boolean; url: string }>({
    needed: false,
    url: '',
  });
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState<
    'online' | 'offline' | 'degraded' | 'checking'
  >(() => (navigator.onLine ? 'online' : 'offline'));
  const [toast, setToast] = useState('');
  const [toastUndo, setToastUndo] = useState<(() => Promise<void>) | null>(null);

  // Modal everOpened 保活追踪：未打开前不下载 chunk，首次打开后保留挂载以便播放退场动画
  const meituanAuthEverOpened = useEverOpened(meituanAuthOpen);
  const addressDialogEverOpened = useEverOpened(isAddressDialogOpen);
  const quizEverOpened = useEverOpened(quizOpen);
  const blindBoxEverOpened = useEverOpened(blindBoxStageOpen);
  const diningRoomEverOpened = useEverOpened(diningRoomOpen);
  const guideEverOpened = useEverOpened(guideOpen);
  const reflectionModalEverOpened = useEverOpened(Boolean(reflectionModalOrder));

  const toastTimerRef = useRef<number | null>(null);
  const toastRemainingRef = useRef<number>(0);
  const toastStartedAtRef = useRef<number>(0);
  const toastActiveRef = useRef<boolean>(false);
  const toastPausedRef = useRef<boolean>(false);
  const toastHoverPausedRef = useRef<boolean>(false);
  const passportReadyRef = useRef(false);
  const connectionRetryingRef = useRef(false);
  const meituanLoggedInRef = useRef(false);
  const deliveryAddressRef = useRef(deliveryAddress);
  const recentAddressesRef = useRef(recentAddresses);
  const conversationIdRef = useRef<string | null>(conversationId);
  const ipAutoDetectedRef = useRef(false);
  const convLoadSeqRef = useRef(0);
  const sendAbortRef = useRef<AbortController | null>(null);
  const chatSessionEpochRef = useRef(0);
  const blindBoxReqSeqRef = useRef(0);
  const blindBoxAbortRef = useRef<AbortController | null>(null);
  const blindBoxRerollBusyRef = useRef(false);
  const ordersPollInFlightRef = useRef(false);
  const prevCompletedOrderCountRef = useRef<number | null>(null);
  const skipNextCartPersistRef = useRef(false);
  const refreshLiveShopsInFlightRef = useRef<Promise<void> | null>(null);
  const autoLiveSyncTriggeredRef = useRef(false);
  const { flyFromElement } = useFlyToBag();

  useEffect(() => {
    conversationIdRef.current = conversationId;
  }, [conversationId]);

  useEffect(() => {
    return () => {
      sendAbortRef.current?.abort();
      sendAbortRef.current = null;
      blindBoxAbortRef.current?.abort();
      blindBoxAbortRef.current = null;
    };
  }, []);

  const openMeituanAuthModal = useCallback(
    (opts?: { initialTab?: 'live' | 'sms'; initialVerifyUrl?: string }) => {
      setMeituanAuthLaunch({
        initialTab: opts?.initialTab ?? 'live',
        initialVerifyUrl: opts?.initialVerifyUrl ?? '',
      });
      setMeituanAuthOpen(true);
    },
    [],
  );

  const closeMeituanAuthModal = useCallback(() => {
    setMeituanAuthOpen(false);
    setMeituanAuthLaunch({ initialTab: 'live', initialVerifyUrl: '' });
  }, []);

  const markMeituanSessionExpired = useCallback(() => {
    setMeituanSessionExpired(true);
    setSessionBannerDismissed(false);
  }, []);

  useEffect(() => {
    deliveryAddressRef.current = deliveryAddress;
  }, [deliveryAddress]);

  useEffect(() => {
    recentAddressesRef.current = recentAddresses;
  }, [recentAddresses]);

  // Mutually exclusive drawer helpers
  const openDrawer = (tab: Exclude<RightDrawerTab, null>) => {
    setActiveShop(null);
    setInitialSpecItemId(null);
    setActiveDrawer(tab);
  };

  const openShop = (id: string, name: string, specItemId?: string) => {
    setActiveDrawer(null);
    setInitialSpecItemId(specItemId ?? null);
    setActiveShop({ id, name });
  };

  const closeUnifiedDrawer = useCallback(() => {
    setActiveShop(null);
    setInitialSpecItemId(null);
    setActiveDrawer(null);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    toastRemainingRef.current = 0;
    toastStartedAtRef.current = 0;
    toastActiveRef.current = false;
    toastPausedRef.current = false;
    toastHoverPausedRef.current = false;
    setToast('');
    setToastUndo(null);
  }, []);

  const scheduleToastDismiss = useCallback((duration: number) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastRemainingRef.current = duration;
    toastStartedAtRef.current = Date.now();
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      toastRemainingRef.current = 0;
      toastActiveRef.current = false;
      toastPausedRef.current = false;
      toastHoverPausedRef.current = false;
      setToast('');
      setToastUndo(null);
    }, duration);
  }, []);

  const syncToastPauseState = useCallback(
    (hoverPaused?: boolean) => {
      if (hoverPaused !== undefined) {
        toastHoverPausedRef.current = hoverPaused;
      }
      if (!toastActiveRef.current) return;
      const shouldPause =
        toastHoverPausedRef.current || (typeof document !== 'undefined' && document.hidden);
      if (shouldPause && !toastPausedRef.current) {
        toastPausedRef.current = true;
        if (toastTimerRef.current) {
          window.clearTimeout(toastTimerRef.current);
          toastTimerRef.current = null;
        }
        const elapsed = Date.now() - toastStartedAtRef.current;
        toastRemainingRef.current = Math.max(400, toastRemainingRef.current - elapsed);
      } else if (!shouldPause && toastPausedRef.current) {
        toastPausedRef.current = false;
        const remaining = Math.max(400, toastRemainingRef.current);
        scheduleToastDismiss(remaining);
      }
    },
    [scheduleToastDismiss],
  );

  const showToast = useCallback(
    (message: string) => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      toastActiveRef.current = true;
      toastHoverPausedRef.current = false;
      setToast(message);
      setToastUndo(null);
      if (typeof document !== 'undefined' && document.hidden) {
        toastPausedRef.current = true;
        toastRemainingRef.current = 2800;
        toastStartedAtRef.current = Date.now();
      } else {
        toastPausedRef.current = false;
        scheduleToastDismiss(2800);
      }
    },
    [scheduleToastDismiss],
  );

  const showToastWithUndo = useCallback(
    (message: string, undo: () => Promise<void>) => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      toastActiveRef.current = true;
      toastHoverPausedRef.current = false;
      setToast(message);
      setToastUndo(() => undo);
      if (typeof document !== 'undefined' && document.hidden) {
        toastPausedRef.current = true;
        toastRemainingRef.current = 5000;
        toastStartedAtRef.current = Date.now();
      } else {
        toastPausedRef.current = false;
        scheduleToastDismiss(5000);
      }
    },
    [scheduleToastDismiss],
  );

  useEffect(() => {
    const onVisibilityChange = () => syncToastPauseState();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, [syncToastPauseState]);

  // Single source of truth for Meituan login state — tracks unexpected expiry & avoids poll storms
  const syncMeituanState = useCallback(
    (loggedIn: boolean, opts?: MeituanAuthSuccessOptions) => {
      const wasLoggedIn = meituanLoggedInRef.current;
      if (loggedIn) {
        setMeituanSessionExpired(false);
        setSessionExpiredReason('');
        setSessionBannerDismissed(false);
      } else if (opts?.explicitLogout) {
        setMeituanSessionExpired(false);
        setSessionExpiredReason('');
        autoLiveSyncTriggeredRef.current = false;
      } else if (opts?.sessionExpired || wasLoggedIn) {
        setMeituanSessionExpired(true);
        setSessionBannerDismissed(false);
      }
      const changed = wasLoggedIn !== loggedIn;
      if (!changed && !opts?.forceRefresh) return;
      meituanLoggedInRef.current = loggedIn;
      setMeituanLoggedIn(loggedIn);
      setMarketplaceRefreshKey(k => k + 1);
      setShowcaseRefreshKey(k => k + 1);
      if (loggedIn) {
        setMarketplaceForceRefreshNonce(n => n + 1);
        setPendingMarketplaceLiveRefresh(true);
        setProvidersLoaded(false);
      }
      api.restaurants().then(setRestaurants).catch(() => undefined);
      api
        .providers()
        .then(next => {
          setProviders(next);
          setProvidersLoaded(true);
        })
        .catch(() => {
          setProvidersLoaded(true);
        });
    },
    [],
  );

  const handleCouponsSynced = useCallback(() => {
    setCouponRefreshKey(k => k + 1);
    setShowcaseRefreshKey(k => k + 1);
  }, []);

  const handleMeituanSessionExpired = useCallback(
    (reason?: string) => {
      const trimmed = (reason || '').trim();
      setSessionExpiredReason(trimmed);
      syncMeituanState(false, { sessionExpired: true });
      if (trimmed) {
        showToast(trimmed);
      }
    },
    [syncMeituanState, showToast],
  );

  // 全局防重入的附近美团真店同步闭环：刷新 feed -> 同步 restaurants / providers -> 递增画报 key
  const refreshLiveMeituanShops = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (refreshLiveShopsInFlightRef.current) {
        return refreshLiveShopsInFlightRef.current;
      }
      if (!meituanLoggedInRef.current) {
        if (!opts?.silent) {
          openMeituanAuthModal();
          showToast('请先连接美团账号，再同步附近真店');
        }
        return;
      }
      const run = (async () => {
        setIsRefreshingLiveShops(true);
        try {
          const feed = await api.marketplaceFeed({ platform: 'meituan', refresh: true });
          if (feed.sessionExpired) {
            handleMeituanSessionExpired(feed.syncWarning || '美团登录状态已过期，请重新连一下');
            return;
          }
          if (feed.meituanStatus?.needsVerification) {
            setOrdersVerifyState({
              needed: true,
              url: feed.meituanStatus.verifyUrl || '',
            });
          }
          const [restRes, provRes] = await Promise.allSettled([
            api.restaurants(),
            api.providers(),
          ]);
          if (restRes.status === 'fulfilled') setRestaurants(restRes.value);
          if (provRes.status === 'fulfilled') {
            setProviders(provRes.value);
            setProvidersLoaded(true);
          }
          setMarketplaceRefreshKey(k => k + 1);
          setShowcaseRefreshKey(k => k + 1);
          if (!opts?.silent) {
            const realCount = feed.shops?.length ?? 0;
            if (feed.syncWarning) {
              showToast(feed.syncWarning);
            } else if (realCount > 0) {
              showToast(`已同步附近 ${realCount} 家美团真店，画报与推荐已更新`);
            } else {
              showToast('已刷新附近美团门店状态');
            }
          }
        } catch (error) {
          if (!opts?.silent) {
            showToast(
              error instanceof Error ? error.message : '同步附近美团真店失败，请稍后重试',
            );
          }
        } finally {
          setIsRefreshingLiveShops(false);
          refreshLiveShopsInFlightRef.current = null;
        }
      })();
      refreshLiveShopsInFlightRef.current = run;
      return run;
    },
    [handleMeituanSessionExpired, openMeituanAuthModal, showToast],
  );

  const openShopWithSpec = useCallback(
    (restaurant: Pick<Restaurant, 'id' | 'name'>, item: MenuItem) => {
      setActiveDrawer(null);
      setInitialSpecItemId(item.id);
      setActiveShop({ id: restaurant.id, name: restaurant.name });
      showToast(`「${item.name}」有多种规格可选，请先选一下规格`);
    },
    [showToast],
  );

  const persistLocalAddress = useCallback(
    (
      value: string,
      coords?: {
        lat: number | null;
        lng: number | null;
        source?: 'gps' | 'manual' | 'meituan_synced' | 'ip';
      },
    ) => {
      const normalized = value.trim();
      if (!normalized) return;
      const prevList = recentAddressesRef.current;
      const existing = prevList.find(entry => entry.address === normalized);
      const entry: SavedAddressEntry = {
        address: normalized,
        lat: coords ? coords.lat : (existing?.lat ?? null),
        lng: coords ? coords.lng : (existing?.lng ?? null),
        source: coords?.source ?? existing?.source ?? 'manual',
      };
      const next = [entry, ...prevList.filter(item => item.address !== normalized)].slice(0, 4);
      deliveryAddressRef.current = normalized;
      recentAddressesRef.current = next;
      setDeliveryAddress(normalized);
      setRecentAddresses(next);
      localStorage.setItem(`linxiaodai:address:${user.id}`, normalized);
      localStorage.setItem(`linxiaodai:recent-addresses:${user.id}`, JSON.stringify(next));
    },
    [user.id],
  );

  // Unified async address updater — keeps Cart, AddressDialog, MeituanAuthModal, Marketplace & Chat in sync
  const rememberDeliveryAddress = useCallback(
    async (value: string, coords?: AddressSaveCoords): Promise<AddressSaveResult> => {
      const normalized = value.trim();
      if (!normalized) {
        throw new Error('请先填写配送地址');
      }
      const res = await api.meituanSetLocation(
        coords?.lat ?? null,
        coords?.lng ?? null,
        normalized,
        coords?.source ?? 'manual',
        coords?.coordType,
      );
      const finalAddress = res.location?.address?.trim() || normalized;
      const finalLat =
        typeof res.location?.lat === 'number' ? res.location.lat : (coords?.lat ?? null);
      const finalLng =
        typeof res.location?.lng === 'number' ? res.location.lng : (coords?.lng ?? null);
      const finalSource = coords?.source ?? 'manual';

      persistLocalAddress(finalAddress, { lat: finalLat, lng: finalLng, source: finalSource });
      api.restaurants().then(setRestaurants).catch(() => undefined);
      api
        .providers()
        .then(next => {
          setProviders(next);
          setProvidersLoaded(true);
        })
        .catch(() => undefined);
      setMarketplaceRefreshKey(k => k + 1);
      setShowcaseRefreshKey(k => k + 1);
      if (meituanLoggedInRef.current) {
        setMarketplaceForceRefreshNonce(n => n + 1);
        setPendingMarketplaceLiveRefresh(true);
      }
      return {
        ok: res.ok,
        resolved: res.resolved,
        warning: res.warning,
      };
    },
    [persistLocalAddress],
  );

  const removeRecentAddress = (value: string) => {
    const next = recentAddresses.filter(entry => entry.address !== value);
    recentAddressesRef.current = next;
    setRecentAddresses(next);
    localStorage.setItem(`linxiaodai:recent-addresses:${user.id}`, JSON.stringify(next));
  };

  // Centralized Meituan bridge openers
  const openRealMeituan = useCallback(
    async (target: MeituanOpenTarget) => {
      if (!meituanLoggedInRef.current) {
        showToast('请先连接美团账号');
        openMeituanAuthModal();
        return;
      }
      try {
        const res = await api.meituanOpenCheckout(target);
        syncMeituanState(res.loggedIn);
        if (!res.loggedIn) {
          showToast('美团登录状态已过期，请重新连一下');
          openMeituanAuthModal();
          return;
        }
        if (!res.opened && res.url) {
          window.open(res.url, '_blank', 'noopener,noreferrer');
          showToast(res.message || '已在新标签页打开美团页面，付款后点「同步美团」即可追踪');
          return;
        }
        showToast('已打开美团页面，付款后点「同步美团」即可追踪进度');
      } catch (error) {
        const msg = error instanceof Error ? error.message : '打开美团页面失败';
        showToast(msg);
        api
          .meituanStatus()
          .then(s => syncMeituanState(s.loggedIn, { sessionExpired: s.sessionExpired }))
          .catch(() => undefined);
        throw error;
      }
    },
    [openMeituanAuthModal, showToast, syncMeituanState],
  );

  // Safe last-mile handoff to Meituan store page — strictly NEVER auto-pays!
  const handoffCartToMeituan = useCallback(
    async (
      restaurantId: string,
      lines: CartItem[],
    ): Promise<MeituanCartHandoffResponse | undefined> => {
      if (!meituanLoggedInRef.current) {
        showToast('请先连接美团账号');
        openMeituanAuthModal();
        return undefined;
      }
      try {
        const payloadItems = lines.map(line => ({
          name: line.menuItem.name,
          quantity: line.quantity,
          ...(line.selectedSpec ? { selectedSpec: line.selectedSpec } : {}),
          price: line.unitPrice ?? line.menuItem.price,
        }));
        const res = await api.meituanCartHandoff(restaurantId, payloadItems);
        if (res.opened) {
          showToast(
            res.message || '已打开美团门店并为你带入菜品，请核对神券红包后手动付款',
          );
        } else {
          openMeituanAuthModal({
            initialTab: 'live',
            initialVerifyUrl: res.url || '',
          });
          showToast(
            res.message || '已在站内打开美团门店页，请核对菜品与优惠后手动付款',
          );
        }
        return res;
      } catch (error) {
        const msg = error instanceof Error ? error.message : '带入美团购物车失败，请稍后重试';
        showToast(msg);
        api
          .meituanStatus()
          .then(s => syncMeituanState(s.loggedIn, { sessionExpired: s.sessionExpired }))
          .catch(() => undefined);
        throw error;
      }
    },
    [openMeituanAuthModal, showToast, syncMeituanState],
  );

  // Never dump users into a disconnected tab or scary start.bat toast — open in-app live verify instead!
  const openMeituanVerify = useCallback(
    async (url?: string) => {
      try {
        const res = await api.meituanOpenVerify(url || '');
        syncMeituanState(res.loggedIn);
        if (!res.opened) {
          openMeituanAuthModal({
            initialTab: 'live',
            initialVerifyUrl: res.url || url || '',
          });
          showToast('正在站内打开美团安全验证，完成后点检查即可');
          return;
        }
        showToast(res.message || '已打开美团安全验证，完成后点刷新即可恢复');
      } catch {
        openMeituanAuthModal({
          initialTab: 'live',
          initialVerifyUrl: url || '',
        });
        showToast('正在站内打开美团安全验证，完成后点检查即可');
      }
    },
    [openMeituanAuthModal, showToast, syncMeituanState],
  );

  const refreshConversations = () =>
    api
      .conversations()
      .then(setConversations)
      .catch(() => undefined);

  const refreshOrders = async (manual = false, opts?: { initial?: boolean }) => {
    if (!manual) {
      if (!opts?.initial && typeof document !== 'undefined' && document.hidden) return;
      if (ordersPollInFlightRef.current) return;
    }
    ordersPollInFlightRef.current = true;
    if (manual) setIsRefreshingOrders(true);
    try {
      setOrders(await api.orders());
      setOrdersSyncError('');
      if (manual) showToast('已同步最新订单与配送进度');
    } catch {
      setOrdersSyncError('配送进度暂时没有同步成功，现有信息已为你保留。');
      if (manual) showToast('同步失败，请检查网络后重试');
    } finally {
      ordersPollInFlightRef.current = false;
      if (manual) setIsRefreshingOrders(false);
      if (opts?.initial) {
        setIsOrdersInitialLoading(false);
        setOrdersInitialized(true);
      }
    }
  };

  const syncMeituanOrders = async (opts: { fromCart?: boolean } = {}) => {
    if (!meituanLoggedInRef.current) {
      openMeituanAuthModal();
      showToast('请先连接美团账号，再同步订单');
      return;
    }
    setIsSyncingMeituan(true);
    setMeituanOrdersSyncError('');
    try {
      const res = await api.meituanSyncOrders();
      setOrders(res.orders);
      prevCompletedOrderCountRef.current = res.orders.filter(
        order => order.status === 'completed',
      ).length;
      if (res.sessionExpired) {
        handleMeituanSessionExpired(res.syncWarning || '美团登录已过期，请重新连接');
      }
      if (res.needsVerification) {
        setOrdersVerifyState({ needed: true, url: res.verifyUrl || '' });
      } else {
        setOrdersVerifyState({ needed: false, url: '' });
      }
      if (res.syncWarning) {
        setMeituanOrdersSyncError(res.syncWarning);
      }

      // 同步订单后同步刷新口味档案、护照与周报
      void refreshTasteData(false);

      if (opts.fromCart) {
        if (res.syncedCount > 0) {
          openDrawer('orders');
          showToast(
            cart.length > 0
              ? `已同步 ${res.syncedCount} 笔美团订单 · 如已完成下单可按需清空购物袋`
              : `已同步 ${res.syncedCount} 笔美团订单`,
          );
        } else {
          showToast(res.syncWarning || '已检查美团订单，暂无新美团订单');
        }
      } else {
        showToast(
          res.syncedCount > 0
            ? `已从美团同步 ${res.syncedCount} 笔订单`
            : res.syncWarning || '已检查美团订单，暂无新订单',
        );
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : '同步美团订单失败，请稍后重试';
      setMeituanOrdersSyncError(msg);
      showToast(msg);
      api
        .meituanStatus()
        .then(s => {
          syncMeituanState(s.loggedIn, { sessionExpired: s.sessionExpired });
          if (s.needsVerification) {
            setOrdersVerifyState({ needed: true, url: s.verifyUrl || '' });
          }
        })
        .catch(() => undefined);
      if (opts.fromCart) {
        throw error;
      }
    } finally {
      setIsSyncingMeituan(false);
    }
  };

  const applyTastePassportUpdate = useCallback(
    (next: TastePassport) => {
      const storageKey = `linxiaodai:passport-seen:${user.id}`;
      const unlocked = next.stamps.filter(stamp => stamp.unlocked).map(stamp => stamp.cuisine);
      let seen: string[] = [];
      try {
        const stored = JSON.parse(localStorage.getItem(storageKey) || '[]');
        seen = Array.isArray(stored) ? stored.filter(value => typeof value === 'string') : [];
      } catch {
        localStorage.removeItem(storageKey);
      }
      const newlyUnlocked = unlocked.find(cuisine => !seen.includes(cuisine));
      setTastePassport(next);
      localStorage.setItem(storageKey, JSON.stringify(unlocked));
      if ((passportReadyRef.current || seen.length > 0) && newlyUnlocked) {
        showToast(`新印章解锁 · ${newlyUnlocked}！味觉护照又多了一站`);
        if (navigator.vibrate) navigator.vibrate([12, 40, 18]);
      }
      passportReadyRef.current = true;
    },
    [user.id, showToast],
  );

  const refreshTasteData = useCallback(
    async (manual = false) => {
      setTasteLoading(true);
      if (manual) setTasteLoadError(null);
      const [profileRes, passportRes, recapRes] = await Promise.allSettled([
        api.tasteProfile(),
        api.tastePassport(),
        api.weeklyTasteRecap(),
      ]);
      if (profileRes.status === 'fulfilled') setTasteProfile(profileRes.value);
      if (passportRes.status === 'fulfilled') applyTastePassportUpdate(passportRes.value);
      if (recapRes.status === 'fulfilled') setWeeklyRecap(recapRes.value);

      const allFailed =
        profileRes.status === 'rejected' &&
        passportRes.status === 'rejected' &&
        recapRes.status === 'rejected';
      if (allFailed) {
        const errMsg =
          profileRes.reason instanceof Error
            ? profileRes.reason.message
            : '口味档案暂时没能同步成功，请稍后重试';
        setTasteLoadError(errMsg);
        if (manual) showToast(errMsg);
      } else {
        setTasteLoadError(null);
        if (manual) showToast('口味档案与味觉护照已更新');
      }
      setTasteLoading(false);
    },
    [applyTastePassportUpdate, showToast],
  );

  const refreshSavedMeals = useCallback(async (opts?: { initial?: boolean }) => {
    try {
      const list = await api.savedMeals();
      setSavedMeals(list);
      setSavedMealsError(null);
    } catch (error) {
      setSavedMealsError(
        error instanceof Error ? error.message : '收藏列表加载失败，请稍后重试',
      );
    } finally {
      if (opts?.initial) {
        setIsSavedMealsInitialLoading(false);
      }
    }
  }, []);

  const handleUpdateUserPreferences = useCallback(
    async (payload: UserProfileUpdatePayload) => {
      const updated = await api.updateUserProfile(payload);
      onUserChange(updated);
      setShowcaseRefreshKey(k => k + 1);
      void refreshTasteData(false);
      showToast('口味偏好已保存，小呆推荐会立即生效');
    },
    [onUserChange, refreshTasteData, showToast],
  );

  const handleQuizProfileSaved = useCallback(() => {
    api
      .me()
      .then(onUserChange)
      .catch(() => undefined);
    setShowcaseRefreshKey(k => k + 1);
    void refreshTasteData(false);
    showToast('今日食欲签已存入你的口味档案');
  }, [onUserChange, refreshTasteData, showToast]);

  const retryConnection = async (manual = false) => {
    if (connectionRetryingRef.current) return;
    connectionRetryingRef.current = true;
    setConnectionState('checking');
    const [restaurantResult, providerResult, orderResult, meituanResult] = await Promise.allSettled([
      api.restaurants(),
      api.providers(),
      api.orders(),
      api.meituanStatus(),
    ]);
    if (restaurantResult.status === 'fulfilled') setRestaurants(restaurantResult.value);
    if (providerResult.status === 'fulfilled') setProviders(providerResult.value);
    if (orderResult.status === 'fulfilled') {
      setOrders(orderResult.value);
      setOrdersSyncError('');
    }
    if (meituanResult.status === 'fulfilled') {
      syncMeituanState(meituanResult.value.loggedIn, {
        sessionExpired: meituanResult.value.sessionExpired,
      });
      if (meituanResult.value.needsVerification) {
        setOrdersVerifyState({ needed: true, url: meituanResult.value.verifyUrl || '' });
      }
    }
    const coreSuccessCount = [restaurantResult, providerResult, orderResult].filter(
      result => result.status === 'fulfilled',
    ).length;
    const nextState =
      coreSuccessCount === 3 ? 'online' : navigator.onLine === false ? 'offline' : 'degraded';
    setConnectionState(nextState);
    connectionRetryingRef.current = false;
    if (manual) {
      showToast(
        nextState === 'online'
          ? '连接已恢复，商品与订单已经重新同步'
          : '仍未完全恢复，现有内容会继续保留',
      );
    }
  };

  useEffect(() => {
    api.restaurants().then(setRestaurants).catch(() => undefined);
    api
      .providers()
      .then(next => {
        setProviders(next);
        setProvidersLoaded(true);
      })
      .catch(() => {
        setProvidersLoaded(true);
      });
    api
      .meituanStatus()
      .then(s => {
        meituanLoggedInRef.current = s.loggedIn;
        setMeituanLoggedIn(s.loggedIn);
        if (s.sessionExpired && !s.loggedIn) {
          markMeituanSessionExpired();
        }
        if (s.needsVerification) {
          setOrdersVerifyState({ needed: true, url: s.verifyUrl || '' });
        }
        const localAddr = deliveryAddressRef.current.trim();
        const backendIsDefault = !s.location || s.location.source === 'default';
        if (!localAddr) {
          // 优先采纳后端非 default 的当前真实定位，仅当后端定位为空或为 default 时才回退 syncedAddresses[0]
          if (s.location?.address && !backendIsDefault) {
            const locSource =
              s.location.source === 'gps' ||
              s.location.source === 'manual' ||
              s.location.source === 'meituan_synced' ||
              s.location.source === 'ip'
                ? s.location.source
                : 'manual';
            persistLocalAddress(s.location.address, {
              lat: s.location.lat,
              lng: s.location.lng,
              source: locSource,
            });
          } else {
            const firstSynced = s.syncedAddresses?.[0];
            if (firstSynced?.address) {
              persistLocalAddress(firstSynced.address, {
                lat: firstSynced.lat,
                lng: firstSynced.lng,
                source: 'meituan_synced',
              });
              api
                .meituanSetLocation(
                  firstSynced.lat,
                  firstSynced.lng,
                  firstSynced.address,
                  'meituan_synced',
                )
                .catch(() => undefined);
            } else if (!ipAutoDetectedRef.current) {
              // First launch with no saved address & no Meituan synced address: auto-detect city via IP
              ipAutoDetectedRef.current = true;
              api
                .locationIp(false)
                .then(ip => {
                  if (ip.ok && ip.address && !deliveryAddressRef.current.trim()) {
                    return rememberDeliveryAddress(ip.address, {
                      lat: ip.lat,
                      lng: ip.lng,
                      source: 'ip',
                      coordType: 'gcj02',
                    }).then(() => {
                      showToast(`已为你自动定位到：${ip.address}（点顶部地址可微调）`);
                    });
                  }
                  return undefined;
                })
                .catch(() => undefined);
            }
          }
        } else if (backendIsDefault) {
          const saved = recentAddressesRef.current.find(item => item.address === localAddr);
          api
            .meituanSetLocation(
              saved?.lat ?? null,
              saved?.lng ?? null,
              localAddr,
              saved?.source ?? 'manual',
            )
            .catch(() => undefined);
        }
      })
      .catch(() => undefined);
    refreshConversations();
    void refreshOrders(false, { initial: true });
    void refreshTasteData(false);
    void refreshSavedMeals({ initial: true });
  }, []);

  // 已连美团但冷启动/登录后发现暂无可用真店时，每会话静默自动拉取一次真店，消除「连了美团仍看演示店」割裂感
  useEffect(() => {
    if (!meituanLoggedIn || !providersLoaded || autoLiveSyncTriggeredRef.current) return;
    const hasAuthorizedLiveShops = providers.some(
      provider => provider.status === 'authorized' && provider.restaurantCount > 0,
    );
    if (!hasAuthorizedLiveShops) {
      autoLiveSyncTriggeredRef.current = true;
      void refreshLiveMeituanShops({ silent: true });
    }
  }, [meituanLoggedIn, providers, providersLoaded, refreshLiveMeituanShops]);

  useEffect(() => {
    const handleOffline = () => setConnectionState('offline');
    const handleOnline = () => {
      void retryConnection(false);
    };
    const handleApiHealth = (event: Event) => {
      const detail = (event as CustomEvent<ApiHealthDetail>).detail;
      if (!detail || connectionRetryingRef.current) return;
      setConnectionState(detail.state);
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    window.addEventListener(API_HEALTH_EVENT, handleApiHealth);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener(API_HEALTH_EVENT, handleApiHealth);
    };
  }, []);

  useEffect(() => {
    if (skipNextCartPersistRef.current) {
      skipNextCartPersistRef.current = false;
      return;
    }
    try {
      localStorage.setItem(`linxiaodai:cart:${user.id}`, JSON.stringify(cart));
    } catch {
      // ignore storage quota errors
    }
  }, [cart, user.id]);

  // 同账号多标签页同步：另一个标签页修改购物车或配送地址时实时同步本地 React 状态
  useEffect(() => {
    const cartKey = `linxiaodai:cart:${user.id}`;
    const addressKey = `linxiaodai:address:${user.id}`;
    const recentAddrKey = `linxiaodai:recent-addresses:${user.id}`;

    const handleStorage = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) return;
      if (event.key === cartKey) {
        skipNextCartPersistRef.current = true;
        setCart(loadSavedCart(user.id));
        return;
      }
      if (event.key === addressKey || event.key === recentAddrKey) {
        const nextAddr = (localStorage.getItem(addressKey) || '').trim();
        const nextRecent = loadRecentAddresses(user.id);
        deliveryAddressRef.current = nextAddr;
        recentAddressesRef.current = nextRecent;
        setDeliveryAddress(nextAddr);
        setRecentAddresses(nextRecent);
        setMarketplaceRefreshKey(k => k + 1);
        setShowcaseRefreshKey(k => k + 1);
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [user.id]);

  const hasActiveOrders = orders.some(order => !['completed', 'cancelled'].includes(order.status));
  useEffect(() => {
    if (!hasActiveOrders) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshOrders(false);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [hasActiveOrders]);

  const completedOrderCount = useMemo(
    () => orders.filter(order => order.status === 'completed').length,
    [orders],
  );
  useEffect(() => {
    if (!ordersInitialized) return;
    if (prevCompletedOrderCountRef.current === null) {
      // 首屏订单加载完成后仅记录基线，避免与冷启动 refreshTasteData 重复连发
      prevCompletedOrderCountRef.current = completedOrderCount;
      return;
    }
    if (prevCompletedOrderCountRef.current !== completedOrderCount) {
      prevCompletedOrderCountRef.current = completedOrderCount;
      void refreshTasteData(false);
    }
  }, [ordersInitialized, completedOrderCount, refreshTasteData]);

  const abortInFlightChatRequests = useCallback(() => {
    chatSessionEpochRef.current += 1;
    sendAbortRef.current?.abort();
    sendAbortRef.current = null;
    setIsSending(false);
    if (blindBoxAbortRef.current) {
      blindBoxAbortRef.current.abort();
      blindBoxAbortRef.current = null;
      blindBoxReqSeqRef.current += 1;
      setIsOpeningBox(false);
    }
  }, []);

  const handleCancelSending = useCallback(() => {
    chatSessionEpochRef.current += 1;
    if (sendAbortRef.current) {
      sendAbortRef.current.abort();
      sendAbortRef.current = null;
    }
    setIsSending(false);
    showToast('已取消本次思考');
  }, [showToast]);

  const sendMessage = async (
    content: string,
    opts?: {
      replaceErrorId?: string;
      skipAppendUser?: boolean;
      overrideRequirements?: ExtractedRequirements;
    },
  ) => {
    const trimmed = content.trim();
    if (!trimmed || isSending) return;
    setActiveView('chat');
    const epoch = chatSessionEpochRef.current;
    sendAbortRef.current?.abort();
    const controller = new AbortController();
    sendAbortRef.current = controller;

    setMessages(previous => {
      const filtered = opts?.replaceErrorId
        ? previous.filter(msg => msg.id !== opts.replaceErrorId)
        : previous;
      if (opts?.skipAppendUser) return filtered;
      return [
        ...filtered,
        { id: crypto.randomUUID(), role: 'user', content: trimmed, createdAt: new Date().toISOString() },
      ];
    });
    setIsSending(true);
    try {
      const result = await api.sendMessage(trimmed, conversationIdRef.current, {
        ...(opts?.overrideRequirements ? { requirements: opts.overrideRequirements } : {}),
        signal: controller.signal,
      });
      if (controller.signal.aborted || epoch !== chatSessionEpochRef.current) return;
      setConversationId(result.conversationId);
      const assistantMessage: ChatMessage = {
        ...result.message,
        ...(result.aiEngine && !result.message.aiEngine ? { aiEngine: result.aiEngine } : {}),
        ...(result.aiModel && !result.message.aiModel ? { aiModel: result.aiModel } : {}),
        ...(result.fallbackReason !== undefined && result.message.fallbackReason === undefined
          ? { fallbackReason: result.fallbackReason }
          : {}),
      };
      setMessages(previous => [...previous, assistantMessage]);
      setRequirements(result.extractedRequirements);
      refreshConversations();
    } catch (error) {
      const isAborted =
        controller.signal.aborted ||
        epoch !== chatSessionEpochRef.current ||
        (error instanceof DOMException && error.name === 'AbortError') ||
        (error instanceof Error && error.name === 'AbortError');
      if (isAborted) return;
      const errMsg = error instanceof Error ? error.message : '消息发送失败，请稍后重试';
      setMessages(previous => [
        ...previous,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: `${errMsg}，点击右侧可重新发送这条请求。`,
          isError: true,
          retryPrompt: trimmed,
          createdAt: new Date().toISOString(),
        },
      ]);
      showToast(errMsg);
    } finally {
      if (sendAbortRef.current === controller) {
        sendAbortRef.current = null;
      }
      if (epoch === chatSessionEpochRef.current) {
        setIsSending(false);
      }
    }
  };

  const loadConversation = async (id: string) => {
    abortInFlightChatRequests();
    const loadSeq = ++convLoadSeqRef.current;
    try {
      const detail = await api.conversation(id);
      if (loadSeq !== convLoadSeqRef.current) return;
      setConversationId(id);
      setMessages(detail.messages);
      setRequirements(detail.extractedRequirements || {});
      setActiveView('chat');
    } catch {
      if (loadSeq !== convLoadSeqRef.current) return;
      showToast('读取对话失败');
    }
  };

  const startNewConversation = () => {
    convLoadSeqRef.current += 1;
    abortInFlightChatRequests();
    setConversationId(null);
    setMessages([]);
    setRequirements({});
    setActiveView('chat');
  };

  const deleteConversation = async (id: string) => {
    const isDeletingCurrent = conversationIdRef.current === id;
    if (isDeletingCurrent) {
      convLoadSeqRef.current += 1;
      abortInFlightChatRequests();
    }
    try {
      await api.deleteConversation(id);
      setConversations(prev => prev.filter(c => c.id !== id));
      if (isDeletingCurrent || conversationIdRef.current === id) {
        convLoadSeqRef.current += 1;
        abortInFlightChatRequests();
        setConversationId(null);
        setMessages([]);
        setRequirements({});
      }
      showToast('已删除该历史对话');
    } catch {
      showToast('删除对话失败，请稍后重试');
    }
  };

  const addDirectItemToCart = (
    restaurant: Restaurant,
    menuItem: MenuItem,
    specSelection?: SpecSelection,
    _sourceEl?: HTMLElement | null,
    quantity = 1,
  ) => {
    if (restaurant.isOpen === false) {
      showToast('该门店当前暂停营业，暂不支持加购');
      return;
    }
    if (menuItem.isAvailable === false) {
      showToast(`${menuItem.name} 当前已售罄`);
      return;
    }
    // 单品有必选规格且未传规格时，严禁裸加购：自动打开门店抽屉并弹出规格面板
    if (!specSelection && hasRequiredSpecs(menuItem)) {
      openShopWithSpec(restaurant, menuItem);
      return;
    }
    const addQty = Math.max(1, Math.min(20, Math.floor(Number.isFinite(quantity) ? quantity : 1)));
    const selectedSkuId = specSelection?.selectedSkuId?.trim() || '';
    const selectedSpec = specSelection?.selectedSpec?.trim() || '';
    const matchedSku = selectedSkuId
      ? menuItem.specs?.skus?.find(sku => sku.id === selectedSkuId)
      : undefined;
    if (matchedSku && matchedSku.stock === 0) {
      showToast(`${menuItem.name}${selectedSpec ? `（${selectedSpec}）` : ''} 当前已售罄`);
      return;
    }
    const rawStock =
      typeof matchedSku?.stock === 'number' && matchedSku.stock > 0
        ? matchedSku.stock
        : menuItem.stock > 0
          ? menuItem.stock
          : 20;
    const maxQty = Math.min(rawStock, 20);
    const unitPrice =
      typeof specSelection?.unitPrice === 'number' && Number.isFinite(specSelection.unitPrice)
        ? specSelection.unitPrice
        : matchedSku?.price ?? menuItem.price;
    const boxFee =
      typeof specSelection?.boxFee === 'number' && Number.isFinite(specSelection.boxFee)
        ? specSelection.boxFee
        : matchedSku?.boxFee ?? menuItem.boxFee;
    const isSameCartLine = (line: CartItem) =>
      line.menuItem.id === menuItem.id &&
      (line.selectedSkuId || '') === selectedSkuId &&
      (line.selectedSpec || '') === selectedSpec;

    const displayName = selectedSpec ? `${menuItem.name}（${selectedSpec}）` : menuItem.name;
    const previousCart = cart;
    const sameRestaurant = cart.length === 0 || cart[0].restaurant.id === restaurant.id;
    const existing = sameRestaurant ? cart.find(isSameCartLine) : undefined;
    const currentQty = existing ? existing.quantity : 0;
    if (currentQty >= maxQty) {
      showToast(`${displayName} 最多可加购 ${maxQty} 份`);
      return;
    }
    const actualAdded = Math.min(addQty, maxQty - currentQty);
    const changedRestaurant = cart.length > 0 && !sameRestaurant;
    setCart(previous => {
      const isSame = previous.length === 0 || previous[0].restaurant.id === restaurant.id;
      const base = isSame ? previous : [];
      const found = base.find(isSameCartLine);
      if (found) {
        return base.map(line =>
          isSameCartLine(line)
            ? {
                ...line,
                menuItem,
                unitPrice,
                ...(boxFee !== undefined ? { boxFee } : {}),
                quantity: Math.min(line.quantity + addQty, maxQty),
              }
            : line,
        );
      }
      const nextLine: CartItem = {
        id: crypto.randomUUID(),
        menuItem,
        restaurant,
        quantity: Math.min(addQty, maxQty),
        unitPrice,
        ...(selectedSpec ? { selectedSpec } : {}),
        ...(selectedSkuId ? { selectedSkuId } : {}),
        ...(boxFee !== undefined ? { boxFee } : {}),
      };
      return [...base, nextLine];
    });
    const qtySuffix = actualAdded > 1 ? ` ×${actualAdded}` : '';
    if (changedRestaurant) {
      showToastWithUndo(`已切换到 ${restaurant.name} 并加入 ${displayName}${qtySuffix}`, async () => {
        setCart(previousCart);
      });
    } else {
      showToast(`已加入 ${displayName}${qtySuffix}`);
    }
  };

  const addToCart = (recommendation: RecommendationResult, index = 0) => {
    const menuItem = recommendation.menuItems[index];
    if (!menuItem) return;
    addDirectItemToCart(recommendation.restaurant, menuItem);
  };

  const addComboToCart = (
    restaurant: Restaurant,
    menuItemsToAdd: MenuItem[],
    sourceEl?: HTMLElement | null,
  ) => {
    if (restaurant.isOpen === false) {
      showToast('该门店当前暂停营业，暂不支持加购');
      return;
    }
    const validItems = menuItemsToAdd.filter(item => item && item.isAvailable !== false);
    if (validItems.length === 0) {
      showToast('这套菜品暂时售罄，换一盒试试吧');
      return;
    }
    // 单品且有必选规格：拦截裸加购，自动进店弹出规格面板
    if (validItems.length === 1 && hasRequiredSpecs(validItems[0])) {
      openShopWithSpec(restaurant, validItems[0]);
      return;
    }
    if (sourceEl) {
      flyFromElement(sourceEl);
    }
    const previousCart = cart;
    const sameRestaurant = cart.length === 0 || cart[0].restaurant.id === restaurant.id;
    const changedRestaurant = cart.length > 0 && !sameRestaurant;

    setCart(previous => {
      const isSame = previous.length === 0 || previous[0].restaurant.id === restaurant.id;
      const next = isSame ? [...previous] : [];
      for (const menuItem of validItems) {
        // 多菜整套加购时自动补填第一条有效 SKU / 默认属性，绝不丢失规格
        const defaultSpec = resolveDefaultSpecSelection(menuItem);
        const skuId = defaultSpec?.selectedSkuId || '';
        const specText = defaultSpec?.selectedSpec || '';
        const matchedSku = skuId
          ? menuItem.specs?.skus?.find(sku => sku.id === skuId)
          : undefined;
        const rawStock =
          typeof matchedSku?.stock === 'number' && matchedSku.stock > 0
            ? matchedSku.stock
            : menuItem.stock > 0
              ? menuItem.stock
              : 20;
        const maxQty = Math.min(rawStock, 20);
        const unitPrice = defaultSpec?.unitPrice ?? menuItem.price;
        const boxFee = defaultSpec?.boxFee ?? menuItem.boxFee;

        const existingIndex = next.findIndex(
          line =>
            line.menuItem.id === menuItem.id &&
            (line.selectedSkuId || '') === skuId &&
            (line.selectedSpec || '') === specText,
        );
        if (existingIndex >= 0) {
          const existingLine = next[existingIndex];
          next[existingIndex] = {
            ...existingLine,
            menuItem,
            unitPrice: existingLine.unitPrice ?? unitPrice,
            ...(boxFee !== undefined ? { boxFee } : {}),
            quantity: Math.min(existingLine.quantity + 1, maxQty),
          };
        } else {
          next.push({
            id: crypto.randomUUID(),
            menuItem,
            restaurant,
            quantity: 1,
            unitPrice,
            ...(specText ? { selectedSpec: specText } : {}),
            ...(skuId ? { selectedSkuId: skuId } : {}),
            ...(boxFee !== undefined ? { boxFee } : {}),
          });
        }
      }
      return next;
    });

    if (changedRestaurant) {
      const message =
        validItems.length > 1
          ? `已切换到 ${restaurant.name} 并整套加入 ${validItems.length} 道菜品，快去购物袋看券后价！`
          : `已切换到 ${restaurant.name} 并加入 ${validItems[0].name}`;
      showToastWithUndo(message, async () => {
        setCart(previousCart);
      });
    } else if (validItems.length > 1) {
      showToast(`已整套加入 ${validItems.length} 道菜品，快去购物袋看券后价！`);
    } else {
      showToast(`已加入 ${validItems[0].name}，快去购物袋看券后价！`);
    }
  };

  const saveRecommendation = async (recommendation: RecommendationResult) => {
    try {
      const saved = await api.saveMeal(recommendation);
      setSavedMeals(previous =>
        previous.some(item => item.id === saved.id) ? previous : [saved, ...previous],
      );
      showToast('整套搭配已收藏 · 可在「收藏」一键找回');
      if (navigator.vibrate) navigator.vibrate(10);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '收藏没有保存，请重试');
    }
  };

  const unsaveMealById = async (id: string) => {
    const removed = savedMeals.find(item => item.id === id);
    if (!removed) return;
    try {
      await api.deleteSavedMeal(id);
      setSavedMeals(previous => previous.filter(item => item.id !== id));
      showToastWithUndo('已取消收藏', async () => {
        const restored = await api.updateSavedMeal(id, { restore: true });
        setSavedMeals(previous => [
          restored,
          ...previous.filter(item => item.id !== restored.id),
        ]);
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : '取消收藏失败，请稍后重试');
    }
  };

  const handleRecommendationFeedback = async (
    recommendation: RecommendationResult,
    action: 'liked' | 'disliked',
  ) => {
    try {
      await api.recommendationFeedback({
        restaurantId: recommendation.restaurant.id,
        menuItemId: recommendation.menuItems[0]?.id,
        action,
      });
      showToast(
        action === 'liked'
          ? '收到！后续会优先给你推荐这类好店'
          : '已记下，下次排序会尽量避开这一类',
      );
    } catch {
      showToast('反馈暂未保存，请稍后重试');
      throw new Error('feedback failed');
    }
  };

  const reorderSavedMeal = (saved: SavedMeal) => {
    if (!saved.restaurant || !saved.isAvailable) {
      showToast('这套搭配暂时无法完整回购');
      return;
    }
    const previousCart = cart;
    setCart(
      saved.menuItems.map(menuItem => {
        const defaultSpec = resolveDefaultSpecSelection(menuItem);
        return {
          id: crypto.randomUUID(),
          menuItem,
          restaurant: saved.restaurant!,
          quantity: 1,
          unitPrice: defaultSpec?.unitPrice ?? menuItem.price,
          ...(defaultSpec?.selectedSpec ? { selectedSpec: defaultSpec.selectedSpec } : {}),
          ...(defaultSpec?.selectedSkuId ? { selectedSkuId: defaultSpec.selectedSkuId } : {}),
          ...(defaultSpec?.boxFee !== undefined
            ? { boxFee: defaultSpec.boxFee }
            : menuItem.boxFee !== undefined
              ? { boxFee: menuItem.boxFee }
              : {}),
        };
      }),
    );
    openDrawer('cart');
    if (previousCart.length > 0) {
      showToastWithUndo(
        saved.priceChanged ? `已按当前价加入 · ¥${saved.currentTotal}` : '整套搭配已替换进购物袋',
        async () => setCart(previousCart),
      );
    } else {
      showToast(
        saved.priceChanged ? `已按当前价格加入购物袋 · ¥${saved.currentTotal}` : '整套搭配已加入购物袋',
      );
    }
  };

  const handleClearCart = () => {
    if (!cart.length) return;
    const previousCart = cart;
    setCart([]);
    showToastWithUndo('已清空购物袋', async () => {
      setCart(previousCart);
    });
  };

  const updateCartQuantity = (id: string, quantity: number) => {
    setCart(previous => {
      if (quantity <= 0) return previous.filter(line => line.id !== id);
      return previous.map(line => {
        if (line.id !== id) return line;
        const matchedSku = line.selectedSkuId
          ? line.menuItem.specs?.skus?.find(sku => sku.id === line.selectedSkuId)
          : undefined;
        if (matchedSku && matchedSku.stock === 0 && quantity > line.quantity) {
          showToast(
            `${line.menuItem.name}${line.selectedSpec ? `（${line.selectedSpec}）` : ''} 当前规格已售罄`,
          );
          return line;
        }
        const rawStock =
          typeof matchedSku?.stock === 'number' && matchedSku.stock > 0
            ? matchedSku.stock
            : line.menuItem.stock > 0
              ? line.menuItem.stock
              : 20;
        const maxQty = Math.min(rawStock, 20);
        if (quantity > maxQty) {
          showToast(
            `${line.menuItem.name}${line.selectedSpec ? `（${line.selectedSpec}）` : ''} 最多可加购 ${maxQty} 份`,
          );
        }
        return { ...line, quantity: Math.min(quantity, maxQty) };
      });
    });
  };

  // Seamlessly migrate placeholder cart items (mt_live_item_*) to full SPU items (mt_spu_*) in place
  const migrateCartItems = useCallback((replacedItemMap: Record<string, MenuItem>) => {
    if (!Object.keys(replacedItemMap).length) return;
    setCart(previous => {
      let changed = false;
      const nextLines: CartItem[] = [];
      for (const line of previous) {
        const upgraded = replacedItemMap[line.menuItem.id];
        if (!upgraded) {
          nextLines.push(line);
          continue;
        }
        changed = true;
        const maxQty = Math.min(upgraded.stock > 0 ? upgraded.stock : 20, 20);
        const skuKey = line.selectedSkuId || '';
        const specKey = line.selectedSpec || '';
        const existingIdx = nextLines.findIndex(
          item =>
            item.menuItem.id === upgraded.id &&
            (item.selectedSkuId || '') === skuKey &&
            (item.selectedSpec || '') === specKey,
        );
        if (existingIdx >= 0) {
          nextLines[existingIdx] = {
            ...nextLines[existingIdx],
            menuItem: upgraded,
            quantity: Math.min(nextLines[existingIdx].quantity + line.quantity, maxQty),
          };
        } else {
          nextLines.push({
            ...line,
            menuItem: upgraded,
            unitPrice: line.unitPrice ?? upgraded.price,
            boxFee: line.boxFee ?? upgraded.boxFee,
            quantity: Math.min(line.quantity, maxQty),
          });
        }
      }
      return changed ? nextLines : previous;
    });
  }, []);

  const openBlindBox = async (overrideRequirements?: ExtractedRequirements) => {
    if (isOpeningBox) return;
    const effectiveReqs = overrideRequirements ?? requirements;
    const epoch = chatSessionEpochRef.current;
    blindBoxAbortRef.current?.abort();
    const controller = new AbortController();
    blindBoxAbortRef.current = controller;
    const reqSeq = ++blindBoxReqSeqRef.current;
    setBlindBoxLastReqs(effectiveReqs);
    setBlindBoxStageError('');
    setBlindBoxStageOpen(true);
    setIsOpeningBox(true);
    try {
      const result = await api.blindBox(effectiveReqs, conversationIdRef.current, controller.signal);
      if (
        controller.signal.aborted ||
        reqSeq !== blindBoxReqSeqRef.current ||
        epoch !== chatSessionEpochRef.current
      ) {
        return;
      }
      setBlindBoxStageResult(result);
      setRequirements(effectiveReqs);
      if (result.conversationId) setConversationId(result.conversationId);
      setMessages(previous => [
        ...previous,
        {
          id: result.messageId || crypto.randomUUID(),
          role: 'assistant',
          content: `盲盒已打开：今天试试 ${result.recommendation.restaurant.name}。${result.recommendation.reason}`,
          recommendations: [result.recommendation],
          blindBoxId: result.boxId,
          createdAt: new Date().toISOString(),
        },
      ]);
      refreshConversations();
    } catch (error) {
      if (
        controller.signal.aborted ||
        reqSeq !== blindBoxReqSeqRef.current ||
        epoch !== chatSessionEpochRef.current
      ) {
        return;
      }
      const errMsg = error instanceof Error ? error.message : '盲盒暂时打不开';
      setBlindBoxStageError(errMsg);
      showToast(errMsg);
    } finally {
      if (blindBoxAbortRef.current === controller) {
        blindBoxAbortRef.current = null;
      }
      if (reqSeq === blindBoxReqSeqRef.current) {
        setIsOpeningBox(false);
      }
    }
  };

  const rerollBlindBox = async () => {
    if (isOpeningBox || blindBoxRerollBusyRef.current) return;
    blindBoxRerollBusyRef.current = true;
    try {
      const prevBoxId = blindBoxStageResult?.boxId;
      if (prevBoxId) {
        await api.blindBoxFeedback(prevBoxId, 'reopened').catch(() => undefined);
      }
      await openBlindBox(blindBoxLastReqs ?? requirements);
    } finally {
      blindBoxRerollBusyRef.current = false;
    }
  };

  const handleRerollWithHint = async (hint: BlindBoxRerollHint) => {
    if (isOpeningBox || blindBoxRerollBusyRef.current) return;
    blindBoxRerollBusyRef.current = true;
    try {
      const prevResult = blindBoxStageResult;
      const prevRec = prevResult?.recommendation;
      if (prevResult?.boxId) {
        await api.blindBoxFeedback(prevResult.boxId, 'reopened').catch(() => undefined);
      }

      const base: ExtractedRequirements = { ...(blindBoxLastReqs ?? requirements) };
      const nextReqs: ExtractedRequirements = {
        ...base,
        ...(base.budget ? { budget: { ...base.budget } } : {}),
        ...(base.cuisines ? { cuisines: [...base.cuisines] } : {}),
        ...(base.mustAvoid ? { mustAvoid: [...base.mustAvoid] } : {}),
      };

      const notes: string[] = [];
      if (base.additionalNotes?.trim()) notes.push(base.additionalNotes.trim());

      if (hint.cheaper) {
        const prevPrice =
          prevRec?.pricing?.estimatedAfterCoupon ??
          prevRec?.pricing?.estimatedPayable ??
          prevRec?.totalPrice;
        const baseBudgetMax =
          typeof base.budget?.max === 'number' && base.budget.max > 0 ? base.budget.max : null;
        const loweredFromBudget =
          baseBudgetMax !== null ? Math.max(20, Math.floor(baseBudgetMax * 0.8)) : null;
        const loweredFromPrev =
          typeof prevPrice === 'number' && Number.isFinite(prevPrice) && prevPrice > 0
            ? Math.max(20, Math.floor(prevPrice - 5))
            : null;
        const targetMax =
          loweredFromBudget !== null && loweredFromPrev !== null
            ? Math.max(20, Math.min(loweredFromBudget, loweredFromPrev))
            : Math.max(20, loweredFromPrev ?? loweredFromBudget ?? 25);
        nextReqs.budget = {
          min: Math.min(base.budget?.min ?? 0, targetMax),
          max: targetMax,
        };
        nextReqs.sortBy = 'value';
        notes.push(`预算更便宜，不超过 ¥${targetMax}`);
      }

      if (hint.changeCuisine) {
        const avoidSet = new Set<string>(nextReqs.mustAvoid || []);
        const prevShopName = prevRec?.restaurant?.name?.trim();
        if (prevShopName) {
          avoidSet.add(prevShopName);
        }
        const genericCats = new Set(['主食', '美食', '外卖', '快餐', '小吃', '热销', '推荐']);
        const prevCats = (prevRec?.restaurant?.categories || [])
          .map(c => c.trim())
          .filter(c => c && !genericCats.has(c));
        for (const cat of prevCats.slice(0, 2)) {
          avoidSet.add(cat);
        }
        const primaryCat = prevRec?.menuItems?.[0]?.category?.trim();
        if (prevCats.length === 0 && primaryCat && !genericCats.has(primaryCat)) {
          avoidSet.add(primaryCat);
        }
        nextReqs.mustAvoid = Array.from(avoidSet);
        if (nextReqs.cuisines?.length) {
          const filteredCuisines = nextReqs.cuisines.filter(c => !avoidSet.has(c));
          if (filteredCuisines.length > 0) {
            nextReqs.cuisines = filteredCuisines;
          } else {
            delete nextReqs.cuisines;
          }
        }
        notes.push('换个品类和门店口味');
      }

      if (hint.fastOnly) {
        const prevTime = prevRec?.estimatedDeliveryTime;
        const targetLimit =
          typeof prevTime === 'number' && prevTime > 20 && prevTime <= 35
            ? Math.min(30, Math.max(20, prevTime - 5))
            : 30;
        nextReqs.deliveryTimeLimit = Math.min(base.deliveryTimeLimit ?? 30, targetLimit);
        nextReqs.sortBy = 'speed';
        notes.push('30分钟内更快送达');
      }

      if (notes.length > 0) {
        nextReqs.additionalNotes = Array.from(new Set(notes)).join('；');
      }

      await openBlindBox(nextReqs);
    } finally {
      blindBoxRerollBusyRef.current = false;
    }
  };

  const sendBlindBoxFeedback = async (
    boxId: string,
    action: 'liked' | 'disliked' | 'reopened' | 'platform_opened',
  ) => {
    try {
      await api.blindBoxFeedback(boxId, action);
      if (action === 'liked') showToast('收到，下次继续按这个方向为你挑');
      if (action === 'disliked') showToast('已记下，正在为你换一盒新口味');
    } catch {
      showToast('反馈暂未保存，请稍后重试。');
    }
  };

  const createOrder = async (
    checkoutItems: CartItem[],
    addressOverride?: string,
    noteOverride?: string,
    useCoupon = true,
  ): Promise<Order> => {
    const address = (addressOverride ?? deliveryAddress).trim();
    const noteText = (noteOverride ?? orderNote).trim();
    if (!address) throw new Error('请先填写配送地址');
    setIsCreatingOrder(true);
    try {
      const order = await api.createOrder(checkoutItems, address, noteText, useCoupon);
      const existingSaved = recentAddressesRef.current.find(entry => entry.address === address);
      if (existingSaved) {
        persistLocalAddress(address, {
          lat: existingSaved.lat,
          lng: existingSaved.lng,
          source: existingSaved.source,
        });
      } else {
        void rememberDeliveryAddress(address, { lat: null, lng: null, source: 'manual' }).catch(
          () => undefined,
        );
      }
      setCart([]);
      setOrders(previous => [order, ...previous.filter(item => item.id !== order.id)]);
      openDrawer('orders');
      setOrderNote('');
      showToast('订单已创建，点灵动岛或立即支付即可体验实时追踪');
      return order;
    } finally {
      setIsCreatingOrder(false);
    }
  };

  const updateOrder = async (id: string, action: 'pay' | 'cancel') => {
    setBusyOrderId(id);
    try {
      const updated = action === 'pay' ? await api.payOrder(id) : await api.cancelOrder(id);
      setOrders(previous => previous.map(order => (order.id === id ? updated : order)));
      showToast(action === 'pay' ? '支付完成，顶部灵动岛已开启实时骑手追踪' : '订单已取消');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '订单操作失败');
    } finally {
      setBusyOrderId(null);
    }
  };

  const reorderOrder = async (id: string) => {
    setBusyOrderId(id);
    try {
      const preview = await api.reorderPreview(id);
      if (!preview.canReorder || !preview.restaurant || !preview.items.length) {
        showToast(preview.notice);
        return;
      }
      setCart(
        preview.items.map(line => ({
          id: crypto.randomUUID(),
          menuItem: line.menuItem,
          restaurant: preview.restaurant!,
          quantity: line.quantity,
          unitPrice: line.currentPrice ?? line.menuItem.price,
          ...(line.selectedSpec ? { selectedSpec: line.selectedSpec } : {}),
          ...(line.selectedSkuId ? { selectedSkuId: line.selectedSkuId } : {}),
          ...(line.boxFee !== undefined
            ? { boxFee: line.boxFee }
            : line.menuItem.boxFee !== undefined
              ? { boxFee: line.menuItem.boxFee }
              : {}),
        })),
      );
      openDrawer('cart');
      const unavailable = preview.unavailableItems.length
        ? ` · ${preview.unavailableItems.length} 项暂未加入`
        : '';
      const adjusted = preview.quantityAdjustments.length
        ? ` · ${preview.quantityAdjustments.length} 项按库存调整`
        : '';
      const price =
        preview.priceChanged && !preview.notice.includes('价格') ? ' · 商品价格已更新' : '';
      const delivery = preview.deliveryFeeChanged ? ' · 配送费已更新' : '';
      showToast(`${preview.notice}${unavailable}${adjusted}${price}${delivery}`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '复购检查失败，请稍后重试');
    } finally {
      setBusyOrderId(null);
    }
  };

  const applyCheckoutQuote = (quote: CheckoutQuote) => {
    if (!quote.restaurant || !quote.items.length) return;
    setCart(previous =>
      quote.items.map((line, index) => {
        const matched =
          previous.find(
            item =>
              item.menuItem.id === line.menuItem.id &&
              (line.selectedSkuId ? item.selectedSkuId === line.selectedSkuId : true) &&
              (line.selectedSpec ? item.selectedSpec === line.selectedSpec : true),
          ) || previous[index];
        return {
          id: matched?.id || crypto.randomUUID(),
          menuItem: line.menuItem,
          restaurant: quote.restaurant!,
          quantity: line.quantity,
          unitPrice: line.currentPrice ?? matched?.unitPrice ?? line.menuItem.price,
          selectedSpec: line.selectedSpec ?? matched?.selectedSpec,
          selectedSkuId: line.selectedSkuId ?? matched?.selectedSkuId,
          boxFee: line.boxFee ?? matched?.boxFee ?? line.menuItem.boxFee,
        };
      }),
    );
    showToast('购物袋已按当前价格与库存更新');
  };

  const saveReflection = async (id: string, mood: MealMood, tags: TasteTag[], note: string) => {
    const result = await api.saveMealReflection(id, mood, tags, note);
    setOrders(previous => previous.map(order => (order.id === id ? result.order : order)));
    setTasteProfile(result.tasteProfile);
    void refreshTasteData(false);
    showToast(`回味已收好 · 你的味觉等级是 Lv.${result.tasteProfile.level}`);
  };

  const handleUseDiningRoomWinner = async (candidate: DiningRoomCandidate) => {
    setDiningRoomOpen(false);
    setActiveView('chat');
    const isRealShop =
      candidate.dataStatus === 'synced' || candidate.restaurant.sourceType === 'live_real';
    const rec: RecommendationResult = {
      restaurant: candidate.restaurant,
      menuItems: candidate.menuItems,
      totalPrice: candidate.totalPrice,
      deliveryFee: candidate.deliveryFee,
      estimatedDeliveryTime: candidate.estimatedDeliveryTime,
      reason: candidate.reason,
      score: 100,
      heatScore: 0,
      dataStatus: candidate.dataStatus ?? (isRealShop ? 'synced' : 'demo'),
      syncedAt: candidate.syncedAt ?? null,
      ...(candidate.pricing ? { pricing: candidate.pricing } : {}),
      ...(candidate.freshness ? { freshness: candidate.freshness } : {}),
      provider: candidate.provider ?? {
        key: isRealShop ? 'meituan' : 'group',
        name: isRealShop ? '美团外卖' : '饭搭子共识',
        orderUrl: null,
      },
    };
    const content = `饭搭子们选中了 ${candidate.restaurant.name}。${candidate.reason}`;
    try {
      const saved = await api.appendChatPick({
        conversationId,
        title: `饭局 · ${candidate.restaurant.name}`,
        content,
        recommendation: rec,
      });
      setConversationId(saved.conversationId);
      setMessages(previous => [...previous, saved.message]);
      refreshConversations();
    } catch {
      setMessages(previous => [
        ...previous,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          content,
          recommendations: [rec],
          createdAt: new Date().toISOString(),
        },
      ]);
    }
  };

  const activeOrders = orders.filter(order => !['completed', 'cancelled'].includes(order.status));
  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  const cartSubtotal = cart.reduce(
    (sum, item) => sum + (item.unitPrice ?? item.menuItem.price) * item.quantity,
    0,
  );

  const availableShopIds = useMemo(
    () => new Set(restaurants.map(restaurant => restaurant.id)),
    [restaurants],
  );

  // 合并用户长期过敏原与忌口食材词表（去重去空），透传给门店菜单做安全标红提醒
  const userAvoidTerms = useMemo(() => {
    const raw = [
      ...(user.preferences?.allergies ?? []),
      ...(user.preferences?.dislikedIngredients ?? []),
    ];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const term of raw) {
      const trimmed = String(term || '').trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
    }
    return out;
  }, [user.preferences?.allergies, user.preferences?.dislikedIngredients]);

  const hasLiveRealShops = useMemo(
    () =>
      restaurants.some(r => r.sourceType === 'live_real') ||
      providers.some(p => p.status === 'authorized' && p.restaurantCount > 0),
    [restaurants, providers],
  );
  const filterOutDemoForHome = Boolean(meituanLoggedIn && hasLiveRealShops);

  // 严格区分真实美团订单与站内演示单，防止演示单在已连美团真店时污染首页
  const isRealMeituanOrder = useCallback((order: Order): boolean => {
    if (order.isDemoOrder === true) return false;
    if (order.isRealMeituan === true || order.fulfillment?.isRealMeituan === true) return true;
    if (order.isRealMeituan === false || order.fulfillment?.isRealMeituan === false) return false;
    if (order.restaurantName.includes('演示') || order.fulfillment?.mode === 'demo') return false;
    return Boolean(
      order.fulfillment?.isRealOrder ||
        order.fulfillment?.fulfillmentOrigin === 'synced_meituan',
    );
  }, []);

  // 筛选最近 24 小时内已完成且尚未写过餐后回味的最近一单，用于首页 3 秒打卡提醒
  const pendingReflectionOrder = useMemo<PendingReflectionPrompt | null>(() => {
    const now = Date.now();
    const twentyFourHoursMs = 24 * 60 * 60 * 1000;
    const candidates = orders.filter(order => {
      if (order.status !== 'completed') return false;
      if (meituanLoggedIn && (order.isDemoOrder || order.restaurantName.includes('演示'))) {
        return false;
      }
      if (filterOutDemoForHome && !isRealMeituanOrder(order)) return false;
      const hasReflection =
        Boolean(order.reflection) ||
        Boolean((order as Order & { hasReflection?: boolean }).hasReflection);
      if (hasReflection) return false;
      const ts = Date.parse(order.updatedAt || order.createdAt || '');
      if (!Number.isFinite(ts)) return false;
      const age = now - ts;
      return age <= twentyFourHoursMs && age >= -5 * 60 * 1000;
    });
    if (candidates.length === 0) return null;
    candidates.sort(
      (a, b) =>
        Date.parse(b.updatedAt || b.createdAt || '') -
        Date.parse(a.updatedAt || a.createdAt || ''),
    );
    const latest = candidates[0];
    const firstItemTitle = latest.items?.[0]?.name?.trim();
    return {
      id: latest.id,
      restaurantName: latest.restaurantName,
      ...(firstItemTitle ? { itemTitle: firstItemTitle } : {}),
    };
  }, [orders, meituanLoggedIn, filterOutDemoForHome, isRealMeituanOrder]);

  // 始终指向最新复购动作的 Ref，保证 lastFavoriteMeal memo 引用稳定且绝无闭包过期
  const quickReorderActionsRef = useRef({
    reorderSavedMeal,
    reorderOrder,
    openShop,
    openRealMeituan,
  });
  quickReorderActionsRef.current = {
    reorderSavedMeal,
    reorderOrder,
    openShop,
    openRealMeituan,
  };

  // 从收藏首条或最近已完成单构造「老规矩再来一单」一键复购快捷入口
  const lastFavoriteMeal = useMemo<LastFavoriteMealShortcut | null>(() => {
    const eligibleSavedMeals = savedMeals.filter(item => {
      if (!item.restaurant) return false;
      if (
        meituanLoggedIn &&
        (item.restaurant.sourceType === 'demo' || item.restaurant.name.includes('演示'))
      ) {
        return false;
      }
      if (filterOutDemoForHome && item.restaurant.sourceType !== 'live_real') {
        return false;
      }
      return true;
    });
    const primarySaved =
      eligibleSavedMeals.find(item => item.restaurant && item.isAvailable) ??
      (eligibleSavedMeals[0]?.restaurant ? eligibleSavedMeals[0] : null);
    if (primarySaved && primarySaved.restaurant) {
      return {
        title:
          primarySaved.title?.trim() ||
          primarySaved.menuItems[0]?.name ||
          primarySaved.restaurant.name,
        restaurantName: primarySaved.restaurant.name,
        onReorder: () => quickReorderActionsRef.current.reorderSavedMeal(primarySaved),
      };
    }

    const latestCompleted = orders.find(order => {
      if (order.status !== 'completed') return false;
      if (meituanLoggedIn && (order.isDemoOrder || order.restaurantName.includes('演示'))) {
        return false;
      }
      if (filterOutDemoForHome && !isRealMeituanOrder(order)) return false;
      return true;
    });
    if (latestCompleted) {
      const firstItem = latestCompleted.items?.[0]?.name?.trim();
      const isReal = isRealMeituanOrder(latestCompleted);
      return {
        title: firstItem || latestCompleted.restaurantName,
        restaurantName: latestCompleted.restaurantName,
        onReorder: () => {
          if (
            isReal &&
            latestCompleted.restaurantId &&
            availableShopIds.has(latestCompleted.restaurantId)
          ) {
            quickReorderActionsRef.current.openShop(
              latestCompleted.restaurantId,
              latestCompleted.restaurantName,
            );
          } else if (isReal) {
            void quickReorderActionsRef.current.openRealMeituan({
              orderId: latestCompleted.id,
              restaurantId: latestCompleted.restaurantId,
              url: latestCompleted.fulfillment?.trackingUrl || undefined,
            });
          } else {
            void quickReorderActionsRef.current.reorderOrder(latestCompleted.id);
          }
        },
      };
    }
    return null;
  }, [savedMeals, orders, availableShopIds, meituanLoggedIn, filterOutDemoForHome, isRealMeituanOrder]);

  const handleOpenPendingReflection = useCallback(
    (orderId: string) => {
      const target = orders.find(order => order.id === orderId) ?? null;
      if (target) {
        setReflectionModalOrder(target);
      } else {
        openDrawer('orders');
      }
    },
    [orders],
  );

  const handleOpenShopById = useCallback(
    (restaurantId: string) => {
      const matched = restaurants.find(r => r.id === restaurantId);
      openShop(restaurantId, matched?.name || '');
    },
    [restaurants],
  );

  const activeConversationTitle = useMemo(
    () => conversations.find(c => c.id === conversationId)?.title,
    [conversations, conversationId],
  );

  const activeShopRestaurant = activeShop
    ? restaurants.find(r => r.id === activeShop.id) ?? null
    : null;

  const drawerMeta = activeShop
    ? {
        title: activeShop.name || activeShopRestaurant?.name || '门店全菜单',
        subtitle: activeShopRestaurant
          ? `门店全菜单 · 约 ${activeShopRestaurant.avgDeliveryTime} 分钟 · 起送 ¥${formatMoney(activeShopRestaurant.minOrderAmount)} · ${
              activeShopRestaurant.deliveryFee === 0
                ? '免配送费'
                : `配送 ¥${formatMoney(activeShopRestaurant.deliveryFee)}`
            }`
          : '门店全菜单 · 实时同步',
      }
    : activeDrawer === 'cart'
      ? { title: '购物袋与结算', subtitle: '提交前会实时核价与验库存' }
      : activeDrawer === 'orders'
        ? { title: '订单与配送', subtitle: '实时同步配送进度与历史订单' }
        : { title: '美团与 AI 控制台', subtitle: '管理附近真店、神券同步与 AI 大脑引擎' };

  return (
    <div className="canvas-dot-grid flex h-dvh w-full overflow-hidden">
      <a className="skip-link" href="#main-content">
        跳到主要内容
      </a>

      <Sidebar
        user={user}
        activeView={activeView}
        onChangeView={nextView => {
          if (nextView === 'marketplace') {
            setMarketplaceInitialCouponSprint(false);
          }
          setActiveView(nextView);
        }}
        conversations={conversations}
        activeConversationId={conversationId}
        savedCount={savedMeals.length}
        deliveryAddress={deliveryAddress}
        meituanLoggedIn={meituanLoggedIn}
        onSelectConversation={loadConversation}
        onDeleteConversation={deleteConversation}
        onNewConversation={startNewConversation}
        onOpenDiningRoom={() => setDiningRoomOpen(true)}
        onOpenAddress={() => setIsAddressDialogOpen(true)}
        onOpenMeituanBridge={() => openMeituanAuthModal()}
        onOpenGuide={() => setGuideOpen(true)}
        onLogout={onLogout}
        mobileOpen={isMobileSidebarOpen}
        onCloseMobile={() => setIsMobileSidebarOpen(false)}
      />

      <div className="flex min-w-0 w-full flex-1 flex-col">
        <TopBar
          activeView={activeView}
          deliveryAddress={deliveryAddress}
          cartCount={cartCount}
          cartSubtotal={cartSubtotal}
          activeOrders={activeOrders}
          connectionState={connectionState}
          meituanLoggedIn={meituanLoggedIn}
          busyOrderId={busyOrderId}
          onOpenMobileSidebar={() => setIsMobileSidebarOpen(true)}
          onOpenAddress={() => setIsAddressDialogOpen(true)}
          onRetryConnection={() => retryConnection(true)}
          onOpenDrawer={openDrawer}
          onOpenMeituanAuth={() => openMeituanAuthModal()}
          onOpenGuide={() => setGuideOpen(true)}
          showGuideDot={!guideSeen}
          onPayOrder={id => updateOrder(id, 'pay')}
          onOpenRealMeituan={openRealMeituan}
        />

        {/* Global Dismissible Meituan Session-Expired Recovery Banner */}
        <CollapsePresence
          show={meituanSessionExpired && !meituanLoggedIn && !sessionBannerDismissed}
          className="shrink-0"
        >
          <div
            role="status"
            aria-live="polite"
            className="border-b border-orange-200/80 bg-orange-50/95 px-4 py-2 text-xs text-orange-950 sm:px-6"
          >
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 font-medium">
                <AlertTriangle size={14} aria-hidden="true" className="shrink-0 text-orange-700" />
                <span>{sessionExpiredReason || '美团登录状态已过期，当前暂时展示演示门店'}</span>
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => openMeituanAuthModal()}
                  className="pressable inline-flex min-h-[30px] items-center rounded-full bg-orange-700 px-3 py-1 font-bold text-white transition-colors hover:bg-orange-800"
                >
                  重新连一下
                </button>
                <button
                  type="button"
                  aria-label="暂时关闭美团过期提醒"
                  onClick={() => setSessionBannerDismissed(true)}
                  className="hit-expand pressable flex h-7 w-7 items-center justify-center rounded-full text-orange-800 transition-colors hover:bg-orange-100"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </CollapsePresence>

        <main
          id="main-content"
          tabIndex={-1}
          className="flex min-h-0 w-full flex-1 flex-col outline-none pb-[calc(5rem+env(safe-area-inset-bottom,0px))] lg:pb-0"
        >
          <SectionErrorBoundary
            resetKey={activeView}
            title="当前页面模块开了点小差"
            description="你的对话记录与购物袋都已安全保留，点击重试或切换左侧导航即可继续使用。"
            className="m-4 sm:m-6"
          >
            <motion.div
              key={activeView}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={VIEW_TRANSITION}
              className="flex min-h-0 w-full flex-1 flex-col"
            >
              {activeView === 'chat' && (
                <ChatView
                  messages={messages}
                  requirements={requirements}
                  restaurantCount={restaurants.length}
                  deliveryAddress={deliveryAddress}
                  meituanLoggedIn={meituanLoggedIn}
                  savedMeals={savedMeals}
                  tasteProfile={tasteProfile}
                  userPreferences={user.preferences}
                  isSending={isSending}
                  isOpeningBox={isOpeningBox}
                  isOffline={connectionState === 'offline'}
                  conversationTitle={activeConversationTitle}
                  showcaseRefreshKey={showcaseRefreshKey}
                  isRefreshingLiveShops={isRefreshingLiveShops}
                  pendingReflectionOrder={pendingReflectionOrder}
                  lastFavoriteMeal={lastFavoriteMeal}
                  onReturnHome={startNewConversation}
                  onNewConversation={startNewConversation}
                  onCancelSending={handleCancelSending}
                  onRefreshLiveShops={() => refreshLiveMeituanShops({ silent: false })}
                  onOpenPendingReflection={handleOpenPendingReflection}
                  onOpenCart={() => openDrawer('cart')}
                  onOpenAddress={() => setIsAddressDialogOpen(true)}
                  onOpenQuiz={() => setQuizOpen(true)}
                  onOpenMarketplace={() => {
                    setMarketplaceInitialCouponSprint(false);
                    setActiveView('marketplace');
                  }}
                  onOpenDiningRoom={() => setDiningRoomOpen(true)}
                  onOpenMeituanBridge={() => openMeituanAuthModal()}
                  onOpenAiSettings={() => openDrawer('decision')}
                  onClearRequirements={() => {
                    setRequirements({});
                    if (conversationId) {
                      void api
                        .clearConversationRequirements(conversationId)
                        .then(() => showToast('已清空当前筛选条件'))
                        .catch(error =>
                          showToast(
                            error instanceof Error ? error.message : '清空条件同步失败，请稍后重试',
                          ),
                        );
                    } else {
                      showToast('已清空当前筛选条件');
                    }
                  }}
                  onSend={(msg, overrideRequirements) =>
                    void sendMessage(msg, { overrideRequirements })
                  }
                  onRetryMessage={(errorId, prompt) =>
                    void sendMessage(prompt, { replaceErrorId: errorId, skipAppendUser: true })
                  }
                  onBlindBox={openBlindBox}
                  onAddToCart={addToCart}
                  onAddComboToCart={addComboToCart}
                  onSaveMeal={saveRecommendation}
                  onUnsaveMeal={unsaveMealById}
                  onOpenShop={openShop}
                  onOpenRealMeituan={openRealMeituan}
                  onFeedback={sendBlindBoxFeedback}
                  onRecommendationFeedback={handleRecommendationFeedback}
                />
              )}

              {activeView === 'marketplace' && (
                <Suspense fallback={<ViewChunkFallback />}>
                  <MarketplaceView
                    cart={cart}
                    meituanLoggedIn={meituanLoggedIn}
                    deliveryAddress={deliveryAddress}
                    refreshKey={marketplaceRefreshKey}
                    couponRefreshKey={couponRefreshKey}
                    forceRefreshNonce={marketplaceForceRefreshNonce}
                    pendingForceRefresh={pendingMarketplaceLiveRefresh}
                    initialCouponSprint={marketplaceInitialCouponSprint}
                    onConsumedForceRefresh={() => setPendingMarketplaceLiveRefresh(false)}
                    onMeituanStatusChange={syncMeituanState}
                    onSessionExpired={() => handleMeituanSessionExpired()}
                    onMeituanSessionExpired={handleMeituanSessionExpired}
                    onCouponsSynced={handleCouponsSynced}
                    onOpenAddress={() => setIsAddressDialogOpen(true)}
                    onOpenShop={openShop}
                    onAddItem={addDirectItemToCart}
                    onUpdateCartQuantity={updateCartQuantity}
                    onOpenCart={() => openDrawer('cart')}
                    onOpenPlatformSettings={() => openMeituanAuthModal()}
                    onOpenMeituanVerify={openMeituanVerify}
                  />
                </Suspense>
              )}

              {activeView === 'taste' && (
                <Suspense fallback={<ViewChunkFallback />}>
                  <TasteView
                    tasteProfile={tasteProfile}
                    tastePassport={tastePassport}
                    weeklyRecap={weeklyRecap}
                    userProfile={user}
                    loading={tasteLoading}
                    loadError={tasteLoadError}
                    meituanLoggedIn={meituanLoggedIn}
                    onSyncMeituanOrders={() => syncMeituanOrders({ fromCart: false })}
                    onRefresh={() => void refreshTasteData(true)}
                    onUpdatePreferences={handleUpdateUserPreferences}
                    onStartPrompt={prompt => void sendMessage(prompt)}
                    onGoMarketplace={opts => {
                      setMarketplaceInitialCouponSprint(Boolean(opts?.couponSprint));
                      setActiveView('marketplace');
                    }}
                    onExploreCuisine={cuisine =>
                      void sendMessage(`今天想解锁味觉护照里的${cuisine}印章，请推荐一餐`)
                    }
                  />
                </Suspense>
              )}

              {activeView === 'saved' && (
                <Suspense fallback={<ViewChunkFallback />}>
                  <SavedMealsView
                    items={savedMeals}
                    isInitialLoading={isSavedMealsInitialLoading}
                    loadError={savedMealsError}
                    onRetryLoad={() => void refreshSavedMeals()}
                    onReorder={reorderSavedMeal}
                    onOpenShop={(restaurantId, restaurantName) =>
                      openShop(restaurantId, restaurantName || '')
                    }
                    onRenameMeal={async (id, title) => {
                      const updated = await api.updateSavedMeal(id, { title });
                      setSavedMeals(previous =>
                        previous.map(item => (item.id === id ? updated : item)),
                      );
                      showToast('收藏名称已更新');
                    }}
                    onGoMarketplace={() => setActiveView('marketplace')}
                    onGoChat={() => setActiveView('chat')}
                    onUpdate={async (id, patch) => {
                      try {
                        const updated = await api.updateSavedMeal(id, patch);
                        setSavedMeals(previous =>
                          previous.map(item => (item.id === id ? updated : item)),
                        );
                      } catch (error) {
                        showToast(error instanceof Error ? error.message : '收藏更新失败，请重试');
                      }
                    }}
                    onDelete={async id => {
                      const removed = savedMeals.find(item => item.id === id);
                      if (!removed) return;
                      try {
                        await api.deleteSavedMeal(id);
                        setSavedMeals(previous => previous.filter(item => item.id !== id));
                        showToastWithUndo('已移出收藏夹', async () => {
                          const restored = await api.updateSavedMeal(id, { restore: true });
                          setSavedMeals(previous => [
                            restored,
                            ...previous.filter(item => item.id !== restored.id),
                          ]);
                        });
                      } catch (error) {
                        showToast(error instanceof Error ? error.message : '删除失败，请检查网络后重试');
                      }
                    }}
                  />
                </Suspense>
              )}
            </motion.div>
          </SectionErrorBoundary>
        </main>
      </div>

      {/* Mobile Floating Glass Pill Bottom Navigation */}
      <nav
        aria-label="移动端主导航"
        data-tour="mobile-nav"
        style={{ bottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
        className="glass-dock fixed right-3 left-3 z-30 grid grid-cols-5 rounded-full px-1.5 py-1 lg:hidden"
      >
        {(
          [
            { key: 'chat' as const, label: '点餐', icon: OrderBowlSparkIcon },
            { key: 'marketplace' as const, label: '美团', icon: MeituanBagIcon },
            { key: 'taste' as const, label: '档案', icon: TastePassportIcon },
            { key: 'saved' as const, label: '收藏', icon: SavedHeartBoxIcon },
          ] as const
        ).map(tab => {
          const Icon = tab.icon;
          const active = activeView === tab.key && !activeDrawer && !activeShop;
          return (
            <button
              key={tab.key}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                setActiveDrawer(null);
                setActiveShop(null);
                setActiveView(tab.key);
              }}
              className={`pressable relative z-10 flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-full py-1 text-[11px] font-bold transition-colors ${
                active ? 'text-orange-700' : 'text-slate-600'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="mobile-dock-pill"
                  transition={SPRING_SNAPPY}
                  className="absolute inset-0 -z-10 rounded-full bg-orange-50 ring-1 ring-orange-200/80"
                />
              )}
              <Icon size={19} active={active} />
              <span>{tab.label}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setDiningRoomOpen(true)}
          className="pressable flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-full py-1 text-[11px] font-bold text-amber-700 transition-colors hover:text-orange-700"
        >
          <DiningSquadIcon size={19} />
          <span>饭局</span>
        </button>
      </nav>

      {/* Unified Slide-Over Glass Drawer (seamless transition between Shop Menu and Cart/Orders/Decision) */}
      <GlassDrawer
        open={activeDrawer !== null || activeShop !== null}
        onClose={closeUnifiedDrawer}
        size={activeShop ? 'wide' : 'default'}
        noBodyPadding={Boolean(activeShop)}
        title={drawerMeta.title}
        subtitle={drawerMeta.subtitle}
      >
        <SectionErrorBoundary
          resetKey={activeShop ? `shop:${activeShop.id}` : activeDrawer ?? 'closed'}
          title="抽屉面板加载遇到一点波动"
          description="点击下方重试即可恢复此面板，其他页面与购物袋数据均不受影响。"
          className={activeShop ? 'm-4' : undefined}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={activeShop ? `shop:${activeShop.id}` : activeDrawer ?? 'closed'}
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.16, ease: EXPO_OUT }}
              className={activeShop ? 'flex min-h-0 flex-1 flex-col' : undefined}
            >
              <Suspense fallback={<DrawerChunkFallback padded={Boolean(activeShop)} />}>
                {activeShop ? (
                  <ShopMenuDrawerContent
                    restaurantId={activeShop.id}
                    initialRestaurant={activeShopRestaurant}
                    initialSpecItemId={initialSpecItemId}
                    onClearInitialSpec={() => setInitialSpecItemId(null)}
                    cart={cart}
                    meituanLoggedIn={meituanLoggedIn}
                    userAvoidTerms={userAvoidTerms}
                    onAddItem={addDirectItemToCart}
                    onUpdateCartQuantity={updateCartQuantity}
                    onMigrateCartItems={migrateCartItems}
                    onMenuLoaded={() => setShowcaseRefreshKey(k => k + 1)}
                    onGoToCart={() => openDrawer('cart')}
                    onOpenRealMeituan={openRealMeituan}
                    onOpenMeituanVerify={openMeituanVerify}
                    onOpenMeituanAuth={() => {
                      setActiveShop(null);
                      setInitialSpecItemId(null);
                      openMeituanAuthModal();
                    }}
                    onSessionExpired={() => handleMeituanSessionExpired()}
                  />
                ) : activeDrawer === 'cart' ? (
                  <CartDrawerContent
                    items={cart}
                    address={deliveryAddress}
                    recentAddresses={recentAddresses.map(entry => entry.address)}
                    recentAddressEntries={recentAddresses}
                    note={orderNote}
                    isSubmitting={isCreatingOrder}
                    meituanLoggedIn={meituanLoggedIn}
                    couponRefreshKey={couponRefreshKey}
                    onAddressChange={setDeliveryAddress}
                    onAddressCommit={addr => {
                      const trimmed = addr.trim();
                      if (!trimmed) return;
                      const existing = recentAddressesRef.current.find(e => e.address === trimmed);
                      if (existing && existing.address === recentAddressesRef.current[0]?.address) return;
                      void rememberDeliveryAddress(trimmed, {
                        lat: existing?.lat ?? null,
                        lng: existing?.lng ?? null,
                        source: existing?.source ?? 'manual',
                      })
                        .then(res => {
                          if (res.warning) {
                            showToast(res.warning);
                          } else if (res.resolved === false) {
                            showToast('地址未能精准定位，请补充街道或小区名后重试');
                          }
                        })
                        .catch(error => {
                          showToast(
                            error instanceof Error
                              ? error.message
                              : '配送地址保存失败，请检查网络后重试',
                          );
                        });
                    }}
                    onSelectAddressEntry={entry => {
                      void rememberDeliveryAddress(entry.address, {
                        lat: entry.lat,
                        lng: entry.lng,
                        source: entry.source ?? 'manual',
                      })
                        .then(res => {
                          showToast(res.warning || '配送地址与附近门店已同步');
                        })
                        .catch(error => {
                          showToast(
                            error instanceof Error ? error.message : '切换配送地址失败，请稍后重试',
                          );
                        });
                    }}
                    onOpenAddressDialog={() => setIsAddressDialogOpen(true)}
                    onNoteChange={setOrderNote}
                    onQuantityChange={updateCartQuantity}
                    onClearCart={handleClearCart}
                    onAddAddonItem={(restaurant: Restaurant, item: MenuItem) =>
                      addDirectItemToCart(restaurant, item)
                    }
                    onSelectAddonSpec={(restaurant: Restaurant, item: MenuItem) =>
                      openShopWithSpec(restaurant, item)
                    }
                    onReturnToShop={(id, name) => openShop(id, name)}
                    onOpenRealMeituan={openRealMeituan}
                    onHandoffToMeituan={handoffCartToMeituan}
                    onOpenMeituanAuth={() => openMeituanAuthModal()}
                    onOpenMarketplace={() => {
                      setActiveDrawer(null);
                      setActiveView('marketplace');
                    }}
                    onSyncRealOrders={() => syncMeituanOrders({ fromCart: true })}
                    onCouponsSynced={handleCouponsSynced}
                    onMeituanSessionExpired={handleMeituanSessionExpired}
                    onQuote={(quoteItems, useCoupon) => api.checkoutQuote(quoteItems, useCoupon)}
                    onApplyQuote={applyCheckoutQuote}
                    onFindAlternatives={() => {
                      setActiveDrawer(null);
                      void sendMessage('当前购物袋里的商品状态有变化，请按相近预算推荐一份可以立即下单的替代餐');
                    }}
                    onSubmitOrder={(orderItems, addr, noteText, useCoupon) =>
                      createOrder(orderItems, addr, noteText, useCoupon)
                    }
                    onCheckout={(orderItems, useCoupon) =>
                      createOrder(orderItems, undefined, undefined, useCoupon).then(() => undefined)
                    }
                  />
                ) : activeDrawer === 'orders' ? (
                  <OrdersDrawerContent
                    orders={orders}
                    busyOrderId={busyOrderId}
                    hasCartItems={cart.length > 0}
                    isRefreshing={isRefreshingOrders}
                    isInitialLoading={isOrdersInitialLoading}
                    isSyncingMeituan={isSyncingMeituan}
                    meituanLoggedIn={meituanLoggedIn}
                    syncError={ordersSyncError}
                    meituanSyncError={meituanOrdersSyncError}
                    needsVerification={ordersVerifyState.needed}
                    verifyUrl={ordersVerifyState.url}
                    availableShopIds={availableShopIds}
                    onRefresh={() => refreshOrders(true)}
                    onSyncMeituan={() => void syncMeituanOrders({ fromCart: false })}
                    onOpenRealMeituan={openRealMeituan}
                    onOpenMeituanVerify={openMeituanVerify}
                    onOpenMarketplace={() => {
                      setActiveDrawer(null);
                      setActiveView('marketplace');
                    }}
                    onOpenShopById={handleOpenShopById}
                    onOpenMeituanAuth={() => {
                      setActiveDrawer(null);
                      openMeituanAuthModal();
                    }}
                    onOrderAction={updateOrder}
                    onReorder={reorderOrder}
                    onSaveReflection={saveReflection}
                  />
                ) : activeDrawer === 'decision' ? (
                  <DecisionDrawerContent
                    requirements={requirements}
                    providers={providers}
                    meituanLoggedIn={meituanLoggedIn}
                    deliveryAddress={deliveryAddress}
                    onMeituanStatusChange={syncMeituanState}
                    onRefreshLiveShops={() => refreshLiveMeituanShops({ silent: false })}
                    onOpenMeituanAuth={() => {
                      setActiveDrawer(null);
                      openMeituanAuthModal();
                    }}
                    onOpenMeituanVerify={openMeituanVerify}
                    onOrdersSynced={(syncedOrders, count) => {
                      setOrders(syncedOrders);
                      prevCompletedOrderCountRef.current = syncedOrders.filter(
                        o => o.status === 'completed',
                      ).length;
                      void refreshTasteData(false);
                      showToast(
                        count > 0 ? `已从美团同步 ${count} 笔真实订单` : '已检查美团订单列表，暂无新订单',
                      );
                      if (count > 0) openDrawer('orders');
                    }}
                    onSyncOrdersCompleted={() => void refreshTasteData(false)}
                    onCouponsSynced={handleCouponsSynced}
                    onMeituanSessionExpired={handleMeituanSessionExpired}
                    onAiConfigChanged={() => setShowcaseRefreshKey(k => k + 1)}
                    onToast={showToast}
                  />
                ) : null}
              </Suspense>
            </motion.div>
          </AnimatePresence>
        </SectionErrorBoundary>
      </GlassDrawer>

      {/* Modals: 首次打开前不下载 chunk，首次打开后常驻保活以便 SpringModal 完整播放退场动画 */}
      {meituanAuthEverOpened && (
        <Suspense fallback={<ModalChunkFallback open={meituanAuthOpen} />}>
          <MeituanAuthModal
            open={meituanAuthOpen}
            initialTab={meituanAuthLaunch.initialTab}
            initialVerifyUrl={meituanAuthLaunch.initialVerifyUrl}
            onClose={closeMeituanAuthModal}
            onSuccess={syncMeituanState}
            onAddressSynced={(addr, forceOverwrite = false, coords) => {
              const currentAddr = deliveryAddressRef.current.trim();
              const currentEntry = recentAddressesRef.current.find(e => e.address === currentAddr);
              const isTemporaryAddress = !currentAddr || currentEntry?.source === 'ip';
              if (forceOverwrite || isTemporaryAddress) {
                const normalized = addr.trim();
                if (!normalized) return;
                persistLocalAddress(normalized, coords);
                api.restaurants().then(setRestaurants).catch(() => undefined);
                api
                  .providers()
                  .then(next => {
                    setProviders(next);
                    setProvidersLoaded(true);
                  })
                  .catch(() => undefined);
                setMarketplaceRefreshKey(k => k + 1);
                setShowcaseRefreshKey(k => k + 1);
                if (meituanLoggedInRef.current) {
                  setMarketplaceForceRefreshNonce(n => n + 1);
                  setPendingMarketplaceLiveRefresh(true);
                }
              }
            }}
            onOrdersSynced={(syncedOrders, count) => {
              setOrders(syncedOrders);
              prevCompletedOrderCountRef.current = syncedOrders.filter(
                o => o.status === 'completed',
              ).length;
              void refreshTasteData(false);
              showToast(count > 0 ? `已同步 ${count} 笔美团订单` : '暂无新订单');
              if (count > 0) {
                closeMeituanAuthModal();
                openDrawer('orders');
              }
            }}
            onGoMarketplace={() => setActiveView('marketplace')}
            onToast={showToast}
          />
        </Suspense>
      )}

      {addressDialogEverOpened && (
        <Suspense fallback={<ModalChunkFallback open={isAddressDialogOpen} />}>
          <AddressDialog
            open={isAddressDialogOpen}
            currentAddress={deliveryAddress}
            recentAddresses={recentAddresses}
            onClose={() => setIsAddressDialogOpen(false)}
            onRemoveRecent={removeRecentAddress}
            onSave={async (value, coords, opts) => {
              const res = await rememberDeliveryAddress(value, coords);
              if (res.warning || res.resolved === false) {
                return res;
              }
              if (!opts?.keepOpen) {
                setIsAddressDialogOpen(false);
              }
              if (!opts?.silentToast) {
                showToast('送达地址与附近门店已同步更新');
              }
              return res;
            }}
          />
        </Suspense>
      )}

      {quizEverOpened && (
        <Suspense fallback={<ModalChunkFallback open={quizOpen} />}>
          <AppetiteQuizModal
            open={quizOpen}
            baseRequirements={requirements}
            onClose={() => setQuizOpen(false)}
            onOpenRecommendation={profileRequirements => {
              setQuizOpen(false);
              void openBlindBox(profileRequirements);
            }}
            onAddRecommendation={(rec, sourceEl) => addComboToCart(rec.restaurant, rec.menuItems, sourceEl)}
            onOpenShop={openShop}
            onAskChat={(prompt, profileRequirements) => {
              setQuizOpen(false);
              void sendMessage(prompt, { overrideRequirements: profileRequirements });
            }}
            onProfileSaved={handleQuizProfileSaved}
          />
        </Suspense>
      )}

      {blindBoxEverOpened && (
        <Suspense fallback={<ModalChunkFallback open={blindBoxStageOpen} />}>
          <BlindBoxStageModal
            open={blindBoxStageOpen}
            loading={isOpeningBox}
            error={blindBoxStageError}
            result={blindBoxStageResult}
            meituanLoggedIn={meituanLoggedIn}
            onClose={() => {
              setBlindBoxStageOpen(false);
              if (isOpeningBox) {
                blindBoxAbortRef.current?.abort();
                blindBoxAbortRef.current = null;
                blindBoxReqSeqRef.current += 1;
                setIsOpeningBox(false);
              }
            }}
            onReroll={() => void rerollBlindBox()}
            onRerollWithHint={hint => void handleRerollWithHint(hint)}
            onAddCombo={addComboToCart}
            onOpenCart={() => {
              setBlindBoxStageOpen(false);
              openDrawer('cart');
            }}
            onOpenShop={openShop}
            onViewInChat={() => setActiveView('chat')}
            onRefreshLiveShops={async () => {
              await refreshLiveMeituanShops({ silent: false });
              await rerollBlindBox();
            }}
          />
        </Suspense>
      )}

      {diningRoomEverOpened && (
        <Suspense fallback={<ModalChunkFallback open={diningRoomOpen} />}>
          <DiningRoomModal
            open={diningRoomOpen}
            requirements={requirements}
            onClose={() => setDiningRoomOpen(false)}
            onPick={candidate => void handleUseDiningRoomWinner(candidate)}
            onOpenShop={openShop}
            onAddCandidate={(candidate, sourceEl) =>
              addComboToCart(candidate.restaurant, candidate.menuItems, sourceEl)
            }
          />
        </Suspense>
      )}

      {guideEverOpened && (
        <Suspense fallback={<ModalChunkFallback open={guideOpen} />}>
          <OnboardingGuide
            open={guideOpen}
            onClose={completed => {
              setGuideOpen(false);
              setGuideSeen(true);
              try {
                localStorage.setItem('linxiaodai:guide_seen:v1', '1');
              } catch {
                // ignore storage errors
              }
              if (completed) {
                showToast('已完成新手带逛，随时点右上角「指南」可重温');
              }
            }}
            deliveryAddress={deliveryAddress}
            meituanLoggedIn={meituanLoggedIn}
            activeOrderCount={activeOrders.length}
            cartCount={cartCount}
            onEnsureHomeView={() => {
              setActiveDrawer(null);
              setActiveShop(null);
              if (activeView !== 'chat') {
                setActiveView('chat');
              }
              if (messages.length > 0) {
                startNewConversation();
              }
            }}
            onTryAddress={() => setIsAddressDialogOpen(true)}
            onTryConsole={() => openDrawer('decision')}
            onTryBlindBox={() => {
              setActiveView('chat');
              void openBlindBox({ budget: { min: 0, max: 50 } });
            }}
            onTryMarketplace={() => {
              setActiveDrawer(null);
              setActiveShop(null);
              setActiveView('marketplace');
            }}
            onTryQuiz={() => setQuizOpen(true)}
            onTryDiningRoom={() => setDiningRoomOpen(true)}
            onTryOrders={() => openDrawer('orders')}
            onTryCart={() => openDrawer('cart')}
            onTryTaste={() => {
              setActiveDrawer(null);
              setActiveShop(null);
              setActiveView('taste');
            }}
            onTrySaved={() => {
              setActiveDrawer(null);
              setActiveShop(null);
              setActiveView('saved');
            }}
            onTrySampleChat={() => {
              setActiveDrawer(null);
              setActiveShop(null);
              setActiveView('chat');
              void sendMessage('30块以内推荐个高分热乎的，有神券顺手帮我凑满');
            }}
          />
        </Suspense>
      )}

      {reflectionModalEverOpened && (
        <Suspense fallback={<ModalChunkFallback open={Boolean(reflectionModalOrder)} />}>
          <MealReflectionModal
            open={Boolean(reflectionModalOrder)}
            order={reflectionModalOrder}
            onClose={() => setReflectionModalOrder(null)}
            onSave={async (mood, tags, note) => {
              if (!reflectionModalOrder) return;
              await saveReflection(reflectionModalOrder.id, mood, tags, note);
              setReflectionModalOrder(null);
            }}
          />
        </Suspense>
      )}

      <ToastBanner
        toast={toast}
        hasUndo={Boolean(toastUndo)}
        placement={
          activeDrawer !== null ||
          activeShop !== null ||
          (activeView === 'marketplace' && cart.length > 0)
            ? 'top'
            : 'bottom'
        }
        onDismiss={dismissToast}
        onPauseChange={paused => syncToastPauseState(paused)}
        onUndo={async () => {
          if (!toastUndo) return;
          const undo = toastUndo;
          dismissToast();
          try {
            await undo();
            showToast('已恢复');
          } catch (error) {
            showToast(error instanceof Error ? error.message : '恢复失败，请重试');
          }
        }}
      />
    </div>
  );
}
