import * as THREE from 'three';
import {
  findSimultaneousNoteIds,
  resolveNoteVisualKind,
  type ChartNote,
  type NoteVisualKind,
  type SlidePoint,
} from '../types/chart';
import { LANE_WIDTH, PERFECT_LINE_Z, laneToX } from './HighwayTrack';

export const NOTE_DIMENSIONS = {
  width: LANE_WIDTH - 0.12, // 1.56 (~93% of lane width, clear inter-lane gap)
  depth: 0.88, // +57% deeper front-to-back for bold readability
  height: 0.22, // solid 3D beveled thickness
  holdRibbonWidth: LANE_WIDTH * 0.78, // 1.31
  slideRibbonHalfWidth: LANE_WIDTH * 0.41, // total width 1.38
} as const;

export interface NoteVisualState {
  status: 'pending' | 'active' | 'done' | 'missed';
  /** For active slides: smooth interpolated current target lane */
  currentGuideLane?: number;
}

export interface HoldRenderBounds {
  headZ: number;
  bodyLen: number;
  bodyVisible: boolean;
  headVisible: boolean;
  headScaleMul: number;
  tailVisible: boolean;
}

/**
 * Computes clipped head/body/tail bounds for golden Hold notes so ribbons never
 * overshoot past PERFECT_LINE_Z when held, nor poke past cullBehindZ when missed.
 */
export function computeHoldRenderBounds(
  headZRaw: number,
  tailZ: number,
  status: NoteVisualState['status'],
  cullBehindZ = 2.2
): HoldRenderBounds {
  const headZ =
    status === 'active'
      ? Math.max(tailZ, Math.min(PERFECT_LINE_Z, headZRaw))
      : Math.max(tailZ, Math.min(cullBehindZ, headZRaw));
  const bodyLen = Math.max(0, headZ - tailZ);
  const headScaleMul =
    headZRaw > 0.65 ? Math.max(0.04, 1 - (headZRaw - 0.65) / Math.max(0.01, cullBehindZ - 0.65)) : 1.0;

  return {
    headZ,
    bodyLen,
    bodyVisible: bodyLen > 0.02,
    headVisible: status !== 'active' && headZRaw <= cullBehindZ,
    headScaleMul,
    tailVisible: tailZ <= cullBehindZ,
  };
}

export interface SlideRenderState {
  clipZ: number;
  ribbonVisible: boolean;
  headVisible: boolean;
  headScaleMul: number;
  tailVisible: boolean;
  guideOrbVisible: boolean;
}

/**
 * Computes exact clipping & visibility state for pink Slide ribbons:
 * - While actively held/slid: clips cleanly at PERFECT_LINE_Z (z = 0) so the pink ribbon
 *   never extends past the judgment line into the bottom of the screen!
 * - While pending/missed: clips cleanly at cullBehindZ and fades out the passed head cap.
 */
export function computeSlideRenderState(
  headZ: number,
  tailZ: number,
  status: NoteVisualState['status'],
  cullBehindZ = 2.2,
  visibleAheadZ = -118
): SlideRenderState {
  const clipZ = status === 'active' ? PERFECT_LINE_Z : cullBehindZ;
  const headScaleMul =
    headZ > 0.65 ? Math.max(0.04, 1 - (headZ - 0.65) / Math.max(0.01, cullBehindZ - 0.65)) : 1.0;

  return {
    clipZ,
    ribbonVisible: tailZ < clipZ - 0.01 && headZ > visibleAheadZ,
    headVisible: status !== 'active' && headZ <= cullBehindZ,
    headScaleMul,
    tailVisible: tailZ <= cullBehindZ,
    guideOrbVisible: status === 'active' && tailZ < PERFECT_LINE_Z + 0.05,
  };
}

interface PreparedNote {
  note: ChartNote;
  visualKind: NoteVisualKind;
  endTimeMs: number;
  x: number;
}

interface SimultaneousBarEntry {
  timeMs: number;
  centerX: number;
  span: number;
  noteIds: string[];
}

interface HoldPoolSlot {
  group: THREE.Group;
  head: THREE.Mesh;
  body: THREE.Mesh;
  tailCap: THREE.Mesh;
  releaseRing: THREE.Mesh;
}

interface SlideVisual {
  group: THREE.Group;
  ribbon: THREE.Mesh;
  head: THREE.Mesh;
  tail: THREE.Mesh;
  guideOrb: THREE.Mesh;
  points: SlidePoint[];
  note: ChartNote;
}

const TAP_INST_CAPACITY = 160;
const SIM_INST_CAPACITY = 80;
const HOLD_POOL_SIZE = 24;

