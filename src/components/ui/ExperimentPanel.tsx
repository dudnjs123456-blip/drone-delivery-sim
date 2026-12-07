'use client';

import { useMemo, useState } from 'react';
import { EXPERIMENTS, experimentById } from '@/sim/experiments/presets';
import {
  type ExperimentCondition,
  type MetricKey,
  type RunMetrics,
  METRICS,
  diffsVsBaseline,
  fmtSummary,
  runsToCsv,
  summarizeRuns,
  summaryToCsv,
  summaryToMarkdown,
} from '@/sim/experiments/runExperiment';
import type { Summary } from '@/sim/experiments/stats';
import { useExperimentStore } from '@/store/experimentStore';

const SEED_OPTIONS = [3, 5, 10, 20];
const MARK = '#2a78d6';

function loadText(c: ExperimentCondition): string {
  const l = c.load.kind === 'PEAK' ? `분당 ${c.load.ordersPerMin}건` : `배달앱 피크 분당 ${c.load.peakPerMin}건 (${c.load.startHour}시~)`;
  return `${l} · 주문 ${c.orderMin}분 + 남은 주문 처리 (최대 ${c.drainMin}분)`;
}

function download(name: string, text: string, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** 조건별 평균과 95% 신뢰구간 (가로 점 + 수염). 마우스를 올리면 값 */
function IntervalPlot({ rows, unit, digits }: { rows: { label: string; s: Summary | undefined }[]; unit: string; digits: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const vals = rows.flatMap((r) => (r.s ? [r.s.mean - (r.s.ci95 || 0), r.s.mean + (r.s.ci95 || 0), r.s.min, r.s.max] : []));
  if (!vals.length) return <div className="h-10 rounded bg-slate-50 text-center text-[11px] leading-10 text-slate-400">결과가 나오면 여기에 보입니다</div>;
  let lo = Math.min(0, ...vals);
  let hi = Math.max(...vals);
  if (hi === lo) hi = lo + 1;
  const padv = (hi - lo) * 0.06;
  lo = lo < 0 ? lo - padv : lo;
  hi += padv;
  const x = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  const ticks = [lo, (lo + hi) / 2, hi];
  return (
    <div className="space-y-1">
      {rows.map((r, i) => (
        <div key={r.label} className="relative flex h-6 items-center" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
          <div className="w-24 shrink-0 truncate pr-2 text-right text-[11px] text-slate-600">{r.label}</div>
          <div className="relative h-full flex-1 border-l border-slate-200">
            {r.s && (
              <>
                {/* 시드별 범위 (최소~최대) */}
                <div className="absolute top-1/2 h-px -translate-y-1/2 bg-slate-300" style={{ left: x(r.s.min), width: `calc(${x(r.s.max)} - ${x(r.s.min)})` }} />
                {/* 95% 신뢰구간 */}
                {!Number.isNaN(r.s.ci95) && (
                  <div
                    className="absolute top-1/2 h-[2px] -translate-y-1/2 rounded"
                    style={{ left: x(r.s.mean - r.s.ci95), width: `calc(${x(r.s.mean + r.s.ci95)} - ${x(r.s.mean - r.s.ci95)})`, background: MARK }}
                  />
                )}
                <div
                  className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-white"
                  style={{ left: x(r.s.mean), background: MARK, opacity: hover === null || hover === i ? 1 : 0.5 }}
                />
              </>
            )}
          </div>
          {hover === i && r.s && (
            <div className="pointer-events-none absolute -top-7 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded bg-slate-900 px-2 py-0.5 text-[11px] text-white">
              {r.label}: 평균 {r.s.mean.toFixed(digits)}
              {unit} · 95% CI ±{Number.isNaN(r.s.ci95) ? '-' : r.s.ci95.toFixed(digits)} · 범위 {r.s.min.toFixed(digits)}~{r.s.max.toFixed(digits)} · 시드 {r.s.n}개
            </div>
          )}
        </div>
      ))}
      <div className="ml-24 flex justify-between text-[10px] tabular-nums text-slate-400">
        {ticks.map((t, i) => (
          <span key={i}>
            {t.toFixed(digits)}
            {i === ticks.length - 1 ? unit : ''}
          </span>
        ))}
      </div>
      <div className="ml-24 flex flex-wrap gap-x-3 gap-y-0.5 whitespace-nowrap text-[10px] text-slate-500">
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: MARK }} /> 평균
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-[2px] w-3" style={{ background: MARK }} /> 95% 신뢰구간
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-px w-3 bg-slate-300" /> 시드별 최소~최대
        </span>
      </div>
    </div>
  );
}

