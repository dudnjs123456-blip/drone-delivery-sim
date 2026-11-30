'use client';

/**
 * 배송 따라보기: 주문 하나를 골라 단계마다 보기 좋은 시점으로 카메라를 옮긴다.
 * 자동이면 단계(또는 따라갈 대상)가 바뀔 때마다 시점을 바꾸고, 단계 버튼으로 원하는 단계 시점을 바로 볼 수 있다.
 */
import { useEffect, useRef, useState } from 'react';
import { defaultMap } from '@/sim/map/defaultMap';
import { dockShelfPoint } from '@/sim/orders/firstMile';
import type { Drone, Order } from '@/sim/types';
import { polygonCentroid } from '@/sim/util/geometry';
import { engine } from '@/store/simStore';
import { useViewStore } from '@/store/viewStore';
import { stationPilePos } from '../scenePos';

export const STAGES = [
  { key: 'KITCHEN', label: '조리' },
  { key: 'CARRY', label: '해치·운반' },
  { key: 'LOAD', label: '적재' },
  { key: 'FLIGHT', label: '비행' },
  { key: 'ARRIVE', label: '착륙·투입' },
  { key: 'DOOR', label: '문 앞' },
  { key: 'DONE', label: '완료' },
] as const;
export type StageKey = (typeof STAGES)[number]['key'];

/** 주문의 지금 단계 */
export function stageOf(o: Order, drone: Drone | undefined): StageKey {
  switch (o.status) {
    case 'KITCHEN_QUEUE':
    case 'COOKING':
    case 'PACKING':
      return 'KITCHEN';
    case 'READY':
    case 'TO_DOCK':
      return 'CARRY';
    case 'WAITING_DRONE':
    case 'LOADING':
      return 'LOAD';
    case 'IN_FLIGHT': {
      if (!drone) return 'FLIGHT';
      const dest = destPoint(o);
      const near = Math.hypot(drone.position.x - dest.x, drone.position.y - dest.y) < 90;
      return near && (drone.phase === 'DESCEND' || drone.phase === 'HOLD') ? 'ARRIVE' : 'FLIGHT';
    }
    case 'AT_STATION':
      return 'ARRIVE';
    case 'LAST_MILE':
      return o.dropoff === 'BALCONY' ? 'ARRIVE' : 'DOOR';
    default:
      return 'DONE';
  }
}

/** 드론이 내려놓는 곳: 발코니 진입점 또는 스테이션 */
function destPoint(o: Order) {
  if (o.dropoff === 'BALCONY' && o.balcony) return o.balcony.approach;
  return defaultMap.stations.find((s) => s.id === o.stationId)!.position;
}

/** 가게 정면 방향 (건물 중심 → 가게) */
function storeOut(storeId: string) {
  const st = defaultMap.stores.find((s) => s.id === storeId)!;
  const b = defaultMap.buildings.find((x) => x.id === st.buildingId);
  if (!b) return { st, out: { x: 0, y: -1 } };
  const [cx, cy] = polygonCentroid(b.footprint);
  const l = Math.hypot(st.position.x - cx, st.position.y - cy) || 1;
  return { st, out: { x: (st.position.x - cx) / l, y: (st.position.y - cy) / l } };
}

