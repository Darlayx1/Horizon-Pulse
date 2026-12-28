import * as THREE from 'three';
import type { BiomeConfig } from '../data/biomes';

/**
 * Procedural PBR Texture & Realistic 3D Neighborhood World Builder.
 * Builds pooled roadside segments with detailed multi-story houses (pitched roofs,
 * chimneys, porches, glowing windows, wooden fences), layered trees (oak, sakura,
 * palm, maple, pine), classic streetlamps, flowering hedges, and rolling hills.
 */

const SEGMENT_LENGTH = 18;
const SEGMENT_COUNT = 13;

interface ProceduralTextures {
  grass: THREE.CanvasTexture;
  roof: THREE.CanvasTexture;
  wall: THREE.CanvasTexture;
  windowLit: THREE.CanvasTexture;
  sidewalk: THREE.CanvasTexture;
}

function makeTextures(): ProceduralTextures {
  // 1. Organic sunlit grass texture
  const gCan = document.createElement('canvas');
  gCan.width = 256; gCan.height = 256;
  const gCtx = gCan.getContext('2d')!;
  gCtx.fillStyle = '#ffffff';
  gCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 1600; i++) {
    const shade = 215 + Math.floor(Math.random() * 40);
    gCtx.fillStyle = `rgb(${shade - 10},${shade},${shade - 14})`;
    gCtx.fillRect(Math.random() * 256, Math.random() * 256, 3 + Math.random() * 5, 3 + Math.random() * 5);
  }
  const grass = new THREE.CanvasTexture(gCan);
  grass.wrapS = grass.wrapT = THREE.RepeatWrapping;
  grass.repeat.set(16, 24);

  // 2. Shingled roof tile texture
  const rCan = document.createElement('canvas');
  rCan.width = 128; rCan.height = 128;
  const rCtx = rCan.getContext('2d')!;
  rCtx.fillStyle = '#efefef';
  rCtx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 16) {
    rCtx.fillStyle = 'rgba(0,0,0,0.16)';
    rCtx.fillRect(0, y, 128, 3);
    const offset = (y / 16) % 2 === 0 ? 0 : 12;
    for (let x = offset; x < 128; x += 24) {
      rCtx.fillStyle = 'rgba(0,0,0,0.1)';
      rCtx.fillRect(x, y, 2, 16);
    }
  }
  const roof = new THREE.CanvasTexture(rCan);
  roof.wrapS = roof.wrapT = THREE.RepeatWrapping;
  roof.repeat.set(3, 2);

  // 3. Subtle architectural plaster / siding texture
  const wCan = document.createElement('canvas');
  wCan.width = 128; wCan.height = 128;
  const wCtx = wCan.getContext('2d')!;
  wCtx.fillStyle = '#f8f8f8';
  wCtx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 16) {
    wCtx.fillStyle = 'rgba(0,0,0,0.05)';
    wCtx.fillRect(0, y, 128, 2);
  }
  const wall = new THREE.CanvasTexture(wCan);
  wall.wrapS = wall.wrapT = THREE.RepeatWrapping;
  wall.repeat.set(2, 2);

  // 4. Framed architectural window texture with mullions & warm interior gradient
  const winCan = document.createElement('canvas');
  winCan.width = 64; winCan.height = 64;
  const winCtx = winCan.getContext('2d')!;
  const grad = winCtx.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0, '#fff7dc');
  grad.addColorStop(1, '#e8c47a');
  winCtx.fillStyle = grad;
  winCtx.fillRect(4, 4, 56, 56);
  winCtx.strokeStyle = '#473d35';
  winCtx.lineWidth = 6;
  winCtx.strokeRect(3, 3, 58, 58);
  winCtx.lineWidth = 3;
  winCtx.beginPath();
  winCtx.moveTo(32, 4); winCtx.lineTo(32, 60);
  winCtx.moveTo(4, 32); winCtx.lineTo(60, 32);
  winCtx.stroke();
  const windowLit = new THREE.CanvasTexture(winCan);

  // 5. Paved sidewalk tiles
  const sCan = document.createElement('canvas');
  sCan.width = 128; sCan.height = 128;
  const sCtx = sCan.getContext('2d')!;
  sCtx.fillStyle = '#ececec';
  sCtx.fillRect(0, 0, 128, 128);
  sCtx.strokeStyle = 'rgba(0,0,0,0.14)';
  sCtx.lineWidth = 2;
  for (let y = 0; y <= 128; y += 32) {
    sCtx.beginPath(); sCtx.moveTo(0, y); sCtx.lineTo(128, y); sCtx.stroke();
  }
  for (let x = 0; x <= 128; x += 32) {
    sCtx.beginPath(); sCtx.moveTo(x, 0); sCtx.lineTo(x, 128); sCtx.stroke();
  }
  const sidewalk = new THREE.CanvasTexture(sCan);
  sidewalk.wrapS = sidewalk.wrapT = THREE.RepeatWrapping;
  sidewalk.repeat.set(1, 24);

  return { grass, roof, wall, windowLit, sidewalk };
}

