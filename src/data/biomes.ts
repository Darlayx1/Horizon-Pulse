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
    ambientIntensity: 0.62,
    hemiSky: '#f5aac8',
    hemiGround: '#4a3d52',
    hemiIntensity: 0.82,
    dirLightColor: '#ffba73',
    dirLightIntensity: 1.85,
    rimLightColor: '#ffd59c',
    rimLightIntensity: 0.72,
    groundColor: '#788e4d',
    grassAccent: '#96a85c',
    roadAsphalt: '#141926',
    asphaltSpecTint: '#ffbe92',
    sidewalkColor: '#dcd0c8',
    hillFarColor: '#9c83a3',
    hillNearColor: '#7a757e',
    // 3-tier sakura pink canopy gradient: shadow rose -> petal pink -> sunlit blush
    treeFoliageColors: ['#d5739a', '#f6a7c4', '#ffe3ec'],
    treeStyle: 'sakura',
    houseWallColors: ['#f0e6d8', '#e8ddd0', '#efe8df', '#e5d8c8'],
    houseRoofColors: ['#3a4352', '#4a4042', '#2f3847', '#554745'],
    windowGlow: 1.15,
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
    fogDensity: 0.0052,
    sunColor: '#fff7d6',
    sunGlowColor: '#ffe3a3',
    sunPosition: [34, 38, -145],
    isNight: false,
    cloudLightColor: '#ffffff',
    cloudShadowColor: '#a6c6e3',
    fujiBaseColor: '#6f8eb0',
    fujiSnowColor: '#ffffff',
    ambientColor: '#fff7e8',
    ambientIntensity: 0.66,
    hemiSky: '#98d6ff',
    hemiGround: '#5f874f',
    hemiIntensity: 0.8,
    dirLightColor: '#fff2cf',
    dirLightIntensity: 1.65,
    rimLightColor: '#fff5d6',
    rimLightIntensity: 0.45,
    groundColor: '#6da34e',
    grassAccent: '#82b95b',
    roadAsphalt: '#161f2c',
    asphaltSpecTint: '#cfe6ff',
    sidewalkColor: '#dcd5c9',
    hillFarColor: '#7da6ba',
    hillNearColor: '#5c9159',
    treeFoliageColors: ['#3d7a36', '#559c45', '#76ba58'],
    treeStyle: 'oak',
    houseWallColors: ['#f4ebd8', '#f0e2ca', '#e9ede6', '#f6efe3'],
    houseRoofColors: ['#b85437', '#4a5568', '#c86841', '#5a4a42'],
    windowGlow: 0.35,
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
    skyTop: '#293e6b',
    skyUpper: '#7b4f7d',
    skyMid: '#de7859',
    skyHorizon: '#ffd382',
    fogColor: '#e8aa7b',
    fogDensity: 0.0056,
    sunColor: '#ffd478',
    sunGlowColor: '#ff8e4d',
    sunPosition: [18, 17, -150],
    isNight: false,
    cloudLightColor: '#ffd99e',
    cloudShadowColor: '#8c536d',
    fujiBaseColor: '#7c556e',
    fujiSnowColor: '#ffe7d4',
    ambientColor: '#ffd2a8',
    ambientIntensity: 0.62,
    hemiSky: '#ffa46e',
    hemiGround: '#4a473a',
    hemiIntensity: 0.74,
    dirLightColor: '#ffaa5c',
    dirLightIntensity: 1.85,
    rimLightColor: '#ffcc7a',
    rimLightIntensity: 0.75,
    groundColor: '#768247',
    grassAccent: '#949c54',
    roadAsphalt: '#161620',
    asphaltSpecTint: '#ffad66',
    sidewalkColor: '#e0cbb2',
    hillFarColor: '#a66d6b',
    hillNearColor: '#75664b',
    treeFoliageColors: ['#3a6e38', '#528f46', '#6ca652'],
    treeStyle: 'palm',
    houseWallColors: ['#f7e3ce', '#f2d3be', '#faefe2', '#e8d8c5'],
    houseRoofColors: ['#9e4630', '#4a3d42', '#ba5e3c', '#7a3f30'],
    windowGlow: 1.25,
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
    fogDensity: 0.0054,
    sunColor: '#ffebb8',
    sunGlowColor: '#ffb770',
    sunPosition: [-36, 28, -148],
    isNight: false,
    cloudLightColor: '#ffebd2',
    cloudShadowColor: '#8d8699',
    fujiBaseColor: '#74798c',
    fujiSnowColor: '#fff6eb',
    ambientColor: '#ffebd2',
    ambientIntensity: 0.64,
    hemiSky: '#a8c3e0',
    hemiGround: '#6e5739',
    hemiIntensity: 0.76,
    dirLightColor: '#ffda9e',
    dirLightIntensity: 1.72,
    rimLightColor: '#ffc885',
    rimLightIntensity: 0.58,
    groundColor: '#878344',
    grassAccent: '#a89448',
    roadAsphalt: '#161a24',
    asphaltSpecTint: '#ffcf96',
    sidewalkColor: '#cfc3b2',
    hillFarColor: '#828a9c',
    hillNearColor: '#967144',
    treeFoliageColors: ['#ba3b26', '#df7626', '#eba838'],
    treeStyle: 'maple',
    houseWallColors: ['#d9c7ad', '#c9b193', '#e8decb', '#baa082'],
    houseRoofColors: ['#3f444f', '#574036', '#353a45', '#664538'],
    windowGlow: 0.95,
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
    fogDensity: 0.0058,
    sunColor: '#e8f3ff',
    sunGlowColor: '#6ca3e0',
    sunPosition: [32, 40, -150],
    isNight: true,
    cloudLightColor: '#486d99',
    cloudShadowColor: '#162842',
    fujiBaseColor: '#1a2f4d',
    fujiSnowColor: '#bfd9f5',
    ambientColor: '#668fc2',
    ambientIntensity: 0.58,
    hemiSky: '#3f71ad',
    hemiGround: '#1a2736',
    hemiIntensity: 0.68,
    dirLightColor: '#a6c8f5',
    dirLightIntensity: 1.15,
    rimLightColor: '#7ab8f5',
    rimLightIntensity: 0.55,
    groundColor: '#233c38',
    grassAccent: '#2d4d46',
    roadAsphalt: '#0f1624',
    asphaltSpecTint: '#6cb8ff',
    sidewalkColor: '#566373',
    hillFarColor: '#182f4c',
    hillNearColor: '#1d364a',
    treeFoliageColors: ['#1b3b38', '#255049', '#316358'],
    treeStyle: 'pine',
    houseWallColors: ['#cbd4de', '#b8c3cf', '#d6cfc2', '#9fb0c2'],
    houseRoofColors: ['#222e40', '#313d4f', '#3d3336', '#1f2838'],
    windowGlow: 1.7,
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
