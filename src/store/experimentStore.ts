/**
 * 화면에서 돌리는 다중 시드 실험 상태. 탭을 바꿔도 실험이 계속되도록 컴포넌트 밖(전역 store)에 둔다.
 * Web Worker 를 코어 수만큼(최대 4개) 띄워 (조건, 시드) 실행을 나눠 맡긴다.
 */
import { create } from 'zustand';
import { experimentById } from '@/sim/experiments/presets';
import { type RunMetrics, plannedRuns, seedList } from '@/sim/experiments/runExperiment';

export type ExperimentStatus = 'idle' | 'running' | 'done' | 'cancelled' | 'error';

interface ExperimentState {
  specId: string;
  seedCount: number;
  status: ExperimentStatus;
  done: number;
  total: number;
  startedAt: number;
  finishedAt: number;
  /** 마지막으로 실행 하나가 끝난 시각 (경과·남은 시간 표시용) */
  lastAt: number;
  /** 끝난 실행 (실험 계획 순서, 아직 안 끝난 자리는 비어 있음) */
  runs: (RunMetrics | undefined)[];
  error: string | null;
  workers: number;
  /** 진행 중인 실행의 진행 비율 (계획 순서 → 0~1) */
  partial: Record<number, number>;
  setSpec: (id: string) => void;
  setSeedCount: (n: number) => void;
  start: () => void;
  cancel: () => void;
}

let pool: Worker[] = [];
const stopPool = () => {
  for (const w of pool) w.terminate();
  pool = [];
};

export const useExperimentStore = create<ExperimentState>((set, get) => ({
  specId: 'fleet-modes',
  seedCount: 5,
  status: 'idle',
  done: 0,
  total: 0,
  startedAt: 0,
  finishedAt: 0,
  lastAt: 0,
  runs: [],
  error: null,
  workers: 0,
  partial: {},
  setSpec: (specId) => get().status !== 'running' && set({ specId, status: 'idle', runs: [], done: 0, total: 0, error: null }),
  setSeedCount: (seedCount) => get().status !== 'running' && set({ seedCount }),
  cancel: () => {
    stopPool();
    if (get().status === 'running') set({ status: 'cancelled', finishedAt: Date.now() });
  },
  start: () => {
    const { specId, seedCount, status } = get();
    const spec = experimentById(specId);
    if (!spec || status === 'running') return;
    stopPool();
    const plan = plannedRuns(spec, seedList(seedCount));
    const n = Math.max(1, Math.min(4, plan.length, (navigator.hardwareConcurrency || 2) - 1));
    set({ status: 'running', done: 0, total: plan.length, runs: new Array(plan.length), startedAt: Date.now(), finishedAt: 0, lastAt: Date.now(), error: null, workers: n, partial: {} });
    let next = 0;
    const feed = (w: Worker) => {
      if (next >= plan.length) return;
      const idx = next++;
      w.postMessage({ idx, specId, condId: plan[idx].cond.id, seed: plan[idx].seed });
    };
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL('../components/experiments/experiment.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<{ idx: number; r?: RunMetrics; error?: string; progress?: number }>) => {
        if (get().status !== 'running') return;
        if (e.data.progress !== undefined) {
          set({ partial: { ...get().partial, [e.data.idx]: e.data.progress }, lastAt: Date.now() });
          return;
        }
        if (e.data.error) {
          stopPool();
          set({ status: 'error', error: e.data.error, finishedAt: Date.now() });
          return;
        }
        const runs = get().runs.slice();
        runs[e.data.idx] = e.data.r;
        const done = get().done + 1;
        const partial = { ...get().partial };
        delete partial[e.data.idx];
        const finished = done >= plan.length;
        set({ runs, done, partial, lastAt: Date.now(), ...(finished ? { status: 'done' as const, finishedAt: Date.now() } : {}) });
        if (finished) stopPool();
        else feed(w);
      };
      w.onerror = (ev) => {
        stopPool();
        set({ status: 'error', error: ev.message || 'worker 오류', finishedAt: Date.now() });
      };
      pool.push(w);
      feed(w);
    }
  },
}));