function seededRand(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export class WorldBuilder {
  readonly group = new THREE.Group();
  private textures: ProceduralTextures;
  private groundMesh: THREE.Mesh;
  private sidewalkLeft: THREE.Mesh;
  private sidewalkRight: THREE.Mesh;
  private hillGroup = new THREE.Group();
  private segments: THREE.Group[] = [];
  private segmentContainer = new THREE.Group();

  // Biome-recolorable shared materials
  private groundMat: THREE.MeshStandardMaterial;
  private sidewalkMat: THREE.MeshStandardMaterial;
  private hillNearMat: THREE.MeshLambertMaterial;
  private hillFarMat: THREE.MeshLambertMaterial;
  private windowMat: THREE.MeshStandardMaterial;
  private lampBulbMat: THREE.MeshStandardMaterial;
  private lampHaloMat: THREE.SpriteMaterial;
  private lampHaloTex: THREE.CanvasTexture;

  constructor() {
    this.textures = makeTextures();

    // Shared materials
    this.groundMat = new THREE.MeshStandardMaterial({
      color: '#6fa84f',
      map: this.textures.grass,
      roughness: 0.94,
      metalness: 0.0,
    });
    this.sidewalkMat = new THREE.MeshStandardMaterial({
      color: '#d8d2c5',
      map: this.textures.sidewalk,
      roughness: 0.88,
    });
    this.hillNearMat = new THREE.MeshLambertMaterial({ color: '#5c9759' });
    this.hillFarMat = new THREE.MeshLambertMaterial({ color: '#7eb2b8' });
    this.windowMat = new THREE.MeshStandardMaterial({
      map: this.textures.windowLit,
      color: '#ffffff',
      emissive: new THREE.Color('#ffd485'),
      emissiveIntensity: 0.2,
      roughness: 0.25,
    });
    this.lampBulbMat = new THREE.MeshStandardMaterial({
      color: '#fff6dc',
      emissive: new THREE.Color('#ffcb6b'),
      emissiveIntensity: 0.4,
      roughness: 0.2,
    });
    this.lampHaloTex = this.createLampHaloTexture();
    this.lampHaloMat = new THREE.SpriteMaterial({
      map: this.lampHaloTex,
      color: '#ffd98a',
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    // 1. Ground plane
    this.groundMesh = new THREE.Mesh(new THREE.PlaneGeometry(320, 320), this.groundMat);
    this.groundMesh.rotation.x = -Math.PI / 2;
    this.groundMesh.position.set(0, -0.22, -95);
    this.groundMesh.receiveShadow = true;
    this.group.add(this.groundMesh);

    // 2. Left & Right Scenic Sidewalks bordering the 4-lane highway
    const swGeo = new THREE.BoxGeometry(2.8, 0.26, 260);
    this.sidewalkLeft = new THREE.Mesh(swGeo, this.sidewalkMat);
    this.sidewalkLeft.position.set(-5.05, -0.08, -95);
    this.sidewalkRight = new THREE.Mesh(swGeo, this.sidewalkMat);
    this.sidewalkRight.position.set(5.05, -0.08, -95);
    this.group.add(this.sidewalkLeft, this.sidewalkRight);

    // 3. Scenic Distant Hills & Mountains on Horizon
    this.buildHorizonHills();
    this.group.add(this.hillGroup);

    // 4. Pooled scrolling roadside neighborhood segments
    this.group.add(this.segmentContainer);
  }

  applyBiome(biome: BiomeConfig): void {
    this.groundMat.color.set(biome.groundColor);
    this.sidewalkMat.color.set(biome.sidewalkColor);
    this.hillNearMat.color.set(biome.hillNearColor);
    this.hillFarMat.color.set(biome.hillFarColor);

    this.windowMat.emissive.set(biome.windowColor);
    this.windowMat.emissiveIntensity = biome.windowGlow;
    this.lampBulbMat.emissiveIntensity = biome.streetLampGlow ? 2.4 : 0.25;
    this.lampHaloMat.opacity = biome.streetLampGlow ? 0.78 : 0.0;

    // Rebuild roadside segments with biome-specific trees & house palettes
    this.rebuildSegments(biome);
  }

  update(dt: number, worldSpeed: number): void {
    const move = worldSpeed * dt;
    this.textures.grass.offset.y += move * 0.065;
    this.textures.sidewalk.offset.y += move * 0.085;

    const totalLen = SEGMENT_LENGTH * SEGMENT_COUNT;
    for (const seg of this.segments) {
      seg.position.z += move;
      if (seg.position.z > 24) {
        seg.position.z -= totalLen;
      }
    }
  }

  private buildHorizonHills(): void {
    const hillGeo = new THREE.ConeGeometry(1, 1, 7);
    const farSpecs = [
      [-92, 24, -155, 62], [-38, 19, -168, 52], [35, 22, -165, 56],
      [94, 27, -152, 65], [-125, 20, -100, 48], [125, 21, -98, 50],
    ];
    for (const [x, h, z, r] of farSpecs) {
      const m = new THREE.Mesh(hillGeo, this.hillFarMat);
      m.scale.set(r, h, r * 0.75);
      m.position.set(x, h * 0.44 - 0.5, z);
      m.rotation.y = x * 0.1;
      this.hillGroup.add(m);
    }

    const nearSpecs = [
      [-65, 11, -118, 36], [-80, 13, -64, 34], [66, 12, -112, 38],
      [82, 14, -58, 35], [-74, 10, -20, 30], [74, 10, -18, 30],
    ];
    for (const [x, h, z, r] of nearSpecs) {
      const m = new THREE.Mesh(hillGeo, this.hillNearMat);
      m.scale.set(r, h, r * 0.8);
      m.position.set(x, h * 0.42 - 0.4, z);
      m.rotation.y = z * 0.15;
      this.hillGroup.add(m);
    }
  }

  private rebuildSegments(biome: BiomeConfig): void {
    // Clean up old segment groups
    for (const seg of this.segments) {
      this.segmentContainer.remove(seg);
    }
    this.segments = [];

    // Shared geometries & biome materials to keep memory & draw calls lean
    const trunkMat = new THREE.MeshStandardMaterial({ color: '#6b4a33', roughness: 0.92 });
    const fenceMat = new THREE.MeshStandardMaterial({
      color: biome.isNight ? '#6d7785' : '#e6dfd3',
      roughness: 0.85,
    });
    const bushMat = new THREE.MeshStandardMaterial({
      color: biome.isNight ? '#1d443d' : '#4d8a3f',
      roughness: 0.9,
    });
    const lampPoleMat = new THREE.MeshStandardMaterial({
      color: '#2d3748',
      roughness: 0.4,
      metalness: 0.65,
    });

    const foliageMats = biome.treeFoliageColors.map(
      (col) => new THREE.MeshStandardMaterial({ color: col, roughness: 0.84 })
    );
    const wallMats = biome.houseWallColors.map(
      (col) =>
        new THREE.MeshStandardMaterial({
          color: col,
          map: this.textures.wall,
          roughness: 0.86,
        })
    );
    const roofMats = biome.houseRoofColors.map(
      (col) =>
        new THREE.MeshStandardMaterial({
          color: col,
          map: this.textures.roof,
          roughness: 0.78,
        })
    );
    const doorMat = new THREE.MeshStandardMaterial({ color: '#5c3c28', roughness: 0.78 });

    // Reusable low-poly-but-crisp geometries
    const houseBodyGeo = new THREE.BoxGeometry(1, 1, 1);
    const gableRoofGeo = new THREE.ConeGeometry(0.76, 0.65, 4);
    const windowGeo = new THREE.PlaneGeometry(1, 1);
    const crownGeo = new THREE.DodecahedronGeometry(1, 1);
    const pineGeo = new THREE.ConeGeometry(1, 1.8, 7);
    const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 1, 7);

    for (let i = 0; i < SEGMENT_COUNT; i++) {
      const rand = seededRand(1000 + i * 97);
      const seg = new THREE.Group();
      seg.position.z = 16 - i * SEGMENT_LENGTH;

      // Build both sides (-1 = left, +1 = right)
      for (const side of [-1, 1] as const) {
        // 1. Detailed House / Villa (slightly staggered per segment)
        const house = this.createHouse({
          rand,
          side,
          wallMat: wallMats[Math.floor(rand() * wallMats.length)],
          roofMat: roofMats[Math.floor(rand() * roofMats.length)],
          doorMat,
          fenceMat,
          houseBodyGeo,
          gableRoofGeo,
          windowGeo,
        });
        house.position.set(
          side * (12.8 + rand() * 3.8),
          -0.2,
          (rand() - 0.5) * 5.2
        );
        // Face slightly toward the highway for welcoming neighborhood feel
        house.rotation.y = side === -1 ? Math.PI * 0.5 + (rand() - 0.5) * 0.14 : -Math.PI * 0.5 + (rand() - 0.5) * 0.14;
        seg.add(house);

        // Second backdrop house further out for depth
        if (i % 2 === 0) {
          const backHouse = this.createHouse({
            rand,
            side,
            wallMat: wallMats[Math.floor(rand() * wallMats.length)],
            roofMat: roofMats[Math.floor(rand() * roofMats.length)],
            doorMat,
            fenceMat,
            houseBodyGeo,
            gableRoofGeo,
            windowGeo,
            compact: true,
          });
          backHouse.position.set(side * (24.5 + rand() * 6.5), -0.2, (rand() - 0.5) * 7.5);
          backHouse.rotation.y = side === -1 ? Math.PI * 0.45 : -Math.PI * 0.45;
          seg.add(backHouse);
        }

        // 2. Roadside Hero Trees (2 per side per segment)
        for (let t = 0; t < 2; t++) {
          const fMat = foliageMats[Math.floor(rand() * foliageMats.length)];
          const tree = this.createTree(biome.treeStyle, rand, trunkGeo, crownGeo, pineGeo, trunkMat, fMat);
          const xOff = t === 0 ? 7.2 + rand() * 1.4 : 18.2 + rand() * 5.2;
          const zOff = (t === 0 ? -5.0 : 4.2) + (rand() - 0.5) * 4.0;
          tree.position.set(side * xOff, -0.2, zOff);
          seg.add(tree);
        }

        // 3. Decorative Hedges & Flower Bushes along sidewalk edge
        for (let b = 0; b < 2; b++) {
          const bush = new THREE.Mesh(crownGeo, bushMat);
          const s = 0.65 + rand() * 0.45;
          bush.scale.set(s * 1.25, s * 0.72, s * 1.1);
          bush.position.set(side * (6.7 + rand() * 0.8), s * 0.35 - 0.15, -6 + b * 9 + rand() * 2);
          seg.add(bush);
        }

        // 4. Classic Street Lamp (alternating sides every segment)
        if ((i + (side === 1 ? 1 : 0)) % 2 === 0) {
          const lamp = this.createStreetLamp(side, lampPoleMat);
          lamp.position.set(side * 6.1, -0.1, 0);
          seg.add(lamp);
        }
      }

      this.segments.push(seg);
      this.segmentContainer.add(seg);
    }
  }

  private createHouse(opts: {
    rand: () => number;
    side: -1 | 1;
    wallMat: THREE.Material;
    roofMat: THREE.Material;
    doorMat: THREE.Material;
    fenceMat: THREE.Material;
    houseBodyGeo: THREE.BoxGeometry;
    gableRoofGeo: THREE.ConeGeometry;
    windowGeo: THREE.PlaneGeometry;
    compact?: boolean;
  }): THREE.Group {
    const { rand, wallMat, roofMat, doorMat, fenceMat, houseBodyGeo, gableRoofGeo, windowGeo, compact } = opts;
    const g = new THREE.Group();
    const isTwoStory = !compact && rand() > 0.42;
    const w = 4.4 + rand() * 1.8;
    const d = 4.0 + rand() * 1.6;
    const h = isTwoStory ? 4.6 + rand() * 0.9 : 2.9 + rand() * 0.6;

    // Main building body
    const body = new THREE.Mesh(houseBodyGeo, wallMat);
    body.scale.set(w, h, d);
    body.position.y = h * 0.5;
    g.add(body);

    // Pitched Hip/Gable Roof
    const roofH = 2.0 + rand() * 0.7;
    const roof = new THREE.Mesh(gableRoofGeo, roofMat);
    roof.rotation.y = Math.PI * 0.25;
    roof.scale.set(w * 1.1, roofH / 0.65, d * 1.1);
    roof.position.y = h + roofH * 0.5 - 0.05;
    g.add(roof);

    // Chimney
    if (rand() > 0.35) {
      const chimney = new THREE.Mesh(houseBodyGeo, roofMat);
      chimney.scale.set(0.55, 1.5, 0.55);
      chimney.position.set(w * 0.24, h + roofH * 0.55, -d * 0.16);
      g.add(chimney);
    }

    // Front Door
    const door = new THREE.Mesh(houseBodyGeo, doorMat);
    door.scale.set(0.82, 1.65, 0.12);
    door.position.set(0, 0.82, d * 0.5 + 0.04);
    g.add(door);

    // Porch canopy above door
    const porch = new THREE.Mesh(houseBodyGeo, roofMat);
    porch.scale.set(1.75, 0.16, 0.95);
    porch.position.set(0, 1.85, d * 0.5 + 0.45);
    g.add(porch);

    // Glowing framed windows (front + sides)
    const addWin = (x: number, y: number, z: number, ry = 0, sw = 0.85, sh = 0.92) => {
      const win = new THREE.Mesh(windowGeo, this.windowMat);
      win.scale.set(sw, sh, 1);
      win.position.set(x, y, z);
      win.rotation.y = ry;
      g.add(win);
    };

    // Ground floor front windows
    addWin(-w * 0.29, 1.25, d * 0.5 + 0.05);
    addWin(w * 0.29, 1.25, d * 0.5 + 0.05);
    // Second floor windows
    if (isTwoStory) {
      addWin(-w * 0.27, h - 1.15, d * 0.5 + 0.05, 0, 0.82, 0.88);
      addWin(0, h - 1.15, d * 0.5 + 0.05, 0, 0.82, 0.88);
      addWin(w * 0.27, h - 1.15, d * 0.5 + 0.05, 0, 0.82, 0.88);
    }
    // Side windows facing the road approach
    addWin(w * 0.5 + 0.05, 1.25, 0, Math.PI * 0.5, 0.85, 0.9);
    addWin(-w * 0.5 - 0.05, 1.25, 0, -Math.PI * 0.5, 0.85, 0.9);

    // Low wooden garden fence in front
    if (!compact) {
      const fenceBar = new THREE.Mesh(houseBodyGeo, fenceMat);
      fenceBar.scale.set(w + 1.2, 0.55, 0.12);
      fenceBar.position.set(0, 0.28, d * 0.5 + 1.35);
      g.add(fenceBar);
    }

    return g;
  }

  private createTree(
    style: BiomeConfig['treeStyle'],
    rand: () => number,
    trunkGeo: THREE.CylinderGeometry,
    crownGeo: THREE.DodecahedronGeometry,
    pineGeo: THREE.ConeGeometry,
    trunkMat: THREE.Material,
    foliageMat: THREE.Material
  ): THREE.Group {
    const g = new THREE.Group();
    const scale = 0.88 + rand() * 0.45;

    if (style === 'palm') {
      // Gently curved palm trunk + spreading palm fronds
      const segs = 4;
      let curX = 0;
      for (let s = 0; s < segs; s++) {
        const part = new THREE.Mesh(trunkGeo, trunkMat);
        part.scale.set(0.85 - s * 0.1, 1.55, 0.85 - s * 0.1);
        part.position.set(curX, 0.75 + s * 1.4, 0);
        part.rotation.z = -0.08 * (s + 1);
        curX += 0.16 * s;
        g.add(part);
      }
      const topY = segs * 1.45;
      for (let f = 0; f < 6; f++) {
        const angle = (f / 6) * Math.PI * 2 + rand() * 0.3;
        const frond = new THREE.Mesh(crownGeo, foliageMat);
        frond.scale.set(1.85, 0.24, 0.52);
        frond.position.set(curX + Math.cos(angle) * 1.35, topY - 0.1, Math.sin(angle) * 1.35);
        frond.rotation.y = -angle;
        frond.rotation.z = -0.35;
        g.add(frond);
      }
    } else if (style === 'pine') {
      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.scale.set(1.0, 2.2, 1.0);
      trunk.position.y = 1.1;
      g.add(trunk);

      for (let tier = 0; tier < 3; tier++) {
        const cone = new THREE.Mesh(pineGeo, foliageMat);
        const r = 1.9 - tier * 0.42;
        cone.scale.set(r, 1.25 - tier * 0.12, r);
        cone.position.y = 2.4 + tier * 1.35;
        g.add(cone);
      }
    } else {
      // Lush multi-clustered deciduous tree (Oak, Sakura, Autumn Maple)
      const trunkH = style === 'sakura' ? 2.6 : 2.9;
      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.scale.set(1.15, trunkH, 1.15);
      trunk.position.y = trunkH * 0.5;
      g.add(trunk);

      const clusters = [
        [0, trunkH + 1.4, 0, 1.85, 1.45, 1.85],
        [-1.05, trunkH + 0.85, 0.55, 1.3, 1.1, 1.25],
        [1.1, trunkH + 0.9, -0.45, 1.35, 1.1, 1.3],
        [0.15, trunkH + 1.1, -0.95, 1.25, 1.05, 1.2],
      ];
      for (const [cx, cy, cz, sx, sy, sz] of clusters) {
        const puff = new THREE.Mesh(crownGeo, foliageMat);
        puff.position.set(cx, cy, cz);
        puff.scale.set(sx, sy, sz);
        puff.rotation.set(rand(), rand(), rand());
        g.add(puff);
      }
    }

    g.scale.setScalar(scale);
    return g;
  }

  private createStreetLamp(side: -1 | 1, poleMat: THREE.Material): THREE.Group {
    const g = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.11, 5.2, 6), poleMat);
    pole.position.y = 2.6;
    g.add(pole);

    const arm = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.09, 0.09), poleMat);
    arm.position.set(-side * 0.5, 5.05, 0);
    g.add(arm);

    const lantern = new THREE.Mesh(new THREE.SphereGeometry(0.24, 8, 8), this.lampBulbMat);
    lantern.position.set(-side * 0.95, 4.9, 0);
    g.add(lantern);

    const halo = new THREE.Sprite(this.lampHaloMat);
    halo.position.set(-side * 0.95, 4.9, 0);
    halo.scale.set(3.4, 3.4, 1);
    g.add(halo);

    return g;
  }

  private createLampHaloTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,244,200,0.95)');
    g.addColorStop(0.45, 'rgba(255,200,100,0.38)');
    g.addColorStop(1, 'rgba(255,180,80,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  }
}
