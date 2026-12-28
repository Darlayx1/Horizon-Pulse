import * as THREE from 'three';
import type { ChartNote, SlidePoint } from '../types/chart';
import { LANE_WIDTH, PERFECT_LINE_Z, laneToX } from './HighwayTrack';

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
}

interface SlideVisual {
  group: THREE.Group;
  ribbon: THREE.Mesh;
  ribbonMat: THREE.MeshBasicMaterial;
  head: THREE.Mesh;
  tail: THREE.Mesh;
  guideOrb: THREE.Mesh;
  points: SlidePoint[];
}

/**
 * High-visibility 3D Note Renderer for Horizon Pulse:
 * - Tap Notes: crisp beveled 3D prism bars with glowing top specular strip
 * - Hold Notes: head + translucent energy trail + glowing Release Cap & shrinking release ring at exact endTimeMs
 * - Slide Notes: curved 3D ribbon following smooth Hermite S-curve across lanes + luminous Guide Orb at z = 0
 * - Simultaneous Bars: bright white-gold horizontal bar connecting leftmost Note A edge to rightmost Note B edge
 */
export class NoteRenderer3D {
  readonly group = new THREE.Group();

  private notes: ChartNote[] = [];
  private tapMap = new Map<string, TapVisual>();
  private holdMap = new Map<string, HoldVisual>();
  private slideMap = new Map<string, SlideVisual>();
  private simBars: SimultaneousBarEntry[] = [];

  // Shared geometries & materials
  private tapGeo: THREE.BoxGeometry;
  private tapEdgeGeo: THREE.BoxGeometry;
  private holdCapGeo: THREE.BoxGeometry;
  private releaseRingGeo: THREE.RingGeometry;
  private orbGeo: THREE.SphereGeometry;
  private simBarGeo: THREE.BoxGeometry;

  private outerTapMat: THREE.MeshStandardMaterial;
  private innerTapMat: THREE.MeshStandardMaterial;
  private holdHeadMat: THREE.MeshStandardMaterial;
  private holdTailMat: THREE.MeshStandardMaterial;
  private slideCapMat: THREE.MeshStandardMaterial;
  private whiteCoreMat: THREE.MeshBasicMaterial;
  private simBarMat: THREE.MeshBasicMaterial;

  private unitsPerMs = 0.045;
  private visibleAheadZ = -112;
  private cullBehindZ = 7.5;

  constructor() {
    const noteW = LANE_WIDTH - 0.24;
    this.tapGeo = new THREE.BoxGeometry(noteW, 0.2, 0.56);
    this.tapEdgeGeo = new THREE.BoxGeometry(noteW * 0.86, 0.05, 0.2);
    this.holdCapGeo = new THREE.BoxGeometry(noteW * 0.96, 0.22, 0.5);
    this.releaseRingGeo = new THREE.RingGeometry(0.46, 0.62, 24);
    this.orbGeo = new THREE.SphereGeometry(0.36, 16, 12);
    this.simBarGeo = new THREE.BoxGeometry(1, 0.09, 0.14);

    // Distinct, joyful high-contrast daylight/twilight palette (no dark-purple cliché!)
    this.outerTapMat = new THREE.MeshStandardMaterial({
      color: '#38bdf8',
      emissive: new THREE.Color('#0284c7'),
      emissiveIntensity: 0.65,
      roughness: 0.18,
      metalness: 0.22,
    });
    this.innerTapMat = new THREE.MeshStandardMaterial({
      color: '#fbbf24',
      emissive: new THREE.Color('#d97706'),
      emissiveIntensity: 0.62,
      roughness: 0.18,
      metalness: 0.22,
    });
    this.holdHeadMat = new THREE.MeshStandardMaterial({
      color: '#34d399',
      emissive: new THREE.Color('#059669'),
      emissiveIntensity: 0.72,
      roughness: 0.2,
      metalness: 0.2,
    });
    this.holdTailMat = new THREE.MeshStandardMaterial({
      color: '#fef08a',
      emissive: new THREE.Color('#f59e0b'),
      emissiveIntensity: 1.05,
      roughness: 0.15,
      metalness: 0.15,
    });
    this.slideCapMat = new THREE.MeshStandardMaterial({
      color: '#fb7185',
      emissive: new THREE.Color('#e11d48'),
      emissiveIntensity: 0.78,
      roughness: 0.18,
      metalness: 0.2,
    });
    this.whiteCoreMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
    this.simBarMat = new THREE.MeshBasicMaterial({
      color: '#fff9db',
      transparent: true,
      opacity: 0.95,
    });
  }

