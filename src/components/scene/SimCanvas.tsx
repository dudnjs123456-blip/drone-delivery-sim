'use client';

import { Grid } from '@react-three/drei';
import { Canvas } from '@react-three/fiber';
import { defaultMap } from '@/sim/map/defaultMap';
import { LabelProjector } from '../labels/LabelProjector';
import { useViewStore } from '@/store/viewStore';
import { enuToThree, threeToEnu } from '../coords';
import { Buildings } from './Buildings';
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
import { palette } from './palette';
import { SimDriver } from './SimDriver';
import { WindLayer } from './WindLayer';

export default function SimCanvas() {
  const map = defaultMap;
  const { minX, minY, maxX, maxY } = map.bounds;
  const w = maxX - minX;
  const d = maxY - minY;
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

      <hemisphereLight args={['#ffffff', '#8a9a7a', 0.9]} />
      <directionalLight
        position={enuToThree(cx - 250, cy - 150, 400)}
        intensity={1.6}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-450}
        shadow-camera-right={450}
        shadow-camera-top={450}
        shadow-camera-bottom={-450}
        shadow-camera-near={10}
        shadow-camera-far={1500}
        shadow-bias={-0.0005}
      />

      {/* 장면(바닥·건물·시설)을 더블클릭하면 그 지점을 회전 중심으로 */}
      <group
        onDoubleClick={(e) => {
          e.stopPropagation();
          useViewStore.getState().requestPivot(threeToEnu(e.point.x, e.point.y, e.point.z));
        }}
      >
      {/* 바닥: 단지 영역 + 주변 여백 */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={enuToThree(cx, cy, -0.05)} receiveShadow>
        <planeGeometry args={[w + 400, d + 400]} />
        <meshStandardMaterial color={palette.ground} />
      </mesh>
      <Grid
        position={enuToThree(cx, cy, 0.02)}
        args={[w, d]}
        cellSize={10}
        cellThickness={0.5}
        cellColor="#8f9a87"
        sectionSize={50}
        sectionThickness={1}
        sectionColor="#6f7a68"
        fadeDistance={2500}
        infiniteGrid={false}
      />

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
