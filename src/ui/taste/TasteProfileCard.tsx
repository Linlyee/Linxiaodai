import { motion, useReducedMotion } from 'motion/react';
import { Heart, Trophy } from 'lucide-react';
import type { TasteProfile } from '../../types';
import { moodLabels, tagLabels } from '../constants';
import { EXPO_OUT } from '../motion';

export function TasteProfileCard({ profile }: { profile: TasteProfile }) {
  const reduced = useReducedMotion();
  const target = profile.nextLevelAt || profile.checkInCount;
  const levelStart = Math.max(0, (profile.level - 1) * 3);
  const progress = profile.nextLevelAt
    ? Math.max(0, Math.min(100, ((profile.checkInCount - levelStart) / Math.max(1, target - levelStart)) * 100))
    : 100;

  return (
    <article className="card-elevated flex h-full flex-col justify-between rounded-3xl p-6">
      <div>
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-orange-50 text-orange-700">
              <Trophy size={22} aria-hidden="true" />
            </div>
            <div>
              <span className="text-xs font-bold text-orange-700 tabular-nums">
                Lv.{profile.level} 味觉等级
              </span>
              <h3 className="display-heading text-lg font-extrabold text-slate-900">
                {profile.levelName}
              </h3>
            </div>
          </div>
          <span className="shrink-0 rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-800 tabular-nums">
            {profile.checkInCount} 次回味
          </span>
        </div>

        <div
          className="mt-5 h-2 w-full overflow-hidden rounded-full bg-slate-100"
          role="progressbar"
          aria-label="味觉等级进度"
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

        <p className="mt-2.5 text-xs text-slate-600 tabular-nums">
          {profile.nextLevelAt
            ? `再记录 ${Math.max(0, profile.nextLevelAt - profile.checkInCount)} 餐，解锁下一等级`
            : '你已经是很懂生活的味觉玩家'}
        </p>
      </div>

      {(profile.dominantMood || profile.favoriteCuisines.length > 0 || profile.topTags.length > 0) && (
        <div className="mt-4 flex flex-wrap gap-2">
          {profile.dominantMood && (
            <span className="inline-flex items-center gap-1 rounded-full border border-rose-200/90 bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-700">
              <Heart size={12} aria-hidden="true" className="shrink-0" fill="currentColor" />
              <span>回味主旋律 · {moodLabels[profile.dominantMood]}</span>
            </span>
          )}
          {profile.favoriteCuisines.slice(0, 3).map(cuisine => (
            <span
              key={cuisine}
              className="rounded-full border border-orange-200/80 bg-orange-50 px-3 py-1 text-xs font-semibold text-orange-700"
            >
              偏爱 · {cuisine}
            </span>
          ))}
          {profile.topTags.slice(0, 2).map(tag => (
            <span
              key={tag}
              className="rounded-full border border-slate-900/10 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700"
            >
              {tagLabels[tag]}
            </span>
          ))}
        </div>
      )}
    </article>
  );
}
