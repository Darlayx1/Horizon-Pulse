import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { GraphicsQuality } from '../types/gameplay';

/**
 * High-Resolution MSAA + Interaction-Only Selective HDR Bloom Pipeline.
 * Uses a multisampled HalfFloat render target (WebGL2 MSAA) with threshold 1.22
 * so sky, matte highway, houses, and idle notes remain razor-sharp with zero fogging,
 * while active tap/hold/slide HDR effects emit a crisp, controlled glow.
 */
export class PostProcessingPipeline {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private renderTarget: THREE.WebGLRenderTarget | null = null;

  private quality: GraphicsQuality = 'balanced';
  private baseBloomStrength = 0.2;
  private enabled = true;
  private width = 1;
  private height = 1;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    quality: GraphicsQuality
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.quality = quality;
    this.width = Math.max(1, window.innerWidth);
    this.height = Math.max(1, window.innerHeight);
    this.rebuild();
  }

  setQuality(quality: GraphicsQuality): void {
    if (this.quality === quality && (this.composer !== null || quality === 'battery')) {
      return;
    }
    this.quality = quality;
    this.rebuild();
  }

  setSize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    if (!this.composer || !this.bloomPass) return;

    const dpr = this.renderer.getPixelRatio();
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(this.width, this.height);

    const bloomScale = this.quality === 'high' ? 0.65 : 0.5;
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

  render(): void {
    if (this.enabled && this.composer) {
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
  }

  private rebuild(): void {
    this.disposeComposer();

    // Battery mode renders directly to the antialiased WebGL backbuffer for crisp 60 FPS
    if (this.quality === 'battery') {
      this.enabled = false;
      return;
    }

    const dpr = this.renderer.getPixelRatio();
    const physW = Math.max(1, Math.floor(this.width * dpr));
    const physH = Math.max(1, Math.floor(this.height * dpr));
    const isWebGL2 = this.renderer.capabilities.isWebGL2;
    const maxSamples = Math.min(4, this.renderer.capabilities.maxSamples || 4);
    const preferredSamples = isWebGL2 ? maxSamples : 0;

    const buildWithSamples = (samples: number): boolean => {
      try {
        this.renderTarget = new THREE.WebGLRenderTarget(physW, physH, {
          type: THREE.HalfFloatType,
          samples,
        });

        const composer = new EffectComposer(this.renderer, this.renderTarget);
        composer.setPixelRatio(dpr);
        composer.setSize(this.width, this.height);

        const renderPass = new RenderPass(this.scene, this.camera);
        composer.addPass(renderPass);

        const bloomScale = this.quality === 'high' ? 0.65 : 0.5;
        this.baseBloomStrength = this.quality === 'high' ? 0.24 : 0.2;
        const bloomPass = new UnrealBloomPass(
          new THREE.Vector2(
            Math.max(1, Math.floor(physW * bloomScale)),
            Math.max(1, Math.floor(physH * bloomScale))
          ),
          this.baseBloomStrength,
          0.34, // tight precision halo radius (no screen wash)
          1.22  // strictly HDR interaction elements trigger bloom
        );
        composer.addPass(bloomPass);

        const outputPass = new OutputPass();
        composer.addPass(outputPass);

        this.composer = composer;
        this.bloomPass = bloomPass;
        this.enabled = true;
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
