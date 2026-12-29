import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { GraphicsQuality } from '../types/gameplay';

/**
 * Adaptive Selective HDR Bloom Pipeline for 60 FPS Desktop & Mobile Rendering.
 * Uses a HalfFloat render target with threshold > 1.0 so ONLY HDR emissive
 * gameplay elements (notes, neon highway rails, judgment line, street lamps,
 * vending displays, hit sparks) emit soft bloom while sky & scenery stay crisp.
 */
export class PostProcessingPipeline {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private renderTarget: THREE.WebGLRenderTarget | null = null;

  private quality: GraphicsQuality = 'balanced';
  private baseBloomStrength = 0.36;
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

    const bloomScale = this.quality === 'high' ? 0.72 : 0.48;
    this.bloomPass.setSize(
      Math.max(1, Math.floor(this.width * bloomScale)),
      Math.max(1, Math.floor(this.height * bloomScale))
    );
  }

  setBloomStrength(strength: number): void {
    this.baseBloomStrength = strength;
    if (this.bloomPass) {
      this.bloomPass.strength = strength;
    }
  }

  setDynamicBoost(boost: number): void {
    if (this.bloomPass) {
      this.bloomPass.strength = this.baseBloomStrength + Math.max(0, Math.min(0.16, boost));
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

    // Battery mode renders directly without post-processing for guaranteed 60 FPS on entry phones
    if (this.quality === 'battery') {
      this.enabled = false;
      return;
    }

    try {
      const isWebGL2 = this.renderer.capabilities.isWebGL2;
      const samples = isWebGL2 && this.quality === 'high' ? 4 : 0;

      this.renderTarget = new THREE.WebGLRenderTarget(this.width, this.height, {
        type: THREE.HalfFloatType,
        samples,
      });

      const composer = new EffectComposer(this.renderer, this.renderTarget);
      composer.setPixelRatio(this.renderer.getPixelRatio());
      composer.setSize(this.width, this.height);

      const renderPass = new RenderPass(this.scene, this.camera);
      composer.addPass(renderPass);

      const bloomScale = this.quality === 'high' ? 0.72 : 0.48;
      this.baseBloomStrength = this.quality === 'high' ? 0.48 : 0.39;
      const bloomPass = new UnrealBloomPass(
        new THREE.Vector2(
          Math.max(1, Math.floor(this.width * bloomScale)),
          Math.max(1, Math.floor(this.height * bloomScale))
        ),
        this.baseBloomStrength, // tuned luminous bloom strength
        0.54, // soft atmospheric halo radius
        1.02 // selective HDR threshold: only emissive objects glow
      );
      composer.addPass(bloomPass);

      const outputPass = new OutputPass();
      composer.addPass(outputPass);

      this.composer = composer;
      this.bloomPass = bloomPass;
      this.enabled = true;
    } catch {
      // Graceful fallback if HalfFloat render target is unsupported on an older GPU
      this.disposeComposer();
      this.enabled = false;
    }
  }
}
