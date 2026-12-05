import type { SVGProps } from 'react';

export interface NavIconProps extends SVGProps<SVGSVGElement> {
  size?: number;
  active?: boolean;
}

/**
 * 新对话 · 星芒聊吃气泡（取代沉重记事本铅笔）
 */
export function NewChatSparkIcon({ size = 19, active = false, className, ...rest }: NavIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <path
        d="M5.2 6.8C5.2 5.25 6.45 4 8 4H13.4C13.1 5.05 13.1 6.2 13.5 7.25C14.15 8.9 15.6 10.1 17.35 10.45C18.1 10.6 18.85 10.55 19.55 10.35V14.4C19.55 15.95 18.3 17.2 16.75 17.2H10.5L6.5 20.1C6.02 20.45 5.35 20.1 5.35 19.52V17.2H8C6.45 17.2 5.2 15.95 5.2 14.4V6.8Z"
        fill="currentColor"
        fillOpacity={active ? 0.2 : 0.12}
      />
      <path
        d="M12.2 4.5H7.8C6.15 4.5 4.8 5.85 4.8 7.5V14.1C4.8 15.75 6.15 17.1 7.8 17.1H8.4V19.65C8.4 20.18 9.02 20.47 9.44 20.14L13.1 17.1H16.6C18.25 17.1 19.6 15.75 19.6 14.1V11.8"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M17.5 3.1L18.25 5.35L20.5 6.1L18.25 6.85L17.5 9.1L16.75 6.85L14.5 6.1L16.75 5.35L17.5 3.1Z"
        fill="#F97316"
        stroke="#EA580C"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <circle cx="9.6" cy="10.9" r="1.05" fill="currentColor" />
      <circle cx="13.2" cy="10.9" r="1.05" fill="currentColor" />
    </svg>
  );
}

/**
 * 点餐 · 暖瓷双筷灵光碗（中式烟火气 + AI 灵感火花）
 */
export function OrderBowlSparkIcon({ size = 20, active = false, className, ...rest }: NavIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <path
        d="M4.2 12.2H19.8C19.8 16.55 16.35 19.8 12 19.8C7.65 19.8 4.2 16.55 4.2 12.2Z"
        fill="currentColor"
        fillOpacity={active ? 0.24 : 0.11}
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <path
        d="M9.1 21.3H14.9"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
      <path
        d="M12.6 11.9L17.2 4.3"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
      />
      <path
        d="M15.4 11.9L20 6.2"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
      />
      <path
        d="M7.6 4.2L8.2 6.0L10 6.6L8.2 7.2L7.6 9.0L7.0 7.2L5.2 6.6L7.0 6.0L7.6 4.2Z"
        fill={active ? '#F59E0B' : 'currentColor'}
        fillOpacity={active ? 1 : 0.72}
      />
    </svg>
  );
}

/**
 * 美团逛店 · 暖色神券外卖袋
 */
export function MeituanBagIcon({ size = 20, active = false, className, ...rest }: NavIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <path
        d="M5.5 8.5H18.5L19.6 18.6C19.72 19.72 18.84 20.7 17.71 20.7H6.29C5.16 20.7 4.28 19.72 4.4 18.6L5.5 8.5Z"
        fill="currentColor"
        fillOpacity={active ? 0.22 : 0.1}
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <path
        d="M8.8 8.5V6.8C8.8 5.03 10.23 3.6 12 3.6C13.77 3.6 15.2 5.03 15.2 6.8V8.5"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
      <path
        d="M9.6 13.8C10.25 14.95 11.08 15.5 12 15.5C12.92 15.5 13.75 14.95 14.4 13.8"
        stroke={active ? '#EA580C' : 'currentColor'}
        strokeWidth="1.9"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * 档案 · 味觉探险护照本（彻底替代违和指南针）
 */
export function TastePassportIcon({ size = 20, active = false, className, ...rest }: NavIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <rect
        x="5"
        y="3.6"
        width="14"
        height="16.8"
        rx="3.2"
        fill="currentColor"
        fillOpacity={active ? 0.22 : 0.1}
        stroke="currentColor"
        strokeWidth="1.9"
      />
      <path
        d="M8.2 3.8V20.2"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeOpacity="0.65"
      />
      <path
        d="M13.6 8.3L14.32 9.75L15.92 9.98L14.76 11.1L15.04 12.7L13.6 11.94L12.16 12.7L12.44 11.1L11.28 9.98L12.88 9.75L13.6 8.3Z"
        fill={active ? '#F59E0B' : 'currentColor'}
        fillOpacity={active ? 0.95 : 0.65}
      />
      <path
        d="M11.3 15.8H15.9"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * 收藏 · 心动星标食盒（温润双色红心便当）
 */
export function SavedHeartBoxIcon({ size = 20, active = false, className, ...rest }: NavIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <path
        d="M6.2 5.4C6.2 4.3 7.1 3.4 8.2 3.4H15.8C16.9 3.4 17.8 4.3 17.8 5.4V19.7C17.8 20.38 17.04 20.78 16.48 20.38L12 17.18L7.52 20.38C6.96 20.78 6.2 20.38 6.2 19.7V5.4Z"
        fill="currentColor"
        fillOpacity={active ? 0.22 : 0.1}
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <path
        d="M12 13.1C12 13.1 9.1 11.35 9.1 9.45C9.1 8.48 9.85 7.75 10.75 7.75C11.32 7.75 11.78 8.05 12 8.52C12.22 8.05 12.68 7.75 13.25 7.75C14.15 7.75 14.9 8.48 14.9 9.45C14.9 11.35 12 13.1 12 13.1Z"
        fill={active ? '#EA580C' : 'currentColor'}
        fillOpacity={active ? 0.95 : 0.72}
      />
    </svg>
  );
}

/**
 * 历史 · 对话足迹气泡钟
 */
export function HistoryBubbleIcon({ size = 20, active = false, className, ...rest }: NavIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <circle
        cx="12"
        cy="12"
        r="8.2"
        fill="currentColor"
        fillOpacity={active ? 0.24 : 0.1}
        stroke="currentColor"
        strokeWidth="1.9"
      />
      <path
        d="M12 7.8V12.2L15 13.9"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="17.8" cy="6.2" r="1.4" fill={active ? '#F59E0B' : 'currentColor'} fillOpacity={active ? 1 : 0.55} />
    </svg>
  );
}

/**
 * 饭局 · 暖色干饭搭子碰杯/投票（统一暖陶土琥珀色系，告别突兀亮紫）
 */
export function DiningSquadIcon({ size = 20, active = false, className, ...rest }: NavIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <circle
        cx="9"
        cy="8.6"
        r="3.1"
        fill="currentColor"
        fillOpacity={active ? 0.25 : 0.14}
        stroke="currentColor"
        strokeWidth="1.85"
      />
      <circle
        cx="15.8"
        cy="9.5"
        r="2.45"
        fill="#F59E0B"
        fillOpacity={active ? 0.35 : 0.22}
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <path
        d="M3.8 18.8C4.3 15.85 6.45 14.2 9.1 14.2C11.75 14.2 13.9 15.85 14.4 18.8"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
      />
      <path
        d="M14.3 14.75C16.55 14.6 19.35 15.75 20.1 18.5"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
      />
      <path
        d="M12.4 4.1L12.85 5.4L14.15 5.85L12.85 6.3L12.4 7.6L11.95 6.3L10.65 5.85L11.95 5.4L12.4 4.1Z"
        fill="#EA580C"
      />
    </svg>
  );
}
