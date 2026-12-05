import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
  type PanInfo,
} from 'motion/react';
import {
  CircleHelp,
  Link2,
  LogOut,
  MapPin,
  MessageCircle,
  Pin,
  Search,
  Store,
  Trash2,
  X,
} from 'lucide-react';
import type { ConversationSummary, UserProfile } from '../types';
import { formatConversationTime } from './constants';
import { BrandLogoMark } from './illustrations';
import {
  DiningSquadIcon,
  HistoryBubbleIcon,
  MeituanBagIcon,
  NewChatSparkIcon,
  OrderBowlSparkIcon,
  SavedHeartBoxIcon,
  TastePassportIcon,
  type NavIconProps,
} from './NavIcons';
import { EXPO_OUT, SHEET_TRANSITION, SPRING_SMOOTH, SPRING_SNAPPY } from './motion';
import {
  EmptyState,
  TactileButton,
  lockBodyScroll,
  unlockBodyScroll,
  useEscapeStack,
  useFocusTrap,
  useHasHover,
} from './primitives';

const PINNED_CONVS_STORAGE_KEY = 'linxiaodai:pinned-convs';

function loadPinnedConversationIds(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_CONVS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : [];
  } catch {
    return [];
  }
}

function savePinnedConversationIds(ids: string[]) {
  try {
    localStorage.setItem(PINNED_CONVS_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // ignore storage errors
  }
}

export type MainView = 'chat' | 'marketplace' | 'taste' | 'saved';

interface SidebarProps {
  user: UserProfile;
  activeView: MainView;
  onChangeView: (view: MainView) => void;
  conversations: ConversationSummary[];
  activeConversationId: string | null;
  savedCount: number;
  deliveryAddress: string;
  meituanLoggedIn?: boolean;
  onSelectConversation: (id: string) => void;
  onDeleteConversation?: (id: string) => void;
  onNewConversation: () => void;
  onOpenDiningRoom: () => void;
  onOpenAddress: () => void;
  onOpenMeituanBridge: () => void;
  onOpenGuide?: () => void;
  onLogout: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  user,
  activeView,
  onChangeView,
  conversations,
  activeConversationId,
  savedCount,
  deliveryAddress,
  meituanLoggedIn,
  onSelectConversation,
  onDeleteConversation,
  onNewConversation,
  onOpenDiningRoom,
  onOpenAddress,
  onOpenMeituanBridge,
  onOpenGuide,
  onLogout,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [pinnedIds, setPinnedIds] = useState<string[]>(() => loadPinnedConversationIds());
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const confirmDeleteTimerRef = useRef<number | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const historyPopoverRef = useRef<HTMLElement>(null);
  const accountPopoverRef = useRef<HTMLElement>(null);
  const mobileDrawerRef = useRef<HTMLElement>(null);
  const hasHover = useHasHover();
  const reduced = useReducedMotion();
  const dragX = useMotionValue<number>(0);
  const backdropOpacity = useTransform(dragX, raw => {
    const n = typeof raw === 'number' ? raw : Number.parseFloat(String(raw));
    if (!Number.isFinite(n)) return 1;
    return Math.min(1, Math.max(0.18, 1 + (Math.min(0, n) / 260) * 0.82));
  });

  const closeHistoryPopover = useCallback(() => setHistoryOpen(false), []);
  const closeAccountPopover = useCallback(() => setAccountOpen(false), []);

  useFocusTrap(mobileDrawerRef, mobileOpen);
  useEscapeStack(mobileOpen, onCloseMobile);

  useFocusTrap(historyPopoverRef, historyOpen);
  useEscapeStack(historyOpen, closeHistoryPopover);

  useFocusTrap(accountPopoverRef, accountOpen);
  useEscapeStack(accountOpen, closeAccountPopover);

  useEffect(() => {
    if (!mobileOpen) return;
    dragX.set(0);
    lockBodyScroll();
    return () => {
      unlockBodyScroll();
    };
  }, [mobileOpen, dragX]);

  useEffect(() => {
    if (!historyOpen && !mobileOpen) {
      setConfirmDeleteId(null);
      if (confirmDeleteTimerRef.current) {
        window.clearTimeout(confirmDeleteTimerRef.current);
        confirmDeleteTimerRef.current = null;
      }
    }
  }, [historyOpen, mobileOpen]);

  useEffect(() => {
    return () => {
      if (confirmDeleteTimerRef.current) {
        window.clearTimeout(confirmDeleteTimerRef.current);
      }
    };
  }, []);

  const togglePinConversation = useCallback((id: string) => {
    setPinnedIds(prev => {
      const exists = prev.includes(id);
      const next = exists ? prev.filter(item => item !== id) : [id, ...prev];
      savePinnedConversationIds(next);
      return next;
    });
  }, []);

  const requestDeleteConfirm = useCallback((id: string) => {
    if (confirmDeleteTimerRef.current) {
      window.clearTimeout(confirmDeleteTimerRef.current);
    }
    setConfirmDeleteId(id);
    confirmDeleteTimerRef.current = window.setTimeout(() => {
      setConfirmDeleteId(prev => (prev === id ? null : prev));
      confirmDeleteTimerRef.current = null;
    }, 3000);
  }, []);

  const cancelDeleteConfirm = useCallback(() => {
    if (confirmDeleteTimerRef.current) {
      window.clearTimeout(confirmDeleteTimerRef.current);
      confirmDeleteTimerRef.current = null;
    }
    setConfirmDeleteId(null);
  }, []);

  const confirmDeleteConversation = useCallback(
    (id: string) => {
      if (confirmDeleteTimerRef.current) {
        window.clearTimeout(confirmDeleteTimerRef.current);
        confirmDeleteTimerRef.current = null;
      }
      setConfirmDeleteId(null);
      setPinnedIds(prev => {
        if (!prev.includes(id)) return prev;
        const next = prev.filter(item => item !== id);
        savePinnedConversationIds(next);
        return next;
      });
      onDeleteConversation?.(id);
    },
    [onDeleteConversation],
  );

  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);

  const filteredConversations = useMemo(() => {
    const query = historySearch.trim().toLowerCase();
    const matched = query
      ? conversations.filter(conv => conv.title.toLowerCase().includes(query))
      : conversations;

    return [...matched].sort((a, b) => {
      const aPinned = pinnedSet.has(a.id);
      const bPinned = pinnedSet.has(b.id);
      if (aPinned && !bPinned) return -1;
      if (!aPinned && bPinned) return 1;
      if (aPinned && bPinned) {
        return pinnedIds.indexOf(a.id) - pinnedIds.indexOf(b.id);
      }
      return 0;
    });
  }, [conversations, historySearch, pinnedIds, pinnedSet]);

  const handleMobileDragEnd = (_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (info.offset.x < -80 || info.velocity.x < -420) {
      onCloseMobile();
    }
  };

  useEffect(() => {
    if (!historyOpen && !accountOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!railRef.current?.contains(event.target as Node)) {
        setHistoryOpen(false);
        setAccountOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [historyOpen, accountOpen]);

  const navItems: Array<{
    key: MainView;
    label: string;
    fullLabel: string;
    icon: (props: NavIconProps) => React.JSX.Element;
    badge?: number;
    dotColor?: string;
  }> = [
    { key: 'chat', label: '点餐', fullLabel: 'AI 对话点餐', icon: OrderBowlSparkIcon },
    {
      key: 'marketplace',
      label: '美团',
      fullLabel: '美团外卖逛店',
      icon: MeituanBagIcon,
      dotColor: meituanLoggedIn ? 'bg-emerald-500' : 'bg-orange-500',
    },
    { key: 'taste', label: '档案', fullLabel: '我的口味档案', icon: TastePassportIcon },
    { key: 'saved', label: '收藏', fullLabel: '心动收藏夹', icon: SavedHeartBoxIcon, badge: savedCount },
  ];

  const renderHistorySearchInput = (inputId: string) => (
    <div className="relative mb-2.5">
      <Search
        size={13}
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-500"
      />
      <label htmlFor={inputId} className="sr-only">
        搜索历史对话标题
      </label>
      <input
        id={inputId}
        type="text"
        value={historySearch}
        onChange={event => setHistorySearch(event.target.value)}
        placeholder="搜索历史对话…"
        className="min-h-[34px] w-full rounded-xl border border-slate-900/10 bg-[#FAF7F2]/90 py-1.5 pr-8 pl-8 text-xs text-slate-800 placeholder:text-slate-500 transition-[border-color,background-color] focus:border-orange-300 focus:bg-white focus:outline-none"
      />
      {historySearch && (
        <button
          type="button"
          aria-label="清空搜索关键词"
          onClick={() => setHistorySearch('')}
          className="hit-expand pressable absolute top-1/2 right-2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
        >
          <X size={11} aria-hidden="true" />
        </button>
      )}
    </div>
  );

  const renderConversationRow = (
    conversation: ConversationSummary,
    variant: 'desktop' | 'mobile',
  ) => {
    const active = activeView === 'chat' && conversation.id === activeConversationId;
    const isPinned = pinnedSet.has(conversation.id);
    const isConfirmingDelete = confirmDeleteId === conversation.id;

    return (
      <motion.div
        key={conversation.id}
        initial={reduced ? false : { opacity: 0, height: 0 }}
        animate={{ opacity: 1, height: 'auto' }}
        exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
        transition={
          reduced
            ? { duration: 0.01 }
            : {
                height: { duration: 0.2, ease: EXPO_OUT },
                opacity: { duration: 0.15, ease: EXPO_OUT },
              }
        }
        className="overflow-hidden"
      >
        <div className="pb-1">
          {isConfirmingDelete ? (
            <div
              role="alert"
              className={`flex items-center justify-between gap-2 border border-red-200/90 bg-red-50/90 px-3 py-2 text-xs text-red-900 ${
                variant === 'desktop' ? 'rounded-2xl' : 'rounded-xl'
              }`}
            >
              <span className="truncate font-semibold">确认删除？</span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => confirmDeleteConversation(conversation.id)}
                  className="pressable rounded-full bg-red-700 px-2.5 py-1 text-[11px] font-bold whitespace-nowrap text-white transition-colors hover:bg-red-800"
                >
                  确定
                </button>
                <button
                  type="button"
                  onClick={cancelDeleteConfirm}
                  className="pressable rounded-full border border-red-200 bg-white px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap text-slate-700 transition-colors hover:bg-slate-50"
                >
                  取消
                </button>
              </div>
            </div>
          ) : (
            <div
              className={`group flex items-center gap-1 pr-1.5 transition-colors ${
                variant === 'desktop' ? 'rounded-2xl' : 'rounded-xl'
              } ${
                active
                  ? 'bg-orange-50 text-orange-950 ring-1 ring-orange-200/80'
                  : isPinned
                    ? 'bg-[#FFFBF6] text-slate-800 ring-1 ring-orange-200/55 hover:bg-orange-50/70'
                    : variant === 'desktop'
                      ? 'text-slate-700 hover:bg-slate-100/80 hover:text-slate-900'
                      : 'text-slate-700 hover:bg-white'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  onSelectConversation(conversation.id);
                  onChangeView('chat');
                  if (variant === 'desktop') {
                    setHistoryOpen(false);
                  } else {
                    onCloseMobile();
                  }
                }}
                className={`pressable flex min-w-0 flex-1 items-start text-left ${
                  variant === 'desktop' ? 'gap-2.5 px-3 py-2.5' : 'gap-2 px-2.5 py-2 text-xs'
                }`}
              >
                <MessageCircle
                  size={14}
                  aria-hidden="true"
                  className={`mt-0.5 shrink-0 ${
                    active || isPinned ? 'text-orange-700' : 'text-slate-500'
                  }`}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <strong className="block truncate text-xs font-semibold text-slate-900">
                      {conversation.title}
                    </strong>
                    {isPinned && (
                      <span className="shrink-0 rounded-full bg-orange-100/90 px-1.5 py-[1px] text-[10px] font-bold text-orange-800">
                        置顶
                      </span>
                    )}
                  </span>
                  <small className="block text-xs text-slate-600 tabular-nums">
                    {formatConversationTime(conversation.updatedAt)}
                  </small>
                </span>
              </button>

              <button
                type="button"
                aria-label={
                  isPinned ? `取消置顶对话：${conversation.title}` : `置顶对话：${conversation.title}`
                }
                aria-pressed={isPinned}
                title={isPinned ? '取消置顶' : '置顶对话'}
                onClick={() => togglePinConversation(conversation.id)}
                className={`hit-expand pressable flex shrink-0 items-center justify-center rounded-xl transition-[background-color,color,opacity] ${
                  variant === 'desktop' ? 'h-7 w-7' : 'h-8 w-8'
                } ${
                  isPinned
                    ? 'bg-orange-100/80 text-orange-700 opacity-100 hover:bg-orange-200/80'
                    : 'text-slate-500 opacity-100 hover:bg-orange-50 hover:text-orange-700 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 sm:focus:opacity-100'
                }`}
              >
                <Pin
                  size={variant === 'desktop' ? 12 : 13}
                  aria-hidden="true"
                  fill={isPinned ? 'currentColor' : 'none'}
                />
              </button>

              {onDeleteConversation && (
                <button
                  type="button"
                  aria-label={`删除对话：${conversation.title}`}
                  title="删除该对话"
                  onClick={() => requestDeleteConfirm(conversation.id)}
                  className={`hit-expand pressable flex shrink-0 items-center justify-center rounded-xl text-slate-600 opacity-100 transition-[background-color,color,opacity] hover:bg-red-50 hover:text-red-700 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 sm:focus:opacity-100 ${
                    variant === 'desktop' ? 'h-7 w-7' : 'h-8 w-8'
                  }`}
                >
                  <Trash2 size={variant === 'desktop' ? 13 : 14} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>
      </motion.div>
    );
  };

  return (
    <>
      {/* Desktop: Floating Translucent Spatial Dock Rail */}
      <div
        ref={railRef}
        className="relative z-40 hidden shrink-0 py-3 pl-3 lg:flex"
      >
        <aside
          aria-label="主导航轨"
          className="glass-rail flex h-full w-[76px] flex-col items-center justify-between rounded-[28px] py-3.5"
        >
          {/* Top Brand + New Chat */}
          <div className="flex flex-col items-center gap-2.5">
            <button
              type="button"
              title="林小呆 · 返回对话首页"
              onClick={() => {
                onChangeView('chat');
                setHistoryOpen(false);
                setAccountOpen(false);
              }}
              className="pressable group flex flex-col items-center gap-1.5 rounded-2xl p-1 focus-visible:outline-2 focus-visible:outline-orange-600"
            >
              <BrandLogoMark size={44} />
              <span className="text-[11px] font-extrabold tracking-tight text-slate-800">
                林小呆
              </span>
            </button>

            <TactileButton
              type="button"
              title="开启新对话"
              aria-label="开启新对话"
              onClick={() => {
                onNewConversation();
                onChangeView('chat');
                setHistoryOpen(false);
              }}
              className="group flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-b from-orange-50/95 to-amber-50/85 text-orange-700 shadow-2xs ring-1 ring-orange-200/85 transition-colors hover:from-orange-600 hover:to-amber-600 hover:text-white hover:ring-orange-500"
            >
              <NewChatSparkIcon size={19} />
            </TactileButton>
          </div>

          {/* Center Main Views */}
          <nav
            data-tour="sidebar-nav"
            className="flex flex-col items-center gap-1.5"
            aria-label="功能导航"
          >
            {navItems.map(item => {
              const Icon = item.icon;
              const active = activeView === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  title={item.fullLabel}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    onChangeView(item.key);
                    setHistoryOpen(false);
                    setAccountOpen(false);
                  }}
                  className={`pressable group relative flex h-13 w-14 flex-col items-center justify-center gap-1 rounded-2xl transition-colors ${
                    active
                      ? 'text-orange-700'
                      : 'text-slate-600 hover:bg-orange-50/55 hover:text-slate-900'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="rail-active-pill"
                      transition={SPRING_SNAPPY}
                      className="absolute inset-0 -z-10 rounded-2xl bg-gradient-to-b from-orange-50 to-amber-50/90 shadow-xs ring-1 ring-orange-200/80"
                    />
                  )}
                  <span className="relative">
                    <Icon
                      size={20}
                      active={active}
                      className={hasHover ? 'transition-transform duration-150 group-hover:scale-105' : ''}
                    />
                    {item.dotColor && (
                      <span
                        aria-hidden="true"
                        className={`absolute -top-0.5 -right-1 h-2 w-2 rounded-full ring-2 ring-white ${item.dotColor}`}
                      />
                    )}
                  </span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span className="absolute top-0.5 right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-orange-600 px-1 text-[10px] leading-none font-bold text-white shadow-2xs ring-2 ring-white tabular-nums">
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                  <span className="text-[11px] font-semibold leading-none">{item.label}</span>
                </button>
              );
            })}

            <div className="my-1 h-px w-8 bg-slate-900/[0.08]" aria-hidden="true" />

            {/* Expandable Conversation History trigger */}
            <button
              type="button"
              title="历史对话"
              aria-expanded={historyOpen}
              onClick={() => {
                setAccountOpen(false);
                setHistoryOpen(v => !v);
              }}
              className={`pressable group relative flex h-12 w-14 flex-col items-center justify-center gap-1 rounded-2xl transition-colors ${
                historyOpen
                  ? 'bg-orange-50 text-orange-700 shadow-2xs ring-1 ring-orange-200/80'
                  : 'text-slate-600 hover:bg-orange-50/55 hover:text-slate-900'
              }`}
            >
              <HistoryBubbleIcon
                size={20}
                active={historyOpen}
                className={hasHover ? 'transition-transform duration-150 group-hover:scale-105' : ''}
              />
              {conversations.length > 0 && !historyOpen && (
                <span className="absolute top-0.5 right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-slate-200/95 px-1 text-[10px] leading-none font-bold text-slate-700 ring-2 ring-white tabular-nums">
                  {conversations.length > 99 ? '99+' : conversations.length}
                </span>
              )}
              <span className="text-[11px] font-semibold leading-none">历史</span>
            </button>

            {/* Group Dining Room trigger — unified warm terracotta/amber palette */}
            <button
              type="button"
              title="和饭搭子投票选餐"
              onClick={() => {
                setHistoryOpen(false);
                setAccountOpen(false);
                onOpenDiningRoom();
              }}
              className="pressable group relative flex h-12 w-14 flex-col items-center justify-center gap-1 rounded-2xl text-slate-600 transition-colors hover:bg-amber-50/80 hover:text-orange-700"
            >
              <span className="relative">
                <DiningSquadIcon
                  size={20}
                  className={`text-amber-700 group-hover:text-orange-700 ${hasHover ? 'transition-transform duration-150 group-hover:scale-105' : ''}`}
                />
              </span>
              <span className="text-[11px] font-semibold leading-none">饭局</span>
            </button>
          </nav>

          {/* Bottom User Avatar Pill */}
          <button
            type="button"
            title={`${user.name} · 账户与设置`}
            aria-label="账号与快捷设置"
            aria-expanded={accountOpen}
            onClick={() => {
              setHistoryOpen(false);
              setAccountOpen(v => !v);
            }}
            className={`pressable flex h-10 w-10 items-center justify-center rounded-full text-xs font-extrabold transition-[background-color,border-color,color,box-shadow] ${
              accountOpen
                ? 'bg-orange-600 text-white ring-4 ring-orange-100'
                : 'bg-gradient-to-br from-[#3D332D] to-[#241E1B] text-[#FAF7F2] shadow-xs ring-2 ring-orange-100/80 hover:from-orange-600 hover:to-amber-600'
            }`}
          >
            {user.name.slice(0, 1)}
          </button>
        </aside>

        {/* Floating Expandable History Popover (origin-aware from left rail) */}
        <AnimatePresence>
          {historyOpen && (
            <motion.section
              ref={historyPopoverRef}
              role="dialog"
              aria-label="历史对话列表"
              tabIndex={-1}
              initial={{ opacity: 0, x: -10, scale: 0.96 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: -8, scale: 0.97 }}
              transition={SPRING_SMOOTH}
              style={{ transformOrigin: 'left center' }}
              className="card-floating absolute top-3 bottom-3 left-[96px] z-50 flex w-[300px] flex-col overflow-hidden rounded-[28px] bg-white/95 p-4 backdrop-blur-2xl outline-none"
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="display-heading text-base font-bold text-slate-900">最近对话</h2>
                <button
                  type="button"
                  aria-label="关闭历史对话"
                  onClick={() => setHistoryOpen(false)}
                  className="hit-expand pressable flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>

              <TactileButton
                type="button"
                onClick={() => {
                  onNewConversation();
                  onChangeView('chat');
                  setHistoryOpen(false);
                }}
                className="mb-2.5 flex min-h-[40px] w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-orange-50 to-amber-50 py-2.5 text-xs font-bold text-orange-800 ring-1 ring-orange-200/80 transition-colors hover:from-orange-600 hover:to-amber-600 hover:text-white"
              >
                <NewChatSparkIcon size={16} />
                <span>开启新对话</span>
              </TactileButton>

              {conversations.length > 0 && renderHistorySearchInput('desktop-history-search')}

              <div className="flex-1 overflow-y-auto overscroll-contain pr-0.5">
                {filteredConversations.length ? (
                  <AnimatePresence initial={false}>
                    {filteredConversations.map(conversation =>
                      renderConversationRow(conversation, 'desktop'),
                    )}
                  </AnimatePresence>
                ) : historySearch.trim() ? (
                  <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-900/12 bg-[#FAF7F2]/75 px-4 py-6 text-center text-xs text-slate-600">
                    <p className="font-semibold text-slate-800">
                      没找到包含「{historySearch.trim()}」的对话
                    </p>
                    <button
                      type="button"
                      onClick={() => setHistorySearch('')}
                      className="pressable mt-2.5 rounded-full border border-orange-200 bg-orange-50 px-3 py-1 text-[11px] font-bold text-orange-800 hover:bg-orange-100"
                    >
                      清空搜索
                    </button>
                  </div>
                ) : (
                  <EmptyState title="还没有历史对话" description="说出今天想吃什么，记录会留在这里。" />
                )}
              </div>
            </motion.section>
          )}
        </AnimatePresence>

        {/* Floating Account Popover */}
        <AnimatePresence>
          {accountOpen && (
            <motion.section
              ref={accountPopoverRef}
              role="dialog"
              aria-label="账户信息"
              tabIndex={-1}
              initial={{ opacity: 0, x: -10, scale: 0.96 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: -8, scale: 0.97 }}
              transition={SPRING_SNAPPY}
              style={{ transformOrigin: 'left bottom' }}
              className="card-floating absolute bottom-3 left-[96px] z-50 w-[264px] rounded-3xl bg-white/95 p-4 backdrop-blur-2xl outline-none"
            >
              <div className="flex items-center gap-3 border-b border-slate-900/[0.07] pb-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#3D332D] to-[#241E1B] text-sm font-bold text-[#FAF7F2] shadow-xs">
                  {user.name.slice(0, 1)}
                </div>
                <div className="min-w-0">
                  <strong className="block truncate text-sm font-bold text-slate-900">
                    {user.name}
                  </strong>
                  <span className="block truncate text-xs text-slate-600">{user.email}</span>
                </div>
              </div>

              <div className="mt-2.5 space-y-1 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setAccountOpen(false);
                    onOpenAddress();
                  }}
                  className="pressable flex min-h-[38px] w-full items-center justify-between rounded-xl px-3 py-2 text-left font-medium text-slate-700 hover:bg-slate-100"
                >
                  <span className="inline-flex items-center gap-2">
                    <MapPin size={14} className="text-orange-700" aria-hidden="true" />
                    收货地址
                  </span>
                  <span className="max-w-[110px] truncate text-slate-600">
                    {deliveryAddress || '去设置'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setAccountOpen(false);
                    onOpenMeituanBridge();
                  }}
                  className="pressable flex min-h-[38px] w-full items-center justify-between rounded-xl px-3 py-2 text-left font-medium text-slate-700 hover:bg-slate-100"
                >
                  <span className="inline-flex items-center gap-2">
                    {meituanLoggedIn ? (
                      <Store size={14} aria-hidden="true" className="text-emerald-700" />
                    ) : (
                      <Link2 size={14} aria-hidden="true" className="text-amber-700" />
                    )}
                    美团账号直连
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      meituanLoggedIn
                        ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                        : 'bg-amber-50 text-amber-900 ring-1 ring-amber-200'
                    }`}
                  >
                    {meituanLoggedIn ? '已连接' : '去连接'}
                  </span>
                </button>

                {onOpenGuide && (
                  <button
                    type="button"
                    onClick={() => {
                      setAccountOpen(false);
                      onOpenGuide();
                    }}
                    className="pressable flex min-h-[38px] w-full items-center justify-between rounded-xl px-3 py-2 text-left font-medium text-slate-700 hover:bg-orange-50 hover:text-orange-800"
                  >
                    <span className="inline-flex items-center gap-2">
                      <CircleHelp size={14} aria-hidden="true" className="text-orange-600" />
                      <span>交互式新手指南</span>
                    </span>
                    <span className="rounded-full bg-orange-50 px-2 py-0.5 text-[10px] font-bold text-orange-700 ring-1 ring-orange-200/80">
                      30秒带逛
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setAccountOpen(false);
                    onLogout();
                  }}
                  className="pressable flex min-h-[38px] w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-medium text-red-700 hover:bg-red-50"
                >
                  <LogOut size={14} aria-hidden="true" />
                  <span>退出登录</span>
                </button>
              </div>
            </motion.section>
          )}
        </AnimatePresence>
      </div>

      {/* Mobile Slide-Over Navigation & History Drawer */}
      <AnimatePresence>
        {mobileOpen && (
          <div className="fixed inset-0 z-50 flex lg:hidden">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={onCloseMobile}
              className="fixed inset-0"
              aria-hidden="true"
            >
              <motion.div
                style={{ opacity: backdropOpacity }}
                className="h-full w-full bg-slate-900/25 backdrop-blur-[2px]"
              />
            </motion.div>
            <motion.aside
              ref={mobileDrawerRef}
              role="dialog"
              aria-modal="true"
              aria-label="主导航菜单"
              tabIndex={-1}
              initial={{ x: -290 }}
              animate={{ x: 0 }}
              exit={{ x: -290 }}
              transition={SHEET_TRANSITION}
              style={{ x: dragX }}
              drag="x"
              dragDirectionLock
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={{ left: 0.35, right: 0 }}
              onDragEnd={handleMobileDragEnd}
              className="relative z-10 flex h-full w-[290px] max-w-[85vw] flex-col justify-between overscroll-contain border-r border-slate-900/10 bg-[var(--color-canvas)] px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-2xl outline-none"
            >
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="mb-4 flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <BrandLogoMark size={36} />
                    <div>
                      <strong className="block text-sm font-extrabold text-slate-900">林小呆</strong>
                      <span className="block text-xs text-slate-600">智能点餐与美团逛店</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="关闭导航"
                    onClick={onCloseMobile}
                    className="hit-expand pressable flex h-9 w-9 items-center justify-center rounded-full border border-slate-900/10 bg-white text-slate-700"
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>

                <TactileButton
                  type="button"
                  onClick={() => {
                    onNewConversation();
                    onChangeView('chat');
                    onCloseMobile();
                  }}
                  className="mb-4 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-orange-50 to-amber-50 px-3.5 py-2.5 text-sm font-bold text-orange-800 ring-1 ring-orange-200/80 transition-colors hover:from-orange-600 hover:to-amber-600 hover:text-white"
                >
                  <NewChatSparkIcon size={18} />
                  <span>开启新对话</span>
                </TactileButton>

                <div className="space-y-1">
                  {navItems.map(item => {
                    const Icon = item.icon;
                    const active = activeView === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        aria-current={active ? 'page' : undefined}
                        onClick={() => {
                          onChangeView(item.key);
                          onCloseMobile();
                        }}
                        className={`pressable flex min-h-[42px] w-full items-center justify-between rounded-xl px-3 py-2 text-sm font-medium ${
                          active
                            ? 'bg-white text-orange-700 shadow-2xs ring-1 ring-orange-200/70'
                            : 'text-slate-700 hover:bg-white/70'
                        }`}
                      >
                        <span className="flex items-center gap-2.5">
                          <Icon size={18} active={active} />
                          <span>{item.fullLabel}</span>
                        </span>
                        {item.badge !== undefined && item.badge > 0 && (
                          <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-bold text-orange-800 tabular-nums">
                            {item.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => {
                      onOpenDiningRoom();
                      onCloseMobile();
                    }}
                    className="pressable flex min-h-[42px] w-full items-center justify-between rounded-xl px-3 py-2 text-sm font-medium text-slate-700 hover:bg-amber-50/80 hover:text-orange-700"
                  >
                    <span className="flex items-center gap-2.5">
                      <DiningSquadIcon size={18} className="text-amber-700" />
                      <span>多人饭局投票</span>
                    </span>
                    <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-semibold text-orange-800">
                      拼单
                    </span>
                  </button>

                  {onOpenGuide && (
                    <button
                      type="button"
                      onClick={() => {
                        onCloseMobile();
                        onOpenGuide();
                      }}
                      className="pressable flex min-h-[42px] w-full items-center justify-between rounded-xl px-3 py-2 text-sm font-medium text-slate-700 hover:bg-orange-50 hover:text-orange-800"
                    >
                      <span className="flex items-center gap-2.5">
                        <CircleHelp size={17} aria-hidden="true" className="text-orange-600" />
                        <span>交互式新手指南</span>
                      </span>
                      <span className="rounded-full bg-orange-50 px-2 py-0.5 text-xs font-semibold text-orange-700 ring-1 ring-orange-200/80">
                        30秒带逛
                      </span>
                    </button>
                  )}

                  <div className="my-2 h-px bg-slate-900/[0.07]" aria-hidden="true" />

                  <button
                    type="button"
                    onClick={() => {
                      onOpenMeituanBridge();
                      onCloseMobile();
                    }}
                    className="pressable flex min-h-[42px] w-full items-center justify-between rounded-xl px-3 py-2 text-sm font-medium text-slate-700 hover:bg-white"
                  >
                    <span className="flex items-center gap-2.5">
                      {meituanLoggedIn ? (
                        <Store size={16} aria-hidden="true" className="text-emerald-700" />
                      ) : (
                        <Link2 size={16} aria-hidden="true" className="text-amber-700" />
                      )}
                      <span>美团账号直连</span>
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                        meituanLoggedIn
                          ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                          : 'bg-amber-50 text-amber-900 ring-1 ring-amber-200'
                      }`}
                    >
                      {meituanLoggedIn ? '已连接' : '去连接'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onOpenAddress();
                      onCloseMobile();
                    }}
                    className="pressable flex min-h-[42px] w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm font-medium text-slate-700 hover:bg-white"
                  >
                    <span className="flex shrink-0 items-center gap-2.5">
                      <MapPin size={16} className="text-orange-700" aria-hidden="true" />
                      <span>收货地址</span>
                    </span>
                    <span className="max-w-[120px] truncate text-xs text-slate-600">
                      {deliveryAddress || '去设置'}
                    </span>
                  </button>
                </div>

                <div className="mt-4 flex min-h-0 flex-1 flex-col border-t border-slate-900/[0.07] pt-3">
                  <h3 className="mb-2 flex items-center gap-1.5 px-1 text-xs font-semibold text-slate-600">
                    <HistoryBubbleIcon size={14} />
                    <span>最近对话</span>
                    {conversations.length > 0 && (
                      <span className="ml-auto text-[11px] font-bold text-slate-600 tabular-nums">
                        {conversations.length}
                      </span>
                    )}
                  </h3>
                  {conversations.length > 0 && renderHistorySearchInput('mobile-history-search')}
                  <div className="flex-1 overflow-y-auto overscroll-contain">
                    {filteredConversations.length ? (
                      <AnimatePresence initial={false}>
                        {filteredConversations.map(conversation =>
                          renderConversationRow(conversation, 'mobile'),
                        )}
                      </AnimatePresence>
                    ) : historySearch.trim() ? (
                      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-900/12 bg-white/75 px-4 py-5 text-center text-xs text-slate-600">
                        <p className="font-semibold text-slate-800">
                          没找到包含「{historySearch.trim()}」的对话
                        </p>
                        <button
                          type="button"
                          onClick={() => setHistorySearch('')}
                          className="pressable mt-2 rounded-full border border-orange-200 bg-orange-50 px-3 py-1 text-[11px] font-bold text-orange-800 hover:bg-orange-100"
                        >
                          清空搜索
                        </button>
                      </div>
                    ) : (
                      <EmptyState title="还没有对话" description="说出今天想吃什么。" />
                    )}
                  </div>
                </div>
              </div>

              <div className="mt-3 flex items-center justify-between rounded-2xl border border-slate-900/[0.08] bg-white p-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#3D332D] to-[#241E1B] text-xs font-bold text-[#FAF7F2] shadow-xs">
                    {user.name.slice(0, 1)}
                  </div>
                  <div className="min-w-0">
                    <strong className="block truncate text-xs font-semibold text-slate-900">
                      {user.name}
                    </strong>
                    <span className="block truncate text-xs text-slate-600">{user.email}</span>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="退出登录"
                  onClick={onLogout}
                  className="hit-expand pressable flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-red-50 hover:text-red-700"
                >
                  <LogOut size={15} aria-hidden="true" />
                </button>
              </div>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
