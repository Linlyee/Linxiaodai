import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { SPRING_DELIGHT, SPRING_SNAPPY } from './motion';
import { useHasHover } from './primitives';

const ASSET_BASE = import.meta.env.BASE_URL || '/';

/**
 * Custom living brand mark: 「饭团小呆」 3D warm-porcelain collectible mascot icon.
 */
export function BrandLogoMark({ size = 38 }: { size?: number }) {
  const hasHover = useHasHover();
  const reduced = useReducedMotion();
  const radius = Math.max(8, Math.round(size * 0.29));

  return (
    <motion.div
      whileHover={hasHover && !reduced ? { scale: 1.05, rotate: -3 } : undefined}
      whileTap={reduced ? undefined : { scale: 0.94 }}
      transition={SPRING_SNAPPY}
      style={{ width: size, height: size, borderRadius: radius }}
      className="relative flex shrink-0 items-center justify-center overflow-hidden bg-gradient-to-br from-orange-500 via-orange-600 to-amber-500 shadow-[0_8px_18px_-6px_rgba(234,88,12,0.48)] ring-1 ring-inset ring-white/35 select-none"
    >
      <picture className="h-full w-full">
        <source srcSet={`${ASSET_BASE}brand/linxiaodai-mascot.webp`} type="image/webp" />
        <img
          src={`${ASSET_BASE}brand/linxiaodai-mascot.png`}
          alt="林小呆"
          width={size}
          height={size}
          draggable={false}
          className="h-full w-full object-cover"
        />
      </picture>
    </motion.div>
  );
}

/**
 * Interactive 3D collectible warm-porcelain bento blind-box illustration.
 * Transparent-matted 3D render that floats cleanly on warm-porcelain light cards and terracotta spotlight surfaces.
 */
