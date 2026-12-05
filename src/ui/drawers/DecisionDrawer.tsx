import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  BrainCircuit,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Cpu,
  ExternalLink,
  KeyRound,
  Loader2,
  MapPin,
  PlugZap,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Store,
  TicketPercent,
  Trash2,
} from 'lucide-react';
import { api, type MeituanStatusResponse } from '../../api';
import type {
  AiConfigResponse,
  AiProviderPreset,
  AiTestResponse,
  ExtractedRequirements,
  Order,
  ProviderSource,
} from '../../types';
import { formatMoney, spiceLabel } from '../constants';
import { SPRING_SNAPPY } from '../motion';
import { CollapsePresence } from '../motionPrimitives';
import { EmptyState, TactileButton } from '../primitives';

const FALLBACK_AI_PRESETS: AiProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    requiresKey: true,
    hint: '高性价比中文对话，响应自然',
  },
  {
    id: 'qwen',
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    requiresKey: true,
    hint: '阿里云百炼 OpenAI 兼容接口',
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
    requiresKey: true,
    hint: '中文吃货梗理解快，Flash 档极速',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.0-flash',
    requiresKey: true,
    hint: 'Google AI Studio OpenAI 兼容地址',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    requiresKey: true,
    hint: '标准 OpenAI / 任意兼容中转站',
  },
  {
    id: 'ollama',
    label: '本机 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    requiresKey: false,
    hint: '纯本地私有推理，免 API Key',
  },
];

