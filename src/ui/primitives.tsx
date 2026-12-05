import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AnimatePresence,
  motion,
  useDragControls,
  useMotionValue,
  useTransform,
  type HTMLMotionProps,
  type PanInfo,
} from 'motion/react';
import { X } from 'lucide-react';
import { CategoryGraphic } from './illustrations';
import { EXPO_OUT, SHEET_TRANSITION, SPRING_SMOOTH, SPRING_SNAPPY } from './motion';

let scrollLockCount = 0;
let previousBodyPaddingRight = '';

export function lockBodyScroll() {
  scrollLockCount += 1;
  if (scrollLockCount === 1 && typeof document !== 'undefined') {
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    previousBodyPaddingRight = document.body.style.paddingRight;
    document.body.style.overflow = 'hidden';
    if (scrollbarWidth > 0) {
      document.body.style.paddingRight = `${scrollbarWidth}px`;
    }
  }
}

export function unlockBodyScroll() {
  scrollLockCount = Math.max(0, scrollLockCount - 1);
  if (scrollLockCount === 0 && typeof document !== 'undefined') {
    document.body.style.overflow = '';
    document.body.style.paddingRight = previousBodyPaddingRight;
  }
}

interface EscapeStackEntry {
  id: symbol;
  onClose: () => void;
}

const escapeStack: EscapeStackEntry[] = [];
let escapeListenerAttached = false;

function handleGlobalEscapeKeyDown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  const top = escapeStack[escapeStack.length - 1];
  if (!top) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  top.onClose();
}

function syncEscapeListener() {
  if (typeof document === 'undefined') return;
  if (escapeStack.length > 0 && !escapeListenerAttached) {
    document.addEventListener('keydown', handleGlobalEscapeKeyDown, true);
    escapeListenerAttached = true;
  } else if (escapeStack.length === 0 && escapeListenerAttached) {
    document.removeEventListener('keydown', handleGlobalEscapeKeyDown, true);
    escapeListenerAttached = false;
  }
}

/**
 * 全局 LIFO 弹层 Escape 栈：后打开的弹层位于栈顶，按 Escape 仅关闭栈顶项。
 */
export function useEscapeStack(active: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const entry: EscapeStackEntry = {
      id: Symbol('escape-layer'),
      onClose: () => onCloseRef.current(),
    };
    escapeStack.push(entry);
    syncEscapeListener();
    return () => {
      const idx = escapeStack.findIndex(item => item.id === entry.id);
      if (idx !== -1) {
        escapeStack.splice(idx, 1);
      }
      syncEscapeListener();
    };
  }, [active]);
}

const FOCUSABLE_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * Traps keyboard Tab focus inside a dialog/drawer container and restores focus on close.
 */
export function useFocusTrap(containerRef: RefObject<HTMLElement | null>, active: boolean) {
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const wasActiveRef = useRef(false);

  // Capture the trigger element during render (BEFORE child effects like input.focus() run)
  if (active && !wasActiveRef.current && typeof document !== 'undefined') {
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (activeEl && activeEl !== document.body && !containerRef.current?.contains(activeEl)) {
      previouslyFocusedRef.current = activeEl;
    } else {
      previouslyFocusedRef.current = null;
    }
  }
  wasActiveRef.current = active;

  useEffect(() => {
    if (!active || typeof document === 'undefined') return;
    const restoreTarget = previouslyFocusedRef.current;

    const raf = window.requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;
      if (container.contains(document.activeElement)) return;
      const focusables = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      if (focusables.length > 0) {
        focusables[0].focus({ preventScroll: true });
      } else {
        container.focus({ preventScroll: true });
      }
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;
      const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        el => el.offsetParent !== null || el.getClientRects().length > 0
      );
      if (focusables.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const current = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (!current || current === first || !container.contains(current)) {
          event.preventDefault();
          last.focus();
        }
      } else if (!current || current === last || !container.contains(current)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKeyDown);
      if (restoreTarget && document.contains(restoreTarget)) {
        restoreTarget.focus({ preventScroll: true });
      }
    };
  }, [active, containerRef]);
}

