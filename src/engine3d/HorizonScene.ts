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

/**
 * Computes crisp physical DPR per graphics preset while enforcing a safe pixel budget
 * so mobile Retina/AMOLED displays render razor-sharp and 4K monitors maintain smooth 60 FPS.
 */
export function computeEffectivePixelRatio(
  quality: GraphicsQuality,
  width: number,
  height: number,
  deviceDpr: number
): number {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const safeDpr = Number.isFinite(deviceDpr) && deviceDpr > 0 ? deviceDpr : 1;
  const cap = quality === 'high' ? 3.0 : quality === 'balanced' ? 2.25 : 1.5;
  const pixelBudget =
    quality === 'high' ? 4_200_000 : quality === 'balanced' ? 2_600_000 : 1_500_000;
  const budgetDpr = Math.sqrt(pixelBudget / (safeW * safeH));
  return Math.max(1.0, Math.min(safeDpr, cap, budgetDpr));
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
  private lampPositions: THREE.Vector3[] = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  private fog: THREE.FogExp2;

  private pmremGenerator: THREE.PMREMGenerator;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;

  private sky: SkyAndAtmosphere;
  private world: WorldBuilder;
  readonly highway: HighwayTrack;
  readonly notes: NoteRenderer3D;

  private quality: GraphicsQuality = 'balanced';
  private mode: SceneMode = 'menu';
  private elapsed = 0;
  private lastRaf = 0;
  private rafId = 0;
  private worldSpeed = 16;
  private currentBiomeId: BiomeId = 'sakura-breeze';
  private currentBiome: BiomeConfig = BIOMES['sakura-breeze'];
  private baseDirLightIntensity = 2.35;
  private comboFeverTarget = 0;
  private comboFever = 0;
  private gameplayCam: SekaiCameraParams = computeSekaiCameraParams(16 / 9);
  private onFrameCallback: ((dt: number, beatEnergy: number) => void) | null = null;
  private getBeatEnergyFn: (() => number) | null = null;
  private onViewportChangeCallback: (() => void) | null = null;

  constructor(canvas: HTMLCanvasElement, quality: GraphicsQuality = 'balanced') {
    this.quality = quality;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = quality !== 'battery';
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const initW = Math.max(1, window.innerWidth);
    const initH = Math.max(1, window.innerHeight);
    this.renderer.setPixelRatio(
      computeEffectivePixelRatio(quality, initW, initH, window.devicePixelRatio || 1)
    );
    this.renderer.setSize(initW, initH, false);

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2('#eab6a8', 0.0049);
    this.scene.fog = this.fog;

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileEquirectangularShader();

    // Scenic horizon camera in menu; switches to Project SEKAI precision framing in gameplay
    this.camera = new THREE.PerspectiveCamera(49, initW / initH, 0.2, 300);
    this.camera.position.set(0, 5.25, 12.1);
    this.camera.lookAt(0, 1.85, -26.5);

    // Realistic sunlit + shadowed lighting rig (low flat ambient + sky/ground bounce + shadow-casting sun + soft rim)
    this.ambientLight = new THREE.AmbientLight('#ffd9cc', 0.28);
    this.hemiLight = new THREE.HemisphereLight('#f5aac8', '#3b3045', 0.72);
    this.dirLight = new THREE.DirectionalLight('#ffba73', 2.35);
    this.dirLight.position.set(-28, 22, -6);
    this.dirLight.target.position.set(0, 0, -24);
    this.dirLight.castShadow = quality !== 'battery';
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

    // Pooled dynamic streetlamp PointLights that illuminate nearby houses, fences & sidewalks in real time
    for (let i = 0; i < 3; i++) {
      const pl = new THREE.PointLight('#ffd485', 0, 18, 2);
      pl.castShadow = false;
      this.lampLights.push(pl);
      this.scene.add(pl);
    }

    // Subsystems with crisp anisotropic texture filtering
    const maxAnisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy() || 4);
    const particleCount = quality === 'high' ? 210 : quality === 'balanced' ? 150 : 85;
    this.sky = new SkyAndAtmosphere(particleCount, maxAnisotropy);
    this.world = new WorldBuilder(maxAnisotropy);
    this.highway = new HighwayTrack(maxAnisotropy);
    this.notes = new NoteRenderer3D(maxAnisotropy);

    this.scene.add(this.sky.group, this.world.group, this.highway.group, this.notes.group);

    // High-resolution MSAA + interaction-only selective HDR bloom pipeline
    this.postFX = new PostProcessingPipeline(this.renderer, this.scene, this.camera, quality);

    // Start in flagship Sakura Golden Hour biome
    this.applyBiome('sakura-breeze');
    this.applyQuality(quality);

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
    this.quality = quality;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.setPixelRatio(
      computeEffectivePixelRatio(quality, w, h, window.devicePixelRatio || 1)
    );

    const enableShadows = quality !== 'battery';
    this.renderer.shadowMap.enabled = enableShadows;
    this.dirLight.castShadow = enableShadows;
    this.configureShadowCamera(quality);
    this.renderer.shadowMap.needsUpdate = true;

    this.postFX.setQuality(quality);
    this.handleResize();
  }

  applyBiome(biomeId: BiomeId): void {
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
    // Oblique raking sunlight angle aligned with biome sun side for long realistic architectural shadows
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

    // Build procedural sky/ground IBL environment map so buildings, roofs, and metal catch sky light
    // (Matte MeshLambertMaterial highway deck automatically ignores IBL, staying 100% glare-free!)
    this.updateProceduralEnvironment(biome);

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

      // Gentle organic cloud-drift sunlight modulation so the environment feels alive
      const cloudDrift =
        0.94 +
        0.06 * (Math.sin(this.elapsed * 0.24) * 0.62 + Math.sin(this.elapsed * 0.58 + 1.3) * 0.38);
      this.dirLight.intensity = this.baseDirLightIntensity * cloudDrift;

      // Scenic horizon camera in menu vs rock-steady Project SEKAI camera in gameplay
      if (this.mode === 'menu') {
        this.camera.position.x = Math.sin(this.elapsed * 0.32) * 0.62;
        this.camera.position.y = 5.25 + Math.sin(this.elapsed * 0.48) * 0.12;
        this.camera.lookAt(0, 1.85, -26.5);
      } else {
        this.camera.position.set(0, this.gameplayCam.y, this.gameplayCam.z);
        const liveFov = this.gameplayCam.fov - beatEnergy * 0.14;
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
      this.updateDynamicStreetLampLights();

      // Strictly interaction-only HDR bloom boost (zero when idle)
      const interactionEnergy =
        this.mode === 'gameplay' ? this.highway.getInteractionEnergy() : 0;
      this.postFX.setDynamicBoost(interactionEnergy * 0.12);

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
    if (this.envRenderTarget) {
      this.envRenderTarget.dispose();
      this.envRenderTarget = null;
    }
    this.pmremGenerator.dispose();
    this.postFX.dispose();
    this.renderer.dispose();
  }

  private configureShadowCamera(quality: GraphicsQuality): void {
    const mapSize = quality === 'high' ? 2048 : 1024;
    if (this.dirLight.shadow.mapSize.width !== mapSize) {
      this.dirLight.shadow.mapSize.set(mapSize, mapSize);
      if (this.dirLight.shadow.map) {
        this.dirLight.shadow.map.dispose();
        this.dirLight.shadow.map = null;
      }
    }
    const cam = this.dirLight.shadow.camera;
    cam.left = -34;
    cam.right = 34;
    cam.top = 44;
    cam.bottom = -16;
    cam.near = 4;
    cam.far = 130;
    cam.updateProjectionMatrix();
    this.dirLight.shadow.bias = -0.0004;
    this.dirLight.shadow.normalBias = 0.038;
  }

  private updateDynamicStreetLampLights(): void {
    const activeCount =
      !this.currentBiome.streetLampGlow || this.quality === 'battery'
        ? 0
        : this.quality === 'high'
        ? 3
        : 2;

    if (activeCount === 0) {
      for (const pl of this.lampLights) pl.intensity = 0;
      return;
    }

    const found = this.world.getNearestLampPositions(-12, activeCount, this.lampPositions);
    const baseIntensity = this.currentBiome.isNight ? 9.5 : 5.2;
    for (let i = 0; i < this.lampLights.length; i++) {
      const pl = this.lampLights[i];
      if (i < found) {
        pl.position.copy(this.lampPositions[i]);
        // Subtle warm flicker breath
        const shimmer = 0.96 + 0.04 * Math.sin(this.elapsed * 3.1 + i * 2.1);
        pl.intensity = baseIntensity * shimmer;
      } else {
        pl.intensity = 0;
      }
    }
  }

  /**
   * Generates a lightweight procedural sky-to-ground PMREM environment map per biome
   * for natural ambient PBR reflections on kawara roofs, windows, foliage & metallic trim.
   */
  private updateProceduralEnvironment(biome: BiomeConfig): void {
    if (this.envRenderTarget) {
      this.envRenderTarget.dispose();
      this.envRenderTarget = null;
    }

    const envScene = new THREE.Scene();
    const envGeo = new THREE.SphereGeometry(20, 24, 16);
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

    this.envRenderTarget = this.pmremGenerator.fromScene(envScene, 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = biome.isNight ? 0.36 : 0.52;

    envGeo.dispose();
    envMat.dispose();
  }

  private handleResize = (): void => {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.setPixelRatio(
      computeEffectivePixelRatio(this.quality, w, h, window.devicePixelRatio || 1)
    );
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
