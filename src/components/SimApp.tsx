'use client';

import dynamic from 'next/dynamic';
import { useMemo } from 'react';
import { defaultMap } from '@/sim/map/defaultMap';
import { defaultConfig } from '@/sim/config';
import { activeDocks } from '@/sim/map/pads';
import { dockShelfPoint } from '@/sim/orders/firstMile';
import { useSimStore } from '@/store/simStore';
import { useViewStore } from '@/store/viewStore';
import { type LabelSpec, defaultMapLabels } from './labels/labels';
import { LabelLayer } from './labels/LabelLayer';
import { phaseColor, phaseLabel } from './phase';
import { HAZARD_CATALOG } from './hazardCatalog';
import { enuToThree } from './coords';
import { palette } from './scene/palette';
import { CameraHelp } from './ui/CameraHelp';
import { EventToasts } from './ui/EventToasts';
import { ControlCenter } from './ui/ControlCenter';
import { DeliveryDirector } from './ui/DeliveryDirector';
import { FollowChip } from './ui/FollowChip';
import { FpvHud } from './ui/FpvHud';
import { MapLegend } from './ui/MapLegend';
import { Minimap } from './ui/Minimap';
import { OpsPanel } from './ui/OpsPanel';
import { SimControls } from './ui/SimControls';
import { ViewControls } from './ui/ViewControls';
import { LiveWeatherSync } from './ui/LiveWeatherPanel';

// WebGL 은 브라우저에서만 동작하므로 3D 캔버스는 SSR 에서 제외한다
/** 도크 짧은 이름: "치킨집 드론 스루" → "치킨집" */
const dockShort = (id: string) => (defaultMap.docks.find((d) => d.id === id)?.name ?? id).replace(' 드론 스루', '');

const SimCanvas = dynamic(() => import('./scene/SimCanvas'), {
  ssr: false,
  loading: () => <div className="flex h-full items-center justify-center text-slate-500">3D 장면 불러오는 중…</div>,
});

