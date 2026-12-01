import { describe, expect, it } from 'vitest';
import vc from '../../data/maps/virtual-city.json';
import { defaultConfig } from '../config';
import { LocalSimEngine } from '../engine/LocalSimEngine';
import { usableSides } from '../orders/balcony';
import { distanceToPolygon } from '../pathfinding/obstacles';
import { pointInPolygon } from '../util/geometry';
import { prepareMap } from './defaultMap';
import { stationPads } from './pads';
import { mapRoads } from './roads';

const map = prepareMap(vc);
const gen = map.buildings.filter((b) => b.generated);

describe('도심·산업 건물 자동 배치', () => {
  it('건물을 세우고, 일부는 순항 고도보다 높다 (드론이 사이로 지나간다)', () => {
    expect(gen.length).toBeGreaterThan(100);
    expect(gen.some((b) => b.kind === 'INDUSTRIAL')).toBe(true);
    expect(gen.filter((b) => b.heightM > defaultConfig.altitude.cruiseM).length).toBeGreaterThan(10);
    // 같은 지도·같은 seed 면 같은 결과
    expect(prepareMap(vc).buildings.length).toBe(map.buildings.length);
  });

  it('운영에 필요한 곳을 비운다: 아파트 32m, 스테이션 패드, 도크 건물, 도로, 서로 겹치지 않음', () => {
    const apts = map.buildings.filter((b) => b.kind === 'APARTMENT');
    const dockB = new Set(map.docks.map((d) => d.buildingId));
    const pads = map.stations.flatMap((s) => stationPads(s));
    const roads = mapRoads(map);
    for (const g of gen) {
      for (const [x, y] of g.footprint) {
        for (const a of apts) expect(distanceToPolygon(x, y, a.footprint)).toBeGreaterThanOrEqual(31.9);
        for (const p of pads) expect(Math.hypot(x - p.x, y - p.y)).toBeGreaterThanOrEqual(15);
        for (const b of map.buildings) if (dockB.has(b.id)) expect(distanceToPolygon(x, y, b.footprint)).toBeGreaterThanOrEqual(24.9);
        for (const o of gen) if (o !== g) expect(pointInPolygon(x, y, o.footprint)).toBe(false);
        for (const r of roads)
          for (let i = 1; i < r.points.length; i++) {
            const [ax, ay] = r.points[i - 1];
            const [bx, by] = r.points[i];
            const dx = bx - ax;
            const dy = by - ay;
            const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
            expect(Math.hypot(x - ax - t * dx, y - ay - t * dy)).toBeGreaterThan(r.widthM / 2);
          }
      }
    }
  }, 60_000);

  it('발코니 도크를 쓸 수 있는 벽면이 그대로 남는다', () => {
    for (const a of map.buildings.filter((b) => b.kind === 'APARTMENT')) expect(usableSides(map, defaultConfig, a, 30).length).toBeGreaterThan(0);
  });

  it('건물 사이로 10분 피크 운항: 배송되고, 이격 위반·충돌 0', () => {
    const e = new LocalSimEngine();
    e.load(map, defaultConfig, 1);
    e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
    e.dispatch({ type: 'SET_PEAK_MODE', ordersPerMin: 5 });
    const DT = defaultConfig.time.fixedDtSec;
    for (let i = 0; i < 600 / DT; i++) e.step(DT);
    const s = e.getSnapshot();
    expect(s.orders.filter((o) => o.status === 'DELIVERED').length).toBeGreaterThanOrEqual(8);
    expect(s.traffic.violationEvents).toBe(0);
    expect(s.safety.crashes).toBe(0);
  }, 120_000);
});
