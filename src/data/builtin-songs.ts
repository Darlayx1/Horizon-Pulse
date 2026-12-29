import komorebiPromenade from './charts/komorebi-promenade.json';
import crimsonSkyline from './charts/crimson-skyline.json';
import celestialRequiem from './charts/celestial-requiem.json';
import sunlitMorning from './charts/sunlit-morning.json';
import sakuraDrift from './charts/sakura-drift.json';
import amberBoulevard from './charts/amber-boulevard.json';
import autumnVelocity from './charts/autumn-velocity.json';
import starlightOverdrive from './charts/starlight-overdrive.json';
import type { BuiltinSongBundle, SongListItem } from '../types/chart';

export const BUILTIN_SONG_BUNDLES: BuiltinSongBundle[] = [
  komorebiPromenade as BuiltinSongBundle,
  crimsonSkyline as BuiltinSongBundle,
  celestialRequiem as BuiltinSongBundle,
  sunlitMorning as BuiltinSongBundle,
  sakuraDrift as BuiltinSongBundle,
  amberBoulevard as BuiltinSongBundle,
  autumnVelocity as BuiltinSongBundle,
  starlightOverdrive as BuiltinSongBundle,
];

export function builtinToSongListItems(): SongListItem[] {
  return BUILTIN_SONG_BUNDLES.map((b) => ({
    id: b.id,
    title: b.title,
    artist: b.artist,
    genre: b.genre,
    tierTag: b.tierTag,
    bpm: b.bpm,
    durationMs: b.durationMs,
    biome: b.biome,
    cover: b.cover,
    isCustom: false,
    previewStartMs: b.previewStartMs,
    audioUrl: b.audioUrl,
    charts: {
      easy: b.charts.easy,
      normal: b.charts.normal,
      hard: b.charts.hard,
      expert: b.charts.expert,
    },
  }));
}
