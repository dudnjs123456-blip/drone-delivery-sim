'use client';

/**
 * 사고 분석: 추락·이격 위반·근접·비행금지구역 침범을 원인별로 모으고, 한 건씩 왜 일어났는지 보여 준다.
 * 항목을 누르면 카메라가 그 자리로 가고, 보고서(마크다운)로 내려받을 수 있다.
 */
import { useState } from 'react';
import { defaultMap } from '@/sim/map/defaultMap';
import { CAUSE_INFO, type Incident, incidentReport, summarizeIncidents } from '@/sim/safety/incidents';
import { engine, useSimStore } from '@/store/simStore';
import { useViewStore } from '@/store/viewStore';
import { formatClock } from './SimControls';

const KIND_LABEL: Record<Incident['kind'], string> = { CRASH: '추락', SEPARATION: '이격 위반', NEAR_MISS: '근접', TFR: '금지구역 침범' };
const KIND_TONE: Record<Incident['kind'], string> = {
  CRASH: 'bg-red-600 text-white',
  SEPARATION: 'bg-amber-100 text-amber-900',
  NEAR_MISS: 'bg-orange-100 text-orange-900',
  TFR: 'bg-rose-100 text-rose-900',
};

function exportReport() {
  const snap = engine.getSnapshot();
  const md = incidentReport(snap.incidents, defaultMap.name ?? '지도');
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `drone-incidents-${formatClock(snap.time).replace(/:/g, '')}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Row({ i }: { i: Incident }) {
  const [open, setOpen] = useState(false);
  const requestFocus = useViewStore((s) => s.requestFocus);
  return (
    <li className="rounded border border-slate-200 bg-white">
      <button
        onClick={() => {
          setOpen((v) => !v);
          requestFocus(i.position.x, i.position.y, 70);
        }}
        className="flex w-full items-start gap-1.5 px-1.5 py-1 text-left hover:bg-slate-50"
        title="누르면 자세히 보기 + 카메라가 그 자리로"
      >
        <span className={`shrink-0 rounded px-1 text-[10px] font-semibold ${KIND_TONE[i.kind]}`}>{KIND_LABEL[i.kind]}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[11px] font-medium text-slate-800">
            {formatClock(i.t)} {i.title}
          </span>
          <span className="block text-[10px] text-slate-600">원인: {CAUSE_INFO[i.cause].label}</span>
        </span>
        <span className="text-[10px] text-slate-400">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="space-y-1 border-t border-slate-100 px-2 py-1.5 text-[10px] leading-snug text-slate-600">
          <p className="text-[11px] text-slate-800">{i.explanation}</p>
          <p className="text-emerald-800">막으려면: {CAUSE_INFO[i.cause].fix}</p>
          {i.distM !== undefined && i.kind !== 'NEAR_MISS' && <p>가장 가까웠던 거리 {i.distM.toFixed(1)}m{i.endT !== undefined ? ` · ${(i.endT - i.t).toFixed(1)}초 동안` : ' · 진행 중'}</p>}
          <ul className="list-disc pl-3">
            {i.factors.map((f, k) => (
              <li key={k}>{f}</li>
            ))}
          </ul>
          {i.recent.length > 0 && (
            <details>
              <summary className="cursor-pointer text-slate-500">직전 30초 기록 {i.recent.length}건</summary>
              <ul className="mt-0.5 space-y-0.5 pl-2">
                {i.recent.map((r, k) => (
                  <li key={k}>{r}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </li>
  );
}

export function IncidentPanel() {
  const list = useSimStore((s) => s.incidents);
  const [kind, setKind] = useState<'ALL' | Incident['kind']>('ALL');
  const summary = summarizeIncidents(list);
  const crashes = list.filter((i) => i.kind === 'CRASH').length;
  const shown = list.filter((i) => kind === 'ALL' || i.kind === kind).slice(-12).reverse();
  const max = Math.max(1, ...summary.map((s) => s.crashes + s.others));
  return (
    <section className="rounded-lg border border-slate-200 bg-slate-50/60 p-2">
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="text-xs font-bold text-slate-800">🧯 사고 분석</h3>
        <span className={`rounded px-1.5 text-[10px] ${crashes ? 'bg-red-600 text-white' : 'bg-emerald-100 text-emerald-800'}`}>
          추락 {crashes} · 위반·근접 {list.length - crashes}
        </span>
      </div>
      {list.length === 0 ? (
        <p className="text-[11px] text-slate-500">아직 사고·위반이 없습니다. 생기면 그 순간의 상황과 원인을 여기에 정리합니다.</p>
      ) : (
        <>
          <table className="w-full text-[11px]">
            <tbody>
              {summary.map((s) => (
                <tr key={s.cause} className="text-slate-700" title={`막으려면: ${s.fix}`}>
                  <td className="py-0.5 pr-1">{s.label}</td>
                  <td className="w-24">
                    <div className="flex h-2 overflow-hidden rounded bg-slate-200">
                      <div className="bg-red-600" style={{ width: `${(s.crashes / max) * 100}%` }} />
                      <div className="bg-amber-400" style={{ width: `${(s.others / max) * 100}%` }} />
                    </div>
                  </td>
                  <td className="w-16 text-right font-mono tabular-nums">
                    {s.crashes ? <span className="text-red-700">{s.crashes}</span> : 0} / {s.others}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-0.5 text-[10px] text-slate-400">빨강 추락 · 노랑 위반·근접. 줄에 마우스를 올리면 막는 방법이 보입니다.</p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {(['ALL', 'CRASH', 'SEPARATION', 'NEAR_MISS', 'TFR'] as const).map((k) => (
              <button key={k} onClick={() => setKind(k)} className={`rounded px-1.5 py-0.5 text-[10px] ${kind === k ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 hover:bg-slate-100'}`}>
                {k === 'ALL' ? '전체' : KIND_LABEL[k]}
              </button>
            ))}
            <button onClick={exportReport} className="ml-auto rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-white hover:bg-slate-700">
              ⬇ 사고 보고서
            </button>
          </div>
          <ul className="mt-1 space-y-1">
            {shown.map((i) => (
              <Row key={i.id} i={i} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
