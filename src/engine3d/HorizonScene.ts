import * as THREE from 'three';
import { BIOMES, type BiomeConfig } from '../data/biomes';
import type { BiomeId, ChartNote, LaneIndex, NoteVisualKind } from '../types/chart';
import type {
  FeatureOverride,
  GraphicsQuality,
  JudgmentGrade,
  ParticleDensity,
  TargetFpsOption,
  UserSettings,
} from '../types/gameplay';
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

export type SchedulerMode = 'vsync' | 'unlocked';

export interface ScenePerfMetrics {
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  displayHz: number;
  schedulerMode: SchedulerMode;
}

const STANDARD_REFRESH_RATES = [60, 90, 120, 144, 165, 240] as const;

export function snapToStandardHz(rawHz: number): number {
  if (!Number.isFinite(rawHz) || rawHz <= 0) return 60;
  let best: number = STANDARD_REFRESH_RATES[0];
  let bestDiff = Math.abs(rawHz - best);
  for (let i = 1; i < STANDARD_REFRESH_RATES.length; i++) {
    const rate = STANDARD_REFRESH_RATES[i];
    const diff = Math.abs(rawHz - rate);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = rate;
    }
  }
  return best;
}

/**
 * Decides whether gameplay should run on the unlocked high-frequency scheduler
 * (setTimeout + MessageChannel) instead of native requestAnimationFrame VSync.
 */
export function shouldUseUnlockedScheduler(
  mode: SceneMode,
  targetFps: TargetFpsOption,
  displayHz: number
): boolean {
  if (mode !== 'gameplay') return false;
  if (targetFps === 'auto') return false;
  if (targetFps === 'unlimited') return true;
  return targetFps > displayHz + 2;
}

/**
 * Fractional accumulator frame pacer for native VSync rAF.
 * Prevents dropping 90 FPS on 120Hz displays down to 60 FPS!
 */
export function stepFractionalPacer(
  accumMs: number,
  rawDeltaMs: number,
  targetIntervalMs: number
): { render: boolean; nextAccum: number } {
  const clampedDelta = Math.max(0, Math.min(rawDeltaMs, targetIntervalMs * 2));
  const total = accumMs + clampedDelta;
  if (total + 0.45 < targetIntervalMs) {
    return { render: false, nextAccum: total };
  }
  return {
    render: true,
    nextAccum: Math.max(0, Math.min(targetIntervalMs, total - targetIntervalMs)),
  };
}

export interface AdaptivePerfGuardState {
  /** 0 = full performance, 1 = demoted unlocked->vsync, 2 = bloom suppressed + 30Hz shadows */
  tier: 0 | 1 | 2;
  slowAccumMs: number;
  cooldownMs: number;
}

export function createAdaptivePerfGuardState(): AdaptivePerfGuardState {
  return { tier: 0, slowAccumMs: 0, cooldownMs: 0 };
}

/**
 * Pure sustained-lag / thermal throttle detector for long gameplay sessions.
 * Triggers graceful automatic step-down when average frame time exceeds 26ms (< ~38 FPS)
 * continuously for >= 1500ms, preventing mid-to-late-song lag cliffs from locking up the GPU.
 */
