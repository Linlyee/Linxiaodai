/**
 * 林小呆 · GitHub Pages 公开在线体验纯前端演示引擎（浏览器内运行 + localStorage 持久化）
 *
 * 仅在静态托管环境（VITE_STATIC_DEMO=true 或 *.github.io 且未配置后端地址）下按需懒加载。
 * 本地全栈模式不会执行本模块，也不影响本地 FastAPI 后端与单元测试。
 */
import type {
  AiConfigResponse,
  AiTestResponse,
  BestShopCoupon,
  BlindBoxOpenResult,
  CartItem,
  ChatMessage,
  CheckoutQuote,
  ComboReason,
  ConversationSummary,
  CravingQuizResult,
  DiningRoom,
  DiningRoomCandidate,
  ExpiringCoupon,
  ExtractedRequirements,
  FeeTag,
  HomeShowcaseCard,
  HomeShowcaseMode,
  HomeShowcaseResponse,
  MealMood,
  MeituanCoupon,
  MenuItem,
  Order,
  OrderStatus,
  ProviderSource,
  RecommendationResult,
  ReorderPreview,
  Restaurant,
  SavedMeal,
  SavedMealOccasion,
  SavingsSummary,
  ShopAddonsResponse,
  ShopDealPreview,
  SpiceLevel,
  TastePassport,
  TasteProfile,
  TasteTag,
  UserProfile,
  UserProfileUpdatePayload,
  WeeklyTasteRecap,
} from './types';
import type {
  LocationIpResponse,
  LocationReverseGeocodeResponse,
  LocationSearchResponse,
  MarketplaceFeedResponse,
  MeituanCartHandoffResponse,
  MeituanCouponsResponse,
  MeituanStatusResponse,
  ShopMenuResponse,
} from './api';

const STORAGE_KEY = 'linxiaodai:static-demo:v1';

interface DemoConversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
  extractedRequirements: ExtractedRequirements;
}

interface DemoState {
  loggedOut: boolean;
  user: UserProfile;
  location: { lat: number; lng: number; address: string; source: string };
  conversations: DemoConversation[];
  orders: Order[];
  savedMeals: SavedMeal[];
  diningRooms: DiningRoom[];
  likedRestaurantIds: string[];
  dislikedRestaurantIds: string[];
  aiConfig: {
    enabled: boolean;
    provider: string;
    baseUrl: string;
    model: string;
  };
}

