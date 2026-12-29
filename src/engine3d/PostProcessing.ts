import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { FeatureOverride, GraphicsQuality } from '../types/gameplay';

/**
 * Adaptive MSAA + Dynamic Fast-Path Selective HDR Bloom Pipeline.
 * - Eliminates duplicate MSAA on EffectComposer's secondary ping-pong buffer (renderTarget2.samples = 0)
 * - Uses DPR-aware MSAA sampling (avoids redundant 4x MSAA on 2.25x-3x Retina screens)
 * - Runs UnrealBloomPass at optimal 0.32x/0.25x pyramid resolution (~4x less fill-rate, identical smooth halo)
 * - Dynamically bypasses EffectComposer completely during idle/menu frames (zero post-FX cost when no HDR interaction)
 * - Supports one-shot shader warmup during gameplay lead-in for zero first-hit stutter
 */
export class PostProcessingPipeline {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private renderTarget: THREE.WebGLRenderTarget | null = null;

  private quality: GraphicsQuality = 'balanced';
  private bloomOverride: FeatureOverride = 'auto';
  private baseBloomStrength = 0.2;
  private enabled = true;
  private bloomActive = false;
  private warmedUp = false;
  private width = 1;
  private height = 1;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    quality: GraphicsQuality,
    bloomOverride: FeatureOverride = 'auto'
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.quality = quality;
    this.bloomOverride = bloomOverride;
    this.width = Math.max(1, window.innerWidth);
    this.height = Math.max(1, window.innerHeight);
    this.rebuild();
  }

  private shouldEnableComposer(): boolean {
    if (this.bloomOverride === 'off') return false;
    if (this.bloomOverride === 'on') return true;
    return this.quality === 'high' || this.quality === 'balanced';
  }

  setConfig(quality: GraphicsQuality, bloomOverride: FeatureOverride = this.bloomOverride): void {
    const prevEnabled = this.shouldEnableComposer();
    const prevQuality = this.quality;
    this.quality = quality;
    this.bloomOverride = bloomOverride;
    const nextEnabled = this.shouldEnableComposer();

    if (
      prevQuality === quality &&
      prevEnabled === nextEnabled &&
      (this.composer !== null || !nextEnabled)
    ) {
      return;
    }
    this.rebuild();
  }

  setQuality(quality: GraphicsQuality): void {
    this.setConfig(quality, this.bloomOverride);
  }

  setSize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    if (!this.composer || !this.bloomPass) return;

    const dpr = this.renderer.getPixelRatio();
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(this.width, this.height);

    // Ensure ping-pong target 2 stays non-multisampled after resize
    if (this.composer.renderTarget2 && this.composer.renderTarget2.samples !== 0) {
      this.composer.renderTarget2.samples = 0;
    }

    const bloomScale = this.quality === 'high' ? 0.32 : 0.25;
    this.bloomPass.setSize(
      Math.max(1, Math.floor(this.width * dpr * bloomScale)),
      Math.max(1, Math.floor(this.height * dpr * bloomScale))
    );
  }

  setBloomStrength(strength: number): void {
    this.baseBloomStrength = strength;
    if (this.bloomPass) {
      this.bloomPass.strength = strength;
    }
  }

  setDynamicBoost(interactionBoost: number): void {
    if (this.bloomPass) {
      this.bloomPass.strength =
        this.baseBloomStrength + Math.max(0, Math.min(0.14, interactionBoost));
    }
  }

  /**
   * Enables or bypasses the multi-pass bloom composer dynamically.
   * When false (Menu or idle gameplay), renders directly to the WebGL backbuffer at 1x cost.
   */
  setBloomActive(active: boolean): void {
    this.bloomActive = active;
  }

  isComposerEnabled(): boolean {
    return this.enabled && this.composer !== null;
  }

  /**
   * Compiles bloom shaders once during lead-in so the very first hit burst has zero stutter.
   */
  warmup(): void {
    if (this.warmedUp || !this.enabled || !this.composer) return;
    this.warmedUp = true;
    try {
      this.composer.render();
    } catch {
      // Ignore if context is temporarily unavailable
    }
  }

  render(): void {
    if (this.enabled && this.composer && this.bloomActive) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  dispose(): void {
    this.disposeComposer();
  }

  private disposeComposer(): void {
    if (this.bloomPass) {
      this.bloomPass.dispose();
      this.bloomPass = null;
    }
    if (this.composer) {
      this.composer.dispose();
      this.composer = null;
    }
    if (this.renderTarget) {
      this.renderTarget.dispose();
      this.renderTarget = null;
    }
    this.warmedUp = false;
  }

  private rebuild(): void {
    this.disposeComposer();

    if (!this.shouldEnableComposer()) {
      this.enabled = false;
      return;
    }

    const dpr = this.renderer.getPixelRatio();
    const physW = Math.max(1, Math.floor(this.width * dpr));
    const physH = Math.max(1, Math.floor(this.height * dpr));
    const isWebGL2 = this.renderer.capabilities.isWebGL2;
    const maxSamples = Math.min(4, this.renderer.capabilities.maxSamples || 4);

    // DPR-aware MSAA: Retina displays (>=2.25x DPR) already have 5x-9x pixel supersampling
    let preferredSamples = 0;
    if (isWebGL2) {
      if (dpr >= 2.25) {
        preferredSamples = this.quality === 'high' ? Math.min(2, maxSamples) : 0;
      } else {
        preferredSamples =
          this.quality === 'high' ? Math.min(4, maxSamples) : Math.min(2, maxSamples);
      }
    }

    const buildWithSamples = (samples: number): boolean => {
      try {
        this.renderTarget = new THREE.WebGLRenderTarget(physW, physH, {
          type: THREE.HalfFloatType,
          samples,
        });

        const composer = new EffectComposer(this.renderer, this.renderTarget);
        // Ping-pong target 2 is only used for full-screen post-FX quads and does NOT need MSAA
        if (composer.renderTarget2) {
          composer.renderTarget2.samples = 0;
        }
        composer.setPixelRatio(dpr);
        composer.setSize(this.width, this.height);

        const renderPass = new RenderPass(this.scene, this.camera);
        composer.addPass(renderPass);

        const bloomScale = this.quality === 'high' ? 0.32 : 0.25;
        this.baseBloomStrength = this.quality === 'high' ? 0.24 : 0.2;
        const bloomPass = new UnrealBloomPass(
          new THREE.Vector2(
            Math.max(1, Math.floor(physW * bloomScale)),
            Math.max(1, Math.floor(physH * bloomScale))
          ),
          this.baseBloomStrength,
          0.36, // tight precision halo radius (no screen wash)
          1.22 // strictly HDR interaction elements trigger bloom
        );
        composer.addPass(bloomPass);

        const outputPass = new OutputPass();
        composer.addPass(outputPass);

        this.composer = composer;
        this.bloomPass = bloomPass;
        this.enabled = true;
        this.warmedUp = false;
        return true;
      } catch {
        this.disposeComposer();
        return false;
      }
    };

    if (!buildWithSamples(preferredSamples)) {
      if (preferredSamples > 0) {
        if (!buildWithSamples(0)) {
          this.enabled = false;
        }
      } else {
        this.enabled = false;
      }
    }
  }
}
