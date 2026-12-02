'use client';

/**
 * 관제 센터: 배달앱(가정) 연동 주문을 받아 드론 여러 대를 운영할 때 쓰는 화면.
 * - 접수: 연동 켜기/끄기, 피크 주문량, 운용 드론 수, 전체 운항 중지
 * - 주문: 앱·배송지·상태·약속까지 남은 시간 (늦을 위험 표시), 우선 배송 / 라이더로 / 따라보기
 * - 드론 판: 상태·배터리·배송지, 정지·재개 / 즉시 복귀 / 정비 입고 / 따라가기
 * - 지표·알림: 시간당 처리, 정시율(앱별), 평균, 가동률, 최근 알림
 */
import { useEffect, useMemo, useState } from 'react';
import { defaultMap } from '@/sim/map/defaultMap';
import { PLATFORM_APPS, appOf } from '@/sim/orders/platform';
import type { Order, OrderStatus } from '@/sim/types';
import { engine, useSimStore } from '@/store/simStore';
import { useViewStore } from '@/store/viewStore';
import { phaseColor, phaseLabel } from '../phase';
import { formatHour, hourAt } from '../scene/sun';
import { startDirector } from './DeliveryDirector';

const STATUS: Record<OrderStatus, string> = {
  KITCHEN_QUEUE: '주방 대기',
  COOKING: '조리',
  PACKING: '포장',
  READY: '운반 대기',
  TO_DOCK: '패드로',
  WAITING_DRONE: '드론 대기',
  LOADING: '적재',
  IN_FLIGHT: '비행',
  AT_STATION: '스테이션',
  LAST_MILE: '문 앞으로',
  DELIVERED: '완료',
  RIDER_ASSIGNED: '라이더',
  FAILED: '실패',
};
const done = (o: Order) => o.status === 'DELIVERED' || o.status === 'FAILED';
const mmss = (s: number) => `${s < 0 ? '-' : ''}${Math.floor(Math.abs(s) / 60)}:${String(Math.floor(Math.abs(s) % 60)).padStart(2, '0')}`;
const storeName = (id: string) => (defaultMap.stores.find((s) => s.id === id)?.name ?? id).replace(/\(.*\)/, '');
const btn = 'rounded px-1 text-[11px] leading-5 hover:bg-white/20 disabled:opacity-30';

function Header() {
  const platform = useSimStore((s) => s.platform);
  const setFeed = useSimStore((s) => s.setPlatformFeed);
  const fleetSize = useSimStore((s) => s.fleetSize);
  const setFleetSize = useSimStore((s) => s.setFleetSize);
  const suspended = useSimStore((s) => s.opsSuspended);
  const setSuspend = useSimStore((s) => s.setOpsSuspend);
  const time = useSimStore((s) => s.time);
  const clock = useViewStore((s) => s.clock);
  const close = useViewStore((s) => s.setControlOpen);
  const [size, setSize] = useState(fleetSize);
  const hour = hourAt(clock.startHour, clock.flowing, time);
  // 화면 시계와 주문 수요 곡선을 같은 시각으로 맞춘다
  const startHour = hour - time / 3600;
  useEffect(() => {
    if (platform.on && Math.abs(platform.startHour - startHour) > 0.01) setFeed({ on: true, startHour });
  }, [platform.on, platform.startHour, startHour, setFeed]);
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-white/10 pb-1.5">
      <b className="text-sm">🛰 관제 센터</b>
      <button
        onClick={() => setFeed({ on: !platform.on, startHour })}
        className={`rounded px-2 py-0.5 text-xs font-semibold ${platform.on ? 'bg-emerald-500 text-white' : 'bg-white/15 hover:bg-white/25'}`}
        title="제휴 배달앱(가정)에서 들어오는 주문을 자동으로 받는다"
      >
        {platform.on ? '● 배달앱 연동 중' : '○ 배달앱 연동 시작'}
      </button>
      <label className="flex items-center gap-1 text-[11px] text-slate-300">
        피크 분당
        <input type="range" min={1} max={12} step={0.5} value={platform.peakPerMin} onChange={(e) => setFeed({ on: platform.on, peakPerMin: Number(e.target.value), startHour })} />
        <b className="w-8 font-mono text-white">{platform.peakPerMin}</b>건
      </label>
      <span className="text-[11px] text-slate-300">
        {formatHour(hour)} 지금 유입 <b className="font-mono text-white">{platform.ratePerMin.toFixed(1)}</b>건/분 · 받은 주문 {platform.received}
      </span>
      <label className="ml-auto flex items-center gap-1 text-[11px] text-slate-300">
        운용 드론
        <input type="number" min={4} max={40} value={size} onChange={(e) => setSize(Number(e.target.value))} className="w-12 rounded bg-white/10 px-1 text-white" />
        <button onClick={() => setFleetSize(size)} disabled={size === fleetSize} className="rounded bg-white/15 px-1.5 hover:bg-white/25 disabled:opacity-40" title="바꾸면 처음부터 다시 시작">
          적용
        </button>
      </label>
      <button
        onClick={() => setSuspend(!suspended)}
        className={`rounded px-2 py-0.5 text-xs font-semibold ${suspended ? 'bg-amber-500 text-black' : 'bg-red-600 text-white hover:bg-red-500'}`}
        title="새 출발을 멈춘다 (떠 있는 드론은 임무를 마친다). 오래 기다린 주문은 라이더로 넘어간다"
      >
        {suspended ? '▶ 운항 재개' : '⛔ 전체 운항 중지'}
      </button>
      <button onClick={() => close(false)} className="rounded px-1.5 text-slate-300 hover:bg-white/20" title="닫기">
        ✕
      </button>
    </div>
  );
}

