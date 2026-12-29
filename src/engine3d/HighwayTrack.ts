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
  varying vec2 vUv;

  void main() {
    // Rich neon gradient left-to-right: warm gold -> sakura pink -> electric cyan
    vec3 cGold = vec3(1.0, 0.80, 0.28);
    vec3 cPink = vec3(1.0, 0.42, 0.72);
    vec3 cCyan = vec3(0.24, 0.88, 1.0);

    vec3 grad = mix(cGold, cPink, smoothstep(0.12, 0.52, vUv.x));
    grad = mix(grad, cCyan, smoothstep(0.52, 0.88, vUv.x));

    // Crisp laser-bright center line with soft vertical neon aura falloff
    float distY = abs(vUv.y - 0.5) * 2.0;
    float core = exp(-distY * 7.5);
    float aura = exp(-distY * 2.4) * 0.65;
    float edgeFade = smoothstep(0.0, 0.04, vUv.x) * smoothstep(1.0, 0.96, vUv.x);

    vec3 col = grad * (aura * 1.15 + core * 1.2) + vec3(1.0) * core * 0.85;
    float intensity = (0.95 + uPulse * 0.25) * uGlow;
    float alpha = clamp((core + aura) * edgeFade, 0.0, 1.0);

    gl_FragColor = vec4(col * intensity, alpha);
  }
