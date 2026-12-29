import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BiomeConfig } from '../data/biomes';

/**
 * High-Detail Procedural Japanese Neighborhood World Builder (60 FPS + Real-Time Shadows):
 * - 512px procedural textures with bump maps & anisotropic filtering
 * - Real-time shadow casting & receiving across houses, roofs, trees, fences, poles & sidewalks
 * - Ground Contact AO decals beneath houses, bushes, and tree trunks
 * - Sculpted curved palm fronds, multi-tier sakura/oak/maple/pine canopies
 * - Zero-GC street lamp anchor tracking for dynamic pooled PointLights in HorizonScene
 */

const SEGMENT_LENGTH = 18;
const SEGMENT_COUNT = 13;

interface ProceduralTextures {
  grass: THREE.CanvasTexture;
  roofKawara: THREE.CanvasTexture;
  roofBump: THREE.CanvasTexture;
  wallJapanese: THREE.CanvasTexture;
  wallBump: THREE.CanvasTexture;
  windowShoji: THREE.CanvasTexture;
  sidewalk: THREE.CanvasTexture;
  sidewalkBump: THREE.CanvasTexture;
  woodFence: THREE.CanvasTexture;
  concreteWall: THREE.CanvasTexture;
  concreteBump: THREE.CanvasTexture;
  vendingBlue: THREE.CanvasTexture;
  vendingRed: THREE.CanvasTexture;
  vendingEmissive: THREE.CanvasTexture;
  blossomCard: THREE.CanvasTexture;
  lampPool: THREE.CanvasTexture;
  lampHalo: THREE.CanvasTexture;
  contactAo: THREE.CanvasTexture;
}

interface LampAnchor {
  x: number;
  y: number;
  z: number;
}

interface WorldSegment {
  group: THREE.Group;
  lamps: LampAnchor[];
}

