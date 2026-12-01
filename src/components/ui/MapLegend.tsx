import { palette } from '@/components/scene/palette';
import { defaultConfig } from '@/sim/config';
import { activeDocks } from '@/sim/map/pads';
import type { MapData } from '@/sim/types';
import { useSimStore } from '@/store/simStore';
import { WeatherLine } from './WeatherLine';

export function MapLegend({ map }: { map: MapData }) {
  const mode = useSimStore((s) => s.fleetMode);
  const thru = activeDocks(map, mode).filter((d) => d.kind === 'THRU').length;
  const hubNote = mode === 'THRU_SHARED' ? ' (공유 드론 기지)' : mode === 'THRU' ? ' (미사용)' : '';
  const apts = map.buildings.filter((b) => b.kind === 'APARTMENT');
  const coms = map.buildings.filter((b) => b.kind === 'COMMERCIAL');
  const inds = map.buildings.filter((b) => b.kind === 'INDUSTRIAL');
  const gen = map.buildings.filter((b) => b.generated);
  const tallGen = gen.filter((b) => b.heightM > defaultConfig.altitude.cruiseM).length;
  const tallest = Math.max(...apts.map((b) => b.heightM));

  const items = [
    { color: '#8b95a1', label: `아파트 ${apts.length}개 동 (최고 ${tallest}m)` },
    { color: palette.commercialWall, label: `상가·오피스 ${coms.length}동` },
    ...(inds.length ? [{ color: '#b8c0c6', label: `공장·창고 ${inds.length}동` }] : []),
    ...(gen.length ? [{ color: '#9fb3c4', label: `자동 배치 ${gen.length}동 (순항 고도보다 높은 ${tallGen}동)` }] : []),
    { color: palette.store, label: `가게 ${map.stores.length}곳` },
    { color: palette.dock, label: `공용 도크 ${map.docks.filter((d) => d.kind !== 'THRU').length}곳${hubNote}` },
    ...(thru ? [{ color: palette.thru, label: `가게 드론 스루 도크 ${thru}곳` }] : []),
    { color: palette.station, label: `착륙 스테이션 ${map.stations.length}곳` },
    { color: palette.noFly, label: `비행금지구역 ${map.noFlyZones.length}곳` },
  ];

  return (
    <div className="w-64 rounded-lg bg-white/90 p-3 text-sm shadow-lg backdrop-blur">
      <h1 className="text-base font-bold text-slate-900">드론 배송 시뮬레이터</h1>
      <p className="mb-1 text-xs text-slate-500">{map.name} · M8 발코니 도크</p>
      <div className="mb-2 rounded bg-slate-50 px-1.5 py-1">
        <WeatherLine />
      </div>
      <ul className="space-y-1">
        {items.map((it) => (
          <li key={it.label} className="flex items-center gap-2 text-slate-700">
            <span className="inline-block h-3 w-3 rounded-sm" style={{ background: it.color }} />
            {it.label}
          </li>
        ))}
      </ul>
      {map.attribution && <p className="mt-1 text-[10px] text-slate-500">지도 데이터 {map.attribution}</p>}
      <p className="mt-2 border-t border-slate-200 pt-2 text-[11px] leading-relaxed text-slate-500">
        순항 고도 {defaultConfig.altitude.cruiseM}m · 고도 제한 {defaultConfig.altitude.maxM}m
        <br />
        경로: <span className="text-orange-500">주황 점선</span> 미리보기 · <span className="text-sky-600">파랑</span> 비행 중 ·{' '}
        <span className="text-purple-500">보라</span> A* 격자
        <br />
        드래그: 회전 · 우클릭 드래그: 이동 · 휠: 확대
      </p>
    </div>
  );
}
