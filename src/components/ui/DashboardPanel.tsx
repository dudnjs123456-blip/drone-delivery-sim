'use client';

import { useState } from 'react';
import { defaultConfig } from '@/sim/config';
import { defaultMap } from '@/sim/map/defaultMap';
import { HIST_BIN_MIN, ordersToCsv } from '@/store/orderStats';
import { HISTORY_EVERY_SEC, type HistorySample, ORDER_SEGMENTS, SEGMENT_GROUPS, engine, useSimStore } from '@/store/simStore';
import { IncidentPanel } from './IncidentPanel';
import { formatClock } from './SimControls';

const fmtMin = (v: number | null) => (v === null ? '-' : `${Math.floor(v / 60)}:${String(Math.round(v % 60)).padStart(2, '0')}`);
const fmtSec = (v: number | null) => (v === null ? '-' : v >= 60 ? `${Math.floor(v / 60)}분 ${Math.round(v % 60)}초` : `${v.toFixed(0)}초`);
const stationName = (id: string) => defaultMap.stations.find((s) => s.id === id)?.name ?? id;
const buildingName = (id: string) => defaultMap.buildings.find((b) => b.id === id)?.name ?? id;

/** 대시보드 카드 공통 틀 */
function Card({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-2">
      <div className="mb-1.5 flex items-center justify-between">
        <h2 className="text-xs font-bold text-slate-800">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded bg-slate-50 px-2 py-1.5">
      <div className="text-[10px] text-slate-500">{label}</div>
      <div className="font-mono text-lg font-semibold leading-tight tabular-nums text-slate-900">{value}</div>
      {sub && <div className="text-[10px] text-slate-500">{sub}</div>}
    </div>
  );
}

