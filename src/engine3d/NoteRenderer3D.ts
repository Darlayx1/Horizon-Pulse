import * as THREE from 'three';
import {
  findSimultaneousNoteIds,
  resolveNoteVisualKind,
  type ChartNote,
  type SlidePoint,
} from '../types/chart';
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
 * High-Contrast 3D Beveled Note Renderer for Horizon Pulse:
 * - Tap Notes: gleaming 3D beveled gold bars with luminous top edge & soft asphalt reflection
 * - Flick / Special Notes: glowing neon cyan beveled bars with crisp directional chevron arrows (`^^`)
 * - Hold Notes: golden beveled cap + translucent neon gold ribbon that blazes brightly while held + release ring
 * - Slide Notes: curved pink-magenta neon ribbon with glowing edges + luminous guide orb at z = 0
 * - Simultaneous Bars: crisp white-gold connector bar bridging simultaneous multi-lane notes
 */
export class NoteRenderer3D {
  readonly group = new THREE.Group();

  private notes: ChartNote[] = [];
  private tapMap = new Map<string, TapVisual>();
  private holdMap = new Map<string, HoldVisual>();
  private slideMap = new Map<string, SlideVisual>();
  private simBars: SimultaneousBarEntry[] = [];

  // Shared beveled geometries & procedural textures
  private beveledNoteGeo: THREE.ExtrudeGeometry;
  private topPlateGeo: THREE.PlaneGeometry;
  private underGlowGeo: THREE.PlaneGeometry;
  private arrowTrailGeo: THREE.PlaneGeometry;
  private releaseRingGeo: THREE.RingGeometry;
  private orbGeo: THREE.SphereGeometry;
  private simBarGeo: THREE.BoxGeometry;

  private goldRibbonTex: THREE.CanvasTexture;
  private pinkRibbonTex: THREE.CanvasTexture;

  // High-contrast HDR-tuned materials (emissive > 1.0 triggers selective bloom cleanly)
  private goldTapMat: THREE.MeshStandardMaterial;
  private goldTopMat: THREE.MeshBasicMaterial;
  private goldUnderGlowMat: THREE.MeshBasicMaterial;

  private specialCyanMat: THREE.MeshStandardMaterial;
  private specialArrowTopMat: THREE.MeshBasicMaterial;
  private specialArrowTrailMat: THREE.MeshBasicMaterial;
  private cyanUnderGlowMat: THREE.MeshBasicMaterial;

  private holdTailMat: THREE.MeshStandardMaterial;
  private slideCapMat: THREE.MeshStandardMaterial;
  private pinkTopMat: THREE.MeshBasicMaterial;
  private orbMat: THREE.MeshBasicMaterial;
  private simBarMat: THREE.MeshBasicMaterial;

  private unitsPerMs = 0.045;
  private visibleAheadZ = -118;
  private cullBehindZ = 2.2;

