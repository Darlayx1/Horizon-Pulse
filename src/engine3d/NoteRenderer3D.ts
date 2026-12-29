import * as THREE from 'three';
import {
  findSimultaneousNoteIds,
  resolveNoteVisualKind,
  type ChartNote,
  type SlidePoint,
} from '../types/chart';
import { LANE_WIDTH, PERFECT_LINE_Z, laneToX } from './HighwayTrack';

export const NOTE_DIMENSIONS = {
  width: LANE_WIDTH - 0.12,            // 1.56 (~93% of lane width, clear inter-lane gap)
  depth: 0.88,                         // +57% deeper front-to-back for bold readability
  height: 0.22,                        // solid 3D beveled thickness
  holdRibbonWidth: LANE_WIDTH * 0.78,  // 1.31
  slideRibbonHalfWidth: LANE_WIDTH * 0.41, // total width 1.38
} as const;

export interface NoteVisualState {
  status: 'pending' | 'active' | 'done' | 'missed';
  /** For active slides: smooth interpolated current target lane */
  currentGuideLane?: number;
}

interface SimultaneousBarEntry {
  timeMs: number;
  minLane: number;
  maxLane: number;
  noteIds: string[];
  mesh: THREE.Mesh;
}

interface TapVisual {
  group: THREE.Group;
}

interface HoldVisual {
  group: THREE.Group;
  head: THREE.Mesh;
  body: THREE.Mesh;
  bodyMat: THREE.MeshBasicMaterial;
  tailCap: THREE.Mesh;
  releaseRing: THREE.Mesh;
  releaseRingMat: THREE.MeshBasicMaterial;
  isAdditive: boolean;
}

interface SlideVisual {
  group: THREE.Group;
  ribbon: THREE.Mesh;
  ribbonMat: THREE.MeshBasicMaterial;
  head: THREE.Mesh;
  tail: THREE.Mesh;
  guideOrb: THREE.Mesh;
  points: SlidePoint[];
  isAdditive: boolean;
}

/**
 * Wide, Crisp, High-Contrast 3D Beveled Note Renderer for Horizon Pulse:
 * - Idle notes are solid, wide, and razor-sharp without hazy bloom or asphalt under-glow.
 * - Active interactions (holding a Hold ribbon or gliding a Slide ribbon) transition
 *   dynamically into vivid HDR energy glow + release rings + glowing guide orbs.
 */
export class NoteRenderer3D {
  readonly group = new THREE.Group();

  private notes: ChartNote[] = [];
  private tapMap = new Map<string, TapVisual>();
  private holdMap = new Map<string, HoldVisual>();
  private slideMap = new Map<string, SlideVisual>();
  private simBars: SimultaneousBarEntry[] = [];

  // Shared beveled geometries & high-res procedural textures
  private beveledNoteGeo: THREE.ExtrudeGeometry;
  private topPlateGeo: THREE.PlaneGeometry;
  private arrowTrailGeo: THREE.PlaneGeometry;
  private releaseRingGeo: THREE.RingGeometry;
  private orbGeo: THREE.SphereGeometry;
  private simBarGeo: THREE.BoxGeometry;

  private goldRibbonTex: THREE.CanvasTexture;
  private pinkRibbonTex: THREE.CanvasTexture;

  // Crisp non-blooming idle materials (emissive well below bloom threshold 1.22)
  private goldTapMat: THREE.MeshStandardMaterial;
  private goldTopMat: THREE.MeshBasicMaterial;

  private specialCyanMat: THREE.MeshStandardMaterial;
  private specialArrowTopMat: THREE.MeshBasicMaterial;
  private specialArrowTrailMat: THREE.MeshBasicMaterial;

  private holdTailMat: THREE.MeshStandardMaterial;
  private slideCapMat: THREE.MeshStandardMaterial;
  private pinkTopMat: THREE.MeshBasicMaterial;
  private orbMat: THREE.MeshBasicMaterial;
  private simBarMat: THREE.MeshBasicMaterial;

  private noteTopY: number;
  private unitsPerMs = 0.045;
  private visibleAheadZ = -118;
  private cullBehindZ = 2.2;