export function DecisionDrawerContent({
  requirements,
  providers,
  meituanLoggedIn,
  deliveryAddress,
  onOrdersSynced,
  onSyncOrdersCompleted,
  onCouponsSynced,
  onRefreshLiveShops,
  onMeituanSessionExpired,
  onMeituanStatusChange,
  onOpenMeituanAuth,
  onOpenMeituanVerify,
  onAiConfigChanged,
  onToast,
}: {
  requirements: ExtractedRequirements;
  providers: ProviderSource[];
  meituanLoggedIn?: boolean;
  deliveryAddress?: string;
  onOrdersSynced?: (orders: Order[], count: number) => void;
  onSyncOrdersCompleted?: () => void;
  onCouponsSynced?: () => void;
  onRefreshLiveShops?: () => Promise<void> | void;
  onMeituanSessionExpired?: (reason?: string) => void;
  onMeituanStatusChange?: (loggedIn: boolean) => void;
  onOpenMeituanAuth?: () => void;
  onOpenMeituanVerify?: (url?: string) => Promise<void> | void;
  onAiConfigChanged?: () => void;
  onToast?: (message: string) => void;
}) {
  const reduced = useReducedMotion();
  const baseUrlInputId = useId();
  const modelInputId = useId();
  const apiKeyInputId = useId();

  const [mtStatus, setMtStatus] = useState<MeituanStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [statusError, setStatusError] = useState('');
  const [busyAction, setBusyAction] = useState<
    'verify' | 'sync' | 'syncCoupons' | 'openVerify' | 'refreshShops' | null
  >(null);
  const [couponSummary, setCouponSummary] = useState<{
    count: number;
    maxAmount: number;
    syncedAt: string | null;
  } | null>(null);
  const [couponLoadHint, setCouponLoadHint] = useState('');
  const [showDemoProviders, setShowDemoProviders] = useState(false);

  // 林小呆 AI 大脑 · 混合双引擎状态
  const [aiConfig, setAiConfig] = useState<AiConfigResponse | null>(null);
  const [loadingAi, setLoadingAi] = useState(true);
  const [aiLoadError, setAiLoadError] = useState('');
  const [aiExpanded, setAiExpanded] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiProvider, setAiProvider] = useState('deepseek');
  const [aiBaseUrl, setAiBaseUrl] = useState('https://api.deepseek.com/v1');
  const [aiModel, setAiModel] = useState('deepseek-chat');
  const [aiApiKeyInput, setAiApiKeyInput] = useState('');
  const [clearSavedKey, setClearSavedKey] = useState(false);
  const [isTestingAi, setIsTestingAi] = useState(false);
  const [isSavingAi, setIsSavingAi] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<AiTestResponse | null>(null);
  const [aiActionError, setAiActionError] = useState('');
  const aiInitializedRef = useRef(false);

  const prevLoggedInRef = useRef<boolean | null>(
    meituanLoggedIn !== undefined ? meituanLoggedIn : null,
  );
  const prevDeliveryAddressRef = useRef<string | undefined>(deliveryAddress);
  const onMeituanStatusChangeRef = useRef(onMeituanStatusChange);

  useEffect(() => {
    onMeituanStatusChangeRef.current = onMeituanStatusChange;
  }, [onMeituanStatusChange]);

  useEffect(() => {
    if (meituanLoggedIn !== undefined) {
      prevLoggedInRef.current = meituanLoggedIn;
    }
  }, [meituanLoggedIn]);

  const loadStatus = useCallback(async () => {
    try {
      const status = await api.meituanStatus();
      setMtStatus(status);
      setStatusError('');
      if (prevLoggedInRef.current !== status.loggedIn) {
        prevLoggedInRef.current = status.loggedIn;
        onMeituanStatusChangeRef.current?.(status.loggedIn);
      }
      if (status.loggedIn) {
        api
          .meituanCoupons(false)
          .then(res => {
            setCouponSummary({
              count:
                res.count ??
                (Array.isArray(res.coupons)
                  ? res.coupons.reduce((sum, c) => sum + Math.max(1, c.count || 1), 0)
                  : 0),
              maxAmount:
                res.maxAmount ??
                (Array.isArray(res.coupons)
                  ? res.coupons.reduce((max, c) => Math.max(max, c.amount || 0), 0)
                  : 0),
              syncedAt: res.syncedAt ?? status.couponsSyncedAt ?? null,
            });
            setCouponLoadHint(res.error ? `神券状态暂未更新（${res.error}），可手动同步重试` : '');
          })
          .catch(reason => {
            const msg = reason instanceof Error && reason.message ? reason.message : '';
            setCouponLoadHint(
              msg
                ? `神券缓存读取未完成（${msg}），点下方「同步美团神券」可重试`
                : '神券缓存暂未读取成功，点下方「同步美团神券」可手动重试',
            );
          });
      } else {
        setCouponSummary(null);
        setCouponLoadHint('');
      }
    } catch (reason) {
      setStatusError(reason instanceof Error ? reason.message : '读取美团连接状态失败');
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const applyAiConfigState = useCallback((cfg: AiConfigResponse) => {
    setAiConfig(cfg);
    setAiEnabled(Boolean(cfg.enabled));
    const presets = cfg.presets?.length ? cfg.presets : FALLBACK_AI_PRESETS;
    const matchedPreset = presets.find(p => p.id === cfg.provider) || presets[0];
    setAiProvider(cfg.provider || matchedPreset?.id || 'deepseek');
    setAiBaseUrl(cfg.baseUrl || matchedPreset?.baseUrl || '');
    setAiModel(cfg.model || matchedPreset?.defaultModel || '');
    setAiApiKeyInput('');
    setClearSavedKey(false);
    if (!aiInitializedRef.current) {
      aiInitializedRef.current = true;
      setAiExpanded(Boolean(cfg.enabled || cfg.activeEngine === 'llm'));
    }
  }, []);

  const loadAiConfig = useCallback(async () => {
    try {
      const cfg = await api.aiConfig();
      applyAiConfigState(cfg);
      setAiLoadError('');
    } catch (reason) {
      setAiLoadError(reason instanceof Error ? reason.message : '读取 AI 引擎配置失败');
    } finally {
      setLoadingAi(false);
    }
  }, [applyAiConfigState]);

  useEffect(() => {
    void loadStatus();
    void loadAiConfig();
  }, [loadStatus, loadAiConfig]);

  // 监听顶栏配送地址变化，保持抽屉内「当前找店位置」实时一致
  useEffect(() => {
    if (prevDeliveryAddressRef.current === deliveryAddress) return;
    prevDeliveryAddressRef.current = deliveryAddress;
    const trimmed = deliveryAddress?.trim();
    if (trimmed) {
      setMtStatus(prev =>
        prev
          ? {
              ...prev,
              location: {
                lat: prev.location?.lat ?? 0,
                lng: prev.location?.lng ?? 0,
                address: trimmed,
                source: prev.location?.source,
              },
            }
          : prev,
      );
    }
    void loadStatus();
  }, [deliveryAddress, loadStatus]);

  const aiPresets = aiConfig?.presets?.length ? aiConfig.presets : FALLBACK_AI_PRESETS;
  const currentPreset = aiPresets.find(p => p.id === aiProvider) || null;
  const activeEngine = aiConfig?.activeEngine ?? 'local_buddy';
  const activeModelName = aiConfig?.model || aiModel || 'LLM';

  const handleSelectAiPreset = (preset: AiProviderPreset) => {
    setAiProvider(preset.id);
    setAiBaseUrl(preset.baseUrl);
    setAiModel(preset.defaultModel);
    setAiTestResult(null);
    setAiActionError('');
  };

  const handleTestAi = async () => {
    if (isTestingAi || isSavingAi) return;
    const trimmedBaseUrl = aiBaseUrl.trim();
    const trimmedModel = aiModel.trim();
    if (!trimmedBaseUrl || !trimmedModel) {
      setAiActionError('请先填写接口地址（Base URL）和模型名');
      return;
    }
    setIsTestingAi(true);
    setAiActionError('');
    setAiTestResult(null);
    try {
      const res = await api.testAiConfig({
        provider: aiProvider,
        baseUrl: trimmedBaseUrl,
        model: trimmedModel,
        ...(aiApiKeyInput.trim() ? { apiKey: aiApiKeyInput.trim() } : {}),
      });
      setAiTestResult(res);
    } catch (error) {
      const msg = error instanceof Error ? error.message : '模型连通性测试失败';
      setAiTestResult({
        ok: false,
        latencyMs: 0,
        replyPreview: '',
        error: msg,
      });
    } finally {
      setIsTestingAi(false);
    }
  };

  const handleSaveAi = async () => {
    if (isSavingAi || isTestingAi) return;
    const trimmedBaseUrl = aiBaseUrl.trim();
    const trimmedModel = aiModel.trim();
    if (aiEnabled && (!trimmedBaseUrl || !trimmedModel)) {
      setAiActionError('开启真 AI 对话前，请先填好接口地址与模型名');
      return;
    }
    setIsSavingAi(true);
    setAiActionError('');
    try {
      const saved = await api.updateAiConfig({
        enabled: aiEnabled,
        provider: aiProvider,
        baseUrl: trimmedBaseUrl,
        model: trimmedModel,
        ...(aiApiKeyInput.trim() ? { apiKey: aiApiKeyInput.trim() } : {}),
        ...(clearSavedKey && !aiApiKeyInput.trim() ? { clearApiKey: true } : {}),
      });
      applyAiConfigState(saved);
      onAiConfigChanged?.();
      if (saved.activeEngine === 'llm') {
        onToast?.(`真 AI 大脑已上线 · ${saved.model}`);
      } else if (saved.enabled && currentPreset?.requiresKey && !saved.hasApiKey) {
        onToast?.('配置已保存 · 补填 API Key 后即可切入真 AI 对话');
      } else {
        onToast?.('已切换为本地吃货损友引擎（免配置秒回）');
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : '保存 AI 配置失败';
      setAiActionError(msg);
      onToast?.(msg);
    } finally {
      setIsSavingAi(false);
    }
  };

  const handleRetryStatus = () => {
    if (loadingStatus || busyAction !== null) return;
    setLoadingStatus(true);
    void loadStatus();
  };

  const handleRecheck = async () => {
    setBusyAction('verify');
    try {
      const res = await api.meituanVerifySession();
      if (prevLoggedInRef.current !== res.loggedIn) {
        prevLoggedInRef.current = res.loggedIn;
        onMeituanStatusChange?.(res.loggedIn);
      }
      onToast?.(res.message);
      await loadStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : '核验登录态失败';
      setStatusError(message);
      onToast?.(message);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncOrders = async () => {
    setBusyAction('sync');
    try {
      const res = await api.meituanSyncOrders();
      if (res.sessionExpired) {
        const msg = res.syncWarning || '美团登录态已过期，请重新连接';
        setStatusError(msg);
        setMtStatus(prev =>
          prev ? { ...prev, loggedIn: false, sessionExpired: true, lastError: msg } : prev,
        );
        if (prevLoggedInRef.current !== false) {
          prevLoggedInRef.current = false;
          onMeituanStatusChange?.(false);
        }
        onToast?.(msg);
        onMeituanSessionExpired?.(msg);
        await loadStatus();
        return;
      }
      if (res.needsVerification) {
        const warnMsg =
          res.syncWarning || '美团需要完成一次安全验证后才能同步订单，请先点击下方按钮完成验证';
        setStatusError(warnMsg);
        setMtStatus(prev =>
          prev
            ? {
                ...prev,
                needsVerification: true,
                verifyUrl: res.verifyUrl ?? prev.verifyUrl ?? null,
                lastError: warnMsg,
              }
            : prev,
        );
        onToast?.(warnMsg);
        await loadStatus();
        return;
      }
      if (res.syncWarning) {
        setStatusError(res.syncWarning);
        onToast?.(res.syncWarning);
      } else {
        setStatusError('');
      }
      onOrdersSynced?.(res.orders, res.syncedCount);
      onSyncOrdersCompleted?.();
      await loadStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : '同步美团订单失败';
      setStatusError(message);
      onToast?.(message);
      await loadStatus();
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncCoupons = async () => {
    setBusyAction('syncCoupons');
    try {
      const res = await api.meituanSyncCoupons();
      if (res.sessionExpired) {
        const syncWarning = (res as { syncWarning?: string | null }).syncWarning;
        const msg = syncWarning || res.error || '美团登录态已过期，请重新连接';
        setStatusError(msg);
        setMtStatus(prev =>
          prev ? { ...prev, loggedIn: false, sessionExpired: true, lastError: msg } : prev,
        );
        if (prevLoggedInRef.current !== false) {
          prevLoggedInRef.current = false;
          onMeituanStatusChange?.(false);
        }
        onToast?.(msg);
        onMeituanSessionExpired?.(msg);
        await loadStatus();
        return;
      }
      const nextCoupons = Array.isArray(res.coupons) ? res.coupons : [];
      const count =
        res.count ?? nextCoupons.reduce((sum, c) => sum + Math.max(1, c.count || 1), 0);
      const maxAmount =
        res.maxAmount ?? nextCoupons.reduce((max, c) => Math.max(max, c.amount || 0), 0);
      setCouponSummary({
        count,
        maxAmount,
        syncedAt: res.syncedAt ?? new Date().toISOString(),
      });
      setCouponLoadHint('');
      setStatusError('');
      onCouponsSynced?.();
      if (count > 0) {
        onToast?.(`已同步 ${count} 张可用神券，最高可减 ¥${formatMoney(maxAmount)}`);
      } else {
        onToast?.(res.error || '当前账户暂无可用外卖红包');
      }
      await loadStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : '同步美团神券失败';
      setCouponLoadHint(`${message}，请稍后再试`);
      setStatusError(message);
      onToast?.(message);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshLiveShops = async () => {
    if (busyAction !== null) return;
    setBusyAction('refreshShops');
    try {
      if (onRefreshLiveShops) {
        await onRefreshLiveShops();
        onToast?.('正在同步当前定位附近的真实美团门店');
      } else {
        const res = await api.marketplaceFeed({ platform: 'meituan', refresh: true });
        if (res.sessionExpired || res.meituanStatus?.sessionExpired) {
          const msg =
            res.syncWarning || res.meituanStatus?.lastError || '美团登录态已过期，请重新连接';
          setStatusError(msg);
          setMtStatus(prev =>
            prev ? { ...prev, loggedIn: false, sessionExpired: true, lastError: msg } : prev,
          );
          if (prevLoggedInRef.current !== false) {
            prevLoggedInRef.current = false;
            onMeituanStatusChange?.(false);
          }
          onToast?.(msg);
          onMeituanSessionExpired?.(msg);
        } else if (res.meituanStatus?.needsVerification) {
          const warnMsg =
            res.syncWarning || '美团需要完成一次安全验证后才能拉取附近真店，请先完成验证';
          setStatusError(warnMsg);
          onToast?.(warnMsg);
        } else if (res.dataMode === 'live_real' && res.shops.length > 0) {
          setStatusError('');
          onToast?.(`已同步 ${res.shops.length} 家当前定位附近的真实美团门店`);
        } else {
          const msg = res.syncWarning || '当前定位暂未拉取到附近真店，可切换定位或稍后重试';
          setStatusError(msg);
          onToast?.(msg);
        }
      }
      await loadStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : '刷新附近真店失败，请稍后重试';
      setStatusError(message);
      onToast?.(message);
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenVerify = async () => {
    setBusyAction('openVerify');
    try {
      const targetUrl = mtStatus?.verifyUrl || '';
      if (onOpenMeituanVerify) {
        await onOpenMeituanVerify(targetUrl);
      } else {
        const res = await api.meituanOpenVerify(targetUrl);
        onToast?.(res.message || '已打开美团验证窗口');
      }
      await loadStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : '打开美团验证窗口失败';
      setStatusError(message);
      onToast?.(message);
    } finally {
      setBusyAction(null);
    }
  };

  const sortLabels = {
    sales: '销量优先',
    rating: '评分优先',
    speed: '送达优先',
    value: '性价比优先',
  };
  const deliveredBudget = requirements.budgetScope === 'delivered';
  const effectiveLoggedIn = mtStatus ? mtStatus.loggedIn : Boolean(meituanLoggedIn);
  const hasLiveMeituanShops = providers.some(
    provider =>
      provider.key === 'meituan' &&
      provider.status === 'authorized' &&
      provider.restaurantCount > 0,
  );
  const needsLiveShopSync = effectiveLoggedIn && !hasLiveMeituanShops;
  const primaryProviders = hasLiveMeituanShops
    ? [...providers]
        .filter(provider => provider.status !== 'demo' && provider.key !== 'demo')
        .sort((a, b) => {
          const aPriority = a.key === 'meituan' && a.status === 'authorized' ? 0 : 1;
          const bPriority = b.key === 'meituan' && b.status === 'authorized' ? 0 : 1;
          return aPriority - bPriority;
        })
    : providers;
  const demoFallbackProviders = hasLiveMeituanShops
    ? providers.filter(provider => provider.status === 'demo' || provider.key === 'demo')
    : [];
  const demoFallbackShopCount = demoFallbackProviders.reduce(
    (sum, provider) => sum + (provider.restaurantCount || 0),
    0,
  );
  const errorMessage = statusError || mtStatus?.lastError || '';
  const syncedCouponCount = couponSummary?.count ?? mtStatus?.cachedCouponCount ?? 0;
  const syncedCouponMax = couponSummary?.maxAmount ?? 0;
  const displayLocation = deliveryAddress?.trim() || mtStatus?.location?.address || '';

  return (
    <div className="space-y-6">
      {/* Unified Meituan Bridge Summary Card */}
      <section aria-labelledby="decision-meituan-heading" className="space-y-3">
        <h3 id="decision-meituan-heading" className="text-xs font-bold text-slate-700">
          美团账号连接
        </h3>
        <div className="rounded-[24px] border border-amber-200/75 bg-gradient-to-br from-[#FFFBF2] via-white to-orange-50/35 p-4 text-xs shadow-[0_6px_22px_-12px_rgba(15,23,42,0.08)]">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="badge-meituan-soft flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl shadow-2xs">
                <Store size={17} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <strong className="block text-sm font-bold text-slate-900">美团账号连接</strong>
                <span className="text-pretty block text-slate-600">
                  {loadingStatus && !mtStatus
                    ? '正在检查美团连接状态…'
                    : effectiveLoggedIn
                      ? hasLiveMeituanShops
                        ? '已连接，当前定位附近真实美团门店与订单已就绪'
                        : '已连美团 · 当前定位暂未拉取真店，点下方立即同步'
                      : '未连接，支持站内扫码、密码或手机验证码连接'}
                </span>
              </div>
            </div>
            <span
              className={`shrink-0 rounded-full px-2.5 py-0.5 font-semibold ${
                loadingStatus && !mtStatus
                  ? 'inline-flex items-center gap-1 bg-[#F4EFE8] text-slate-600'
                  : effectiveLoggedIn
                    ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70'
                    : 'bg-[#F4EFE8] text-slate-700 ring-1 ring-orange-900/[0.06]'
              }`}
            >
              {loadingStatus && !mtStatus ? (
                <>
                  <Loader2 size={11} aria-hidden="true" className="motion-safe:animate-spin" />
                  检查中
                </>
              ) : effectiveLoggedIn ? (
                '已连接'
              ) : (
                '未连接'
              )}
            </span>
          </div>

          {displayLocation && (
            <div className="mt-3 flex items-center gap-1.5 rounded-2xl border border-orange-900/[0.05] bg-[#FAF7F2]/90 px-3 py-2 text-xs text-slate-700">
              <MapPin size={13} aria-hidden="true" className="shrink-0 text-orange-700" />
              <span className="truncate">当前找店位置：{displayLocation}</span>
            </div>
          )}

          {effectiveLoggedIn && (
            <div className="mt-3 space-y-1 rounded-2xl border border-rose-200/80 bg-rose-50/75 px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-1.5 tabular-nums">
                <span className="inline-flex items-center gap-1.5 font-bold text-rose-700">
                  <TicketPercent size={13} aria-hidden="true" className="shrink-0" />
                  <span>
                    {syncedCouponCount > 0
                      ? `已同步 ${syncedCouponCount} 张可用神券/红包`
                      : '尚未同步美团神券/红包'}
                  </span>
                </span>
                {syncedCouponCount > 0 && syncedCouponMax > 0 && (
                  <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-extrabold text-rose-700 ring-1 ring-rose-200/80">
                    最高可减 ¥{formatMoney(syncedCouponMax)}
                  </span>
                )}
              </div>
              <p className="text-pretty text-[11px] leading-relaxed text-slate-600">
                已按账户可用神券试算 · 实际用券在美团确认，绝不提前核销
              </p>
              {couponLoadHint && (
                <p
                  role="status"
                  className="flex items-start gap-1 pt-0.5 text-[11px] font-medium text-amber-800"
                >
                  <CircleAlert size={12} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-700" />
                  <span>{couponLoadHint}</span>
                </p>
              )}
            </div>
          )}

          <CollapsePresence show={Boolean(mtStatus?.needsVerification)}>
            <div className="pt-3">
              <div
                role="alert"
                className="space-y-2.5 rounded-[18px] bg-[#FFF8E6] px-3.5 py-3 text-amber-950 ring-1 ring-amber-200/80"
              >
                <div className="flex items-start gap-1.5 font-semibold">
                  <ShieldAlert
                    size={14}
                    aria-hidden="true"
                    className="mt-0.5 shrink-0 text-amber-700"
                  />
                  <span>美团需要完成一次安全验证，完成后即可恢复附近真店</span>
                </div>
                <TactileButton
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleOpenVerify}
                  className="btn-meituan-soft inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-2xl px-3.5 py-2 font-bold transition-colors disabled:opacity-60"
                >
                  {busyAction === 'openVerify' ? (
                    <Loader2 size={13} aria-hidden="true" className="motion-safe:animate-spin" />
                  ) : (
                    <ExternalLink size={13} aria-hidden="true" />
                  )}
                  <span>{busyAction === 'openVerify' ? '打开中…' : '去完成安全验证'}</span>
                </TactileButton>
              </div>
            </div>
          </CollapsePresence>

          <CollapsePresence show={Boolean(errorMessage)}>
            <div className="pt-3">
              <div
                role="alert"
                className="flex items-center justify-between gap-2.5 rounded-2xl bg-rose-50 px-3 py-2.5 text-xs text-rose-800"
              >
                <span className="inline-flex items-start gap-1.5 leading-relaxed">
                  <CircleAlert
                    size={14}
                    aria-hidden="true"
                    className="mt-0.5 shrink-0 text-rose-700"
                  />
                  <span>{errorMessage}</span>
                </span>
                <button
                  type="button"
                  disabled={loadingStatus || busyAction !== null}
                  onClick={handleRetryStatus}
                  className="pressable inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-full bg-white px-3 py-1.5 font-semibold text-rose-800 shadow-2xs ring-1 ring-rose-200/70 transition-colors hover:bg-rose-100/70 disabled:opacity-60"
                >
                  <RefreshCw
                    size={12}
                    aria-hidden="true"
                    className={loadingStatus ? 'motion-safe:animate-spin' : ''}
                  />
                  <span>重试</span>
                </button>
              </div>
            </div>
          </CollapsePresence>

          <div
            className={
              effectiveLoggedIn ? 'mt-3 grid grid-cols-2 gap-2' : 'mt-3 flex flex-wrap gap-2'
            }
          >
            {needsLiveShopSync && (
              <TactileButton
                type="button"
                disabled={busyAction !== null}
                onClick={handleRefreshLiveShops}
                className="btn-accent-primary col-span-2 flex min-h-[42px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl px-3.5 py-2 font-bold transition-colors disabled:opacity-60"
              >
                <RefreshCw
                  size={13}
                  aria-hidden="true"
                  className={`shrink-0 ${busyAction === 'refreshShops' ? 'motion-safe:animate-spin' : ''}`}
                />
                <span>
                  {busyAction === 'refreshShops' ? '正在同步附近真店…' : '刷新附近真店'}
                </span>
              </TactileButton>
            )}

            {onOpenMeituanAuth && (
              <TactileButton
                type="button"
                onClick={onOpenMeituanAuth}
                className="btn-meituan-soft flex min-h-[40px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl px-3 py-2 font-bold transition-colors"
              >
                <SlidersHorizontal size={13} aria-hidden="true" className="shrink-0" />
                <span>{effectiveLoggedIn ? '管理账号与定位' : '连接美团账号'}</span>
              </TactileButton>
            )}

            {effectiveLoggedIn && (
              <>
                <TactileButton
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleSyncCoupons}
                  className="flex min-h-[40px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl border border-rose-200/90 bg-rose-50/90 px-3 py-2 font-bold text-rose-700 transition-colors hover:bg-rose-100/80 disabled:opacity-60"
                >
                  {busyAction === 'syncCoupons' ? (
                    <Loader2
                      size={13}
                      aria-hidden="true"
                      className="shrink-0 motion-safe:animate-spin"
                    />
                  ) : (
                    <TicketPercent size={13} aria-hidden="true" className="shrink-0" />
                  )}
                  <span>{busyAction === 'syncCoupons' ? '同步中…' : '同步美团神券'}</span>
                </TactileButton>

                <TactileButton
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleSyncOrders}
                  className="flex min-h-[40px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl border border-slate-900/10 bg-white px-3 py-2 font-semibold text-slate-800 shadow-2xs transition-colors hover:border-orange-200 hover:bg-orange-50/60 disabled:opacity-60"
                >
                  <RefreshCw
                    size={13}
                    aria-hidden="true"
                    className={`shrink-0 ${busyAction === 'sync' ? 'motion-safe:animate-spin' : ''}`}
                  />
                  <span>{busyAction === 'sync' ? '同步中…' : '同步美团订单'}</span>
                </TactileButton>

                <TactileButton
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleRecheck}
                  title="检查美团连接是否正常"
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl border border-slate-900/10 bg-[#FAF7F2] px-3 py-2 font-semibold text-slate-700 transition-colors hover:bg-orange-50/70 disabled:opacity-60"
                >
                  <ShieldCheck size={13} aria-hidden="true" className="shrink-0" />
                  <span>{busyAction === 'verify' ? '检查中…' : '检查状态'}</span>
                </TactileButton>
              </>
            )}
          </div>

          {effectiveLoggedIn && (
            <div className="mt-3 flex items-center gap-1.5 text-xs text-emerald-700">
              <CheckCircle2 size={13} aria-hidden="true" className="shrink-0" />
              <span>账号级隔离存储，仅当前林小呆账户可见。</span>
            </div>
          )}
        </div>
      </section>

      {/* 林小呆 AI 大脑 · 混合双引擎控制台 */}
      <section aria-labelledby="decision-ai-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 id="decision-ai-heading" className="text-xs font-bold text-slate-700">
            林小呆 AI 大脑 · 混合双引擎
          </h3>
          {loadingAi && !aiConfig ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
              <Loader2 size={10} aria-hidden="true" className="motion-safe:animate-spin" />
              读取中
            </span>
          ) : activeEngine === 'llm' ? (
            <span className="inline-flex max-w-[200px] items-center gap-1 truncate rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 ring-1 ring-emerald-200/80">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500"
              />
              <span className="truncate">真 AI 在线 · {activeModelName}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 px-2.5 py-0.5 text-[11px] font-bold text-orange-800 ring-1 ring-orange-200/80">
              <Cpu size={11} aria-hidden="true" className="shrink-0" />
              <span>本地吃货损友引擎（免配置）</span>
            </span>
          )}
        </div>

        <div className="overflow-hidden rounded-[24px] border border-slate-900/[0.07] bg-gradient-to-br from-white via-[#FFFDFB] to-orange-50/35 p-4 text-xs shadow-[0_6px_22px_-12px_rgba(15,23,42,0.08)]">
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl shadow-2xs ${
                  activeEngine === 'llm'
                    ? 'bg-gradient-to-br from-emerald-500 to-teal-600 text-white'
                    : 'bg-gradient-to-br from-orange-600 to-amber-500 text-white'
                }`}
              >
                <BrainCircuit size={17} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <strong className="block text-sm font-bold text-slate-900">
                  {activeEngine === 'llm' ? '大模型吃货搭子已就绪' : '本地吃货引擎运行中'}
                </strong>
                <span className="text-pretty block text-slate-600">
                  {activeEngine === 'llm'
                    ? `当前使用 ${currentPreset?.label || aiProvider} · ${activeModelName}，支持自然多轮吃货对话`
                    : '接入 DeepSeek / 千问 / 智谱 / Gemini / Ollama 解锁真 AI 吃货对话'}
                </span>
              </div>
            </div>

            <button
              type="button"
              aria-expanded={aiExpanded}
              onClick={() => setAiExpanded(prev => !prev)}
              className="pressable inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full border border-slate-900/12 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900"
            >
              <span>{aiExpanded ? '收起' : '展开配置大模型'}</span>
              <ChevronDown
                size={13}
                aria-hidden="true"
                className={`transition-transform duration-200 ${aiExpanded ? 'rotate-180' : ''}`}
              />
            </button>
          </div>

          <CollapsePresence show={Boolean(aiLoadError)}>
            <div className="pt-3">
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-800"
              >
                <span className="inline-flex items-center gap-1.5">
                  <CircleAlert size={13} aria-hidden="true" className="shrink-0" />
                  <span>{aiLoadError}</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setLoadingAi(true);
                    void loadAiConfig();
                  }}
                  className="pressable shrink-0 rounded-lg bg-white px-2 py-1 font-semibold text-rose-800 shadow-2xs hover:bg-rose-100"
                >
                  重试
                </button>
              </div>
            </div>
          </CollapsePresence>

          <CollapsePresence show={aiExpanded}>
            <div className="mt-3.5 space-y-3.5 border-t border-slate-900/[0.07] pt-3.5">
              {/* 启用真 AI 对话开关 */}
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-orange-900/[0.06] bg-[#FAF7F2]/85 px-3.5 py-2.5">
                <div className="min-w-0">
                  <strong className="block text-xs font-bold text-slate-900">启用真 AI 对话</strong>
                  <span className="block text-[11px] text-slate-600">
                    关闭或接口超时时自动无缝回退本地损友引擎
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={aiEnabled}
                  aria-label="启用真 AI 对话"
                  onClick={() => {
                    setAiEnabled(prev => !prev);
                    setAiActionError('');
                  }}
                  className={`hit-expand relative inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200 ${
                    aiEnabled ? 'justify-end bg-orange-600' : 'justify-start bg-slate-300'
                  }`}
                >
                  <motion.span
                    layout={!reduced}
                    transition={SPRING_SNAPPY}
                    aria-hidden="true"
                    className="inline-block h-5 w-5 rounded-full bg-white shadow-sm will-change-transform"
                  />
                </button>
              </div>

              {/* 6 大模型一键预设胶囊 */}
              <div className="space-y-1.5">
                <span className="block text-[11px] font-bold text-slate-700">
                  一键填充主流大模型预设
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {aiPresets.map(preset => {
                    const selected = aiProvider === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => handleSelectAiPreset(preset)}
                        className={`pressable inline-flex min-h-[30px] items-center rounded-full px-3 py-1 text-[11px] font-bold transition-colors ${
                          selected
                            ? 'btn-ink-warm'
                            : 'border border-orange-900/[0.1] bg-white text-slate-700 hover:border-orange-300 hover:bg-orange-50/70 hover:text-orange-900'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
                {currentPreset?.hint && (
                  <p className="text-[11px] text-slate-500">{currentPreset.hint}</p>
                )}
              </div>

              {/* Base URL & Model */}
              <div className="space-y-2.5">
                <div className="space-y-1">
                  <label
                    htmlFor={baseUrlInputId}
                    className="block text-[11px] font-bold text-slate-700"
                  >
                    接口地址 (Base URL)
                  </label>
                  <input
                    id={baseUrlInputId}
                    type="url"
                    value={aiBaseUrl}
                    onChange={event => {
                      setAiBaseUrl(event.target.value);
                      setAiTestResult(null);
                      setAiActionError('');
                    }}
                    placeholder="https://api.deepseek.com/v1"
                    className="w-full rounded-2xl border border-orange-900/[0.1] bg-[#FAF7F2] px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-500 transition-colors focus:border-orange-500 focus:bg-white focus:outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor={modelInputId}
                    className="block text-[11px] font-bold text-slate-700"
                  >
                    模型名 (Model)
                  </label>
                  <input
                    id={modelInputId}
                    type="text"
                    value={aiModel}
                    onChange={event => {
                      setAiModel(event.target.value);
                      setAiTestResult(null);
                      setAiActionError('');
                    }}
                    placeholder="deepseek-chat"
                    className="w-full rounded-2xl border border-orange-900/[0.1] bg-[#FAF7F2] px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-500 transition-colors focus:border-orange-500 focus:bg-white focus:outline-none"
                  />
                </div>

                {/* API Key 密码框（绝不回显明文） */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor={apiKeyInputId}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-700"
                    >
                      <KeyRound size={11} aria-hidden="true" className="text-slate-500" />
                      <span>
                        API Key{currentPreset && !currentPreset.requiresKey ? '（本机免填）' : ''}
                      </span>
                    </label>

                    {aiConfig?.hasApiKey && !clearSavedKey && (
                      <div className="flex items-center gap-1.5">
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 tabular-nums">
                          已保存：{aiConfig.apiKeyMasked || 'sk-••••'}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setClearSavedKey(true);
                            setAiApiKeyInput('');
                            setAiTestResult(null);
                          }}
                          className="pressable inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 transition-colors hover:bg-rose-50"
                        >
                          <Trash2 size={10} aria-hidden="true" />
                          <span>清除 Key</span>
                        </button>
                      </div>
                    )}

                    {aiConfig?.hasApiKey && clearSavedKey && (
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] font-semibold text-rose-700">
                          保存后将清除已存 Key
                        </span>
                        <button
                          type="button"
                          onClick={() => setClearSavedKey(false)}
                          className="pressable rounded-md px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 transition-colors hover:bg-slate-100"
                        >
                          取消
                        </button>
                      </div>
                    )}
                  </div>

                  <input
                    id={apiKeyInputId}
                    type="password"
                    autoComplete="off"
                    value={aiApiKeyInput}
                    onChange={event => {
                      setAiApiKeyInput(event.target.value);
                      if (event.target.value.trim()) setClearSavedKey(false);
                      setAiTestResult(null);
                      setAiActionError('');
                    }}
                    placeholder={
                      aiConfig?.hasApiKey && !clearSavedKey
                        ? '留空保存则继续沿用已存密钥'
                        : currentPreset && !currentPreset.requiresKey
                          ? '本机 Ollama 可直接留空'
                          : '输入你的 API Key（仅加密保存于本机服务）'
                    }
                    className="w-full rounded-2xl border border-orange-900/[0.1] bg-[#FAF7F2] px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-500 transition-colors focus:border-orange-500 focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              {/* 本地校验/保存报错 */}
              <CollapsePresence show={Boolean(aiActionError)}>
                <div
                  role="alert"
                  className="flex items-start gap-1.5 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-800"
                >
                  <CircleAlert size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
                  <span>{aiActionError}</span>
                </div>
              </CollapsePresence>

              {/* 测试连通结果（绿色延迟+打招呼预览 / 红色报错） */}
              <CollapsePresence show={Boolean(aiTestResult)}>
                {aiTestResult && (
                  <div
                    role={aiTestResult.ok ? 'status' : 'alert'}
                    className={`rounded-xl border px-3 py-2.5 text-xs ${
                      aiTestResult.ok
                        ? 'border-emerald-200/80 bg-emerald-50/85 text-emerald-900'
                        : 'border-rose-200/80 bg-rose-50/90 text-rose-900'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-bold">
                      <span className="inline-flex items-center gap-1.5">
                        {aiTestResult.ok ? (
                          <CheckCircle2
                            size={13}
                            aria-hidden="true"
                            className="shrink-0 text-emerald-700"
                          />
                        ) : (
                          <CircleAlert
                            size={13}
                            aria-hidden="true"
                            className="shrink-0 text-rose-700"
                          />
                        )}
                        <span>{aiTestResult.ok ? '模型连通成功' : '连通测试未通过'}</span>
                      </span>
                      {aiTestResult.ok && aiTestResult.latencyMs > 0 && (
                        <span className="rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700 tabular-nums">
                          {aiTestResult.latencyMs} ms
                        </span>
                      )}
                    </div>
                    {aiTestResult.ok && aiTestResult.replyPreview && (
                      <p className="text-pretty mt-1.5 rounded-lg bg-white/80 px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-700">
                        小呆试音：{aiTestResult.replyPreview}
                      </p>
                    )}
                    {!aiTestResult.ok && aiTestResult.error && (
                      <p className="text-pretty mt-1 text-[11px] leading-relaxed text-rose-800">
                        {aiTestResult.error}
                      </p>
                    )}
                  </div>
                )}
              </CollapsePresence>

              {/* 底部双按钮：测试连通 + 保存配置 */}
              <div className="flex gap-2 pt-0.5">
                <TactileButton
                  type="button"
                  disabled={isTestingAi || isSavingAi}
                  onClick={handleTestAi}
                  className="flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-2xl border border-slate-900/10 bg-[#FAF7F2] px-3.5 py-2 font-bold text-slate-800 shadow-2xs transition-colors hover:bg-orange-50/70 disabled:opacity-60"
                >
                  {isTestingAi ? (
                    <Loader2 size={13} aria-hidden="true" className="motion-safe:animate-spin" />
                  ) : (
                    <PlugZap size={13} aria-hidden="true" />
                  )}
                  <span>{isTestingAi ? '测试中…' : '测试连通'}</span>
                </TactileButton>

                <TactileButton
                  type="button"
                  disabled={isSavingAi || isTestingAi}
                  onClick={handleSaveAi}
                  className="btn-accent-primary flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-2xl px-3.5 py-2 font-bold text-white transition-colors disabled:opacity-60"
                >
                  {isSavingAi ? (
                    <Loader2 size={13} aria-hidden="true" className="motion-safe:animate-spin" />
                  ) : (
                    <Save size={13} aria-hidden="true" />
                  )}
                  <span>{isSavingAi ? '保存中…' : '保存配置'}</span>
                </TactileButton>
              </div>
            </div>
          </CollapsePresence>
        </div>
      </section>

      <section aria-labelledby="decision-prefs-heading" className="space-y-3">
        <h3 id="decision-prefs-heading" className="text-xs font-bold text-slate-700">
          本次点餐偏好
        </h3>
        <div className="divide-y divide-orange-900/[0.06] overflow-hidden rounded-[24px] border border-slate-900/[0.07] bg-white shadow-[0_6px_22px_-12px_rgba(15,23,42,0.08)]">
          <div className="flex items-center justify-between px-4 py-3 text-xs">
            <div>
              <span className="font-medium text-slate-700">
                {requirements.budget ? (deliveredBudget ? '到手价预算' : '商品预算') : '预算口径'}
              </span>
              <small className="block text-slate-600">
                {requirements.budget
                  ? deliveredBudget
                    ? '含配送费与神券试算'
                    : '配送费另计'
                  : '默认跟随首页到手预算（含券试算）'}
              </small>
            </div>
            <strong className="font-bold text-slate-900 tabular-nums">
              {requirements.budget ? `¥${requirements.budget.max} 以内` : '跟随首页设定'}
            </strong>
          </div>

          {requirements.sortBy && (
            <div className="flex items-center justify-between px-4 py-3 text-xs">
              <span className="font-medium text-slate-700">排序方式</span>
              <strong className="font-bold text-slate-900">{sortLabels[requirements.sortBy]}</strong>
            </div>
          )}

          <div className="flex items-center justify-between px-4 py-3 text-xs">
            <span className="font-medium text-slate-700">口味</span>
            <strong className="font-bold text-slate-900">
              {requirements.spiceLevel ? spiceLabel[requirements.spiceLevel] : '随意'}
            </strong>
          </div>

          <div className="flex items-center justify-between px-4 py-3 text-xs">
            <span className="font-medium text-slate-700">忌口</span>
            <strong className="font-bold text-slate-900">
              {requirements.mustAvoid?.join('、') || '无'}
            </strong>
          </div>
        </div>
      </section>

      <section aria-labelledby="decision-providers-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 id="decision-providers-heading" className="text-xs font-bold text-slate-700">
            当前门店来源
          </h3>
          {effectiveLoggedIn && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleRefreshLiveShops}
              className="pressable inline-flex items-center gap-1 rounded-full border border-orange-200/80 bg-orange-50/80 px-2.5 py-1 text-[11px] font-bold text-orange-800 transition-colors hover:bg-orange-100 disabled:opacity-60"
            >
              <RefreshCw
                size={11}
                aria-hidden="true"
                className={busyAction === 'refreshShops' ? 'motion-safe:animate-spin' : ''}
              />
              <span>{busyAction === 'refreshShops' ? '同步中…' : '刷新附近真店'}</span>
            </button>
          )}
        </div>

        {needsLiveShopSync && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[22px] border border-orange-200/80 bg-gradient-to-r from-[#FFF9F2] via-orange-50/75 to-amber-50/60 px-3.5 py-3 text-xs">
            <div className="min-w-0 flex-1">
              <strong className="block font-bold text-slate-900">当前定位暂未拉取美团真店</strong>
              <span className="mt-0.5 block text-[11px] text-slate-600">
                刷新后将优先使用你附近的真实美团门店与菜单
              </span>
            </div>
            <TactileButton
              type="button"
              disabled={busyAction !== null}
              onClick={handleRefreshLiveShops}
              className="btn-meituan-soft inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full px-3 py-1 font-bold transition-colors disabled:opacity-60"
            >
              <RefreshCw
                size={12}
                aria-hidden="true"
                className={busyAction === 'refreshShops' ? 'motion-safe:animate-spin' : ''}
              />
              <span>{busyAction === 'refreshShops' ? '同步中…' : '刷新附近真店'}</span>
            </TactileButton>
          </div>
        )}

        {primaryProviders.length ? (
          <div className="overflow-hidden rounded-[24px] border border-slate-900/[0.07] bg-white shadow-[0_6px_22px_-12px_rgba(15,23,42,0.08)]">
            <div className="divide-y divide-orange-900/[0.06]">
              {primaryProviders.map(provider => {
                const isLiveMeituan =
                  provider.key === 'meituan' &&
                  provider.status === 'authorized' &&
                  provider.restaurantCount > 0;
                return (
                  <div
                    key={provider.key}
                    className={`flex items-center justify-between gap-3 px-4 py-3 text-xs ${
                      isLiveMeituan ? 'bg-gradient-to-r from-emerald-50/55 via-white to-amber-50/35' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        {isLiveMeituan && (
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 shrink-0 rounded-full bg-emerald-500"
                          />
                        )}
                        <strong className="block truncate font-bold text-slate-900">
                          {provider.name}
                        </strong>
                      </div>
                      <span className="mt-0.5 block text-slate-600 tabular-nums">
                        {provider.restaurantCount} 家可选门店 ·{' '}
                        {provider.lastSyncedAt
                          ? `更新于 ${new Date(provider.lastSyncedAt).toLocaleTimeString('zh-CN', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}`
                          : '等待同步'}
                      </span>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 font-semibold ${
                        provider.status === 'authorized'
                          ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70'
                          : provider.status === 'error'
                            ? 'bg-rose-50 text-rose-700 ring-1 ring-rose-200/70'
                            : 'bg-[#F4EFE8] text-slate-700 ring-1 ring-orange-900/[0.06]'
                      }`}
                    >
                      {isLiveMeituan
                        ? '附近真店 · 生效中'
                        : provider.status === 'authorized'
                          ? '已连接待同步'
                          : provider.status === 'error'
                            ? '需重新连接'
                            : '演示门店'}
                    </span>
                  </div>
                );
              })}
            </div>

            {demoFallbackProviders.length > 0 && (
              <div className="border-t border-orange-900/[0.06] bg-[#FAF7F2]/75 px-4 py-2 text-[11px] text-slate-500">
                <button
                  type="button"
                  aria-expanded={showDemoProviders}
                  onClick={() => setShowDemoProviders(prev => !prev)}
                  className="pressable flex w-full items-center justify-between gap-2 py-0.5 text-left font-medium text-slate-500 transition-colors hover:text-slate-700"
                >
                  <span className="truncate tabular-nums">
                    已优先使用美团真店 · 备用演示库（{demoFallbackShopCount} 家）已收起
                  </span>
                  <ChevronDown
                    size={12}
                    aria-hidden="true"
                    className={`shrink-0 transition-transform duration-200 ${
                      showDemoProviders ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                <CollapsePresence show={showDemoProviders}>
                  <div className="mt-2 space-y-1.5 border-t border-orange-900/[0.06] pt-2">
                    {demoFallbackProviders.map(provider => (
                      <div
                        key={provider.key}
                        className="flex items-center justify-between gap-2 text-[11px] text-slate-500"
                      >
                        <span className="truncate">
                          {provider.name}（{provider.restaurantCount} 家 · 仅作离线兜底）
                        </span>
                        <span className="shrink-0 rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-medium text-slate-500 ring-1 ring-slate-900/[0.06]">
                          备用演示
                        </span>
                      </div>
                    ))}
                  </div>
                </CollapsePresence>
              </div>
            )}
          </div>
        ) : (
          <EmptyState title="暂无门店来源" description="连接美团后这里会显示附近真店状态。" />
        )}
      </section>

      <div className="flex items-start gap-2.5 rounded-[22px] border border-orange-200/60 bg-[#FFF9F2] p-3.5 text-xs text-slate-700">
        <Sparkles size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-orange-700" />
        <p className="text-pretty leading-relaxed">
          连上美团后，切换顶部地址就会自动刷新你附近的真实外卖门店。
        </p>
      </div>
    </div>
  );
}
