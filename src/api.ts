import type {
  ApiResponse,
  BestShopCoupon,
  BlindBoxOpenResult,
  CartItem,
  CheckoutQuote,
  ChatMessage,
  ConversationSummary,
  DiscountTier,
  ExpiringCoupon,
  ExtractedRequirements,
  DiningRoom,
  HomeShowcaseMode,
  MenuItem,
  Order,
  MealMood,
  MeituanCoupon,
  MeituanOpenTarget,
  SavingsSummary,
  TasteProfile,
  TasteTag,
  ProviderSource,
  ReorderPreview,
  RecommendationResult,
  Restaurant,
  UserProfile,
} from './types';

const apiBaseUrl = import.meta.env.VITE_API_BASE_URL || '';
export const API_HEALTH_EVENT = 'linxiaodai:api-health';
export const AUTH_EXPIRED_EVENT = 'linxiaodai:auth-expired';
export type ApiHealthDetail = { state: 'online' | 'offline' | 'degraded'; message?: string };

/**
 * 是否运行在 GitHub Pages 等纯静态公开体验模式（浏览器内演示后端，零依赖服务器）。
 * 若显式配置了 VITE_API_BASE_URL 或处于本地开发环境，则始终直连真实 FastAPI 后端。
 */
export function isStaticDemoMode(): boolean {
  if (apiBaseUrl) return false;
  if (import.meta.env.VITE_STATIC_DEMO === 'true') return true;
  if (typeof window !== 'undefined' && window.location?.hostname?.endsWith('.github.io')) {
    return true;
  }
  return false;
}

function broadcastApiHealth(detail: ApiHealthDetail) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<ApiHealthDetail>(API_HEALTH_EVENT, { detail }));
}

function broadcastAuthExpired() {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));
}

/**
 * 将 Playwright、网络超时或底层英文异常转为非技术用户一眼看懂的中文提示。
 */
export function humanizeErrorMessage(raw: string): string {
  const text = (raw || '').trim();
  if (!text) return '操作没有成功，请稍后再试';

  const lower = text.toLowerCase();
  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('aborterror') ||
    lower.includes('etimedout')
  ) {
    return '连接美团有点慢，请稍后再试一次';
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('load failed') ||
    lower.includes('econnrefused') ||
    lower.includes('err_connection') ||
    lower.includes('net::err_') ||
    lower.includes('err_name_not_resolved')
  ) {
    return '暂时连不上服务，请检查网络后再试';
  }
  if (
    lower.includes('target page, context or browser has been closed') ||
    lower.includes('target closed') ||
    lower.includes('browser has been closed') ||
    lower.includes('context closed')
  ) {
    return '刚才的连接窗口已关闭，点一下重新打开即可';
  }
  if (
    lower.includes("executable doesn't exist") ||
    lower.includes('playwright') ||
    lower.includes('chromium') ||
    lower.includes('msedge') ||
    lower.includes('browsertype.launch')
  ) {
    return '本机美团连接组件暂未就绪，请稍后再试或使用手机验证码登录';
  }
  if (
    lower.includes('internal server error') ||
    lower.includes('bad gateway') ||
    lower.includes('service unavailable') ||
    lower.includes('gateway timeout')
  ) {
    return '服务正在开小差，稍等几秒再试一下';
  }
  if (lower === 'unauthorized' || lower.includes('not authenticated')) {
    return '登录状态已过期，请重新进入';
  }

  // 清除中文报错尾部附带的英文技术栈/Call log
  const stripped = text
    .split(/\bCall log:/i)[0]
    .replace(/\s*={3,}[\s\S]*$/, '')
    .trim();

  // 如果完全不含中文且看起来像底层英文异常，给出兜底中文提示
  if (stripped && !/[\u4e00-\u9fa5]/.test(stripped)) {
    return '请求暂时没有成功，请稍后再试一次';
  }

  return stripped || '操作没有成功，请稍后再试';
}

