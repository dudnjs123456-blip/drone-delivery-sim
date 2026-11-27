'use client';

import { defaultMap } from '@/sim/map/defaultMap';
import { lastMissionDurations } from '@/sim/metrics/phaseDurations';
import type { RouteConflict } from '@/sim/pathfinding/conflicts';
import type { FlightPhase } from '@/sim/types';
import { msToKmh } from '@/sim/util/units';
import { type DroneView, useSimStore } from '@/store/simStore';
import { useViewStore } from '@/store/viewStore';
import { phaseColor, phaseLabel } from '../phase';
import { routeConflicts } from '../routeConflicts';

const MISSION_PHASES: FlightPhase[] = ['TAKEOFF', 'CRUISE', 'DESCEND', 'LANDED', 'RETURN'];
const dockName = (id: string) => defaultMap.docks.find((d) => d.id === id)?.name ?? id;

function Stat({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="rounded bg-slate-50 px-2 py-1">
      <div className="text-[10px] text-slate-500">{label}</div>
      <div className="font-mono text-sm tabular-nums text-slate-900">
        {value}
        {unit && <span className="ml-0.5 text-[10px] text-slate-500">{unit}</span>}
      </div>
    </div>
  );
}

interface RouteSummary {
  lengthM: number;
  straightM: number;
  estCruiseSec: number;
  expandedNodes: number;
  computeMs: number;
  waypoints?: number;
}

