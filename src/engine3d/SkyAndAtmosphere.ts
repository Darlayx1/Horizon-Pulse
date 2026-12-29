import * as THREE from 'three';
import type { BiomeConfig } from '../data/biomes';

const SKY_VERT = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uTopColor;
  uniform vec3 uUpperColor;
  uniform vec3 uMidColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uSunDir;
  uniform vec3 uSunGlowColor;
  uniform float uPulse;
  uniform float uTime;
  uniform float uNight;
  varying vec3 vWorldDir;

  void main() {
    vec3 dir = normalize(vWorldDir);
    float h = clamp(dir.y, 0.0, 1.0);

    // Rich 4-stop sunset/golden-hour vertical gradient
    vec3 col = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.17, h));
    col = mix(col, uUpperColor, smoothstep(0.14, 0.42, h));
    col = mix(col, uTopColor, smoothstep(0.38, 0.84, h));

    // Directional Mie solar scattering glow + warm crepuscular horizon wash
    vec3 sDir = normalize(uSunDir);
    float sunDot = max(0.0, dot(dir, sDir));
    float mieWide = pow(sunDot, 5.0) * 0.34;
    float mieCore = pow(sunDot, 36.0) * 0.48;
    float sunSideHorizon = pow(max(0.0, dot(normalize(vec2(dir.x, dir.z)), normalize(vec2(sDir.x, sDir.z)))), 3.0)
      * exp(-h * 6.5) * 0.24 * (1.0 - uNight * 0.7);

    col += uSunGlowColor * (mieWide + sunSideHorizon);
    col += mix(uSunGlowColor, vec3(1.0, 0.96, 0.88), 0.65) * mieCore;

    // Soft painterly high-altitude wispy sky streaks (zero texture lookups)
    if (h > 0.04) {
      vec2 uv = dir.xz / (h + 0.28);
      float w1 = sin(uv.x * 2.1 + uTime * 0.015) * cos(uv.y * 1.7 - uTime * 0.01);
      float w2 = sin(uv.x * 4.7 - uv.y * 3.1 + uTime * 0.02);
      float wisp = smoothstep(0.15, 0.85, w1 * 0.6 + w2 * 0.4 + 0.25);
      float mask = smoothstep(0.05, 0.22, h) * (1.0 - smoothstep(0.45, 0.82, h));
      vec3 wispCol = mix(uMidColor, uHorizonColor, 0.65) * (1.0 - uNight * 0.55);
      col = mix(col, wispCol, wisp * mask * 0.28);
    }

    // Gentle horizon energy pulse synced to bass beat
    float horizonBand = exp(-h * 10.5) * uPulse * 0.09;
    col += uSunGlowColor * horizonBand;

    gl_FragColor = vec4(col, 1.0);
  }