export interface LocationIpResponse {
  ok: boolean;
  address: string;
  province?: string;
  city?: string;
  cityShort?: string;
  cityId?: string | number | null;
  district?: string;
  lat: number | null;
  lng: number | null;
  source?: string;
  provider?: string;
  message?: string;
}

export interface LocationReverseGeocodeResponse {
  ok: boolean;
  lat: number;
  lng: number;
  province?: string;
  city?: string;
  cityShort?: string;
  cityId?: string | number | null;
  district?: string;
  areaName?: string;
  detail?: string;
  address: string;
  source?: string;
}

export interface LocationSearchItem {
  name: string;
  address: string;
  city?: string;
  district?: string;
  lat: number;
  lng: number;
  cityId?: string | number | null;
  source?: string;
}

export interface LocationSearchResponse {
  items: LocationSearchItem[];
}

export type MeituanSessionState =
  | 'disconnected'
  | 'unverified_cached'
  | 'verified_live'
  | 'expired'
  | 'needs_verification';

export interface MeituanLocation {
  lat: number;
  lng: number;
  address: string;
  source?: string;
}

export interface MeituanSyncedAddress {
  address: string;
  lat: number | null;
  lng: number | null;
}

export interface MeituanPresetLocation {
  label: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
}

export interface MeituanLiveViewFrame {
  active: boolean;
  loggedIn: boolean;
  justLoggedIn?: boolean;
  image: string | null;
  width: number;
  height: number;
  url: string;
  mode: string;
  message?: string;
  syncedShops?: number;
  syncWarning?: string | null;
  addresses?: MeituanSyncedAddress[];
}

export interface MeituanStatusResponse {
  connected: boolean;
  loggedIn: boolean;
  sessionState?: MeituanSessionState;
  sessionExpired?: boolean;
  lastVerifiedAt?: string | null;
  browserOpen: boolean;
  nativeBrowserOpen?: boolean;
  desktopInteractive?: boolean;
  liveViewActive?: boolean;
  hasProfile: boolean;
  location?: MeituanLocation;
  syncedAddresses?: MeituanSyncedAddress[];
  presetLocations?: MeituanPresetLocation[];
  lastSyncedAt: string | null;
  lastError: string | null;
  needsVerification?: boolean;
  verifyUrl?: string | null;
  cachedShopCount: number;
  cachedOrderCount: number;
  cachedCouponCount?: number;
  couponsSyncedAt?: string | null;
}

export interface MeituanCouponsResponse {
  ok?: boolean;
  coupons: MeituanCoupon[];
  count: number;
  maxAmount: number;
  syncedAt: string | null;
  expiringSoon?: ExpiringCoupon | null;
  sprintCoupon?: ExpiringCoupon | null;
  sessionExpired?: boolean;
  error?: string | null;
}

export interface MeituanSetLocationResponse {
  ok?: boolean;
  resolved?: boolean;
  resolutionMethod?: string;
  warning?: string;
  error?: string;
  location: MeituanLocation;
  status?: MeituanStatusResponse;
}

export interface MeituanAuthActionResponse {
  loggedIn: boolean;
  message: string;
  syncedShops?: number;
  syncWarning?: string | null;
  addresses?: MeituanSyncedAddress[];
  needsVerification?: boolean;
  verifyUrl?: string | null;
}

export interface MeituanOpenVerifyResponse {
  opened: boolean;
  url: string;
  loggedIn: boolean;
  native: boolean;
  desktopInteractive?: boolean;
  message: string;
}

export interface MeituanOpenCheckoutResponse {
  opened: boolean;
  url: string;
  loggedIn: boolean;
  native?: boolean;
  desktopInteractive?: boolean;
  message?: string;
}

export interface MeituanCartHandoffItem {
  name: string;
  quantity: number;
  selectedSpec?: string;
  price?: number;
}