export function stepAdaptivePerfGuard(
  state: AdaptivePerfGuardState,
  emaFrameMs: number,
  rawDeltaMs: number,
  activeScheduler: SchedulerMode
): { changed: boolean; demoteToVsync: boolean; suppressBloom: boolean; shadowIntervalMs: number } {
  const dtMs = Math.max(0, Math.min(100, rawDeltaMs));
  if (state.cooldownMs > 0) {
    state.cooldownMs = Math.max(0, state.cooldownMs - dtMs);
  }

  let changed = false;
  if (state.cooldownMs <= 0 && emaFrameMs > 26.5) {
    state.slowAccumMs += dtMs;
    if (state.slowAccumMs >= 1500) {
      if (state.tier === 0 && activeScheduler === 'unlocked') {
        state.tier = 1;
        state.slowAccumMs = 0;
        state.cooldownMs = 1500;
        changed = true;
      } else if (state.tier < 2) {
        state.tier = 2;
        state.slowAccumMs = 0;
        state.cooldownMs = 2000;
        changed = true;
      }
    }
  } else if (emaFrameMs < 20.0) {
    state.slowAccumMs = Math.max(0, state.slowAccumMs - dtMs * 2);
  }

  return {
    changed,
    demoteToVsync: state.tier >= 1,
    suppressBloom: state.tier >= 2,
    shadowIntervalMs: state.tier >= 2 ? 33.3 : 16.6,
  };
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

/**
 * Computes crisp physical DPR per graphics preset while enforcing a safe pixel budget
 * so mobile Retina/AMOLED displays render razor-sharp and 4K / 120–240Hz displays sustain smooth FPS.
 */
export function computeEffectivePixelRatio(
  quality: GraphicsQuality,
  width: number,
  height: number,
  deviceDpr: number,
  resolutionScale = 1.0
): number {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const safeDpr = Number.isFinite(deviceDpr) && deviceDpr > 0 ? deviceDpr : 1;
  const safeScale = Math.max(0.7, Math.min(1.0, Number.isFinite(resolutionScale) ? resolutionScale : 1.0));
  const cap =
    quality === 'high'
      ? 3.0
      : quality === 'balanced'
      ? 2.25
      : quality === 'esports'
      ? 1.75
      : 1.5;
  const pixelBudget =
    quality === 'high'
      ? 4_200_000
      : quality === 'balanced'
      ? 2_600_000
      : quality === 'esports'
      ? 1_800_000
      : 1_500_000;
  const budgetDpr = Math.sqrt(pixelBudget / (safeW * safeH));
  const baseDpr = Math.max(1.0, Math.min(safeDpr, cap, budgetDpr));
  return safeScale < 0.999 ? Math.max(0.75, baseDpr * safeScale) : baseDpr;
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
  private lampLights: THREE.PointLight[] = [];
  private activeLampLightCount = 0;
  private lampPositions: THREE.Vector3[] = [new THREE.Vector3(), new THREE.Vector3()];
  private fog: THREE.FogExp2;

  private pmremGenerator: THREE.PMREMGenerator;
  private envCache = new Map<BiomeId, THREE.WebGLRenderTarget>();

  private sky: SkyAndAtmosphere;
  private world: WorldBuilder;
  readonly highway: HighwayTrack;
  readonly notes: NoteRenderer3D;

  // Quality, performance, & visual customization state
  private quality: GraphicsQuality = 'balanced';
  private resolutionScale = 1.0;
  private shadowsMode: FeatureOverride = 'auto';
  private bloomMode: FeatureOverride = 'auto';
  private particleDensity: ParticleDensity = 'normal';
  private targetFps: TargetFpsOption = 120;
  private cameraFovOffset = 0;
  private reducedMotion = false;

  // Scene mode & dual-mode scheduler lifecycle state
  private mode: SceneMode = 'menu';
  private running = false;
  private paused = false;
  private tabHidden = false;
  private elapsed = 0;

  private detectedDisplayHz = 60;
  private hzProbeRafId = 0;
  private activeScheduler: SchedulerMode = 'vsync';
  private loopActive = false;
  private loopGeneration = 0;
  private rafId = 0;
  private timerId = 0;
  private msgChannel: MessageChannel | null = null;
  private lastRaf = 0;
  private lastTickMs = 0;
  private pacerAccumMs = 0;
  private nextDueMs = 0;

  // WebGL2 non-blocking GPU completion fence (prevents unbounded GPU command queue buildup!)
  private gl2: WebGL2RenderingContext | null = null;
  private pendingGpuFence: WebGLSync | null = null;
  private fenceWaitStartMs = 0;

  // Shadow map pacing (<= 60Hz instead of 120-240Hz) & Adaptive Thermal/Lag Guard
  private shadowUpdateAccumMs = 0;
  private shadowIntervalMs = 16.6;
  private perfGuard: AdaptivePerfGuardState = createAdaptivePerfGuardState();
  private perfGuardSuppressBloom = false;

  // Live zero-GC FPS & frame-time telemetry
  private perfFrameCount = 0;
  private perfWindowStartMs = 0;
  private perfEmaFrameMs = 8.33;
  private perfMetrics: ScenePerfMetrics = {
    fps: 0,
    frameTimeMs: 0,
    drawCalls: 0,
    triangles: 0,
    displayHz: 60,
    schedulerMode: 'vsync',
  };

  private worldSpeed = 16;
  private currentBiomeId: BiomeId | null = null;
  private currentBiome: BiomeConfig = BIOMES['sakura-breeze'];
  private baseDirLightIntensity = 2.35;
  private comboFeverTarget = 0;
  private comboFever = 0;
  private gameplayCam: SekaiCameraParams = computeSekaiCameraParams(16 / 9);
  private onFrameCallback: ((dt: number, beatEnergy: number) => void) | null = null;
  private getBeatEnergyFn: (() => number) | null = null;
  private onViewportChangeCallback: (() => void) | null = null;
  private tmpProjectVec = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement, quality: GraphicsQuality = 'balanced') {
    this.quality = quality;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
    const rawGl = this.renderer.getContext();
    if (
      typeof WebGL2RenderingContext !== 'undefined' &&
      rawGl instanceof WebGL2RenderingContext &&
      typeof rawGl.fenceSync === 'function'
    ) {
      this.gl2 = rawGl;
    }
    this.renderer.localClippingEnabled = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = this.resolveShadowsEnabled();
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;

    const initW = Math.max(1, window.innerWidth);
    const initH = Math.max(1, window.innerHeight);
    this.renderer.setPixelRatio(
      computeEffectivePixelRatio(quality, initW, initH, window.devicePixelRatio || 1, this.resolutionScale)
    );
    this.renderer.setSize(initW, initH, false);

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2('#eab6a8', 0.0049);
    this.scene.fog = this.fog;

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileEquirectangularShader();

    this.camera = new THREE.PerspectiveCamera(49, initW / initH, 0.2, 300);
    this.camera.position.set(0, 5.25, 12.1);
    this.camera.lookAt(0, 1.85, -26.5);

    this.ambientLight = new THREE.AmbientLight('#ffd9cc', 0.28);
    this.hemiLight = new THREE.HemisphereLight('#f5aac8', '#3b3045', 0.72);
    this.dirLight = new THREE.DirectionalLight('#ffba73', 2.35);
    this.dirLight.position.set(-28, 22, -6);
    this.dirLight.target.position.set(0, 0, -24);
    this.dirLight.castShadow = this.resolveShadowsEnabled();
    this.configureShadowCamera(quality);

    this.rimLight = new THREE.DirectionalLight('#ffd59c', 0.36);
    this.rimLight.position.set(-18, 12, -85);

    this.scene.add(
      this.ambientLight,
      this.hemiLight,
      this.dirLight,
      this.dirLight.target,
      this.rimLight
    );

    // Pooled dynamic streetlamp PointLights (added/removed from scene dynamically so daylight = 0 PointLights!)
    for (let i = 0; i < 2; i++) {
      const pl = new THREE.PointLight('#ffd485', 0, 18, 2);
      pl.castShadow = false;
      this.lampLights.push(pl);
    }

    // Cap anisotropy at 4 to keep roads razor-sharp while reducing mobile TMU cache pressure
    const maxAnisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy() || 4);
    const particleCount = quality === 'high' ? 180 : quality === 'balanced' ? 120 : 65;
    this.sky = new SkyAndAtmosphere(particleCount, maxAnisotropy);
    this.world = new WorldBuilder(maxAnisotropy);
    this.highway = new HighwayTrack(maxAnisotropy);
    this.notes = new NoteRenderer3D(maxAnisotropy);

    this.scene.add(this.sky.group, this.world.group, this.highway.group, this.notes.group);

    this.postFX = new PostProcessingPipeline(
      this.renderer,
      this.scene,
      this.camera,
      quality,
      this.bloomMode
    );

    this.applyBiome('sakura-breeze');
    this.applyQuality(quality);

    window.addEventListener('resize', this.handleResize);
    window.addEventListener('orientationchange', this.handleResize);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    this.startDisplayHzProbe();

    // Expose read-only runtime telemetry helper for performance verification
    (window as unknown as { __horizonScene?: HorizonScene }).__horizonScene = this;
  }

  private resolveShadowsEnabled(): boolean {
    if (this.shadowsMode === 'off') return false;
    if (this.shadowsMode === 'on') return true;
    return this.quality === 'high' || this.quality === 'balanced';
  }

  private resolveActiveLampLightCount(): number {
    if (!this.currentBiome.streetLampGlow) return 0;
    if (this.quality === 'battery' || this.quality === 'esports') return 0;
    return this.quality === 'high' ? 2 : 1;
  }

  private syncLampLightsInScene(): void {
    const desired = this.resolveActiveLampLightCount();
    if (desired === this.activeLampLightCount) return;
    for (let i = 0; i < this.lampLights.length; i++) {
      const pl = this.lampLights[i];
      const shouldBeInScene = i < desired;
      const isInScene = pl.parent === this.scene;
      if (shouldBeInScene && !isInScene) {
        this.scene.add(pl);
      } else if (!shouldBeInScene && isInScene) {
        pl.intensity = 0;
        this.scene.remove(pl);
      }
    }
    this.activeLampLightCount = desired;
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
    this.resetPerformanceGuard();
    if (mode !== 'gameplay') {
      this.paused = false;
      this.highway.clearPressed();
      this.highway.clearEffects();
      this.setComboTier(0);
      this.postFX.setBloomActive(false);
    }
    this.renderer.shadowMap.needsUpdate = true;
    this.updateCameraForViewport();
    this.syncLoopState();
  }

  /**
   * Resets adaptive lag/thermal mitigation tier cleanly at the start of a song or settings change.
   */
  resetPerformanceGuard(): void {
    this.perfGuard = createAdaptivePerfGuardState();
    this.perfGuardSuppressBloom = false;
    this.shadowIntervalMs = 16.6;
    this.shadowUpdateAccumMs = 0;
  }

  /**
   * Freezes 3D rendering while gameplay is paused so the device cools down immediately.
   */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.syncLoopState();
  }

  /**
   * Compiles bloom shaders once during gameplay lead-in for zero first-hit stutter.
   */
  warmupPostFX(): void {
    this.postFX.warmup();
  }

  setWorldSpeed(speed: number): void {
    this.worldSpeed = speed;
  }

  setComboTier(tier: number): void {
    const clamped = Math.max(0, Math.min(3, tier));
    this.comboFeverTarget = clamped === 0 ? 0 : clamped === 1 ? 0.35 : clamped === 2 ? 0.7 : 1.0;
  }

  applyQuality(quality: GraphicsQuality): void {
    this.quality = quality;
    this.applyGraphicsConfig();
  }

  /**
   * Applies all visual, performance, and high-refresh settings live without restarting gameplay.
   */
  applyVisualSettings(settings: UserSettings): void {
    const graphicsChanged =
      this.quality !== settings.graphicsQuality ||
      this.resolutionScale !== settings.resolutionScale ||
      this.shadowsMode !== settings.shadowsMode ||
      this.bloomMode !== settings.bloomMode;
    const fpsChanged = this.targetFps !== settings.targetFps;

    this.quality = settings.graphicsQuality;
    this.resolutionScale = settings.resolutionScale;
    this.shadowsMode = settings.shadowsMode;
    this.bloomMode = settings.bloomMode;
    this.particleDensity = settings.particleDensity;
    this.targetFps = settings.targetFps;
    this.cameraFovOffset = settings.cameraFovOffset;
    this.reducedMotion = settings.reducedMotion;

    if (graphicsChanged || fpsChanged) {
      this.resetPerformanceGuard();
    }

    this.sky.setParticleBudget(this.particleDensity, this.quality);
    this.highway.setParticleDensity(this.particleDensity);
    this.highway.setGlowIntensity(settings.laneGlowIntensity);
    this.notes.setNoteScale(settings.noteScale);

    if (graphicsChanged) {
      this.applyGraphicsConfig();
    } else {
      this.updateCameraForViewport();
    }
    if (fpsChanged) {
      this.syncLoopState();
    }
  }

  private applyGraphicsConfig(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.setPixelRatio(
      computeEffectivePixelRatio(
        this.quality,
        w,
        h,
        window.devicePixelRatio || 1,
        this.resolutionScale
      )
    );

    const enableShadows = this.resolveShadowsEnabled();
    this.renderer.shadowMap.enabled = enableShadows;
    this.dirLight.castShadow = enableShadows;
    this.configureShadowCamera(this.quality);
    this.renderer.shadowMap.needsUpdate = true;

    this.sky.setParticleBudget(this.particleDensity, this.quality);
    this.syncLampLightsInScene();
    this.postFX.setConfig(this.quality, this.bloomMode);
    this.handleResize();
  }

  applyBiome(biomeId: BiomeId): void {
    // Idempotent guard: never rebuild 13 neighborhood segments or PMREM if biome is unchanged!
    if (this.currentBiomeId === biomeId) {
      return;
    }
    this.currentBiomeId = biomeId;
    const biome: BiomeConfig = BIOMES[biomeId] ?? BIOMES['sakura-breeze'];
    this.currentBiome = biome;

    this.fog.color.set(biome.fogColor);
    this.fog.density = biome.fogDensity;

    this.ambientLight.color.set(biome.ambientColor);
    this.ambientLight.intensity = biome.ambientIntensity;
    this.hemiLight.color.set(biome.hemiSky);
    this.hemiLight.groundColor.set(biome.hemiGround);
    this.hemiLight.intensity = biome.hemiIntensity;

    this.baseDirLightIntensity = biome.dirLightIntensity;
    this.dirLight.color.set(biome.dirLightColor);
    this.dirLight.intensity = biome.dirLightIntensity;
    const sunSide = biome.sunPosition[0] >= 0 ? 1 : -1;
    const sunX = sunSide * Math.max(24, Math.abs(biome.sunPosition[0]) * 0.72);
    const sunY = Math.max(17, biome.sunPosition[1] * 0.92);
    this.dirLight.position.set(sunX, sunY, -6);

    this.rimLight.color.set(biome.rimLightColor);
    this.rimLight.intensity = biome.rimLightIntensity;
    this.rimLight.position.set(
      biome.sunPosition[0] * 0.45,
      Math.max(9, biome.sunPosition[1] * 0.65),
      -90
    );

    for (const pl of this.lampLights) {
      pl.color.set(biome.lampGlowColor);
    }
    this.syncLampLightsInScene();

    // Cached procedural sky/ground PMREM environment map per biome (instant switching)
    this.updateProceduralEnvironment(biome);

    this.sky.applyBiome(biome);
    this.world.applyBiome(biome);
    this.highway.applyBiome(biome);
    this.renderer.shadowMap.needsUpdate = true;
    this.syncCssBiomeTokens(biome);
  }

  getBiomeId(): BiomeId {
    return this.currentBiomeId ?? 'sakura-breeze';
  }

  getPerformanceMetrics(): ScenePerfMetrics {
    this.perfMetrics.drawCalls = this.renderer.info.render.calls;
    this.perfMetrics.triangles = this.renderer.info.render.triangles;
    return this.perfMetrics;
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
   * Projects the 4-lane highway edges at the Perfect Line (z = 0) to normalized screen X [0..1].
   */
  getHighwayScreenBounds(): { leftNorm: number; rightNorm: number; laneCentersNorm: number[] } {
    this.camera.updateMatrixWorld();
    const projectX = (worldX: number): number => {
      this.tmpProjectVec.set(worldX, 0.05, PERFECT_LINE_Z).project(this.camera);
      return (this.tmpProjectVec.x + 1) * 0.5;
    };
    return {
      leftNorm: projectX(-HIGHWAY_WIDTH * 0.5),
      rightNorm: projectX(HIGHWAY_WIDTH * 0.5),
      laneCentersNorm: [0, 1, 2, 3].map((l) => projectX(laneToX(l))),
    };
  }

  getJudgeAnchorNormY(referenceZ = -0.95): number {
    this.camera.updateMatrixWorld();
    this.tmpProjectVec.set(0, 0.08, referenceZ).project(this.camera);
    const normY = (1 - this.tmpProjectVec.y) * 0.5;
    return Math.max(0.68, Math.min(0.745, normY));
  }

  getComboCenterNormX(referenceZ = -6.0): number {
    this.camera.updateMatrixWorld();
    this.tmpProjectVec.set(HIGHWAY_WIDTH * 0.5 + 0.14, 0.08, referenceZ).project(this.camera);
    const rightEdgeNorm = (this.tmpProjectVec.x + 1) * 0.5;
    const mid = (rightEdgeNorm + 1.0) * 0.5;
    return Math.max(0.78, Math.min(0.885, mid));
  }

  getDetectedDisplayHz(): number {
    return this.detectedDisplayHz;
  }

  private startDisplayHzProbe(): void {
    if (typeof requestAnimationFrame === 'undefined' || this.hzProbeRafId) return;
    const samples: number[] = [];
    let prevTs = 0;

    const probe = (ts: number) => {
      if (prevTs > 0) {
        const dtMs = ts - prevTs;
        if (dtMs >= 2 && dtMs <= 40) {
          samples.push(dtMs);
        }
      }
      prevTs = ts;
      if (samples.length >= 14) {
        this.hzProbeRafId = 0;
        samples.sort((a, b) => a - b);
        const medianMs = samples[Math.floor(samples.length / 2)];
        const rawHz = 1000 / Math.max(1, medianMs);
        const snapped = snapToStandardHz(rawHz);
        this.detectedDisplayHz = snapped;
        this.perfMetrics.displayHz = snapped;
        this.syncLoopState();
        return;
      }
      this.hzProbeRafId = requestAnimationFrame(probe);
    };
    this.hzProbeRafId = requestAnimationFrame(probe);
  }

  start(): void {
    this.running = true;
    this.syncLoopState();
  }

  stop(): void {
    this.running = false;
    this.stopLoop();
  }

  private shouldTick(): boolean {
    if (!this.running || this.tabHidden) return false;
    if (this.mode === 'editor') return false;
    if (this.mode === 'gameplay' && this.paused) return false;
    return true;
  }

  private syncLoopState(): void {
    if (!this.shouldTick()) {
      this.stopLoop();
      return;
    }
    const desiredMode: SchedulerMode =
      this.perfGuard.tier >= 1
        ? 'vsync'
        : shouldUseUnlockedScheduler(this.mode, this.targetFps, this.detectedDisplayHz)
        ? 'unlocked'
        : 'vsync';

    if (this.loopActive && this.activeScheduler === desiredMode) {
      // If unlocked numeric target changed, reset nextDueMs so new pace applies instantly
      if (desiredMode === 'unlocked') {
        this.nextDueMs = performance.now();
      }
      return;
    }

    this.stopLoop();
    this.activeScheduler = desiredMode;
    this.perfMetrics.schedulerMode = desiredMode;
    this.perfMetrics.displayHz = this.detectedDisplayHz;

    if (desiredMode === 'unlocked') {
      this.startUnlockedLoop();
    } else {
      this.startVsyncLoop();
    }
  }

  private clearGpuFence(): void {
    if (this.pendingGpuFence && this.gl2) {
      try {
        this.gl2.deleteSync(this.pendingGpuFence);
      } catch {
        // Ignore if WebGL context is lost
      }
    }
    this.pendingGpuFence = null;
    this.fenceWaitStartMs = 0;
  }

  /**
   * Non-blocking check whether the GPU has finished the previous unlocked frame.
   * Prevents submitting endless WebGL frames faster than the GPU can retire them.
   */
  private isGpuReadyForNextFrame(now: number): boolean {
    const gl = this.gl2;
    const sync = this.pendingGpuFence;
    if (!gl || !sync) return true;

    let status: number;
    try {
      status = gl.getSyncParameter(sync, gl.SYNC_STATUS) as number;
    } catch {
      this.clearGpuFence();
      return true;
    }

    if (status === gl.SIGNALED) {
      this.clearGpuFence();
      return true;
    }

    // Safety timeout (120ms): if driver never signals, drop fence and recover cleanly
    if (now - this.fenceWaitStartMs > 120) {
      this.clearGpuFence();
      return true;
    }
    return false;
  }

  private recordGpuFence(now: number): void {
    const gl = this.gl2;
    if (!gl) return;
    this.clearGpuFence();
    try {
      this.pendingGpuFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      this.fenceWaitStartMs = now;
      gl.flush();
    } catch {
      this.pendingGpuFence = null;
    }
  }

  private stopLoop(): void {
    this.loopActive = false;
    this.loopGeneration++;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.timerId) {
      window.clearTimeout(this.timerId);
      this.timerId = 0;
    }
    if (this.msgChannel) {
      this.msgChannel.port1.onmessage = null;
    }
    this.clearGpuFence();
  }

  private resetPerfWindow(now: number): void {
    this.lastRaf = now;
    this.lastTickMs = now;
    this.pacerAccumMs = 0;
    this.nextDueMs = now;
    this.perfWindowStartMs = now;
    this.perfFrameCount = 0;
    this.perfEmaFrameMs = 8.33;
  }

  /**
   * Mode 1: Native VSync requestAnimationFrame + Fractional Accumulator Pacer.
   * Used in Menu (calm 30 FPS), Auto (native display Hz), or when targetFps <= displayHz.
   */
  private startVsyncLoop(): void {
    const gen = ++this.loopGeneration;
    this.loopActive = true;
    const nowInit = performance.now();
    this.resetPerfWindow(nowInit);

    const tick = (now: number) => {
      if (gen !== this.loopGeneration || !this.shouldTick()) {
        if (gen === this.loopGeneration) this.rafId = 0;
        return;
      }
      this.rafId = requestAnimationFrame(tick);

      const rawTickDelta = Math.max(0, now - this.lastTickMs);
      this.lastTickMs = now;

      const targetIntervalMs =
        this.mode === 'menu'
          ? 1000 / 30
          : this.targetFps === 'auto' || this.targetFps === 'unlimited' || this.perfGuard.tier >= 1
          ? 0
          : 1000 / this.targetFps;

      if (targetIntervalMs > 0) {
        const paced = stepFractionalPacer(this.pacerAccumMs, rawTickDelta, targetIntervalMs);
        this.pacerAccumMs = paced.nextAccum;
        if (!paced.render) {
          return;
        }
      }

      this.executeFrame(now);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  /**
   * Mode 2: Zero-Spin GPU-Paced High-Frequency Scheduler (setTimeout + single-shot MessageChannel + WebGL2 fenceSync).
   * Eliminates MessageChannel busy-spin CPU starvation and prevents WebGL command buffer buildup
   * by ensuring at most 1 in-flight GPU frame at all times.
   */
  private startUnlockedLoop(): void {
    const gen = ++this.loopGeneration;
    this.loopActive = true;
    const nowInit = performance.now();
    this.resetPerfWindow(nowInit);

    if (!this.msgChannel && typeof MessageChannel !== 'undefined') {
      this.msgChannel = new MessageChannel();
    }

    const scheduleNext = (minDelayMs = 0) => {
      if (gen !== this.loopGeneration || !this.shouldTick()) return;

      const now = performance.now();
      const remaining = Math.max(minDelayMs, this.nextDueMs - now);
      if (remaining >= 2.0) {
        const waitMs = Math.max(1, Math.floor(remaining - 1.0));
        this.timerId = window.setTimeout(step, waitMs);
      } else if (remaining > 0.35) {
        this.timerId = window.setTimeout(step, 1);
      } else if (this.msgChannel) {
        // Single-shot tagged message yield (never busy-spins)
        this.msgChannel.port2.postMessage(gen);
      } else {
        this.timerId = window.setTimeout(step, 0);
      }
    };

    const step = () => {
      this.timerId = 0;
      if (gen !== this.loopGeneration || !this.shouldTick()) {
        return;
      }

      const now = performance.now();
      const intervalMs =
        this.targetFps === 'unlimited'
          ? 4.0
          : typeof this.targetFps === 'number'
          ? 1000 / this.targetFps
          : 1000 / 120;

      // Wait calmly if woken slightly ahead of target deadline
      if (this.nextDueMs > 0 && now < this.nextDueMs - 0.5) {
        scheduleNext(Math.max(1, this.nextDueMs - now));
        return;
      }

      // GPU backpressure: never flood the WebGL driver while the previous frame is still rendering
      if (!this.isGpuReadyForNextFrame(now)) {
        scheduleNext(1.5);
        return;
      }

      this.executeFrame(now);
      if (gen !== this.loopGeneration || !this.shouldTick()) {
        return;
      }
      this.recordGpuFence(performance.now());

      // Advance target deadline monotonically; reset cleanly on slow GPU frames
      const after = performance.now();
      this.nextDueMs += intervalMs;
      if (this.nextDueMs <= after) {
        this.nextDueMs = after + intervalMs;
      }
      scheduleNext(0);
    };

    if (this.msgChannel) {
      this.msgChannel.port1.onmessage = (ev: MessageEvent<number>) => {
        if (ev.data !== gen || gen !== this.loopGeneration) return;
        step();
      };
    }

    this.nextDueMs = nowInit;
    scheduleNext(0);
  }

  private executeFrame(now: number): void {
    const rawDt = (now - this.lastRaf) / 1000;
    const dt = Math.min(0.05, Math.max(0.0005, rawDt));
    this.lastRaf = now;
    this.elapsed += dt;

    // Measure live actual rendered FPS & smooth EMA frame time (zero allocations)
    this.perfFrameCount++;
    const frameDeltaMs = rawDt * 1000;
    const clampedFrameMs = frameDeltaMs > 0 && frameDeltaMs < 1000 ? Math.min(250, frameDeltaMs) : 0;
    if (clampedFrameMs > 0) {
      this.perfEmaFrameMs += (clampedFrameMs - this.perfEmaFrameMs) * 0.12;
    }
    const winElapsed = now - this.perfWindowStartMs;
    if (winElapsed >= 250) {
      this.perfMetrics.fps = Math.round((this.perfFrameCount * 1000) / winElapsed);
      this.perfMetrics.frameTimeMs = Math.round(this.perfEmaFrameMs * 10) / 10;
      this.perfMetrics.displayHz = this.detectedDisplayHz;
      this.perfMetrics.schedulerMode = this.activeScheduler;
      this.perfFrameCount = 0;
      this.perfWindowStartMs = now;
    }

    // Adaptive sustained-lag / thermal throttle protection during long gameplay sessions
    if (this.mode === 'gameplay' && clampedFrameMs > 0) {
      const guard = stepAdaptivePerfGuard(
        this.perfGuard,
        this.perfEmaFrameMs,
        clampedFrameMs,
        this.activeScheduler
      );
      this.shadowIntervalMs = guard.shadowIntervalMs;
      this.perfGuardSuppressBloom = guard.suppressBloom;
      if (guard.changed && guard.demoteToVsync && this.activeScheduler === 'unlocked') {
        this.syncLoopState();
      }
    }

    const beatEnergy = this.getBeatEnergyFn ? this.getBeatEnergyFn() : 0;

    if (this.onFrameCallback) {
      this.onFrameCallback(dt, beatEnergy);
    }

    // Frame-rate-independent combo fever damping
    const feverAlpha = 1 - Math.exp(-dt * 4.5);
    const targetFever = this.mode === 'gameplay' ? this.comboFeverTarget : 0;
    this.comboFever += (targetFever - this.comboFever) * feverAlpha;

    // Gentle organic cloud-drift sunlight modulation
    const cloudDrift =
      0.94 +
      0.06 * (Math.sin(this.elapsed * 0.24) * 0.62 + Math.sin(this.elapsed * 0.58 + 1.3) * 0.38);
    this.dirLight.intensity = this.baseDirLightIntensity * cloudDrift;

    // Scenic horizon camera in menu vs rock-steady Project SEKAI camera in gameplay
    if (this.mode === 'menu') {
      if (this.reducedMotion) {
        this.camera.position.x = 0;
        this.camera.position.y = 5.25;
      } else {
        this.camera.position.x = Math.sin(this.elapsed * 0.32) * 0.62;
        this.camera.position.y = 5.25 + Math.sin(this.elapsed * 0.48) * 0.12;
      }
      this.camera.lookAt(0, 1.85, -26.5);
    } else {
      this.camera.position.set(0, this.gameplayCam.y, this.gameplayCam.z);
      const beatKick = this.reducedMotion ? 0 : beatEnergy * 0.14;
      const liveFov = this.gameplayCam.fov + this.cameraFovOffset - beatKick;
      if (Math.abs(this.camera.fov - liveFov) > 0.01) {
        this.camera.fov = liveFov;
        this.camera.updateProjectionMatrix();
      }
      this.camera.lookAt(0, this.gameplayCam.lookY, this.gameplayCam.lookZ);
    }

    const activeSpeed = this.mode === 'menu' ? 10.5 : this.worldSpeed;
    this.highway.setComboFever(this.comboFever);
    this.sky.update(dt, this.elapsed, beatEnergy, activeSpeed, this.comboFever);
    this.world.update(dt, activeSpeed);
    this.highway.update(dt, beatEnergy, activeSpeed);

    // Move pooled warm PointLights smoothly to the nearest streetlamps passing by the player
    if (this.activeLampLightCount > 0) {
      this.updateDynamicStreetLampLights();
    }

    // Pace directional shadow map updates to <= 60Hz (or 30Hz under thermal relief)
    if (this.renderer.shadowMap.enabled) {
      this.shadowUpdateAccumMs += dt * 1000;
      if (this.shadowUpdateAccumMs >= this.shadowIntervalMs) {
        this.shadowUpdateAccumMs = 0;
        this.renderer.shadowMap.needsUpdate = true;
      }
    }

    // Strictly interaction-only HDR bloom: dynamically bypasses EffectComposer when idle/menu or thermal-capped!
    const interactionEnergy =
      this.mode === 'gameplay' ? this.highway.getInteractionEnergy() : 0;
    const needsBloom =
      !this.perfGuardSuppressBloom &&
      this.mode === 'gameplay' &&
      (interactionEnergy > 0.004 || this.notes.hasActiveGlow());
    this.postFX.setBloomActive(needsBloom);
    if (needsBloom) {
      this.postFX.setDynamicBoost(interactionEnergy * 0.12);
    }

    this.postFX.render();
  }

  dispose(): void {
    this.stop();
    if (this.hzProbeRafId) {
      cancelAnimationFrame(this.hzProbeRafId);
      this.hzProbeRafId = 0;
    }
    if (this.msgChannel) {
      this.msgChannel.port1.close();
      this.msgChannel.port2.close();
      this.msgChannel = null;
    }
    this.clearGpuFence();
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('orientationchange', this.handleResize);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.notes.clear();
    for (const rt of this.envCache.values()) {
      rt.dispose();
    }
    this.envCache.clear();
    this.pmremGenerator.dispose();
    this.postFX.dispose();
    this.renderer.dispose();
  }

  private handleVisibilityChange = (): void => {
    this.tabHidden = document.hidden;
    this.syncLoopState();
  };

  private configureShadowCamera(quality: GraphicsQuality): void {
    const mapSize = quality === 'high' ? 1024 : 768;
    if (this.dirLight.shadow.mapSize.width !== mapSize) {
      this.dirLight.shadow.mapSize.set(mapSize, mapSize);
      if (this.dirLight.shadow.map) {
        this.dirLight.shadow.map.dispose();
        this.dirLight.shadow.map = null;
      }
    }
    // Tightened frustum focused on visible corridor (-74..+18) for sharp texel density at 4x less fill-rate
    const cam = this.dirLight.shadow.camera;
    cam.left = -24;
    cam.right = 24;
    cam.top = 34;
    cam.bottom = -14;
    cam.near = 6;
    cam.far = 92;
    cam.updateProjectionMatrix();
    this.dirLight.shadow.bias = -0.0005;
    this.dirLight.shadow.normalBias = 0.036;
  }

  private updateDynamicStreetLampLights(): void {
    const activeCount = this.activeLampLightCount;
    if (activeCount <= 0) return;

    const found = this.world.getNearestLampPositions(-12, activeCount, this.lampPositions);
    const baseIntensity = this.currentBiome.isNight ? 9.5 : 5.2;
    for (let i = 0; i < activeCount; i++) {
      const pl = this.lampLights[i];
      if (i < found) {
        pl.position.copy(this.lampPositions[i]);
        const shimmer = 0.96 + 0.04 * Math.sin(this.elapsed * 3.1 + i * 2.1);
        pl.intensity = baseIntensity * shimmer;
      } else {
        pl.intensity = 0;
      }
    }
  }

  /**
   * Generates & caches a lightweight procedural sky-to-ground PMREM environment map per biome
   * so switching biomes on Title / Song Select is instantaneous with zero GPU stalls.
   */
  private updateProceduralEnvironment(biome: BiomeConfig): void {
    let rt = this.envCache.get(biome.id);
    if (!rt) {
      const envScene = new THREE.Scene();
      const envGeo = new THREE.SphereGeometry(20, 20, 14);
      const envMat = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        uniforms: {
          uTop: { value: new THREE.Color(biome.skyTop) },
          uMid: { value: new THREE.Color(biome.skyMid) },
          uHorizon: { value: new THREE.Color(biome.skyHorizon) },
          uGround: { value: new THREE.Color(biome.hemiGround) },
          uSunDir: { value: new THREE.Vector3(...biome.sunPosition).normalize() },
          uSunColor: { value: new THREE.Color(biome.sunColor) },
        },
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uTop;
          uniform vec3 uMid;
          uniform vec3 uHorizon;
          uniform vec3 uGround;
          uniform vec3 uSunDir;
          uniform vec3 uSunColor;
          varying vec3 vDir;
          void main() {
            vec3 d = normalize(vDir);
            vec3 col;
            if (d.y >= 0.0) {
              col = mix(uHorizon, uMid, smoothstep(0.0, 0.3, d.y));
              col = mix(col, uTop, smoothstep(0.25, 0.85, d.y));
            } else {
              col = mix(uHorizon * 0.65, uGround, smoothstep(0.0, 0.45, -d.y));
            }
            float sunDot = max(0.0, dot(d, normalize(uSunDir)));
            col += uSunColor * pow(sunDot, 16.0) * 0.55;
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      });
      const envMesh = new THREE.Mesh(envGeo, envMat);
      envScene.add(envMesh);

      rt = this.pmremGenerator.fromScene(envScene, 0.04);
      this.envCache.set(biome.id, rt);

      envGeo.dispose();
      envMat.dispose();
    }

    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = biome.isNight ? 0.36 : 0.52;
  }

  private handleResize = (): void => {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.setPixelRatio(
      computeEffectivePixelRatio(
        this.quality,
        w,
        h,
        window.devicePixelRatio || 1,
        this.resolutionScale
      )
    );
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.updateCameraForViewport();
    this.postFX.setSize(w, h);
    this.onViewportChangeCallback?.();
  };

  private updateCameraForViewport(): void {
    if (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0) {
      this.camera.aspect = window.innerWidth / window.innerHeight;
    }
    const aspect = this.camera.aspect;
    this.gameplayCam = computeSekaiCameraParams(aspect);

    if (this.mode === 'gameplay') {
      this.camera.fov = this.gameplayCam.fov + this.cameraFovOffset;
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