function RouteBox({ title, route, conflicts }: { title: string; route: RouteSummary; conflicts: RouteConflict[] }) {
  const detour = route.straightM > 0 ? (route.lengthM / route.straightM - 1) * 100 : 0;
  return (
    <div className="rounded border border-slate-200 px-2 py-1.5 text-xs">
      <div className="mb-1 flex items-center justify-between">
        <span className="font-semibold text-slate-600">{title}</span>
        {conflicts.length === 0 ? (
          <span className="text-emerald-600">✓ 장애물 침범 없음</span>
        ) : (
          <span className="text-red-600">⚠ 침범 {conflicts.length}곳</span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-slate-700">
        <span>순항 거리</span>
        <span className="text-right font-mono tabular-nums">
          {route.lengthM.toFixed(0)}m <span className="text-slate-400">(직선 +{detour.toFixed(1)}%)</span>
        </span>
        <span>최소 순항 시간</span>
        <span className="text-right font-mono tabular-nums">{route.estCruiseSec.toFixed(1)}s</span>
        <span>A* 탐색</span>
        <span className="text-right font-mono tabular-nums">
          {route.expandedNodes === 0 ? '직선 (생략)' : `${route.expandedNodes.toLocaleString()}노드`} · {route.computeMs.toFixed(0)}ms
        </span>
      </div>
      {conflicts.length > 0 && (
        <div className="mt-1 text-red-600">
          {conflicts.map((c) => (c.kind === 'ALTITUDE' ? '고도 제한' : (c.name ?? c.id))).join(', ')}
        </div>
      )}
    </div>
  );
}

/** 대기 중일 때 선택한 출발·도착의 경로 미리보기 */
function PreviewBox() {
  const preview = useSimStore((s) => s.preview);
  if (!preview) return null;
  const r = preview.result;
  if (!r.ok) {
    return <div className="rounded border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-700">경로 없음: {r.reason}</div>;
  }
  const a = r.path[0];
  const b = r.path[r.path.length - 1];
  return (
    <RouteBox
      title="출발 전 경로 미리보기"
      route={{
        lengthM: r.lengthM,
        straightM: Math.hypot(b.x - a.x, b.y - a.y),
        estCruiseSec: r.estFlightSec,
        expandedNodes: r.expanded,
        computeMs: r.computeMs,
      }}
      conflicts={routeConflicts(preview.fullPath)}
    />
  );
}

export function DroneCard({ d }: { d: DroneView }) {
  const time = useSimStore((s) => s.time);
  const phaseLog = useSimStore((s) => s.phaseLog);
  const followDroneId = useViewStore((s) => s.followDroneId);
  const setFollow = useViewStore((s) => s.setFollow);
  const setSelected = useViewStore((s) => s.setSelected);
  const enterFpv = useViewStore((s) => s.enterFpv);
  const following = followDroneId === d.id;

  const hs = Math.hypot(d.velocity.x, d.velocity.y);
  const mission = lastMissionDurations(phaseLog, d.id, time);
  const conflicts = routeConflicts(d.path);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="font-bold text-slate-900">{d.id}</span>
        <span className="rounded px-1.5 py-0.5 text-xs font-semibold text-white" style={{ background: phaseColor[d.phase] }}>
          {phaseLabel[d.phase]}
        </span>
        <span className="text-xs text-slate-500">
          {d.role === 'STORE'
            ? `전속 ${dockName(d.baseDockId).replace(' 드론 스루', '')}`
            : d.role === 'SHARED'
              ? d.homeDockId === d.baseDockId
                ? `공유 · ${dockName(d.baseDockId)}`
                : `공유 · ${dockName(d.homeDockId).replace(' 드론 스루', '')} 지원 중`
              : `기지 ${dockName(d.homeDockId)}`}
          {d.ferryTo ? ` → ${dockName(d.ferryTo)}로 이동` : ''}
        </span>
        <button
          onClick={() => enterFpv(d.id)}
          className="ml-auto rounded bg-slate-800 px-2 py-0.5 text-xs font-medium text-white hover:bg-slate-700"
          title="이 드론의 1인칭 시점"
        >
          🎥 1인칭
        </button>
        <button
          onClick={() => setFollow(following ? null : d.id)}
          className={`rounded px-2 py-0.5 text-xs font-medium ${
            following ? 'bg-sky-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
        >
          {following ? '따라가는 중' : '따라가기'}
        </button>
        <button onClick={() => setSelected(null)} className="rounded px-1.5 text-slate-400 hover:text-slate-700" title="닫기">
          ✕
        </button>
      </div>

      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-600">
        {d.orderId && <span>주문 <b className="text-slate-800">{d.orderId}</b></span>}
        {d.cruiseAltM !== null && <span>편도 순항 <b className="text-slate-800">{d.cruiseAltM}m</b></span>}
        {d.departAt !== null && (
          <span className="text-amber-700">출발 예정 T-{Math.max(0, d.departAt - time).toFixed(0)}s</span>
        )}
        {d.swapUntil !== null && (
          <span className="text-violet-700">배터리 교체 중 ({Math.max(0, d.swapUntil - time).toFixed(0)}s)</span>
        )}
      </div>

      <div className="grid grid-cols-3 gap-1">
        <Stat label="고도" value={d.position.z.toFixed(1)} unit="m" />
        <Stat label="수평 속도" value={msToKmh(hs).toFixed(1)} unit="km/h" />
        <Stat label="수직 속도" value={(d.velocity.z >= 0 ? '+' : '') + d.velocity.z.toFixed(1)} unit="m/s" />
        <Stat label="탑재" value={d.payloadKg.toFixed(1)} unit="kg" />
        <Stat label="경로" value={d.path.length ? `${Math.min(d.pathIndex, d.path.length - 1)}/${d.path.length - 1}` : '-'} />
        <div className="rounded bg-slate-50 px-2 py-1">
          <div className="text-[10px] text-slate-500">배터리</div>
          <div className="mt-1 h-2 overflow-hidden rounded bg-slate-200">
            <div
              className={`h-full ${d.battery > 0.3 ? 'bg-emerald-500' : 'bg-red-500'}`}
              style={{ width: `${(d.battery * 100).toFixed(1)}%` }}
            />
          </div>
          <div className="font-mono text-[11px] tabular-nums text-slate-700">{(d.battery * 100).toFixed(1)}%</div>
        </div>
      </div>

      {d.weather && (
        <div className="rounded border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] text-slate-700">
          <div className="font-semibold text-sky-900">
            🌬 바람 {d.weather.windMs.toFixed(1)}m/s {d.weather.inWake && <span className="text-orange-600">· 빌딩풍 구역 🌀</span>}
          </div>
          <div className="grid grid-cols-2 gap-x-2">
            <span>{d.weather.headwindMs >= 0 ? '맞바람' : '뒷바람'} {Math.abs(d.weather.headwindMs).toFixed(1)} · 옆바람 {d.weather.crosswindMs.toFixed(1)}</span>
            <span>
              지면 {msToKmh(d.weather.groundSpeedMs).toFixed(0)} / 대기 {msToKmh(d.weather.airSpeedMs).toFixed(0)} km/h
            </span>
            <span className={d.weather.drainMult > 1.3 ? 'font-semibold text-red-600' : ''}>배터리 소모 ×{d.weather.drainMult.toFixed(2)}</span>
            <span>경로 이탈 {d.weather.crossTrackM.toFixed(1)}m</span>
          </div>
        </div>
      )}
      {d.route ? <RouteBox title="현재 비행 경로 (A*)" route={d.route} conflicts={conflicts} /> : d.phase === 'IDLE' && <PreviewBox />}

      {mission && (
        <div>
          <div className="mb-1 text-[11px] font-semibold text-slate-600">
            최근 임무 구간 시간 <span className="font-normal text-slate-400">(시뮬레이션 초)</span>
          </div>
          <table className="w-full text-xs">
            <tbody>
              {MISSION_PHASES.map((p) => {
                const v = mission.phases[p];
                const active = mission.current === p;
                return (
                  <tr key={p} className={active ? 'font-semibold text-slate-900' : 'text-slate-600'}>
                    <td className="py-0.5">
                      <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: phaseColor[p] }} />
                      {phaseLabel[p]}
                      {active && ' ●'}
                    </td>
                    <td className="text-right font-mono tabular-nums">{v === undefined ? '-' : v.toFixed(1)}</td>
                  </tr>
                );
              })}
              <tr className="border-t border-slate-200 text-slate-800">
                <td className="pt-1">편도 (이륙→착륙)</td>
                <td className="pt-1 text-right font-mono tabular-nums">{mission.outboundSec?.toFixed(1) ?? '-'}</td>
              </tr>
              <tr className="text-slate-800">
                <td>왕복 (이륙→복귀)</td>
                <td className="text-right font-mono tabular-nums">{mission.totalSec?.toFixed(1) ?? '-'}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

