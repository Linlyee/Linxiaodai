import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Bookmark,
  Check,
  CheckCircle2,
  CircleAlert,
  Pencil,
  RefreshCw,
  Share2,
  ShoppingCart,
  Store,
  Trash2,
  X,
} from 'lucide-react';
import type { SavedMeal, SavedMealOccasion } from '../../types';
import { formatMoney, savedOccasionLabels } from '../constants';
import { DishImage } from '../illustrations';
import { EXPO_OUT, SPRING_SMOOTH, SPRING_SNAPPY, staggerDelay } from '../motion';
import { CollapsePresence, useFlyToBag } from '../motionPrimitives';
import { TactileButton } from '../primitives';

export function SavedMealsView({
  items,
  isInitialLoading = false,
  loadError = null,
  onRetryLoad,
  onReorder,
  onOpenShop,
  onRenameMeal,
  onUpdate,
  onDelete,
  onGoMarketplace,
  onGoChat,
}: {
  items: SavedMeal[];
  isInitialLoading?: boolean;
  loadError?: string | null;
  onRetryLoad?: () => void;
  onReorder: (saved: SavedMeal) => void;
  onOpenShop?: (restaurantId: string, restaurantName?: string) => void;
  onRenameMeal?: (id: string, title: string) => Promise<void>;
  onUpdate: (id: string, patch: { title?: string; occasion?: SavedMealOccasion }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onGoMarketplace?: () => void;
  onGoChat?: () => void;
}) {
  const [filter, setFilter] = useState<SavedMealOccasion | 'all'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [renameError, setRenameError] = useState('');
  const [shareFeedback, setShareFeedback] = useState<{
    id: string;
    status: 'copied' | 'failed';
  } | null>(null);
  const shareTimerRef = useRef<number | null>(null);
  const reduced = useReducedMotion();
  const { flyFromElement } = useFlyToBag();

  useEffect(() => {
    return () => {
      if (shareTimerRef.current !== null) {
        window.clearTimeout(shareTimerRef.current);
        shareTimerRef.current = null;
      }
    };
  }, []);

  const visible = filter === 'all' ? items : items.filter(item => item.occasion === filter);
  const showInitialSkeleton = isInitialLoading && items.length === 0;

  const writeClipboard = async (text: string): Promise<boolean> => {
    if (!navigator.clipboard?.writeText) return false;
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  const showShareStatus = (id: string, status: 'copied' | 'failed') => {
    setShareFeedback({ id, status });
    if (shareTimerRef.current !== null) {
      window.clearTimeout(shareTimerRef.current);
    }
    shareTimerRef.current = window.setTimeout(
      () => {
        shareTimerRef.current = null;
        setShareFeedback(prev => (prev?.id === id ? null : prev));
      },
      status === 'copied' ? 1800 : 3000,
    );
  };

  const share = async (item: SavedMeal) => {
    const text = `我在林小呆收藏了「${item.title}」：${
      item.restaurant?.name || '一份心动搭配'
    }，${item.menuItems.map(menu => menu.name).join('、')}。`;
    try {
      if (navigator.share) {
        await navigator.share({ title: item.title, text });
        return;
      }
      const ok = await writeClipboard(text);
      showShareStatus(item.id, ok ? 'copied' : 'failed');
    } catch (reason) {
      if ((reason as DOMException).name === 'AbortError') return;
      const ok = await writeClipboard(text);
      showShareStatus(item.id, ok ? 'copied' : 'failed');
    }
  };

  const update = async (
    id: string,
    patch: { title?: string; occasion?: SavedMealOccasion },
  ) => {
    if (busyId === id) return;
    setBusyId(id);
    try {
      await onUpdate(id, patch);
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (id: string) => {
    if (busyId === id) return;
    setBusyId(id);
    try {
      await onDelete(id);
      setConfirmDeleteId(prev => (prev === id ? null : prev));
      setEditingId(prev => (prev === id ? null : prev));
    } finally {
      setBusyId(null);
    }
  };

  const startEditingTitle = (item: SavedMeal) => {
    setConfirmDeleteId(null);
    setEditingId(item.id);
    setEditingTitle(item.title);
    setRenameError('');
  };

  const cancelEditingTitle = () => {
    setEditingId(null);
    setEditingTitle('');
    setRenameError('');
  };

  const commitEditingTitle = async (item: SavedMeal) => {
    if (busyId === item.id) return;
    const trimmed = editingTitle.trim();
    if (!trimmed) {
      setRenameError('收藏名称不能为空');
      return;
    }
    if (trimmed === item.title) {
      cancelEditingTitle();
      return;
    }
    setBusyId(item.id);
    setRenameError('');
    try {
      if (onRenameMeal) {
        await onRenameMeal(item.id, trimmed);
      } else {
        await onUpdate(item.id, { title: trimmed });
      }
      setEditingId(null);
      setEditingTitle('');
    } catch (reason) {
      setRenameError(reason instanceof Error ? reason.message : '修改名称失败，请重试');
    } finally {
      setBusyId(null);
    }
  };

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>, item: SavedMeal) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void commitEditingTitle(item);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelEditingTitle();
    }
  };

  const filterKeys: Array<SavedMealOccasion | 'all'> = [
    'all',
    ...(Object.keys(savedOccasionLabels) as SavedMealOccasion[]),
  ];

  return (
    <section className="w-full flex-1 overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="display-heading text-2xl font-extrabold text-slate-900">
              常点的好味道，一键复购
            </h2>
            <p className="text-pretty mt-1 text-sm text-slate-600">
              整套保存，加班、奖励自己或朋友聚餐时一键找回当时想吃的答案。
            </p>
          </div>
          <span className="rounded-full bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs ring-1 ring-slate-900/10 tabular-nums">
            {showInitialSkeleton ? '正在读取收藏…' : `共 ${items.length} 套搭配`}
          </span>
        </header>

        {(items.length > 0 || showInitialSkeleton) && (
          <div
            role="tablist"
            aria-label="按场景筛选收藏"
            className="flex flex-wrap gap-1.5 rounded-2xl bg-[#EFECE6] p-1.5"
          >
            {filterKeys.map(key => {
              const active = filter === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(key)}
                  className={`pressable relative z-10 min-h-[34px] rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                    active ? 'text-slate-900' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="saved-occasion-filter"
                      transition={SPRING_SNAPPY}
                      className="absolute inset-0 -z-10 rounded-xl bg-white shadow-2xs"
                    />
                  )}
                  {key === 'all' ? '全部' : savedOccasionLabels[key]}
                </button>
              );
            })}
          </div>
        )}

        {loadError && items.length > 0 && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-xs text-rose-800"
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <CircleAlert size={15} aria-hidden="true" className="shrink-0 text-rose-700" />
              <span>{loadError}</span>
            </span>
            {onRetryLoad && (
              <TactileButton
                type="button"
                onClick={onRetryLoad}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-white px-3 py-1 font-semibold text-rose-800 shadow-2xs ring-1 ring-rose-200/80 transition-colors hover:bg-rose-100"
              >
                <RefreshCw size={12} aria-hidden="true" />
                <span>重新加载</span>
              </TactileButton>
            )}
          </div>
        )}

        {showInitialSkeleton ? (
          <div
            className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
            aria-busy="true"
            aria-label="正在加载收藏搭配"
          >
            {[0, 1, 2].map(idx => (
              <div
                key={idx}
                className="card-elevated flex flex-col justify-between rounded-3xl p-5"
              >
                <div>
                  <div className="flex items-start gap-3">
                    <div className="skeleton-shimmer h-14 w-14 shrink-0 rounded-xl" />
                    <div className="flex-1 space-y-2 pt-0.5">
                      <div className="skeleton-shimmer h-4 w-16 rounded-full" />
                      <div className="skeleton-shimmer h-4 w-3/4 rounded-md" />
                      <div className="skeleton-shimmer h-3 w-1/2 rounded-md" />
                    </div>
                  </div>
                  <div className="mt-4 space-y-2">
                    <div className="skeleton-shimmer h-3 w-full rounded-md" />
                    <div className="skeleton-shimmer h-3 w-2/3 rounded-md" />
                  </div>
                </div>
                <div className="mt-5 space-y-3 border-t border-slate-900/[0.06] pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="skeleton-shimmer h-5 w-16 rounded-md" />
                    <div className="skeleton-shimmer h-5 w-20 rounded-full" />
                  </div>
                  <div className="flex gap-2">
                    <div className="skeleton-shimmer h-10 flex-1 rounded-2xl" />
                    <div className="skeleton-shimmer h-10 w-16 rounded-xl" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : loadError && items.length === 0 ? (
          <div
            role="alert"
            className="card-elevated flex flex-col items-center justify-center rounded-3xl border border-rose-200/80 bg-white px-6 py-14 text-center"
          >
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-50 text-rose-700 ring-1 ring-rose-200/70">
              <CircleAlert size={22} aria-hidden="true" />
            </div>
            <h3 className="text-base font-extrabold text-slate-900">收藏列表加载失败</h3>
            <p className="text-pretty mt-1.5 max-w-md text-xs leading-relaxed text-slate-600">
              {loadError}
            </p>
            {onRetryLoad && (
              <TactileButton
                type="button"
                onClick={onRetryLoad}
                className="btn-accent-primary mt-5 inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-5 py-2 text-xs font-bold"
              >
                <RefreshCw size={13} aria-hidden="true" />
                <span>重新加载</span>
              </TactileButton>
            )}
          </div>
        ) : visible.length ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <AnimatePresence initial={false} mode="popLayout">
              {visible.map((item, index) => {
                const isBusy = busyId === item.id;
                const isConfirmingDelete = confirmDeleteId === item.id;
                const isEditing = editingId === item.id;
                const shareStatus = shareFeedback?.id === item.id ? shareFeedback.status : null;
                const canOpenShop = Boolean(onOpenShop && item.restaurant?.id);

                return (
                  <motion.article
                    key={item.id}
                    initial={reduced ? false : { opacity: 0, y: 10, scale: 0.98 }}
                    animate={{
                      opacity: 1,
                      y: 0,
                      scale: 1,
                      transition: reduced
                        ? { duration: 0.01 }
                        : { ...SPRING_SMOOTH, delay: staggerDelay(index, 5, 0.025) },
                    }}
                    exit={
                      reduced
                        ? { opacity: 0, transition: { duration: 0.01 } }
                        : {
                            opacity: 0,
                            scale: 0.94,
                            y: -6,
                            transition: { duration: 0.16, ease: EXPO_OUT },
                          }
                    }
                    className={`card-elevated hover-lift flex flex-col justify-between rounded-3xl p-5 ${
                      !item.isAvailable ? 'opacity-80' : ''
                    }`}
                  >
                    <div>
                      <header className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-3">
                          <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-slate-900/[0.06]">
                            <DishImage
                              src={item.menuItems[0]?.imageUrl}
                              alt={item.title}
                              category={item.menuItems[0]?.category || '主食'}
                              iconSize={20}
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <span className="inline-block rounded-full bg-orange-50 px-2.5 py-0.5 text-xs font-semibold text-orange-700">
                              {savedOccasionLabels[item.occasion]}
                            </span>
                            {isEditing ? (
                              <div className="mt-1 space-y-1">
                                <div className="flex items-center gap-1">
                                  <input
                                    type="text"
                                    value={editingTitle}
                                    maxLength={40}
                                    autoFocus
                                    disabled={isBusy}
                                    aria-label="编辑收藏名称"
                                    onChange={event => {
                                      setEditingTitle(event.target.value);
                                      setRenameError('');
                                    }}
                                    onKeyDown={event => handleRenameKeyDown(event, item)}
                                    className="min-h-[30px] w-full min-w-0 rounded-lg border border-orange-400 bg-white px-2 py-1 text-xs font-bold text-slate-900 focus:border-orange-600 focus:ring-2 focus:ring-orange-600/25 focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    aria-label="保存收藏名称"
                                    onClick={() => void commitEditingTitle(item)}
                                    className="hit-expand pressable btn-ink-warm flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors disabled:opacity-50"
                                  >
                                    <Check size={13} aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    aria-label="取消编辑名称"
                                    onClick={cancelEditingTitle}
                                    className="hit-expand pressable flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-900/12 bg-white text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-50"
                                  >
                                    <X size={13} aria-hidden="true" />
                                  </button>
                                </div>
                                {renameError && (
                                  <p className="text-[11px] font-medium text-rose-700" role="alert">
                                    {renameError}
                                  </p>
                                )}
                              </div>
                            ) : (
                              <div className="mt-1 flex items-center gap-1">
                                <h3 className="truncate text-sm font-bold text-slate-900">
                                  {item.title}
                                </h3>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  aria-label={`编辑「${item.title}」的名称`}
                                  title="重命名收藏"
                                  onClick={() => startEditingTitle(item)}
                                  className="hit-expand pressable flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-orange-50 hover:text-orange-700 disabled:opacity-40"
                                >
                                  <Pencil size={12} aria-hidden="true" />
                                </button>
                              </div>
                            )}
                            {canOpenShop ? (
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenShop?.(item.restaurant!.id, item.restaurant!.name)
                                }
                                className="pressable mt-0.5 inline-flex max-w-full items-center gap-1 text-left text-xs text-slate-600 transition-colors hover:text-orange-700"
                              >
                                <Store size={11} aria-hidden="true" className="shrink-0" />
                                <span className="truncate">{item.restaurant?.name}</span>
                              </button>
                            ) : (
                              <p className="truncate text-xs text-slate-600">
                                {item.restaurant?.name || '餐厅已下线'}
                              </p>
                            )}
                          </div>
                        </div>
                        {!isConfirmingDelete && (
                          <button
                            type="button"
                            aria-label={`移出${item.title}`}
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(item.id)}
                            className="hit-expand pressable flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-600 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
                          >
                            <Trash2 size={15} aria-hidden="true" />
                          </button>
                        )}
                      </header>

                      <CollapsePresence show={isConfirmingDelete}>
                        <div className="pt-3">
                          <div
                            role="alert"
                            className="flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50/90 px-3 py-2 text-xs text-red-900"
                          >
                            <span className="font-semibold">确认移出这套收藏？</span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void remove(item.id)}
                                className="pressable rounded-lg bg-red-700 px-2.5 py-1 font-bold text-white hover:bg-red-600 disabled:opacity-60"
                              >
                                {isBusy ? '移出中…' : '确认移出'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteId(null)}
                                className="pressable rounded-lg border border-red-200 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        </div>
                      </CollapsePresence>

                      <p className="mt-3 text-xs leading-relaxed text-slate-700">
                        {item.menuItems.map(menu => menu.name).join('、') || '菜品信息暂不可用'}
                      </p>
                      {item.reason && (
                        <p className="mt-2 rounded-2xl bg-[#FAF7F2] px-3 py-2 text-xs text-slate-600">
                          “{item.reason}”
                        </p>
                      )}
                    </div>

                    <div className="mt-4 space-y-3 border-t border-slate-900/[0.06] pt-3">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-baseline gap-2 tabular-nums">
                          <strong className="text-base font-extrabold text-slate-900">
                            ¥{formatMoney(item.currentTotal)}
                          </strong>
                          {item.priceChanged && (
                            <span className="text-slate-600 line-through">
                              ¥{formatMoney(item.snapshotTotal)}
                            </span>
                          )}
                        </div>
                        <span
                          className={`rounded-full px-2.5 py-0.5 font-semibold tabular-nums ${
                            item.isAvailable
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-amber-50 text-amber-800'
                          }`}
                        >
                          {item.isAvailable ? '可整套回购' : `${item.unavailableCount} 项暂不可用`}
                        </span>
                      </div>

                      <label className="flex items-center justify-between gap-2 text-xs text-slate-600">
                        <span>适用时刻</span>
                        <select
                          aria-label={`${item.title}的收藏场景`}
                          value={item.occasion}
                          disabled={isBusy}
                          onChange={event =>
                            void update(item.id, {
                              occasion: event.target.value as SavedMealOccasion,
                            })
                          }
                          className="min-h-[36px] rounded-lg border border-slate-900/12 bg-slate-50 px-2.5 py-1 text-sm font-medium text-slate-800 transition-colors focus-visible:border-orange-600 focus-visible:bg-white focus-visible:ring-2 focus-visible:ring-orange-600/30 focus-visible:outline-none disabled:opacity-60"
                        >
                          {(Object.keys(savedOccasionLabels) as SavedMealOccasion[]).map(key => (
                            <option value={key} key={key}>
                              {savedOccasionLabels[key]}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div className="flex flex-wrap gap-2">
                        <TactileButton
                          type="button"
                          disabled={!item.isAvailable || isBusy}
                          onClick={event => {
                            flyFromElement(event.currentTarget);
                            onReorder(item);
                          }}
                          className={`flex min-h-[40px] min-w-[96px] flex-1 items-center justify-center gap-1.5 rounded-2xl px-3 py-2 text-xs font-bold transition-colors ${
                            !item.isAvailable || isBusy
                              ? 'bg-[#EFECE6] text-slate-500'
                              : 'btn-ink-warm'
                          }`}
                        >
                          <ShoppingCart size={14} aria-hidden="true" />
                          <span>整套加购</span>
                        </TactileButton>
                        {canOpenShop && (
                          <TactileButton
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              onOpenShop?.(item.restaurant!.id, item.restaurant!.name)
                            }
                            className={`inline-flex min-h-[40px] items-center justify-center gap-1 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-60 ${
                              !item.isAvailable
                                ? 'border-orange-300 bg-orange-50 text-orange-800 hover:bg-orange-100'
                                : 'border-slate-900/10 bg-white text-slate-700 hover:border-orange-200 hover:bg-orange-50/60 hover:text-orange-800'
                            }`}
                          >
                            <Store size={14} aria-hidden="true" />
                            <span>{item.isAvailable ? '进店' : '进店补选'}</span>
                          </TactileButton>
                        )}
                        <TactileButton
                          type="button"
                          onClick={() => void share(item)}
                          className={`inline-flex min-h-[40px] items-center justify-center gap-1 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
                            shareStatus === 'copied'
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                              : shareStatus === 'failed'
                                ? 'border-red-300 bg-red-50 text-red-700'
                                : 'border-slate-900/10 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {shareStatus === 'copied' ? (
                            <CheckCircle2 size={14} aria-hidden="true" />
                          ) : (
                            <Share2 size={14} aria-hidden="true" />
                          )}
                          <span>
                            {shareStatus === 'copied'
                              ? '已复制'
                              : shareStatus === 'failed'
                                ? '复制失败'
                                : '分享'}
                          </span>
                        </TactileButton>
                      </div>
                    </div>
                  </motion.article>
                );
              })}
            </AnimatePresence>
          </div>
        ) : (
          <div className="card-elevated flex flex-col items-center justify-center rounded-3xl px-6 py-14 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-50 text-orange-700 ring-1 ring-orange-200/60">
              <Bookmark size={22} aria-hidden="true" />
            </div>
            <h3 className="text-base font-extrabold text-slate-900">
              {items.length ? '这个场景还没有收藏' : '把心动的一餐留下来'}
            </h3>
            <p className="text-pretty mt-1.5 max-w-md text-xs leading-relaxed text-slate-600">
              {items.length
                ? '换个场景标签看看，或者在推荐结果里收藏整套心动搭配。'
                : '在推荐卡片点击「收藏」，加班、犒赏自己或朋友聚餐时就能一键回购。'}
            </p>
            {(onGoMarketplace || onGoChat) && (
              <div className="mt-5 flex flex-wrap justify-center gap-2.5">
                {onGoMarketplace && (
                  <TactileButton
                    type="button"
                    onClick={onGoMarketplace}
                    className="btn-accent-primary min-h-[40px] rounded-full px-4 py-2 text-xs font-bold"
                  >
                    去逛美团外卖
                  </TactileButton>
                )}
                {onGoChat && (
                  <TactileButton
                    type="button"
                    onClick={onGoChat}
                    className="min-h-[40px] rounded-full border border-slate-900/12 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50"
                  >
                    去拆今日盲盒
                  </TactileButton>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
