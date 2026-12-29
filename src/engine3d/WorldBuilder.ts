import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BiomeConfig } from '../data/biomes';

/**
 * High-Detail Procedural Japanese Neighborhood World Builder (60 FPS Optimized).
 * - Multi-story Japanese residential houses (kawara tiled hip roofs, overhanging eaves,
 *   inter-floor awnings, balconies, sliding doors, warm glowing windows & porch lanterns)
 * - Lush 3-tier gradient Sakura canopies + blossom silhouette cards (plus Oak/Palm/Maple/Pine)
 * - Roadside props outside the main highway view: curved street lamps with HDR warm glow,
 *   utility poles with crossarms & wires, blue/red Japanese vending machines, pedestrian
 *   guardrails, wooden/concrete garden fences, and trimmed flowering hedges
 * - Per-segment material-bucketed geometry merging keeps total draw calls lean (~130) for 60 FPS
 */

const SEGMENT_LENGTH = 18;
const SEGMENT_COUNT = 13;

interface ProceduralTextures {
  grass: THREE.CanvasTexture;
  roofKawara: THREE.CanvasTexture;
  wallJapanese: THREE.CanvasTexture;
  windowShoji: THREE.CanvasTexture;
  sidewalk: THREE.CanvasTexture;
  woodFence: THREE.CanvasTexture;
  concreteWall: THREE.CanvasTexture;
  vendingBlue: THREE.CanvasTexture;
  vendingRed: THREE.CanvasTexture;
  vendingEmissive: THREE.CanvasTexture;
  blossomCard: THREE.CanvasTexture;
  lampPool: THREE.CanvasTexture;
  lampHalo: THREE.CanvasTexture;
}

