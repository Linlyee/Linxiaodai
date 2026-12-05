import {
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  CornerDownLeft,
  Delete,
  ExternalLink,
  Loader2,
  LocateFixed,
  LockKeyhole,
  LogOut,
  MapPin,
  Monitor,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Store,
  X,
  XCircle,
} from 'lucide-react';
import {
  api,
  type LocationSearchItem,
  type MeituanLiveViewFrame,
  type MeituanStatusResponse,
} from '../../api';
import type { Order } from '../../types';
import { SPRING_SNAPPY } from '../motion';
import { SpringModal, TactileButton } from '../primitives';

export interface MeituanAuthSuccessOptions {
  forceRefresh?: boolean;
  explicitLogout?: boolean;
  sessionExpired?: boolean;
}

interface MeituanAuthModalProps {
  open?: boolean;
  initialTab?: 'live' | 'sms';
  initialVerifyUrl?: string;
  onClose: () => void;
  onSuccess: (loggedIn: boolean, opts?: MeituanAuthSuccessOptions) => void;
  onAddressSynced?: (
    address: string,
    forceOverwrite?: boolean,
    coords?: {
      lat: number | null;
      lng: number | null;
      source?: 'gps' | 'manual' | 'meituan_synced' | 'ip';
    },
  ) => void;
  onOrdersSynced?: (orders: Order[], count: number) => void;
  onGoMarketplace?: () => void;
  onToast?: (message: string) => void;
}

function formatPoiLabel(item: LocationSearchItem): string {
  const name = (item.name || '').trim();
  const addr = (item.address || '').trim();
  const city = (item.city || '').trim();
  if (!name) return addr;
  if (addr && addr.includes(name)) return addr;
  const shortCity = city.replace(/市$/, '');
  if (city && shortCity && !name.includes(shortCity)) {
    return `${city} ${name}`;
  }
  return name;
}

export function MeituanAuthModal({
  open = true,
  initialTab = 'live',
  initialVerifyUrl = '',
  onClose,
  ...rest
}: MeituanAuthModalProps) {
  const [wideModal, setWideModal] = useState(initialTab === 'live' && !initialVerifyUrl);

  return (
    <SpringModal
      open={open}
      onClose={onClose}
      labelledBy="meituan-auth-title"
      maxWidth={wideModal ? 'max-w-xl' : 'max-w-md'}
    >
      <MeituanAuthModalBody
        initialTab={initialTab}
        initialVerifyUrl={initialVerifyUrl}
        onClose={onClose}
        onWideChange={setWideModal}
        {...rest}
      />
    </SpringModal>
  );
}

