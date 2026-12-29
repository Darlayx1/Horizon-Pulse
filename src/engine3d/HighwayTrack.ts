import * as THREE from 'three';
import type { BiomeConfig } from '../data/biomes';
import type { LaneIndex, NoteVisualKind } from '../types/chart';
import type { JudgmentGrade, ParticleDensity } from '../types/gameplay';

export const LANE_COUNT = 4;
export const LANE_WIDTH = 1.68;
export const HIGHWAY_WIDTH = LANE_COUNT * LANE_WIDTH; // 6.72
export const HIGHWAY_LENGTH = 144;
export const HIGHWAY_BEHIND_Z = 14;
export const PERFECT_LINE_Z = 0;

export function laneToX(lane: number): number {
  return (lane - 1.5) * LANE_WIDTH;
}

const JUDGE_SURGE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * Strictly interaction-only additive judgment line surge:
 * Hidden via mesh.visible = false when idle; fires a focused HDR surge localized to each actively pressed/hit/held lane.
 */
const JUDGE_SURGE_FRAG = /* glsl */ `
  uniform float uGlow;
  uniform vec4 uLaneImpact;
  uniform vec3 uLaneColor0;
  uniform vec3 uLaneColor1;
  uniform vec3 uLaneColor2;
  uniform vec3 uLaneColor3;
  varying vec2 vUv;

  void main() {
    float l0 = exp(-pow((vUv.x - 0.145) * 10.0, 2.0)) * uLaneImpact.x;
    float l1 = exp(-pow((vUv.x - 0.382) * 10.0, 2.0)) * uLaneImpact.y;
    float l2 = exp(-pow((vUv.x - 0.618) * 10.0, 2.0)) * uLaneImpact.z;
    float l3 = exp(-pow((vUv.x - 0.855) * 10.0, 2.0)) * uLaneImpact.w;

    float total = l0 + l1 + l2 + l3;
    if (total < 0.004) discard;

    vec3 surgeColor = (uLaneColor0 * l0 + uLaneColor1 * l1 + uLaneColor2 * l2 + uLaneColor3 * l3)
      / max(0.001, total);

    float distY = abs(vUv.y - 0.5) * 2.0;
    float core = exp(-distY * 8.5);
    float aura = exp(-distY * 2.8) * 0.55;
    float edgeFade = smoothstep(0.0, 0.03, vUv.x) * smoothstep(1.0, 0.97, vUv.x);

    float clampedTotal = min(1.4, total);
    vec3 col = surgeColor * (aura * 1.1 + core * 1.35) + vec3(1.0, 0.98, 0.94) * (core * 0.95);
    float alpha = clamp((core + aura) * clampedTotal * edgeFade * uGlow, 0.0, 1.0);

    gl_FragColor = vec4(col * clampedTotal * uGlow * 1.35, alpha);
  }
`;

interface BurstSlot {
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  ring2: THREE.Mesh;
  ring2Mat: THREE.MeshBasicMaterial;
  flare: THREE.Mesh;
  flareMat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  maxScale: number;
  useDoubleRing: boolean;
  active: boolean;
}

const SPARK_POOL_SIZE = 220;
const SHARD_POOL_SIZE = 100;

function noteKindToHex(kind: NoteVisualKind): string {
  switch (kind) {
    case 'special':
      return '#38e8ff';
    case 'slide':
      return '#ff66aa';
    case 'hold':
    case 'tap':
    default:
      return '#ffd24d';
  }
}

export class HighwayTrack {
  readonly group = new THREE.Group();

  private asphaltDiffuse: THREE.CanvasTexture;
  private deckMat: THREE.MeshLambertMaterial;

  private railMat: THREE.MeshLambertMaterial;
  private railAccentMat: THREE.MeshBasicMaterial;
  private judgeBaseMat: THREE.MeshBasicMaterial;
  private judgeSurgeMat: THREE.ShaderMaterial;
  private judgeSurgeMesh: THREE.Mesh;

  private laneFloorBeamMeshes: THREE.Mesh[] = [];
  private laneFloorBeams: THREE.MeshBasicMaterial[] = [];
  private laneVertBeamMeshes: THREE.Mesh[] = [];
  private laneVertBeams: THREE.MeshBasicMaterial[] = [];
  private receptorFrameMeshes: THREE.Mesh[] = [];
  private receptorFrameMats: THREE.MeshBasicMaterial[] = [];
  private receptorActiveFrameMeshes: THREE.Mesh[] = [];
  private receptorActiveFrameMats: THREE.MeshBasicMaterial[] = [];
  private receptorCoreMeshes: THREE.Mesh[] = [];
  private receptorCoreMats: THREE.MeshBasicMaterial[] = [];

  private bursts: BurstSlot[] = [];
  private lanePressed = [false, false, false, false];
  private laneAlpha = [0, 0, 0, 0];
  private laneHitBoost = [0, 0, 0, 0];
  private laneMissFlash = [0, 0, 0, 0];
  private laneColor: THREE.Color[] = [
    new THREE.Color('#38e8ff'),
    new THREE.Color('#ffd24d'),
    new THREE.Color('#ffd24d'),
    new THREE.Color('#38e8ff'),
  ];
  private laneIdleBorderColors: THREE.Color[] = [
    new THREE.Color('#8ecae6'),
    new THREE.Color('#e2c779'),
    new THREE.Color('#e2c779'),
    new THREE.Color('#8ecae6'),
  ];
  private glowIntensity = 0.92;
  private particleDensityScale = 1.0;
  private comboFever = 0;
  private interactionEnergy = 0;

