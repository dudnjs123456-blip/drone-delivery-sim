'use client';

/**
 * 화면 시각·그래픽 품질. 시각은 시작 시각 + 시뮬레이션 시간 (흐름을 끄면 고정).
 * 해 위치·빛·하늘·창 불빛·가로등이 이 시각을 따른다 (시뮬레이션 결과에는 영향 없음).
 */
import { useState } from 'react';
import { useSimStore } from '@/store/simStore';
import { useViewStore } from '@/store/viewStore';
import { formatHour, hourAt, sunAt } from '../scene/sun';

const PRESETS = [
  { h: 6.5, label: '🌅 새벽' },
  { h: 9, label: '🌤 아침' },
  { h: 13, label: '☀️ 낮' },
  { h: 16.9, label: '🌇 노을' },
  { h: 21, label: '🌙 밤' },
];

export function TimeControl() {
  const clock = useViewStore((s) => s.clock);
  const setClock = useViewStore((s) => s.setClock);
  const quality = useViewStore((s) => s.quality);
  const setQuality = useViewStore((s) => s.setQuality);
  const time = useSimStore((s) => s.time);
  const [open, setOpen] = useState(false);
  const hour = hourAt(clock.startHour, clock.flowing, time);
  const el = sunAt(hour).elevation;
  const icon = el < -0.1 ? '🌙' : el < 0.1 ? '🌅' : '☀️';
  // 지금 보이는 시각으로 시작 시각을 맞춘다 (흐름 중에 고르면 그 시각부터 다시 흐른다)
  const setHour = (h: number) => setClock({ startHour: clock.flowing ? h - time / 3600 : h });

  return (
    <div className="relative">
      <button onClick={() => setOpen((v) => !v)} className="rounded-md px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100" title="시각·그래픽 품질">
        {icon} {formatHour(hour)}
      </button>
      {open && (
        <div className="absolute right-0 top-10 z-40 w-72 rounded-lg bg-white p-3 text-xs text-slate-700 shadow-xl">
          <div className="mb-1 flex items-center justify-between">
            <b className="text-slate-900">시각</b>
            <span className="font-mono text-slate-500">{formatHour(hour)}</span>
          </div>
          <input type="range" min={0} max={23.99} step={0.25} value={hour} onChange={(e) => setHour(Number(e.target.value))} className="w-full" />
          <div className="mt-1 flex flex-wrap gap-1">
            {PRESETS.map((p) => (
              <button key={p.label} onClick={() => setHour(p.h)} className="rounded bg-slate-100 px-1.5 py-0.5 hover:bg-slate-200">
                {p.label}
              </button>
            ))}
          </div>
          <label className="mt-2 flex items-center gap-1.5">
            <input type="checkbox" checked={clock.flowing} onChange={(e) => setClock({ flowing: e.target.checked, startHour: e.target.checked ? hour - time / 3600 : hour })} />
            시뮬레이션 시간만큼 시각이 흐름
          </label>
          <p className="mt-1 text-[10px] leading-snug text-slate-400">해 위치는 대구, 11월 말 기준 (해 뜸 약 7:15, 해 짐 약 17:15). 날씨 탭의 비·시정과 함께 하늘·빛이 바뀝니다. 화면만 바뀌고 시뮬레이션 결과는 같습니다.</p>
          <div className="mt-2 border-t border-slate-100 pt-2">
            <b className="text-slate-900">그래픽 품질</b>
            <div className="mt-1 flex gap-1">
              {(['high', 'medium', 'low'] as const).map((q) => (
                <button key={q} onClick={() => setQuality(q)} className={`flex-1 rounded px-1.5 py-0.5 ${quality === q ? 'bg-slate-800 text-white' : 'bg-slate-100 hover:bg-slate-200'}`}>
                  {q === 'high' ? '높음' : q === 'medium' ? '보통' : '낮음'}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[10px] text-slate-400">느리면 낮음: 그림자·별·나무를 줄입니다.</p>
          </div>
        </div>
      )}
    </div>
  );
}