function roundMoney(v: number): number {
  return Math.round((Number(v) || 0) * 100) / 100;
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

// ---------------------------------------------------------------------------
// 精选脱敏演示门店（10 家多品类）与完整菜单（50 道菜，含多规格/打包费/过敏原）
// ---------------------------------------------------------------------------

const DEMO_RESTAURANTS: Restaurant[] = [
  {
    id: 'demo-shop-xijie',
    name: '阿香脆炸串·酸辣粉',
    description: '现炸脆骨盐酥鸡与手打红油酸辣粉，满减叠神券十几块吃撑。',
    rating: 4.8,
    ratingCount: 3680,
    categories: ['炸鸡炸串', '粉面粥', '小吃快餐'],
    address: '示范商圈·食味坊 B1 层',
    deliveryFee: 0,
    minOrderAmount: 25,
    avgDeliveryTime: 24,
    openingHours: '10:00-23:30',
    phone: '400-000-1001',
    imageUrl: 'https://images.unsplash.com/photo-1562967914-608f82629710?auto=format&fit=crop&w=600&q=80',
    isOpen: true,
    sourceType: 'demo',
    distanceKm: 1.2,
    discountRule: '满25减3 · 支持美团神券',
    discountTiers: [
      { threshold: 25, discount: 3 },
      { threshold: 45, discount: 6 },
    ],
    supportsShenquan: true,
  },
  {
    id: 'demo-shop-malatang',
    name: '骨汤鲜烫麻辣烫',
    description: '每日牛骨慢熬 6 小时浓汤，自选荤素套餐免配送费。',
    rating: 4.9,
    ratingCount: 5420,
    categories: ['麻辣烫', '火锅冒菜', '川湘菜'],
    address: '示范商圈·星光美食街 18 号',
    deliveryFee: 0.5,
    minOrderAmount: 20,
    avgDeliveryTime: 22,
    openingHours: '10:30-23:00',
    phone: '400-000-1002',
    imageUrl: 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?auto=format&fit=crop&w=600&q=80',
    isOpen: true,
    sourceType: 'demo',
    distanceKm: 1.5,
    discountRule: '满20减2 · 支持神券叠减',
    discountTiers: [
      { threshold: 20, discount: 2 },
      { threshold: 35, discount: 4 },
    ],
    supportsShenquan: true,
  },
  {
    id: 'demo-shop-burger',
    name: '酥脆手作鸡排堡',
    description: '现炸大块原切鸡腿排，15 分钟极速送达的工作日救星。',
    rating: 4.7,
    ratingCount: 4120,
    categories: ['汉堡炸鸡', '小吃快餐'],
    address: '示范商圈·青年广场 1 层',
    deliveryFee: 0,
    minOrderAmount: 18,
    avgDeliveryTime: 18,
    openingHours: '09:00-23:30',
    phone: '400-000-1003',
    imageUrl: 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=600&q=80',
    isOpen: true,
    sourceType: 'demo',
    distanceKm: 0.9,
    discountRule: '免配送费 · 满30减4',
    discountTiers: [{ threshold: 30, discount: 4 }],
    supportsShenquan: true,
  },
  {
    id: 'demo-shop-shaola',
    name: '深井明炉烧腊饭',
    description: '脆皮烧鸭配蜜汁叉烧，浇头热乎量大，打工人的安心盖浇饭。',
    rating: 4.8,
    ratingCount: 2890,
    categories: ['盖浇饭', '粤菜茶点', '主食简餐'],
    address: '示范商圈·粤味巷 6 号',
    deliveryFee: 1,
    minOrderAmount: 20,
    avgDeliveryTime: 26,
    openingHours: '10:30-21:30',
    phone: '400-000-1004',
    imageUrl: 'https://images.unsplash.com/photo-1512058564366-18510be2db19?auto=format&fit=crop&w=600&q=80',
    isOpen: true,
    sourceType: 'demo',
    distanceKm: 1.8,
    discountRule: '满28减3 · 餐盒仅¥1',
    discountTiers: [{ threshold: 28, discount: 3 }],
    supportsShenquan: true,
  },
  {
    id: 'demo-shop-noodle',
    name: '山城现浇豌杂小面',
    description: '软糯耙豌豆配秘制杂酱，干拌汤面任选，香辣过瘾。',
    rating: 4.9,
    ratingCount: 3340,
    categories: ['粉面粥', '川湘菜'],
    address: '示范商圈·南门小吃街 9 号',
    deliveryFee: 0,
    minOrderAmount: 15,
    avgDeliveryTime: 20,
    openingHours: '07:30-22:30',
    phone: '400-000-1005',
    imageUrl: 'https://images.unsplash.com/photo-1582878826629-29b7ad1cdc43?auto=format&fit=crop&w=600&q=80',
    isOpen: true,
    sourceType: 'demo',
    distanceKm: 1.1,
    discountRule: '低起送 ¥15 · 免配送',
    discountTiers: [{ threshold: 25, discount: 3 }],
    supportsShenquan: true,
  },
  {
    id: 'demo-shop-salad',
    name: '青禾谷物轻食碗',
    description: '慢烤鸡胸配杂粮糙米与油醋汁，热量清晰透明，减脂不挨饿。',
    rating: 4.8,
    ratingCount: 1960,
    categories: ['轻食沙拉', '主食简餐'],
    address: '示范商圈·绿洲大厦 2 层',
    deliveryFee: 1.5,
    minOrderAmount: 20,
    avgDeliveryTime: 25,
    openingHours: '09:30-21:00',
    phone: '400-000-1006',
    imageUrl: 'https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=600&q=80',
    isOpen: true,
    sourceType: 'demo',
    distanceKm: 1.4,
    discountRule: '满32减4 · 支持神券',
    discountTiers: [{ threshold: 32, discount: 4 }],
    supportsShenquan: true,
  },
  {
    id: 'demo-shop-tea',
    name: '山野鲜茗·原叶奶茶',
    description: '茉莉初雪与乌龙鲜乳茶，低糖轻负担，两杯叠券最划算。',
    rating: 4.9,
    ratingCount: 6250,
    categories: ['奶茶甜品', '饮品'],
    address: '示范商圈·中心广场一层',
    deliveryFee: 1,
    minOrderAmount: 20,
    avgDeliveryTime: 19,
    openingHours: '09:30-23:00',
    phone: '400-000-1007',
    imageUrl: 'https://images.unsplash.com/photo-1558857563-b371033873b8?auto=format&fit=crop&w=600&q=80',
    isOpen: true,
    sourceType: 'demo',
    distanceKm: 0.8,
    discountRule: '支持满35减16神券',
    discountTiers: [{ threshold: 35, discount: 3 }],
    supportsShenquan: true,
  },
  {
    id: 'demo-shop-korean',
    name: '首尔双拼脆皮炸鸡',
    description: '蜂蜜芥末与甜辣蒜香双拼，外酥里嫩，追剧夜宵必点。',
    rating: 4.7,
    ratingCount: 2510,
    categories: ['汉堡炸鸡', '日韩料理', '夜宵烧烤'],
    address: '示范商圈·东街食集 3 层',
    deliveryFee: 2,
    minOrderAmount: 25,
    avgDeliveryTime: 29,
    openingHours: '11:00-01:30',
    phone: '400-000-1008',
    imageUrl: 'https://images.unsplash.com/photo-1626082927389-6cd097cdc6ec?auto=format&fit=crop&w=600&q=80',
    isOpen: true,
    sourceType: 'demo',
    distanceKm: 2.1,
    discountRule: '满35减5 · 夜宵神券可用',
    discountTiers: [{ threshold: 35, discount: 5 }],
    supportsShenquan: true,
  },
  {
    id: 'demo-shop-congee',
    name: '潮汕现熬砂锅粥',
    description: '明火砂锅现熬绵密白粥，皮蛋瘦肉与干贝鲜虾暖胃又实惠。',
    rating: 4.8,
    ratingCount: 1780,
    categories: ['粉面粥', '粤菜茶点'],
    address: '示范商圈·康乐路 42 号',
    deliveryFee: 0,
    minOrderAmount: 18,
    avgDeliveryTime: 27,
    openingHours: '07:00-23:00',
    phone: '400-000-1009',
    imageUrl: 'https://images.unsplash.com/photo-1547592166-23ac45744acd?auto=format&fit=crop&w=600&q=80',
    isOpen: true,
    sourceType: 'demo',
    distanceKm: 1.6,
    discountRule: '免配送费 · 暖胃低负担',
    discountTiers: [{ threshold: 25, discount: 2 }],
    supportsShenquan: true,
  },
  {
    id: 'demo-shop-donburi',
    name: '炙烤肥牛滑蛋盖饭',
    description: '现炒洋葱肥牛浇头配温泉蛋（含演示高配送费对比样本）。',
    rating: 4.6,
    ratingCount: 1120,
    categories: ['日韩料理', '盖浇饭'],
    address: '远郊创意园区 B 座',
    deliveryFee: 6.5,
    minOrderAmount: 30,
    avgDeliveryTime: 42,
    openingHours: '10:30-21:30',
    phone: '400-000-1010',
    imageUrl: 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=600&q=80',
    isOpen: true,
    sourceType: 'demo',
    distanceKm: 4.2,
    discountRule: '配送+打包偏高样本',
    discountTiers: [{ threshold: 40, discount: 3 }],
    supportsShenquan: false,
  },
];

const DEMO_MENU_ITEMS: MenuItem[] = [
  // 1. 阿香脆炸串·酸辣粉
  {
    id: 'item-xj-1',
    restaurantId: 'demo-shop-xijie',
    name: '红油扁担·酸辣粉（1碗）',
    description: '手打红薯粉配酥黄豆与秘制醋香红油，酸辣开胃。',
    price: 18.8,
    originalPrice: 22.8,
    category: '招牌主食',
    spiceLevel: 'medium',
    ingredients: ['红薯粉', '黄豆', '花生碎', '酸菜'],
    allergens: ['花生'],
    tags: ['热销', '酸辣过瘾'],
    calories: 460,
    salesCount: 1280,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?auto=format&fit=crop&w=480&q=80',
    specs: {
      skus: [
        { id: 'sku-xj-1-a', spec: '标准碗', price: 18.8, originalPrice: 22.8, boxFee: 1, stock: 99 },
        { id: 'sku-xj-1-b', spec: '加粉加肥肠', price: 24.8, originalPrice: 28.8, boxFee: 1, stock: 99 },
      ],
      attrs: [
        {
          name: '辣度',
          values: [
            { id: 'sp-1', value: '微辣' },
            { id: 'sp-2', value: '中辣' },
            { id: 'sp-3', value: '特辣' },
          ],
        },
        {
          name: '配料',
          values: [
            { id: 'ing-1', value: '正常放葱花香菜' },
            { id: 'ing-2', value: '不要香菜' },
          ],
        },
      ],
    },
  },
  {
    id: 'item-xj-2',
    restaurantId: 'demo-shop-xijie',
    name: '脆骨盐酥鸡（份）',
    description: '金黄焦脆无骨鸡腿肉配脆骨，外酥里嫩越嚼越香。',
    price: 16.8,
    originalPrice: 19.8,
    category: '招牌炸串',
    spiceLevel: 'mild',
    ingredients: ['鸡腿肉', '鸡脆骨', '胡椒盐'],
    allergens: [],
    tags: ['热销', '神券凑单神器'],
    calories: 380,
    salesCount: 1520,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1562967914-608f82629710?auto=format&fit=crop&w=480&q=80',
    specs: {
      skus: [
        { id: 'sku-xj-2-a', spec: '单人份', price: 16.8, originalPrice: 19.8, boxFee: 0, stock: 99 },
        { id: 'sku-xj-2-b', spec: '双人解馋份', price: 25.8, originalPrice: 29.8, boxFee: 0, stock: 99 },
      ],
      attrs: [
        {
          name: '口味',
          values: [
            { id: 'fl-1', value: '椒盐微辣' },
            { id: 'fl-2', value: '甘梅不辣' },
            { id: 'fl-3', value: '孜然中辣' },
          ],
        },
      ],
    },
  },
  {
    id: 'item-xj-3',
    restaurantId: 'demo-shop-xijie',
    name: '开心淀粉肠（2串）',
    description: '外皮开花焦脆，撒满孜然辣粉，凑起送最香小食。',
    price: 6.9,
    originalPrice: 9.0,
    category: '凑单小食',
    spiceLevel: 'mild',
    ingredients: ['淀粉肠', '孜然'],
    allergens: [],
    tags: ['高分凑单', '性价比'],
    calories: 210,
    salesCount: 2100,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1529042410759-befb1204b468?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-xj-4',
    restaurantId: 'demo-shop-xijie',
    name: '鲜炸大鸡腿（1个）',
    description: '整只带骨脆皮大鸡腿，咬开滋滋冒汁。',
    price: 18.2,
    originalPrice: 22.0,
    category: '招牌炸串',
    spiceLevel: 'none',
    ingredients: ['鸡腿', '面包糠'],
    allergens: ['麸质'],
    tags: ['热销', '肉食满足'],
    calories: 420,
    salesCount: 980,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1626082927389-6cd097cdc6ec?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-xj-5',
    restaurantId: 'demo-shop-xijie',
    name: '冰镇酸梅汤（500ml）',
    description: '古法熬制乌梅山楂解腻饮品。',
    price: 6.5,
    originalPrice: 8.0,
    category: '解腻饮品',
    spiceLevel: 'none',
    ingredients: ['乌梅', '山楂', '冰糖'],
    allergens: [],
    tags: ['解辣解腻', '凑单优选'],
    calories: 95,
    salesCount: 840,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?auto=format&fit=crop&w=480&q=80',
  },

  // 2. 骨汤鲜烫麻辣烫
  {
    id: 'item-ml-1',
    restaurantId: 'demo-shop-malatang',
    name: '8+1 招牌自选麻辣烫套餐',
    description: '3 荤 5 素 + 主食任选，牛骨浓汤或麻酱干拌均可。',
    price: 36.8,
    originalPrice: 42.8,
    category: '热销套餐',
    spiceLevel: 'medium',
    ingredients: ['肥牛', '嫩豆腐', '娃娃菜', '宽粉', '麻酱'],
    allergens: ['芝麻', '大豆'],
    tags: ['热销', '神券王炸', '一人吃撑'],
    calories: 620,
    salesCount: 2450,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1555126634-323283e090fa?auto=format&fit=crop&w=480&q=80',
    specs: {
      skus: [
        { id: 'sku-ml-1-a', spec: '经典骨汤', price: 36.8, originalPrice: 42.8, boxFee: 1, stock: 99 },
        { id: 'sku-ml-1-b', spec: '浓郁番茄汤', price: 37.8, originalPrice: 43.8, boxFee: 1, stock: 99 },
        { id: 'sku-ml-1-c', spec: '老式麻酱干拌', price: 36.8, originalPrice: 42.8, boxFee: 1, stock: 99 },
      ],
      attrs: [
        {
          name: '辣度',
          values: [
            { id: 'ml-sp-0', value: '不辣' },
            { id: 'ml-sp-1', value: '微辣' },
            { id: 'ml-sp-2', value: '中辣' },
            { id: 'ml-sp-3', value: '重辣' },
          ],
        },
      ],
    },
  },
  {
    id: 'item-ml-2',
    restaurantId: 'demo-shop-malatang',
    name: '元气单人精装烫菜碗',
    description: '精选原切肥牛卷 + 鲜蔬 + 手工面，券后十几块闭眼冲。',
    price: 22.8,
    originalPrice: 28.8,
    category: '热销套餐',
    spiceLevel: 'mild',
    ingredients: ['肥牛', '青菜', '鱼豆腐', '拉面'],
    allergens: ['大豆'],
    tags: ['十几块直选', '热销'],
    calories: 480,
    salesCount: 1890,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-ml-3',
    restaurantId: 'demo-shop-malatang',
    name: '原切肥牛卷（加肉份）',
    description: '谷饲鲜切肥牛 4 大卷，烫进骨汤超满足。',
    price: 12.8,
    originalPrice: 15.8,
    category: '加料荤菜',
    spiceLevel: 'none',
    ingredients: ['牛肉'],
    allergens: [],
    tags: ['加肉必点'],
    calories: 240,
    salesCount: 1320,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-ml-4',
    restaurantId: 'demo-shop-malatang',
    name: '手工晶莹蒸饺（4个）',
    description: '鲜肉玉米馅，薄皮弹牙，凑满减刚好。',
    price: 6.8,
    originalPrice: 9.0,
    category: '小吃凑单',
    spiceLevel: 'none',
    ingredients: ['猪肉', '玉米', '面粉'],
    allergens: ['麸质'],
    tags: ['凑单优选'],
    calories: 190,
    salesCount: 920,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1563245372-f21724e3856d?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-ml-5',
    restaurantId: 'demo-shop-malatang',
    name: '红糖冰粉（1碗）',
    description: '手搓冰粉配山楂碎葡萄干，解辣神器。',
    price: 5.9,
    originalPrice: 8.0,
    category: '小吃凑单',
    spiceLevel: 'none',
    ingredients: ['冰粉', '红糖', '山楂'],
    allergens: [],
    tags: ['解辣', '凑单优选'],
    calories: 130,
    salesCount: 1100,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1551024709-8f23befc6f87?auto=format&fit=crop&w=480&q=80',
  },

  // 3. 酥脆手作鸡排堡
  {
    id: 'item-bg-1',
    restaurantId: 'demo-shop-burger',
    name: '经典咸香脆鸡排堡',
    description: '现炸整块大鸡排配脆生菜和蜂蜜芥末酱。',
    price: 16.5,
    originalPrice: 23.0,
    category: '招牌汉堡',
    spiceLevel: 'mild',
    ingredients: ['鸡排', '生菜', '面包胚', '沙拉酱'],
    allergens: ['麸质', '鸡蛋'],
    tags: ['热销', '极速送达'],
    calories: 510,
    salesCount: 2310,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?auto=format&fit=crop&w=480&q=80',
    specs: {
      skus: [
        { id: 'sku-bg-1-a', spec: '经典原味', price: 16.5, originalPrice: 23.0, boxFee: 0, stock: 99 },
        { id: 'sku-bg-1-b', spec: '香辣芝士升级', price: 19.5, originalPrice: 26.0, boxFee: 0, stock: 99 },
      ],
      attrs: [],
    },
  },
  {
    id: 'item-bg-2',
    restaurantId: 'demo-shop-burger',
    name: '双层和牛芝士堡套餐',
    description: '双层多汁牛肉饼 + 黄金中薯 + 冰可乐，踩中神券门槛巨划算。',
    price: 35.5,
    originalPrice: 46.0,
    category: '超值套餐',
    spiceLevel: 'none',
    ingredients: ['牛肉饼', '切达芝士', '薯条', '可乐'],
    allergens: ['麸质', '乳制品'],
    tags: ['神券王炸', '热销'],
    calories: 780,
    salesCount: 1640,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1550547660-d9450f859349?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-bg-3',
    restaurantId: 'demo-shop-burger',
    name: '冰爽可乐（中杯）',
    description: '满杯冰块畅爽解腻。',
    price: 5.5,
    originalPrice: 8.0,
    category: '饮品小食',
    spiceLevel: 'none',
    ingredients: ['碳酸饮料'],
    allergens: [],
    tags: ['凑单优选'],
    calories: 140,
    salesCount: 1920,
    rating: 4.7,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1622483767028-3f66f32aef97?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-bg-4',
    restaurantId: 'demo-shop-burger',
    name: '黄金脆薯条（中份）',
    description: '粗切土豆外酥内绵，附番茄酱。',
    price: 8.5,
    originalPrice: 12.0,
    category: '饮品小食',
    spiceLevel: 'none',
    ingredients: ['土豆'],
    allergens: [],
    tags: ['热销', '凑单优选'],
    calories: 320,
    salesCount: 1750,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1576107232684-1279f390859f?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-bg-5',
    restaurantId: 'demo-shop-burger',
    name: '香辣鸡翅（2对）',
    description: '酥脆鳞片外壳，咬开汁水饱满。',
    price: 15.8,
    originalPrice: 21.0,
    category: '招牌汉堡',
    spiceLevel: 'medium',
    ingredients: ['鸡翅'],
    allergens: ['麸质'],
    tags: ['人气必点'],
    calories: 390,
    salesCount: 1410,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1527477396000-e27163b481c2?auto=format&fit=crop&w=480&q=80',
  },

  // 4. 深井明炉烧腊饭
  {
    id: 'item-sl-1',
    restaurantId: 'demo-shop-shaola',
    name: '广式脆皮烧鸭饭',
    description: '果木明炉烤鸭配酸梅酱与焯水菜心，米饭粒粒分明。',
    price: 22.0,
    originalPrice: 27.0,
    category: '招牌烧腊',
    spiceLevel: 'none',
    ingredients: ['烧鸭', '菜心', '丝苗米'],
    allergens: ['大豆'],
    tags: ['热销', '不辣优选'],
    calories: 610,
    salesCount: 1620,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1512058564366-18510be2db19?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-sl-2',
    restaurantId: 'demo-shop-shaola',
    name: '烧鸭叉烧双拼饭 + 例汤',
    description: '焦边蜜汁叉烧拼脆皮烧鸭，附老火靓汤，凑券神价。',
    price: 35.8,
    originalPrice: 42.0,
    category: '招牌烧腊',
    spiceLevel: 'none',
    ingredients: ['烧鸭', '叉烧', '时蔬', '老火汤'],
    allergens: ['大豆'],
    tags: ['神券王炸', '肉量扎实'],
    calories: 720,
    salesCount: 1380,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1603133872878-684f208fb84b?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-sl-3',
    restaurantId: 'demo-shop-shaola',
    name: '港式豉油鸡腿饭',
    description: '滑嫩卤制鸡全腿配秘制葱姜蓉，下饭绝配。',
    price: 21.5,
    originalPrice: 26.0,
    category: '招牌烧腊',
    spiceLevel: 'none',
    ingredients: ['鸡腿', '葱姜', '米饭'],
    allergens: ['大豆'],
    tags: ['实惠管饱'],
    calories: 590,
    salesCount: 1090,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1604908176997-125f25cc6f3d?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-sl-4',
    restaurantId: 'demo-shop-shaola',
    name: '广式腊味煲仔饭',
    description: '金黄锅巴配广式腊肠腊肉，揭盖满屋飘香。',
    price: 25.8,
    originalPrice: 30.0,
    category: '现煲系列',
    spiceLevel: 'none',
    ingredients: ['腊肠', '腊肉', '鸡蛋', '丝苗米'],
    allergens: ['鸡蛋', '大豆'],
    tags: ['热销', '锅巴焦香'],
    calories: 650,
    salesCount: 1210,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1512058564366-18510be2db19?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-sl-5',
    restaurantId: 'demo-shop-shaola',
    name: '白灼时令青菜',
    description: '清爽鲜嫩解腻配菜。',
    price: 7.5,
    originalPrice: 10.0,
    category: '配菜例汤',
    spiceLevel: 'none',
    ingredients: ['菜心', '生抽'],
    allergens: ['大豆'],
    tags: ['凑单优选'],
    calories: 85,
    salesCount: 640,
    rating: 4.7,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1540420773420-3366772f4999?auto=format&fit=crop&w=480&q=80',
  },

  // 5. 山城现浇豌杂小面
  {
    id: 'item-nd-1',
    restaurantId: 'demo-shop-noodle',
    name: '招牌干拌豌杂面（二两）',
    description: '沙糯耙豌豆 + 肉末杂酱裹满碱水面，免配十几块闭眼入。',
    price: 16.8,
    originalPrice: 20.0,
    category: '招牌面食',
    spiceLevel: 'medium',
    ingredients: ['碱水面', '豌豆', '猪肉末', '红油'],
    allergens: ['麸质'],
    tags: ['热销', '十几块直选'],
    calories: 490,
    salesCount: 2140,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 0.5,
    imageUrl: 'https://images.unsplash.com/photo-1582878826629-29b7ad1cdc43?auto=format&fit=crop&w=480&q=80',
    specs: {
      skus: [
        { id: 'sku-nd-1-a', spec: '二两（标准）', price: 16.8, originalPrice: 20.0, boxFee: 0.5, stock: 99 },
        { id: 'sku-nd-1-b', spec: '三两（管饱）', price: 19.8, originalPrice: 23.0, boxFee: 0.5, stock: 99 },
      ],
      attrs: [
        {
          name: '辣度',
          values: [
            { id: 'nd-sp-1', value: '微辣' },
            { id: 'nd-sp-2', value: '中辣' },
            { id: 'nd-sp-3', value: '重辣' },
          ],
        },
      ],
    },
  },
  {
    id: 'item-nd-2',
    restaurantId: 'demo-shop-noodle',
    name: '红烧牛肉刀削面',
    description: '大块炖烂牛腩配筋道刀削面，香浓热乎。',
    price: 23.8,
    originalPrice: 28.0,
    category: '招牌面食',
    spiceLevel: 'mild',
    ingredients: ['牛腩', '刀削面', '青菜'],
    allergens: ['麸质'],
    tags: ['热销', '暖胃大碗'],
    calories: 560,
    salesCount: 1510,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-nd-3',
    restaurantId: 'demo-shop-noodle',
    name: '老麻红油抄手（12只）',
    description: '皮薄馅大鲜肉抄手，麻香红油一口一个。',
    price: 17.5,
    originalPrice: 21.0,
    category: '招牌抄手',
    spiceLevel: 'hot',
    ingredients: ['猪肉', '面皮', '花椒红油'],
    allergens: ['麸质'],
    tags: ['麻辣过瘾'],
    calories: 470,
    salesCount: 1180,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0.5,
    imageUrl: 'https://images.unsplash.com/photo-1563245372-f21724e3856d?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-nd-4',
    restaurantId: 'demo-shop-noodle',
    name: '虎皮卤蛋 + 卤豆干',
    description: '五香老卤入味小配菜，凑单最佳拍档。',
    price: 5.5,
    originalPrice: 7.0,
    category: '加料小菜',
    spiceLevel: 'none',
    ingredients: ['鸡蛋', '豆干'],
    allergens: ['鸡蛋', '大豆'],
    tags: ['凑单优选'],
    calories: 150,
    salesCount: 1440,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1525351484163-7529414344d8?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-nd-5',
    restaurantId: 'demo-shop-noodle',
    name: '现磨冰豆浆',
    description: '微甜顺滑解辣豆浆。',
    price: 4.5,
    originalPrice: 6.0,
    category: '加料小菜',
    spiceLevel: 'none',
    ingredients: ['黄豆'],
    allergens: ['大豆'],
    tags: ['凑单优选'],
    calories: 110,
    salesCount: 980,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1550583724-b2692b85b150?auto=format&fit=crop&w=480&q=80',
  },

  // 6. 青禾谷物轻食碗
  {
    id: 'item-sd-1',
    restaurantId: 'demo-shop-salad',
    name: '黑椒嫩烤鸡胸谷物碗',
    description: '低温慢煮嫩鸡胸 + 藜麦糙米 + 西兰花 + 焙煎芝麻酱。',
    price: 25.8,
    originalPrice: 32.0,
    category: '人气主食碗',
    spiceLevel: 'none',
    ingredients: ['鸡胸肉', '糙米', '西兰花', '圣女果', '溏心蛋'],
    allergens: ['鸡蛋', '芝麻'],
    tags: ['热销', '低卡高蛋白'],
    calories: 390,
    salesCount: 1290,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1512621776951-a57141f2eefd?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-sd-2',
    restaurantId: 'demo-shop-salad',
    name: '牛油果炙烤三文鱼能量碗',
    description: '挪威三文鱼 + 半颗牛油果 + 杂粮饭 + 日式油醋汁。',
    price: 36.8,
    originalPrice: 45.0,
    category: '人气主食碗',
    spiceLevel: 'none',
    ingredients: ['三文鱼', '牛油果', '藜麦', '羽衣甘蓝'],
    allergens: ['鱼类'],
    tags: ['神券王炸', '营养均衡'],
    calories: 440,
    salesCount: 880,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-sd-3',
    restaurantId: 'demo-shop-salad',
    name: '全麦金枪鱼滑蛋三明治',
    description: '现烤全麦吐司夹厚滑蛋与低脂金枪鱼。',
    price: 19.8,
    originalPrice: 25.0,
    category: '轻食卷饼',
    spiceLevel: 'none',
    ingredients: ['全麦面包', '金枪鱼', '鸡蛋', '生菜'],
    allergens: ['麸质', '鸡蛋', '鱼类'],
    tags: ['十几块直选'],
    calories: 340,
    salesCount: 940,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0.5,
    imageUrl: 'https://images.unsplash.com/photo-1528735602780-2552fd46c7af?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-sd-4',
    restaurantId: 'demo-shop-salad',
    name: '羽衣甘蓝青苹果鲜榨汁',
    description: '0 添加鲜榨蔬果汁，清爽刮油。',
    price: 11.5,
    originalPrice: 15.0,
    category: '鲜榨饮品',
    spiceLevel: 'none',
    ingredients: ['羽衣甘蓝', '青苹果', '柠檬'],
    allergens: [],
    tags: ['凑单优选'],
    calories: 90,
    salesCount: 620,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1610970881699-44a5587cabec?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-sd-5',
    restaurantId: 'demo-shop-salad',
    name: '南瓜浓汤（热）',
    description: '贝贝南瓜现打绵密暖胃汤。',
    price: 9.8,
    originalPrice: 13.0,
    category: '鲜榨饮品',
    spiceLevel: 'none',
    ingredients: ['南瓜', '淡奶油'],
    allergens: ['乳制品'],
    tags: ['凑单优选'],
    calories: 145,
    salesCount: 510,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0.5,
    imageUrl: 'https://images.unsplash.com/photo-1476718406336-bb5a9690ee2a?auto=format&fit=crop&w=480&q=80',
  },

  // 7. 山野鲜茗·原叶奶茶
  {
    id: 'item-tea-1',
    restaurantId: 'demo-shop-tea',
    name: '茉莉初雪鲜乳茶（大杯）',
    description: '七窨茉莉绿茶底配鲜牛乳，花香清雅不腻口。',
    price: 18.0,
    originalPrice: 20.0,
    category: '原叶鲜奶茶',
    spiceLevel: 'none',
    ingredients: ['茉莉绿茶', '鲜牛乳'],
    allergens: ['乳制品'],
    tags: ['热销', '花香清爽'],
    calories: 230,
    salesCount: 3820,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1558857563-b371033873b8?auto=format&fit=crop&w=480&q=80',
    specs: {
      skus: [
        { id: 'sku-tea-1-a', spec: '标准大杯', price: 18.0, originalPrice: 20.0, boxFee: 0, stock: 99 },
        { id: 'sku-tea-1-b', spec: '超大杯', price: 21.0, originalPrice: 23.0, boxFee: 0, stock: 99 },
      ],
      attrs: [
        {
          name: '甜度',
          values: [
            { id: 'sw-1', value: '三分糖（推荐）' },
            { id: 'sw-2', value: '五分糖' },
            { id: 'sw-3', value: '不另外加糖' },
          ],
        },
        {
          name: '冰度',
          values: [
            { id: 'ic-1', value: '少冰' },
            { id: 'ic-2', value: '去冰' },
            { id: 'ic-3', value: '热饮' },
          ],
        },
      ],
    },
  },
  {
    id: 'item-tea-2',
    restaurantId: 'demo-shop-tea',
    name: '白桃乌龙双杯下午茶组',
    description: '茉莉初雪 + 白桃乌龙各 1 大杯，刚好踩中满 35 减 16，折合 ¥10/杯！',
    price: 36.0,
    originalPrice: 41.0,
    category: '超值双杯',
    spiceLevel: 'none',
    ingredients: ['白桃乌龙', '茉莉绿茶', '鲜牛乳'],
    allergens: ['乳制品'],
    tags: ['神券王炸', '热销'],
    calories: 450,
    salesCount: 2940,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1550583724-b2692b85b150?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-tea-3',
    restaurantId: 'demo-shop-tea',
    name: '满杯手打柠檬茶',
    description: '香水柠檬暴打出香，冰爽醒脑。',
    price: 14.0,
    originalPrice: 17.0,
    category: '清爽果茶',
    spiceLevel: 'none',
    ingredients: ['香水柠檬', '鸭屎香单丛'],
    allergens: [],
    tags: ['零乳糖', '解腻'],
    calories: 145,
    salesCount: 1850,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-tea-4',
    restaurantId: 'demo-shop-tea',
    name: '焦糖海盐巴斯克切角',
    description: '流心芝士配微咸海盐，搭配鲜奶茶绝妙。',
    price: 16.5,
    originalPrice: 22.0,
    category: '轻甜烘焙',
    spiceLevel: 'none',
    ingredients: ['奶油奶酪', '鸡蛋', '淡奶油'],
    allergens: ['乳制品', '鸡蛋'],
    tags: ['凑单优选'],
    calories: 320,
    salesCount: 920,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 0.5,
    imageUrl: 'https://images.unsplash.com/photo-1578985545062-69928b1d9587?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-tea-5',
    restaurantId: 'demo-shop-tea',
    name: '桂花酒酿小丸子鲜乳',
    description: '金桂香气配糯叽叽小圆子。',
    price: 19.0,
    originalPrice: 22.0,
    category: '原叶鲜奶茶',
    spiceLevel: 'none',
    ingredients: ['桂花', '米酿', '鲜牛乳', '糯米丸子'],
    allergens: ['乳制品'],
    tags: ['秋冬热饮'],
    calories: 290,
    salesCount: 1120,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=480&q=80',
  },

  // 8. 首尔双拼脆皮炸鸡
  {
    id: 'item-kr-1',
    restaurantId: 'demo-shop-korean',
    name: '双拼无骨脆皮炸鸡（10块）',
    description: '蜂蜜芥末 + 甜辣蒜香任选双拼，附酸萝卜解腻。',
    price: 35.8,
    originalPrice: 44.0,
    category: '招牌炸鸡',
    spiceLevel: 'mild',
    ingredients: ['鸡腿肉', '蜂蜜芥末酱', '韩式甜辣酱', '腌萝卜'],
    allergens: ['麸质'],
    tags: ['热销', '神券王炸'],
    calories: 740,
    salesCount: 1690,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1626082927389-6cd097cdc6ec?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-kr-2',
    restaurantId: 'demo-shop-korean',
    name: '芝士瀑布火鸡面 + 脆鸡块',
    description: '拉丝马苏里拉奶酪裹火鸡面，香辣过瘾。',
    price: 24.8,
    originalPrice: 29.8,
    category: '韩式主食',
    spiceLevel: 'hot',
    ingredients: ['火鸡面', '马苏里拉芝士', '鸡块'],
    allergens: ['麸质', '乳制品'],
    tags: ['嗜辣必冲'],
    calories: 640,
    salesCount: 1210,
    rating: 4.7,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-kr-3',
    restaurantId: 'demo-shop-korean',
    name: '韩式芝士年糕鱼饼',
    description: '软糯芝士夹心年糕裹浓稠甜辣酱。',
    price: 15.8,
    originalPrice: 19.8,
    category: '韩式小食',
    spiceLevel: 'mild',
    ingredients: ['年糕', '芝士', '鱼饼'],
    allergens: ['乳制品', '鱼类'],
    tags: ['热销'],
    calories: 380,
    salesCount: 950,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0.5,
    imageUrl: 'https://images.unsplash.com/photo-1555126634-323283e090fa?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-kr-4',
    restaurantId: 'demo-shop-korean',
    name: '金枪鱼海苔手抓饭团',
    description: '海苔碎 + 蛋黄酱 + 熟金枪鱼，扎实管饱。',
    price: 11.8,
    originalPrice: 15.0,
    category: '韩式主食',
    spiceLevel: 'none',
    ingredients: ['米饭', '海苔', '金枪鱼'],
    allergens: ['鱼类'],
    tags: ['凑单优选'],
    calories: 310,
    salesCount: 830,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1512058564366-18510be2db19?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-kr-5',
    restaurantId: 'demo-shop-korean',
    name: '清脆腌萝卜（加份）',
    description: '冰爽脆口炸鸡绝配。',
    price: 4.0,
    originalPrice: 5.0,
    category: '韩式小食',
    spiceLevel: 'none',
    ingredients: ['白萝卜'],
    allergens: [],
    tags: ['凑单优选'],
    calories: 35,
    salesCount: 720,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1540420773420-3366772f4999?auto=format&fit=crop&w=480&q=80',
  },

  // 9. 潮汕现熬砂锅粥
  {
    id: 'item-cg-1',
    restaurantId: 'demo-shop-congee',
    name: '经典皮蛋瘦肉砂锅粥',
    description: '现熬绵密白粥配嫩滑猪里脊与溏心皮蛋，附脆油条。',
    price: 18.8,
    originalPrice: 23.0,
    category: '现熬砂锅粥',
    spiceLevel: 'none',
    ingredients: ['大米', '皮蛋', '猪瘦肉', '姜丝'],
    allergens: ['鸡蛋'],
    tags: ['热销', '十几块直选', '暖胃'],
    calories: 370,
    salesCount: 1460,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 0.5,
    imageUrl: 'https://images.unsplash.com/photo-1547592166-23ac45744acd?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-cg-2',
    restaurantId: 'demo-shop-congee',
    name: '干贝鲜虾生滚粥',
    description: '现剥大基围虾 + 瑶柱干贝，鲜甜暖胃。',
    price: 28.8,
    originalPrice: 34.0,
    category: '现熬砂锅粥',
    spiceLevel: 'none',
    ingredients: ['鲜虾', '干贝', '大米', '冬菜'],
    allergens: ['甲壳类海鲜'],
    tags: ['鲜甜滋补'],
    calories: 410,
    salesCount: 980,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1547592166-23ac45744acd?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-cg-3',
    restaurantId: 'demo-shop-congee',
    name: '现煎酥脆葱油饼（2张）',
    description: '层层起酥葱香浓郁，喝粥绝配。',
    price: 7.8,
    originalPrice: 10.0,
    category: '点心佐粥',
    spiceLevel: 'none',
    ingredients: ['面粉', '小葱'],
    allergens: ['麸质'],
    tags: ['凑单优选'],
    calories: 260,
    salesCount: 1120,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1528735602780-2552fd46c7af?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-cg-4',
    restaurantId: 'demo-shop-congee',
    name: '鲜肉虾仁蒸肠粉',
    description: '石磨米浆现蒸，滑嫩爽口淋秘制豉油。',
    price: 14.8,
    originalPrice: 18.0,
    category: '点心佐粥',
    spiceLevel: 'none',
    ingredients: ['米浆', '猪肉', '虾仁', '生菜'],
    allergens: ['甲壳类海鲜', '大豆'],
    tags: ['热销'],
    calories: 310,
    salesCount: 1230,
    rating: 4.8,
    stock: 99,
    isAvailable: true,
    boxFee: 0.5,
    imageUrl: 'https://images.unsplash.com/photo-1563245372-f21724e3856d?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-cg-5',
    restaurantId: 'demo-shop-congee',
    name: '脆爽萝卜干佐粥菜',
    description: '潮汕风味下粥咸菜。',
    price: 3.5,
    originalPrice: 5.0,
    category: '点心佐粥',
    spiceLevel: 'none',
    ingredients: ['萝卜干'],
    allergens: [],
    tags: ['凑单优选'],
    calories: 40,
    salesCount: 890,
    rating: 4.9,
    stock: 99,
    isAvailable: true,
    boxFee: 0,
    imageUrl: 'https://images.unsplash.com/photo-1540420773420-3366772f4999?auto=format&fit=crop&w=480&q=80',
  },

  // 10. 炙烤肥牛滑蛋盖饭（刺客费演示样本）
  {
    id: 'item-dn-1',
    restaurantId: 'demo-shop-donburi',
    name: '炙烤肥牛温泉蛋盖饭',
    description: '甜口照烧肥牛配溏心温泉蛋（打包+配送偏高样本）。',
    price: 26.0,
    originalPrice: 32.0,
    category: '招牌盖饭',
    spiceLevel: 'none',
    ingredients: ['肥牛', '洋葱', '鸡蛋', '米饭'],
    allergens: ['鸡蛋', '大豆'],
    tags: ['热销'],
    calories: 630,
    salesCount: 680,
    rating: 4.6,
    stock: 99,
    isAvailable: true,
    boxFee: 3.5,
    imageUrl: 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-dn-2',
    restaurantId: 'demo-shop-donburi',
    name: '日式咖喱猪排饭',
    description: '浓厚微甜苹果咖喱配厚切猪排。',
    price: 29.0,
    originalPrice: 35.0,
    category: '招牌盖饭',
    spiceLevel: 'mild',
    ingredients: ['猪排', '咖喱', '米饭'],
    allergens: ['麸质'],
    tags: ['经典'],
    calories: 710,
    salesCount: 540,
    rating: 4.6,
    stock: 99,
    isAvailable: true,
    boxFee: 3.5,
    imageUrl: 'https://images.unsplash.com/photo-1604908176997-125f25cc6f3d?auto=format&fit=crop&w=480&q=80',
  },
  {
    id: 'item-dn-3',
    restaurantId: 'demo-shop-donburi',
    name: '味增豆腐海带汤',
    description: '日式热汤配菜。',
    price: 6.0,
    originalPrice: 8.0,
    category: '汤品小食',
    spiceLevel: 'none',
    ingredients: ['味增', '豆腐', '裙带菜'],
    allergens: ['大豆'],
    tags: ['凑单'],
    calories: 75,
    salesCount: 410,
    rating: 4.7,
    stock: 99,
    isAvailable: true,
    boxFee: 1,
    imageUrl: 'https://images.unsplash.com/photo-1547592166-23ac45744acd?auto=format&fit=crop&w=480&q=80',
  },
];

function getDemoCoupons(): MeituanCoupon[] {
  return [
    {
      id: 'coupon-demo-35-16',
      title: '老朋友回归神券',
      amount: 16,
      threshold: 35,
      priceLimit: '满35可用',
      validTimeDesc: '今晚 23:59 到期',
      useLimits: '限支持神券门店使用',
      scope: 'shenquan',
      count: 1,
      isExpiringSoon: true,
      expireLabel: '今晚到期',
      hoursLeft: 2.5,
    },
    {
      id: 'coupon-demo-25-8',
      title: '天天省钱神券',
      amount: 8,
      threshold: 25,
      priceLimit: '满25可用',
      validTimeDesc: '3天内有效',
      useLimits: '全平台神券通用',
      scope: 'shenquan',
      count: 1,
      isExpiringSoon: false,
      expireLabel: '3天后到期',
      hoursLeft: 72,
    },
    {
      id: 'coupon-demo-15-3',
      title: '吃喝玩乐立减券',
      amount: 3,
      threshold: 15,
      priceLimit: '满15可用',
      validTimeDesc: '5天内有效',
      useLimits: '全场通用',
      scope: 'platform',
      count: 1,
      isExpiringSoon: false,
      expireLabel: '5天后到期',
      hoursLeft: 120,
    },
  ];
}

function toExpiringCoupon(c: MeituanCoupon): ExpiringCoupon {
  return {
    id: c.id,
    title: c.title,
    amount: c.amount,
    threshold: c.threshold,
    priceLimit: c.priceLimit,
    validTimeDesc: c.validTimeDesc,
    expireLabel: c.expireLabel || '今晚到期',
    hoursLeft: c.hoursLeft ?? 2.5,
    scope: c.scope,
  };
}

function getRestaurant(id: string): Restaurant | undefined {
  return DEMO_RESTAURANTS.find(r => r.id === id);
}

function getShopItems(restaurantId: string): MenuItem[] {
  return DEMO_MENU_ITEMS.filter(m => m.restaurantId === restaurantId && m.isAvailable);
}

// ---------------------------------------------------------------------------
// 持久化状态初始化与动态订单履约推进
// ---------------------------------------------------------------------------

function createDefaultState(): DemoState {
  const now = Date.now();
  const yesterday = new Date(now - 26 * 3600 * 1000).toISOString();
  const twoDaysAgo = new Date(now - 51 * 3600 * 1000).toISOString();
  return {
    loggedOut: false,
    user: {
      id: 'demo-guest-user',
      name: '省钱体验官',
      email: 'demo@linxiaodai.com',
      role: 'customer',
      preferences: {
        spiceLevel: 'mild',
        allergies: [],
        dislikedIngredients: [],
        budgetMin: 10,
        budgetMax: 20,
        favoriteCuisines: ['炸鸡炸串', '粉面粥', '麻辣烫'],
      },
    },
    location: {
      lat: 31.2304,
      lng: 121.4737,
      address: '示范商圈 · 美食广场',
      source: 'demo',
    },
    conversations: [],
    orders: [
      {
        id: 'demo-ord-seed-1',
        restaurantId: 'demo-shop-xijie',
        restaurantName: '阿香脆炸串·酸辣粉',
        items: [
          {
            id: 'oi-seed-1',
            menuItemId: 'item-xj-1',
            name: '红油扁担·酸辣粉（1碗）',
            price: 18.8,
            quantity: 1,
            imageUrl: DEMO_MENU_ITEMS[0].imageUrl,
            boxFee: 1,
          },
          {
            id: 'oi-seed-2',
            menuItemId: 'item-xj-2',
            name: '脆骨盐酥鸡（份）',
            price: 16.8,
            quantity: 1,
            imageUrl: DEMO_MENU_ITEMS[1].imageUrl,
            boxFee: 0,
          },
        ],
        subtotal: 35.6,
        boxFee: 1,
        deliveryFee: 0,
        promoDiscount: 3,
        couponDiscount: 16,
        appliedCoupon: getDemoCoupons()[0],
        total: 17.6,
        status: 'completed',
        estimatedDeliveryTime: 24,
        createdAt: yesterday,
        updatedAt: yesterday,
        address: '示范商圈 · 美食广场',
        note: '少麻不要香菜',
        isRealMeituan: false,
        isDemoOrder: true,
        restaurantSourceType: 'demo',
        providerKey: 'demo_showcase',
        fulfillment: {
          providerKey: 'demo_showcase',
          providerName: '林小呆在线体验',
          mode: 'demo',
          isLive: false,
          trackingMode: 'simulated',
          trackingUrl: null,
          notice: '在线体验演示单 · 绝不真实扣款',
          lastSyncedAt: yesterday,
          estimatedArrivalAt: null,
          progressPercent: 100,
          currentAction: '已送达',
          nextMilestone: null,
          delayStatus: 'on_time',
          fulfillmentOrigin: 'simulated',
          isRealOrder: false,
          isRealMeituan: false,
          rider: { displayName: '陈师傅', vehicle: '电动配送车', status: '已签收' },
        },
        events: [
          { status: 'paid', note: '演示支付成功，已通知商家', createdAt: yesterday },
          { status: 'completed', note: '餐品已送达，祝用餐愉快', createdAt: yesterday },
        ],
        reflection: {
          mood: 'delighted',
          tags: ['flavorful', 'generous', 'reorder'],
          note: '卡点叠满 35 减 16 神券，两样加起来才 17 块多太香了！',
          createdAt: yesterday,
        },
      },
      {
        id: 'demo-ord-seed-2',
        restaurantId: 'demo-shop-noodle',
        restaurantName: '山城现浇豌杂小面',
        items: [
          {
            id: 'oi-seed-3',
            menuItemId: 'item-nd-1',
            name: '招牌干拌豌杂面（二两）',
            price: 16.8,
            quantity: 1,
            imageUrl: DEMO_MENU_ITEMS.find(i => i.id === 'item-nd-1')?.imageUrl,
            boxFee: 0.5,
          },
        ],
        subtotal: 16.8,
        boxFee: 0.5,
        deliveryFee: 0,
        promoDiscount: 0,
        couponDiscount: 3,
        appliedCoupon: getDemoCoupons()[2],
        total: 14.3,
        status: 'completed',
        estimatedDeliveryTime: 20,
        createdAt: twoDaysAgo,
        updatedAt: twoDaysAgo,
        address: '示范商圈 · 美食广场',
        note: '',
        isRealMeituan: false,
        isDemoOrder: true,
        restaurantSourceType: 'demo',
        providerKey: 'demo_showcase',
        fulfillment: {
          providerKey: 'demo_showcase',
          providerName: '林小呆在线体验',
          mode: 'demo',
          isLive: false,
          trackingMode: 'simulated',
          trackingUrl: null,
          notice: '在线体验演示单 · 绝不真实扣款',
          lastSyncedAt: twoDaysAgo,
          estimatedArrivalAt: null,
          progressPercent: 100,
          currentAction: '已送达',
          nextMilestone: null,
          delayStatus: 'on_time',
          fulfillmentOrigin: 'simulated',
          isRealOrder: false,
          isRealMeituan: false,
          rider: { displayName: '周师傅', vehicle: '电动配送车', status: '已签收' },
        },
        events: [
          { status: 'paid', note: '演示支付成功', createdAt: twoDaysAgo },
          { status: 'completed', note: '餐品已送达', createdAt: twoDaysAgo },
        ],
        reflection: {
          mood: 'satisfied',
          tags: ['fast', 'just_right'],
          note: '免配送 14 块搞定一顿热乎豌杂面！',
          createdAt: twoDaysAgo,
        },
      },
    ],
    savedMeals: [],
    diningRooms: [],
    likedRestaurantIds: [],
    dislikedRestaurantIds: [],
    aiConfig: {
      enabled: false,
      provider: 'local_buddy',
      baseUrl: '',
      model: 'linxiaodai-browser-demo',
    },
  };
}

let cachedState: DemoState | null = null;

function loadState(): DemoState {
  if (cachedState) return cachedState;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<DemoState>;
        const defaults = createDefaultState();
        cachedState = {
          ...defaults,
          ...parsed,
          user: {
            ...defaults.user,
            ...(parsed.user || {}),
            preferences: {
              ...defaults.user.preferences,
              ...(parsed.user?.preferences || {}),
            },
          },
          location: { ...defaults.location, ...(parsed.location || {}) },
          conversations: Array.isArray(parsed.conversations) ? parsed.conversations : [],
          orders: Array.isArray(parsed.orders) ? parsed.orders : defaults.orders,
          savedMeals: Array.isArray(parsed.savedMeals) ? parsed.savedMeals : [],
          diningRooms: Array.isArray(parsed.diningRooms) ? parsed.diningRooms : [],
          likedRestaurantIds: Array.isArray(parsed.likedRestaurantIds) ? parsed.likedRestaurantIds : [],
          dislikedRestaurantIds: Array.isArray(parsed.dislikedRestaurantIds) ? parsed.dislikedRestaurantIds : [],
        };
        return cachedState;
      }
    }
  } catch {
    // ignore storage errors
  }
  cachedState = createDefaultState();
  return cachedState;
}

