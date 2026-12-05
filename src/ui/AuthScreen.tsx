import { type FormEvent, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowRight, Clock3, Eye, EyeOff, Loader2, Sparkles, Store, UsersRound } from 'lucide-react';
import { BrandLogoMark } from './illustrations';
import { SPRING_SMOOTH, SPRING_SNAPPY } from './motion';
import { TactileButton } from './primitives';

export function SessionLoadingScreen() {
  return (
    <main
      className="canvas-dot-grid flex min-h-dvh flex-col items-center justify-center gap-4 px-4"
      aria-busy="true"
    >
      <motion.div
        animate={{ scale: [1, 1.06, 1] }}
        transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
      >
        <BrandLogoMark size={56} />
      </motion.div>
      <span className="text-sm font-medium text-slate-600">正在准备今天的好味道…</span>
    </main>
  );
}

export function AuthScreen({
  mode,
  setMode,
  error,
  onClearError,
  isSubmitting,
  onSubmit,
  onQuickDemoLogin,
}: {
  mode: 'login' | 'register';
  setMode: (mode: 'login' | 'register') => void;
  error: string;
  onClearError?: () => void;
  isSubmitting: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onQuickDemoLogin?: () => Promise<void> | void;
}) {
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState('demo@linxiaodai.com');
  const [password, setPassword] = useState('demo123');
  const [quickLoading, setQuickLoading] = useState(false);

  const busy = isSubmitting || quickLoading;

  const handleQuickDemo = async () => {
    if (!onQuickDemoLogin || busy) return;
    onClearError?.();
    setQuickLoading(true);
    try {
      await onQuickDemoLogin();
    } finally {
      setQuickLoading(false);
    }
  };

  const switchMode = (next: 'login' | 'register') => {
    setMode(next);
    onClearError?.();
    if (next === 'register') {
      setEmail('');
      setPassword('');
    } else if (!email && !password) {
      setEmail('demo@linxiaodai.com');
      setPassword('demo123');
    }
  };

  return (
    <main className="canvas-dot-grid flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="grid w-full max-w-5xl items-center gap-10 lg:grid-cols-[1.12fr_0.88fr] lg:gap-16">
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={SPRING_SMOOTH}
          className="space-y-6"
        >
          <div className="flex items-center gap-3">
            <BrandLogoMark size={38} />
            <div>
              <span className="display-heading block text-lg font-extrabold tracking-tight text-slate-900">
                林小呆
              </span>
              <span className="block text-xs font-medium text-slate-600">
                智能点餐与美团外卖逛店
              </span>
            </div>
          </div>

          <div className="space-y-3">
            <h1 className="display-heading text-4xl font-extrabold leading-[1.14] text-slate-900 sm:text-5xl">
              让每一餐，
              <br />
              <span className="text-orange-700">少一点纠结。</span>
            </h1>
            <p className="text-pretty max-w-md text-base leading-relaxed text-slate-600">
              说出预算、辣度或随手拆个今日盲盒；也可以直接逛站内美团外卖大厅、拉饭搭子投票，一站搞定选餐与追踪。
            </p>
          </div>

          <div className="flex flex-wrap gap-2.5 pt-1">
            {[
              { icon: Sparkles, label: '盲盒与对话选餐' },
              { icon: Store, label: '站内美团外卖逛店' },
              { icon: UsersRound, label: '饭搭子实时投票' },
              { icon: Clock3, label: '灵动岛骑手追踪' },
            ].map(item => {
              const Icon = item.icon;
              return (
                <span
                  key={item.label}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-900/10 bg-white/95 px-3.5 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs"
                >
                  <Icon size={14} className="text-orange-700" aria-hidden="true" />
                  {item.label}
                </span>
              );
            })}
          </div>
        </motion.section>

        <motion.form
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...SPRING_SMOOTH, delay: 0.05 }}
          onSubmit={onSubmit}
          className="card-floating rounded-3xl p-7 sm:p-8"
        >
          <div className="mb-5">
            <h2 className="display-heading text-2xl font-extrabold text-slate-900">
              {mode === 'login' ? '欢迎来到林小呆' : '创建新账号'}
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              {mode === 'login'
                ? '不用填繁琐表单，点一下就能马上开始选餐'
                : '注册专属账号，或先免注册一键体验全部功能'}
            </p>
          </div>

          {onQuickDemoLogin && (
            <div className="mb-5 space-y-3">
              <TactileButton
                type="button"
                disabled={busy}
                onClick={handleQuickDemo}
                className="btn-accent-primary flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-bold transition-[background,opacity,box-shadow] disabled:opacity-60"
              >
                {quickLoading ? (
                  <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles size={16} aria-hidden="true" />
                )}
                <span>{quickLoading ? '正在进入林小呆…' : '免注册 · 一键快速体验'}</span>
                {!quickLoading && <ArrowRight size={16} aria-hidden="true" />}
              </TactileButton>
              <div className="flex items-center gap-3 text-xs text-slate-600" aria-hidden="true">
                <span className="h-px flex-1 bg-slate-900/10" />
                <span>或使用邮箱账号登录 / 注册</span>
                <span className="h-px flex-1 bg-slate-900/10" />
              </div>
            </div>
          )}

          <div
            role="tablist"
            aria-label="登录或注册"
            className="relative mb-5 grid grid-cols-2 rounded-2xl bg-slate-900/[0.05] p-1"
          >
            {(['login', 'register'] as const).map(tab => {
              const active = mode === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => switchMode(tab)}
                  className={`pressable relative z-10 min-h-[40px] rounded-xl py-2 text-sm font-semibold transition-colors ${
                    active ? 'text-slate-900' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="auth-mode-pill"
                      transition={SPRING_SNAPPY}
                      className="absolute inset-0 -z-10 rounded-xl bg-white shadow-xs ring-1 ring-slate-900/[0.06]"
                    />
                  )}
                  {tab === 'login' ? '登录' : '注册'}
                </button>
              );
            })}
          </div>

          <div className="space-y-4">
            {mode === 'register' && (
              <label className="block space-y-1.5 text-xs font-semibold text-slate-700" htmlFor="auth-name">
                <span>昵称</span>
                <input
                  id="auth-name"
                  name="name"
                  autoComplete="name"
                  placeholder="例如：林小呆"
                  required
                  className="min-h-[44px] w-full rounded-xl border border-slate-900/14 bg-slate-50/70 px-3.5 py-2.5 text-base font-normal text-slate-900 transition-colors placeholder:text-slate-500 focus:border-orange-600 focus:bg-white focus:ring-2 focus:ring-orange-600/30 focus:outline-none focus-visible:border-orange-600 focus-visible:ring-2 focus-visible:ring-orange-600/30 sm:text-sm"
                />
              </label>
            )}

            <label className="block space-y-1.5 text-xs font-semibold text-slate-700" htmlFor="auth-email">
              <span>邮箱地址</span>
              <input
                id="auth-email"
                name="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="name@example.com"
                required
                className="min-h-[44px] w-full rounded-xl border border-slate-900/14 bg-slate-50/70 px-3.5 py-2.5 text-base font-normal text-slate-900 transition-colors placeholder:text-slate-500 focus:border-orange-600 focus:bg-white focus:ring-2 focus:ring-orange-600/30 focus:outline-none focus-visible:border-orange-600 focus-visible:ring-2 focus-visible:ring-orange-600/30 sm:text-sm"
              />
            </label>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700" htmlFor="auth-password">
                密码
              </label>
              <div className="relative">
                <input
                  id="auth-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  minLength={6}
                  placeholder="至少 6 位字符"
                  required
                  className="min-h-[44px] w-full rounded-xl border border-slate-900/14 bg-slate-50/70 px-3.5 py-2.5 pr-11 text-base text-slate-900 transition-colors placeholder:text-slate-500 focus:border-orange-600 focus:bg-white focus:ring-2 focus:ring-orange-600/30 focus:outline-none focus-visible:border-orange-600 focus-visible:ring-2 focus-visible:ring-orange-600/30 sm:text-sm"
                />
                <button
                  type="button"
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  onClick={() => setShowPassword(value => !value)}
                  className="hit-expand pressable absolute top-1/2 right-2.5 -translate-y-1/2 rounded-lg p-1.5 text-slate-600 hover:bg-slate-200/60 hover:text-slate-900"
                >
                  {showPassword ? (
                    <EyeOff size={16} aria-hidden="true" />
                  ) : (
                    <Eye size={16} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
          </div>

          {error && (
            <p
              className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700"
              role="alert"
            >
              {error}
            </p>
          )}

          <TactileButton
            type="submit"
            disabled={busy}
            className={`mt-6 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition-[background,opacity,box-shadow] disabled:opacity-60 ${
              onQuickDemoLogin
                ? 'btn-ink-warm'
                : 'btn-accent-primary'
            }`}
          >
            <span>
              {isSubmitting
                ? mode === 'login'
                  ? '正在登录…'
                  : '正在注册…'
                : mode === 'login'
                  ? '邮箱登录'
                  : '注册并开始'}
            </span>
            <ArrowRight size={16} aria-hidden="true" />
          </TactileButton>

          {mode === 'login' && (
            <div className="mt-5 flex items-center justify-between gap-2 rounded-2xl border border-orange-200/70 bg-orange-50/60 px-3.5 py-2.5 text-xs">
              <div className="min-w-0 text-slate-600 tabular-nums">
                <span className="font-semibold text-slate-900">demo@linxiaodai.com</span>
                <span className="ml-2 text-slate-600">密码 demo123</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEmail('demo@linxiaodai.com');
                  setPassword('demo123');
                }}
                className="pressable hit-expand shrink-0 rounded-full bg-white px-3 py-1.5 font-semibold text-orange-700 shadow-2xs ring-1 ring-orange-200/80 hover:bg-orange-50"
              >
                一键填入
              </button>
            </div>
          )}
        </motion.form>
      </div>
    </main>
  );
}
