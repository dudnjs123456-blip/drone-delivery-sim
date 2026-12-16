/** M17 패드 접근 보호: 하강 기둥 확인, 교착 시 비켜 서기 */
import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../config';
import { prepareMap } from '../map/defaultMap';
import rawVirtual from '../../data/map.json';
import { LocalSimEngine } from './LocalSimEngine';

const map = prepareMap(rawVirtual);

function engine() {
  const e = new LocalSimEngine();
  e.load(map, defaultConfig, 1);
  // 비공개 메서드를 직접 시험한다
  return e as unknown as {
    runtimes: unknown[];
    descentColumnBusy(rt: unknown, pad: { x: number; y: number; z: number }): boolean;
    stepAsideFrom(me: unknown, pri: unknown, gap: number): { x: number; y: number; z: number } | null;
  };
}

const fake = (id: string, x: number, y: number, z: number, path: { x: number; y: number; z: number }[] = []) => ({
  drone: { id, phase: 'CRUISE', position: { x, y, z }, path, pathIndex: 1 },
  mission: { stationId: 'none' },
});

describe('패드 접근 보호 (M17)', () => {
  it('기본값: 켬', () => {
    expect(defaultConfig.traffic.padApproachGuard).toBe(true);
  });

  it('하강 기둥: 패드 위 이격 반경 안, 내 고도 아래에 다른 드론이 있으면 막힘', () => {
    const e = engine();
    const me = fake('A', 0, 0, 70);
    const pad = { x: 0, y: 0, z: 0 };
    e.runtimes = [me, fake('B', 8, 3, 60)];
    expect(e.descentColumnBusy(me, pad)).toBe(true);
    // 반경 밖이면 괜찮다
    e.runtimes = [me, fake('B', 30, 0, 60)];
    expect(e.descentColumnBusy(me, pad)).toBe(false);
    // 나보다 한참 위면 괜찮다 (내가 내려가는 길이 아니다)
    e.runtimes = [me, fake('B', 5, 0, 90)];
    expect(e.descentColumnBusy(me, pad)).toBe(false);
  });

  it('비켜 서기: 길을 받은 드론의 진행 직선에서 옆으로 gap 이상 떨어지고 고도는 그대로', () => {
    const e = engine();
    const pri = fake('P', 0, 0, 140, [{ x: 0, y: 0, z: 140 }, { x: 200, y: 0, z: 140 }]).drone;
    const me = fake('M', 15, 3, 140).drone;
    const p = e.stepAsideFrom(me, pri, 19)!;
    expect(p).not.toBeNull();
    expect(Math.abs(p.y)).toBeGreaterThanOrEqual(19 - 1e-6);
    expect(p.z).toBe(140);
    // 이미 충분히 옆이면 움직이지 않는다
    expect(e.stepAsideFrom(fake('M', 15, 25, 140).drone, pri, 19)).toBeNull();
  });

  it('비켜 서기: 상대가 수직 상승 중(진행 방향 없음)이면 멀어지기만 하고, 이미 멀면 상대 쪽으로 끌려가지 않는다', () => {
    const e = engine();
    // 패드 위에서 곧장 올라가는 드론: 다음 지점이 바로 위
    const pri = fake('P', 70, 90, 20, [{ x: 70, y: 90, z: 0 }, { x: 70, y: 90, z: 50 }]).drone;
    // 70m 밖: 그대로 둔다 (예전에는 패드 옆 24m 지점으로 보내 충돌)
    expect(e.stepAsideFrom(fake('M', 0, 75, 50).drone, pri, 24)).toBeNull();
    // 가까우면 상대에게서 gap 만큼 멀어진다
    const p = e.stepAsideFrom(fake('M', 60, 90, 50).drone, pri, 24)!;
    expect(p).not.toBeNull();
    expect(Math.hypot(p.x - 70, p.y - 90)).toBeCloseTo(24, 5);
    expect(p.x).toBeLessThan(60);
  });
});
