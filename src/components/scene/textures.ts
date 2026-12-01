/**
 * 절차적 텍스처 (캔버스로 그려 한 번만 만든다). 외부 이미지 없이 건물 외벽·옥상·땅을 그린다.
 *
 * 건물 옆면 UV 는 ExtrudeGeometry 기본값이라 (벽 방향 좌표 m, 1 - 높이 m) 이다.
 * 그래서 텍스처 한 장 = TILE_W m × TILE_H m 가 되도록 repeat 를 1/TILE 로 둔다. 층 높이는 3m.
 */
import * as THREE from 'three';

export const FLOOR_M = 3;
/** 아파트 외벽 텍스처 한 장: 창 8칸(3.5m) × 8층 */
export const APT_TILE = { w: 28, h: 24, cols: 8, rows: 8 };
/** 상가 외벽: 넓은 창 6칸(4m) × 8층 */
export const COM_TILE = { w: 24, h: 24, cols: 6, rows: 8 };
/** 공장·창고: 한 장 24m × 24m */
export const IND_TILE = { w: 24, h: 24, cols: 6, rows: 1 };

let seed = 7;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { c, g: c.getContext('2d')! };
}

function tex(c: HTMLCanvasElement, repeatW: number, repeatH: number, color = true) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1 / repeatW, 1 / repeatH);
  t.anisotropy = 8;
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** 아파트 외벽: 흰 벽, 층마다 발코니 난간 띠, 창(유리 반사), 밤 불빛 맵 */
function apartmentFacade() {
  const { cols, rows, w, h } = APT_TILE;
  const W = 512;
  const H = Math.round((W * h) / w);
  const cw = W / cols;
  const rh = H / rows;
  const base = canvas(W, H);
  const lit = canvas(W, H);
  const g = base.g;
  g.fillStyle = '#e9e7e1';
  g.fillRect(0, 0, W, H);
  lit.g.fillStyle = '#000';
  lit.g.fillRect(0, 0, W, H);
  for (let r = 0; r < rows; r++) {
    const y = r * rh;
    // 층 슬래브 선
    g.fillStyle = '#cfccc4';
    g.fillRect(0, y + rh - 3, W, 3);
    for (let k = 0; k < cols; k++) {
      const x = k * cw;
      // 발코니 창 (아래쪽 70%), 위 띠는 벽
      const wx = x + cw * 0.12;
      const ww = cw * 0.76;
      const wy = y + rh * 0.22;
      const wh = rh * 0.62;
      const grd = g.createLinearGradient(wx, wy, wx + ww, wy + wh);
      grd.addColorStop(0, '#5b7894');
      grd.addColorStop(0.5, '#8fb1cc');
      grd.addColorStop(1, '#4a6680');
      g.fillStyle = grd;
      g.fillRect(wx, wy, ww, wh);
      // 창틀·가운데 문살
      g.fillStyle = '#f4f4f2';
      g.fillRect(wx + ww / 2 - 1, wy, 2, wh);
      // 발코니 난간 (창 아래 1/3 을 가리는 반투명 띠)
      g.fillStyle = 'rgba(210,214,218,0.85)';
      g.fillRect(x + cw * 0.06, y + rh * 0.62, cw * 0.88, rh * 0.26);
      g.fillStyle = '#b9bec4';
      g.fillRect(x + cw * 0.06, y + rh * 0.62, cw * 0.88, 2);
      // 실외기·화분 같은 작은 점
      if (rnd() < 0.3) {
        g.fillStyle = '#9aa0a6';
        g.fillRect(x + cw * (0.15 + rnd() * 0.5), y + rh * 0.66, cw * 0.14, rh * 0.12);
      }
      // 밤 불빛: 절반쯤 켜짐, 색 온도 다양
      if (rnd() < 0.55) {
        const warm = rnd();
        lit.g.fillStyle = warm < 0.6 ? '#ffd9a0' : warm < 0.85 ? '#fff1d6' : '#cfe3ff';
        lit.g.fillRect(wx, wy, ww, wh * 0.62);
      }
    }
  }
  return { map: tex(base.c, w, h), emissive: tex(lit.c, w, h) };
}

/** 상가 외벽: 회갈색 판넬, 가로로 긴 창 */
function commercialFacade() {
  const { cols, rows, w, h } = COM_TILE;
  const W = 512;
  const H = Math.round((W * h) / w);
  const cw = W / cols;
  const rh = H / rows;
  const base = canvas(W, H);
  const lit = canvas(W, H);
  const g = base.g;
  g.fillStyle = '#d6cfc4';
  g.fillRect(0, 0, W, H);
  lit.g.fillStyle = '#000';
  lit.g.fillRect(0, 0, W, H);
  for (let r = 0; r < rows; r++) {
    const y = r * rh;
    g.fillStyle = '#bdb4a7';
    g.fillRect(0, y, W, rh * 0.16);
    for (let k = 0; k < cols; k++) {
      const x = k * cw;
      const grd = g.createLinearGradient(x, y, x, y + rh);
      grd.addColorStop(0, '#3e5366');
      grd.addColorStop(1, '#6f8aa0');
      g.fillStyle = grd;
      g.fillRect(x + 3, y + rh * 0.24, cw - 6, rh * 0.64);
      g.fillStyle = '#9aa3ab';
      g.fillRect(x + cw / 2 - 1, y + rh * 0.24, 2, rh * 0.64);
      if (rnd() < 0.7) {
        lit.g.fillStyle = rnd() < 0.5 ? '#f3f7ff' : '#ffe8c2';
        lit.g.fillRect(x + 3, y + rh * 0.24, cw - 6, rh * 0.64);
      }
    }
  }
  return { map: tex(base.c, w, h), emissive: tex(lit.c, w, h) };
}

