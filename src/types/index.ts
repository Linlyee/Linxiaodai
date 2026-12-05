export type SpiceLevel = 'none' | 'mild' | 'medium' | 'hot';

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  role: 'customer';
  preferences: {
    spiceLevel: SpiceLevel;
    allergies: string[];
    dislikedIngredients: string[];
    budgetMin: number;
    budgetMax: number;
    favoriteCuisines: string[];
  };
}

export interface DiscountTier {
  threshold: number;
  discount: number;
}

export type FeeTagLevel = 'honest' | 'normal' | 'assassin';

export interface FeeTag {
  level: FeeTagLevel;
  label: string;
}

export type ComboReason =
  | ''
  | 'min_order'
  | 'coupon'
  | 'min_order_and_coupon'
  | 'coupon_sprint';

export interface ExpiringCoupon {
  id?: string;
  title: string;
  amount: number;
  threshold: number;
  priceLimit?: string;
  validTimeDesc?: string;
  expireLabel: string;
  hoursLeft: number | null;
  scope?: 'platform' | 'shenquan' | 'shop' | string;
}

export interface SavingsSummary {
  totalSaved: number;
  totalSpend: number;
  avgMealSpend: number;
  equivalentFreeMeals: number;
  orderCount: number;
  realOrderCount: number;
  hasRealOrders: boolean;
  dataSource: 'real_meituan' | 'demo_orders' | 'empty';
  activeCouponCount: number;
  activeCouponTotalValue: number;
  maxSingleCouponAmount: number;
  expiringSoonCoupon: ExpiringCoupon | null;
}

export interface MeituanCoupon {
  id: string;
  title: string;
  amount: number;
  threshold: number;
  priceLimit: string;
  validTimeDesc: string;
  useLimits: string;
  scope: 'platform' | 'shenquan' | 'shop';
  poiId?: string | null;
  shopName?: string | null;
  count?: number;
  isExpiringSoon?: boolean;
  expireLabel?: string;
  hoursLeft?: number | null;
}

export interface BestShopCoupon {
  title: string;
  amount: number;
  threshold: number;
  priceLimit: string;
  isExpiringSoon?: boolean;
  expireLabel?: string;
  hoursLeft?: number | null;
}

export interface MenuItemSku {
  id: string;
  spec: string;
  price: number;
  originalPrice?: number | null;
  boxFee?: number;
  stock?: number;
}

export interface MenuItemAttrGroup {
  name: string;
  values: Array<{ id: string; value: string }>;
}

export interface MenuItemSpecs {
  skus: MenuItemSku[];
  attrs: MenuItemAttrGroup[];
}

export interface SpecSelection {
  selectedSpec?: string;
  selectedSkuId?: string;
  unitPrice?: number;
  boxFee?: number;
}

export interface Restaurant {
  id: string;
  name: string;
  description: string;
  rating: number;
  ratingCount: number;
  categories: string[];
  address: string;
  deliveryFee: number;
  minOrderAmount: number;
  avgDeliveryTime: number;
  openingHours: string;
  phone: string;
  imageUrl: string;
  isOpen?: boolean;
  sourceType?: 'demo' | 'live_real' | 'mock_crawler' | string;
  distanceKm?: number | null;
  discountRule?: string;
  discountTiers?: DiscountTier[];
  supportsShenquan?: boolean;
}

export interface MenuItem {
  id: string;
  restaurantId: string;
  name: string;
  description: string;
  price: number;
  originalPrice?: number;
  category: string;
  spiceLevel: SpiceLevel;
  ingredients: string[];
  allergens: string[];
  tags: string[];
  calories: number;
  salesCount: number;
  rating: number;
  stock: number;
  isAvailable: boolean;
  imageUrl?: string;
  boxFee?: number;
  specs?: MenuItemSpecs | null;
}

export interface RecommendationResult {
  restaurant: Restaurant;
  menuItems: MenuItem[];
  totalPrice: number;
  deliveryFee: number;
  estimatedDeliveryTime: number;
  reason: string;
  score: number;
  heatScore: number;
  dataStatus: 'demo' | 'synced';
  syncedAt: string | null;
  pricing?: {
    itemPrice: number;
    originalItemPrice: number;
    deliveryFee: number;
    boxFee?: number;
    promoDiscount?: number;
    couponDiscount?: number;
    appliedCouponTitle?: string | null;
    estimatedPayable: number;
    estimatedAfterCoupon?: number;
    isCouponCombo?: boolean;
    comboNote?: string;
    comboReason?: ComboReason;
    isCouponSprint?: boolean;
    sprintOverspend?: number | null;
    meetsMinOrder?: boolean;
    minOrderGap?: number;
    minOrderAmount?: number;
    extraFeeTotal?: number;
    extraFeeRatio?: number;
    feeTag?: FeeTag;
    savings: number;
    budgetScope: 'item' | 'delivered';
    matchedPrice: number;
    disclaimer: string;
  };
  freshness?: {
    status: 'live' | 'recent' | 'stale' | 'demo';
    label: string;
    syncedAt: string | null;
  };
  provider: {
    key: string;
    name: string;
    orderUrl: string | null;
    deeplink?: string;
    badge?: string;
  };
}