/** 단계 시점으로 카메라를 옮긴다. 따라갈 대상이 있으면 따라가고, 없으면 그 자리를 본다. 돌려준 값은 지금 대상 (바뀌면 다시 부른다) */
function aim(o: Order, stage: StageKey): string {
  const v = useViewStore.getState();
  const snap = engine.getSnapshot();
  const drone = o.droneId ? snap.drones.find((d) => d.id === o.droneId) : undefined;
  const behind = (d: Drone) => ({ x: -Math.sin(d.headingRad) - 0.3, y: -Math.cos(d.headingRad) });
  if (stage === 'KITCHEN' || stage === 'CARRY') {
    const r = stage === 'CARRY' ? snap.runners.find((x) => x.orderIds.includes(o.id)) : undefined;
    const { st, out } = storeOut(o.storeId);
    if (r) {
      v.track({ kind: 'runner', id: r.id }, st.position.x, st.position.y, 50, { x: out.x + 0.4 * out.y, y: out.y - 0.4 * out.x });
      return `runner:${r.id}`;
    }
    v.requestFocus(st.position.x, st.position.y, 55, out);
    return `store:${st.id}`;
  }
  if (stage === 'LOAD') {
    if (drone && (o.status === 'LOADING' || drone.departAt !== null)) {
      v.track({ kind: 'drone', id: drone.id }, drone.position.x, drone.position.y, 40, { x: 0.5, y: -1 });
      return `drone:${drone.id}`;
    }
    const k = snap.kitchens.find((x) => x.storeId === o.storeId);
    const dock = defaultMap.docks.find((d) => d.id === k?.dockId) ?? defaultMap.docks[0];
    const p = dockShelfPoint(defaultMap, dock);
    v.requestFocus(p.x, p.y, 60, { x: 0.5, y: -1 });
    return `shelf:${dock.id}`;
  }
  if (stage === 'FLIGHT') {
    if (drone && o.status === 'IN_FLIGHT') {
      v.track({ kind: 'drone', id: drone.id }, drone.position.x, drone.position.y, 110, behind(drone));
      return `drone:${drone.id}`;
    }
    const p = destPoint(o);
    v.requestFocus(p.x, p.y, 160, { x: -0.5, y: -1 });
    return 'dest';
  }
  if (stage === 'ARRIVE') {
    const bal = o.dropoff === 'BALCONY' ? o.balcony : undefined;
    // 발코니: 벽 바깥쪽에서 비스듬히 (벽·받침대·드론이 함께 보이게)
    const from = bal ? { x: bal.approach.x - bal.point.x + (bal.approach.y - bal.point.y) * 0.6, y: bal.approach.y - bal.point.y - (bal.approach.x - bal.point.x) * 0.6 } : { x: 0.6, y: -1 };
    if (drone && (o.status === 'IN_FLIGHT' || o.status === 'LAST_MILE')) {
      v.track({ kind: 'drone', id: drone.id }, drone.position.x, drone.position.y, bal ? 45 : 60, from);
      return `drone:${drone.id}`;
    }
    const p = bal ? bal.point : stationPilePos(o.stationId);
    v.requestFocus(p.x, p.y, 55, from);
    return `point:${bal ? 'balcony' : o.stationId}`;
  }
  if (stage === 'DOOR') {
    const c = snap.couriers.find((x) => x.orderIds.includes(o.id));
    if (c && c.phase === 'IN_BUILDING') {
      // 건물 안에서 엘리베이터·인계 중: 배송원은 안 보이므로 동 전체를 조금 떨어져서 (라벨에 층이 나온다)
      const b = defaultMap.buildings.find((x) => x.id === o.destBuildingId);
      if (b) {
        const [x, y] = polygonCentroid(b.footprint);
        v.requestFocus(x, y, Math.max(110, b.heightM * 1.5), { x: 0.6, y: -1 });
        return `inside:${b.id}`;
      }
    }
    if (c) {
      const st = defaultMap.stations.find((s) => s.id === c.stationId)!;
      v.track({ kind: 'courier', id: c.id }, st.position.x, st.position.y, 45, { x: 0.6, y: -1 });
      return `courier:${c.id}`;
    }
  }
  // 문 앞·완료: 목적지 동
  const b = defaultMap.buildings.find((x) => x.id === o.destBuildingId);
  if (o.dropoff === 'BALCONY' && o.balcony) {
    const bal = o.balcony;
    v.requestFocus(bal.point.x, bal.point.y, 50, { x: bal.approach.x - bal.point.x, y: bal.approach.y - bal.point.y });
  } else if (b) {
    const [x, y] = polygonCentroid(b.footprint);
    v.requestFocus(x, y, Math.max(90, b.heightM * 1.6), { x: 0.6, y: -1 });
  }
  return `building:${o.destBuildingId}`;
}

/** 배송 따라보기 시작: orderId 가 없으면 진행 중인 가장 최근 드론 주문 */
export function startDirector(orderId?: string): boolean {
  const orders = engine.getSnapshot().orders;
  const o = orderId ? orders.find((x) => x.id === orderId) : [...orders].reverse().find((x) => x.mode === 'DRONE' && x.status !== 'DELIVERED' && x.status !== 'FAILED');
  if (!o) return false;
  useViewStore.getState().setDirector({ orderId: o.id, auto: true, stage: null });
  return true;
}

const name = (list: readonly { id: string; name?: string }[], id: string) => list.find((x) => x.id === id)?.name ?? id;