function saveState(state: DemoState) {
  cachedState = state;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // ignore quota errors
  }
}

// ---------------------------------------------------------------------------
// 核心省钱算价引擎：满减 + 神券 + 起送硬闭环 + 刺客费检测
// ---------------------------------------------------------------------------

function computeFeeTag(subtotal: number, deliveryFee: number, boxFee: number): {
  extraFeeTotal: number;
  extraFeeRatio: number;
  feeTag: FeeTag;
} {
  const extraFeeTotal = roundMoney(deliveryFee + boxFee);
  const extraFeeRatio = subtotal > 0 ? roundMoney(extraFeeTotal / subtotal) : 0;
  let feeTag: FeeTag;
  if (extraFeeTotal <= 1.5 && deliveryFee <= 1) {
    feeTag = { level: 'honest', label: deliveryFee === 0 ? '免配低打包' : '实诚低费' };
  } else if (extraFeeTotal >= 7 || extraFeeRatio >= 0.25) {
    feeTag = { level: 'assassin', label: `配+包偏高 ¥${extraFeeTotal}` };
  } else {
    feeTag = { level: 'normal', label: `配+包 ¥${extraFeeTotal}` };
  }
  return { extraFeeTotal, extraFeeRatio, feeTag };
}

function computeBestPromo(restaurant: Restaurant, subtotal: number): {
  promoDiscount: number;
  appliedPromoLabel: string | null;
  nextPromoHint: string | null;
} {
  const tiers = (restaurant.discountTiers || []).slice().sort((a, b) => a.threshold - b.threshold);
  let best = { threshold: 0, discount: 0 };
  let next: { threshold: number; discount: number } | null = null;
  for (const t of tiers) {
    if (subtotal >= t.threshold) {
      if (t.discount >= best.discount) best = t;
    } else if (!next) {
      next = t;
    }
  }
  return {
    promoDiscount: best.discount,
    appliedPromoLabel: best.discount > 0 ? `满${best.threshold}减${best.discount}` : null,
    nextPromoHint: next
      ? `再凑 ¥${roundMoney(next.threshold - subtotal)} 满${next.threshold}减${next.discount}`
      : null,
  };
}

