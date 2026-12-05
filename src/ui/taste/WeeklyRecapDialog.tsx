import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ArrowLeft, ArrowRight, CalendarDays, Compass, Heart, Share2, Sparkles, X } from 'lucide-react';
import { api } from '../../api';
import type { WeeklyTasteRecap } from '../../types';
import { moodLabels, tagLabels } from '../constants';
import { EXPO_OUT } from '../motion';
import { CollapsePresence, RollingNumber } from '../motionPrimitives';
import { SpringModal, TactileButton, useHasHover } from '../primitives';

const weekSlideVariants = {
  enter: (direction: number) => ({
    opacity: 0,
    x: direction * 20,
  }),
  center: {
    opacity: 1,
    x: 0,
  },
  exit: (direction: number) => ({
    opacity: 0,
    x: -direction * 20,
  }),
};

const weekFadeVariants = {
  enter: { opacity: 0 },
  center: { opacity: 1 },
  exit: { opacity: 0 },
};

export function WeeklyRecapEntry({
  recap,
  onStartPrompt,
}: {
  recap: WeeklyTasteRecap;
  onStartPrompt: (prompt: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const hasHover = useHasHover();

  const close = () => setOpen(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="card-elevated pressable group flex h-full w-full flex-col justify-between gap-4 rounded-3xl p-6 text-left transition-[border-color,box-shadow,transform] hover:border-slate-900/20 hover:shadow-md"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-orange-100 to-amber-100 text-orange-700 ring-1 ring-orange-200/80">
              <CalendarDays size={22} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <span className="text-xs font-bold text-orange-700 tabular-nums">
                {recap.period.label}
              </span>
              <strong className="display-heading block truncate text-lg font-extrabold text-slate-900">
                {recap.hasData ? '一周饭感周报' : '这一周，还等你开席'}
              </strong>
            </div>
          </div>
          {recap.hasData && (
            <span className="shrink-0 rounded-full bg-orange-50 px-3 py-1 text-xs font-bold text-orange-700 tabular-nums">
              {recap.orderCount} 餐
            </span>
          )}
        </div>

        <p className="text-pretty text-xs leading-relaxed text-slate-600">
          {recap.hasData
            ? `${recap.persona.title} · 遇见 ${recap.distinctCuisineCount} 种风味，点击展开完整食记与下周小挑战。`
            : '让下一餐成为这周第一个值得记住的味道，小呆会为你整理专属一周食记。'}
        </p>

        <div className="flex items-center justify-between gap-3 border-t border-slate-900/[0.06] pt-3">
          <span className="truncate text-xs font-medium text-slate-600">
            {recap.hasData && recap.topCuisine ? `本周偏爱 · ${recap.topCuisine}` : '每周自动生成'}
          </span>
          <span
            className={`inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FAF7F2] px-3.5 py-1.5 text-xs font-semibold text-slate-800 ring-1 ring-slate-900/[0.06] transition-colors ${
              hasHover ? 'group-hover:bg-orange-600 group-hover:text-white group-hover:ring-orange-600' : ''
            }`}
          >
            <span>查看周报</span>
            <ArrowRight size={14} aria-hidden="true" />
          </span>
        </div>
      </button>

      <SpringModal open={open} onClose={close} labelledBy="weekly-recap-title" maxWidth="max-w-xl">
        <WeeklyRecapDialogBody
          initialRecap={recap}
          onClose={close}
          onStartPrompt={prompt => {
            setOpen(false);
            onStartPrompt(prompt);
          }}
        />
      </SpringModal>
    </>
  );
}

function WeeklyRecapDialogBody({
  initialRecap,
  onClose,
  onStartPrompt,
}: {
  initialRecap: WeeklyTasteRecap;
  onClose: () => void;
  onStartPrompt: (prompt: string) => void;
}) {
  const [recap, setRecap] = useState(initialRecap);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [loading, setLoading] = useState(false);
  const [shareState, setShareState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [error, setError] = useState('');
  const reduced = useReducedMotion();

  const changeWeek = async (offset: number) => {
    if (offset < 0 || offset > 12 || loading) return;
    setDirection(offset > recap.weekOffset ? -1 : 1);
    setLoading(true);
    setError('');
    try {
      setRecap(await api.weeklyTasteRecap(offset));
    } catch {
      setError('这一周的饭感暂时没有加载出来，请再试一次。');
    } finally {
      setLoading(false);
    }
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

  const share = async () => {
    if (!recap.shareText) return;
    setError('');
    try {
      if (navigator.share) {
        await navigator.share({
          title: `林小呆 · ${recap.period.label} 一周饭感`,
          text: recap.shareText,
        });
        return;
      }
      const ok = await writeClipboard(recap.shareText);
      setShareState(ok ? 'copied' : 'failed');
      if (!ok) setError('当前浏览器未授权剪贴板写入，暂时无法复制饭感文案。');
      window.setTimeout(() => setShareState('idle'), ok ? 2000 : 3200);
    } catch (reason) {
      if ((reason as DOMException).name === 'AbortError') return;
      const ok = await writeClipboard(recap.shareText);
      setShareState(ok ? 'copied' : 'failed');
      if (!ok) setError('分享失败，当前浏览器未能写入剪贴板。');
      window.setTimeout(() => setShareState('idle'), ok ? 2000 : 3200);
    }
  };

  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div>
          <span className="text-xs font-bold text-orange-700">林小呆 · 每周食记</span>
          <h2 id="weekly-recap-title" className="display-heading mt-1 text-2xl font-bold text-slate-900">
            这一周，你是怎样吃饭的？
          </h2>
        </div>
        <TactileButton
          type="button"
          onClick={onClose}
          aria-label="关闭一周饭感周报"
          className="hit-expand flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-slate-900/10 bg-white text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
        >
          <X size={16} aria-hidden="true" />
        </TactileButton>
      </div>

      <nav
        aria-label="切换周报"
        className="mt-4 flex items-center justify-between rounded-2xl border border-slate-900/[0.07] bg-slate-50 px-3 py-2 text-xs"
      >
        <button
          type="button"
          aria-label="查看更早一周"
          disabled={recap.weekOffset >= 12 || loading}
          onClick={() => changeWeek(recap.weekOffset + 1)}
          className="hit-expand pressable flex h-8 w-8 items-center justify-center rounded-lg bg-white text-slate-700 shadow-2xs hover:bg-slate-100 disabled:opacity-40"
        >
          <ArrowLeft size={15} aria-hidden="true" />
        </button>
        <b className="font-semibold text-slate-800 tabular-nums">
          {recap.weekOffset === 0 ? '本周' : recap.weekOffset === 1 ? '上周' : `${recap.weekOffset} 周前`} ·{' '}
          {recap.period.label}
        </b>
        <button
          type="button"
          aria-label="查看更新一周"
          disabled={recap.weekOffset === 0 || loading}
          onClick={() => changeWeek(recap.weekOffset - 1)}
          className="hit-expand pressable flex h-8 w-8 items-center justify-center rounded-lg bg-white text-slate-700 shadow-2xs hover:bg-slate-100 disabled:opacity-40"
        >
          <ArrowRight size={15} aria-hidden="true" />
        </button>
      </nav>

      <CollapsePresence show={Boolean(error)}>
        <div className="pt-3">
          <p className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
            {error}
          </p>
        </div>
      </CollapsePresence>

      <div className="overflow-hidden">
        <AnimatePresence mode="wait" initial={false} custom={direction}>
          <motion.div
            key={recap.weekOffset}
            custom={direction}
            variants={reduced ? weekFadeVariants : weekSlideVariants}
            initial="enter"
            animate="center"
            exit="exit"
            transition={reduced ? { duration: 0.01 } : { duration: 0.2, ease: EXPO_OUT }}
          >
            {recap.hasData ? (
              <div className={`mt-4 space-y-4 transition-opacity duration-150 ${loading ? 'opacity-60' : ''}`}>
                <div className="rounded-2xl border border-orange-200/70 bg-gradient-to-br from-orange-50/90 via-white to-amber-50/50 p-5">
                  <span className="text-xs font-bold text-orange-700">本周味觉画像</span>
                  <strong className="mt-1 block text-xl font-bold text-slate-900">{recap.persona.title}</strong>
                  <p className="text-pretty mt-1.5 text-xs leading-relaxed text-slate-600">
                    {recap.persona.summary}
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-2 sm:gap-2.5">
                  <div className="min-w-0 rounded-2xl border border-slate-900/[0.08] bg-white p-2.5 sm:p-3.5">
                    <span className="block truncate text-xs text-slate-600">认真吃了</span>
                    <strong className="mt-1 flex items-baseline truncate text-lg font-extrabold text-slate-900 tabular-nums sm:text-2xl">
                      <RollingNumber value={recap.orderCount} />
                      <small className="ml-0.5 text-xs font-medium text-slate-600">餐</small>
                    </strong>
                    <p className="mt-1 truncate text-xs text-slate-600 tabular-nums">
                      {recap.activeDays} 天留了饭点
                    </p>
                  </div>
                  <div className="min-w-0 rounded-2xl border border-slate-900/[0.08] bg-white p-2.5 sm:p-3.5">
                    <span className="block truncate text-xs text-slate-600">遇见风味</span>
                    <strong className="mt-1 flex items-baseline truncate text-lg font-extrabold text-slate-900 tabular-nums sm:text-2xl">
                      <RollingNumber value={recap.distinctCuisineCount} />
                      <small className="ml-0.5 text-xs font-medium text-slate-600">种</small>
                    </strong>
                    <p className="mt-1 truncate text-xs text-slate-600">
                      {recap.topCuisine ? `偏爱 ${recap.topCuisine}` : '各有方向'}
                    </p>
                  </div>
                  <div className="min-w-0 rounded-2xl border border-slate-900/[0.08] bg-white p-2.5 sm:p-3.5">
                    <span className="block truncate text-xs text-slate-600">本周餐费</span>
                    <strong className="mt-1 flex items-baseline truncate text-lg font-extrabold text-slate-900 tabular-nums sm:text-2xl">
                      <small className="mr-0.5 text-xs font-semibold sm:text-sm">¥</small>
                      <RollingNumber value={recap.totalSpent.toFixed(0)} />
                    </strong>
                    <p className="mt-1 truncate text-xs text-slate-600 tabular-nums">
                      均价 ¥{recap.averageOrderValue.toFixed(0)}
                    </p>
                  </div>
                </div>

                <div className="space-y-2 rounded-2xl border border-slate-900/[0.07] bg-slate-50/80 p-4 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-slate-600">
                      <CalendarDays size={15} aria-hidden="true" />
                      <span>你的饭点角色</span>
                    </span>
                    <b className="font-semibold text-slate-900">
                      {recap.mealMoment?.label || '自在觅食家'}
                    </b>
                  </div>
                  {recap.dominantMood && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 text-slate-600">
                        <Heart size={15} aria-hidden="true" />
                        <span>回味主旋律</span>
                      </span>
                      <b className="font-semibold text-slate-900">{moodLabels[recap.dominantMood]}</b>
                    </div>
                  )}
                  {recap.topTags.length > 0 && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 text-slate-600">
                        <Sparkles size={15} aria-hidden="true" />
                        <span>被记住的瞬间</span>
                      </span>
                      <b className="font-semibold text-slate-900">
                        {recap.topTags.map(tag => tagLabels[tag]).join(' · ')}
                      </b>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="mt-4 rounded-2xl border border-dashed border-slate-900/15 bg-slate-50/80 px-5 py-8 text-center">
                <Compass size={32} className="mx-auto text-orange-700" aria-hidden="true" />
                <small className="mt-2 block text-xs font-semibold text-slate-600">空白食记页</small>
                <h3 className="mt-1 text-base font-bold text-slate-900">{recap.persona.title}</h3>
                <p className="text-pretty mt-1 text-xs text-slate-600">{recap.persona.summary}</p>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>

      <footer className="mt-5 space-y-3 border-t border-slate-900/[0.08] pt-4">
        <div className="rounded-2xl bg-orange-50/90 p-4">
          <small className="text-xs font-bold text-orange-700">下周寻味小挑战</small>
          <strong className="mt-0.5 block text-sm font-bold text-slate-900">
            {recap.challenge.title}
          </strong>
          <p className="text-pretty mt-0.5 text-xs text-slate-600">{recap.challenge.description}</p>
        </div>

        <div className="flex flex-wrap gap-2">
          <TactileButton
            type="button"
            onClick={() => onStartPrompt(recap.challenge.prompt)}
            className="btn-accent-primary flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-2xl px-4 py-2.5 text-xs font-bold"
          >
            <span>让小呆带我去</span>
            <ArrowRight size={14} aria-hidden="true" />
          </TactileButton>
          {recap.shareText && (
            <TactileButton
              type="button"
              onClick={share}
              className={`inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border px-4 py-2.5 text-xs font-semibold transition-colors ${
                shareState === 'copied'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : shareState === 'failed'
                    ? 'border-red-300 bg-red-50 text-red-700'
                    : 'border-slate-900/12 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Share2 size={14} aria-hidden="true" />
              <span>
                {shareState === 'copied'
                  ? '文案已复制'
                  : shareState === 'failed'
                    ? '复制失败'
                    : '分享饭感'}
              </span>
            </TactileButton>
          )}
        </div>
        <span className="block text-center text-xs text-slate-600">
          分享内容不会包含消费金额、餐厅与地址
        </span>
      </footer>
    </>
  );
}