`;

interface BurstSlot {
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  flare: THREE.Mesh;
  flareMat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  active: boolean;
}

const SPARK_POOL_SIZE = 168;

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

  private laneFloorBeams: THREE.MeshBasicMaterial[] = [];
  private laneVertBeams: THREE.MeshBasicMaterial[] = [];
  private receptorFrameMats: THREE.MeshBasicMaterial[] = [];
  private receptorCoreMats: THREE.MeshBasicMaterial[] = [];
  private judgeLineMat: THREE.ShaderMaterial;

  private bursts: BurstSlot[] = [];
  private lanePressed = [false, false, false, false];
  private laneAlpha = [0, 0, 0, 0];
  private laneHitBoost = [0, 0, 0, 0];
  private laneColor: THREE.Color[] = [
    new THREE.Color('#ffd24d'),
    new THREE.Color('#ffd24d'),
    new THREE.Color('#ffd24d'),
    new THREE.Color('#38e8ff'),
  ];
  private glowIntensity = 0.92;

  // Object-pooled InstancedMesh Hit Burst Sparks (1 Draw Call, Zero GC)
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
  private sparkDummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();

  constructor() {
    const { diffuse, roughness } = this.createWetAsphaltTextures();
    this.asphaltDiffuse = diffuse;
    this.asphaltRoughness = roughness;

    // 1. High-Contrast Dark Textured Asphalt Deck with Subtle Wet Sunset Specular Reflection
    const deckGeo = new THREE.PlaneGeometry(HIGHWAY_WIDTH, HIGHWAY_LENGTH);
    this.deckMat = new THREE.MeshStandardMaterial({
      color: '#1b2233',
      map: this.asphaltDiffuse,
      roughnessMap: this.asphaltRoughness,
      roughness: 0.62,
      metalness: 0.12,
    });
    const deck = new THREE.Mesh(deckGeo, this.deckMat);
    deck.rotation.x = -Math.PI / 2;
    deck.position.set(0, 0.01, -HIGHWAY_LENGTH * 0.5 + HIGHWAY_BEHIND_Z);
    this.group.add(deck);

    // 2. Crisp Thin Lane Divider Strips
    const divGeo = new THREE.PlaneGeometry(0.036, HIGHWAY_LENGTH);
    const divMat = new THREE.MeshBasicMaterial({
      color: '#d8e6f8',
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    for (let i = 1; i < LANE_COUNT; i++) {
      const x = -HIGHWAY_WIDTH * 0.5 + i * LANE_WIDTH;
      const div = new THREE.Mesh(divGeo, divMat);
      div.rotation.x = -Math.PI / 2;
      div.position.set(x, 0.024, -HIGHWAY_LENGTH * 0.5 + HIGHWAY_BEHIND_Z);
      this.group.add(div);
    }

    // 3. Glowing Neon Cyan/White Highway Edge Rails (Dual-layer core + outer soft glow)
    const railCoreGeo = new THREE.BoxGeometry(0.085, 0.075, HIGHWAY_LENGTH);
    const railCoreMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      emissive: new THREE.Color('#67e8f9'),
      emissiveIntensity: 1.9,
      roughness: 0.15,
    });
    const railAuraGeo = new THREE.PlaneGeometry(0.46, HIGHWAY_LENGTH);
    const railAuraMat = new THREE.MeshBasicMaterial({
      map: this.createHorizontalGlowTexture(),
      color: '#38e8ff',
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    for (const side of [-1, 1]) {
      const edgeX = side * (HIGHWAY_WIDTH * 0.5 + 0.045);
      const rail = new THREE.Mesh(railCoreGeo, railCoreMat);
      rail.position.set(edgeX, 0.05, -HIGHWAY_LENGTH * 0.5 + HIGHWAY_BEHIND_Z);
      this.group.add(rail);

      const aura = new THREE.Mesh(railAuraGeo, railAuraMat);
      aura.rotation.x = -Math.PI / 2;
      aura.position.set(edgeX, 0.026, -HIGHWAY_LENGTH * 0.5 + HIGHWAY_BEHIND_Z);
      this.group.add(aura);
    }

    // 4. Per-Lane Press Glow Beams (Floor Track Strip + Vertical Energy Curtain)
    const beamGradTex = this.createVerticalBeamTexture();
    const floorBeamGeo = new THREE.PlaneGeometry(LANE_WIDTH - 0.1, 20);
    const vertBeamGeo = new THREE.PlaneGeometry(LANE_WIDTH * 0.94, 4.4);

    for (let l = 0; l < LANE_COUNT; l++) {
      const initCol = l === 3 ? '#38e8ff' : '#ffd24d';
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
      fMesh.position.set(laneToX(l), 0.032, -9.8);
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
      vMesh.position.set(laneToX(l), 2.22, PERFECT_LINE_Z - 0.05);
      this.laneVertBeams.push(vMat);
      this.group.add(vMesh);
    }

    // 5. Crisp Neon Gradient Judgment Line across all 4 lanes
    const judgeGeo = new THREE.PlaneGeometry(HIGHWAY_WIDTH + 0.7, 0.88);
    this.judgeLineMat = new THREE.ShaderMaterial({
      vertexShader: JUDGE_LINE_VERT,
      fragmentShader: JUDGE_LINE_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      uniforms: {
        uPulse: { value: 0 },
        uGlow: { value: 1.0 },
      },
    });
    const judgeMesh = new THREE.Mesh(judgeGeo, this.judgeLineMat);
    judgeMesh.rotation.x = -Math.PI / 2;
    judgeMesh.position.set(0, 0.044, PERFECT_LINE_Z);
    this.group.add(judgeMesh);

    // 6. 4 Glowing Tactile Receptor Pads right on the Judgment Line
    const recFrameTex = this.createReceptorFrameTexture();
    const recPadGeo = new THREE.PlaneGeometry(LANE_WIDTH - 0.14, 0.64);
    const recCoreGeo = new THREE.PlaneGeometry(LANE_WIDTH - 0.3, 0.36);

    for (let l = 0; l < LANE_COUNT; l++) {
      const accent = l === 3 ? '#38e8ff' : '#ffd24d';

      const frameMat = new THREE.MeshBasicMaterial({
        map: recFrameTex,
        color: accent,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const frameMesh = new THREE.Mesh(recPadGeo, frameMat);
      frameMesh.rotation.x = -Math.PI / 2;
      frameMesh.position.set(laneToX(l), 0.048, PERFECT_LINE_Z);
      this.receptorFrameMats.push(frameMat);
      this.group.add(frameMesh);

      const coreMat = new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.12,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const coreMesh = new THREE.Mesh(recCoreGeo, coreMat);
      coreMesh.rotation.x = -Math.PI / 2;
      coreMesh.position.set(laneToX(l), 0.052, PERFECT_LINE_Z);
      this.receptorCoreMats.push(coreMat);
      this.group.add(coreMesh);
    }

    // 7. Pooled Hit Shockwave Rings & Core Flares
    const ringGeo = new THREE.RingGeometry(0.42, 0.62, 28);
    const flareGeo = new THREE.PlaneGeometry(LANE_WIDTH * 1.15, 0.95);
    const flareTex = this.createHorizontalGlowTexture();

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

      this.group.add(ring, flare);
      this.bursts.push({
        ring,
        ringMat,
        flare,
        flareMat,
        age: 0,
        duration: 0.28,
        active: false,
      });
    }

    // 8. Object-Pooled InstancedMesh Hit Burst Sparks (1 Draw Call, Zero GC)
    const sparkGeo = new THREE.PlaneGeometry(0.095, 0.42);
    const sparkMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.95,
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
  }

  applyBiome(biome: BiomeConfig): void {
    // Keep asphalt reliably dark for crisp note contrast, tinted subtly to harmonize with biome sunset
    this.deckMat.color.set(biome.roadAsphalt);
  }

  setGlowIntensity(intensity: number): void {
    this.glowIntensity = intensity;
    this.judgeLineMat.uniforms.uGlow.value = 0.65 + intensity * 0.45;
  }

  setLanePressed(lane: LaneIndex, pressed: boolean): void {
    this.lanePressed[lane] = pressed;
  }

  clearPressed(): void {
    this.lanePressed.fill(false);
    this.laneHitBoost.fill(0);
  }

  /**
   * Triggers color-matched shockwave ring, receptor flash, lane beam boost, and pooled sparks!
   */
  triggerHitBurst(
    lane: number,
    grade: JudgmentGrade,
    noteKind: NoteVisualKind = 'tap'
  ): void {
    if (grade === 'MISS') return;
    const hex = noteKindToHex(noteKind);
    const x = laneToX(lane);

    // Update lane beam & receptor color to match the hit note's glow
    if (lane >= 0 && lane < LANE_COUNT) {
      this.laneColor[lane].set(hex);
      this.laneHitBoost[lane] = grade === 'PERFECT' ? 1.0 : grade === 'GREAT' ? 0.78 : 0.45;
    }

    // Shockwave ring + luminous core flare
    const slot = this.bursts.find((b) => !b.active) ?? this.bursts[0];
    slot.active = true;
    slot.age = 0;
    slot.duration = grade === 'PERFECT' ? 0.3 : 0.24;

    slot.ring.position.set(x, 0.075, PERFECT_LINE_Z);
    slot.ring.scale.setScalar(0.62);
    slot.ringMat.color.set(hex).multiplyScalar(1.35);
    slot.ringMat.opacity = 0.92 * this.glowIntensity;
    slot.ring.visible = true;

    slot.flare.position.set(x, 0.082, PERFECT_LINE_Z);
    slot.flare.scale.set(0.95, 0.9, 1);
    slot.flareMat.color.set(hex).lerp(new THREE.Color('#ffffff'), 0.45).multiplyScalar(1.55);
    slot.flareMat.opacity = (grade === 'PERFECT' ? 0.95 : 0.65) * this.glowIntensity;
    slot.flare.visible = true;

    // Emit crisp upward & outward sparks matching note color
    const count = grade === 'PERFECT' ? 14 : grade === 'GREAT' ? 9 : 5;
    this.spawnSparks(x, hex, count, grade === 'PERFECT' ? 1.0 : 0.75);
  }

  /**
   * Emits subtle continuous sparks while holding a Hold or gliding a Slide note.
   */
  emitSustainSpark(laneFloat: number, noteKind: NoteVisualKind): void {
    const x = laneToX(laneFloat);
    const hex = noteKindToHex(noteKind);
    const clampedLane = Math.max(0, Math.min(LANE_COUNT - 1, Math.round(laneFloat)));
    this.laneColor[clampedLane].set(hex);
    this.laneHitBoost[clampedLane] = Math.max(this.laneHitBoost[clampedLane], 0.62);
    this.spawnSparks(x, hex, 2, 0.72);
  }

  private spawnSparks(x: number, hex: string, count: number, strength: number): void {
    this.tmpColor.set(hex).lerp(new THREE.Color('#ffffff'), 0.28).multiplyScalar(1.65);

    for (let i = 0; i < count; i++) {
      const idx = this.sparkCursor;
      this.sparkCursor = (this.sparkCursor + 1) % SPARK_POOL_SIZE;

      this.sparkActive[idx] = 1;
      this.sparkAge[idx] = 0;
      this.sparkLife[idx] = 0.24 + Math.random() * 0.24;

      const spread = (Math.random() - 0.5) * 1.1;
      this.sx[idx] = x + spread * 0.55;
      this.sy[idx] = 0.14 + Math.random() * 0.16;
      this.sz[idx] = PERFECT_LINE_Z + (Math.random() - 0.5) * 0.24;

      this.svx[idx] = spread * 3.8 * strength;
      this.svy[idx] = (3.6 + Math.random() * 4.8) * strength;
      this.svz[idx] = (Math.random() - 0.5) * 1.8 - 0.8;
      this.sScale[idx] = (0.75 + Math.random() * 0.75) * strength;

      this.sparkMesh.setColorAt(idx, this.tmpColor);
    }
    if (this.sparkMesh.instanceColor) {
      this.sparkMesh.instanceColor.needsUpdate = true;
    }
  }

  update(dt: number, beatEnergy: number, worldSpeed = 14): void {
    // Scroll wet asphalt texture seamlessly with world speed
    const scrollDelta = worldSpeed * dt * 0.115;
    this.asphaltDiffuse.offset.y += scrollDelta;
    this.asphaltRoughness.offset.y += scrollDelta;

    this.judgeLineMat.uniforms.uPulse.value = beatEnergy;

    // Lane press glow beams & tactile receptor pads
    for (let l = 0; l < LANE_COUNT; l++) {
      const target = this.lanePressed[l] ? 1 : 0;
      this.laneAlpha[l] = THREE.MathUtils.lerp(
        this.laneAlpha[l],
        target,
        Math.min(1, dt * (target > 0 ? 34 : 15))
      );
      this.laneHitBoost[l] = Math.max(0, this.laneHitBoost[l] - dt * 4.2);

      const energy = Math.min(1.25, this.laneAlpha[l] * 0.85 + this.laneHitBoost[l] * 0.95);
      const col = this.laneColor[l];

      this.laneFloorBeams[l].color.copy(col);
      this.laneFloorBeams[l].opacity = energy * 0.42 * this.glowIntensity;

      this.laneVertBeams[l].color.copy(col);
      this.laneVertBeams[l].opacity = energy * 0.34 * this.glowIntensity;

      this.receptorFrameMats[l].color.copy(col).multiplyScalar(1.0 + energy * 0.55);
      this.receptorFrameMats[l].opacity = Math.min(1, (0.62 + beatEnergy * 0.18 + energy * 0.45) * this.glowIntensity);

      this.receptorCoreMats[l].color.copy(col).lerp(new THREE.Color('#ffffff'), 0.6);
      this.receptorCoreMats[l].opacity = Math.min(1, (0.1 + energy * 0.78) * this.glowIntensity);
    }

    // Animate shockwave rings & core flares
    for (const b of this.bursts) {
      if (!b.active) continue;
      b.age += dt;
      const p = b.age / b.duration;
      if (p >= 1) {
        b.active = false;
        b.ring.visible = false;
        b.flare.visible = false;
        continue;
      }
      const easeOut = 1 - (1 - p) * (1 - p);
      b.ring.scale.setScalar(0.62 + easeOut * 1.55);
      b.ringMat.opacity = (1 - p) * 0.9 * this.glowIntensity;

      b.flare.scale.set(0.95 + easeOut * 0.55, 0.9 + easeOut * 0.35, 1);
      b.flareMat.opacity = (1 - p) * (1 - p) * 0.95 * this.glowIntensity;
    }

    // Animate pooled InstancedMesh hit sparks (Zero GC)
    let dirtySparks = false;
    for (let i = 0; i < SPARK_POOL_SIZE; i++) {
      if (!this.sparkActive[i]) continue;
      dirtySparks = true;
      this.sparkAge[i] += dt;
      const p = this.sparkAge[i] / this.sparkLife[i];
      if (p >= 1) {
        this.sparkActive[i] = 0;
        this.sparkDummy.scale.set(0, 0, 0);
        this.sparkDummy.updateMatrix();
        this.sparkMesh.setMatrixAt(i, this.sparkDummy.matrix);
        continue;
      }

      // Ballistic arc with gentle gravity & air drag
      this.svy[i] -= 11.5 * dt;
      this.svx[i] *= 0.97;
      this.sx[i] += this.svx[i] * dt;
      this.sy[i] += this.svy[i] * dt;
      this.sz[i] += this.svz[i] * dt;

      const fade = (1 - p) * this.sScale[i];
      this.sparkDummy.position.set(this.sx[i], Math.max(0.06, this.sy[i]), this.sz[i]);
      // Tilt spark streak along velocity vector
      const tiltZ = -Math.atan2(this.svx[i], Math.max(0.5, this.svy[i]));
      this.sparkDummy.rotation.set(0, 0, tiltZ);
      this.sparkDummy.scale.set(fade * 0.85, fade * (1.25 - p * 0.55), 1);
      this.sparkDummy.updateMatrix();
      this.sparkMesh.setMatrixAt(i, this.sparkDummy.matrix);
    }
    if (dirtySparks) {
      this.sparkMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private createWetAsphaltTextures(): {
    diffuse: THREE.CanvasTexture;
    roughness: THREE.CanvasTexture;
  } {
    // Diffuse dark fine-grain asphalt (high contrast against glowing gold/cyan/pink notes)
    const dCan = document.createElement('canvas');
    dCan.width = 512;
    dCan.height = 512;
    const dCtx = dCan.getContext('2d')!;
    dCtx.fillStyle = '#1b2232';
    dCtx.fillRect(0, 0, 512, 512);

    // Fine mineral aggregate noise
    for (let i = 0; i < 6500; i++) {
      const v = 22 + Math.floor(Math.random() * 26);
      dCtx.fillStyle = `rgb(${v},${v + 5},${v + 14})`;
      dCtx.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
    }
    // Subtle longitudinal lane tire-wear shading
    for (let l = 0; l < 4; l++) {
      const cx = (l + 0.5) * 128;
      const g = dCtx.createLinearGradient(cx - 50, 0, cx + 50, 0);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.5, 'rgba(255,255,255,0.035)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      dCtx.fillStyle = g;
      dCtx.fillRect(cx - 50, 0, 100, 512);
    }

    const diffuse = new THREE.CanvasTexture(dCan);
    diffuse.colorSpace = THREE.SRGBColorSpace;
    diffuse.wrapS = diffuse.wrapT = THREE.RepeatWrapping;
    diffuse.repeat.set(1, 16);

    // Roughness map: subtle silky satin damp variation catching warm golden hour sheen cleanly
    const rCan = document.createElement('canvas');
    rCan.width = 512;
    rCan.height = 512;
    const rCtx = rCan.getContext('2d')!;
    rCtx.fillStyle = '#c8c8c8'; // refined matte asphalt baseline
    rCtx.fillRect(0, 0, 512, 512);

    // Subtle longitudinal satin sheen along the road + gentle damp mist variations
    for (let i = 0; i < 42; i++) {
      const px = Math.random() * 512;
      const py = Math.random() * 512;
      const rx = 45 + Math.random() * 90;
      const ry = 90 + Math.random() * 160;
      rCtx.save();
      rCtx.translate(px, py);
      rCtx.scale(1, ry / rx);
      const pg = rCtx.createRadialGradient(0, 0, 8, 0, 0, rx);
      pg.addColorStop(0, 'rgba(136,136,136,0.52)');
      pg.addColorStop(0.55, 'rgba(168,168,168,0.28)');
      pg.addColorStop(1, 'rgba(200,200,200,0)');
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
    // Fade vertically from bright base (bottom = y=256) to transparent top (y=0)
    const vg = ctx.createLinearGradient(0, 256, 0, 0);
    vg.addColorStop(0, 'rgba(255,255,255,0.95)');
    vg.addColorStop(0.22, 'rgba(255,255,255,0.58)');
    vg.addColorStop(0.65, 'rgba(255,255,255,0.16)');
    vg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, 64, 256);

    // Soft side edge vignette
    ctx.globalCompositeOperation = 'destination-in';
    const hg = ctx.createLinearGradient(0, 0, 64, 0);
    hg.addColorStop(0, 'rgba(255,255,255,0)');
    hg.addColorStop(0.18, 'rgba(255,255,255,1)');
    hg.addColorStop(0.82, 'rgba(255,255,255,1)');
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

  private createReceptorFrameTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 128, 64);

    // Outer neon soft glow rounded rect
    const roundRect = (x: number, y: number, w: number, h: number, r: number) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    };

    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    roundRect(8, 8, 112, 48, 12);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 7;
    roundRect(8, 8, 112, 48, 12);
    ctx.stroke();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    roundRect(8, 8, 112, 48, 12);
    ctx.stroke();

    return new THREE.CanvasTexture(c);
  }
}