  /**
   * Note speed 1..12 maps cleanly to world units per millisecond.
   */
  setNoteSpeed(speed: number): void {
    // At speed 6.5 -> ~0.044 units/ms (~2.5s travel over 110 units)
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
    this.notes = notes;

    // 1. Build meshes for each note
    for (const n of notes) {
      if (n.type === 'tap') {
        const g = new THREE.Group();
        const mat = n.lane === 0 || n.lane === 3 ? this.outerTapMat : this.innerTapMat;
        const body = new THREE.Mesh(this.tapGeo, mat);
        const core = new THREE.Mesh(this.tapEdgeGeo, this.whiteCoreMat);
        core.position.y = 0.11;
        g.add(body, core);
        g.position.set(laneToX(n.lane), 0.14, -999);
        g.visible = false;
        this.group.add(g);
        this.tapMap.set(n.id, { group: g });
      } else if (n.type === 'hold') {
        const g = new THREE.Group();
        const head = new THREE.Mesh(this.holdCapGeo, this.holdHeadMat);
        const headCore = new THREE.Mesh(this.tapEdgeGeo, this.whiteCoreMat);
        headCore.position.y = 0.12;
        head.add(headCore);

        const bodyGeo = new THREE.PlaneGeometry(LANE_WIDTH * 0.62, 1);
        const bodyMat = new THREE.MeshBasicMaterial({
          color: '#34d399',
          transparent: true,
          opacity: 0.72,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const body = new THREE.Mesh(bodyGeo, bodyMat);
        body.rotation.x = -Math.PI / 2;
        body.position.y = 0.08;

        // Distinct glowing Release Cap at the tail end!
        const tailCap = new THREE.Mesh(this.holdCapGeo, this.holdTailMat);
        const tailCore = new THREE.Mesh(this.tapEdgeGeo, this.whiteCoreMat);
        tailCore.position.y = 0.12;
        tailCap.add(tailCore);

        // Shrinking precision ring around the Release Cap as it nears Perfect Line
        const releaseRingMat = new THREE.MeshBasicMaterial({
          color: '#fef08a',
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const releaseRing = new THREE.Mesh(this.releaseRingGeo, releaseRingMat);
        releaseRing.rotation.x = -Math.PI / 2;
        releaseRing.position.y = 0.14;

        g.add(body, head, tailCap, releaseRing);
        g.visible = false;
        this.group.add(g);
        this.holdMap.set(n.id, { group: g, head, body, bodyMat, tailCap, releaseRing, releaseRingMat });
      } else if (n.type === 'slide') {
        const pts = n.points && n.points.length >= 2
          ? n.points
          : [
              { timeMs: n.timeMs, lane: n.lane },
              { timeMs: n.endTimeMs ?? n.timeMs + 500, lane: n.lane },
            ];

        const g = new THREE.Group();
        const ribbonMat = new THREE.MeshBasicMaterial({
          color: '#fb7185',
          transparent: true,
          opacity: 0.8,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const ribbonGeo = this.buildSlideRibbonGeometry(pts, n.timeMs);
        const ribbon = new THREE.Mesh(ribbonGeo, ribbonMat);
        ribbon.position.y = 0.1;

        const head = new THREE.Mesh(this.holdCapGeo, this.slideCapMat);
        const headCore = new THREE.Mesh(this.tapEdgeGeo, this.whiteCoreMat);
        headCore.position.y = 0.12;
        head.add(headCore);
        head.position.set(laneToX(pts[0].lane), 0.15, 0);

        const lastPt = pts[pts.length - 1];
        const tail = new THREE.Mesh(this.holdCapGeo, this.holdTailMat);
        tail.position.set(
          laneToX(lastPt.lane),
          0.15,
          -(lastPt.timeMs - n.timeMs) * this.unitsPerMs
        );

        const guideOrb = new THREE.Mesh(
          this.orbGeo,
          new THREE.MeshBasicMaterial({ color: '#fff1f2' })
        );
        guideOrb.position.set(laneToX(pts[0].lane), 0.34, PERFECT_LINE_Z);
        guideOrb.visible = false;

        g.add(ribbon, head, tail, guideOrb);
        g.visible = false;
        this.group.add(g);
        this.slideMap.set(n.id, { group: g, ribbon, ribbonMat, head, tail, guideOrb, points: pts });
      }
    }

    // 2. Detect Simultaneous Notes (|tA - tB| <= 1.5ms) & attach Horizontal Connector Bars!
    const groups: ChartNote[][] = [];
    for (const n of notes) {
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

      const xA = laneToX(minLane) - (LANE_WIDTH - 0.24) * 0.5;
      const xB = laneToX(maxLane) + (LANE_WIDTH - 0.24) * 0.5;
      const span = xB - xA;

      const bar = new THREE.Mesh(this.simBarGeo, this.simBarMat);
      bar.scale.set(span, 1, 1);
      bar.position.set((xA + xB) * 0.5, 0.16, -999);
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

  /**
   * Rebuilds curved slide geometries if note speed changed dynamically.
   */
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
        0.15,
        -(lastPt.timeMs - note.timeMs) * this.unitsPerMs
      );
    }
  }

  /**
   * Updates every note's 3D transform for the current song clock `songTimeMs`.
   */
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
        // Clamp active hold head cleanly to the Perfect Line!
        const headZ = status === 'active' ? Math.max(tailZ, Math.min(PERFECT_LINE_Z, headZRaw)) : headZRaw;
        const bodyLen = Math.max(0.05, headZ - tailZ);

        vis.head.position.set(x, 0.15, headZ);
        vis.head.visible = status !== 'active';

        vis.body.position.set(x, 0.08, (headZ + tailZ) * 0.5);
        vis.body.scale.set(1, bodyLen, 1);
        vis.bodyMat.color.set(
          status === 'active' ? '#6ee7b7' : status === 'missed' ? '#64748b' : '#34d399'
        );
        vis.bodyMat.opacity = status === 'active' ? 0.92 : status === 'missed' ? 0.35 : 0.72;

        vis.tailCap.position.set(x, 0.16, tailZ);
        vis.releaseRing.position.set(x, 0.18, tailZ);

        // Visual cue for exact Hold Release timing: ring tightens smoothly toward Release Cap!
        const msToRelease = endMs - songTimeMs;
        if (status === 'active' && msToRelease < 450 && msToRelease > -180) {
          vis.releaseRing.visible = true;
          const t = Math.max(0, Math.min(1, msToRelease / 450));
          vis.releaseRing.scale.setScalar(0.85 + t * 1.15);
          vis.releaseRingMat.opacity = 0.95;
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
        vis.ribbonMat.color.set(
          status === 'active' ? '#fda4af' : status === 'missed' ? '#64748b' : '#fb7185'
        );
        vis.ribbonMat.opacity = status === 'active' ? 0.94 : status === 'missed' ? 0.35 : 0.78;

        // Luminous Guide Orb tracks exact lane along Perfect Line while sliding!
        if (status === 'active' && st?.currentGuideLane !== undefined) {
          vis.guideOrb.visible = true;
          // Position orb in world z = 0 (offset by -headZ because group is at headZ)
          vis.guideOrb.position.set(laneToX(st.currentGuideLane), 0.36, PERFECT_LINE_Z - headZ);
        } else {
          vis.guideOrb.visible = false;
        }
      }
    }

    // Update simultaneous horizontal connector bars (Garis Melintang Note A <-> Note B)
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
   * Generates a smooth curved 3D ribbon mesh across slide control points using smoothstep S-curve interpolation.
   */
  private buildSlideRibbonGeometry(points: SlidePoint[], startTimeMs: number): THREE.BufferGeometry {
    const halfWidth = LANE_WIDTH * 0.36;
    const samplesPerSeg = 14;
    const vertices: number[] = [];
    const indices: number[] = [];

    let rowIdx = 0;
    for (let s = 0; s < points.length - 1; s++) {
      const p0 = points[s];
      const p1 = points[s + 1];
      const x0 = laneToX(p0.lane);
      const x1 = laneToX(p1.lane);
      const z0 = -(p0.timeMs - startTimeMs) * this.unitsPerMs;
      const z1 = -(p1.timeMs - startTimeMs) * this.unitsPerMs;

      const startStep = s === 0 ? 0 : 1;
      for (let i = startStep; i <= samplesPerSeg; i++) {
        const t = i / samplesPerSeg;
        // Smooth Hermite S-curve for silky natural finger gliding
        const ease = t * t * (3 - 2 * t);
        const cx = x0 + (x1 - x0) * ease;
        const cz = z0 + (z1 - z0) * t;

        vertices.push(cx - halfWidth, 0, cz);
        vertices.push(cx + halfWidth, 0, cz);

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
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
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
