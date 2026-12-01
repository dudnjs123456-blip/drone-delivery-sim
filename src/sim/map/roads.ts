/**
 * 도로망: 지도에 roads 가 있으면(실제 지도) 그것을, 없으면 건물 배치에서 만든다.
 * 화면 장식과 도심 건물 자동 배치(cityFill)가 같은 도로를 써서, 건물이 도로 위에 서지 않는다.
 */
import type { MapData, MapRoad } from '../types';

/** 구간 목록을 합친다 */
function merge(iv: [number, number][]): [number, number][] {
  const s = [...iv].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]);
    else out.push([x[0], x[1]]);
  }
  return out;
}

/**
 * 건물 없는 띠에 격자 도로를 낸다 (가상 단지용).
 * 단지를 두르는 큰길 + 동 사이 단지 도로, 지도 범위가 단지보다 넓으면 바깥에 도심 격자 도로(120m 간격)도.
 */
export function synthRoads(map: MapData): MapRoad[] {
  const bs = map.buildings.filter((b) => !b.generated);
  if (!bs.length) return [];
  const xs = bs.flatMap((b) => b.footprint.map((p) => p[0]));
  const ys = bs.flatMap((b) => b.footprint.map((p) => p[1]));
  const { minX, minY, maxX, maxY } = map.bounds;
  const x0 = Math.max(minX + 10, Math.min(...xs) - 45);
  const x1 = Math.min(maxX - 10, Math.max(...xs) + 45);
  const y0 = Math.max(minY + 10, Math.min(...ys) - 45);
  const y1 = Math.min(maxY - 10, Math.max(...ys) + 45);
  const roads: MapRoad[] = [];
  const band = (axis: 0 | 1) => {
    const iv = merge(
      bs.map((b) => {
        const v = b.footprint.map((p) => p[axis]);
        return [Math.min(...v) - 6, Math.max(...v) + 6] as [number, number];
      }),
    );
    const mids: number[] = [];
    for (let i = 0; i + 1 < iv.length; i++) if (iv[i + 1][0] - iv[i][1] >= 16) mids.push((iv[i][1] + iv[i + 1][0]) / 2);
    return mids;
  };
  roads.push({ kind: 'major', widthM: 14, points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]] });
  for (const y of band(1)) roads.push({ kind: 'minor', widthM: 8, points: [[x0, y], [x1, y]] });
  for (const x of band(0)) roads.push({ kind: 'minor', widthM: 8, points: [[x, y0], [x, y1]] });
  // 단지 밖 도심 격자: 단지 큰길에서 120m 간격 (지도 끝 20m 안쪽까지)
  const grid = 120;
  for (let y = y0 - grid; y > minY + 20; y -= grid) roads.push({ kind: 'major', widthM: 12, points: [[minX + 20, y], [maxX - 20, y]] });
  for (let y = y1 + grid; y < maxY - 20; y += grid) roads.push({ kind: 'major', widthM: 12, points: [[minX + 20, y], [maxX - 20, y]] });
  for (let x = x0 - grid; x > minX + 20; x -= grid) roads.push({ kind: 'major', widthM: 12, points: [[x, minY + 20], [x, maxY - 20]] });
  for (let x = x1 + grid; x < maxX - 20; x += grid) roads.push({ kind: 'major', widthM: 12, points: [[x, minY + 20], [x, maxY - 20]] });
  // 단지 큰길을 지도 끝까지 이어 바깥 격자와 만나게
  if (y0 - grid > minY + 20 || y1 + grid < maxY - 20 || x0 - grid > minX + 20 || x1 + grid < maxX - 20) {
    roads.push({ kind: 'major', widthM: 14, points: [[minX + 20, y0], [maxX - 20, y0]] });
    roads.push({ kind: 'major', widthM: 14, points: [[minX + 20, y1], [maxX - 20, y1]] });
    roads.push({ kind: 'major', widthM: 14, points: [[x0, minY + 20], [x0, maxY - 20]] });
    roads.push({ kind: 'major', widthM: 14, points: [[x1, minY + 20], [x1, maxY - 20]] });
  }
  return roads;
}

/** 지도의 도로 (실제 지도는 OSM, 없으면 만든다) */
export function mapRoads(map: MapData): MapRoad[] {
  return map.roads?.length ? map.roads : synthRoads(map);
}
