import { type FormEvent, type MouseEvent, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock3,
  Copy,
  Crown,
  DoorOpen,
  Gavel,
  Loader2,
  Share2,
  ShoppingBag,
  Sparkles,
  Star,
  Store,
  TicketPercent,
  UserRoundPlus,
  UsersRound,
  Vote,
  X,
} from 'lucide-react';
import { api } from '../../api';
import type {
  DiningRoom,
  DiningRoomCandidate,
  ExtractedRequirements,
  MenuItem,
} from '../../types';
import { formatMoney, spiceLabel } from '../constants';
import { VIEW_TRANSITION } from '../motion';
import { SpringModal, TactileButton } from '../primitives';

interface DiningRoomModalProps {
  open?: boolean;
  requirements: ExtractedRequirements;
  onClose: () => void;
  onPick: (candidate: DiningRoomCandidate) => void;
  onOpenShop?: (restaurantId: string, restaurantName: string) => void;
  onAddCandidate?: (candidate: DiningRoomCandidate, sourceEl?: HTMLElement | null) => void;
}

function itemNeedsSpec(item: MenuItem): boolean {
  return Boolean(
    item.specs &&
      ((item.specs.skus && item.specs.skus.length > 1) ||
        (item.specs.attrs && item.specs.attrs.length > 0)),
  );
}

function resolveCandidatePricing(candidate: DiningRoomCandidate) {
  const pricing = candidate.pricing;
  const couponDiscount = Math.max(0, pricing?.couponDiscount ?? 0);
  const promoDiscount = Math.max(0, pricing?.promoDiscount ?? 0);
  const baseTotal = pricing?.estimatedPayable ?? candidate.totalPrice + candidate.deliveryFee;
  const finalPrice =
    couponDiscount > 0
      ? (pricing?.estimatedAfterCoupon ?? Math.max(0, baseTotal - couponDiscount))
      : baseTotal;
  const originalTotal = Math.max(
    baseTotal,
    (pricing?.originalItemPrice ?? candidate.totalPrice) +
      (pricing?.deliveryFee ?? candidate.deliveryFee) +
      (pricing?.boxFee ?? 0),
  );
  const totalSavings = Math.max(
    pricing?.savings ?? 0,
    originalTotal > finalPrice ? originalTotal - finalPrice : 0,
    couponDiscount + promoDiscount,
  );
  return {
    couponDiscount,
    promoDiscount,
    finalPrice,
    originalTotal,
    totalSavings,
    appliedCouponTitle: pricing?.appliedCouponTitle || null,
  };
}

export function DiningRoomModal({
  open = true,
  requirements,
  onClose,
  onPick,
  onOpenShop,
  onAddCandidate,
}: DiningRoomModalProps) {
  const [wide, setWide] = useState(false);

  return (
    <SpringModal
      open={open}
      onClose={onClose}
      labelledBy="dining-room-title"
      maxWidth={wide ? 'max-w-2xl' : 'max-w-lg'}
    >
      <DiningRoomModalBody
        requirements={requirements}
        onClose={onClose}
        onPick={onPick}
        onOpenShop={onOpenShop}
        onAddCandidate={onAddCandidate}
        onWideChange={setWide}
      />
    </SpringModal>
  );
}

function getDefaultDiningRoomTitle(): string {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 10) return '今早吃什么';
  if (hour >= 10 && hour < 14) return '今天午饭吃什么';
  if (hour >= 14 && hour < 17) return '下午茶点什么';
  if (hour >= 17 && hour < 21) return '今晚吃什么';
  return '今晚夜宵吃什么';
}

