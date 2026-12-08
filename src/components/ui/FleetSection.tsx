'use client';

/**
 * 드론 운영 방식 선택 + 가게별 드론 현황.
 * 방식을 바꾸면 드론 배치가 달라지므로 시뮬레이션을 처음부터 다시 시작한다.
 */
import { defaultConfig } from '@/sim/config';
import { defaultMap } from '@/sim/map/defaultMap';
import type { FleetMode } from '@/sim/types';
import { useSimStore } from '@/store/simStore';
import { useViewStore } from '@/store/viewStore';

const f = defaultConfig.fleet;
const perStoreTotal = defaultMap.stores.reduce((a, s) => a + (f.perStore[s.id] ?? f.perStoreDefault), 0);

export const FLEET_MODES: { mode: FleetMode; label: string; desc: string }[] = [
  { mode: 'HUB', label: '도크 중심', desc: `공용 도크 2곳에 ${f.droneCount}대. 직원이 엘리베이터로 옥상 도크까지 나른다` },
  { mode: 'THRU', label: '가게 전속', desc: `드론 스루: 가게 옥상 패드마다 전속 ${perStoreTotal}대, 주방 해치에서 바로 올린다` },
  {
    mode: 'THRU_SHARED',
    label: '전속 + 공유',
    desc: `가게 전속 ${perStoreTotal}대 + 공용 도크 공유 ${f.sharedCount}대. 가게 드론이 모두 나가면 공유 드론이 지원 간다`,
  },
];

export function FleetSection() {
  const mode = useSimStore((s) => s.fleetMode);
  const setMode = useSimStore((s) => s.setFleetMode);
  const fleet = useSimStore((s) => s.fleet);
  const drones = useSimStore((s) => s.drones);
  const kitchens = useSimStore((s) => s.kitchens);
  const shelf = useSimStore((s) => s.orders.shelfByDock);
  const requestFocus = useViewStore((s) => s.requestFocus);
  const cur = FLEET_MODES.find((m) => m.mode === mode)!;
  const balcony = useSimStore((s) => s.balcony);
  const setShare = useSimStore((s) => s.setBalconyShare);
  const byDrop = useSimStore((s) => s.dashboard.byDropoff);

  return (
    <section>
      <div className="mb-1.5 flex items-center justify-between">
        <h2 className="text-xs font-bold text-slate-800">드론 운영 방식</h2>
        <span className="text-[10px] text-slate-400">바꾸면 처음부터 다시 시작</span>
      </div>
      <div className="flex gap-1">
        {FLEET_MODES.map((m) => (
          <button
            key={m.mode}
            onClick={() => m.mode !== mode && setMode(m.mode)}
            className={`flex-1 rounded px-1.5 py-1 text-[11px] font-medium ${
              m.mode === mode ? 'bg-fuchsia-700 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
            title={m.desc}
          >
            {m.label}
          </button>
        ))}
      </div>
      <p className="mt-1 text-[10px] leading-snug text-slate-500">{cur.desc}</p>

      {mode !== 'HUB' && (
        <table className="mt-1.5 w-full text-[11px]">
          <thead>
            <tr className="text-[10px] text-slate-400">
              <th className="text-left font-normal">드론 스루</th>
              <th className="font-normal">패드 대기 주문</th>
              <th className="font-normal">전속 (쉬는 중)</th>
              <th className="font-normal">지원</th>
            </tr>
          </thead>
          <tbody>
            {kitchens.map((k) => {
              const st = defaultMap.stores.find((s) => s.id === k.storeId)!;
              const dock = defaultMap.docks.find((d) => d.id === k.dockId)!;
              const own = drones.filter((d) => d.role === 'STORE' && d.storeId === k.storeId);
              const idle = own.filter((d) => d.phase === 'IDLE' && d.departAt === null && d.swapUntil === null).length;
              const help = drones.filter((d) => d.role === 'SHARED' && (d.homeDockId === k.dockId || d.ferryTo === k.dockId)).length;
              const waiting = shelf[k.dockId] ?? 0;
              return (
                <tr key={k.storeId} className="text-slate-700">
                  <td className="py-0.5">
                    <button
                      onClick={() => requestFocus(dock.position.x, dock.position.y, 70, { x: 0.3, y: -1 })}
                      className="text-left underline decoration-dotted hover:text-fuchsia-700"
                      title="가게 옥상 패드 가까이 보기"
                    >
                      {st.name}
                    </button>
                  </td>
                  <td className={`text-center font-mono ${waiting > 2 ? 'font-semibold text-red-600' : ''}`}>{waiting}</td>
                  <td className="text-center font-mono">
                    {own.length} ({idle})
                  </td>
                  <td className="text-center font-mono">{help ? `+${help}` : '-'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {mode === 'THRU_SHARED' && (
        <div className="mt-1 grid grid-cols-3 gap-1 text-[10px] text-slate-500">
          <div className="rounded bg-slate-50 px-1.5 py-1">
            지원 출동 <b className="font-mono text-slate-800">{fleet.loansStarted}</b>
          </div>
          <div className="rounded bg-slate-50 px-1.5 py-1">
            공유 드론 배송 <b className="font-mono text-slate-800">{fleet.sharedOrders}</b>
          </div>
          <div className="rounded bg-slate-50 px-1.5 py-1">
            기지 복귀 <b className="font-mono text-slate-800">{fleet.returnsDone}</b>
          </div>
        </div>
      )}
      <div className="mt-2 flex items-center justify-between">
        <h2 className="text-xs font-bold text-slate-800">발코니 도크 보급률</h2>
        <span className="text-[10px] text-slate-400">새 주문부터 적용</span>
      </div>
      <div className="mt-1 flex gap-1">
        {[0, 0.25, 0.5, 0.75, 1].map((v) => (
          <button
            key={v}
            onClick={() => setShare(v)}
            className={`flex-1 rounded px-1 py-1 text-[11px] font-medium ${
              Math.abs(balcony.share - v) < 1e-6 ? 'bg-amber-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            {v * 100}%
          </button>
        ))}
      </div>
      <p className="mt-1 text-[10px] leading-snug text-slate-500">
        도크가 있는 가구({defaultConfig.lastMile.balcony.minFloor}층 이상)는 드론이 그 층 발코니 받침대로 바로 가져다준다. 진입점 바람이 돌풍 포함{' '}
        {defaultConfig.lastMile.balcony.maxWindMs}m/s 를 넘으면 스테이션 배송으로 돌린다.
      </p>
      <div className="mt-1 grid grid-cols-3 gap-1 text-[10px] text-slate-500">
        <div className="rounded bg-amber-50 px-1.5 py-1">
          발코니 완료 <b className="font-mono text-slate-800">{byDrop.BALCONY.n}</b>
        </div>
        <div className="rounded bg-slate-50 px-1.5 py-1">
          스테이션 완료 <b className="font-mono text-slate-800">{byDrop.STATION.n}</b>
        </div>
        <div className="rounded bg-slate-50 px-1.5 py-1">
          바람 전환 <b className="font-mono text-slate-800">{balcony.fallbacks}</b>
          {balcony.unreachable > 0 && (
            <>
              {' '}· 경로 없음 <b className="font-mono text-slate-800">{balcony.unreachable}</b>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