export function ExperimentPanel() {
  const st = useExperimentStore();
  const spec = experimentById(st.specId)!;
  const [metric, setMetric] = useState<MetricKey>('avgMin');
  const runs = useMemo(() => st.runs.filter((r): r is RunMetrics => !!r), [st.runs]);
  const summaries = useMemo(() => summarizeRuns(spec, runs), [spec, runs]);
  const diffs = useMemo(() => diffsVsBaseline(spec, runs), [spec, runs]);
  const shown = METRICS.filter((m) => summaries.some((s) => s.metrics[m.key]));
  const running = st.status === 'running';
  const elapsed = ((running ? st.lastAt : st.finishedAt || st.lastAt) - st.startedAt) / 1000;
  const progressRuns = st.done + Object.values(st.partial).reduce((a, v) => a + v, 0);
  const eta = progressRuns > 0.05 ? (elapsed / progressRuns) * (st.total - progressRuns) : null;
  const mdef = METRICS.find((m) => m.key === metric)!;
  const fileBase = `${spec.id}-s${st.seedCount}`;

  return (
    <div className="space-y-2">
      <section className="rounded-lg border border-slate-200 bg-white p-2">
        <h2 className="mb-1 text-xs font-bold text-slate-800">다중 시드 실험</h2>
        <p className="mb-2 text-[11px] leading-snug text-slate-500">
          같은 조건을 시드(난수)만 바꿔 여러 번 돌려, 한 번의 운에 좌우되지 않는 평균과 95% 신뢰구간을 냅니다. 화면 밖에서 빠르게 돌고, 지금 보이는 시뮬레이션에는 영향이 없습니다.
        </p>
        <div className="space-y-1">
          {EXPERIMENTS.map((e) => (
            <button
              key={e.id}
              disabled={running}
              onClick={() => st.setSpec(e.id)}
              className={`block w-full rounded-md border px-2 py-1.5 text-left disabled:cursor-not-allowed ${e.id === st.specId ? 'border-slate-800 bg-slate-50' : 'border-slate-200 hover:border-slate-400'}`}
            >
              <div className="text-xs font-semibold text-slate-800">{e.title}</div>
              <div className="text-[10px] leading-snug text-slate-500">{e.question}</div>
            </button>
          ))}
        </div>
        <div className="mt-2 rounded bg-slate-50 px-2 py-1.5 text-[10px] leading-snug text-slate-600">
          <div>조건: {spec.conditions.map((c) => c.label).join(' / ')} (첫 번째가 기준)</div>
          <div>부하: {loadText(spec.conditions[0])}</div>
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <span className="text-[11px] text-slate-600">시드</span>
          {SEED_OPTIONS.map((n) => (
            <button
              key={n}
              disabled={running}
              onClick={() => st.setSeedCount(n)}
              className={`rounded px-2 py-0.5 text-[11px] disabled:cursor-not-allowed ${st.seedCount === n ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}
            >
              {n}개
            </button>
          ))}
          <span className="ml-auto text-[10px] text-slate-400">{spec.conditions.length * st.seedCount}회 실행</span>
        </div>
        {running ? (
          <button onClick={st.cancel} className="mt-2 w-full rounded-md bg-rose-600 py-1.5 text-xs font-medium text-white hover:bg-rose-500">
            ■ 중지
          </button>
        ) : (
          <button onClick={st.start} className="mt-2 w-full rounded-md bg-slate-800 py-1.5 text-xs font-medium text-white hover:bg-slate-700">
            ▶ 실험 시작
          </button>
        )}
        {st.status !== 'idle' && (
          <div className="mt-2">
            <div className="h-1.5 overflow-hidden rounded bg-slate-100">
              <div className="h-full rounded transition-all" style={{ width: `${st.total ? (progressRuns / st.total) * 100 : 0}%`, background: MARK }} />
            </div>
            <div className="mt-0.5 flex justify-between text-[10px] tabular-nums text-slate-500">
              <span>
                {st.done}/{st.total}
                {st.status === 'done' ? ' 완료' : st.status === 'cancelled' ? ' 중지됨' : st.status === 'error' ? ' 오류' : ` 실행 중 (worker ${st.workers}개)`}
              </span>
              <span>
                {elapsed.toFixed(0)}초{running && eta !== null ? ` · 약 ${Math.ceil(eta)}초 남음` : ''}
              </span>
            </div>
            {st.error && <div className="mt-1 text-[11px] text-rose-700">⚠ {st.error}</div>}
          </div>
        )}
      </section>

      {runs.length > 0 && (
        <>
          <section className="rounded-lg border border-slate-200 bg-white p-2">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <h2 className="text-xs font-bold text-slate-800">조건별 비교</h2>
              <select value={metric} onChange={(e) => setMetric(e.target.value as MetricKey)} className="rounded border border-slate-200 px-1 py-0.5 text-[11px] text-slate-700">
                {shown.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}({m.unit})
                  </option>
                ))}
              </select>
            </div>
            <IntervalPlot rows={summaries.map((s) => ({ label: s.label, s: s.metrics[metric] }))} unit={mdef.unit} digits={mdef.digits} />
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-2">
            <h2 className="mb-1 text-xs font-bold text-slate-800">지표 표 (평균 ± 95% 신뢰구간)</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-slate-500">
                    <th className="py-0.5 pr-1 text-left font-normal">지표</th>
                    {summaries.map((s) => (
                      <th key={s.conditionId} className="whitespace-nowrap px-1 py-0.5 text-right font-normal">
                        {s.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((m) => (
                    <tr key={m.key} className={`border-t border-slate-100 ${m.key === metric ? 'bg-slate-50' : ''}`} onClick={() => setMetric(m.key)}>
                      <td className="cursor-pointer py-1 pr-1 align-top text-slate-700">
                        {m.label}
                        <span className="text-slate-400">({m.unit})</span>
                      </td>
                      {summaries.map((s, i) => {
                        const d = diffs[i][m.key];
                        const better = d && d.significant && d.diff !== 0 ? (d.diff < 0) === (m.better === 'low') : null;
                        return (
                          <td key={s.conditionId} className="px-1 py-1 text-right align-top">
                            <div className="whitespace-nowrap font-mono tabular-nums text-slate-900">{fmtSummary(s.metrics[m.key], m.digits)}</div>
                            {d && (
                              <div className="whitespace-nowrap font-mono text-[10px] tabular-nums text-slate-500">
                                {d.diff >= 0 ? '+' : ''}
                                {d.diff.toFixed(m.digits)}
                                {better !== null && (
                                  <span className={`ml-0.5 font-sans ${better ? 'text-emerald-700' : 'text-rose-700'}`}>{better ? '▲ 나음' : '▼ 나쁨'}</span>
                                )}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-1.5 text-[10px] leading-snug text-slate-400">
              둘째 줄은 기준(첫 열)과의 차이입니다. 모든 조건이 같은 시드로 돌아 주문이 들어오는 패턴이 같으므로, 같은 시드끼리 짝지어 비교합니다. ▲·▼ 는 그 차이의 95% 신뢰구간이 0을 포함하지 않을 때만 붙습니다.
              {runs.length < st.total && ' (아직 실행 중이라 일부 시드만 반영)'}
            </p>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-2">
            <h2 className="mb-1.5 text-xs font-bold text-slate-800">결과 내보내기</h2>
            <div className="grid grid-cols-3 gap-1">
              <button onClick={() => download(`${fileBase}.runs.csv`, runsToCsv(spec, runs))} className="rounded-md bg-slate-100 py-1.5 text-[11px] text-slate-800 hover:bg-slate-200">
                ⬇ 실행별 CSV
              </button>
              <button onClick={() => download(`${fileBase}.summary.csv`, summaryToCsv(summaries))} className="rounded-md bg-slate-100 py-1.5 text-[11px] text-slate-800 hover:bg-slate-200">
                ⬇ 요약 CSV
              </button>
              <button
                onClick={() => download(`${fileBase}.md`, summaryToMarkdown(spec, runs), 'text/markdown;charset=utf-8')}
                className="rounded-md bg-slate-100 py-1.5 text-[11px] text-slate-800 hover:bg-slate-200"
              >
                ⬇ 마크다운 표
              </button>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