/**
 * High-Performance Instanced 3D Beveled Note Renderer for Horizon Pulse (120–240+ FPS):
 * - All Tap notes, Top Plates, Special Chevron Trails & Simultaneous Bars render via
 *   InstancedMesh pools (max 6 draw calls regardless of stream density)
 * - Reusable Hold slot pool + shared Idle/Active/Missed materials eliminate
 *   per-note allocations AND `material.needsUpdate = true` micro-stutters on Hold/Slide activation
 * - World-space GPU clipping planes cut active pink Slide ribbons cleanly at PERFECT_LINE_Z (z = 0)
 * - Monotonic sliding-window cursor processes only O(visible) notes per frame
 * - Supports live Note Size Scaling (85%..115%) and exposes `hasActiveGlow()` for dynamic bloom
 */
export class NoteRenderer3D {
  readonly group = new THREE.Group();

  private preparedNotes: PreparedNote[] = [];
  private simBars: SimultaneousBarEntry[] = [];
  private slideMap = new Map<string, SlideVisual>();
  private slideList: SlideVisual[] = [];

  // Reusable Hold visual pool (no per-note geometry/material allocation on loadChart)
  private holdPool: HoldPoolSlot[] = [];

  // InstancedMesh pools for Tap notes & Simultaneous connector bars
  private goldTapInst: THREE.InstancedMesh;
  private goldTopInst: THREE.InstancedMesh;
  private specialTapInst: THREE.InstancedMesh;
  private specialTopInst: THREE.InstancedMesh;
  private specialTrailInst: THREE.InstancedMesh;
  private simBarInst: THREE.InstancedMesh;

  // Shared beveled geometries & high-res procedural textures
  private beveledNoteGeo: THREE.ExtrudeGeometry;
  private topPlateGeo: THREE.PlaneGeometry;
  private arrowTrailGeo: THREE.PlaneGeometry;
  private holdRibbonGeo: THREE.PlaneGeometry;
  private releaseRingGeo: THREE.RingGeometry;
  private orbGeo: THREE.SphereGeometry;
  private simBarGeo: THREE.BoxGeometry;

  private goldRibbonTex: THREE.CanvasTexture;
  private pinkRibbonTex: THREE.CanvasTexture;

  // Crisp Phong specular materials (sharp 3D bevel highlights without expensive PBR/IBL overhead)
  private goldTapMat: THREE.MeshPhongMaterial;
  private goldTopMat: THREE.MeshBasicMaterial;

  private specialCyanMat: THREE.MeshPhongMaterial;
  private specialArrowTopMat: THREE.MeshBasicMaterial;
  private specialArrowTrailMat: THREE.MeshBasicMaterial;

  private holdTailMat: THREE.MeshPhongMaterial;
  private slideCapMat: THREE.MeshPhongMaterial;
  private pinkTopMat: THREE.MeshBasicMaterial;
  private orbMat: THREE.MeshBasicMaterial;
  private simBarMat: THREE.MeshBasicMaterial;

  // Shared state materials for Hold & Slide ribbons (zero needsUpdate shader recompiles!)
  private holdIdleMat: THREE.MeshBasicMaterial;
  private holdActiveMat: THREE.MeshBasicMaterial;
  private holdMissedMat: THREE.MeshBasicMaterial;
  private releaseRingMat: THREE.MeshBasicMaterial;

  private slideIdleMat: THREE.MeshBasicMaterial;
  private slideActiveMat: THREE.MeshBasicMaterial;
  private slideMissedMat: THREE.MeshBasicMaterial;

  // World-space clipping planes: keep z <= PERFECT_LINE_Z when active, z <= cullBehindZ when idle/missed
  private activeSlideClipPlane: THREE.Plane;
  private behindClipPlane: THREE.Plane;

  private noteTopY: number;
  private noteScale = 1.0;
  private unitsPerMs = 0.045;
  private visibleAheadZ = -118;
  private cullBehindZ = 2.2;

  // Monotonic sliding-window cursors & frame scratch helpers (zero GC)
  private scanCursor = 0;
  private simCursor = 0;
  private lastSongTimeMs = -Infinity;
  private activeGlow = false;

