import { type FormEvent, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  LocateFixed,
  MapPin,
  Search,
  Store,
  Trash2,
  X,
} from 'lucide-react';
import { api, type LocationSearchItem } from '../../api';
import type { SavedAddressEntry } from '../../types';
import { SpringModal, TactileButton } from '../primitives';

export interface AddressSaveCoords {
  lat: number | null;
  lng: number | null;
  source?: 'gps' | 'manual' | 'meituan_synced' | 'ip';
  coordType?: 'wgs84' | 'gcj02';
}

export interface AddressSaveResult {
  ok?: boolean;
  resolved?: boolean;
  warning?: string;
}

interface AddressDialogProps {
  open?: boolean;
  currentAddress: string;
  recentAddresses: SavedAddressEntry[];
  onClose: () => void;
  onRemoveRecent: (value: string) => void;
  onSave: (
    value: string,
    coords?: AddressSaveCoords,
    opts?: { keepOpen?: boolean; silentToast?: boolean },
  ) => Promise<AddressSaveResult | void> | void;
}

function formatPoiDisplayAddress(item: LocationSearchItem): string {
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

export function AddressDialog({
  open = true,
  onClose,
  ...rest
}: AddressDialogProps) {
  return (
    <SpringModal open={open} onClose={onClose} labelledBy="address-dialog-title" maxWidth="max-w-md">
      <AddressDialogBody onClose={onClose} {...rest} />
    </SpringModal>
  );
}

function AddressDialogBody({
  currentAddress,
  recentAddresses,
  onClose,
  onRemoveRecent,
  onSave,
}: Omit<AddressDialogProps, 'open'>) {
  const [draft, setDraft] = useState(currentAddress);
  const [touched, setTouched] = useState(false);
  const [locating, setLocating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadingAddresses, setLoadingAddresses] = useState(true);
  const [locHint, setLocHint] = useState('');
  const [saveWarning, setSaveWarning] = useState('');
  const [saveError, setSaveError] = useState('');
  const [statusError, setStatusError] = useState('');
  const [searchResults, setSearchResults] = useState<LocationSearchItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [syncedAddresses, setSyncedAddresses] = useState<
    Array<{ address: string; lat: number | null; lng: number | null }>
  >([]);
  const [presets, setPresets] = useState<
    Array<{ label: string; city: string; address: string; lat: number; lng: number }>
  >([]);

  const inputRef = useRef<HTMLInputElement>(null);
  const searchSeqRef = useRef(0);
  const suppressSearchRef = useRef(Boolean(currentAddress.trim()));

  useEffect(() => {
    inputRef.current?.focus();
    let cancelled = false;
    api
      .meituanStatus()
      .then(s => {
        if (cancelled) return;
        setStatusError('');
        if (s.syncedAddresses) setSyncedAddresses(s.syncedAddresses);
        if (s.presetLocations) setPresets(s.presetLocations);
      })
      .catch(reason => {
        if (cancelled) return;
        setStatusError(
          reason instanceof Error ? reason.message : '暂时无法加载美团常用地址与商圈预设',
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingAddresses(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced nationwide POI autocomplete search (280ms)
  useEffect(() => {
    const query = draft.trim();
    if (suppressSearchRef.current) {
      suppressSearchRef.current = false;
      return;
    }
    if (query.length < 2) {
      setSearchResults([]);
      setSearching(false);
      setSearchOpen(false);
      return;
    }
    const seq = ++searchSeqRef.current;
    setSearching(true);
    const timer = window.setTimeout(() => {
      api
        .locationSearch(query, undefined, 8)
        .then(res => {
          if (seq !== searchSeqRef.current) return;
          setSearchResults(res.items || []);
          setSearchOpen(true);
        })
        .catch(() => {
          if (seq !== searchSeqRef.current) return;
          setSearchResults([]);
        })
        .finally(() => {
          if (seq === searchSeqRef.current) setSearching(false);
        });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [draft]);

  const commitSave = async (
    value: string,
    coords?: AddressSaveCoords,
    opts?: { keepOpen?: boolean; silentToast?: boolean },
  ) => {
    const normalized = value.trim();
    if (!normalized || saving) return;
    setSaving(true);
    setSaveError('');
    setSaveWarning('');
    setSearchOpen(false);
    try {
      const result = await onSave(normalized, coords, opts);
      if (result && (result.warning || result.resolved === false)) {
        setSaveWarning(
          result.warning ||
            '暂未精确识别该地址的地图位置，建议从上方搜索列表点选具体写字楼/小区，或先选下方城市快选。',
        );
      }
    } catch (reason) {
      setSaveError(reason instanceof Error ? reason.message : '地址同步失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  const handleSelectPoi = (item: LocationSearchItem) => {
    const displayAddr = formatPoiDisplayAddress(item);
    suppressSearchRef.current = true;
    setDraft(displayAddr);
    setSearchOpen(false);
    setLocHint('');
    void commitSave(displayAddr, {
      lat: item.lat,
      lng: item.lng,
      source: 'manual',
      coordType: 'gcj02',
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    const trimmed = draft.trim();
    if (!trimmed) {
      inputRef.current?.focus();
      return;
    }
    setSearchOpen(false);
    // Preserve saved coords if draft matches a known recent/synced/preset/POI address
    const matchedPoi = searchResults.find(
      item => formatPoiDisplayAddress(item) === trimmed || item.name === trimmed || item.address === trimmed,
    );
    const matchedSynced = syncedAddresses.find(entry => entry.address === trimmed);
    const matchedRecent = recentAddresses.find(entry => entry.address === trimmed);
    const matchedPreset = presets.find(entry => entry.address === trimmed);

    if (matchedPoi) {
      void commitSave(trimmed, {
        lat: matchedPoi.lat,
        lng: matchedPoi.lng,
        source: 'manual',
        coordType: 'gcj02',
      });
    } else if (matchedSynced) {
      void commitSave(trimmed, {
        lat: matchedSynced.lat,
        lng: matchedSynced.lng,
        source: 'meituan_synced',
      });
    } else if (matchedRecent && matchedRecent.lat !== null && matchedRecent.lng !== null) {
      void commitSave(trimmed, {
        lat: matchedRecent.lat,
        lng: matchedRecent.lng,
        source: matchedRecent.source ?? 'manual',
      });
    } else if (matchedPreset) {
      void commitSave(trimmed, {
        lat: matchedPreset.lat,
        lng: matchedPreset.lng,
        source: 'manual',
        coordType: 'gcj02',
      });
    } else {
      void commitSave(trimmed, { lat: null, lng: null, source: 'manual' });
    }
  };

  const fallbackToIpLocation = async () => {
    setLocHint('正在按网络自动定位所在城市…');
    try {
      const ip = await api.locationIp(true);
      if (ip.ok && ip.address) {
        suppressSearchRef.current = true;
        setDraft(ip.address);
        setLocHint(
          `电脑未开启精确 GPS，已按网络为你定位到「${ip.address}」，可在上方搜索写字楼或小区微调`,
        );
        await commitSave(
          ip.address,
          {
            lat: ip.lat,
            lng: ip.lng,
            source: 'ip',
            coordType: 'gcj02',
          },
          { keepOpen: true, silentToast: true },
        );
        return;
      }
    } catch {
      // fall through to gentle manual prompt
    }
    setLocHint('暂时无法自动定位，请在上方输入小区/写字楼搜索，或直接点选下方城市');
  };

  const busy = saving || locating;
  const isInvalid = touched && !draft.trim();

  const handleGps = () => {
    if (busy) return;
    setLocating(true);
    setSaveError('');
    setSaveWarning('');
    setSearchOpen(false);

    if (!navigator.geolocation) {
      void fallbackToIpLocation().finally(() => setLocating(false));
      return;
    }

    setLocHint('正在获取当前定位…');
    navigator.geolocation.getCurrentPosition(
      pos => {
        void (async () => {
          try {
            setLocHint('已获取位置，正在解析附近地标…');
            const geo = await api.locationReverseGeocode(
              pos.coords.latitude,
              pos.coords.longitude,
              'wgs84',
            );
            if (geo.ok && geo.address) {
              suppressSearchRef.current = true;
              setDraft(geo.address);
              setLocHint(`已定位到：${geo.address}`);
              await commitSave(geo.address, {
                lat: geo.lat,
                lng: geo.lng,
                source: 'gps',
                coordType: 'gcj02',
              });
              return;
            }
            // Reverse geocode didn't return readable name: try IP city label paired with GPS coords
            const ip = await api.locationIp(false).catch(() => null);
            const readableLabel = ip?.ok && ip.address ? `${ip.address}附近` : '当前位置附近';
            suppressSearchRef.current = true;
            setDraft(readableLabel);
            setLocHint(`已定位到「${readableLabel}」，可按需补充门牌号`);
            await commitSave(readableLabel, {
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              source: 'gps',
              coordType: 'wgs84',
            });
          } catch {
            await fallbackToIpLocation();
          } finally {
            setLocating(false);
          }
        })();
      },
      () => {
        void fallbackToIpLocation().finally(() => setLocating(false));
      },
      { enableHighAccuracy: false, timeout: 5000 },
    );
  };

  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 id="address-dialog-title" className="display-heading text-xl font-extrabold text-slate-900">
            这一餐送到哪里？
          </h2>
          <p className="text-pretty mt-1 text-xs text-slate-600">
            输入全国任意写字楼、小区或商圈实时搜索，或一键获取当前位置。
          </p>
        </div>
        <TactileButton
          type="button"
          aria-label="关闭地址设置"
          onClick={onClose}
          className="hit-expand flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-slate-900/10 bg-white text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
        >
          <X size={16} aria-hidden="true" />
        </TactileButton>
      </div>

      <form onSubmit={submit} noValidate className="mt-5 space-y-4">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
            <label htmlFor="global-delivery-address">搜索或输入地址</label>
            <button
              type="button"
              disabled={busy}
              onClick={handleGps}
              className="pressable inline-flex min-h-[32px] items-center gap-1 rounded-full bg-orange-50 px-2.5 py-1 font-semibold text-orange-700 ring-1 ring-orange-200/80 hover:bg-orange-100 disabled:opacity-60"
            >
              {locating ? (
                <Loader2 size={12} className="motion-safe:animate-spin" aria-hidden="true" />
              ) : (
                <LocateFixed size={12} aria-hidden="true" />
              )}
              <span>{locating ? '定位中…' : '使用当前定位'}</span>
            </button>
          </div>

          <div className="relative">
            <div className="relative flex items-center">
              <MapPin
                size={17}
                aria-hidden="true"
                className={`pointer-events-none absolute left-3.5 shrink-0 ${
                  isInvalid ? 'text-rose-600' : 'text-orange-700'
                }`}
              />
              <input
                ref={inputRef}
                id="global-delivery-address"
                value={draft}
                maxLength={255}
                disabled={saving}
                autoComplete="off"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={searchOpen && searchResults.length > 0}
                aria-controls="address-poi-listbox"
                aria-invalid={isInvalid}
                aria-describedby="global-address-help"
                placeholder="搜索全国任意小区、写字楼或商圈，如：武汉光谷广场"
                onFocus={() => {
                  if (searchResults.length > 0) setSearchOpen(true);
                }}
                onBlur={() => setTouched(true)}
                onChange={event => {
                  suppressSearchRef.current = false;
                  setDraft(event.target.value);
                  setSaveError('');
                  setSaveWarning('');
                }}
                className={`min-h-[44px] w-full rounded-2xl border py-2.5 pr-11 pl-10 text-base text-slate-900 placeholder:text-slate-500 transition-[background-color,border-color,box-shadow] disabled:opacity-60 sm:text-sm ${
                  isInvalid
                    ? 'border-rose-500 bg-rose-50/40 focus-visible:border-rose-500 focus-visible:ring-2 focus-visible:ring-rose-500/35 focus-visible:outline-none'
                    : 'border-slate-900/12 bg-slate-50/70 focus-visible:border-orange-600 focus-visible:bg-white focus-visible:ring-2 focus-visible:ring-orange-600/30 focus-visible:outline-none'
                }`}
              />
              {searching ? (
                <Loader2
                  size={15}
                  aria-hidden="true"
                  className="pointer-events-none absolute right-3 motion-safe:animate-spin text-orange-700"
                />
              ) : draft ? (
                <button
                  type="button"
                  aria-label="清空输入"
                  onClick={() => {
                    setDraft('');
                    setSearchResults([]);
                    setSearchOpen(false);
                    setSaveWarning('');
                    inputRef.current?.focus();
                  }}
                  className="hit-expand pressable absolute right-3 flex h-6 w-6 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              ) : null}
            </div>

            {/* Nationwide POI Search Autocomplete Dropdown */}
            {searchOpen && (searching || searchResults.length > 0) && (
              <div
                id="address-poi-listbox"
                role="listbox"
                aria-label="匹配地点建议"
                className="card-floating absolute top-full right-0 left-0 z-20 mt-1.5 max-h-60 overflow-y-auto rounded-2xl p-1.5"
              >
                {searching && searchResults.length === 0 ? (
                  <div className="flex items-center gap-2 px-3 py-2.5 text-xs text-slate-600">
                    <Loader2
                      size={13}
                      className="motion-safe:animate-spin text-orange-700"
                      aria-hidden="true"
                    />
                    <span>正在搜索全国匹配地点…</span>
                  </div>
                ) : (
                  searchResults.map((item, idx) => {
                    const subline = [item.city, item.district, item.address]
                      .filter(Boolean)
                      .filter((v, i, arr) => arr.indexOf(v) === i)
                      .join(' · ');
                    return (
                      <button
                        key={`${item.name}-${item.lat}-${item.lng}-${idx}`}
                        type="button"
                        role="option"
                        aria-selected={false}
                        disabled={busy}
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => handleSelectPoi(item)}
                        className="pressable flex min-h-[42px] w-full items-start gap-2.5 rounded-xl px-3 py-2 text-left text-xs transition-colors hover:bg-orange-50/90 disabled:opacity-60"
                      >
                        <Search
                          size={13}
                          aria-hidden="true"
                          className="mt-0.5 shrink-0 text-orange-700"
                        />
                        <div className="min-w-0 flex-1">
                          <strong className="block truncate font-bold text-slate-900">
                            {item.name}
                          </strong>
                          {subline && (
                            <span className="block truncate text-[11px] text-slate-600">
                              {subline}
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 self-center text-[11px] font-semibold text-orange-700">
                          选用
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          <small
            id="global-address-help"
            aria-live="polite"
            className={`block text-xs leading-relaxed ${
              isInvalid ? 'text-rose-700' : locHint ? 'text-amber-800' : 'text-slate-600'
            }`}
          >
            {locHint ||
              (isInvalid
                ? '请先搜索或填写送达地址，方便为你找到附近的真实门店。'
                : '从搜索列表点选地点最精准；确认后将自动更新附近门店与结算地址。')}
          </small>
        </div>

        {saveWarning && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-950"
          >
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-700" aria-hidden="true" />
            <span>{saveWarning}</span>
          </div>
        )}

        {(loadingAddresses || locating) && (
          <div className="space-y-2" aria-busy="true" aria-label="正在加载常用地址与商圈">
            <div className="skeleton-shimmer h-3 w-28 rounded-full" />
            <div className="skeleton-shimmer h-10 rounded-xl" />
            <div className="flex flex-wrap gap-1.5">
              <div className="skeleton-shimmer h-7 w-20 rounded-full" />
              <div className="skeleton-shimmer h-7 w-24 rounded-full" />
              <div className="skeleton-shimmer h-7 w-16 rounded-full" />
            </div>
          </div>
        )}

        {statusError && (
          <p
            role="status"
            aria-live="polite"
            className="flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
          >
            <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />
            <span>{statusError}，仍可在上方直接搜索全国地址。</span>
          </p>
        )}

        {/* Synced Meituan Addresses */}
        {!loadingAddresses && syncedAddresses.length > 0 && (
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
              <Store size={12} aria-hidden="true" />
              来自你的美团账号
            </span>
            <div className="space-y-1.5">
              {syncedAddresses.slice(0, 4).map(item => (
                <button
                  key={item.address}
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    commitSave(item.address, {
                      lat: item.lat,
                      lng: item.lng,
                      source: 'meituan_synced',
                    })
                  }
                  className="pressable flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-emerald-50 disabled:opacity-60"
                >
                  <span className="truncate">{item.address}</span>
                  <span className="shrink-0 text-xs font-bold text-emerald-700">一键选用</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Quick City / Business District Presets (show ALL presets) */}
        {!loadingAddresses && presets.length > 0 && (
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-slate-600">热门城市商圈快选</span>
            <div className="flex flex-wrap gap-1.5">
              {presets.map(preset => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    commitSave(preset.address, {
                      lat: preset.lat,
                      lng: preset.lng,
                      source: 'manual',
                      coordType: 'gcj02',
                    })
                  }
                  className="pressable rounded-full border border-slate-900/10 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-orange-300 hover:bg-orange-50 hover:text-orange-800 disabled:opacity-60"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Recent Addresses — 1-click save preserving saved coordinates */}
        {recentAddresses.length > 0 && (
          <div className="space-y-2">
            <span className="block text-xs font-semibold text-slate-600">最近使用（点一下直接切换）</span>
            <div className="space-y-1.5">
              {recentAddresses.map(entry => {
                const selected = currentAddress === entry.address;
                return (
                  <div key={entry.address} className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        suppressSearchRef.current = true;
                        setDraft(entry.address);
                        void commitSave(entry.address, {
                          lat: entry.lat,
                          lng: entry.lng,
                          source: entry.source ?? 'manual',
                        });
                      }}
                      className={`pressable flex min-h-[40px] min-w-0 flex-1 items-center justify-between gap-2 rounded-2xl border px-3 py-2 text-left text-xs transition-colors disabled:opacity-60 ${
                        selected
                          ? 'btn-ink-warm border-transparent'
                          : 'border-slate-900/10 bg-white text-slate-700 hover:bg-[#FAF7F2]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <MapPin size={14} className="shrink-0" aria-hidden="true" />
                        <b className="truncate font-medium">{entry.address}</b>
                      </span>
                      {selected ? (
                        <CheckCircle2 size={14} className="shrink-0" aria-hidden="true" />
                      ) : (
                        <span className="shrink-0 text-[11px] font-semibold text-orange-700">
                          切换
                        </span>
                      )}
                    </button>
                    {entry.address !== currentAddress && (
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`移除最近地址：${entry.address}`}
                        onClick={() => onRemoveRecent(entry.address)}
                        className="hit-expand pressable flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-xl border border-slate-900/10 bg-white text-slate-600 hover:bg-red-50 hover:text-red-700 disabled:opacity-60"
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {saveError && (
          <p
            className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
            role="alert"
          >
            {saveError}
          </p>
        )}

        <TactileButton
          type="submit"
          disabled={busy}
          className="btn-accent-primary flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-xs font-bold disabled:opacity-60"
        >
          {saving ? (
            <>
              <Loader2 size={15} className="motion-safe:animate-spin" aria-hidden="true" />
              <span>正在更新地址与附近门店…</span>
            </>
          ) : (
            <>
              <span>确认并使用此地址</span>
              <ArrowRight size={15} aria-hidden="true" />
            </>
          )}
        </TactileButton>
      </form>
    </>
  );
}