/**
 * True only on devices with fine hover pointer (desktop mouse/trackpad).
 * Prevents sticky Motion `whileHover` states on touchscreens.
 */
export function useHasHover(): boolean {
  const [hasHover, setHasHover] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(hover: hover) and (pointer: fine)').matches
      : true
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(hover: hover) and (pointer: fine)');
    const onChange = () => setHasHover(mq.matches);
    onChange();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  return hasHover;
}

function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 639px)').matches
      : false
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 639px)');
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  return isMobile;
}

interface TactileButtonProps extends HTMLMotionProps<'button'> {
  children: ReactNode;
}

export function TactileButton({ children, className = '', disabled, ...rest }: TactileButtonProps) {
  return (
    <motion.button
      whileTap={disabled ? undefined : { scale: 0.97 }}
      transition={SPRING_SNAPPY}
      disabled={disabled}
      className={className}
      {...rest}
    >
      {children}
    </motion.button>
  );
}

/**
 * Zero-rerender pointer-tracking spotlight card (mouse-only so touch never leaves glow stuck).
 */
export function SpotlightCard({
  children,
  className = '',
  glowColor = 'rgba(234, 88, 12, 0.085)',
}: {
  children: ReactNode;
  className?: string;
  glowColor?: string;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);

  return (
    <div
      onPointerMove={event => {
        if (event.pointerType !== 'mouse') return;
        const el = overlayRef.current;
        if (!el) return;
        const rect = event.currentTarget.getBoundingClientRect();
        el.style.setProperty('--spot-x', `${event.clientX - rect.left}px`);
        el.style.setProperty('--spot-y', `${event.clientY - rect.top}px`);
        el.style.opacity = '1';
      }}
      onPointerLeave={() => {
        if (overlayRef.current) overlayRef.current.style.opacity = '0';
      }}
      className={`relative overflow-hidden ${className}`}
    >
      <div
        ref={overlayRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-200"
        style={{
          background: `radial-gradient(340px circle at var(--spot-x, 50%) var(--spot-y, 50%), ${glowColor}, transparent 70%)`,
        }}
      />
      <div className="relative z-10 h-full">{children}</div>
    </div>
  );
}

export function GlassDrawer({
  open,
  onClose,
  title,
  subtitle,
  size = 'default',
  noBodyPadding = false,
  headerExtra,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  size?: 'default' | 'wide';
  noBodyPadding?: boolean;
  headerExtra?: ReactNode;
  children: ReactNode;
}) {
  const drawerRef = useRef<HTMLElement>(null);
  const titleId = useId();
  const isMobile = useIsMobileViewport();
  const [bodyScrolled, setBodyScrolled] = useState(false);
  const dragControls = useDragControls();
  const dragX = useMotionValue(0);
  const backdropOpacity = useTransform(dragX, [0, 260], [1, 0.18]);

  useFocusTrap(drawerRef, open);
  useEscapeStack(open, onClose);

  useEffect(() => {
    if (!open) {
      setBodyScrolled(false);
      return;
    }
    dragX.set(0);
    lockBodyScroll();
    return () => {
      unlockBodyScroll();
    };
  }, [open, dragX]);

  useEffect(() => {
    setBodyScrolled(false);
  }, [title, noBodyPadding]);

  const handleDragEnd = (_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (info.offset.x > 88 || info.velocity.x > 420) {
      onClose();
    }
  };

  const widthClass =
    size === 'wide'
      ? 'sm:max-w-[680px] lg:max-w-[840px] xl:max-w-[900px]'
      : 'max-w-[460px]';

  const content = (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex justify-end p-0 sm:p-3.5">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            style={isMobile ? { opacity: backdropOpacity } : undefined}
            onClick={onClose}
            className="fixed inset-0 bg-slate-900/24 backdrop-blur-[3px]"
            aria-hidden="true"
          />
          <motion.aside
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={SHEET_TRANSITION}
            style={isMobile ? { x: dragX } : undefined}
            drag={isMobile ? 'x' : false}
            dragListener={false}
            dragControls={dragControls}
            dragDirectionLock
            dragConstraints={{ left: 0, right: 0 }}
            dragElastic={{ left: 0, right: 0.35 }}
            onDragEnd={isMobile ? handleDragEnd : undefined}
            className={`glass-drawer relative z-10 flex h-full w-full ${widthClass} flex-col overflow-hidden rounded-l-[28px] outline-none transition-[max-width] duration-300 ease-[var(--ease-drawer)] sm:rounded-[30px]`}
          >
            {/* Mobile left-edge 20px swipe-to-dismiss handle (does not conflict with inner horizontal tabs/lists) */}
            {isMobile && (
              <div
                aria-hidden="true"
                onPointerDown={event => dragControls.start(event)}
                className="absolute inset-y-0 left-0 z-20 w-5 touch-none"
              />
            )}
            <header
              onPointerDown={event => {
                if (!isMobile) return;
                if (
                  event.target instanceof Element &&
                  event.target.closest('button, a, input, select, textarea, [role="button"]')
                ) {
                  return;
                }
                dragControls.start(event);
              }}
              className={`relative z-10 flex items-center justify-between gap-3 border-b border-slate-900/[0.06] bg-white/75 px-5 py-4 backdrop-blur-md transition-shadow duration-200 max-sm:touch-none ${
                bodyScrolled ? 'shadow-[0_6px_18px_-10px_rgba(15,23,42,0.14)]' : ''
              }`}
            >
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={`${title}|${subtitle ?? ''}`}
                  initial={{ opacity: 0, y: 3 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -3 }}
                  transition={{ duration: 0.14, ease: EXPO_OUT }}
                  className="min-w-0"
                >
                  <h2 id={titleId} className="display-heading truncate text-lg font-extrabold text-slate-900">
                    {title}
                  </h2>
                  {subtitle && <p className="truncate text-xs text-slate-600">{subtitle}</p>}
                </motion.div>
              </AnimatePresence>
              <div className="flex shrink-0 items-center gap-2">
                {headerExtra}
                <TactileButton
                  type="button"
                  aria-label={`关闭${title}`}
                  onClick={onClose}
                  className="hit-expand flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-900/10 bg-white text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  <X size={18} aria-hidden="true" />
                </TactileButton>
              </div>
            </header>
            {noBodyPadding ? (
              <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                {children}
              </div>
            ) : (
              <div
                onScroll={event => {
                  const next = event.currentTarget.scrollTop > 8;
                  if (next !== bodyScrolled) setBodyScrolled(next);
                }}
                className="flex-1 overflow-y-auto overscroll-contain px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
              >
                {children}
              </div>
            )}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}

export function SpringModal({
  open = true,
  onClose,
  labelledBy,
  maxWidth = 'max-w-lg',
  children,
}: {
  open?: boolean;
  onClose: () => void;
  labelledBy?: string;
  maxWidth?: string;
  children: ReactNode;
}) {
  const modalRef = useRef<HTMLElement>(null);
  const isMobile = useIsMobileViewport();
  const dragControls = useDragControls();

  useFocusTrap(modalRef, open);
  useEscapeStack(open, onClose);

  useEffect(() => {
    if (!open) return;
    lockBodyScroll();
    return () => {
      unlockBodyScroll();
    };
  }, [open]);

  const handleSheetDragEnd = (_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (info.offset.y > 96 || info.velocity.y > 460) {
      onClose();
    }
  };

  const content = (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-[60] flex items-end justify-center p-0 sm:items-center sm:p-4"
          onMouseDown={event => {
            if (event.target === event.currentTarget) onClose();
          }}
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="fixed inset-0 bg-slate-900/32 backdrop-blur-[3px]"
            aria-hidden="true"
            onClick={onClose}
          />
          <motion.section
            ref={modalRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={labelledBy}
            tabIndex={-1}
            initial={isMobile ? { opacity: 0.9, y: '100%' } : { opacity: 0, scale: 0.96, y: 12 }}
            animate={isMobile ? { opacity: 1, y: 0 } : { opacity: 1, scale: 1, y: 0 }}
            exit={isMobile ? { opacity: 0.9, y: '100%' } : { opacity: 0, scale: 0.97, y: 8 }}
            transition={isMobile ? SHEET_TRANSITION : SPRING_SMOOTH}
            drag={isMobile ? 'y' : false}
            dragListener={false}
            dragControls={dragControls}
            dragDirectionLock
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0.04, bottom: 0.35 }}
            onDragEnd={isMobile ? handleSheetDragEnd : undefined}
            className={`card-floating relative z-10 flex max-h-[90dvh] w-full ${maxWidth} flex-col overflow-hidden rounded-t-[30px] outline-none sm:rounded-[30px]`}
          >
            {/* Mobile bottom-sheet drag handle bar (only this strip triggers vertical dismiss, keeping inner scroll smooth) */}
            <div
              onPointerDown={event => {
                if (isMobile) dragControls.start(event);
              }}
              className="flex shrink-0 cursor-grab touch-none items-center justify-center pt-3 pb-2.5 active:cursor-grabbing sm:hidden"
              aria-hidden="true"
            >
              <div className="h-1 w-10 rounded-full bg-slate-900/18" />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-1 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:p-6">
              {children}
            </div>
          </motion.section>
        </div>
      )}
    </AnimatePresence>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}

