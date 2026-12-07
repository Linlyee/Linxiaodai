import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Clock3,
  Gift,
  Info,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  TicketPercent,
  Wallet,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  ChatMessage,
  ExtractedRequirements,
  MeituanOpenTarget,
  MenuItem,
  RecommendationResult,
  Restaurant,
  SavedMeal,
  TasteProfile,
} from '../../types';
import {
  buildComposerSuggestions,
  buildRecoveryOptions,
  getMealMoment,
  spiceLabel,
} from '../constants';
import { BrandLogoMark } from '../illustrations';
import { SPRING_SMOOTH, SPRING_SNAPPY } from '../motion';
import { CollapsePresence } from '../motionPrimitives';
import { TactileButton } from '../primitives';
import {
  BentoLaunchpad,
  type LastFavoriteMealShortcut,
  type LaunchpadUserPreferences,
  type PendingReflectionPrompt,
} from './BentoLaunchpad';
import { RecommendationCard } from './RecommendationCard';
import { RecommendationOverview } from './RecommendationOverview';

const FOLLOW_UP_CHIPS = [
  {
    label: '只要 ¥15 以内',
    icon: Wallet,
    accent: 'text-emerald-700',
    prompt: '只要券后到手价 15 元以内的店，其他条件尽量不变，重新挑更省钱吃得饱的',
  },
  {
    label: '只要 30 分钟内',
    icon: Clock3,
    accent: 'text-amber-700',
    prompt: '只要 30 分钟内能送到的店，其他条件尽量不变',
  },
  {
    label: '帮我凑满最大神券',
    icon: TicketPercent,
    accent: 'text-rose-700',
    prompt: '帮我凑满账户里最值的大额神券门槛，推荐到手最省的组合',
  },
  {
    label: '换 3 家不同品类',
    icon: RefreshCw,
    accent: 'text-orange-700',
    prompt: '先换一批，给我重新推荐 3 家不同品类的好店',
  },
] as const;

const THINKING_STAGES = [
  '正在看你附近营业中的高分门店…',
  '正在对照你手头的美团神券算券后价…',
  '正在剔除你的忌口并挑出 3 套最值方案…',
] as const;

function renderInlineEmphasis(text: string, isUser = false) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong
          key={idx}
          className={isUser ? 'font-bold' : 'font-bold text-slate-900'}
        >
          {part.slice(2, -2)}
        </strong>
      );
    }
    return part;
  });
}

