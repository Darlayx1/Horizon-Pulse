import * as THREE from 'three';
import { BIOMES, type BiomeConfig } from '../data/biomes';
import type { BiomeId, ChartNote, LaneIndex, NoteVisualKind } from '../types/chart';
import type { GraphicsQuality, JudgmentGrade } from '../types/gameplay';
import { SkyAndAtmosphere } from './SkyAndAtmosphere';
import { WorldBuilder } from './WorldBuilder';
import { HighwayTrack, HIGHWAY_WIDTH, PERFECT_LINE_Z, laneToX } from './HighwayTrack';
import { NoteRenderer3D, type NoteVisualState } from './NoteRenderer3D';
import { PostProcessingPipeline } from './PostProcessing';

export type SceneMode = 'menu' | 'gameplay' | 'editor';

export interface SekaiCameraParams {
  fov: number;
  y: number;
  z: number;
  lookY: number;
  lookZ: number;
}

/**
 * Pure aspect-ratio camera calibration modeled after Project SEKAI's ergonomic perspective:
 * - Pitch ~ -23.3° to -24.2° looking cleanly down the 4-lane highway
 * - Judgment line rests consistently at ~77%–81% viewport height across 4:3, 16:9, and 20:9
 * - Wide, comfortable highway width (57%–70% of viewport width) with expansive reading runway
 */
export function computeSekaiCameraParams(aspect: number): SekaiCameraParams {
  const safeAspect = Number.isFinite(aspect) && aspect > 0.5 ? aspect : 16 / 9;
  const t = Math.max(0, Math.min(1, (safeAspect - 1.333) / (2.222 - 1.333)));
  const lerp = (a: number, b: number) => a + (b - a) * t;
  return {
    fov: lerp(59.0, 50.5),
    y: lerp(4.35, 3.88),
    z: lerp(5.05, 4.48),
    lookY: 0.0,
    lookZ: lerp(-5.05, -4.15),
  };
}

export class HorizonScene {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private postFX: PostProcessingPipeline;

  private ambientLight: THREE.AmbientLight;
  private hemiLight: THREE.HemisphereLight;
  private dirLight: THREE.DirectionalLight;
  private rimLight: THREE.DirectionalLight;
  private fog: THREE.FogExp2;

  private sky: SkyAndAtmosphere;
  private world: WorldBuilder;
  readonly highway: HighwayTrack;
  readonly notes: NoteRenderer3D;

  private mode: SceneMode = 'menu';
  private elapsed = 0;
  private lastRaf = 0;
  private rafId = 0;
  private worldSpeed = 16;
  private currentBiomeId: BiomeId = 'sakura-breeze';
  private comboFeverTarget = 0;
  private comboFever = 0;
  private gameplayCam: SekaiCameraParams = computeSekaiCameraParams(16 / 9);
  private onFrameCallback: ((dt: number, beatEnergy: number) => void) | null = null;
  private getBeatEnergyFn: (() => number) | null = null;
  private onViewportChangeCallback: (() => void) | null = null;

  constructor(canvas: HTMLCanvasElement, quality: GraphicsQuality = 'balanced') {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: quality !== 'battery',
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2('#eab6a8', 0.0049);
    this.scene.fog = this.fog;

    // Scenic horizon camera in menu; switches to Project SEKAI precision framing in gameplay
    this.camera = new THREE.PerspectiveCamera(
      49,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.2,
      300
    );
    this.camera.position.set(0, 5.25, 12.1);
    this.camera.lookAt(0, 1.85, -26.5);

    // Rich 4-point Golden Hour lighting rig (ambient + hemisphere + key sun + horizon specular rim)
    this.ambientLight = new THREE.AmbientLight('#ffd9cc', 0.62);
    this.hemiLight = new THREE.HemisphereLight('#f5aac8', '#4a3d52', 0.82);
    this.dirLight = new THREE.DirectionalLight('#ffba73', 1.85);
    this.dirLight.position.set(-24, 22, 16);
    this.rimLight = new THREE.DirectionalLight('#ffd59c', 0.72);
    this.rimLight.position.set(-18, 12, -85);
    this.scene.add(this.ambientLight, this.hemiLight, this.dirLight, this.rimLight);

    // Subsystems
    const particleCount = quality === 'high' ? 210 : quality === 'balanced' ? 150 : 85;
    this.sky = new SkyAndAtmosphere(particleCount);
    this.world = new WorldBuilder();
    this.highway = new HighwayTrack();
    this.notes = new NoteRenderer3D();

    this.scene.add(this.sky.group, this.world.group, this.highway.group, this.notes.group);

    // Selective HDR Bloom pipeline
    this.postFX = new PostProcessingPipeline(this.renderer, this.scene, this.camera, quality);

    // Start in the flagship Sakura Golden Hour biome
    this.applyBiome('sakura-breeze');
    this.applyQuality(quality);
    this.handleResize();

    window.addEventListener('resize', this.handleResize);
    window.addEventListener('orientationchange', this.handleResize);
  }

