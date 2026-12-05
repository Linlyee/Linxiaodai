import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Minus, Plus, Trash2 } from 'lucide-react';
import { EXPO_OUT, SPRING_SNAPPY } from './motion';

/**
 * Smooth height + opacity collapse container for conditional banners, confirm strips,
 * promo rows, and accordions. Respects `prefers-reduced-motion`.
 */
export function CollapsePresence({
  show,
  children,
  className = '',
}: {
  show: boolean;
  children: ReactNode;
  className?: string;
}) {
  const reduced = useReducedMotion();

  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          initial={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
          animate={reduced ? { opacity: 1 } : { height: 'auto', opacity: 1 }}
          exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
          transition={
            reduced
              ? { duration: 0.01 }
              : {
                  height: { duration: 0.22, ease: EXPO_OUT },
                  opacity: { duration: 0.16, ease: EXPO_OUT },
                }
          }
          className={`overflow-hidden ${className}`}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/**
 * Crisp tabular-nums rolling swap for prices, bag counts, and metrics.
 * Uses GPU-only transform + opacity and disables vertical travel under reduced motion.
 */
export function RollingNumber({
  value,
  prefix = '',
  suffix = '',
  className = '',
}: {
  value: string | number;
  prefix?: string;
  suffix?: string;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const formatted = `${prefix}${value}${suffix}`;

  return (
    <span className={`inline-flex items-baseline overflow-hidden tabular-nums ${className}`}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={formatted}
          initial={reduced ? { opacity: 0 } : { y: 6, opacity: 0 }}
          animate={reduced ? { opacity: 1 } : { y: 0, opacity: 1 }}
          exit={reduced ? { opacity: 0 } : { y: -6, opacity: 0 }}
          transition={reduced ? { duration: 0.01 } : { duration: 0.16, ease: EXPO_OUT }}
          className="inline-block will-change-transform"
        >
          {formatted}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/**
 * Elastic morph control between an Add button ("加购" or "+") and a "- qty +" stepper.
 * Keeps the stepper mounted during rapid consecutive increments so multi-tap never drops clicks.
 */
export function QuantityMorphControl({
  quantity,
  onAdd,
  onDecrement,
  onIncrement,
  disabled = false,
  variant = 'pill',
  addLabel = '加购',
  itemName,
  tone = 'dark',
}: {
  quantity: number;
  onAdd: (sourceEl?: HTMLElement | null) => void;
  onDecrement: () => void;
  onIncrement?: (sourceEl?: HTMLElement | null) => void;
  disabled?: boolean;
  variant?: 'pill' | 'compact';
  addLabel?: string;
  itemName: string;
  tone?: 'dark' | 'accent';
}) {
  const reduced = useReducedMotion();
  const handlePlus = onIncrement ?? onAdd;
  const plusBtnClass =
    tone === 'accent'
      ? 'btn-accent-primary text-white'
      : 'bg-[#241E1B] text-white hover:bg-[#352C27]';

  if (quantity <= 0) {
    return (
      <motion.button
        key="qty-add"
        type="button"
        disabled={disabled}
        initial={reduced ? false : { scale: 0.9, opacity: 0.6 }}
        animate={{ scale: 1, opacity: 1 }}
        whileTap={disabled ? undefined : { scale: 0.92 }}
        transition={SPRING_SNAPPY}
        aria-label={`加购 ${itemName}`}
        onClick={event => onAdd(event.currentTarget)}
        className={
          variant === 'compact'
            ? `hit-expand flex h-8 w-8 shrink-0 items-center justify-center rounded-full shadow-xs transition-colors disabled:opacity-45 ${plusBtnClass}`
            : `hit-expand inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-full px-3.5 py-1.5 text-xs font-semibold shadow-xs transition-colors disabled:opacity-45 ${plusBtnClass}`
        }
      >
        <Plus size={14} strokeWidth={2.5} aria-hidden="true" />
        {variant === 'pill' && <span>{addLabel}</span>}
      </motion.button>
    );
  }

  return (
    <motion.div
      key="qty-stepper"
      initial={reduced ? false : { scale: 0.88, opacity: 0.7 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={SPRING_SNAPPY}
      className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-orange-300/80 bg-orange-50/90 p-0.5 shadow-2xs"
    >
      <motion.button
        type="button"
        disabled={disabled}
        whileTap={disabled ? undefined : { scale: 0.88 }}
        transition={SPRING_SNAPPY}
        onClick={onDecrement}
        aria-label={quantity === 1 ? `移除 ${itemName}` : `减少一份 ${itemName}`}
        className="hit-expand flex h-7 w-7 items-center justify-center rounded-full bg-white text-slate-700 shadow-2xs transition-colors hover:bg-orange-100/70 hover:text-orange-800 disabled:opacity-45"
      >
        <AnimatePresence mode="wait" initial={false}>
          {quantity === 1 ? (
            <motion.span
              key="trash"
              initial={reduced ? false : { scale: 0.75, rotate: -25, opacity: 0 }}
              animate={{ scale: 1, rotate: 0, opacity: 1 }}
              exit={reduced ? { opacity: 0 } : { scale: 0.75, rotate: 20, opacity: 0 }}
              transition={{ duration: 0.12, ease: EXPO_OUT }}
              className="flex items-center justify-center text-orange-700"
            >
              <Trash2 size={12} aria-hidden="true" />
            </motion.span>
          ) : (
            <motion.span
              key="minus"
              initial={reduced ? false : { scale: 0.75, rotate: 25, opacity: 0 }}
              animate={{ scale: 1, rotate: 0, opacity: 1 }}
              exit={reduced ? { opacity: 0 } : { scale: 0.75, rotate: -20, opacity: 0 }}
              transition={{ duration: 0.12, ease: EXPO_OUT }}
              className="flex items-center justify-center"
            >
              <Minus size={12} strokeWidth={2.5} aria-hidden="true" />
            </motion.span>
          )}
        </AnimatePresence>
      </motion.button>

      <RollingNumber
        value={quantity}
        className="min-w-[22px] justify-center text-xs font-extrabold text-orange-950"
      />

      <motion.button
        type="button"
        disabled={disabled}
        whileTap={disabled ? undefined : { scale: 0.88 }}
        transition={SPRING_SNAPPY}
        onClick={event => handlePlus(event.currentTarget)}
        aria-label={`增加一份 ${itemName}`}
        className={`hit-expand flex h-7 w-7 items-center justify-center rounded-full shadow-2xs transition-colors disabled:opacity-45 ${plusBtnClass}`}
      >
        <Plus size={12} strokeWidth={2.6} aria-hidden="true" />
      </motion.button>
    </motion.div>
  );
}

/* ============================================================================
   Fly-to-Bag Micro-Arc Engine (GPU-only parabolic dot + target arrival bounce)
   ============================================================================ */

export type FlyTargetId = 'shop-menu-bag' | 'marketplace-bag' | 'topbar-bag';

interface RegisteredTarget {
  id: FlyTargetId;
  priority: number;
  ref: RefObject<HTMLElement | null>;
  onArrive?: () => void;
}

interface FlightOrb {
  id: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  peakY: number;
  targetId: FlyTargetId;
}

interface FlyToBagContextValue {
  registerTarget: (target: RegisteredTarget) => () => void;
  flyFromElement: (
    sourceEl: HTMLElement | null | undefined,
    opts?: { preferredTarget?: FlyTargetId },
  ) => void;
}

const FlyToBagContext = createContext<FlyToBagContextValue | null>(null);

function isRectVisible(rect: DOMRect): boolean {
  if (rect.width <= 0 || rect.height <= 0) return false;
  if (typeof window === 'undefined') return true;
  return (
    rect.bottom >= 0 &&
    rect.top <= window.innerHeight &&
    rect.right >= 0 &&
    rect.left <= window.innerWidth
  );
}

export function FlyToBagProvider({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion();
  const targetsRef = useRef<Map<FlyTargetId, RegisteredTarget>>(new Map());
  const nextOrbIdRef = useRef(1);
  const [orbs, setOrbs] = useState<FlightOrb[]>([]);

  const registerTarget = useCallback((target: RegisteredTarget) => {
    targetsRef.current.set(target.id, target);
    return () => {
      const current = targetsRef.current.get(target.id);
      if (current === target) {
        targetsRef.current.delete(target.id);
      }
    };
  }, []);

  const pickBestTarget = useCallback(
    (preferredTarget?: FlyTargetId): { target: RegisteredTarget; rect: DOMRect } | null => {
      const candidates = Array.from(targetsRef.current.values()).sort((a, b) => {
        if (preferredTarget) {
          if (a.id === preferredTarget && b.id !== preferredTarget) return -1;
          if (b.id === preferredTarget && a.id !== preferredTarget) return 1;
        }
        return b.priority - a.priority;
      });
      for (const candidate of candidates) {
        const el = candidate.ref.current;
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (isRectVisible(rect)) {
          return { target: candidate, rect };
        }
      }
      return null;
    },
    [],
  );

  const flyFromElement = useCallback(
    (sourceEl: HTMLElement | null | undefined, opts?: { preferredTarget?: FlyTargetId }) => {
      const matched = pickBestTarget(opts?.preferredTarget);
      if (!matched) return;

      if (reduced || !sourceEl) {
        matched.target.onArrive?.();
        return;
      }

      const startRect = sourceEl.getBoundingClientRect();
      if (startRect.width === 0 && startRect.height === 0) {
        matched.target.onArrive?.();
        return;
      }

      const startX = startRect.left + startRect.width / 2;
      const startY = startRect.top + startRect.height / 2;
      const endX = matched.rect.left + Math.min(matched.rect.width * 0.24, 34);
      const endY = matched.rect.top + matched.rect.height / 2;
      const distance = Math.hypot(endX - startX, endY - startY);

      if (distance < 36) {
        matched.target.onArrive?.();
        return;
      }

      const lift = Math.min(68, Math.max(32, distance * 0.14));
      const peakY = Math.min(startY, endY) - lift;
      const orbId = nextOrbIdRef.current++;

      setOrbs(prev => [
        ...prev.slice(-5),
        { id: orbId, startX, startY, endX, endY, peakY, targetId: matched.target.id },
      ]);
    },
    [pickBestTarget, reduced],
  );

  const handleOrbComplete = useCallback((orb: FlightOrb) => {
    setOrbs(prev => prev.filter(item => item.id !== orb.id));
    targetsRef.current.get(orb.targetId)?.onArrive?.();
  }, []);

  const value = useMemo<FlyToBagContextValue>(
    () => ({ registerTarget, flyFromElement }),
    [registerTarget, flyFromElement],
  );

  const overlay = (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[95] overflow-hidden"
    >
      {orbs.map(orb => (
        <motion.div
          key={orb.id}
          initial={{ x: orb.startX - 9, y: 0 }}
          animate={{ x: orb.endX - 9, y: 0 }}
          transition={{ duration: 0.36, ease: [0.22, 0.61, 0.36, 1] }}
          onAnimationComplete={() => handleOrbComplete(orb)}
          className="fixed top-0 left-0 will-change-transform"
        >
          <motion.div
            initial={{ y: orb.startY - 9, scale: 0.92, opacity: 0.96 }}
            animate={{
              y: [orb.startY - 9, orb.peakY - 9, orb.endY - 9],
              scale: [0.92, 1.18, 0.56],
              opacity: [0.98, 1, 0.85],
            }}
            transition={{
              duration: 0.36,
              times: [0, 0.38, 1],
              ease: ['easeOut', 'easeIn'],
            }}
            className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-gradient-to-br from-orange-500 to-orange-700 text-white shadow-[0_4px_14px_rgba(234,88,12,0.55)] ring-2 ring-white/90"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-white/95" />
          </motion.div>
        </motion.div>
      ))}
    </div>
  );

  return (
    <FlyToBagContext.Provider value={value}>
      {children}
      {typeof document !== 'undefined' ? createPortal(overlay, document.body) : null}
    </FlyToBagContext.Provider>
  );
}

/**
 * Trigger a parabolic fly-to-bag orb from any add-to-cart button.
 * Safely degrades to a no-op if rendered outside FlyToBagProvider (e.g., unit tests).
 */
export function useFlyToBag() {
  const ctx = useContext(FlyToBagContext);
  return useMemo(
    () => ({
      flyFromElement: (
        sourceEl: HTMLElement | null | undefined,
        opts?: { preferredTarget?: FlyTargetId },
      ) => {
        ctx?.flyFromElement(sourceEl, opts);
      },
    }),
    [ctx],
  );
}

/**
 * Register a bag button or sticky bar as a FlyToBag drop target.
 * Returns a ref to attach and an `arrivedTick` counter that increments on every arrival
 * so the target can trigger a crisp spring bounce.
 */
export function useFlyToBagTarget<T extends HTMLElement = HTMLButtonElement>(
  id: FlyTargetId,
  priority: number,
) {
  const ctx = useContext(FlyToBagContext);
  const ref = useRef<T | null>(null);
  const [arrivedTick, setArrivedTick] = useState(0);

  useEffect(() => {
    if (!ctx) return;
    return ctx.registerTarget({
      id,
      priority,
      ref,
      onArrive: () => setArrivedTick(tick => tick + 1),
    });
  }, [ctx, id, priority]);

  return { ref, arrivedTick };
}
