'use client';

/**
 * 집에서 주문: 동·층·호를 골라 그 집에서 주문을 넣는다.
 * 그 집에 발코니 도크가 달려 있으면(보급률) 드론이 받침대로 바로, 아니면 스테이션에 내려 배송원이 그 층까지 올라간다.
 */
import { useEffect, useMemo, useState } from 'react';
import { defaultConfig } from '@/sim/config';
import { defaultMap } from '@/sim/map/defaultMap';
import { hasDock, householdsOf } from '@/sim/orders/households';
import { polygonCentroid } from '@/sim/util/geometry';
import { useSimStore } from '@/store/simStore';
import { useViewStore } from '@/store/viewStore';
import { startDirector } from './DeliveryDirector';

const apartments = defaultMap.buildings
  .filter((b) => b.kind === 'APARTMENT')
  .sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id, 'ko', { numeric: true }));

const sel = 'rounded border border-slate-200 bg-white px-1 py-0.5 text-[11px] text-slate-800';

export function HouseOrderPanel() {
  const share = useSimStore((s) => s.balcony.share);
  const order = useSimStore((s) => s.orderFromHousehold);
  const setPicked = useViewStore((s) => s.setPickedHousehold);
  const requestFocus = useViewStore((s) => s.requestFocus);
  const [bid, setBid] = useState(apartments[0]?.id ?? '');
  const list = useMemo(() => (bid ? householdsOf(defaultMap, defaultConfig, bid) : []), [bid]);
  const floors = useMemo(() => [...new Set(list.map((h) => h.floor))].sort((a, b) => b - a), [list]);
  const [floor, setFloor] = useState(10);
  const [unit, setUnit] = useState(1);
  const [storeId, setStoreId] = useState('');
  const [follow, setFollow] = useState(true);
  const f = floors.includes(floor) ? floor : (floors[Math.floor(floors.length / 2)] ?? 1);
  const units = list.filter((h) => h.floor === f);
  const h = units.find((x) => x.unit === unit) ?? units[0];
  const docked = !!h && hasDock(h, share);
  const station = defaultMap.stations.find((s) => s.servesBuildingIds.includes(bid));
  const b = defaultMap.buildings.find((x) => x.id === bid);
  const dockCount = list.filter((x) => hasDock(x, share)).length;

  // 고른 집을 3D 에 표시하고 카메라를 그 동 쪽으로
  useEffect(() => {
    setPicked(h?.id ?? null);
  }, [h?.id, setPicked]);
  useEffect(() => () => setPicked(null), [setPicked]);
  const look = () => {
    if (!b || !h) return;
    if (h.dock) {
      const d = h.dock;
      requestFocus(d.point.x, d.point.y, Math.max(80, d.point.z * 1.2), { x: d.approach.x - d.point.x, y: d.approach.y - d.point.y });
    } else {
      const [x, y] = polygonCentroid(b.footprint);
      requestFocus(x, y, Math.max(100, b.heightM * 1.4), { x: 0.6, y: -1 });
    }
  };

  return (
    <section className="border-t border-slate-200 pt-2">
      <div className="mb-1.5 flex items-center justify-between">
        <h2 className="text-xs font-bold text-slate-800">🏠 집에서 주문</h2>
        <span className="text-[10px] text-slate-400">
          이 동 도크 {dockCount}/{list.length}집
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <select value={bid} onChange={(e) => setBid(e.target.value)} className={sel} aria-label="동">
          {apartments.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name ?? a.id}
            </option>
          ))}
        </select>
        <select value={f} onChange={(e) => setFloor(Number(e.target.value))} className={sel} aria-label="층">
          {floors.map((x) => (
            <option key={x} value={x}>
              {x}층
            </option>
          ))}
        </select>
        <select value={h?.unit ?? 1} onChange={(e) => setUnit(Number(e.target.value))} className={sel} aria-label="호">
          {units.map((x) => (
            <option key={x.unit} value={x.unit}>
              {x.label.split(' ').at(-1)}
              {hasDock(x, share) ? ' 🟧' : ''}
            </option>
          ))}
        </select>
        <select value={storeId} onChange={(e) => setStoreId(e.target.value)} className={sel} aria-label="가게">
          <option value="">가게: 아무 곳</option>
          {defaultMap.stores.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name ?? s.id}
            </option>
          ))}
        </select>
        <button onClick={look} className="rounded px-1.5 py-0.5 text-[11px] text-slate-600 hover:bg-slate-100" title="이 집 쪽으로 카메라 이동">
          🎥
        </button>
      </div>
      {h && (
        <p className={`mt-1 rounded px-1.5 py-1 text-[11px] leading-snug ${docked ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-700'}`}>
          <b>{h.label}</b>{' '}
          {docked
            ? `발코니 도크 있음 → 드론이 ${h.floor}층 받침대로 바로 (진입점 바람이 세면 스테이션으로)`
            : `도크 없음 (${h.dock ? `보급률 ${Math.round(share * 100)}%에서 아직 안 단 집` : h.noDockReason}) → ${station?.name ?? '스테이션'}에 내리고 배송원이 ${h.floor}층까지`}
        </p>
      )}
      <div className="mt-1 flex items-center gap-2">
        <button
          disabled={!h}
          onClick={() => {
            if (!h) return;
            const id = order(h.id, storeId || undefined);
            if (id && follow) startDirector(id);
          }}
          className="flex-1 rounded-md bg-fuchsia-700 py-1 text-xs font-semibold text-white hover:bg-fuchsia-600 disabled:opacity-40"
        >
          🛒 이 집에서 주문
        </button>
        <label className="flex items-center gap-1 text-[10px] text-slate-500">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
          따라보기
        </label>
      </div>
      <p className="mt-1 text-[10px] text-slate-400">🟧 = 도크를 단 집. 보급률을 올리면 단 집이 늘어납니다 (이미 단 집은 그대로).</p>
    </section>
  );
}
