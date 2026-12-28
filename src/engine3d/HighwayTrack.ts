import * as THREE from 'three';
import type { LaneIndex } from '../types/chart';
import type { JudgmentGrade } from '../types/gameplay';

export const LANE_COUNT = 4;
export const LANE_WIDTH = 1.68;
export const HIGHWAY_WIDTH = LANE_COUNT * LANE_WIDTH; // 6.72
export const HIGHWAY_LENGTH = 132;
export const PERFECT_LINE_Z = 0;

export function laneToX(lane: number): number {
  return (lane - 1.5) * LANE_WIDTH;
}

interface BurstEffect {
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  beam: THREE.Mesh;
  beamMat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  active: boolean;
}

export class HighwayTrack {
  readonly group = new THREE.Group();
  private laneHighlights: THREE.MeshBasicMaterial[] = [];
  private receptorMats: THREE.MeshStandardMaterial[] = [];
  private perfectLineMat: THREE.MeshBasicMaterial;
  private bursts: BurstEffect[] = [];
  private lanePressed = [false, false, false, false];
  private laneAlpha = [0, 0, 0, 0];
  private glowIntensity = 0.85;

  constructor() {
    // 1. Sleek Translucent Architectural Highway Deck
    const deckGeo = new THREE.PlaneGeometry(HIGHWAY_WIDTH, HIGHWAY_LENGTH);
    const deckMat = new THREE.MeshStandardMaterial({
      color: '#0e1d2e',
      transparent: true,
      opacity: 0.78,
      roughness: 0.22,
      metalness: 0.15,
    });
    const deck = new THREE.Mesh(deckGeo, deckMat);
    deck.rotation.x = -Math.PI / 2;
    deck.position.set(0, 0.01, -HIGHWAY_LENGTH * 0.5 + 6);
    this.group.add(deck);

    // 2. Subtle Lane Divider Strips + Luminous Outer Rails
    const divGeo = new THREE.PlaneGeometry(0.055, HIGHWAY_LENGTH);
    const divMat = new THREE.MeshBasicMaterial({
      color: '#cbd5e1',
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    });
    for (let i = 1; i < LANE_COUNT; i++) {
      const x = -HIGHWAY_WIDTH * 0.5 + i * LANE_WIDTH;
      const div = new THREE.Mesh(divGeo, divMat);
      div.rotation.x = -Math.PI / 2;
      div.position.set(x, 0.025, -HIGHWAY_LENGTH * 0.5 + 6);
      this.group.add(div);
    }

    const railGeo = new THREE.BoxGeometry(0.14, 0.12, HIGHWAY_LENGTH);
    const railMat = new THREE.MeshStandardMaterial({
      color: '#f8fafc',
      emissive: new THREE.Color('#38bdf8'),
      emissiveIntensity: 0.55,
      roughness: 0.25,
    });
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(railGeo, railMat);
      rail.position.set(side * (HIGHWAY_WIDTH * 0.5 + 0.07), 0.06, -HIGHWAY_LENGTH * 0.5 + 6);
      this.group.add(rail);
    }

