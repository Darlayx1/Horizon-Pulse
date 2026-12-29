import type { BiomeId } from '../types/chart';

export interface BiomeConfig {
  id: BiomeId;
  name: string;
  subtitle: string;
  // Sky & atmosphere (4-stop gradient + sun scattering)
  skyTop: string;
  skyUpper: string;
  skyMid: string;
  skyHorizon: string;
  fogColor: string;
  fogDensity: number;
  sunColor: string;
  sunGlowColor: string;
  sunPosition: [number, number, number];
  isNight: boolean;
  // Clouds & Mt. Fuji horizon palette
  cloudLightColor: string;
  cloudShadowColor: string;
  fujiBaseColor: string;
  fujiSnowColor: string;
  // Lighting (4-point directional + warm horizon rim)
  ambientColor: string;
  ambientIntensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  dirLightColor: string;
  dirLightIntensity: number;
  rimLightColor: string;
  rimLightIntensity: number;
  // World palette
  groundColor: string;
  grassAccent: string;
  roadAsphalt: string;
  asphaltSpecTint: string;
  sidewalkColor: string;
  hillFarColor: string;
  hillNearColor: string;
  treeFoliageColors: string[];
  treeStyle: 'oak' | 'sakura' | 'palm' | 'maple' | 'pine';
  houseWallColors: string[];
  houseRoofColors: string[];
  windowGlow: number;
  windowColor: string;
  streetLampGlow: boolean;
  lampGlowColor: string;
  particleType: 'dust' | 'sakura' | 'embers' | 'leaves' | 'fireflies';
  particleColor: string;
  // UI harmony tokens
  uiAccent: string;
  uiAccentSoft: string;
  uiAccentWarm: string;
  uiGlassBg: string;
  uiText: string;
  uiTextMuted: string;
}