function makeTextures(): ProceduralTextures {
  // 1. Rich sunlit grass texture with soft tonal dappling
  const gCan = document.createElement('canvas');
  gCan.width = 256;
  gCan.height = 256;
  const gCtx = gCan.getContext('2d')!;
  gCtx.fillStyle = '#e8ece2';
  gCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 1800; i++) {
    const shade = 202 + Math.floor(Math.random() * 48);
    gCtx.fillStyle = `rgb(${shade - 8},${shade},${shade - 14})`;
    gCtx.fillRect(Math.random() * 256, Math.random() * 256, 3 + Math.random() * 6, 3 + Math.random() * 6);
  }
  const grass = new THREE.CanvasTexture(gCan);
  grass.colorSpace = THREE.SRGBColorSpace;
  grass.wrapS = grass.wrapT = THREE.RepeatWrapping;
  grass.repeat.set(18, 26);

  // 2. Japanese Kawara ceramic roof tile texture
  const rCan = document.createElement('canvas');
  rCan.width = 128;
  rCan.height = 128;
  const rCtx = rCan.getContext('2d')!;
  rCtx.fillStyle = '#e5e8ee';
  rCtx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 16) {
    // Deep tile shadow lip + specular ridge
    rCtx.fillStyle = 'rgba(0,0,0,0.28)';
    rCtx.fillRect(0, y, 128, 4);
    rCtx.fillStyle = 'rgba(255,255,255,0.18)';
    rCtx.fillRect(0, y + 4, 128, 2);
    for (let x = 0; x < 128; x += 16) {
      rCtx.fillStyle = 'rgba(0,0,0,0.16)';
      rCtx.fillRect(x, y, 2, 16);
      rCtx.fillStyle = 'rgba(255,255,255,0.12)';
      rCtx.fillRect(x + 7, y + 4, 2, 12);
    }
  }
  const roofKawara = new THREE.CanvasTexture(rCan);
  roofKawara.colorSpace = THREE.SRGBColorSpace;
  roofKawara.wrapS = roofKawara.wrapT = THREE.RepeatWrapping;
  roofKawara.repeat.set(3, 2);

  // 3. Japanese residential siding (upper stucco + lower wood/clapboard)
  const wCan = document.createElement('canvas');
  wCan.width = 128;
  wCan.height = 128;
  const wCtx = wCan.getContext('2d')!;
  wCtx.fillStyle = '#f6f2eb';
  wCtx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 12) {
    wCtx.fillStyle = 'rgba(60,45,35,0.06)';
    wCtx.fillRect(0, y, 128, 2);
  }
  // Subtle horizontal belt trim
  wCtx.fillStyle = 'rgba(70,54,42,0.14)';
  wCtx.fillRect(0, 62, 128, 4);
  const wallJapanese = new THREE.CanvasTexture(wCan);
  wallJapanese.colorSpace = THREE.SRGBColorSpace;
  wallJapanese.wrapS = wallJapanese.wrapT = THREE.RepeatWrapping;
  wallJapanese.repeat.set(2, 2);

  // 4. Japanese framed sliding window with warm golden sunset interior
  const winCan = document.createElement('canvas');
  winCan.width = 64;
  winCan.height = 64;
  const winCtx = winCan.getContext('2d')!;
  const grad = winCtx.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0, '#fff7dc');
  grad.addColorStop(0.55, '#ffd787');
  grad.addColorStop(1, '#d9994a');
  winCtx.fillStyle = grad;
  winCtx.fillRect(4, 4, 56, 56);
  // Subtle curtain silhouette on top
  winCtx.fillStyle = 'rgba(70,48,36,0.16)';
  winCtx.fillRect(4, 4, 56, 12);
  // Dark wooden window frame + shoji bars
  winCtx.strokeStyle = '#332924';
  winCtx.lineWidth = 6;
  winCtx.strokeRect(3, 3, 58, 58);
  winCtx.lineWidth = 3;
  winCtx.beginPath();
  winCtx.moveTo(32, 4);
  winCtx.lineTo(32, 60);
  winCtx.moveTo(4, 34);
  winCtx.lineTo(60, 34);
  winCtx.stroke();
  const windowShoji = new THREE.CanvasTexture(winCan);
  windowShoji.colorSpace = THREE.SRGBColorSpace;

  // 5. Paved Japanese concrete sidewalk with curb detail & sparse pink petal specks
  const sCan = document.createElement('canvas');
  sCan.width = 256;
  sCan.height = 256;
  const sCtx = sCan.getContext('2d')!;
  sCtx.fillStyle = '#e7e2dd';
  sCtx.fillRect(0, 0, 256, 256);
  // Fine paving grain
  for (let i = 0; i < 650; i++) {
    const v = 212 + Math.floor(Math.random() * 28);
    sCtx.fillStyle = `rgb(${v},${v - 2},${v - 4})`;
    sCtx.fillRect(Math.random() * 256, Math.random() * 256, 3, 3);
  }
  sCtx.strokeStyle = 'rgba(40,35,45,0.16)';
  sCtx.lineWidth = 2;
  for (let y = 0; y <= 256; y += 32) {
    sCtx.beginPath();
    sCtx.moveTo(0, y);
    sCtx.lineTo(256, y);
    sCtx.stroke();
  }
  for (let x = 0; x <= 256; x += 64) {
    sCtx.beginPath();
    sCtx.moveTo(x, 0);
    sCtx.lineTo(x, 256);
    sCtx.stroke();
  }
  // Curb border line
  sCtx.fillStyle = 'rgba(255,255,255,0.22)';
  sCtx.fillRect(0, 0, 14, 256);
  sCtx.fillRect(242, 0, 14, 256);
  const sidewalk = new THREE.CanvasTexture(sCan);
  sidewalk.colorSpace = THREE.SRGBColorSpace;
  sidewalk.wrapS = sidewalk.wrapT = THREE.RepeatWrapping;
  sidewalk.repeat.set(1, 28);

  // 6. Vertical cedar wood fence (Itabei)
  const fCan = document.createElement('canvas');
  fCan.width = 128;
  fCan.height = 64;
  const fCtx = fCan.getContext('2d')!;
  fCtx.fillStyle = '#9c6e4b';
  fCtx.fillRect(0, 0, 128, 64);
  for (let x = 0; x < 128; x += 12) {
    fCtx.fillStyle = x % 24 === 0 ? '#8c5f3f' : '#a87854';
    fCtx.fillRect(x, 0, 10, 64);
    fCtx.fillStyle = 'rgba(35,20,10,0.35)';
    fCtx.fillRect(x + 10, 0, 2, 64);
  }
  fCtx.fillStyle = '#6e472d';
  fCtx.fillRect(0, 0, 128, 6);
  fCtx.fillRect(0, 56, 128, 8);
  const woodFence = new THREE.CanvasTexture(fCan);
  woodFence.colorSpace = THREE.SRGBColorSpace;
  woodFence.wrapS = woodFence.wrapT = THREE.RepeatWrapping;
  woodFence.repeat.set(2, 1);

  // 7. Japanese concrete block garden wall
  const cCan = document.createElement('canvas');
  cCan.width = 128;
  cCan.height = 64;
  const cCtx = cCan.getContext('2d')!;
  cCtx.fillStyle = '#cfc9c2';
  cCtx.fillRect(0, 0, 128, 64);
  cCtx.strokeStyle = 'rgba(60,55,58,0.25)';
  cCtx.lineWidth = 2;
  for (let y = 0; y <= 64; y += 16) {
    cCtx.beginPath();
    cCtx.moveTo(0, y);
    cCtx.lineTo(128, y);
    cCtx.stroke();
    const off = (y / 16) % 2 === 0 ? 0 : 16;
    for (let x = off; x < 128; x += 32) {
      cCtx.beginPath();
      cCtx.moveTo(x, y);
      cCtx.lineTo(x, y + 16);
      cCtx.stroke();
    }
  }
  const concreteWall = new THREE.CanvasTexture(cCan);
  concreteWall.colorSpace = THREE.SRGBColorSpace;
  concreteWall.wrapS = concreteWall.wrapT = THREE.RepeatWrapping;
  concreteWall.repeat.set(2, 1);

  // 8. Japanese Vending Machine Fronts (Blue & Red) + Illuminated Display Emissive Map
  const makeVending = (bodyColor: string, accentColor: string): THREE.CanvasTexture => {
    const vCan = document.createElement('canvas');
    vCan.width = 128;
    vCan.height = 192;
    const vCtx = vCan.getContext('2d')!;
    vCtx.fillStyle = bodyColor;
    vCtx.fillRect(0, 0, 128, 192);
    // Side bevel
    vCtx.fillStyle = 'rgba(0,0,0,0.22)';
    vCtx.fillRect(0, 0, 6, 192);
    vCtx.fillRect(122, 0, 6, 192);
    // Illuminated drink window
    vCtx.fillStyle = '#fff9eb';
    vCtx.fillRect(12, 14, 104, 88);
    const drinkColors = ['#38bdf8', '#f43f5e', '#fbbf24', '#34d399', '#60a5fa', '#fb923c', '#f472b6'];
    for (let row = 0; row < 3; row++) {
      const y = 20 + row * 28;
      for (let col = 0; col < 7; col++) {
        vCtx.fillStyle = drinkColors[(row * 3 + col) % drinkColors.length];
        vCtx.fillRect(17 + col * 14, y, 9, 17);
        vCtx.fillStyle = '#ffffff';
        vCtx.fillRect(19 + col * 14, y + 3, 2, 9);
      }
      // Price / selection button strip
      vCtx.fillStyle = '#334155';
      vCtx.fillRect(14, y + 19, 100, 5);
    }
    // Accent banner & coin/card panel
    vCtx.fillStyle = accentColor;
    vCtx.fillRect(12, 108, 66, 22);
    vCtx.fillStyle = '#1e293b';
    vCtx.fillRect(84, 108, 32, 32);
    vCtx.fillStyle = '#60a5fa';
    vCtx.fillRect(90, 114, 18, 6);
    // Dispenser pickup slot
    vCtx.fillStyle = '#0f172a';
    vCtx.fillRect(14, 146, 100, 32);
    vCtx.strokeStyle = 'rgba(255,255,255,0.25)';
    vCtx.lineWidth = 2;
    vCtx.strokeRect(14, 146, 100, 32);

    const tex = new THREE.CanvasTexture(vCan);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };
  const vendingBlue = makeVending('#2563a8', '#38bdf8');
  const vendingRed = makeVending('#b8323e', '#fb7185');

  const veCan = document.createElement('canvas');
  veCan.width = 128;
  veCan.height = 192;
  const veCtx = veCan.getContext('2d')!;
  veCtx.fillStyle = '#000000';
  veCtx.fillRect(0, 0, 128, 192);
  veCtx.fillStyle = '#fff1d6';
  veCtx.fillRect(12, 14, 104, 88);
  veCtx.fillStyle = '#7dd3fc';
  veCtx.fillRect(90, 114, 18, 6);
  const vendingEmissive = new THREE.CanvasTexture(veCan);

  // 9. Feathery multi-petal cherry blossom cluster texture for lush organic sakura canopies
  const bCan = document.createElement('canvas');
  bCan.width = 256;
  bCan.height = 256;
  const bCtx = bCan.getContext('2d')!;
  bCtx.clearRect(0, 0, 256, 256);
  const blossomShades = ['#ffffff', '#fff2f7', '#ffd6e6', '#f7b2cd', '#eb8fb5', '#ffe8f1'];
  // Draw ~72 tiny organic cherry blossom florets clustered into an airy leafy silhouette
  let s = 4201;
  const prng = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
  for (let i = 0; i < 84; i++) {
    const ang = prng() * Math.PI * 2;
    const dist = Math.pow(prng(), 0.65) * 86;
    const cx = 128 + Math.cos(ang) * dist;
    const cy = 128 + Math.sin(ang) * dist * 0.88;
    const r = 10 + prng() * 14;
    // Shade brighter near top, warmer pink near base
    const shadeIdx = cy < 110 ? Math.floor(prng() * 3) : 2 + Math.floor(prng() * 4);
    bCtx.fillStyle = blossomShades[shadeIdx];
    // 5-petal tiny floret cluster
    for (let p = 0; p < 5; p++) {
      const pa = (p / 5) * Math.PI * 2 + prng() * 0.4;
      bCtx.beginPath();
      bCtx.arc(cx + Math.cos(pa) * r * 0.46, cy + Math.sin(pa) * r * 0.46, r * 0.56, 0, Math.PI * 2);
      bCtx.fill();
    }
    // Delicate pale center
    bCtx.fillStyle = 'rgba(255,248,235,0.65)';
    bCtx.beginPath();
    bCtx.arc(cx, cy, r * 0.22, 0, Math.PI * 2);
    bCtx.fill();
  }
  const blossomCard = new THREE.CanvasTexture(bCan);
  blossomCard.colorSpace = THREE.SRGBColorSpace;

  // 10. Warm ground light pool decal under street lamps
  const pCan = document.createElement('canvas');
  pCan.width = 128;
  pCan.height = 128;
  const pCtx = pCan.getContext('2d')!;
  const pg = pCtx.createRadialGradient(64, 64, 4, 64, 64, 62);
  pg.addColorStop(0, 'rgba(255,224,158,0.58)');
  pg.addColorStop(0.5, 'rgba(255,196,120,0.22)');
  pg.addColorStop(1, 'rgba(255,175,95,0)');
  pCtx.fillStyle = pg;
  pCtx.fillRect(0, 0, 128, 128);
  const lampPool = new THREE.CanvasTexture(pCan);

  // 11. Warm street lamp halo sprite
  const hCan = document.createElement('canvas');
  hCan.width = 64;
  hCan.height = 64;
  const hCtx = hCan.getContext('2d')!;
  const hg = hCtx.createRadialGradient(32, 32, 2, 32, 32, 32);
  hg.addColorStop(0, 'rgba(255,248,215,1)');
  hg.addColorStop(0.35, 'rgba(255,212,128,0.48)');
  hg.addColorStop(1, 'rgba(255,180,85,0)');
  hCtx.fillStyle = hg;
  hCtx.fillRect(0, 0, 64, 64);
  const lampHalo = new THREE.CanvasTexture(hCan);

  return {
    grass,
    roofKawara,
    wallJapanese,
    windowShoji,
    sidewalk,
    woodFence,
    concreteWall,
    vendingBlue,
    vendingRed,
    vendingEmissive,
    blossomCard,
    lampPool,
    lampHalo,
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

/**
 * Normalizes a geometry clone so every merged chunk has identical non-indexed attributes
 * (position, normal, uv) — preventing any BufferGeometryUtils.mergeGeometries failure.
 */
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
  // Keep strictly position, normal, uv so attributes match across primitives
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

  buildGroup(): THREE.Group {
    const group = new THREE.Group();
    for (const [mat, geos] of this.buckets.entries()) {
      if (geos.length === 0) continue;
      const merged = mergeGeometries(geos, false);
      for (const g of geos) g.dispose();
      if (merged) {
        const mesh = new THREE.Mesh(merged, mat);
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
  private segments: THREE.Group[] = [];
  private segmentContainer = new THREE.Group();

  // Biome-recolorable shared persistent materials
  private groundMat: THREE.MeshStandardMaterial;
  private sidewalkMat: THREE.MeshStandardMaterial;
  private curbMat: THREE.MeshStandardMaterial;
  private windowMat: THREE.MeshStandardMaterial;
  private lampBulbMat: THREE.MeshStandardMaterial;
  private lampHaloMat: THREE.SpriteMaterial;
  private lampPoolMat: THREE.MeshBasicMaterial;
  private vendingBlueMat: THREE.MeshStandardMaterial;
  private vendingRedMat: THREE.MeshStandardMaterial;

  // Dynamic biome materials disposed cleanly on biome change
  private biomeMaterials: THREE.Material[] = [];

  // Reusable base geometries (never disposed until WorldBuilder destroyed)
  private boxGeo = new THREE.BoxGeometry(1, 1, 1);
  private hipRoofGeo = new THREE.ConeGeometry(0.76, 0.65, 4);
  private planeGeo = new THREE.PlaneGeometry(1, 1);
  private crownGeo = new THREE.IcosahedronGeometry(1, 1);
  private pineGeo = new THREE.ConeGeometry(1, 1.8, 7);
  private trunkGeo = new THREE.CylinderGeometry(0.16, 0.28, 1, 7);
  private poleGeo = new THREE.CylinderGeometry(0.08, 0.13, 1, 7);
  private lanternGeo = new THREE.SphereGeometry(0.24, 10, 8);
  private wireGeo = new THREE.BoxGeometry(0.032, 0.032, 1);
  private blossomCrossGeo: THREE.BufferGeometry;

  constructor() {
    this.textures = makeTextures();
    this.blossomCrossGeo = this.createBlossomCrossGeometry();

    // Shared persistent materials
    this.groundMat = new THREE.MeshStandardMaterial({
      color: '#788e4d',
      map: this.textures.grass,
      roughness: 0.94,
      metalness: 0.0,
    });
    this.sidewalkMat = new THREE.MeshStandardMaterial({
      color: '#dcd0c8',
      map: this.textures.sidewalk,
      roughness: 0.82,
      metalness: 0.04,
    });
    this.curbMat = new THREE.MeshStandardMaterial({
      color: '#c9c0ba',
      roughness: 0.85,
    });
    this.windowMat = new THREE.MeshStandardMaterial({
      map: this.textures.windowShoji,
      color: '#ffffff',
      emissive: new THREE.Color('#ffcf75'),
      emissiveIntensity: 1.15,
      roughness: 0.22,
    });
    // HDR emissive bulb triggers selective bloom cleanly!
    this.lampBulbMat = new THREE.MeshStandardMaterial({
      color: '#fff9e6',
      emissive: new THREE.Color('#ffd485'),
      emissiveIntensity: 2.5,
      roughness: 0.15,
    });
    this.lampHaloMat = new THREE.SpriteMaterial({
      map: this.textures.lampHalo,
      color: '#ffd98a',
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.lampPoolMat = new THREE.MeshBasicMaterial({
      map: this.textures.lampPool,
      color: '#ffd085',
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.vendingBlueMat = new THREE.MeshStandardMaterial({
      map: this.textures.vendingBlue,
      emissive: new THREE.Color('#fff1d6'),
      emissiveMap: this.textures.vendingEmissive,
      emissiveIntensity: 1.35,
      roughness: 0.32,
      metalness: 0.25,
    });
    this.vendingRedMat = new THREE.MeshStandardMaterial({
      map: this.textures.vendingRed,
      emissive: new THREE.Color('#fff1d6'),
      emissiveMap: this.textures.vendingEmissive,
      emissiveIntensity: 1.35,
      roughness: 0.32,
      metalness: 0.25,
    });

    // 1. Ground plane
    this.groundMesh = new THREE.Mesh(new THREE.PlaneGeometry(340, 320), this.groundMat);
    this.groundMesh.rotation.x = -Math.PI / 2;
    this.groundMesh.position.set(0, -0.22, -100);
    this.group.add(this.groundMesh);

    // 2. Left & Right Paved Sidewalks + Stone Curbs bordering the 4-lane highway
    const swGeo = new THREE.BoxGeometry(3.2, 0.24, 260);
    this.sidewalkLeft = new THREE.Mesh(swGeo, this.sidewalkMat);
    this.sidewalkLeft.position.set(-5.25, -0.09, -95);
    this.sidewalkRight = new THREE.Mesh(swGeo, this.sidewalkMat);
    this.sidewalkRight.position.set(5.25, -0.09, -95);

    const curbGeo = new THREE.BoxGeometry(0.24, 0.28, 260);
    this.curbLeft = new THREE.Mesh(curbGeo, this.curbMat);
    this.curbLeft.position.set(-3.62, -0.07, -95);
    this.curbRight = new THREE.Mesh(curbGeo, this.curbMat);
    this.curbRight.position.set(3.62, -0.07, -95);

    this.group.add(this.sidewalkLeft, this.sidewalkRight, this.curbLeft, this.curbRight);

    // 3. Pooled scrolling roadside neighborhood segments
    this.group.add(this.segmentContainer);
  }

  applyBiome(biome: BiomeConfig): void {
    this.groundMat.color.set(biome.groundColor);
    this.sidewalkMat.color.set(biome.sidewalkColor);
    this.curbMat.color.set(biome.sidewalkColor).multiplyScalar(0.88);

    this.windowMat.emissive.set(biome.windowColor);
    this.windowMat.emissiveIntensity = biome.windowGlow;
    this.lampBulbMat.emissive.set(biome.lampGlowColor);
    this.lampBulbMat.emissiveIntensity = biome.streetLampGlow ? 2.5 : 0.35;
    this.lampHaloMat.color.set(biome.lampGlowColor);
    this.lampHaloMat.opacity = biome.streetLampGlow ? 0.72 : 0.0;
    this.lampPoolMat.color.set(biome.lampGlowColor);
    this.lampPoolMat.opacity = biome.streetLampGlow ? 0.42 : 0.0;

    this.vendingBlueMat.emissiveIntensity = biome.streetLampGlow ? 1.35 : 0.65;
    this.vendingRedMat.emissiveIntensity = biome.streetLampGlow ? 1.35 : 0.65;

    this.rebuildSegments(biome);
  }

  update(dt: number, worldSpeed: number): void {
    const move = worldSpeed * dt;
    this.textures.grass.offset.y += move * 0.065;
    this.textures.sidewalk.offset.y += move * 0.088;

    const totalLen = SEGMENT_LENGTH * SEGMENT_COUNT;
    for (const seg of this.segments) {
      seg.position.z += move;
      if (seg.position.z > 29) {
        seg.position.z -= totalLen;
      }
    }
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

  private disposeSegments(): void {
    for (const seg of this.segments) {
      seg.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
        }
      });
      this.segmentContainer.remove(seg);
    }
    this.segments = [];
    for (const m of this.biomeMaterials) {
      m.dispose();
    }
    this.biomeMaterials = [];
  }

  private rebuildSegments(biome: BiomeConfig): void {
    this.disposeSegments();

    // Shared biome-scoped materials (every segment merges its static meshes per material!)
    const trunkMat = new THREE.MeshStandardMaterial({ color: '#4d3528', roughness: 0.94 });
    const woodFenceMat = new THREE.MeshStandardMaterial({
      map: this.textures.woodFence,
      color: biome.isNight ? '#827068' : '#d6b08c',
      roughness: 0.88,
    });
    const concreteFenceMat = new THREE.MeshStandardMaterial({
      map: this.textures.concreteWall,
      color: biome.isNight ? '#7c8594' : '#ded8d2',
      roughness: 0.9,
    });
    const bushMat = new THREE.MeshStandardMaterial({
      color: biome.isNight ? '#1b3e37' : '#3d6e38',
      roughness: 0.92,
    });
    const bushFlowerMat = new THREE.MeshStandardMaterial({
      color: biome.treeStyle === 'sakura' ? '#f7b2ca' : '#fde08d',
      roughness: 0.82,
    });
    const metalDarkMat = new THREE.MeshStandardMaterial({
      color: '#2b3240',
      roughness: 0.42,
      metalness: 0.62,
    });
    const guardrailMat = new THREE.MeshStandardMaterial({
      color: biome.isNight ? '#6e7c8c' : '#cbd0d6',
      roughness: 0.38,
      metalness: 0.52,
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
      roughness: 0.78,
    });
    const doorMat = new THREE.MeshStandardMaterial({ color: '#4f3222', roughness: 0.78 });
    const vendingSideMat = new THREE.MeshStandardMaterial({
      color: '#d8dee8',
      roughness: 0.42,
      metalness: 0.3,
    });

    // 3-tier gradient foliage materials (shadow -> mid -> sunlit crown)
    const foliageMats = biome.treeFoliageColors.map(
      (col, idx) =>
        new THREE.MeshStandardMaterial({
          color: col,
          roughness: 0.82 - idx * 0.06,
          emissive: biome.treeStyle === 'sakura' && idx === 2 ? new THREE.Color('#ffbfd4') : new THREE.Color('#000000'),
          emissiveIntensity: biome.treeStyle === 'sakura' && idx === 2 ? 0.16 : 0,
        })
    );
    // Soft alpha-cutout blossom overlay material for organic lush sakura silhouettes
    const blossomCardMat = new THREE.MeshStandardMaterial({
      map: this.textures.blossomCard,
      color: biome.treeFoliageColors[Math.min(2, biome.treeFoliageColors.length - 1)],
      alphaTest: 0.38,
      side: THREE.DoubleSide,
      roughness: 0.78,
      emissive: biome.treeStyle === 'sakura' ? new THREE.Color('#ffbfd6') : new THREE.Color('#000000'),
      emissiveIntensity: biome.treeStyle === 'sakura' ? 0.14 : 0,
    });

    const wallMats = biome.houseWallColors.map(
      (col) =>
        new THREE.MeshStandardMaterial({
          color: col,
          map: this.textures.wallJapanese,
          roughness: 0.86,
        })
    );
    const roofMats = biome.houseRoofColors.map(
      (col) =>
        new THREE.MeshStandardMaterial({
          color: col,
          map: this.textures.roofKawara,
          roughness: 0.72,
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

    for (let i = 0; i < SEGMENT_COUNT; i++) {
      const rand = seededRand(1200 + i * 113);
      const col = new SegmentMeshCollector();
      const dynamicOverlays: THREE.Object3D[] = [];

      for (const side of [-1, 1] as const) {
        // 1. Primary Japanese Residential House
        const houseMat = new THREE.Matrix4();
        const hx = side * (13.4 + rand() * 2.8);
        const hz = (rand() - 0.5) * 4.4;
        const hyRot = side === -1 ? Math.PI * 0.5 + (rand() - 0.5) * 0.08 : -Math.PI * 0.5 + (rand() - 0.5) * 0.08;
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

        // 2. Lush Roadside Sakura / Biome Trees (1 Hero curbside + 1 Background garden tree)
        for (let t = 0; t < 2; t++) {
          const xOff = t === 0 ? 7.7 + rand() * 0.9 : 19.2 + rand() * 4.2;
          const zOff = (t === 0 ? -5.2 : 4.5) + (rand() - 0.5) * 3.2;
          const treeScale = (t === 0 ? 0.96 : 1.08) + rand() * 0.28;
          const treeMat = new THREE.Matrix4().compose(
            new THREE.Vector3(side * xOff, -0.2, zOff),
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
        }

        // 3. Sidewalk Planter Beds & Trimmed Flowering Shrubs
        for (let b = 0; b < 2; b++) {
          const bz = -6.5 + b * 9.5 + (rand() - 0.5) * 1.4;
          const bx = side * 7.1;
          // Low stone curb bed
          col.add(this.boxGeo, concreteFenceMat, [bx, -0.08, bz], [1.2, 0.24, 2.3]);
          // Layered trimmed shrub
          col.add(this.crownGeo, bushMat, [bx, 0.26, bz - 0.45], [0.58, 0.44, 0.72]);
          col.add(this.crownGeo, bushMat, [bx, 0.28, bz + 0.42], [0.54, 0.42, 0.68]);
          // Subtle blossom accents on hedges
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

        // 5. Classic Curved Street Lamp with HDR Warm Glow + Halo + Sidewalk Light Pool
        if ((i + (side === 1 ? 1 : 0)) % 2 === 0) {
          const lx = side * 6.42;
          const lz = 1.8;
          this.addStreetLamp(col, dynamicOverlays, side, lx, lz, metalDarkMat);
        }

        // 6. Japanese Concrete Utility Pole + Crossarms + Transformer + Overhead Wires
        if (i % 2 === 0) {
          const px = side * 8.95;
          const pz = -2.2;
          this.addUtilityPole(col, side, px, pz, poleConcreteMat, metalDarkMat, wireMat);
        }

        // 7. Pair of Japanese Vending Machines (Blue + Red) + Recycling Bin on outer residential edge
        if (side === 1 && i % 3 === 1) {
          this.addVendingPair(col, side * 9.35, 3.6, side, vendingSideMat, metalDarkMat);
        } else if (side === -1 && i % 4 === 2) {
          this.addVendingPair(col, side * 9.45, -1.6, side, vendingSideMat, metalDarkMat);
        }
      }

      const segGroup = col.buildGroup();
      for (const obj of dynamicOverlays) {
        segGroup.add(obj);
      }
      segGroup.position.z = 16 - i * SEGMENT_LENGTH;
      this.segments.push(segGroup);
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

    // Inter-floor Japanese awning (hisashi) above first floor
    if (isTwoStory) {
      col.add(
        this.boxGeo,
        roofMat,
        [0, 2.82, d * 0.5 + 0.36],
        [w + 0.35, 0.16, 0.78],
        [0.2, 0, 0],
        parent
      );
      // 2nd-floor balcony railing
      col.add(this.boxGeo, trimMat, [0, 3.05, d * 0.5 + 0.42], [w * 0.58, 0.12, 0.84], [0, 0, 0], parent);
      col.add(this.boxGeo, metalMat, [0, 3.68, d * 0.5 + 0.82], [w * 0.58, 0.06, 0.06], [0, 0, 0], parent);
      for (const rx of [-w * 0.27, 0, w * 0.27]) {
        col.add(this.boxGeo, metalMat, [rx, 3.38, d * 0.5 + 0.82], [0.05, 0.62, 0.05], [0, 0, 0], parent);
      }
    }

    // Wooden lattice front door (koushi-do) + canopy + warm porch lantern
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

    // Warm glowing Shoji windows (front + road-facing sides)
    const addWin = (x: number, y: number, z: number, ry = 0, sw = 1.05, sh = 0.96) => {
      col.add(this.planeGeo, this.windowMat, [x, y, z], [sw, sh, 1], [0, ry, 0], parent);
    };
    // Ground floor front window
    addWin(w * 0.2, 1.5, d * 0.5 + 0.06, 0, 1.32, 1.04);
    // Second floor windows
    if (isTwoStory) {
      addWin(-w * 0.25, h - 0.72, d * 0.5 + 0.06, 0, 1.1, 0.98);
      addWin(w * 0.22, h - 0.72, d * 0.5 + 0.06, 0, 1.24, 0.98);
    }
    // Side windows facing the player's approach
    addWin(w * 0.5 + 0.06, 1.55, 0, Math.PI * 0.5, 1.1, 0.95);
    addWin(-w * 0.5 - 0.06, 1.55, 0, -Math.PI * 0.5, 1.1, 0.95);
    if (isTwoStory) {
      addWin(w * 0.5 + 0.06, h - 0.72, 0, Math.PI * 0.5, 1.1, 0.92);
      addWin(-w * 0.5 - 0.06, h - 0.72, 0, -Math.PI * 0.5, 1.1, 0.92);
    }

    // Japanese perimeter wooden/concrete fence + entrance gate pillars
    if (!compact) {
      const fz = d * 0.5 + 1.55;
      col.add(this.boxGeo, fenceMat, [-w * 0.34, 0.58, fz], [w * 0.42, 1.12, 0.16], [0, 0, 0], parent);
      col.add(this.boxGeo, fenceMat, [w * 0.28, 0.58, fz], [w * 0.52, 1.12, 0.16], [0, 0, 0], parent);
      // Gate posts flanking walkway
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
      let curX = 0;
      for (let s = 0; s < 4; s++) {
        col.add(
          this.trunkGeo,
          trunkMat,
          [curX, 0.75 + s * 1.4, 0],
          [0.9 - s * 0.1, 1.55, 0.9 - s * 0.1],
          [0, 0, -0.08 * (s + 1)],
          parent
        );
        curX += 0.15 * s;
      }
      const topY = 5.8;
      for (let f = 0; f < 7; f++) {
        const angle = (f / 7) * Math.PI * 2 + rand() * 0.25;
        col.add(
          this.crownGeo,
          f % 2 === 0 ? fMid : fSun,
          [curX + Math.cos(angle) * 1.45, topY - 0.1, Math.sin(angle) * 1.45],
          [1.9, 0.22, 0.5],
          [0, -angle, -0.34],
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
    // Slightly gnarled main trunk + 3 spreading upper branches
    col.add(this.trunkGeo, trunkMat, [0, trunkH * 0.48, 0], [1.22, trunkH, 1.22], [0.04, 0, -0.05], parent);
    col.add(this.trunkGeo, trunkMat, [-0.55, trunkH + 0.45, 0.25], [0.62, 1.5, 0.62], [0.22, 0, 0.52], parent);
    col.add(this.trunkGeo, trunkMat, [0.58, trunkH + 0.42, -0.2], [0.58, 1.45, 0.58], [-0.18, 0, -0.54], parent);
    col.add(this.trunkGeo, trunkMat, [0.1, trunkH + 0.52, -0.48], [0.54, 1.35, 0.54], [-0.46, 0, 0.12], parent);

    // Tier 1: Compact inner shadow core (deep rose-pink)
    const lowerClusters: Array<[number, number, number, number, number, number]> = [
      [-0.95, trunkH + 0.78, 0.42, 0.85, 0.56, 0.82],
      [0.98, trunkH + 0.82, -0.35, 0.88, 0.58, 0.84],
      [0.08, trunkH + 0.74, 0.85, 0.78, 0.54, 0.78],
      [-0.14, trunkH + 0.78, -0.82, 0.82, 0.55, 0.78],
    ];
    for (const [cx, cy, cz, sx, sy, sz] of lowerClusters) {
      col.add(this.crownGeo, fShadow, [cx, cy, cz], [sx, sy, sz], [rand(), rand(), rand()], parent);
    }

    // Tier 2: Sculpted mid-canopy core (sakura pink)
    const midClusters: Array<[number, number, number, number, number, number]> = [
      [0, trunkH + 1.38, 0, 1.15, 0.78, 1.15],
      [-0.86, trunkH + 1.24, -0.35, 0.86, 0.62, 0.82],
      [0.88, trunkH + 1.22, 0.38, 0.86, 0.62, 0.84],
    ];
    for (const [cx, cy, cz, sx, sy, sz] of midClusters) {
      col.add(this.crownGeo, fMid, [cx, cy, cz], [sx, sy, sz], [rand(), rand(), rand()], parent);
    }

    // Tier 3: Sunlit upper highlight puffs
    const topClusters: Array<[number, number, number, number, number, number]> = [
      [-0.36, trunkH + 1.86, 0.14, 0.82, 0.58, 0.8],
      [0.42, trunkH + 1.82, -0.14, 0.78, 0.56, 0.76],
    ];
    for (const [cx, cy, cz, sx, sy, sz] of topClusters) {
      col.add(this.crownGeo, fSun, [cx, cy, cz], [sx, sy, sz], [rand(), rand(), rand()], parent);
    }

    // Abundant feathery alpha-cutout blossom cluster cards enveloping the entire canopy silhouette!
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
    side: -1 | 1,
    x: number,
    z: number,
    poleMat: THREE.Material
  ): void {
    // Base collar + tall pole + sleek angled neck arm
    col.add(this.poleGeo, poleMat, [x, 0.22, z], [1.45, 0.45, 1.45]);
    col.add(this.poleGeo, poleMat, [x, 2.75, z], [0.85, 5.4, 0.85]);
    col.add(this.boxGeo, poleMat, [x - side * 0.54, 5.38, z], [1.18, 0.085, 0.085]);
    // Lamp hood cap
    col.add(this.boxGeo, poleMat, [x - side * 1.02, 5.26, z], [0.42, 0.08, 0.42]);
    // Glowing HDR globe
    const bulbX = x - side * 1.02;
    const bulbY = 5.08;
    col.add(this.lanternGeo, this.lampBulbMat, [bulbX, bulbY, z], [1, 1, 1]);

    // Soft additive halo sprite around glowing lantern
    const halo = new THREE.Sprite(this.lampHaloMat);
    halo.position.set(bulbX, bulbY, z);
    halo.scale.set(3.6, 3.6, 1);
    overlays.push(halo);

    // Subtle warm light pool projected onto the sidewalk beneath
    const pool = new THREE.Mesh(this.planeGeo, this.lampPoolMat);
    pool.rotation.x = -Math.PI / 2;
    pool.scale.set(3.8, 3.8, 1);
    pool.position.set(bulbX, 0.045, z);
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
    // Tall Japanese tapered concrete utility pole
    col.add(this.poleGeo, poleMat, [x, 4.4, z], [1.55, 9.2, 1.55]);
    // Upper & lower steel crossarms
    col.add(this.boxGeo, metalMat, [x - side * 0.2, 8.45, z], [2.15, 0.1, 0.1]);
    col.add(this.boxGeo, metalMat, [x - side * 0.15, 7.65, z], [1.75, 0.09, 0.09]);
    // Cylindrical pole transformer on outer side
    col.add(this.poleGeo, poleMat, [x + side * 0.45, 6.75, z], [2.3, 0.95, 2.3]);
    // Longitudinal overhead power cables connecting toward the next pole (2 segments = 36u)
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

    // Blue vending machine
    col.add(this.boxGeo, sideBodyMat, [x, 0.92, z - 0.62], [0.82, 1.98, 1.06]);
    col.add(this.planeGeo, this.vendingBlueMat, [x + faceOffset, 0.92, z - 0.62], [1.04, 1.94, 1], [0, faceRotY, 0]);

    // Red vending machine right beside it
    col.add(this.boxGeo, sideBodyMat, [x, 0.92, z + 0.54], [0.82, 1.98, 1.06]);
    col.add(this.planeGeo, this.vendingRedMat, [x + faceOffset, 0.92, z + 0.54], [1.04, 1.94, 1], [0, faceRotY, 0]);

    // Compact Japanese bottle recycling bin next to the pair
    col.add(this.boxGeo, darkMat, [x, 0.36, z - 1.48], [0.54, 0.86, 0.48]);
  }
}