function makeTextures(maxAnisotropy: number): ProceduralTextures {
  let seed = 4201;
  const prng = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const configureTex = (
    canvas: HTMLCanvasElement,
    srgb: boolean,
    repeatX = 1,
    repeatY = 1
  ): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = maxAnisotropy;
    return tex;
  };

  // 1. High-res sunlit grass with layered organic tonal dappling & subtle blade texture
  const gCan = document.createElement('canvas');
  gCan.width = 512;
  gCan.height = 512;
  const gCtx = gCan.getContext('2d')!;
  gCtx.fillStyle = '#dfe5d6';
  gCtx.fillRect(0, 0, 512, 512);
  // Soft organic soil/sun patches
  for (let i = 0; i < 42; i++) {
    const px = prng() * 512;
    const py = prng() * 512;
    const rad = 28 + prng() * 64;
    const pg = gCtx.createRadialGradient(px, py, 4, px, py, rad);
    const bright = prng() > 0.5;
    pg.addColorStop(0, bright ? 'rgba(255,255,240,0.14)' : 'rgba(65,78,52,0.14)');
    pg.addColorStop(1, 'rgba(0,0,0,0)');
    gCtx.fillStyle = pg;
    gCtx.beginPath();
    gCtx.arc(px, py, rad, 0, Math.PI * 2);
    gCtx.fill();
  }
  for (let i = 0; i < 7500; i++) {
    const shade = 192 + Math.floor(prng() * 56);
    gCtx.fillStyle = `rgb(${shade - 10},${shade},${shade - 16})`;
    gCtx.fillRect(prng() * 512, prng() * 512, 2 + prng() * 4, 4 + prng() * 8);
  }
  const grass = configureTex(gCan, true, 18, 26);

  // 2. High-res Japanese Kawara ceramic roof tile diffuse + bump map
  const rCan = document.createElement('canvas');
  rCan.width = 512;
  rCan.height = 512;
  const rCtx = rCan.getContext('2d')!;
  const rbCan = document.createElement('canvas');
  rbCan.width = 512;
  rbCan.height = 512;
  const rbCtx = rbCan.getContext('2d')!;

  rCtx.fillStyle = '#e0e5ec';
  rCtx.fillRect(0, 0, 512, 512);
  rbCtx.fillStyle = '#808080';
  rbCtx.fillRect(0, 0, 512, 512);

  for (let y = 0; y < 512; y += 48) {
    // Deep tile overlap shadow lip + highlight ridge
    rCtx.fillStyle = 'rgba(0,0,0,0.32)';
    rCtx.fillRect(0, y, 512, 10);
    rCtx.fillStyle = 'rgba(255,255,255,0.22)';
    rCtx.fillRect(0, y + 10, 512, 5);

    rbCtx.fillStyle = '#202020';
    rbCtx.fillRect(0, y, 512, 10);
    rbCtx.fillStyle = '#d8d8d8';
    rbCtx.fillRect(0, y + 10, 512, 12);

    for (let x = 0; x < 512; x += 48) {
      const tileGrad = rCtx.createLinearGradient(x, 0, x + 48, 0);
      tileGrad.addColorStop(0, 'rgba(0,0,0,0.18)');
      tileGrad.addColorStop(0.45, 'rgba(255,255,255,0.12)');
      tileGrad.addColorStop(0.85, 'rgba(0,0,0,0.08)');
      tileGrad.addColorStop(1, 'rgba(0,0,0,0.24)');
      rCtx.fillStyle = tileGrad;
      rCtx.fillRect(x, y + 10, 48, 38);

      const bumpGrad = rbCtx.createLinearGradient(x, 0, x + 48, 0);
      bumpGrad.addColorStop(0, '#3a3a3a');
      bumpGrad.addColorStop(0.5, '#e6e6e6');
      bumpGrad.addColorStop(1, '#3a3a3a');
      rbCtx.fillStyle = bumpGrad;
      rbCtx.fillRect(x, y + 12, 48, 36);
    }
  }
  const roofKawara = configureTex(rCan, true, 3, 2);
  const roofBump = configureTex(rbCan, false, 3, 2);

  // 3. Japanese residential stucco + cedar siding diffuse + bump map
  const wCan = document.createElement('canvas');
  wCan.width = 512;
  wCan.height = 512;
  const wCtx = wCan.getContext('2d')!;
  const wbCan = document.createElement('canvas');
  wbCan.width = 512;
  wbCan.height = 512;
  const wbCtx = wbCan.getContext('2d')!;

  wCtx.fillStyle = '#f5f1ea';
  wCtx.fillRect(0, 0, 512, 512);
  wbCtx.fillStyle = '#808080';
  wbCtx.fillRect(0, 0, 512, 512);

  // Fine plaster stucco grain
  for (let i = 0; i < 6000; i++) {
    const v = 232 + Math.floor(prng() * 20);
    wCtx.fillStyle = `rgb(${v},${v - 2},${v - 5})`;
    wCtx.fillRect(prng() * 512, prng() * 512, 2, 2);
    const bv = 112 + Math.floor(prng() * 32);
    wbCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    wbCtx.fillRect(prng() * 512, prng() * 512, 2, 2);
  }
  // Architectural horizontal clapboard grooves
  for (let y = 0; y < 512; y += 36) {
    wCtx.fillStyle = 'rgba(55,42,32,0.08)';
    wCtx.fillRect(0, y, 512, 4);
    wCtx.fillStyle = 'rgba(255,255,255,0.16)';
    wCtx.fillRect(0, y + 4, 512, 2);

    wbCtx.fillStyle = '#404040';
    wbCtx.fillRect(0, y, 512, 4);
    wbCtx.fillStyle = '#b4b4b4';
    wbCtx.fillRect(0, y + 4, 512, 3);
  }
  // Mid-floor belt trim band
  wCtx.fillStyle = 'rgba(65,50,38,0.16)';
  wCtx.fillRect(0, 248, 512, 12);
  wbCtx.fillStyle = '#d0d0d0';
  wbCtx.fillRect(0, 248, 512, 12);

  const wallJapanese = configureTex(wCan, true, 2, 2);
  const wallBump = configureTex(wbCan, false, 2, 2);

  // 4. Crisp 256x256 Japanese framed sliding window with warm interior depth
  const winCan = document.createElement('canvas');
  winCan.width = 256;
  winCan.height = 256;
  const winCtx = winCan.getContext('2d')!;
  const grad = winCtx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#fff4d4');
  grad.addColorStop(0.5, '#f5c773');
  grad.addColorStop(1, '#c9853b');
  winCtx.fillStyle = grad;
  winCtx.fillRect(14, 14, 228, 228);
  // Subtle curtain valance & side drape silhouettes
  winCtx.fillStyle = 'rgba(64,44,34,0.22)';
  winCtx.fillRect(14, 14, 228, 42);
  winCtx.fillStyle = 'rgba(64,44,34,0.16)';
  winCtx.fillRect(14, 14, 34, 228);
  winCtx.fillRect(208, 14, 34, 228);
  // Crisp dark timber frame + shoji bars
  winCtx.strokeStyle = '#2d2420';
  winCtx.lineWidth = 20;
  winCtx.strokeRect(10, 10, 236, 236);
  winCtx.lineWidth = 10;
  winCtx.beginPath();
  winCtx.moveTo(128, 14);
  winCtx.lineTo(128, 242);
  winCtx.moveTo(14, 134);
  winCtx.lineTo(242, 134);
  winCtx.stroke();
  const windowShoji = new THREE.CanvasTexture(winCan);
  windowShoji.colorSpace = THREE.SRGBColorSpace;
  windowShoji.anisotropy = maxAnisotropy;

  // 5. High-res 512x512 Japanese concrete paved sidewalk + bump map
  const sCan = document.createElement('canvas');
  sCan.width = 512;
  sCan.height = 512;
  const sCtx = sCan.getContext('2d')!;
  const sbCan = document.createElement('canvas');
  sbCan.width = 512;
  sbCan.height = 512;
  const sbCtx = sbCan.getContext('2d')!;

  sCtx.fillStyle = '#e2ddd8';
  sCtx.fillRect(0, 0, 512, 512);
  sbCtx.fillStyle = '#909090';
  sbCtx.fillRect(0, 0, 512, 512);

  for (let i = 0; i < 4500; i++) {
    const v = 206 + Math.floor(prng() * 34);
    sCtx.fillStyle = `rgb(${v},${v - 2},${v - 4})`;
    sCtx.fillRect(prng() * 512, prng() * 512, 3, 3);
    const bv = 120 + Math.floor(prng() * 44);
    sbCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    sbCtx.fillRect(prng() * 512, prng() * 512, 3, 3);
  }
  sCtx.strokeStyle = 'rgba(38,34,42,0.22)';
  sCtx.lineWidth = 4;
  sbCtx.strokeStyle = '#303030';
  sbCtx.lineWidth = 5;
  for (let y = 0; y <= 512; y += 64) {
    sCtx.beginPath();
    sCtx.moveTo(0, y);
    sCtx.lineTo(512, y);
    sCtx.stroke();
    sbCtx.beginPath();
    sbCtx.moveTo(0, y);
    sbCtx.lineTo(512, y);
    sbCtx.stroke();
  }
  for (let x = 0; x <= 512; x += 128) {
    sCtx.beginPath();
    sCtx.moveTo(x, 0);
    sCtx.lineTo(x, 512);
    sCtx.stroke();
    sbCtx.beginPath();
    sbCtx.moveTo(x, 0);
    sbCtx.lineTo(x, 512);
    sbCtx.stroke();
  }
  // Curb edge bevel highlight + drainage shadow
  sCtx.fillStyle = 'rgba(255,255,255,0.24)';
  sCtx.fillRect(0, 0, 26, 512);
  sCtx.fillRect(486, 0, 26, 512);
  sCtx.fillStyle = 'rgba(20,18,24,0.14)';
  sCtx.fillRect(26, 0, 6, 512);
  sCtx.fillRect(480, 0, 6, 512);

  const sidewalk = configureTex(sCan, true, 1, 28);
  const sidewalkBump = configureTex(sbCan, false, 1, 28);

  // 6. High-res 512x256 vertical cedar wood fence (Itabei)
  const fCan = document.createElement('canvas');
  fCan.width = 512;
  fCan.height = 256;
  const fCtx = fCan.getContext('2d')!;
  fCtx.fillStyle = '#9c6e4b';
  fCtx.fillRect(0, 0, 512, 256);
  for (let x = 0; x < 512; x += 32) {
    fCtx.fillStyle = (x / 32) % 2 === 0 ? '#8c5f3f' : '#a87854';
    fCtx.fillRect(x, 0, 28, 256);
    // Subtle wood grain lines
    fCtx.fillStyle = 'rgba(42,24,12,0.12)';
    fCtx.fillRect(x + 8, 0, 3, 256);
    fCtx.fillRect(x + 19, 0, 2, 256);
    fCtx.fillStyle = 'rgba(30,16,8,0.42)';
    fCtx.fillRect(x + 28, 0, 4, 256);
  }
  fCtx.fillStyle = '#684229';
  fCtx.fillRect(0, 0, 512, 22);
  fCtx.fillRect(0, 224, 512, 32);
  const woodFence = configureTex(fCan, true, 2, 1);

  // 7. High-res 512x256 Japanese concrete block wall + mortar bump map
  const cCan = document.createElement('canvas');
  cCan.width = 512;
  cCan.height = 256;
  const cCtx = cCan.getContext('2d')!;
  const cbCan = document.createElement('canvas');
  cbCan.width = 512;
  cbCan.height = 256;
  const cbCtx = cbCan.getContext('2d')!;

  cCtx.fillStyle = '#cec8c1';
  cCtx.fillRect(0, 0, 512, 256);
  cbCtx.fillStyle = '#a0a0a0';
  cbCtx.fillRect(0, 0, 512, 256);

  for (let i = 0; i < 2400; i++) {
    const v = 188 + Math.floor(prng() * 28);
    cCtx.fillStyle = `rgb(${v},${v - 3},${v - 5})`;
    cCtx.fillRect(prng() * 512, prng() * 256, 3, 3);
  }
  cCtx.strokeStyle = 'rgba(55,50,54,0.32)';
  cCtx.lineWidth = 5;
  cbCtx.strokeStyle = '#2a2a2a';
  cbCtx.lineWidth = 6;
  for (let y = 0; y <= 256; y += 64) {
    cCtx.beginPath();
    cCtx.moveTo(0, y);
    cCtx.lineTo(512, y);
    cCtx.stroke();
    cbCtx.beginPath();
    cbCtx.moveTo(0, y);
    cbCtx.lineTo(512, y);
    cbCtx.stroke();
    const off = (y / 64) % 2 === 0 ? 0 : 64;
    for (let x = off; x < 512; x += 128) {
      cCtx.beginPath();
      cCtx.moveTo(x, y);
      cCtx.lineTo(x, y + 64);
      cCtx.stroke();
      cbCtx.beginPath();
      cbCtx.moveTo(x, y);
      cbCtx.lineTo(x, y + 64);
      cbCtx.stroke();
    }
  }
  const concreteWall = configureTex(cCan, true, 2, 1);
  const concreteBump = configureTex(cbCan, false, 2, 1);

  // 8. Sharp 256x384 Japanese Vending Machine Fronts + Emissive Map
  const makeVending = (bodyColor: string, accentColor: string): THREE.CanvasTexture => {
    const vCan = document.createElement('canvas');
    vCan.width = 256;
    vCan.height = 384;
    const vCtx = vCan.getContext('2d')!;
    vCtx.fillStyle = bodyColor;
    vCtx.fillRect(0, 0, 256, 384);
    vCtx.fillStyle = 'rgba(0,0,0,0.24)';
    vCtx.fillRect(0, 0, 12, 384);
    vCtx.fillRect(244, 0, 12, 384);

    vCtx.fillStyle = '#fff9eb';
    vCtx.fillRect(24, 28, 208, 176);
    const drinkColors = ['#38bdf8', '#f43f5e', '#fbbf24', '#34d399', '#60a5fa', '#fb923c', '#f472b6'];
    for (let row = 0; row < 3; row++) {
      const y = 40 + row * 56;
      for (let col = 0; col < 7; col++) {
        vCtx.fillStyle = drinkColors[(row * 3 + col) % drinkColors.length];
        vCtx.fillRect(34 + col * 28, y, 18, 34);
        vCtx.fillStyle = '#ffffff';
        vCtx.fillRect(38 + col * 28, y + 6, 4, 18);
      }
      vCtx.fillStyle = '#334155';
      vCtx.fillRect(28, y + 38, 200, 10);
    }
    vCtx.fillStyle = accentColor;
    vCtx.fillRect(24, 216, 132, 44);
    vCtx.fillStyle = '#1e293b';
    vCtx.fillRect(168, 216, 64, 64);
    vCtx.fillStyle = '#60a5fa';
    vCtx.fillRect(180, 228, 36, 12);

    vCtx.fillStyle = '#0f172a';
    vCtx.fillRect(28, 292, 200, 64);
    vCtx.strokeStyle = 'rgba(255,255,255,0.28)';
    vCtx.lineWidth = 4;
    vCtx.strokeRect(28, 292, 200, 64);

    const tex = new THREE.CanvasTexture(vCan);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAnisotropy;
    return tex;
  };
  const vendingBlue = makeVending('#2563a8', '#38bdf8');
  const vendingRed = makeVending('#b8323e', '#fb7185');

  const veCan = document.createElement('canvas');
  veCan.width = 256;
  veCan.height = 384;
  const veCtx = veCan.getContext('2d')!;
  veCtx.fillStyle = '#000000';
  veCtx.fillRect(0, 0, 256, 384);
  veCtx.fillStyle = '#fff1d6';
  veCtx.fillRect(24, 28, 208, 176);
  veCtx.fillStyle = '#7dd3fc';
  veCtx.fillRect(180, 228, 36, 12);
  const vendingEmissive = new THREE.CanvasTexture(veCan);
  vendingEmissive.anisotropy = maxAnisotropy;

  // 9. High-res 512x512 feathery blossom/foliage cluster texture
  const bCan = document.createElement('canvas');
  bCan.width = 512;
  bCan.height = 512;
  const bCtx = bCan.getContext('2d')!;
  bCtx.clearRect(0, 0, 512, 512);
  const blossomShades = ['#ffffff', '#fff2f7', '#ffd6e6', '#f7b2cd', '#eb8fb5', '#ffe8f1'];
  for (let i = 0; i < 110; i++) {
    const ang = prng() * Math.PI * 2;
    const dist = Math.pow(prng(), 0.65) * 172;
    const cx = 256 + Math.cos(ang) * dist;
    const cy = 256 + Math.sin(ang) * dist * 0.88;
    const r = 18 + prng() * 26;
    const shadeIdx = cy < 220 ? Math.floor(prng() * 3) : 2 + Math.floor(prng() * 4);
    bCtx.fillStyle = blossomShades[shadeIdx];
    for (let p = 0; p < 5; p++) {
      const pa = (p / 5) * Math.PI * 2 + prng() * 0.4;
      bCtx.beginPath();
      bCtx.arc(cx + Math.cos(pa) * r * 0.46, cy + Math.sin(pa) * r * 0.46, r * 0.56, 0, Math.PI * 2);
      bCtx.fill();
    }
    bCtx.fillStyle = 'rgba(255,248,235,0.65)';
    bCtx.beginPath();
    bCtx.arc(cx, cy, r * 0.22, 0, Math.PI * 2);
    bCtx.fill();
  }
  const blossomCard = new THREE.CanvasTexture(bCan);
  blossomCard.colorSpace = THREE.SRGBColorSpace;
  blossomCard.anisotropy = maxAnisotropy;

  // 10. Warm ground light pool decal under street lamps
  const pCan = document.createElement('canvas');
  pCan.width = 128;
  pCan.height = 128;
  const pCtx = pCan.getContext('2d')!;
  const pg = pCtx.createRadialGradient(64, 64, 4, 64, 64, 62);
  pg.addColorStop(0, 'rgba(255,218,148,0.48)');
  pg.addColorStop(0.5, 'rgba(255,190,112,0.18)');
  pg.addColorStop(1, 'rgba(255,175,95,0)');
  pCtx.fillStyle = pg;
  pCtx.fillRect(0, 0, 128, 128);
  const lampPool = new THREE.CanvasTexture(pCan);

  // 11. Subtle warm street lamp halo sprite
  const hCan = document.createElement('canvas');
  hCan.width = 128;
  hCan.height = 128;
  const hCtx = hCan.getContext('2d')!;
  const hg = hCtx.createRadialGradient(64, 64, 4, 64, 64, 62);
  hg.addColorStop(0, 'rgba(255,244,208,0.92)');
  hg.addColorStop(0.32, 'rgba(255,204,120,0.42)');
  hg.addColorStop(1, 'rgba(255,176,80,0)');
  hCtx.fillStyle = hg;
  hCtx.fillRect(0, 0, 128, 128);
  const lampHalo = new THREE.CanvasTexture(hCan);

  // 12. Soft ground contact Ambient Occlusion shadow decal
  const aoCan = document.createElement('canvas');
  aoCan.width = 128;
  aoCan.height = 128;
  const aoCtx = aoCan.getContext('2d')!;
  const aog = aoCtx.createRadialGradient(64, 64, 10, 64, 64, 62);
  aog.addColorStop(0, 'rgba(8, 12, 22, 0.44)');
  aog.addColorStop(0.55, 'rgba(8, 12, 22, 0.22)');
  aog.addColorStop(1, 'rgba(8, 12, 22, 0)');
  aoCtx.fillStyle = aog;
  aoCtx.fillRect(0, 0, 128, 128);
  const contactAo = new THREE.CanvasTexture(aoCan);

  return {
    grass,
    roofKawara,
    roofBump,
    wallJapanese,
    wallBump,
    windowShoji,
    sidewalk,
    sidewalkBump,
    woodFence,
    concreteWall,
    concreteBump,
    vendingBlue,
    vendingRed,
    vendingEmissive,
    blossomCard,
    lampPool,
    lampHalo,
    contactAo,
  };
}