function MeituanAuthModalBody({
  initialTab = 'live',
  initialVerifyUrl = '',
  onClose,
  onWideChange,
  onSuccess,
  onAddressSynced,
  onOrdersSynced,
  onGoMarketplace,
  onToast,
}: Omit<MeituanAuthModalProps, 'open'> & { onWideChange?: (wide: boolean) => void }) {
  const [tab, setTab] = useState<'live' | 'sms'>(initialTab);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [cookieDraft, setCookieDraft] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [needsCaptchaPrompt, setNeedsCaptchaPrompt] = useState(false);
  const [liveFrame, setLiveFrame] = useState<MeituanLiveViewFrame | null>(null);
  const [liveMode, setLiveMode] = useState<'h5' | 'pc' | 'verify' | 'current'>(
    initialVerifyUrl ? 'verify' : 'pc',
  );
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveTextDraft, setLiveTextDraft] = useState('');
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);
  const [manualAddress, setManualAddress] = useState('');
  const [poiResults, setPoiResults] = useState<LocationSearchItem[]>([]);
  const [poiSearching, setPoiSearching] = useState(false);
  const [poiOpen, setPoiOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [justConnected, setJustConnected] = useState(false);
  const [status, setStatus] = useState<MeituanStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState('');
  const [busy, setBusy] = useState<
    | 'send'
    | 'verify'
    | 'window'
    | 'closeWindow'
    | 'openVerify'
    | 'loc'
    | 'sync'
    | 'logout'
    | 'recheck'
    | 'cookie'
    | null
  >(null);
  const [feedback, setFeedback] = useState('');
  const [warning, setWarning] = useState('');
  const [error, setError] = useState('');
  const [windowClosedNotice, setWindowClosedNotice] = useState(false);
  const [verifyNeeded, setVerifyNeeded] = useState<{ url: string } | null>(
    initialVerifyUrl ? { url: initialVerifyUrl } : null,
  );

  const prevLoggedInRef = useRef<boolean | null>(null);
  const loggedInNowRef = useRef<boolean>(false);
  const prevBrowserOpenRef = useRef<boolean>(false);
  const initialSyncedAddrRef = useRef<string>('');
  const liveImgRef = useRef<HTMLImageElement | null>(null);
  const liveDragStartRef = useRef<{ x: number; y: number; clientX: number; clientY: number } | null>(
    null,
  );
  const liveInputInFlightRef = useRef(false);
  const liveStartInFlightRef = useRef(false);
  const framePollInFlightRef = useRef(false);
  const attemptedLiveKeyRef = useRef<string | null>(null);
  const poiSeqRef = useRef(0);
  const suppressPoiRef = useRef(false);
  const focusCodeTimerRef = useRef<number | null>(null);
  const onSuccessRef = useRef(onSuccess);
  const onAddressSyncedRef = useRef(onAddressSynced);

  useEffect(() => {
    onSuccessRef.current = onSuccess;
  }, [onSuccess]);

  useEffect(() => {
    onAddressSyncedRef.current = onAddressSynced;
  }, [onAddressSynced]);

  // Widen modal on PC QR/password mode so QR codes and inputs are crisp and easy to scan
  useEffect(() => {
    const isWide = !status?.loggedIn && !justConnected && tab === 'live' && liveMode === 'pc';
    onWideChange?.(isWide);
  }, [status?.loggedIn, justConnected, tab, liveMode, onWideChange]);

  const refreshStatus = useCallback(async (opts: { silent?: boolean } = {}) => {
    try {
      const next = await api.meituanStatus();
      setStatus(next);
      setStatusError('');
      setStatusLoading(false);
      loggedInNowRef.current = next.loggedIn;

      const isWindowOpen = Boolean(next.browserOpen || next.nativeBrowserOpen);

      if (prevBrowserOpenRef.current && !isWindowOpen && !next.loggedIn) {
        setWindowClosedNotice(true);
      } else if (next.loggedIn || isWindowOpen) {
        setWindowClosedNotice(false);
      }
      prevBrowserOpenRef.current = isWindowOpen;

      if (next.needsVerification) {
        setVerifyNeeded({ url: next.verifyUrl || '' });
      } else if (next.loggedIn && !next.needsVerification) {
        setVerifyNeeded(null);
      }

      if (prevLoggedInRef.current === null) {
        prevLoggedInRef.current = next.loggedIn;
        onSuccessRef.current(next.loggedIn, { sessionExpired: next.sessionExpired });
      } else if (prevLoggedInRef.current !== next.loggedIn) {
        const becameLoggedIn = !prevLoggedInRef.current && next.loggedIn;
        prevLoggedInRef.current = next.loggedIn;
        if (becameLoggedIn) setJustConnected(true);
        onSuccessRef.current(next.loggedIn, {
          forceRefresh: next.loggedIn,
          sessionExpired: next.sessionExpired,
        });
      }

      const firstAddr = next.syncedAddresses?.[0];
      if (
        firstAddr?.address &&
        firstAddr.address !== initialSyncedAddrRef.current &&
        onAddressSyncedRef.current
      ) {
        initialSyncedAddrRef.current = firstAddr.address;
        onAddressSyncedRef.current(firstAddr.address, false, {
          lat: firstAddr.lat,
          lng: firstAddr.lng,
          source: 'meituan_synced',
        });
      }
    } catch (reason) {
      setStatusLoading(false);
      if (!opts.silent) {
        setStatusError(reason instanceof Error ? reason.message : '读取美团连接状态失败，请重试');
      }
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const anyBrowserOpen = Boolean(status?.browserOpen || status?.nativeBrowserOpen);

  // Poll ONLY while the external assisted browser window is open (skip while tab is hidden)
  useEffect(() => {
    if (!anyBrowserOpen) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void refreshStatus({ silent: true });
    }, 2500);
    return () => window.clearInterval(timer);
  }, [anyBrowserOpen, refreshStatus]);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = window.setTimeout(() => setCountdown(v => Math.max(0, v - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown]);

  // Debounced POI search inside the modal's manual location picker
  useEffect(() => {
    if (!locationPickerOpen) return;
    const q = manualAddress.trim();
    if (suppressPoiRef.current) {
      suppressPoiRef.current = false;
      return;
    }
    if (q.length < 2) {
      setPoiResults([]);
      setPoiSearching(false);
      setPoiOpen(false);
      return;
    }
    const seq = ++poiSeqRef.current;
    setPoiSearching(true);
    const timer = window.setTimeout(() => {
      api
        .locationSearch(q, undefined, 8)
        .then(res => {
          if (seq !== poiSeqRef.current) return;
          setPoiResults(res.items || []);
          setPoiOpen(true);
        })
        .catch(() => {
          if (seq !== poiSeqRef.current) return;
          setPoiResults([]);
        })
        .finally(() => {
          if (seq === poiSeqRef.current) setPoiSearching(false);
        });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [manualAddress, locationPickerOpen]);

  const applyLocation = async (
    lat: number | null,
    lng: number | null,
    address: string,
    source: 'gps' | 'manual' | 'meituan_synced' | 'ip',
    opts: { clearManualInput?: boolean; coordType?: 'wgs84' | 'gcj02'; customFeedback?: string } = {},
  ) => {
    const trimmed = address.trim();
    if (!trimmed) return;
    setBusy('loc');
    setError('');
    setWarning('');
    setPoiOpen(false);
    try {
      const res = await api.meituanSetLocation(lat, lng, trimmed, source, opts.coordType);
      onAddressSynced?.(res.location?.address || trimmed, true, {
        lat: res.location?.lat ?? lat,
        lng: res.location?.lng ?? lng,
        source,
      });
      if (res.warning || res.resolved === false) {
        setWarning(
          res.warning ||
            '暂未精确识别该地址的地图位置，建议从搜索下拉列表点选具体写字楼/小区，或先选择下方热门城市。',
        );
      } else {
        setFeedback(opts.customFeedback || `已切换找店位置：${res.location?.address || trimmed}`);
        if (opts.clearManualInput) setManualAddress('');
        setLocationPickerOpen(false);
      }
      await refreshStatus({ silent: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '位置保存失败，请重试');
    } finally {
      setBusy(null);
    }
  };

  const handleSelectPoi = (item: LocationSearchItem) => {
    const label = formatPoiLabel(item);
    suppressPoiRef.current = true;
    setManualAddress(label);
    setPoiOpen(false);
    void applyLocation(item.lat, item.lng, label, 'manual', {
      clearManualInput: true,
      coordType: 'gcj02',
    });
  };

  const handleManualAddressSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = manualAddress.trim();
    if (!trimmed || busy === 'loc') return;
    const matchedPoi = poiResults.find(
      item => formatPoiLabel(item) === trimmed || item.name === trimmed || item.address === trimmed,
    );
    if (matchedPoi) {
      void applyLocation(matchedPoi.lat, matchedPoi.lng, trimmed, 'manual', {
        clearManualInput: true,
        coordType: 'gcj02',
      });
    } else {
      void applyLocation(null, null, trimmed, 'manual', { clearManualInput: true });
    }
  };

  const fallbackModalToIpLocation = async () => {
    try {
      const ip = await api.locationIp(true);
      if (ip.ok && ip.address) {
        await applyLocation(ip.lat, ip.lng, ip.address, 'ip', {
          coordType: 'gcj02',
          customFeedback: `电脑未开启精确 GPS，已按网络为你定位到「${ip.address}」，可在手动选址中微调`,
        });
        return;
      }
    } catch {
      // fall through
    }
    setError('暂时无法自动定位，请点「手动选址」搜索你的小区或城市');
    setLocationPickerOpen(true);
    setBusy(null);
  };

  const locateByGps = () => {
    if (busy === 'loc') return;
    setBusy('loc');
    setError('');
    setWarning('');
    if (!navigator.geolocation) {
      void fallbackModalToIpLocation();
      return;
    }
    navigator.geolocation.getCurrentPosition(
      pos => {
        void (async () => {
          try {
            const geo = await api.locationReverseGeocode(
              pos.coords.latitude,
              pos.coords.longitude,
              'wgs84',
            );
            if (geo.ok && geo.address) {
              await applyLocation(geo.lat, geo.lng, geo.address, 'gps', { coordType: 'gcj02' });
              return;
            }
            const ip = await api.locationIp(false).catch(() => null);
            const fallbackName = ip?.ok && ip.address ? `${ip.address}附近` : '当前位置附近';
            await applyLocation(pos.coords.latitude, pos.coords.longitude, fallbackName, 'gps', {
              coordType: 'wgs84',
            });
          } catch {
            await fallbackModalToIpLocation();
          }
        })();
      },
      () => {
        void fallbackModalToIpLocation();
      },
      { enableHighAccuracy: false, timeout: 5000 },
    );
  };

  const applyLiveFrameResult = useCallback(
    async (res: MeituanLiveViewFrame) => {
      if (res.loggedIn || res.justLoggedIn) {
        loggedInNowRef.current = true;
        setLiveFrame(null);
        setNeedsCaptchaPrompt(false);
        setVerifyNeeded(null);
        setJustConnected(true);
        prevLoggedInRef.current = true;
        onSuccessRef.current(true, { forceRefresh: true });
        const extra = res.syncedShops ? `，已同步 ${res.syncedShops} 家附近真店` : '';
        const msg = `${res.message || '美团账号已连上！'}${extra}`;
        setFeedback(msg);
        onToast?.(msg);
        if (res.syncWarning) setWarning(res.syncWarning);
        if (res.addresses?.length && res.addresses[0].address) {
          const first = res.addresses[0];
          onAddressSyncedRef.current?.(first.address, false, {
            lat: first.lat,
            lng: first.lng,
            source: 'meituan_synced',
          });
        }
        await refreshStatus({ silent: true });
        return;
      }
      setLiveFrame(res);
    },
    [onToast, refreshStatus],
  );

  const startLiveScreen = useCallback(
    async (mode: 'h5' | 'pc' | 'verify' | 'current' = 'pc', url = '') => {
      if (liveStartInFlightRef.current) return;
      liveStartInFlightRef.current = true;
      attemptedLiveKeyRef.current = `${mode}:${url}`;
      setLiveLoading(true);
      setLiveMode(mode);
      setError('');
      try {
        const res = await api.meituanLiveViewStart(mode, url);
        await applyLiveFrameResult(res);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : '加载美团登录画面失败，点「重新载入」再试一次');
      } finally {
        liveStartInFlightRef.current = false;
        setLiveLoading(false);
      }
    },
    [applyLiveFrameResult],
  );

  const handleOpenVerify = async (url = '') => {
    const targetUrl = url || verifyNeeded?.url || status?.verifyUrl || '';
    setTab('live');
    await startLiveScreen(targetUrl ? 'verify' : 'current', targetUrl);
  };

  const sendLiveInput = useCallback(
    async (action: Parameters<typeof api.meituanLiveViewInput>[0]) => {
      if (liveInputInFlightRef.current) return;
      liveInputInFlightRef.current = true;
      setLiveBusy(true);
      try {
        const res = await api.meituanLiveViewInput(action);
        await applyLiveFrameResult(res);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : '操作没有送达，请再试一次');
      } finally {
        liveInputInFlightRef.current = false;
        setLiveBusy(false);
      }
    },
    [applyLiveFrameResult],
  );

  const effectiveVerifyUrl = verifyNeeded?.url || status?.verifyUrl || '';

  // Auto-start live screen ONCE per mode/url key (guarded by ref — never loops on error!)
  useEffect(() => {
    if (tab !== 'live' || statusLoading || status?.loggedIn || justConnected) return;
    const targetUrl = liveMode === 'verify' ? (initialVerifyUrl || effectiveVerifyUrl) : '';
    const desiredKey = `${liveMode}:${targetUrl}`;
    if (attemptedLiveKeyRef.current === desiredKey) return;
    attemptedLiveKeyRef.current = desiredKey;
    void startLiveScreen(liveMode, targetUrl);
  }, [
    tab,
    statusLoading,
    status?.loggedIn,
    justConnected,
    liveMode,
    initialVerifyUrl,
    effectiveVerifyUrl,
    startLiveScreen,
  ]);

  // Poll live frames every 1.4s with in-flight & visibility guard (never piles up overlapping requests)
  useEffect(() => {
    if (tab !== 'live' || !liveFrame?.active || status?.loggedIn || justConnected) return;
    const timer = window.setInterval(() => {
      if (
        document.hidden ||
        liveInputInFlightRef.current ||
        framePollInFlightRef.current ||
        loggedInNowRef.current
      ) {
        return;
      }
      framePollInFlightRef.current = true;
      api
        .meituanLiveViewFrame()
        .then(res => applyLiveFrameResult(res))
        .catch(() => undefined)
        .finally(() => {
          framePollInFlightRef.current = false;
        });
    }, 1400);
    return () => window.clearInterval(timer);
  }, [tab, liveFrame?.active, status?.loggedIn, justConnected, applyLiveFrameResult]);

  useEffect(() => {
    return () => {
      if (focusCodeTimerRef.current !== null) {
        window.clearTimeout(focusCodeTimerRef.current);
        focusCodeTimerRef.current = null;
      }
      api.meituanLiveViewStop().catch(() => undefined);
    };
  }, []);

  const mapPointerToViewport = (event: PointerEvent<HTMLImageElement>) => {
    const img = liveImgRef.current;
    if (!img || !liveFrame) return null;
    const rect = img.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = ((event.clientX - rect.left) / rect.width) * liveFrame.width;
    const y = ((event.clientY - rect.top) / rect.height) * liveFrame.height;
    return {
      x: Math.max(1, Math.min(liveFrame.width - 1, Math.round(x))),
      y: Math.max(1, Math.min(liveFrame.height - 1, Math.round(y))),
    };
  };

  const handleLivePointerDown = (event: PointerEvent<HTMLImageElement>) => {
    const pt = mapPointerToViewport(event);
    if (!pt) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    liveDragStartRef.current = { ...pt, clientX: event.clientX, clientY: event.clientY };
  };

  const handleLivePointerUp = (event: PointerEvent<HTMLImageElement>) => {
    const start = liveDragStartRef.current;
    liveDragStartRef.current = null;
    const end = mapPointerToViewport(event);
    if (!start || !end) return;
    const dist = Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY);
    if (dist >= 10) {
      void sendLiveInput({ type: 'drag', x: start.x, y: start.y, toX: end.x, toY: end.y });
    } else {
      void sendLiveInput({ type: 'click', x: end.x, y: end.y });
    }
  };

  // Never intercept Tab or Escape so keyboard users can always leave the canvas or close the modal
  const handleLiveKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement)?.tagName === 'INPUT') return;
    if (event.key === 'Tab' || event.key === 'Escape') return;
    const special = ['Backspace', 'Enter', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
    if (special.includes(event.key)) {
      event.preventDefault();
      void sendLiveInput({ type: 'key', key: event.key });
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      void sendLiveInput({ type: 'text', text: event.key });
    }
  };

  const handleLiveTextSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!liveTextDraft) return;
    const payload = liveTextDraft;
    setLiveTextDraft('');
    void sendLiveInput({ type: 'text', text: payload });
  };

  const handleCloseWindow = async () => {
    setBusy('closeWindow');
    setError('');
    try {
      await api.meituanCloseWindow();
      setFeedback('已关闭电脑浏览器登录窗口');
      await refreshStatus({ silent: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '关闭窗口失败，请手动关闭');
    } finally {
      setBusy(null);
    }
  };

  const handleSendCode = async () => {
    const clean = phone.replace(/\D/g, '');
    if (clean.length !== 11) {
      setError('请输入正确的 11 位手机号');
      return;
    }
    setBusy('send');
    setError('');
    setWarning('');
    setFeedback('');
    setNeedsCaptchaPrompt(false);
    try {
      const res = await api.meituanSendSmsCode(clean);
      if (res.alreadyLoggedIn) {
        setFeedback(res.message);
        await refreshStatus({ silent: true });
      } else if (res.sent) {
        setFeedback(res.message);
        setCountdown(60);
        if (focusCodeTimerRef.current !== null) {
          window.clearTimeout(focusCodeTimerRef.current);
        }
        focusCodeTimerRef.current = window.setTimeout(() => {
          focusCodeTimerRef.current = null;
          document.getElementById('mt-code')?.focus();
        }, 80);
      } else if (res.needsCaptcha) {
        setNeedsCaptchaPrompt(true);
        setWarning(res.message);
      } else {
        setError(res.message);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '发送验证码失败，请重试');
    } finally {
      setBusy(null);
    }
  };

  const handleAuthActionResult = async (
    res: {
      loggedIn: boolean;
      message: string;
      syncedShops?: number;
      syncWarning?: string | null;
      addresses?: Array<{ address: string; lat: number | null; lng: number | null }>;
      needsVerification?: boolean;
      verifyUrl?: string | null;
    },
    onLoggedInSuccess?: () => void,
  ) => {
    prevLoggedInRef.current = res.loggedIn;
    loggedInNowRef.current = res.loggedIn;
    onSuccess(res.loggedIn, { forceRefresh: res.loggedIn });

    if (res.needsVerification) {
      setVerifyNeeded({ url: res.verifyUrl || '' });
    } else if (res.loggedIn) {
      setVerifyNeeded(null);
    }

    if (res.syncWarning) {
      setWarning(res.syncWarning);
    }

    if (res.loggedIn) {
      setJustConnected(true);
      const extra = res.syncedShops ? `，已同步 ${res.syncedShops} 家附近真店` : '';
      const msg = `${res.message}${extra}`;
      setFeedback(msg);
      onToast?.(msg);
      if (res.addresses?.length && res.addresses[0].address) {
        const first = res.addresses[0];
        onAddressSynced?.(first.address, false, {
          lat: first.lat,
          lng: first.lng,
          source: 'meituan_synced',
        });
      }
      onLoggedInSuccess?.();
    } else {
      setError(res.message || '尚未检测到登录完成，请稍后再试');
    }
    await refreshStatus({ silent: true });
  };

  const handleVerifySms = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy('verify');
    setError('');
    setWarning('');
    setFeedback('');
    try {
      const res = await api.meituanVerifySmsCode(phone, code);
      await handleAuthActionResult(res, () => {
        setCode('');
        setNeedsCaptchaPrompt(false);
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '登录验证失败，请核对验证码');
    } finally {
      setBusy(null);
    }
  };

  const handleOpenWindow = async (prefill = '') => {
    setBusy('window');
    setError('');
    setWarning('');
    setFeedback('');
    setWindowClosedNotice(false);
    try {
      const res = await api.meituanOpenLogin(prefill);
      if (res.browserOpen === false) {
        setError(res.message || '暂时无法弹出电脑浏览器，建议直接使用上方「站内扫码 / 密码登录」');
      } else {
        setFeedback(res.message || '已打开电脑浏览器登录页，登录完成后回到这里即可自动连接');
      }
      await refreshStatus({ silent: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '打开浏览器窗口失败，可直接用站内扫码登录');
    } finally {
      setBusy(null);
    }
  };

  const handleImportCookie = async (event: FormEvent) => {
    event.preventDefault();
    if (!cookieDraft.trim() || busy) return;
    setBusy('cookie');
    setError('');
    setWarning('');
    setFeedback('');
    try {
      const res = await api.meituanImportCookie(cookieDraft);
      await handleAuthActionResult(res, () => {
        setCookieDraft('');
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '导入失败，请检查粘贴内容是否完整');
    } finally {
      setBusy(null);
    }
  };

  const handleRecheckSession = async () => {
    setBusy('recheck');
    setError('');
    setWarning('');
    setFeedback('');
    setWindowClosedNotice(false);
    try {
      const res = await api.meituanVerifySession();
      await handleAuthActionResult(res);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '检查连接状态失败，请稍后重试');
    } finally {
      setBusy(null);
    }
  };

  const handleSyncOrders = async () => {
    setBusy('sync');
    setError('');
    setWarning('');
    try {
      const res = await api.meituanSyncOrders();
      if (res.needsVerification) {
        setVerifyNeeded({ url: res.verifyUrl || '' });
      }
      if (res.syncWarning) {
        setWarning(res.syncWarning);
      }
      if (res.sessionExpired) {
        onSuccess(false, { sessionExpired: true });
      }
      onOrdersSynced?.(res.orders, res.syncedCount);
      setFeedback(
        res.syncedCount > 0
          ? `已同步 ${res.syncedCount} 笔美团订单到订单抽屉`
          : '已检查美团订单列表，目前暂无新订单',
      );
      await refreshStatus({ silent: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '同步订单失败，请重试');
      await refreshStatus({ silent: true });
    } finally {
      setBusy(null);
    }
  };

  const handleLogout = async () => {
    setBusy('logout');
    setError('');
    setWarning('');
    try {
      await api.meituanLogout();
      prevLoggedInRef.current = false;
      loggedInNowRef.current = false;
      attemptedLiveKeyRef.current = null;
      setJustConnected(false);
      setConfirmLogout(false);
      onSuccess(false, { forceRefresh: true, explicitLogout: true });
      setVerifyNeeded(null);
      setFeedback('已退出美团账号，你可以随时重新连接');
      await refreshStatus({ silent: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '退出失败，请重试');
    } finally {
      setBusy(null);
    }
  };

  const locLabel =
    status?.location?.address ||
    (status?.location?.source === 'default' ? '未指定位置（点击切换）' : '已定位');

  const showVerifyBanner = Boolean(verifyNeeded || status?.needsVerification);
  const isLoggedIn = Boolean(status?.loggedIn || justConnected);

  const authTabs = [
    { key: 'live', label: '站内扫码 / 密码登录', icon: Monitor },
    { key: 'sms', label: '手机号验证码登录', icon: Smartphone },
  ] as const;

  const fieldFocusRing =
    'focus-visible:border-orange-600 focus-visible:bg-white focus-visible:ring-2 focus-visible:ring-orange-600/35 focus-visible:outline-none';

  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="badge-meituan-soft flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl shadow-2xs">
            <Store size={20} aria-hidden="true" />
          </span>
          <div>
            <h2 id="meituan-auth-title" className="display-heading text-lg font-extrabold text-slate-900">
              连接美团账号
            </h2>
            <p className="text-pretty text-xs text-slate-600">
              连上后即可查看你附近的真实外卖门店与订单进度
            </p>
          </div>
        </div>
        <TactileButton
          type="button"
          aria-label="关闭美团账号窗口"
          onClick={onClose}
          className="hit-expand flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-slate-900/10 bg-white text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
        >
          <X size={16} aria-hidden="true" />
        </TactileButton>
      </div>

      {/* Initial loading skeleton */}
      {statusLoading ? (
        <div className="mt-4 space-y-3" aria-busy="true" aria-live="polite">
          <div className="flex items-center gap-2 rounded-2xl border border-slate-900/[0.08] bg-[#FAF7F2] p-4 text-xs text-slate-600">
            <Loader2
              size={15}
              className="motion-safe:animate-spin text-orange-700"
              aria-hidden="true"
            />
            <span>正在检查美团连接状态与定位…</span>
          </div>
          <div className="skeleton-shimmer h-24 rounded-2xl" />
          <div className="skeleton-shimmer h-28 rounded-2xl" />
        </div>
      ) : statusError && !status ? (
        <div className="mt-4 space-y-3 rounded-2xl border border-red-200 bg-red-50/80 p-4 text-xs text-red-800">
          <div className="flex items-start gap-2">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-red-600" aria-hidden="true" />
            <div>
              <strong className="block font-bold">暂时无法检查美团连接状态</strong>
              <p className="mt-0.5">{statusError}</p>
            </div>
          </div>
          <TactileButton
            type="button"
            onClick={() => {
              setStatusLoading(true);
              void refreshStatus();
            }}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-red-700 px-3.5 py-2 font-semibold text-white hover:bg-red-600"
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>重新检查</span>
          </TactileButton>
        </div>
      ) : (
        <>
          {/* Progressive Location Switcher inside Modal */}
          <div className="mt-4 space-y-2.5 rounded-[22px] border border-slate-900/[0.08] bg-slate-50/85 p-3.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="inline-flex items-center gap-1 font-bold text-slate-800">
                  <MapPin size={13} className="text-orange-700" aria-hidden="true" />
                  当前找店位置
                </span>
                <p className="mt-0.5 truncate text-slate-600">{locLabel}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  aria-expanded={locationPickerOpen}
                  onClick={() => setLocationPickerOpen(v => !v)}
                  className="pressable rounded-full border border-slate-900/12 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-100"
                >
                  {locationPickerOpen ? '收起' : '手动选址'}
                </button>
                <button
                  type="button"
                  disabled={busy === 'loc'}
                  onClick={locateByGps}
                  className="pressable inline-flex items-center gap-1 rounded-full bg-orange-50 px-2.5 py-1.5 font-semibold text-orange-700 ring-1 ring-orange-200/80 hover:bg-orange-100 disabled:opacity-60"
                >
                  {busy === 'loc' ? (
                    <Loader2 size={12} className="motion-safe:animate-spin" aria-hidden="true" />
                  ) : (
                    <LocateFixed size={12} aria-hidden="true" />
                  )}
                  <span>{busy === 'loc' ? '定位中…' : '当前定位'}</span>
                </button>
              </div>
            </div>

            {/* Synced real Meituan addresses */}
            {status?.syncedAddresses && status.syncedAddresses.length > 0 && (
              <div className="space-y-1.5 border-t border-slate-900/[0.06] pt-2">
                <span className="block text-xs font-semibold text-emerald-700">
                  你的美团常用地址（点一下切换）：
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {status.syncedAddresses.slice(0, 4).map(addr => (
                    <button
                      key={addr.address}
                      type="button"
                      disabled={busy === 'loc'}
                      onClick={() => applyLocation(addr.lat, addr.lng, addr.address, 'meituan_synced')}
                      className="pressable max-w-full truncate rounded-full border border-emerald-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-emerald-50 disabled:opacity-60"
                    >
                      {addr.address}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Manual city/district & POI autocomplete picker */}
            {locationPickerOpen && (
              <div className="space-y-2 border-t border-slate-900/[0.06] pt-2.5">
                <div className="relative">
                  <form onSubmit={handleManualAddressSubmit} className="flex gap-1.5">
                    <label htmlFor="mt-manual-address" className="sr-only">
                      搜索找店地址
                    </label>
                    <input
                      id="mt-manual-address"
                      value={manualAddress}
                      onFocus={() => {
                        if (poiResults.length > 0) setPoiOpen(true);
                      }}
                      onChange={e => setManualAddress(e.target.value)}
                      aria-describedby="mt-manual-address-hint"
                      placeholder="搜全国任意小区、写字楼或商圈（如：武汉光谷）"
                      className={`min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-900/12 bg-white px-3 py-2 text-base text-slate-900 placeholder:text-slate-500 sm:text-sm ${fieldFocusRing}`}
                    />
                    <button
                      type="submit"
                      disabled={!manualAddress.trim() || busy === 'loc'}
                      className={`pressable min-h-[44px] shrink-0 rounded-xl px-3.5 py-2 text-xs font-semibold ${
                        !manualAddress.trim() || busy === 'loc'
                          ? 'bg-[#EFECE6] text-slate-500'
                          : 'btn-ink-warm'
                      }`}
                    >
                      确定
                    </button>
                  </form>

                  {poiOpen && (poiSearching || poiResults.length > 0) && (
                    <div
                      role="listbox"
                      aria-label="地点联想结果"
                      className="card-floating absolute top-full right-0 left-0 z-20 mt-1.5 max-h-52 overflow-y-auto rounded-xl p-1"
                    >
                      {poiSearching && poiResults.length === 0 ? (
                        <div className="flex items-center gap-2 px-3 py-2 text-xs text-slate-600">
                          <Loader2
                            size={12}
                            className="motion-safe:animate-spin text-orange-700"
                            aria-hidden="true"
                          />
                          <span>正在搜索地点…</span>
                        </div>
                      ) : (
                        poiResults.map((item, idx) => (
                          <button
                            key={`${item.name}-${item.lat}-${item.lng}-${idx}`}
                            type="button"
                            role="option"
                            aria-selected={false}
                            disabled={busy === 'loc'}
                            onMouseDown={e => e.preventDefault()}
                            onClick={() => handleSelectPoi(item)}
                            className="pressable flex min-h-[38px] w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-orange-50 disabled:opacity-60"
                          >
                            <Search
                              size={12}
                              aria-hidden="true"
                              className="mt-0.5 shrink-0 text-orange-700"
                            />
                            <div className="min-w-0 flex-1">
                              <strong className="block truncate font-semibold text-slate-900">
                                {item.name}
                              </strong>
                              {(item.city || item.district || item.address) && (
                                <span className="block truncate text-[11px] text-slate-600">
                                  {[item.city, item.district, item.address].filter(Boolean).join(' · ')}
                                </span>
                              )}
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>

                <span id="mt-manual-address-hint" className="sr-only">
                  输入后可从联想列表选择地点，或按确定切换附近门店定位
                </span>

                {/* Show ALL 10 preset cities */}
                <div className="flex flex-wrap gap-1.5">
                  {(status?.presetLocations || []).map(preset => (
                    <button
                      key={preset.label}
                      type="button"
                      disabled={busy === 'loc'}
                      onClick={() =>
                        applyLocation(preset.lat, preset.lng, preset.address, 'manual', {
                          coordType: 'gcj02',
                        })
                      }
                      className="pressable rounded-full bg-white px-2.5 py-1 text-xs font-medium text-slate-700 ring-1 ring-slate-900/10 hover:bg-orange-50 hover:text-orange-800 disabled:opacity-60"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Human Verification Recovery Banner */}
          {showVerifyBanner && (
            <div
              className="mt-3 space-y-2 rounded-[22px] border border-amber-200/90 bg-amber-50/90 p-3.5 text-xs text-amber-950"
              role="alert"
            >
              <div className="flex items-start gap-2">
                <ShieldAlert size={16} className="mt-0.5 shrink-0 text-amber-700" aria-hidden="true" />
                <div>
                  <strong className="block font-bold">美团需要完成一次安全验证</strong>
                  <p className="mt-0.5 leading-relaxed text-amber-900">
                    在下方站内画面滑动或点击完成验证，完成后点「我已完成验证」即可恢复附近真店。
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <TactileButton
                  type="button"
                  disabled={busy !== null || liveLoading}
                  onClick={() => handleOpenVerify(effectiveVerifyUrl)}
                  className="btn-meituan-soft inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 font-bold disabled:opacity-60"
                >
                  <Monitor size={13} aria-hidden="true" />
                  <span>{liveLoading ? '正在载入验证画面…' : '站内打开验证画面'}</span>
                </TactileButton>
                <TactileButton
                  type="button"
                  disabled={busy !== null}
                  onClick={handleRecheckSession}
                  className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-xl border border-amber-900/20 bg-white px-3 py-2 font-semibold text-amber-950 hover:bg-amber-100/60 disabled:opacity-60"
                >
                  <ShieldCheck size={13} aria-hidden="true" />
                  <span>{busy === 'recheck' ? '检查中…' : '我已完成验证'}</span>
                </TactileButton>
              </div>
            </div>
          )}

          {/* Active External Browser Indicator */}
          {anyBrowserOpen && (
            <div
              role="status"
              aria-live="polite"
              className="mt-3 flex items-center justify-between gap-2 rounded-2xl border border-amber-200/80 bg-amber-50/90 px-3.5 py-2.5 text-xs text-amber-900"
            >
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Loader2
                  size={13}
                  className="motion-safe:animate-spin text-amber-700"
                  aria-hidden="true"
                />
                <span>浏览器登录窗口已打开，登录完成后这里会自动连接…</span>
              </span>
              <button
                type="button"
                disabled={busy !== null}
                onClick={handleCloseWindow}
                className="pressable inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-300/90 bg-white px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100/70 disabled:opacity-60"
              >
                <XCircle size={12} aria-hidden="true" />
                <span>{busy === 'closeWindow' ? '关闭中…' : '关闭窗口'}</span>
              </button>
            </div>
          )}

          {/* Window Closed Before Login Prompt */}
          {windowClosedNotice && !isLoggedIn && !anyBrowserOpen && (
            <div
              role="status"
              className="mt-3 space-y-2 rounded-[22px] border border-amber-200/90 bg-amber-50/85 p-3 text-xs text-amber-950"
            >
              <p className="font-semibold">
                刚才的浏览器窗口已关闭。如果你刚刚登录成功，点「检查是否已连上」即可；也可以直接在站内扫码登录。
              </p>
              <div className="flex gap-2">
                <TactileButton
                  type="button"
                  disabled={busy !== null}
                  onClick={handleRecheckSession}
                  className="btn-ink-warm min-h-[38px] flex-1 rounded-xl py-2 font-semibold disabled:opacity-60"
                >
                  {busy === 'recheck' ? '检查中…' : '检查是否已连上'}
                </TactileButton>
                <TactileButton
                  type="button"
                  disabled={busy !== null}
                  onClick={() => handleOpenWindow(phone)}
                  className="btn-meituan-soft min-h-[38px] flex-1 rounded-xl py-2 font-bold disabled:opacity-60"
                >
                  重新打开浏览器
                </TactileButton>
              </div>
            </div>
          )}

          {isLoggedIn ? (
            <div className="mt-4 space-y-3.5">
              {/* Celebratory Connected Handoff Card */}
              <div className="rounded-[22px] border border-emerald-200 bg-gradient-to-br from-emerald-50/90 via-white to-orange-50/40 p-4 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-2xs">
                      {justConnected ? (
                        <Sparkles size={16} aria-hidden="true" />
                      ) : (
                        <CheckCircle2 size={16} aria-hidden="true" />
                      )}
                    </span>
                    <div>
                      <strong className="block text-sm font-extrabold text-emerald-950">
                        {justConnected
                          ? '已连上美团账号！正在为你同步美团常用地址与附近真店'
                          : '美团账号已连接'}
                      </strong>
                      <p className="text-pretty mt-1 leading-relaxed text-slate-700 tabular-nums">
                        当前已为你同步{' '}
                        <b className="text-slate-900">{status?.cachedShopCount ?? 0}</b> 家附近门店与{' '}
                        <b className="text-slate-900">{status?.cachedOrderCount ?? 0}</b> 笔订单，可随时刷新或切换位置。
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={handleRecheckSession}
                    className="pressable inline-flex shrink-0 items-center gap-1 rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-200 hover:bg-emerald-50 disabled:opacity-60"
                  >
                    <ShieldCheck size={12} aria-hidden="true" />
                    <span>{busy === 'recheck' ? '检查中…' : '检查状态'}</span>
                  </button>
                </div>
              </div>

              {onGoMarketplace && (
                <TactileButton
                  type="button"
                  onClick={() => {
                    onGoMarketplace();
                    onClose();
                  }}
                  className="btn-accent-primary flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-bold transition-[background,opacity,box-shadow]"
                >
                  <Store size={16} aria-hidden="true" />
                  <span>去看附近真店</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </TactileButton>
              )}

              <div className="grid grid-cols-2 gap-2">
                <TactileButton
                  type="button"
                  disabled={busy !== null}
                  onClick={handleSyncOrders}
                  className="btn-ink-warm flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-semibold disabled:opacity-60"
                >
                  <RefreshCw
                    size={14}
                    className={busy === 'sync' ? 'motion-safe:animate-spin' : ''}
                    aria-hidden="true"
                  />
                  <span>{busy === 'sync' ? '同步中…' : '同步美团订单'}</span>
                </TactileButton>
                {!confirmLogout ? (
                  <TactileButton
                    type="button"
                    disabled={busy !== null}
                    onClick={() => setConfirmLogout(true)}
                    className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-slate-900/12 bg-white py-2.5 text-xs font-semibold text-slate-700 hover:bg-red-50 hover:text-red-700 disabled:opacity-60"
                  >
                    <LogOut size={14} aria-hidden="true" />
                    <span>退出美团账号</span>
                  </TactileButton>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <TactileButton
                      type="button"
                      disabled={busy !== null}
                      onClick={handleLogout}
                      className="flex min-h-[42px] flex-1 items-center justify-center rounded-xl bg-red-700 px-2.5 py-2 text-xs font-bold text-white hover:bg-red-600 disabled:opacity-60"
                    >
                      {busy === 'logout' ? '退出中…' : '确认退出'}
                    </TactileButton>
                    <TactileButton
                      type="button"
                      disabled={busy !== null}
                      onClick={() => setConfirmLogout(false)}
                      className="flex min-h-[42px] items-center justify-center rounded-xl border border-slate-900/12 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                    >
                      取消
                    </TactileButton>
                  </div>
                )}
              </div>
              {confirmLogout && (
                <p role="status" className="text-xs text-red-700">
                  退出后会切换回演示门店，之后随时可以再次扫码连接。
                </p>
              )}
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              {/* Beginner-First 2-Tab Auth Switcher */}
              <div
                role="tablist"
                aria-label="美团登录方式"
                className="relative grid grid-cols-2 gap-1 rounded-2xl bg-slate-100 p-1 text-xs font-bold"
              >
                {authTabs.map(item => {
                  const Icon = item.icon;
                  const active = tab === item.key;
                  return (
                    <button
                      key={item.key}
                      id={`mt-tab-${item.key}`}
                      role="tab"
                      type="button"
                      aria-selected={active}
                      aria-controls={`mt-tabpanel-${item.key}`}
                      onClick={() => {
                        setTab(item.key);
                        setError('');
                        setFeedback('');
                        setWarning('');
                      }}
                      className={`pressable relative z-10 flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-2 py-2 whitespace-nowrap transition-colors ${
                        active ? 'text-slate-900' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="meituan-auth-tab"
                          transition={SPRING_SNAPPY}
                          className="absolute inset-0 -z-10 rounded-xl bg-white shadow-2xs"
                        />
                      )}
                      <Icon size={14} className="shrink-0" aria-hidden="true" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>

              {tab === 'live' ? (
                <div
                  id="mt-tabpanel-live"
                  role="tabpanel"
                  aria-labelledby="mt-tab-live"
                  className="space-y-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div
                      role="group"
                      aria-label="登录页面样式"
                      className="inline-flex rounded-xl bg-slate-100 p-0.5"
                    >
                      <button
                        type="button"
                        disabled={liveLoading}
                        aria-pressed={liveMode === 'pc'}
                        onClick={() => void startLiveScreen('pc')}
                        className={`pressable rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                          liveMode === 'pc'
                            ? 'btn-meituan-soft shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        扫码 / 密码
                      </button>
                      <button
                        type="button"
                        disabled={liveLoading}
                        aria-pressed={
                          liveMode === 'h5' || liveMode === 'current' || liveMode === 'verify'
                        }
                        onClick={() => void startLiveScreen('h5')}
                        className={`pressable rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                          liveMode === 'h5' || liveMode === 'current' || liveMode === 'verify'
                            ? 'btn-meituan-soft shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        手机登录页
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={liveLoading || liveBusy}
                        onClick={() => {
                          if (liveFrame?.active) {
                            void sendLiveInput({ type: 'reload' });
                          } else {
                            void startLiveScreen(liveMode);
                          }
                        }}
                        className="pressable inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-900/12 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        <RefreshCw
                          size={12}
                          className={liveLoading || liveBusy ? 'motion-safe:animate-spin' : ''}
                          aria-hidden="true"
                        />
                        <span>刷新画面</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={handleRecheckSession}
                        className="pressable btn-ink-warm inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold disabled:opacity-50"
                      >
                        <CheckCircle2 size={12} aria-hidden="true" />
                        <span>{busy === 'recheck' ? '检查中…' : '我已登录'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Interactive Embedded Meituan Viewport */}
                  <div
                    role="application"
                    aria-label="美团登录互动画面，支持直接扫码、点击与输入，按 Tab 可移出"
                    tabIndex={0}
                    onKeyDown={handleLiveKeyDown}
                    className="relative mx-auto overflow-hidden rounded-[22px] border border-slate-900/12 bg-white shadow-sm focus-visible:border-orange-600 focus-visible:ring-2 focus-visible:ring-orange-600/35 focus-visible:outline-none"
                    style={{ maxWidth: liveMode === 'pc' ? '100%' : '340px' }}
                  >
                    {liveLoading && !liveFrame?.image ? (
                      <div className="flex h-[340px] flex-col items-center justify-center gap-2 text-slate-600">
                        <Loader2
                          size={22}
                          className="motion-safe:animate-spin text-orange-700"
                          aria-hidden="true"
                        />
                        <span className="text-xs font-medium">正在打开美团官方登录画面…</span>
                      </div>
                    ) : liveFrame?.image ? (
                      <>
                        <img
                          ref={liveImgRef}
                          src={liveFrame.image}
                          alt="美团官方登录界面"
                          draggable={false}
                          onPointerDown={handleLivePointerDown}
                          onPointerUp={handleLivePointerUp}
                          className="block w-full cursor-pointer select-none touch-none"
                        />
                        {(liveBusy || liveLoading) && (
                          <div className="pointer-events-none absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-[#241E1B]/85 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                            <Loader2
                              size={11}
                              className="motion-safe:animate-spin"
                              aria-hidden="true"
                            />
                            <span>更新画面…</span>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="flex h-[240px] flex-col items-center justify-center gap-2.5 p-4 text-center text-slate-600">
                        <p className="text-pretty text-xs">
                          美团登录画面暂未载入，点一下重新载入即可扫码或输入密码登录。
                        </p>
                        <TactileButton
                          type="button"
                          disabled={liveLoading}
                          onClick={() => void startLiveScreen(liveMode)}
                          className="btn-meituan-soft min-h-[40px] rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-60"
                        >
                          重新载入
                        </TactileButton>
                      </div>
                    )}
                  </div>

                  {/* Text & Key Helper Bar */}
                  <form onSubmit={handleLiveTextSubmit} className="flex items-center gap-1.5">
                    <label htmlFor="mt-live-text" className="sr-only">
                      向美团画面填入文字
                    </label>
                    <input
                      id="mt-live-text"
                      type="text"
                      value={liveTextDraft}
                      onChange={e => setLiveTextDraft(e.target.value)}
                      aria-describedby="mt-live-text-hint"
                      placeholder="先点上面画面里的输入框，再在这里打字点「填入」"
                      className={`min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-900/12 bg-white px-3 py-2 text-base text-slate-900 placeholder:text-slate-500 sm:text-sm ${fieldFocusRing}`}
                    />
                    <button
                      type="submit"
                      disabled={!liveTextDraft || liveBusy}
                      className="pressable btn-meituan-soft min-h-[44px] shrink-0 rounded-xl px-3 py-2 text-xs font-bold disabled:opacity-45"
                    >
                      填入
                    </button>
                    <button
                      type="button"
                      title="退格"
                      aria-label="退格删除"
                      disabled={liveBusy}
                      onClick={() => void sendLiveInput({ type: 'key', key: 'Backspace' })}
                      className="pressable flex min-h-[44px] min-w-[40px] shrink-0 items-center justify-center rounded-xl border border-slate-900/12 bg-white p-2 text-slate-700 hover:bg-slate-50 focus-visible:border-orange-600 focus-visible:ring-2 focus-visible:ring-orange-600/35 focus-visible:outline-none disabled:opacity-45"
                    >
                      <Delete size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      title="回车确认"
                      aria-label="回车确认"
                      disabled={liveBusy}
                      onClick={() => void sendLiveInput({ type: 'key', key: 'Enter' })}
                      className="pressable flex min-h-[44px] min-w-[40px] shrink-0 items-center justify-center rounded-xl border border-slate-900/12 bg-white p-2 text-slate-700 hover:bg-slate-50 focus-visible:border-orange-600 focus-visible:ring-2 focus-visible:ring-orange-600/35 focus-visible:outline-none disabled:opacity-45"
                    >
                      <CornerDownLeft size={14} aria-hidden="true" />
                    </button>
                  </form>

                  <p id="mt-live-text-hint" className="text-xs text-slate-600">
                    用美团 App / 微信扫码，或直接点击画面输入账号密码即可；登录成功后会自动进入下一步。
                  </p>
                </div>
              ) : (
                <form
                  id="mt-tabpanel-sms"
                  role="tabpanel"
                  aria-labelledby="mt-tab-sms"
                  onSubmit={handleVerifySms}
                  className="space-y-3"
                >
                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-slate-700" htmlFor="mt-phone">
                      美团绑定手机号
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="mt-phone"
                        type="tel"
                        autoComplete="tel"
                        maxLength={11}
                        value={phone}
                        aria-describedby="mt-phone-hint"
                        onChange={e => setPhone(e.target.value.replace(/\D/g, ''))}
                        placeholder="输入 11 位手机号"
                        className={`min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-900/12 bg-slate-50/70 px-3.5 py-2.5 text-base text-slate-900 placeholder:text-slate-500 tabular-nums sm:text-sm ${fieldFocusRing}`}
                      />
                      <TactileButton
                        type="button"
                        disabled={busy !== null || countdown > 0 || phone.length !== 11}
                        onClick={handleSendCode}
                        className={`min-h-[44px] shrink-0 rounded-xl px-3.5 py-2.5 text-xs font-bold tabular-nums ${
                          busy !== null || countdown > 0 || phone.length !== 11
                            ? 'border border-slate-900/[0.08] bg-[#EFECE6] text-slate-500'
                            : 'btn-meituan-soft'
                        }`}
                      >
                        {busy === 'send'
                          ? '发送中…'
                          : countdown > 0
                            ? `${countdown}s 后重发`
                            : '获取验证码'}
                      </TactileButton>
                    </div>
                    <span id="mt-phone-hint" className="sr-only">
                      请输入 11 位中国大陆手机号用于接收美团短信验证码
                    </span>
                  </div>

                  {/* Inline Captcha Recovery */}
                  {needsCaptchaPrompt && (
                    <div
                      className="space-y-2 rounded-[22px] border border-amber-200/90 bg-amber-50/90 p-3 text-xs text-amber-950"
                      role="alert"
                    >
                      <div className="flex items-start gap-1.5">
                        <AlertTriangle
                          size={14}
                          className="mt-0.5 shrink-0 text-amber-700"
                          aria-hidden="true"
                        />
                        <p className="font-semibold">
                          {warning || '美团需要完成一次安全滑块验证，点下面按钮在站内滑动完成即可'}
                        </p>
                      </div>
                      <TactileButton
                        type="button"
                        disabled={busy !== null || liveLoading}
                        onClick={() => {
                          setTab('live');
                          void startLiveScreen('current');
                        }}
                        className="btn-meituan-soft inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl px-3 py-2 font-bold disabled:opacity-60"
                      >
                        <Monitor size={14} aria-hidden="true" />
                        <span>去站内画面完成验证 / 扫码登录</span>
                      </TactileButton>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-slate-700" htmlFor="mt-code">
                      短信验证码
                    </label>
                    <input
                      id="mt-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={code}
                      aria-describedby="mt-code-hint"
                      onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
                      placeholder="输入收到的 4~6 位验证码"
                      className={`min-h-[44px] w-full rounded-xl border border-slate-900/12 bg-slate-50/70 px-3.5 py-2.5 text-base tracking-widest text-slate-900 placeholder:text-slate-500 tabular-nums sm:text-sm ${fieldFocusRing}`}
                    />
                    <span id="mt-code-hint" className="sr-only">
                      输入短信收到的 4 到 6 位数字验证码
                    </span>
                  </div>

                  <TactileButton
                    type="submit"
                    disabled={busy !== null || phone.length !== 11 || code.length < 4}
                    className="btn-accent-primary flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl py-3 text-xs font-bold transition-[background,opacity,box-shadow] disabled:opacity-50"
                  >
                    <span>{busy === 'verify' ? '正在登录并同步附近真店…' : '确认登录并看附近真店'}</span>
                  </TactileButton>
                </form>
              )}

              {/* Collapsed Advanced Login Section for Power Users */}
              <details className="group rounded-[22px] border border-slate-900/[0.08] bg-slate-50/70 px-3.5 py-2.5 text-xs">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-semibold text-slate-700 select-none">
                  <span>更多 / 高级登录方式</span>
                  <ChevronDown
                    size={14}
                    aria-hidden="true"
                    className="shrink-0 text-slate-500 transition-transform group-open:rotate-180"
                  />
                </summary>

                <div className="mt-3 space-y-3 border-t border-slate-900/[0.07] pt-3">
                  {/* Option A: Desktop Browser Popup (Edge) */}
                  <div className="space-y-1.5 rounded-xl border border-slate-900/[0.07] bg-white p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <strong className="block font-bold text-slate-900">
                          电脑浏览器弹窗登录（Edge）
                        </strong>
                        <span className="text-[11px] text-slate-600">
                          在本机弹出独立浏览器窗口登录美团，适合习惯在浏览器操作的用户
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => handleOpenWindow(phone)}
                        className="pressable btn-ink-warm inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                      >
                        <ExternalLink size={12} aria-hidden="true" />
                        <span>{busy === 'window' ? '打开中…' : '打开窗口'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Option B: Import Browser Cookie (Developer) */}
                  <form
                    onSubmit={handleImportCookie}
                    className="space-y-2 rounded-xl border border-slate-900/[0.07] bg-white p-3"
                  >
                    <label
                      htmlFor="mt-cookie-input"
                      className="block font-bold text-slate-900"
                    >
                      导入浏览器 Cookie（开发者）
                    </label>
                    <p id="mt-cookie-hint" className="text-[11px] leading-relaxed text-slate-600">
                      已在浏览器登录{' '}
                      <code className="rounded bg-slate-100 px-1 text-slate-800">
                        h5.waimai.meituan.com
                      </code>{' '}
                      时，可粘贴请求头中的 Cookie 字符串快速导入：
                    </p>
                    <textarea
                      id="mt-cookie-input"
                      rows={2}
                      value={cookieDraft}
                      aria-describedby="mt-cookie-hint"
                      onChange={e => setCookieDraft(e.target.value)}
                      placeholder="粘贴完整 Cookie 字符串（包含 userId=...; token=...）"
                      className={`min-h-[68px] w-full resize-none rounded-xl border border-slate-900/12 bg-slate-50/70 p-2.5 text-base text-slate-900 placeholder:text-slate-500 sm:text-sm ${fieldFocusRing}`}
                    />
                    <TactileButton
                      type="submit"
                      disabled={busy !== null || cookieDraft.trim().length < 10}
                      className={`flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold transition-colors ${
                        busy !== null || cookieDraft.trim().length < 10
                          ? 'bg-[#EFECE6] text-slate-500'
                          : 'btn-ink-warm'
                      }`}
                    >
                      <span>{busy === 'cookie' ? '正在导入…' : '导入并连接'}</span>
                    </TactileButton>
                  </form>
                </div>
              </details>
            </div>
          )}

          {status?.lastError && !error && !isLoggedIn && (
            <p
              className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
              role="status"
            >
              上次同步提示：{status.lastError}
            </p>
          )}

          {warning && (
            <p
              className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
              role="status"
            >
              {warning}
            </p>
          )}

          {feedback && (
            <p
              role="status"
              aria-live="polite"
              className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800"
            >
              {feedback}
            </p>
          )}
          {error && (
            <p
              className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
              role="alert"
            >
              {error}
            </p>
          )}
        </>
      )}

      <footer className="mt-4 flex items-center gap-2 rounded-xl bg-slate-100/80 px-3 py-2 text-xs text-slate-600">
        <LockKeyhole size={13} className="shrink-0 text-slate-600" aria-hidden="true" />
        <span>账号登录状态仅保存在你自己的电脑上，不存密码、不经过第三方服务器，随时可退出。</span>
      </footer>
    </>
  );
}