/** 공장·창고: 세로 골함석 판넬, 띄엄띄엄 높은 창, 아래 셔터 */
function industrialFacade() {
  const W = 512;
  const H = 512;
  const base = canvas(W, H);
  const lit = canvas(W, H);
  const g = base.g;
  g.fillStyle = '#b8c0c6';
  g.fillRect(0, 0, W, H);
  for (let x = 0; x < W; x += 8) {
    g.fillStyle = x % 16 === 0 ? 'rgba(255,255,255,0.18)' : 'rgba(60,70,80,0.16)';
    g.fillRect(x, 0, 4, H);
  }
  lit.g.fillStyle = '#000';
  lit.g.fillRect(0, 0, W, H);
  // 위쪽 띠창 (한 장 = 24m 폭, 24m 높이: 아래쪽 1/4 은 셔터가 있는 1층)
  for (let k = 0; k < 6; k++) {
    const x = k * (W / 6) + 12;
    g.fillStyle = '#56697a';
    g.fillRect(x, H * 0.12, W / 6 - 24, H * 0.08);
    if (rnd() < 0.6) {
      lit.g.fillStyle = '#e8f0ff';
      lit.g.fillRect(x, H * 0.12, W / 6 - 24, H * 0.08);
    }
  }
  g.fillStyle = '#7b858d';
  g.fillRect(W * 0.1, H * 0.78, W * 0.22, H * 0.22);
  g.fillRect(W * 0.6, H * 0.78, W * 0.22, H * 0.22);
  g.fillStyle = '#d9a43b';
  g.fillRect(0, H * 0.74, W, 6);
  return { map: tex(base.c, 24, 24), emissive: tex(lit.c, 24, 24) };
}

/** 옥상: 회색 콘크리트에 얼룩과 이음줄 */
function roof() {
  const { c, g } = canvas(256, 256);
  g.fillStyle = '#9ea3a6';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 900; i++) {
    const v = 140 + Math.floor(rnd() * 40);
    g.fillStyle = `rgba(${v},${v + 3},${v + 6},0.35)`;
    g.fillRect(rnd() * 256, rnd() * 256, 2 + rnd() * 6, 2 + rnd() * 6);
  }
  g.strokeStyle = 'rgba(90,95,100,0.35)';
  for (let i = 0; i <= 256; i += 64) {
    g.beginPath();
    g.moveTo(i, 0);
    g.lineTo(i, 256);
    g.moveTo(0, i);
    g.lineTo(256, i);
    g.stroke();
  }
  return tex(c, 16, 16);
}

/** 잔디: 초록 바탕에 점·결 */
function grass() {
  const { c, g } = canvas(512, 512);
  g.fillStyle = '#8ea56f';
  g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 9000; i++) {
    const t = rnd();
    g.fillStyle = t < 0.33 ? 'rgba(98,126,72,0.5)' : t < 0.66 ? 'rgba(140,160,96,0.45)' : 'rgba(112,140,80,0.5)';
    g.fillRect(rnd() * 512, rnd() * 512, 1 + rnd() * 3, 1 + rnd() * 3);
  }
  return tex(c, 40, 40);
}

/** 아스팔트: 짙은 회색 잡티 */
function asphalt() {
  const { c, g } = canvas(256, 256);
  g.fillStyle = '#4b4f54';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 4000; i++) {
    const v = 60 + Math.floor(rnd() * 50);
    g.fillStyle = `rgba(${v},${v},${v + 4},0.5)`;
    g.fillRect(rnd() * 256, rnd() * 256, 1.5, 1.5);
  }
  return tex(c, 8, 8);
}

/** 보도 블록 */
function paving() {
  const { c, g } = canvas(256, 256);
  g.fillStyle = '#b9b2a6';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(120,112,100,0.6)';
  g.lineWidth = 2;
  for (let i = 0; i <= 256; i += 32) {
    g.beginPath();
    g.moveTo(i, 0);
    g.lineTo(i, 256);
    g.moveTo(0, i);
    g.lineTo(256, i);
    g.stroke();
  }
  return tex(c, 4, 4);
}

/** 도심 바닥: 연회색 콘크리트, 줄눈과 얼룩 */
function concrete() {
  const { c, g } = canvas(512, 512);
  g.fillStyle = '#a7a69f';
  g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 7000; i++) {
    const v = 140 + Math.floor(rnd() * 50);
    g.fillStyle = `rgba(${v},${v},${v - 6},0.25)`;
    g.fillRect(rnd() * 512, rnd() * 512, 1 + rnd() * 3, 1 + rnd() * 3);
  }
  for (let i = 0; i < 18; i++) {
    g.fillStyle = 'rgba(90,90,85,0.06)';
    g.beginPath();
    g.arc(rnd() * 512, rnd() * 512, 20 + rnd() * 60, 0, Math.PI * 2);
    g.fill();
  }
  g.strokeStyle = 'rgba(110,108,100,0.35)';
  g.lineWidth = 1.5;
  for (let i = 0; i <= 512; i += 128) {
    g.beginPath();
    g.moveTo(i, 0);
    g.lineTo(i, 512);
    g.moveTo(0, i);
    g.lineTo(512, i);
    g.stroke();
  }
  return tex(c, 24, 24);
}

let cache: ReturnType<typeof make> | null = null;
function make() {
  seed = 7;
  return { apt: apartmentFacade(), com: commercialFacade(), ind: industrialFacade(), roof: roof(), grass: grass(), asphalt: asphalt(), paving: paving(), concrete: concrete() };
}

/** 텍스처 묶음 (처음 부를 때 한 번 만든다) */
export function textures() {
  cache ??= make();
  return cache;
}