/** 가로 누적 막대: 칸 사이 2px 틈, 마우스를 올리면 값 */
function StackBar({ parts }: { parts: { label: string; value: number; color: string }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const total = parts.reduce((a, p) => a + p.value, 0);
  if (total <= 0) return <div className="h-5 rounded bg-slate-100" />;
  return (
    <div className="relative">
      <div className="flex h-5 gap-[2px] overflow-hidden rounded">
        {parts.map((p, i) =>
          p.value > 0 ? (
            <div
              key={p.label}
              className="h-full cursor-default first:rounded-l last:rounded-r"
              style={{ width: `${(p.value / total) * 100}%`, background: p.color, opacity: hover === null || hover === i ? 1 : 0.45 }}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
            />
          ) : null,
        )}
      </div>
      {hover !== null && (
        <div className="pointer-events-none absolute -top-7 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded bg-slate-900 px-2 py-0.5 text-[11px] text-white">
          {parts[hover].label} · {fmtSec(parts[hover].value)} · {((parts[hover].value / total) * 100).toFixed(0)}%
        </div>
      )}
    </div>
  );
}

function SegmentCard() {
  const seg = useSimStore((s) => s.dashboard.segAvg);
  const n = useSimStore((s) => s.dashboard.droneDelivered);
  const [detail, setDetail] = useState(false);
  const rows = detail
    ? ORDER_SEGMENTS.map((x) => ({ label: x.label, value: seg[x.key] ?? 0, color: x.color }))
    : SEGMENT_GROUPS.map((g) => ({ label: g.label, value: g.keys.reduce((a, k) => a + (seg[k] ?? 0), 0), color: g.color }));
  const total = rows.reduce((a, r) => a + r.value, 0);
  return (
    <Card
      title="구간별 비중 (드론 배송 평균)"
      right={
        <button onClick={() => setDetail(!detail)} className="rounded border border-slate-200 px-1.5 text-[10px] text-slate-600 hover:bg-slate-50">
          {detail ? '5구간으로' : '세부 10구간'}
        </button>
      }
    >
      {n === 0 ? (
        <p className="text-[11px] text-slate-500">아직 드론으로 완료된 주문이 없습니다.</p>
      ) : (
        <>
          <StackBar parts={rows} />
          <table className="mt-1.5 w-full text-[11px]">
            <tbody>
              {rows.map((r) => (
                <tr key={r.label}>
                  <td className="py-0.5">
                    <span className="mr-1.5 inline-block h-2 w-2 rounded-sm align-middle" style={{ background: r.color }} />
                    <span className="text-slate-700">{r.label}</span>
                  </td>
                  <td className="text-right font-mono tabular-nums text-slate-800">{fmtSec(r.value)}</td>
                  <td className="w-10 text-right font-mono tabular-nums text-slate-500">{total ? `${((r.value / total) * 100).toFixed(0)}%` : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-[10px] text-slate-400">드론 완료 {n}건 기준 · 막대에 마우스를 올리면 값이 나옵니다</p>
        </>
      )}
    </Card>
  );
}

function ModeCard() {
  const d = useSimStore((s) => s.dashboard);
  const total = d.droneAssigned + d.riderAssigned;
  const parts = [
    { label: '드론', value: d.droneAssigned, color: '#2a78d6' },
    { label: '라이더', value: d.riderAssigned, color: '#eb6834' },
  ];
  return (
    <Card title="드론 / 라이더 배정 비율">
      {total === 0 ? (
        <p className="text-[11px] text-slate-500">배정된 주문이 없습니다.</p>
      ) : (
        <>
          <div className="flex h-5 gap-[2px] overflow-hidden rounded">
            {parts.map((p) =>
              p.value > 0 ? <div key={p.label} className="h-full first:rounded-l last:rounded-r" style={{ width: `${(p.value / total) * 100}%`, background: p.color }} title={`${p.label} ${p.value}건`} /> : null,
            )}
          </div>
          <div className="mt-1.5 grid grid-cols-2 gap-1 text-[11px]">
            {parts.map((p) => (
              <div key={p.label} className="flex items-center gap-1.5">
                <span className="inline-block h-2 w-2 rounded-sm" style={{ background: p.color }} />
                <span className="text-slate-700">{p.label}</span>
                <span className="ml-auto font-mono tabular-nums text-slate-900">
                  {p.value}건 · {((p.value / total) * 100).toFixed(0)}%
                </span>
              </div>
            ))}
          </div>
          <div className="mt-1 grid grid-cols-2 gap-1 text-[10px] text-slate-500">
            <span>평균 {fmtMin(d.droneAvgSec)} (완료 {d.droneDelivered})</span>
            <span>평균 {fmtMin(d.riderAvgSec)} (완료 {d.riderDelivered})</span>
          </div>
        </>
      )}
    </Card>
  );
}

function HistogramCard() {
  const d = useSimStore((s) => s.dashboard);
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...d.histogram.map((h) => h.count));
  return (
    <Card title="배송 시간 분포 (드론, 주문 → 문 앞)">
      {d.histogram.length === 0 ? (
        <p className="text-[11px] text-slate-500">아직 완료된 주문이 없습니다.</p>
      ) : (
        <>
          <div className="relative flex h-20 items-end gap-[2px] border-b border-slate-300">
            {d.histogram.map((h, i) => (
              <div key={h.fromMin} className="flex h-full flex-1 items-end" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                <div className="w-full rounded-t" style={{ height: `${(h.count / max) * 100}%`, minHeight: h.count ? 2 : 0, background: '#2a78d6', opacity: hover === null || hover === i ? 1 : 0.5 }} />
              </div>
            ))}
            {hover !== null && (
              <div className="pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-slate-900 px-2 py-0.5 text-[11px] text-white">
                {d.histogram[hover].fromMin}~{d.histogram[hover].fromMin + HIST_BIN_MIN}분 · {d.histogram[hover].count}건
              </div>
            )}
          </div>
          <div className="flex justify-between text-[10px] text-slate-500">
            <span>0분</span>
            <span>{d.histogram.length * HIST_BIN_MIN}분</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-600">
            중앙값 <b className="font-mono">{fmtMin(d.p50Sec)}</b> · 90% <b className="font-mono">{fmtMin(d.p90Sec)}</b> · 최대 <b className="font-mono">{fmtMin(d.maxSec)}</b>
          </div>
        </>
      )}
    </Card>
  );
}

/** 작은 추세선 (한 그래프 = 한 측정값, 축 하나). 마우스 위치의 값을 보여 준다 */
function Spark({ data, pick, label, color, unit }: { data: HistorySample[]; pick: (h: HistorySample) => number; label: string; color: string; unit: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 300;
  const H = 46;
  const vals = data.map(pick);
  const max = Math.max(1, ...vals);
  const x = (i: number) => (data.length <= 1 ? W : (i / (data.length - 1)) * W);
  const y = (v: number) => H - 2 - (v / max) * (H - 6);
  const d = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const cur = hover ?? vals.length - 1;
  return (
    <div>
      <div className="flex items-baseline justify-between text-[11px]">
        <span className="text-slate-600">{label}</span>
        <span className="font-mono tabular-nums text-slate-900">
          {vals.length ? `${vals[cur]}${unit}` : '-'}
          {hover !== null && <span className="ml-1 text-slate-500">@{formatClock(data[cur].t)}</span>}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-12 w-full"
        preserveAspectRatio="none"
        onMouseMove={(e) => {
          if (data.length < 2) return;
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.max(0, Math.min(data.length - 1, Math.round(((e.clientX - r.left) / r.width) * (data.length - 1)))));
        }}
        onMouseLeave={() => setHover(null)}
      >
        <line x1={0} x2={W} y1={H - 2} y2={H - 2} stroke="#e2e8f0" strokeWidth={1} />
        {data.length > 1 && <path d={d} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} stroke="#94a3b8" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
      </svg>
    </div>
  );
}

function TrendCard() {
  const history = useSimStore((s) => s.history);
  return (
    <Card title="추세" right={<span className="text-[10px] text-slate-400">{HISTORY_EVERY_SEC}초마다 · 최근 1시간</span>}>
      {history.length < 2 ? (
        <p className="text-[11px] text-slate-500">시뮬레이션이 진행되면 그려집니다.</p>
      ) : (
        <div className="space-y-1.5">
          <Spark data={history} pick={(h) => h.airborne} label="운항 중 드론" color="#2a78d6" unit="대" />
          <Spark data={history} pick={(h) => h.waiting} label="기다리는 주문 (도크 선반 + 스테이션)" color="#eb6834" unit="건" />
          <Spark data={history} pick={(h) => h.delivered} label="누적 완료" color="#1baf7a" unit="건" />
        </div>
      )}
    </Card>
  );
}

const courierPhaseText: Record<string, string> = {
  IDLE: '대기',
  TO_DOOR: '동으로 이동',
  IN_BUILDING: '엘리베이터·인계',
  BACK: '복귀',
};

/** 문 앞 배송 방식별 비교 (드론 완료 주문) */
function DropoffCard() {
  const d = useSimStore((s) => s.dashboard.byDropoff);
  const rows = [
    { key: 'BALCONY' as const, label: '발코니 도크 직배송', color: '#eda100' },
    { key: 'STATION' as const, label: '스테이션 + 배송원', color: '#2a78d6' },
  ];
  const max = Math.max(1, ...rows.map((r) => d[r.key].avgSec ?? 0));
  return (
    <Card title="문 앞 배송 방식 비교">
      {d.BALCONY.n + d.STATION.n === 0 ? (
        <p className="text-[11px] text-slate-500">완료된 드론 주문이 없습니다.</p>
      ) : (
        <table className="w-full text-[11px]">
          <thead>
            <tr className="text-[10px] text-slate-400">
              <th className="text-left font-normal">방식</th>
              <th className="font-normal">완료</th>
              <th className="font-normal">착륙·투입 → 문 앞</th>
              <th className="text-left font-normal">주문 → 문 앞 평균</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const v = d[r.key];
              return (
                <tr key={r.key} className="text-slate-700">
                  <td className="py-0.5">
                    <span className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ background: r.color }} />
                    {r.label}
                  </td>
                  <td className="text-center font-mono tabular-nums">{v.n}</td>
                  <td className="text-center font-mono tabular-nums">{fmtMin(v.lastSec)}</td>
                  <td>
                    <div className="flex items-center gap-1">
                      <div className="h-2 rounded-r" style={{ width: `${((v.avgSec ?? 0) / max) * 60}%`, background: r.color }} />
                      <span className="font-mono tabular-nums">{fmtMin(v.avgSec)}</span>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function LastMileCard() {
  const stations = useSimStore((s) => s.stations);
  const couriers = useSimStore((s) => s.couriers);
  return (
    <Card title="스테이션 → 문 앞 (단지 배송원)">
      <div className="space-y-2">
        {stations.map((st) => (
          <div key={st.stationId}>
            <div className="flex items-center gap-2 text-[11px]">
              <span className="font-semibold text-slate-800">{stationName(st.stationId)}</span>
              <span className={`rounded px-1.5 ${st.queue > 0 ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-500'}`}>대기 {st.queue}건</span>
              <span className="ml-auto text-slate-600">
                배송원 {st.busy}/{st.couriers} 출동
              </span>
            </div>
            <ul className="mt-0.5 space-y-0.5 pl-2 text-[11px] text-slate-600">
              {couriers
                .filter((c) => c.stationId === st.stationId)
                .map((c) => (
                  <li key={c.id} className="flex gap-1.5">
                    <span>{c.phase === 'IDLE' ? '🧍' : '🚶'}</span>
                    <span className="w-24">{courierPhaseText[c.phase]}</span>
                    {c.buildingId && c.phase !== 'IDLE' && (
                      <span className="text-slate-500">
                        {buildingName(c.buildingId)} {c.floor}층{c.carrying ? ` · ${c.carrying}건` : ''}
                      </span>
                    )}
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </div>
      <p className="mt-1.5 text-[10px] leading-snug text-slate-400">
        스테이션 → 동 1층 도보(직선 × {defaultConfig.lastMile.detourFactor}, {defaultConfig.lastMile.walkSpeedMs}m/s) → 엘리베이터 대기{' '}
        {defaultConfig.lastMile.elevatorWaitMinSec}~{defaultConfig.lastMile.elevatorWaitMaxSec}초 → 층 상승 → 인계 {defaultConfig.lastMile.handoffSec}초/건. 같은 동은 최대{' '}
        {defaultConfig.lastMile.batchMax}건까지 묶어서 갑니다.
      </p>
    </Card>
  );
}

function exportCsv() {
  const snap = engine.getSnapshot();
  const csv = ordersToCsv(snap.orders, defaultMap);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `drone-delivery-orders-${formatClock(snap.time).replace(/:/g, '')}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DashboardPanel() {
  const d = useSimStore((s) => s.dashboard);
  const total = useSimStore((s) => s.orders.total);
  const airborne = useSimStore((s) => s.drones.filter((x) => x.phase !== 'IDLE' && x.phase !== 'LANDED' && x.phase !== 'FAILED').length);
  const fleet = useSimStore((s) => s.drones.length);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-3 gap-1">
        <Stat label="평균 배송 시간" value={fmtMin(d.avgTotalSec)} sub="주문 → 문 앞" />
        <Stat label="완료" value={String(d.delivered)} sub={`전체 ${total} · 진행 ${d.inProgress}${d.failed ? ` · 실패 ${d.failed}` : ''}`} />
        <Stat label="운항 중 드론" value={`${airborne}/${fleet}`} sub="지금" />
        <Stat label="중앙값" value={fmtMin(d.p50Sec)} sub="절반이 이 안에" />
        <Stat label="90%" value={fmtMin(d.p90Sec)} sub="10건 중 9건" />
        <Stat label="시간당 처리" value={d.perHour === null ? '-' : d.perHour.toFixed(1)} sub="완료 건/시간" />
      </div>
      <IncidentPanel />
      <SegmentCard />
      <ModeCard />
      <HistogramCard />
      <TrendCard />
      <DropoffCard />
      <LastMileCard />
      <Card title="결과 내보내기">
        <button onClick={exportCsv} disabled={total === 0} className="w-full rounded-md bg-slate-800 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-40">
          ⬇ 주문별 구간 시간 CSV ({total}건)
        </button>
        <p className="mt-1 text-[10px] leading-snug text-slate-400">
          주문마다 가게·스테이션·목적 동·방식·상태, 12개 시각(초), 10개 구간 시간(초), 총 배송 시간이 들어갑니다. 엑셀에서 바로 열립니다.
        </p>
      </Card>
    </div>
  );
}