export default function SimApp() {
  const showLabels = useViewStore((s) => s.showLabels);
  const followDroneId = useViewStore((s) => s.followDroneId);
  const selectedDroneId = useViewStore((s) => s.selectedDroneId);
  const viewMode = useViewStore((s) => s.viewMode);
  // 진행 중인 돌발 상황 라벨 (상태가 바뀔 때만 다시 만든다)
  const hazardKey = useSimStore((s) =>
    s.hazards
      .filter((h) => h.status === 'ACTIVE')
      .map((h) => `${h.id}|${h.discovered ? 1 : 0}`)
      .join(','),
  );
  const hazards = useSimStore((s) => s.hazards);
  // 가게·직원·선반 라벨 (숫자가 바뀔 때만 다시 만든다)
  const storeKey = useSimStore((s) =>
    [
      s.kitchens.map((k) => `${k.storeId}:${k.queue}:${k.cooking.length}:${k.packing + k.ready}`).join(','),
      s.runners.map((r) => `${r.id}:${r.phase}:${r.carrying}`).join(','),
      Object.entries(s.orders.shelfByDock).map(([d, n]) => `${d}:${n}`).join(','),
      s.stations.map((st) => `${st.stationId}:${st.queue}:${st.busy}`).join(','),
      s.couriers.map((c) => `${c.id}:${c.phase}:${c.carrying}:${c.buildingId}`).join(','),
      // 도크별 드론 배치 (공유 드론 지원)
      s.fleetMode,
      s.drones.map((d) => `${d.homeDockId}>${d.ferryTo ?? ''}`).join(','),
    ].join('/'),
  );
  // 라벨 텍스트는 단계·배터리·위반 여부가 바뀔 때만 갱신된다 (위치는 매 프레임 Drones 가 갱신)
  // 격납고에서 쉬는 드론은 라벨을 숨긴다 (도크에 겹쳐 보이지 않도록)
  const droneLabelKey = useSimStore((s) => {
    const bad = new Set(s.alerts.flatMap((a) => (a.type === 'SEPARATION_VIOLATION' ? a.droneIds : [])));
    return s.drones
      .filter((d) => d.phase !== 'IDLE' || d.departAt !== null)
      .map((d) => `${d.id}|${d.departAt !== null ? (s.time >= d.departAt - defaultConfig.kitchen.loadSec ? 'LOADING' : 'READY') : d.phase}|${Math.round(d.battery * 100)}|${bad.has(d.id) ? 1 : 0}|${d.alert ?? ''}|${d.ferryTo ?? ''}|${d.phase === 'LANDED' && d.dropoffLabel ? d.dropoffLabel : ''}`)
      .join(',');
  });

  const labels = useMemo<LabelSpec[]>(() => {
    const droneLabels: LabelSpec[] = droneLabelKey
      .split(',')
      .filter(Boolean)
      .map((k) => {
        const [id, phase, battery, bad, alert, ferryTo, balcony] = k.split('|') as [string, keyof typeof phaseLabel | 'READY' | 'LOADING', string, string, string, string, string];
        const ferry = ferryTo ? `🔁 ${dockShort(ferryTo)}${defaultMap.docks.find((x) => x.id === ferryTo)?.kind === 'THRU' ? ' 지원' : ' 복귀'}` : '';
        const violating = bad === '1';
        return {
          id: `drone:${id}`,
          text: violating ? `⚠ ${id}` : alert ? `⚠ ${id} ${alert}` : balcony ? `${id} 📦 ${balcony} 발코니 투입` : ferry ? `${id} ${ferry}` : `${id} ${phase === 'READY' ? '출발 대기' : phase === 'LOADING' ? '📦 적재 중' : phaseLabel[phase]}`,
          sub: `${battery}%`,
          color: violating || phase === 'FAILED' ? '#dc2626' : alert ? '#c2410c' : phase === 'READY' ? '#b45309' : phase === 'LOADING' ? '#7c3aed' : phaseColor[phase],
          anchor: [0, -1000, 0],
          dynamic: true,
          highlight: id === followDroneId || id === selectedDroneId,
        };
      });
    const hazardLabels: LabelSpec[] = [];
    for (const key of hazardKey.split(',').filter(Boolean)) {
      const h = hazards.find((x) => x.id === key.split('|')[0]);
      if (!h) continue;
      const s = h.spec;
      const info = HAZARD_CATALOG[s.kind];
      if (s.kind === 'TFR') {
        hazardLabels.push({ id: `hazard:${h.id}`, text: `${info.icon} ${info.title}`, sub: `r=${s.radiusM}m`, color: '#ea580c', anchor: enuToThree(s.center.x, s.center.y, 155) });
      } else if (s.kind === 'OBSTACLE') {
        hazardLabels.push({
          id: `hazard:${h.id}`,
          text: `${info.icon} ${h.discovered ? '장애물 (공유됨)' : '미탐지 장애물'}`,
          sub: `${s.heightM}m`,
          color: h.discovered ? '#a16207' : '#525252',
          anchor: enuToThree(s.center.x, s.center.y, s.heightM + 8),
        });
      } else if (s.kind === 'INTRUDER') {
        hazardLabels.push({ id: `hazard:${h.id}`, text: `${info.icon} 비협조 비행체`, sub: s.adsb ? 'ADS-B' : 'ADS-B 없음', color: '#e11d48', anchor: [0, -1000, 0], dynamic: true });
      }
    }
    // 가게 라벨은 주방 현황으로 바꾸고, 운반 직원·도크 선반 라벨을 더한다
    const st = useSimStore.getState();
    const storeIds = new Set([...defaultMap.stores.map((x) => x.id), ...defaultMap.stations.map((x) => x.id), ...defaultMap.docks.map((x) => x.id)]);
    // 도크 라벨: 운영 방식과 도크별 드론 (공유 드론 지원 포함)
    const dockLabels: LabelSpec[] = activeDocks(defaultMap, st.fleetMode).map((d) => {
      const here = st.drones.filter((x) => x.homeDockId === d.id && x.phase !== 'FAILED');
      const loaned = here.filter((x) => x.role === 'SHARED').length;
      const sub =
        d.kind === 'THRU'
          ? `전속 ${here.length - loaned}대${loaned ? ` + 지원 ${loaned}대` : ''}`
          : st.fleetMode === 'HUB'
            ? `${d.pads}패드 · 드론 ${here.length}대`
            : st.fleetMode === 'THRU'
              ? '미사용'
              : `공유 드론 ${here.length}대 대기·운용`;
      return {
        id: d.id,
        text: d.kind === 'THRU' ? `🚦 ${d.name ?? d.id}` : `🛫 ${d.name ?? d.id}`,
        sub,
        color: d.kind === 'THRU' ? palette.thru : palette.dock,
        anchor: enuToThree(d.position.x, d.position.y, d.position.z + (d.kind === 'THRU' ? 12 : 16)),
      };
    });
    const storeLabels: LabelSpec[] = st.kitchens.map((k) => {
      const s = defaultMap.stores.find((x) => x.id === k.storeId)!;
      const busy = k.queue + k.cooking.length + k.packing + k.ready;
      return {
        id: k.storeId,
        text: `${s.name}${busy ? ` 🍳${k.cooking.length}` : ''}${k.queue ? ` ⏳${k.queue}` : ''}${k.packing + k.ready ? ` 📦${k.packing + k.ready}` : ''}`,
        color: '#db2777',
        anchor: enuToThree(s.position.x, s.position.y, 8),
      };
    });
    const runnerLabels: LabelSpec[] = st.runners
      .filter((r) => r.phase === 'TO_DOCK')
      .map((r) => ({
        id: `runner:${r.id}`,
        text: r.kind === 'LIFT' ? `⬆ 해치 ${r.carrying}개` : `🧑 운반 ${r.carrying}개`,
        color: r.kind === 'LIFT' ? palette.thru : '#2563eb',
        anchor: [0, -1000, 0] as [number, number, number],
        dynamic: true,
      }));
    // 스테이션 라벨에 대기·배송원 현황, 걸어가는 배송원에 목적지
    const stationLabels: LabelSpec[] = st.stations.map((v) => {
      const s = defaultMap.stations.find((x) => x.id === v.stationId)!;
      return {
        id: s.id,
        text: `🛬 ${s.name ?? s.id}`,
        sub: `배송원 ${v.busy}/${v.couriers} 출동${v.queue ? ` · 📦대기 ${v.queue}` : ''}`,
        color: palette.station,
        anchor: enuToThree(s.position.x, s.position.y, s.position.z + 10),
      };
    });
    const courierLabels: LabelSpec[] = st.couriers
      .filter((c) => c.phase === 'TO_DOOR' || c.phase === 'IN_BUILDING')
      .map((c) => {
        const b = defaultMap.buildings.find((x) => x.id === c.buildingId);
        return {
          id: `courier:${c.id}`,
          text: c.phase === 'TO_DOOR' ? `🚶 ${b?.name ?? ''} ${c.floor}층` : `🏢 ${b?.name ?? ''} ${c.floor}층 인계`,
          color: '#15803d',
          anchor: [0, -1000, 0] as [number, number, number],
          dynamic: true,
        };
      });
    const shelfLabels: LabelSpec[] = activeDocks(defaultMap, st.fleetMode)
      .filter((d) => (st.orders.shelfByDock[d.id] ?? 0) > 0)
      .map((d) => {
        const p = dockShelfPoint(defaultMap, d);
        return { id: `shelf:${d.id}`, text: `📦 적재 대기 ${st.orders.shelfByDock[d.id]}`, color: '#78350f', anchor: enuToThree(p.x, p.y, p.z + 7) };
      });
    return [...defaultMapLabels.filter((l) => !storeIds.has(l.id)), ...dockLabels, ...storeLabels, ...stationLabels, ...runnerLabels, ...courierLabels, ...shelfLabels, ...droneLabels, ...hazardLabels];
    // hazards 는 hazardKey 가 바뀔 때만 다시 읽으면 된다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [droneLabelKey, followDroneId, selectedDroneId, hazardKey, storeKey]);

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-[#cfe3f2]">
      <div className="absolute inset-0">
        <SimCanvas />
      </div>
      <LabelLayer labels={labels} visible={showLabels} />
      {viewMode === 'FPV' && <FpvHud />}
      <EventToasts />
      <LiveWeatherSync />
      <FollowChip />
      <DeliveryDirector />
      <ControlCenter />
      <CameraHelp />
      <div className="pointer-events-none absolute inset-0 z-10">
        {viewMode !== 'FPV' && (
          <div className="pointer-events-auto absolute left-4 top-4">
            <MapLegend map={defaultMap} />
          </div>
        )}
        <div className="pointer-events-auto absolute right-4 top-4 flex flex-col items-end gap-2">
          <ViewControls />
          <OpsPanel />
        </div>
        <div className="pointer-events-auto absolute bottom-4 left-4">
          <Minimap map={defaultMap} />
        </div>
        <div className="pointer-events-auto absolute bottom-4 left-1/2 w-max max-w-[calc(100vw-2rem)] -translate-x-1/2">
          <SimControls />
        </div>
      </div>
    </main>
  );
}
