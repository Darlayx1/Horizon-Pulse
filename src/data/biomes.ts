import type { BiomeId } from '../types/chart';

export interface BiomeConfig {
  id: BiomeId;
  name: string;
  subtitle: string;
  // Sky & atmosphere
  skyTop: string;
  skyMid: string;
  skyHorizon: string;
  fogColor: string;
  fogDensity: number;
  sunColor: string;
  sunPosition: [number, number, number];
  isNight: boolean;
  // Lighting
  ambientColor: string;
  ambientIntensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  dirLightColor: string;
  dirLightIntensity: number;
  // World palette
  groundColor: string;
  grassAccent: string;
  roadAsphalt: string;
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
  'sunlit-morning': {
    id: 'sunlit-morning',
    name: 'Sunlit Morning Village',
    subtitle: 'Pagi cerah pedesaan pesisir',
    skyTop: '#2478cc',
    skyMid: '#6ab8eb',
    skyHorizon: '#fff1d0',
    fogColor: '#d9eef8',
    fogDensity: 0.0062,
    sunColor: '#fff5cf',
    sunPosition: [26, 36, -110],
    isNight: false,
    ambientColor: '#fff7e8',
    ambientIntensity: 0.68,
    hemiSky: '#8fd2ff',
    hemiGround: '#5f8b4d',
    hemiIntensity: 0.78,
    dirLightColor: '#fff4d6',
    dirLightIntensity: 1.55,
    groundColor: '#6fa84f',
    grassAccent: '#82be59',
    roadAsphalt: '#46505c',
    sidewalkColor: '#d8d2c5',
    hillFarColor: '#7eb2b8',
    hillNearColor: '#5c9759',
    treeFoliageColors: ['#4a8f3d', '#5ea849', '#74bc54'],
    treeStyle: 'oak',
    houseWallColors: ['#f4ebd8', '#f0e2ca', '#e9ede6', '#f6efe3'],
    houseRoofColors: ['#c85a39', '#b84f32', '#d46b42', '#9c4b36'],
    windowGlow: 0.15,
    windowColor: '#d8f0ff',
    streetLampGlow: false,
    particleType: 'dust',
    particleColor: '#fff6d6',
    uiAccent: '#0d9488',
    uiAccentSoft: 'rgba(13, 148, 136, 0.18)',
    uiAccentWarm: '#f59e0b',
    uiGlassBg: 'rgba(15, 34, 52, 0.62)',
    uiText: '#f8fafc',
    uiTextMuted: '#cbd5e1',
  },
  'sakura-breeze': {
    id: 'sakura-breeze',
    name: 'Sakura Breeze Avenue',
    subtitle: 'Jalanan musim semi penuh kelopak sakura',
    skyTop: '#2c82d6',
    skyMid: '#7fc4f5',
    skyHorizon: '#ffeef3',
    fogColor: '#f5e8ee',
    fogDensity: 0.0058,
    sunColor: '#fff4e4',
    sunPosition: [-22, 42, -115],
    isNight: false,
    ambientColor: '#fff4f7',
    ambientIntensity: 0.72,
    hemiSky: '#a8d8ff',
    hemiGround: '#7a9e68',
    hemiIntensity: 0.82,
    dirLightColor: '#fff6ea',
    dirLightIntensity: 1.5,
    groundColor: '#76ab5b',
    grassAccent: '#8cc06b',
    roadAsphalt: '#4c5460',
    sidewalkColor: '#e2dcd8',
    hillFarColor: '#98b7cc',
    hillNearColor: '#6da36e',
    treeFoliageColors: ['#f8b8cc', '#f39bb9', '#fcd2df'],
    treeStyle: 'sakura',
    houseWallColors: ['#f5f0e8', '#ebe6df', '#e8dfd5', '#f7f4ef'],
    houseRoofColors: ['#4a5666', '#695449', '#5a6878', '#8a5948'],
    windowGlow: 0.18,
    windowColor: '#dff2ff',
    streetLampGlow: false,
    particleType: 'sakura',
    particleColor: '#ffc2d6',
    uiAccent: '#e15780',
    uiAccentSoft: 'rgba(225, 87, 128, 0.2)',
    uiAccentWarm: '#f59e0b',
    uiGlassBg: 'rgba(20, 32, 50, 0.64)',
    uiText: '#f8fafc',
    uiTextMuted: '#d6dce6',
  },
  'amber-sunset': {
    id: 'amber-sunset',
    name: 'Amber Sunset Boulevard',
    subtitle: 'Golden hour di pesisir laut senja',
    skyTop: '#1f5478',
    skyMid: '#d97a54',
    skyHorizon: '#ffd089',
    fogColor: '#f0b680',
    fogDensity: 0.0066,
    sunColor: '#ffcf70',
    sunPosition: [14, 15, -120],
    isNight: false,
    ambientColor: '#ffd9b0',
    ambientIntensity: 0.65,
    hemiSky: '#ffa86e',
    hemiGround: '#596342',
    hemiIntensity: 0.72,
    dirLightColor: '#ffae63',
    dirLightIntensity: 1.65,
    groundColor: '#7a8a49',
    grassAccent: '#9aa456',
    roadAsphalt: '#42424a',
    sidewalkColor: '#e4cfb4',
    hillFarColor: '#b57b6c',
    hillNearColor: '#7a6f4c',
    treeFoliageColors: ['#4c8744', '#5f9c4e', '#3c733d'],
    treeStyle: 'palm',
    houseWallColors: ['#f7e3ce', '#f2d3be', '#faefe2', '#e8d8c5'],
    houseRoofColors: ['#c25838', '#a8472e', '#d67347', '#8c4430'],
    windowGlow: 0.82,
    windowColor: '#ffd485',
    streetLampGlow: true,
    particleType: 'embers',
    particleColor: '#ffe099',
    uiAccent: '#f59e0b',
    uiAccentSoft: 'rgba(245, 158, 11, 0.22)',
    uiAccentWarm: '#fb7185',
    uiGlassBg: 'rgba(28, 22, 32, 0.66)',
    uiText: '#fffbeb',
    uiTextMuted: '#e2d4c2',
  },
  'alpine-autumn': {
    id: 'alpine-autumn',
    name: 'Alpine Autumn Ridge',
    subtitle: 'Perbukitan chalet kayu & maple musim gugur',
    skyTop: '#2e6ea6',
    skyMid: '#7cb2d9',
    skyHorizon: '#fce2b8',
    fogColor: '#e5d8c5',
    fogDensity: 0.006,
    sunColor: '#ffebb8',
    sunPosition: [-30, 30, -110],
    isNight: false,
    ambientColor: '#ffebd2',
    ambientIntensity: 0.66,
    hemiSky: '#98c7e8',
    hemiGround: '#7a633d',
    hemiIntensity: 0.76,
    dirLightColor: '#ffe1ad',
    dirLightIntensity: 1.58,
    groundColor: '#8d8c46',
    grassAccent: '#b09b48',
    roadAsphalt: '#4a4e56',
    sidewalkColor: '#cfc5b4',
    hillFarColor: '#7e93a8',
    hillNearColor: '#9c7844',
    treeFoliageColors: ['#d4522a', '#e88a2a', '#c43e2b', '#e6b83c'],
    treeStyle: 'maple',
    houseWallColors: ['#b8895a', '#a3764c', '#e6dcc8', '#8f6542'],
    houseRoofColors: ['#4a4c54', '#5e463a', '#3d414a', '#6b4a3c'],
    windowGlow: 0.55,
    windowColor: '#ffe0a3',
    streetLampGlow: false,
    particleType: 'leaves',
    particleColor: '#f28c38',
    uiAccent: '#ea580c',
    uiAccentSoft: 'rgba(234, 88, 12, 0.22)',
    uiAccentWarm: '#eab308',
    uiGlassBg: 'rgba(28, 24, 22, 0.66)',
    uiText: '#fefce8',
    uiTextMuted: '#d6cfc2',
  },
  'starlight-twilight': {
    id: 'starlight-twilight',
    name: 'Starlight Twilight Suburb',
    subtitle: 'Malam biru safir, lentera hangat & kunang-kunang',
    skyTop: '#08162b',
    skyMid: '#133159',
    skyHorizon: '#2a5682',
    fogColor: '#152e4d',
    fogDensity: 0.0068,
    sunColor: '#e6f0ff',
    sunPosition: [28, 42, -120],
    isNight: true,
    ambientColor: '#668fc2',
    ambientIntensity: 0.62,
    hemiSky: '#3b6ca8',
    hemiGround: '#1c2b3a',
    hemiIntensity: 0.68,
    dirLightColor: '#9ec4f5',
    dirLightIntensity: 1.05,
    groundColor: '#26423d',
    grassAccent: '#31544b',
    roadAsphalt: '#242d3b',
    sidewalkColor: '#5c6978',
    hillFarColor: '#162c47',
    hillNearColor: '#1d384c',
    treeFoliageColors: ['#214a44', '#2c5e52', '#1c3e3c'],
    treeStyle: 'pine',
    houseWallColors: ['#cbd4de', '#b8c3cf', '#d6cfc2', '#9fb0c2'],
    houseRoofColors: ['#2a374a', '#3d4859', '#4a3d3b', '#283242'],
    windowGlow: 1.45,
    windowColor: '#ffcb6b',
    streetLampGlow: true,
    particleType: 'fireflies',
    particleColor: '#ffe380',
    uiAccent: '#38bdf8',
    uiAccentSoft: 'rgba(56, 189, 248, 0.2)',
    uiAccentWarm: '#fbbf24',
    uiGlassBg: 'rgba(10, 22, 38, 0.74)',
    uiText: '#f0f9ff',
    uiTextMuted: '#94b3d1',
  },
};

export const BIOME_LIST: BiomeConfig[] = Object.values(BIOMES);
