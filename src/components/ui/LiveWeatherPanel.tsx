'use client';

import { useEffect } from 'react';
import { defaultMap } from '@/sim/map/defaultMap';
import { LIVE_DEFAULT_ON, useLiveWeatherStore } from '@/store/liveWeatherStore';
import { dirName } from './WeatherPanel';

/** 페이지에 항상 붙어 있어, 날씨 탭을 안 열어도 실시간 동기화를 시작한다 */
export function LiveWeatherSync() {
  const setOn = useLiveWeatherStore((s) => s.setOn);
  useEffect(() => {
    if (LIVE_DEFAULT_ON) setOn(true);
    return () => setOn(false);
  }, [setOn]);
  return null;
}

export function LiveWeatherPanel() {
  const { on, loading, data, error, setOn, refresh } = useLiveWeatherStore();
  const n = data?.now;
  return (
    <section className="space-y-1 border-t border-slate-200 pt-2">
      <div className="flex items-center gap-2">
        <h2 className="text-xs font-bold text-slate-800">실시간 날씨 · {defaultMap.name}</h2>
        <label className="ml-auto flex items-center gap-1 text-[11px] text-slate-600">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
          반영
        </label>
        <button onClick={() => void refresh()} disabled={!on || loading} className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 disabled:opacity-40">
          {loading ? '받는 중…' : '새로고침'}
        </button>
      </div>
      {on && n && (
        <div className="rounded bg-sky-50 px-2 py-1 text-[11px] text-slate-700">
          <div>
            <b>{n.time.replace('T', ' ')}</b> · {dirName(n.windFromDeg)}풍 {n.windMs.toFixed(1)}m/s
            {n.gustMs != null && ` (돌풍 ${n.gustMs.toFixed(1)})`} · {n.tempC != null ? `${n.tempC.toFixed(1)}°C` : '기온 -'} · {n.rainMmH > 0 ? `비 ${n.rainMmH}mm/h` : '강수 없음'}
          </div>
          <div className="text-[10px] text-slate-500">
            {data.providerLabel} · 위치 {data.lat.toFixed(4)}, {data.lon.toFixed(4)} · 10분마다 갱신, 화면 시각도 지금 시각으로
          </div>
        </div>
      )}
      {on && data?.warning && <p className="rounded bg-amber-50 px-2 py-1 text-[10px] text-amber-800">⚠ {data.warning}</p>}
      {on && error && <p className="rounded bg-red-50 px-2 py-1 text-[10px] text-red-700">날씨를 받지 못했습니다: {error}</p>}
      {on && data && data.next.length > 0 && (
        <div className="font-mono text-[10px] text-slate-600">
          {data.next.slice(0, 6).map((p) => (
            <div key={p.time}>
              {p.time.slice(11, 16)} 예보 · {Math.round(p.windFromDeg)}° {p.windMs.toFixed(1)}m/s · {p.tempC?.toFixed(1) ?? '-'}°C{p.rainMmH > 0 ? ` · 비 ${p.rainMmH}mm` : ''}
            </div>
          ))}
        </div>
      )}
      {!on && <p className="text-[10px] text-slate-400">켜면 지도 위치의 지금 날씨를 받아 시뮬레이터에 넣습니다 (기상청 키가 없으면 Open-Meteo 로 대신).</p>}
    </section>
  );
}
