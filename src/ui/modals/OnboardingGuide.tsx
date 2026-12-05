import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  Bike,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronDown,
  Compass,
  Cpu,
  Gift,
  LayoutGrid,
  MapPin,
  MessageSquareText,
  Plus,
  RotateCcw,
  Sparkles,
  Store,
  TicketPercent,
  UsersRound,
  X,
} from 'lucide-react';
import { BrandLogoMark } from '../illustrations';
import { EXPO_OUT, SPRING_DELIGHT, SPRING_SMOOTH } from '../motion';
import { CollapsePresence } from '../motionPrimitives';
import {
  lockBodyScroll,
  TactileButton,
  unlockBodyScroll,
  useEscapeStack,
  useFocusTrap,
} from '../primitives';

export interface OnboardingGuideProps {
  open: boolean;
  onClose: (completed?: boolean) => void;
  deliveryAddress: string;
  meituanLoggedIn: boolean;
  activeOrderCount?: number;
  cartCount?: number;
  /** 切回首页对话视图，确保盲盒/3入口/输入框等锚点在 DOM 中存在 */
  onEnsureHomeView: () => void;
  onTryAddress: () => void;
  onTryConsole: () => void;
  onTryBlindBox: () => void;
  onTryMarketplace: () => void;
  onTryQuiz?: () => void;
  onTryDiningRoom?: () => void;
  onTryOrders?: () => void;
  onTryCart?: () => void;
  onTryTaste?: () => void;
  onTrySaved?: () => void;
  onTrySampleChat: () => void;
}

interface SpotlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
  radius: number;
}

type GuideStepId =
  | 'welcome'
  | 'address'
  | 'meituan-ai'
  | 'blindbox'
  | 'marketplace'
  | 'dynamic-island'
  | 'cart-addons'
  | 'nav-and-taste';

interface GuideStep {
  id: GuideStepId;
  selector: string | null;
  mobileSelector?: string | null;
  requiresHome?: boolean;
  pad?: number;
  radius?: number;
  tag: string;
  title: string;
  description: string;
  buddyTip: string;
  tryLabel?: string;
}

const GUIDE_STEPS: GuideStep[] = [
  {
    id: 'welcome',
    selector: null,
    tag: '欢迎认识饭团小呆',
    title: '30 秒带你用十几块吃上最香一顿',
    description:
      '林小呆核心帮你在十几块预算里自动算神券与满减、按券后到手价吃到最香一顿；纠结时还能顺手拆个盲盒，更有灵动岛骑手追踪、原地凑单与 6 大 AI 大脑——边看边亲手试玩！',
    buddyTip: '上方可随时切「全部功能 (9)」查图鉴，也支持键盘 ← / → 或点击进度圆点自由跳步。',
  },
  {
    id: 'address',
    selector: '[data-tour="address-pill"]',
    pad: 6,
    radius: 22,
    tag: '第 1 站 · 找店坐标',
    title: '锁定送达地址，附近真店秒现身',
    description:
      '这里决定你会看到哪些附近真实在售商家、配送费和预计送达时间。支持搜索全国任意小区或 GPS 定位，常切公司/家里也会自动记住门店快照。',
    buddyTip: '切回已同步过的位置会自动秒开快照并在后台静默拉新，不用干等。',
    tryLabel: '去改 / 搜索定位',
  },
  {
    id: 'meituan-ai',
    selector: '[data-tour="meituan-ai-btn"]',
    pad: 6,
    radius: 22,
    tag: '第 2 站 · 双核外挂',
    title: '连美团算神券，还能配 6 大 AI 大脑',
    description:
      '点击打开「美团与 AI 控制台」：连上美团后同步附近真店与个人神券（只算价，绝不擅自扣款或核销）；还能接入 DeepSeek、通义千问、智谱、Gemini、OpenAI 或本机 Ollama。',
    buddyTip: '不配 API Key 也完全好用，自带「本地吃货损友」引擎随时兜底！',
    tryLabel: '打开控制台看看',
  },
  {
    id: 'blindbox',
    selector: '[data-tour="blindbox-card"]',
    requiresHome: true,
    pad: 8,
    radius: 26,
    tag: '第 3 站 · 省钱主场 + 盲盒彩蛋',
    title: '十几块预算精算最省 · 纠结再拆个盲盒',
    description:
      '选好 ¥15 / ¥20 / ¥25 等到手预算和口味，点「帮我找今天最省的」立刻按券后到手价自动叠神券与满减翻出最值真店；实在纠结吃什么，还能顺手点「拆个盲盒」摇出食运签与 2 个备选！',
    buddyTip: '切换 ¥15内 / ¥20内 预算时，下方今日最省真店榜也会跟着实时刷新哦。',
    tryLabel: '顺手拆个盲盒试试',
  },
  {
    id: 'marketplace',
    selector: '[data-tour="quick-entries"]',
    requiresHome: true,
    pad: 8,
    radius: 20,
    tag: '第 4 站 · 逛店与玩乐',
    title: '券后 ¥20 内挑真店 · 食欲人格签 · 饭搭子',
    description:
      '「站内逛美团外卖」支持一键筛「券后 ¥20 内」，并按「神券最值」「到手最低」排序一眼看清立省多少；「食欲人格签」3 题直觉测好味真菜；「饭搭子投票」群选平票还能让小呆 AI 拍板！',
    buddyTip: '点击下方任意入口都能直达，逛店页还能叠加免配送、高分、30 分钟内筛选。',
    tryLabel: '去逛附近真店',
  },
  {
    id: 'dynamic-island',
    selector: '[data-tour="live-island"]',
    mobileSelector: null,
    pad: 8,
    radius: 24,
    tag: '第 5 站 · 特色亮点',
    title: '顶部「灵动岛」· 骑手配送实时追踪',
    description:
      '下单或同步美团进行中订单后，顶栏正中会自动浮现一颗「灵动岛」胶囊：不管你在逛店、聊吃还是翻档案，都能一眼看到商家接单、出餐、骑手位置与送达倒计时！',
    buddyTip: '下面给你放了一颗可互动的迷你灵动岛，点它亲自试试展开效果！',
    tryLabel: '打开订单与配送',
  },
  {
    id: 'cart-addons',
    selector: '[data-tour="cart-bag-btn"]',
    pad: 6,
    radius: 22,
    tag: '第 6 站 · 省钱外挂',
    title: '购物袋神券精算 & 小呆原地凑单神器',
    description:
      '商品加购会带着抛物线飞进右上角购物袋！差几块满神券或起送价时，点「去凑单」会原地推 3~5 款精准踩线小食/饮品，点一下立刻解锁满减流光；多规格菜会自动弹冰度/糖度面板绝不漏选。',
    buddyTip: '点下面沙盘里的「+ 凑单」，亲眼看看 ¥17 怎么凑成 2 杯仅付 ¥20！',
    tryLabel: '打开购物袋看看',
  },
  {
    id: 'nav-and-taste',
    selector: '[data-tour="sidebar-nav"]',
    mobileSelector: '[data-tour="mobile-nav"]',
    requiresHome: true,
    pad: 8,
    radius: 24,
    tag: '第 7 站 · 专属成长',
    title: '口味档案 · 味觉护照 · 心动收藏与聊吃',
    description:
      '左侧导航栏（手机在底栏）集齐了你的全部吃货资产：「档案」可设长期忌口/过敏原/预算，并靠订单点亮 8 大味觉护照印章与饭感周报；「收藏」支持一键复购、重命名与进店；底栏直接说人话找我，点喜欢/避雷越吃越懂你！',
    buddyTip: '现在就去设一下长期忌口，或者让我帮你发一句试试手气？',
    tryLabel: '去设口味档案',
  },
];

