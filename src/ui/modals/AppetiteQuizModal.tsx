import { type MouseEvent, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  BookmarkCheck,
  Check,
  Clock3,
  Gift,
  Loader2,
  MessageSquareText,
  RotateCcw,
  Share2,
  ShoppingBag,
  Sparkles,
  Star,
  Store,
  TicketPercent,
  X,
} from 'lucide-react';
import { api } from '../../api';
import type {
  CravingQuizResult,
  ExtractedRequirements,
  MenuItem,
  RecommendationResult,
} from '../../types';
import {
  type AppetiteAnswer,
  appetiteQuestions,
  buildAppetiteProfile,
  formatMoney,
  spiceLabel,
} from '../constants';
import { DishImage } from '../illustrations';
import { SPRING_DELIGHT, SPRING_SMOOTH } from '../motion';
import { SpringModal, TactileButton } from '../primitives';

interface AppetiteQuizModalProps {
  open?: boolean;
  baseRequirements: ExtractedRequirements;
  onClose: () => void;
  onOpenRecommendation: (requirements: ExtractedRequirements) => void;
  onAddRecommendation?: (
    recommendation: RecommendationResult,
    sourceEl?: HTMLElement | null,
  ) => void;
  onOpenShop?: (restaurantId: string, restaurantName: string) => void;
  onAskChat?: (prompt: string, requirements: ExtractedRequirements) => void;
  onProfileSaved?: () => void;
}

// 收敛食欲人格主色到暖瓷日光色系，杜绝残留冷蓝/紫
const WARM_PORCELAIN_ACCENTS: Record<string, string> = {
  '#2563EB': '#B45309',
  '#7C3AED': '#C2410C',
  '#0D9488': '#0F766E',
};

function normalizeWarmAccent(color: string): string {
  return WARM_PORCELAIN_ACCENTS[color.toUpperCase()] ?? color;
}

function itemHasRequiredSpecs(item: MenuItem): boolean {
  return Boolean(
    item.specs &&
      ((item.specs.skus && item.specs.skus.length > 1) ||
        (item.specs.attrs && item.specs.attrs.length > 0)),
  );
}

function resolveCardPricing(rec: RecommendationResult) {
  const pricing = rec.pricing;
  const couponDiscount = Math.max(0, pricing?.couponDiscount ?? 0);
  const promoDiscount = Math.max(0, pricing?.promoDiscount ?? 0);
  const basePayable = pricing?.estimatedPayable ?? rec.totalPrice + rec.deliveryFee;
  const finalPrice =
    couponDiscount > 0
      ? (pricing?.estimatedAfterCoupon ?? Math.max(0, basePayable - couponDiscount))
      : basePayable;
  const originalTotal = Math.max(
    basePayable,
    (pricing?.originalItemPrice ?? rec.totalPrice) +
      (pricing?.deliveryFee ?? rec.deliveryFee) +
      (pricing?.boxFee ?? 0),
  );
  const savings = Math.max(
    pricing?.savings ?? 0,
    originalTotal > finalPrice ? originalTotal - finalPrice : 0,
    couponDiscount + promoDiscount,
  );
  const extPricing = pricing as
    | (NonNullable<RecommendationResult['pricing']> & {
        meetsMinOrder?: boolean;
        minOrderGap?: number;
        feeTag?: { level: 'honest' | 'normal' | 'assassin'; label: string } | null;
      })
    | undefined;
  const itemSubtotal = pricing?.itemPrice ?? rec.totalPrice;
  const minOrderGap =
    typeof extPricing?.minOrderGap === 'number'
      ? extPricing.minOrderGap
      : Math.max(0, Math.round(((rec.restaurant.minOrderAmount || 0) - itemSubtotal) * 100) / 100);
  const meetsMinOrder =
    typeof extPricing?.meetsMinOrder === 'boolean'
      ? extPricing.meetsMinOrder
      : minOrderGap <= 0.01;
  return {
    couponDiscount,
    finalPrice,
    originalTotal,
    savings,
    appliedCouponTitle: pricing?.appliedCouponTitle || null,
    meetsMinOrder,
    minOrderGap,
    feeTag: extPricing?.feeTag ?? null,
  };
}