  // Object-pooled InstancedMesh Tapered HDR Spark Streaks (1 Draw Call, Zero GC, auto-hidden when empty)
  private sparkMesh: THREE.InstancedMesh;
  private sparkActive = new Uint8Array(SPARK_POOL_SIZE);
  private sparkAge = new Float32Array(SPARK_POOL_SIZE);
  private sparkLife = new Float32Array(SPARK_POOL_SIZE);
  private sx = new Float32Array(SPARK_POOL_SIZE);
  private sy = new Float32Array(SPARK_POOL_SIZE);
  private sz = new Float32Array(SPARK_POOL_SIZE);
  private svx = new Float32Array(SPARK_POOL_SIZE);
  private svy = new Float32Array(SPARK_POOL_SIZE);
  private svz = new Float32Array(SPARK_POOL_SIZE);
  private sScale = new Float32Array(SPARK_POOL_SIZE);
  private sparkCursor = 0;
  private activeSparkCount = 0;

  // Object-pooled InstancedMesh Crystalline Diamond Shards (1 Draw Call, Zero GC, auto-hidden when empty)
  private shardMesh: THREE.InstancedMesh;
  private shardActive = new Uint8Array(SHARD_POOL_SIZE);
  private shardAge = new Float32Array(SHARD_POOL_SIZE);
  private shardLife = new Float32Array(SHARD_POOL_SIZE);
  private shx = new Float32Array(SHARD_POOL_SIZE);
  private shy = new Float32Array(SHARD_POOL_SIZE);
  private shz = new Float32Array(SHARD_POOL_SIZE);
  private shvx = new Float32Array(SHARD_POOL_SIZE);
  private shvy = new Float32Array(SHARD_POOL_SIZE);
  private shvz = new Float32Array(SHARD_POOL_SIZE);
  private shRot = new Float32Array(SHARD_POOL_SIZE);
  private shSpin = new Float32Array(SHARD_POOL_SIZE);
  private shScale = new Float32Array(SHARD_POOL_SIZE);
  private shardCursor = 0;
  private activeShardCount = 0;

  private particleDummy = new THREE.Object3D();
  private zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private tmpColor = new THREE.Color();
  private missColor = new THREE.Color('#ff3b6b');
  private whiteColor = new THREE.Color('#ffffff');