function DiningRoomModalBody({
  requirements,
  onClose,
  onPick,
  onOpenShop,
  onAddCandidate,
  onWideChange,
}: Omit<DiningRoomModalProps, 'open'> & { onWideChange: (wide: boolean) => void }) {
  const [view, setView] = useState<'home' | 'create' | 'join' | 'room'>('home');
  const [title, setTitle] = useState(() => getDefaultDiningRoomTitle());
  const [code, setCode] = useState('');
  const [room, setRoom] = useState<DiningRoom | null>(null);
  const [decidedChosen, setDecidedChosen] = useState<DiningRoomCandidate | null>(null);
  const [decidedNotice, setDecidedNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [decidingMode, setDecidingMode] = useState<'ai' | 'host' | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const pollInFlightRef = useRef(false);
  const mutationSeqRef = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    onWideChange(view === 'room');
  }, [view, onWideChange]);

  useEffect(() => {
    return () => {
      onWideChange(false);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, [onWideChange]);

  useEffect(() => {
    if (!room?.id || room.status !== 'open') return;
    const roomId = room.id;
    let cancelled = false;
    pollInFlightRef.current = false;
    const timer = window.setInterval(() => {
      if (document.hidden || pollInFlightRef.current) return;
      const seqAtStart = mutationSeqRef.current;
      pollInFlightRef.current = true;
      api
        .diningRoom(roomId)
        .then(snapshot => {
          if (cancelled || seqAtStart !== mutationSeqRef.current) return;
          setRoom(prev => (prev && prev.id === roomId ? snapshot : prev));
        })
        .catch(() => undefined)
        .finally(() => {
          if (!cancelled) {
            pollInFlightRef.current = false;
          }
        });
    }, 4000);
    return () => {
      cancelled = true;
      pollInFlightRef.current = false;
      window.clearInterval(timer);
    };
  }, [room?.id, room?.status]);

  const createRoom = async (event: FormEvent) => {
    event.preventDefault();
    mutationSeqRef.current += 1;
    setBusy(true);
    setError('');
    setDecidedChosen(null);
    setDecidedNotice('');
    try {
      const next = await api.createDiningRoom(title.trim() || '今晚吃什么', requirements);
      setRoom(next);
      setView('room');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '选餐房创建失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const joinRoom = async (event: FormEvent) => {
    event.preventDefault();
    mutationSeqRef.current += 1;
    setBusy(true);
    setError('');
    setDecidedChosen(null);
    setDecidedNotice('');
    try {
      const next = await api.joinDiningRoom(code);
      setRoom(next);
      setView('room');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '没找到这个选餐房，请检查口令');
    } finally {
      setBusy(false);
    }
  };

  const isExpired = Boolean(
    room &&
      (room.status === 'expired' ||
        (room.status === 'open' &&
          Number.isFinite(Date.parse(room.expiresAt)) &&
          Date.parse(room.expiresAt) <= Date.now())),
  );
  const isDecided = room?.status === 'decided';
  const isClosed = room?.status === 'closed';
  const isVotingLocked = Boolean(isExpired || isDecided || isClosed);

  const vote = async (index: number) => {
    if (!room || busy || decidingMode || isVotingLocked) return;
    const seq = ++mutationSeqRef.current;
    setBusy(true);
    setError('');
    try {
      const next = await api.voteDiningRoom(room.id, index);
      if (seq === mutationSeqRef.current) {
        setRoom(next);
      }
      if (navigator.vibrate) navigator.vibrate(10);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '投票没有保存，请重试');
    } finally {
      setBusy(false);
    }
  };

  const decideRoom = async (mode: 'ai' | 'host', candidateIndex?: number) => {
    if (!room || busy || decidingMode || isVotingLocked) return;
    const seq = ++mutationSeqRef.current;
    setDecidingMode(mode);
    setError('');
    try {
      const res = await api.decideDiningRoom(room.id, {
        mode,
        ...(mode === 'host' && typeof candidateIndex === 'number' ? { candidateIndex } : {}),
      });
      if (seq === mutationSeqRef.current) {
        setRoom(res.room);
        setDecidedChosen(res.chosen);
        setDecidedNotice(
          mode === 'ai'
            ? `小呆已综合评分、神券与投票帮你拍板：「${res.chosen.restaurant.name}」`
            : `房主已直接拍板定夺：「${res.chosen.restaurant.name}」`,
        );
      }
      if (navigator.vibrate) navigator.vibrate([10, 30, 14]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '拍板失败，请稍后重试');
    } finally {
      setDecidingMode(null);
    }
  };

  const copyToClipboard = async (text: string): Promise<boolean> => {
    if (!navigator.clipboard?.writeText) return false;
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  const markCopied = () => {
    setCopied(true);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      setCopied(false);
    }, 1800);
  };

  const shareInvite = async () => {
    if (!room) return;
    setError('');
    const text = `来林小呆一起决定「${room.title}」！选餐口令：${room.code}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: room.title, text });
        return;
      }
      const ok = await copyToClipboard(text);
      if (ok) {
        markCopied();
      } else {
        setError(`当前浏览器不支持自动复制，请手动发出口令：${room.code}`);
      }
    } catch (reason) {
      if ((reason as DOMException).name === 'AbortError') return;
      const ok = await copyToClipboard(text);
      if (ok) {
        markCopied();
      } else {
        setError(`分享失败，请手动记下房间口令：${room.code}`);
      }
    }
  };

  const goBack = () => {
    setError('');
    setView('home');
  };

  const maxVotes = room ? room.candidates.reduce((m, c) => Math.max(m, c.votes), 0) : 0;
  const isTied = Boolean(room && !isVotingLocked && room.totalVotes > 0 && room.consensusIndex == null);
  const tiedIndices =
    isTied && room
      ? room.candidates.filter(c => c.votes === maxVotes).map(c => c.index)
      : [];

  const leading: DiningRoomCandidate | null = room
    ? room.consensusIndex != null
      ? (room.candidates[room.consensusIndex] ??
        room.candidates.find(c => c.index === room.consensusIndex) ??
        null)
      : isDecided
        ? decidedChosen
        : null
    : null;

  const defaultHostCandidateIndex =
    room?.myVote ??
    room?.consensusIndex ??
    tiedIndices[0] ??
    room?.candidates[0]?.index ??
    0;
  const defaultHostCandidate = room
    ? (room.candidates.find(c => c.index === defaultHostCandidateIndex) ?? room.candidates[0] ?? null)
    : null;

  const showDecidePanel = Boolean(
    room && !isVotingLocked && room.candidates.length > 0 && (isTied || room.isHost),
  );

  const handleDirectAddLeading = (
    candidate: DiningRoomCandidate,
    event: MouseEvent<HTMLButtonElement>,
  ) => {
    if (!onAddCandidate) return;
    onAddCandidate(candidate, event.currentTarget);
    onClose();
  };

  const handleOpenLeadingShop = (candidate: DiningRoomCandidate) => {
    if (!onOpenShop) return;
    onOpenShop(candidate.restaurant.id, candidate.restaurant.name);
    onClose();
  };

  const inputFocusRing =
    'focus-visible:border-orange-600 focus-visible:bg-white focus-visible:ring-2 focus-visible:ring-orange-600/30 focus-visible:outline-none';

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        {view === 'create' || view === 'join' ? (
          <button
            type="button"
            onClick={goBack}
            className="pressable inline-flex items-center gap-1.5 rounded-lg py-1 text-xs font-semibold text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>返回</span>
          </button>
        ) : (
          <span />
        )}
        <TactileButton
          type="button"
          aria-label="关闭饭搭子选餐房"
          onClick={onClose}
          className="hit-expand flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-slate-900/10 bg-white text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
        >
          <X size={16} aria-hidden="true" />
        </TactileButton>
      </div>

      <AnimatePresence mode="wait" initial={false}>
        {view === 'home' && (
          <motion.div
            key="home"
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={reduced ? { duration: 0.01 } : VIEW_TRANSITION}
            className="mt-2 space-y-5 text-center"
          >
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-orange-50 text-orange-700">
              <UsersRound size={28} aria-hidden="true" />
            </div>
            <div>
              <h2
                id="dining-room-title"
                className="display-heading text-2xl font-extrabold text-slate-900"
              >
                一个人纠结，不如一群人投票。
              </h2>
              <p className="text-pretty mt-2 text-xs leading-relaxed text-slate-600">
                生成三家候选，把口令发给饭搭子。每人只需一票，平票还能让小呆或房主一键拍板。
              </p>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <TactileButton
                type="button"
                onClick={() => setView('create')}
                className="btn-accent-primary flex min-h-[44px] items-center justify-center gap-2 rounded-2xl px-4 py-3 text-xs font-bold"
              >
                <Vote size={16} aria-hidden="true" />
                <span>发起一局选餐</span>
                <ArrowRight size={14} aria-hidden="true" />
              </TactileButton>
              <TactileButton
                type="button"
                onClick={() => setView('join')}
                className="flex min-h-[44px] items-center justify-center gap-2 rounded-2xl border border-slate-900/12 bg-white px-4 py-3 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50"
              >
                <DoorOpen size={16} aria-hidden="true" />
                <span>输入口令加入</span>
              </TactileButton>
            </div>

            <div className="flex flex-wrap justify-center gap-3 pt-1 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1">
                <Crown size={13} className="text-orange-700" aria-hidden="true" /> 发起人生成候选
              </span>
              <span className="inline-flex items-center gap-1">
                <UserRoundPlus size={13} className="text-orange-700" aria-hidden="true" /> 朋友口令加入
              </span>
              <span className="inline-flex items-center gap-1">
                <Sparkles size={13} className="text-orange-700" aria-hidden="true" /> 平票 AI 一键拍板
              </span>
            </div>
          </motion.div>
        )}

        {view === 'create' && (
          <motion.form
            key="create"
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={reduced ? { duration: 0.01 } : VIEW_TRANSITION}
            onSubmit={createRoom}
            className="mt-3 space-y-4"
          >
            <div>
              <h2 id="dining-room-title" className="display-heading text-xl font-bold text-slate-900">
                给今晚这一局起个名字
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                小呆会根据你当前的预算、口味、忌口和手头神券，挑出三家候选。
              </p>
            </div>
            <label className="block space-y-1.5 text-xs font-semibold text-slate-700">
              <span>选餐主题</span>
              <input
                value={title}
                maxLength={80}
                autoFocus
                onChange={event => setTitle(event.target.value)}
                className={`min-h-[44px] w-full rounded-xl border border-slate-900/12 bg-slate-50/70 px-3.5 py-2.5 text-base font-normal text-slate-900 placeholder:text-slate-500 sm:text-sm ${inputFocusRing}`}
              />
            </label>
            <div className="flex flex-wrap gap-2 text-xs">
              <span className="rounded-full bg-slate-100 px-3 py-1 font-medium text-slate-700 tabular-nums">
                {requirements.budget ? `预算 ¥${requirements.budget.max} 内` : '预算随意'}
              </span>
              <span className="rounded-full bg-slate-100 px-3 py-1 font-medium text-slate-700">
                {requirements.spiceLevel ? spiceLabel[requirements.spiceLevel] : '口味随意'}
              </span>
              <span className="rounded-full bg-slate-100 px-3 py-1 font-medium text-slate-700">
                {requirements.cuisines?.join(' / ') || '菜系随意'}
              </span>
            </div>
            {error && (
              <p className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
                {error}
              </p>
            )}
            <TactileButton
              type="submit"
              disabled={busy}
              className="btn-accent-primary flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-xs font-bold disabled:opacity-60"
            >
              <span>{busy ? '正在挑选三家候选…' : '生成选餐房'}</span>
              <ArrowRight size={14} aria-hidden="true" />
            </TactileButton>
          </motion.form>
        )}

        {view === 'join' && (
          <motion.form
            key="join"
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={reduced ? { duration: 0.01 } : VIEW_TRANSITION}
            onSubmit={joinRoom}
            className="mt-3 space-y-4"
          >
            <div>
              <h2 id="dining-room-title" className="display-heading text-xl font-bold text-slate-900">
                输入饭搭子发来的口令
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                口令由 6 位字母与数字组成，不区分大小写。
              </p>
            </div>
            <label className="block space-y-1.5 text-xs font-semibold text-slate-700">
              <span>选餐口令</span>
              <input
                value={code}
                maxLength={6}
                autoFocus
                autoComplete="off"
                placeholder="例如 AB3K9P"
                onChange={event =>
                  setCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))
                }
                className={`min-h-[48px] w-full rounded-xl border border-slate-900/12 bg-slate-50/70 px-4 py-3 text-center text-lg font-bold tracking-[0.25em] text-slate-900 placeholder:text-slate-500 uppercase tabular-nums ${inputFocusRing}`}
              />
            </label>
            {error && (
              <p className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
                {error}
              </p>
            )}
            <TactileButton
              type="submit"
              disabled={busy || code.length < 6}
              className={`flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-xs font-bold transition-colors ${
                busy || code.length < 6 ? 'bg-[#EFECE6] text-slate-500' : 'btn-ink-warm'
              }`}
            >
              <span>{busy ? '正在加入…' : '进入选餐房'}</span>
              <ArrowRight size={14} aria-hidden="true" />
            </TactileButton>
          </motion.form>
        )}

        {view === 'room' && room && (
          <motion.div
            key="room"
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={reduced ? { duration: 0.01 } : VIEW_TRANSITION}
            className="mt-2 space-y-4"
          >
            <header className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="dining-room-title"
                    className="display-heading text-xl font-bold text-slate-900"
                  >
                    {room.title}
                  </h2>
                  {isDecided ? (
                    <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 ring-1 ring-emerald-200">
                      已拍板定夺
                    </span>
                  ) : isExpired ? (
                    <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-900 ring-1 ring-amber-200">
                      已过期
                    </span>
                  ) : isClosed ? (
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold text-slate-700">
                      已关闭
                    </span>
                  ) : null}
                </div>
                <p className="text-xs text-slate-600 tabular-nums">
                  {room.participants.length} 位饭搭子 · {room.totalVotes} 人已投票
                </p>
              </div>
              <TactileButton
                type="button"
                onClick={shareInvite}
                className="btn-ink-warm inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold tabular-nums"
              >
                <Copy size={13} aria-hidden="true" />
                <span>{copied ? '邀请已复制' : `口令 ${room.code}`}</span>
              </TactileButton>
            </header>

            {/* 房间已结束/已定夺/已过期明确状态横幅 */}
            {isVotingLocked && (
              <div
                role="status"
                aria-live="polite"
                className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-3.5 py-2.5 text-xs ${
                  isDecided
                    ? 'border-emerald-200 bg-emerald-50/90 text-emerald-950'
                    : isExpired
                      ? 'border-amber-200 bg-amber-50/90 text-amber-950'
                      : 'border-slate-200 bg-slate-100/90 text-slate-800'
                }`}
              >
                <span className="inline-flex items-center gap-2 font-semibold">
                  {isDecided ? (
                    <CheckCircle2 size={15} aria-hidden="true" className="shrink-0 text-emerald-700" />
                  ) : (
                    <AlertTriangle size={15} aria-hidden="true" className="shrink-0 text-amber-700" />
                  )}
                  <span>
                    {isDecided
                      ? decidedNotice || '本局已完成拍板定夺，投票已锁定，可以直接下单或进店加购。'
                      : isExpired
                        ? '这个选餐房已超过有效期，投票已禁用。你可以重新发起新一局。'
                        : '该选餐房已关闭，投票已暂停。'}
                  </span>
                </span>
                {(isExpired || isClosed) && (
                  <button
                    type="button"
                    onClick={() => {
                      setRoom(null);
                      setDecidedChosen(null);
                      setDecidedNotice('');
                      setView('create');
                    }}
                    className="btn-ink-warm pressable shrink-0 rounded-full px-3 py-1 text-[11px] font-bold"
                  >
                    重新发起一局
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-2" aria-label="参与成员">
              {room.participants.map(participant => (
                <span
                  key={participant.id}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${
                    participant.hasVoted
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-slate-900/10 bg-slate-50 text-slate-700'
                  }`}
                >
                  <b className="font-semibold">
                    {participant.name}
                    {participant.isHost ? ' · 发起人' : ''}
                  </b>
                  <small>{participant.hasVoted ? '已投' : '思考中'}</small>
                </span>
              ))}
            </div>

            {!isVotingLocked && (
              <p className="text-xs text-slate-600">
                {isTied
                  ? '目前出现平票啦！大家可以改票，也可以直接点击下方「AI 帮我们拍板」或由房主定夺。'
                  : room.myVote == null
                    ? '选一家你最想吃的，之后也可以改票。'
                    : '你的选择已经记下，票数每 4 秒自动更新。'}
              </p>
            )}

            <div className="grid gap-3 sm:grid-cols-3">
              {room.candidates.map(candidate => {
                const selected = room.myVote === candidate.index;
                const winner =
                  room.consensusIndex === candidate.index ||
                  (isDecided && decidedChosen?.index === candidate.index);
                const isInTie = tiedIndices.includes(candidate.index);
                const priceInfo = resolveCandidatePricing(candidate);
                const isRealShop =
                  candidate.dataStatus === 'synced' ||
                  candidate.restaurant.sourceType === 'live_real';

                return (
                  <article
                    key={candidate.index}
                    className={`flex flex-col justify-between rounded-[22px] border p-3.5 transition-[background-color,border-color,color,transform] ${
                      winner && isDecided
                        ? 'border-orange-400 bg-orange-50/45 shadow-xs ring-1 ring-orange-200/80'
                        : selected
                          ? 'border-orange-500 bg-orange-50/40 shadow-xs ring-1 ring-orange-200/70'
                          : 'border-slate-900/[0.08] bg-white'
                    }`}
                  >
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-slate-600 tabular-nums">
                            {String(candidate.index + 1).padStart(2, '0')}
                          </span>
                          {isRealShop && (
                            <span className="rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 ring-1 ring-emerald-200/70">
                              真店
                            </span>
                          )}
                        </div>
                        {winner && (isDecided || candidate.votes > 0) ? (
                          <b className="inline-flex items-center gap-1 rounded-full bg-orange-100 px-2 py-0.5 text-[11px] font-semibold text-orange-700">
                            <Crown size={11} aria-hidden="true" />
                            <span>{isDecided ? '已胜出' : '领先'}</span>
                          </b>
                        ) : isInTie ? (
                          <b className="inline-flex items-center rounded-full bg-orange-50 px-2 py-0.5 text-[11px] font-semibold text-orange-800 ring-1 ring-orange-200/80">
                            平票中
                          </b>
                        ) : null}
                      </div>

                      <h3 className="mt-1.5 line-clamp-1 text-sm font-bold text-slate-900">
                        {candidate.restaurant.name}
                      </h3>
                      <p className="truncate text-xs text-slate-600">
                        {candidate.restaurant.categories.slice(0, 2).join(' · ')}
                      </p>

                      {/* 真实神券立减 / 立省标签 */}
                      {priceInfo.couponDiscount > 0 ? (
                        <div className="mt-2 flex flex-wrap items-center gap-1">
                          <span
                            title={priceInfo.appliedCouponTitle || '可用美团神券'}
                            className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-orange-600 to-rose-600 px-2 py-0.5 text-[10px] font-extrabold text-white tabular-nums"
                          >
                            <TicketPercent size={10} aria-hidden="true" />
                            <span>
                              神券立减 ¥{formatMoney(priceInfo.couponDiscount)}
                            </span>
                          </span>
                          {priceInfo.totalSavings > priceInfo.couponDiscount + 0.01 && (
                            <span className="rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-700 ring-1 ring-rose-200/80 tabular-nums">
                              共省 ¥{formatMoney(priceInfo.totalSavings)}
                            </span>
                          )}
                        </div>
                      ) : priceInfo.totalSavings > 0 ? (
                        <div className="mt-2">
                          <span className="inline-flex items-center rounded-full bg-orange-50 px-2 py-0.5 text-[10px] font-bold text-orange-800 ring-1 ring-orange-200/70 tabular-nums">
                            立省 ¥{formatMoney(priceInfo.totalSavings)}
                          </span>
                        </div>
                      ) : null}

                      <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-slate-600 tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Star
                            size={12}
                            className="text-amber-500"
                            fill="currentColor"
                            aria-hidden="true"
                          />
                          {candidate.restaurant.rating}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Clock3 size={12} aria-hidden="true" />
                          {candidate.estimatedDeliveryTime}分
                        </span>
                        <span className="inline-flex items-baseline gap-1">
                          {priceInfo.couponDiscount > 0 && (
                            <span className="text-[10px] font-bold text-orange-700">券后</span>
                          )}
                          <b
                            className={`font-extrabold ${
                              priceInfo.couponDiscount > 0 ? 'text-orange-700' : 'text-slate-900'
                            }`}
                          >
                            ¥{formatMoney(priceInfo.finalPrice)}
                          </b>
                          {priceInfo.originalTotal > priceInfo.finalPrice + 0.01 && (
                            <del className="text-[10px] text-slate-500">
                              ¥{formatMoney(priceInfo.originalTotal)}
                            </del>
                          )}
                        </span>
                      </div>

                      <small className="mt-2 block line-clamp-2 text-xs text-slate-600">
                        {candidate.comboSummary ||
                          candidate.menuItems.map(item => item.name).join('、')}
                      </small>
                    </div>

                    <div className="mt-3 space-y-1.5">
                      <TactileButton
                        type="button"
                        disabled={busy || Boolean(decidingMode) || isVotingLocked}
                        aria-pressed={selected}
                        onClick={() => vote(candidate.index)}
                        className={`flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${
                          selected
                            ? 'btn-ink-warm'
                            : 'border border-slate-900/10 bg-[#FAF7F2] text-slate-800 hover:border-orange-200 hover:bg-orange-50/70'
                        }`}
                      >
                        {selected ? (
                          <CheckCircle2 size={14} aria-hidden="true" />
                        ) : (
                          <Vote size={14} aria-hidden="true" />
                        )}
                        <span>
                          {isVotingLocked
                            ? selected
                              ? `已投此家 · ${candidate.votes} 票`
                              : `投票已结束 · ${candidate.votes} 票`
                            : selected
                              ? `我的选择 · ${candidate.votes} 票`
                              : `投给它 · ${candidate.votes} 票`}
                        </span>
                      </TactileButton>

                      {/* 房主视角在开放态下可直接钦定任意一家 */}
                      {room.isHost && !isVotingLocked && (
                        <button
                          type="button"
                          disabled={busy || Boolean(decidingMode)}
                          onClick={() => void decideRoom('host', candidate.index)}
                          className="pressable inline-flex min-h-[30px] w-full items-center justify-center gap-1 rounded-lg border border-orange-200/80 bg-orange-50/70 px-2 py-1 text-[11px] font-bold text-orange-800 transition-colors hover:bg-orange-100 disabled:opacity-50"
                        >
                          <Gavel size={11} aria-hidden="true" />
                          <span>房主定这家</span>
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>

            {error && (
              <p className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
                {error}
              </p>
            )}

            {/* 平票解围 / 房主提前拍板横幅 */}
            {showDecidePanel && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[22px] border border-orange-200/80 bg-gradient-to-r from-orange-50/90 via-amber-50/55 to-white p-3.5">
                <div className="min-w-0 flex-1">
                  <small className="inline-flex items-center gap-1 text-xs font-extrabold text-orange-800">
                    <Sparkles size={12} aria-hidden="true" />
                    <span>{isTied ? '平票解围 · 别再纠结了' : '房主快捷拍板'}</span>
                  </small>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {isTied
                      ? '票数打平，让小呆综合评分与神券一键拍板，或由房主直接定夺。'
                      : '不想等全员投完？可以直接让 AI 拍板，或房主提前敲定胜出门店。'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <TactileButton
                    type="button"
                    disabled={busy || Boolean(decidingMode)}
                    onClick={() => void decideRoom('ai')}
                    className="btn-accent-primary inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold text-white transition-[background,opacity,box-shadow] disabled:opacity-60"
                  >
                    {decidingMode === 'ai' ? (
                      <Loader2
                        size={13}
                        aria-hidden="true"
                        className={reduced ? '' : 'motion-safe:animate-spin'}
                      />
                    ) : (
                      <Sparkles size={13} aria-hidden="true" />
                    )}
                    <span>AI 帮我们拍板</span>
                  </TactileButton>

                  {room.isHost && defaultHostCandidate && (
                    <TactileButton
                      type="button"
                      disabled={busy || Boolean(decidingMode)}
                      onClick={() => void decideRoom('host', defaultHostCandidate.index)}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-slate-900/15 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-900 transition-colors hover:border-orange-300 hover:bg-orange-50 hover:text-orange-800 disabled:opacity-60"
                    >
                      {decidingMode === 'host' ? (
                        <Loader2
                          size={13}
                          aria-hidden="true"
                          className={reduced ? '' : 'motion-safe:animate-spin'}
                        />
                      ) : (
                        <Gavel size={13} aria-hidden="true" />
                      )}
                      <span className="max-w-[140px] truncate">
                        房主直接定夺
                        {room.myVote != null ? `（#${defaultHostCandidate.index + 1}）` : ''}
                      </span>
                    </TactileButton>
                  )}
                </div>
              </div>
            )}

            {/* 胜出 / 领先候选：支持直接加购、进店看全菜单与带回点餐 */}
            {leading && (() => {
              const leadingPrice = resolveCandidatePricing(leading);
              const isMulti = leading.menuItems.length > 1;
              const needsSpec =
                !isMulti && leading.menuItems[0] && itemNeedsSpec(leading.menuItems[0]);

              return (
                <div className="space-y-3 rounded-[22px] border border-orange-200/80 bg-gradient-to-r from-orange-50/90 via-amber-50/60 to-white p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5">
                      <Crown
                        size={18}
                        className="mt-0.5 shrink-0 text-orange-700"
                        aria-hidden="true"
                      />
                      <div>
                        <small className="block text-xs font-bold text-orange-700">
                          {isDecided ? '本局最终胜出' : '当前投票领先'}
                        </small>
                        <strong className="text-sm font-extrabold text-slate-900">
                          {isDecided
                            ? `就吃「${leading.restaurant.name}」啦！`
                            : `现在大家更想吃「${leading.restaurant.name}」`}
                        </strong>
                        <p className="mt-0.5 text-xs text-slate-600">
                          {leading.menuItems.map(item => item.name).join(' + ')}
                        </p>
                      </div>
                    </div>

                    <div className="text-right tabular-nums">
                      <span className="block text-[11px] font-bold text-orange-700">
                        {leadingPrice.couponDiscount > 0 ? '券后约' : '预计到手'}
                      </span>
                      <strong className="text-lg leading-none font-black text-orange-700">
                        ¥{formatMoney(leadingPrice.finalPrice)}
                      </strong>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => onPick(leading)}
                      className="pressable inline-flex min-h-[36px] items-center gap-1 rounded-full border border-slate-900/12 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
                    >
                      <span>带回对话细看</span>
                      <ArrowRight size={13} aria-hidden="true" />
                    </button>

                    {onOpenShop && (
                      <TactileButton
                        type="button"
                        onClick={() => handleOpenLeadingShop(leading)}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-orange-200 bg-orange-50 px-3.5 py-1.5 text-xs font-bold text-orange-800 transition-colors hover:bg-orange-100"
                      >
                        <Store size={13} aria-hidden="true" />
                        <span>进店看全菜单</span>
                      </TactileButton>
                    )}

                    {onAddCandidate && (
                      <TactileButton
                        type="button"
                        onClick={event => handleDirectAddLeading(leading, event)}
                        className="btn-accent-primary inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-bold text-white"
                      >
                        <ShoppingBag size={13} aria-hidden="true" />
                        <span>
                          {isMulti ? '一键整套加购' : needsSpec ? '选规格加购' : '直接加购'}
                        </span>
                      </TactileButton>
                    )}
                  </div>
                </div>
              );
            })()}

            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-900/[0.08] pt-3 text-xs text-slate-600">
              <button
                type="button"
                onClick={shareInvite}
                className="pressable inline-flex items-center gap-1.5 rounded-lg py-1 font-semibold text-slate-700 hover:text-slate-900"
              >
                <Share2 size={14} aria-hidden="true" />
                <span>邀请更多饭搭子</span>
              </button>
              <span className="tabular-nums">
                {isExpired
                  ? '该选餐房已过有效期'
                  : `房间将在 ${new Date(room.expiresAt).toLocaleTimeString('zh-CN', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })} 前有效`}
              </span>
            </footer>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