export function BlindBoxIllustration({ opening = false }: { opening?: boolean }) {
  const hasHover = useHasHover();
  const reduced = useReducedMotion();

  return (
    <motion.div
      animate={
        opening && !reduced
          ? {
              rotate: [-5, 5, -6, 6, -3, 0],
              scale: [1, 1.06, 0.97, 1.07, 1],
              y: [0, -4, 1, -5, 0],
            }
          : reduced
            ? { rotate: 0, scale: 1, y: 0 }
            : { y: [0, -3.5, 0] }
      }
      transition={
        opening && !reduced
          ? { duration: 0.62, repeat: Infinity, ease: 'easeInOut' }
          : reduced
            ? SPRING_DELIGHT
            : { duration: 3.4, repeat: Infinity, ease: 'easeInOut' }
      }
      whileHover={!opening && hasHover && !reduced ? { scale: 1.06, rotate: -3, y: -5 } : undefined}
      className="relative flex h-24 w-24 shrink-0 items-center justify-center select-none sm:h-28 sm:w-28"
    >
      {/* Ambient sunlit aura */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-1.5 rounded-full bg-gradient-to-tr from-orange-300/60 via-amber-200/70 to-rose-200/40 blur-xl"
      />
      <picture className="relative z-10 h-full w-full">
        <source srcSet={`${ASSET_BASE}brand/blindbox-hero.webp`} type="image/webp" />
        <img
          src={`${ASSET_BASE}brand/blindbox-hero.png`}
          alt="林小呆外卖盲盒"
          draggable={false}
          className="h-full w-full object-contain drop-shadow-[0_12px_20px_rgba(194,65,12,0.24)]"
        />
      </picture>
    </motion.div>
  );
}

function BurgerGraphic({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 11.2C4 7.5 7.4 5 12 5C16.6 5 20 7.5 20 11.2H4Z"
        fill="#FDBA74"
        stroke="#EA580C"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <circle cx="9.2" cy="8.2" r="0.75" fill="#FFF7ED" />
      <circle cx="12.2" cy="7.4" r="0.75" fill="#FFF7ED" />
      <circle cx="15" cy="8.4" r="0.75" fill="#FFF7ED" />
      <path
        d="M3.5 13.8C4.8 12.9 6.2 14.7 7.6 13.8C9 12.9 10.4 14.7 11.8 13.8C13.2 12.9 14.6 14.7 16 13.8C17.4 12.9 18.8 14.7 20.5 13.8"
        stroke="#16A34A"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <rect
        x="4"
        y="16.2"
        width="16"
        height="3.3"
        rx="1.65"
        fill="#FB923C"
        stroke="#C2410C"
        strokeWidth="1.6"
      />
    </svg>
  );
}

/**
 * Custom cohesive culinary SVG badges for food categories (warm porcelain & terracotta citrus palette).
 * Crisp at both 15px (category pills) and 26px+ (empty states & dish fallbacks).
 */
export function CategoryGraphic({ category, size = 20 }: { category: string; size?: number }) {
  const c = (category || '').trim();

  // 1. 全部：4-tile warm culinary bento mosaic
  if (c === '全部' || c.includes('全部')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3.5" y="3.5" width="7.2" height="7.2" rx="2.1" fill="#FED7AA" stroke="#EA580C" strokeWidth="1.65" />
        <rect x="13.3" y="3.5" width="7.2" height="7.2" rx="2.1" fill="#FEF3C7" stroke="#D97706" strokeWidth="1.65" />
        <rect x="3.5" y="13.3" width="7.2" height="7.2" rx="2.1" fill="#FFF7ED" stroke="#EA580C" strokeWidth="1.65" />
        <rect x="13.3" y="13.3" width="7.2" height="7.2" rx="2.1" fill="#FDBA74" stroke="#C2410C" strokeWidth="1.65" />
      </svg>
    );
  }

  // 2. 汉堡（优先于辣/炸等形容词匹配）
  if (c.includes('汉堡')) {
    return <BurgerGraphic size={size} />;
  }

  // 3. 炸鸡 / 鸡腿 / 鸡排 / 炸物：golden crispy chicken drumstick with bone end
  if (c.includes('炸鸡') || c.includes('鸡腿') || c.includes('鸡排') || c.includes('炸物')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M15.2 14.5L18.2 17.5"
          stroke="#9A3412"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <circle cx="19.4" cy="17.2" r="1.45" fill="#FFF7ED" stroke="#9A3412" strokeWidth="1.4" />
        <circle cx="17.6" cy="19.1" r="1.45" fill="#FFF7ED" stroke="#9A3412" strokeWidth="1.4" />
        <path
          d="M15.6 14.9C13.9 16.6 10.7 16.5 8.1 14.4C5.1 12 4 8.3 6.2 6C8.4 3.8 12.2 4.8 14.6 7.8C16.7 10.4 17 13.4 15.6 14.9Z"
          fill="#FDBA74"
          stroke="#C2410C"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
        <path
          d="M8.5 8.4C9.5 7.4 11.1 7.6 12.1 8.6"
          stroke="#FFF7ED"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <circle cx="11.2" cy="11.6" r="0.8" fill="#C2410C" />
      </svg>
    );
  }

  // 4. 披萨 / 意面 / 西餐：golden triangle pizza slice with crust & toppings
  if (c.includes('披萨') || c.includes('意面') || c.includes('西餐')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M4.5 7.4C8.9 4.5 15.1 4.5 19.5 7.4L12 20.2L4.5 7.4Z"
          fill="#FEF3C7"
          stroke="#EA580C"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
        <path
          d="M4.5 7.4C8.9 4.5 15.1 4.5 19.5 7.4L18.2 9.6C14.5 7.3 9.5 7.3 5.8 9.6L4.5 7.4Z"
          fill="#FDBA74"
          stroke="#C2410C"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <circle cx="10.4" cy="11.8" r="1.25" fill="#DC2626" />
        <circle cx="14.1" cy="12.2" r="1.15" fill="#EA580C" />
        <circle cx="12" cy="15.7" r="1.15" fill="#DC2626" />
      </svg>
    );
  }

  // 5. 甜品 / 蛋糕 / 面包 / 烘焙（置于「面」之前，避免「面包」误命中面条）
  if (
    c.includes('甜品') ||
    c.includes('蛋糕') ||
    c.includes('面包') ||
    c.includes('烘焙') ||
    c.includes('甜点')
  ) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M4.5 12.2L14.2 8.2C17.2 8.9 19.5 10.6 19.5 12.5V18.2C19.5 19 18.9 19.5 18 19.5H6C5.1 19.5 4.5 19 4.5 18.2V12.2Z"
          fill="#FFF7ED"
          stroke="#EA580C"
          strokeWidth="1.65"
          strokeLinejoin="round"
        />
        <path d="M4.8 15.4H19.2" stroke="#FB7185" strokeWidth="2.1" />
        <path
          d="M12.5 5.4C13.7 5.4 14.6 6.4 14.4 7.7C14.2 8.9 13.3 9.6 12.5 9.6C11.7 9.6 10.8 8.9 10.6 7.7C10.4 6.4 11.3 5.4 12.5 5.4Z"
          fill="#FB7185"
          stroke="#E11D48"
          strokeWidth="1.5"
        />
        <path d="M12.5 5.1L13.3 3.9" stroke="#16A34A" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }

  // 6. 饮品 / 奶茶 / 咖啡 / 果茶：refined boba/tea cup with straw & pearls
  if (
    c.includes('饮品') ||
    c.includes('奶茶') ||
    c.includes('咖啡') ||
    c.includes('果茶') ||
    c.includes('茶') ||
    c.includes('冰沙') ||
    c.includes('果汁')
  ) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M14.2 3.2L12.3 8" stroke="#EA580C" strokeWidth="1.8" strokeLinecap="round" />
        <path d="M6.2 8H17.8" stroke="#C2410C" strokeWidth="1.8" strokeLinecap="round" />
        <path
          d="M7.3 8H16.7L15.6 19.3C15.5 20.2 14.8 20.8 13.9 20.8H10.1C9.2 20.8 8.5 20.2 8.4 19.3L7.3 8Z"
          fill="#FEF3C7"
          stroke="#D97706"
          strokeWidth="1.65"
          strokeLinejoin="round"
        />
        <path d="M8.1 13.6H15.9" stroke="#F59E0B" strokeWidth="1.4" strokeOpacity="0.65" />
        <circle cx="10.2" cy="17.6" r="1.05" fill="#78350F" />
        <circle cx="13.8" cy="17.6" r="1.05" fill="#78350F" />
        <circle cx="12" cy="16" r="1" fill="#78350F" />
      </svg>
    );
  }

  // 7. 面 / 粉 / 米线 / 螺蛳粉：steaming noodle bowl with chopsticks
  if (c.includes('面') || c.includes('粉') || c.includes('米线') || c.includes('螺蛳粉')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M7.2 4.6L19 7.8" stroke="#C2410C" strokeWidth="1.65" strokeLinecap="round" />
        <path d="M7.2 8.2H19" stroke="#EA580C" strokeWidth="1.65" strokeLinecap="round" />
        <path
          d="M9.6 8.3V11.8M12.4 8.3V11.8"
          stroke="#F59E0B"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <path
          d="M4.2 12H19.8C19.6 16.5 16.3 19.8 12 19.8C7.7 19.8 4.4 16.5 4.2 12Z"
          fill="#FED7AA"
          stroke="#EA580C"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
        <path d="M9 21H15" stroke="#C2410C" strokeWidth="1.65" strokeLinecap="round" />
      </svg>
    );
  }

  // 8. 烧烤 / 烤串 / 撸串 / 夜宵：diagonal bamboo skewer with 3 sizzling cubes & ember sparks
  if (c.includes('烧烤') || c.includes('烤串') || c.includes('撸串') || c.includes('夜宵')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M4.5 19.5L19.5 4.5" stroke="#9A3412" strokeWidth="1.75" strokeLinecap="round" />
        <rect
          x="13.2"
          y="5.2"
          width="4.4"
          height="4.4"
          rx="1.3"
          transform="rotate(45 15.4 7.4)"
          fill="#FB923C"
          stroke="#C2410C"
          strokeWidth="1.55"
        />
        <rect
          x="9.5"
          y="8.9"
          width="4.4"
          height="4.4"
          rx="1.3"
          transform="rotate(45 11.7 11.1)"
          fill="#FDBA74"
          stroke="#C2410C"
          strokeWidth="1.55"
        />
        <rect
          x="5.8"
          y="12.6"
          width="4.4"
          height="4.4"
          rx="1.3"
          transform="rotate(45 8 14.8)"
          fill="#EA580C"
          stroke="#9A3412"
          strokeWidth="1.55"
        />
        <circle cx="8.2" cy="5.8" r="1.05" fill="#F59E0B" />
        <circle cx="18.2" cy="14.2" r="0.95" fill="#F97316" />
      </svg>
    );
  }

  // 9. 小龙虾 / 海鲜 / 干锅 / 烤鱼：warm round iron pot with steam wisps & golden lid handle
  if (
    c.includes('小龙虾') ||
    c.includes('龙虾') ||
    c.includes('海鲜') ||
    c.includes('干锅') ||
    c.includes('烤鱼')
  ) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M9.5 5.4C9.5 4.5 10.3 4.2 10.3 3.3M14 5.4C14 4.5 14.8 4.2 14.8 3.3"
          stroke="#F59E0B"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <circle cx="12" cy="7.6" r="1.35" fill="#F59E0B" stroke="#C2410C" strokeWidth="1.4" />
        <path
          d="M5.5 12.2C5.5 9.6 8.4 8.5 12 8.5C15.6 8.5 18.5 9.6 18.5 12.2H5.5Z"
          fill="#FEF3C7"
          stroke="#D97706"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M4 12.2H20M5.5 12.2H18.5V15.4C18.5 18.1 15.8 20 12 20C8.2 20 5.5 18.1 5.5 15.4V12.2Z"
          fill="#FED7AA"
          stroke="#C2410C"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // 10. 火锅 / 麻辣烫 / 冒菜 / 川 / 湘 / 辣 / 锅底 / 涮品：warm bubbling spicy pot / flame bowl
  if (
    c.includes('火锅') ||
    c.includes('麻辣烫') ||
    c.includes('冒菜') ||
    c.includes('川') ||
    c.includes('湘') ||
    c.includes('辣') ||
    c.includes('锅底') ||
    c.includes('涮品')
  ) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M12 3.8C12 3.8 17 7.8 17 12.4C17 15.3 14.8 17.6 12 17.6C9.2 17.6 7 15.3 7 12.4C7 10.4 8.2 8.8 9.3 7.7C9.4 9.7 10.9 10.2 11.4 8.8C11.9 7.3 12 3.8 12 3.8Z"
          fill="#FB923C"
          stroke="#DC2626"
          strokeWidth="1.65"
          strokeLinejoin="round"
        />
        <path
          d="M12 11.5C13.3 12.6 13.8 14.8 12 15.8C10.2 14.8 10.7 12.6 12 11.5Z"
          fill="#FEF3C7"
        />
        <path d="M5.5 20.2H18.5" stroke="#C2410C" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }

  // 11. 轻食 / 沙拉 / 减脂 / 健身 / 素菜：fresh emerald leaf salad bowl
  if (
    c.includes('轻食') ||
    c.includes('沙拉') ||
    c.includes('减脂') ||
    c.includes('健身') ||
    c.includes('素菜')
  ) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M12 5.2C7.8 5.2 5.2 8.4 5.2 12.8C8.6 12.8 12 10.8 12 5.2Z"
          fill="#86EFAC"
          stroke="#15803D"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M12 5.2C16.2 5.2 18.8 8.4 18.8 12.8C15.4 12.8 12 10.8 12 5.2Z"
          fill="#BBF7D0"
          stroke="#15803D"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <circle cx="15.3" cy="11.4" r="1.2" fill="#FB7185" />
        <path
          d="M4.8 13.8H19.2C18.6 17.5 15.7 20 12 20C8.3 20 5.4 17.5 4.8 13.8Z"
          fill="#FEF3C7"
          stroke="#D97706"
          strokeWidth="1.65"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // 12. 日料 / 寿司 / 刺身：salmon nigiri sushi
  if (c.includes('日料') || c.includes('寿司') || c.includes('刺身')) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect
          x="4.2"
          y="10.8"
          width="15.6"
          height="7.6"
          rx="3.8"
          fill="#FFF7ED"
          stroke="#334155"
          strokeWidth="1.6"
        />
        <path
          d="M4.8 11.4C6.2 7.2 17.8 7.2 19.2 11.4C19.4 12.1 18.8 12.6 18 12.6H6C5.2 12.6 4.6 12.1 4.8 11.4Z"
          fill="#FB7185"
          stroke="#E11D48"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <rect x="10.2" y="8.1" width="3.6" height="10.4" rx="0.8" fill="#1E293B" />
      </svg>
    );
  }

  // 13. 饺子 / 馄饨 / 包子 / 早餐 / 粥：warm bamboo steamer basket with pleated dumpling/bao
  if (
    c.includes('饺子') ||
    c.includes('馄饨') ||
    c.includes('包子') ||
    c.includes('早餐') ||
    c.includes('粥')
  ) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M9.8 5.4C9.8 4.6 10.6 4.3 10.6 3.5M14 5.4C14 4.6 14.8 4.3 14.8 3.5"
          stroke="#F59E0B"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <path
          d="M6.6 13.6C6.6 9.9 9 7.8 12 7.8C15 7.8 17.4 9.9 17.4 13.6H6.6Z"
          fill="#FFF7ED"
          stroke="#EA580C"
          strokeWidth="1.65"
          strokeLinejoin="round"
        />
        <path
          d="M12 7.8V10.1M9.8 8.7L11.2 10.4M14.2 8.7L12.8 10.4"
          stroke="#F59E0B"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <rect
          x="4.2"
          y="13.6"
          width="15.6"
          height="5.6"
          rx="1.8"
          fill="#FEF3C7"
          stroke="#D97706"
          strokeWidth="1.65"
        />
        <path d="M4.8 16.4H19.2" stroke="#D97706" strokeWidth="1.3" strokeOpacity="0.6" />
      </svg>
    );
  }

  // 14. 盖饭 / 米饭 / 猪脚饭 / 煲仔 / 简餐 / 主食 / 便当：steaming warm ceramic rice bowl with fluffy dome & chopsticks
  if (
    c.includes('盖饭') ||
    c.includes('米饭') ||
    c.includes('猪脚饭') ||
    c.includes('煲仔') ||
    c.includes('简餐') ||
    c.includes('主食') ||
    c.includes('便当') ||
    c.includes('饭')
  ) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M13.5 9.2L18.5 4.4M15.4 10.4L19.8 6.4" stroke="#C2410C" strokeWidth="1.55" strokeLinecap="round" />
        <path
          d="M6.2 12.2C6.7 8.9 9 7.4 12 7.4C15 7.4 17.3 8.9 17.8 12.2H6.2Z"
          fill="#FFF7ED"
          stroke="#D97706"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M4.2 12.2H19.8C19.5 16.5 16.3 19.6 12 19.6C7.7 19.6 4.5 16.5 4.2 12.2Z"
          fill="#FED7AA"
          stroke="#EA580C"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
        <path d="M9 20.8H15" stroke="#C2410C" strokeWidth="1.65" strokeLinecap="round" />
      </svg>
    );
  }

  // 15. 快餐（其余未命中细分品类的快餐走经典分层汉堡）
  if (c.includes('快餐')) {
    return <BurgerGraphic size={size} />;
  }

  // Default fallback: warm plated dish with steam wisps
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="13.4" r="7.2" fill="#FFF7ED" stroke="#EA580C" strokeWidth="1.65" />
      <circle cx="12" cy="13.4" r="3.8" fill="#FED7AA" />
      <path
        d="M9.4 4.8C9.4 3.9 10.3 3.6 10.3 2.7M13.8 4.8C13.8 3.9 14.7 3.6 14.7 2.7"
        stroke="#F59E0B"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Reliable dish image with smooth fade-in, src-reset recovery, and cohesive SVG artwork fallback.
 */
export function DishImage({
  src,
  alt,
  category = '主食',
  className = 'h-full w-full',
  iconSize = 26,
  priority = false,
}: {
  src?: string;
  alt: string;
  category?: string;
  className?: string;
  iconSize?: number;
  priority?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    setFailed(false);
    setLoaded(Boolean(imgRef.current?.complete && imgRef.current?.naturalWidth > 0));
  }, [src]);

  if (!src || failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-1 bg-gradient-to-br from-orange-50 via-amber-50/70 to-white ${className}`}
      >
        <CategoryGraphic category={category} size={iconSize} />
      </div>
    );
  }

  return (
    <div
      className={`relative isolate overflow-hidden bg-orange-50/70 ${
        loaded ? '' : 'skeleton-shimmer'
      } ${className}`}
    >
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
        className={`relative h-full w-full object-cover transition-opacity duration-200 ${loaded ? 'opacity-100' : 'opacity-0'}`}
      />
    </div>
  );
}