`;

const FUJI_VERT = /* glsl */ `
  varying vec3 vLocalPos;
  varying vec3 vNormalDir;
  varying float vHeightNorm;
  uniform float uPeakHeight;

  void main() {
    vLocalPos = position;
    vNormalDir = normalize(mat3(modelMatrix) * normal);
    vHeightNorm = clamp(position.y / max(0.001, uPeakHeight), 0.0, 1.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FUJI_FRAG = /* glsl */ `
  uniform vec3 uBaseColor;
  uniform vec3 uSnowColor;
  uniform vec3 uSunDir;
  uniform vec3 uSunTint;
  uniform vec3 uFogColor;
  varying vec3 vLocalPos;
  varying vec3 vNormalDir;
  varying float vHeightNorm;

  void main() {
    float angle = atan(vLocalPos.z, vLocalPos.x);
    // Natural jagged snowline ridges characteristic of Mt. Fuji
    float ridge = sin(angle * 7.0) * 0.048
                + sin(angle * 13.0 + 1.3) * 0.026
                + cos(angle * 21.0 - 0.5) * 0.014;
    float snowLine = 0.63 + ridge;
    float snowMask = smoothstep(snowLine - 0.035, snowLine + 0.03, vHeightNorm);

    // Soft directional sunset lighting across left/right slopes
    float ndl = dot(normalize(vNormalDir), normalize(uSunDir));
    float sunFactor = clamp(ndl * 0.55 + 0.5, 0.0, 1.0);

    vec3 rockLit = mix(uBaseColor * 0.72, mix(uBaseColor, uSunTint, 0.34), sunFactor);
    vec3 snowLit = mix(uSnowColor * vec3(0.84, 0.83, 0.94), uSnowColor * mix(vec3(1.0), uSunTint, 0.25), sunFactor);

    vec3 col = mix(rockLit, snowLit, snowMask);

    // Atmospheric aerial perspective: lower flanks melt gently into horizon mist
    float mist = pow(1.0 - vHeightNorm, 2.15) * 0.72 + 0.14;
    col = mix(col, uFogColor, clamp(mist, 0.0, 0.86));

    gl_FragColor = vec4(col, 1.0);
  }
`;

interface CloudEntry {
  sprite: THREE.Sprite;
  speed: number;
  baseY: number;
}

export class SkyAndAtmosphere {
  readonly group = new THREE.Group();
  private skyMat: THREE.ShaderMaterial;
  private sunMesh: THREE.Mesh;
  private sunHalo: THREE.Sprite;
  private sunBeam: THREE.Sprite;
  private clouds: CloudEntry[] = [];
  private cloudMat: THREE.SpriteMaterial;
  private stars: THREE.Points;

  // Mt. Fuji + panoramic horizon mountains
  private fujiMat: THREE.ShaderMaterial;
  private rangeFarMat: THREE.MeshBasicMaterial;
  private rangeMidMat: THREE.MeshBasicMaterial;

  // Zero-GC InstancedMesh falling petal / atmospheric particle pool
  private petalCount: number;
  private petalMesh: THREE.InstancedMesh;
  private petalMat: THREE.MeshBasicMaterial;
  private px: Float32Array;
  private py: Float32Array;
  private pz: Float32Array;
  private vx: Float32Array;
  private vy: Float32Array;
  private vz: Float32Array;
  private rx: Float32Array;
  private ry: Float32Array;
  private rz: Float32Array;
  private vrx: Float32Array;
  private vry: Float32Array;
  private vrz: Float32Array;
  private pScale: Float32Array;
  private pPhase: Float32Array;
  private dummy = new THREE.Object3D();

  // Zero-GC InstancedMesh peripheral speed-streaks (outside highway corridors, intensified during combo fever)
  private streakCount = 64;
  private streakMesh: THREE.InstancedMesh;
  private streakMat: THREE.MeshBasicMaterial;
  private stx = new Float32Array(64);
  private sty = new Float32Array(64);
  private stz = new Float32Array(64);
  private stSpeed = new Float32Array(64);
  private stLen = new Float32Array(64);

  private currentBiome: BiomeConfig | null = null;

  constructor(particleCount = 165) {
    this.petalCount = Math.max(60, particleCount);

    // 1. 4-Stop Golden Hour Sky Dome
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTopColor: { value: new THREE.Color('#4a619e') },
        uUpperColor: { value: new THREE.Color('#8f79b5') },
        uMidColor: { value: new THREE.Color('#e89cb7') },
        uHorizonColor: { value: new THREE.Color('#ffd29a') },
        uSunDir: { value: new THREE.Vector3(-0.3, 0.14, -0.94).normalize() },
        uSunGlowColor: { value: new THREE.Color('#ffad70') },
        uPulse: { value: 0 },
        uTime: { value: 0 },
        uNight: { value: 0 },
      },
    });
    const skyDome = new THREE.Mesh(new THREE.SphereGeometry(245, 32, 20), this.skyMat);
    this.group.add(skyDome);

    // 2. Low Golden Hour Sun + Layered Atmospheric Glow + Soft Diagonal Sunbeam
    const sunGeo = new THREE.SphereGeometry(5.6, 20, 16);
    const sunMat = new THREE.MeshBasicMaterial({ color: '#fff3d4', fog: false });
    this.sunMesh = new THREE.Mesh(sunGeo, sunMat);
    this.group.add(this.sunMesh);

    const haloTex = this.createRadialGlowTexture();
    this.sunHalo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: haloTex,
        color: '#ffd08f',
        transparent: true,
        opacity: 0.76,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      })
    );
    this.sunHalo.scale.set(62, 62, 1);
    this.group.add(this.sunHalo);

    this.sunBeam = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.createSunbeamTexture(),
        color: '#ffd9a3',
        transparent: true,
        opacity: 0.24,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      })
    );
    this.sunBeam.scale.set(135, 68, 1);
    this.group.add(this.sunBeam);

    // 3. Starfield (visible in twilight/night biomes)
    const starCount = 260;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI * 0.42;
      const r = 205;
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

    // 4. Painterly Soft Layered Clouds (replaces boxy icosahedrons)
    const cloudTex = this.createPainterlyCloudTexture();
    this.cloudMat = new THREE.SpriteMaterial({
      map: cloudTex,
      color: '#ffe4c4',
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      fog: false,
    });
    for (let i = 0; i < 18; i++) {
      const sp = new THREE.Sprite(this.cloudMat);
      const sx = 34 + (i % 5) * 14;
      const sy = sx * (0.36 + (i % 3) * 0.05);
      sp.scale.set(sx, sy, 1);
      const x = -145 + (i / 18) * 290 + (Math.random() - 0.5) * 16;
      const y = 26 + (i % 4) * 11 + Math.random() * 6;
      const z = -155 - (i % 3) * 20;
      sp.position.set(x, y, z);
      this.clouds.push({ sprite: sp, speed: 0.45 + (i % 4) * 0.22, baseY: y });
      this.group.add(sp);
    }

    // 5. Iconic Snow-Capped Mt. Fuji Silhouette & Panoramic Horizon Ranges
    this.fujiMat = new THREE.ShaderMaterial({
      vertexShader: FUJI_VERT,
      fragmentShader: FUJI_FRAG,
      fog: false,
      uniforms: {
        uBaseColor: { value: new THREE.Color('#8d7599') },
        uSnowColor: { value: new THREE.Color('#fff3f0') },
        uSunDir: { value: new THREE.Vector3(-0.35, 0.25, -0.9).normalize() },
        uSunTint: { value: new THREE.Color('#ffbf80') },
        uFogColor: { value: new THREE.Color('#eab6a8') },
        uPeakHeight: { value: 1.0 },
      },
    });
    const fujiGeo = this.createMtFujiGeometry();
    const fujiMesh = new THREE.Mesh(fujiGeo, this.fujiMat);
    // Positioned majestically behind the vanishing point, slightly right-of-center like photo-2.jpg
    fujiMesh.position.set(17, -1.5, -184);
    fujiMesh.scale.set(62, 34, 52);
    this.group.add(fujiMesh);

    this.rangeFarMat = new THREE.MeshBasicMaterial({
      color: '#a387a6',
      fog: false,
    });
    this.rangeMidMat = new THREE.MeshBasicMaterial({
      color: '#88748f',
      fog: true,
    });
    this.buildHorizonMountainRanges();

    // 6. Object-Pooled InstancedMesh Falling Sakura Petals (1 Draw Call, Zero GC)
    const petalGeo = this.createSakuraPetalGeometry();
    this.petalMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      fog: true,
    });
    this.petalMesh = new THREE.InstancedMesh(petalGeo, this.petalMat, this.petalCount);
    this.petalMesh.frustumCulled = false;

    this.px = new Float32Array(this.petalCount);
    this.py = new Float32Array(this.petalCount);
    this.pz = new Float32Array(this.petalCount);
    this.vx = new Float32Array(this.petalCount);
    this.vy = new Float32Array(this.petalCount);
    this.vz = new Float32Array(this.petalCount);
    this.rx = new Float32Array(this.petalCount);
    this.ry = new Float32Array(this.petalCount);
    this.rz = new Float32Array(this.petalCount);
    this.vrx = new Float32Array(this.petalCount);
    this.vry = new Float32Array(this.petalCount);
    this.vrz = new Float32Array(this.petalCount);
    this.pScale = new Float32Array(this.petalCount);
    this.pPhase = new Float32Array(this.petalCount);

    for (let i = 0; i < this.petalCount; i++) {
      this.resetPetal(i, true);
    }
    this.group.add(this.petalMesh);

    // 7. Peripheral Combo-Fever Speed-Streaks (strictly outside central note highway)
    const streakGeo = new THREE.BoxGeometry(0.036, 0.036, 1.0);
    this.streakMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: true,
    });
    this.streakMesh = new THREE.InstancedMesh(streakGeo, this.streakMat, this.streakCount);
    this.streakMesh.frustumCulled = false;
    for (let i = 0; i < this.streakCount; i++) {
      this.resetStreak(i, true);
    }
    this.group.add(this.streakMesh);
  }

  applyBiome(biome: BiomeConfig): void {
    this.currentBiome = biome;

    this.skyMat.uniforms.uTopColor.value.set(biome.skyTop);
    this.skyMat.uniforms.uUpperColor.value.set(biome.skyUpper);
    this.skyMat.uniforms.uMidColor.value.set(biome.skyMid);
    this.skyMat.uniforms.uHorizonColor.value.set(biome.skyHorizon);
    this.skyMat.uniforms.uSunGlowColor.value.set(biome.sunGlowColor);
    this.skyMat.uniforms.uNight.value = biome.isNight ? 1.0 : 0.0;

    const [sx, sy, sz] = biome.sunPosition;
    const sunDir = new THREE.Vector3(sx, sy, sz).normalize();
    this.skyMat.uniforms.uSunDir.value.copy(sunDir);

    this.sunMesh.position.set(sx, sy, sz);
    (this.sunMesh.material as THREE.MeshBasicMaterial).color.set(biome.sunColor);
    this.sunHalo.position.set(sx, sy, sz);
    (this.sunHalo.material as THREE.SpriteMaterial).color.set(biome.sunGlowColor);
    this.sunBeam.position.set(sx * 0.72, sy * 0.78 + 4, sz * 0.92);
    (this.sunBeam.material as THREE.SpriteMaterial).color.set(biome.sunColor);
    (this.sunBeam.material as THREE.SpriteMaterial).opacity = biome.isNight ? 0.06 : 0.24;

    // Mt. Fuji & mountain range harmony
    this.fujiMat.uniforms.uBaseColor.value.set(biome.fujiBaseColor);
    this.fujiMat.uniforms.uSnowColor.value.set(biome.fujiSnowColor);
    this.fujiMat.uniforms.uSunDir.value.copy(sunDir);
    this.fujiMat.uniforms.uSunTint.value.set(biome.dirLightColor);
    this.fujiMat.uniforms.uFogColor.value.set(biome.fogColor);

    this.rangeFarMat.color
      .set(biome.hillFarColor)
      .lerp(new THREE.Color(biome.fogColor), 0.36);
    this.rangeMidMat.color.set(biome.hillNearColor);

    const starMat = this.stars.material as THREE.PointsMaterial;
    starMat.opacity = biome.isNight ? 0.92 : 0;

    // Tint clouds harmoniously with biome sky
    this.cloudMat.color.set(biome.cloudLightColor);
    this.cloudMat.opacity = biome.isNight ? 0.32 : 0.78;

    // Recolor pooled InstancedMesh petals per biome
    const isAdditive = biome.particleType === 'fireflies' || biome.particleType === 'embers';
    this.petalMat.blending = isAdditive ? THREE.AdditiveBlending : THREE.NormalBlending;
    this.petalMat.opacity = biome.particleType === 'dust' ? 0.55 : 0.88;

    const palette =
      biome.particleType === 'sakura'
        ? ['#ffc2d6', '#ffdce9', '#f495b7', '#ffeef5']
        : biome.particleType === 'leaves'
        ? ['#e8682c', '#f59b2a', '#d44528', '#f5c23b']
        : [biome.particleColor, biome.sunColor, biome.particleColor];

    const col = new THREE.Color();
    for (let i = 0; i < this.petalCount; i++) {
      col.set(palette[i % palette.length]);
      if (isAdditive) col.multiplyScalar(1.35);
      this.petalMesh.setColorAt(i, col);
    }
    if (this.petalMesh.instanceColor) {
      this.petalMesh.instanceColor.needsUpdate = true;
    }

    // Harmonize peripheral speed-streaks with biome accents + electric cyan/gold highlights
    const streakPalette = [biome.uiAccent, biome.uiAccentWarm, '#38e8ff', '#fff7d6'];
    for (let i = 0; i < this.streakCount; i++) {
      col.set(streakPalette[i % streakPalette.length]).multiplyScalar(1.45);
      this.streakMesh.setColorAt(i, col);
    }
    if (this.streakMesh.instanceColor) {
      this.streakMesh.instanceColor.needsUpdate = true;
    }
  }

  update(
    dt: number,
    elapsed: number,
    beatEnergy: number,
    worldSpeed: number,
    comboFever = 0
  ): void {
    this.skyMat.uniforms.uTime.value = elapsed;
    this.skyMat.uniforms.uPulse.value = THREE.MathUtils.lerp(
      this.skyMat.uniforms.uPulse.value,
      beatEnergy,
      Math.min(1, dt * 10)
    );

    // Gentle halo breathing synced to beat
    const haloScale = 58 + beatEnergy * 11 + Math.sin(elapsed * 1.3) * 2.0;
    this.sunHalo.scale.set(haloScale, haloScale, 1);

    // Drift soft clouds serenely
    for (const c of this.clouds) {
      c.sprite.position.x += c.speed * dt;
      if (c.sprite.position.x > 160) c.sprite.position.x = -160;
    }

    // Update InstancedMesh pooled sakura petals / atmospheric particles (zero heap alloc)
    const isFloaty =
      this.currentBiome?.particleType === 'fireflies' ||
      this.currentBiome?.particleType === 'dust';
    const speedFactor = 0.22 + worldSpeed * 0.032;

    for (let i = 0; i < this.petalCount; i++) {
      const phase = this.pPhase[i];
      const flutterX = Math.sin(elapsed * 1.45 + phase) * (isFloaty ? 0.55 : 1.35);
      const flutterY = isFloaty
        ? Math.sin(elapsed * 1.9 + phase) * 0.45
        : this.vy[i] + Math.cos(elapsed * 2.2 + phase) * 0.22;

      this.px[i] += (this.vx[i] + flutterX) * dt;
      this.py[i] += flutterY * dt;
      this.pz[i] += this.vz[i] * speedFactor * dt;

      this.rx[i] += this.vrx[i] * dt;
      this.ry[i] += this.vry[i] * dt;
      this.rz[i] += this.vrz[i] * dt;

      if (this.pz[i] > 1.8 || this.py[i] < 0.35 || Math.abs(this.px[i]) > 28) {
        this.resetPetal(i, false);
      }

      this.dummy.position.set(this.px[i], this.py[i], this.pz[i]);
      this.dummy.rotation.set(this.rx[i], this.ry[i], this.rz[i]);
      const sc = this.pScale[i];
      this.dummy.scale.set(sc, sc, sc);
      this.dummy.updateMatrix();
      this.petalMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.petalMesh.instanceMatrix.needsUpdate = true;

    // Update peripheral combo-fever speed-streaks (subtle at low combo, electric during high combo fever)
    const targetOpacity = Math.min(0.78, 0.1 + comboFever * 0.48 + beatEnergy * 0.22);
    this.streakMat.opacity = THREE.MathUtils.lerp(
      this.streakMat.opacity,
      targetOpacity,
      Math.min(1, dt * 8)
    );
    if (this.streakMat.opacity > 0.015) {
      const flowMul = (1.1 + worldSpeed * 0.09) * (1.0 + comboFever * 0.75 + beatEnergy * 0.3);
      for (let i = 0; i < this.streakCount; i++) {
        this.stz[i] += this.stSpeed[i] * flowMul * dt;
        if (this.stz[i] > 1.8) {
          this.resetStreak(i, false);
        }
        const zLen = this.stLen[i] * (0.9 + comboFever * 0.9 + beatEnergy * 0.4);
        this.dummy.position.set(this.stx[i], this.sty[i], this.stz[i]);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(1, 1, zLen);
        this.dummy.updateMatrix();
        this.streakMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.streakMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private resetStreak(i: number, initialSpread: boolean): void {
    const side = i % 2 === 0 ? -1 : 1;
    // Keep strictly outside the central 4-lane highway (|x| >= 5.2) and ahead of camera
    this.stx[i] = side * (5.2 + Math.random() * 11.5);
    this.sty[i] = 0.65 + Math.random() * 6.8;
    this.stz[i] = initialSpread ? -1.5 - Math.random() * 92 : -78 - Math.random() * 34;
    this.stSpeed[i] = 16 + Math.random() * 18;
    this.stLen[i] = 1.6 + Math.random() * 2.8;
  }

  private resetPetal(i: number, initialSpread: boolean): void {
    // Keep central rhythm highway clear for note readability:
    // ~76% spawn on left/right roadside corridors or upper sky, ~24% drift gently high across screen
    const band = Math.random();
    let x: number;
    let y: number;
    let z: number;

    if (band < 0.38) {
      // Left corridor
      x = -4.2 - Math.random() * 14.5;
      y = 1.6 + Math.random() * 9.5;
    } else if (band < 0.76) {
      // Right corridor
      x = 4.2 + Math.random() * 14.5;
      y = 1.6 + Math.random() * 9.5;
    } else {
      // High gentle diagonal cross-screen breeze (stays above notes near horizon)
      x = (Math.random() - 0.5) * 14;
      y = 4.6 + Math.random() * 7.2;
    }

    z = initialSpread ? -2.0 - Math.random() * 84 : -70 - Math.random() * 24;

    this.px[i] = x;
    this.py[i] = y;
    this.pz[i] = z;

    // Soft wind drifting left -> right like golden hour breeze
    this.vx[i] = 0.35 + Math.random() * 0.95;
    this.vy[i] = -0.38 - Math.random() * 0.58;
    this.vz[i] = 3.2 + Math.random() * 4.2;

    this.rx[i] = Math.random() * Math.PI * 2;
    this.ry[i] = Math.random() * Math.PI * 2;
    this.rz[i] = Math.random() * Math.PI * 2;
    this.vrx[i] = (Math.random() - 0.5) * 2.8;
    this.vry[i] = (Math.random() - 0.5) * 2.4;
    this.vrz[i] = (Math.random() - 0.5) * 2.2;

    // Refined petal scale balanced for closer gameplay camera perspective
    this.pScale[i] = 0.85 + Math.random() * 0.8;
    this.pPhase[i] = Math.random() * Math.PI * 2;
  }

  /**
   * Builds authentic concave-sloped Mt. Fuji LatheGeometry normalized to height 1.0.
   */
  private createMtFujiGeometry(): THREE.LatheGeometry {
    const pts: THREE.Vector2[] = [];
    const steps = 16;
    const rTop = 0.075; // volcanic crater rim
    const rBase = 1.05;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps; // 0 = base, 1 = summit
      const r = rTop + (rBase - rTop) * Math.pow(1 - t, 1.52);
      pts.push(new THREE.Vector2(r, t));
    }
    // Slight crater dip at top
    pts.push(new THREE.Vector2(0.0, 0.975));
    const geo = new THREE.LatheGeometry(pts, 36);
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Builds soft multi-layered mountain silhouettes flanking Mt. Fuji on left & right horizons.
   */
  private buildHorizonMountainRanges(): void {
    const buildRidge = (
      points: Array<[number, number]>,
      z: number,
      mat: THREE.Material
    ): THREE.Mesh => {
      const shape = new THREE.Shape();
      shape.moveTo(points[0][0], -6);
      for (const [x, y] of points) {
        shape.lineTo(x, y);
      }
      shape.lineTo(points[points.length - 1][0], -6);
      shape.closePath();
      const geo = new THREE.ShapeGeometry(shape);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(0, -1, z);
      return mesh;
    };

    // Far majestic range framing Mt. Fuji on both flanks (open valley around center)
    const farRange = buildRidge(
      [
        [-220, 6],
        [-170, 26],
        [-132, 18],
        [-94, 30],
        [-58, 17],
        [-26, 7],
        [4, 4],
        [44, 11],
        [82, 23],
        [118, 31],
        [156, 22],
        [195, 29],
        [235, 8],
      ],
      -172,
      this.rangeFarMat
    );
    this.group.add(farRange);

    // Mid-distance wooded foothills for atmospheric depth
    const midRange = buildRidge(
      [
        [-200, 4],
        [-145, 16],
        [-105, 11],
        [-72, 17],
        [-40, 7],
        [-16, 1.2],
        [18, 1.2],
        [48, 8],
        [84, 15],
        [124, 12],
        [164, 19],
        [210, 5],
      ],
      -138,
      this.rangeMidMat
    );
    this.group.add(midRange);
  }

  /**
   * Curved, notched cherry blossom petal geometry (lightweight 6 triangles).
   */
  private createSakuraPetalGeometry(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    // Stylized cupped heart-like sakura petal
    const verts = new Float32Array([
      // Base tip -> mid-left -> top-left lobe -> top notch -> top-right lobe -> mid-right -> center
      0.0, -0.17, 0.015,     // 0 base
      -0.11, -0.02, 0.0,     // 1 mid-left
      -0.085, 0.14, 0.025,   // 2 top-left
      0.0, 0.09, 0.015,      // 3 top-notch
      0.085, 0.14, 0.025,    // 4 top-right
      0.11, -0.02, 0.0,      // 5 mid-right
      0.0, 0.0, -0.012,      // 6 cupped center
    ]);
    const indices = [
      0, 1, 6,
      1, 2, 6,
      2, 3, 6,
      3, 4, 6,
      4, 5, 6,
      5, 0, 6,
    ];
    geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createPainterlyCloudTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 256, 128);

    // Layered soft glowing puffs (sunlit top, warm shaded base)
    const puffs: Array<[number, number, number, number, string, string]> = [
      [82, 74, 54, 30, 'rgba(255,244,232,0.85)', 'rgba(182,148,196,0.0)'],
      [130, 56, 62, 38, 'rgba(255,250,242,0.92)', 'rgba(218,176,204,0.0)'],
      [176, 72, 50, 28, 'rgba(255,242,226,0.82)', 'rgba(182,148,196,0.0)'],
      [54, 84, 36, 20, 'rgba(255,232,214,0.72)', 'rgba(182,148,196,0.0)'],
      [198, 82, 34, 19, 'rgba(255,232,214,0.68)', 'rgba(182,148,196,0.0)'],
      [126, 80, 74, 24, 'rgba(235,192,210,0.65)', 'rgba(170,136,184,0.0)'],
    ];

    for (const [cx, cy, rx, ry, inner, outer] of puffs) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, ry / rx);
      const g = ctx.createRadialGradient(0, -rx * 0.15, rx * 0.08, 0, 0, rx);
      g.addColorStop(0, inner);
      g.addColorStop(0.55, inner.replace(/[\d.]+\)$/, '0.45)'));
      g.addColorStop(1, outer);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createRadialGlowTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(64, 64, 3, 64, 64, 64);
    g.addColorStop(0, 'rgba(255,255,245,1)');
    g.addColorStop(0.24, 'rgba(255,236,195,0.72)');
    g.addColorStop(0.58, 'rgba(255,196,142,0.22)');
    g.addColorStop(1, 'rgba(255,176,120,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  }

  private createSunbeamTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(84, 52, 6, 118, 66, 132);
    g.addColorStop(0, 'rgba(255,242,208,0.85)');
    g.addColorStop(0.35, 'rgba(255,205,152,0.34)');
    g.addColorStop(1, 'rgba(255,180,128,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 128);
    return new THREE.CanvasTexture(c);
  }
}