export function EmptyState({
  title,
  description,
  category = '主食',
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  category?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.24, ease: EXPO_OUT }}
      className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-slate-900/14 bg-white/75 px-6 py-9 text-center"
    >
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-50 shadow-2xs ring-1 ring-orange-200/70">
        <CategoryGraphic category={category} size={24} />
      </div>
      <strong className="text-sm font-bold text-slate-900">{title}</strong>
      <span className="text-pretty mt-1 max-w-xs text-xs leading-relaxed text-slate-600">{description}</span>
      {actionLabel && onAction && (
        <TactileButton
          type="button"
          onClick={onAction}
          className="btn-ink-warm mt-4 inline-flex min-h-[40px] items-center rounded-full px-4 py-2 text-xs font-semibold transition-colors"
        >
          {actionLabel}
        </TactileButton>
      )}
    </motion.div>
  );
}

export function ToastBanner({
  toast,
  hasUndo,
  onUndo,
  onDismiss,
  onPauseChange,
  placement = 'bottom',
}: {
  toast: string;
  hasUndo: boolean;
  onUndo: () => void;
  onDismiss?: () => void;
  onPauseChange?: (paused: boolean) => void;
  placement?: 'bottom' | 'top';
}) {
  const isTop = placement === 'top';
  return (
    <AnimatePresence>
      {toast && (
        <motion.div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          initial={{ opacity: 0, y: isTop ? -14 : 14, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: isTop ? -10 : 8, scale: 0.97 }}
          transition={SPRING_SMOOTH}
          onMouseEnter={() => onPauseChange?.(true)}
          onMouseLeave={() => onPauseChange?.(false)}
          onFocus={() => onPauseChange?.(true)}
          onBlur={() => onPauseChange?.(false)}
          style={
            isTop
              ? { top: 'calc(1rem + env(safe-area-inset-top, 0px))' }
              : { bottom: 'calc(5.25rem + env(safe-area-inset-bottom, 0px))' }
          }
          className={`fixed left-1/2 z-[90] flex max-w-[min(calc(100vw-2rem),400px)] -translate-x-1/2 items-center gap-2.5 rounded-2xl border border-white/10 bg-[#241E1B]/95 px-4 py-2.5 text-xs font-medium text-white shadow-xl backdrop-blur-md ${
            isTop
              ? 'lg:!top-auto lg:!bottom-6 lg:left-24 lg:translate-x-0'
              : 'lg:!bottom-6'
          }`}
        >
          <motion.span
            key={toast}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: EXPO_OUT }}
            className="line-clamp-2 leading-snug"
          >
            {toast}
          </motion.span>
          {hasUndo && (
            <button
              type="button"
              onClick={onUndo}
              className="pressable shrink-0 rounded-full bg-orange-700 px-3 py-1 text-xs font-semibold text-white transition-colors hover:bg-orange-600 focus-visible:outline-white"
            >
              撤销
            </button>
          )}
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="关闭提示"
              className="hit-expand -mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-slate-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-white"
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