function pickBestCoupon(
  restaurant: Restaurant,
  amountForCoupon: number,
  coupons: MeituanCoupon[],
): { coupon: MeituanCoupon | null; nextHint: string | null } {
  const eligible = coupons.filter(c => c.scope === 'platform' || restaurant.supportsShenquan !== false);
  let best: MeituanCoupon | null = null;
  let nextCandidate: MeituanCoupon | null = null;
  for (const c of eligible) {
    if (amountForCoupon >= c.threshold) {
      if (!best || c.amount > best.amount) best = c;
    } else {
      const gap = c.threshold - amountForCoupon;
      if (gap <= 15 && (!nextCandidate || c.amount > nextCandidate.amount)) {
        nextCandidate = c;
      }
    }
  }
  return {
    coupon: best,
    nextHint: nextCandidate
      ? `再凑 ¥${roundMoney(nextCandidate.threshold - amountForCoupon)} 可用「${nextCandidate.title}」减 ¥${nextCandidate.amount}`
      : null,
  };
}

interface ComputedDeal {
  restaurant: Restaurant;
  primaryItem: MenuItem;
  comboItems: MenuItem[];
  subtotal: number;
  originalSubtotal: number;
  boxFee: number;
  deliveryFee: number;
  promoDiscount: number;
  couponDiscount: number;
  appliedCoupon: MeituanCoupon | null;
  afterCouponTotal: number;
  savings: number;
  meetsMinOrder: boolean;
  minOrderGap: number;
  comboReason: ComboReason;
  comboNote: string;
  comboSummary: string;
  isCouponCombo: boolean;
  isCouponSprint: boolean;
  sprintOverspend: number | null;
  extraFeeTotal: number;
  extraFeeRatio: number;
  feeTag: FeeTag;
}

function isAddonOnlyItem(item: MenuItem): boolean {
  return (
    item.tags.some(t => /凑单/.test(t)) ||
    /小菜|凑单|配菜/.test(item.category)
  );
}

function buildBestDealForShop(
  restaurant: Restaurant,
  items: MenuItem[],
  coupons: MeituanCoupon[],
  mode: HomeShowcaseMode = 'value',
): ComputedDeal | null {
  if (!items.length) return null;
  const sprintCoupon = coupons.find(c => c.isExpiringSoon) || coupons[0] || null;
  const sorted = items.slice().sort((a, b) => b.salesCount - a.salesCount);
  const nonAddon = sorted.filter(i => !isAddonOnlyItem(i));
  const mainCandidates = nonAddon.length > 0 ? nonAddon : sorted;
  const candidates: ComputedDeal[] = [];

  for (const main of mainCandidates.slice(0, 4)) {
    const comboSets: MenuItem[][] = [[main]];
    // 若未达起送或可卡点大额神券，自动配 1 个同店高口碑凑单菜
    const needMin = main.price < restaurant.minOrderAmount;
    const targetThreshold =
      mode === 'coupon_sprint' && sprintCoupon && restaurant.supportsShenquan !== false
        ? Math.max(restaurant.minOrderAmount, sprintCoupon.threshold)
        : restaurant.minOrderAmount;
    if (needMin || (sprintCoupon && main.price < sprintCoupon.threshold && main.price >= sprintCoupon.threshold - 20)) {
      const addons = items
        .filter(i => i.id !== main.id)
        .sort((a, b) => {
          const gapA = Math.abs(main.price + a.price - targetThreshold);
          const gapB = Math.abs(main.price + b.price - targetThreshold);
          return gapA - gapB;
        })
        .slice(0, 2);
      for (const addon of addons) {
        comboSets.push([main, addon]);
      }
    }

    for (const combo of comboSets) {
      const subtotal = roundMoney(combo.reduce((s, x) => s + x.price, 0));
      const originalSubtotal = roundMoney(combo.reduce((s, x) => s + (x.originalPrice || x.price), 0));
      const boxFee = roundMoney(combo.reduce((s, x) => s + (x.boxFee || 0), 0));
      const deliveryFee = roundMoney(restaurant.deliveryFee);
      const { promoDiscount } = computeBestPromo(restaurant, subtotal);
      const { coupon } = pickBestCoupon(restaurant, subtotal, coupons);
      const couponDiscount = coupon ? coupon.amount : 0;
      const preCoupon = roundMoney(Math.max(0.01, subtotal + boxFee + deliveryFee - promoDiscount));
      const afterCouponTotal = roundMoney(Math.max(0.01, preCoupon - couponDiscount));
      const savings = roundMoney(Math.max(0, originalSubtotal + boxFee + deliveryFee - afterCouponTotal));
      const minOrderGap = roundMoney(Math.max(0, restaurant.minOrderAmount - subtotal));
      const meetsMinOrder = minOrderGap <= 0;
      const isCouponCombo = combo.length > 1;
      const isCouponSprint = Boolean(sprintCoupon && coupon && coupon.id === sprintCoupon.id);
      const sprintOverspend =
        isCouponSprint && sprintCoupon ? roundMoney(Math.max(0, subtotal - sprintCoupon.threshold)) : null;

      let comboReason: ComboReason = '';
      let comboNote = '';
      if (isCouponCombo) {
        if (isCouponSprint) {
          comboReason = main.price < restaurant.minOrderAmount ? 'min_order_and_coupon' : 'coupon_sprint';
          comboNote = `搭「${combo[1].name}」刚好踩中满 ¥${sprintCoupon!.threshold} 减 ¥${sprintCoupon!.amount} 神券`;
        } else if (main.price < restaurant.minOrderAmount) {
          comboReason = 'min_order';
          comboNote = `单点差 ¥${roundMoney(restaurant.minOrderAmount - main.price)} 起送，自动搭「${combo[1].name}」跨过门槛`;
        } else if (couponDiscount > 0) {
          comboReason = 'coupon';
          comboNote = `搭「${combo[1].name}」解锁「${coupon!.title}」立减 ¥${couponDiscount}`;
        }
      } else if (isCouponSprint) {
        comboReason = 'coupon_sprint';
        comboNote = `单份即踩中满 ¥${sprintCoupon!.threshold} 减 ¥${sprintCoupon!.amount} 临期神券`;
      }

      const { extraFeeTotal, extraFeeRatio, feeTag } = computeFeeTag(subtotal, deliveryFee, boxFee);

      candidates.push({
        restaurant,
        primaryItem: combo[0],
        comboItems: combo,
        subtotal,
        originalSubtotal,
        boxFee,
        deliveryFee,
        promoDiscount,
        couponDiscount,
        appliedCoupon: coupon,
        afterCouponTotal,
        savings,
        meetsMinOrder,
        minOrderGap,
        comboReason,
        comboNote,
        comboSummary: combo.map(x => x.name).join(' + '),
        isCouponCombo,
        isCouponSprint,
        sprintOverspend,
        extraFeeTotal,
        extraFeeRatio,
        feeTag,
      });
    }
  }

  candidates.sort((a, b) => {
    if (a.meetsMinOrder !== b.meetsMinOrder) return a.meetsMinOrder ? -1 : 1;
    if (mode === 'coupon_sprint') {
      if (a.isCouponSprint !== b.isCouponSprint) return a.isCouponSprint ? -1 : 1;
      if (b.couponDiscount !== a.couponDiscount) return b.couponDiscount - a.couponDiscount;
    }
    return a.afterCouponTotal - b.afterCouponTotal;
  });

  return candidates[0] || null;
}

function dealToRecommendation(
  deal: ComputedDeal,
  budgetScope: 'item' | 'delivered' = 'delivered',
  customReason?: string,
): RecommendationResult {
  const { restaurant, comboItems } = deal;
  const displayRating = Number(comboItems[0]?.rating || restaurant.rating || 4.8).toFixed(1);
  const reason =
    customReason ||
    (deal.comboNote
      ? `${deal.comboNote}，券后预计到手约 ¥${deal.afterCouponTotal}（省 ¥${deal.savings}），约 ${restaurant.avgDeliveryTime} 分钟送达。`
      : deal.couponDiscount > 0
        ? `叠「${deal.appliedCoupon?.title || '美团神券'}」立减 ¥${deal.couponDiscount}，券后预计到手约 ¥${deal.afterCouponTotal}，${deal.feeTag.label}。`
        : `${deal.feeTag.label}，预计到手约 ¥${deal.afterCouponTotal}，评分 ${displayRating}，约 ${restaurant.avgDeliveryTime} 分钟送达。`);

  return {
    restaurant,
    menuItems: comboItems,
    totalPrice: deal.afterCouponTotal,
    deliveryFee: deal.deliveryFee,
    estimatedDeliveryTime: restaurant.avgDeliveryTime,
    reason,
    score: Math.min(99, Math.round(96 - deal.afterCouponTotal * 0.4 + restaurant.rating * 2)),
    heatScore: Math.min(99, Math.round(80 + Math.min(18, comboItems[0].salesCount / 150))),
    dataStatus: 'demo',
    syncedAt: new Date().toISOString(),
    pricing: {
      itemPrice: deal.subtotal,
      originalItemPrice: deal.originalSubtotal,
      deliveryFee: deal.deliveryFee,
      boxFee: deal.boxFee,
      promoDiscount: deal.promoDiscount,
      couponDiscount: deal.couponDiscount,
      appliedCouponTitle: deal.appliedCoupon?.title || null,
      estimatedPayable: roundMoney(deal.subtotal + deal.boxFee + deal.deliveryFee - deal.promoDiscount),
      estimatedAfterCoupon: deal.afterCouponTotal,
      isCouponCombo: deal.isCouponCombo,
      comboNote: deal.comboNote,
      comboReason: deal.comboReason,
      isCouponSprint: deal.isCouponSprint,
      sprintOverspend: deal.sprintOverspend,
      meetsMinOrder: deal.meetsMinOrder,
      minOrderGap: deal.minOrderGap,
      minOrderAmount: restaurant.minOrderAmount,
      extraFeeTotal: deal.extraFeeTotal,
      extraFeeRatio: deal.extraFeeRatio,
      feeTag: deal.feeTag,
      savings: deal.savings,
      budgetScope,
      matchedPrice: deal.afterCouponTotal,
      disclaimer: 'GitHub Pages 在线体验试算价，本地部署可直连真实美团实时核价',
    },
    freshness: {
      status: 'demo',
      label: '在线体验精选',
      syncedAt: new Date().toISOString(),
    },
    provider: {
      key: 'demo_showcase',
      name: '在线体验精选',
      orderUrl: null,
      badge: '在线体验',
    },
  };
}

