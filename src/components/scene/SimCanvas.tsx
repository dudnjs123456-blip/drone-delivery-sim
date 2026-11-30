'use client';

import { Canvas } from '@react-three/fiber';
import { defaultMap } from '@/sim/map/defaultMap';
import { LabelProjector } from '../labels/LabelProjector';
import { useViewStore } from '@/store/viewStore';
import { enuToThree, threeToEnu } from '../coords';
import { Buildings } from './Buildings';
import { Ground } from './Ground';
import { SceneEnvironment } from './SceneEnvironment';
import { CameraRig } from './CameraRig';
import { DronePaths } from './DronePaths';
import { HazardsLayer } from './HazardsLayer';
import { ReactionMarkers } from './ReactionMarkers';
import { LastMileActivity } from './LastMile';
import { BalconyDocks } from './BalconyDocks';
import { HouseMarkers } from './HouseMarkers';
import { StoreActivity } from './StoreActivity';
import { Drones } from './Drones';
import { Docks, NoFlyZones, Stations, Stores } from './Facilities';
import { SimDriver } from './SimDriver';
import { WindLayer } from './WindLayer';

export default function SimCanvas() {
  const map = defaultMap;
  const { minX, minY, maxX, maxY } = map.bounds;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  return (
    <Canvas
      // three r18x 에서 PCFSoftShadowMap 이 제거되어 PCF 사용
      shadows="percentage"
      dpr={[1, 2]}
      camera={{ fov: 50, near: 1, far: 5000, position: enuToThree(cx - 330, cy - 380, 300) }}
    >
      {/* 시뮬레이션 진행이 같은 프레임의 다른 useFrame 보다 먼저 실행되도록 첫 자식에 둔다 */}
      <SimDriver />
      {/* 배경·안개는 날씨(시정·비)에 따라 WindLayer 가 정한다 */}
      <WindLayer />

      {/* 하늘·해·달·별·안개: 시각과 날씨에 따라 */}
      <SceneEnvironment />

      {/* 장면(바닥·건물·시설)을 더블클릭하면 그 지점을 회전 중심으로 */}
      <group
        onDoubleClick={(e) => {
          e.stopPropagation();
          useViewStore.getState().requestPivot(threeToEnu(e.point.x, e.point.y, e.point.z));
        }}
      >
      {/* 땅: 잔디·도로·보도·광장·물·나무·가로등 */}
      <Ground />

      <Buildings buildings={map.buildings} />
      <Docks docks={map.docks} />
      <Stations stations={map.stations} />
      <Stores stores={map.stores} />
      <NoFlyZones zones={map.noFlyZones} />
      </group>

      <Drones />
      <DronePaths />
      <HazardsLayer />
      <StoreActivity />
      <LastMileActivity />
      <BalconyDocks />
      <HouseMarkers />
      <ReactionMarkers />

      <LabelProjector />

      <CameraRig map={map} />
    </Canvas>
  );
}
