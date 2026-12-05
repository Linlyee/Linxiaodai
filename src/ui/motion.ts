import type { Transition } from 'motion/react';

export const EXPO_OUT = [0.23, 1, 0.32, 1] as const;
export const DRAWER_EASE = [0.32, 0.72, 0, 1] as const;

export const SPRING_SMOOTH: Transition = {
  type: 'spring',
  bounce: 0,
  duration: 0.32,
};

export const SPRING_SNAPPY: Transition = {
  type: 'spring',
  bounce: 0,
  duration: 0.18,
};

export const SPRING_DELIGHT: Transition = {
  type: 'spring',
  bounce: 0.22,
  duration: 0.4,
};

export const SHEET_TRANSITION: Transition = {
  duration: 0.34,
  ease: DRAWER_EASE,
};

export const VIEW_TRANSITION: Transition = {
  duration: 0.18,
  ease: EXPO_OUT,
};

export const STAGGER_CONTAINER = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.035,
      delayChildren: 0.015,
    },
  },
};

export const STAGGER_ITEM = {
  hidden: { opacity: 0, y: 8 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.22, ease: EXPO_OUT },
  },
};

/**
 * Cap stagger delay so long lists (10+ cards) never make users wait > 200ms.
 */
export function staggerDelay(index: number, maxIndex = 5, step = 0.032): number {
  return Math.min(Math.max(index, 0), maxIndex) * step;
}