  constructor() {
    const noteW = LANE_WIDTH - 0.24; // 1.44
    const noteD = 0.56;

    this.beveledNoteGeo = this.createBeveledNoteGeometry(noteW, noteD, 0.14);
    this.topPlateGeo = new THREE.PlaneGeometry(noteW * 0.86, noteD * 0.72);
    this.underGlowGeo = new THREE.PlaneGeometry(noteW * 1.18, noteD * 1.9);
    this.arrowTrailGeo = new THREE.PlaneGeometry(noteW * 0.68, 1.45);
    this.releaseRingGeo = new THREE.RingGeometry(0.46, 0.64, 28);
    this.orbGeo = new THREE.SphereGeometry(0.36, 16, 12);
    this.simBarGeo = new THREE.BoxGeometry(1, 0.075, 0.12);

    const softGlowTex = this.createSoftUnderGlowTexture();
    const arrowIconTex = this.createChevronArrowTexture();
    const arrowTrailTex = this.createArrowTrailTexture();
    this.goldRibbonTex = this.createNeonRibbonTexture('#ffe066', '#fff7cc');
    this.pinkRibbonTex = this.createNeonRibbonTexture('#ff5ca8', '#ffe4f2');

    // 1. Tap Note — Bright Beveled Gold with HDR glow
    this.goldTapMat = new THREE.MeshStandardMaterial({
      color: '#ffd854',
      emissive: new THREE.Color('#ffa219'),
      emissiveIntensity: 1.42,
      roughness: 0.14,
      metalness: 0.34,
    });
    this.goldTopMat = new THREE.MeshBasicMaterial({
      color: '#fffbeb',
      transparent: true,
      opacity: 0.95,
    });
    this.goldUnderGlowMat = new THREE.MeshBasicMaterial({
      map: softGlowTex,
      color: '#ffc645',
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    // 2. Flick / Special Note — Electric Cyan + Crisp Upward Directional Chevron Icon
    this.specialCyanMat = new THREE.MeshStandardMaterial({
      color: '#52eeff',
      emissive: new THREE.Color('#0ea5e9'),
      emissiveIntensity: 1.64,
      roughness: 0.14,
      metalness: 0.28,
    });
    this.specialArrowTopMat = new THREE.MeshBasicMaterial({
      map: arrowIconTex,
      color: '#ffffff',
      transparent: true,
      opacity: 0.99,
      depthWrite: false,
    });
    this.specialArrowTrailMat = new THREE.MeshBasicMaterial({
      map: arrowTrailTex,
      color: '#38e8ff',
      transparent: true,
      opacity: 0.86,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.cyanUnderGlowMat = new THREE.MeshBasicMaterial({
      map: softGlowTex,
      color: '#38e8ff',
      transparent: true,
      opacity: 0.58,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    // 3. Hold Release Cap & Slide Pink Caps
    this.holdTailMat = new THREE.MeshStandardMaterial({
      color: '#fff3a1',
      emissive: new THREE.Color('#f59e0b'),
      emissiveIntensity: 1.45,
      roughness: 0.15,
      metalness: 0.22,
    });
    this.slideCapMat = new THREE.MeshStandardMaterial({
      color: '#ff70b8',
      emissive: new THREE.Color('#ec4899'),
      emissiveIntensity: 1.38,
      roughness: 0.16,
      metalness: 0.24,
    });
    this.pinkTopMat = new THREE.MeshBasicMaterial({
      color: '#fff0f7',
      transparent: true,
      opacity: 0.94,
    });
    this.orbMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#ffd4eb').multiplyScalar(1.4),
    });
    this.simBarMat = new THREE.MeshBasicMaterial({
      color: '#fff9e0',
      transparent: true,
      opacity: 0.95,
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

    // 1. Build 3D beveled meshes for each note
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

        // Top glossy plate or directional arrow chevron icon
        const topPlate = new THREE.Mesh(
          this.topPlateGeo,
          isSpecial ? this.specialArrowTopMat : this.goldTopMat
        );
        topPlate.rotation.x = -Math.PI / 2;
        topPlate.position.y = 0.145;
        g.add(topPlate);

        // Soft glowing reflection on the wet asphalt directly beneath the note
        const under = new THREE.Mesh(
          this.underGlowGeo,
          isSpecial ? this.cyanUnderGlowMat : this.goldUnderGlowMat
        );
        under.rotation.x = -Math.PI / 2;
        under.position.y = -0.06;
        g.add(under);

        // Special/Flick notes also carry a glowing cyan arrow wake behind them
        if (isSpecial) {
          const trail = new THREE.Mesh(this.arrowTrailGeo, this.specialArrowTrailMat);
          trail.rotation.x = -Math.PI / 2;
          trail.position.set(0, 0.02, -0.95);
          g.add(trail);
        }

        g.position.set(laneToX(n.lane), 0.1, -999);
        g.visible = false;
        this.group.add(g);
        this.tapMap.set(n.id, { group: g });
      } else if (n.type === 'hold') {
        const g = new THREE.Group();

        const head = new THREE.Mesh(this.beveledNoteGeo, this.goldTapMat);
        const headTop = new THREE.Mesh(this.topPlateGeo, this.goldTopMat);
        headTop.rotation.x = -Math.PI / 2;
        headTop.position.y = 0.145;
        head.add(headTop);

        // Translucent luminous Gold Neon Ribbon
        const bodyGeo = new THREE.PlaneGeometry(LANE_WIDTH * 0.68, 1);
        const bodyMat = new THREE.MeshBasicMaterial({
          map: this.goldRibbonTex,
          color: '#ffd859',
          transparent: true,
          opacity: 0.78,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const body = new THREE.Mesh(bodyGeo, bodyMat);
        body.rotation.x = -Math.PI / 2;
        body.position.y = 0.085;

        // Distinct glowing Gold Release Cap at the tail end
        const tailCap = new THREE.Mesh(this.beveledNoteGeo, this.holdTailMat);
        const tailTop = new THREE.Mesh(this.topPlateGeo, this.goldTopMat);
        tailTop.rotation.x = -Math.PI / 2;
        tailTop.position.y = 0.145;
        tailCap.add(tailTop);

        // Shrinking precision ring around the Release Cap
        const releaseRingMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color('#ffe87a').multiplyScalar(1.35),
          transparent: true,
          opacity: 0.9,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const releaseRing = new THREE.Mesh(this.releaseRingGeo, releaseRingMat);
        releaseRing.rotation.x = -Math.PI / 2;
        releaseRing.position.y = 0.15;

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
        const ribbonMat = new THREE.MeshBasicMaterial({
          map: this.pinkRibbonTex,
          color: '#ff66b2',
          transparent: true,
          opacity: 0.84,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const ribbonGeo = this.buildSlideRibbonGeometry(pts, n.timeMs);
        const ribbon = new THREE.Mesh(ribbonGeo, ribbonMat);
        ribbon.position.y = 0.095;

        const head = new THREE.Mesh(this.beveledNoteGeo, this.slideCapMat);
        const headTop = new THREE.Mesh(this.topPlateGeo, this.pinkTopMat);
        headTop.rotation.x = -Math.PI / 2;
        headTop.position.y = 0.145;
        head.add(headTop);
        head.position.set(laneToX(pts[0].lane), 0.1, 0);

        const lastPt = pts[pts.length - 1];
        const tail = new THREE.Mesh(this.beveledNoteGeo, this.slideCapMat);
        const tailTop = new THREE.Mesh(this.topPlateGeo, this.pinkTopMat);
        tailTop.rotation.x = -Math.PI / 2;
        tailTop.position.y = 0.145;
        tail.add(tailTop);
        tail.position.set(
          laneToX(lastPt.lane),
          0.1,
          -(lastPt.timeMs - n.timeMs) * this.unitsPerMs
        );

        const guideOrb = new THREE.Mesh(this.orbGeo, this.orbMat);
        guideOrb.position.set(laneToX(pts[0].lane), 0.34, PERFECT_LINE_Z);
        guideOrb.visible = false;

        g.add(ribbon, head, tail, guideOrb);
        g.visible = false;
        this.group.add(g);
        this.slideMap.set(n.id, { group: g, ribbon, ribbonMat, head, tail, guideOrb, points: pts });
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

      const xA = laneToX(minLane) - (LANE_WIDTH - 0.24) * 0.5;
      const xB = laneToX(maxLane) + (LANE_WIDTH - 0.24) * 0.5;
      const span = xB - xA;

      const bar = new THREE.Mesh(this.simBarGeo, this.simBarMat);
      bar.scale.set(span, 1, 1);
      bar.position.set((xA + xB) * 0.5, 0.14, -999);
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
        0.1,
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

        vis.head.position.set(x, 0.1, headZ);
        vis.head.visible = status !== 'active';

        vis.body.position.set(x, 0.085, (headZ + tailZ) * 0.5);
        vis.body.scale.set(1, bodyLen, 1);
        if (status === 'active') {
          // Glows intensely bright HDR gold while actively held!
          vis.bodyMat.color.set('#fff099').multiplyScalar(1.55);
          vis.bodyMat.opacity = 0.98;
        } else if (status === 'missed') {
          vis.bodyMat.color.set('#64748b');
          vis.bodyMat.opacity = 0.32;
        } else {
          vis.bodyMat.color.set('#ffd44d');
          vis.bodyMat.opacity = 0.78;
        }

        vis.tailCap.position.set(x, 0.1, tailZ);
        vis.releaseRing.position.set(x, 0.15, tailZ);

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
          vis.ribbonMat.color.set('#ff99cc').multiplyScalar(1.55);
          vis.ribbonMat.opacity = 0.98;
        } else if (status === 'missed') {
          vis.ribbonMat.color.set('#64748b');
          vis.ribbonMat.opacity = 0.32;
        } else {
          vis.ribbonMat.color.set('#ff66b2');
          vis.ribbonMat.opacity = 0.84;
        }

        if (status === 'active' && st?.currentGuideLane !== undefined) {
          vis.guideOrb.visible = true;
          vis.guideOrb.position.set(laneToX(st.currentGuideLane), 0.34, PERFECT_LINE_Z - headZ);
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
   * Creates a beveled rounded-rectangle 3D note geometry lying flat in XZ with gleaming angled edges.
   */
  private createBeveledNoteGeometry(w: number, d: number, h: number): THREE.ExtrudeGeometry {
    const hw = w * 0.5 - 0.05;
    const hd = d * 0.5 - 0.05;
    const r = 0.09;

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
      depth: h * 0.58,
      bevelEnabled: true,
      bevelThickness: 0.048,
      bevelSize: 0.048,
      bevelSegments: 2,
      curveSegments: 4,
    });
    // Rotate so extrusion lies upward along +Y and center cleanly around y = 0..0.14
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, 0.02, 0);
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Generates a smooth curved 3D ribbon mesh with clean UVs for luminous pink neon edge styling.
   */
  private buildSlideRibbonGeometry(points: SlidePoint[], startTimeMs: number): THREE.BufferGeometry {
    const halfWidth = LANE_WIDTH * 0.36;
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

  /**
   * High-contrast double upward chevron icon (`^^`) for Special / Flick Cyan notes.
   */
  private createChevronArrowTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 256, 128);

    // Subtle luminous cyan bevel inset
    ctx.strokeStyle = 'rgba(224,250,255,0.65)';
    ctx.lineWidth = 6;
    ctx.strokeRect(10, 10, 236, 108);

    // Crisp double upward chevron arrows
    ctx.strokeStyle = '#ffffff';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 13;

    const drawChevron = (cy: number) => {
      ctx.beginPath();
      ctx.moveTo(86, cy + 20);
      ctx.lineTo(128, cy - 16);
      ctx.lineTo(170, cy + 20);
      ctx.stroke();
    };
    drawChevron(46);
    drawChevron(78);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /**
   * Glowing directional arrow wake trailing behind Special / Flick Cyan notes.
   */
  private createArrowTrailTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 128, 256);

    const bg = ctx.createLinearGradient(0, 256, 0, 0);
    bg.addColorStop(0, 'rgba(56,232,255,0.72)');
    bg.addColorStop(0.6, 'rgba(56,232,255,0.22)');
    bg.addColorStop(1, 'rgba(56,232,255,0)');
    ctx.fillStyle = bg;
    ctx.fillRect(14, 0, 100, 256);

    // Subtle chevron markings along wake
    ctx.strokeStyle = 'rgba(230,252,255,0.85)';
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const cy of [185, 130]) {
      ctx.beginPath();
      ctx.moveTo(34, cy + 16);
      ctx.lineTo(64, cy - 14);
      ctx.lineTo(94, cy + 16);
      ctx.stroke();
    }

    return new THREE.CanvasTexture(c);
  }

  /**
   * Translucent neon ribbon texture with bright luminous rails on left & right edges.
   */
  private createNeonRibbonTexture(coreColor: string, edgeColor: string): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createLinearGradient(0, 0, 128, 0);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.08, edgeColor);
    g.addColorStop(0.18, coreColor);
    g.addColorStop(0.5, 'rgba(255,255,255,0.48)');
    g.addColorStop(0.82, coreColor);
    g.addColorStop(0.92, edgeColor);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 64);

    // Extra crisp white edge rails
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fillRect(9, 0, 5, 64);
    ctx.fillRect(114, 0, 5, 64);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createSoftUnderGlowTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 4, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,0.9)');
    g.addColorStop(0.45, 'rgba(255,255,255,0.38)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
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