  constructor(maxAnisotropy = 4) {
    const { width: noteW, depth: noteD, height: noteH } = NOTE_DIMENSIONS;
    this.noteTopY = noteH + 0.005;

    this.beveledNoteGeo = this.createBeveledNoteGeometry(noteW, noteD, noteH);
    this.topPlateGeo = new THREE.PlaneGeometry(noteW * 0.86, noteD * 0.7);
    this.arrowTrailGeo = new THREE.PlaneGeometry(noteW * 0.66, 1.35);
    this.releaseRingGeo = new THREE.RingGeometry(0.52, 0.72, 32);
    this.orbGeo = new THREE.SphereGeometry(0.38, 20, 14);
    this.simBarGeo = new THREE.BoxGeometry(1, 0.085, 0.16);

    const arrowIconTex = this.createChevronArrowTexture(maxAnisotropy);
    const arrowTrailTex = this.createArrowTrailTexture(maxAnisotropy);
    this.goldRibbonTex = this.createRibbonTexture('#f5c542', '#fff4c4', maxAnisotropy);
    this.pinkRibbonTex = this.createRibbonTexture('#f45b9e', '#ffe0f0', maxAnisotropy);

    // 1. Tap Note — Solid, crisp golden beveled bar (non-blooming idle)
    this.goldTapMat = new THREE.MeshStandardMaterial({
      color: '#f7c948',
      emissive: new THREE.Color('#b4690e'),
      emissiveIntensity: 0.26,
      roughness: 0.34,
      metalness: 0.18,
    });
    this.goldTopMat = new THREE.MeshBasicMaterial({
      color: '#fff4c4',
      transparent: true,
      opacity: 0.9,
    });

    // 2. Flick / Special Note — Crisp Electric Cyan + High-Res Directional Chevron Icon
    this.specialCyanMat = new THREE.MeshStandardMaterial({
      color: '#22d3ee',
      emissive: new THREE.Color('#0284c7'),
      emissiveIntensity: 0.3,
      roughness: 0.32,
      metalness: 0.18,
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

    // 3. Hold Release Cap & Slide Pink Caps (crisp & solid idle)
    this.holdTailMat = new THREE.MeshStandardMaterial({
      color: '#fde070',
      emissive: new THREE.Color('#b45309'),
      emissiveIntensity: 0.26,
      roughness: 0.34,
      metalness: 0.16,
    });
    this.slideCapMat = new THREE.MeshStandardMaterial({
      color: '#f45b9e',
      emissive: new THREE.Color('#be185d'),
      emissiveIntensity: 0.28,
      roughness: 0.34,
      metalness: 0.16,
    });
    this.pinkTopMat = new THREE.MeshBasicMaterial({
      color: '#ffe4f2',
      transparent: true,
      opacity: 0.9,
    });
    // Interaction-only HDR guide orb (only visible while actively sliding)
    this.orbMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#ff8ec7').lerp(new THREE.Color('#ffffff'), 0.45).multiplyScalar(1.65),
    });
    this.simBarMat = new THREE.MeshBasicMaterial({
      color: '#f8fafc',
      transparent: true,
      opacity: 0.88,
    });
  }

  /**
   * Note speed 1..12 maps cleanly to world units per millisecond.
   */
  setNoteSpeed(speed: number): void {
    this.unitsPerMs = 0.014 + speed * 0.0046;
  }

  clear(): void {
    for (const v of this.tapMap.values()) this.group.remove(v.group);
    for (const v of this.holdMap.values()) {
      v.body.geometry.dispose();
      v.bodyMat.dispose();
      v.releaseRingMat.dispose();
      this.group.remove(v.group);
    }
    for (const v of this.slideMap.values()) {
      v.ribbon.geometry.dispose();
      v.ribbonMat.dispose();
      this.group.remove(v.group);
    }
    for (const sb of this.simBars) {
      this.group.remove(sb.mesh);
    }
    this.tapMap.clear();
    this.holdMap.clear();
    this.slideMap.clear();
    this.simBars = [];
    this.notes = [];
  }