// ---------------------------------------------------------------------------
// 过敏原 / 忌口硬过滤 + 自然语言意图解析
// ---------------------------------------------------------------------------

const SPICE_RANK: Record<SpiceLevel, number> = { none: 0, mild: 1, medium: 2, hot: 3 };

function itemPassesSafety(item: MenuItem, allergies: string[], avoided: string[]): boolean {
  const hay = [item.name, item.description, ...item.ingredients, ...item.allergens].join(' ');
  for (const a of [...allergies, ...avoided]) {
    const k = a.trim();
    if (k && hay.includes(k)) return false;
  }
  return true;
}

function parsePromptRequirements(text: string, prev: ExtractedRequirements): ExtractedRequirements {
  const next: ExtractedRequirements = { ...prev };
  const budgetMatch = text.match(/(?:¥|￥|不超过|以内|预算|花)?\s*(\d{1,3})\s*(?:元|块|以内|内|左右|预算)/);
  if (budgetMatch) {
    const val = Number(budgetMatch[1]);
    if (val >= 8 && val <= 200) next.budget = { min: 0, max: val };
  }
  if (/不辣|清淡/.test(text)) next.spiceLevel = 'none';
  else if (/微辣/.test(text)) next.spiceLevel = 'mild';
  else if (/中辣/.test(text)) next.spiceLevel = 'medium';
  else if (/重辣|特辣|爆辣|嗜辣/.test(text)) next.spiceLevel = 'hot';

  const timeMatch = text.match(/(\d{1,2})\s*(?:分钟|min)/i);
  if (timeMatch) next.deliveryTimeLimit = Number(timeMatch[1]);
  else if (/半小时|半个小时|30\s*分/.test(text)) next.deliveryTimeLimit = 30;
  else if (/快点|饿急|最快/.test(text)) next.deliveryTimeLimit = 25;

  const cuisines: string[] = [];
  if (/麻辣烫|冒菜|火锅/.test(text)) cuisines.push('麻辣烫');
  if (/炸鸡|汉堡|鸡排/.test(text)) cuisines.push('汉堡炸鸡');
  if (/炸串|酸辣粉/.test(text)) cuisines.push('炸鸡炸串');
  if (/面|粉|米线|抄手/.test(text)) cuisines.push('粉面粥');
  if (/粥|暖胃/.test(text)) cuisines.push('粉面粥');
  if (/烧腊|盖饭|米饭|饭/.test(text)) cuisines.push('盖浇饭');
  if (/轻食|沙拉|减脂|低卡/.test(text)) cuisines.push('轻食沙拉');
  if (/奶茶|果茶|喝的|下午茶/.test(text)) cuisines.push('奶茶甜品');
  if (cuisines.length > 0) next.cuisines = Array.from(new Set(cuisines));

  const avoid: string[] = [...(next.mustAvoid || [])];
  const avoidMatch = text.match(/(?:不要|忌口|不吃|过敏)([^，,。！？!\s]{1,8})/g);
  if (avoidMatch) {
    for (const seg of avoidMatch) {
      const cleaned = seg.replace(/^(?:不要|忌口|不吃|过敏)/, '').trim();
      if (cleaned && !avoid.includes(cleaned)) avoid.push(cleaned);
    }
    next.mustAvoid = avoid;
  }

  if (/神券|满减|凑满|满35|用掉/.test(text)) next.sortBy = 'value';
  return next;
}

function generateRecommendations(
  state: DemoState,
  req: ExtractedRequirements,
  limit = 3,
  mode: HomeShowcaseMode = 'value',
): RecommendationResult[] {
  const coupons = getDemoCoupons();
  const allergies = state.user.preferences.allergies || [];
  const avoided = [...(state.user.preferences.dislikedIngredients || []), ...(req.mustAvoid || [])];
  const maxBudget = req.budget?.max || 0;
  const reqSpice = req.spiceLevel;
  const timeLimit = req.deliveryTimeLimit || 0;

  const scored: Array<{ deal: ComputedDeal; rankScore: number }> = [];

  for (const shop of DEMO_RESTAURANTS) {
    if (state.dislikedRestaurantIds.includes(shop.id)) continue;
    if (timeLimit > 0 && shop.avgDeliveryTime > timeLimit + 5) continue;

    let items = getShopItems(shop.id).filter(item => itemPassesSafety(item, allergies, avoided));
    if (reqSpice) {
      const filteredSpice = items.filter(i => SPICE_RANK[i.spiceLevel] <= SPICE_RANK[reqSpice]);
      if (filteredSpice.length > 0) items = filteredSpice;
    }
    const deal = buildBestDealForShop(shop, items, coupons, mode);
    if (!deal) continue;

    let rankScore = 100 - deal.afterCouponTotal * 1.6 + shop.rating * 8 + deal.couponDiscount * 1.4;
    if (!deal.meetsMinOrder) rankScore -= 80;
    if (isAddonOnlyItem(deal.primaryItem) && deal.comboItems.length === 1) rankScore -= 40;
    if (deal.feeTag.level === 'honest') rankScore += 12;
    if (deal.feeTag.level === 'assassin') rankScore -= 25;
    if (req.cuisines?.length && req.cuisines.some(c => shop.categories.some(sc => sc.includes(c) || c.includes(sc)))) {
      rankScore += 32;
    }
    if (maxBudget > 0) {
      rankScore += deal.afterCouponTotal <= maxBudget ? 28 : -Math.min(40, (deal.afterCouponTotal - maxBudget) * 3);
    }
    if (state.likedRestaurantIds.includes(shop.id)) rankScore += 10;
    scored.push({ deal, rankScore });
  }

  scored.sort((a, b) => b.rankScore - a.rankScore);
  const ready = scored.filter(s => s.deal.meetsMinOrder);
  const picked =
    ready.length >= limit
      ? ready.slice(0, limit)
      : [...ready, ...scored.filter(s => !s.deal.meetsMinOrder)].slice(0, limit);
  return picked.map(s => dealToRecommendation(s.deal, req.budgetScope || 'delivered'));
}

// ---------------------------------------------------------------------------
// 订单自动履约模拟 & 省钱战绩计算
// ---------------------------------------------------------------------------

function refreshSimulatedOrderStatus(order: Order): Order {
  if (order.status === 'pending_payment' || order.status === 'completed' || order.status === 'cancelled') {
    return order;
  }
  const elapsedSec = (Date.now() - new Date(order.updatedAt || order.createdAt).getTime()) / 1000;
  let status: OrderStatus = order.status;
  let progressPercent = order.fulfillment.progressPercent;
  let currentAction = order.fulfillment.currentAction;
  let nextMilestone = order.fulfillment.nextMilestone;
  let rider = order.fulfillment.rider;

  if (elapsedSec >= 40) {
    status = 'completed';
    progressPercent = 100;
    currentAction = '餐品已送达';
    nextMilestone = null;
    rider = { displayName: '林师傅', vehicle: '电动配送车', status: '已签收' };
  } else if (elapsedSec >= 24) {
    status = 'delivering';
    progressPercent = 82;
    currentAction = '骑手正在飞奔送达';
    nextMilestone = '预计 5 分钟后送达';
    rider = { displayName: '林师傅', vehicle: '电动配送车', status: '距您 450m' };
  } else if (elapsedSec >= 12) {
    status = 'preparing';
    progressPercent = 52;
    currentAction = '商家热火出餐中';
    nextMilestone = '出餐后骑手立刻取餐';
    rider = { displayName: '林师傅', vehicle: '电动配送车', status: '已到店等餐' };
  } else if (elapsedSec >= 4) {
    status = 'accepted';
    progressPercent = 30;
    currentAction = '商家已接单备料';
    nextMilestone = '即将进入制作';
  }

  return {
    ...order,
    status,
    fulfillment: {
      ...order.fulfillment,
      progressPercent,
      currentAction,
      nextMilestone,
      rider,
      lastSyncedAt: new Date().toISOString(),
    },
  };
}

function buildSavingsSummary(state: DemoState): SavingsSummary {
  const coupons = getDemoCoupons();
  const validOrders = state.orders.filter(o => o.status !== 'cancelled' && o.status !== 'pending_payment');
  const totalSaved = roundMoney(
    validOrders.reduce((s, o) => s + (o.couponDiscount || 0) + (o.promoDiscount || 0), 0),
  );
  const totalSpend = roundMoney(validOrders.reduce((s, o) => s + (o.total || 0), 0));
  const avgMealSpend = validOrders.length > 0 ? roundMoney(totalSpend / validOrders.length) : 0;
  const equivalentFreeMeals = avgMealSpend > 0 ? roundMoney(totalSaved / avgMealSpend) : 0;
  const expiring = coupons.find(c => c.isExpiringSoon) || null;
  return {
    totalSaved,
    totalSpend,
    avgMealSpend,
    equivalentFreeMeals,
    orderCount: validOrders.length,
    realOrderCount: 0,
    hasRealOrders: false,
    dataSource: validOrders.length > 0 ? 'demo_orders' : 'empty',
    activeCouponCount: coupons.length,
    activeCouponTotalValue: roundMoney(coupons.reduce((s, c) => s + c.amount, 0)),
    maxSingleCouponAmount: Math.max(...coupons.map(c => c.amount)),
    expiringSoonCoupon: expiring ? toExpiringCoupon(expiring) : null,
  };
}