export type MeituanCartHandoffEntry =
  | string
  | { name: string; quantity?: number; reason?: string };

export interface MeituanCartHandoffResponse {
  ok: boolean;
  opened: boolean;
  url: string;
  addedItems: MeituanCartHandoffEntry[];
  manualItems: MeituanCartHandoffEntry[];
  message: string;
  sessionExpired?: boolean;
  needsVerification?: boolean;
  verifyUrl?: string | null;
}

export interface MeituanSyncOrdersResponse {
  syncedCount: number;
  orders: Order[];
  needsVerification?: boolean;
  verifyUrl?: string | null;
  syncWarning?: string | null;
  sessionExpired?: boolean;
}

export interface ShopMenuResponse {
  restaurant: Restaurant;
  categories: string[];
  items: MenuItem[];
  sourceMode: 'live_headless' | 'synced_cache';
  orderUrl: string | null;
  urlType?: string | null;
  canOpenMeituan?: boolean;
  menuError?: string | null;
  needsVerification?: boolean;
  verifyUrl?: string | null;
  sessionExpired?: boolean;
  replacedItemMap?: Record<string, MenuItem>;
}

export interface MarketplaceFeedResponse {
  platform: string;
  dataMode: 'live_real' | 'demo_catalog';
  syncWarning?: string | null;
  sessionExpired?: boolean;
  meituanStatus: {
    connected?: boolean;
    loggedIn: boolean;
    sessionState?: MeituanSessionState;
    sessionExpired?: boolean;
    lastVerifiedAt?: string | null;
    browserOpen: boolean;
    nativeBrowserOpen?: boolean;
    lastSyncedAt: string | null;
    lastError: string | null;
    needsVerification?: boolean;
    verifyUrl?: string | null;
    location?: MeituanLocation;
    syncedAddresses?: MeituanSyncedAddress[];
    cachedShopCount?: number;
  };
  categories: string[];
  availableCoupons?: MeituanCoupon[];
  couponsSyncedAt?: string | null;
  expiringSoon?: ExpiringCoupon | null;
  sprintCoupon?: ExpiringCoupon | null;
  couponSprint?: boolean;
  shops: Array<{
    restaurant: Restaurant;
    providerKey: string;
    providerName: string;
    orderUrl: string | null;
    urlType?: string | null;
    externalPoiId?: string | null;
    totalSales: number;
    featuredItems: MenuItem[];
    itemCount: number;
    hasFullMenu?: boolean;
    distanceKm?: number | null;
    discountRule?: string;
    discountTiers?: DiscountTier[];
    supportsShenquan?: boolean;
    bestCoupon?: BestShopCoupon | null;
    dealPreview?: import('./types').ShopDealPreview | null;
  }>;
  totalShops: number;
  hasMore?: boolean;
  page?: number;
}