  loadChart(notes: ChartNote[]): void {
    this.clear();
    this.notes = [...notes].sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
    const simIds = findSimultaneousNoteIds(this.notes);

    // 1. Build wide 3D beveled meshes for each note
    for (let i = 0; i < this.notes.length; i++) {
      const n = this.notes[i];
      const visualKind = resolveNoteVisualKind(n, simIds.has(n.id), i);

      if (n.type === 'tap') {
        const g = new THREE.Group();
        const isSpecial = visualKind === 'special';

        const body = new THREE.Mesh(
          this.beveledNoteGeo,
          isSpecial ? this.specialCyanMat : this.goldTapMat
        );
        g.add(body);

        const topPlate = new THREE.Mesh(
          this.topPlateGeo,
          isSpecial ? this.specialArrowTopMat : this.goldTopMat
        );
        topPlate.rotation.x = -Math.PI / 2;
        topPlate.position.y = this.noteTopY;
        g.add(topPlate);

        // Special/Flick notes carry a clean directional chevron wake behind them
        if (isSpecial) {
          const trail = new THREE.Mesh(this.arrowTrailGeo, this.specialArrowTrailMat);
          trail.rotation.x = -Math.PI / 2;
          trail.position.set(0, 0.025, -1.05);
          g.add(trail);
        }

        g.position.set(laneToX(n.lane), 0.045, -999);
        g.visible = false;
        this.group.add(g);
        this.tapMap.set(n.id, { group: g });
      } else if (n.type === 'hold') {
        const g = new THREE.Group();

        const head = new THREE.Mesh(this.beveledNoteGeo, this.goldTapMat);
        const headTop = new THREE.Mesh(this.topPlateGeo, this.goldTopMat);
        headTop.rotation.x = -Math.PI / 2;
        headTop.position.y = this.noteTopY;
        head.add(headTop);

        // Clean wide Gold Ribbon (NormalBlending idle; switches to HDR Additive glow while actively held)
        const bodyGeo = new THREE.PlaneGeometry(NOTE_DIMENSIONS.holdRibbonWidth, 1);
        const bodyMat = new THREE.MeshBasicMaterial({
          map: this.goldRibbonTex,
          color: '#f5c542',
          transparent: true,
          opacity: 0.72,
          side: THREE.DoubleSide,
          blending: THREE.NormalBlending,
          depthWrite: false,
        });
        const body = new THREE.Mesh(bodyGeo, bodyMat);
        body.rotation.x = -Math.PI / 2;
        body.position.y = 0.065;

        const tailCap = new THREE.Mesh(this.beveledNoteGeo, this.holdTailMat);
        const tailTop = new THREE.Mesh(this.topPlateGeo, this.goldTopMat);
        tailTop.rotation.x = -Math.PI / 2;
        tailTop.position.y = this.noteTopY;
        tailCap.add(tailTop);

        // Interaction-only HDR shrinking precision ring around the Release Cap
        const releaseRingMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color('#ffe87a').multiplyScalar(1.6),
          transparent: true,
          opacity: 0.92,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const releaseRing = new THREE.Mesh(this.releaseRingGeo, releaseRingMat);
        releaseRing.rotation.x = -Math.PI / 2;
        releaseRing.position.y = 0.18;

        g.add(body, head, tailCap, releaseRing);
        g.visible = false;
        this.group.add(g);
        this.holdMap.set(n.id, {
          group: g,
          head,
          body,
          bodyMat,
          tailCap,
          releaseRing,
          releaseRingMat,
          isAdditive: false,
        });
      } else if (n.type === 'slide') {
        const pts =
          n.points && n.points.length >= 2
            ? n.points
            : [
                { timeMs: n.timeMs, lane: n.lane },
                { timeMs: n.endTimeMs ?? n.timeMs + 500, lane: n.lane },
              ];

        const g = new THREE.Group();
        // Clean wide Pink Ribbon (NormalBlending idle; switches to HDR Additive glow while actively gliding)
        const ribbonMat = new THREE.MeshBasicMaterial({
          map: this.pinkRibbonTex,
          color: '#f45b9e',
          transparent: true,
          opacity: 0.76,
          side: THREE.DoubleSide,
          blending: THREE.NormalBlending,
          depthWrite: false,
        });
        const ribbonGeo = this.buildSlideRibbonGeometry(pts, n.timeMs);
        const ribbon = new THREE.Mesh(ribbonGeo, ribbonMat);
        ribbon.position.y = 0.072;

        const head = new THREE.Mesh(this.beveledNoteGeo, this.slideCapMat);
        const headTop = new THREE.Mesh(this.topPlateGeo, this.pinkTopMat);
        headTop.rotation.x = -Math.PI / 2;
        headTop.position.y = this.noteTopY;
        head.add(headTop);
        head.position.set(laneToX(pts[0].lane), 0.045, 0);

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
        this.slideMap.set(n.id, {
          group: g,
          ribbon,
          ribbonMat,
          head,
          tail,
          guideOrb,
          points: pts,
          isAdditive: false,
        });
      }
    }

    // 2. Simultaneous Horizontal Connector Bars (|tA - tB| <= 1.5ms)
    const groups: ChartNote[][] = [];
    for (const n of this.notes) {
      const last = groups[groups.length - 1];
      if (last && Math.abs(last[0].timeMs - n.timeMs) <= 1.5) {
        last.push(n);
      } else {
        groups.push([n]);
      }
    }

    for (const grp of groups) {
      if (grp.length < 2) continue;
      const lanes = grp.map((n) => n.lane);
      const minLane = Math.min(...lanes);
      const maxLane = Math.max(...lanes);
      if (minLane === maxLane) continue;

      const xA = laneToX(minLane) - NOTE_DIMENSIONS.width * 0.5;
      const xB = laneToX(maxLane) + NOTE_DIMENSIONS.width * 0.5;
      const span = xB - xA;

      const bar = new THREE.Mesh(this.simBarGeo, this.simBarMat);
      bar.scale.set(span, 1, 1);
      bar.position.set((xA + xB) * 0.5, 0.145, -999);
      bar.visible = false;
      this.group.add(bar);

      this.simBars.push({
        timeMs: grp[0].timeMs,
        minLane,
        maxLane,
        noteIds: grp.map((n) => n.id),
        mesh: bar,
      });
    }
  }