function Item({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded bg-white/10 px-2 py-0.5">
      <div className="text-[9px] text-slate-400">{label}</div>
      <div className={`font-mono text-sm ${tone ?? 'text-white'}`}>{value}</div>
    </div>
  );
}

function Kpis({ orders, now }: { orders: readonly Order[]; now: number }) {
  const d = useSimStore((s) => s.dashboard);
  const drones = useSimStore((s) => s.drones);
  const incidents = useSimStore((s) => s.incidents);
  const active = orders.filter((o) => !done(o));
  const risk = active.filter((o) => o.platform && o.platform.promisedAt - now < 300).length;
  const flying = drones.filter((x) => x.phase !== 'IDLE' && x.phase !== 'FAILED').length;
  const grounded = drones.filter((x) => x.grounded).length;
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '-');
  return (
    <div className="flex flex-wrap gap-1">
      <Item label="진행 중" value={String(active.length)} />
      <Item label="완료" value={String(d.delivered)} />
      <Item label="시간당 처리" value={d.perHour === null ? '-' : d.perHour.toFixed(0)} />
      <Item label="정시 도착률" value={pct(d.sla.onTime, d.sla.done)} tone={d.sla.done && d.sla.onTime / d.sla.done < 0.9 ? 'text-amber-300' : 'text-emerald-300'} />
      {PLATFORM_APPS.map((a) => (
        <Item key={a.id} label={`${a.name} 정시 (${a.promiseMin}분)`} value={pct(d.sla.byApp[a.id]?.onTime ?? 0, d.sla.byApp[a.id]?.done ?? 0)} />
      ))}
      <Item label="평균 배송" value={d.avgTotalSec === null ? '-' : mmss(d.avgTotalSec)} />
      <Item label="늦을 위험 (5분 안)" value={String(risk)} tone={risk ? 'text-red-300' : undefined} />
      <Item label="비행 중 / 전체" value={`${flying}/${drones.length}`} />
      <Item label="정비 입고" value={String(grounded)} />
      <Item label="사고·위반" value={String(incidents.length)} tone={incidents.some((i) => i.kind === 'CRASH') ? 'text-red-300' : undefined} />
    </div>
  );
}

