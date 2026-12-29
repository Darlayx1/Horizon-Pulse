import * as THREE from 'three';
import type { BiomeConfig } from '../data/biomes';
import type { LaneIndex, NoteVisualKind } from '../types/chart';
import type { JudgmentGrade } from '../types/gameplay';

export const LANE_COUNT = 4;
export const LANE_WIDTH = 1.68;
export const HIGHWAY_WIDTH = LANE_COUNT * LANE_WIDTH; // 6.72
export const HIGHWAY_LENGTH = 144;
export const HIGHWAY_BEHIND_Z = 14;
export const PERFECT_LINE_Z = 0;

export function laneToX(lane: number): number {
  return (lane - 1.5) * LANE_WIDTH;
}

const JUDGE_LINE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const JUDGE_LINE_FRAG = /* glsl */ `
  uniform float uPulse;
  uniform float uGlow;
  uniform float uComboFever;
  uniform vec4 uLaneImpact;
  varying vec2 vUv;

  void main() {
    // Rich neon gradient left-to-right: electric cyan -> luminous gold -> vibrant sakura-coral
    vec3 cCyan = vec3(0.22, 0.90, 1.0);
    vec3 cGold = vec3(1.0, 0.84, 0.34);
    vec3 cCoral = vec3(1.0, 0.44, 0.68);

    vec3 grad = mix(cCyan, cGold, smoothstep(0.08, 0.50, vUv.x));
    grad = mix(grad, cCoral, smoothstep(0.50, 0.92, vUv.x));

    // Localized per-lane surge ripple across the 4 lane centers (UV X ~ 0.16, 0.39, 0.61, 0.84)
    float l0 = exp(-pow((vUv.x - 0.165) * 9.5, 2.0)) * uLaneImpact.x;
    float l1 = exp(-pow((vUv.x - 0.388) * 9.5, 2.0)) * uLaneImpact.y;
    float l2 = exp(-pow((vUv.x - 0.612) * 9.5, 2.0)) * uLaneImpact.z;
    float l3 = exp(-pow((vUv.x - 0.835) * 9.5, 2.0)) * uLaneImpact.w;
    float laneSurge = clamp(l0 + l1 + l2 + l3, 0.0, 1.5);

    // Crisp laser-bright center core with soft neon aura falloff
    float distY = abs(vUv.y - 0.5) * 2.0;
    float core = exp(-distY * 7.8);
    float aura = exp(-distY * 2.2) * (0.68 + laneSurge * 0.45 + uComboFever * 0.18);
    float edgeFade = smoothstep(0.0, 0.035, vUv.x) * smoothstep(1.0, 0.965, vUv.x);

    vec3 col = grad * (aura * 1.18 + core * 1.25)
             + vec3(1.0, 0.98, 0.94) * (core * (0.92 + laneSurge * 0.65) + aura * laneSurge * 0.38);
    float intensity = (1.02 + uPulse * 0.28 + uComboFever * 0.22) * uGlow;
    float alpha = clamp((core + aura) * edgeFade, 0.0, 1.0);

    gl_FragColor = vec4(col * intensity, alpha);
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

const SPARK_POOL_SIZE = 260;
const SHARD_POOL_SIZE = 120;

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
  private asphaltRoughness: THREE.CanvasTexture;
  private deckMat: THREE.MeshStandardMaterial;

  private railCoreMat: THREE.MeshStandardMaterial;
  private railAuraMat: THREE.MeshBasicMaterial;

  private laneFloorBeams: THREE.MeshBasicMaterial[] = [];
  private laneVertBeams: THREE.MeshBasicMaterial[] = [];
  private receptorFrameMeshes: THREE.Mesh[] = [];
  private receptorFrameMats: THREE.MeshBasicMaterial[] = [];
  private receptorCoreMeshes: THREE.Mesh[] = [];
  private receptorCoreMats: THREE.MeshBasicMaterial[] = [];
  private judgeLineMat: THREE.ShaderMaterial;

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
  private glowIntensity = 0.96;
  private comboFever = 0;

  // Object-pooled InstancedMesh Tapered HDR Spark Streaks (1 Draw Call, Zero GC)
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

  // Object-pooled InstancedMesh Crystalline Diamond Shards (1 Draw Call, Zero GC)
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

  private particleDummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();
  private missColor = new THREE.Color('#ff3b6b');
  private whiteColor = new THREE.Color('#ffffff');
  private railCyan = new THREE.Color('#67e8f9');
  private railFever = new THREE.Color('#fde047');

  constructor() {
    const { diffuse, roughness } = this.createWetAsphaltTextures();
    this.asphaltDiffuse = diffuse;
    this.asphaltRoughness = roughness;

    // 1. High-Contrast Dark Textured Asphalt Deck with Subtle Wet Sunset Specular Reflection & Beat Grid
    const deckGeo = new THREE.PlaneGeometry(HIGHWAY_WIDTH, HIGHWAY_LENGTH);
    this.deckMat = new THREE.MeshStandardMaterial({
      color: '#1b2233',
      map: this.asphaltDiffuse,
      roughnessMap: this.asphaltRoughness,
      roughness: 0.58,
      metalness: 0.14,
    });
    const deck = new THREE.Mesh(deckGeo, this.deckMat);
    deck.rotation.x = -Math.PI / 2;
    deck.position.set(0, 0.01, -HIGHWAY_LENGTH * 0.5 + HIGHWAY_BEHIND_Z);
    this.group.add(deck);

    // 2. Crisp Thin Lane Divider Strips
    const divGeo = new THREE.PlaneGeometry(0.038, HIGHWAY_LENGTH);
    const divMat = new THREE.MeshBasicMaterial({
      color: '#d8e9ff',
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    for (let i = 1; i < LANE_COUNT; i++) {
      const x = -HIGHWAY_WIDTH * 0.5 + i * LANE_WIDTH;
      const div = new THREE.Mesh(divGeo, divMat);
      div.rotation.x = -Math.PI / 2;
      div.position.set(x, 0.024, -HIGHWAY_LENGTH * 0.5 + HIGHWAY_BEHIND_Z);
      this.group.add(div);
    }

    // 3. Glowing Neon Cyan/White Highway Edge Rails (Dual-layer core + outer soft glow, reactive to combo fever)
    const railCoreGeo = new THREE.BoxGeometry(0.09, 0.08, HIGHWAY_LENGTH);
    this.railCoreMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      emissive: new THREE.Color('#67e8f9'),
      emissiveIntensity: 2.0,
      roughness: 0.14,
    });
    const railAuraGeo = new THREE.PlaneGeometry(0.54, HIGHWAY_LENGTH);
    this.railAuraMat = new THREE.MeshBasicMaterial({
      map: this.createHorizontalGlowTexture(),
      color: '#38e8ff',
      transparent: true,
      opacity: 0.62,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    for (const side of [-1, 1]) {
      const edgeX = side * (HIGHWAY_WIDTH * 0.5 + 0.048);
      const rail = new THREE.Mesh(railCoreGeo, this.railCoreMat);
      rail.position.set(edgeX, 0.05, -HIGHWAY_LENGTH * 0.5 + HIGHWAY_BEHIND_Z);
      this.group.add(rail);

      const aura = new THREE.Mesh(railAuraGeo, this.railAuraMat);
      aura.rotation.x = -Math.PI / 2;
      aura.position.set(edgeX, 0.026, -HIGHWAY_LENGTH * 0.5 + HIGHWAY_BEHIND_Z);
      this.group.add(aura);
    }

    // 4. Per-Lane Press Glow Beams (Floor Track Strip + Vertical Energy Curtain)
    const beamGradTex = this.createVerticalBeamTexture();
    const floorBeamGeo = new THREE.PlaneGeometry(LANE_WIDTH - 0.08, 22);
    const vertBeamGeo = new THREE.PlaneGeometry(LANE_WIDTH * 0.96, 5.2);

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
      fMesh.position.set(laneToX(l), 0.032, -10.8);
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
      vMesh.position.set(laneToX(l), 2.6, PERFECT_LINE_Z - 0.06);
      this.laneVertBeams.push(vMat);
      this.group.add(vMesh);
    }

    // 5. Crisp Neon Gradient Judgment Line across all 4 lanes with localized per-lane ripple uniform
    const judgeGeo = new THREE.PlaneGeometry(HIGHWAY_WIDTH + 0.85, 0.98);
    this.judgeLineMat = new THREE.ShaderMaterial({
      vertexShader: JUDGE_LINE_VERT,
      fragmentShader: JUDGE_LINE_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      uniforms: {
        uPulse: { value: 0 },
        uGlow: { value: 1.0 },
        uComboFever: { value: 0 },
        uLaneImpact: { value: new THREE.Vector4(0, 0, 0, 0) },
      },
    });
    const judgeMesh = new THREE.Mesh(judgeGeo, this.judgeLineMat);
    judgeMesh.rotation.x = -Math.PI / 2;
    judgeMesh.position.set(0, 0.044, PERFECT_LINE_Z);
    this.group.add(judgeMesh);

    // 6. 4 Chamfered Tactile Receptor Pads right on the Judgment Line
    const recFrameTex = this.createReceptorFrameTexture();
    const recPadGeo = new THREE.PlaneGeometry(LANE_WIDTH - 0.12, 0.68);
    const recCoreGeo = new THREE.PlaneGeometry(LANE_WIDTH - 0.34, 0.36);

    for (let l = 0; l < LANE_COUNT; l++) {
      const accent = l === 0 || l === 3 ? '#38e8ff' : '#ffd24d';

      const frameMat = new THREE.MeshBasicMaterial({
        map: recFrameTex,
        color: accent,
        transparent: true,
        opacity: 0.82,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const frameMesh = new THREE.Mesh(recPadGeo, frameMat);
      frameMesh.rotation.x = -Math.PI / 2;
      frameMesh.position.set(laneToX(l), 0.048, PERFECT_LINE_Z);
      this.receptorFrameMeshes.push(frameMesh);
      this.receptorFrameMats.push(frameMat);
      this.group.add(frameMesh);

      const coreMat = new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.14,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const coreMesh = new THREE.Mesh(recCoreGeo, coreMat);
      coreMesh.rotation.x = -Math.PI / 2;
      coreMesh.position.set(laneToX(l), 0.052, PERFECT_LINE_Z);
      this.receptorCoreMeshes.push(coreMesh);
      this.receptorCoreMats.push(coreMat);
      this.group.add(coreMesh);
    }

    // 7. Pooled Dual Shockwave Rings & Cross-Star Core Flares (18 slots)
    const ringGeo = new THREE.RingGeometry(0.42, 0.62, 32);
    const ring2Geo = new THREE.RingGeometry(0.32, 0.44, 32);
    const flareGeo = new THREE.PlaneGeometry(LANE_WIDTH * 1.42, 1.38);
    const flareTex = this.createCrossStarFlareTexture();

    for (let i = 0; i < 18; i++) {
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

    // 8. Object-Pooled InstancedMesh Tapered HDR Spark Streaks (1 Draw Call, Zero GC)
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

    const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
    const defaultCol = new THREE.Color('#ffd24d');
    for (let i = 0; i < SPARK_POOL_SIZE; i++) {
      this.sparkMesh.setMatrixAt(i, zeroMatrix);
      this.sparkMesh.setColorAt(i, defaultCol);
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
    this.group.add(this.sparkMesh);

    // 9. Object-Pooled InstancedMesh Crystalline 4-Point Diamond Shards (1 Draw Call, Zero GC)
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
    for (let i = 0; i < SHARD_POOL_SIZE; i++) {
      this.shardMesh.setMatrixAt(i, zeroMatrix);
      this.shardMesh.setColorAt(i, defaultCol);
    }
    this.shardMesh.instanceMatrix.needsUpdate = true;
    if (this.shardMesh.instanceColor) this.shardMesh.instanceColor.needsUpdate = true;
    this.group.add(this.shardMesh);
  }

  applyBiome(biome: BiomeConfig): void {
    this.deckMat.color.set(biome.roadAsphalt);
  }

  setGlowIntensity(intensity: number): void {
    this.glowIntensity = intensity;
    this.judgeLineMat.uniforms.uGlow.value = 0.68 + intensity * 0.48;
  }

  setComboFever(fever: number): void {
    this.comboFever = Math.max(0, Math.min(1, fever));
  }

  setLanePressed(lane: LaneIndex, pressed: boolean): void {
    this.lanePressed[lane] = pressed;
  }

  clearPressed(): void {
    this.lanePressed.fill(false);
    this.laneHitBoost.fill(0);
    this.laneMissFlash.fill(0);
  }

  /**
   * Triggers 5-layer grade-aware hit burst: dual shockwave rings, cross-star flare,
   * localized judgment line surge, tapered HDR sparks, and crystalline diamond shards.
   */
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

    // Update lane beam & receptor color to match the hit note's glow
    if (lane >= 0 && lane < LANE_COUNT) {
      this.laneColor[lane].set(baseHex);
      this.laneHitBoost[lane] =
        grade === 'PERFECT' ? 1.2 : grade === 'GREAT' ? 0.82 : 0.42;
      this.laneMissFlash[lane] = 0;
    }

    // Dual shockwave rings + luminous cross-star flare
    const slot = this.bursts.find((b) => !b.active) ?? this.bursts[0];
    slot.active = true;
    slot.age = 0;
    slot.duration = grade === 'PERFECT' ? 0.34 : grade === 'GREAT' ? 0.27 : 0.2;
    slot.maxScale = grade === 'PERFECT' ? 1.95 : grade === 'GREAT' ? 1.45 : 0.95;
    slot.useDoubleRing = grade === 'PERFECT';

    slot.ring.position.set(x, 0.075, PERFECT_LINE_Z);
    slot.ring.scale.setScalar(0.58);
    slot.ringMat.color
      .set(baseHex)
      .multiplyScalar(grade === 'PERFECT' ? 1.55 : grade === 'GREAT' ? 1.28 : 0.95);
    slot.ringMat.opacity = (grade === 'BAD' ? 0.52 : 0.95) * this.glowIntensity;
    slot.ring.visible = true;

    slot.ring2.position.set(x, 0.078, PERFECT_LINE_Z);
    slot.ring2.scale.setScalar(0.36);
    slot.ring2Mat.color
      .set(baseHex)
      .lerp(this.whiteColor, 0.6)
      .multiplyScalar(1.6);
    slot.ring2Mat.opacity = 0;
    slot.ring2.visible = slot.useDoubleRing;

    slot.flare.position.set(x, 0.084, PERFECT_LINE_Z);
    slot.flare.scale.set(0.88, 0.82, 1);
    slot.flareMat.color
      .set(baseHex)
      .lerp(this.whiteColor, grade === 'PERFECT' ? 0.52 : 0.35)
      .multiplyScalar(grade === 'PERFECT' ? 1.75 : grade === 'GREAT' ? 1.35 : 0.85);
    slot.flareMat.opacity =
      (grade === 'PERFECT' ? 1.0 : grade === 'GREAT' ? 0.68 : 0.35) * this.glowIntensity;
    slot.flare.visible = true;

    // Emit crisp upward & outward tapered spark streaks matching note color
    const sparkCount =
      grade === 'PERFECT'
        ? noteKind === 'special'
          ? 24
          : 20
        : grade === 'GREAT'
        ? 11
        : 5;
    const sparkStrength = grade === 'PERFECT' ? 1.15 : grade === 'GREAT' ? 0.82 : 0.52;
    this.spawnSparks(x, baseHex, sparkCount, sparkStrength);

    // Emit spinning crystalline diamond shards for PERFECT & GREAT (none for BAD)
    if (grade === 'PERFECT') {
      this.spawnShards(x, baseHex, noteKind === 'special' ? 12 : 9, 1.12);
    } else if (grade === 'GREAT') {
      this.spawnShards(x, baseHex, 4, 0.78);
    }
  }

  /**
   * Emits rich continuous sparks + crystalline motes while holding a Hold or gliding a Slide note.
   */
  emitSustainSpark(laneFloat: number, noteKind: NoteVisualKind): void {
    const x = laneToX(laneFloat);
    const hex = noteKindToHex(noteKind);
    const clampedLane = Math.max(0, Math.min(LANE_COUNT - 1, Math.round(laneFloat)));
    this.laneColor[clampedLane].set(hex);
    this.laneHitBoost[clampedLane] = Math.max(this.laneHitBoost[clampedLane], 0.68);
    this.spawnSparks(x, hex, 3, 0.8);
    this.spawnShards(x, hex, 1, 0.68);
  }

  private spawnSparks(x: number, hex: string, count: number, strength: number): void {
    this.tmpColor.set(hex).lerp(this.whiteColor, 0.34).multiplyScalar(1.8);

    for (let i = 0; i < count; i++) {
      const idx = this.sparkCursor;
      this.sparkCursor = (this.sparkCursor + 1) % SPARK_POOL_SIZE;

      this.sparkActive[idx] = 1;
      this.sparkAge[idx] = 0;
      this.sparkLife[idx] = 0.24 + Math.random() * 0.28;

      const spread = (Math.random() - 0.5) * 1.28;
      this.sx[idx] = x + spread * 0.52;
      this.sy[idx] = 0.14 + Math.random() * 0.18;
      this.sz[idx] = PERFECT_LINE_Z + (Math.random() - 0.5) * 0.26;

      this.svx[idx] = spread * 4.4 * strength;
      this.svy[idx] = (3.8 + Math.random() * 5.6) * strength;
      this.svz[idx] = (Math.random() - 0.5) * 2.1 - 1.0;
      this.sScale[idx] = (0.78 + Math.random() * 0.85) * strength;

      this.sparkMesh.setColorAt(idx, this.tmpColor);
    }
    if (this.sparkMesh.instanceColor) {
      this.sparkMesh.instanceColor.needsUpdate = true;
    }
  }

  private spawnShards(x: number, hex: string, count: number, strength: number): void {
    for (let i = 0; i < count; i++) {
      const idx = this.shardCursor;
      this.shardCursor = (this.shardCursor + 1) % SHARD_POOL_SIZE;

      this.shardActive[idx] = 1;
      this.shardAge[idx] = 0;
      this.shardLife[idx] = 0.36 + Math.random() * 0.32;

      const angle = (Math.random() - 0.5) * 1.5;
      this.shx[idx] = x + (Math.random() - 0.5) * 0.85;
      this.shy[idx] = 0.18 + Math.random() * 0.22;
      this.shz[idx] = PERFECT_LINE_Z + (Math.random() - 0.5) * 0.28;

      this.shvx[idx] = angle * 3.1 * strength;
      this.shvy[idx] = (2.4 + Math.random() * 3.8) * strength;
      this.shvz[idx] = -0.6 - Math.random() * 1.6;
      this.shRot[idx] = Math.random() * Math.PI * 2;
      this.shSpin[idx] = (Math.random() > 0.5 ? 1 : -1) * (5.5 + Math.random() * 7.5);
      this.shScale[idx] = (0.72 + Math.random() * 0.78) * strength;

      // Alternate luminous core white & vivid note tint for prismatic sparkle
      this.tmpColor
        .set(hex)
        .lerp(this.whiteColor, i % 3 === 0 ? 0.65 : 0.24)
        .multiplyScalar(1.75);
      this.shardMesh.setColorAt(idx, this.tmpColor);
    }
    if (this.shardMesh.instanceColor) {
      this.shardMesh.instanceColor.needsUpdate = true;
    }
  }

  update(dt: number, beatEnergy: number, worldSpeed = 14): void {
    // Scroll wet asphalt texture seamlessly with world speed
    const scrollDelta = worldSpeed * dt * 0.115;
    this.asphaltDiffuse.offset.y += scrollDelta;
    this.asphaltRoughness.offset.y += scrollDelta;

    this.judgeLineMat.uniforms.uPulse.value = beatEnergy;
    this.judgeLineMat.uniforms.uComboFever.value = THREE.MathUtils.lerp(
      this.judgeLineMat.uniforms.uComboFever.value,
      this.comboFever,
      Math.min(1, dt * 6)
    );

    // Highway edge rails react subtly to beat & combo fever
    this.tmpColor.copy(this.railCyan).lerp(this.railFever, this.comboFever * 0.45);
    this.railCoreMat.emissive.copy(this.tmpColor);
    this.railCoreMat.emissiveIntensity =
      (1.85 + beatEnergy * 0.55 + this.comboFever * 0.65) * this.glowIntensity;
    this.railAuraMat.color.copy(this.tmpColor);
    this.railAuraMat.opacity = Math.min(
      0.92,
      (0.54 + beatEnergy * 0.2 + this.comboFever * 0.22) * this.glowIntensity
    );

    // Lane press glow beams, tactile receptor pads & localized judgment line impact ripple
    const impactVec = this.judgeLineMat.uniforms.uLaneImpact.value as THREE.Vector4;
    for (let l = 0; l < LANE_COUNT; l++) {
      const target = this.lanePressed[l] ? 1 : 0;
      this.laneAlpha[l] = THREE.MathUtils.lerp(
        this.laneAlpha[l],
        target,
        Math.min(1, dt * (target > 0 ? 38 : 16))
      );
      this.laneHitBoost[l] = Math.max(0, this.laneHitBoost[l] - dt * 4.4);
      this.laneMissFlash[l] = Math.max(0, this.laneMissFlash[l] - dt * 5.2);

      const energy = Math.min(1.4, this.laneAlpha[l] * 0.88 + this.laneHitBoost[l] * 1.05);
      const col = this.laneColor[l];
      const missAmt = this.laneMissFlash[l];

      this.laneFloorBeams[l].color.copy(col);
      this.laneFloorBeams[l].opacity = energy * 0.48 * this.glowIntensity;

      this.laneVertBeams[l].color.copy(col);
      this.laneVertBeams[l].opacity = energy * 0.4 * this.glowIntensity;

      // Blend subtle crimson flicker on MISS without obstructing notes
      this.tmpColor
        .copy(col)
        .lerp(this.missColor, missAmt * 0.85)
        .multiplyScalar(1.05 + energy * 0.6);
      this.receptorFrameMats[l].color.copy(this.tmpColor);
      this.receptorFrameMats[l].opacity = Math.min(
        1,
        (0.68 + beatEnergy * 0.18 + energy * 0.48 + missAmt * 0.3) * this.glowIntensity
      );

      this.receptorCoreMats[l].color
        .copy(missAmt > 0.2 ? this.missColor : col)
        .lerp(this.whiteColor, missAmt > 0.2 ? 0.25 : 0.62);
      this.receptorCoreMats[l].opacity = Math.min(
        1,
        (0.12 + energy * 0.82 + missAmt * 0.35) * this.glowIntensity
      );

      // Crisp micro scale-kick on receptor pads when pressed or hit
      const padScale = 1.0 + this.laneHitBoost[l] * 0.1 + this.laneAlpha[l] * 0.04;
      this.receptorFrameMeshes[l].scale.set(padScale, padScale, 1);
      this.receptorCoreMeshes[l].scale.set(padScale, padScale, 1);

      const rippleVal = Math.min(1.4, this.laneHitBoost[l] * 1.1 + this.laneAlpha[l] * 0.35);
      if (l === 0) impactVec.x = rippleVal;
      else if (l === 1) impactVec.y = rippleVal;
      else if (l === 2) impactVec.z = rippleVal;
      else impactVec.w = rippleVal;
    }

    // Animate dual shockwave rings & cross-star core flares
    for (const b of this.bursts) {
      if (!b.active) continue;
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

    // Animate pooled InstancedMesh tapered HDR spark streaks (Zero GC)
    let dirtySparks = false;
    for (let i = 0; i < SPARK_POOL_SIZE; i++) {
      if (!this.sparkActive[i]) continue;
      dirtySparks = true;
      this.sparkAge[i] += dt;
      const p = this.sparkAge[i] / this.sparkLife[i];
      if (p >= 1) {
        this.sparkActive[i] = 0;
        this.particleDummy.scale.set(0, 0, 0);
        this.particleDummy.updateMatrix();
        this.sparkMesh.setMatrixAt(i, this.particleDummy.matrix);
        continue;
      }

      // Ballistic arc with gravity & gentle air drag
      this.svy[i] -= 11.8 * dt;
      this.svx[i] *= 0.968;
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
    if (dirtySparks) {
      this.sparkMesh.instanceMatrix.needsUpdate = true;
    }

    // Animate pooled InstancedMesh crystalline diamond shards (Zero GC)
    let dirtyShards = false;
    for (let i = 0; i < SHARD_POOL_SIZE; i++) {
      if (!this.shardActive[i]) continue;
      dirtyShards = true;
      this.shardAge[i] += dt;
      const p = this.shardAge[i] / this.shardLife[i];
      if (p >= 1) {
        this.shardActive[i] = 0;
        this.particleDummy.scale.set(0, 0, 0);
        this.particleDummy.updateMatrix();
        this.shardMesh.setMatrixAt(i, this.particleDummy.matrix);
        continue;
      }

      // Buoyant crystal lift with gentle deceleration and glittering spin
      this.shvy[i] -= 4.6 * dt;
      this.shvx[i] *= 0.96;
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
    if (dirtyShards) {
      this.shardMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private createWetAsphaltTextures(): {
    diffuse: THREE.CanvasTexture;
    roughness: THREE.CanvasTexture;
  } {
    const dCan = document.createElement('canvas');
    dCan.width = 512;
    dCan.height = 512;
    const dCtx = dCan.getContext('2d')!;
    dCtx.fillStyle = '#182030';
    dCtx.fillRect(0, 0, 512, 512);

    // Fine mineral aggregate noise
    for (let i = 0; i < 6500; i++) {
      const v = 20 + Math.floor(Math.random() * 25);
      dCtx.fillStyle = `rgb(${v},${v + 5},${v + 15})`;
      dCtx.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
    }
    // Subtle longitudinal lane tire-wear shading
    for (let l = 0; l < 4; l++) {
      const cx = (l + 0.5) * 128;
      const g = dCtx.createLinearGradient(cx - 52, 0, cx + 52, 0);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.5, 'rgba(255,255,255,0.045)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      dCtx.fillStyle = g;
      dCtx.fillRect(cx - 52, 0, 104, 512);
    }
    // Subtle transverse rhythm beat-grid bars to accentuate perspective speed under steeper camera
    for (const y of [0, 128, 256, 384]) {
      dCtx.fillStyle = y % 256 === 0 ? 'rgba(148,210,255,0.085)' : 'rgba(148,210,255,0.04)';
      dCtx.fillRect(0, y, 512, 3);
    }

    const diffuse = new THREE.CanvasTexture(dCan);
    diffuse.colorSpace = THREE.SRGBColorSpace;
    diffuse.wrapS = diffuse.wrapT = THREE.RepeatWrapping;
    diffuse.repeat.set(1, 16);

    const rCan = document.createElement('canvas');
    rCan.width = 512;
    rCan.height = 512;
    const rCtx = rCan.getContext('2d')!;
    rCtx.fillStyle = '#c4c4c4';
    rCtx.fillRect(0, 0, 512, 512);

    for (let i = 0; i < 42; i++) {
      const px = Math.random() * 512;
      const py = Math.random() * 512;
      const rx = 45 + Math.random() * 90;
      const ry = 90 + Math.random() * 160;
      rCtx.save();
      rCtx.translate(px, py);
      rCtx.scale(1, ry / rx);
      const pg = rCtx.createRadialGradient(0, 0, 8, 0, 0, rx);
      pg.addColorStop(0, 'rgba(130,130,130,0.55)');
      pg.addColorStop(0.55, 'rgba(165,165,165,0.3)');
      pg.addColorStop(1, 'rgba(196,196,196,0)');
      rCtx.fillStyle = pg;
      rCtx.beginPath();
      rCtx.arc(0, 0, rx, 0, Math.PI * 2);
      rCtx.fill();
      rCtx.restore();
    }

    const roughness = new THREE.CanvasTexture(rCan);
    roughness.wrapS = roughness.wrapT = THREE.RepeatWrapping;
    roughness.repeat.set(1, 16);

    return { diffuse, roughness };
  }

  private createVerticalBeamTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    const vg = ctx.createLinearGradient(0, 256, 0, 0);
    vg.addColorStop(0, 'rgba(255,255,255,0.96)');
    vg.addColorStop(0.24, 'rgba(255,255,255,0.6)');
    vg.addColorStop(0.68, 'rgba(255,255,255,0.16)');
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

  private createHorizontalGlowTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createLinearGradient(0, 0, 64, 0);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.5, 'rgba(255,255,255,1)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  }

  /**
   * Prismatic 4-point cross-star lens flare texture for punchy hit bursts.
   */
  private createCrossStarFlareTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 128, 128);

    // Radiant core glow
    const core = ctx.createRadialGradient(64, 64, 2, 64, 64, 58);
    core.addColorStop(0, 'rgba(255,255,255,1)');
    core.addColorStop(0.24, 'rgba(255,255,255,0.68)');
    core.addColorStop(0.6, 'rgba(255,255,255,0.16)');
    core.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, 128, 128);

    // Wide horizontal anamorphic streak
    const hGrad = ctx.createLinearGradient(0, 64, 128, 64);
    hGrad.addColorStop(0, 'rgba(255,255,255,0)');
    hGrad.addColorStop(0.35, 'rgba(255,255,255,0.72)');
    hGrad.addColorStop(0.5, 'rgba(255,255,255,1)');
    hGrad.addColorStop(0.65, 'rgba(255,255,255,0.72)');
    hGrad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = hGrad;
    ctx.fillRect(0, 58, 128, 12);

    // Crisp vertical cross-beam
    const vGrad = ctx.createLinearGradient(64, 0, 64, 128);
    vGrad.addColorStop(0, 'rgba(255,255,255,0)');
    vGrad.addColorStop(0.38, 'rgba(255,255,255,0.65)');
    vGrad.addColorStop(0.5, 'rgba(255,255,255,1)');
    vGrad.addColorStop(0.62, 'rgba(255,255,255,0.65)');
    vGrad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = vGrad;
    ctx.fillRect(59, 6, 10, 116);

    return new THREE.CanvasTexture(c);
  }

  /**
   * Tapered luminous streak texture so spark particles look like sharp arcade energy needles.
   */
  private createSparkStreakTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 32;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 32, 128);

    const g = ctx.createRadialGradient(16, 64, 1, 16, 64, 16);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.45, 'rgba(255,255,255,0.62)');
    g.addColorStop(1, 'rgba(255,255,255,0)');

    ctx.save();
    ctx.translate(16, 64);
    ctx.scale(0.85, 3.8);
    ctx.translate(-16, -64);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(16, 64, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    return new THREE.CanvasTexture(c);
  }

  /**
   * Sharp 4-point crystalline diamond geometry for spinning PERFECT/special hit shards.
   */
  private createDiamondShardGeometry(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    const verts = new Float32Array([
      0.0, 0.16, 0.0,   // top
      -0.09, 0.0, 0.02, // left
      0.0, -0.16, 0.0,  // bottom
      0.09, 0.0, 0.02,  // right
      0.0, 0.0, -0.025, // center back facet
    ]);
    const indices = [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4];
    geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Sharp chamfered rhythm-game receptor frame texture tailored for the steeper Project SEKAI angle.
   */
  private createReceptorFrameTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 160;
    c.height = 72;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 160, 72);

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

    // Subtle luminous pad interior
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    chamferRect(8, 8, 144, 56, 12);
    ctx.fill();

    // Soft outer neon halo stroke
    ctx.strokeStyle = 'rgba(255,255,255,0.52)';
    ctx.lineWidth = 8;
    chamferRect(8, 8, 144, 56, 12);
    ctx.stroke();

    // Razor-sharp inner perimeter
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3.2;
    chamferRect(8, 8, 144, 56, 12);
    ctx.stroke();

    // Inner corner accent ticks for unmistakable arcade rhythm feel
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fillRect(24, 34, 18, 4);
    ctx.fillRect(118, 34, 18, 4);

    return new THREE.CanvasTexture(c);
  }
}