  refreshSpeed(speed: number): void {
    this.setNoteSpeed(speed);
    for (const [id, vis] of this.slideMap.entries()) {
      const note = this.notes.find((n) => n.id === id);
      if (!note) continue;
      vis.ribbon.geometry.dispose();
      vis.ribbon.geometry = this.buildSlideRibbonGeometry(vis.points, note.timeMs);
      const lastPt = vis.points[vis.points.length - 1];
      vis.tail.position.set(
        laneToX(lastPt.lane),
        0.045,
        -(lastPt.timeMs - note.timeMs) * this.unitsPerMs
      );
    }
  }

  update(songTimeMs: number, states: Map<string, NoteVisualState>): void {
    for (const n of this.notes) {
      const st = states.get(n.id);
      const status = st?.status ?? 'pending';

      if (n.type === 'tap') {
        const vis = this.tapMap.get(n.id);
        if (!vis) continue;
        if (status === 'done') {
          vis.group.visible = false;
          continue;
        }
        const z = PERFECT_LINE_Z - (n.timeMs - songTimeMs) * this.unitsPerMs;
        if (z < this.visibleAheadZ || z > this.cullBehindZ) {
          vis.group.visible = false;
          continue;
        }
        vis.group.visible = true;
        vis.group.position.z = z;
        if (z > 0.65) {
          const s = Math.max(0.04, 1 - (z - 0.65) / (this.cullBehindZ - 0.65));
          vis.group.scale.set(s, s, s);
        } else {
          vis.group.scale.set(1, 1, 1);
        }
      } else if (n.type === 'hold') {
        const vis = this.holdMap.get(n.id);
        if (!vis) continue;
        if (status === 'done') {
          vis.group.visible = false;
          continue;
        }
        const endMs = n.endTimeMs ?? n.timeMs + 400;
        const headZRaw = PERFECT_LINE_Z - (n.timeMs - songTimeMs) * this.unitsPerMs;
        const tailZ = PERFECT_LINE_Z - (endMs - songTimeMs) * this.unitsPerMs;

        if (tailZ > this.cullBehindZ || headZRaw < this.visibleAheadZ) {
          vis.group.visible = false;
          continue;
        }

        vis.group.visible = true;
        const x = laneToX(n.lane);
        const headZ =
          status === 'active'
            ? Math.max(tailZ, Math.min(PERFECT_LINE_Z, headZRaw))
            : headZRaw;
        const bodyLen = Math.max(0.05, headZ - tailZ);

        vis.head.position.set(x, 0.045, headZ);
        vis.head.visible = status !== 'active';

        vis.body.position.set(x, 0.065, (headZ + tailZ) * 0.5);
        vis.body.scale.set(1, bodyLen, 1);
        if (status === 'active') {
          if (!vis.isAdditive) {
            vis.bodyMat.blending = THREE.AdditiveBlending;
            vis.bodyMat.needsUpdate = true;
            vis.isAdditive = true;
          }
          // Vibrant HDR gold energy ONLY while actively held
          vis.bodyMat.color.set('#fff099').multiplyScalar(1.65);
          vis.bodyMat.opacity = 0.96;
        } else {
          if (vis.isAdditive) {
            vis.bodyMat.blending = THREE.NormalBlending;
            vis.bodyMat.needsUpdate = true;
            vis.isAdditive = false;
          }
          if (status === 'missed') {
            vis.bodyMat.color.set('#64748b');
            vis.bodyMat.opacity = 0.32;
          } else {
            vis.bodyMat.color.set('#f5c542');
            vis.bodyMat.opacity = 0.72;
          }
        }

        vis.tailCap.position.set(x, 0.045, tailZ);
        vis.releaseRing.position.set(x, 0.18, tailZ);

        const msToRelease = endMs - songTimeMs;
        if (status === 'active' && msToRelease < 450 && msToRelease > -180) {
          vis.releaseRing.visible = true;
          const t = Math.max(0, Math.min(1, msToRelease / 450));
          vis.releaseRing.scale.setScalar(0.85 + t * 1.15);
          vis.releaseRingMat.opacity = 0.96;
        } else {
          vis.releaseRing.visible = false;
        }
      } else if (n.type === 'slide') {
        const vis = this.slideMap.get(n.id);
        if (!vis) continue;
        if (status === 'done') {
          vis.group.visible = false;
          continue;
        }
        const endMs = n.endTimeMs ?? n.timeMs + 500;
        const headZ = PERFECT_LINE_Z - (n.timeMs - songTimeMs) * this.unitsPerMs;
        const tailZ = PERFECT_LINE_Z - (endMs - songTimeMs) * this.unitsPerMs;

        if (tailZ > this.cullBehindZ || headZ < this.visibleAheadZ) {
          vis.group.visible = false;
          continue;
        }

        vis.group.visible = true;
        vis.group.position.z = headZ;
        vis.head.visible = status !== 'active';

        if (status === 'active') {
          if (!vis.isAdditive) {
            vis.ribbonMat.blending = THREE.AdditiveBlending;
            vis.ribbonMat.needsUpdate = true;
            vis.isAdditive = true;
          }
          // Vibrant HDR pink energy ONLY while actively gliding
          vis.ribbonMat.color.set('#ff99cc').multiplyScalar(1.65);
          vis.ribbonMat.opacity = 0.96;
        } else {
          if (vis.isAdditive) {
            vis.ribbonMat.blending = THREE.NormalBlending;
            vis.ribbonMat.needsUpdate = true;
            vis.isAdditive = false;
          }
          if (status === 'missed') {
            vis.ribbonMat.color.set('#64748b');
            vis.ribbonMat.opacity = 0.32;
          } else {
            vis.ribbonMat.color.set('#f45b9e');
            vis.ribbonMat.opacity = 0.76;
          }
        }

        if (status === 'active' && st?.currentGuideLane !== undefined) {
          vis.guideOrb.visible = true;
          vis.guideOrb.position.set(laneToX(st.currentGuideLane), 0.36, PERFECT_LINE_Z - headZ);
          const orbPulse = 1.0 + Math.sin(songTimeMs * 0.024) * 0.16;
          vis.guideOrb.scale.setScalar(orbPulse);
        } else {
          vis.guideOrb.visible = false;
        }
      }
    }

    // Update simultaneous horizontal connector bars
    for (const sb of this.simBars) {
      const anyVisible = sb.noteIds.some((id) => {
        const st = states.get(id)?.status ?? 'pending';
        return st === 'pending';
      });
      if (!anyVisible) {
        sb.mesh.visible = false;
        continue;
      }
      const z = PERFECT_LINE_Z - (sb.timeMs - songTimeMs) * this.unitsPerMs;
      if (z < this.visibleAheadZ || z > this.cullBehindZ) {
        sb.mesh.visible = false;
        continue;
      }
      sb.mesh.visible = true;
      sb.mesh.position.z = z;
    }
  }

  /**
   * Creates a wide, bold, smoothly beveled rounded-rectangle 3D note geometry sitting flush at y = 0..h.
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
      bevelSegments: 3,
      curveSegments: 6,
    });
    // Rotate so extrusion lies upward along +Y and base sits cleanly at y = 0..h
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, bevelThickness, 0);
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Generates a wide smooth curved 3D ribbon mesh with clean UVs for Slide notes.
   */
  private buildSlideRibbonGeometry(points: SlidePoint[], startTimeMs: number): THREE.BufferGeometry {
    const halfWidth = NOTE_DIMENSIONS.slideRibbonHalfWidth;
    const samplesPerSeg = 16;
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

  /**
   * High-resolution 512x256 double upward chevron icon (`^^`) for Special / Flick Cyan notes.
   */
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

  /**
   * Crisp directional arrow wake trailing behind Special / Flick Cyan notes.
   */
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

  /**
   * Crisp 256x64 ribbon texture with sharp high-contrast rails on left & right edges.
   */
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