export interface ProviderSource {
  key: string;
  name: string;
  status: 'demo' | 'authorized' | 'error';
  syncMode: string;
  lastSyncedAt: string | null;
  lastError: string | null;
  restaurantCount: number;
  orderRedirectEnabled: boolean;
}

export interface BlindBoxFortune {
  rarity: 'SSR' | 'SR' | 'R' | string;
  rarityLabel: string;
  omen: string;
  luckyTag: string;
  quip: string;
}

export interface BlindBoxOpenResult {
  boxId: string;
  conversationId?: string;
  messageId?: string;
  recommendation: RecommendationResult;
  alternatives: RecommendationResult[];
  fortune?: BlindBoxFortune;
  dataStatus: 'demo' | 'synced';
  message: string;
}

export interface ExtractedRequirements {
  peopleCount?: number;
  budget?: { min: number; max: number };
  budgetScope?: 'item' | 'delivered';
  cuisines?: string[];
  spiceLevel?: SpiceLevel;
  mustAvoid?: string[];
  deliveryTimeLimit?: number;
  sortBy?: 'sales' | 'rating' | 'speed' | 'value';
  mealTime?: 'breakfast' | 'lunch' | 'dinner';
  additionalNotes?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  recommendations?: RecommendationResult[];
  blindBoxId?: string;
  aiEngine?: 'llm' | 'local_buddy';
  aiModel?: string;
  fallbackReason?: string | null;
  createdAt: string;
  isError?: boolean;
  retryPrompt?: string;
}

export interface SavedAddressEntry {
  address: string;
  lat: number | null;
  lng: number | null;
  source?: 'gps' | 'manual' | 'meituan_synced' | 'ip';
}