function seededRand(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function prepareForMerge(geo: THREE.BufferGeometry, matrix: THREE.Matrix4): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  g.applyMatrix4(matrix);
  if (!g.getAttribute('normal')) {
    g.computeVertexNormals();
  }
  const posCount = g.getAttribute('position').count;
  if (!g.getAttribute('uv')) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(posCount * 2), 2));
  }
  for (const attr of Object.keys(g.attributes)) {
    if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') {
      g.deleteAttribute(attr);
    }
  }
  return g;
}

class SegmentMeshCollector {
  private buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private tmpMat = new THREE.Matrix4();
  private tmpPos = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();
  private tmpEuler = new THREE.Euler();
  private tmpScale = new THREE.Vector3();

  add(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    pos: [number, number, number],
    scale: [number, number, number] = [1, 1, 1],
    rot: [number, number, number] = [0, 0, 0],
    parentMatrix?: THREE.Matrix4
  ): void {
    this.tmpPos.set(pos[0], pos[1], pos[2]);
    this.tmpEuler.set(rot[0], rot[1], rot[2]);
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpScale.set(scale[0], scale[1], scale[2]);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    if (parentMatrix) {
      this.tmpMat.premultiply(parentMatrix);
    }

    const prepared = prepareForMerge(geo, this.tmpMat);
    let list = this.buckets.get(mat);
    if (!list) {
      list = [];
      this.buckets.set(mat, list);
    }
    list.push(prepared);
  }