function OrderList({ orders, now }: { orders: readonly Order[]; now: number }) {
  const [tab, setTab] = useState<'active' | 'risk' | 'done'>('active');
  const cmd = useSimStore((s) => s.orderCommand);
  const list = useMemo(() => {
    const rem = (o: Order) => (o.platform ? o.platform.promisedAt - now : Infinity);
    let l = orders.filter((o) => (tab === 'done' ? done(o) : !done(o)));
    if (tab === 'risk') l = l.filter((o) => rem(o) < 300);
    l = tab === 'done' ? [...l].reverse() : [...l].sort((a, b) => rem(a) - rem(b));
    return l.slice(0, 40);
  }, [orders, now, tab]);
  return (
    <div className="flex min-h-0 flex-col">
      <div className="mb-1 flex items-center gap-1 text-[11px]">
        <b>주문</b>
        {(['active', 'risk', 'done'] as const).map((k) => (
          <button key={k} onClick={() => setTab(k)} className={`rounded px-1.5 ${tab === k ? 'bg-white/30' : 'hover:bg-white/15'}`}>
            {k === 'active' ? '진행 중' : k === 'risk' ? '늦을 위험' : '완료'}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <table className="w-full text-[11px]">
          <tbody>
            {list.map((o) => {
              const app = o.platform ? appOf(o.platform.app) : null;
              const rem = o.platform ? (o.t.delivered ?? now) - o.platform.promisedAt : null;
              const late = rem !== null && rem > 0;
              const near = rem !== null && rem > -300 && !late;
              return (
                <tr key={o.id} className={`border-b border-white/5 ${o.priority ? 'bg-fuchsia-500/15' : ''}`}>
                  <td className="py-0.5 pr-1">
                    {app ? (
                      <span className="rounded px-1 text-[10px] font-bold text-white" style={{ background: app.color }}>
                        {app.id}
                      </span>
                    ) : (
                      <span className="rounded bg-white/20 px-1 text-[10px]">직접</span>
                    )}
                  </td>
                  <td className="pr-1 font-mono text-slate-300">{o.platform?.orderNo ?? o.id}</td>
                  <td className="max-w-[11rem] truncate pr-1" title={o.platform ? `${o.platform.items} · ${o.platform.amountWon.toLocaleString()}원` : undefined}>
                    {storeName(o.storeId)} → {o.household?.label ?? o.destBuildingId}
                    {o.dropoff === 'BALCONY' ? ' 🟧' : ''}
                  </td>
                  <td className="pr-1 text-slate-300">{STATUS[o.status]}</td>
                  <td className={`pr-1 text-right font-mono ${late ? 'text-red-300' : near ? 'text-amber-300' : 'text-slate-300'}`} title="약속 시간 기준 (−는 남은 시간, +는 늦은 시간)">
                    {rem === null ? '' : done(o) ? (late ? `+${mmss(rem)}` : '정시') : mmss(-rem)}
                  </td>
                  <td className="whitespace-nowrap text-right">
                    {!done(o) && o.mode === 'DRONE' && (
                      <>
                        <button className={btn} onClick={() => cmd(o.id, 'PRIORITY')} title="우선 배송 (대기열 맨 앞으로)">
                          ⭐
                        </button>
                        <button className={btn} onClick={() => cmd(o.id, 'TO_RIDER')} disabled={o.t.takeoff !== undefined || o.status === 'LOADING'} title="라이더로 넘기기 (드론에 싣기 전까지)">
                          🛵
                        </button>
                      </>
                    )}
                    {o.mode === 'DRONE' && (
                      <button className={btn} onClick={() => startDirector(o.id)} title="이 주문 따라보기">
                        🎬
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!list.length && <p className="p-2 text-[11px] text-slate-400">없습니다.</p>}
      </div>
    </div>
  );
}

function DroneBoard({ orders }: { orders: readonly Order[] }) {
  const drones = useSimStore((s) => s.drones);
  const cmd = useSimStore((s) => s.droneCommand);
  const setFollow = useViewStore((s) => s.setFollow);
  const setSelected = useViewStore((s) => s.setSelected);
  const byId = useMemo(() => new Map(orders.map((o) => [o.id, o])), [orders]);
  return (
    <div className="flex min-h-0 flex-col">
      <div className="mb-1 text-[11px]">
        <b>드론 {drones.length}대</b> <span className="text-slate-400">· 누르면 자세히</span>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-4 gap-1 overflow-y-auto pr-1">
        {drones.map((d) => {
          const o = d.orderId ? byId.get(d.orderId) : undefined;
          const flying = d.phase !== 'IDLE' && d.phase !== 'FAILED';
          const held = d.alert === '대기: 관제 지시';
          return (
            <div key={d.id} className={`rounded border px-1.5 py-1 text-[10px] ${d.grounded ? 'border-amber-400/60 bg-amber-500/10' : 'border-white/10 bg-white/5'}`}>
              <button className="flex w-full items-center gap-1 text-left" onClick={() => setSelected(d.id)}>
                <b className="text-[11px]">{d.id}</b>
                <span className="rounded px-1 text-[9px] text-white" style={{ background: phaseColor[d.phase] }}>
                  {held ? '관제 정지' : phaseLabel[d.phase]}
                </span>
                <span className="ml-auto font-mono text-slate-300">{Math.round(d.battery * 100)}%</span>
              </button>
              <div className="mt-0.5 h-1 overflow-hidden rounded bg-white/10">
                <div className="h-full" style={{ width: `${d.battery * 100}%`, background: d.battery < 0.3 ? '#f87171' : '#34d399' }} />
              </div>
              <div className="mt-0.5 truncate text-slate-300" title={o?.household?.label}>
                {d.grounded ? '🔧 정비 입고 · ' : ''}
                {o ? `${o.household?.label ?? o.destBuildingId}` : d.ferryTo ? '지원 이동' : d.role === 'SHARED' ? '공유 대기' : '대기'}
              </div>
              <div className="mt-0.5 flex gap-0.5">
                {held ? (
                  <button className={btn} onClick={() => cmd(d.id, 'RESUME')} title="재개">
                    ▶
                  </button>
                ) : (
                  <button className={btn} onClick={() => cmd(d.id, 'HOLD')} disabled={!flying || d.phase === 'LANDED'} title="그 자리 정지">
                    ⏸
                  </button>
                )}
                <button className={btn} onClick={() => cmd(d.id, 'RTH')} disabled={!d.orderId && !flying} title="즉시 복귀">
                  ↩
                </button>
                <button className={btn} onClick={() => cmd(d.id, d.grounded ? 'UNGROUND' : 'GROUND')} title={d.grounded ? '정비 끝, 운용 복귀' : '정비 입고 (새 임무 제외, 비행 중이면 돌아와서)'}>
                  🔧
                </button>
                <button className={btn} onClick={() => setFollow(d.id)} title="따라가기">
                  🎥
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Alerts() {
  const log = useSimStore((s) => s.hazardLog);
  const items = log.filter((l) => l.severity !== 'info' || /관제|라이더|지원/.test(l.text)).slice(-14).reverse();
  const tone = { bad: 'text-red-300', warn: 'text-amber-300', good: 'text-emerald-300', info: 'text-slate-300' } as const;
  return (
    <div className="flex min-h-0 flex-col">
      <div className="mb-1 text-[11px]">
        <b>알림</b>
      </div>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto text-[10px]">
        {items.map((l, i) => (
          <li key={i} className={tone[l.severity]}>
            <span className="font-mono text-slate-500">{Math.floor(l.t / 60)}:{String(Math.floor(l.t % 60)).padStart(2, '0')}</span> {l.text}
          </li>
        ))}
        {!items.length && <li className="text-slate-400">알림 없음</li>}
      </ul>
    </div>
  );
}

export function ControlCenter() {
  const open = useViewStore((s) => s.controlOpen);
  const viewMode = useViewStore((s) => s.viewMode);
  // 시뮬레이션 시각이 바뀔 때마다 다시 그린다 (주문 목록은 엔진에서 직접 읽는다)
  const time = useSimStore((s) => s.time);
  const orders = engine.getSnapshot().orders;
  if (!open || viewMode === 'FPV') return null;
  return (
    <div className="pointer-events-auto absolute bottom-20 left-4 z-30 flex h-[44vh] w-[calc(100vw-27rem)] min-w-[640px] flex-col gap-1.5 rounded-xl bg-slate-900/92 p-2.5 text-white shadow-2xl backdrop-blur">
      <Header />
      <Kpis orders={orders} now={time} />
      <div className="grid min-h-0 flex-1 grid-cols-[1.25fr_1.5fr_0.8fr] gap-2">
        <OrderList orders={orders} now={time} />
        <DroneBoard orders={orders} />
        <Alerts />
      </div>
    </div>
  );
}
