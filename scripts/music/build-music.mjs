/**
 * Offline Studio Audio & 4-Difficulty Chart Build Pipeline for Horizon Pulse.
 *
 * - For Hybrid Studio songs (3 flagship new tracks):
 *   1) Renders each dry acoustic stem via FluidSynth (MuseScore_General_Full.sf3, -R 0 -C 0)
 *   2) Runs studio-dsp.py to synthesize modern electronic layers (supersaws, sub/reese bass,
 *      glassy FM plucks, layered modern drums, risers, impacts) and mix all stems through
 *      per-stem EQ, sidechain ducking, stereo ping-pong delay, and lush hall reverb
 *   3) Masters with FFmpeg (-14 LUFS loudness normalization, warm polish, 224kbps stereo MP3)
 *
 * - For Classic songs (5 existing tracks):
 *   Preserves existing public/audio/*.mp3 (unless --rebuild-all or missing) and upgrades
 *   all 4 synchronized Human-Artistry charts (Easy / Normal / Hard / Expert) in src/data/charts/*.json.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createAllBuiltinSongs } from './song-definitions.mjs';

const ROOT = process.cwd();
const AUDIO_DIR = path.join(ROOT, 'public', 'audio');
const CHARTS_DIR = path.join(ROOT, 'src', 'data', 'charts');
const DSP_SCRIPT = path.join(ROOT, 'scripts', 'music', 'studio-dsp.py');

const SF_MUSESCORE = '/usr/share/sounds/sf3/MuseScore_General_Full.sf3';
const SF_FLUID = '/usr/share/sounds/sf2/FluidR3_GM.sf2';
const REBUILD_ALL = process.argv.includes('--rebuild-all');

fs.mkdirSync(AUDIO_DIR, { recursive: true });
fs.mkdirSync(CHARTS_DIR, { recursive: true });

const HYBRID_SOUNDFONT = fs.existsSync(SF_MUSESCORE) ? SF_MUSESCORE : SF_FLUID;
if (!fs.existsSync(HYBRID_SOUNDFONT)) {
  throw new Error('No high-resolution soundfont found. Install musescore-general-soundfont or fluid-soundfont-gm.');
}

function probeDurationMs(mp3Path) {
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
  return Math.round(parseFloat(durStr) * 1000);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'horizon-pulse-studio-'));

try {
  const songs = createAllBuiltinSongs();
  console.log(`Building ${songs.length} Horizon Pulse built-in tracks × 4 difficulties (Easy/Normal/Hard/Expert)...\n`);
  console.log(`Soundfont: ${HYBRID_SOUNDFONT}\n`);

  for (const song of songs) {
    const mp3Path = path.join(AUDIO_DIR, `${song.songId}.mp3`);

    if (song.isHybridStudio) {
      // Render dry FluidSynth acoustic stems
      const renderedStems = [];
      for (const stem of song.stems) {
        const midPath = path.join(tmpDir, `${song.songId}-${stem.name}.mid`);
        const wavPath = path.join(tmpDir, `${song.songId}-${stem.name}.wav`);
        fs.writeFileSync(midPath, stem.midiBuffer);

        execFileSync(
          'fluidsynth',
          [
            '-ni',
            '-g', '0.72',
            '-R', '0', // DRY stem — studio-dsp.py applies controlled studio hall reverb!
            '-C', '0',
            '-r', '44100',
            '-F', wavPath,
            HYBRID_SOUNDFONT,
            midPath,
          ],
          { stdio: 'pipe' }
        );

        renderedStems.push({
          wavPath,
          hpf: stem.hpf,
          lpf: stem.lpf,
          width: stem.width,
          gain: stem.gain,
          reverb: stem.reverb,
          delay: stem.delay,
          sidechain: Boolean(stem.sidechain),
          sidechainAmt: stem.sidechainAmt ?? 0.3,
        });
      }

      // Run studio-dsp.py to synthesize modern electronic layers + mix & glue
      const specPath = path.join(tmpDir, `${song.songId}-spec.json`);
      const mixedWavPath = path.join(tmpDir, `${song.songId}-mixed.wav`);
      fs.writeFileSync(
        specPath,
        JSON.stringify({
          ...song.dspSpec,
          stems: renderedStems,
        })
      );

      const pyBin = fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3';
      execFileSync(pyBin, [DSP_SCRIPT, specPath, mixedWavPath], { stdio: 'inherit' });

      // Final studio mastering chain & crisp 224kbps stereo MP3 encode
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-loglevel', 'error',
          '-i', mixedWavPath,
          '-af',
          'highpass=f=28,equalizer=f=68:t=q:w=1.1:g=1.4,equalizer=f=320:t=q:w=1.0:g=-1.2,equalizer=f=3400:t=q:w=1.3:g=1.1,equalizer=f=10500:t=q:w=0.9:g=1.3,acompressor=threshold=-15dB:ratio=2.1:attack=14:release=140:makeup=1.5,loudnorm=I=-14:TP=-1.2:LRA=8',
          '-codec:a', 'libmp3lame',
          '-b:a', '224k',
          '-ar', '44100',
          mp3Path,
        ],
        { stdio: 'pipe' }
      );
    } else if (REBUILD_ALL || !fs.existsSync(mp3Path)) {
      const midPath = path.join(tmpDir, `${song.songId}.mid`);
      const wavPath = path.join(tmpDir, `${song.songId}.wav`);
      fs.writeFileSync(midPath, song.midiBuffer);

      execFileSync(
        'fluidsynth',
        ['-ni', '-g', '0.78', '-R', '1', '-C', '1', '-r', '44100', '-F', wavPath, SF_FLUID, midPath],
        { stdio: 'pipe' }
      );
      execFileSync(
        'ffmpeg',
        [
          '-y', '-loglevel', 'error', '-i', wavPath,
          '-af', 'highpass=f=32,equalizer=f=90:t=q:w=1.2:g=1.8,equalizer=f=3200:t=q:w=1.4:g=1.2,acompressor=threshold=-14dB:ratio=2.4:attack=12:release=140:makeup=2,loudnorm=I=-14:TP=-1.2:LRA=9',
          '-codec:a', 'libmp3lame', '-b:a', '160k', '-ar', '44100', mp3Path,
        ],
        { stdio: 'pipe' }
      );
    }

    const durationMs = probeDurationMs(mp3Path);
    for (const d of ['easy', 'normal', 'hard', 'expert']) {
      song.charts[d].durationMs = durationMs;
    }

    const chartBundle = {
      id: song.songId,
      title: song.title,
      artist: song.artist,
      genre: song.genre,
      ...(song.tierTag ? { tierTag: song.tierTag } : {}),
      bpm: song.bpm,
      offsetMs: 0,
      durationMs,
      biome: song.biome,
      cover: song.cover,
      audioUrl: song.audioUrl,
      previewStartMs: Math.round(song.totalBeats * (song.previewRatio ?? 0.36) * (60000 / song.bpm)),
      charts: {
        easy: song.charts.easy,
        normal: song.charts.normal,
        hard: song.charts.hard,
        expert: song.charts.expert,
      },
    };

    const chartPath = path.join(CHARTS_DIR, `${song.songId}.json`);
    fs.writeFileSync(chartPath, JSON.stringify(chartBundle, null, 2));

    const mp3SizeKb = Math.round(fs.statSync(mp3Path).size / 1024);
    const fmt = (c) => `${c.totalJudgments}j(L${c.level})`;
    console.log(
      `✓ ${song.title.padEnd(20)} | ${String(song.bpm).padStart(3)} BPM | ${(durationMs / 1000).toFixed(1)}s | ${String(mp3SizeKb).padStart(4)} KB | ` +
        `EZ:${fmt(song.charts.easy).padEnd(10)} NM:${fmt(song.charts.normal).padEnd(10)} HD:${fmt(song.charts.hard).padEnd(10)} EX:${fmt(song.charts.expert)}`
    );
  }

  console.log('\nAll 8 built-in songs & 32 synchronized charts (4 difficulties each) built successfully.');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