  buildGroup(noShadowCastMats: Set<THREE.Material>, noShadowReceiveMats: Set<THREE.Material>): THREE.Group {
    const group = new THREE.Group();
    for (const [mat, geos] of this.buckets.entries()) {
      if (geos.length === 0) continue;
      const merged = mergeGeometries(geos, false);
      for (const g of geos) g.dispose();
      if (merged) {
        const mesh = new THREE.Mesh(merged, mat);
        mesh.castShadow = !noShadowCastMats.has(mat);
        mesh.receiveShadow = !noShadowReceiveMats.has(mat);
        group.add(mesh);
      }
    }
    this.buckets.clear();
    return group;
  }
}

export class WorldBuilder {
  readonly group = new THREE.Group();
  private textures: ProceduralTextures;
  private groundMesh: THREE.Mesh;
  private sidewalkLeft: THREE.Mesh;
  private sidewalkRight: THREE.Mesh;
  private curbLeft: THREE.Mesh;
  private curbRight: THREE.Mesh;
  private segments: WorldSegment[] = [];
  private segmentContainer = new THREE.Group();

  // Biome-recolorable shared persistent materials
  private groundMat: THREE.MeshStandardMaterial;
  private sidewalkMat: THREE.MeshStandardMaterial;
  private curbMat: THREE.MeshStandardMaterial;
  private windowMat: THREE.MeshStandardMaterial;
  private lampBulbMat: THREE.MeshStandardMaterial;
  private lampHaloMat: THREE.SpriteMaterial;
  private lampPoolMat: THREE.MeshBasicMaterial;
  private contactAoMat: THREE.MeshBasicMaterial;
  private vendingBlueMat: THREE.MeshStandardMaterial;
  private vendingRedMat: THREE.MeshStandardMaterial;

  // Dynamic biome materials disposed cleanly on biome change
  private biomeMaterials: THREE.Material[] = [];

  // Reusable base geometries
  private boxGeo = new THREE.BoxGeometry(1, 1, 1);
  private hipRoofGeo = new THREE.ConeGeometry(0.76, 0.65, 4);
  private planeGeo = new THREE.PlaneGeometry(1, 1);
  private crownGeo = new THREE.IcosahedronGeometry(1, 1);
  private pineGeo = new THREE.ConeGeometry(1, 1.8, 8);
  private trunkGeo = new THREE.CylinderGeometry(0.16, 0.28, 1, 8);
  private poleGeo = new THREE.CylinderGeometry(0.08, 0.13, 1, 8);
  private lanternGeo = new THREE.SphereGeometry(0.22, 12, 10);
  private wireGeo = new THREE.BoxGeometry(0.032, 0.032, 1);
  private blossomCrossGeo: THREE.BufferGeometry;
  private palmFrondGeo: THREE.BufferGeometry;