export function DeliveryDirector() {
  const director = useViewStore((s) => s.director);
  const viewMode = useViewStore((s) => s.viewMode);
  const setDirector = useViewStore((s) => s.setDirector);
  const stop = useViewStore((s) => s.stopFollow);
  const [now, setNow] = useState<{ stage: StageKey; order: Order } | null>(null);
  const last = useRef('');

  useEffect(() => {
    last.current = '';
    if (!director) return;
    const tick = () => {
      const o = engine.getSnapshot().orders.find((x) => x.id === director.orderId);
      if (!o) return;
      const drone = o.droneId ? engine.getSnapshot().drones.find((d) => d.id === o.droneId) : undefined;
      const stage = stageOf(o, drone);
      setNow((p) => (p && p.stage === stage && p.order.status === o.status ? p : { stage, order: { ...o } }));
      if (useViewStore.getState().viewMode === 'FPV') return;
      const want = director.auto ? stage : ((director.stage as StageKey | null) ?? stage);
      // 같은 단계·같은 대상이면 다시 부르지 않는다 (사용자가 돌려 본 각도를 유지)
      const courier = engine.getSnapshot().couriers.find((x) => x.orderIds.includes(o.id));
      const key = `${want}|${o.droneId ?? ''}|${o.status}|${courier?.phase ?? ''}`;
      if (key === last.current) return;
      last.current = key;
      aim(o, want);
    };
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 300);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [director]);

  if (!director || !now || now.order.id !== director.orderId || viewMode === 'FPV') return null;
  const o = now.order;
  const curIdx = STAGES.findIndex((s) => s.key === now.stage);
  const shown = director.auto ? now.stage : ((director.stage as StageKey | null) ?? now.stage);
  const dest = o.dropoff === 'BALCONY' && o.balcony ? `${name(defaultMap.buildings, o.destBuildingId)} ${o.balcony.floor}층 발코니` : `${name(defaultMap.buildings, o.destBuildingId)} (${name(defaultMap.stations, o.stationId)})`;
  const next = () => {
    const orders = engine.getSnapshot().orders;
    const cand = orders.filter((x) => x.mode === 'DRONE' && x.status !== 'DELIVERED' && x.status !== 'FAILED' && x.id !== o.id);
    const n = cand.find((x) => x.id > o.id) ?? cand[0];
    if (n) setDirector({ orderId: n.id, auto: true, stage: null });
  };
  return (
    <div className="pointer-events-auto absolute left-1/2 top-14 z-30 w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-xl bg-slate-900/90 px-3 py-2 text-xs text-white shadow-lg">
      <div className="flex items-center gap-2">
        <span className="font-semibold">🎬 {o.id}</span>
        <span className="text-slate-300">
          {name(defaultMap.stores, o.storeId)} → {dest}
          {o.droneId ? ` · ${o.droneId}` : ''}
        </span>
        <button onClick={next} className="ml-auto rounded bg-white/15 px-2 py-0.5 hover:bg-white/30" title="진행 중인 다음 주문">
          다음 주문
        </button>
        <button onClick={stop} className="rounded bg-white/15 px-2 py-0.5 hover:bg-white/30">
          끝
        </button>
      </div>
      <div className="mt-1.5 flex items-center gap-1">
        {STAGES.map((s, i) => (
          <button
            key={s.key}
            onClick={() => {
              last.current = '';
              setDirector({ orderId: o.id, auto: false, stage: s.key });
            }}
            className={`rounded px-2 py-0.5 ${s.key === shown ? 'bg-fuchsia-600 font-semibold' : i < curIdx ? 'bg-white/25' : i === curIdx ? 'bg-white/40' : 'bg-white/10 text-slate-300'} hover:bg-fuchsia-500`}
            title={i === curIdx ? '지금 단계' : i < curIdx ? '지난 단계' : '아직 안 온 단계 (예정 위치를 봅니다)'}
          >
            {i === curIdx ? '● ' : ''}
            {s.label}
          </button>
        ))}
        <label className="ml-2 flex items-center gap-1 text-slate-300">
          <input
            type="checkbox"
            checked={director.auto}
            onChange={(e) => {
              last.current = '';
              setDirector({ orderId: o.id, auto: e.target.checked, stage: null });
            }}
          />
          단계 따라 자동
        </label>
      </div>
      <p className="mt-1 text-[10px] text-slate-400">↑↓ 가까이·멀리 · ←→ 둘러보기 · E/Q 높이 · 드래그로 각도</p>
    </div>
  );
}
