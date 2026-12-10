'use client';

import { useEffect, useMemo, useState } from 'react';
import { availableDates, daySummaries, replaySteps, type GustMode, type RealSource, type RealWeatherData } from '@/sim/weather/realWeather';
import { useSimStore } from '@/store/simStore';
import { useLiveWeatherStore } from '@/store/liveWeatherStore';
import { useViewStore } from '@/store/viewStore';

const SCALES = [
  { sec: 3600, label: '실제 속도 (1시간 = 1시간)' },
  { sec: 600, label: '6배 (1시간 = 10분)' },
  { sec: 60, label: '60배 (1시간 = 1분)' },
];

/** 기상청 대구 ASOS 관측(또는 LDPS 예보)을 고른 날짜·시각부터 시간별로 재생한다 */
export function RealWeatherReplay() {
  const setWeather = useSimStore((s) => s.setWeather);
  const schedule = useSimStore((s) => s.scheduleWeather);
  const [data, setData] = useState<RealWeatherData | null>(null);
  const [date, setDate] = useState('');
  const [hour, setHour] = useState(12);
  const [hours, setHours] = useState(6);
  const [source, setSource] = useState<RealSource>('obs');
  const [gust, setGust] = useState<GustMode>('urban');
  const [scale, setScale] = useState(3600);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    let live = true;
    import('@/data/weather').then((m) => {
      if (!live) return;
      setData(m.DAEGU_WEATHER);
      // 기본값: 자료 안에서 바람이 가장 셌던 날
      const top = [...daySummaries(m.DAEGU_WEATHER)].sort((a, b) => b.maxWs - a.maxWs)[0];
      if (top) setDate(top.date);
    });
    return () => {
      live = false;
    };
  }, []);

  const dates = useMemo(() => (data ? availableDates(data) : []), [data]);
  const summary = useMemo(() => (data ? daySummaries(data).find((d) => d.date === date) : undefined), [data, date]);
  const preview = useMemo(() => (data && date ? replaySteps(data, { date, startHour: hour, source, gust }, hours) : []), [data, date, hour, source, gust, hours]);

  if (!data) return <p className="text-[11px] text-slate-400">실제 날씨 자료 불러오는 중…</p>;

  const play = () => {
    if (!preview.length) return setMsg('그 시각 자료가 없습니다');
    useLiveWeatherStore.getState().setOn(false);
    setWeather(preview[0].state, 10);
    // 화면 시각(해·하늘)을 재생 시각에 맞춘다. 배속을 높였으면 시각 흐름은 끈다
    const t = useSimStore.getState().time;
    useViewStore.getState().setClock(scale === 3600 ? { startHour: hour - t / 3600, flowing: true } : { startHour: hour, flowing: false });
    for (const st of preview.slice(1)) schedule((st.atSec / 3600) * scale, st.state, st.label);
    setMsg(`${preview[0].label} 부터 ${preview.length}시간 재생`);
  };

  const sel = 'rounded border border-slate-200 bg-white px-1 py-0.5';
  return (
    <section className="space-y-1 border-t border-slate-200 pt-2">
      <h2 className="text-xs font-bold text-slate-800">실제 날씨 재생 (기상청 대구 ASOS)</h2>
      <div className="flex flex-wrap items-center gap-1 text-[11px]">
        <input type="date" value={date} min={dates[0]} max={dates[dates.length - 1]} onChange={(e) => setDate(e.target.value)} className={sel} />
        <select value={hour} onChange={(e) => setHour(Number(e.target.value))} className={sel}>
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>
              {h}시부터
            </option>
          ))}
        </select>
        <select value={hours} onChange={(e) => setHours(Number(e.target.value))} className={sel}>
          {[1, 3, 6, 12, 24].map((h) => (
            <option key={h} value={h}>
              {h}시간
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-1 text-[11px]">
        <select value={source} onChange={(e) => setSource(e.target.value as RealSource)} className={sel} title="관측 = 실제로 일어난 날씨, 예보 = 하루 전 발표된 LDPS 수치예보">
          <option value="obs">관측</option>
          <option value="fcst">하루 전 예보</option>
          <option value="fcst-qm">예보 (분위수 보정)</option>
        </select>
        <select value={gust} onChange={(e) => setGust(e.target.value as GustMode)} className={sel} title="관측 돌풍 자료가 없어 돌풍 세기를 가정한다">
          <option value="urban">돌풍: 도시 전형 1.9</option>
          <option value="model">돌풍: 모델 비율 (보수적)</option>
        </select>
        <select value={scale} onChange={(e) => setScale(Number(e.target.value))} className={sel}>
          {SCALES.map((s) => (
            <option key={s.sec} value={s.sec}>
              {s.label}
            </option>
          ))}
        </select>
        <button onClick={play} className="rounded bg-sky-600 px-2 py-0.5 font-medium text-white">
          재생
        </button>
      </div>
      {summary && (
        <p className="text-[10px] text-slate-500">
          그날 낮(9~21시) 최대 {summary.maxWs.toFixed(1)}m/s · 평균 {summary.meanWs.toFixed(1)}m/s · 강수 {summary.rainMm}mm
        </p>
      )}
      <div className="max-h-24 overflow-y-auto font-mono text-[10px] text-slate-600">
        {preview.map((p) => (
          <div key={p.atSec}>
            {p.label} · 돌풍 {p.state.gustiness.toFixed(2)}
          </div>
        ))}
      </div>
      {msg && <p className="text-[10px] text-sky-700">{msg}</p>}
      <p className="text-[10px] text-slate-400">관측: Meteostat(기상청 ASOS) CC BY-NC 4.0 · 예보: 기상청 LDPS via Open-Meteo CC BY 4.0</p>
    </section>
  );
}