function buildTasteProfile(state: DemoState): TasteProfile {
  const reflected = state.orders.filter(o => Boolean(o.reflection));
  const tagCount = new Map<TasteTag, number>();
  const moodCount = new Map<MealMood, number>();
  for (const o of reflected) {
    if (o.reflection?.mood) moodCount.set(o.reflection.mood, (moodCount.get(o.reflection.mood) || 0) + 1);
    for (const t of o.reflection?.tags || []) {
      tagCount.set(t, (tagCount.get(t) || 0) + 1);
    }
  }
  const topTags = Array.from(tagCount.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([t]) => t);
  const dominantMood = Array.from(moodCount.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || 'delighted';
  const checkInCount = reflected.length;
  const level = Math.min(5, 1 + Math.floor(checkInCount / 2));
  const levelNames = ['初尝食客', '精明省钱手', '神券猎人', '食运大师', '传奇美食家'];
  return {
    checkInCount,
    level,
    levelName: levelNames[level - 1] || '精明省钱手',
    nextLevelAt: level < 5 ? level * 2 : null,
    favoriteCuisines: state.user.preferences.favoriteCuisines,
    topTags: topTags.length ? topTags : ['flavorful', 'generous', 'fast'],
    dominantMood,
    savingsSummary: buildSavingsSummary(state),
  };
}

function buildTastePassport(state: DemoState): TastePassport {
  const stampsDef = [
    { cuisine: '炸鸡炸串', label: '焦脆解馋星', description: '打卡一次香脆炸串或炸鸡' },
    { cuisine: '粉面粥', label: '热汤碳水魂', description: '打卡一碗热乎粉面或砂锅粥' },
    { cuisine: '麻辣烫', label: '热辣滚烫客', description: '打卡一碗自由搭配麻辣烫' },
    { cuisine: '盖浇饭', label: '扎实干饭王', description: '打卡一份地道明炉烧腊或盖浇饭' },
    { cuisine: '轻食沙拉', label: '轻盈自律派', description: '打卡一碗低卡高蛋白轻食' },
    { cuisine: '奶茶甜品', label: '茶香续命师', description: '打卡一杯原叶鲜乳茶或甜品' },
  ];
  const completed = state.orders.filter(o => o.status === 'completed');
  const stamps = stampsDef.map(def => {
    const matched = completed.filter(o => {
      const shop = getRestaurant(o.restaurantId || '');
      return shop?.categories.some(c => c.includes(def.cuisine) || def.cuisine.includes(c));
    });
    return {
      ...def,
      unlocked: matched.length > 0,
      orderCount: matched.length,
      unlockedAt: matched[0]?.createdAt || null,
    };
  });
  const unlockedCount = stamps.filter(s => s.unlocked).length;
  const nextLocked = stamps.find(s => !s.unlocked);
  return {
    stamps,
    unlockedCount,
    totalStamps: stamps.length,
    completedOrderCount: completed.length,
    explorerPoints: unlockedCount * 40 + completed.length * 15,
    weeklyDistinctCount: Math.min(3, unlockedCount),
    weeklyGoal: 3,
    weeklyCompleted: unlockedCount >= 3,
    suggestedCuisine: nextLocked?.cuisine || '麻辣烫',
    reflectionCount: completed.filter(o => o.reflection).length,
    hasRealOrders: false,
  };
}

function buildWeeklyRecap(state: DemoState, weekOffset = 0): WeeklyTasteRecap {
  const completed = state.orders.filter(o => o.status === 'completed');
  const totalSpent = roundMoney(completed.reduce((s, o) => s + o.total, 0));
  const itemCount = completed.reduce((s, o) => s + o.items.reduce((a, b) => a + b.quantity, 0), 0);
  const now = new Date(Date.now() - weekOffset * 7 * 86400 * 1000);
  const start = new Date(now.getTime() - 6 * 86400 * 1000);
  const fmt = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;
  return {
    weekOffset,
    period: {
      start: start.toISOString().slice(0, 10),
      end: now.toISOString().slice(0, 10),
      label: weekOffset === 0 ? `本周 (${fmt(start)} - ${fmt(now)})` : `${fmt(start)} - ${fmt(now)}`,
    },
    hasData: completed.length > 0 && weekOffset === 0,
    orderCount: weekOffset === 0 ? completed.length : 0,
    itemCount: weekOffset === 0 ? itemCount : 0,
    totalSpent: weekOffset === 0 ? totalSpent : 0,
    averageOrderValue: weekOffset === 0 && completed.length ? roundMoney(totalSpent / completed.length) : 0,
    activeDays: weekOffset === 0 ? Math.min(7, completed.length) : 0,
    distinctCuisineCount: weekOffset === 0 ? Math.min(4, completed.length) : 0,
    topCuisine: '炸鸡炸串',
    topRestaurant: completed[0]?.restaurantName || '阿香脆炸串·酸辣粉',
    dominantMood: 'delighted',
    topTags: ['flavorful', 'generous', 'fast'],
    mealMoment: { key: 'dinner', label: '晚餐治愈派' },
    persona: {
      title: '神券精算干饭家',
      summary: '每一顿都懂得精准卡满减与神券门槛，十几块照样吃得有滋有味！',
    },
    challenge: {
      cuisine: '轻食沙拉',
      title: '解锁轻盈谷物碗',
      description: '下顿换个清爽高蛋白口味，点亮味觉护照新印章',
      prompt: '帮我挑一份 25 元以内、高蛋白不油腻的轻食碗',
    },
    shareText: '本周在林小呆完成了精打细算的外卖省钱周报：神券精算干饭家，花十几块吃顿好的！',
  };
}

function getMealGreeting(): HomeShowcaseResponse['greeting'] {
  const h = new Date().getHours();
  if (h < 10) return { key: 'breakfast', meal: '早餐', tag: '元气早饭', greeting: '早上好！热乎早饭配免配券已算清', sub: '十几块吃得暖胃又精神' };
  if (h < 14) return { key: 'lunch', meal: '午饭', tag: '打工午饭', greeting: '午饭别纠结，券后十几块好店已挑好', sub: '起送与神券门槛已提前帮你算平' };
  if (h < 17) return { key: 'tea', meal: '下午茶', tag: '续命下午茶', greeting: '下午来杯鲜乳茶？叠券最划算', sub: '满减神券和双杯王炸都算好了' };
  if (h < 21) return { key: 'dinner', meal: '晚饭', tag: '下班晚饭', greeting: '辛苦一天啦，花十几块吃顿好的', sub: '临期神券快到期，卡点下单省最多' };
  return { key: 'supper', meal: '夜宵', tag: '深夜放毒局', greeting: '又开始馋热乎的了吧？省钱夜宵已算清', sub: '炸串粉面烧腊，满减叠券全安排' };
}

function parseJsonBody(options: RequestInit): Record<string, unknown> {
  if (!options.body || typeof options.body !== 'string') return {};
  try {
    return JSON.parse(options.body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// 主分发器：按 REST 路径完整响应全部前端 API
// ---------------------------------------------------------------------------

export async function handleStaticDemoRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const [pathname, queryStr = ''] = path.split('?');
  const qs = new URLSearchParams(queryStr);
  const body = parseJsonBody(options);
  const state = loadState();
  const coupons = getDemoCoupons();
  const expiringCoupon = coupons.find(c => c.isExpiringSoon) || coupons[0];

  // --- 健康检查 ---
  if (pathname === '/api/health') {
    return { status: 'ok', time: new Date().toISOString(), database: 'github-pages-demo' } as T;
  }

  // --- 认证与个人资料 ---
  if (pathname === '/api/auth/me') {
    if (state.loggedOut) {
      const err = new Error('未登录') as Error & { status?: number };
      err.status = 401;
      throw err;
    }
    return state.user as T;
  }
  if (pathname === '/api/auth/demo' || pathname === '/api/auth/login' || pathname === '/api/auth/register') {
    state.loggedOut = false;
    if (pathname === '/api/auth/register' && typeof body.name === 'string' && body.name.trim()) {
      state.user = { ...state.user, name: body.name.trim(), email: String(body.email || state.user.email) };
    }
    saveState(state);
    return state.user as T;
  }
  if (pathname === '/api/auth/logout') {
    state.loggedOut = true;
    saveState(state);
    return { ok: true } as T;
  }
  if (pathname === '/api/user/profile' && method === 'PUT') {
    const patch = body as UserProfileUpdatePayload;
    state.user = {
      ...state.user,
      preferences: {
        ...state.user.preferences,
        ...(patch.spicePreference ? { spiceLevel: patch.spicePreference } : {}),
        ...(typeof patch.budgetMin === 'number' ? { budgetMin: patch.budgetMin } : {}),
        ...(typeof patch.budgetMax === 'number' ? { budgetMax: patch.budgetMax } : {}),
        ...(Array.isArray(patch.favoriteCuisines) ? { favoriteCuisines: patch.favoriteCuisines } : {}),
        ...(Array.isArray(patch.allergies) ? { allergies: patch.allergies } : {}),
        ...(Array.isArray(patch.dislikedIngredients) ? { dislikedIngredients: patch.dislikedIngredients } : {}),
      },
    };
    saveState(state);
    return state.user as T;
  }

  // --- 首页真店省钱推荐 ---
  if (pathname === '/api/home/showcase') {
    const limit = Math.max(1, Math.min(12, Number(qs.get('limit') || 6)));
    const maxPrice = Number(qs.get('maxPrice') || 0);
    const mode = (qs.get('mode') === 'coupon_sprint' ? 'coupon_sprint' : 'value') as HomeShowcaseMode;
    const allergies = state.user.preferences.allergies || [];
    const avoided = state.user.preferences.dislikedIngredients || [];

    const deals: ComputedDeal[] = [];
    for (const shop of DEMO_RESTAURANTS) {
      const items = getShopItems(shop.id).filter(i => itemPassesSafety(i, allergies, avoided));
      const d = buildBestDealForShop(shop, items, coupons, mode);
      if (d) deals.push(d);
    }

    deals.sort((a, b) => {
      if (mode === 'coupon_sprint') {
        if (a.isCouponSprint !== b.isCouponSprint) return a.isCouponSprint ? -1 : 1;
        if (b.couponDiscount !== a.couponDiscount) return b.couponDiscount - a.couponDiscount;
      }
      if (maxPrice > 0) {
        const aIn = a.afterCouponTotal <= maxPrice;
        const bIn = b.afterCouponTotal <= maxPrice;
        if (aIn !== bIn) return aIn ? -1 : 1;
      }
      return a.afterCouponTotal - b.afterCouponTotal;
    });

    const cards: HomeShowcaseCard[] = deals.slice(0, limit).map(d => ({
      restaurant: d.restaurant,
      menuItem: d.primaryItem,
      comboItems: d.comboItems,
      isCouponCombo: d.isCouponCombo,
      originalPrice: d.originalSubtotal,
      estimatedAfterCoupon: d.afterCouponTotal,
      couponDiscount: d.couponDiscount,
      savings: d.savings,
      dealBadge: d.isCouponSprint
        ? `神券减¥${d.couponDiscount}`
        : d.couponDiscount > 0
          ? `券减¥${d.couponDiscount}`
          : d.feeTag.label,
      buddyLine: d.comboNote || `${d.feeTag.label}，评分 ${d.restaurant.rating}，约 ${d.restaurant.avgDeliveryTime} 分钟送到`,
      isRealShop: true,
      meetsMinOrder: d.meetsMinOrder,
      minOrderGap: d.minOrderGap,
      minOrderAmount: d.restaurant.minOrderAmount,
      boxFee: d.boxFee,
      deliveryFee: d.deliveryFee,
      extraFeeTotal: d.extraFeeTotal,
      extraFeeRatio: d.extraFeeRatio,
      feeTag: d.feeTag,
      comboReason: d.comboReason,
      comboNote: d.comboNote,
      comboSummary: d.comboSummary,
      isCouponSprint: d.isCouponSprint,
      sprintOverspend: d.sprintOverspend,
    }));

    const res: HomeShowcaseResponse = {
      mode,
      greeting: getMealGreeting(),
      couponBanner: {
        count: coupons.length,
        maxAmount: Math.max(...coupons.map(c => c.amount)),
        topTitle: expiringCoupon.title,
        priceLimit: expiringCoupon.priceLimit,
        expiringSoon: toExpiringCoupon(expiringCoupon),
        sprintTargetCoupon: toExpiringCoupon(expiringCoupon),
      },
      sprintCoupon: toExpiringCoupon(expiringCoupon),
      aiEngine: 'local_buddy',
      aiModel: 'linxiaodai-browser-demo',
      isRealMode: false,
      cards,
    };
    return res as T;
  }

  // --- 附近逛店广场 ---
  if (pathname === '/api/marketplace/feed') {
    const category = (qs.get('category') || '').trim();
    const q = (qs.get('q') || '').trim().toLowerCase();
    const sort = qs.get('sort') || 'comprehensive';
    const freeDelivery = qs.get('freeDelivery') === 'true';
    const fastDelivery = qs.get('fastDelivery') === 'true';
    const highRating = qs.get('highRating') === 'true';
    const hasDiscount = qs.get('hasDiscount') === 'true';
    const maxAfterCoupon = Number(qs.get('maxAfterCoupon') || 0);
    const couponSprint = qs.get('couponSprint') === 'true';

    const allCats = Array.from(new Set(DEMO_RESTAURANTS.flatMap(r => r.categories)));

    const shops = DEMO_RESTAURANTS.map(shop => {
      const items = getShopItems(shop.id);
      const deal = buildBestDealForShop(shop, items, coupons, couponSprint ? 'coupon_sprint' : 'value');
      const totalSales = items.reduce((s, i) => s + i.salesCount, 0);
      const bestShopCoupon: BestShopCoupon | null =
        deal?.appliedCoupon
          ? {
              title: deal.appliedCoupon.title,
              amount: deal.appliedCoupon.amount,
              threshold: deal.appliedCoupon.threshold,
              priceLimit: deal.appliedCoupon.priceLimit,
              isExpiringSoon: deal.appliedCoupon.isExpiringSoon,
              expireLabel: deal.appliedCoupon.expireLabel,
              hoursLeft: deal.appliedCoupon.hoursLeft,
            }
          : null;
      const dealPreview: ShopDealPreview | null = deal
        ? {
            originalTotal: deal.originalSubtotal,
            afterCouponTotal: deal.afterCouponTotal,
            totalSavings: deal.savings,
            couponTitle: deal.appliedCoupon?.title || null,
            couponAmount: deal.couponDiscount,
            promoDiscount: deal.promoDiscount,
            isCouponCombo: deal.isCouponCombo,
            highlightTag: deal.isCouponSprint ? `神券减¥${deal.couponDiscount}` : deal.feeTag.label,
            comboSummary: deal.comboSummary,
            comboNote: deal.comboNote,
            comboItems: deal.comboItems,
            comboReason: deal.comboReason,
            isCouponSprint: deal.isCouponSprint,
            sprintOverspend: deal.sprintOverspend,
            meetsMinOrder: deal.meetsMinOrder,
            minOrderGap: deal.minOrderGap,
            minOrderAmount: shop.minOrderAmount,
            boxFee: deal.boxFee,
            deliveryFee: deal.deliveryFee,
            extraFeeTotal: deal.extraFeeTotal,
            extraFeeRatio: deal.extraFeeRatio,
            feeTag: deal.feeTag,
          }
        : null;
      return {
        restaurant: shop,
        providerKey: 'demo_showcase',
        providerName: '在线体验精选',
        orderUrl: null,
        urlType: null,
        externalPoiId: shop.id,
        totalSales,
        featuredItems: items.slice(0, 3),
        itemCount: items.length,
        hasFullMenu: true,
        distanceKm: shop.distanceKm ?? 1.2,
        discountRule: shop.discountRule,
        discountTiers: shop.discountTiers,
        supportsShenquan: shop.supportsShenquan,
        bestCoupon: bestShopCoupon,
        dealPreview,
      };
    }).filter(entry => {
      if (category && category !== '全部' && !entry.restaurant.categories.some(c => c.includes(category))) {
        return false;
      }
      if (q) {
        const hay = `${entry.restaurant.name} ${entry.restaurant.description} ${entry.restaurant.categories.join(' ')} ${entry.featuredItems.map(i => i.name).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (freeDelivery && entry.restaurant.deliveryFee > 0) return false;
      if (fastDelivery && entry.restaurant.avgDeliveryTime > 30) return false;
      if (highRating && entry.restaurant.rating < 4.8) return false;
      if (hasDiscount && !(entry.dealPreview && (entry.dealPreview.couponAmount > 0 || entry.dealPreview.promoDiscount > 0))) {
        return false;
      }
      if (maxAfterCoupon > 0 && entry.dealPreview && entry.dealPreview.afterCouponTotal > maxAfterCoupon) {
        return false;
      }
      if (couponSprint && !entry.dealPreview?.isCouponSprint) return false;
      return true;
    });

    shops.sort((a, b) => {
      if (sort === 'cheapest') return (a.dealPreview?.afterCouponTotal ?? 99) - (b.dealPreview?.afterCouponTotal ?? 99);
      if (sort === 'coupon_value') return (b.dealPreview?.totalSavings ?? 0) - (a.dealPreview?.totalSavings ?? 0);
      if (sort === 'sales') return b.totalSales - a.totalSales;
      if (sort === 'rating') return b.restaurant.rating - a.restaurant.rating;
      if (sort === 'speed') return a.restaurant.avgDeliveryTime - b.restaurant.avgDeliveryTime;
      if (sort === 'distance') return (a.distanceKm ?? 99) - (b.distanceKm ?? 99);
      if (sort === 'min_order') return a.restaurant.minOrderAmount - b.restaurant.minOrderAmount;
      // comprehensive：免配/低价好店靠前，刺客费门店沉底
      const aAss = a.dealPreview?.feeTag?.level === 'assassin' ? 1 : 0;
      const bAss = b.dealPreview?.feeTag?.level === 'assassin' ? 1 : 0;
      if (aAss !== bAss) return aAss - bAss;
      return (a.dealPreview?.afterCouponTotal ?? 99) - (b.dealPreview?.afterCouponTotal ?? 99);
    });

    const res: MarketplaceFeedResponse = {
      platform: 'meituan',
      dataMode: 'demo_catalog',
      syncWarning: null,
      sessionExpired: false,
      meituanStatus: {
        connected: false,
        loggedIn: false,
        sessionState: 'disconnected',
        browserOpen: false,
        lastSyncedAt: new Date().toISOString(),
        lastError: null,
        location: state.location,
        syncedAddresses: [{ address: state.location.address, lat: state.location.lat, lng: state.location.lng }],
        cachedShopCount: DEMO_RESTAURANTS.length,
      },
      categories: ['全部', ...allCats],
      availableCoupons: coupons,
      couponsSyncedAt: new Date().toISOString(),
      expiringSoon: toExpiringCoupon(expiringCoupon),
      sprintCoupon: toExpiringCoupon(expiringCoupon),
      couponSprint,
      shops,
      totalShops: shops.length,
      hasMore: false,
      page: 1,
    };
    return res as T;
  }

  // --- 门店完整菜单 ---
  const shopMenuMatch = pathname.match(/^\/api\/meituan\/shop\/([^/]+)\/menu$/);
  if (shopMenuMatch) {
    const rid = decodeURIComponent(shopMenuMatch[1]);
    const restaurant = getRestaurant(rid) || DEMO_RESTAURANTS[0];
    const items = getShopItems(restaurant.id);
    const categories = Array.from(new Set(items.map(i => i.category)));
    const res: ShopMenuResponse = {
      restaurant,
      categories,
      items,
      sourceMode: 'synced_cache',
      orderUrl: null,
      canOpenMeituan: false,
    };
    return res as T;
  }

  // --- 原地凑起送小食推荐 ---
  const addonsMatch = pathname.match(/^\/api\/marketplace\/shop\/([^/]+)\/addons$/);
  if (addonsMatch) {
    const rid = decodeURIComponent(addonsMatch[1]);
    const gap = Math.max(0.5, Number(qs.get('gap') || 5));
    const limit = Math.max(1, Math.min(8, Number(qs.get('limit') || 5)));
    const excludeIds = new Set((qs.get('excludeIds') || '').split(',').filter(Boolean));
    const restaurant = getRestaurant(rid) || DEMO_RESTAURANTS[0];
    const items = getShopItems(restaurant.id)
      .filter(i => !excludeIds.has(i.id))
      .sort((a, b) => {
        const aMeets = a.price >= gap ? 0 : 1;
        const bMeets = b.price >= gap ? 0 : 1;
        if (aMeets !== bMeets) return aMeets - bMeets;
        return Math.abs(a.price - gap) - Math.abs(b.price - gap);
      })
      .slice(0, limit)
      .map(item => {
        const meetsGap = item.price >= gap;
        return {
          item,
          meetsGap,
          extraOverGap: roundMoney(Math.max(0, item.price - gap)),
          remainingAfterAdd: roundMoney(Math.max(0, gap - item.price)),
          reason: meetsGap ? '刚好跨过起送门槛' : `加入后仅差 ¥${roundMoney(gap - item.price)}`,
        };
      });
    const res: ShopAddonsResponse = {
      restaurantId: restaurant.id,
      restaurantName: restaurant.name,
      gap,
      items,
    };
    return res as T;
  }

  // --- 基础餐厅 / 菜品 / 渠道列表 ---
  if (pathname === '/api/restaurants') return DEMO_RESTAURANTS as T;
  if (pathname === '/api/menu-items') {
    const rid = qs.get('restaurantId');
    return (rid ? getShopItems(rid) : DEMO_MENU_ITEMS) as T;
  }
  if (pathname === '/api/providers') {
    const providers: ProviderSource[] = [
      {
        key: 'demo_showcase',
        name: '林小呆在线体验馆',
        status: 'demo',
        syncMode: 'browser_sandbox',
        lastSyncedAt: new Date().toISOString(),
        lastError: null,
        restaurantCount: DEMO_RESTAURANTS.length,
        orderRedirectEnabled: false,
      },
    ];
    return providers as T;
  }

  // --- AI 问餐会话 ---
  if (pathname === '/api/chat' && method === 'GET') {
    const id = qs.get('id');
    if (id) {
      const conv = state.conversations.find(c => c.id === id);
      if (conv) {
        return {
          id: conv.id,
          title: conv.title,
          messages: conv.messages,
          extractedRequirements: conv.extractedRequirements,
        } as T;
      }
      return { id, title: '新问餐', messages: [], extractedRequirements: {} } as T;
    }
    const summaries: ConversationSummary[] = state.conversations.map(c => ({
      id: c.id,
      title: c.title,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    }));
    return summaries as T;
  }

  const chatDeleteMatch = pathname.match(/^\/api\/chat\/([^/]+)$/);
  if (chatDeleteMatch && method === 'DELETE') {
    const id = decodeURIComponent(chatDeleteMatch[1]);
    state.conversations = state.conversations.filter(c => c.id !== id);
    saveState(state);
    return { id, deleted: true } as T;
  }

  const chatClearReqMatch = pathname.match(/^\/api\/chat\/([^/]+)\/requirements$/);
  if (chatClearReqMatch && method === 'DELETE') {
    const id = decodeURIComponent(chatClearReqMatch[1]);
    const conv = state.conversations.find(c => c.id === id);
    if (conv) {
      conv.extractedRequirements = {};
      saveState(state);
    }
    return { requirements: {} } as T;
  }

  if (pathname === '/api/chat/append-pick' && method === 'POST') {
    const nowIso = new Date().toISOString();
    let conv = state.conversations.find(c => c.id === body.conversationId);
    if (!conv) {
      conv = {
        id: uid('conv'),
        title: String(body.title || '盲盒推荐'),
        createdAt: nowIso,
        updatedAt: nowIso,
        messages: [],
        extractedRequirements: {},
      };
      state.conversations.unshift(conv);
    }
    const msg: ChatMessage = {
      id: uid('msg'),
      role: 'assistant',
      content: String(body.content || '已为你记下这份精选搭配：'),
      recommendations: body.recommendation ? [body.recommendation as RecommendationResult] : [],
      createdAt: nowIso,
      aiEngine: 'local_buddy',
      aiModel: 'linxiaodai-browser-demo',
    };
    conv.messages.push(msg);
    conv.updatedAt = nowIso;
    saveState(state);
    return { conversationId: conv.id, message: msg } as T;
  }

  if (pathname === '/api/chat' && method === 'POST') {
    const text = String(body.message || '').trim();
    const nowIso = new Date().toISOString();
    let conv = state.conversations.find(c => c.id === body.conversationId);
    if (!conv) {
      conv = {
        id: uid('conv'),
        title: text.slice(0, 18) || '省钱问餐',
        createdAt: nowIso,
        updatedAt: nowIso,
        messages: [],
        extractedRequirements: {},
      };
      state.conversations.unshift(conv);
    }
    const baseReq: ExtractedRequirements = body.resetRequirements
      ? {}
      : { ...conv.extractedRequirements, ...((body.requirements as ExtractedRequirements) || {}) };
    const nextReq = parsePromptRequirements(text, baseReq);
    const useSprint = /神券|满减|满35|用掉/.test(text);
    const recs = generateRecommendations(state, nextReq, 3, useSprint ? 'coupon_sprint' : 'value');

    const userMsg: ChatMessage = {
      id: uid('msg-u'),
      role: 'user',
      content: text,
      createdAt: nowIso,
    };
    const top = recs[0];
    const replyText = top
      ? `懂你！已经按你的需求把满减和神券全部算透：首选 **「${top.restaurant.name}」** 的 **「${top.menuItems.map(i => i.name).join(' + ')}」**，${top.pricing?.couponDiscount ? `叠神券立减 ¥${top.pricing.couponDiscount}，` : ''}预计到手约 **¥${top.totalPrice}**，约 ${top.estimatedDeliveryTime} 分钟送达；下面还有 2 家备选可以横向对比！`
      : '当前条件太苛刻啦，可以先放宽一点预算或取消部分忌口，小呆立刻帮你重新挑！';

    const assistantMsg: ChatMessage = {
      id: uid('msg-a'),
      role: 'assistant',
      content: replyText,
      recommendations: recs,
      aiEngine: 'local_buddy',
      aiModel: 'linxiaodai-browser-demo',
      createdAt: new Date(Date.now() + 10).toISOString(),
    };

    conv.messages.push(userMsg, assistantMsg);
    conv.extractedRequirements = nextReq;
    conv.updatedAt = assistantMsg.createdAt;
    saveState(state);

    return {
      conversationId: conv.id,
      message: assistantMsg,
      extractedRequirements: nextReq,
      aiEngine: 'local_buddy',
      aiModel: 'linxiaodai-browser-demo',
      fallbackReason: null,
    } as T;
  }

  // --- 食运盲盒 ---
  if (pathname === '/api/blind-box' && method === 'POST') {
    const req = body as ExtractedRequirements;
    const pool = generateRecommendations(state, req, 6, 'value');
    // 适度洗牌让每次重摇都有新鲜感
    const rotated = pool.slice();
    const offset = Math.floor(Math.random() * Math.min(3, rotated.length));
    const main = rotated[offset] || pool[0];
    const alts = rotated.filter(r => r.restaurant.id !== main?.restaurant.id).slice(0, 2);
    const fortunes = [
      { rarity: 'SSR', rarityLabel: 'SSR · 天选神价', omen: '今日食运 · 逢券必省', luckyTag: '神券天选', quip: '这单省下的钱够明天多加一根淀粉肠！' },
      { rarity: 'SR', rarityLabel: 'SR · 口福满满', omen: '今日食运 · 热乎直达', luckyTag: '高分闭眼冲', quip: '免配低打包，吃得踏实又开心！' },
      { rarity: 'SSR', rarityLabel: 'SSR · 绝佳搭配', omen: '今日食运 · 刚好管饱', luckyTag: '起送零浪费', quip: '主食搭小食严丝合缝，完全不花冤枉钱。' },
    ];
    const fortune = fortunes[Math.floor(Math.random() * fortunes.length)];
    const res: BlindBoxOpenResult = {
      boxId: uid('box'),
      recommendation: main,
      alternatives: alts,
      fortune,
      dataStatus: 'demo',
      message: `盲盒开出「${main.restaurant.name}」，券后约 ¥${main.totalPrice}！`,
    };
    return res as T;
  }

  if (pathname.match(/^\/api\/blind-box\/[^/]+\/feedback$/)) {
    return { ok: true } as T;
  }

  if (pathname === '/api/recommendations/feedback' && method === 'POST') {
    const rid = String(body.restaurantId || '');
    if (body.action === 'liked' && rid && !state.likedRestaurantIds.includes(rid)) {
      state.likedRestaurantIds.push(rid);
      state.dislikedRestaurantIds = state.dislikedRestaurantIds.filter(x => x !== rid);
    } else if (body.action === 'disliked' && rid && !state.dislikedRestaurantIds.includes(rid)) {
      state.dislikedRestaurantIds.push(rid);
      state.likedRestaurantIds = state.likedRestaurantIds.filter(x => x !== rid);
    }
    saveState(state);
    return { recorded: true } as T;
  }

  // --- 实时核价 ---
  if (pathname === '/api/orders/quote' && method === 'POST') {
    const rawItems = (body.items as CartItem[]) || [];
    const useCoupon = body.useCoupon !== false;
    const restaurant = rawItems[0]?.restaurant || getRestaurant(rawItems[0]?.menuItem?.restaurantId || '') || null;
    const quotedItems = rawItems.map(ci => {
      const price = ci.unitPrice ?? ci.menuItem.price;
      const boxFee = ci.boxFee ?? ci.menuItem.boxFee ?? 0;
      return {
        menuItem: ci.menuItem,
        requestedQuantity: ci.quantity,
        quantity: ci.quantity,
        previousPrice: price,
        currentPrice: price,
        selectedSpec: ci.selectedSpec,
        selectedSkuId: ci.selectedSkuId,
        boxFee,
      };
    });
    const subtotal = roundMoney(quotedItems.reduce((s, i) => s + i.currentPrice * i.quantity, 0));
    const boxFee = roundMoney(quotedItems.reduce((s, i) => s + (i.boxFee || 0) * i.quantity, 0));
    const deliveryFee = restaurant ? roundMoney(restaurant.deliveryFee) : 0;
    const { promoDiscount, appliedPromoLabel, nextPromoHint } = restaurant
      ? computeBestPromo(restaurant, subtotal)
      : { promoDiscount: 0, appliedPromoLabel: null, nextPromoHint: null };
    const { coupon, nextHint } =
      restaurant && useCoupon ? pickBestCoupon(restaurant, subtotal, coupons) : { coupon: null, nextHint: null };
    const couponDiscount = coupon ? coupon.amount : 0;
    const preCouponTotal = roundMoney(Math.max(0.01, subtotal + boxFee + deliveryFee - promoDiscount));
    const estimatedAfterCoupon = roundMoney(Math.max(0.01, preCouponTotal - couponDiscount));
    const minOrderGap = restaurant ? roundMoney(Math.max(0, restaurant.minOrderAmount - subtotal)) : 0;
    const { extraFeeTotal, extraFeeRatio, feeTag } = computeFeeTag(subtotal, deliveryFee, boxFee);

    const quote: CheckoutQuote = {
      restaurant,
      platformOrderUrl: null,
      platformReady: false,
      items: quotedItems,
      unavailableItems: [],
      quantityAdjustments: [],
      previousSubtotal: subtotal,
      currentSubtotal: subtotal,
      previousDeliveryFee: deliveryFee,
      deliveryFee,
      boxFee,
      promoDiscount,
      appliedPromoLabel,
      nextPromoHint,
      preCouponTotal,
      couponDiscount,
      appliedCoupon: coupon,
      nextCouponHint: nextHint,
      estimatedAfterCoupon,
      availableCoupons: coupons,
      previousTotal: estimatedAfterCoupon,
      currentTotal: estimatedAfterCoupon,
      totalAmount: estimatedAfterCoupon,
      minOrderGap,
      meetsMinOrder: minOrderGap <= 0,
      extraFeeTotal,
      extraFeeRatio,
      feeTag,
      expiringSoon: toExpiringCoupon(expiringCoupon),
      priceChanged: false,
      deliveryFeeChanged: false,
      canCheckout: quotedItems.length > 0 && minOrderGap <= 0,
      notice:
        minOrderGap > 0
          ? `还差 ¥${minOrderGap} 达起送价，可在下方挑款高分小食凑齐`
          : '核价完成：可使用「模拟付款」免费体验全流程，或复制清单在本地版直连美团',
      quotedAt: new Date().toISOString(),
    };
    return quote as T;
  }

  // --- 订单列表 / 创建 / 模拟支付 / 取消 / 回味打卡 / 再来一单 ---
  if (pathname === '/api/orders' && method === 'GET') {
    state.orders = state.orders.map(refreshSimulatedOrderStatus);
    saveState(state);
    return state.orders as T;
  }

  if (pathname === '/api/orders' && method === 'POST') {
    const rawItems = (body.items as CartItem[]) || [];
    const address = String(body.address || state.location.address);
    const note = String(body.note || '');
    const useCoupon = body.useCoupon !== false;
    const restaurant = rawItems[0]?.restaurant || getRestaurant(rawItems[0]?.menuItem?.restaurantId || '') || DEMO_RESTAURANTS[0];
    const subtotal = roundMoney(rawItems.reduce((s, i) => s + (i.unitPrice ?? i.menuItem.price) * i.quantity, 0));
    const boxFee = roundMoney(rawItems.reduce((s, i) => s + (i.boxFee ?? i.menuItem.boxFee ?? 0) * i.quantity, 0));
    const deliveryFee = roundMoney(restaurant.deliveryFee);
    const { promoDiscount } = computeBestPromo(restaurant, subtotal);
    const { coupon } = useCoupon ? pickBestCoupon(restaurant, subtotal, coupons) : { coupon: null };
    const couponDiscount = coupon ? coupon.amount : 0;
    const total = roundMoney(Math.max(0.01, subtotal + boxFee + deliveryFee - promoDiscount - couponDiscount));
    const nowIso = new Date().toISOString();

    const newOrder: Order = {
      id: uid('demo-ord'),
      restaurantId: restaurant.id,
      restaurantName: restaurant.name,
      items: rawItems.map((ci, idx) => ({
        id: uid(`oi-${idx}`),
        menuItemId: ci.menuItem.id,
        name: ci.menuItem.name,
        price: ci.unitPrice ?? ci.menuItem.price,
        quantity: ci.quantity,
        imageUrl: ci.menuItem.imageUrl,
        selectedSpec: ci.selectedSpec || null,
        selectedSkuId: ci.selectedSkuId || null,
        boxFee: ci.boxFee ?? ci.menuItem.boxFee ?? 0,
      })),
      subtotal,
      boxFee,
      deliveryFee,
      promoDiscount,
      couponDiscount,
      appliedCoupon: coupon,
      total,
      status: 'pending_payment',
      estimatedDeliveryTime: restaurant.avgDeliveryTime,
      createdAt: nowIso,
      updatedAt: nowIso,
      address,
      note,
      isRealMeituan: false,
      isDemoOrder: true,
      restaurantSourceType: 'demo',
      providerKey: 'demo_showcase',
      fulfillment: {
        providerKey: 'demo_showcase',
        providerName: '林小呆在线体验',
        mode: 'demo',
        isLive: false,
        trackingMode: 'simulated',
        trackingUrl: null,
        notice: '在线体验演示单 · 绝不真实扣款',
        lastSyncedAt: nowIso,
        estimatedArrivalAt: new Date(Date.now() + restaurant.avgDeliveryTime * 60000).toISOString(),
        progressPercent: 10,
        currentAction: '等待模拟付款',
        nextMilestone: '付款后自动演示五阶段履约',
        delayStatus: 'on_time',
        fulfillmentOrigin: 'simulated',
        isRealOrder: false,
        isRealMeituan: false,
        rider: null,
      },
      events: [{ status: 'pending_payment', note: '演示订单已创建（不扣钱）', createdAt: nowIso }],
      reflection: null,
    };

    state.orders.unshift(newOrder);
    saveState(state);
    return newOrder as T;
  }

  const reorderMatch = pathname.match(/^\/api\/orders\/([^/]+)\/reorder-preview$/);
  if (reorderMatch) {
    const oid = decodeURIComponent(reorderMatch[1]);
    const order = state.orders.find(o => o.id === oid);
    if (!order) throw new Error('未找到该历史订单');
    const restaurant = getRestaurant(order.restaurantId || '') || DEMO_RESTAURANTS[0];
    const items = order.items
      .map(oi => {
        const mi = DEMO_MENU_ITEMS.find(m => m.id === oi.menuItemId);
        if (!mi) return null;
        return {
          menuItem: mi,
          quantity: oi.quantity,
          previousPrice: oi.price,
          currentPrice: mi.price,
          selectedSpec: oi.selectedSpec || null,
          selectedSkuId: oi.selectedSkuId || null,
          boxFee: mi.boxFee || 0,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    const currentSubtotal = roundMoney(items.reduce((s, i) => s + i.currentPrice * i.quantity, 0));
    const preview: ReorderPreview = {
      orderId: order.id,
      restaurant,
      items,
      unavailableItems: [],
      quantityAdjustments: [],
      originalSubtotal: order.subtotal,
      originalDeliveryFee: order.deliveryFee,
      originalTotal: order.total,
      currentSubtotal,
      deliveryFee: restaurant.deliveryFee,
      boxFee: order.boxFee || 0,
      promoDiscount: order.promoDiscount || 0,
      couponDiscount: order.couponDiscount || 0,
      currentTotal: order.total,
      priceChanged: false,
      deliveryFeeChanged: false,
      canReorder: items.length > 0,
      notice: '商品均可售，价格未变动，可一键加回购物袋',
    };
    return preview as T;
  }

  const reflectionMatch = pathname.match(/^\/api\/orders\/([^/]+)\/reflection$/);
  if (reflectionMatch && method === 'POST') {
    const oid = decodeURIComponent(reflectionMatch[1]);
    const order = state.orders.find(o => o.id === oid);
    if (!order) throw new Error('订单不存在');
    order.reflection = {
      mood: (body.mood as MealMood) || 'satisfied',
      tags: (body.tags as TasteTag[]) || [],
      note: String(body.note || ''),
      createdAt: new Date().toISOString(),
    };
    saveState(state);
    return { order, tasteProfile: buildTasteProfile(state) } as T;
  }

  const orderActionMatch = pathname.match(/^\/api\/orders\/([^/]+)$/);
  if (orderActionMatch && method === 'POST') {
    const oid = decodeURIComponent(orderActionMatch[1]);
    const order = state.orders.find(o => o.id === oid);
    if (!order) throw new Error('订单不存在');
    const nowIso = new Date().toISOString();
    if (body.action === 'pay') {
      order.status = 'paid';
      order.updatedAt = nowIso;
      order.fulfillment = {
        ...order.fulfillment,
        progressPercent: 25,
        currentAction: '模拟付款成功，等待商家接单',
        nextMilestone: '约 4 秒后自动演示接单出餐',
        lastSyncedAt: nowIso,
      };
      order.events = [...(order.events || []), { status: 'paid', note: '模拟付款成功（0 真实扣款）', createdAt: nowIso }];
    } else if (body.action === 'cancel') {
      order.status = 'cancelled';
      order.updatedAt = nowIso;
      order.fulfillment = {
        ...order.fulfillment,
        progressPercent: 0,
        currentAction: '已取消演示订单',
        nextMilestone: null,
        lastSyncedAt: nowIso,
      };
      order.events = [...(order.events || []), { status: 'cancelled', note: '已取消演示订单', createdAt: nowIso }];
    }
    saveState(state);
    return order as T;
  }

  // --- 账本 / 味觉档案 / 味觉护照 / 一周周报 ---
  if (pathname === '/api/user/savings-summary') return buildSavingsSummary(state) as T;
  if (pathname === '/api/user/taste-profile') return buildTasteProfile(state) as T;
  if (pathname === '/api/user/taste-passport') return buildTastePassport(state) as T;
  if (pathname === '/api/user/weekly-taste-recap') {
    return buildWeeklyRecap(state, Number(qs.get('weekOffset') || 0)) as T;
  }

  // --- 心动菜单收藏夹 ---
  if (pathname === '/api/saved-meals' && method === 'GET') {
    return state.savedMeals.filter(m => !m.deletedAt) as T;
  }
  if (pathname === '/api/saved-meals' && method === 'POST') {
    const rid = String(body.restaurantId || '');
    const ids = (body.menuItemIds as string[]) || [];
    const restaurant = getRestaurant(rid) || DEMO_RESTAURANTS[0];
    const items = ids.map(id => DEMO_MENU_ITEMS.find(m => m.id === id)).filter((x): x is MenuItem => Boolean(x));
    const total = Number(body.totalPrice) || roundMoney(items.reduce((s, i) => s + i.price, 0));
    const nowIso = new Date().toISOString();
    const saved: SavedMeal = {
      id: uid('saved'),
      title: `${restaurant.name} · ${items[0]?.name || '省钱套餐'}`,
      occasion: 'anytime',
      reason: String(body.reason || '超值省钱组合'),
      restaurant,
      menuItemIds: items.map(i => i.id),
      menuItems: items,
      snapshotTotal: total,
      currentTotal: total,
      priceChanged: false,
      isAvailable: true,
      unavailableCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
    };
    state.savedMeals.unshift(saved);
    saveState(state);
    return saved as T;
  }
  const savedMatch = pathname.match(/^\/api\/saved-meals\/([^/]+)$/);
  if (savedMatch) {
    const sid = decodeURIComponent(savedMatch[1]);
    const target = state.savedMeals.find(m => m.id === sid);
    if (method === 'PATCH' && target) {
      if (typeof body.title === 'string') target.title = body.title;
      if (typeof body.occasion === 'string') target.occasion = body.occasion as SavedMealOccasion;
      if (body.restore) target.deletedAt = null;
      target.updatedAt = new Date().toISOString();
      saveState(state);
      return target as T;
    }
    if (method === 'DELETE' && target) {
      target.deletedAt = new Date().toISOString();
      saveState(state);
      return { id: sid, deleted: true } as T;
    }
  }

  // --- 食欲人格互动测试 ---
  if (pathname === '/api/craving-quiz' && method === 'POST') {
    const mood = String(body.mood || 'comfort');
    const budgetMax = Number(body.budgetMax || 22);
    const spiceLevel: SpiceLevel = mood.includes('spicy') || mood.includes('stress') ? 'medium' : 'mild';
    const cuisines = mood.includes('light') ? ['轻食沙拉', '粉面粥'] : ['炸鸡炸串', '麻辣烫', '粉面粥'];
    const recs = generateRecommendations(state, { budget: { min: 0, max: budgetMax }, spiceLevel, cuisines }, 3);
    if (body.saveToProfile) {
      state.user.preferences.spiceLevel = spiceLevel;
      state.user.preferences.budgetMax = budgetMax;
      saveState(state);
    }
    const res: CravingQuizResult = {
      profile: {
        title: '热气腾腾精算治愈家',
        badge: '今日食欲签 · 省钱好运',
        summary: `此时此刻你需要一顿约 ¥${budgetMax} 内、免配送低负担又香气扑鼻的暖心餐。`,
        spiceLevel,
        budgetMax,
        cuisines,
        prompt: `帮我挑一份 ¥${budgetMax} 以内、热乎解馋且叠神券最省的外卖`,
      },
      recommendations: recs,
      savedToProfile: Boolean(body.saveToProfile),
    };
    return res as T;
  }

  // --- 饭搭子选餐房 ---
  if (pathname === '/api/dining-rooms' && method === 'POST') {
    const req = (body.requirements as ExtractedRequirements) || {};
    const recs = generateRecommendations(state, req, 3);
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const candidates: DiningRoomCandidate[] = recs.map((r, idx) => ({
      index: idx,
      votes: idx === 0 ? 1 : 0,
      restaurant: r.restaurant,
      menuItems: r.menuItems,
      totalPrice: r.totalPrice,
      deliveryFee: r.deliveryFee,
      estimatedDeliveryTime: r.estimatedDeliveryTime,
      reason: r.reason,
      pricing: r.pricing,
      provider: r.provider,
      dataStatus: 'demo',
      syncedAt: r.syncedAt,
      freshness: r.freshness,
      comboSummary: r.menuItems.map(i => i.name).join(' + '),
      isCouponCombo: r.pricing?.isCouponCombo,
    }));
    const room: DiningRoom = {
      id: uid('room'),
      code,
      title: String(body.title || '今天一起吃什么'),
      status: 'open',
      isHost: true,
      participants: [
        { id: state.user.id, name: state.user.name, isHost: true, hasVoted: false },
        { id: 'buddy-ai', name: '小呆饭搭子', isHost: false, hasVoted: true },
      ],
      candidates,
      myVote: null,
      totalVotes: 1,
      consensusIndex: 0,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
    };
    state.diningRooms.unshift(room);
    saveState(state);
    return room as T;
  }

  if (pathname === '/api/dining-rooms/join' && method === 'POST') {
    const code = String(body.code || '').trim();
    const room = state.diningRooms.find(r => r.code === code) || state.diningRooms[0];
    if (!room) throw new Error('未找到对应口令的选餐房，可以先创建一个新房间体验');
    return room as T;
  }

  const roomVoteMatch = pathname.match(/^\/api\/dining-rooms\/([^/]+)\/vote$/);
  if (roomVoteMatch && method === 'POST') {
    const id = decodeURIComponent(roomVoteMatch[1]);
    const room = state.diningRooms.find(r => r.id === id);
    if (!room) throw new Error('房间不存在');
    const idx = Number(body.candidateIndex ?? 0);
    if (room.myVote !== null && room.candidates[room.myVote]) {
      room.candidates[room.myVote].votes = Math.max(0, room.candidates[room.myVote].votes - 1);
    }
    if (room.candidates[idx]) room.candidates[idx].votes += 1;
    room.myVote = idx;
    room.totalVotes = room.candidates.reduce((s, c) => s + c.votes, 0);
    const best = room.candidates.slice().sort((a, b) => b.votes - a.votes)[0];
    room.consensusIndex = best?.index ?? 0;
    const me = room.participants.find(p => p.id === state.user.id);
    if (me) me.hasVoted = true;
    saveState(state);
    return room as T;
  }

  const roomDecideMatch = pathname.match(/^\/api\/dining-rooms\/([^/]+)\/decide$/);
  if (roomDecideMatch && method === 'POST') {
    const id = decodeURIComponent(roomDecideMatch[1]);
    const room = state.diningRooms.find(r => r.id === id);
    if (!room) throw new Error('房间不存在');
    const idx = typeof body.candidateIndex === 'number' ? body.candidateIndex : (room.consensusIndex ?? 0);
    room.status = 'decided';
    room.consensusIndex = idx;
    saveState(state);
    return { room, chosen: room.candidates[idx] || room.candidates[0] } as T;
  }

  const roomGetMatch = pathname.match(/^\/api\/dining-rooms\/([^/]+)$/);
  if (roomGetMatch && method === 'GET') {
    const id = decodeURIComponent(roomGetMatch[1]);
    const room = state.diningRooms.find(r => r.id === id);
    if (!room) throw new Error('房间不存在');
    return room as T;
  }

  // --- 定位与地址搜索 ---
  if (pathname === '/api/location/ip') {
    const res: LocationIpResponse = {
      ok: true,
      address: state.location.address,
      city: '示范市',
      cityShort: '示范',
      district: '示范商圈',
      lat: state.location.lat,
      lng: state.location.lng,
      source: 'demo',
    };
    return res as T;
  }
  if (pathname === '/api/location/reverse-geocode') {
    const lat = Number(qs.get('lat') || state.location.lat);
    const lng = Number(qs.get('lng') || state.location.lng);
    const res: LocationReverseGeocodeResponse = {
      ok: true,
      lat,
      lng,
      city: '示范市',
      district: '示范商圈',
      areaName: '美食广场',
      address: state.location.address,
      source: 'demo',
    };
    return res as T;
  }
  if (pathname === '/api/location/search') {
    const q = (qs.get('q') || '').trim();
    const presets = [
      { name: '示范商圈 · 美食广场', address: '示范市示范区中心路 88 号', city: '示范市', district: '示范区', lat: 31.2304, lng: 121.4737 },
      { name: '软件园 · 科技大厦', address: '示范市高新区创新大道 102 号', city: '示范市', district: '高新区', lat: 31.21, lng: 121.49 },
      { name: '大学城 · 青春步行街', address: '示范市学府路 16 号', city: '示范市', district: '大学城', lat: 31.25, lng: 121.45 },
    ];
    const items = q
      ? [
          { name: q, address: `${q}（在线体验自定义地址）`, city: '示范市', district: '示范区', lat: 31.23, lng: 121.47 },
          ...presets.filter(p => p.name.includes(q) || p.address.includes(q)),
        ]
      : presets;
    const res: LocationSearchResponse = { items };
    return res as T;
  }

  // --- 美团桥接状态 / 神券 / 真实付款引导（在线静态版安全降级） ---
  if (pathname === '/api/meituan/status') {
    const res: MeituanStatusResponse = {
      connected: false,
      loggedIn: false,
      sessionState: 'disconnected',
      browserOpen: false,
      desktopInteractive: false,
      hasProfile: false,
      location: state.location,
      syncedAddresses: [{ address: state.location.address, lat: state.location.lat, lng: state.location.lng }],
      presetLocations: [
        { label: '示范商圈', city: '示范市', address: '示范商圈 · 美食广场', lat: 31.2304, lng: 121.4737 },
        { label: '科技园区', city: '示范市', address: '软件园 · 科技大厦', lat: 31.21, lng: 121.49 },
      ],
      lastSyncedAt: new Date().toISOString(),
      lastError: null,
      cachedShopCount: DEMO_RESTAURANTS.length,
      cachedOrderCount: state.orders.length,
      cachedCouponCount: coupons.length,
      couponsSyncedAt: new Date().toISOString(),
    };
    return res as T;
  }

  if (pathname === '/api/meituan/location' && method === 'POST') {
    const addr = String(body.address || '').trim() || state.location.address;
    state.location = {
      lat: typeof body.lat === 'number' ? body.lat : state.location.lat,
      lng: typeof body.lng === 'number' ? body.lng : state.location.lng,
      address: addr,
      source: String(body.source || 'manual'),
    };
    saveState(state);
    return {
      ok: true,
      resolved: true,
      location: state.location,
    } as T;
  }

  if (pathname === '/api/meituan/coupons' || pathname === '/api/meituan/sync-coupons') {
    const res: MeituanCouponsResponse = {
      ok: true,
      coupons,
      count: coupons.length,
      maxAmount: Math.max(...coupons.map(c => c.amount)),
      syncedAt: new Date().toISOString(),
      expiringSoon: toExpiringCoupon(expiringCoupon),
      sprintCoupon: toExpiringCoupon(expiringCoupon),
    };
    return res as T;
  }

  if (pathname === '/api/meituan/cart-handoff' && method === 'POST') {
    const items = (body.items as Array<{ name: string; quantity?: number }>) || [];
    const res: MeituanCartHandoffResponse = {
      ok: true,
      opened: false,
      url: 'https://github.com/Linlyee/Linxiaodai#-快速开始',
      addedItems: [],
      manualItems: items.map(i => ({ name: i.name, quantity: i.quantity || 1, reason: '在线体验版不提交真实美团订单' })),
      message: '当前为 GitHub Pages 公开体验版，未连接真实美团账号；点单清单已就绪，克隆项目到本地运行 start.bat 即可扫码直连真实美团！',
    };
    return res as T;
  }

  if (pathname === '/api/meituan/open-checkout' && method === 'POST') {
    return {
      opened: false,
      url: 'https://github.com/Linlyee/Linxiaodai#-快速开始',
      loggedIn: false,
      message: '当前为 GitHub Pages 在线体验版，如需直连真实美团，请克隆仓库并在本地双击 start.bat 启动！',
    } as T;
  }

  if (pathname.startsWith('/api/meituan/')) {
    return {
      ok: false,
      loggedIn: false,
      browserOpen: false,
      active: false,
      syncedCount: 0,
      orders: state.orders,
      message: '当前运行在 GitHub Pages 公开静态体验模式，扫码直连真实美团需本地运行 Python 后端（详见仓库 README）。',
    } as T;
  }

  // --- AI 模型设置 ---
  if (pathname === '/api/ai/config') {
    if (method === 'PUT') {
      state.aiConfig = {
        enabled: Boolean(body.enabled),
        provider: String(body.provider || 'local_buddy'),
        baseUrl: String(body.baseUrl || ''),
        model: String(body.model || 'linxiaodai-browser-demo'),
      };
      saveState(state);
    }
    const res: AiConfigResponse = {
      enabled: state.aiConfig.enabled,
      provider: state.aiConfig.provider,
      baseUrl: state.aiConfig.baseUrl,
      model: state.aiConfig.model,
      hasApiKey: false,
      apiKeyMasked: '',
      activeEngine: 'local_buddy',
      presets: [
        {
          id: 'local_buddy',
          label: '内置省钱智算引擎（在线体验免费）',
          baseUrl: '',
          defaultModel: 'linxiaodai-browser-demo',
          requiresKey: false,
          hint: 'GitHub Pages 静态模式下默认启用内置算法，零 Key 零延迟',
        },
      ],
    };
    return res as T;
  }

  if (pathname === '/api/ai/test') {
    const res: AiTestResponse = {
      ok: true,
      latencyMs: 18,
      replyPreview: '林小呆浏览器省钱算账引擎运行正常！',
      error: '',
    };
    return res as T;
  }

  // 默认兜底，永不崩溃
  return { ok: true } as T;
}