  constructor(maxAnisotropy = 4) {
    this.textures = makeTextures(maxAnisotropy);
    this.blossomCrossGeo = this.createBlossomCrossGeometry();
    this.palmFrondGeo = this.createPalmFrondGeometry();

    // Shared persistent materials with realistic bump relief
    this.groundMat = new THREE.MeshStandardMaterial({
      color: '#728947',
      map: this.textures.grass,
      roughness: 0.96,
      metalness: 0.0,
    });
    this.sidewalkMat = new THREE.MeshStandardMaterial({
      color: '#d9cdc4',
      map: this.textures.sidewalk,
      bumpMap: this.textures.sidewalkBump,
      bumpScale: 0.035,
      roughness: 0.88,
      metalness: 0.02,
    });
    this.curbMat = new THREE.MeshStandardMaterial({
      color: '#c4bbb5',
      roughness: 0.9,
      metalness: 0.02,
    });
    this.windowMat = new THREE.MeshStandardMaterial({
      map: this.textures.windowShoji,
      color: '#ffffff',
      emissive: new THREE.Color('#ffcf75'),
      emissiveIntensity: 0.92,
      roughness: 0.22,
      metalness: 0.15,
    });
    this.lampBulbMat = new THREE.MeshStandardMaterial({
      color: '#fff6de',
      emissive: new THREE.Color('#ffd07a'),
      emissiveIntensity: 1.35,
      roughness: 0.18,
    });
    this.lampHaloMat = new THREE.SpriteMaterial({
      map: this.textures.lampHalo,
      color: '#ffd685',
      transparent: true,
      opacity: 0.36,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.lampPoolMat = new THREE.MeshBasicMaterial({
      map: this.textures.lampPool,
      color: '#ffca78',
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.contactAoMat = new THREE.MeshBasicMaterial({
      map: this.textures.contactAo,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.vendingBlueMat = new THREE.MeshStandardMaterial({
      map: this.textures.vendingBlue,
      emissive: new THREE.Color('#fff1d6'),
      emissiveMap: this.textures.vendingEmissive,
      emissiveIntensity: 0.92,
      roughness: 0.34,
      metalness: 0.28,
    });
    this.vendingRedMat = new THREE.MeshStandardMaterial({
      map: this.textures.vendingRed,
      emissive: new THREE.Color('#fff1d6'),
      emissiveMap: this.textures.vendingEmissive,
      emissiveIntensity: 0.92,
      roughness: 0.34,
      metalness: 0.28,
    });

    // 1. Ground plane (receives real-time shadows)
    this.groundMesh = new THREE.Mesh(new THREE.PlaneGeometry(340, 320), this.groundMat);
    this.groundMesh.rotation.x = -Math.PI / 2;
    this.groundMesh.position.set(0, -0.22, -100);
    this.groundMesh.receiveShadow = true;
    this.group.add(this.groundMesh);

    // 2. Left & Right Paved Sidewalks + Stone Curbs bordering the 4-lane highway
    const swGeo = new THREE.BoxGeometry(3.2, 0.24, 260);
    this.sidewalkLeft = new THREE.Mesh(swGeo, this.sidewalkMat);
    this.sidewalkLeft.position.set(-5.25, -0.09, -95);
    this.sidewalkLeft.receiveShadow = true;

    this.sidewalkRight = new THREE.Mesh(swGeo, this.sidewalkMat);
    this.sidewalkRight.position.set(5.25, -0.09, -95);
    this.sidewalkRight.receiveShadow = true;

    const curbGeo = new THREE.BoxGeometry(0.24, 0.28, 260);
    this.curbLeft = new THREE.Mesh(curbGeo, this.curbMat);
    this.curbLeft.position.set(-3.62, -0.07, -95);
    this.curbLeft.castShadow = true;
    this.curbLeft.receiveShadow = true;

    this.curbRight = new THREE.Mesh(curbGeo, this.curbMat);
    this.curbRight.position.set(3.62, -0.07, -95);
    this.curbRight.castShadow = true;
    this.curbRight.receiveShadow = true;

    this.group.add(this.sidewalkLeft, this.sidewalkRight, this.curbLeft, this.curbRight);

    // 3. Pooled scrolling roadside neighborhood segments
    this.group.add(this.segmentContainer);
  }

  applyBiome(biome: BiomeConfig): void {
    this.groundMat.color.set(biome.groundColor);
    this.sidewalkMat.color.set(biome.sidewalkColor);
    this.curbMat.color.set(biome.sidewalkColor).multiplyScalar(0.86);

    this.windowMat.emissive.set(biome.windowColor);
    this.windowMat.emissiveIntensity = biome.windowGlow;

    this.lampBulbMat.emissive.set(biome.lampGlowColor);
    this.lampBulbMat.emissiveIntensity = biome.streetLampGlow ? (biome.isNight ? 1.5 : 1.25) : 0.25;
    this.lampHaloMat.color.set(biome.lampGlowColor);
    this.lampHaloMat.opacity = biome.streetLampGlow ? (biome.isNight ? 0.52 : 0.34) : 0.0;
    this.lampPoolMat.color.set(biome.lampGlowColor);
    this.lampPoolMat.opacity = biome.streetLampGlow ? (biome.isNight ? 0.44 : 0.28) : 0.0;
    this.contactAoMat.opacity = biome.isNight ? 0.55 : 0.85;

    this.vendingBlueMat.emissiveIntensity = biome.streetLampGlow ? 0.95 : 0.48;
    this.vendingRedMat.emissiveIntensity = biome.streetLampGlow ? 0.95 : 0.48;

    this.rebuildSegments(biome);
  }

  update(dt: number, worldSpeed: number): void {
    const move = worldSpeed * dt;
    this.textures.grass.offset.y += move * 0.065;
    this.textures.sidewalk.offset.y += move * 0.088;
    this.textures.sidewalkBump.offset.y += move * 0.088;

    const totalLen = SEGMENT_LENGTH * SEGMENT_COUNT;
    for (const seg of this.segments) {
      seg.group.position.z += move;
      if (seg.group.position.z > 29) {
        seg.group.position.z -= totalLen;
      }
    }
  }

  /**
   * Populates `out` with the nearest glowing streetlamp world coordinates around `targetZ`
   * (zero allocations per frame) so HorizonScene can move pooled dynamic PointLights smoothly.
   */
  getNearestLampPositions(targetZ: number, count: number, out: THREE.Vector3[]): number {
    if (count <= 0) return 0;
    const bestDist = [Infinity, Infinity, Infinity, Infinity];
    const bestX = [0, 0, 0, 0];
    const bestY = [0, 0, 0, 0];
    const bestZ = [0, 0, 0, 0];
    const limit = Math.min(count, 4, out.length);
    let found = 0;

    for (let s = 0; s < this.segments.length; s++) {
      const seg = this.segments[s];
      const segZ = seg.group.position.z;
      for (let l = 0; l < seg.lamps.length; l++) {
        const lamp = seg.lamps[l];
        const wz = segZ + lamp.z;
        if (wz > 10 || wz < -68) continue;
        const d = Math.abs(wz - targetZ);

        // Insert into small sorted buffer of size `limit`
        let pos = Math.min(found, limit);
        while (pos > 0 && d < bestDist[pos - 1]) {
          if (pos < limit) {
            bestDist[pos] = bestDist[pos - 1];
            bestX[pos] = bestX[pos - 1];
            bestY[pos] = bestY[pos - 1];
            bestZ[pos] = bestZ[pos - 1];
          }
          pos--;
        }
        if (pos < limit) {
          bestDist[pos] = d;
          bestX[pos] = lamp.x;
          bestY[pos] = lamp.y;
          bestZ[pos] = wz;
          if (found < limit) found++;
        }
      }
    }

    for (let i = 0; i < found; i++) {
      out[i].set(bestX[i], bestY[i], bestZ[i]);
    }
    return found;
  }

  private createBlossomCrossGeometry(): THREE.BufferGeometry {
    const p1 = prepareForMerge(this.planeGeo, new THREE.Matrix4());
    const p2 = prepareForMerge(this.planeGeo, new THREE.Matrix4().makeRotationY(Math.PI * 0.5));
    const p3 = prepareForMerge(
      this.planeGeo,
      new THREE.Matrix4().makeRotationX(Math.PI * 0.35).multiply(new THREE.Matrix4().makeRotationY(Math.PI * 0.25))
    );
    const merged = mergeGeometries([p1, p2, p3], false)!;
    p1.dispose();
    p2.dispose();
    p3.dispose();
    return merged;
  }

  /**
   * Sculpted arching palm frond geometry extending along +X from 0..1 with graceful droop
   * and V-folded leaflets so coastal palm trees look natural and organic.
   */
  private createPalmFrondGeometry(): THREE.BufferGeometry {
    const segs = 6;
    const verts: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const x = t * 2.75;
      // Arches upward near stem then droops gracefully toward tip
      const y = Math.sin(t * Math.PI * 0.85) * 0.42 - t * t * 0.65;
      const halfW = Math.sin(Math.pow(t, 0.72) * Math.PI) * 0.44 + 0.03;
      const droopY = y - halfW * 0.26;

      // Left leaflet edge, center spine, right leaflet edge
      verts.push(x, droopY, -halfW);
      verts.push(x, y, 0);
      verts.push(x, droopY, halfW);

      uvs.push(t, 0, t, 0.5, t, 1);

      if (i > 0) {
        const prev = (i - 1) * 3;
        const curr = i * 3;
        // Left blade quad
        indices.push(prev, prev + 1, curr);
        indices.push(prev + 1, curr + 1, curr);
        // Right blade quad
        indices.push(prev + 1, prev + 2, curr + 1);
        indices.push(prev + 2, curr + 2, curr + 1);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private disposeSegments(): void {
    for (const seg of this.segments) {
      seg.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
        }
      });
      this.segmentContainer.remove(seg.group);
    }
    this.segments = [];
    for (const m of this.biomeMaterials) {
      m.dispose();
    }
    this.biomeMaterials = [];
  }

  private rebuildSegments(biome: BiomeConfig): void {
    this.disposeSegments();

    // Shared biome-scoped PBR materials with bump maps for realistic sunlight & shadow relief
    const trunkMat = new THREE.MeshStandardMaterial({ color: '#4d3528', roughness: 0.95 });
    const woodFenceMat = new THREE.MeshStandardMaterial({
      map: this.textures.woodFence,
      color: biome.isNight ? '#827068' : '#d6b08c',
      roughness: 0.88,
    });
    const concreteFenceMat = new THREE.MeshStandardMaterial({
      map: this.textures.concreteWall,
      bumpMap: this.textures.concreteBump,
      bumpScale: 0.04,
      color: biome.isNight ? '#7c8594' : '#ded8d2',
      roughness: 0.9,
    });
    const bushMat = new THREE.MeshStandardMaterial({
      color: biome.isNight ? '#1b3e37' : '#3a6a35',
      roughness: 0.92,
    });
    const bushFlowerMat = new THREE.MeshStandardMaterial({
      color: biome.treeStyle === 'sakura' ? '#f7b2ca' : '#fde08d',
      roughness: 0.82,
    });
    const metalDarkMat = new THREE.MeshStandardMaterial({
      color: '#2b3240',
      roughness: 0.38,
      metalness: 0.68,
    });
    const guardrailMat = new THREE.MeshStandardMaterial({
      color: biome.isNight ? '#6e7c8c' : '#cbd0d6',
      roughness: 0.36,
      metalness: 0.56,
    });
    const poleConcreteMat = new THREE.MeshStandardMaterial({
      color: biome.isNight ? '#5c6675' : '#969492',
      roughness: 0.9,
    });
    const wireMat = new THREE.MeshBasicMaterial({
      color: biome.isNight ? '#1c2536' : '#332d38',
    });
    const trimWhiteMat = new THREE.MeshStandardMaterial({
      color: biome.isNight ? '#9ca8b8' : '#f2ece4',
      roughness: 0.8,
    });
    const doorMat = new THREE.MeshStandardMaterial({ color: '#4f3222', roughness: 0.78 });
    const vendingSideMat = new THREE.MeshStandardMaterial({
      color: '#d8dee8',
      roughness: 0.38,
      metalness: 0.36,
    });

    // 3-tier gradient foliage materials (DoubleSide for arched palm fronds)
    const foliageMats = biome.treeFoliageColors.map(
      (col, idx) =>
        new THREE.MeshStandardMaterial({
          color: col,
          roughness: 0.84 - idx * 0.06,
          side: biome.treeStyle === 'palm' ? THREE.DoubleSide : THREE.FrontSide,
          emissive:
            biome.treeStyle === 'sakura' && idx === 2
              ? new THREE.Color('#ffbfd4')
              : new THREE.Color('#000000'),
          emissiveIntensity: biome.treeStyle === 'sakura' && idx === 2 ? 0.12 : 0,
        })
    );
    const blossomCardMat = new THREE.MeshStandardMaterial({
      map: this.textures.blossomCard,
      color: biome.treeFoliageColors[Math.min(2, biome.treeFoliageColors.length - 1)],
      alphaTest: 0.38,
      side: THREE.DoubleSide,
      roughness: 0.8,
      emissive: biome.treeStyle === 'sakura' ? new THREE.Color('#ffbfd6') : new THREE.Color('#000000'),
      emissiveIntensity: biome.treeStyle === 'sakura' ? 0.1 : 0,
    });

    const wallMats = biome.houseWallColors.map(
      (col) =>
        new THREE.MeshStandardMaterial({
          color: col,
          map: this.textures.wallJapanese,
          bumpMap: this.textures.wallBump,
          bumpScale: 0.03,
          roughness: 0.88,
        })
    );
    const roofMats = biome.houseRoofColors.map(
      (col) =>
        new THREE.MeshStandardMaterial({
          color: col,
          map: this.textures.roofKawara,
          bumpMap: this.textures.roofBump,
          bumpScale: 0.05,
          roughness: 0.68,
          metalness: 0.08,
        })
    );

    this.biomeMaterials.push(
      trunkMat,
      woodFenceMat,
      concreteFenceMat,
      bushMat,
      bushFlowerMat,
      metalDarkMat,
      guardrailMat,
      poleConcreteMat,
      wireMat,
      trimWhiteMat,
      doorMat,
      vendingSideMat,
      blossomCardMat,
      ...foliageMats,
      ...wallMats,
      ...roofMats
    );

    const noShadowCastMats = new Set<THREE.Material>([
      wireMat,
      this.windowMat,
      this.lampBulbMat,
      this.contactAoMat,
      blossomCardMat,
    ]);
    const noShadowReceiveMats = new Set<THREE.Material>([
      wireMat,
      this.windowMat,
      this.lampBulbMat,
      this.contactAoMat,
    ]);

    for (let i = 0; i < SEGMENT_COUNT; i++) {
      const rand = seededRand(1200 + i * 113);
      const col = new SegmentMeshCollector();
      const dynamicOverlays: THREE.Object3D[] = [];
      const lamps: LampAnchor[] = [];

      for (const side of [-1, 1] as const) {
        // 1. Primary Japanese Residential House + Ground Contact AO
        const houseMat = new THREE.Matrix4();
        const hx = side * (13.4 + rand() * 2.8);
        const hz = (rand() - 0.5) * 4.4;
        const hyRot =
          side === -1
            ? Math.PI * 0.5 + (rand() - 0.5) * 0.08
            : -Math.PI * 0.5 + (rand() - 0.5) * 0.08;
        houseMat.compose(
          new THREE.Vector3(hx, -0.2, hz),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(0, hyRot, 0)),
          new THREE.Vector3(1, 1, 1)
        );
        this.addJapaneseHouse(col, houseMat, {
          rand,
          wallMat: wallMats[Math.floor(rand() * wallMats.length)],
          roofMat: roofMats[Math.floor(rand() * roofMats.length)],
          doorMat,
          trimMat: trimWhiteMat,
          fenceMat: i % 2 === 0 ? woodFenceMat : concreteFenceMat,
          metalMat: metalDarkMat,
        });
        col.add(
          this.planeGeo,
          this.contactAoMat,
          [hx, -0.195, hz],
          [8.6, 8.2, 1],
          [-Math.PI / 2, 0, 0]
        );

        // Backdrop second row Japanese house for rich neighborhood depth
        if (i % 2 === 0) {
          const backMat = new THREE.Matrix4();
          backMat.compose(
            new THREE.Vector3(side * (24.5 + rand() * 5.5), -0.2, (rand() - 0.5) * 6.5),
            new THREE.Quaternion().setFromEuler(
              new THREE.Euler(0, side === -1 ? Math.PI * 0.48 : -Math.PI * 0.48, 0)
            ),
            new THREE.Vector3(0.95, 0.95, 0.95)
          );
          this.addJapaneseHouse(col, backMat, {
            rand,
            wallMat: wallMats[Math.floor(rand() * wallMats.length)],
            roofMat: roofMats[Math.floor(rand() * roofMats.length)],
            doorMat,
            trimMat: trimWhiteMat,
            fenceMat: woodFenceMat,
            metalMat: metalDarkMat,
            compact: true,
          });
        }

        // 2. Lush Roadside Trees + Base Contact AO
        for (let t = 0; t < 2; t++) {
          const xOff = t === 0 ? 7.7 + rand() * 0.9 : 19.2 + rand() * 4.2;
          const zOff = (t === 0 ? -5.2 : 4.5) + (rand() - 0.5) * 3.2;
          const treeScale = (t === 0 ? 0.96 : 1.08) + rand() * 0.28;
          const tx = side * xOff;
          const treeMat = new THREE.Matrix4().compose(
            new THREE.Vector3(tx, -0.2, zOff),
            new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rand() * Math.PI * 2, 0)),
            new THREE.Vector3(treeScale, treeScale, treeScale)
          );
          this.addTree(
            col,
            treeMat,
            biome.treeStyle,
            rand,
            trunkMat,
            foliageMats,
            blossomCardMat
          );
          col.add(
            this.planeGeo,
            this.contactAoMat,
            [tx, -0.19, zOff],
            [3.2 * treeScale, 3.2 * treeScale, 1],
            [-Math.PI / 2, 0, 0]
          );
        }

        // 3. Sidewalk Planter Beds & Trimmed Flowering Shrubs
        for (let b = 0; b < 2; b++) {
          const bz = -6.5 + b * 9.5 + (rand() - 0.5) * 1.4;
          const bx = side * 7.1;
          col.add(this.boxGeo, concreteFenceMat, [bx, -0.08, bz], [1.2, 0.24, 2.3]);
          col.add(this.crownGeo, bushMat, [bx, 0.26, bz - 0.45], [0.58, 0.44, 0.72]);
          col.add(this.crownGeo, bushMat, [bx, 0.28, bz + 0.42], [0.54, 0.42, 0.68]);
          col.add(this.crownGeo, bushFlowerMat, [bx - side * 0.22, 0.46, bz - 0.15], [0.16, 0.12, 0.18]);
          col.add(this.crownGeo, bushFlowerMat, [bx - side * 0.18, 0.44, bz + 0.45], [0.14, 0.11, 0.16]);
        }

        // 4. Japanese Pedestrian Guardrail along outer sidewalk section
        if (i % 2 === 1) {
          const gx = side * 6.55;
          col.add(this.boxGeo, guardrailMat, [gx, 0.58, 0], [0.07, 0.07, 6.2]);
          col.add(this.boxGeo, guardrailMat, [gx, 0.28, 0], [0.06, 0.05, 6.2]);
          for (const pz of [-2.8, 0, 2.8]) {
            col.add(this.poleGeo, guardrailMat, [gx, 0.34, pz], [0.55, 0.68, 0.55]);
          }
        }

        // 5. Classic Curved Street Lamp with Subtle Halo, Pool & Dynamic Light Anchor
        if ((i + (side === 1 ? 1 : 0)) % 2 === 0) {
          const lx = side * 6.42;
          const lz = 1.8;
          this.addStreetLamp(col, dynamicOverlays, lamps, side, lx, lz, metalDarkMat);
        }

        // 6. Japanese Concrete Utility Pole + Crossarms + Transformer + Overhead Wires
        if (i % 2 === 0) {
          const px = side * 8.95;
          const pz = -2.2;
          this.addUtilityPole(col, side, px, pz, poleConcreteMat, metalDarkMat, wireMat);
        }

        // 7. Pair of Japanese Vending Machines (Blue + Red) + Recycling Bin
        if (side === 1 && i % 3 === 1) {
          this.addVendingPair(col, side * 9.35, 3.6, side, vendingSideMat, metalDarkMat);
        } else if (side === -1 && i % 4 === 2) {
          this.addVendingPair(col, side * 9.45, -1.6, side, vendingSideMat, metalDarkMat);
        }
      }

      const segGroup = col.buildGroup(noShadowCastMats, noShadowReceiveMats);
      for (const obj of dynamicOverlays) {
        segGroup.add(obj);
      }
      segGroup.position.z = 16 - i * SEGMENT_LENGTH;
      this.segments.push({ group: segGroup, lamps });
      this.segmentContainer.add(segGroup);
    }
  }

  private addJapaneseHouse(
    col: SegmentMeshCollector,
    parent: THREE.Matrix4,
    opts: {
      rand: () => number;
      wallMat: THREE.Material;
      roofMat: THREE.Material;
      doorMat: THREE.Material;
      trimMat: THREE.Material;
      fenceMat: THREE.Material;
      metalMat: THREE.Material;
      compact?: boolean;
    }
  ): void {
    const { rand, wallMat, roofMat, doorMat, trimMat, fenceMat, metalMat, compact } = opts;
    const isTwoStory = !compact && rand() > 0.3;
    const w = 5.0 + rand() * 1.6;
    const d = 4.4 + rand() * 1.4;
    const h = isTwoStory ? 5.1 + rand() * 0.7 : 3.0 + rand() * 0.5;

    // Stone foundation plinth
    col.add(this.boxGeo, fenceMat, [0, 0.2, 0], [w + 0.16, 0.4, d + 0.16], [0, 0, 0], parent);

    // Main residential body
    col.add(this.boxGeo, wallMat, [0, 0.4 + h * 0.5, 0], [w, h, d], [0, 0, 0], parent);

    // Wide overhanging Kawara hipped roof + white eaves fascia
    const roofH = 1.85 + rand() * 0.55;
    col.add(this.boxGeo, trimMat, [0, 0.4 + h, 0], [w + 0.72, 0.14, d + 0.72], [0, 0, 0], parent);
    col.add(
      this.hipRoofGeo,
      roofMat,
      [0, 0.4 + h + roofH * 0.5, 0],
      [(w + 0.95) * 1.04, roofH / 0.65, (d + 0.95) * 1.04],
      [0, Math.PI * 0.25, 0],
      parent
    );

    if (isTwoStory) {
      col.add(
        this.boxGeo,
        roofMat,
        [0, 2.82, d * 0.5 + 0.36],
        [w + 0.35, 0.16, 0.78],
        [0.2, 0, 0],
        parent
      );
      col.add(this.boxGeo, trimMat, [0, 3.05, d * 0.5 + 0.42], [w * 0.58, 0.12, 0.84], [0, 0, 0], parent);
      col.add(this.boxGeo, metalMat, [0, 3.68, d * 0.5 + 0.82], [w * 0.58, 0.06, 0.06], [0, 0, 0], parent);
      for (const rx of [-w * 0.27, 0, w * 0.27]) {
        col.add(this.boxGeo, metalMat, [rx, 3.38, d * 0.5 + 0.82], [0.05, 0.62, 0.05], [0, 0, 0], parent);
      }
    }

    // Wooden lattice front door + canopy + warm porch lantern
    col.add(this.boxGeo, doorMat, [-w * 0.22, 1.28, d * 0.5 + 0.04], [0.96, 1.8, 0.1], [0, 0, 0], parent);
    col.add(this.boxGeo, roofMat, [-w * 0.22, 2.32, d * 0.5 + 0.45], [1.65, 0.14, 0.9], [0.15, 0, 0], parent);
    col.add(
      this.boxGeo,
      this.lampBulbMat,
      [-w * 0.22 + 0.62, 1.88, d * 0.5 + 0.14],
      [0.14, 0.22, 0.14],
      [0, 0, 0],
      parent
    );

    // Warm Shoji windows
    const addWin = (x: number, y: number, z: number, ry = 0, sw = 1.05, sh = 0.96) => {
      col.add(this.planeGeo, this.windowMat, [x, y, z], [sw, sh, 1], [0, ry, 0], parent);
    };
    addWin(w * 0.2, 1.5, d * 0.5 + 0.06, 0, 1.32, 1.04);
    if (isTwoStory) {
      addWin(-w * 0.25, h - 0.72, d * 0.5 + 0.06, 0, 1.1, 0.98);
      addWin(w * 0.22, h - 0.72, d * 0.5 + 0.06, 0, 1.24, 0.98);
    }
    addWin(w * 0.5 + 0.06, 1.55, 0, Math.PI * 0.5, 1.1, 0.95);
    addWin(-w * 0.5 - 0.06, 1.55, 0, -Math.PI * 0.5, 1.1, 0.95);
    if (isTwoStory) {
      addWin(w * 0.5 + 0.06, h - 0.72, 0, Math.PI * 0.5, 1.1, 0.92);
      addWin(-w * 0.5 - 0.06, h - 0.72, 0, -Math.PI * 0.5, 1.1, 0.92);
    }

    if (!compact) {
      const fz = d * 0.5 + 1.55;
      col.add(this.boxGeo, fenceMat, [-w * 0.34, 0.58, fz], [w * 0.42, 1.12, 0.16], [0, 0, 0], parent);
      col.add(this.boxGeo, fenceMat, [w * 0.28, 0.58, fz], [w * 0.52, 1.12, 0.16], [0, 0, 0], parent);
      col.add(this.boxGeo, trimMat, [-w * 0.12, 0.68, fz], [0.24, 1.36, 0.24], [0, 0, 0], parent);
      col.add(this.boxGeo, trimMat, [w * 0.03, 0.68, fz], [0.24, 1.36, 0.24], [0, 0, 0], parent);
    }
  }

  private addTree(
    col: SegmentMeshCollector,
    parent: THREE.Matrix4,
    style: BiomeConfig['treeStyle'],
    rand: () => number,
    trunkMat: THREE.Material,
    foliageMats: THREE.Material[],
    blossomCardMat: THREE.Material
  ): void {
    const fShadow = foliageMats[0];
    const fMid = foliageMats[Math.min(1, foliageMats.length - 1)];
    const fSun = foliageMats[Math.min(2, foliageMats.length - 1)];

    if (style === 'palm') {
      // Sculpted gracefully curving coastal palm with 2 tiers of arched fronds
      let curX = 0;
      for (let s = 0; s < 5; s++) {
        col.add(
          this.trunkGeo,
          trunkMat,
          [curX, 0.68 + s * 1.18, 0],
          [1.0 - s * 0.1, 1.32, 1.0 - s * 0.1],
          [0, 0, -0.065 * (s + 1)],
          parent
        );
        curX += 0.12 * s;
      }
      const topY = 6.0;
      // Lower sweeping frond crown (6 fronds)
      for (let f = 0; f < 6; f++) {
        const angle = (f / 6) * Math.PI * 2 + rand() * 0.2;
        col.add(
          this.palmFrondGeo,
          f % 2 === 0 ? fShadow : fMid,
          [curX, topY - 0.15, 0],
          [1.05, 1.0, 1.05],
          [0, angle, -0.18],
          parent
        );
      }
      // Upper sunlit frond crown (5 fronds, offset angles)
      for (let f = 0; f < 5; f++) {
        const angle = ((f + 0.5) / 5) * Math.PI * 2 + rand() * 0.2;
        col.add(
          this.palmFrondGeo,
          f % 2 === 0 ? fMid : fSun,
          [curX, topY + 0.05, 0],
          [0.88, 0.95, 0.92],
          [0, angle, 0.24],
          parent
        );
      }
      return;
    }

    if (style === 'pine') {
      col.add(this.trunkGeo, trunkMat, [0, 1.15, 0], [1.05, 2.3, 1.05], [0, 0, 0], parent);
      for (let tier = 0; tier < 4; tier++) {
        const r = 2.05 - tier * 0.4;
        const mat = tier === 0 ? fShadow : tier < 3 ? fMid : fSun;
        col.add(this.pineGeo, mat, [0, 2.25 + tier * 1.15, 0], [r, 1.18 - tier * 0.1, r], [0, tier * 0.5, 0], parent);
      }
      return;
    }

    // Lush Multi-Branched Sakura / Oak / Autumn Maple Canopy
    const trunkH = style === 'sakura' ? 2.55 : 2.8;
    col.add(this.trunkGeo, trunkMat, [0, trunkH * 0.48, 0], [1.22, trunkH, 1.22], [0.04, 0, -0.05], parent);
    col.add(this.trunkGeo, trunkMat, [-0.55, trunkH + 0.45, 0.25], [0.62, 1.5, 0.62], [0.22, 0, 0.52], parent);
    col.add(this.trunkGeo, trunkMat, [0.58, trunkH + 0.42, -0.2], [0.58, 1.45, 0.58], [-0.18, 0, -0.54], parent);
    col.add(this.trunkGeo, trunkMat, [0.1, trunkH + 0.52, -0.48], [0.54, 1.35, 0.54], [-0.46, 0, 0.12], parent);

    const lowerClusters: Array<[number, number, number, number, number, number]> = [
      [-0.95, trunkH + 0.78, 0.42, 0.85, 0.56, 0.82],
      [0.98, trunkH + 0.82, -0.35, 0.88, 0.58, 0.84],
      [0.08, trunkH + 0.74, 0.85, 0.78, 0.54, 0.78],
      [-0.14, trunkH + 0.78, -0.82, 0.82, 0.55, 0.78],
    ];
    for (const [cx, cy, cz, sx, sy, sz] of lowerClusters) {
      col.add(this.crownGeo, fShadow, [cx, cy, cz], [sx, sy, sz], [rand(), rand(), rand()], parent);
    }

    const midClusters: Array<[number, number, number, number, number, number]> = [
      [0, trunkH + 1.38, 0, 1.15, 0.78, 1.15],
      [-0.86, trunkH + 1.24, -0.35, 0.86, 0.62, 0.82],
      [0.88, trunkH + 1.22, 0.38, 0.86, 0.62, 0.84],
    ];
    for (const [cx, cy, cz, sx, sy, sz] of midClusters) {
      col.add(this.crownGeo, fMid, [cx, cy, cz], [sx, sy, sz], [rand(), rand(), rand()], parent);
    }

    const topClusters: Array<[number, number, number, number, number, number]> = [
      [-0.36, trunkH + 1.86, 0.14, 0.82, 0.58, 0.8],
      [0.42, trunkH + 1.82, -0.14, 0.78, 0.56, 0.76],
    ];
    for (const [cx, cy, cz, sx, sy, sz] of topClusters) {
      col.add(this.crownGeo, fSun, [cx, cy, cz], [sx, sy, sz], [rand(), rand(), rand()], parent);
    }

    const cardSpots: Array<[number, number, number, number]> = [
      [-1.55, trunkH + 1.05, 0.55, 2.35],
      [1.55, trunkH + 1.08, -0.32, 2.35],
      [0.05, trunkH + 2.28, 0.16, 2.45],
      [-0.95, trunkH + 1.72, -0.88, 2.25],
      [0.98, trunkH + 1.68, 0.86, 2.25],
      [-0.12, trunkH + 1.18, 1.35, 2.15],
      [0.14, trunkH + 1.22, -1.32, 2.15],
      [-1.12, trunkH + 1.85, 0.68, 2.1],
      [1.14, trunkH + 1.82, -0.68, 2.1],
      [0.0, trunkH + 1.48, 0.0, 2.5],
    ];
    for (const [cx, cy, cz, sc] of cardSpots) {
      col.add(
        this.blossomCrossGeo,
        blossomCardMat,
        [cx, cy, cz],
        [sc, sc * 0.8, sc],
        [(rand() - 0.5) * 0.35, rand() * Math.PI, (rand() - 0.5) * 0.35],
        parent
      );
    }
  }

  private addStreetLamp(
    col: SegmentMeshCollector,
    overlays: THREE.Object3D[],
    lamps: LampAnchor[],
    side: -1 | 1,
    x: number,
    z: number,
    poleMat: THREE.Material
  ): void {
    col.add(this.poleGeo, poleMat, [x, 0.22, z], [1.45, 0.45, 1.45]);
    col.add(this.poleGeo, poleMat, [x, 2.75, z], [0.85, 5.4, 0.85]);
    col.add(this.boxGeo, poleMat, [x - side * 0.54, 5.38, z], [1.18, 0.085, 0.085]);
    col.add(this.boxGeo, poleMat, [x - side * 1.02, 5.26, z], [0.42, 0.08, 0.42]);

    const bulbX = x - side * 1.02;
    const bulbY = 5.08;
    col.add(this.lanternGeo, this.lampBulbMat, [bulbX, bulbY, z], [1, 1, 1]);

    // Record anchor for HorizonScene's dynamic PointLight pool
    lamps.push({ x: bulbX + side * 0.6, y: bulbY - 0.3, z });

    // Subtle soft warm halo around lantern
    const halo = new THREE.Sprite(this.lampHaloMat);
    halo.position.set(bulbX, bulbY, z);
    halo.scale.set(2.3, 2.3, 1);
    overlays.push(halo);

    // Subtle warm light pool projected onto the sidewalk beneath
    const pool = new THREE.Mesh(this.planeGeo, this.lampPoolMat);
    pool.rotation.x = -Math.PI / 2;
    pool.scale.set(3.4, 3.4, 1);
    pool.position.set(bulbX, 0.042, z);
    overlays.push(pool);
  }

  private addUtilityPole(
    col: SegmentMeshCollector,
    side: -1 | 1,
    x: number,
    z: number,
    poleMat: THREE.Material,
    metalMat: THREE.Material,
    wireMat: THREE.Material
  ): void {
    col.add(this.poleGeo, poleMat, [x, 4.4, z], [1.55, 9.2, 1.55]);
    col.add(this.boxGeo, metalMat, [x - side * 0.2, 8.45, z], [2.15, 0.1, 0.1]);
    col.add(this.boxGeo, metalMat, [x - side * 0.15, 7.65, z], [1.75, 0.09, 0.09]);
    col.add(this.poleGeo, poleMat, [x + side * 0.45, 6.75, z], [2.3, 0.95, 2.3]);
    const wireLen = SEGMENT_LENGTH * 2;
    col.add(this.wireGeo, wireMat, [x - side * 0.85, 8.38, z - wireLen * 0.5], [1, 1, wireLen]);
    col.add(this.wireGeo, wireMat, [x + side * 0.55, 8.38, z - wireLen * 0.5], [1, 1, wireLen]);
    col.add(this.wireGeo, wireMat, [x - side * 0.55, 7.58, z - wireLen * 0.5], [1, 1, wireLen]);
  }

  private addVendingPair(
    col: SegmentMeshCollector,
    x: number,
    z: number,
    side: -1 | 1,
    sideBodyMat: THREE.Material,
    darkMat: THREE.Material
  ): void {
    const faceRotY = side === 1 ? -Math.PI * 0.5 : Math.PI * 0.5;
    const faceOffset = -side * 0.42;

    col.add(this.boxGeo, sideBodyMat, [x, 0.92, z - 0.62], [0.82, 1.98, 1.06]);
    col.add(this.planeGeo, this.vendingBlueMat, [x + faceOffset, 0.92, z - 0.62], [1.04, 1.94, 1], [0, faceRotY, 0]);

    col.add(this.boxGeo, sideBodyMat, [x, 0.92, z + 0.54], [0.82, 1.98, 1.06]);
    col.add(this.planeGeo, this.vendingRedMat, [x + faceOffset, 0.92, z + 0.54], [1.04, 1.94, 1], [0, faceRotY, 0]);

    col.add(this.boxGeo, darkMat, [x, 0.36, z - 1.48], [0.54, 0.86, 0.48]);
  }
}
