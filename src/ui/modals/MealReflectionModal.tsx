import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowRight, Heart, Meh, Smile, UtensilsCrossed, X } from 'lucide-react';
import type { MealMood, Order, TasteTag } from '../../types';
import { SPRING_SNAPPY } from '../motion';
import { SpringModal, TactileButton } from '../primitives';

const MAX_TAGS = 3;

interface MealReflectionModalProps {
  open?: boolean;
  order: Order | null;
  onClose: () => void;
  onSave: (mood: MealMood, tags: TasteTag[], note: string) => Promise<void>;
}

export function MealReflectionModal({
  open = true,
  order,
  onClose,
  ...rest
}: MealReflectionModalProps) {
  const [cachedOrder, setCachedOrder] = useState<Order | null>(order);
  if (order && order !== cachedOrder) {
    setCachedOrder(order);
  }
  const activeOrder = order ?? cachedOrder;

  return (
    <SpringModal
      open={Boolean(open && activeOrder)}
      onClose={onClose}
      labelledBy="reflection-title"
      maxWidth="max-w-lg"
    >
      {activeOrder ? (
        <MealReflectionModalBody order={activeOrder} onClose={onClose} {...rest} />
      ) : null}
    </SpringModal>
  );
}

function MealReflectionModalBody({
  order,
  onClose,
  onSave,
}: Omit<MealReflectionModalProps, 'open' | 'order'> & { order: Order }) {
  const [mood, setMood] = useState<MealMood | null>(order.reflection?.mood || null);
  const [tags, setTags] = useState<TasteTag[]>(() => (order.reflection?.tags || []).slice(0, MAX_TAGS));
  const [tagLimitNotice, setTagLimitNotice] = useState(false);
  const [note, setNote] = useState(order.reflection?.note || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const moodRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const limitTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (limitTimerRef.current) window.clearTimeout(limitTimerRef.current);
    };
  }, []);

  const moodOptions: Array<{ value: MealMood; icon: typeof Heart; label: string; hint: string }> = [
    { value: 'delighted', icon: Heart, label: '被惊艳了', hint: '想把这份快乐记住' },
    { value: 'comforted', icon: Smile, label: '很治愈', hint: '是会怀念的安心味道' },
    { value: 'satisfied', icon: UtensilsCrossed, label: '挺满足', hint: '稳稳接住了这一餐' },
    { value: 'not_for_me', icon: Meh, label: '不太对味', hint: '下次帮我避开这一类' },
  ];

  const tagOptions: Array<{ value: TasteTag; label: string }> = [
    { value: 'flavorful', label: '够味' },
    { value: 'just_right', label: '刚刚好' },
    { value: 'fresh', label: '清爽' },
    { value: 'generous', label: '分量足' },
    { value: 'fast', label: '送得快' },
    { value: 'surprising', label: '有惊喜' },
    { value: 'reorder', label: '会复购' },
  ];

  const handleMoodKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = moodOptions.length;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % count;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + count) % count;
    else if (event.key === 'ArrowDown') nextIndex = (index + 2) % count;
    else if (event.key === 'ArrowUp') nextIndex = (index - 2 + count) % count;
    if (nextIndex === null) return;
    event.preventDefault();
    setMood(moodOptions[nextIndex].value);
    moodRefs.current[nextIndex]?.focus();
  };

  const toggleTag = (tag: TasteTag) => {
    setTags(previous => {
      if (previous.includes(tag)) {
        setTagLimitNotice(false);
        return previous.filter(value => value !== tag);
      }
      if (previous.length >= MAX_TAGS) {
        setTagLimitNotice(true);
        if (limitTimerRef.current) window.clearTimeout(limitTimerRef.current);
        limitTimerRef.current = window.setTimeout(() => setTagLimitNotice(false), 2400);
        return previous;
      }
      setTagLimitNotice(false);
      return [...previous, tag];
    });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!mood || saving) return;
    setSaving(true);
    setError('');
    try {
      await onSave(mood, tags, note);
      if (navigator.vibrate) navigator.vibrate(12);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '回味保存失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div>
          <span className="inline-flex items-center rounded-full bg-orange-50 px-2.5 py-0.5 text-xs font-bold text-orange-700 ring-1 ring-orange-200/70">
            餐后回味打卡
          </span>
          <h2 id="reflection-title" className="display-heading mt-1.5 text-xl font-extrabold text-slate-900">
            这一餐，留给你什么感觉？
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            {order.restaurantName} · {order.items.map(item => item.name).join('、')}
          </p>
        </div>
        <TactileButton
          type="button"
          aria-label="关闭回味打卡"
          onClick={onClose}
          className="hit-expand flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-slate-900/10 bg-white text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
        >
          <X size={16} aria-hidden="true" />
        </TactileButton>
      </div>

      <form onSubmit={submit} className="mt-5 space-y-4">
        <div
          role="radiogroup"
          aria-label="这顿饭的感受"
          className="grid grid-cols-2 gap-2.5"
        >
          {moodOptions.map((option, index) => {
            const Icon = option.icon;
            const selected = mood === option.value;
            const isTabStop = selected || (!mood && index === 0);
            return (
              <motion.button
                key={option.value}
                ref={el => {
                  moodRefs.current[index] = el;
                }}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={isTabStop ? 0 : -1}
                whileTap={{ scale: 0.97 }}
                transition={SPRING_SNAPPY}
                onClick={() => setMood(option.value)}
                onKeyDown={event => handleMoodKeyDown(event, index)}
                className={`flex items-start gap-2.5 rounded-2xl border p-3 text-left transition-colors ${
                  selected
                    ? 'btn-ink-warm border-transparent'
                    : 'border-slate-900/10 bg-[#FAF7F2] text-slate-800 hover:bg-white'
                }`}
              >
                <Icon
                  size={18}
                  aria-hidden="true"
                  className={`mt-0.5 shrink-0 ${selected ? 'text-orange-400' : 'text-orange-700'}`}
                />
                <div>
                  <strong className="block text-xs font-bold">{option.label}</strong>
                  <small className={`block text-xs ${selected ? 'text-slate-300' : 'text-slate-600'}`}>
                    {option.hint}
                  </small>
                </div>
              </motion.button>
            );
          })}
        </div>

        {mood && (
          <div className="space-y-3 rounded-2xl border border-slate-900/[0.07] bg-slate-50/70 p-4">
            <div>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-700">哪几个瞬间值得记住？</span>
                <small
                  aria-live="polite"
                  className={`font-semibold tabular-nums ${
                    tags.length >= MAX_TAGS ? 'text-orange-700' : 'text-slate-600'
                  }`}
                >
                  已选 {tags.length}/{MAX_TAGS} 个标签
                </small>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="风味与体验标签">
                {tagOptions.map(option => {
                  const selected = tags.includes(option.value);
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleTag(option.value)}
                      className={`pressable min-h-[32px] rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                        selected
                          ? 'bg-orange-700 text-white'
                          : 'border border-slate-900/10 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
              {tagLimitNotice && (
                <p role="status" aria-live="polite" className="mt-2 text-xs font-medium text-orange-700">
                  最多可选 {MAX_TAGS} 个标签，先取消一个再换吧。
                </p>
              )}
            </div>

            <label className="block space-y-1.5 text-xs">
              <span className="font-semibold text-slate-700">想留一句话吗？</span>
              <textarea
                value={note}
                maxLength={160}
                rows={2}
                placeholder="比如：汤底很香，下次想试试微辣…"
                onChange={event => setNote(event.target.value)}
                className="w-full resize-none rounded-xl border border-slate-900/12 bg-white px-3 py-2 text-base text-slate-900 placeholder:text-slate-500 focus-visible:border-orange-600 focus-visible:ring-2 focus-visible:ring-orange-600/30 focus-visible:outline-none sm:text-sm"
              />
              <small className="block text-right text-slate-600 tabular-nums">
                {note.length} / 160
              </small>
            </label>
          </div>
        )}

        {error && (
          <p className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
            {error}
          </p>
        )}

        <TactileButton
          type="submit"
          disabled={!mood || saving}
          className={`flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-xs font-semibold transition-colors ${
            !mood || saving
              ? 'bg-slate-200 text-slate-600'
              : 'btn-accent-primary'
          }`}
        >
          <span>
            {saving
              ? '正在收好这份回味…'
              : order.reflection
                ? '更新味觉档案'
                : '收进我的味觉档案'}
          </span>
          <ArrowRight size={14} aria-hidden="true" />
        </TactileButton>
      </form>
    </>
  );
}