    // 3. Per-Lane Touch Feedback Light Strips
    const hlGeo = new THREE.PlaneGeometry(LANE_WIDTH - 0.12, 26);
    for (let l = 0; l < LANE_COUNT; l++) {
      const col = l === 0 || l === 3 ? '#38bdf8' : '#fbbf24';
      const mat = new THREE.MeshBasicMaterial({
        color: col,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(hlGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(laneToX(l), 0.032, -11.5);
      this.laneHighlights.push(mat);
      this.group.add(mesh);
    }

    // 4. Crisp Perfect Judgment Line across all 4 lanes
    const pLineGeo = new THREE.PlaneGeometry(HIGHWAY_WIDTH + 0.26, 0.18);
    this.perfectLineMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.96,
    });
    const pLine = new THREE.Mesh(pLineGeo, this.perfectLineMat);
    pLine.rotation.x = -Math.PI / 2;
    pLine.position.set(0, 0.045, PERFECT_LINE_Z);
    this.group.add(pLine);

    // Subtle glowing aura behind Perfect Line
    const auraGeo = new THREE.PlaneGeometry(HIGHWAY_WIDTH + 0.5, 0.72);
    const auraMat = new THREE.MeshBasicMaterial({
      color: '#7dd3fc',
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const aura = new THREE.Mesh(auraGeo, auraMat);
    aura.rotation.x = -Math.PI / 2;
    aura.position.set(0, 0.036, PERFECT_LINE_Z);
    this.group.add(aura);

    // 5. 4 Tactile Receptor Pads right on the Perfect Line
    const recGeo = new THREE.BoxGeometry(LANE_WIDTH - 0.22, 0.06, 0.44);
    for (let l = 0; l < LANE_COUNT; l++) {
      const accent = l === 0 || l === 3 ? '#38bdf8' : '#f59e0b';
      const rMat = new THREE.MeshStandardMaterial({
        color: '#1e293b',
        emissive: new THREE.Color(accent),
        emissiveIntensity: 0.42,
        roughness: 0.2,
        metalness: 0.4,
      });
      const rec = new THREE.Mesh(recGeo, rMat);
      rec.position.set(laneToX(l), 0.04, PERFECT_LINE_Z);
      this.receptorMats.push(rMat);
      this.group.add(rec);
    }

    // 6. Pooled Hit Burst Effects (Ring + Vertical Light Flare)
    const ringGeo = new THREE.RingGeometry(0.45, 0.68, 24);
    const beamGeo = new THREE.PlaneGeometry(LANE_WIDTH * 0.9, 3.8);
    for (let i = 0; i < 16; i++) {
      const ringMat = new THREE.MeshBasicMaterial({
        color: '#fde047',
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.visible = false;

      const beamMat = new THREE.MeshBasicMaterial({
        color: '#fde047',
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.visible = false;

      this.group.add(ring, beam);
      this.bursts.push({
        ring,
        ringMat,
        beam,
        beamMat,
        age: 0,
        duration: 0.28,
        active: false,
      });
    }
  }

  setGlowIntensity(intensity: number): void {
    this.glowIntensity = intensity;
  }

  setLanePressed(lane: LaneIndex, pressed: boolean): void {
    this.lanePressed[lane] = pressed;
  }

  clearPressed(): void {
    this.lanePressed.fill(false);
  }

  triggerHitBurst(lane: number, grade: JudgmentGrade): void {
    if (grade === 'MISS') return;
    const slot = this.bursts.find((b) => !b.active) ?? this.bursts[0];
    const color =
      grade === 'PERFECT' ? '#fde047' : grade === 'GREAT' ? '#38bdf8' : '#fb923c';
    const x = laneToX(lane);

    slot.active = true;
    slot.age = 0;
    slot.duration = grade === 'PERFECT' ? 0.3 : 0.24;

    slot.ring.position.set(x, 0.08, PERFECT_LINE_Z);
    slot.ring.scale.setScalar(0.65);
    slot.ringMat.color.set(color);
    slot.ringMat.opacity = 0.95 * this.glowIntensity;
    slot.ring.visible = true;

    slot.beam.position.set(x, 1.75, PERFECT_LINE_Z - 0.1);
    slot.beam.scale.set(1, 0.8, 1);
    slot.beamMat.color.set(color);
    slot.beamMat.opacity = (grade === 'PERFECT' ? 0.55 : 0.35) * this.glowIntensity;
    slot.beam.visible = true;
  }

  update(dt: number, beatEnergy: number): void {
    // Lane highlight & receptor pad illumination
    for (let l = 0; l < LANE_COUNT; l++) {
      const target = this.lanePressed[l] ? 1 : 0;
      this.laneAlpha[l] = THREE.MathUtils.lerp(
        this.laneAlpha[l],
        target,
        Math.min(1, dt * (target > 0 ? 32 : 14))
      );
      this.laneHighlights[l].opacity = this.laneAlpha[l] * 0.32 * this.glowIntensity;
      this.receptorMats[l].emissiveIntensity =
        (0.38 + beatEnergy * 0.32 + this.laneAlpha[l] * 1.45) * this.glowIntensity;
    }

    this.perfectLineMat.opacity = 0.88 + beatEnergy * 0.12;

    // Animate active bursts
    for (const b of this.bursts) {
      if (!b.active) continue;
      b.age += dt;
      const p = b.age / b.duration;
      if (p >= 1) {
        b.active = false;
        b.ring.visible = false;
        b.beam.visible = false;
        continue;
      }
      const easeOut = 1 - (1 - p) * (1 - p);
      b.ring.scale.setScalar(0.65 + easeOut * 1.65);
      b.ringMat.opacity = (1 - p) * 0.92 * this.glowIntensity;

      b.beam.scale.set(1 - p * 0.35, 0.8 + easeOut * 0.75, 1);
      b.beamMat.opacity = (1 - p) * 0.48 * this.glowIntensity;
    }
  }
}