export function AppetiteQuizModal({
  open = true,
  onClose,
  ...rest
}: AppetiteQuizModalProps) {
  const [wide, setWide] = useState(false);

  return (
    <SpringModal
      open={open}
      onClose={onClose}
      labelledBy="appetite-title"
      maxWidth={wide ? 'max-w-xl' : 'max-w-md'}
    >
      <AppetiteQuizModalBody onClose={onClose} onWideChange={setWide} {...rest} />
    </SpringModal>
  );
}

function AppetiteQuizModalBody({
  baseRequirements,
  onClose,
  onOpenRecommendation,
  onAddRecommendation,
  onOpenShop,
  onAskChat,
  onProfileSaved,
  onWideChange,
}: Omit<AppetiteQuizModalProps, 'open'> & { onWideChange: (wide: boolean) => void }) {
  const [answers, setAnswers] = useState<AppetiteAnswer[]>([]);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [shareState, setShareState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [loadingQuiz, setLoadingQuiz] = useState(false);
  const [quizResult, setQuizResult] = useState<CravingQuizResult | null>(null);
  const [quizFallbackNotice, setQuizFallbackNotice] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [savedToProfile, setSavedToProfile] = useState(false);
  const [saveProfileError, setSaveProfileError] = useState('');
  const [justAddedKey, setJustAddedKey] = useState<string | null>(null);

  const titleRef = useRef<HTMLHeadingElement>(null);
  const hasInteractedRef = useRef(false);
  const quizSeqRef = useRef(0);
  const addedTimerRef = useRef<number | null>(null);
  const shareTimerRef = useRef<number | null>(null);
  const reduced = useReducedMotion();

  const step = answers.length;
  const completed = step === appetiteQuestions.length;
  const localProfile = completed ? buildAppetiteProfile(answers, baseRequirements) : null;

  useEffect(() => {
    onWideChange(completed);
  }, [completed, onWideChange]);

  useEffect(() => {
    return () => {
      onWideChange(false);
      if (addedTimerRef.current !== null) {
        window.clearTimeout(addedTimerRef.current);
        addedTimerRef.current = null;
      }
      if (shareTimerRef.current !== null) {
        window.clearTimeout(shareTimerRef.current);
        shareTimerRef.current = null;
      }
    };
  }, [onWideChange]);

  useEffect(() => {
    if (!hasInteractedRef.current) return;
    const raf = window.requestAnimationFrame(() => {
      titleRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [step, loadingQuiz]);

  // 完成 3 道题后自动请求后端真算签与附近真菜推荐
  useEffect(() => {
    if (!completed) {
      quizSeqRef.current += 1;
      setLoadingQuiz(false);
      setQuizResult(null);
      setQuizFallbackNotice('');
      setSavedToProfile(false);
      setSaveProfileError('');
      return;
    }

    const [hunger, vibe, mood] = answers;
    const seq = ++quizSeqRef.current;
    setLoadingQuiz(true);
    setQuizFallbackNotice('');
    setSavedToProfile(false);
    setSaveProfileError('');

    api
      .cravingQuiz({
        hunger,
        mood,
        vibe,
        budgetMax: baseRequirements.budget?.max,
        saveToProfile: false,
      })
      .then(res => {
        if (seq !== quizSeqRef.current) return;
        setQuizResult(res);
        setSavedToProfile(Boolean(res.savedToProfile));
      })
      .catch(() => {
        if (seq !== quizSeqRef.current) return;
        setQuizResult(null);
        setQuizFallbackNotice('暂未拉到附近门店实时试算，已按直觉签为你生成推荐方向');
      })
      .finally(() => {
        if (seq === quizSeqRef.current) {
          setLoadingQuiz(false);
        }
      });
  }, [completed, answers, baseRequirements.budget?.max]);

  const choose = (answer: AppetiteAnswer) => {
    hasInteractedRef.current = true;
    setDirection(1);
    setAnswers(previous => [...previous, answer]);
  };

  const goPrevious = () => {
    hasInteractedRef.current = true;
    setDirection(-1);
    setAnswers(previous => previous.slice(0, -1));
  };

  const restart = () => {
    hasInteractedRef.current = true;
    setDirection(-1);
    setAnswers([]);
    setShareState('idle');
    setQuizResult(null);
    setQuizFallbackNotice('');
    setSavedToProfile(false);
    setSaveProfileError('');
  };

  // 融合后端算签结果与本地兜底结果
  const mergedProfile = (() => {
    if (!localProfile) return null;
    if (!quizResult?.profile) {
      return {
        title: localProfile.name,
        badge: localProfile.tagline,
        summary: localProfile.note,
        icon: localProfile.icon,
        accentColor: normalizeWarmAccent(localProfile.accentColor),
        requirements: localProfile.requirements,
        prompt: `按我的今日食欲签「${localProfile.name}」来推荐一顿${
          localProfile.requirements.cuisines?.length
            ? `，偏好${localProfile.requirements.cuisines.join('或')}`
            : ''
        }`,
      };
    }
    const remote = quizResult.profile;
    const nextRequirements: ExtractedRequirements = {
      ...localProfile.requirements,
      spiceLevel: remote.spiceLevel || localProfile.requirements.spiceLevel,
      cuisines: remote.cuisines?.length ? remote.cuisines : localProfile.requirements.cuisines,
      budget:
        remote.budgetMax && remote.budgetMax > 0
          ? { min: baseRequirements.budget?.min ?? 0, max: remote.budgetMax }
          : localProfile.requirements.budget,
    };
    return {
      title: remote.title || localProfile.name,
      badge: remote.badge || localProfile.tagline,
      summary: remote.summary || localProfile.note,
      icon: localProfile.icon,
      accentColor: normalizeWarmAccent(localProfile.accentColor),
      requirements: nextRequirements,
      prompt:
        remote.prompt ||
        `按我的今日食欲签「${remote.title || localProfile.name}」继续帮我挑一顿最划算的`,
    };
  })();

  const recommendations = (quizResult?.recommendations || []).slice(0, 2);

  const handleSaveToProfile = async () => {
    if (!completed || !mergedProfile || savingProfile || savedToProfile) return;
    setSavingProfile(true);
    setSaveProfileError('');
    const [hunger, vibe, mood] = answers;
    try {
      const res = await api.cravingQuiz({
        hunger,
        mood,
        vibe,
        budgetMax: mergedProfile.requirements.budget?.max ?? baseRequirements.budget?.max,
        saveToProfile: true,
      });
      setQuizResult(prev => (res.recommendations?.length ? res : prev ?? res));
      setSavedToProfile(true);
      onProfileSaved?.();
      if (navigator.vibrate) navigator.vibrate(10);
    } catch {
      // 若算签保存失败，退回直接更新用户口味档案接口
      try {
        await api.updateUserProfile({
          spicePreference: mergedProfile.requirements.spiceLevel,
          budgetMax: mergedProfile.requirements.budget?.max ?? null,
          favoriteCuisines: mergedProfile.requirements.cuisines,
        });
        setSavedToProfile(true);
        onProfileSaved?.();
        if (navigator.vibrate) navigator.vibrate(10);
      } catch (reason) {
        setSaveProfileError(
          reason instanceof Error ? reason.message : '保存到口味档案失败，请稍后重试',
        );
      }
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAddCard = (
    rec: RecommendationResult,
    key: string,
    event: MouseEvent<HTMLButtonElement>,
  ) => {
    if (!onAddRecommendation) return;
    const isSingle = rec.menuItems.length === 1;
    const needsSpec = isSingle && rec.menuItems[0] && itemHasRequiredSpecs(rec.menuItems[0]);
    onAddRecommendation(rec, event.currentTarget);
    if (needsSpec) {
      // 需要选规格时会打开门店全菜单与规格面板，先收起本弹窗避免遮挡
      onClose();
      return;
    }
    setJustAddedKey(key);
    if (addedTimerRef.current) window.clearTimeout(addedTimerRef.current);
    addedTimerRef.current = window.setTimeout(() => {
      setJustAddedKey(prev => (prev === key ? null : prev));
    }, 1500);
    if (navigator.vibrate) navigator.vibrate(10);
  };

  const writeClipboard = async (text: string): Promise<boolean> => {
    if (!navigator.clipboard?.writeText) return false;
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  const scheduleShareReset = (delayMs: number) => {
    if (shareTimerRef.current !== null) {
      window.clearTimeout(shareTimerRef.current);
    }
    shareTimerRef.current = window.setTimeout(() => {
      shareTimerRef.current = null;
      setShareState('idle');
    }, delayMs);
  };

  const share = async () => {
    if (!mergedProfile) return;
    const text = `我的今日食欲人格是「${mergedProfile.title}」\n${mergedProfile.badge}\n—— 来林小呆测测你今天该吃什么`;
    try {
      if (navigator.share) {
        await navigator.share({ title: '林小呆 · 今日食欲人格', text });
        return;
      }
      const ok = await writeClipboard(text);
      setShareState(ok ? 'copied' : 'failed');
      scheduleShareReset(ok ? 2000 : 3200);
    } catch (error) {
      if ((error as DOMException).name === 'AbortError') return;
      const ok = await writeClipboard(text);
      setShareState(ok ? 'copied' : 'failed');
      scheduleShareReset(ok ? 2000 : 3200);
    }
  };

  const ResultIcon = mergedProfile?.icon;

  return (
    <>
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-3 py-1 text-xs font-bold text-rose-700 ring-1 ring-rose-200/70">
          <Sparkles size={12} aria-hidden="true" />
          <span>今日食欲人格测试</span>
        </span>
        <div className="flex items-center gap-3">
          {!completed && (
            <b className="text-xs font-bold text-slate-600 tabular-nums">
              {step + 1} / {appetiteQuestions.length}
            </b>
          )}
          <TactileButton
            type="button"
            aria-label="关闭食欲人格测试"
            onClick={onClose}
            className="hit-expand flex h-8 w-8 items-center justify-center rounded-full border border-slate-900/10 bg-white text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
          >
            <X size={16} aria-hidden="true" />
          </TactileButton>
        </div>
      </div>

      {!completed ? (
        <div className="mt-4 space-y-5">
          <div
            className="h-1.5 w-full overflow-hidden rounded-full bg-[#EFECE6]"
            role="progressbar"
            aria-label="胃口测试进度"
            aria-valuemin={1}
            aria-valuemax={appetiteQuestions.length}
            aria-valuenow={step + 1}
          >
            <motion.div
              initial={false}
              animate={{ scaleX: (step + 1) / appetiteQuestions.length }}
              transition={reduced ? { duration: 0.01 } : SPRING_SMOOTH}
              className="h-full w-full origin-left rounded-full bg-orange-700"
            />
          </div>

          <AnimatePresence mode="wait" initial={false} custom={direction}>
            <motion.div
              key={step}
              custom={direction}
              initial={reduced ? { opacity: 0 } : { opacity: 0, x: direction > 0 ? 22 : -22 }}
              animate={{ opacity: 1, x: 0 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, x: direction > 0 ? -22 : 22 }}
              transition={reduced ? { duration: 0.01 } : SPRING_SMOOTH}
              className="space-y-3"
            >
              <p className="text-xs font-semibold text-slate-600">{appetiteQuestions[step].eyebrow}</p>
              <h2
                ref={titleRef}
                id="appetite-title"
                tabIndex={-1}
                className="display-heading text-xl font-bold text-slate-900 outline-none"
              >
                {appetiteQuestions[step].title}
              </h2>
              <div className="space-y-2.5 pt-1">
                {appetiteQuestions[step].options.map(option => {
                  const OptionIcon = option.icon;
                  return (
                    <TactileButton
                      key={option.value}
                      type="button"
                      onClick={() => choose(option.value)}
                      className="group flex w-full items-center justify-between gap-3 rounded-2xl border border-slate-900/[0.08] bg-slate-50/70 p-3.5 text-left transition-colors hover:border-slate-900/20 hover:bg-white"
                    >
                      <div className="flex items-center gap-3">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-orange-700 shadow-2xs">
                          <OptionIcon size={20} strokeWidth={1.8} aria-hidden="true" />
                        </span>
                        <div>
                          <strong className="block text-sm font-bold text-slate-900">
                            {option.label}
                          </strong>
                          <small className="block text-xs text-slate-600">{option.hint}</small>
                        </div>
                      </div>
                      <ArrowRight
                        size={16}
                        aria-hidden="true"
                        className="text-slate-600 transition-transform group-hover:translate-x-0.5 group-hover:text-slate-900"
                      />
                    </TactileButton>
                  );
                })}
              </div>
            </motion.div>
          </AnimatePresence>

          {step > 0 && (
            <button
              type="button"
              onClick={goPrevious}
              className="pressable inline-flex items-center gap-1.5 rounded-lg py-1 text-xs font-semibold text-slate-600 hover:text-slate-900"
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>返回上一题</span>
            </button>
          )}
        </div>
      ) : loadingQuiz ? (
        <div
          className="mt-4 space-y-4"
          role="status"
          aria-live="polite"
          aria-busy="true"
        >
          <div className="rounded-3xl border border-orange-200/70 bg-gradient-to-br from-orange-50/90 via-white to-amber-50/60 p-6 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-100 text-orange-700">
              <Loader2
                size={22}
                aria-hidden="true"
                className={reduced ? '' : 'motion-safe:animate-spin'}
              />
            </div>
            <h2
              ref={titleRef}
              id="appetite-title"
              tabIndex={-1}
              className="display-heading mt-3 text-lg font-extrabold text-slate-900 outline-none"
            >
              正在结合附近真店与神券为你算签…
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              小呆正在翻看此时营业的高分门店和手头优惠，马上出结果
            </p>
            <div className="mt-4 space-y-2" aria-hidden="true">
              <div className="skeleton-shimmer mx-auto h-3 w-2/3 rounded-full" />
              <div className="skeleton-shimmer mx-auto h-3 w-1/2 rounded-full" />
            </div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2" aria-hidden="true">
            {[0, 1].map(idx => (
              <div
                key={idx}
                className="rounded-2xl border border-slate-900/[0.08] bg-white p-3"
              >
                <div className="flex items-center gap-2.5">
                  <div className="skeleton-shimmer h-14 w-14 shrink-0 rounded-xl" />
                  <div className="flex-1 space-y-2">
                    <div className="skeleton-shimmer h-3.5 w-3/4 rounded-md" />
                    <div className="skeleton-shimmer h-3 w-1/2 rounded-md" />
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  <div className="skeleton-shimmer h-8 flex-1 rounded-xl" />
                  <div className="skeleton-shimmer h-8 flex-1 rounded-xl" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : mergedProfile ? (
        <motion.div
          key="appetite-result"
          initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={reduced ? { duration: 0.01 } : SPRING_DELIGHT}
          className="mt-4 space-y-4"
        >
          {/* 人格签主卡 */}
          <div className="rounded-3xl border border-orange-200/70 bg-gradient-to-br from-orange-50/90 via-white to-amber-50/60 p-5 text-center text-slate-900">
            <p className="text-xs font-medium text-slate-600">
              {new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' }).format(
                new Date(),
              )}{' '}
              · 今日吃饭签
            </p>
            <div
              className="mx-auto my-2.5 flex h-14 w-14 items-center justify-center rounded-2xl text-white shadow-md"
              style={{ backgroundColor: mergedProfile.accentColor }}
            >
              {ResultIcon && <ResultIcon size={28} strokeWidth={1.7} aria-hidden="true" />}
            </div>
            <span className="text-xs text-slate-600">你的今日食欲人格是</span>
            <h2
              ref={titleRef}
              id="appetite-title"
              tabIndex={-1}
              className="display-heading mt-1 text-2xl font-extrabold text-slate-900 outline-none"
            >
              {mergedProfile.title}
            </h2>
            <h3 className="mt-1 text-sm font-semibold text-orange-700">{mergedProfile.badge}</h3>
            <p className="text-pretty mt-2 text-xs leading-relaxed text-slate-600">
              {mergedProfile.summary}
            </p>

            <div className="mt-3.5 flex flex-wrap justify-center gap-1.5">
              {mergedProfile.requirements.spiceLevel && (
                <span className="rounded-full border border-orange-200/80 bg-white px-2.5 py-0.5 text-xs font-medium text-slate-700">
                  #{spiceLabel[mergedProfile.requirements.spiceLevel]}
                </span>
              )}
              {mergedProfile.requirements.budget?.max && (
                <span className="rounded-full border border-orange-200/80 bg-white px-2.5 py-0.5 text-xs font-medium text-slate-700 tabular-nums">
                  #预算 ¥{mergedProfile.requirements.budget.max}内
                </span>
              )}
              {mergedProfile.requirements.cuisines?.map(cuisine => (
                <span
                  key={cuisine}
                  className="rounded-full border border-orange-200/80 bg-white px-2.5 py-0.5 text-xs font-medium text-slate-700"
                >
                  #{cuisine}
                </span>
              ))}
              {mergedProfile.requirements.deliveryTimeLimit && (
                <span className="rounded-full border border-orange-200/80 bg-white px-2.5 py-0.5 text-xs font-medium text-slate-700 tabular-nums">
                  #{mergedProfile.requirements.deliveryTimeLimit}分钟内
                </span>
              )}
            </div>
          </div>

          {quizFallbackNotice && (
            <p className="rounded-xl border border-amber-200/80 bg-amber-50/80 px-3 py-2 text-center text-xs text-amber-900">
              {quizFallbackNotice}
            </p>
          )}

          {/* 基于附近真店与手头神券算出的 1~2 张推荐真菜小卡 */}
          {recommendations.length > 0 && (
            <section className="space-y-2" aria-label="为你匹配的附近真菜推荐">
              <div className="flex items-center justify-between px-0.5">
                <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                  <Sparkles size={13} aria-hidden="true" className="text-orange-600" />
                  <span>按这支签翻出的附近好味</span>
                </span>
                <span className="text-[11px] font-medium text-slate-500">
                  已按门店与可用神券试算
                </span>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                {recommendations.map((rec, idx) => {
                  const primary = rec.menuItems[0];
                  if (!primary) return null;
                  const cardKey = `${rec.restaurant.id}-${primary.id}-${idx}`;
                  const isAdded = justAddedKey === cardKey;
                  const isMulti = rec.menuItems.length > 1;
                  const needsSpec = !isMulti && itemHasRequiredSpecs(primary);
                  const priceInfo = resolveCardPricing(rec);
                  const isRealShop =
                    rec.restaurant.sourceType === 'live_real' || rec.dataStatus === 'synced';

                  return (
                    <article
                      key={cardKey}
                      className="flex flex-col justify-between rounded-2xl border border-slate-900/[0.08] bg-white p-3 text-left shadow-2xs"
                    >
                      <div className="space-y-2">
                        <div className="flex items-start gap-2.5">
                          <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-slate-900/[0.06] bg-orange-50/50">
                            <DishImage
                              src={primary.imageUrl || rec.restaurant.imageUrl}
                              alt={primary.name}
                              category={primary.category || rec.restaurant.categories[0] || '主食'}
                              iconSize={20}
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[11px] font-bold text-slate-700">
                                {rec.restaurant.name}
                              </span>
                              {isRealShop && (
                                <span className="shrink-0 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 ring-1 ring-emerald-200/80">
                                  真店
                                </span>
                              )}
                            </div>
                            <h4 className="mt-0.5 line-clamp-1 text-xs font-extrabold text-slate-900">
                              {primary.name}
                              {isMulti ? ` +${rec.menuItems.length - 1}件` : ''}
                            </h4>
                            {isMulti && (
                              <p className="mt-0.5 truncate text-[10px] font-medium text-orange-800/90">
                                含搭子：{rec.menuItems.slice(1).map(m => m.name).join('、')}
                              </p>
                            )}
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-600 tabular-nums">
                              <span className="inline-flex items-center gap-0.5 font-semibold text-amber-700">
                                <Star size={10} fill="currentColor" aria-hidden="true" />
                                {(rec.restaurant.rating || 4.7).toFixed(1)}
                              </span>
                              <span className="inline-flex items-center gap-0.5">
                                <Clock3 size={10} aria-hidden="true" />
                                {rec.estimatedDeliveryTime}分
                              </span>
                              <span>起送 ¥{formatMoney(rec.restaurant.minOrderAmount)}</span>
                              {priceInfo.meetsMinOrder ? (
                                <span className="rounded bg-emerald-50 px-1 py-0 text-[10px] font-bold text-emerald-700">
                                  可直接下单
                                </span>
                              ) : (
                                <span className="rounded bg-amber-50 px-1 py-0 text-[10px] font-bold text-amber-800">
                                  差¥{formatMoney(priceInfo.minOrderGap)}起送
                                </span>
                              )}
                              {priceInfo.feeTag?.level === 'honest' && (
                                <span className="rounded bg-emerald-50 px-1 py-0 text-[10px] font-bold text-emerald-700">
                                  {priceInfo.feeTag.label}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-baseline justify-between gap-1 rounded-xl bg-orange-50/70 px-2.5 py-1.5 tabular-nums">
                          <div className="flex items-baseline gap-1.5">
                            <span className="text-[10px] font-bold text-orange-800">
                              {priceInfo.couponDiscount > 0 ? '券后约' : '预计'}
                            </span>
                            <strong className="text-sm font-extrabold text-orange-700">
                              ¥{formatMoney(priceInfo.finalPrice)}
                            </strong>
                            {priceInfo.originalTotal > priceInfo.finalPrice + 0.01 && (
                              <del className="text-[10px] text-slate-500">
                                ¥{formatMoney(priceInfo.originalTotal)}
                              </del>
                            )}
                          </div>
                          {priceInfo.couponDiscount > 0 ? (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-600 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
                              <TicketPercent size={10} aria-hidden="true" />
                              省¥{formatMoney(priceInfo.savings)}
                            </span>
                          ) : priceInfo.savings > 0 ? (
                            <span className="rounded-full bg-orange-100 px-1.5 py-0.5 text-[10px] font-bold text-orange-800">
                              省¥{formatMoney(priceInfo.savings)}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="mt-2.5 flex items-center gap-1.5">
                        {onOpenShop && (
                          <button
                            type="button"
                            onClick={() => {
                              onOpenShop(rec.restaurant.id, rec.restaurant.name);
                              onClose();
                            }}
                            className="pressable inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-xl border border-slate-900/10 bg-white px-2 py-1.5 text-[11px] font-bold text-slate-700 transition-colors hover:border-orange-200 hover:bg-orange-50 hover:text-orange-800"
                          >
                            <Store size={12} aria-hidden="true" />
                            <span>进店全菜单</span>
                          </button>
                        )}
                        {onAddRecommendation && (
                          <TactileButton
                            type="button"
                            onClick={event => handleAddCard(rec, cardKey, event)}
                            className={`inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-bold text-white transition-colors ${
                              isAdded
                                ? 'bg-emerald-700 hover:bg-emerald-800'
                                : 'btn-accent-primary'
                            }`}
                          >
                            {isAdded ? (
                              <>
                                <Check size={12} aria-hidden="true" />
                                <span>已加购</span>
                              </>
                            ) : (
                              <>
                                <ShoppingBag size={12} aria-hidden="true" />
                                <span>
                                  {isMulti ? '一键加整套' : needsSpec ? '选规格' : '一键加购'}
                                </span>
                              </>
                            )}
                          </TactileButton>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}

          {/* 核心行动组：开盲盒 + 发给小呆接着聊 + 保存到口味档案 */}
          <div className="space-y-2">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <TactileButton
                type="button"
                onClick={() => onOpenRecommendation(mergedProfile.requirements)}
                className="btn-accent-primary flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-semibold"
              >
                <Gift size={16} aria-hidden="true" />
                <span>按这个人格开一盒</span>
              </TactileButton>

              {onAskChat && (
                <TactileButton
                  type="button"
                  onClick={() => {
                    onAskChat(mergedProfile.prompt, mergedProfile.requirements);
                    onClose();
                  }}
                  className="btn-ink-warm flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-2xl px-4 py-2.5 text-sm font-semibold"
                >
                  <MessageSquareText size={15} aria-hidden="true" />
                  <span>发给小呆接着聊</span>
                </TactileButton>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <TactileButton
                type="button"
                disabled={savingProfile || savedToProfile}
                onClick={handleSaveToProfile}
                className={`flex min-h-[38px] items-center justify-center gap-1 rounded-xl border px-2 py-2 text-xs font-semibold transition-colors ${
                  savedToProfile
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                    : 'border-orange-200 bg-orange-50/80 text-orange-800 hover:bg-orange-100'
                }`}
              >
                {savingProfile ? (
                  <Loader2
                    size={13}
                    aria-hidden="true"
                    className={reduced ? '' : 'motion-safe:animate-spin'}
                  />
                ) : (
                  <BookmarkCheck size={13} aria-hidden="true" />
                )}
                <span className="truncate">
                  {savedToProfile ? '已存口味档案' : savingProfile ? '保存中…' : '存到口味档案'}
                </span>
              </TactileButton>

              <TactileButton
                type="button"
                onClick={share}
                className={`flex min-h-[38px] items-center justify-center gap-1 rounded-xl border px-2 py-2 text-xs font-semibold transition-colors ${
                  shareState === 'copied'
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                    : shareState === 'failed'
                      ? 'border-red-300 bg-red-50 text-red-700'
                      : 'border-slate-900/10 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Share2 size={13} aria-hidden="true" />
                <span className="truncate">
                  {shareState === 'copied'
                    ? '文案已复制'
                    : shareState === 'failed'
                      ? '复制失败'
                      : '分享吃饭签'}
                </span>
              </TactileButton>

              <TactileButton
                type="button"
                onClick={restart}
                className="flex min-h-[38px] items-center justify-center gap-1 rounded-xl border border-slate-900/10 bg-white px-2 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
              >
                <RotateCcw size={13} aria-hidden="true" />
                <span>再测一次</span>
              </TactileButton>
            </div>
          </div>

          {saveProfileError && (
            <p role="alert" className="text-center text-xs text-red-700">
              {saveProfileError}
            </p>
          )}
          {shareState === 'failed' && (
            <p role="status" aria-live="polite" className="text-center text-xs text-red-700">
              当前浏览器未授权剪贴板写入，无法自动复制分享文案。
            </p>
          )}
        </motion.div>
      ) : null}
    </>
  );
}