  private tmpMatrix = new THREE.Matrix4();
  private tmpPos = new THREE.Vector3();
  private tmpScale = new THREE.Vector3();
  private identityQuat = new THREE.Quaternion();
  private flatPlaneQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));

  constructor(maxAnisotropy = 4) {
    const { width: noteW, depth: noteD, height: noteH } = NOTE_DIMENSIONS;
    this.noteTopY = noteH + 0.005;

    this.activeSlideClipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), PERFECT_LINE_Z);
    this.behindClipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), this.cullBehindZ);

    this.beveledNoteGeo = this.createBeveledNoteGeometry(noteW, noteD, noteH);
    this.topPlateGeo = new THREE.PlaneGeometry(noteW * 0.86, noteD * 0.7);
    this.arrowTrailGeo = new THREE.PlaneGeometry(noteW * 0.66, 1.35);
    this.holdRibbonGeo = new THREE.PlaneGeometry(NOTE_DIMENSIONS.holdRibbonWidth, 1);
    this.releaseRingGeo = new THREE.RingGeometry(0.52, 0.72, 28);
    this.orbGeo = new THREE.SphereGeometry(0.38, 16, 12);
    this.simBarGeo = new THREE.BoxGeometry(1, 0.085, 0.16);

    const arrowIconTex = this.createChevronArrowTexture(maxAnisotropy);
    const arrowTrailTex = this.createArrowTrailTexture(maxAnisotropy);
    this.goldRibbonTex = this.createRibbonTexture('#f5c542', '#fff4c4', maxAnisotropy);
    this.pinkRibbonTex = this.createRibbonTexture('#f45b9e', '#ffe0f0', maxAnisotropy);

    // 1. Tap Note — Solid, crisp golden beveled bar (non-blooming idle)
    this.goldTapMat = new THREE.MeshPhongMaterial({
      color: '#f7c948',
      emissive: new THREE.Color('#b4690e'),
      emissiveIntensity: 0.34,
      specular: new THREE.Color('#fff5cc'),
      shininess: 52,
    });
    this.goldTopMat = new THREE.MeshBasicMaterial({
      color: '#fff4c4',
      transparent: true,
      opacity: 0.9,
    });

    // 2. Flick / Special Note — Crisp Electric Cyan + High-Res Directional Chevron Icon
    this.specialCyanMat = new THREE.MeshPhongMaterial({
      color: '#22d3ee',
      emissive: new THREE.Color('#0284c7'),
      emissiveIntensity: 0.38,
      specular: new THREE.Color('#e0fbff'),
      shininess: 58,
    });
    this.specialArrowTopMat = new THREE.MeshBasicMaterial({
      map: arrowIconTex,
      color: '#ffffff',
      transparent: true,
      opacity: 0.98,
      depthWrite: false,
    });
    this.specialArrowTrailMat = new THREE.MeshBasicMaterial({
      map: arrowTrailTex,
      color: '#38e8ff',
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
    });

    // 3. Hold Release Cap & Slide Pink Caps
    this.holdTailMat = new THREE.MeshPhongMaterial({
      color: '#fde070',
      emissive: new THREE.Color('#b45309'),
      emissiveIntensity: 0.34,
      specular: new THREE.Color('#fff8d6'),
      shininess: 48,
    });
    this.slideCapMat = new THREE.MeshPhongMaterial({
      color: '#f45b9e',
      emissive: new THREE.Color('#be185d'),
      emissiveIntensity: 0.36,
      specular: new THREE.Color('#ffe0f2'),
      shininess: 52,
    });
    this.pinkTopMat = new THREE.MeshBasicMaterial({
      color: '#ffe4f2',
      transparent: true,
      opacity: 0.9,
    });
    this.orbMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#ff8ec7').lerp(new THREE.Color('#ffffff'), 0.45).multiplyScalar(1.65),
    });
    this.simBarMat = new THREE.MeshBasicMaterial({
      color: '#f8fafc',
      transparent: true,
      opacity: 0.88,
    });

    // 4. Shared Hold & Slide state materials (swap material reference directly -> 0 shader recompiles)
    this.holdIdleMat = new THREE.MeshBasicMaterial({
      map: this.goldRibbonTex,
      color: '#f5c542',
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      depthWrite: false,
    });
    this.holdActiveMat = new THREE.MeshBasicMaterial({
      map: this.goldRibbonTex,
      color: new THREE.Color('#fff099').multiplyScalar(1.65),
      transparent: true,
      opacity: 0.96,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.holdMissedMat = new THREE.MeshBasicMaterial({
      map: this.goldRibbonTex,
      color: '#64748b',
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      depthWrite: false,
    });
    this.releaseRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#ffe87a').multiplyScalar(1.6),
      transparent: true,
      opacity: 0.96,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.slideIdleMat = new THREE.MeshBasicMaterial({
      map: this.pinkRibbonTex,
      color: '#f45b9e',
      transparent: true,
      opacity: 0.76,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      depthWrite: false,
      clippingPlanes: [this.behindClipPlane],
    });
    this.slideActiveMat = new THREE.MeshBasicMaterial({
      map: this.pinkRibbonTex,
      color: new THREE.Color('#ff99cc').multiplyScalar(1.65),
      transparent: true,
      opacity: 0.96,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      clippingPlanes: [this.activeSlideClipPlane],
    });
    this.slideMissedMat = new THREE.MeshBasicMaterial({
      map: this.pinkRibbonTex,
      color: '#64748b',
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      depthWrite: false,
      clippingPlanes: [this.behindClipPlane],
    });

    // 5. InstancedMesh Pools for Tap Notes & Simultaneous Bars
    const makeInst = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      cap: number
    ): THREE.InstancedMesh => {
      const m = new THREE.InstancedMesh(geo, mat, cap);
      m.frustumCulled = false;
      m.count = 0;
      m.visible = false;
      this.group.add(m);
      return m;
    };

    this.goldTapInst = makeInst(this.beveledNoteGeo, this.goldTapMat, TAP_INST_CAPACITY);
    this.goldTopInst = makeInst(this.topPlateGeo, this.goldTopMat, TAP_INST_CAPACITY);
    this.specialTapInst = makeInst(this.beveledNoteGeo, this.specialCyanMat, TAP_INST_CAPACITY);
    this.specialTopInst = makeInst(this.topPlateGeo, this.specialArrowTopMat, TAP_INST_CAPACITY);
    this.specialTrailInst = makeInst(
      this.arrowTrailGeo,
      this.specialArrowTrailMat,
      TAP_INST_CAPACITY
    );
    this.simBarInst = makeInst(this.simBarGeo, this.simBarMat, SIM_INST_CAPACITY);

    // 6. Pre-allocate Hold visual pool (24 concurrent visible holds)
    for (let i = 0; i < HOLD_POOL_SIZE; i++) {
      const g = new THREE.Group();

      const head = new THREE.Mesh(this.beveledNoteGeo, this.goldTapMat);
      const headTop = new THREE.Mesh(this.topPlateGeo, this.goldTopMat);
      headTop.rotation.x = -Math.PI / 2;
      headTop.position.y = this.noteTopY;
      head.add(headTop);

      const body = new THREE.Mesh(this.holdRibbonGeo, this.holdIdleMat);
      body.rotation.x = -Math.PI / 2;
      body.position.y = 0.065;

      const tailCap = new THREE.Mesh(this.beveledNoteGeo, this.holdTailMat);
      const tailTop = new THREE.Mesh(this.topPlateGeo, this.goldTopMat);
      tailTop.rotation.x = -Math.PI / 2;
      tailTop.position.y = this.noteTopY;
      tailCap.add(tailTop);

      const releaseRing = new THREE.Mesh(this.releaseRingGeo, this.releaseRingMat);
      releaseRing.rotation.x = -Math.PI / 2;
      releaseRing.position.y = 0.18;
      releaseRing.visible = false;

      g.add(body, head, tailCap, releaseRing);
      g.visible = false;
      this.group.add(g);
      this.holdPool.push({ group: g, head, body, tailCap, releaseRing });
    }
  }

  /**
   * Note speed 2..12 maps cleanly to world units per millisecond.
   */
  setNoteSpeed(speed: number): void {
    this.unitsPerMs = 0.014 + speed * 0.0046;
  }

  /**
   * Scales 3D note visual size (0.85 .. 1.15) cleanly without changing lane spacing.
   */
  setNoteScale(scale: number): void {
    this.noteScale = Math.max(0.85, Math.min(1.15, scale));
  }

  /**
   * Returns true if any active Hold or Slide ribbon is currently emitting HDR energy glow.
   */
  hasActiveGlow(): boolean {
    return this.activeGlow;
  }

  clear(): void {
    for (const v of this.slideList) {
      v.ribbon.geometry.dispose();
      this.group.remove(v.group);
    }
    this.slideMap.clear();
    this.slideList = [];

    for (const h of this.holdPool) {
      h.group.visible = false;
    }

    this.goldTapInst.count = 0;
    this.goldTapInst.visible = false;
    this.goldTopInst.count = 0;
    this.goldTopInst.visible = false;
    this.specialTapInst.count = 0;
    this.specialTapInst.visible = false;
    this.specialTopInst.count = 0;
    this.specialTopInst.visible = false;
    this.specialTrailInst.count = 0;
    this.specialTrailInst.visible = false;
    this.simBarInst.count = 0;
    this.simBarInst.visible = false;

    this.preparedNotes = [];
    this.simBars = [];
    this.scanCursor = 0;
    this.simCursor = 0;
    this.lastSongTimeMs = -Infinity;
    this.activeGlow = false;
  }

  loadChart(notes: ChartNote[]): void {
    this.clear();
    const sorted = [...notes].sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
    const simIds = findSimultaneousNoteIds(sorted);

    // 1. Prepare flat note records & build curved slide geometries
    for (let i = 0; i < sorted.length; i++) {
      const n = sorted[i];
      const visualKind = resolveNoteVisualKind(n, simIds.has(n.id), i);
      const endTimeMs =
        n.type === 'hold'
          ? n.endTimeMs ?? n.timeMs + 400
          : n.type === 'slide'
          ? n.points && n.points.length >= 2
            ? n.points[n.points.length - 1].timeMs
            : n.endTimeMs ?? n.timeMs + 500
          : n.timeMs;

      this.preparedNotes.push({
        note: n,
        visualKind,
        endTimeMs,
        x: laneToX(n.lane),
      });

      if (n.type === 'slide') {
        const pts =
          n.points && n.points.length >= 2
            ? [...n.points].sort((a, b) => a.timeMs - b.timeMs)
            : [
                { timeMs: n.timeMs, lane: n.lane },
                { timeMs: n.endTimeMs ?? n.timeMs + 500, lane: n.lane },
              ];

        const g = new THREE.Group();
        const ribbonGeo = this.buildSlideRibbonGeometry(pts, n.timeMs);
        const ribbon = new THREE.Mesh(ribbonGeo, this.slideIdleMat);
        ribbon.position.y = 0.072;

        const head = new THREE.Mesh(this.beveledNoteGeo, this.slideCapMat);
        const headTop = new THREE.Mesh(this.topPlateGeo, this.pinkTopMat);
        headTop.rotation.x = -Math.PI / 2;
        headTop.position.y = this.noteTopY;
        head.add(headTop);
        head.position.set(
          laneToX(pts[0].lane),
          0.045,
          -(pts[0].timeMs - n.timeMs) * this.unitsPerMs
        );

        const lastPt = pts[pts.length - 1];
        const tail = new THREE.Mesh(this.beveledNoteGeo, this.slideCapMat);
        const tailTop = new THREE.Mesh(this.topPlateGeo, this.pinkTopMat);
        tailTop.rotation.x = -Math.PI / 2;
        tailTop.position.y = this.noteTopY;
        tail.add(tailTop);
        tail.position.set(
          laneToX(lastPt.lane),
          0.045,
          -(lastPt.timeMs - n.timeMs) * this.unitsPerMs
        );

        const guideOrb = new THREE.Mesh(this.orbGeo, this.orbMat);
        guideOrb.position.set(laneToX(pts[0].lane), 0.36, PERFECT_LINE_Z);
        guideOrb.visible = false;

        g.add(ribbon, head, tail, guideOrb);
        g.visible = false;
        this.group.add(g);

        const vis: SlideVisual = {
          group: g,
          ribbon,
          head,
          tail,
          guideOrb,
          points: pts,
          note: n,
        };
        this.slideMap.set(n.id, vis);
        this.slideList.push(vis);
      }
    }

    // 2. Simultaneous Horizontal Connector Bars (|tA - tB| <= 1.5ms)
    const groups: ChartNote[][] = [];
    for (let i = 0; i < sorted.length; i++) {
      const n = sorted[i];
      const last = groups[groups.length - 1];
      if (last && Math.abs(last[0].timeMs - n.timeMs) <= 1.5) {
        last.push(n);
      } else {
        groups.push([n]);
      }
    }

    for (let i = 0; i < groups.length; i++) {
      const grp = groups[i];
      if (grp.length < 2) continue;
      let minLane = 3;
      let maxLane = 0;
      for (let j = 0; j < grp.length; j++) {
        if (grp[j].lane < minLane) minLane = grp[j].lane;
        if (grp[j].lane > maxLane) maxLane = grp[j].lane;
      }
      if (minLane === maxLane) continue;

      const xA = laneToX(minLane) - NOTE_DIMENSIONS.width * 0.5;
      const xB = laneToX(maxLane) + NOTE_DIMENSIONS.width * 0.5;
      this.simBars.push({
        timeMs: grp[0].timeMs,
        centerX: (xA + xB) * 0.5,
        span: xB - xA,
        noteIds: grp.map((n) => n.id),
      });
    }
  }

  refreshSpeed(speed: number): void {
    this.setNoteSpeed(speed);
    for (let i = 0; i < this.slideList.length; i++) {
      const vis = this.slideList[i];
      vis.ribbon.geometry.dispose();
      vis.ribbon.geometry = this.buildSlideRibbonGeometry(vis.points, vis.note.timeMs);
      const lastPt = vis.points[vis.points.length - 1];
      vis.tail.position.set(
        laneToX(lastPt.lane),
        0.045,
        -(lastPt.timeMs - vis.note.timeMs) * this.unitsPerMs
      );
    }
  }

  update(songTimeMs: number, states: Map<string, NoteVisualState>): void {
    // Reset monotonic cursors if time jumped backwards (restart / seek)
    if (songTimeMs < this.lastSongTimeMs - 50) {
      this.scanCursor = 0;
      this.simCursor = 0;
    }
    this.lastSongTimeMs = songTimeMs;

    const upms = this.unitsPerMs;
    const aheadMs = Math.abs(this.visibleAheadZ) / upms;
    const behindMs = this.cullBehindZ / upms;
    const ns = this.noteScale;

    let goldCount = 0;
    let specialCount = 0;
    let holdUsed = 0;
    let anyActiveGlow = false;

    // Hide all slide visuals first (only visible slides are enabled in the O(visible) loop)
    for (let i = 0; i < this.slideList.length; i++) {
      this.slideList[i].group.visible = false;
    }

    // Advance scanCursor past notes whose tail is completely behind the camera or already done
    const list = this.preparedNotes;
    const len = list.length;
    while (this.scanCursor < len) {
      const entry = list[this.scanCursor];
      const st = states.get(entry.note.id);
      if (st?.status === 'done' || songTimeMs - entry.endTimeMs > behindMs) {
        this.scanCursor++;
      } else {
        break;
      }
    }

    // Iterate strictly over notes in the visible time window!
    for (let i = this.scanCursor; i < len; i++) {
      const entry = list[i];
      const n = entry.note;

      // Because preparedNotes is sorted by timeMs, once start time exceeds horizon we can stop!
      if (n.timeMs - songTimeMs > aheadMs) {
        break;
      }

      const st = states.get(n.id);
      const status = st?.status ?? 'pending';
      if (status === 'done') continue;

      if (n.type === 'tap') {
        const z = PERFECT_LINE_Z - (n.timeMs - songTimeMs) * upms;
        if (z < this.visibleAheadZ || z > this.cullBehindZ) continue;

        const shrink =
          z > 0.65 ? Math.max(0.04, 1 - (z - 0.65) / (this.cullBehindZ - 0.65)) : 1.0;
        const sc = shrink * ns;
        const x = entry.x;

        if (entry.visualKind === 'special') {
          if (specialCount < TAP_INST_CAPACITY) {
            this.tmpPos.set(x, 0.045, z);
            this.tmpScale.set(sc, sc, sc);
            this.tmpMatrix.compose(this.tmpPos, this.identityQuat, this.tmpScale);
            this.specialTapInst.setMatrixAt(specialCount, this.tmpMatrix);

            this.tmpPos.set(x, 0.045 + this.noteTopY * sc, z);
            this.tmpScale.set(sc, sc, 1);
            this.tmpMatrix.compose(this.tmpPos, this.flatPlaneQuat, this.tmpScale);
            this.specialTopInst.setMatrixAt(specialCount, this.tmpMatrix);

            this.tmpPos.set(x, 0.045 + 0.025 * sc, z - 1.05 * sc);
            this.tmpMatrix.compose(this.tmpPos, this.flatPlaneQuat, this.tmpScale);
            this.specialTrailInst.setMatrixAt(specialCount, this.tmpMatrix);

            specialCount++;
          }
        } else {
          if (goldCount < TAP_INST_CAPACITY) {
            this.tmpPos.set(x, 0.045, z);
            this.tmpScale.set(sc, sc, sc);
            this.tmpMatrix.compose(this.tmpPos, this.identityQuat, this.tmpScale);
            this.goldTapInst.setMatrixAt(goldCount, this.tmpMatrix);

            this.tmpPos.set(x, 0.045 + this.noteTopY * sc, z);
            this.tmpScale.set(sc, sc, 1);
            this.tmpMatrix.compose(this.tmpPos, this.flatPlaneQuat, this.tmpScale);
            this.goldTopInst.setMatrixAt(goldCount, this.tmpMatrix);

            goldCount++;
          }
        }
      } else if (n.type === 'hold') {
        const headZRaw = PERFECT_LINE_Z - (n.timeMs - songTimeMs) * upms;
        const tailZ = PERFECT_LINE_Z - (entry.endTimeMs - songTimeMs) * upms;
        if (tailZ > this.cullBehindZ || headZRaw < this.visibleAheadZ) continue;
        if (holdUsed >= HOLD_POOL_SIZE) continue;

        const slot = this.holdPool[holdUsed++];
        slot.group.visible = true;

        const x = entry.x;
        const bounds = computeHoldRenderBounds(headZRaw, tailZ, status, this.cullBehindZ);

        slot.head.position.set(x, 0.045, headZRaw);
        slot.head.scale.setScalar(ns * bounds.headScaleMul);
        slot.head.visible = bounds.headVisible;

        slot.body.visible = bounds.bodyVisible;
        if (bounds.bodyVisible) {
          slot.body.position.set(x, 0.065, (bounds.headZ + tailZ) * 0.5);
          slot.body.scale.set(ns, bounds.bodyLen, 1);
        }

        if (status === 'active') {
          anyActiveGlow = true;
          if (slot.body.material !== this.holdActiveMat) {
            slot.body.material = this.holdActiveMat;
          }
        } else if (status === 'missed') {
          if (slot.body.material !== this.holdMissedMat) {
            slot.body.material = this.holdMissedMat;
          }
        } else {
          if (slot.body.material !== this.holdIdleMat) {
            slot.body.material = this.holdIdleMat;
          }
        }

        slot.tailCap.position.set(x, 0.045, tailZ);
        slot.tailCap.scale.setScalar(ns);
        slot.tailCap.visible = bounds.tailVisible;

        const msToRelease = entry.endTimeMs - songTimeMs;
        if (status === 'active' && msToRelease < 450 && msToRelease > -180 && bounds.tailVisible) {
          slot.releaseRing.position.set(x, 0.18, tailZ);
          slot.releaseRing.visible = true;
          const t = Math.max(0, Math.min(1, msToRelease / 450));
          slot.releaseRing.scale.setScalar((0.85 + t * 1.15) * ns);
        } else {
          slot.releaseRing.visible = false;
        }
      } else if (n.type === 'slide') {
        const vis = this.slideMap.get(n.id);
        if (!vis) continue;
        const headZ = PERFECT_LINE_Z - (n.timeMs - songTimeMs) * upms;
        const tailZ = PERFECT_LINE_Z - (entry.endTimeMs - songTimeMs) * upms;
        if (tailZ > this.cullBehindZ || headZ < this.visibleAheadZ) continue;

        const slideState = computeSlideRenderState(
          headZ,
          tailZ,
          status,
          this.cullBehindZ,
          this.visibleAheadZ
        );

        vis.group.visible = true;
        vis.group.position.z = headZ;
        vis.ribbon.visible = slideState.ribbonVisible;
        vis.head.scale.setScalar(ns * slideState.headScaleMul);
        vis.tail.scale.setScalar(ns);
        vis.head.visible = slideState.headVisible;
        vis.tail.visible = slideState.tailVisible;

        if (status === 'active') {
          anyActiveGlow = true;
          if (vis.ribbon.material !== this.slideActiveMat) {
            vis.ribbon.material = this.slideActiveMat;
          }
        } else if (status === 'missed') {
          if (vis.ribbon.material !== this.slideMissedMat) {
            vis.ribbon.material = this.slideMissedMat;
          }
        } else {
          if (vis.ribbon.material !== this.slideIdleMat) {
            vis.ribbon.material = this.slideIdleMat;
          }
        }

        if (slideState.guideOrbVisible && st?.currentGuideLane !== undefined) {
          vis.guideOrb.visible = true;
          vis.guideOrb.position.set(laneToX(st.currentGuideLane), 0.36, PERFECT_LINE_Z - headZ);
          const orbPulse = (1.0 + Math.sin(songTimeMs * 0.024) * 0.16) * ns;
          vis.guideOrb.scale.setScalar(orbPulse);
        } else {
          vis.guideOrb.visible = false;
        }
      }
    }

    // Hide unused Hold pool slots
    for (let i = holdUsed; i < HOLD_POOL_SIZE; i++) {
      this.holdPool[i].group.visible = false;
    }

    // Commit tap InstancedMesh counts & GPU uploads (only when > 0)
    this.goldTapInst.count = goldCount;
    this.goldTapInst.visible = goldCount > 0;
    this.goldTopInst.count = goldCount;
    this.goldTopInst.visible = goldCount > 0;
    if (goldCount > 0) {
      this.goldTapInst.instanceMatrix.needsUpdate = true;
      this.goldTopInst.instanceMatrix.needsUpdate = true;
    }

    this.specialTapInst.count = specialCount;
    this.specialTapInst.visible = specialCount > 0;
    this.specialTopInst.count = specialCount;
    this.specialTopInst.visible = specialCount > 0;
    this.specialTrailInst.count = specialCount;
    this.specialTrailInst.visible = specialCount > 0;
    if (specialCount > 0) {
      this.specialTapInst.instanceMatrix.needsUpdate = true;
      this.specialTopInst.instanceMatrix.needsUpdate = true;
      this.specialTrailInst.instanceMatrix.needsUpdate = true;
    }

    // Update simultaneous horizontal connector bars via InstancedMesh + monotonic cursor
    let simCount = 0;
    const simLen = this.simBars.length;
    while (this.simCursor < simLen && songTimeMs - this.simBars[this.simCursor].timeMs > behindMs) {
      this.simCursor++;
    }
    for (let i = this.simCursor; i < simLen; i++) {
      const sb = this.simBars[i];
      if (sb.timeMs - songTimeMs > aheadMs) break;

      let anyPending = false;
      for (let j = 0; j < sb.noteIds.length; j++) {
        const st = states.get(sb.noteIds[j])?.status ?? 'pending';
        if (st === 'pending') {
          anyPending = true;
          break;
        }
      }
      if (!anyPending) continue;

      const z = PERFECT_LINE_Z - (sb.timeMs - songTimeMs) * upms;
      if (z < this.visibleAheadZ || z > this.cullBehindZ) continue;
      if (simCount < SIM_INST_CAPACITY) {
        this.tmpPos.set(sb.centerX, 0.145 * ns, z);
        this.tmpScale.set(sb.span, ns, ns);
        this.tmpMatrix.compose(this.tmpPos, this.identityQuat, this.tmpScale);
        this.simBarInst.setMatrixAt(simCount++, this.tmpMatrix);
      }
    }
    this.simBarInst.count = simCount;
    this.simBarInst.visible = simCount > 0;
    if (simCount > 0) {
      this.simBarInst.instanceMatrix.needsUpdate = true;
    }

    this.activeGlow = anyActiveGlow;
  }

  /**
   * Creates a wide, bold, smoothly beveled rounded-rectangle 3D note geometry sitting flush at y = 0..h.
   * Optimized tessellation (bevelSegments: 2, curveSegments: 4) saves ~45% triangles with identical crisp bevels.
   */
  private createBeveledNoteGeometry(w: number, d: number, h: number): THREE.ExtrudeGeometry {
    const bevelSize = 0.055;
    const bevelThickness = 0.055;
    const extrudeDepth = Math.max(0.04, h - bevelThickness * 2);
    const hw = w * 0.5 - bevelSize;
    const hd = d * 0.5 - bevelSize;
    const r = 0.11;

    const shape = new THREE.Shape();
    shape.moveTo(-hw + r, -hd);
    shape.lineTo(hw - r, -hd);
    shape.quadraticCurveTo(hw, -hd, hw, -hd + r);
    shape.lineTo(hw, hd - r);
    shape.quadraticCurveTo(hw, hd, hw - r, hd);
    shape.lineTo(-hw + r, hd);
    shape.quadraticCurveTo(-hw, hd, -hw, hd - r);
    shape.lineTo(-hw, -hd + r);
    shape.quadraticCurveTo(-hw, -hd, -hw + r, -hd);

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: extrudeDepth,
      bevelEnabled: true,
      bevelThickness,
      bevelSize,
      bevelSegments: 2,
      curveSegments: 4,
    });
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, bevelThickness, 0);
    geo.computeVertexNormals();
    return geo;
  }

  private buildSlideRibbonGeometry(points: SlidePoint[], startTimeMs: number): THREE.BufferGeometry {
    const halfWidth = NOTE_DIMENSIONS.slideRibbonHalfWidth;
    const samplesPerSeg = 14;
    const vertices: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    let rowIdx = 0;
    const totalSegs = Math.max(1, points.length - 1);
    for (let s = 0; s < totalSegs; s++) {
      const p0 = points[s];
      const p1 = points[s + 1];
      const x0 = laneToX(p0.lane);
      const x1 = laneToX(p1.lane);
      const z0 = -(p0.timeMs - startTimeMs) * this.unitsPerMs;
      const z1 = -(p1.timeMs - startTimeMs) * this.unitsPerMs;

      const startStep = s === 0 ? 0 : 1;
      for (let i = startStep; i <= samplesPerSeg; i++) {
        const t = i / samplesPerSeg;
        const ease = t * t * (3 - 2 * t);
        const cx = x0 + (x1 - x0) * ease;
        const cz = z0 + (z1 - z0) * t;
        const vCoord = (s + t) / totalSegs;

        vertices.push(cx - halfWidth, 0, cz);
        vertices.push(cx + halfWidth, 0, cz);
        uvs.push(0, vCoord);
        uvs.push(1, vCoord);

        if (rowIdx > 0) {
          const prev = (rowIdx - 1) * 2;
          const curr = rowIdx * 2;
          indices.push(prev, prev + 1, curr);
          indices.push(prev + 1, curr + 1, curr);
        }
        rowIdx++;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createChevronArrowTexture(maxAnisotropy: number): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 512, 256);

    ctx.strokeStyle = 'rgba(224,250,255,0.72)';
    ctx.lineWidth = 10;
    ctx.strokeRect(18, 18, 476, 220);

    ctx.strokeStyle = '#ffffff';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 24;

    const drawChevron = (cy: number) => {
      ctx.beginPath();
      ctx.moveTo(168, cy + 40);
      ctx.lineTo(256, cy - 32);
      ctx.lineTo(344, cy + 40);
      ctx.stroke();
    };
    drawChevron(92);
    drawChevron(156);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAnisotropy;
    return tex;
  }

  private createArrowTrailTexture(maxAnisotropy: number): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 512;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 256, 512);

    const bg = ctx.createLinearGradient(0, 512, 0, 0);
    bg.addColorStop(0, 'rgba(56,232,255,0.58)');
    bg.addColorStop(0.55, 'rgba(56,232,255,0.16)');
    bg.addColorStop(1, 'rgba(56,232,255,0)');
    ctx.fillStyle = bg;
    ctx.fillRect(28, 0, 200, 512);

    ctx.strokeStyle = 'rgba(230,252,255,0.86)';
    ctx.lineWidth = 14;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const cy of [368, 256]) {
      ctx.beginPath();
      ctx.moveTo(68, cy + 32);
      ctx.lineTo(128, cy - 28);
      ctx.lineTo(188, cy + 32);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAnisotropy;
    return tex;
  }

  private createRibbonTexture(
    coreColor: string,
    edgeColor: string,
    maxAnisotropy: number
  ): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createLinearGradient(0, 0, 256, 0);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.05, edgeColor);
    g.addColorStop(0.14, coreColor);
    g.addColorStop(0.5, 'rgba(255,255,255,0.44)');
    g.addColorStop(0.86, coreColor);
    g.addColorStop(0.95, edgeColor);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 64);

    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fillRect(14, 0, 10, 64);
    ctx.fillRect(232, 0, 10, 64);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAnisotropy;
    return tex;
  }
}

/**
 * Evaluates the exact expected fractional lane (0..3) of a slide note at `timeMs`,
 * matching the Hermite S-curve rendered in 3D!
 */
export function evaluateSlideLane(points: SlidePoint[], timeMs: number): number {
  if (points.length === 0) return 0;
  if (timeMs <= points[0].timeMs) return points[0].lane;
  const last = points[points.length - 1];
  if (timeMs >= last.timeMs) return last.lane;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (timeMs >= a.timeMs && timeMs <= b.timeMs) {
      const span = Math.max(1, b.timeMs - a.timeMs);
      const t = (timeMs - a.timeMs) / span;
      const ease = t * t * (3 - 2 * t);
      return a.lane + (b.lane - a.lane) * ease;
    }
  }
  return last.lane;
}
