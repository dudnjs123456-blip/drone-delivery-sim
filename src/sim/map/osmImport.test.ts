import { describe, expect, it } from 'vitest';
import { ATTRIBUTION, makeProjector, osmToMap } from '../../../scripts/lib/osmToMap.mjs';
import { defaultConfig } from '../config';
import { LocalSimEngine } from '../engine/LocalSimEngine';
import { SCENARIOS } from '../../store/scenarios';
import type { FleetMode, MapData } from '../types';
import { pointInPolygon } from '../util/geometry';
import { loadMap } from './loadMap';
import { activeDocks, dockLaunchPads, dockParking, stationPads } from './pads';

const LAT = 35.8315;
const LON = 128.6185;
const HALF = 400;
const { toLatLon } = makeProjector(LAT, LON);

let seq = 1;
/** ENU 사각형 → Overpass out geom 닫힌 way */
function rect(x0: number, y0: number, w: number, h: number, tags: Record<string, string>) {
  const pts: [number, number][] = [
    [x0, y0],
    [x0 + w, y0],
    [x0 + w, y0 + h],
    [x0, y0 + h],
    [x0, y0],
  ];
  return { type: 'way', id: seq++, tags, geometry: pts.map(([x, y]) => toLatLon(x, y)).map(([lat, lon]) => ({ lat, lon })) };
}
function node(x: number, y: number, tags: Record<string, string>) {
  const [lat, lon] = toLatLon(x, y);
  return { type: 'node', id: seq++, lat, lon, tags };
}

/** 합성 OSM: 남북 두 줄 아파트, 서쪽 상가 3동과 음식점, 변전소, 제외돼야 할 건물들 */
function fixture() {
  const els: unknown[] = [];
  for (const [row, y] of [
    ['N', 150],
    ['S', -170],
  ] as const) {
    for (let k = 0; k < 4; k++) els.push(rect(-60 + k * 80, y, 40, 16, { building: 'apartments', 'building:levels': '15', ...(k < 3 ? { name: `${row}${101 + k}동` } : {}) }));
  }
  els.push(rect(-280, 80, 60, 30, { building: 'commercial', 'building:levels': '4', name: '상가 북' }));
  els.push(rect(-280, -110, 60, 30, { building: 'retail', height: '12' }));
  els.push(rect(-280, -15, 45, 30, { building: 'commercial' }));
  els.push(node(-250, 79, { amenity: 'restaurant', cuisine: 'chicken', name: '바삭치킨' }));
  els.push(node(-235, 79, { amenity: 'restaurant', cuisine: 'pizza', name: '도우피자' }));
  els.push(node(-250, -111, { amenity: 'fast_food', name: '엄마분식' }));
  els.push(node(-235, -111, { amenity: 'cafe', name: '모퉁이카페' }));
  // 제외: 너무 작음, 지하, 범위 밖
  els.push(rect(200, 0, 3, 3, { building: 'shed' }));
  els.push(rect(150, 40, 30, 20, { building: 'yes', location: 'underground' }));
  els.push(rect(390, 0, 30, 30, { building: 'house' }));
  // 비행금지구역
  els.push(node(250, -10, { power: 'substation' }));
  return { elements: els };
}

function convert() {
  const { map, report } = osmToMap(fixture(), { lat: LAT, lon: LON, halfSizeM: HALF, name: '합성 테스트 지도' });
  return { raw: map, map: loadMap(map), report };
}