export const BIOMES: Record<BiomeId, BiomeConfig> = {
  'sakura-breeze': {
    id: 'sakura-breeze',
    name: 'Sakura Golden Hour',
    subtitle: 'Senja keemasan Jepang, sakura mekar & Gunung Fuji',
    skyTop: '#4a619e',
    skyUpper: '#8f79b5',
    skyMid: '#e89cb7',
    skyHorizon: '#ffd29a',
    fogColor: '#eab6a8',
    fogDensity: 0.0049,
    sunColor: '#ffe7b3',
    sunGlowColor: '#ffad70',
    sunPosition: [-46, 22, -155],
    isNight: false,
    cloudLightColor: '#ffe4c4',
    cloudShadowColor: '#a682b2',
    fujiBaseColor: '#8d7599',
    fujiSnowColor: '#fff3f0',
    ambientColor: '#ffd9cc',
    ambientIntensity: 0.28,
    hemiSky: '#f5aac8',
    hemiGround: '#3b3045',
    hemiIntensity: 0.72,
    dirLightColor: '#ffba73',
    dirLightIntensity: 2.35,
    rimLightColor: '#ffd59c',
    rimLightIntensity: 0.36,
    groundColor: '#728947',
    grassAccent: '#90a458',
    roadAsphalt: '#161b26',
    asphaltSpecTint: '#ffbe92',
    sidewalkColor: '#d9cdc4',
    hillFarColor: '#9c83a3',
    hillNearColor: '#7a757e',
    // 3-tier sakura pink canopy gradient: shadow rose -> petal pink -> sunlit blush
    treeFoliageColors: ['#d5739a', '#f6a7c4', '#ffe3ec'],
    treeStyle: 'sakura',
    houseWallColors: ['#f0e6d8', '#e8ddd0', '#efe8df', '#e5d8c8'],
    houseRoofColors: ['#3a4352', '#4a4042', '#2f3847', '#554745'],
    windowGlow: 0.92,
    windowColor: '#ffcf75',
    streetLampGlow: true,
    lampGlowColor: '#ffd485',
    particleType: 'sakura',
    particleColor: '#ffb7d0',
    uiAccent: '#f472b6',
    uiAccentSoft: 'rgba(244, 114, 182, 0.24)',
    uiAccentWarm: '#fbbf24',
    uiGlassBg: 'rgba(26, 24, 48, 0.56)',
    uiText: '#f8fafc',
    uiTextMuted: '#e2d9eb',
  },
  'sunlit-morning': {
    id: 'sunlit-morning',
    name: 'Sunlit Morning Village',
    subtitle: 'Pagi cerah pedesaan pesisir & langit biru',
    skyTop: '#246ec4',
    skyUpper: '#4d9ee0',
    skyMid: '#9fd4f5',
    skyHorizon: '#fff1d4',
    fogColor: '#dcecf7',
    fogDensity: 0.0048,
    sunColor: '#fff7d6',
    sunGlowColor: '#ffe3a3',
    sunPosition: [34, 38, -145],
    isNight: false,
    cloudLightColor: '#ffffff',
    cloudShadowColor: '#a6c6e3',
    fujiBaseColor: '#6f8eb0',
    fujiSnowColor: '#ffffff',
    ambientColor: '#fff7e8',
    ambientIntensity: 0.3,
    hemiSky: '#90d2ff',
    hemiGround: '#4a6e3d',
    hemiIntensity: 0.78,
    dirLightColor: '#fff2cf',
    dirLightIntensity: 2.3,
    rimLightColor: '#fff5d6',
    rimLightIntensity: 0.28,
    groundColor: '#689e48',
    grassAccent: '#82b95b',
    roadAsphalt: '#18202c',
    asphaltSpecTint: '#cfe6ff',
    sidewalkColor: '#d9d2c5',
    hillFarColor: '#7da6ba',
    hillNearColor: '#5c9159',
    treeFoliageColors: ['#3d7a36', '#559c45', '#76ba58'],
    treeStyle: 'oak',
    houseWallColors: ['#f4ebd8', '#f0e2ca', '#e9ede6', '#f6efe3'],
    houseRoofColors: ['#b85437', '#4a5568', '#c86841', '#5a4a42'],
    windowGlow: 0.25,
    windowColor: '#ffe7b3',
    streetLampGlow: false,
    lampGlowColor: '#ffdfa0',
    particleType: 'dust',
    particleColor: '#fff5d1',
    uiAccent: '#0ea5e9',
    uiAccentSoft: 'rgba(14, 165, 233, 0.2)',
    uiAccentWarm: '#f59e0b',
    uiGlassBg: 'rgba(15, 32, 52, 0.58)',
    uiText: '#f8fafc',
    uiTextMuted: '#cbd5e1',
  },
  'amber-sunset': {
    id: 'amber-sunset',
    name: 'Amber Sunset Boulevard',
    subtitle: 'Golden hour membara di pesisir laut senja',
    skyTop: '#243763',
    skyUpper: '#754778',
    skyMid: '#de7352',
    skyHorizon: '#ffd07a',
    fogColor: '#e5a474',
    fogDensity: 0.0052,
    sunColor: '#ffd478',
    sunGlowColor: '#ff8e4d',
    sunPosition: [26, 18, -150],
    isNight: false,
    cloudLightColor: '#ffd99e',
    cloudShadowColor: '#8c536d',
    fujiBaseColor: '#7c556e',
    fujiSnowColor: '#ffe7d4',
    ambientColor: '#ffd0a4',
    ambientIntensity: 0.26,
    hemiSky: '#ff9d66',
    hemiGround: '#3a342c',
    hemiIntensity: 0.68,
    dirLightColor: '#ffaa58',
    dirLightIntensity: 2.45,
    rimLightColor: '#ffcc7a',
    rimLightIntensity: 0.38,
    groundColor: '#6f7c42',
    grassAccent: '#8e9650',
    roadAsphalt: '#171822',
    asphaltSpecTint: '#ffad66',
    sidewalkColor: '#dbc5ac',
    hillFarColor: '#a66d6b',
    hillNearColor: '#75664b',
    treeFoliageColors: ['#346633', '#4d8a42', '#68a34f'],
    treeStyle: 'palm',
    houseWallColors: ['#f7e3ce', '#f2d3be', '#faefe2', '#e8d8c5'],
    houseRoofColors: ['#9e4630', '#4a3d42', '#ba5e3c', '#7a3f30'],
    windowGlow: 0.96,
    windowColor: '#ffd27a',
    streetLampGlow: true,
    lampGlowColor: '#ffd17a',
    particleType: 'embers',
    particleColor: '#ffe099',
    uiAccent: '#f59e0b',
    uiAccentSoft: 'rgba(245, 158, 11, 0.24)',
    uiAccentWarm: '#fb7185',
    uiGlassBg: 'rgba(30, 20, 34, 0.58)',
    uiText: '#fffbeb',
    uiTextMuted: '#e2d4c2',
  },
  'alpine-autumn': {
    id: 'alpine-autumn',
    name: 'Alpine Autumn Ridge',
    subtitle: 'Perbukitan maple merah & senja musim gugur',
    skyTop: '#2e5c94',
    skyUpper: '#6b85b3',
    skyMid: '#d4a694',
    skyHorizon: '#fce1b6',
    fogColor: '#dfc8b2',
    fogDensity: 0.005,
    sunColor: '#ffebb8',
    sunGlowColor: '#ffb770',
    sunPosition: [-36, 28, -148],
    isNight: false,
    cloudLightColor: '#ffebd2',
    cloudShadowColor: '#8d8699',
    fujiBaseColor: '#74798c',
    fujiSnowColor: '#fff6eb',
    ambientColor: '#ffebd2',
    ambientIntensity: 0.28,
    hemiSky: '#a8c3e0',
    hemiGround: '#59452c',
    hemiIntensity: 0.72,
    dirLightColor: '#ffd696',
    dirLightIntensity: 2.28,
    rimLightColor: '#ffc885',
    rimLightIntensity: 0.34,
    groundColor: '#807c3e',
    grassAccent: '#a28e44',
    roadAsphalt: '#171b24',
    asphaltSpecTint: '#ffcf96',
    sidewalkColor: '#ccc0ae',
    hillFarColor: '#828a9c',
    hillNearColor: '#967144',
    treeFoliageColors: ['#ba3b26', '#df7626', '#eba838'],
    treeStyle: 'maple',
    houseWallColors: ['#d9c7ad', '#c9b193', '#e8decb', '#baa082'],
    houseRoofColors: ['#3f444f', '#574036', '#353a45', '#664538'],
    windowGlow: 0.82,
    windowColor: '#ffdc96',
    streetLampGlow: true,
    lampGlowColor: '#ffd485',
    particleType: 'leaves',
    particleColor: '#f28c38',
    uiAccent: '#ea580c',
    uiAccentSoft: 'rgba(234, 88, 12, 0.24)',
    uiAccentWarm: '#eab308',
    uiGlassBg: 'rgba(28, 22, 24, 0.58)',
    uiText: '#fefce8',
    uiTextMuted: '#d6cfc2',
  },
  'starlight-twilight': {
    id: 'starlight-twilight',
    name: 'Starlight Twilight Suburb',
    subtitle: 'Malam biru safir, lentera hangat & kunang-kunang',
    skyTop: '#071326',
    skyUpper: '#10264a',
    skyMid: '#1f4473',
    skyHorizon: '#3c638c',
    fogColor: '#162d4a',
    fogDensity: 0.0054,
    sunColor: '#e8f3ff',
    sunGlowColor: '#6ca3e0',
    sunPosition: [32, 40, -150],
    isNight: true,
    cloudLightColor: '#486d99',
    cloudShadowColor: '#162842',
    fujiBaseColor: '#1a2f4d',
    fujiSnowColor: '#bfd9f5',
    ambientColor: '#5c84b8',
    ambientIntensity: 0.22,
    hemiSky: '#3b6ca8',
    hemiGround: '#131d2b',
    hemiIntensity: 0.58,
    dirLightColor: '#a6c8f5',
    dirLightIntensity: 1.45,
    rimLightColor: '#7ab8f5',
    rimLightIntensity: 0.34,
    groundColor: '#203834',
    grassAccent: '#2b4a43',
    roadAsphalt: '#111826',
    asphaltSpecTint: '#6cb8ff',
    sidewalkColor: '#525f6f',
    hillFarColor: '#182f4c',
    hillNearColor: '#1d364a',
    treeFoliageColors: ['#1b3b38', '#255049', '#316358'],
    treeStyle: 'pine',
    houseWallColors: ['#cbd4de', '#b8c3cf', '#d6cfc2', '#9fb0c2'],
    houseRoofColors: ['#222e40', '#313d4f', '#3d3336', '#1f2838'],
    windowGlow: 1.18,
    windowColor: '#ffcb6b',
    streetLampGlow: true,
    lampGlowColor: '#ffd47a',
    particleType: 'fireflies',
    particleColor: '#ffe380',
    uiAccent: '#38bdf8',
    uiAccentSoft: 'rgba(56, 189, 248, 0.22)',
    uiAccentWarm: '#fbbf24',
    uiGlassBg: 'rgba(12, 22, 42, 0.64)',
    uiText: '#f0f9ff',
    uiTextMuted: '#94b3d1',
  },
};

export const BIOME_LIST: BiomeConfig[] = Object.values(BIOMES);