export function ChatView({
  messages,
  requirements,
  restaurantCount,
  deliveryAddress,
  meituanLoggedIn,
  savedMeals,
  tasteProfile,
  userPreferences,
  isSending,
  isOpeningBox,
  isOffline = false,
  conversationTitle,
  showcaseRefreshKey,
  isRefreshingLiveShops,
  pendingReflectionOrder,
  lastFavoriteMeal,
  onReturnHome,
  onNewConversation,
  onCancelSending,
  onRefreshLiveShops,
  onOpenPendingReflection,
  onOpenCart,
  onOpenAddress,
  onOpenQuiz,
  onOpenMarketplace,
  onOpenDiningRoom,
  onOpenMeituanBridge,
  onOpenAiSettings,
  onClearRequirements,
  onSend,
  onRetryMessage,
  onBlindBox,
  onAddToCart,
  onAddComboToCart,
  onSaveMeal,
  onUnsaveMeal,
  onOpenShop,
  onOpenRealMeituan,
  onFeedback,
  onRecommendationFeedback,
}: {
  messages: ChatMessage[];
  requirements: ExtractedRequirements;
  restaurantCount: number;
  deliveryAddress: string;
  meituanLoggedIn?: boolean;
  savedMeals: SavedMeal[];
  tasteProfile: TasteProfile | null;
  userPreferences?: LaunchpadUserPreferences;
  isSending: boolean;
  isOpeningBox: boolean;
  isOffline?: boolean;
  conversationTitle?: string;
  showcaseRefreshKey?: number;
  isRefreshingLiveShops?: boolean;
  pendingReflectionOrder?: PendingReflectionPrompt | null;
  lastFavoriteMeal?: LastFavoriteMealShortcut | null;
  onReturnHome?: () => void;
  onNewConversation?: () => void;
  onCancelSending?: () => void;
  onRefreshLiveShops?: () => Promise<void> | void;
  onOpenPendingReflection?: (orderId: string) => void;
  onOpenCart?: () => void;
  onOpenAddress: () => void;
  onOpenQuiz: () => void;
  onOpenMarketplace: () => void;
  onOpenDiningRoom: () => void;
  onOpenMeituanBridge: () => void;
  onOpenAiSettings?: () => void;
  onClearRequirements: () => void;
  onSend: (message: string, overrideRequirements?: ExtractedRequirements) => void;
  onRetryMessage?: (errorMessageId: string, prompt: string) => void;
  onBlindBox: (requirements?: ExtractedRequirements) => void;
  onAddToCart: (recommendation: RecommendationResult, index?: number) => void;
  onAddComboToCart?: (restaurant: Restaurant, items: MenuItem[]) => void;
  onSaveMeal: (recommendation: RecommendationResult) => Promise<void>;
  onUnsaveMeal?: (savedMealId: string) => Promise<void>;
  onOpenShop: (restaurantId: string, restaurantName: string, initialSpecItemId?: string) => void;
  onOpenRealMeituan?: (target: MeituanOpenTarget) => Promise<void> | void;
  onFeedback: (
    boxId: string,
    action: 'liked' | 'disliked' | 'reopened' | 'platform_opened',
  ) => void;
  onRecommendationFeedback?: (
    recommendation: RecommendationResult,
    action: 'liked' | 'disliked',
  ) => Promise<void> | void;
}) {
  const [input, setInput] = useState('');
  const [focused, setFocused] = useState(false);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
  const [highlightedCardId, setHighlightedCardId] = useState<string | null>(null);
  const [thinkingStageIndex, setThinkingStageIndex] = useState(0);
  const endRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const suppressNextFocusOpenRef = useRef(false);
  const highlightTimerRef = useRef<number | null>(null);
  const launchpadReqsRef = useRef<ExtractedRequirements | undefined>(undefined);
  const reduced = useReducedMotion();
  const composerId = useId();
  const suggestionsId = useId();

  const handleLaunchpadReqsChange = useCallback((next: ExtractedRequirements) => {
    launchpadReqsRef.current = next;
  }, []);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // AI 思考分阶段播报：每 2.4 秒平滑推进
  useEffect(() => {
    if (!isSending) {
      setThinkingStageIndex(0);
      return;
    }
    setThinkingStageIndex(0);
    const intervalId = window.setInterval(() => {
      setThinkingStageIndex(prev => (prev < THINKING_STAGES.length - 1 ? prev + 1 : prev));
    }, 2400);
    return () => window.clearInterval(intervalId);
  }, [isSending]);

  const triggerCardHighlight = (domId: string) => {
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    setHighlightedCardId(null);
    window.requestAnimationFrame(() => {
      setHighlightedCardId(domId);
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedCardId(prev => (prev === domId ? null : prev));
      }, 950);
    });
  };

  useEffect(() => {
    if (messages.length > 0) {
      endRef.current?.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    }
  }, [messages, isSending, isOpeningBox]);

  // Auto-resize composer textarea cleanly
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [input]);

  const submit = () => {
    const value = input.trim();
    if (!value || isSending || isOffline) return;
    setInput('');
    setSuggestionsOpen(false);
    setActiveSuggestionIndex(-1);
    onSend(value, messages.length === 0 ? launchpadReqsRef.current : undefined);
  };

  const handleQuickAddRecommendation = useCallback(
    (rec: RecommendationResult) => {
      if (rec.menuItems.length > 1) {
        if (onAddComboToCart) {
          onAddComboToCart(rec.restaurant, rec.menuItems);
        } else {
          rec.menuItems.forEach((_, idx) => onAddToCart(rec, idx));
        }
      } else {
        onAddToCart(rec, 0);
      }
    },
    [onAddComboToCart, onAddToCart],
  );

  const mealName = getMealMoment().meal;
  const quickChips = [
    { label: '¥15 内管饱', prompt: `到手价 15 元以内帮我挑最管饱、最划算的${mealName}` },
    { label: '¥20 内热销', prompt: `到手价 20 元以内销量最好的${mealName}` },
    { label: '30 分钟达', prompt: `30 分钟内送到，券后最省优先的${mealName}` },
    { label: '香辣过瘾', prompt: `到手价 20 元以内想吃重辣开胃的${mealName}，销量优先` },
  ];
  const examples = [
    `到手价 15 元以内帮我挑最管饱的${mealName}`,
    `到手价 20 元以内叠神券最省、销量最高的${mealName}真店`,
    '想吃清淡不辣的，20 元内配送别太久',
    `一个人吃${mealName}，十几块钱吃得香`,
  ];

  const latestMessage = messages.at(-1);
  let latestRecommendationMessageId: string | null = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.role === 'assistant' && !msg.isError && msg.recommendations?.length) {
      latestRecommendationMessageId = msg.id;
      break;
    }
  }

  const firstUserPrompt = messages.find(m => m.role === 'user')?.content?.trim() || '';
  const stickyTopic =
    (conversationTitle || '').trim() ||
    (firstUserPrompt
      ? firstUserPrompt.length > 22
        ? `${firstUserPrompt.slice(0, 22)}…`
        : firstUserPrompt
      : 'AI 吃货选餐对话');
  const handleReturnHome = onReturnHome ?? onNewConversation;
  const recoveryOptions =
    latestMessage?.role === 'assistant' &&
    !latestMessage.isError &&
    !latestMessage.recommendations?.length &&
    !isSending
      ? buildRecoveryOptions(requirements)
      : [];
  const suggestions = buildComposerSuggestions(input, requirements);
  const isSuggestionsVisible =
    suggestionsOpen && input.trim().length > 0 && suggestions.length > 0;
  const activeOptionId =
    isSuggestionsVisible && activeSuggestionIndex >= 0 && activeSuggestionIndex < suggestions.length
      ? `${suggestionsId}-opt-${activeSuggestionIndex}`
      : undefined;

  useEffect(() => {
    setActiveSuggestionIndex(-1);
  }, [input, isSuggestionsVisible]);

  // Active sticky constraint pills
  const activeConstraints: string[] = [];
  if (requirements.budget) {
    activeConstraints.push(
      `${requirements.budgetScope === 'delivered' ? '到手价' : '商品价'} ≤ ¥${requirements.budget.max}`,
    );
  }
  if (requirements.spiceLevel) activeConstraints.push(spiceLabel[requirements.spiceLevel]);
  if (requirements.cuisines?.length) activeConstraints.push(requirements.cuisines.join(' / '));
  if (requirements.deliveryTimeLimit) activeConstraints.push(`${requirements.deliveryTimeLimit}分钟内`);
  if (requirements.mustAvoid?.length) activeConstraints.push(`忌 ${requirements.mustAvoid.join('、')}`);

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <section className="flex-1 overflow-y-auto px-4 pt-2.5 pb-12 sm:px-6 sm:pt-3 sm:pb-8">
        {messages.length > 0 && (
          <div className="glass-bar sticky top-0 z-20 -mx-4 -mt-2.5 mb-5 border-b border-orange-200/50 px-4 py-2.5 sm:-mx-6 sm:-mt-3 sm:px-6">
            <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-orange-50 text-orange-700 ring-1 ring-orange-200/80">
                  <Sparkles size={12} aria-hidden="true" />
                </span>
                <span className="truncate text-xs font-bold text-slate-800 sm:text-[13px]">
                  {stickyTopic}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {handleReturnHome && (
                  <button
                    type="button"
                    onClick={handleReturnHome}
                    className="pressable inline-flex min-h-[32px] items-center gap-1 rounded-full border border-slate-900/10 bg-white/95 px-2.5 py-1 text-[11px] font-bold whitespace-nowrap text-slate-700 transition-colors hover:border-orange-200 hover:bg-orange-50 hover:text-orange-800"
                  >
                    <ArrowLeft size={12} aria-hidden="true" className="shrink-0" />
                    <span>返回首页画报</span>
                  </button>
                )}
                <TactileButton
                  type="button"
                  disabled={isOpeningBox || isSending || isOffline}
                  onClick={() => onBlindBox(requirements)}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-full bg-orange-50 px-2.5 py-1 text-[11px] font-bold whitespace-nowrap text-orange-800 ring-1 ring-orange-200/85 transition-colors hover:bg-orange-100 disabled:opacity-55"
                >
                  <Gift size={12} aria-hidden="true" className="shrink-0" />
                  <span>开个盲盒</span>
                </TactileButton>
              </div>
            </div>
          </div>
        )}

        <div className="mx-auto w-full max-w-4xl space-y-6">
          {messages.length === 0 ? (
            <BentoLaunchpad
              requirements={requirements}
              restaurantCount={restaurantCount}
              deliveryAddress={deliveryAddress}
              meituanLoggedIn={meituanLoggedIn}
              tasteProfile={tasteProfile}
              userPreferences={userPreferences}
              opening={isOpeningBox}
              showcaseRefreshKey={showcaseRefreshKey}
              onRefreshLiveShops={onRefreshLiveShops}
              isRefreshingLiveShops={isRefreshingLiveShops}
              pendingReflectionOrder={pendingReflectionOrder}
              onOpenPendingReflection={onOpenPendingReflection}
              lastFavoriteMeal={lastFavoriteMeal}
              onOpenCart={onOpenCart}
              onOpen={onBlindBox}
              onAsk={onSend}
              onLaunchpadRequirementsChange={handleLaunchpadReqsChange}
              onOpenAddress={onOpenAddress}
              onOpenQuiz={onOpenQuiz}
              onOpenMarketplace={onOpenMarketplace}
              onOpenDiningRoom={onOpenDiningRoom}
              onOpenMeituanBridge={onOpenMeituanBridge}
              onOpenShop={onOpenShop}
              onAddComboToCart={onAddComboToCart}
              onOpenAiSettings={onOpenAiSettings}
              examples={examples}
            />
          ) : (
            <div className="space-y-5">
              {messages.map(message => {
                const normalizedErrorText = message.isError
                  ? message.content.replace(/点击右侧可重新发送/g, '点「重试」可重新发送')
                  : message.content;
                const isLatestRecMessage = message.id === latestRecommendationMessageId;

                return (
                <motion.article
                  key={message.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={SPRING_SMOOTH}
                  className={`flex flex-col ${
                    message.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  {message.isError ? (
                    <div
                      role="alert"
                      className="flex max-w-[92%] flex-wrap items-center justify-between gap-2.5 rounded-2xl rounded-bl-md border border-red-200 bg-red-50/90 px-4 py-3 text-xs text-red-900 shadow-2xs sm:max-w-[78%]"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <AlertTriangle
                          size={15}
                          aria-hidden="true"
                          className="mt-0.5 shrink-0 text-red-700"
                        />
                        <span className="text-pretty flex-1 leading-relaxed">
                          {normalizedErrorText}
                        </span>
                      </div>
                      {message.retryPrompt && onRetryMessage && (
                        <TactileButton
                          type="button"
                          disabled={isSending || isOffline}
                          onClick={() => onRetryMessage(message.id, message.retryPrompt!)}
                          className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-full bg-red-700 px-3 py-1 font-semibold whitespace-nowrap text-white hover:bg-red-800 disabled:opacity-50"
                        >
                          <RotateCcw size={12} aria-hidden="true" />
                          <span>重试</span>
                        </TactileButton>
                      )}
                    </div>
                  ) : (
                    <div
                      className={`text-pretty max-w-[88%] rounded-2xl px-4 py-3 text-sm leading-relaxed sm:max-w-[78%] ${
                        message.role === 'user'
                          ? 'btn-ink-warm rounded-br-md text-white shadow-xs'
                          : 'card-elevated rounded-bl-md text-slate-800'
                      }`}
                    >
                      {message.role === 'assistant' && (
                        <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                          <BrandLogoMark size={20} />
                          {message.aiEngine === 'llm' ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-orange-50/90 px-2 py-0.5 text-[11px] font-bold text-orange-800 ring-1 ring-orange-200/80">
                              <Sparkles size={11} aria-hidden="true" className="shrink-0 text-orange-600" />
                              <span className="max-w-[180px] truncate">
                                林小呆 AI · {message.aiModel || '大模型'}
                              </span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50/85 px-2 py-0.5 text-[11px] font-bold text-amber-900 ring-1 ring-amber-200/75">
                              <span>林小呆 · 吃货损友</span>
                            </span>
                          )}
                          {message.fallbackReason && (
                            <span
                              title={message.fallbackReason}
                              className="inline-flex max-w-full items-center gap-1 rounded-full bg-slate-100/90 px-2 py-0.5 text-[10px] font-medium text-slate-600 ring-1 ring-slate-900/[0.07]"
                            >
                              <Info size={10} aria-hidden="true" className="shrink-0 text-amber-700" />
                              <span className="truncate">{message.fallbackReason}</span>
                            </span>
                          )}
                        </div>
                      )}
                      <div className="whitespace-pre-line">
                        {renderInlineEmphasis(message.content, message.role === 'user')}
                      </div>
                    </div>
                  )}

                  {message.recommendations?.length ? (
                    <div className="mt-4 w-full space-y-4">
                      <RecommendationOverview
                        messageId={message.id}
                        recommendations={message.recommendations}
                        onSelectRecommendation={triggerCardHighlight}
                        onQuickAdd={handleQuickAddRecommendation}
                      />
                      <div className="space-y-4">
                        {message.recommendations.map((recommendation, index) => {
                          const itemIds = recommendation.menuItems
                            .map(item => item.id)
                            .sort()
                            .join('|');
                          const savedMatch = savedMeals.find(
                            saved =>
                              saved.restaurant?.id === recommendation.restaurant.id &&
                              [...saved.menuItemIds].sort().join('|') === itemIds,
                          );
                          const isSaved = Boolean(savedMatch);
                          const cardDomId = `recommendation-${message.id}-${recommendation.restaurant.id}`;
                          return (
                            <RecommendationCard
                              key={`${message.id}-${recommendation.restaurant.id}-${index}`}
                              messageId={message.id}
                              recommendation={recommendation}
                              rank={index}
                              isSaved={isSaved}
                              savedMealId={savedMatch?.id}
                              highlighted={highlightedCardId === cardDomId}
                              meituanLoggedIn={meituanLoggedIn}
                              onRefreshLiveShops={
                                onRefreshLiveShops ? () => void onRefreshLiveShops() : undefined
                              }
                              onAdd={onAddToCart}
                              onAddAll={rec => {
                                if (onAddComboToCart) {
                                  onAddComboToCart(rec.restaurant, rec.menuItems);
                                } else {
                                  rec.menuItems.forEach((_, idx) => onAddToCart(rec, idx));
                                }
                              }}
                              onSave={onSaveMeal}
                              onUnsave={onUnsaveMeal}
                              onOpenShop={onOpenShop}
                              onOpenRealMeituan={onOpenRealMeituan}
                              blindBoxId={message.blindBoxId}
                              onFeedback={onFeedback}
                              onCardFeedback={onRecommendationFeedback}
                              onReopenBlindBox={() => onBlindBox(requirements)}
                            />
                          );
                        })}
                      </div>

                      {/* 最新推荐消息下方的 4 枚暖瓷快捷追问芯片 */}
                      {isLatestRecMessage && (
                        <div
                          aria-label="快捷追问微调"
                          className="flex flex-wrap items-center gap-2 rounded-2xl border border-orange-200/65 bg-gradient-to-r from-[#FFFDF9] via-orange-50/45 to-[#FFFDF9] px-3.5 py-2.5"
                        >
                          <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-600">
                            <Sparkles size={12} aria-hidden="true" className="text-orange-600" />
                            <span>接着追问：</span>
                          </span>
                          {FOLLOW_UP_CHIPS.map(chip => {
                            const Icon = chip.icon;
                            return (
                              <TactileButton
                                key={chip.label}
                                type="button"
                                disabled={isSending || isOpeningBox || isOffline}
                                onClick={() => onSend(chip.prompt)}
                                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-orange-200/80 bg-white px-3 py-1.5 text-xs font-bold whitespace-nowrap text-slate-800 shadow-2xs transition-colors hover:border-orange-300 hover:bg-orange-50 hover:text-orange-900 disabled:opacity-50"
                              >
                                <Icon size={12} aria-hidden="true" className={`shrink-0 ${chip.accent}`} />
                                <span>{chip.label}</span>
                              </TactileButton>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ) : null}
                </motion.article>
                );
              })}
            </div>
          )}

          {recoveryOptions.length > 0 && (
            <section className="card-elevated rounded-2xl p-4" aria-label="调整搜索条件">
              <div className="mb-3 flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-orange-50 text-orange-700">
                  <RotateCcw size={16} aria-hidden="true" />
                </span>
                <div>
                  <strong className="block text-sm font-bold text-slate-900">
                    换个条件，马上再找
                  </strong>
                  <small className="block text-xs text-slate-600">
                    保留其他偏好，只调整最可能卡住结果的条件
                  </small>
                </div>
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                {recoveryOptions.map(option => (
                  <TactileButton
                    key={option.prompt}
                    type="button"
                    disabled={isSending || isOffline}
                    onClick={() => onSend(option.prompt)}
                    className="min-h-[44px] rounded-xl border border-slate-900/10 bg-slate-50/70 px-3.5 py-2.5 text-left transition-colors hover:border-orange-300 hover:bg-white disabled:opacity-50"
                  >
                    <strong className="block text-xs font-bold text-slate-900">
                      {option.label}
                    </strong>
                    <span className="block text-xs text-slate-600">{option.detail}</span>
                  </TactileButton>
                ))}
              </div>
            </section>
          )}

          <AnimatePresence initial={false}>
            {messages.length > 0 && isOpeningBox && (
              <motion.div
                key="chat-blindbox-opening"
                role="status"
                aria-live="polite"
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.97 }}
                transition={reduced ? { duration: 0.01 } : SPRING_SMOOTH}
                className="card-elevated overflow-hidden rounded-3xl border-orange-200/80 bg-gradient-to-br from-orange-50/90 via-white to-amber-50/55 p-4"
              >
                <div className="flex items-center gap-3.5">
                  <motion.div
                    aria-hidden="true"
                    animate={
                      reduced
                        ? { rotate: 0, scale: 1 }
                        : { rotate: [-10, 10, -8, 8, -3, 0], scale: [1, 1.08, 0.96, 1.07, 1] }
                    }
                    transition={
                      reduced
                        ? { duration: 0.01 }
                        : { duration: 0.65, repeat: Infinity, ease: 'easeInOut' }
                    }
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-orange-600 to-amber-500 text-white shadow-sm"
                  >
                    <Gift size={22} aria-hidden="true" />
                  </motion.div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <strong className="block text-sm font-extrabold text-slate-900">
                      正在摇开美食盲盒…
                    </strong>
                    <p className="text-xs text-slate-600">
                      结合你的预算与口味，为你挑选这一刻最值得吃的惊喜
                    </p>
                  </div>
                </div>
                <div className="mt-3.5 space-y-2" aria-hidden="true">
                  <div className="skeleton-shimmer h-3 w-3/4 rounded-full" />
                  <div className="skeleton-shimmer h-3 w-1/2 rounded-full" />
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <AnimatePresence initial={false}>
            {isSending && (
              <motion.div
                key="chat-thinking-bubble"
                role="status"
                aria-live="polite"
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.97 }}
                transition={reduced ? { duration: 0.01 } : SPRING_SMOOTH}
                className="inline-flex max-w-full flex-wrap items-center gap-2.5 rounded-2xl border border-orange-200/85 bg-gradient-to-r from-white via-orange-50/45 to-white px-4 py-2.5 text-xs font-medium text-slate-700 shadow-xs"
              >
                <span aria-hidden="true" className="flex shrink-0 gap-1">
                  <span className="h-1.5 w-1.5 motion-safe:animate-bounce rounded-full bg-orange-700 [animation-delay:-0.2s]" />
                  <span className="h-1.5 w-1.5 motion-safe:animate-bounce rounded-full bg-orange-700 [animation-delay:-0.1s]" />
                  <span className="h-1.5 w-1.5 motion-safe:animate-bounce rounded-full bg-orange-700" />
                </span>
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span
                    key={thinkingStageIndex}
                    initial={reduced ? false : { opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
                    transition={reduced ? { duration: 0.01 } : { duration: 0.2 }}
                    className="font-semibold text-slate-800"
                  >
                    {THINKING_STAGES[thinkingStageIndex]}
                  </motion.span>
                </AnimatePresence>
                {onCancelSending && (
                  <button
                    type="button"
                    onClick={onCancelSending}
                    className="pressable inline-flex min-h-[26px] shrink-0 items-center gap-1 rounded-full border border-orange-200/80 bg-white px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap text-slate-600 transition-colors hover:border-orange-300 hover:bg-orange-50 hover:text-orange-800"
                  >
                    <X size={11} aria-hidden="true" />
                    <span>取消本次思考</span>
                  </button>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          <div ref={endRef} />
        </div>
      </section>

      {/* Docked Floating Command Bar (shrink-0 prevents ever obscuring scroll cards) */}
      <footer
        className="shrink-0 bg-gradient-to-t from-[var(--color-canvas)] via-[var(--color-canvas)]/95 to-transparent px-4 pt-1.5 pb-2.5 sm:px-6 sm:pb-3"
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setFocused(false);
            setSuggestionsOpen(false);
            setActiveSuggestionIndex(-1);
          }
        }}
      >
        <div className="relative mx-auto max-w-4xl">
          {/* Origin-aware smart suggestions popover */}
          <AnimatePresence>
            {isSuggestionsVisible && (
              <motion.section
                aria-label="搜索意图建议"
                initial={{ opacity: 0, y: 8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.98 }}
                transition={SPRING_SNAPPY}
                style={{ transformOrigin: 'bottom center' }}
                className="card-floating absolute right-0 bottom-full left-0 z-30 mb-2.5 overflow-hidden rounded-2xl p-2"
              >
                <div className="flex items-center justify-between px-3 py-1.5 text-xs text-slate-600">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
                    <Sparkles size={13} aria-hidden="true" className="text-orange-700" />
                    帮你补全点餐条件
                  </span>
                  <span>选择后可继续编辑</span>
                </div>
                <div id={suggestionsId} role="listbox" aria-label="点餐补全建议" className="space-y-1">
                  {suggestions.map((suggestion, idx) => {
                    const isActive = idx === activeSuggestionIndex;
                    return (
                      <button
                        type="button"
                        key={suggestion.text}
                        id={`${suggestionsId}-opt-${idx}`}
                        role="option"
                        aria-selected={isActive}
                        onMouseDown={e => e.preventDefault()}
                        onMouseEnter={() => setActiveSuggestionIndex(idx)}
                        onClick={() => {
                          suppressNextFocusOpenRef.current = true;
                          setInput(suggestion.text);
                          setSuggestionsOpen(false);
                          setActiveSuggestionIndex(-1);
                          composerRef.current?.focus();
                        }}
                        className={`pressable flex min-h-[40px] w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                          isActive ? 'bg-orange-50 text-orange-950' : 'hover:bg-orange-50/80'
                        }`}
                      >
                        <span className="font-semibold text-slate-900">{suggestion.text}</span>
                        <span className="flex shrink-0 items-center gap-1.5 text-slate-600">
                          {suggestion.hint}
                          <ArrowRight size={13} aria-hidden="true" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </motion.section>
            )}
          </AnimatePresence>

          {/* 离线温和提示条 */}
          <CollapsePresence show={isOffline}>
            <div
              role="status"
              aria-live="polite"
              className="mb-2 flex items-center gap-2 rounded-2xl border border-amber-200/90 bg-amber-50/90 px-3.5 py-2 text-xs font-medium text-amber-950"
            >
              <WifiOff size={14} aria-hidden="true" className="shrink-0 text-amber-700" />
              <span className="text-pretty leading-snug">
                当前处于离线状态，已为你保留对话与草稿，网络恢复后即可继续发送。
              </span>
            </div>
          </CollapsePresence>

          {/* Active sticky constraint pills above dock */}
          <CollapsePresence show={messages.length > 0 && activeConstraints.length > 0}>
            <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1 text-xs">
              <span className="text-slate-600">当前条件：</span>
              <AnimatePresence initial={false} mode="popLayout">
                {activeConstraints.map(pill => (
                  <motion.span
                    key={pill}
                    initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.86 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.86 }}
                    transition={reduced ? { duration: 0.01 } : SPRING_SNAPPY}
                    className="rounded-full border border-orange-200/80 bg-orange-50/90 px-2.5 py-0.5 font-semibold text-orange-800"
                  >
                    {pill}
                  </motion.span>
                ))}
              </AnimatePresence>
              <button
                type="button"
                onClick={onClearRequirements}
                className="pressable inline-flex min-h-[28px] items-center gap-0.5 rounded-full bg-white px-2.5 py-0.5 font-medium text-slate-600 ring-1 ring-slate-900/10 hover:text-slate-900"
              >
                <X size={11} aria-hidden="true" />
                清空
              </button>
            </div>
          </CollapsePresence>

          {/* Dock Container (no outer layout prop so textarea auto-resize & inner collapse never fight) */}
          <div
            data-tour="chat-composer"
            className={`glass-dock overflow-hidden rounded-[24px] p-2 transition-[border-color,box-shadow] duration-200 ${
              focused ? 'border-orange-300/90 ring-4 ring-orange-600/[0.08]' : ''
            }`}
          >
            {/* Expandable quick-intent ribbon when focused and input is empty */}
            <CollapsePresence show={focused && !input.trim()}>
              <div className="no-scrollbar scroll-fade-x mb-2 flex items-center gap-1.5 overflow-x-auto border-b border-slate-900/[0.06] px-1 pr-6 pb-2">
                <span className="shrink-0 text-xs font-semibold text-slate-600">快捷灵感</span>
                {quickChips.map(chip => (
                  <button
                    key={chip.label}
                    type="button"
                    disabled={isSending || isOffline}
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => {
                      setFocused(false);
                      onSend(
                        chip.prompt,
                        messages.length === 0 ? launchpadReqsRef.current : undefined,
                      );
                    }}
                    className="pressable min-h-[40px] shrink-0 rounded-full border border-slate-900/10 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:border-orange-300 hover:bg-orange-50 hover:text-orange-800 disabled:opacity-50 sm:min-h-[34px]"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </CollapsePresence>

            <div className="flex items-end gap-2">
              {messages.length > 0 && (
                <TactileButton
                  type="button"
                  aria-label={isOpeningBox ? '正在开启外卖盲盒' : '一键开外卖盲盒'}
                  title="一键开外卖盲盒"
                  disabled={isOpeningBox || isOffline}
                  onClick={() => onBlindBox()}
                  className="hit-expand flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-orange-50 text-orange-700 ring-1 ring-orange-200/80 transition-colors hover:bg-orange-100 disabled:opacity-50"
                >
                  <motion.span
                    aria-hidden="true"
                    animate={
                      isOpeningBox && !reduced
                        ? { rotate: [-12, 12, -10, 10, 0], scale: [1, 1.1, 0.96, 1.08, 1] }
                        : { rotate: 0, scale: 1 }
                    }
                    transition={
                      isOpeningBox && !reduced
                        ? { duration: 0.6, repeat: Infinity, ease: 'easeInOut' }
                        : SPRING_SNAPPY
                    }
                    className="inline-flex"
                  >
                    <Gift size={18} aria-hidden="true" />
                  </motion.span>
                </TactileButton>
              )}

              <label htmlFor={composerId} className="sr-only">
                输入想吃的菜品、预算或口味
              </label>
              <textarea
                id={composerId}
                ref={composerRef}
                value={input}
                rows={1}
                role="combobox"
                aria-autocomplete="list"
                aria-controls={isSuggestionsVisible ? suggestionsId : undefined}
                aria-expanded={isSuggestionsVisible}
                aria-activedescendant={activeOptionId}
                placeholder={
                  messages.length > 0 && activeConstraints.length > 0
                    ? '继续补充口味、预算或忌口…'
                    : '想吃啥？如：15元管饱、20元叠神券、清淡不辣'
                }
                onFocus={() => {
                  setFocused(true);
                  if (suppressNextFocusOpenRef.current) {
                    suppressNextFocusOpenRef.current = false;
                  } else {
                    setSuggestionsOpen(true);
                  }
                }}
                onChange={event => {
                  setInput(event.target.value);
                  setSuggestionsOpen(true);
                }}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (isSuggestionsVisible && event.key === 'ArrowDown') {
                    event.preventDefault();
                    setActiveSuggestionIndex(prev => (prev + 1) % suggestions.length);
                    return;
                  }
                  if (isSuggestionsVisible && event.key === 'ArrowUp') {
                    event.preventDefault();
                    setActiveSuggestionIndex(prev =>
                      prev <= 0 ? suggestions.length - 1 : prev - 1,
                    );
                    return;
                  }
                  if (event.key === 'Escape') {
                    setSuggestionsOpen(false);
                    setActiveSuggestionIndex(-1);
                    setFocused(false);
                    composerRef.current?.blur();
                    return;
                  }
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    if (
                      isSuggestionsVisible &&
                      activeSuggestionIndex >= 0 &&
                      suggestions[activeSuggestionIndex]
                    ) {
                      suppressNextFocusOpenRef.current = true;
                      setInput(suggestions[activeSuggestionIndex].text);
                      setSuggestionsOpen(false);
                      setActiveSuggestionIndex(-1);
                      return;
                    }
                    submit();
                  }
                }}
                className="max-h-28 min-h-[42px] flex-1 resize-none bg-transparent px-2 py-2 text-base text-slate-900 placeholder:text-slate-600 focus:outline-none sm:text-sm"
              />

              <TactileButton
                type="button"
                aria-label="发送消息"
                title="发送消息"
                disabled={!input.trim() || isSending || isOffline}
                onClick={submit}
                className={`hit-expand flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl transition-colors ${
                  !input.trim() || isSending || isOffline
                    ? 'bg-slate-200 text-slate-500'
                    : 'btn-ink-warm text-white shadow-xs'
                }`}
              >
                <Send size={16} aria-hidden="true" />
              </TactileButton>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
