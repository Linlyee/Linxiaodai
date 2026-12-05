import { useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowRight, CheckCircle2, ChevronDown, Compass, LockKeyhole, Sparkles } from 'lucide-react';
import type { TastePassport } from '../../types';
import { EXPO_OUT, SPRING_SNAPPY, staggerDelay } from '../motion';
import { CollapsePresence } from '../motionPrimitives';
import { TactileButton, useHasHover } from '../primitives';

export function TastePassportCard({
  passport,
  onExplore,
  isRealMeituan = false,
}: {
  passport: TastePassport;
  onExplore: (cuisine: string) => void;
  isRealMeituan?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const hasHover = useHasHover();
  const reduced = useReducedMotion();
  const progress = Math.max(
    0,
    Math.min(100, (passport.weeklyDistinctCount / Math.max(1, passport.weeklyGoal)) * 100),
  );
  const showBonusExploreTile = passport.stamps.length > 0 && passport.stamps.length % 3 === 2;

  return (
    <article className="card-elevated overflow-hidden rounded-3xl border border-orange-200/60 bg-gradient-to-br from-[#FFFBF5] via-white to-[#FFF7ED]/70 p-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-orange-200/80 bg-orange-50 text-orange-700 shadow-2xs">
            <Compass size={22} aria-hidden="true" />
          </div>
          <div>
            <h3 className="display-heading text-lg font-extrabold text-slate-900">味觉探险护照</h3>
            <p className="text-xs text-slate-600 tabular-nums">
              {passport.explorerPoints} 探险分 · {passport.completedOrderCount}{' '}
              {isRealMeituan ? '笔真单足迹' : '笔点单足迹'} · 已解锁{' '}
              <b className="font-semibold text-slate-900">
                {passport.unlockedCount}/{passport.totalStamps}
              </b>
            </p>
          </div>
        </div>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}
          className="pressable inline-flex min-h-[36px] items-center gap-1 rounded-full border border-slate-900/10 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-[#FAF7F2]"
        >
          <span>{expanded ? '收起印章' : '展开印章'}</span>
          <ChevronDown
            size={14}
            aria-hidden="true"
            className={`text-slate-600 transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
        </button>
      </header>

      <div className="mt-5 rounded-2xl border border-orange-200/60 bg-white/90 p-4 shadow-2xs">
        <div className="flex items-center justify-between text-xs">
          <b className="font-semibold text-slate-900">
            {passport.weeklyCompleted ? '本周挑战已完成' : '本周不重样挑战'}
          </b>
          <span className="font-bold text-orange-700 tabular-nums">
            {passport.weeklyDistinctCount} / {passport.weeklyGoal} 种菜系
          </span>
        </div>
        <div
          className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-orange-100/80"
          role="progressbar"
          aria-label="味觉护照解锁进度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress)}
        >
          <motion.div
            initial={reduced ? false : { scaleX: 0 }}
            animate={{ scaleX: progress / 100 }}
            transition={reduced ? { duration: 0.01 } : { duration: 0.45, ease: EXPO_OUT }}
            className="h-full w-full origin-left rounded-full bg-gradient-to-r from-orange-600 to-amber-500"
          />
        </div>
      </div>

      <CollapsePresence show={expanded}>
        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {passport.stamps.map((stamp, idx) => (
            <motion.section
              key={stamp.cuisine}
              initial={reduced ? false : { opacity: 0, y: 10 }}
              animate={{
                opacity: 1,
                y: 0,
                transition: reduced
                  ? { duration: 0.01 }
                  : { duration: 0.26, ease: EXPO_OUT, delay: staggerDelay(idx, 6, 0.025) },
              }}
              whileHover={hasHover && !reduced ? { y: -2 } : undefined}
              transition={SPRING_SNAPPY}
              className={`flex h-full flex-col justify-between rounded-2xl border p-3.5 transition-shadow ${
                stamp.unlocked
                  ? 'border-orange-200 bg-white shadow-xs'
                  : 'border-dashed border-slate-900/14 bg-[#FAF7F2]/85'
              }`}
            >
              <div className="flex items-start gap-2.5">
                <div
                  aria-hidden="true"
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                    stamp.unlocked
                      ? 'bg-orange-700 text-white shadow-2xs'
                      : 'bg-white text-slate-600 ring-1 ring-slate-900/10'
                  }`}
                >
                  {stamp.unlocked ? <CheckCircle2 size={18} /> : <LockKeyhole size={15} />}
                </div>
                <div className="min-w-0">
                  <span className="block text-xs font-medium text-slate-600">
                    {stamp.cuisine}
                  </span>
                  <strong className="block truncate text-sm font-bold text-slate-900">
                    {stamp.label}
                  </strong>
                  <small className="mt-0.5 block text-xs leading-snug text-slate-600 tabular-nums">
                    {stamp.unlocked
                      ? `${stamp.orderCount} 笔点单足迹${
                          stamp.unlockedAt
                            ? ` · ${new Date(stamp.unlockedAt).toLocaleDateString('zh-CN', {
                                month: 'numeric',
                                day: 'numeric',
                              })} 解锁`
                            : ''
                        }`
                      : stamp.description}
                  </small>
                </div>
              </div>
              <TactileButton
                type="button"
                onClick={() => onExplore(stamp.cuisine)}
                className={`mt-3 inline-flex min-h-[34px] w-full items-center justify-center gap-1 rounded-xl border py-1.5 text-xs font-semibold transition-colors ${
                  stamp.unlocked
                    ? 'border-orange-200/80 bg-orange-50/80 text-orange-800 hover:bg-orange-100/80'
                    : 'border-slate-900/10 bg-white text-slate-800 hover:border-orange-300 hover:bg-orange-50 hover:text-orange-800'
                }`}
              >
                <span>{stamp.unlocked ? '已点亮 · 再来一顿' : '去探索'}</span>
                <ArrowRight size={13} aria-hidden="true" />
              </TactileButton>
            </motion.section>
          ))}

          {showBonusExploreTile && (
            <motion.section
              initial={reduced ? false : { opacity: 0, y: 10 }}
              animate={{
                opacity: 1,
                y: 0,
                transition: reduced
                  ? { duration: 0.01 }
                  : {
                      duration: 0.26,
                      ease: EXPO_OUT,
                      delay: staggerDelay(passport.stamps.length, 6, 0.025),
                    },
              }}
              whileHover={hasHover && !reduced ? { y: -2 } : undefined}
              transition={SPRING_SNAPPY}
              className="flex h-full flex-col justify-between rounded-2xl border border-dashed border-amber-300/80 bg-amber-50/45 p-3.5 transition-shadow"
            >
              <div className="flex items-start gap-2.5">
                <div
                  aria-hidden="true"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700 ring-1 ring-amber-200/80"
                >
                  <Sparkles size={16} />
                </div>
                <div className="min-w-0">
                  <span className="block text-xs font-medium text-amber-800">自由探索</span>
                  <strong className="block truncate text-sm font-bold text-slate-900">
                    探索更多风味
                  </strong>
                  <small className="mt-0.5 block text-xs leading-snug text-slate-600">
                    让小呆挑一道还没试过的新菜系
                  </small>
                </div>
              </div>
              <TactileButton
                type="button"
                onClick={() => onExplore('风味新品')}
                className="mt-3 inline-flex min-h-[34px] w-full items-center justify-center gap-1 rounded-xl border border-amber-300/80 bg-white py-1.5 text-xs font-semibold text-amber-800 transition-colors hover:bg-amber-50"
              >
                <span>让小呆挑新菜系</span>
                <ArrowRight size={13} aria-hidden="true" />
              </TactileButton>
            </motion.section>
          )}
        </div>
      </CollapsePresence>

      {passport.suggestedCuisine && (
        <footer className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-orange-200/70 bg-white/90 px-4 py-3 text-xs">
          <span className="inline-flex items-center gap-2 text-slate-600">
            <Sparkles size={15} className="text-orange-700" aria-hidden="true" />
            <span>
              下一枚建议解锁：<b className="text-slate-900">{passport.suggestedCuisine}</b>
            </span>
          </span>
          <TactileButton
            type="button"
            onClick={() => onExplore(passport.suggestedCuisine!)}
            className="btn-accent-primary inline-flex min-h-[36px] items-center gap-1 rounded-full px-3.5 py-1.5 font-semibold"
          >
            <span>让小呆带路</span>
            <ArrowRight size={13} aria-hidden="true" />
          </TactileButton>
        </footer>
      )}
    </article>
  );
}
