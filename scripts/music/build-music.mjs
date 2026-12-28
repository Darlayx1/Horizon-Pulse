/**
 * Offline Audio & Chart Build Pipeline for Horizon Pulse.
 * Renders each composed song via FluidSynth (FluidR3_GM.sf2) -> FFmpeg studio mastering -> public/audio/*.mp3
 * and writes synchronized Normal + Hard charts to src/data/charts/*.json.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createAllBuiltinSongs } from './song-definitions.mjs';

const ROOT = process.cwd();
const AUDIO_DIR = path.join(ROOT, 'public', 'audio');
const CHARTS_DIR = path.join(ROOT, 'src', 'data', 'charts');
const SOUNDFONT = '/usr/share/sounds/sf2/FluidR3_GM.sf2';

fs.mkdirSync(AUDIO_DIR, { recursive: true });
fs.mkdirSync(CHARTS_DIR, { recursive: true });

if (!fs.existsSync(SOUNDFONT)) {
  throw new Error(`Soundfont not found at ${SOUNDFONT}. Install fluid-soundfont-gm first.`);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'horizon-pulse-music-'));

try {
  const songs = createAllBuiltinSongs();
  console.log(`Rendering ${songs.length} Horizon Pulse original tracks + synchronized charts...\n`);

  for (const song of songs) {
    const midPath = path.join(tmpDir, `${song.songId}.mid`);
    const wavPath = path.join(tmpDir, `${song.songId}.wav`);
    const mp3Path = path.join(AUDIO_DIR, `${song.songId}.mp3`);

    fs.writeFileSync(midPath, song.midiBuffer);

    // 1. Render MIDI to high-quality 44.1kHz stereo WAV with FluidSynth
    execFileSync(
      'fluidsynth',
      [
        '-ni',
        '-g', '0.78',
        '-R', '1',
        '-C', '1',
        '-r', '44100',
        '-F', wavPath,
        SOUNDFONT,
        midPath,
      ],
      { stdio: 'pipe' }
    );

    // 2. Master with warm EQ, gentle compression, loudness normalization, and encode to crisp 160kbps MP3
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-loglevel', 'error',
        '-i', wavPath,
        '-af',
        'highpass=f=32,equalizer=f=90:t=q:w=1.2:g=1.8,equalizer=f=3200:t=q:w=1.4:g=1.2,acompressor=threshold=-14dB:ratio=2.4:attack=12:release=140:makeup=2,loudnorm=I=-14:TP=-1.2:LRA=9',
        '-codec:a', 'libmp3lame',
        '-b:a', '160k',
        '-ar', '44100',
        mp3Path,
      ],
      { stdio: 'pipe' }
    );

    // Probe actual rendered duration so chart metadata matches MP3 duration
    const durStr = execFileSync(
      'ffprobe',
      [
        '-v', 'error',
        '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1',
        mp3Path,
      ],
      { encoding: 'utf8' }
    ).trim();
    const durationMs = Math.round(parseFloat(durStr) * 1000);

    song.charts.normal.durationMs = durationMs;
    song.charts.hard.durationMs = durationMs;

    // Write chart JSON bundle (contains both Normal and Hard)
    const chartBundle = {
      id: song.songId,
      title: song.title,
      artist: song.artist,
      genre: song.genre,
      bpm: song.bpm,
      offsetMs: 0,
      durationMs,
      biome: song.biome,
      cover: song.cover,
      audioUrl: song.audioUrl,
      previewStartMs: Math.round((song.totalBeats * 0.36) * (60000 / song.bpm)),
      charts: {
        normal: song.charts.normal,
        hard: song.charts.hard,
      },
    };

    const chartPath = path.join(CHARTS_DIR, `${song.songId}.json`);
    fs.writeFileSync(chartPath, JSON.stringify(chartBundle, null, 2));

    const mp3SizeKb = Math.round(fs.statSync(mp3Path).size / 1024);
    const countTypes = (notes) => ({
      tap: notes.filter((n) => n.type === 'tap').length,
      hold: notes.filter((n) => n.type === 'hold').length,
      slide: notes.filter((n) => n.type === 'slide').length,
    });
    const normC = countTypes(song.charts.normal.notes);
    const hardC = countTypes(song.charts.hard.notes);
    console.log(
      `✓ ${song.title.padEnd(20)} | ${song.bpm} BPM | ${(durationMs / 1000).toFixed(1)}s | ${mp3SizeKb} KB` +
        ` | Normal: ${song.charts.normal.totalJudgments}j (${normC.tap}T/${normC.hold}H/${normC.slide}S)` +
        ` | Hard: ${song.charts.hard.totalJudgments}j (${hardC.tap}T/${hardC.hold}H/${hardC.slide}S)`
    );
  }
  console.log('\nAll 5 built-in songs & synchronized charts generated successfully.');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