async function request<T>(path: string, options: RequestInit = {}, timeoutMs = 12000): Promise<T> {
  const controller = new AbortController();
  const { signal: externalSignal, headers: optionHeaders, ...restOptions } = options;

  if (externalSignal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }

  if (isStaticDemoMode()) {
    const { handleStaticDemoRequest } = await import('./demoBackend');
    try {
      const data = await handleStaticDemoRequest<T>(path, options);
      broadcastApiHealth({ state: 'online' });
      return data;
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 401 && !path.split('?')[0].startsWith('/api/auth/')) {
        broadcastAuthExpired();
      }
      throw err;
    }
  }

  const pathname = path.split('?')[0];
  const isHeavyAuthOrSync =
    pathname === '/api/meituan/verify' ||
    pathname === '/api/meituan/import-cookie' ||
    pathname === '/api/meituan/auth/verify-code' ||
    pathname === '/api/meituan/sync-orders' ||
    pathname === '/api/meituan/sync-coupons' ||
    pathname === '/api/meituan/cart-handoff';
  const isSlowMarketplaceFeed =
    pathname === '/api/marketplace/feed' &&
    (path.includes('refresh=true') || path.includes('q=') || path.includes('loadMore=true'));
  const isMeituanBridge = pathname.startsWith('/api/meituan/') || isSlowMarketplaceFeed;
  const isSlowChat = pathname === '/api/chat';
  const effectiveTimeout = isHeavyAuthOrSync
    ? Math.max(timeoutMs, 90000)
    : isMeituanBridge || isSlowChat
      ? Math.max(timeoutMs, 60000)
      : timeoutMs;

  let timedOut = false;
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timeout = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Request timed out', 'AbortError'));
  }, effectiveTimeout);

  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}${path}`, {
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(optionHeaders || {}),
      },
      ...restOptions,
      signal: controller.signal,
    });
  } catch (reason) {
    const isCallerAbort =
      !timedOut &&
      (Boolean(externalSignal?.aborted) ||
        (reason instanceof DOMException && reason.name === 'AbortError') ||
        (reason instanceof Error && reason.name === 'AbortError'));
    if (isCallerAbort) {
      if (
        (reason instanceof DOMException || reason instanceof Error) &&
        reason.name === 'AbortError'
      ) {
        throw reason;
      }
      throw new DOMException('The operation was aborted.', 'AbortError');
    }

    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (isOffline) {
      broadcastApiHealth({ state: 'offline', message: '当前网络不可用' });
    } else if (!(timedOut && isMeituanBridge)) {
      broadcastApiHealth({
        state: 'degraded',
        message: timedOut ? '请求超时' : '服务暂时不可达',
      });
    }
    if (timedOut) {
      throw new Error(
        isMeituanBridge
          ? '美团直连响应超时，请稍后重试或检查美团窗口是否需要完成验证'
          : '请求超时，请检查网络后重试',
      );
    }
    throw new Error(isOffline ? '当前网络不可用，已为你保留现有内容' : '暂时无法连接服务，请稍后重试');
  } finally {
    globalThis.clearTimeout(timeout);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
  if (response.status === 401 && !pathname.startsWith('/api/auth/')) {
    broadcastAuthExpired();
  }
  broadcastApiHealth({ state: response.status >= 500 ? 'degraded' : 'online' });
  let payload: ApiResponse<T>;
  try {
    payload = (await response.json()) as ApiResponse<T>;
  } catch {
    broadcastApiHealth({ state: 'degraded', message: '服务返回异常' });
    const err = new Error('服务返回异常，请稍后重试') as Error & { status?: number };
    err.status = response.status;
    throw err;
  }
  if (!response.ok || !payload.success) {
    const err = new Error(humanizeErrorMessage(payload.error || '请求失败')) as Error & {
      status?: number;
    };
    err.status = response.status;
    throw err;
  }
  return payload.data;
}

export const api = {
  async quickDemoLogin(): Promise<UserProfile> {
    const res = await request<UserProfile | { user: UserProfile }>('/api/auth/demo', {
      method: 'POST',
    });
    return 'user' in res && res.user ? res.user : (res as UserProfile);
  },
  login(email: string, password: string) {
    return request<UserProfile>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },
  register(name: string, email: string, password: string) {
    return request<UserProfile>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name, email, password }),
    });
  },
  logout() {
    return request<{ ok: true }>('/api/auth/logout', { method: 'POST' });
  },
  health() {
    return request<{ status: string; time?: string; database?: string }>('/api/health');
  },
  me() {
    return request<UserProfile>('/api/auth/me');
  },
  updateUserProfile(payload: import('./types').UserProfileUpdatePayload) {
    return request<UserProfile>('/api/user/profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
  conversations() {
    return request<ConversationSummary[]>('/api/chat');
  },
  deleteConversation(id: string) {
    return request<{ id: string; deleted: true }>(`/api/chat/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  conversation(id: string) {
    return request<{
      id: string;
      title: string;
      messages: ChatMessage[];
      extractedRequirements: ExtractedRequirements;
    }>(`/api/chat?id=${encodeURIComponent(id)}`);
  },
  sendMessage(
    message: string,
    conversationId?: string | null,
    options?: {
      requirements?: ExtractedRequirements;
      resetRequirements?: boolean;
      signal?: AbortSignal;
    },
  ) {
    return request<{
      conversationId: string;
      message: ChatMessage;
      extractedRequirements: ExtractedRequirements;
      aiEngine?: 'llm' | 'local_buddy';
      aiModel?: string;
      fallbackReason?: string | null;
    }>('/api/chat', {
      method: 'POST',
      body: JSON.stringify({
        message,
        conversationId,
        ...(options?.requirements ? { requirements: options.requirements } : {}),
        ...(options?.resetRequirements ? { resetRequirements: true } : {}),
      }),
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  },
  clearConversationRequirements(conversationId: string) {
    return request<{ requirements: ExtractedRequirements }>(
      `/api/chat/${encodeURIComponent(conversationId)}/requirements`,
      { method: 'DELETE' },
    );
  },
  restaurants() {
    return request<Restaurant[]>('/api/restaurants');
  },
  providers() {
    return request<ProviderSource[]>('/api/providers');
  },
  menuItems(restaurantId?: string) {
    const suffix = restaurantId ? `?restaurantId=${encodeURIComponent(restaurantId)}` : '';
    return request<MenuItem[]>(`/api/menu-items${suffix}`);
  },
  blindBox(
    requirements: ExtractedRequirements,
    conversationId?: string | null,
    signal?: AbortSignal,
  ) {
    return request<BlindBoxOpenResult>('/api/blind-box', {
      method: 'POST',
      body: JSON.stringify({ ...requirements, ...(conversationId ? { conversationId } : {}) }),
      ...(signal ? { signal } : {}),
    });
  },
  recommendationFeedback(payload: {
    restaurantId: string;
    menuItemId?: string;
    action: 'liked' | 'disliked';
    reason?: string;
  }) {
    return request<{ recorded: boolean }>('/api/recommendations/feedback', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  cravingQuiz(payload: {
    hunger: string;
    mood: string;
    vibe: string;
    budgetMax?: number;
    saveToProfile?: boolean;
  }) {
    return request<import('./types').CravingQuizResult>('/api/craving-quiz', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  appendChatPick(payload: {
    conversationId?: string | null;
    title: string;
    content: string;
    recommendation: RecommendationResult;
  }) {
    return request<{ conversationId: string; message: ChatMessage }>('/api/chat/append-pick', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  blindBoxFeedback(id: string, action: 'liked' | 'disliked' | 'reopened' | 'platform_opened') {
    return request<{ ok: true }>(`/api/blind-box/${id}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
  },
  orders() {
    return request<Order[]>('/api/orders');
  },
  checkoutQuote(items: CartItem[], useCoupon?: boolean) {
    return request<CheckoutQuote>('/api/orders/quote', {
      method: 'POST',
      body: JSON.stringify(useCoupon === undefined ? { items } : { items, useCoupon }),
    });
  },
  reorderPreview(id: string) {
    return request<ReorderPreview>(`/api/orders/${id}/reorder-preview`);
  },
  createOrder(items: CartItem[], address: string, note = '', useCoupon = true) {
    return request<Order>('/api/orders', {
      method: 'POST',
      body: JSON.stringify({ items, address, note, useCoupon }),
    });
  },
  payOrder(id: string) {
    return request<Order>(`/api/orders/${id}`, {
      method: 'POST',
      body: JSON.stringify({ action: 'pay' }),
    });
  },
  cancelOrder(id: string) {
    return request<Order>(`/api/orders/${id}`, {
      method: 'POST',
      body: JSON.stringify({ action: 'cancel' }),
    });
  },
  saveMealReflection(id: string, mood: MealMood, tags: TasteTag[], note = '') {
    return request<{ order: Order; tasteProfile: TasteProfile }>(`/api/orders/${id}/reflection`, {
      method: 'POST',
      body: JSON.stringify({ mood, tags, note }),
    });
  },
  tasteProfile() {
    return request<TasteProfile>('/api/user/taste-profile');
  },
  savingsSummary() {
    return request<SavingsSummary>('/api/user/savings-summary');
  },
  tastePassport() {
    return request<import('./types').TastePassport>('/api/user/taste-passport');
  },
  weeklyTasteRecap(weekOffset = 0) {
    return request<import('./types').WeeklyTasteRecap>(`/api/user/weekly-taste-recap?weekOffset=${weekOffset}`);
  },
  savedMeals() {
    return request<import('./types').SavedMeal[]>('/api/saved-meals');
  },
  saveMeal(recommendation: RecommendationResult) {
    return request<import('./types').SavedMeal>('/api/saved-meals', {
      method: 'POST',
      body: JSON.stringify({ restaurantId: recommendation.restaurant.id, menuItemIds: recommendation.menuItems.map(item => item.id), reason: recommendation.reason, totalPrice: recommendation.totalPrice }),
    });
  },
  updateSavedMeal(id: string, patch: { title?: string; occasion?: import('./types').SavedMealOccasion; restore?: boolean }) {
    return request<import('./types').SavedMeal>(`/api/saved-meals/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
  },
  deleteSavedMeal(id: string) {
    return request<{ id: string; deleted: true }>(`/api/saved-meals/${id}`, { method: 'DELETE' });
  },
  createDiningRoom(title: string, requirements: ExtractedRequirements) {
    return request<DiningRoom>('/api/dining-rooms', {
      method: 'POST',
      body: JSON.stringify({ title, requirements }),
    });
  },
  joinDiningRoom(code: string) {
    return request<DiningRoom>('/api/dining-rooms/join', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  },
  diningRoom(id: string) {
    return request<DiningRoom>(`/api/dining-rooms/${id}`);
  },
  voteDiningRoom(id: string, candidateIndex: number) {
    return request<DiningRoom>(`/api/dining-rooms/${id}/vote`, {
      method: 'POST',
      body: JSON.stringify({ candidateIndex }),
    });
  },
  decideDiningRoom(
    id: string,
    payload: { candidateIndex?: number | null; mode?: 'host' | 'ai' } = {},
  ) {
    return request<{ room: DiningRoom; chosen: import('./types').DiningRoomCandidate }>(
      `/api/dining-rooms/${id}/decide`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },
  meituanStatus() {
    return request<MeituanStatusResponse>('/api/meituan/status');
  },
  meituanVerifySession() {
    return request<MeituanAuthActionResponse>('/api/meituan/verify', {
      method: 'POST',
    });
  },
  meituanImportCookie(cookie: string) {
    return request<MeituanAuthActionResponse>('/api/meituan/import-cookie', {
      method: 'POST',
      body: JSON.stringify({ cookie }),
    });
  },
  locationIp(refresh = false) {
    return request<LocationIpResponse>(`/api/location/ip?refresh=${refresh ? 'true' : 'false'}`);
  },
  locationReverseGeocode(lat: number, lng: number, coordType: 'wgs84' | 'gcj02' = 'wgs84') {
    const qs = new URLSearchParams({
      lat: String(lat),
      lng: String(lng),
      coordType,
    });
    return request<LocationReverseGeocodeResponse>(`/api/location/reverse-geocode?${qs.toString()}`);
  },
  locationSearch(q: string, city?: string, limit = 8) {
    const qs = new URLSearchParams({ q, limit: String(limit) });
    if (city) qs.set('city', city);
    return request<LocationSearchResponse>(`/api/location/search?${qs.toString()}`);
  },
  meituanSetLocation(
    lat: number | null,
    lng: number | null,
    address = '',
    source: 'gps' | 'manual' | 'meituan_synced' | 'ip' = 'manual',
    coordType?: 'wgs84' | 'gcj02',
  ) {
    return request<MeituanSetLocationResponse>('/api/meituan/location', {
      method: 'POST',
      body: JSON.stringify({
        lat,
        lng,
        address,
        source,
        ...(coordType ? { coordType } : {}),
      }),
    });
  },
  meituanSendSmsCode(phone: string) {
    return request<{
      sent: boolean;
      alreadyLoggedIn: boolean;
      needsCaptcha: boolean;
      error?: boolean;
      message: string;
    }>('/api/meituan/auth/send-code', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    });
  },
  meituanVerifySmsCode(phone: string, code: string) {
    return request<MeituanAuthActionResponse>('/api/meituan/auth/verify-code', {
      method: 'POST',
      body: JSON.stringify({ phone, code }),
    });
  },
  meituanLogout() {
    return request<{ loggedIn: boolean }>('/api/meituan/logout', { method: 'POST' });
  },
  meituanOpenLogin(prefillPhone = '') {
    return request<{
      browserOpen: boolean;
      nativeBrowserOpen?: boolean;
      desktopInteractive?: boolean;
      loggedIn: boolean;
      message: string;
    }>('/api/meituan/login', { method: 'POST', body: JSON.stringify({ prefillPhone }) });
  },
  meituanOpenVerify(url = '') {
    return request<MeituanOpenVerifyResponse>('/api/meituan/open-verify', {
      method: 'POST',
      body: JSON.stringify(url ? { url } : {}),
    });
  },
  meituanCloseWindow() {
    return request<{ browserOpen: boolean; loggedIn: boolean }>('/api/meituan/close', {
      method: 'POST',
    });
  },
  meituanLiveViewStart(mode: 'h5' | 'pc' | 'verify' | 'current' = 'h5', url = '') {
    return request<MeituanLiveViewFrame>('/api/meituan/live-view/start', {
      method: 'POST',
      body: JSON.stringify({ mode, url }),
    });
  },
  meituanLiveViewFrame() {
    return request<MeituanLiveViewFrame>('/api/meituan/live-view/frame');
  },
  meituanLiveViewInput(action: {
    type: 'click' | 'drag' | 'text' | 'key' | 'wheel' | 'reload';
    x?: number;
    y?: number;
    toX?: number;
    toY?: number;
    text?: string;
    key?: string;
    deltaX?: number;
    deltaY?: number;
  }) {
    return request<MeituanLiveViewFrame>('/api/meituan/live-view/input', {
      method: 'POST',
      body: JSON.stringify(action),
    });
  },
  meituanLiveViewStop() {
    return request<{ active: boolean; loggedIn: boolean }>('/api/meituan/live-view/stop', {
      method: 'POST',
    });
  },
  meituanOpenCheckout(payload: string | MeituanOpenTarget) {
    const body = typeof payload === 'string' ? { url: payload } : payload;
    return request<MeituanOpenCheckoutResponse>('/api/meituan/open-checkout', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  meituanCartHandoff(restaurantId: string, items: MeituanCartHandoffItem[]) {
    return request<MeituanCartHandoffResponse>('/api/meituan/cart-handoff', {
      method: 'POST',
      body: JSON.stringify({ restaurantId, items }),
    });
  },
  meituanSyncOrders() {
    return request<MeituanSyncOrdersResponse>('/api/meituan/sync-orders', {
      method: 'POST',
    });
  },
  meituanCoupons(refresh = false) {
    return request<MeituanCouponsResponse>(
      `/api/meituan/coupons?refresh=${refresh ? 'true' : 'false'}`,
    );
  },
  meituanSyncCoupons() {
    return request<MeituanCouponsResponse>('/api/meituan/sync-coupons', {
      method: 'POST',
    });
  },
  shopMenu(restaurantId: string, refresh = false, signal?: AbortSignal) {
    const query = refresh ? '?refresh=true' : '';
    return request<ShopMenuResponse>(
      `/api/meituan/shop/${encodeURIComponent(restaurantId)}/menu${query}`,
      signal ? { signal } : {},
    );
  },
  marketplaceFeed(
    params: {
      platform?: string;
      category?: string;
      q?: string;
      sort?:
        | 'comprehensive'
        | 'coupon_value'
        | 'cheapest'
        | 'sales'
        | 'rating'
        | 'speed'
        | 'min_order'
        | 'distance'
        | string;
      refresh?: boolean;
      page?: number;
      loadMore?: boolean;
      freeDelivery?: boolean;
      fastDelivery?: boolean;
      highRating?: boolean;
      hasDiscount?: boolean;
      maxAfterCoupon?: number;
      couponSprint?: boolean;
    } = {},
    signal?: AbortSignal,
  ) {
    const qs = new URLSearchParams();
    if (params.platform) qs.set('platform', params.platform);
    if (params.category) qs.set('category', params.category);
    if (params.q) qs.set('q', params.q);
    if (params.sort) qs.set('sort', params.sort);
    if (params.refresh) qs.set('refresh', 'true');
    if (params.page && params.page > 0) qs.set('page', String(params.page));
    if (params.loadMore) qs.set('loadMore', 'true');
    if (params.freeDelivery) qs.set('freeDelivery', 'true');
    if (params.fastDelivery) qs.set('fastDelivery', 'true');
    if (params.highRating) qs.set('highRating', 'true');
    if (params.hasDiscount) qs.set('hasDiscount', 'true');
    if (
      typeof params.maxAfterCoupon === 'number' &&
      Number.isFinite(params.maxAfterCoupon) &&
      params.maxAfterCoupon > 0
    ) {
      qs.set('maxAfterCoupon', String(params.maxAfterCoupon));
    }
    if (params.couponSprint) qs.set('couponSprint', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<MarketplaceFeedResponse>(
      `/api/marketplace/feed${suffix}`,
      signal ? { signal } : {},
    );
  },
  aiConfig() {
    return request<import('./types').AiConfigResponse>('/api/ai/config');
  },
  updateAiConfig(payload: {
    enabled: boolean;
    provider: string;
    baseUrl: string;
    model: string;
    apiKey?: string;
    clearApiKey?: boolean;
  }) {
    return request<import('./types').AiConfigResponse>('/api/ai/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
  testAiConfig(payload?: {
    provider?: string;
    baseUrl?: string;
    model?: string;
    apiKey?: string;
  }) {
    return request<import('./types').AiTestResponse>(
      '/api/ai/test',
      {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      },
      18000,
    );
  },
  shopAddons(
    restaurantId: string,
    gap: number,
    excludeIds: string[] = [],
    limit = 5,
    signal?: AbortSignal,
  ) {
    const qs = new URLSearchParams({
      gap: String(Math.max(0.5, Number(gap.toFixed(2)))),
      limit: String(limit),
    });
    if (excludeIds.length > 0) {
      qs.set('excludeIds', excludeIds.join(','));
    }
    return request<import('./types').ShopAddonsResponse>(
      `/api/marketplace/shop/${encodeURIComponent(restaurantId)}/addons?${qs.toString()}`,
      signal ? { signal } : {},
    );
  },
  homeShowcase(
    limit = 6,
    maxPrice?: number,
    mode?: HomeShowcaseMode,
    signal?: AbortSignal,
  ) {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (typeof maxPrice === 'number' && Number.isFinite(maxPrice) && maxPrice > 0) {
      qs.set('maxPrice', String(maxPrice));
    }
    if (mode) {
      qs.set('mode', mode);
    }
    return request<import('./types').HomeShowcaseResponse>(
      `/api/home/showcase?${qs.toString()}`,
      signal ? { signal } : {},
    );
  },
};
