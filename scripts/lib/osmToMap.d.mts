/** scripts/lib/osmToMap.mjs 의 타입 (테스트에서 TypeScript 로 쓰기 위해) */
export const ATTRIBUTION: string;
export const PRESETS: Record<string, { lat: number; lon: number; half: number; name: string }>;
export const DAEGU_PRESETS: Set<string>;
export function overpassQuery(lat: number, lon: number, half: number): string;
export function makeProjector(lat0: number, lon0: number): { toEnu(lat: number, lon: number): [number, number]; toLatLon(x: number, y: number): [number, number] };
export interface OsmReport {
  buildings: number;
  apartments: number;
  commercial: number;
  heightEstimated: number;
  skipped: { underground: number; small: number; outside: number; open: number };
  food: number;
  dockCandidates: number;
  docks: { id: string; buildingId: string; name: string | null; x: number; y: number; z: number; pads: number }[];
  stores: { id: string; name: string; walkToDockSec: number; thru: string | null }[];
  stations: { id: string; x: number; y: number; serves: number }[];
  noFlyZones: number;
  roads: number;
  areas: number;
  trees: number;
  warnings: string[];
}
export function osmToMap(osm: { elements: unknown[] }, opt: { lat: number; lon: number; halfSizeM: number; name?: string; fill?: boolean }): { map: unknown; report: OsmReport };
