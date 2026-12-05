import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, ChevronDown, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';

interface BoundaryState {
  hasError: boolean;
  error: Error | null;
  componentStack: string;
  showDetails: boolean;
}

const INITIAL_STATE: BoundaryState = {
  hasError: false,
  error: null,
  componentStack: '',
  showDetails: false,
};

function formatErrorDetails(error: Error | null, componentStack: string): string {
  const parts: string[] = [];
  if (error) {
    parts.push(`${error.name || 'Error'}: ${error.message || '未知异常'}`);
    if (error.stack) {
      parts.push(error.stack);
    }
  }
  if (componentStack.trim()) {
    parts.push(`组件调用栈:${componentStack}`);
  }
  return parts.join('\n\n') || '暂无更多技术详情';
}

function safeClearLocalCachesAndReload() {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.clear();
  } catch {
    // 隐私模式或存储受限时忽略清理异常
  }
  try {
    window.sessionStorage.clear();
  } catch {
    // 忽略 sessionStorage 异常
  }
  if ('caches' in window && typeof window.caches?.keys === 'function') {
    void window.caches
      .keys()
      .then(keys => Promise.all(keys.map(key => window.caches.delete(key))))
      .catch(() => undefined)
      .finally(() => {
        window.location.reload();
      });
    return;
  }
  window.location.reload();
}

export interface AppErrorBoundaryProps {
  children: ReactNode;
}

/**
 * 全站顶层暖瓷风故障兜底页：拦截未捕获渲染异常，杜绝白屏，并提供安全恢复路径。
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, BoundaryState> {
  state: BoundaryState = { ...INITIAL_STATE };

  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.setState({ componentStack: info.componentStack || '' });
    if (typeof console !== 'undefined') {
      console.error('[AppErrorBoundary] 页面渲染异常:', error, info.componentStack);
    }
  }

  private handleReload = () => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  private handleClearAndRecover = () => {
    safeClearLocalCachesAndReload();
  };

  private handleToggleDetails = () => {
    this.setState(prev => ({ showDetails: !prev.showDetails }));
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const detailsText = formatErrorDetails(this.state.error, this.state.componentStack);

    return (
      <div
        role="alert"
        className="canvas-dot-grid flex min-h-dvh w-full items-center justify-center bg-[#FAF7F2] px-4 py-10 text-slate-900"
      >
        <div className="w-full max-w-lg rounded-[28px] border border-orange-200/75 bg-[#FFFFFF] p-6 shadow-[0_22px_54px_-16px_rgba(28,25,23,0.14)] sm:p-8">
          <div className="flex items-start gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-orange-200/80 bg-[#FAF7F2] text-orange-700 shadow-2xs">
              <AlertTriangle size={22} aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold tracking-wide text-orange-700">页面安全保护已介入</p>
              <h1 className="display-heading mt-1 text-xl font-extrabold text-slate-900">
                林小呆刚刚打了个小盹
              </h1>
              <p className="text-pretty mt-2 text-sm leading-relaxed text-slate-600">
                界面遇到了一点意外波动，你的账号和云端订单都安然无恙。可以先尝试重新加载；若问题反复出现，可清理本机临时缓存后安全恢复。
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
            <button
              type="button"
              onClick={this.handleReload}
              className="btn-accent-primary pressable inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold"
            >
              <RefreshCw size={15} aria-hidden="true" />
              <span>重新加载页面</span>
            </button>
            <button
              type="button"
              onClick={this.handleClearAndRecover}
              className="btn-ink-warm pressable inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold"
            >
              <Trash2 size={15} aria-hidden="true" />
              <span>清理本地缓存并恢复</span>
            </button>
          </div>

          <div className="mt-5 border-t border-slate-900/[0.08] pt-4">
            <button
              type="button"
              onClick={this.handleToggleDetails}
              aria-expanded={this.state.showDetails}
              className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-xs font-semibold text-slate-600 transition-colors hover:bg-[#FAF7F2] hover:text-slate-900"
            >
              <ChevronDown
                size={14}
                aria-hidden="true"
                className={`transition-transform duration-200 ${this.state.showDetails ? 'rotate-180' : ''}`}
              />
              <span>{this.state.showDetails ? '收起技术详情' : '查看技术详情'}</span>
            </button>

            {this.state.showDetails && (
              <pre className="mt-3 max-h-56 overflow-auto rounded-2xl border border-slate-900/[0.08] bg-[#FAF7F2] p-3.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-slate-700">
                {detailsText}
              </pre>
            )}
          </div>
        </div>
      </div>
    );
  }
}

export interface SectionErrorBoundaryProps {
  children: ReactNode;
  title?: string;
  description?: string;
  /** 切换视图或抽屉标签时传入，变化时自动退出错误态 */
  resetKey?: string | number | null;
  onRetry?: () => void;
  className?: string;
}

/**
 * 局部模块防白屏边界（用于主视图区/抽屉区）：隔离单模块异常，支持一键重试。
 */
export class SectionErrorBoundary extends Component<SectionErrorBoundaryProps, BoundaryState> {
  state: BoundaryState = { ...INITIAL_STATE };

  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.setState({ componentStack: info.componentStack || '' });
    if (typeof console !== 'undefined') {
      console.error('[SectionErrorBoundary] 局部模块渲染异常:', error, info.componentStack);
    }
  }

  componentDidUpdate(prevProps: SectionErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ ...INITIAL_STATE });
    }
  }

  private handleRetry = () => {
    this.setState({ ...INITIAL_STATE });
    this.props.onRetry?.();
  };

  private handleToggleDetails = () => {
    this.setState(prev => ({ showDetails: !prev.showDetails }));
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const {
      title = '这个模块刚刚开了点小差',
      description = '别担心，其他功能仍然可以正常使用。点击下方按钮即可重新加载此模块。',
      className = '',
    } = this.props;

    const detailsText = formatErrorDetails(this.state.error, this.state.componentStack);

    return (
      <div
        role="alert"
        className={`rounded-[28px] border border-orange-200/75 bg-[#FAF7F2] p-5 sm:p-6 ${className}`}
      >
        <div className="rounded-[22px] border border-slate-900/[0.06] bg-[#FFFFFF] p-5 shadow-xs">
          <div className="flex items-start gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-orange-200/80 bg-[#FAF7F2] text-orange-700">
              <AlertTriangle size={18} aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="display-heading text-base font-extrabold text-slate-900">{title}</h2>
              <p className="text-pretty mt-1 text-xs leading-relaxed text-slate-600">{description}</p>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={this.handleRetry}
              className="btn-accent-primary pressable inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold"
            >
              <RotateCcw size={14} aria-hidden="true" />
              <span>重试加载此模块</span>
            </button>
            <button
              type="button"
              onClick={this.handleToggleDetails}
              aria-expanded={this.state.showDetails}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold text-slate-600 transition-colors hover:bg-[#FAF7F2] hover:text-slate-900"
            >
              <ChevronDown
                size={13}
                aria-hidden="true"
                className={`transition-transform duration-200 ${this.state.showDetails ? 'rotate-180' : ''}`}
              />
              <span>{this.state.showDetails ? '收起技术详情' : '技术详情'}</span>
            </button>
          </div>

          {this.state.showDetails && (
            <pre className="mt-3 max-h-44 overflow-auto rounded-2xl border border-slate-900/[0.08] bg-[#FAF7F2] p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-slate-700">
              {detailsText}
            </pre>
          )}
        </div>
      </div>
    );
  }
}