export interface MeituanOpenTarget {
  url?: string;
  restaurantId?: string;
  orderId?: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface CartItem {
  id: string;
  menuItem: MenuItem;
  restaurant: Restaurant;
  quantity: number;
  selectedSpec?: string;
  selectedSkuId?: string;
  unitPrice?: number;
  boxFee?: number;
}

export interface CheckoutQuote {
  restaurant: Restaurant | null;
  platformOrderUrl?: string | null;
  platformReady?: boolean;
  urlType?: string | null;
  items: Array<{
    menuItem: MenuItem;
    requestedQuantity: number;
    quantity: number;
    previousPrice: number;
    currentPrice: number;
    selectedSpec?: string;
    selectedSkuId?: string;
    boxFee?: number;
  }>;
  unavailableItems: Array<{ name: string; reason: string }>;
  quantityAdjustments: Array<{ name: string; fromQuantity: number; toQuantity: number }>;
  previousSubtotal: number;
  currentSubtotal: number;
  previousDeliveryFee: number;
  deliveryFee: number;
  boxFee?: number;
  promoDiscount?: number;
  appliedPromoLabel?: string | null;
  nextPromoHint?: string | null;
  preCouponTotal?: number;
  couponDiscount?: number;
  appliedCoupon?: MeituanCoupon | null;
  nextCouponHint?: string | null;
  estimatedAfterCoupon?: number;
  availableCoupons?: MeituanCoupon[];
  previousTotal: number;
  currentTotal: number;
  totalAmount?: number;
  minOrderGap: number;
  meetsMinOrder?: boolean;
  extraFeeTotal?: number;
  extraFeeRatio?: number;
  feeTag?: FeeTag;
  expiringSoon?: ExpiringCoupon | null;
  priceChanged: boolean;
  deliveryFeeChanged: boolean;
  canCheckout: boolean;
  notice: string;
  quotedAt: string;
}

export type SavedMealOccasion = 'anytime' | 'workday' | 'reward' | 'together' | 'light';

export interface SavedMeal {
  id: string;
  title: string;
  occasion: SavedMealOccasion;
  reason: string;
  restaurant: Restaurant | null;
  menuItemIds: string[];
  menuItems: MenuItem[];
  snapshotTotal: number;
  currentTotal: number;
  priceChanged: boolean;
  isAvailable: boolean;
  unavailableCount: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export type OrderStatus =
  | 'pending_payment'
  | 'paid'
  | 'accepted'
  | 'preparing'
  | 'ready_for_pickup'
  | 'picked_up'
  | 'delivering'
  | 'completed'
  | 'cancelled';

export interface OrderFulfillment {
  providerKey: string;
  providerName: string;
  externalOrderId?: string | null;
  mode: 'demo' | 'platform';
  isLive: boolean;
  trackingMode: 'simulated' | 'provider_callback';
  trackingUrl: string | null;
  notice: string;
  lastSyncedAt: string;
  estimatedArrivalAt: string | null;
  progressPercent: number;
  currentAction: string;
  nextMilestone: string | null;
  delayStatus: 'on_time' | 'delayed';
  fulfillmentOrigin?: 'simulated' | 'synced_meituan' | 'webhook';
  isRealOrder?: boolean;
  isRealMeituan?: boolean;
  rider: {
    displayName: string;
    vehicle: string;
    status: string;
  } | null;
}

export interface Order {
  id: string;
  restaurantId?: string;
  restaurantName: string;
  items: Array<{
    id: string;
    menuItemId: string;
    name: string;
    price: number;
    quantity: number;
    imageUrl?: string;
    selectedSpec?: string | null;
    selectedSkuId?: string | null;
    boxFee?: number;
  }>;
  subtotal: number;
  boxFee?: number;
  deliveryFee: number;
  promoDiscount?: number;
  couponDiscount?: number;
  appliedCoupon?: MeituanCoupon | null;
  total: number;
  status: OrderStatus;
  estimatedDeliveryTime: number;
  createdAt: string;
  updatedAt: string;
  address?: string;
  note?: string;
  isRealMeituan?: boolean;
  isDemoOrder?: boolean;
  restaurantSourceType?: string;
  providerKey?: string;
  fulfillment: OrderFulfillment;
  events?: Array<{ status: OrderStatus; note: string; createdAt: string }>;
  reflection?: MealReflection | null;
}

export interface ReorderPreview {
  orderId: string;
  restaurant: Restaurant | null;
  items: Array<{
    menuItem: MenuItem;
    quantity: number;
    previousPrice: number;
    currentPrice: number;
    selectedSpec?: string | null;
    selectedSkuId?: string | null;
    boxFee?: number;
  }>;
  unavailableItems: Array<{ name: string; reason: string }>;
  quantityAdjustments: Array<{ name: string; fromQuantity: number; toQuantity: number }>;
  originalSubtotal: number;
  originalDeliveryFee: number;
  originalTotal: number;
  currentSubtotal: number;
  deliveryFee: number;
  boxFee?: number;
  promoDiscount?: number;
  couponDiscount?: number;
  currentTotal: number;
  priceChanged: boolean;
  deliveryFeeChanged: boolean;
  canReorder: boolean;
  notice: string;
}

export type MealMood = 'delighted' | 'comforted' | 'satisfied' | 'not_for_me';
export type TasteTag = 'flavorful' | 'just_right' | 'fresh' | 'generous' | 'fast' | 'surprising' | 'reorder';

export interface MealReflection {
  mood: MealMood;
  tags: TasteTag[];
  note: string;
  createdAt: string;
}

export interface TasteProfile {
  checkInCount: number;
  level: number;
  levelName: string;
  nextLevelAt: number | null;
  favoriteCuisines: string[];
  topTags: TasteTag[];
  dominantMood: MealMood | null;
  savingsSummary?: SavingsSummary;
}

export interface TastePassportStamp {
  cuisine: string;
  label: string;
  description: string;
  unlocked: boolean;
  orderCount: number;
  unlockedAt: string | null;
}

export interface TastePassport {
  stamps: TastePassportStamp[];
  unlockedCount: number;
  totalStamps: number;
  completedOrderCount: number;
  explorerPoints: number;
  weeklyDistinctCount: number;
  weeklyGoal: number;
  weeklyCompleted: boolean;
  suggestedCuisine: string | null;
  reflectionCount?: number;
  hasRealOrders?: boolean;
}

export interface WeeklyTasteRecap {
  weekOffset: number;
  period: { start: string; end: string; label: string };
  hasData: boolean;
  orderCount: number;
  itemCount: number;
  totalSpent: number;
  averageOrderValue: number;
  activeDays: number;
  distinctCuisineCount: number;
  topCuisine: string | null;
  topRestaurant: string | null;
  dominantMood: MealMood | null;
  topTags: TasteTag[];
  mealMoment: { key: string; label: string } | null;
  persona: { title: string; summary: string };
  challenge: { cuisine: string; title: string; description: string; prompt: string };
  shareText: string | null;
}

export interface DiningRoomCandidate {
  index: number;
  votes: number;
  restaurant: Restaurant;
  menuItems: MenuItem[];
  totalPrice: number;
  deliveryFee: number;
  estimatedDeliveryTime: number;
  reason: string;
  pricing?: RecommendationResult['pricing'];
  provider?: RecommendationResult['provider'];
  dataStatus?: 'demo' | 'synced';
  syncedAt?: string | null;
  freshness?: RecommendationResult['freshness'];
  comboSummary?: string;
  isCouponCombo?: boolean;
}

export interface DiningRoom {
  id: string;
  code: string;
  title: string;
  status: 'open' | 'decided' | 'closed' | 'expired';
  isHost: boolean;
  participants: Array<{ id: string; name: string; isHost: boolean; hasVoted: boolean }>;
  candidates: DiningRoomCandidate[];
  myVote: number | null;
  totalVotes: number;
  consensusIndex: number | null;
  createdAt: string;
  expiresAt: string;
}

export interface UserProfileUpdatePayload {
  spicePreference?: SpiceLevel;
  budgetMin?: number | null;
  budgetMax?: number | null;
  favoriteCuisines?: string[];
  allergies?: string[];
  dislikedIngredients?: string[];
}

export interface CravingQuizResult {
  profile: {
    title: string;
    badge: string;
    summary: string;
    spiceLevel: SpiceLevel;
    budgetMax: number;
    cuisines: string[];
    prompt: string;
  };
  recommendations: RecommendationResult[];
  savedToProfile: boolean;
}

export interface ApiResponse<T> {
  success: boolean;
  data: T;
  error?: string;
}

export interface AiProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  requiresKey: boolean;
  hint: string;
}

export interface AiConfigResponse {
  enabled: boolean;
  provider: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  activeEngine: 'llm' | 'local_buddy';
  presets: AiProviderPreset[];
}

export interface AiTestResponse {
  ok: boolean;
  latencyMs: number;
  replyPreview: string;
  error: string;
}

export interface ShopDealPreview {
  originalTotal: number;
  afterCouponTotal: number;
  totalSavings: number;
  couponTitle?: string | null;
  couponAmount: number;
  promoDiscount: number;
  isCouponCombo?: boolean;
  highlightTag: string;
  comboSummary: string;
  comboNote?: string;
  comboItems?: MenuItem[];
  comboReason?: ComboReason;
  isCouponSprint?: boolean;
  sprintOverspend?: number | null;
  meetsMinOrder?: boolean;
  minOrderGap?: number;
  minOrderAmount?: number;
  boxFee?: number;
  deliveryFee?: number;
  extraFeeTotal?: number;
  extraFeeRatio?: number;
  feeTag?: FeeTag;
}

export interface ShopAddonSuggestion {
  item: MenuItem;
  meetsGap: boolean;
  extraOverGap: number;
  remainingAfterAdd: number;
  reason: string;
}

export interface ShopAddonsResponse {
  restaurantId: string;
  restaurantName: string;
  gap: number;
  items: ShopAddonSuggestion[];
}

export type HomeShowcaseMode = 'value' | 'coupon_sprint';

export interface HomeShowcaseCard {
  restaurant: Restaurant;
  menuItem: MenuItem;
  comboItems: MenuItem[];
  isCouponCombo: boolean;
  originalPrice: number;
  estimatedAfterCoupon: number;
  couponDiscount: number;
  savings: number;
  dealBadge: string;
  buddyLine: string;
  isRealShop: boolean;
  meetsMinOrder?: boolean;
  minOrderGap?: number;
  minOrderAmount?: number;
  boxFee?: number;
  deliveryFee?: number;
  extraFeeTotal?: number;
  extraFeeRatio?: number;
  feeTag?: FeeTag;
  comboReason?: ComboReason;
  comboNote?: string;
  comboSummary?: string;
  isCouponSprint?: boolean;
  sprintOverspend?: number | null;
}

export interface HomeShowcaseResponse {
  mode?: HomeShowcaseMode;
  greeting: {
    key: string;
    meal: string;
    tag: string;
    greeting: string;
    sub: string;
  };
  couponBanner: {
    count: number;
    maxAmount: number;
    topTitle: string;
    priceLimit: string;
    expiringSoon?: ExpiringCoupon | null;
    sprintTargetCoupon?: ExpiringCoupon | null;
  } | null;
  sprintCoupon?: ExpiringCoupon | null;
  aiEngine: 'llm' | 'local_buddy';
  aiModel: string;
  isRealMode: boolean;
  cards: HomeShowcaseCard[];
}
