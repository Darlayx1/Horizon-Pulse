import * as THREE from 'three';
import type { BiomeConfig } from '../data/biomes';

const SKY_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uTopColor;
  uniform vec3 uMidColor;
  uniform vec3 uHorizonColor;
  uniform float uPulse;
  varying vec3 vWorldPos;

  void main() {
    vec3 dir = normalize(vWorldPos);
    float h = clamp(dir.y, 0.0, 1.0);
    vec3 col = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.28, h));
    col = mix(col, uTopColor, smoothstep(0.24, 0.85, h));
    // Subtle luminous horizon pulse synced to music energy
    float horizonBand = exp(-h * 9.5) * uPulse * 0.14;
    col += vec3(horizonBand);
    gl_FragColor = vec4(col, 1.0);
  }
`;

export class SkyAndAtmosphere {
  readonly group = new THREE.Group();
  private skyMat: THREE.ShaderMaterial;
  private sunMesh: THREE.Mesh;
  private sunHalo: THREE.Sprite;
  private clouds: THREE.Group[] = [];
  private stars: THREE.Points;
  private particles: THREE.Points;
  private particleVel: Float32Array;
  private particleMat: THREE.PointsMaterial;
  private currentBiome: BiomeConfig | null = null;

  constructor(particleCount = 160) {
    // 1. Shader Sky Dome
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTopColor: { value: new THREE.Color('#2478cc') },
        uMidColor: { value: new THREE.Color('#6ab8eb') },
        uHorizonColor: { value: new THREE.Color('#fff1d0') },
        uPulse: { value: 0 },
      },
    });
    const skyDome = new THREE.Mesh(new THREE.SphereGeometry(230, 28, 18), this.skyMat);
    this.group.add(skyDome);

    // 2. Sun / Moon Disc + Soft Atmospheric Halo
    const sunGeo = new THREE.SphereGeometry(7.2, 20, 16);
    const sunMat = new THREE.MeshBasicMaterial({ color: '#fff5cf', fog: false });
    this.sunMesh = new THREE.Mesh(sunGeo, sunMat);
    this.group.add(this.sunMesh);

    const haloTex = this.createRadialGlowTexture();
    this.sunHalo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: haloTex,
        color: '#ffe9b0',
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      })
    );
    this.sunHalo.scale.set(44, 44, 1);
    this.group.add(this.sunHalo);

    // 3. Starfield (visible in twilight/night biomes)
    const starCount = 260;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI * 0.42;
      const r = 195;
      starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPos[i * 3 + 1] = r * Math.cos(phi) + 12;
      starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta) - 30;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    this.stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({
        color: '#e8f3ff',
        size: 1.4,
        transparent: true,
        opacity: 0,
        fog: false,
        depthWrite: false,
      })
    );
    this.group.add(this.stars);

    // 4. Layered 3D Drifting Clouds
    const cloudMat = new THREE.MeshLambertMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.9,
      fog: true,
    });
    const puffGeo = new THREE.IcosahedronGeometry(1, 1);
    for (let i = 0; i < 14; i++) {
      const cg = new THREE.Group();
      const puffs = 3 + (i % 3);
      for (let p = 0; p < puffs; p++) {
        const m = new THREE.Mesh(puffGeo, cloudMat);
        const sx = 3.2 + ((i + p) % 3) * 1.4;
        const sy = 1.6 + (p % 2) * 0.7;
        const sz = 2.4 + (p % 2) * 0.9;
        m.scale.set(sx, sy, sz);
        m.position.set((p - (puffs - 1) / 2) * 3.1, (p % 2) * 0.6, ((p * 7) % 3 - 1) * 0.8);
        cg.add(m);
      }
      cg.position.set(
        (Math.random() - 0.5) * 180,
        24 + Math.random() * 24,
        -40 - Math.random() * 140
      );
      cg.userData.speed = 0.7 + Math.random() * 0.9;
      this.clouds.push(cg);
      this.group.add(cg);
    }

    // 5. Atmospheric Particles (Sakura petals / Autumn leaves / Fireflies / Sunlit dust)
    const pPos = new Float32Array(particleCount * 3);
    this.particleVel = new Float32Array(particleCount * 3);
    for (let i = 0; i < particleCount; i++) {
      pPos[i * 3] = (Math.random() - 0.5) * 34;
      pPos[i * 3 + 1] = 1 + Math.random() * 14;
      pPos[i * 3 + 2] = 6 - Math.random() * 95;
      this.particleVel[i * 3] = (Math.random() - 0.5) * 1.1;
      this.particleVel[i * 3 + 1] = -0.35 - Math.random() * 0.65;
      this.particleVel[i * 3 + 2] = 3.5 + Math.random() * 4.5;
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
    this.particleMat = new THREE.PointsMaterial({
      map: this.createSoftParticleTexture(),
      color: '#fff6d6',
      size: 0.52,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.particles = new THREE.Points(pGeo, this.particleMat);
    this.group.add(this.particles);
  }

  applyBiome(biome: BiomeConfig): void {
    this.currentBiome = biome;
    this.skyMat.uniforms.uTopColor.value.set(biome.skyTop);
    this.skyMat.uniforms.uMidColor.value.set(biome.skyMid);
    this.skyMat.uniforms.uHorizonColor.value.set(biome.skyHorizon);

    const [sx, sy, sz] = biome.sunPosition;
    this.sunMesh.position.set(sx, sy, sz);
    (this.sunMesh.material as THREE.MeshBasicMaterial).color.set(biome.sunColor);
    this.sunHalo.position.set(sx, sy, sz);
    (this.sunHalo.material as THREE.SpriteMaterial).color.set(biome.sunColor);

    const starMat = this.stars.material as THREE.PointsMaterial;
    starMat.opacity = biome.isNight ? 0.92 : 0;

    // Tint clouds harmoniously with biome sky
    const cloudCol = biome.isNight
      ? new THREE.Color('#284366')
      : new THREE.Color(biome.skyHorizon).lerp(new THREE.Color('#ffffff'), 0.65);
    for (const cg of this.clouds) {
      const first = cg.children[0] as THREE.Mesh | undefined;
      if (first) {
        const mat = first.material as THREE.MeshLambertMaterial;
        mat.color.copy(cloudCol);
        mat.opacity = biome.isNight ? 0.45 : 0.9;
        break; // shared material
      }
    }

    this.particleMat.color.set(biome.particleColor);
    this.particleMat.size =
      biome.particleType === 'sakura' || biome.particleType === 'leaves'
        ? 0.62
        : biome.particleType === 'fireflies'
        ? 0.56
        : 0.38;
    this.particleMat.blending =
      biome.particleType === 'fireflies' || biome.particleType === 'embers'
        ? THREE.AdditiveBlending
        : THREE.NormalBlending;
  }

  update(dt: number, elapsed: number, beatEnergy: number, worldSpeed: number): void {
    this.skyMat.uniforms.uPulse.value = THREE.MathUtils.lerp(
      this.skyMat.uniforms.uPulse.value,
      beatEnergy,
      Math.min(1, dt * 10)
    );

    // Gentle halo breathing
    const haloScale = 42 + beatEnergy * 10 + Math.sin(elapsed * 1.4) * 1.8;
    this.sunHalo.scale.set(haloScale, haloScale, 1);

    // Drift clouds gently
    for (const cg of this.clouds) {
      cg.position.x += (cg.userData.speed as number) * dt;
      if (cg.position.x > 105) cg.position.x = -105;
    }

    // Animate atmospheric particles
    const pos = this.particles.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const isFloaty =
      this.currentBiome?.particleType === 'fireflies' ||
      this.currentBiome?.particleType === 'dust';
    const speedFactor = 0.25 + worldSpeed * 0.04;

    for (let i = 0; i < pos.count; i++) {
      const ix = i * 3;
      const sway = Math.sin(elapsed * 1.6 + i * 0.9) * (isFloaty ? 0.55 : 1.15);
      arr[ix] += (this.particleVel[ix] + sway) * dt;
      arr[ix + 1] += (isFloaty ? Math.sin(elapsed * 2.1 + i) * 0.4 : this.particleVel[ix + 1]) * dt;
      arr[ix + 2] += this.particleVel[ix + 2] * speedFactor * dt;

      if (arr[ix + 2] > 10 || arr[ix + 1] < 0.4) {
        arr[ix] = (Math.random() - 0.5) * 34;
        arr[ix + 1] = isFloaty ? 1.2 + Math.random() * 7 : 6 + Math.random() * 11;
        arr[ix + 2] = -78 - Math.random() * 20;
      }
    }
    pos.needsUpdate = true;
  }

  private createRadialGlowTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.28, 'rgba(255,245,215,0.65)');
    g.addColorStop(0.65, 'rgba(255,230,180,0.18)');
    g.addColorStop(1, 'rgba(255,230,180,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  }

  private createSoftParticleTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.85)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  }
}
