'use client';

import { useEffect } from 'react';
import { defaultConfig } from '@/sim/config';
import { defaultMap } from '@/sim/map/defaultMap';
import { activeDocks } from '@/sim/map/pads';
import { useSimStore } from '@/store/simStore';
import { startDirector } from './DeliveryDirector';

export function formatClock(sec: number): string {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const mm = String(m).padStart(2, '0');
  const sss = String(ss).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${sss}` : `${mm}:${sss}`;
}

const btn = 'rounded-md px-2.5 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40';

/** 하단 컨트롤 바: 재생/일시정지, 배속, 초기화, 시험 비행 */
export function SimControls() {
  const { paused, speed, time, drones, message, selection, select, togglePause, setSpeed, reset, flyMission } = useSimStore();
  const { dockId, stationId } = selection;
  const fleetMode = useSimStore((st) => st.fleetMode);
  // 처음 열 때 기본 선택의 경로 미리보기를 계산한다
  useEffect(() => {
    if (!useSimStore.getState().preview) select({});
  }, [select]);
  const idle = drones.some((d) => d.phase === 'IDLE');

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-white/95 p-2 shadow-lg backdrop-blur">
      <button onClick={togglePause} className={`${btn} w-20 bg-slate-800 text-white hover:bg-slate-700`}>
        {paused ? '▶ 재생' : '⏸ 정지'}
      </button>
      <div className="flex rounded-md bg-slate-100 p-0.5">
        {defaultConfig.time.speedOptions.map((s) => (
          <button
            key={s}
            onClick={() => setSpeed(s)}
            className={`${btn} px-2 ${speed === s ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
          >
            {s}x
          </button>
        ))}
      </div>
      <div className="min-w-16 text-center font-mono text-sm tabular-nums text-slate-700" title="시뮬레이션 경과 시간">
        {formatClock(time)}
      </div>
      <button onClick={reset} className={`${btn} text-slate-600 hover:bg-slate-100`} title="처음 상태로">
        ↺ 초기화
      </button>

      <div className="mx-1 h-6 w-px bg-slate-200" />

      <label className="flex items-center gap-1 text-xs text-slate-500">
        출발
        <select
          value={dockId}
          onChange={(e) => select({ dockId: e.target.value })}
          className="rounded border border-slate-200 bg-white px-1.5 py-1 text-sm text-slate-800"
        >
          {activeDocks(defaultMap, fleetMode).map((d) => (
            <option key={d.id} value={d.id}>
              {d.name ?? d.id}
            </option>
          ))}
        </select>
      </label>
      <span className="text-slate-400">→</span>
      <label className="flex items-center gap-1 text-xs text-slate-500">
        도착
        <select
          value={stationId}
          onChange={(e) => select({ stationId: e.target.value })}
          className="rounded border border-slate-200 bg-white px-1.5 py-1 text-sm text-slate-800"
        >
          {defaultMap.stations.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name ?? s.id}
            </option>
          ))}
        </select>
      </label>
      <button
        onClick={flyMission}
        disabled={!idle}
        className={`${btn} bg-sky-600 text-white hover:bg-sky-500`}
        title={idle ? '대기 중인 드론으로 시험 비행' : '대기 중인 드론이 없습니다'}
      >
        🛫 시험 비행
      </button>
      <button
        onClick={() => {
          // 진행 중인 주문이 없으면 하나 넣고 따라간다
          if (!startDirector()) {
            useSimStore.getState().createOrder();
            startDirector();
          }
        }}
        className={`${btn} bg-fuchsia-700 text-white hover:bg-fuchsia-600`}
        title="주문 하나를 조리부터 문 앞까지 단계별 시점으로 따라갑니다"
      >
        🎬 배송 따라보기
      </button>
      {message && !message.ok && <span className="text-xs text-red-600">{message.text}</span>}
    </div>
  );
}