  setFrameHooks(
    onFrame: ((dt: number, beatEnergy: number) => void) | null,
    getBeatEnergy?: () => number
  ): void {
    this.onFrameCallback = onFrame;
    if (getBeatEnergy) this.getBeatEnergyFn = getBeatEnergy;
  }

  setMode(mode: SceneMode): void {
    this.mode = mode;
    this.notes.group.visible = mode === 'gameplay';
    this.highway.group.visible = mode !== 'editor';
    if (mode !== 'gameplay') {
      this.highway.clearPressed();
      this.setComboTier(0);
    }
    this.updateCameraForViewport();
  }

  setWorldSpeed(speed: number): void {
    this.worldSpeed = speed;
  }

  setComboTier(tier: number): void {
    const clamped = Math.max(0, Math.min(3, tier));
    this.comboFeverTarget = clamped === 0 ? 0 : clamped === 1 ? 0.35 : clamped === 2 ? 0.7 : 1.0;
  }

  applyQuality(quality: GraphicsQuality): void {
    const maxDpr = quality === 'high' ? 2.0 : quality === 'balanced' ? 1.5 : 1.0;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    this.postFX.setQuality(quality);
    this.handleResize();
  }

  applyBiome(biomeId: BiomeId): void {
    this.currentBiomeId = biomeId;
    const biome: BiomeConfig = BIOMES[biomeId] ?? BIOMES['sakura-breeze'];

    this.fog.color.set(biome.fogColor);
    this.fog.density = biome.fogDensity;

    this.ambientLight.color.set(biome.ambientColor);
    this.ambientLight.intensity = biome.ambientIntensity;
    this.hemiLight.color.set(biome.hemiSky);
    this.hemiLight.groundColor.set(biome.hemiGround);
    this.hemiLight.intensity = biome.hemiIntensity;
    this.dirLight.color.set(biome.dirLightColor);
    this.dirLight.intensity = biome.dirLightIntensity;
    this.dirLight.position.set(
      biome.sunPosition[0] * 0.55,
      Math.max(15, biome.sunPosition[1]),
      22
    );
    this.rimLight.color.set(biome.rimLightColor);
    this.rimLight.intensity = biome.rimLightIntensity;
    this.rimLight.position.set(
      biome.sunPosition[0] * 0.45,
      Math.max(9, biome.sunPosition[1] * 0.65),
      -90
    );

    this.sky.applyBiome(biome);
    this.world.applyBiome(biome);
    this.highway.applyBiome(biome);
    this.syncCssBiomeTokens(biome);
  }

  getBiomeId(): BiomeId {
    return this.currentBiomeId;
  }

  loadChartNotes(notes: ChartNote[], noteSpeed: number): void {
    this.notes.setNoteSpeed(noteSpeed);
    this.notes.loadChart(notes);
  }

  updateNotes(songTimeMs: number, states: Map<string, NoteVisualState>): void {
    this.notes.update(songTimeMs, states);
  }

  setLanePressed(lane: LaneIndex, pressed: boolean): void {
    this.highway.setLanePressed(lane, pressed);
  }

  triggerHitBurst(
    lane: number,
    grade: JudgmentGrade,
    noteKind: NoteVisualKind = 'tap'
  ): void {
    this.highway.triggerHitBurst(lane, grade, noteKind);
  }

  emitSustainSpark(laneFloat: number, noteKind: NoteVisualKind): void {
    this.highway.emitSustainSpark(laneFloat, noteKind);
  }

  setOnViewportChange(cb: (() => void) | null): void {
    this.onViewportChangeCallback = cb;
  }

  /**
   * Projects the 4-lane highway edges at the Perfect Line (z = 0) to normalized screen X [0..1],
   * enabling razor-sharp touchscreen lane mapping across any phone/tablet aspect ratio!
   */
  getHighwayScreenBounds(): { leftNorm: number; rightNorm: number; laneCentersNorm: number[] } {
    this.camera.updateMatrixWorld();
    const projectX = (worldX: number): number => {
      const v = new THREE.Vector3(worldX, 0.05, PERFECT_LINE_Z);
      v.project(this.camera);
      return (v.x + 1) * 0.5;
    };
    return {
      leftNorm: projectX(-HIGHWAY_WIDTH * 0.5),
      rightNorm: projectX(HIGHWAY_WIDTH * 0.5),
      laneCentersNorm: [0, 1, 2, 3].map((l) => projectX(laneToX(l))),
    };
  }

