import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  Laptop,
  Loader2,
  RefreshCw,
  Smartphone,
  Store,
  X,
} from 'lucide-react';
import type { MeituanOpenTarget, RecommendationResult } from '../../types';
import { formatMoney } from '../constants';
import { DishImage } from '../illustrations';
import { SpringModal, TactileButton } from '../primitives';

interface MeituanPreviewModalProps {
  open?: boolean;
  recommendation: RecommendationResult;
  meituanLoggedIn?: boolean;
  onOpenRealMeituan?: (target: MeituanOpenTarget) => Promise<void> | void;
  onClose: () => void;
}

export function MeituanPreviewModal({
  open = true,
  recommendation,
  meituanLoggedIn,
  onOpenRealMeituan,
  onClose,
}: MeituanPreviewModalProps) {
  if (!recommendation.menuItems[0]) return null;

  return (
    <SpringModal open={open} onClose={onClose} labelledBy="meituan-modal-title" maxWidth="max-w-2xl">
      <MeituanPreviewModalBody
        recommendation={recommendation}
        meituanLoggedIn={meituanLoggedIn}
        onOpenRealMeituan={onOpenRealMeituan}
        onClose={onClose}
      />
    </SpringModal>
  );
}

function MeituanPreviewModalBody({
  recommendation,
  meituanLoggedIn,
  onOpenRealMeituan,
  onClose,
}: Omit<MeituanPreviewModalProps, 'open'>) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [openingH5, setOpeningH5] = useState(false);
  const [openError, setOpenError] = useState('');
  const [qrStatus, setQrStatus] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [qrRetryNonce, setQrRetryNonce] = useState(0);

  const primaryItem = recommendation.menuItems[0];
  const itemName = primaryItem?.name || '';
  const restaurantName = recommendation.restaurant.name;
  const searchKeyword = itemName.split('+')[0].trim() || itemName;
  const encodedKeyword = encodeURIComponent(searchKeyword);
  const encodedRestaurant = encodeURIComponent(restaurantName);

  // City-agnostic search URLs (no hardcoded Shanghai city ID)
  const dianpingPcUrl = `https://www.dianping.com/search/keyword/0/0_${encodedRestaurant}`;
  const meituanPcUrl = `https://www.meituan.com/s/${encodedRestaurant}/`;
  const meituanH5Url =
    recommendation.provider?.orderUrl || `https://waimai.meituan.com/s?w=${encodedKeyword}`;
  const qrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&margin=8&data=${encodeURIComponent(
    meituanH5Url,
  )}${qrRetryNonce > 0 ? `&r=${qrRetryNonce}` : ''}`;

  useEffect(() => {
    setQrStatus('loading');
  }, [qrCodeUrl]);

  if (!primaryItem) return null;

  const searchText = `${restaurantName} ${searchKeyword}`;

  const copySearchPrompt = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(searchText);
      } else {
        const el = document.createElement('textarea');
        el.value = searchText;
        el.setAttribute('readonly', '');
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(el);
        if (!ok) throw new Error('copy failed');
      }
      setCopyState('copied');
      window.setTimeout(() => setCopyState('idle'), 2200);
    } catch {
      setCopyState('failed');
      window.setTimeout(() => setCopyState('idle'), 3500);
    }
  };

  const handleOpenBridgeH5 = async () => {
    if (!onOpenRealMeituan || openingH5) return;
    setOpeningH5(true);
    setOpenError('');
    try {
      await onOpenRealMeituan({
        url: meituanH5Url,
        restaurantId: recommendation.restaurant.id,
      });
    } catch (reason) {
      setOpenError(reason instanceof Error ? reason.message : '打开美团页面失败，请稍后重试');
    } finally {
      setOpeningH5(false);
    }
  };

  const payable =
    recommendation.pricing?.estimatedAfterCoupon ??
    recommendation.pricing?.estimatedPayable ??
    recommendation.totalPrice + recommendation.deliveryFee;
  const boxFee = recommendation.pricing?.boxFee ?? 0;
  const extraFeeTotal =
    recommendation.pricing?.extraFeeTotal ??
    Number((recommendation.deliveryFee + boxFee).toFixed(2));

  return (
    <>
      <div className="flex items-center justify-between border-b border-slate-900/[0.08] pb-4">
        <div className="flex items-center gap-2.5">
          <span className="badge-meituan-soft flex h-8 w-8 items-center justify-center rounded-xl shadow-2xs">
            <Store size={17} aria-hidden="true" />
          </span>
          <h2 id="meituan-modal-title" className="display-heading text-base font-bold text-slate-900">
            美团 · 多端查阅与点单
          </h2>
        </div>
        <TactileButton
          type="button"
          onClick={onClose}
          aria-label="关闭美团多端查阅"
          className="hit-expand flex h-8 w-8 items-center justify-center rounded-full border border-slate-900/10 bg-white text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
        >
          <X size={16} aria-hidden="true" />
        </TactileButton>
      </div>

      <div className="mt-4 space-y-4">
        <div className="flex items-center gap-3.5 rounded-2xl border border-orange-200/60 bg-[#FAF7F2] p-3.5">
          <div className="h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-slate-900/[0.06]">
            <DishImage
              src={primaryItem.imageUrl}
              alt={itemName}
              category={primaryItem.category}
              iconSize={22}
            />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-bold text-slate-900">{itemName}</h3>
            <p className="truncate text-xs text-slate-600">{restaurantName}</p>
            <div className="mt-1 flex items-baseline gap-1.5 tabular-nums">
              <span className="text-sm font-bold text-orange-700">
                实付到手 ¥{formatMoney(payable)}
              </span>
              <small className="text-xs text-slate-600">
                {boxFee > 0
                  ? `含配送+打包 ¥${formatMoney(extraFeeTotal)}`
                  : `含配送 ¥${formatMoney(recommendation.deliveryFee)}`}
              </small>
            </div>
          </div>
        </div>

        {openError && (
          <p className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
            {openError}
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col justify-between rounded-2xl border border-slate-900/[0.08] bg-white p-4">
            <div>
              <div className="flex items-center gap-2 text-slate-900">
                <Laptop size={18} className="text-slate-700" aria-hidden="true" />
                <h3 className="text-sm font-bold">电脑浏览器直接查阅</h3>
              </div>
              <p className="text-pretty mt-1.5 text-xs leading-relaxed text-slate-600">
                {meituanLoggedIn
                  ? '已连接美团账号，可直接打开美团外卖网页点餐，或在美团 / 大众点评查看店铺详情：'
                  : '在电脑上可以直接打开美团外卖网页，或在美团 / 大众点评查看店铺详情：'}
              </p>
            </div>
            <div className="mt-4 space-y-2">
              {meituanLoggedIn && onOpenRealMeituan ? (
                <TactileButton
                  type="button"
                  disabled={openingH5}
                  onClick={handleOpenBridgeH5}
                  className="btn-meituan-soft flex min-h-[40px] w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-xs font-extrabold transition-[background,border-color,opacity] disabled:opacity-60"
                >
                  <span>{openingH5 ? '正在打开美团外卖网页…' : '打开美团外卖网页'}</span>
                  {openingH5 ? (
                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <ExternalLink size={13} aria-hidden="true" />
                  )}
                </TactileButton>
              ) : (
                <a
                  href={meituanH5Url}
                  target="_blank"
                  rel="noreferrer"
                  className="pressable btn-meituan-soft flex min-h-[40px] items-center justify-between rounded-xl px-3.5 py-2.5 text-xs font-bold"
                >
                  <span>打开美团外卖网页</span>
                  <ExternalLink size={13} aria-hidden="true" />
                </a>
              )}
              <a
                href={meituanPcUrl}
                target="_blank"
                rel="noreferrer"
                className="pressable flex min-h-[40px] items-center justify-between rounded-xl border border-slate-900/10 bg-[#FAF7F2] px-3.5 py-2.5 text-xs font-semibold text-slate-800 hover:bg-[#F3EFE8]"
              >
                <span>美团店铺页</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
              <a
                href={dianpingPcUrl}
                target="_blank"
                rel="noreferrer"
                className="pressable flex min-h-[40px] items-center justify-between rounded-xl border border-slate-900/10 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-[#FAF7F2]"
              >
                <span>大众点评店铺页</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            </div>
          </div>

          <div className="flex flex-col items-center justify-between rounded-2xl border border-orange-200/55 bg-[#FAF7F2]/85 p-4 text-center">
            <div className="w-full text-left">
              <div className="flex items-center gap-2 text-slate-900">
                <Smartphone size={18} className="text-orange-700" aria-hidden="true" />
                <h3 className="text-sm font-bold">手机扫码直达</h3>
              </div>
              <p className="mt-1 text-xs text-slate-600">微信或相机扫码进入美团外卖：</p>
            </div>

            <div className="relative my-3 flex h-36 w-36 items-center justify-center overflow-hidden rounded-2xl border border-orange-200/65 bg-white p-2 shadow-2xs">
              {qrStatus === 'loading' && (
                <div
                  aria-label="正在生成二维码"
                  className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-xl bg-[#FAF7F2]"
                >
                  <div className="skeleton-shimmer h-16 w-16 rounded-xl" />
                  <span className="text-[11px] font-medium text-slate-600">生成二维码…</span>
                </div>
              )}
              {qrStatus === 'error' ? (
                <div
                  role="status"
                  className="flex h-full w-full flex-col items-center justify-center gap-1.5 rounded-xl bg-[#FAF7F2] p-2 text-slate-600"
                >
                  <AlertCircle size={18} className="text-amber-700" aria-hidden="true" />
                  <span className="text-[11px] font-semibold text-slate-700">二维码暂未加载</span>
                  <button
                    type="button"
                    onClick={() => {
                      setQrStatus('loading');
                      setQrRetryNonce(n => n + 1);
                    }}
                    className="pressable inline-flex items-center gap-1 rounded-full border border-slate-900/12 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-[#F3EFE8]"
                  >
                    <RefreshCw size={11} aria-hidden="true" />
                    <span>重试</span>
                  </button>
                </div>
              ) : (
                <img
                  src={qrCodeUrl}
                  alt={`${restaurantName}美团外卖二维码`}
                  onLoad={() => setQrStatus('loaded')}
                  onError={() => setQrStatus('error')}
                  className={`h-full w-full object-contain transition-opacity duration-200 ${
                    qrStatus === 'loaded' ? 'opacity-100' : 'pointer-events-none absolute inset-0 opacity-0'
                  }`}
                />
              )}
            </div>

            <TactileButton
              type="button"
              onClick={copySearchPrompt}
              className={`inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
                copyState === 'copied'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : copyState === 'failed'
                    ? 'border-red-300 bg-red-50 text-red-700'
                    : 'border-slate-900/12 bg-white text-slate-800 hover:bg-[#F3EFE8]'
              }`}
            >
              {copyState === 'copied' ? (
                <Check size={13} aria-hidden="true" />
              ) : (
                <Copy size={13} aria-hidden="true" />
              )}
              <span>
                {copyState === 'copied'
                  ? '已复制店名与菜品'
                  : copyState === 'failed'
                    ? '剪贴板受限，请手动复制下方词条'
                    : '复制搜索词'}
              </span>
            </TactileButton>
            {copyState === 'failed' && (
              <span className="mt-1.5 select-all rounded-lg bg-white px-2 py-1 text-xs text-slate-700 ring-1 ring-orange-200/80">
                {searchText}
              </span>
            )}
          </div>
        </div>
      </div>

      <footer className="mt-4 flex items-center gap-2 rounded-xl bg-[#F5F1EA] px-3.5 py-2.5 text-xs text-slate-600">
        <Smartphone size={14} className="shrink-0 text-slate-600" aria-hidden="true" />
        <span>在手机端访问林小呆时，点击推荐卡片底部的「美团App」按钮可直接唤起应用。</span>
      </footer>
    </>
  );
}
