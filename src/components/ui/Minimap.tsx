'use client';

import type { MouseEvent } from 'react';
import { palette } from '@/components/scene/palette';
import { activeDocks } from '@/sim/map/pads';
import type { MapData } from '@/sim/types';
import { useSimStore } from '@/store/simStore';
import { useViewStore } from '@/store/viewStore';
import { phaseColor } from '../phase';

/**
 * 상단 2D 미니맵. SVG 좌표는 (x, -y) 로 그려 북쪽이 위로 오게 한다.
 * 클릭하면 카메라가 그 지점으로 이동한다.
 */
export function Minimap({ map }: { map: MapData }) {
  const camera = useViewStore((s) => s.camera);
  const fleetMode = useSimStore((s) => s.fleetMode);
  const requestFocus = useViewStore((s) => s.requestFocus);
  const pickMode = useViewStore((s) => s.pickMode);
  const picked = useViewStore((s) => s.pickedPoint);
  const setPicked = useViewStore((s) => s.setPicked);
  const drones = useSimStore((s) => s.drones);
  const hazards = useSimStore((s) => s.hazards);
  const { minX, minY, maxX, maxY } = map.bounds;
  const w = maxX - minX;
  const h = maxY - minY;

  const onClick = (e: MouseEvent<SVGSVGElement>) => {
    const svg = e.currentTarget;
    const ctm = svg.getScreenCTM();
    if (!ctm) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    if (pickMode) setPicked({ x: p.x, y: -p.y });
    else requestFocus(p.x, -p.y);
  };

  // 카메라 위치는 미니맵 범위 안으로 잘라서 방향만 표시한다
  const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  const camX = clamp(camera.x, minX, maxX);
  const camY = clamp(camera.y, minY, maxY);

  return (
    <div className="rounded-lg bg-white/90 p-2 shadow-lg backdrop-blur">
      <div className="mb-1 flex items-center justify-between text-[11px] text-slate-600">
        <span className="font-semibold">미니맵</span>
        <span className={pickMode ? 'animate-pulse font-semibold text-amber-600' : ''}>{pickMode ? '📍 위치를 클릭하세요' : 'N↑ · 클릭해서 이동'}</span>
      </div>
      <svg
        viewBox={`${minX} ${-maxY} ${w} ${h}`}
        className={`block h-auto w-56 cursor-crosshair rounded bg-[#dfe5d8] ${pickMode ? 'ring-2 ring-amber-500' : ''}`}
        onClick={onClick}
      >
        {map.noFlyZones.map((z) => (
          <circle
            key={z.id}
            cx={z.center.x}
            cy={-z.center.y}
            r={z.radiusM}
            fill={palette.noFly}
            fillOpacity={0.18}
            stroke={palette.noFly}
            strokeWidth={3}
            strokeDasharray="8 6"
          />
        ))}
        {map.buildings.map((b) => (
          <polygon
            key={b.id}
            points={b.footprint.map(([x, y]) => `${x},${-y}`).join(' ')}
            fill={b.kind === 'APARTMENT' ? '#8b95a1' : palette.commercialWall}
            stroke="#475569"
            strokeWidth={1.5}
          />
        ))}
        {activeDocks(map, fleetMode).map((d) => (
          <circle
            key={d.id}
            cx={d.position.x}
            cy={-d.position.y}
            r={d.kind === 'THRU' ? 6 : 9}
            fill={d.kind === 'THRU' ? palette.thru : palette.dock}
            stroke="white"
            strokeWidth={2}
          />
        ))}
        {map.stations.map((s) => (
          <rect
            key={s.id}
            x={s.position.x - 9}
            y={-s.position.y - 9}
            width={18}
            height={18}
            fill={palette.station}
            stroke="white"
            strokeWidth={2}
          />
        ))}
        {map.stores.map((s) => (
          <circle key={s.id} cx={s.position.x} cy={-s.position.y} r={5} fill={palette.store} />
        ))}
        {drones.map((d) =>
          d.path.length >= 2 ? (
            <polyline
              key={`path-${d.id}`}
              points={d.path.map((p) => `${p.x},${-p.y}`).join(' ')}
              fill="none"
              stroke={d.phase === 'RETURN' ? '#475569' : '#0284c7'}
              strokeWidth={3}
              strokeDasharray={d.phase === 'RETURN' ? '8 6' : undefined}
            />
          ) : null,
        )}
        {hazards
          .filter((h) => h.status === 'ACTIVE')
          .map((h) => {
            const s = h.spec;
            if (s.kind === 'TFR')
              return <circle key={h.id} cx={s.center.x} cy={-s.center.y} r={s.radiusM} fill="#f97316" fillOpacity={0.25} stroke="#f97316" strokeWidth={3} strokeDasharray="10 6" />;
            if (s.kind === 'OBSTACLE')
              return (
                <rect
                  key={h.id}
                  x={s.center.x - s.sizeM / 2}
                  y={-s.center.y - s.sizeM / 2}
                  width={s.sizeM}
                  height={s.sizeM}
                  fill={h.discovered ? '#facc15' : '#a3a3a3'}
                  stroke="#854d0e"
                  strokeWidth={2}
                />
              );
            if (s.kind === 'INTRUDER' && h.position)
              return <circle key={h.id} cx={h.position.x} cy={-h.position.y} r={10} fill="#e11d48" stroke="white" strokeWidth={2.5} />;
            return null;
          })}
        {drones.map((d) =>
          d.phase === 'FAILED' ? (
            <text key={d.id} x={d.position.x} y={-d.position.y} fontSize={26} textAnchor="middle" dominantBaseline="central" fill="#b91c1c" fontWeight={700}>
              ✕
            </text>
          ) : (
            <circle key={d.id} cx={d.position.x} cy={-d.position.y} r={8} fill={phaseColor[d.phase]} stroke="white" strokeWidth={2.5} />
          ),
        )}
        {picked && <circle cx={picked.x} cy={-picked.y} r={9} fill="none" stroke="#d97706" strokeWidth={4} />}
        {/* 카메라 → 바라보는 지점 */}
        <line
          x1={camX}
          y1={-camY}
          x2={camera.targetX}
          y2={-camera.targetY}
          stroke="#0f172a"
          strokeWidth={2.5}
          strokeDasharray="6 4"
        />
        <circle cx={camera.targetX} cy={-camera.targetY} r={7} fill="none" stroke="#0f172a" strokeWidth={3} />
        <circle cx={camX} cy={-camY} r={8} fill="#0f172a" />
      </svg>
    </div>
  );
}