describe('OSM → 지도 변환', () => {
  it('loadMap 검증을 통과하고, 좌표·범위·출처가 맞다', () => {
    const { map, report } = convert();
    expect(map.attribution).toBe(ATTRIBUTION);
    expect(map.bounds).toEqual({ minX: -HALF, minY: -HALF, maxX: HALF, maxY: HALF });
    expect(map.origin).toEqual({ lat: LAT, lon: LON });
    // 아파트 8 + 상가 3, 작은 창고·지하·범위 밖은 제외
    expect(report.buildings).toBe(11);
    expect(report.skipped.small + report.skipped.underground + report.skipped.outside).toBe(3);
    expect(map.buildings.filter((b) => b.kind === 'APARTMENT')).toHaveLength(8);
    // 높이: levels 15 → 45m, height 12 → 12m, 태그 없는 commercial → 기본 15m (추정)
    expect(map.buildings.find((b) => b.name === 'N101동')!.heightM).toBeCloseTo(45);
    expect(report.heightEstimated).toBe(1);
    // ENU: 첫 아파트 남서 꼭짓점 (-60, 150) 근처
    const n101 = map.buildings.find((b) => b.name === 'N101동')!;
    expect(Math.min(...n101.footprint.map((p) => p[0]))).toBeCloseTo(-60, 0);
    expect(Math.min(...n101.footprint.map((p) => p[1]))).toBeCloseTo(150, 0);
    expect(map.noFlyZones).toHaveLength(1);
  });

  it('설정·시나리오가 쓰는 ID 를 그대로 만든다', () => {
    const { map } = convert();
    expect(map.docks.filter((d) => d.kind !== 'THRU').map((d) => d.id).sort()).toEqual(['dock-a', 'dock-c']);
    expect(map.stores.map((s) => s.id).sort()).toEqual(Object.keys(defaultConfig.kitchen.profiles).sort());
    expect(map.stations.map((s) => s.id).sort()).toEqual(['station-n', 'station-s']);
    for (const sc of SCENARIOS) {
      expect(map.docks.some((d) => d.id === sc.fromDockId)).toBe(true);
      expect(map.stations.some((s) => s.id === sc.toStationId)).toBe(true);
    }
    // 실제 음식점 이름을 쓰고, 도크 배정은 치킨·피자 → A, 분식·카페 → C
    const st = (id: string) => map.stores.find((s) => s.id === id)!;
    expect(st('store-chicken').name).toContain('바삭치킨');
    expect(st('store-cafe').name).toContain('모퉁이카페');
    expect(st('store-chicken').dockId).toBe('dock-a');
    expect(st('store-pizza').dockId).toBe('dock-a');
    expect(st('store-bunsik').dockId).toBe('dock-c');
    expect(st('store-cafe').dockId).toBe('dock-c');
    expect(st('store-chicken').walkToDockSec).toBeGreaterThanOrEqual(60);
  });

  it('패드·격납고가 옥상 안에 있고, 스테이션 패드는 건물에서 8m 이상 떨어진 빈 땅이다', () => {
    const { map } = convert();
    for (const mode of ['HUB', 'THRU_SHARED'] as FleetMode[]) {
      for (const d of activeDocks(map, mode)) {
        const roof = map.buildings.find((b) => b.id === d.buildingId)!;
        for (const p of [...dockLaunchPads(map, d, mode), ...dockParking(map, d)]) expect(pointInPolygon(p.x, p.y, roof.footprint)).toBe(true);
      }
    }
    for (const s of map.stations) {
      for (const p of stationPads(s)) {
        for (const b of map.buildings) expect(pointInPolygon(p.x, p.y, b.footprint)).toBe(false);
      }
    }
    // 같은 옥상의 패드는 30m 이상 (드론 스루 운영 기준)
    const pads = activeDocks(map, 'THRU_SHARED').flatMap((d) => dockLaunchPads(map, d, 'THRU_SHARED').map((p) => ({ p, b: d.buildingId })));
    for (let i = 0; i < pads.length; i++)
      for (let j = i + 1; j < pads.length; j++)
        if (pads[i].b === pads[j].b) expect(Math.hypot(pads[i].p.x - pads[j].p.x, pads[i].p.y - pads[j].p.y)).toBeGreaterThanOrEqual(30);
  });

  it('모든 아파트를 어느 한 스테이션이 맡고, 북쪽이 station-n 이다', () => {
    const { map } = convert();
    const served = map.stations.flatMap((s) => s.servesBuildingIds);
    const apts = map.buildings.filter((b) => b.kind === 'APARTMENT').map((b) => b.id);
    expect(new Set(served)).toEqual(new Set(apts));
    expect(served).toHaveLength(apts.length);
    const n = map.stations.find((s) => s.id === 'station-n')!;
    const s = map.stations.find((x) => x.id === 'station-s')!;
    expect(n.position.y).toBeGreaterThan(s.position.y);
  });

  it('엔진으로 10분 피크 운항: 배송 10건 이상, 이격 위반 0', () => {
    const { map } = convert();
    const e = new LocalSimEngine();
    e.load(map as MapData, defaultConfig, 1);
    e.dispatch({ type: 'SET_FIRST_MILE_SCALE', scale: 0 });
    e.dispatch({ type: 'SET_PEAK_MODE', ordersPerMin: 5 });
    const DT = defaultConfig.time.fixedDtSec;
    for (let i = 0; i < 600 / DT; i++) e.step(DT);
    const s = e.getSnapshot();
    expect(s.orders.filter((o) => o.status === 'DELIVERED').length).toBeGreaterThanOrEqual(10);
    expect(s.traffic.violationEvents).toBe(0);
    expect(s.safety.crashes).toBe(0);
  }, 60_000);
});