  /**
   * Projects a point right above the Judgment Line (z = -0.95) to normalized screen Y [0..1]
   * so hit judgment feedback (PERFECT / GREAT / BAD / MISS) sits low near the receptor pads
   * and NEVER blocks incoming notes higher up the runway!
   */
  getJudgeAnchorNormY(referenceZ = -0.95): number {
    this.camera.updateMatrixWorld();
    const pt = new THREE.Vector3(0, 0.08, referenceZ);
    pt.project(this.camera);
    const normY = (1 - pt.y) * 0.5;
    return Math.max(0.68, Math.min(0.745, normY));
  }

  /**
   * Computes the exact horizontal midpoint [0..1] between the right edge of the note highway
   * at mid-screen depth (around where the Combo label floats) and the right edge of the screen.
   */
  getComboCenterNormX(referenceZ = -6.0): number {
    this.camera.updateMatrixWorld();
    const edge = new THREE.Vector3(HIGHWAY_WIDTH * 0.5 + 0.14, 0.08, referenceZ);
    edge.project(this.camera);
    const rightEdgeNorm = (edge.x + 1) * 0.5;
    const mid = (rightEdgeNorm + 1.0) * 0.5;
    return Math.max(0.78, Math.min(0.885, mid));
  }

  start(): void {
    if (this.rafId) return;
    this.lastRaf = performance.now();
    const tick = (now: number) => {
      this.rafId = requestAnimationFrame(tick);
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastRaf) / 1000));
      this.lastRaf = now;
      this.elapsed += dt;

      const beatEnergy = this.getBeatEnergyFn ? this.getBeatEnergyFn() : 0;

      if (this.onFrameCallback) {
        this.onFrameCallback(dt, beatEnergy);
      }

      // Skip heavy 3D renders while Track Editor covers the screen to save mobile battery
      if (this.mode === 'editor') {
        return;
      }

      this.comboFever = THREE.MathUtils.lerp(
        this.comboFever,
        this.mode === 'gameplay' ? this.comboFeverTarget : 0,
        Math.min(1, dt * 4.5)
      );

      // Scenic horizon camera in menu vs rock-steady Project SEKAI camera in gameplay
      if (this.mode === 'menu') {
        this.camera.position.x = Math.sin(this.elapsed * 0.32) * 0.62;
        this.camera.position.y = 5.25 + Math.sin(this.elapsed * 0.48) * 0.12;
        this.camera.lookAt(0, 1.85, -26.5);
        this.postFX.setDynamicBoost(beatEnergy * 0.03);
      } else {
        this.camera.position.set(0, this.gameplayCam.y, this.gameplayCam.z);
        const liveFov = this.gameplayCam.fov - beatEnergy * 0.16;
        if (Math.abs(this.camera.fov - liveFov) > 0.01) {
          this.camera.fov = liveFov;
          this.camera.updateProjectionMatrix();
        }
        this.camera.lookAt(0, this.gameplayCam.lookY, this.gameplayCam.lookZ);
        this.postFX.setDynamicBoost(beatEnergy * 0.05 + this.comboFever * 0.07);
      }

      const activeSpeed = this.mode === 'menu' ? 10.5 : this.worldSpeed;
      this.highway.setComboFever(this.comboFever);
      this.sky.update(dt, this.elapsed, beatEnergy, activeSpeed, this.comboFever);
      this.world.update(dt, activeSpeed);
      this.highway.update(dt, beatEnergy, activeSpeed);

      this.postFX.render();
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  dispose(): void {
    this.stop();
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('orientationchange', this.handleResize);
    this.notes.clear();
    this.postFX.dispose();
    this.renderer.dispose();
  }

  private handleResize = (): void => {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.updateCameraForViewport();
    this.postFX.setSize(w, h);
    this.onViewportChangeCallback?.();
  };

  private updateCameraForViewport(): void {
    const aspect = this.camera.aspect;
    this.gameplayCam = computeSekaiCameraParams(aspect);

    if (this.mode === 'gameplay') {
      this.camera.fov = this.gameplayCam.fov;
      this.camera.position.set(0, this.gameplayCam.y, this.gameplayCam.z);
      this.camera.lookAt(0, this.gameplayCam.lookY, this.gameplayCam.lookZ);
    } else {
      if (aspect > 1.95) {
        this.camera.fov = 47;
        this.camera.position.z = 12.0;
      } else if (aspect < 1.45) {
        this.camera.fov = 55;
        this.camera.position.z = 12.8;
      } else {
        this.camera.fov = 50;
        this.camera.position.z = 12.2;
      }
      this.camera.position.y = 5.25;
      this.camera.lookAt(0, 1.85, -26.5);
    }
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  private syncCssBiomeTokens(biome: BiomeConfig): void {
    const root = document.documentElement.style;
    root.setProperty('--accent', biome.uiAccent);
    root.setProperty('--accent-soft', biome.uiAccentSoft);
    root.setProperty('--accent-warm', biome.uiAccentWarm);
    root.setProperty('--glass-bg', biome.uiGlassBg);
    root.setProperty('--text-primary', biome.uiText);
    root.setProperty('--text-muted', biome.uiTextMuted);
  }
}