  constructor(maxAnisotropy = 4) {
    this.asphaltDiffuse = this.createMatteAsphaltTexture(maxAnisotropy);

    // 1. Light-Absorbing Matte Asphalt Deck (MeshLambertMaterial = 0% specular glare, receives real-time shadows)
    const deckGeo = new THREE.PlaneGeometry(HIGHWAY_WIDTH, HIGHWAY_LENGTH);
    this.deckMat = new THREE.MeshLambertMaterial({
      color: '#1b202b',
      map: this.asphaltDiffuse,
      fog: true,
    });
    const deck = new THREE.Mesh(deckGeo, this.deckMat);
    deck.rotation.x = -Math.PI / 2;
    deck.position.set(0, 0.01, -HIGHWAY_LENGTH * 0.5 + HIGHWAY_BEHIND_Z);
    deck.receiveShadow = true;
    this.group.add(deck);

    // 2. Crisp Subtle Matte Lane Divider Strips (NormalBlending, zero glare)
    const divGeo = new THREE.PlaneGeometry(0.036, HIGHWAY_LENGTH);
    const divMat = new THREE.MeshBasicMaterial({
      color: '#94a3b8',
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    for (let i = 1; i < LANE_COUNT; i++) {
      const x = -HIGHWAY_WIDTH * 0.5 + i * LANE_WIDTH;
      const div = new THREE.Mesh(divGeo, divMat);
      div.rotation.x = -Math.PI / 2;
      div.position.set(x, 0.018, -HIGHWAY_LENGTH * 0.5 + HIGHWAY_BEHIND_Z);
      this.group.add(div);
    }

    // 3. Architectural Matte Edge Rails (MeshLambertMaterial, castShadow=false to save shadow pass)
    const railGeo = new THREE.BoxGeometry(0.11, 0.09, HIGHWAY_LENGTH);
    this.railMat = new THREE.MeshLambertMaterial({
      color: '#2c3340',
    });
    const railAccentGeo = new THREE.PlaneGeometry(0.04, HIGHWAY_LENGTH);
    this.railAccentMat = new THREE.MeshBasicMaterial({
      color: '#cbd5e1',
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    });

    for (const side of [-1, 1]) {
      const edgeX = side * (HIGHWAY_WIDTH * 0.5 + 0.055);
      const rail = new THREE.Mesh(railGeo, this.railMat);
      rail.position.set(edgeX, 0.045, -HIGHWAY_LENGTH * 0.5 + HIGHWAY_BEHIND_Z);
      rail.castShadow = false;
      rail.receiveShadow = true;
      this.group.add(rail);

      const accent = new THREE.Mesh(railAccentGeo, this.railAccentMat);
      accent.rotation.x = -Math.PI / 2;
      accent.position.set(
        side * (HIGHWAY_WIDTH * 0.5 - 0.02),
        0.02,
        -HIGHWAY_LENGTH * 0.5 + HIGHWAY_BEHIND_Z
      );
      this.group.add(accent);
    }

    // 4. Interaction-Only Per-Lane Beams (strictly hidden via visible=false when idle)
    const beamGradTex = this.createVerticalBeamTexture();
    const floorBeamGeo = new THREE.PlaneGeometry(LANE_WIDTH - 0.08, 18);
    const vertBeamGeo = new THREE.PlaneGeometry(LANE_WIDTH * 0.94, 4.4);

    for (let l = 0; l < LANE_COUNT; l++) {
      const initCol = l === 0 || l === 3 ? '#38e8ff' : '#ffd24d';
      this.laneColor[l].set(initCol);

      const fMat = new THREE.MeshBasicMaterial({
        map: beamGradTex,
        color: initCol,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const fMesh = new THREE.Mesh(floorBeamGeo, fMat);
      fMesh.rotation.x = -Math.PI / 2;
      fMesh.position.set(laneToX(l), 0.026, -8.9);
      fMesh.visible = false;
      this.laneFloorBeamMeshes.push(fMesh);
      this.laneFloorBeams.push(fMat);
      this.group.add(fMesh);

      const vMat = new THREE.MeshBasicMaterial({
        map: beamGradTex,
        color: initCol,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const vMesh = new THREE.Mesh(vertBeamGeo, vMat);
      vMesh.position.set(laneToX(l), 2.2, PERFECT_LINE_Z - 0.05);
      vMesh.visible = false;
      this.laneVertBeamMeshes.push(vMesh);
      this.laneVertBeams.push(vMat);
      this.group.add(vMesh);
    }

    // 5a. Clean Non-Glowing Judgment Reference Line (NormalBlending, crisp & glare-free when idle)
    const judgeBaseGeo = new THREE.PlaneGeometry(HIGHWAY_WIDTH + 0.16, 0.15);
    this.judgeBaseMat = new THREE.MeshBasicMaterial({
      color: '#e2e8f0',
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const judgeBaseMesh = new THREE.Mesh(judgeBaseGeo, this.judgeBaseMat);
    judgeBaseMesh.rotation.x = -Math.PI / 2;
    judgeBaseMesh.position.set(0, 0.032, PERFECT_LINE_Z);
    this.group.add(judgeBaseMesh);

    // 5b. Strictly Interaction-Only Additive Judgment Surge Layer (hidden when idle)
    const judgeSurgeGeo = new THREE.PlaneGeometry(HIGHWAY_WIDTH + 0.48, 0.72);
    this.judgeSurgeMat = new THREE.ShaderMaterial({
      vertexShader: JUDGE_SURGE_VERT,
      fragmentShader: JUDGE_SURGE_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      uniforms: {
        uGlow: { value: 0.92 },
        uLaneImpact: { value: new THREE.Vector4(0, 0, 0, 0) },
        uLaneColor0: { value: new THREE.Color('#38e8ff') },
        uLaneColor1: { value: new THREE.Color('#ffd24d') },
        uLaneColor2: { value: new THREE.Color('#ffd24d') },
        uLaneColor3: { value: new THREE.Color('#38e8ff') },
      },
    });
    this.judgeSurgeMesh = new THREE.Mesh(judgeSurgeGeo, this.judgeSurgeMat);
    this.judgeSurgeMesh.rotation.x = -Math.PI / 2;
    this.judgeSurgeMesh.position.set(0, 0.038, PERFECT_LINE_Z);
    this.judgeSurgeMesh.visible = false;
    this.group.add(this.judgeSurgeMesh);

    // 6. 4 Chamfered Receptor Pads (clean matte frame idle + HDR glow strictly visible on interaction)
    const recFrameTex = this.createReceptorFrameTexture(maxAnisotropy);
    const recPadGeo = new THREE.PlaneGeometry(LANE_WIDTH - 0.1, 0.9);
    const recCoreGeo = new THREE.PlaneGeometry(LANE_WIDTH - 0.26, 0.66);

    for (let l = 0; l < LANE_COUNT; l++) {
      const frameMat = new THREE.MeshBasicMaterial({
        map: recFrameTex,
        color: this.laneIdleBorderColors[l].clone(),
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
      });
      const frameMesh = new THREE.Mesh(recPadGeo, frameMat);
      frameMesh.rotation.x = -Math.PI / 2;
      frameMesh.position.set(laneToX(l), 0.035, PERFECT_LINE_Z);
      this.receptorFrameMeshes.push(frameMesh);
      this.receptorFrameMats.push(frameMat);
      this.group.add(frameMesh);

      const activeFrameMat = new THREE.MeshBasicMaterial({
        map: recFrameTex,
        color: this.laneColor[l].clone(),
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const activeFrameMesh = new THREE.Mesh(recPadGeo, activeFrameMat);
      activeFrameMesh.rotation.x = -Math.PI / 2;
      activeFrameMesh.position.set(laneToX(l), 0.041, PERFECT_LINE_Z);
      activeFrameMesh.visible = false;
      this.receptorActiveFrameMeshes.push(activeFrameMesh);
      this.receptorActiveFrameMats.push(activeFrameMat);
      this.group.add(activeFrameMesh);

      const coreMat = new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const coreMesh = new THREE.Mesh(recCoreGeo, coreMat);
      coreMesh.rotation.x = -Math.PI / 2;
      coreMesh.position.set(laneToX(l), 0.044, PERFECT_LINE_Z);
      coreMesh.visible = false;
      this.receptorCoreMeshes.push(coreMesh);
      this.receptorCoreMats.push(coreMat);
      this.group.add(coreMesh);
    }

    // 7. Pooled Dual Shockwave Rings & Cross-Star Core Flares (16 slots, triggered only on hit)
    const ringGeo = new THREE.RingGeometry(0.46, 0.66, 28);
    const ring2Geo = new THREE.RingGeometry(0.36, 0.48, 28);
    const flareGeo = new THREE.PlaneGeometry(LANE_WIDTH * 1.48, 1.44);
    const flareTex = this.createCrossStarFlareTexture();

    for (let i = 0; i < 16; i++) {
      const ringMat = new THREE.MeshBasicMaterial({
        color: '#ffd24d',
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.visible = false;

      const ring2Mat = new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring2 = new THREE.Mesh(ring2Geo, ring2Mat);
      ring2.rotation.x = -Math.PI / 2;
      ring2.visible = false;

      const flareMat = new THREE.MeshBasicMaterial({
        map: flareTex,
        color: '#ffffff',
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const flare = new THREE.Mesh(flareGeo, flareMat);
      flare.rotation.x = -Math.PI / 2;
      flare.visible = false;

      this.group.add(ring, ring2, flare);
      this.bursts.push({
        ring,
        ringMat,
        ring2,
        ring2Mat,
        flare,
        flareMat,
        age: 0,
        duration: 0.3,
        maxScale: 1.75,
        useDoubleRing: false,
        active: false,
      });
    }

    // 8. Object-Pooled InstancedMesh Tapered HDR Spark Streaks (hidden when activeSparkCount === 0)
    const sparkGeo = new THREE.PlaneGeometry(0.14, 0.54);
    const sparkMat = new THREE.MeshBasicMaterial({
      map: this.createSparkStreakTexture(),
      color: '#ffffff',
      transparent: true,
      opacity: 0.98,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.sparkMesh = new THREE.InstancedMesh(sparkGeo, sparkMat, SPARK_POOL_SIZE);
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.visible = false;

    const defaultCol = new THREE.Color('#ffd24d');
    for (let i = 0; i < SPARK_POOL_SIZE; i++) {
      this.sparkMesh.setMatrixAt(i, this.zeroMatrix);
      this.sparkMesh.setColorAt(i, defaultCol);
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
    this.group.add(this.sparkMesh);

    // 9. Object-Pooled InstancedMesh Crystalline 4-Point Diamond Shards (hidden when activeShardCount === 0)
    const shardGeo = this.createDiamondShardGeometry();
    const shardMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.94,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.shardMesh = new THREE.InstancedMesh(shardGeo, shardMat, SHARD_POOL_SIZE);
    this.shardMesh.frustumCulled = false;
    this.shardMesh.visible = false;
    for (let i = 0; i < SHARD_POOL_SIZE; i++) {
      this.shardMesh.setMatrixAt(i, this.zeroMatrix);
      this.shardMesh.setColorAt(i, defaultCol);
    }
    this.shardMesh.instanceMatrix.needsUpdate = true;
    if (this.shardMesh.instanceColor) this.shardMesh.instanceColor.needsUpdate = true;
    this.group.add(this.shardMesh);
  }

  applyBiome(biome: BiomeConfig): void {
    this.deckMat.color.set(biome.roadAsphalt);
    this.railMat.color.set(biome.isNight ? '#1f2937' : '#353c48');
    this.railAccentMat.color.set(biome.isNight ? '#94a3b8' : '#cbd5e1');
  }

  setGlowIntensity(intensity: number): void {
    this.glowIntensity = intensity;
    this.judgeSurgeMat.uniforms.uGlow.value = 0.72 + intensity * 0.42;
  }

  setParticleDensity(density: ParticleDensity): void {
    this.particleDensityScale =
      density === 'off' ? 0 : density === 'low' ? 0.45 : density === 'high' ? 1.15 : 0.85;
  }

  setComboFever(fever: number): void {
    this.comboFever = Math.max(0, Math.min(1, fever));
  }

  setLanePressed(lane: LaneIndex, pressed: boolean): void {
    this.lanePressed[lane] = pressed;
  }

  clearPressed(): void {
    this.lanePressed.fill(false);
    this.laneAlpha.fill(0);
    this.laneHitBoost.fill(0);
    this.laneMissFlash.fill(0);
    this.interactionEnergy = 0;
    this.judgeSurgeMesh.visible = false;
    for (let l = 0; l < LANE_COUNT; l++) {
      this.laneFloorBeamMeshes[l].visible = false;
      this.laneVertBeamMeshes[l].visible = false;
      this.receptorActiveFrameMeshes[l].visible = false;
      this.receptorCoreMeshes[l].visible = false;
    }
  }

  /**
   * Immediately hides all pooled bursts, sparks, and shards (used on restart/stop).
   */
  clearEffects(): void {
    for (let i = 0; i < this.bursts.length; i++) {
      const b = this.bursts[i];
      b.active = false;
      b.ring.visible = false;
      b.ring2.visible = false;
      b.flare.visible = false;
    }
    if (this.activeSparkCount > 0) {
      this.sparkActive.fill(0);
      this.activeSparkCount = 0;
      for (let i = 0; i < SPARK_POOL_SIZE; i++) {
        this.sparkMesh.setMatrixAt(i, this.zeroMatrix);
      }
      this.sparkMesh.instanceMatrix.needsUpdate = true;
      this.sparkMesh.visible = false;
    }
    if (this.activeShardCount > 0) {
      this.shardActive.fill(0);
      this.activeShardCount = 0;
      for (let i = 0; i < SHARD_POOL_SIZE; i++) {
        this.shardMesh.setMatrixAt(i, this.zeroMatrix);
      }
      this.shardMesh.instanceMatrix.needsUpdate = true;
      this.shardMesh.visible = false;
    }
  }

  /**
   * Returns 0 when idle and rises smoothly to 0..1 only during player interactions
   * (press, tap, hold, slide, or active hit bursts), driving interaction-only HDR bloom.
   */
  getInteractionEnergy(): number {
    return this.interactionEnergy;
  }

  triggerHitBurst(
    lane: number,
    grade: JudgmentGrade,
    noteKind: NoteVisualKind = 'tap'
  ): void {
    if (grade === 'MISS') {
      if (lane >= 0 && lane < LANE_COUNT) {
        this.laneMissFlash[lane] = 1.0;
      }
      return;
    }

    const baseHex = grade === 'BAD' ? '#f97316' : noteKindToHex(noteKind);
    const x = laneToX(lane);

    if (lane >= 0 && lane < LANE_COUNT) {
      this.laneColor[lane].set(baseHex);
      this.laneHitBoost[lane] =
        grade === 'PERFECT' ? 1.25 : grade === 'GREAT' ? 0.85 : 0.45;
      this.laneMissFlash[lane] = 0;
    }

    // Dual shockwave rings + luminous cross-star flare (HDR > 1.22 triggers crisp selective bloom)
    const slot = this.bursts.find((b) => !b.active) ?? this.bursts[0];
    slot.active = true;
    slot.age = 0;
    slot.duration = grade === 'PERFECT' ? 0.34 : grade === 'GREAT' ? 0.27 : 0.2;
    slot.maxScale = grade === 'PERFECT' ? 1.92 : grade === 'GREAT' ? 1.42 : 0.95;
    slot.useDoubleRing = grade === 'PERFECT';

    slot.ring.position.set(x, 0.075, PERFECT_LINE_Z);
    slot.ring.scale.setScalar(0.58);
    slot.ringMat.color
      .set(baseHex)
      .multiplyScalar(grade === 'PERFECT' ? 1.75 : grade === 'GREAT' ? 1.42 : 1.05);
    slot.ringMat.opacity = (grade === 'BAD' ? 0.55 : 0.96) * this.glowIntensity;
    slot.ring.visible = true;

    slot.ring2.position.set(x, 0.078, PERFECT_LINE_Z);
    slot.ring2.scale.setScalar(0.36);
    slot.ring2Mat.color
      .set(baseHex)
      .lerp(this.whiteColor, 0.58)
      .multiplyScalar(1.8);
    slot.ring2Mat.opacity = 0;
    slot.ring2.visible = slot.useDoubleRing;

    slot.flare.position.set(x, 0.084, PERFECT_LINE_Z);
    slot.flare.scale.set(0.88, 0.82, 1);
    slot.flareMat.color
      .set(baseHex)
      .lerp(this.whiteColor, grade === 'PERFECT' ? 0.52 : 0.35)
      .multiplyScalar(grade === 'PERFECT' ? 1.95 : grade === 'GREAT' ? 1.48 : 0.92);
    slot.flareMat.opacity =
      (grade === 'PERFECT' ? 1.0 : grade === 'GREAT' ? 0.72 : 0.38) * this.glowIntensity;
    slot.flare.visible = true;

    if (this.particleDensityScale <= 0) return;

    const rawSparkCount =
      grade === 'PERFECT'
        ? noteKind === 'special'
          ? 22
          : 18
        : grade === 'GREAT'
        ? 10
        : 4;
    const sparkCount = Math.max(1, Math.round(rawSparkCount * this.particleDensityScale));
    const sparkStrength =
      (grade === 'PERFECT' ? 1.15 : grade === 'GREAT' ? 0.82 : 0.52) *
      (1 + this.comboFever * 0.14);
    this.spawnSparks(x, baseHex, sparkCount, sparkStrength);

    if (grade === 'PERFECT') {
      const n = Math.max(1, Math.round((noteKind === 'special' ? 10 : 8) * this.particleDensityScale));
      this.spawnShards(x, baseHex, n, 1.12);
    } else if (grade === 'GREAT') {
      const n = Math.max(1, Math.round(4 * this.particleDensityScale));
      this.spawnShards(x, baseHex, n, 0.78);
    }
  }

  emitSustainSpark(laneFloat: number, noteKind: NoteVisualKind): void {
    const x = laneToX(laneFloat);
    const hex = noteKindToHex(noteKind);
    const clampedLane = Math.max(0, Math.min(LANE_COUNT - 1, Math.round(laneFloat)));
    this.laneColor[clampedLane].set(hex);
    this.laneHitBoost[clampedLane] = Math.max(this.laneHitBoost[clampedLane], 0.76);
    if (this.particleDensityScale <= 0) return;
    const sCount = Math.max(1, Math.round(3 * this.particleDensityScale));
    this.spawnSparks(x, hex, sCount, 0.84);
    if (this.particleDensityScale >= 0.6) {
      this.spawnShards(x, hex, 1, 0.72);
    }
  }

  private spawnSparks(x: number, hex: string, count: number, strength: number): void {
    this.tmpColor.set(hex).lerp(this.whiteColor, 0.34).multiplyScalar(1.95);

    for (let i = 0; i < count; i++) {
      const idx = this.sparkCursor;
      this.sparkCursor = (this.sparkCursor + 1) % SPARK_POOL_SIZE;

      if (this.sparkActive[idx] === 0) {
        this.sparkActive[idx] = 1;
        this.activeSparkCount++;
      }
      this.sparkAge[idx] = 0;
      this.sparkLife[idx] = 0.24 + Math.random() * 0.28;

      const spread = (Math.random() - 0.5) * 1.32;
      this.sx[idx] = x + spread * 0.52;
      this.sy[idx] = 0.16 + Math.random() * 0.18;
      this.sz[idx] = PERFECT_LINE_Z + (Math.random() - 0.5) * 0.28;

      this.svx[idx] = spread * 4.4 * strength;
      this.svy[idx] = (3.8 + Math.random() * 5.6) * strength;
      this.svz[idx] = (Math.random() - 0.5) * 2.1 - 1.0;
      this.sScale[idx] = (0.78 + Math.random() * 0.85) * strength;

      this.sparkMesh.setColorAt(idx, this.tmpColor);
    }
    this.sparkMesh.visible = true;
    if (this.sparkMesh.instanceColor) {
      this.sparkMesh.instanceColor.needsUpdate = true;
    }
  }

  private spawnShards(x: number, hex: string, count: number, strength: number): void {
    for (let i = 0; i < count; i++) {
      const idx = this.shardCursor;
      this.shardCursor = (this.shardCursor + 1) % SHARD_POOL_SIZE;

      if (this.shardActive[idx] === 0) {
        this.shardActive[idx] = 1;
        this.activeShardCount++;
      }
      this.shardAge[idx] = 0;
      this.shardLife[idx] = 0.36 + Math.random() * 0.32;

      const angle = (Math.random() - 0.5) * 1.5;
      this.shx[idx] = x + (Math.random() - 0.5) * 0.88;
      this.shy[idx] = 0.2 + Math.random() * 0.22;
      this.shz[idx] = PERFECT_LINE_Z + (Math.random() - 0.5) * 0.28;

      this.shvx[idx] = angle * 3.1 * strength;
      this.shvy[idx] = (2.4 + Math.random() * 3.8) * strength;
      this.shvz[idx] = -0.6 - Math.random() * 1.6;
      this.shRot[idx] = Math.random() * Math.PI * 2;
      this.shSpin[idx] = (Math.random() > 0.5 ? 1 : -1) * (5.5 + Math.random() * 7.5);
      this.shScale[idx] = (0.72 + Math.random() * 0.78) * strength;

      this.tmpColor
        .set(hex)
        .lerp(this.whiteColor, i % 3 === 0 ? 0.65 : 0.24)
        .multiplyScalar(1.9);
      this.shardMesh.setColorAt(idx, this.tmpColor);
    }
    this.shardMesh.visible = true;
    if (this.shardMesh.instanceColor) {
      this.shardMesh.instanceColor.needsUpdate = true;
    }
  }

  update(dt: number, _beatEnergy: number, worldSpeed = 14): void {
    // Scroll matte asphalt texture smoothly with world speed (wrapped modulo 1 for mobile mediump precision)
    const scrollDelta = worldSpeed * dt * 0.115;
    this.asphaltDiffuse.offset.y = (this.asphaltDiffuse.offset.y + scrollDelta) % 1;

    // Frame-rate-independent exponential smoothing factors (identical feel at 60 / 120 / 144 / 240+ FPS)
    const pressUpAlpha = 1 - Math.exp(-dt * 40);
    const pressDownAlpha = 1 - Math.exp(-dt * 18);

    const impactVec = this.judgeSurgeMat.uniforms.uLaneImpact.value as THREE.Vector4;
    let peakEnergy = 0;
    let peakRipple = 0;

    for (let l = 0; l < LANE_COUNT; l++) {
      const target = this.lanePressed[l] ? 1 : 0;
      const alpha = target > 0 ? pressUpAlpha : pressDownAlpha;
      this.laneAlpha[l] += (target - this.laneAlpha[l]) * alpha;
      if (this.laneAlpha[l] < 0.004) this.laneAlpha[l] = 0;

      this.laneHitBoost[l] = Math.max(0, this.laneHitBoost[l] - dt * 4.5);
      this.laneMissFlash[l] = Math.max(0, this.laneMissFlash[l] - dt * 5.2);

      const energy = Math.min(1.4, this.laneAlpha[l] * 0.85 + this.laneHitBoost[l] * 1.05);
      if (energy > peakEnergy) peakEnergy = energy;

      const col = this.laneColor[l];
      const missAmt = this.laneMissFlash[l];

      // Lane press/hold floor & vertical beams: strictly culled via visible=false when idle
      const floorOp = energy * 0.42 * this.glowIntensity;
      const showBeam = floorOp > 0.004;
      this.laneFloorBeamMeshes[l].visible = showBeam;
      this.laneVertBeamMeshes[l].visible = showBeam;
      if (showBeam) {
        this.laneFloorBeams[l].color.copy(col);
        this.laneFloorBeams[l].opacity = floorOp;
        this.laneVertBeams[l].color.copy(col);
        this.laneVertBeams[l].opacity = energy * 0.34 * this.glowIntensity;
      }

      // Idle receptor frame stays clean & non-glowing; blends brief crimson on MISS
      if (missAmt > 0.002) {
        this.tmpColor.copy(this.laneIdleBorderColors[l]).lerp(this.missColor, missAmt * 0.85);
        this.receptorFrameMats[l].color.copy(this.tmpColor);
        this.receptorFrameMats[l].opacity = 0.52 + missAmt * 0.32;
      } else if (this.receptorFrameMats[l].opacity !== 0.52) {
        this.receptorFrameMats[l].color.copy(this.laneIdleBorderColors[l]);
        this.receptorFrameMats[l].opacity = 0.52;
      }

      // Active HDR receptor border & inner core: strictly culled via visible=false when idle!
      const activeBorderOp = Math.min(1, (energy * 0.92 + missAmt * 0.38) * this.glowIntensity);
      const showActivePad = activeBorderOp > 0.004;
      this.receptorActiveFrameMeshes[l].visible = showActivePad;
      this.receptorCoreMeshes[l].visible = showActivePad;
      if (showActivePad) {
        this.tmpColor
          .copy(missAmt > 0.2 ? this.missColor : col)
          .multiplyScalar(1.35 + energy * 0.45);
        this.receptorActiveFrameMats[l].color.copy(this.tmpColor);
        this.receptorActiveFrameMats[l].opacity = activeBorderOp;

        this.receptorCoreMats[l].color
          .copy(missAmt > 0.2 ? this.missColor : col)
          .lerp(this.whiteColor, missAmt > 0.2 ? 0.2 : 0.58)
          .multiplyScalar(1.32);
        this.receptorCoreMats[l].opacity = Math.min(
          1,
          (energy * 0.84 + missAmt * 0.32) * this.glowIntensity
        );
      }

      const padScale = 1.0 + this.laneHitBoost[l] * 0.09 + this.laneAlpha[l] * 0.035;
      this.receptorFrameMeshes[l].scale.set(padScale, padScale, 1);
      if (showActivePad) {
        this.receptorActiveFrameMeshes[l].scale.set(padScale, padScale, 1);
        this.receptorCoreMeshes[l].scale.set(padScale, padScale, 1);
      }

      const rippleVal = Math.min(1.4, this.laneHitBoost[l] * 1.15 + this.laneAlpha[l] * 0.42);
      if (rippleVal > peakRipple) peakRipple = rippleVal;
      if (l === 0) {
        impactVec.x = rippleVal;
        (this.judgeSurgeMat.uniforms.uLaneColor0.value as THREE.Color).copy(col);
      } else if (l === 1) {
        impactVec.y = rippleVal;
        (this.judgeSurgeMat.uniforms.uLaneColor1.value as THREE.Color).copy(col);
      } else if (l === 2) {
        impactVec.z = rippleVal;
        (this.judgeSurgeMat.uniforms.uLaneColor2.value as THREE.Color).copy(col);
      } else {
        impactVec.w = rippleVal;
        (this.judgeSurgeMat.uniforms.uLaneColor3.value as THREE.Color).copy(col);
      }
    }
    this.judgeSurgeMesh.visible = peakRipple > 0.004;

    // Animate dual shockwave rings & cross-star core flares
    let hasActiveBurst = false;
    for (let i = 0; i < this.bursts.length; i++) {
      const b = this.bursts[i];
      if (!b.active) continue;
      hasActiveBurst = true;
      b.age += dt;
      const p = b.age / b.duration;
      if (p >= 1) {
        b.active = false;
        b.ring.visible = false;
        b.ring2.visible = false;
        b.flare.visible = false;
        continue;
      }
      const easeOut = 1 - (1 - p) * (1 - p);
      b.ring.scale.setScalar(0.58 + easeOut * b.maxScale);
      b.ringMat.opacity = (1 - p) * 0.94 * this.glowIntensity;

      if (b.useDoubleRing) {
        const p2 = Math.max(0, Math.min(1, (p - 0.12) / 0.88));
        const ease2 = 1 - (1 - p2) * (1 - p2);
        b.ring2.scale.setScalar(0.36 + ease2 * (b.maxScale * 1.18));
        b.ring2Mat.opacity = p > 0.12 ? (1 - p2) * 0.82 * this.glowIntensity : 0;
      }

      const flareScaleX = 0.88 + easeOut * 0.82;
      const flareScaleY = 0.82 + easeOut * 0.48;
      b.flare.scale.set(flareScaleX, flareScaleY, 1);
      b.flareMat.opacity = (1 - p) * (1 - p) * 0.98 * this.glowIntensity;
    }

    const targetInteraction = Math.min(
      1,
      peakEnergy * 0.85 +
        (hasActiveBurst ? 0.35 : 0) +
        (this.activeSparkCount > 0 || this.activeShardCount > 0 ? 0.18 : 0)
    );
    const energyRate = targetInteraction > this.interactionEnergy ? 24 : 9;
    this.interactionEnergy +=
      (targetInteraction - this.interactionEnergy) * (1 - Math.exp(-dt * energyRate));
    if (this.interactionEnergy < 0.005) this.interactionEnergy = 0;

    // Frame-rate-independent spark drag (0.968 per 60Hz frame)
    if (this.activeSparkCount > 0) {
      const sparkDrag = Math.pow(0.968, dt * 60);
      for (let i = 0; i < SPARK_POOL_SIZE; i++) {
        if (!this.sparkActive[i]) continue;
        this.sparkAge[i] += dt;
        const p = this.sparkAge[i] / this.sparkLife[i];
        if (p >= 1) {
          this.sparkActive[i] = 0;
          this.activeSparkCount--;
          this.sparkMesh.setMatrixAt(i, this.zeroMatrix);
          continue;
        }

        this.svy[i] -= 11.8 * dt;
        this.svx[i] *= sparkDrag;
        this.sx[i] += this.svx[i] * dt;
        this.sy[i] += this.svy[i] * dt;
        this.sz[i] += this.svz[i] * dt;

        const fade = (1 - p) * this.sScale[i];
        this.particleDummy.position.set(this.sx[i], Math.max(0.06, this.sy[i]), this.sz[i]);
        const tiltZ = -Math.atan2(this.svx[i], Math.max(0.5, this.svy[i]));
        this.particleDummy.rotation.set(0, 0, tiltZ);
        this.particleDummy.scale.set(fade * 0.85, fade * (1.4 - p * 0.6), 1);
        this.particleDummy.updateMatrix();
        this.sparkMesh.setMatrixAt(i, this.particleDummy.matrix);
      }
      this.sparkMesh.instanceMatrix.needsUpdate = true;
      if (this.activeSparkCount <= 0) {
        this.activeSparkCount = 0;
        this.sparkMesh.visible = false;
      }
    }

    // Frame-rate-independent crystalline shard drag (0.96 per 60Hz frame)
    if (this.activeShardCount > 0) {
      const shardDrag = Math.pow(0.96, dt * 60);
      for (let i = 0; i < SHARD_POOL_SIZE; i++) {
        if (!this.shardActive[i]) continue;
        this.shardAge[i] += dt;
        const p = this.shardAge[i] / this.shardLife[i];
        if (p >= 1) {
          this.shardActive[i] = 0;
          this.activeShardCount--;
          this.shardMesh.setMatrixAt(i, this.zeroMatrix);
          continue;
        }

        this.shvy[i] -= 4.6 * dt;
        this.shvx[i] *= shardDrag;
        this.shx[i] += this.shvx[i] * dt;
        this.shy[i] += this.shvy[i] * dt;
        this.shz[i] += this.shvz[i] * dt;
        this.shRot[i] += this.shSpin[i] * dt;

        const env = p < 0.15 ? p / 0.15 : 1 - (p - 0.15) / 0.85;
        const sc = Math.max(0.01, env * this.shScale[i]);
        this.particleDummy.position.set(this.shx[i], Math.max(0.08, this.shy[i]), this.shz[i]);
        this.particleDummy.rotation.set(this.shRot[i] * 0.5, this.shRot[i], this.shRot[i] * 0.35);
        this.particleDummy.scale.set(sc, sc, sc);
        this.particleDummy.updateMatrix();
        this.shardMesh.setMatrixAt(i, this.particleDummy.matrix);
      }
      this.shardMesh.instanceMatrix.needsUpdate = true;
      if (this.activeShardCount <= 0) {
        this.activeShardCount = 0;
        this.shardMesh.visible = false;
      }
    }
  }

  /**
   * High-resolution 1024x1024 matte dark asphalt texture generated with fast ImageData grain
   * (~30x faster startup than 24,000 canvas fillRect calls).
   */
  private createMatteAsphaltTexture(maxAnisotropy: number): THREE.CanvasTexture {
    const size = 1024;
    const dCan = document.createElement('canvas');
    dCan.width = size;
    dCan.height = size;
    const dCtx = dCan.getContext('2d')!;

    // Fill base + deterministic mineral aggregate directly in ImageData buffer
    const img = dCtx.createImageData(size, size);
    const data = img.data;
    // Base #1b202b -> (27, 32, 43)
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 27;
      data[i + 1] = 32;
      data[i + 2] = 43;
      data[i + 3] = 255;
    }

    let s = 9137;
    for (let i = 0; i < 24000; i++) {
      s = (s * 16807) % 2147483647;
      const v = 22 + ((s >>> 8) % 24);
      s = (s * 16807) % 2147483647;
      const x = s & 1023;
      s = (s * 16807) % 2147483647;
      const y = s & 1023;
      for (let dy = 0; dy < 2; dy++) {
        const py = (y + dy) & 1023;
        const row = py * size;
        for (let dx = 0; dx < 2; dx++) {
          const off = (row + ((x + dx) & 1023)) * 4;
          data[off] = v;
          data[off + 1] = v + 3;
          data[off + 2] = v + 8;
        }
      }
    }
    dCtx.putImageData(img, 0, 0);

    // Subtle dark matte tire-track wear inside each lane (low contrast, non-reflective)
    for (let l = 0; l < 4; l++) {
      const cx = (l + 0.5) * (size / 4);
      const g = dCtx.createLinearGradient(cx - 96, 0, cx + 96, 0);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.5, 'rgba(0,0,0,0.12)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      dCtx.fillStyle = g;
      dCtx.fillRect(cx - 96, 0, 192, size);
    }

    // Soft roadside gutter Ambient Occlusion along left & right edges
    const leftAo = dCtx.createLinearGradient(0, 0, 74, 0);
    leftAo.addColorStop(0, 'rgba(0,0,0,0.42)');
    leftAo.addColorStop(1, 'rgba(0,0,0,0)');
    dCtx.fillStyle = leftAo;
    dCtx.fillRect(0, 0, 74, size);

    const rightAo = dCtx.createLinearGradient(size, 0, size - 74, 0);
    rightAo.addColorStop(0, 'rgba(0,0,0,0.42)');
    rightAo.addColorStop(1, 'rgba(0,0,0,0)');
    dCtx.fillStyle = rightAo;
    dCtx.fillRect(size - 74, 0, 74, size);

    // Subtle matte transverse rhythm reference ticks
    for (const y of [0, 256, 512, 768]) {
      dCtx.fillStyle = y % 512 === 0 ? 'rgba(203,213,225,0.065)' : 'rgba(203,213,225,0.03)';
      dCtx.fillRect(0, y, size, 3);
    }

    const diffuse = new THREE.CanvasTexture(dCan);
    diffuse.colorSpace = THREE.SRGBColorSpace;
    diffuse.wrapS = diffuse.wrapT = THREE.RepeatWrapping;
    diffuse.repeat.set(1, 16);
    diffuse.anisotropy = maxAnisotropy;
    return diffuse;
  }

  private createVerticalBeamTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    const vg = ctx.createLinearGradient(0, 256, 0, 0);
    vg.addColorStop(0, 'rgba(255,255,255,0.96)');
    vg.addColorStop(0.24, 'rgba(255,255,255,0.58)');
    vg.addColorStop(0.68, 'rgba(255,255,255,0.14)');
    vg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, 64, 256);

    ctx.globalCompositeOperation = 'destination-in';
    const hg = ctx.createLinearGradient(0, 0, 64, 0);
    hg.addColorStop(0, 'rgba(255,255,255,0)');
    hg.addColorStop(0.16, 'rgba(255,255,255,1)');
    hg.addColorStop(0.84, 'rgba(255,255,255,1)');
    hg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = hg;
    ctx.fillRect(0, 0, 64, 256);

    return new THREE.CanvasTexture(c);
  }

  private createCrossStarFlareTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 256, 256);

    const core = ctx.createRadialGradient(128, 128, 4, 128, 128, 116);
    core.addColorStop(0, 'rgba(255,255,255,1)');
    core.addColorStop(0.24, 'rgba(255,255,255,0.68)');
    core.addColorStop(0.6, 'rgba(255,255,255,0.16)');
    core.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, 256, 256);

    const hGrad = ctx.createLinearGradient(0, 128, 256, 128);
    hGrad.addColorStop(0, 'rgba(255,255,255,0)');
    hGrad.addColorStop(0.35, 'rgba(255,255,255,0.72)');
    hGrad.addColorStop(0.5, 'rgba(255,255,255,1)');
    hGrad.addColorStop(0.65, 'rgba(255,255,255,0.72)');
    hGrad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = hGrad;
    ctx.fillRect(0, 116, 256, 24);

    const vGrad = ctx.createLinearGradient(128, 0, 128, 256);
    vGrad.addColorStop(0, 'rgba(255,255,255,0)');
    vGrad.addColorStop(0.38, 'rgba(255,255,255,0.65)');
    vGrad.addColorStop(0.5, 'rgba(255,255,255,1)');
    vGrad.addColorStop(0.62, 'rgba(255,255,255,0.65)');
    vGrad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = vGrad;
    ctx.fillRect(118, 12, 20, 232);

    return new THREE.CanvasTexture(c);
  }

  private createSparkStreakTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 64, 256);

    const g = ctx.createRadialGradient(32, 128, 2, 32, 128, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.45, 'rgba(255,255,255,0.62)');
    g.addColorStop(1, 'rgba(255,255,255,0)');

    ctx.save();
    ctx.translate(32, 128);
    ctx.scale(0.85, 3.8);
    ctx.translate(-32, -128);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(32, 128, 32, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    return new THREE.CanvasTexture(c);
  }

  private createDiamondShardGeometry(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    const verts = new Float32Array([
      0.0, 0.16, 0.0,
      -0.09, 0.0, 0.02,
      0.0, -0.16, 0.0,
      0.09, 0.0, 0.02,
      0.0, 0.0, -0.025,
    ]);
    const indices = [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4];
    geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createReceptorFrameTexture(maxAnisotropy: number): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 512, 256);

    const chamferRect = (x: number, y: number, w: number, h: number, ch: number) => {
      ctx.beginPath();
      ctx.moveTo(x + ch, y);
      ctx.lineTo(x + w - ch, y);
      ctx.lineTo(x + w, y + ch);
      ctx.lineTo(x + w, y + h - ch);
      ctx.lineTo(x + w - ch, y + h);
      ctx.lineTo(x + ch, y + h);
      ctx.lineTo(x, y + h - ch);
      ctx.lineTo(x, y + ch);
      ctx.closePath();
    };

    ctx.fillStyle = 'rgba(12,18,28,0.32)';
    chamferRect(20, 20, 472, 216, 36);
    ctx.fill();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 10;
    chamferRect(20, 20, 472, 216, 36);
    ctx.stroke();

    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.fillRect(62, 121, 48, 14);
    ctx.fillRect(402, 121, 48, 14);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAnisotropy;
    return tex;
  }
}