interface FeatureCatalogItem {
  id: string;
  badge: string;
  title: string;
  summary: string;
  howToUse: string;
  tourStepIndex: number;
  tryAction:
    | 'address'
    | 'console'
    | 'blindbox'
    | 'marketplace'
    | 'quiz'
    | 'dining'
    | 'orders'
    | 'cart'
    | 'taste'
    | 'saved'
    | 'chat';
  tryLabel: string;
  icon:
    | 'island'
    | 'box'
    | 'coupon'
    | 'ai'
    | 'store'
    | 'quiz'
    | 'dining'
    | 'taste'
    | 'saved';
}

const FEATURE_CATALOG: FeatureCatalogItem[] = [
  {
    id: 'island',
    badge: '顶部实时胶囊',
    title: '灵动岛 · 骑手与出餐追踪',
    summary: '进行中的外卖订单自动悬浮在顶栏中央，实时展示接单、制作、骑手距离与预计送达时间。',
    howToUse: '下单或同步美团进行中订单后自动出现；点击可展开进度条或跳转订单详情，断网时也会变身重连提示岛。',
    tourStepIndex: 5,
    tryAction: 'orders',
    tryLabel: '看订单与追踪',
    icon: 'island',
  },
  {
    id: 'blindbox',
    badge: '纠结彩蛋玩法',
    title: '顺手拆个盲盒 + 备选切换',
    summary: '核心先帮你把十几块预算算到最省，实在纠结吃什么时可顺手拆个盲盒，附带食运签与 2 个零等待备选。',
    howToUse: '点首页主卡副按钮「拆个盲盒」；摇完可直接在舞台里点备选胶囊切换，点「再摇一盒」自动排重避雷。',
    tourStepIndex: 3,
    tryAction: 'blindbox',
    tryLabel: '顺手拆一盒',
    icon: 'box',
  },
  {
    id: 'addons',
    badge: '狠省钱外挂',
    title: '全链路神券精算 & 原地凑单神器',
    summary: '自动算清餐盒费、门店满减与个人美团神券叠减实付，差几块满券时原地推荐精准搭子。',
    howToUse: '在全菜单底部或购物袋里点「一键凑单 / 去凑单」，多规格菜自动弹规格窗，凑满即亮流光。',
    tourStepIndex: 6,
    tryAction: 'cart',
    tryLabel: '打开购物袋',
    icon: 'coupon',
  },
  {
    id: 'ai-brain',
    badge: '混合双引擎',
    title: '6 大 AI 大脑自由切换 + 吃货损友',
    summary: '支持 DeepSeek、通义千问、智谱 GLM、Gemini、OpenAI、本机 Ollama，脱敏存 Key 与测速预览。',
    howToUse: '点顶栏「已连美团 / 连接美团」打开控制台展开 AI 配置；不填 Key 自动用本地吃货损友引擎。',
    tourStepIndex: 2,
    tryAction: 'console',
    tryLabel: '配 AI 与美团',
    icon: 'ai',
  },
  {
    id: 'marketplace',
    badge: '十几块挑真店',
    title: '站内逛美团外卖 · 券后 ¥20 内 & 到手最低',
    summary: '免跳外部 App 逛附近真实门店，一键筛「券后 ¥20 内」，支持「神券最值 / 到手最低」排序直看实付与立省。',
    howToUse: '点左侧「美团」或首页「站内逛美团外卖」，每家店直接标出原价 → 券后约价与立省金额。',
    tourStepIndex: 4,
    tryAction: 'marketplace',
    tryLabel: '去逛附近真店',
    icon: 'store',
  },
  {
    id: 'quiz',
    badge: '3 题直觉算签',
    title: '今日食欲人格签',
    summary: '3 道轻松直觉选择题，结合附近真店与手头神券当场翻出 2 道匹配真菜，支持一键写回偏好。',
    howToUse: '点首页「食欲人格签」，结果页可直接一键加购、进店、存口味档案或发给小呆接着聊。',
    tourStepIndex: 4,
    tryAction: 'quiz',
    tryLabel: '测今日食欲签',
    icon: 'quiz',
  },
  {
    id: 'dining',
    badge: '多人不扯皮',
    title: '饭搭子群投票 & 平票 AI 拍板',
    summary: '生成 3 家真店候选和 6 位口令发给同事/好友投票，保留神券折后价，平票还能让小呆一键定夺。',
    howToUse: '点左侧/底栏「饭局」，发起选餐房发口令；胜出后可直接进店全菜单或一键加购。',
    tourStepIndex: 4,
    tryAction: 'dining',
    tryLabel: '去开一局投票',
    icon: 'dining',
  },
  {
    id: 'taste',
    badge: '越吃越懂你',
    title: '长期口味设定 · 味觉护照 · 饭感周报',
    summary: '永久记住你的辣度、预算、忌口与过敏原；每次点餐和同步美团订单自动点亮 8 大菜系护照印章。',
    howToUse: '点左侧「档案」可随时修改长期口味设定、查看本周饭感周报与下一枚待点亮印章。',
    tourStepIndex: 7,
    tryAction: 'taste',
    tryLabel: '查看口味档案',
    icon: 'taste',
  },
  {
    id: 'saved',
    badge: '常吃一键复购',
    title: '心动收藏夹 & 历史对话记忆',
    summary: '把吃过的宝藏搭配收进收藏夹，支持按场景分类、原地改名、进店补选与一键整套加购。',
    howToUse: '在任意推荐卡点「收藏」，点左侧「收藏」随时复购，点「历史」可回溯全部聊吃记录。',
    tourStepIndex: 7,
    tryAction: 'saved',
    tryLabel: '打开收藏夹',
    icon: 'saved',
  },
];

function CatalogFeatureIcon({ icon }: { icon: FeatureCatalogItem['icon'] }) {
  switch (icon) {
    case 'island':
      return <Bike size={15} aria-hidden="true" className="text-emerald-700" />;
    case 'box':
      return <Gift size={15} aria-hidden="true" className="text-orange-600" />;
    case 'coupon':
      return <TicketPercent size={15} aria-hidden="true" className="text-rose-600" />;
    case 'ai':
      return <Cpu size={15} aria-hidden="true" className="text-amber-700" />;
    case 'store':
      return <Store size={15} aria-hidden="true" className="text-amber-700" />;
    case 'quiz':
      return <Sparkles size={15} aria-hidden="true" className="text-rose-600" />;
    case 'dining':
      return <UsersRound size={15} aria-hidden="true" className="text-orange-600" />;
    case 'taste':
      return <Compass size={15} aria-hidden="true" className="text-orange-700" />;
    case 'saved':
      return <Bookmark size={15} aria-hidden="true" className="text-rose-600" />;
  }
}

/**
 * 迷你交互式灵动岛沙盘：让还没下过单的新手也能当场点击展开/切换进度，直观感受灵动岛！
 */
function InteractiveDynamicIslandSandbox() {
  const reduced = useReducedMotion();
  const [expanded, setExpanded] = useState(false);
  const [stage, setStage] = useState<0 | 1 | 2>(1);

  const stages = [
    {
      pillText: '商家正在现做 · 预计 22 分钟送达',
      dot: 'bg-amber-600',
      badge: '制作中',
      progress: 42,
      rider: '门店已接单，正在热火现炒装盒',
    },
    {
      pillText: '骑手配送中 · 距你 600m · 12 分钟',
      dot: 'bg-emerald-500',
      badge: '配送中',
      progress: 76,
      rider: '美团专送 · 陈师傅正快马加鞭赶来',
    },
    {
      pillText: '即将送达 · 骑手已到楼下',
      dot: 'bg-orange-500',
      badge: '快到了',
      progress: 96,
      rider: '陈师傅已到达附近，准备开炫热乎好饭！',
    },
  ] as const;

  const cur = stages[stage];

  return (
    <div className="mt-3 rounded-2xl border border-slate-900/10 bg-gradient-to-b from-slate-50/95 to-white p-3">
      <div className="mb-2 flex items-center justify-between text-[10px] font-bold text-slate-500">
        <span className="inline-flex items-center gap-1">
          <Sparkles size={11} aria-hidden="true" className="text-orange-600" />
          <span>灵动岛互动沙盘（点胶囊亲自体验）</span>
        </span>
        <span className="text-orange-700">{expanded ? '已展开' : '点我展开'}</span>
      </div>

      <div className="flex justify-center">
        <div className="w-full max-w-[348px]">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(v => !v)}
            className="pressable flex w-full items-center justify-between gap-2 rounded-full bg-[#241E1B] px-3.5 py-2 text-left text-xs font-semibold text-white shadow-[0_10px_24px_-8px_rgba(28,25,23,0.42)] ring-1 ring-amber-200/20 transition-colors hover:bg-[#322A26]"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="relative flex h-2.5 w-2.5 shrink-0">
                {!reduced && (
                  <span
                    className={`absolute inline-flex h-full w-full motion-safe:animate-ping rounded-full opacity-70 ${cur.dot}`}
                  />
                )}
                <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${cur.dot}`} />
              </span>
              <span className="truncate">{cur.pillText}</span>
            </span>
            <ChevronDown
              size={14}
              aria-hidden="true"
              className={`shrink-0 text-slate-300 transition-transform duration-200 ${
                expanded ? 'rotate-180' : ''
              }`}
            />
          </button>

          <CollapsePresence show={expanded}>
            <div className="pt-2">
              <div className="rounded-2xl border border-amber-200/15 bg-[#241E1B] p-3 text-white shadow-md">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="inline-flex items-center gap-1.5 font-bold text-amber-300">
                    <Bike size={13} aria-hidden="true" />
                    <span>招牌窑鸡套餐 · {cur.badge}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setStage(prev => ((prev + 1) % 3) as 0 | 1 | 2)}
                    className="pressable rounded-full bg-white/12 px-2 py-0.5 text-[10px] font-semibold text-white transition-colors hover:bg-white/22"
                  >
                    模拟下一进度 →
                  </button>
                </div>

                {/* Progress bar */}
                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                  <motion.div
                    initial={false}
                    animate={{ width: `${cur.progress}%` }}
                    transition={reduced ? { duration: 0.01 } : SPRING_SMOOTH}
                    className="h-full rounded-full bg-gradient-to-r from-amber-400 via-orange-400 to-emerald-400"
                  />
                </div>

                <div className="mt-2 flex items-center justify-between text-[10px] text-slate-300">
                  <span>{cur.rider}</span>
                  <span className="shrink-0 font-bold text-emerald-300 tabular-nums">
                    {cur.progress}%
                  </span>
                </div>
              </div>
            </div>
          </CollapsePresence>
        </div>
      </div>
    </div>
  );
}

/**
 * 迷你交互式凑单解锁神券沙盘：点一下「+ 凑单」秒看满 35 减 16 的真实省钱爽感！
 */
function InteractiveAddonSandbox() {
  const [added, setAdded] = useState(false);

  return (
    <div className="mt-3 rounded-2xl border border-orange-200/85 bg-gradient-to-br from-[#FFFBF5] via-orange-50/75 to-amber-50/55 p-3">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="inline-flex items-center gap-1 rounded-md bg-gradient-to-r from-orange-600 to-rose-600 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
          <TicketPercent size={10} aria-hidden="true" />
          <span>凑单试玩沙盘</span>
        </span>
        {added ? (
          <button
            type="button"
            onClick={() => setAdded(false)}
            className="pressable inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-slate-900"
          >
            <RotateCcw size={11} aria-hidden="true" />
            <span>重演一次</span>
          </button>
        ) : (
          <span className="font-bold text-rose-700 tabular-nums">差 ¥18 满 35 减 16</span>
        )}
      </div>

      {!added ? (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-orange-200/80 bg-white px-2.5 py-2 shadow-2xs">
          <div className="min-w-0">
            <strong className="block truncate text-xs font-bold text-slate-900">
              推荐凑单：玉山兰音（¥18）
            </strong>
            <span className="block text-[10px] font-semibold text-rose-700">
              精准踩满 ¥35 门槛！加它直接吃满 -¥16 神券
            </span>
          </div>
          <TactileButton
            type="button"
            onClick={() => setAdded(true)}
            className="btn-accent-primary inline-flex shrink-0 items-center gap-0.5 rounded-full px-2.5 py-1 text-[11px] font-bold shadow-2xs"
          >
            <Plus size={12} strokeWidth={2.6} aria-hidden="true" />
            <span>凑单</span>
          </TactileButton>
        </div>
      ) : (
        <div className="promo-unlock-shimmer mt-2 flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/90 px-3 py-2">
          <div className="min-w-0">
            <strong className="flex items-center gap-1 text-xs font-extrabold text-emerald-900">
              <CheckCircle2 size={13} aria-hidden="true" className="shrink-0 text-emerald-600" />
              <span>已解锁「满 35 减 16」神券！</span>
            </strong>
            <span className="block text-[10px] font-medium text-emerald-800">
              2 杯原价 ¥36（含配送），叠券实付仅 ¥20，多加 1 杯只多花 ¥2！
            </span>
          </div>
          <div className="shrink-0 text-right tabular-nums">
            <span className="block text-[10px] text-slate-500 line-through">¥36</span>
            <strong className="text-sm font-black text-rose-700">¥20</strong>
          </div>
        </div>
      )}
    </div>
  );
}

function measureElementRect(selector: string | null, pad = 8, radius = 20): SpotlightRect | null {
  if (!selector || typeof document === 'undefined') return null;
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(4, r.left - pad);
  const top = Math.max(4, r.top - pad);
  const right = Math.min(vw - 4, r.right + pad);
  const bottom = Math.min(vh - 4, r.bottom + pad);
  return {
    top,
    left,
    width: Math.max(24, right - left),
    height: Math.max(24, bottom - top),
    radius,
  };
}

export function OnboardingGuide({
  open,
  onClose,
  deliveryAddress,
  meituanLoggedIn,
  activeOrderCount = 0,
  cartCount = 0,
  onEnsureHomeView,
  onTryAddress,
  onTryConsole,
  onTryBlindBox,
  onTryMarketplace,
  onTryQuiz,
  onTryDiningRoom,
  onTryOrders,
  onTryCart,
  onTryTaste,
  onTrySaved,
  onTrySampleChat,
}: OnboardingGuideProps) {
  const reduced = useReducedMotion();
  const [mode, setMode] = useState<'tour' | 'catalog'>('tour');
  const [stepIndex, setStepIndex] = useState(0);
  const [spotRect, setSpotRect] = useState<SpotlightRect | null>(null);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1440,
    h: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));
  const panelRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardHeight, setCardHeight] = useState(340);

  const handleEscapeClose = useCallback(() => {
    onClose(false);
  }, [onClose]);

  useFocusTrap(panelRef, open);
  useEscapeStack(open, handleEscapeClose);

  // 接入全局滚动锁，防止背景穿透滚动且与叠加弹层安全共存
  useEffect(() => {
    if (!open) return;
    lockBodyScroll();
    return () => {
      unlockBodyScroll();
    };
  }, [open]);

  const currentStep = GUIDE_STEPS[stepIndex] || GUIDE_STEPS[0];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === GUIDE_STEPS.length - 1;

  const activeSelector = useMemo(() => {
    if (mode !== 'tour') return null;
    if (viewport.w < 1024 && currentStep.mobileSelector !== undefined) {
      return currentStep.mobileSelector;
    }
    return currentStep.selector;
  }, [mode, viewport.w, currentStep.selector, currentStep.mobileSelector]);

  // Reset cleanly on open
  useEffect(() => {
    if (open) {
      setMode('tour');
      setStepIndex(0);
      setSpotRect(null);
    }
  }, [open]);

  const ensureHomeRef = useRef(onEnsureHomeView);
  ensureHomeRef.current = onEnsureHomeView;

  useEffect(() => {
    if (!open || mode !== 'tour') return;
    if (currentStep.requiresHome) {
      ensureHomeRef.current();
    }
  }, [open, mode, currentStep.requiresHome]);

  const syncRect = useCallback(() => {
    setViewport({ w: window.innerWidth, h: window.innerHeight });
    setSpotRect(measureElementRect(activeSelector, currentStep.pad ?? 8, currentStep.radius ?? 20));
  }, [activeSelector, currentStep.pad, currentStep.radius]);

  useEffect(() => {
    if (!open) return;
    if (!activeSelector) {
      setSpotRect(null);
      setViewport({ w: window.innerWidth, h: window.innerHeight });
      return;
    }

    let rafId = 0;
    let settleTimer = 0;

    const scrollAndMeasure = () => {
      const el = document.querySelector<HTMLElement>(activeSelector);
      if (el) {
        const r = el.getBoundingClientRect();
        const outOfView = r.top < 64 || r.bottom > window.innerHeight - 64;
        if (outOfView) {
          el.scrollIntoView({
            behavior: reduced ? 'auto' : 'smooth',
            block: 'center',
            inline: 'nearest',
          });
        }
      }
      syncRect();
      settleTimer = window.setTimeout(syncRect, reduced ? 40 : 280);
    };

    rafId = window.requestAnimationFrame(scrollAndMeasure);

    const onReflow = () => {
      window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(syncRect);
    };

    window.addEventListener('resize', onReflow, { passive: true });
    window.addEventListener('scroll', onReflow, { passive: true, capture: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow, true);
    };
  }, [open, activeSelector, reduced, syncRect]);

  useLayoutEffect(() => {
    if (!open || !cardRef.current) return;
    const h = cardRef.current.getBoundingClientRect().height;
    if (h > 40) setCardHeight(h);
  }, [open, mode, stepIndex, spotRect, viewport.w]);

  // 仅处理带逛模式下的左右方向键切步（Escape 已统一交由 useEscapeStack 管理）
  useEffect(() => {
    if (!open || mode !== 'tour') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        if (stepIndex < GUIDE_STEPS.length - 1) {
          setStepIndex(prev => prev + 1);
        } else {
          onClose(true);
        }
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setStepIndex(prev => Math.max(0, prev - 1));
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, mode, stepIndex, onClose]);

  const dispatchAction = (action: FeatureCatalogItem['tryAction']) => {
    switch (action) {
      case 'address':
        onClose(false);
        onTryAddress();
        break;
      case 'console':
        onClose(false);
        onTryConsole();
        break;
      case 'blindbox':
        onClose(true);
        onTryBlindBox();
        break;
      case 'marketplace':
        onClose(false);
        onTryMarketplace();
        break;
      case 'quiz':
        onClose(false);
        onTryQuiz?.();
        break;
      case 'dining':
        onClose(false);
        onTryDiningRoom?.();
        break;
      case 'orders':
        onClose(false);
        onTryOrders?.();
        break;
      case 'cart':
        onClose(false);
        onTryCart?.();
        break;
      case 'taste':
        onClose(true);
        onTryTaste?.();
        break;
      case 'saved':
        onClose(false);
        onTrySaved?.();
        break;
      case 'chat':
        onClose(true);
        onTrySampleChat();
        break;
    }
  };

  const handleStepTryAction = () => {
    switch (currentStep.id) {
      case 'address':
        dispatchAction('address');
        break;
      case 'meituan-ai':
        dispatchAction('console');
        break;
      case 'blindbox':
        dispatchAction('blindbox');
        break;
      case 'marketplace':
        dispatchAction('marketplace');
        break;
      case 'dynamic-island':
        dispatchAction('orders');
        break;
      case 'cart-addons':
        dispatchAction('cart');
        break;
      case 'nav-and-taste':
        if (onTryTaste) {
          dispatchAction('taste');
        } else {
          dispatchAction('chat');
        }
        break;
      default:
        setStepIndex(1);
    }
  };

  // Compute smart non-overlapping card coordinates inside viewport
  const cardLayout = useMemo(() => {
    const margin = viewport.w < 640 ? 12 : 18;
    if (mode === 'catalog') {
      return {
        centered: true as const,
        width: Math.min(700, viewport.w - margin * 2),
        top: 0,
        left: 0,
      };
    }

    const width = Math.min(viewport.w < 640 ? viewport.w - margin * 2 : 436, viewport.w - margin * 2);

    if (!spotRect) {
      return {
        centered: true as const,
        width: Math.min(488, viewport.w - margin * 2),
        top: 0,
        left: 0,
      };
    }

    const gap = 14;
    const estH = Math.min(cardHeight, viewport.h - margin * 2);
    const spaceBelow = viewport.h - (spotRect.top + spotRect.height) - margin;
    const spaceAbove = spotRect.top - margin;
    const isTallSideTarget = spotRect.height > viewport.h * 0.4 && spotRect.width < 140;

    let top: number;
    let left: number;

    if (isTallSideTarget && viewport.w - (spotRect.left + spotRect.width) - margin >= width + gap) {
      // Tall left rail -> place neatly to the right
      left = spotRect.left + spotRect.width + gap;
      top = spotRect.top + spotRect.height / 2 - estH / 2;
    } else if (spaceBelow >= estH + gap) {
      top = spotRect.top + spotRect.height + gap;
      left = spotRect.left + spotRect.width / 2 - width / 2;
    } else if (spaceAbove >= estH + gap) {
      top = spotRect.top - estH - gap;
      left = spotRect.left + spotRect.width / 2 - width / 2;
    } else if (viewport.w >= 960 && viewport.w - (spotRect.left + spotRect.width) - margin >= width + gap) {
      left = spotRect.left + spotRect.width + gap;
      top = spotRect.top + spotRect.height / 2 - estH / 2;
    } else if (viewport.w >= 960 && spotRect.left - margin >= width + gap) {
      left = spotRect.left - width - gap;
      top = spotRect.top + spotRect.height / 2 - estH / 2;
    } else {
      top = spaceBelow >= spaceAbove ? viewport.h - estH - margin : margin;
      left = spotRect.left + spotRect.width / 2 - width / 2;
    }

    left = Math.max(margin, Math.min(viewport.w - width - margin, left));
    top = Math.max(margin, Math.min(viewport.h - estH - margin, top));

    return { centered: false as const, width, top, left };
  }, [mode, spotRect, viewport.w, viewport.h, cardHeight]);

  const statusPill = useMemo(() => {
    if (currentStep.id === 'address') {
      return deliveryAddress
        ? { ok: true, text: `已设定位 · ${deliveryAddress}` }
        : { ok: false, text: '还没填地址 · 可搜全国小区' };
    }
    if (currentStep.id === 'meituan-ai') {
      return meituanLoggedIn
        ? { ok: true, text: '已连美团 · 实时真店与神券就绪' }
        : { ok: false, text: '未连美团 · 点右上角随时可连' };
    }
    if (currentStep.id === 'dynamic-island') {
      return activeOrderCount > 0
        ? { ok: true, text: `当前有 ${activeOrderCount} 笔进行中订单 · 灵动岛已亮起` }
        : { ok: false, text: '当前无进行中订单 · 可用下方沙盘先试玩灵动岛' };
    }
    if (currentStep.id === 'cart-addons') {
      return cartCount > 0
        ? { ok: true, text: `购物袋已有 ${cartCount} 件商品 · 可随时核价与凑单` }
        : { ok: false, text: '购物袋空空如也 · 下方沙盘先感受凑单省钱魔法' };
    }
    return null;
  }, [currentStep.id, deliveryAddress, meituanLoggedIn, activeOrderCount, cartCount]);

  const guideContent = (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label="林小呆交互式新手使用指南"
          tabIndex={-1}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduced ? 0.01 : 0.2, ease: EXPO_OUT }}
          className="fixed inset-0 z-[80] outline-none"
        >
          {/* SVG Spotlight Cutout Backdrop */}
          <svg
            width={viewport.w}
            height={viewport.h}
            viewBox={`0 0 ${viewport.w} ${viewport.h}`}
            className="fixed inset-0 h-full w-full cursor-pointer"
            onClick={() => onClose(false)}
            aria-hidden="true"
          >
            <defs>
              <mask id="linxiaodai-tour-mask">
                <rect x="0" y="0" width={viewport.w} height={viewport.h} fill="white" />
                {spotRect && mode === 'tour' && (
                  <rect
                    x={spotRect.left}
                    y={spotRect.top}
                    width={spotRect.width}
                    height={spotRect.height}
                    rx={spotRect.radius}
                    ry={spotRect.radius}
                    fill="black"
                  />
                )}
              </mask>
            </defs>
            <rect
              x="0"
              y="0"
              width={viewport.w}
              height={viewport.h}
              fill="rgba(28, 25, 23, 0.56)"
              mask="url(#linxiaodai-tour-mask)"
            />
          </svg>

          {/* Animated Warm Terracotta Spotlight Ring */}
          {spotRect && mode === 'tour' && (
            <motion.div
              aria-hidden="true"
              initial={false}
              animate={{
                top: spotRect.top,
                left: spotRect.left,
                width: spotRect.width,
                height: spotRect.height,
                borderRadius: spotRect.radius,
              }}
              transition={reduced ? { duration: 0.01 } : SPRING_SMOOTH}
              className="pointer-events-none fixed z-[81] flex items-center justify-center border-2 border-orange-400 shadow-[0_0_0_5px_rgba(249,115,22,0.22),0_12px_32px_rgba(234,88,12,0.25)]"
            >
              {currentStep.id === 'dynamic-island' && activeOrderCount === 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#241E1B]/95 px-2.5 py-1 text-[11px] font-bold text-amber-200 shadow-xs ring-1 ring-amber-200/20">
                  <Sparkles size={11} aria-hidden="true" className="text-amber-300" />
                  <span>灵动岛浮现位</span>
                </span>
              )}
            </motion.div>
          )}

          {/* Coachmark / Feature Catalog Card */}
          <div
            className={
              cardLayout.centered
                ? 'pointer-events-none fixed inset-0 z-[82] flex items-center justify-center p-3 sm:p-4'
                : 'pointer-events-none fixed inset-0 z-[82]'
            }
          >
            <motion.div
              ref={cardRef}
              key={mode === 'catalog' ? 'catalog-view' : currentStep.id}
              initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 4 }}
              transition={reduced ? { duration: 0.01 } : SPRING_DELIGHT}
              style={
                cardLayout.centered
                  ? { width: cardLayout.width }
                  : {
                      position: 'fixed',
                      top: cardLayout.top,
                      left: cardLayout.left,
                      width: cardLayout.width,
                    }
              }
              className="pointer-events-auto flex max-h-[calc(100vh-24px)] flex-col overflow-hidden rounded-[26px] border border-orange-200/85 bg-white/98 p-4 shadow-[0_24px_60px_-14px_rgba(15,23,42,0.38)] backdrop-blur-xl sm:p-5"
            >
              {/* Top Mode Switcher + Close */}
              <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2">
                <div
                  className="inline-flex items-center rounded-full bg-slate-100 p-0.5 text-[11px] font-bold"
                  role="tablist"
                  aria-label="指南模式切换"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'tour'}
                    onClick={() => setMode('tour')}
                    className={`pressable inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition-colors ${
                      mode === 'tour'
                        ? 'bg-white text-orange-700 shadow-2xs ring-1 ring-orange-200/80'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Sparkles size={11} aria-hidden="true" />
                    <span>聚光灯带逛</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'catalog'}
                    onClick={() => setMode('catalog')}
                    className={`pressable inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition-colors ${
                      mode === 'catalog'
                        ? 'bg-white text-orange-700 shadow-2xs ring-1 ring-orange-200/80'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <LayoutGrid size={11} aria-hidden="true" />
                    <span>全部功能 ({FEATURE_CATALOG.length})</span>
                  </button>
                </div>

                <button
                  type="button"
                  aria-label="跳过并关闭新手指南"
                  onClick={() => onClose(false)}
                  className="hit-expand pressable inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-semibold text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800"
                >
                  <span>跳过</span>
                  <X size={13} aria-hidden="true" />
                </button>
              </div>

              {mode === 'catalog' ? (
                /* =================== 全功能交互式图鉴视图 =================== */
                <div className="flex min-h-0 flex-1 flex-col">
                  <div className="mb-3 flex items-center gap-3">
                    <BrandLogoMark size={40} />
                    <div className="min-w-0">
                      <h2 className="display-heading text-base font-extrabold text-slate-900 sm:text-lg">
                        林小呆全部宝藏功能图鉴
                      </h2>
                      <p className="text-xs text-slate-600">
                        核心帮你在十几块预算里自动算神券与满减，另有原地凑单、灵动岛追踪、顺手拆盲盒等 9 大功能，点哪项都能直接跳去体验
                      </p>
                    </div>
                  </div>

                  <div className="grid min-h-0 flex-1 grid-cols-1 gap-2.5 overflow-y-auto overscroll-contain pr-0.5 sm:grid-cols-2">
                    {FEATURE_CATALOG.map(feat => (
                      <div
                        key={feat.id}
                        className="flex flex-col justify-between rounded-2xl border border-slate-900/[0.08] bg-gradient-to-br from-white via-white to-orange-50/35 p-3 shadow-2xs"
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-orange-50 ring-1 ring-orange-200/70">
                                <CatalogFeatureIcon icon={feat.icon} />
                              </span>
                              <span>{feat.title}</span>
                            </span>
                          </div>
                          <span className="mt-1.5 inline-block rounded-full bg-orange-50 px-2 py-0.5 text-[10px] font-bold text-orange-700 ring-1 ring-orange-200/60">
                            {feat.badge}
                          </span>
                          <p className="mt-1.5 text-[11px] leading-relaxed font-medium text-slate-700">
                            {feat.summary}
                          </p>
                          <p className="mt-1 text-[10px] leading-relaxed text-slate-500">
                            <b className="text-slate-600">怎么用：</b>
                            {feat.howToUse}
                          </p>
                        </div>

                        <div className="mt-2.5 flex items-center gap-1.5 border-t border-slate-900/[0.06] pt-2">
                          <button
                            type="button"
                            onClick={() => {
                              setStepIndex(feat.tourStepIndex);
                              setMode('tour');
                            }}
                            className="pressable inline-flex flex-1 items-center justify-center gap-1 rounded-xl border border-slate-900/10 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-700 transition-colors hover:bg-slate-50"
                          >
                            <MapPin size={11} aria-hidden="true" />
                            <span>看位置</span>
                          </button>
                          <TactileButton
                            type="button"
                            onClick={() => dispatchAction(feat.tryAction)}
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-orange-600 px-2 py-1.5 text-[11px] font-bold text-white transition-colors hover:bg-orange-700"
                          >
                            <span>{feat.tryLabel}</span>
                            <ArrowRight size={11} aria-hidden="true" />
                          </TactileButton>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="mt-3 flex shrink-0 items-center justify-between gap-2 border-t border-slate-900/[0.06] pt-3">
                    <button
                      type="button"
                      onClick={() => {
                        setStepIndex(1);
                        setMode('tour');
                      }}
                      className="pressable inline-flex items-center gap-1 text-xs font-bold text-orange-700 hover:text-orange-800"
                    >
                      <Sparkles size={13} aria-hidden="true" />
                      <span>切回聚光灯一步步带逛</span>
                    </button>
                    <TactileButton
                      type="button"
                      onClick={() => onClose(true)}
                      className="btn-accent-primary inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-4 py-1.5 text-xs font-bold"
                    >
                      <Check size={14} aria-hidden="true" />
                      <span>明白了，开始干饭</span>
                    </TactileButton>
                  </div>
                </div>
              ) : (
                /* =================== 8 站聚光灯带逛视图 =================== */
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5">
                  {/* Step Progress Dots */}
                  <div className="mb-3 flex items-center gap-1.5" role="tablist" aria-label="指南步骤">
                    {GUIDE_STEPS.map((s, idx) => {
                      const active = idx === stepIndex;
                      const done = idx < stepIndex;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          aria-label={`跳到第 ${idx + 1} 步：${s.title}`}
                          onClick={() => setStepIndex(idx)}
                          className={`h-2 rounded-full transition-[width,background-color] duration-200 focus-visible:outline-2 focus-visible:outline-orange-600 ${
                            active
                              ? 'w-6 bg-orange-600'
                              : done
                                ? 'w-2 bg-orange-300 hover:bg-orange-400'
                                : 'w-2 bg-slate-200 hover:bg-slate-300'
                          }`}
                        />
                      );
                    })}
                    <span className="ml-1.5 text-[11px] font-bold text-slate-500 tabular-nums">
                      {stepIndex + 1} / {GUIDE_STEPS.length}
                    </span>
                  </div>

                  {/* Mascot Header + Step Tag + Title */}
                  <div className="flex items-start gap-3">
                    <BrandLogoMark size={isFirst ? 48 : 40} />
                    <div className="min-w-0 flex-1">
                      <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 px-2.5 py-0.5 text-[11px] font-bold text-orange-700 ring-1 ring-orange-200/80">
                        <Sparkles size={11} aria-hidden="true" />
                        <span>{currentStep.tag}</span>
                      </span>
                      <h2 className="display-heading mt-1.5 text-base font-extrabold leading-snug text-slate-900 sm:text-lg">
                        {currentStep.title}
                      </h2>
                    </div>
                  </div>

                  {/* Live Status Pill */}
                  {statusPill && (
                    <div
                      className={`mt-2.5 inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold ${
                        statusPill.ok
                          ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200/80'
                          : 'bg-amber-50 text-amber-900 ring-1 ring-amber-200/80'
                      }`}
                    >
                      {statusPill.ok ? (
                        <CheckCircle2 size={12} aria-hidden="true" className="shrink-0 text-emerald-600" />
                      ) : (
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-orange-500" aria-hidden="true" />
                      )}
                      <span className="truncate">{statusPill.text}</span>
                    </div>
                  )}

                  {/* Body Copy */}
                  <p className="text-pretty mt-2.5 text-xs leading-relaxed text-slate-600 sm:text-[13px]">
                    {currentStep.description}
                  </p>

                  {/* Welcome Step: 6 Clickable Feature Jump Pills (includes Dynamic Island & Smart Add-Ons!) */}
                  {currentStep.id === 'welcome' && (
                    <div className="mt-3 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {[
                        { step: 1, icon: MapPin, color: 'text-orange-600', text: '锁定坐标看附近真实好店' },
                        { step: 2, icon: Cpu, color: 'text-amber-700', text: '连美团神券 + 6 大 AI 大脑' },
                        { step: 3, icon: Gift, color: 'text-orange-600', text: '十几块精算最省 · 纠结顺手拆盲盒' },
                        { step: 5, icon: Bike, color: 'text-emerald-700', text: '顶部灵动岛 · 实时骑手追踪' },
                        { step: 6, icon: TicketPercent, color: 'text-rose-600', text: '购物袋神券精算 & 原地凑单' },
                        { step: 7, icon: Compass, color: 'text-orange-700', text: '长期忌口 · 味觉护照 · 收藏夹' },
                      ].map(item => {
                        const Icon = item.icon;
                        return (
                          <button
                            key={item.text}
                            type="button"
                            onClick={() => setStepIndex(item.step)}
                            className="pressable flex items-center gap-2 rounded-xl border border-slate-900/[0.07] bg-slate-50/75 px-2.5 py-2 text-left text-[11px] font-semibold text-slate-700 transition-colors hover:border-orange-200 hover:bg-orange-50/70 hover:text-orange-900"
                          >
                            <Icon size={14} aria-hidden="true" className={`shrink-0 ${item.color}`} />
                            <span className="min-w-0 flex-1 leading-tight">{item.text}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Step 5: Interactive Mini Dynamic Island Sandbox! */}
                  {currentStep.id === 'dynamic-island' && <InteractiveDynamicIslandSandbox />}

                  {/* Step 6: Interactive Mini Smart Add-On Sandbox! */}
                  {currentStep.id === 'cart-addons' && <InteractiveAddonSandbox />}

                  {/* Step 7: Quick Summary Pills for Chat / Taste / Saved / Orders */}
                  {currentStep.id === 'nav-and-taste' && (
                    <div className="mt-3 grid grid-cols-2 gap-1.5 text-[11px]">
                      <div className="rounded-xl border border-slate-900/[0.07] bg-slate-50/80 px-2.5 py-2">
                        <strong className="flex items-center gap-1 font-bold text-slate-800">
                          <Compass size={12} aria-hidden="true" className="text-orange-600" />
                          <span>口味档案 & 护照</span>
                        </strong>
                        <span className="mt-0.5 block text-[10px] text-slate-600">
                          改辣度/忌口/过敏原，点亮 8 大菜系印章
                        </span>
                      </div>
                      <div className="rounded-xl border border-slate-900/[0.07] bg-slate-50/80 px-2.5 py-2">
                        <strong className="flex items-center gap-1 font-bold text-slate-800">
                          <MessageSquareText size={12} aria-hidden="true" className="text-orange-600" />
                          <span>聊吃反馈越吃越准</span>
                        </strong>
                        <span className="mt-0.5 block text-[10px] text-slate-600">
                          推荐卡点喜欢/不太想吃，立即优化排序
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Foodie Buddy Tip Strip */}
                  <div className="mt-3 rounded-2xl border border-orange-200/70 bg-gradient-to-r from-orange-50/85 via-amber-50/55 to-white px-3 py-2 text-[11px] leading-relaxed font-medium text-orange-950">
                    <strong className="mr-1 font-extrabold text-orange-700">小呆贴士：</strong>
                    {currentStep.buddyTip}
                  </div>

                  {/* Footer Controls */}
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-900/[0.06] pt-3">
                    {currentStep.tryLabel ? (
                      <div className="flex items-center gap-1.5">
                        <TactileButton
                          type="button"
                          onClick={handleStepTryAction}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-orange-300/90 bg-orange-50 px-3 py-1.5 text-xs font-bold text-orange-800 transition-colors hover:bg-orange-100"
                        >
                          <Sparkles size={13} aria-hidden="true" className="text-orange-600" />
                          <span>{currentStep.tryLabel}</span>
                        </TactileButton>
                        {currentStep.id === 'nav-and-taste' && (
                          <TactileButton
                            type="button"
                            onClick={() => dispatchAction('chat')}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-xl border border-slate-900/10 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
                          >
                            <span>发一句试试</span>
                          </TactileButton>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setMode('catalog')}
                        className="pressable inline-flex items-center gap-1 rounded-xl border border-slate-900/10 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:border-orange-200 hover:bg-orange-50/70 hover:text-orange-800"
                      >
                        <LayoutGrid size={13} aria-hidden="true" />
                        <span>直接看全部功能</span>
                      </button>
                    )}

                    <div className="ml-auto flex items-center gap-1.5">
                      {!isFirst && (
                        <TactileButton
                          type="button"
                          onClick={() => setStepIndex(prev => Math.max(0, prev - 1))}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-xl border border-slate-900/10 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
                        >
                          <ArrowLeft size={13} aria-hidden="true" />
                          <span>上一步</span>
                        </TactileButton>
                      )}

                      <TactileButton
                        type="button"
                        onClick={() => {
                          if (isLast) {
                            onClose(true);
                          } else {
                            setStepIndex(prev => prev + 1);
                          }
                        }}
                        className="btn-accent-primary inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-4 py-1.5 text-xs font-bold shadow-xs"
                      >
                        {isLast ? (
                          <>
                            <Check size={14} aria-hidden="true" />
                            <span>开始干饭</span>
                          </>
                        ) : (
                          <>
                            <span>{isFirst ? '跟着小呆逛一圈' : '下一步'}</span>
                            <ArrowRight size={13} aria-hidden="true" />
                          </>
                        )}
                      </TactileButton>
                    </div>
                  </div>
                </div>
              )}
            </motion.div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  return typeof document !== 'undefined' ? createPortal(guideContent, document.body) : guideContent;
}
