/**
 * Horizon Pulse — 5 Full-Length Non-Repetitive Musical Compositions + Synchronized Chart Generators.
 *
 * Each song features an 8-section full arrangement (~96–114 seconds):
 *   Intro -> Verse A -> Pre-Chorus -> Chorus A -> Verse B (fresh melody/groove)
 *   -> Bridge / Solo (harmonic shift) -> Modulated Final Chorus -> Outro
 *
 * All melody notes, sustains, glides, and harmonic accents are captured into a structured
 * musical event stream, which is transformed into accurate, fun, playable 4-lane Normal & Hard charts.
 */

import { MidiTrackBuilder, encodeMidiFile } from './midi-writer.mjs';
import { buildAllFourDifficultyCharts } from './chart-artisan.mjs';
import { createNewStudioSongs } from './new-songs.mjs';

// General MIDI Drum Map (Channel 9)
const DRUM = {
  KICK: 36,
  RIM: 37,
  SNARE: 38,
  CLAP: 39,
  CLOSED_HH: 42,
  LOW_TOM: 45,
  OPEN_HH: 46,
  MID_TOM: 47,
  CRASH: 49,
  HIGH_TOM: 50,
  RIDE: 51,
  TAMB: 54,
  SHAKER: 70,
};

// General MIDI Instrument Programs
const GM = {
  GRAND_PIANO: 0,
  BRIGHT_PIANO: 1,
  ELECTRIC_PIANO_1: 4, // Rhodes
  ELECTRIC_PIANO_2: 5, // DX7 FM
  VIBRAPHONE: 11,
  MARIMBA: 12,
  NYLON_GUITAR: 24,
  STEEL_GUITAR: 25,
  JAZZ_GUITAR: 26,
  CLEAN_GUITAR: 27,
  ACOUSTIC_BASS: 32,
  FINGER_BASS: 33,
  SLAP_BASS: 36,
  SYNTH_BASS_1: 38,
  SYNTH_BASS_2: 39,
  VIOLIN: 40,
  STRINGS_ENSEMBLE: 48,
  SLOW_STRINGS: 49,
  SYNTH_STRINGS: 50,
  CHOIR_AAHS: 52,
  BRASS_SECTION: 61,
  SYNTH_BRASS: 62,
  ALTO_SAX: 65,
  FLUTE: 73,
  LEAD_SQUARE: 80,
  LEAD_SAW: 81,
  LEAD_CALLIOPE: 82,
  PAD_NEW_AGE: 88,
  PAD_WARM: 89,
  PAD_POLYSYNTH: 90,
  FX_CRYSTAL: 98,
  KALIMBA: 108,
};

const NOTE_OFFSETS = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, 'E#': 5, Fb: 4, F: 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, 'B#': 12, Cb: -1,
};

function midiNote(name) {
  const m = /^([A-G][#b]?)(-?\d)$/.exec(name);
  if (!m || NOTE_OFFSETS[m[1]] === undefined) throw new Error(`Invalid note name: ${name}`);
  return (parseInt(m[2], 10) + 1) * 12 + NOTE_OFFSETS[m[1]];
}

/**
 * Helper to resolve chord symbol like 'Cmaj7', 'Am7', 'F#m7', 'G9', 'Bdim', 'Dm9'
 */
function chordPitches(symbol, octave = 3) {
  const m = /^([A-G][#b]?)(.*)$/.exec(symbol);
  if (!m) throw new Error(`Invalid chord: ${symbol}`);
  const root = (octave + 1) * 12 + NOTE_OFFSETS[m[1]];
  const qual = m[2];
  let intervals = [0, 4, 7];
  if (qual === 'm') intervals = [0, 3, 7];
  else if (qual === 'maj7') intervals = [0, 4, 7, 11];
  else if (qual === 'maj9') intervals = [0, 4, 7, 11, 14];
  else if (qual === 'm7') intervals = [0, 3, 7, 10];
  else if (qual === 'm9') intervals = [0, 3, 7, 10, 14];
  else if (qual === '7') intervals = [0, 4, 7, 10];
  else if (qual === '9') intervals = [0, 4, 7, 10, 14];
  else if (qual === 'sus4') intervals = [0, 5, 7, 12];
  else if (qual === 'sus2') intervals = [0, 2, 7, 12];
  else if (qual === 'add9') intervals = [0, 4, 7, 14];
  else if (qual === 'dim7') intervals = [0, 3, 6, 9];
  else if (qual === 'm7b5') intervals = [0, 3, 6, 10];
  else if (qual === '6') intervals = [0, 4, 7, 9];
  else if (qual === 'm6') intervals = [0, 3, 7, 9];
  return intervals.map((i) => root + i);
}

function transposeChord(symbol, semitones) {
  if (semitones === 0) return symbol;
  const names = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const m = /^([A-G][#b]?)(.*)$/.exec(symbol);
  const idx = (NOTE_OFFSETS[m[1]] + semitones + 120) % 12;
  return names[idx] + m[2];
}

/**
 * Melody notation helper:
 * Each phrase item is [offsetBeatInPhrase, pitchNameOrMidi, durBeats, vel?, tag?]
 * tag can be 'accent' | 'slide' | 'hold' | 'normal'
 */
function addPhrase(track, eventLog, baseBeat, items, transpose = 0, velScale = 1, section = 'verse', priority = 1) {
  for (const item of items) {
    const [off, noteSpec, dur, rawVel = 96, tag = 'normal'] = item;
    const pitch = (typeof noteSpec === 'number' ? noteSpec : midiNote(noteSpec)) + transpose;
    const startBeat = baseBeat + off;
    const vel = Math.min(125, Math.max(30, Math.round(rawVel * velScale)));
    track.addNote(pitch, startBeat, Math.max(0.12, dur * 0.94), vel);
    if (eventLog) {
      eventLog.push({
        beat: startBeat,
        dur,
        pitch,
        vel,
        tag,
        section,
        priority,
      });
    }
  }
}

/**
 * Adds rich musical accompaniment (chords, bass, arpeggio, drums) per bar with distinct patterns
 * so no section feels repetitive.
 */
function addGrooveBar(tracks, barBeat, chordSym, style, barIndex, section, accentLog) {
  const { chordTrack, bassTrack, arpTrack, padTrack, drumTrack } = tracks;
  const notes = chordPitches(chordSym, 4);
  const root = chordPitches(chordSym, 2)[0];
  const fifth = root + 7;
  const oct = root + 12;
  const isEndOf4 = barIndex % 4 === 3;
  const isEndOf8 = barIndex % 8 === 7;

  // 1) Chord comping
  if (style.comp === 'tropical') {
    const pat = [
      [0, 0.75, 76], [1.5, 0.5, 68], [2.5, 0.75, 74], [3.5, 0.45, 66],
    ];
    for (const [o, d, v] of pat) {
      notes.forEach((n, idx) => chordTrack.addNote(n, barBeat + o + idx * 0.015, d, v));
    }
  } else if (style.comp === 'citypop') {
    const pat = [
      [0, 0.45, 84], [0.75, 0.45, 72], [1.5, 0.6, 80], [2.25, 0.4, 70], [3.0, 0.65, 82],
    ];
    for (const [o, d, v] of pat) {
      notes.forEach((n, idx) => chordTrack.addNote(n, barBeat + o + idx * 0.01, d, v));
    }
  } else if (style.comp === 'synthpop') {
    for (let step = 0; step < 8; step++) {
      const accent = step === 0 || step === 3 || step === 6;
      const v = accent ? 82 : 62;
      notes.forEach((n) => chordTrack.addNote(n, barBeat + step * 0.5, 0.42, v));
    }
  } else if (style.comp === 'swing') {
    const pat = [[0, 0.65, 84], [1.33, 0.35, 70], [2.0, 0.6, 80], [3.33, 0.45, 76]];
    for (const [o, d, v] of pat) {
      notes.forEach((n) => chordTrack.addNote(n, barBeat + o, d, v));
    }
  } else if (style.comp === 'artcore') {
    // Broken piano arpeggio chords
    const seq = [notes[0], notes[1], notes[2], notes[notes.length - 1], notes[2], notes[1], notes[0] + 12, notes[2]];
    for (let i = 0; i < 8; i++) {
      chordTrack.addNote(seq[i % seq.length], barBeat + i * 0.5, 0.48, i % 2 === 0 ? 84 : 70);
    }
  } else if (style.comp === 'gentle') {
    notes.forEach((n, i) => chordTrack.addNote(n, barBeat + i * 0.06, 3.6, 66));
  }

  // 2) Pad / Strings
  if (padTrack && style.padVol > 0) {
    const padNotes = chordPitches(chordSym, 4).slice(0, 3);
    for (const n of padNotes) {
      padTrack.addNote(n, barBeat, 3.9, style.padVol);
    }
  }

  // 3) Bassline
  if (bassTrack && style.bass !== 'none') {
    if (style.bass === 'bounce') {
      bassTrack.addNote(root, barBeat, 0.75, 92);
      bassTrack.addNote(oct, barBeat + 1.0, 0.4, 78);
      bassTrack.addNote(fifth, barBeat + 1.5, 0.45, 84);
      bassTrack.addNote(root, barBeat + 2.0, 0.75, 90);
      bassTrack.addNote(fifth, barBeat + 3.0, 0.45, 82);
      bassTrack.addNote(oct - 2, barBeat + 3.5, 0.45, 84);
    } else if (style.bass === 'slap') {
      bassTrack.addNote(root, barBeat, 0.45, 98);
      bassTrack.addNote(oct, barBeat + 0.75, 0.25, 86);
      bassTrack.addNote(root, barBeat + 1.25, 0.45, 92);
      bassTrack.addNote(fifth, barBeat + 2.0, 0.4, 90);
      bassTrack.addNote(oct, barBeat + 2.5, 0.35, 92);
      bassTrack.addNote(oct - 2, barBeat + 3.25, 0.3, 84);
      bassTrack.addNote(fifth, barBeat + 3.5, 0.4, 88);
    } else if (style.bass === 'driving8') {
      for (let i = 0; i < 8; i++) {
        const p = i % 2 === 0 ? root : (i === 7 ? fifth : oct);
        bassTrack.addNote(p, barBeat + i * 0.5, 0.44, i % 2 === 0 ? 94 : 76);
      }
    } else if (style.bass === 'walking') {
      const walk = [root, root + 2, root + 4, fifth];
      for (let i = 0; i < 4; i++) {
        bassTrack.addNote(walk[i], barBeat + i, 0.88, 92 - i * 3);
      }
    } else if (style.bass === 'sub') {
      bassTrack.addNote(root, barBeat, 1.9, 86);
      bassTrack.addNote(fifth, barBeat + 2.0, 1.9, 82);
    }
  }

  // 4) Sparkle Arpeggio
  if (arpTrack && style.arp) {
    const up = [...notes, notes[0] + 12];
    const steps = style.arp === '16th' ? 16 : 8;
    const stepDur = 4 / steps;
    for (let i = 0; i < steps; i++) {
      const idx = style.arp === '16th'
        ? [0, 1, 2, 3, 4, 3, 2, 1][i % 8]
        : [0, 2, 1, 3, 2, 4, 3, 1][i % 8];
      const pitch = up[idx % up.length];
      arpTrack.addNote(pitch, barBeat + i * stepDur, stepDur * 0.85, 58 + (i % 4 === 0 ? 14 : 0));
      if (tracks.counterEvents && (steps === 8 || i % 2 === 0)) {
        tracks.counterEvents.push({
          beat: barBeat + i * stepDur,
          dur: 0.5,
          pitch: pitch + 12,
          vel: 90,
          section,
          layer: 'counter',
        });
      }
    }
  }

  // 5) Drums
  if (drumTrack && style.drums !== 'none') {
    if (barIndex === 0 && (section === 'chorusA' || section === 'finalChorus')) {
      drumTrack.addNote(DRUM.CRASH, barBeat, 1.5, 102);
      accentLog.push({ beat: barBeat, strength: 1.0, kind: 'downbeat' });
    }

    if (style.drums === 'light') {
      drumTrack.addNote(DRUM.KICK, barBeat, 0.4, 82);
      drumTrack.addNote(DRUM.RIM, barBeat + 1.0, 0.25, 68);
      drumTrack.addNote(DRUM.KICK, barBeat + 2.5, 0.4, 76);
      drumTrack.addNote(DRUM.RIM, barBeat + 3.0, 0.25, 72);
      for (let i = 0; i < 8; i++) {
        drumTrack.addNote(DRUM.SHAKER, barBeat + i * 0.5, 0.2, i % 2 === 0 ? 58 : 42);
      }
    } else if (style.drums === 'pop') {
      drumTrack.addNote(DRUM.KICK, barBeat, 0.4, 96);
      drumTrack.addNote(DRUM.SNARE, barBeat + 1.0, 0.35, 88);
      drumTrack.addNote(DRUM.KICK, barBeat + 2.0, 0.4, 92);
      drumTrack.addNote(DRUM.KICK, barBeat + 2.5, 0.35, 82);
      drumTrack.addNote(DRUM.SNARE, barBeat + 3.0, 0.35, 92);
      for (let i = 0; i < 8; i++) {
        const hh = i === 7 && isEndOf4 ? DRUM.OPEN_HH : DRUM.CLOSED_HH;
        drumTrack.addNote(hh, barBeat + i * 0.5, 0.25, i % 2 === 0 ? 66 : 48);
      }
      if (section === 'chorusA' || section === 'finalChorus') {
        drumTrack.addNote(DRUM.TAMB, barBeat + 1.0, 0.25, 64);
        drumTrack.addNote(DRUM.TAMB, barBeat + 3.0, 0.25, 66);
      }
    } else if (style.drums === 'fourOnFloor') {
      for (let b = 0; b < 4; b++) {
        drumTrack.addNote(DRUM.KICK, barBeat + b, 0.4, 98);
        drumTrack.addNote(DRUM.OPEN_HH, barBeat + b + 0.5, 0.28, 66);
      }
      drumTrack.addNote(DRUM.SNARE, barBeat + 1.0, 0.35, 92);
      drumTrack.addNote(DRUM.CLAP, barBeat + 1.0, 0.25, 76);
      drumTrack.addNote(DRUM.SNARE, barBeat + 3.0, 0.35, 94);
      drumTrack.addNote(DRUM.CLAP, barBeat + 3.0, 0.25, 78);
    } else if (style.drums === 'swing') {
      drumTrack.addNote(DRUM.KICK, barBeat, 0.4, 94);
      drumTrack.addNote(DRUM.KICK, barBeat + 2.0, 0.4, 90);
      drumTrack.addNote(DRUM.SNARE, barBeat + 1.0, 0.3, 86);
      drumTrack.addNote(DRUM.SNARE, barBeat + 3.0, 0.3, 90);
      // Swing ride pattern
      drumTrack.addNote(DRUM.RIDE, barBeat, 0.4, 72);
      drumTrack.addNote(DRUM.RIDE, barBeat + 1.0, 0.4, 68);
      drumTrack.addNote(DRUM.RIDE, barBeat + 1.66, 0.25, 62);
      drumTrack.addNote(DRUM.RIDE, barBeat + 2.0, 0.4, 72);
      drumTrack.addNote(DRUM.RIDE, barBeat + 3.0, 0.4, 68);
      drumTrack.addNote(DRUM.RIDE, barBeat + 3.66, 0.25, 64);
    } else if (style.drums === 'artcore') {
      // Energetic melodic breakbeat / fast rhythm game drums
      drumTrack.addNote(DRUM.KICK, barBeat, 0.35, 102);
      drumTrack.addNote(DRUM.KICK, barBeat + 1.5, 0.35, 90);
      drumTrack.addNote(DRUM.KICK, barBeat + 2.0, 0.35, 96);
      drumTrack.addNote(DRUM.KICK, barBeat + 2.75, 0.3, 84);
      drumTrack.addNote(DRUM.SNARE, barBeat + 1.0, 0.3, 98);
      drumTrack.addNote(DRUM.SNARE, barBeat + 3.0, 0.3, 102);
      for (let i = 0; i < 8; i++) {
        drumTrack.addNote(i === 6 ? DRUM.OPEN_HH : DRUM.CLOSED_HH, barBeat + i * 0.5, 0.22, i % 2 === 0 ? 74 : 56);
      }
    } else if (style.drums === 'buildup') {
      const div = isEndOf4 ? 0.25 : 0.5;
      for (let t = 0; t < 4; t += div) {
        const ramp = 60 + Math.round((t / 4) * 45);
        drumTrack.addNote(DRUM.SNARE, barBeat + t, 0.2, ramp);
        if (t % 1 === 0) drumTrack.addNote(DRUM.KICK, barBeat + t, 0.3, ramp);
      }
    }

    // Musical drum fills at phrase endings (every 4 or 8 bars)
    if (isEndOf8 && style.drums !== 'none' && style.drums !== 'buildup') {
      drumTrack.addNote(DRUM.HIGH_TOM, barBeat + 3.0, 0.25, 90);
      drumTrack.addNote(DRUM.MID_TOM, barBeat + 3.25, 0.25, 92);
      drumTrack.addNote(DRUM.LOW_TOM, barBeat + 3.5, 0.25, 95);
      drumTrack.addNote(DRUM.SNARE, barBeat + 3.75, 0.25, 100);
      accentLog.push({ beat: barBeat + 3.5, strength: 0.85, kind: 'fill' });
    } else if (isEndOf4 && style.drums !== 'none' && style.drums !== 'buildup') {
      drumTrack.addNote(DRUM.SNARE, barBeat + 3.5, 0.25, 86);
      drumTrack.addNote(DRUM.MID_TOM, barBeat + 3.75, 0.25, 88);
    }
  }
}

/**
 * Generates an accurate, fun, and ergonomic 4-lane rhythm chart directly from the song's
 * melody events, sustained tones, glides, and structural accents.
 */
function buildChartFromMusicalEvents({
  songId,
  title,
  artist,
  bpm,
  biome,
  cover,
  audioUrl,
  totalBeats,
  melodyEvents,
  accentLog,
  difficulty, // 'normal' | 'hard'
  level,
}) {
  const beatMs = 60000 / bpm;
  const offsetMs = 0; // FluidSynth renders beat 0 precisely at 0ms
  const durationMs = Math.round((totalBeats + 4) * beatMs);

  // Deduplicate & sort melody events by beat (prefer higher priority / pitch)
  const sorted = [...melodyEvents].sort((a, b) => a.beat - b.beat || b.priority - a.priority || b.pitch - a.pitch);

  // Minimum spacing between notes for comfortable mobile thumb play
  const minGapBeats = difficulty === 'hard' ? 0.25 : 0.5;
  const filtered = [];
  for (const ev of sorted) {
    if (ev.beat < 2) continue; // small graceful 2-beat breath at very start before first note
    const prev = filtered[filtered.length - 1];
    if (prev && ev.beat - prev.beat < minGapBeats - 0.001) continue;
    filtered.push(ev);
  }

  // Compute pitch range for musical contour-to-lane mapping
  const pitches = filtered.map((e) => e.pitch);
  const minP = Math.min(...pitches);
  const maxP = Math.max(...pitches);
  const span = Math.max(1, maxP - minP);

  function pitchToLane(pitch, prevLane, prevPitch) {
    const norm = (pitch - minP) / span;
    let lane = Math.min(3, Math.max(0, Math.floor(norm * 4)));
    if (prevLane !== null && prevPitch !== null) {
      const diff = pitch - prevPitch;
      if (diff >= 2 && lane <= prevLane && prevLane < 3) lane = prevLane + 1;
      else if (diff <= -2 && lane >= prevLane && prevLane > 0) lane = prevLane - 1;
      else if (diff === 0 && lane === prevLane) lane = prevLane; // repeated note stays on same lane!
    }
    return lane;
  }

  // Track busy windows per lane (in beats) to strictly prevent overlaps
  const laneFreeBeat = [0, 0, 0, 0];
  const notes = [];
  let idCounter = 1;
  let prevLane = null;
  let prevPitch = null;
  let slideCooldownBeat = -8;
  let doubleCooldownBeat = -4;

  // Quick lookup for downbeat/fill accents
  const accentSet = new Set(accentLog.map((a) => Math.round(a.beat * 4)));

  for (let i = 0; i < filtered.length; i++) {
    const ev = filtered[i];
    const next = filtered[i + 1];
    const beat = Math.round(ev.beat * 16) / 16;
    const nextBeat = next ? next.beat : totalBeats;
    const availGap = nextBeat - beat;

    // Pick preferred lane from musical pitch contour
    let lane = pitchToLane(ev.pitch, prevLane, prevPitch);

    // If lane is busy (e.g. a Hold/Slide is still active on it), pick nearest free lane
    if (laneFreeBeat[lane] > beat + 0.02) {
      const candidates = [0, 1, 2, 3]
        .filter((l) => laneFreeBeat[l] <= beat + 0.02)
        .sort((a, b) => Math.abs(a - lane) - Math.abs(b - lane));
      if (candidates.length === 0) continue;
      lane = candidates[0];
    }

    const timeMs = Math.round(beat * beatMs);
    const isStrongSection = ev.section === 'chorusA' || ev.section === 'finalChorus' || ev.section === 'bridge';
    const isAccent = ev.tag === 'accent' || accentSet.has(Math.round(beat * 4));

    // Decide note type: Slide, Hold, or Tap
    const wantSlide =
      (ev.tag === 'slide' || (ev.dur >= 1.25 && isStrongSection && beat - slideCooldownBeat >= (difficulty === 'hard' ? 6 : 10))) &&
      availGap >= 1.25;

    const wantHold =
      !wantSlide &&
      (ev.tag === 'hold' || ev.dur >= (difficulty === 'hard' ? 1.0 : 1.25)) &&
      availGap >= 0.75;

    if (wantSlide) {
      const slideDurBeats = Math.min(Math.max(1.0, Math.round(ev.dur * 2) / 2), Math.min(2.5, availGap - 0.25));
      if (slideDurBeats >= 0.75) {
        // Choose destination lane based on next pitch direction or expressive sweep
        const nextPitch = next ? next.pitch : ev.pitch + 3;
        const dir = nextPitch >= ev.pitch ? 1 : -1;
        let endLane = lane + dir * (difficulty === 'hard' ? 2 : 1);
        if (endLane < 0 || endLane > 3) endLane = lane - dir * (difficulty === 'hard' ? 2 : 1);
        endLane = Math.max(0, Math.min(3, endLane));
        if (endLane === lane) endLane = lane < 2 ? lane + 1 : lane - 1;

        // Hard mode occasionally adds a mid-point bend (3-point curved slide!)
        const useMid = difficulty === 'hard' && slideDurBeats >= 1.75 && ev.section !== 'verseA';
        const points = [];
        if (useMid) {
          const midLane = Math.max(0, Math.min(3, endLane === lane ? 1 : (lane + endLane) / 2 + (dir > 0 ? 0.5 : -0.5)));
          const midLaneInt = Math.max(0, Math.min(3, Math.round(midLane)));
          const finalLane = midLaneInt === endLane ? (endLane > 1 ? endLane - 1 : endLane + 1) : endLane;
          points.push(
            { timeMs, lane },
            { timeMs: Math.round((beat + slideDurBeats * 0.5) * beatMs), lane: midLaneInt },
            { timeMs: Math.round((beat + slideDurBeats) * beatMs), lane: finalLane }
          );
          endLane = finalLane;
        } else {
          points.push(
            { timeMs, lane },
            { timeMs: Math.round((beat + slideDurBeats) * beatMs), lane: endLane }
          );
        }

        notes.push({
          id: `n${idCounter++}`,
          type: 'slide',
          lane,
          timeMs,
          endTimeMs: points[points.length - 1].timeMs,
          points,
        });

        // Reserve swept lanes slightly past end for comfortable release
        const minL = Math.min(...points.map((p) => p.lane));
        const maxL = Math.max(...points.map((p) => p.lane));
        for (let l = minL; l <= maxL; l++) {
          laneFreeBeat[l] = Math.max(laneFreeBeat[l], beat + slideDurBeats + 0.25);
        }
        slideCooldownBeat = beat;
        prevLane = endLane;
        prevPitch = ev.pitch;
        continue;
      }
    }

    if (wantHold) {
      // Exact musical sustain duration so releasing right at end aligns with beat/phrase release!
      const rawHold = Math.min(ev.dur, availGap - 0.25);
      const holdBeats = Math.max(0.5, Math.round(rawHold * 4) / 4);
      if (holdBeats >= 0.5) {
        const endTimeMs = Math.round((beat + holdBeats) * beatMs);
        notes.push({
          id: `n${idCounter++}`,
          type: 'hold',
          lane,
          timeMs,
          endTimeMs,
        });
        laneFreeBeat[lane] = beat + holdBeats + 0.25;

        // On strong chorus downbeats in Hard (or accented bar starts), pair a Tap with a Hold for simultaneous bar!
        if (
          isAccent &&
          beat - doubleCooldownBeat >= (difficulty === 'hard' ? 3.5 : 7.5)
        ) {
          const pairLane = lane < 2 ? 3 : 0;
          if (laneFreeBeat[pairLane] <= beat + 0.02) {
            notes.push({
              id: `n${idCounter++}`,
              type: 'tap',
              lane: pairLane,
              timeMs,
            });
            laneFreeBeat[pairLane] = beat + 0.25;
            doubleCooldownBeat = beat;
          }
        }
        prevLane = lane;
        prevPitch = ev.pitch;
        continue;
      }
    }

    // Standard Tap Note
    notes.push({
      id: `n${idCounter++}`,
      type: 'tap',
      lane,
      timeMs,
    });
    laneFreeBeat[lane] = beat + 0.22;

    // Simultaneous Double Note (triggers horizontal connecting bar between Note A and Note B!)
    const allowDouble =
      (isAccent || (difficulty === 'hard' && isStrongSection && beat % 2 === 0)) &&
      beat - doubleCooldownBeat >= (difficulty === 'hard' ? 2.5 : 5.5);

    if (allowDouble) {
      // Pick ergonomic opposite-hand lane (left hand: 0/1, right hand: 2/3)
      const preferredPairs = lane === 0 ? [3, 2] : lane === 1 ? [3, 2] : lane === 2 ? [0, 1] : [0, 1];
      const pairLane = preferredPairs.find((l) => laneFreeBeat[l] <= beat + 0.02);
      if (pairLane !== undefined) {
        notes.push({
          id: `n${idCounter++}`,
          type: 'tap',
          lane: pairLane,
          timeMs,
        });
        laneFreeBeat[pairLane] = beat + 0.22;
        doubleCooldownBeat = beat;
      }
    }

    prevLane = lane;
    prevPitch = ev.pitch;
  }

  // Sort strictly by timeMs then lane
  notes.sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);

  // Calculate exact totalJudgments: Tap = 1, Hold = 2 (head + exact end release), Slide = points.length
  let totalJudgments = 0;
  for (const n of notes) {
    if (n.type === 'tap') totalJudgments += 1;
    else if (n.type === 'hold') totalJudgments += 2;
    else if (n.type === 'slide') totalJudgments += n.points ? n.points.length : 2;
  }

  return {
    id: `${songId}-${difficulty}`,
    songId,
    title,
    artist,
    difficulty: difficulty === 'hard' ? 'Hard' : 'Normal',
    level,
    bpm,
    offsetMs,
    durationMs,
    biome,
    cover,
    audioUrl,
    totalJudgments,
    notes,
  };
}

// ============================================================================
// SONG 1: SUNLIT MORNING (112 BPM, F Major -> G Major Final Chorus, ~103s)
// Tropical Acoustic-Pop — Nylon Guitar, Marimba, Rhodes, Flute Solo
// ============================================================================
function composeSunlitMorning() {
  const bpm = 112;
  const tempoTrack = new MidiTrackBuilder('Tempo', 0);
  tempoTrack.setTempo(bpm, 0);
  tempoTrack.setTimeSignature(4, 4, 0);

  const leadTrack = new MidiTrackBuilder('MarimbaLead', 0);
  leadTrack.setProgram(GM.MARIMBA, 0);
  leadTrack.setCC(7, 114); leadTrack.setCC(10, 62); leadTrack.setCC(91, 42);

  const soloTrack = new MidiTrackBuilder('FluteSolo', 1);
  soloTrack.setProgram(GM.FLUTE, 0);
  soloTrack.setCC(7, 108); soloTrack.setCC(10, 72); soloTrack.setCC(91, 55);

  const chordTrack = new MidiTrackBuilder('NylonGuitar', 2);
  chordTrack.setProgram(GM.NYLON_GUITAR, 0);
  chordTrack.setCC(7, 88); chordTrack.setCC(10, 44); chordTrack.setCC(91, 35);

  const bassTrack = new MidiTrackBuilder('FingerBass', 3);
  bassTrack.setProgram(GM.FINGER_BASS, 0);
  bassTrack.setCC(7, 98); bassTrack.setCC(10, 64);

  const arpTrack = new MidiTrackBuilder('RhodesSparkle', 4);
  arpTrack.setProgram(GM.ELECTRIC_PIANO_1, 0);
  arpTrack.setCC(7, 74); arpTrack.setCC(10, 86); arpTrack.setCC(91, 48);

  const padTrack = new MidiTrackBuilder('WarmPad', 5);
  padTrack.setProgram(GM.SLOW_STRINGS, 0);
  padTrack.setCC(7, 62); padTrack.setCC(10, 64); padTrack.setCC(91, 60);

  const drumTrack = new MidiTrackBuilder('Drums', 9);
  drumTrack.setCC(7, 96);

  const tracks = { chordTrack, bassTrack, arpTrack, padTrack, drumTrack };
  const melodyEvents = [];
  const accentLog = [];

  // Chord progressions per section (distinct per section!)
  const sections = [
    { name: 'intro', chords: ['Fmaj7', 'Cadd9', 'Dm7', 'Bbmaj7'], style: { comp: 'tropical', bass: 'sub', arp: '8th', drums: 'light', padVol: 48 }, tr: 0 },
    { name: 'verseA', chords: ['Fmaj7', 'Am7', 'Bbmaj7', 'C9', 'Dm7', 'Am7', 'Gm7', 'C7'], style: { comp: 'tropical', bass: 'bounce', arp: null, drums: 'pop', padVol: 42 }, tr: 0 },
    { name: 'preChorus', chords: ['Bbmaj7', 'Cadd9', 'Am7', 'Dm7'], style: { comp: 'tropical', bass: 'bounce', arp: '8th', drums: 'buildup', padVol: 58 }, tr: 0 },
    { name: 'chorusA', chords: ['Fmaj7', 'C9', 'Dm7', 'Bbmaj7', 'Fmaj7', 'Am7', 'Gm7', 'C9'], style: { comp: 'tropical', bass: 'bounce', arp: '8th', drums: 'pop', padVol: 64 }, tr: 0 },
    { name: 'verseB', chords: ['Dm7', 'Bbmaj7', 'Fmaj7', 'Cadd9', 'Gm7', 'Am7', 'Bbmaj7', 'C9'], style: { comp: 'citypop', bass: 'bounce', arp: '8th', drums: 'pop', padVol: 50 }, tr: 0 },
    { name: 'bridge', chords: ['Bbmaj7', 'Bbm6', 'Am7', 'Dm7', 'Gm7', 'Am7', 'Bbmaj7', 'D7'], style: { comp: 'gentle', bass: 'sub', arp: '8th', drums: 'light', padVol: 68 }, tr: 0 },
    // Modulated up +2 semitones to G Major!
    { name: 'finalChorus', chords: ['Fmaj7', 'C9', 'Dm7', 'Bbmaj7', 'Fmaj7', 'Am7', 'Gm7', 'C9'], style: { comp: 'tropical', bass: 'bounce', arp: '16th', drums: 'fourOnFloor', padVol: 72 }, tr: 2 },
    { name: 'outro', chords: ['Fmaj7', 'Cadd9', 'Bbmaj7', 'Fmaj7'], style: { comp: 'gentle', bass: 'sub', arp: '8th', drums: 'none', padVol: 58 }, tr: 2 },
  ];

  // Distinct melodies for each section (never repeating Verse A in Verse B!)
  const MEL = {
    intro: [
      [0, 'A4', 0.5], [0.5, 'C5', 0.5], [1, 'F5', 1.0, 100, 'hold'], [2.5, 'E5', 0.5], [3, 'C5', 1.0],
      [4, 'G4', 0.5], [4.5, 'C5', 0.5], [5, 'E5', 1.0], [6.5, 'D5', 0.5], [7, 'C5', 1.0],
      [8, 'A4', 0.5], [8.5, 'D5', 0.5], [9, 'F5', 1.5, 102, 'slide'], [11, 'E5', 0.5], [11.5, 'D5', 0.5],
      [12, 'D5', 1.0, 98, 'accent'], [13, 'C5', 0.5], [13.5, 'A4', 0.5], [14, 'G4', 1.5, 94, 'hold'],
    ],
    verseA: [
      [0, 'C5', 0.5], [0.5, 'A4', 0.5], [1, 'F4', 0.5], [1.5, 'A4', 0.5], [2, 'C5', 1.0, 96, 'hold'], [3.5, 'D5', 0.5],
      [4, 'E5', 0.75], [4.75, 'C5', 0.75], [5.5, 'A4', 1.0], [7, 'C5', 0.5], [7.5, 'D5', 0.5],
      [8, 'F5', 0.75, 102, 'accent'], [8.75, 'D5', 0.75], [9.5, 'Bb4', 1.0], [11, 'C5', 0.5], [11.5, 'D5', 0.5],
      [12, 'E5', 1.5, 100, 'slide'], [13.5, 'D5', 0.5], [14, 'C5', 1.5, 94, 'hold'],
      [16, 'F5', 0.5], [16.5, 'E5', 0.5], [17, 'D5', 0.5], [17.5, 'C5', 0.5], [18, 'A4', 1.0], [19.5, 'C5', 0.5],
      [20, 'E5', 0.5], [20.5, 'D5', 0.5], [21, 'C5', 1.0], [22.5, 'A4', 0.5], [23, 'G4', 1.0],
      [24, 'Bb4', 0.5], [24.5, 'C5', 0.5], [25, 'D5', 0.5], [25.5, 'F5', 0.5], [26, 'E5', 1.0, 100, 'hold'], [27.5, 'D5', 0.5],
      [28, 'C5', 1.0, 98, 'accent'], [29, 'D5', 0.5], [29.5, 'E5', 0.5], [30, 'G5', 1.5, 106, 'slide'],
    ],
    preChorus: [
      [0, 'D5', 0.5], [0.5, 'F5', 0.5], [1, 'A5', 1.0, 106, 'accent'], [2, 'G5', 0.5], [2.5, 'F5', 0.5], [3, 'D5', 1.0],
      [4, 'E5', 0.5], [4.5, 'G5', 0.5], [5, 'C6', 1.25, 110, 'hold'], [6.5, 'A5', 0.5], [7, 'G5', 1.0],
      [8, 'E5', 0.5], [8.5, 'A5', 0.5], [9, 'G5', 0.75], [9.75, 'E5', 0.75], [10.5, 'C5', 1.0],
      [12, 'D5', 0.5], [12.5, 'E5', 0.5], [13, 'F5', 0.5], [13.5, 'G5', 0.5], [14, 'A5', 1.75, 114, 'slide'],
    ],
    chorusA: [
      [0, 'A5', 0.75, 114, 'accent'], [0.75, 'G5', 0.5], [1.25, 'F5', 0.75], [2, 'C5', 0.5], [2.5, 'D5', 0.5], [3, 'F5', 1.0, 108, 'hold'],
      [4, 'G5', 0.75, 112, 'accent'], [4.75, 'E5', 0.5], [5.25, 'C5', 0.75], [6, 'D5', 0.5], [6.5, 'E5', 0.5], [7, 'G5', 1.0],
      [8, 'A5', 0.5, 114, 'accent'], [8.5, 'Bb5', 0.5], [9, 'A5', 0.5], [9.5, 'G5', 0.5], [10, 'F5', 1.5, 110, 'slide'], [11.5, 'D5', 0.5],
      [12, 'F5', 0.75], [12.75, 'G5', 0.75], [13.5, 'A5', 1.0, 112, 'hold'], [15, 'G5', 0.5], [15.5, 'F5', 0.5],
      [16, 'C6', 0.75, 116, 'accent'], [16.75, 'A5', 0.5], [17.25, 'F5', 0.75], [18, 'A5', 0.5], [18.5, 'G5', 0.5], [19, 'F5', 1.0],
      [20, 'E5', 0.5], [20.5, 'G5', 0.5], [21, 'C6', 1.25, 114, 'hold'], [22.5, 'A5', 0.5], [23, 'G5', 1.0],
      [24, 'Bb5', 0.5, 112, 'accent'], [24.5, 'A5', 0.5], [25, 'G5', 0.5], [25.5, 'F5', 0.5], [26, 'D5', 0.75], [26.75, 'F5', 0.75], [27.5, 'G5', 0.5],
      [28, 'A5', 1.0, 114, 'accent'], [29, 'G5', 0.5], [29.5, 'E5', 0.5], [30, 'F5', 1.75, 112, 'hold'],
    ],
    verseB: [
      [0, 'D5', 0.5], [0.5, 'F5', 0.5], [1, 'A5', 0.5], [1.5, 'G5', 0.5], [2, 'F5', 0.75], [2.75, 'D5', 0.75], [3.5, 'C5', 0.5],
      [4, 'D5', 1.25, 104, 'hold'], [5.5, 'F5', 0.5], [6, 'Bb5', 0.75, 108, 'accent'], [6.75, 'A5', 0.75], [7.5, 'G5', 0.5],
      [8, 'A5', 0.5], [8.5, 'F5', 0.5], [9, 'C5', 0.5], [9.5, 'F5', 0.5], [10, 'A5', 1.5, 106, 'slide'], [11.5, 'G5', 0.5],
      [12, 'G5', 0.5], [12.5, 'E5', 0.5], [13, 'C5', 0.5], [13.5, 'D5', 0.5], [14, 'E5', 1.5, 102, 'hold'],
      [16, 'G5', 0.5], [16.5, 'Bb5', 0.5], [17, 'A5', 0.5], [17.5, 'G5', 0.5], [18, 'F5', 0.5], [18.5, 'D5', 0.5], [19, 'C5', 1.0],
      [20, 'E5', 0.75], [20.75, 'A5', 0.75], [21.5, 'G5', 1.0], [23, 'E5', 0.5], [23.5, 'F5', 0.5],
      [24, 'Bb5', 0.75, 110, 'accent'], [24.75, 'A5', 0.5], [25.25, 'G5', 0.75], [26, 'F5', 0.5], [26.5, 'G5', 0.5], [27, 'A5', 1.0],
      [28, 'G5', 0.5], [28.5, 'A5', 0.5], [29, 'Bb5', 0.5], [29.5, 'C6', 0.5], [30, 'G5', 1.5, 108, 'hold'],
    ],
    bridge: [
      // Expressive Flute solo over borrowed Bbm6 harmonic colour!
      [0, 'F5', 1.25, 104, 'hold'], [1.5, 'G5', 0.5], [2, 'A5', 1.5, 108, 'slide'], [3.5, 'Bb5', 0.5],
      [4, 'Db6', 1.5, 112, 'hold'], [5.5, 'C6', 0.5], [6, 'Bb5', 1.0], [7, 'G5', 1.0],
      [8, 'A5', 1.0, 106, 'accent'], [9, 'G5', 0.5], [9.5, 'E5', 0.5], [10, 'C5', 1.5, 102, 'hold'], [11.5, 'D5', 0.5],
      [12, 'F5', 0.5], [12.5, 'G5', 0.5], [13, 'A5', 0.5], [13.5, 'C6', 0.5], [14, 'D6', 1.5, 114, 'slide'],
      [16, 'Bb5', 0.75], [16.75, 'A5', 0.5], [17.25, 'G5', 0.75], [18, 'F5', 1.0], [19, 'G5', 1.0],
      [20, 'A5', 0.75], [20.75, 'C6', 0.75], [21.5, 'E6', 1.5, 112, 'hold'], [23.5, 'D6', 0.5],
      [24, 'Bb5', 0.5], [24.5, 'A5', 0.5], [25, 'G5', 0.5], [25.5, 'F5', 0.5], [26, 'D5', 1.0], [27, 'F5', 1.0],
      [28, 'F#5', 0.5, 110, 'accent'], [28.5, 'A5', 0.5], [29, 'C6', 0.5], [29.5, 'D6', 0.5], [30, 'E6', 1.75, 116, 'slide'],
    ],
    outro: [
      [0, 'A5', 0.75, 102, 'accent'], [0.75, 'G5', 0.5], [1.25, 'F5', 0.75], [2, 'C5', 1.5, 96, 'hold'],
      [4, 'G5', 0.5], [4.5, 'E5', 0.5], [5, 'C5', 1.0], [6.5, 'D5', 0.5], [7, 'E5', 1.0],
      [8, 'D5', 0.5], [8.5, 'F5', 0.5], [9, 'A5', 1.5, 100, 'slide'], [11, 'G5', 1.0],
      [12, 'F5', 3.0, 104, 'hold'],
    ],
  };

  let curBeat = 0;
  for (const sec of sections) {
    sec.chords.forEach((rawCh, idx) => {
      const ch = transposeChord(rawCh, sec.tr);
      addGrooveBar(tracks, curBeat + idx * 4, ch, sec.style, idx, sec.name, accentLog);
    });
    const melKey = sec.name === 'finalChorus' ? 'chorusA' : sec.name;
    const targetTrack = sec.name === 'bridge' ? soloTrack : leadTrack;
    addPhrase(targetTrack, melodyEvents, curBeat, MEL[melKey], sec.tr, sec.name === 'finalChorus' ? 1.06 : 1.0, sec.name, 2);
    // Double Final Chorus melody softly on Flute an octave/unison for celebratory uplift!
    if (sec.name === 'finalChorus') {
      addPhrase(soloTrack, null, curBeat, MEL.chorusA, sec.tr, 0.85, sec.name, 1);
    }
    curBeat += sec.chords.length * 4;
  }

  return {
    songId: 'sunlit-morning',
    title: 'Sunlit Morning',
    artist: 'Horizon Ensemble',
    genre: 'Acoustic Pop',
    bpm,
    biome: 'sunlit-morning',
    cover: './covers/sunlit-morning.jpg',
    audioUrl: './audio/sunlit-morning.mp3',
    totalBeats: curBeat,
    midiBuffer: encodeMidiFile([tempoTrack, leadTrack, soloTrack, chordTrack, bassTrack, arpTrack, padTrack, drumTrack]),
    melodyEvents,
    accentLog,
    levels: { normal: 3, hard: 6 },
  };
}

// ============================================================================
// SONG 2: SAKURA DRIFT (126 BPM, D Major -> E Major Final Chorus, ~106s)
// J-Pop / City-Pop Future Funk — FM Rhodes, Slap Bass, Crystal Bells, Clean Guitar
// ============================================================================
function composeSakuraDrift() {
  const bpm = 126;
  const tempoTrack = new MidiTrackBuilder('Tempo', 0);
  tempoTrack.setTempo(bpm, 0);
  tempoTrack.setTimeSignature(4, 4, 0);

  const leadTrack = new MidiTrackBuilder('BellLead', 0);
  leadTrack.setProgram(GM.ELECTRIC_PIANO_2, 0);
  leadTrack.setCC(7, 112); leadTrack.setCC(10, 66); leadTrack.setCC(91, 45); leadTrack.setCC(93, 35);

  const soloTrack = new MidiTrackBuilder('CrystalSynth', 1);
  soloTrack.setProgram(GM.LEAD_CALLIOPE, 0);
  soloTrack.setCC(7, 102); soloTrack.setCC(10, 58); soloTrack.setCC(91, 50);

  const chordTrack = new MidiTrackBuilder('CityRhodes', 2);
  chordTrack.setProgram(GM.ELECTRIC_PIANO_1, 0);
  chordTrack.setCC(7, 88); chordTrack.setCC(10, 42); chordTrack.setCC(93, 40);

  const bassTrack = new MidiTrackBuilder('SlapBass', 3);
  bassTrack.setProgram(GM.SLAP_BASS, 0);
  bassTrack.setCC(7, 100); bassTrack.setCC(10, 64);

  const arpTrack = new MidiTrackBuilder('CleanGuitar', 4);
  arpTrack.setProgram(GM.CLEAN_GUITAR, 0);
  arpTrack.setCC(7, 74); arpTrack.setCC(10, 88); arpTrack.setCC(91, 35);

  const padTrack = new MidiTrackBuilder('LushStrings', 5);
  padTrack.setProgram(GM.STRINGS_ENSEMBLE, 0);
  padTrack.setCC(7, 60); padTrack.setCC(10, 64); padTrack.setCC(91, 56);

  const drumTrack = new MidiTrackBuilder('Drums', 9);
  drumTrack.setCC(7, 100);

  const tracks = { chordTrack, bassTrack, arpTrack, padTrack, drumTrack };
  const melodyEvents = [];
  const accentLog = [];

  // Iconic City-Pop / Royal Road J-Pop progressions (IVmaj7 - V7 - iii7 - vi7)
  const sections = [
    { name: 'intro', chords: ['Gmaj7', 'A9', 'F#m7', 'Bm7'], style: { comp: 'citypop', bass: 'slap', arp: '8th', drums: 'light', padVol: 50 }, tr: 0 },
    { name: 'verseA', chords: ['Dmaj7', 'Bm7', 'Gmaj7', 'A9', 'F#m7', 'Bm7', 'Em7', 'A9'], style: { comp: 'citypop', bass: 'slap', arp: null, drums: 'pop', padVol: 45 }, tr: 0 },
    { name: 'preChorus', chords: ['Gmaj7', 'F#m7', 'Em7', 'A9', 'Gmaj7', 'A9', 'Bm7', 'A9'], style: { comp: 'citypop', bass: 'slap', arp: '8th', drums: 'buildup', padVol: 60 }, tr: 0 },
    { name: 'chorusA', chords: ['Gmaj7', 'A9', 'F#m7', 'Bm7', 'Em7', 'A9', 'Dmaj7', 'D9'], style: { comp: 'citypop', bass: 'slap', arp: '16th', drums: 'fourOnFloor', padVol: 68 }, tr: 0 },
    { name: 'verseB', chords: ['Bm7', 'Gmaj7', 'Dmaj7', 'A9', 'Em7', 'F#m7', 'Gmaj7', 'A9'], style: { comp: 'synthpop', bass: 'slap', arp: '8th', drums: 'pop', padVol: 52 }, tr: 0 },
    { name: 'bridge', chords: ['Em7', 'F#m7', 'Gmaj7', 'Gm6', 'F#m7', 'Bm7', 'Em7', 'B7'], style: { comp: 'gentle', bass: 'walking', arp: '8th', drums: 'light', padVol: 66 }, tr: 0 },
    // Key change +2 semitones -> E Major!
    { name: 'finalChorus', chords: ['Gmaj7', 'A9', 'F#m7', 'Bm7', 'Em7', 'A9', 'Dmaj7', 'D9'], style: { comp: 'citypop', bass: 'slap', arp: '16th', drums: 'fourOnFloor', padVol: 74 }, tr: 2 },
    { name: 'outro', chords: ['Gmaj7', 'A9', 'F#m7', 'Dmaj7'], style: { comp: 'gentle', bass: 'sub', arp: '8th', drums: 'none', padVol: 58 }, tr: 2 },
  ];

  const MEL = {
    intro: [
      [0, 'F#5', 0.5], [0.5, 'A5', 0.5], [1, 'B5', 0.75, 104, 'accent'], [1.75, 'A5', 0.5], [2.25, 'F#5', 0.75], [3, 'E5', 1.0],
      [4, 'G5', 0.5], [4.5, 'A5', 0.5], [5, 'C#6', 1.25, 108, 'hold'], [6.5, 'B5', 0.5], [7, 'A5', 1.0],
      [8, 'A5', 0.5], [8.5, 'F#5', 0.5], [9, 'E5', 0.5], [9.5, 'F#5', 0.5], [10, 'A5', 1.5, 106, 'slide'],
      [12, 'F#5', 0.5], [12.5, 'D5', 0.5], [13, 'E5', 0.5], [13.5, 'F#5', 0.5], [14, 'D5', 1.5, 100, 'hold'],
    ],
    verseA: [
      [0, 'A4', 0.5], [0.5, 'D5', 0.5], [1, 'F#5', 0.75], [1.75, 'E5', 0.75], [2.5, 'D5', 1.0],
      [4, 'B4', 0.5], [4.5, 'D5', 0.5], [5, 'F#5', 0.5], [5.5, 'A5', 0.5], [6, 'F#5', 1.5, 102, 'hold'],
      [8, 'B4', 0.5], [8.5, 'G5', 0.5], [9, 'F#5', 0.5], [9.5, 'E5', 0.5], [10, 'D5', 1.0], [11.5, 'E5', 0.5],
      [12, 'E5', 0.75, 104, 'accent'], [12.75, 'F#5', 0.75], [13.5, 'G5', 1.0], [15, 'A5', 0.5], [15.5, 'F#5', 0.5],
      [16, 'A5', 0.5], [16.5, 'F#5', 0.5], [17, 'E5', 0.5], [17.5, 'D5', 0.5], [18, 'C#5', 1.0], [19.5, 'D5', 0.5],
      [20, 'F#5', 0.75], [20.75, 'E5', 0.75], [21.5, 'D5', 1.0], [23, 'B4', 0.5], [23.5, 'D5', 0.5],
      [24, 'E5', 0.5], [24.5, 'G5', 0.5], [25, 'B5', 1.0, 108, 'slide'], [26.5, 'A5', 0.5], [27, 'G5', 1.0],
      [28, 'F#5', 0.5], [28.5, 'G5', 0.5], [29, 'A5', 0.5], [29.5, 'B5', 0.5], [30, 'A5', 1.5, 106, 'hold'],
    ],
    preChorus: [
      [0, 'B5', 0.5, 108, 'accent'], [0.5, 'A5', 0.5], [1, 'G5', 0.5], [1.5, 'F#5', 0.5], [2, 'G5', 1.0], [3.5, 'A5', 0.5],
      [4, 'A5', 0.5], [4.5, 'F#5', 0.5], [5, 'E5', 0.5], [5.5, 'D5', 0.5], [6, 'F#5', 1.5, 104, 'hold'],
      [8, 'G5', 0.5], [8.5, 'A5', 0.5], [9, 'B5', 0.75], [9.75, 'A5', 0.75], [10.5, 'G5', 1.0],
      [12, 'E5', 0.5], [12.5, 'F#5', 0.5], [13, 'G5', 0.5], [13.5, 'A5', 0.5], [14, 'C#6', 1.5, 112, 'slide'],
      [16, 'B5', 0.5], [16.5, 'D6', 0.5], [17, 'C#6', 0.5], [17.5, 'B5', 0.5], [18, 'A5', 1.0], [19.5, 'G5', 0.5],
      [20, 'A5', 0.5], [20.5, 'B5', 0.5], [21, 'C#6', 1.25, 112, 'hold'], [22.5, 'B5', 0.5], [23, 'A5', 1.0],
      [24, 'D6', 0.5, 114, 'accent'], [24.5, 'C#6', 0.5], [25, 'B5', 0.5], [25.5, 'A5', 0.5], [26, 'F#5', 1.0], [27, 'B5', 1.0],
      [28, 'A5', 0.5], [28.5, 'B5', 0.5], [29, 'C#6', 0.5], [29.5, 'D6', 0.5], [30, 'E6', 1.5, 118, 'slide'],
    ],
    chorusA: [
      [0, 'D6', 0.5, 116, 'accent'], [0.5, 'B5', 0.5], [1, 'A5', 0.5], [1.5, 'G5', 0.5], [2, 'F#5', 0.75], [2.75, 'G5', 0.75], [3.5, 'A5', 0.5],
      [4, 'C#6', 0.75, 116, 'accent'], [4.75, 'B5', 0.5], [5.25, 'A5', 0.75], [6, 'E5', 0.5], [6.5, 'A5', 0.5], [7, 'B5', 1.0],
      [8, 'C#6', 0.5, 114, 'accent'], [8.5, 'D6', 0.5], [9, 'C#6', 0.5], [9.5, 'A5', 0.5], [10, 'F#5', 1.5, 112, 'slide'], [11.5, 'A5', 0.5],
      [12, 'B5', 0.5], [12.5, 'D6', 0.5], [13, 'F#6', 1.25, 118, 'hold'], [14.5, 'E6', 0.5], [15, 'D6', 1.0],
      [16, 'B5', 0.5, 114, 'accent'], [16.5, 'G5', 0.5], [17, 'E5', 0.5], [17.5, 'G5', 0.5], [18, 'B5', 0.75], [18.75, 'D6', 0.75], [19.5, 'C#6', 0.5],
      [20, 'A5', 0.5], [20.5, 'E5', 0.5], [21, 'G5', 0.5], [21.5, 'A5', 0.5], [22, 'C#6', 1.5, 114, 'slide'],
      [24, 'D6', 0.75, 118, 'accent'], [24.75, 'A5', 0.5], [25.25, 'F#5', 0.75], [26, 'A5', 0.5], [26.5, 'B5', 0.5], [27, 'D6', 1.0],
      [28, 'E6', 0.5], [28.5, 'D6', 0.5], [29, 'C#6', 0.5], [29.5, 'B5', 0.5], [30, 'A5', 1.5, 112, 'hold'],
    ],
    verseB: [
      [0, 'F#5', 0.5], [0.5, 'D5', 0.5], [1, 'F#5', 0.5], [1.5, 'A5', 0.5], [2, 'B5', 0.75], [2.75, 'A5', 0.75], [3.5, 'F#5', 0.5],
      [4, 'G5', 0.5], [4.5, 'B5', 0.5], [5, 'D6', 1.0, 110, 'hold'], [6.5, 'B5', 0.5], [7, 'A5', 1.0],
      [8, 'F#5', 0.75], [8.75, 'E5', 0.5], [9.25, 'D5', 0.75], [10, 'A5', 1.5, 108, 'slide'],
      [12, 'G5', 0.5], [12.5, 'F#5', 0.5], [13, 'E5', 0.5], [13.5, 'D5', 0.5], [14, 'E5', 1.5, 104, 'hold'],
      [16, 'E5', 0.5], [16.5, 'G5', 0.5], [17, 'B5', 0.5], [17.5, 'A5', 0.5], [18, 'G5', 0.5], [18.5, 'F#5', 0.5], [19, 'E5', 1.0],
      [20, 'F#5', 0.5], [20.5, 'A5', 0.5], [21, 'C#6', 1.0, 110, 'accent'], [22.5, 'B5', 0.5], [23, 'A5', 1.0],
      [24, 'B5', 0.5], [24.5, 'G5', 0.5], [25, 'D6', 0.75], [25.75, 'B5', 0.75], [26.5, 'A5', 1.0],
      [28, 'A5', 0.5], [28.5, 'C#6', 0.5], [29, 'E6', 1.0, 112, 'hold'], [30.5, 'D6', 0.5], [31, 'C#6', 1.0],
    ],
    bridge: [
      [0, 'G5', 1.0], [1, 'F#5', 0.5], [1.5, 'E5', 0.5], [2, 'B5', 1.5, 108, 'hold'], [3.5, 'A5', 0.5],
      [4, 'A5', 1.0], [5, 'G5', 0.5], [5.5, 'F#5', 0.5], [6, 'C#6', 1.5, 110, 'slide'],
      [8, 'D6', 1.0, 112, 'accent'], [9, 'C#6', 0.5], [9.5, 'B5', 0.5], [10, 'G5', 1.0], [11, 'A5', 1.0],
      [12, 'Bb5', 1.5, 112, 'hold'], [13.5, 'A5', 0.5], [14, 'G5', 1.0], [15, 'F#5', 1.0],
      [16, 'A5', 0.5], [16.5, 'C#6', 0.5], [17, 'E6', 1.25, 114, 'hold'], [18.5, 'D6', 0.5], [19, 'C#6', 1.0],
      [20, 'B5', 0.5], [20.5, 'D6', 0.5], [21, 'F#6', 1.5, 116, 'slide'], [23, 'E6', 0.5], [23.5, 'D6', 0.5],
      [24, 'B5', 0.75], [24.75, 'A5', 0.5], [25.25, 'G5', 0.75], [26, 'E5', 1.0], [27, 'G5', 1.0],
      [28, 'F#5', 0.5, 112, 'accent'], [28.5, 'A5', 0.5], [29, 'B5', 0.5], [29.5, 'D#6', 0.5], [30, 'F#6', 1.75, 118, 'hold'],
    ],
    outro: [
      [0, 'D6', 0.5], [0.5, 'B5', 0.5], [1, 'A5', 0.5], [1.5, 'G5', 0.5], [2, 'F#5', 1.5, 104, 'hold'],
      [4, 'E5', 0.5], [4.5, 'A5', 0.5], [5, 'C#6', 1.25], [6.5, 'B5', 0.5], [7, 'A5', 1.0],
      [8, 'F#5', 0.5], [8.5, 'A5', 0.5], [9, 'D6', 1.5, 108, 'slide'],
      [12, 'D6', 3.0, 106, 'hold'],
    ],
  };

  let curBeat = 0;
  for (const sec of sections) {
    sec.chords.forEach((rawCh, idx) => {
      const ch = transposeChord(rawCh, sec.tr);
      addGrooveBar(tracks, curBeat + idx * 4, ch, sec.style, idx, sec.name, accentLog);
    });
    const melKey = sec.name === 'finalChorus' ? 'chorusA' : sec.name;
    const targetTrack = sec.name === 'bridge' ? soloTrack : leadTrack;
    addPhrase(targetTrack, melodyEvents, curBeat, MEL[melKey], sec.tr, sec.name === 'finalChorus' ? 1.06 : 1.0, sec.name, 2);
    if (sec.name === 'finalChorus' || sec.name === 'chorusA') {
      addPhrase(soloTrack, null, curBeat, MEL.chorusA, sec.tr, sec.name === 'finalChorus' ? 0.92 : 0.72, sec.name, 1);
    }
    curBeat += sec.chords.length * 4;
  }

  return {
    songId: 'sakura-drift',
    title: 'Sakura Drift',
    artist: 'Kaze Collective',
    genre: 'City-Pop Funk',
    bpm,
    biome: 'sakura-breeze',
    cover: './covers/sakura-drift.jpg',
    audioUrl: './audio/sakura-drift.mp3',
    totalBeats: curBeat,
    midiBuffer: encodeMidiFile([tempoTrack, leadTrack, soloTrack, chordTrack, bassTrack, arpTrack, padTrack, drumTrack]),
    melodyEvents,
    accentLog,
    levels: { normal: 4, hard: 7 },
  };
}

// ============================================================================
// SONG 3: AMBER BOULEVARD (120 BPM, Eb Major -> F Major Final Chorus, ~108s)
// Melodic Sunset Synth-Pop — Polysynth, Warm Brass, Driving Bass, Piano Bridge
// ============================================================================
function composeAmberBoulevard() {
  const bpm = 120;
  const tempoTrack = new MidiTrackBuilder('Tempo', 0);
  tempoTrack.setTempo(bpm, 0);
  tempoTrack.setTimeSignature(4, 4, 0);

  const leadTrack = new MidiTrackBuilder('SunsetBrassLead', 0);
  leadTrack.setProgram(GM.SYNTH_BRASS, 0);
  leadTrack.setCC(7, 108); leadTrack.setCC(10, 62); leadTrack.setCC(91, 52); leadTrack.setCC(93, 38);

  const soloTrack = new MidiTrackBuilder('SunsetPiano', 1);
  soloTrack.setProgram(GM.GRAND_PIANO, 0);
  soloTrack.setCC(7, 112); soloTrack.setCC(10, 68); soloTrack.setCC(91, 50);

  const chordTrack = new MidiTrackBuilder('PolysynthChords', 2);
  chordTrack.setProgram(GM.PAD_POLYSYNTH, 0);
  chordTrack.setCC(7, 84); chordTrack.setCC(10, 44); chordTrack.setCC(91, 45);

  const bassTrack = new MidiTrackBuilder('SynthBass', 3);
  bassTrack.setProgram(GM.SYNTH_BASS_1, 0);
  bassTrack.setCC(7, 98); bassTrack.setCC(10, 64);

  const arpTrack = new MidiTrackBuilder('CrystalArp', 4);
  arpTrack.setProgram(GM.FX_CRYSTAL, 0);
  arpTrack.setCC(7, 72); arpTrack.setCC(10, 86); arpTrack.setCC(91, 52);

  const padTrack = new MidiTrackBuilder('WarmPad', 5);
  padTrack.setProgram(GM.PAD_WARM, 0);
  padTrack.setCC(7, 66); padTrack.setCC(10, 64); padTrack.setCC(91, 64);

  const drumTrack = new MidiTrackBuilder('Drums', 9);
  drumTrack.setCC(7, 100);

  const tracks = { chordTrack, bassTrack, arpTrack, padTrack, drumTrack };
  const melodyEvents = [];
  const accentLog = [];

  const sections = [
    { name: 'intro', chords: ['Ebmaj7', 'Cm7', 'Abmaj7', 'Bb9'], style: { comp: 'synthpop', bass: 'sub', arp: '8th', drums: 'light', padVol: 58 }, tr: 0 },
    { name: 'verseA', chords: ['Ebmaj7', 'Gm7', 'Abmaj7', 'Bb9', 'Cm7', 'Gm7', 'Fm7', 'Bb7'], style: { comp: 'synthpop', bass: 'driving8', arp: null, drums: 'pop', padVol: 50 }, tr: 0 },
    { name: 'preChorus', chords: ['Abmaj7', 'Bb9', 'Gm7', 'Cm7', 'Fm7', 'Gm7', 'Abmaj7', 'Bb9'], style: { comp: 'synthpop', bass: 'driving8', arp: '8th', drums: 'buildup', padVol: 64 }, tr: 0 },
    { name: 'chorusA', chords: ['Abmaj7', 'Bb9', 'Cm7', 'Gm7', 'Abmaj7', 'Bb9', 'Ebmaj7', 'Eb9'], style: { comp: 'synthpop', bass: 'driving8', arp: '16th', drums: 'fourOnFloor', padVol: 72 }, tr: 0 },
    { name: 'verseB', chords: ['Cm7', 'Abmaj7', 'Ebmaj7', 'Bb9', 'Fm7', 'Cm7', 'Abmaj7', 'Bb9'], style: { comp: 'citypop', bass: 'driving8', arp: '8th', drums: 'pop', padVol: 56 }, tr: 0 },
    { name: 'bridge', chords: ['Abmaj7', 'Abm6', 'Gm7', 'Cm7', 'Fm7', 'Gm7', 'Abmaj7', 'C7'], style: { comp: 'gentle', bass: 'sub', arp: '8th', drums: 'light', padVol: 70 }, tr: 0 },
    // Modulate +2 semitones to F Major!
    { name: 'finalChorus', chords: ['Abmaj7', 'Bb9', 'Cm7', 'Gm7', 'Abmaj7', 'Bb9', 'Ebmaj7', 'Eb9'], style: { comp: 'synthpop', bass: 'driving8', arp: '16th', drums: 'fourOnFloor', padVol: 76 }, tr: 2 },
    { name: 'outro', chords: ['Abmaj7', 'Bb9', 'Cm7', 'Ebmaj7'], style: { comp: 'gentle', bass: 'sub', arp: '8th', drums: 'none', padVol: 62 }, tr: 2 },
  ];

  const MEL = {
    intro: [
      [0, 'G5', 1.0, 102, 'hold'], [1, 'F5', 0.5], [1.5, 'Eb5', 0.5], [2, 'Bb4', 1.5, 98, 'hold'],
      [4, 'Eb5', 0.5], [4.5, 'F5', 0.5], [5, 'G5', 1.0], [6.5, 'Bb5', 0.5], [7, 'G5', 1.0],
      [8, 'C6', 1.0, 108, 'accent'], [9, 'Bb5', 0.5], [9.5, 'G5', 0.5], [10, 'Eb5', 1.5, 104, 'slide'],
      [12, 'F5', 0.75], [12.75, 'G5', 0.75], [13.5, 'Bb5', 1.75, 108, 'hold'],
    ],
    verseA: [
      [0, 'Bb4', 0.5], [0.5, 'Eb5', 0.5], [1, 'G5', 0.75], [1.75, 'F5', 0.75], [2.5, 'Eb5', 1.0],
      [4, 'D5', 0.5], [4.5, 'F5', 0.5], [5, 'Bb5', 1.25, 106, 'hold'], [6.5, 'G5', 0.5], [7, 'F5', 1.0],
      [8, 'Eb5', 0.5], [8.5, 'G5', 0.5], [9, 'C6', 0.75, 108, 'accent'], [9.75, 'Bb5', 0.75], [10.5, 'G5', 1.0],
      [12, 'F5', 0.5], [12.5, 'G5', 0.5], [13, 'Ab5', 0.5], [13.5, 'G5', 0.5], [14, 'F5', 1.5, 104, 'hold'],
      [16, 'G5', 0.5], [16.5, 'Eb5', 0.5], [17, 'C5', 0.5], [17.5, 'Eb5', 0.5], [18, 'G5', 1.0], [19.5, 'Bb5', 0.5],
      [20, 'Bb5', 0.75], [20.75, 'G5', 0.75], [21.5, 'F5', 1.0], [23, 'Eb5', 0.5], [23.5, 'F5', 0.5],
      [24, 'Ab5', 0.5], [24.5, 'G5', 0.5], [25, 'F5', 0.5], [25.5, 'Eb5', 0.5], [26, 'C5', 1.5, 104, 'slide'],
      [28, 'D5', 0.5], [28.5, 'F5', 0.5], [29, 'Ab5', 0.5], [29.5, 'Bb5', 0.5], [30, 'G5', 1.5, 108, 'hold'],
    ],
    preChorus: [
      [0, 'C6', 0.75, 110, 'accent'], [0.75, 'Bb5', 0.5], [1.25, 'Ab5', 0.75], [2, 'G5', 1.0], [3, 'Ab5', 1.0],
      [4, 'Bb5', 0.5], [4.5, 'C6', 0.5], [5, 'D6', 1.25, 114, 'hold'], [6.5, 'C6', 0.5], [7, 'Bb5', 1.0],
      [8, 'G5', 0.5], [8.5, 'Bb5', 0.5], [9, 'D6', 0.75], [9.75, 'C6', 0.75], [10.5, 'Bb5', 1.0],
      [12, 'G5', 0.5], [12.5, 'Ab5', 0.5], [13, 'Bb5', 0.5], [13.5, 'C6', 0.5], [14, 'Eb6', 1.5, 116, 'slide'],
      [16, 'C6', 0.5], [16.5, 'Ab5', 0.5], [17, 'F5', 0.5], [17.5, 'Ab5', 0.5], [18, 'C6', 1.0], [19, 'D6', 1.0],
      [20, 'Eb6', 0.75, 116, 'accent'], [20.75, 'D6', 0.5], [21.25, 'C6', 0.75], [22, 'Bb5', 1.5, 112, 'hold'],
      [24, 'C6', 0.5], [24.5, 'Bb5', 0.5], [25, 'Ab5', 0.5], [25.5, 'G5', 0.5], [26, 'Ab5', 1.0], [27, 'C6', 1.0],
      [28, 'D6', 0.5], [28.5, 'C6', 0.5], [29, 'Bb5', 0.5], [29.5, 'D6', 0.5], [30, 'F6', 1.5, 118, 'slide'],
    ],
    chorusA: [
      [0, 'Eb6', 0.75, 118, 'accent'], [0.75, 'C6', 0.5], [1.25, 'Bb5', 0.75], [2, 'Ab5', 0.5], [2.5, 'Bb5', 0.5], [3, 'C6', 1.0, 114, 'hold'],
      [4, 'D6', 0.75, 116, 'accent'], [4.75, 'C6', 0.5], [5.25, 'Bb5', 0.75], [6, 'F5', 0.5], [6.5, 'G5', 0.5], [7, 'Bb5', 1.0],
      [8, 'Eb6', 0.5, 118, 'accent'], [8.5, 'F6', 0.5], [9, 'Eb6', 0.5], [9.5, 'D6', 0.5], [10, 'C6', 1.5, 116, 'slide'], [11.5, 'Bb5', 0.5],
      [12, 'G5', 0.5], [12.5, 'Bb5', 0.5], [13, 'D6', 1.25, 114, 'hold'], [14.5, 'C6', 0.5], [15, 'Bb5', 1.0],
      [16, 'C6', 0.5, 116, 'accent'], [16.5, 'Eb6', 0.5], [17, 'F6', 0.75], [17.75, 'Eb6', 0.75], [18.5, 'C6', 1.0],
      [20, 'D6', 0.5], [20.5, 'C6', 0.5], [21, 'Bb5', 0.5], [21.5, 'Ab5', 0.5], [22, 'F5', 1.5, 112, 'slide'],
      [24, 'G5', 0.75, 116, 'accent'], [24.75, 'Bb5', 0.5], [25.25, 'Eb6', 0.75], [26, 'D6', 0.5], [26.5, 'C6', 0.5], [27, 'Bb5', 1.0],
      [28, 'G5', 0.5], [28.5, 'Ab5', 0.5], [29, 'Bb5', 0.5], [29.5, 'C6', 0.5], [30, 'Eb6', 1.75, 118, 'hold'],
    ],
    verseB: [
      [0, 'G5', 0.5], [0.5, 'Eb5', 0.5], [1, 'C5', 0.5], [1.5, 'D5', 0.5], [2, 'Eb5', 0.75], [2.75, 'G5', 0.75], [3.5, 'C6', 0.5],
      [4, 'Bb5', 0.5], [4.5, 'Ab5', 0.5], [5, 'G5', 1.0, 108, 'hold'], [6.5, 'Eb5', 0.5], [7, 'F5', 1.0],
      [8, 'G5', 0.5], [8.5, 'Bb5', 0.5], [9, 'Eb6', 1.5, 112, 'slide'], [11, 'D6', 0.5], [11.5, 'C6', 0.5],
      [12, 'Bb5', 0.75], [12.75, 'G5', 0.75], [13.5, 'F5', 1.75, 106, 'hold'],
      [16, 'F5', 0.5], [16.5, 'Ab5', 0.5], [17, 'C6', 0.5], [17.5, 'Bb5', 0.5], [18, 'Ab5', 0.5], [18.5, 'G5', 0.5], [19, 'F5', 1.0],
      [20, 'Eb5', 0.5], [20.5, 'G5', 0.5], [21, 'C6', 1.0, 110, 'accent'], [22.5, 'Bb5', 0.5], [23, 'G5', 1.0],
      [24, 'Ab5', 0.75], [24.75, 'C6', 0.75], [25.5, 'Eb6', 1.0], [27, 'D6', 0.5], [27.5, 'C6', 0.5],
      [28, 'Bb5', 0.5], [28.5, 'C6', 0.5], [29, 'D6', 1.0], [30, 'F6', 1.5, 114, 'hold'],
    ],
    bridge: [
      // Grand Piano reflective sunset bridge!
      [0, 'Eb5', 0.5], [0.5, 'G5', 0.5], [1, 'C6', 1.5, 110, 'hold'], [2.5, 'Bb5', 0.5], [3, 'Ab5', 1.0],
      [4, 'B5', 1.5, 114, 'slide'], [5.5, 'Bb5', 0.5], [6, 'Ab5', 1.0], [7, 'F5', 1.0],
      [8, 'G5', 1.0, 108, 'accent'], [9, 'Bb5', 0.5], [9.5, 'D6', 0.5], [10, 'C6', 1.5, 110, 'hold'],
      [12, 'Eb6', 0.5], [12.5, 'D6', 0.5], [13, 'C6', 0.5], [13.5, 'Bb5', 0.5], [14, 'G5', 1.5, 106, 'hold'],
      [16, 'Ab5', 0.5], [16.5, 'C6', 0.5], [17, 'F6', 1.25, 114, 'hold'], [18.5, 'Eb6', 0.5], [19, 'C6', 1.0],
      [20, 'Bb5', 0.5], [20.5, 'D6', 0.5], [21, 'G6', 1.5, 116, 'slide'], [23, 'F6', 0.5], [23.5, 'Eb6', 0.5],
      [24, 'C6', 0.75], [24.75, 'Bb5', 0.5], [25.25, 'Ab5', 0.75], [26, 'G5', 1.0], [27, 'Ab5', 1.0],
      [28, 'G5', 0.5, 114, 'accent'], [28.5, 'Bb5', 0.5], [29, 'C6', 0.5], [29.5, 'E6', 0.5], [30, 'G6', 1.75, 118, 'hold'],
    ],
    outro: [
      [0, 'Eb6', 0.75], [0.75, 'C6', 0.5], [1.25, 'Bb5', 0.75], [2, 'Ab5', 1.5, 104, 'hold'],
      [4, 'Bb5', 0.5], [4.5, 'C6', 0.5], [5, 'D6', 1.25], [6.5, 'C6', 0.5], [7, 'Bb5', 1.0],
      [8, 'G5', 0.5], [8.5, 'Bb5', 0.5], [9, 'Eb6', 1.5, 108, 'slide'],
      [12, 'Eb6', 3.0, 106, 'hold'],
    ],
  };

  let curBeat = 0;
  for (const sec of sections) {
    sec.chords.forEach((rawCh, idx) => {
      const ch = transposeChord(rawCh, sec.tr);
      addGrooveBar(tracks, curBeat + idx * 4, ch, sec.style, idx, sec.name, accentLog);
    });
    const melKey = sec.name === 'finalChorus' ? 'chorusA' : sec.name;
    const targetTrack = sec.name === 'bridge' ? soloTrack : leadTrack;
    addPhrase(targetTrack, melodyEvents, curBeat, MEL[melKey], sec.tr, sec.name === 'finalChorus' ? 1.05 : 1.0, sec.name, 2);
    if (sec.name === 'finalChorus') {
      addPhrase(soloTrack, null, curBeat, MEL.chorusA, sec.tr, 0.9, sec.name, 1);
    }
    curBeat += sec.chords.length * 4;
  }

  return {
    songId: 'amber-boulevard',
    title: 'Amber Boulevard',
    artist: 'Solstice Wave',
    genre: 'Sunset Synth-Pop',
    bpm,
    biome: 'amber-sunset',
    cover: './covers/amber-boulevard.jpg',
    audioUrl: './audio/amber-boulevard.mp3',
    totalBeats: curBeat,
    midiBuffer: encodeMidiFile([tempoTrack, leadTrack, soloTrack, chordTrack, bassTrack, arpTrack, padTrack, drumTrack]),
    melodyEvents,
    accentLog,
    levels: { normal: 5, hard: 8 },
  };
}

// ============================================================================
// SONG 4: AUTUMN VELOCITY (138 BPM, C Major / A Minor -> D Major, ~104s)
// Upbeat Electro-Swing — Jazz Piano, Alto Sax, Vibraphone, Walking Bass
// ============================================================================
function composeAutumnVelocity() {
  const bpm = 138;
  const tempoTrack = new MidiTrackBuilder('Tempo', 0);
  tempoTrack.setTempo(bpm, 0);
  tempoTrack.setTimeSignature(4, 4, 0);

  const leadTrack = new MidiTrackBuilder('AltoSaxLead', 0);
  leadTrack.setProgram(GM.ALTO_SAX, 0);
  leadTrack.setCC(7, 110); leadTrack.setCC(10, 66); leadTrack.setCC(91, 40);

  const soloTrack = new MidiTrackBuilder('VibraphoneSolo', 1);
  soloTrack.setProgram(GM.VIBRAPHONE, 0);
  soloTrack.setCC(7, 108); soloTrack.setCC(10, 56); soloTrack.setCC(91, 48);

  const chordTrack = new MidiTrackBuilder('JazzPiano', 2);
  chordTrack.setProgram(GM.BRIGHT_PIANO, 0);
  chordTrack.setCC(7, 92); chordTrack.setCC(10, 42); leadTrack.setCC(91, 35);

  const bassTrack = new MidiTrackBuilder('WalkingBass', 3);
  bassTrack.setProgram(GM.ACOUSTIC_BASS, 0);
  bassTrack.setCC(7, 104); bassTrack.setCC(10, 64);

  const arpTrack = new MidiTrackBuilder('JazzGuitar', 4);
  arpTrack.setProgram(GM.JAZZ_GUITAR, 0);
  arpTrack.setCC(7, 74); arpTrack.setCC(10, 86);

  const padTrack = new MidiTrackBuilder('BrassHits', 5);
  padTrack.setProgram(GM.BRASS_SECTION, 0);
  padTrack.setCC(7, 62); padTrack.setCC(10, 64); padTrack.setCC(91, 42);

  const drumTrack = new MidiTrackBuilder('Drums', 9);
  drumTrack.setCC(7, 102);

  const tracks = { chordTrack, bassTrack, arpTrack, padTrack, drumTrack };
  const melodyEvents = [];
  const accentLog = [];

  const sections = [
    { name: 'intro', chords: ['Am7', 'Dm7', 'G9', 'Cmaj7', 'Fmaj7', 'Bm7b5', 'E7', 'Am7'], style: { comp: 'swing', bass: 'walking', arp: null, drums: 'light', padVol: 44 }, tr: 0 },
    { name: 'verseA', chords: ['Cmaj7', 'A7', 'Dm9', 'G9', 'Em7', 'A7', 'Dm9', 'G9'], style: { comp: 'swing', bass: 'walking', arp: '8th', drums: 'swing', padVol: 42 }, tr: 0 },
    { name: 'preChorus', chords: ['Fmaj7', 'G9', 'Em7', 'Am7', 'Dm9', 'Em7', 'Fmaj7', 'G9'], style: { comp: 'swing', bass: 'walking', arp: '8th', drums: 'buildup', padVol: 58 }, tr: 0 },
    { name: 'chorusA', chords: ['Fmaj7', 'G9', 'Em7', 'Am7', 'Dm9', 'G9', 'Cmaj7', 'C9'], style: { comp: 'swing', bass: 'walking', arp: '16th', drums: 'fourOnFloor', padVol: 66 }, tr: 0 },
    { name: 'verseB', chords: ['Am7', 'Em7', 'Fmaj7', 'Cmaj7', 'Dm9', 'Am7', 'Bm7b5', 'E7'], style: { comp: 'swing', bass: 'slap', arp: '8th', drums: 'swing', padVol: 50 }, tr: 0 },
    { name: 'bridge', chords: ['Fmaj7', 'Fm6', 'Em7', 'A7', 'Dm9', 'G9', 'Cmaj7', 'A7'], style: { comp: 'gentle', bass: 'walking', arp: '8th', drums: 'swing', padVol: 62 }, tr: 0 },
    // Up +2 semitones to D Major!
    { name: 'finalChorus', chords: ['Fmaj7', 'G9', 'Em7', 'Am7', 'Dm9', 'G9', 'Cmaj7', 'C9'], style: { comp: 'swing', bass: 'walking', arp: '16th', drums: 'fourOnFloor', padVol: 72 }, tr: 2 },
    { name: 'outro', chords: ['Fmaj7', 'G9', 'Em7', 'Cmaj7'], style: { comp: 'swing', bass: 'walking', arp: '8th', drums: 'swing', padVol: 54 }, tr: 2 },
  ];

  const MEL = {
    intro: [
      [0, 'A5', 0.5], [0.5, 'C6', 0.5], [1, 'E6', 0.75, 110, 'accent'], [1.75, 'D6', 0.5], [2.25, 'C6', 0.75], [3, 'B5', 1.0],
      [4, 'A5', 0.5], [4.5, 'G5', 0.5], [5, 'F5', 0.75], [5.75, 'E5', 0.75], [6.5, 'D5', 1.0],
      [8, 'G5', 0.5], [8.5, 'B5', 0.5], [9, 'D6', 1.25, 112, 'hold'], [10.5, 'C6', 0.5], [11, 'B5', 1.0],
      [12, 'C6', 0.5], [12.5, 'G5', 0.5], [13, 'E5', 0.5], [13.5, 'G5', 0.5], [14, 'C6', 1.5, 110, 'slide'],
      [16, 'A5', 0.5], [16.5, 'C6', 0.5], [17, 'F6', 0.75, 112, 'accent'], [17.75, 'E6', 0.75], [18.5, 'D6', 1.0],
      [20, 'B5', 0.5], [20.5, 'D6', 0.5], [21, 'F6', 0.75], [21.75, 'E6', 0.75], [22.5, 'D6', 1.0],
      [24, 'E6', 0.5], [24.5, 'D6', 0.5], [25, 'B5', 0.5], [25.5, 'G#5', 0.5], [26, 'E5', 1.5, 108, 'slide'],
      [28, 'A5', 0.5], [28.5, 'C6', 0.5], [29, 'E6', 1.0], [30, 'G6', 1.5, 116, 'hold'],
    ],
    verseA: [
      [0, 'E5', 0.5], [0.5, 'G5', 0.5], [1, 'C6', 0.75], [1.75, 'B5', 0.75], [2.5, 'A5', 1.0],
      [4, 'G5', 0.5], [4.5, 'E5', 0.5], [5, 'C#5', 0.5], [5.5, 'E5', 0.5], [6, 'A5', 1.5, 108, 'hold'],
      [8, 'F5', 0.5], [8.5, 'A5', 0.5], [9, 'C6', 0.5], [9.5, 'E6', 0.5], [10, 'D6', 0.75], [10.75, 'C6', 0.75], [11.5, 'A5', 0.5],
      [12, 'B5', 0.75, 112, 'accent'], [12.75, 'A5', 0.5], [13.25, 'G5', 0.75], [14, 'F5', 1.5, 106, 'hold'],
      [16, 'G5', 0.5], [16.5, 'B5', 0.5], [17, 'D6', 0.5], [17.5, 'E6', 0.5], [18, 'D6', 0.75], [18.75, 'B5', 0.75], [19.5, 'G5', 0.5],
      [20, 'A5', 0.5], [20.5, 'C#6', 0.5], [21, 'E6', 1.25, 114, 'slide'], [22.5, 'D6', 0.5], [23, 'C#6', 1.0],
      [24, 'D6', 0.5], [24.5, 'C6', 0.5], [25, 'A5', 0.5], [25.5, 'F5', 0.5], [26, 'A5', 1.0], [27, 'C6', 1.0],
      [28, 'B5', 0.5], [28.5, 'C6', 0.5], [29, 'D6', 0.5], [29.5, 'E6', 0.5], [30, 'G6', 1.5, 116, 'hold'],
    ],
    preChorus: [
      [0, 'A5', 0.5, 112, 'accent'], [0.5, 'C6', 0.5], [1, 'F6', 0.75], [1.75, 'E6', 0.75], [2.5, 'C6', 1.0],
      [4, 'D6', 0.5], [4.5, 'E6', 0.5], [5, 'G6', 1.25, 116, 'hold'], [6.5, 'F6', 0.5], [7, 'D6', 1.0],
      [8, 'E6', 0.5], [8.5, 'D6', 0.5], [9, 'C6', 0.5], [9.5, 'B5', 0.5], [10, 'G5', 1.5, 110, 'slide'],
      [12, 'A5', 0.5], [12.5, 'C6', 0.5], [13, 'E6', 1.0], [14, 'G6', 1.5, 114, 'hold'],
      [16, 'F6', 0.5], [16.5, 'E6', 0.5], [17, 'D6', 0.5], [17.5, 'C6', 0.5], [18, 'A5', 1.0], [19, 'D6', 1.0],
      [20, 'E6', 0.5], [20.5, 'D6', 0.5], [21, 'B5', 0.5], [21.5, 'G5', 0.5], [22, 'B5', 1.5, 112, 'hold'],
      [24, 'C6', 0.5, 114, 'accent'], [24.5, 'D6', 0.5], [25, 'E6', 0.5], [25.5, 'F6', 0.5], [26, 'A6', 1.0], [27, 'G6', 1.0],
      [28, 'F6', 0.5], [28.5, 'E6', 0.5], [29, 'D6', 0.5], [29.5, 'E6', 0.5], [30, 'G6', 1.5, 120, 'slide'],
    ],
    chorusA: [
      [0, 'A6', 0.5, 118, 'accent'], [0.5, 'G6', 0.5], [1, 'F6', 0.5], [1.5, 'E6', 0.5], [2, 'C6', 0.75], [2.75, 'D6', 0.75], [3.5, 'E6', 0.5],
      [4, 'G6', 0.75, 118, 'accent'], [4.75, 'F6', 0.5], [5.25, 'D6', 0.75], [6, 'B5', 0.5], [6.5, 'D6', 0.5], [7, 'F6', 1.0],
      [8, 'E6', 0.5, 116, 'accent'], [8.5, 'G6', 0.5], [9, 'E6', 0.5], [9.5, 'D6', 0.5], [10, 'B5', 1.5, 114, 'slide'], [11.5, 'C6', 0.5],
      [12, 'E6', 0.5], [12.5, 'D6', 0.5], [13, 'C6', 1.0, 116, 'hold'], [14.5, 'A5', 0.5], [15, 'C6', 1.0],
      [16, 'F6', 0.5, 118, 'accent'], [16.5, 'E6', 0.5], [17, 'D6', 0.5], [17.5, 'C6', 0.5], [18, 'A5', 0.75], [18.75, 'C6', 0.75], [19.5, 'D6', 0.5],
      [20, 'G6', 0.5], [20.5, 'F6', 0.5], [21, 'E6', 0.5], [21.5, 'D6', 0.5], [22, 'B5', 1.5, 114, 'slide'],
      [24, 'C6', 0.75, 120, 'accent'], [24.75, 'E6', 0.5], [25.25, 'G6', 0.75], [26, 'E6', 0.5], [26.5, 'D6', 0.5], [27, 'C6', 1.0],
      [28, 'Bb5', 0.5], [28.5, 'C6', 0.5], [29, 'D6', 0.5], [29.5, 'E6', 0.5], [30, 'G6', 1.5, 118, 'hold'],
    ],
    verseB: [
      [0, 'E6', 0.5], [0.5, 'C6', 0.5], [1, 'A5', 0.5], [1.5, 'B5', 0.5], [2, 'C6', 0.75], [2.75, 'E6', 0.75], [3.5, 'D6', 0.5],
      [4, 'B5', 0.5], [4.5, 'G5', 0.5], [5, 'B5', 0.5], [5.5, 'D6', 0.5], [6, 'E6', 1.5, 112, 'hold'],
      [8, 'F6', 0.5], [8.5, 'E6', 0.5], [9, 'C6', 0.5], [9.5, 'A5', 0.5], [10, 'C6', 1.5, 110, 'slide'],
      [12, 'G5', 0.5], [12.5, 'C6', 0.5], [13, 'E6', 1.0], [14.5, 'D6', 0.5], [15, 'C6', 1.0],
      [16, 'D6', 0.5], [16.5, 'F6', 0.5], [17, 'E6', 0.5], [17.5, 'D6', 0.5], [18, 'C6', 0.5], [18.5, 'A5', 0.5], [19, 'F5', 1.0],
      [20, 'A5', 0.5], [20.5, 'C6', 0.5], [21, 'E6', 1.0, 114, 'accent'], [22.5, 'D6', 0.5], [23, 'C6', 1.0],
      [24, 'B5', 0.5], [24.5, 'D6', 0.5], [25, 'F6', 0.75], [25.75, 'D6', 0.75], [26.5, 'B5', 1.0],
      [28, 'E6', 0.5], [28.5, 'D6', 0.5], [29, 'B5', 0.5], [29.5, 'G#5', 0.5], [30, 'B5', 1.5, 112, 'hold'],
    ],
    bridge: [
      // Sparkling Vibraphone Jazz Solo!
      [0, 'A5', 0.5], [0.5, 'C6', 0.5], [1, 'E6', 1.0], [2, 'G6', 0.5], [2.5, 'F6', 0.5], [3, 'E6', 1.0],
      [4, 'Ab6', 1.25, 114, 'hold'], [5.5, 'G6', 0.5], [6, 'F6', 0.75], [6.75, 'D6', 0.75], [7.5, 'C6', 0.5],
      [8, 'B5', 0.5], [8.5, 'D6', 0.5], [9, 'G6', 1.5, 116, 'slide'], [11, 'E6', 0.5], [11.5, 'D6', 0.5],
      [12, 'C#6', 0.5], [12.5, 'E6', 0.5], [13, 'G6', 1.0, 114, 'accent'], [14, 'E6', 1.5, 110, 'hold'],
      [16, 'F6', 0.5], [16.5, 'E6', 0.5], [17, 'D6', 0.5], [17.5, 'C6', 0.5], [18, 'A5', 0.5], [18.5, 'C6', 0.5], [19, 'E6', 1.0],
      [20, 'G6', 0.5], [20.5, 'F6', 0.5], [21, 'D6', 0.5], [21.5, 'B5', 0.5], [22, 'D6', 1.5, 114, 'slide'],
      [24, 'E6', 0.75], [24.75, 'G6', 0.5], [25.25, 'C7', 0.75, 118, 'accent'], [26, 'B6', 0.5], [26.5, 'A6', 0.5], [27, 'G6', 1.0],
      [28, 'E6', 0.5], [28.5, 'F#6', 0.5], [29, 'G6', 0.5], [29.5, 'A6', 0.5], [30, 'C#7', 1.5, 120, 'hold'],
    ],
    outro: [
      [0, 'A6', 0.5], [0.5, 'G6', 0.5], [1, 'F6', 0.5], [1.5, 'E6', 0.5], [2, 'C6', 1.5, 108, 'hold'],
      [4, 'D6', 0.5], [4.5, 'F6', 0.5], [5, 'G6', 1.0], [6.5, 'E6', 0.5], [7, 'D6', 1.0],
      [8, 'E6', 0.5], [8.5, 'G6', 0.5], [9, 'C7', 1.5, 114, 'slide'],
      [12, 'C6', 2.5, 112, 'hold'],
    ],
  };

  let curBeat = 0;
  for (const sec of sections) {
    sec.chords.forEach((rawCh, idx) => {
      const ch = transposeChord(rawCh, sec.tr);
      addGrooveBar(tracks, curBeat + idx * 4, ch, sec.style, idx, sec.name, accentLog);
    });
    const melKey = sec.name === 'finalChorus' ? 'chorusA' : sec.name;
    const targetTrack = sec.name === 'bridge' ? soloTrack : leadTrack;
    addPhrase(targetTrack, melodyEvents, curBeat, MEL[melKey], sec.tr, sec.name === 'finalChorus' ? 1.06 : 1.0, sec.name, 2);
    if (sec.name === 'finalChorus') {
      addPhrase(soloTrack, null, curBeat, MEL.chorusA, sec.tr, 0.9, sec.name, 1);
    }
    curBeat += sec.chords.length * 4;
  }

  return {
    songId: 'autumn-velocity',
    title: 'Autumn Velocity',
    artist: 'Maple Brass Co.',
    genre: 'Electro-Swing',
    bpm,
    biome: 'alpine-autumn',
    cover: './covers/autumn-velocity.jpg',
    audioUrl: './audio/autumn-velocity.mp3',
    totalBeats: curBeat,
    midiBuffer: encodeMidiFile([tempoTrack, leadTrack, soloTrack, chordTrack, bassTrack, arpTrack, padTrack, drumTrack]),
    melodyEvents,
    accentLog,
    levels: { normal: 6, hard: 9 },
  };
}

// ============================================================================
// SONG 5: STARLIGHT OVERDRIVE (152 BPM, F# Minor / A Major -> G# Minor / B Major, ~110s)
// Melodic Artcore / Electronic Orchestra — Grand Piano, Solo Violin, Anthemic Synth Lead
// ============================================================================
function composeStarlightOverdrive() {
  const bpm = 152;
  const tempoTrack = new MidiTrackBuilder('Tempo', 0);
  tempoTrack.setTempo(bpm, 0);
  tempoTrack.setTimeSignature(4, 4, 0);

  const leadTrack = new MidiTrackBuilder('ArtcorePianoLead', 0);
  leadTrack.setProgram(GM.GRAND_PIANO, 0);
  leadTrack.setCC(7, 118); leadTrack.setCC(10, 62); leadTrack.setCC(91, 46);

  const soloTrack = new MidiTrackBuilder('SoloViolin', 1);
  soloTrack.setProgram(GM.VIOLIN, 0);
  soloTrack.setCC(7, 110); soloTrack.setCC(10, 72); soloTrack.setCC(91, 56);

  const chordTrack = new MidiTrackBuilder('PianoArp', 2);
  chordTrack.setProgram(GM.BRIGHT_PIANO, 0);
  chordTrack.setCC(7, 86); chordTrack.setCC(10, 40); chordTrack.setCC(91, 42);

  const bassTrack = new MidiTrackBuilder('DriveBass', 3);
  bassTrack.setProgram(GM.SYNTH_BASS_2, 0);
  bassTrack.setCC(7, 102); bassTrack.setCC(10, 64);

  const arpTrack = new MidiTrackBuilder('StarlightSynth', 4);
  arpTrack.setProgram(GM.LEAD_SQUARE, 0);
  arpTrack.setCC(7, 68); arpTrack.setCC(10, 88); arpTrack.setCC(91, 48);

  const padTrack = new MidiTrackBuilder('OrchestraStrings', 5);
  padTrack.setProgram(GM.STRINGS_ENSEMBLE, 0);
  padTrack.setCC(7, 74); padTrack.setCC(10, 64); padTrack.setCC(91, 64);

  const drumTrack = new MidiTrackBuilder('Drums', 9);
  drumTrack.setCC(7, 106);

  const tracks = { chordTrack, bassTrack, arpTrack, padTrack, drumTrack };
  const melodyEvents = [];
  const accentLog = [];

  const sections = [
    { name: 'intro', chords: ['F#m7', 'Dmaj7', 'Amaj7', 'Eadd9', 'F#m7', 'Dmaj7', 'Bm7', 'C#7'], style: { comp: 'artcore', bass: 'sub', arp: '8th', drums: 'light', padVol: 62 }, tr: 0 },
    { name: 'verseA', chords: ['F#m7', 'C#m7', 'Dmaj7', 'Amaj7', 'Bm7', 'F#m7', 'G#m7b5', 'C#7'], style: { comp: 'artcore', bass: 'driving8', arp: null, drums: 'artcore', padVol: 56 }, tr: 0 },
    { name: 'preChorus', chords: ['Dmaj7', 'Eadd9', 'C#m7', 'F#m7', 'Bm7', 'C#m7', 'Dmaj7', 'Eadd9'], style: { comp: 'artcore', bass: 'driving8', arp: '16th', drums: 'buildup', padVol: 68 }, tr: 0 },
    { name: 'chorusA', chords: ['Dmaj7', 'Eadd9', 'F#m7', 'C#m7', 'Dmaj7', 'Eadd9', 'Amaj7', 'A9'], style: { comp: 'artcore', bass: 'driving8', arp: '16th', drums: 'artcore', padVol: 78 }, tr: 0 },
    { name: 'verseB', chords: ['Dmaj7', 'Bm7', 'F#m7', 'Eadd9', 'Bm7', 'C#m7', 'Dmaj7', 'C#7'], style: { comp: 'artcore', bass: 'slap', arp: '8th', drums: 'artcore', padVol: 60 }, tr: 0 },
    { name: 'bridge', chords: ['Dmaj7', 'Dm6', 'C#m7', 'F#m7', 'Bm7', 'Eadd9', 'Amaj7', 'D#7'], style: { comp: 'gentle', bass: 'sub', arp: '8th', drums: 'light', padVol: 76 }, tr: 0 },
    // Climactic +2 semitone modulation to G#m / B Major!
    { name: 'finalChorus', chords: ['Dmaj7', 'Eadd9', 'F#m7', 'C#m7', 'Dmaj7', 'Eadd9', 'Amaj7', 'A9'], style: { comp: 'artcore', bass: 'driving8', arp: '16th', drums: 'artcore', padVol: 84 }, tr: 2 },
    { name: 'outro', chords: ['Dmaj7', 'Eadd9', 'F#m7', 'Dmaj7', 'Eadd9', 'F#m7'], style: { comp: 'artcore', bass: 'sub', arp: '8th', drums: 'light', padVol: 66 }, tr: 2 },
  ];

  const MEL = {
    intro: [
      [0, 'C#6', 0.5], [0.5, 'A5', 0.5], [1, 'F#5', 0.5], [1.5, 'A5', 0.5], [2, 'C#6', 1.0, 112, 'hold'], [3.5, 'B5', 0.5],
      [4, 'A5', 0.5], [4.5, 'F#5', 0.5], [5, 'D5', 0.5], [5.5, 'F#5', 0.5], [6, 'A5', 1.5, 110, 'hold'],
      [8, 'E5', 0.5], [8.5, 'A5', 0.5], [9, 'C#6', 0.5], [9.5, 'E6', 0.5], [10, 'C#6', 1.5, 114, 'slide'],
      [12, 'B5', 0.5], [12.5, 'G#5', 0.5], [13, 'E5', 0.5], [13.5, 'G#5', 0.5], [14, 'B5', 1.5, 110, 'hold'],
      [16, 'F#6', 0.5, 116, 'accent'], [16.5, 'E6', 0.5], [17, 'C#6', 0.5], [17.5, 'A5', 0.5], [18, 'F#5', 1.0], [19, 'A5', 1.0],
      [20, 'D6', 0.5], [20.5, 'C#6', 0.5], [21, 'A5', 0.5], [21.5, 'F#5', 0.5], [22, 'A5', 1.5, 112, 'hold'],
      [24, 'B5', 0.5], [24.5, 'D6', 0.5], [25, 'F#6', 1.0, 116, 'accent'], [26, 'E6', 0.5], [26.5, 'D6', 0.5], [27, 'B5', 1.0],
      [28, 'C#6', 0.5], [28.5, 'E#6', 0.5], [29, 'G#6', 1.0], [30, 'C#6', 1.5, 118, 'slide'],
    ],
    verseA: [
      [0, 'F#5', 0.5], [0.5, 'A5', 0.5], [1, 'C#6', 0.5], [1.5, 'B5', 0.5], [2, 'A5', 0.5], [2.5, 'F#5', 0.5], [3, 'E5', 1.0],
      [4, 'G#5', 0.5], [4.5, 'B5', 0.5], [5, 'E6', 1.0, 114, 'hold'], [6.5, 'C#6', 0.5], [7, 'B5', 1.0],
      [8, 'A5', 0.5], [8.5, 'F#5', 0.5], [9, 'D5', 0.5], [9.5, 'F#5', 0.5], [10, 'A5', 0.75], [10.75, 'B5', 0.75], [11.5, 'C#6', 0.5],
      [12, 'E6', 0.75, 116, 'accent'], [12.75, 'C#6', 0.75], [13.5, 'A5', 1.5, 112, 'hold'],
      [16, 'B5', 0.5], [16.5, 'D6', 0.5], [17, 'F#6', 0.5], [17.5, 'E6', 0.5], [18, 'D6', 0.75], [18.75, 'B5', 0.75], [19.5, 'A5', 0.5],
      [20, 'C#6', 0.5], [20.5, 'A5', 0.5], [21, 'F#5', 0.5], [21.5, 'A5', 0.5], [22, 'C#6', 1.5, 114, 'slide'],
      [24, 'B5', 0.5], [24.5, 'D6', 0.5], [25, 'G#5', 0.5], [25.5, 'B5', 0.5], [26, 'D6', 1.0], [27, 'F#6', 1.0],
      [28, 'E#6', 0.5, 118, 'accent'], [28.5, 'C#6', 0.5], [29, 'G#5', 0.5], [29.5, 'B5', 0.5], [30, 'C#6', 1.5, 116, 'hold'],
    ],
    preChorus: [
      [0, 'D6', 0.5, 116, 'accent'], [0.5, 'E6', 0.5], [1, 'F#6', 0.5], [1.5, 'E6', 0.5], [2, 'D6', 0.5], [2.5, 'A5', 0.5], [3, 'D6', 1.0],
      [4, 'E6', 0.5], [4.5, 'F#6', 0.5], [5, 'G#6', 1.25, 120, 'hold'], [6.5, 'F#6', 0.5], [7, 'E6', 1.0],
      [8, 'C#6', 0.5], [8.5, 'E6', 0.5], [9, 'G#6', 0.5], [9.5, 'F#6', 0.5], [10, 'E6', 1.5, 116, 'slide'],
      [12, 'F#6', 0.5], [12.5, 'C#6', 0.5], [13, 'A5', 0.5], [13.5, 'C#6', 0.5], [14, 'F#6', 1.5, 118, 'hold'],
      [16, 'B5', 0.5], [16.5, 'D6', 0.5], [17, 'F#6', 0.5], [17.5, 'D6', 0.5], [18, 'B5', 0.5], [18.5, 'D6', 0.5], [19, 'F#6', 1.0],
      [20, 'C#6', 0.5], [20.5, 'E6', 0.5], [21, 'G#6', 0.5], [21.5, 'E6', 0.5], [22, 'C#6', 1.0], [23, 'G#6', 1.0],
      [24, 'A6', 0.5, 122, 'accent'], [24.5, 'F#6', 0.5], [25, 'D6', 0.5], [25.5, 'A5', 0.5], [26, 'D6', 0.5], [26.5, 'F#6', 0.5], [27, 'A6', 1.0],
      [28, 'G#6', 0.5], [28.5, 'F#6', 0.5], [29, 'E6', 0.5], [29.5, 'G#6', 0.5], [30, 'B6', 1.5, 124, 'slide'],
    ],
    chorusA: [
      [0, 'A6', 0.5, 122, 'accent'], [0.5, 'F#6', 0.5], [1, 'E6', 0.5], [1.5, 'D6', 0.5], [2, 'C#6', 0.5], [2.5, 'D6', 0.5], [3, 'E6', 1.0, 118, 'hold'],
      [4, 'G#6', 0.5, 122, 'accent'], [4.5, 'E6', 0.5], [5, 'B5', 0.5], [5.5, 'E6', 0.5], [6, 'F#6', 0.75], [6.75, 'G#6', 0.75], [7.5, 'A6', 0.5],
      [8, 'F#6', 0.5, 122, 'accent'], [8.5, 'A6', 0.5], [9, 'F#6', 0.5], [9.5, 'E6', 0.5], [10, 'C#6', 1.5, 118, 'slide'], [11.5, 'B5', 0.5],
      [12, 'C#6', 0.5], [12.5, 'E6', 0.5], [13, 'G#6', 1.0, 120, 'hold'], [14.5, 'F#6', 0.5], [15, 'E6', 1.0],
      [16, 'D6', 0.5, 120, 'accent'], [16.5, 'F#6', 0.5], [17, 'A6', 0.5], [17.5, 'F#6', 0.5], [18, 'D6', 0.5], [18.5, 'E6', 0.5], [19, 'F#6', 1.0],
      [20, 'G#6', 0.5], [20.5, 'F#6', 0.5], [21, 'E6', 0.5], [21.5, 'C#6', 0.5], [22, 'B5', 1.5, 118, 'slide'],
      [24, 'A5', 0.5, 122, 'accent'], [24.5, 'C#6', 0.5], [25, 'E6', 0.5], [25.5, 'A6', 0.5], [26, 'G#6', 0.5], [26.5, 'F#6', 0.5], [27, 'E6', 1.0],
      [28, 'G6', 0.5], [28.5, 'E6', 0.5], [29, 'C#6', 0.5], [29.5, 'E6', 0.5], [30, 'A6', 1.5, 124, 'hold'],
    ],
    verseB: [
      [0, 'F#6', 0.5], [0.5, 'D6', 0.5], [1, 'A5', 0.5], [1.5, 'D6', 0.5], [2, 'E6', 0.5], [2.5, 'F#6', 0.5], [3, 'E6', 1.0],
      [4, 'D6', 0.5], [4.5, 'B5', 0.5], [5, 'F#5', 0.5], [5.5, 'B5', 0.5], [6, 'D6', 1.5, 114, 'hold'],
      [8, 'C#6', 0.5], [8.5, 'A5', 0.5], [9, 'F#5', 0.5], [9.5, 'A5', 0.5], [10, 'C#6', 1.5, 116, 'slide'],
      [12, 'B5', 0.5], [12.5, 'E6', 0.5], [13, 'G#6', 1.0], [14.5, 'F#6', 0.5], [15, 'E6', 1.0],
      [16, 'D6', 0.5], [16.5, 'B5', 0.5], [17, 'F#6', 0.5], [17.5, 'E6', 0.5], [18, 'D6', 0.5], [18.5, 'C#6', 0.5], [19, 'B5', 1.0],
      [20, 'C#6', 0.5], [20.5, 'E6', 0.5], [21, 'G#6', 1.0, 118, 'accent'], [22.5, 'F#6', 0.5], [23, 'E6', 1.0],
      [24, 'F#6', 0.5], [24.5, 'E6', 0.5], [25, 'D6', 0.5], [25.5, 'A5', 0.5], [26, 'D6', 1.0], [27, 'F#6', 1.0],
      [28, 'E#6', 0.5], [28.5, 'G#6', 0.5], [29, 'C#7', 1.0], [30, 'G#6', 1.5, 120, 'hold'],
    ],
    bridge: [
      // Dramatic Solo Violin over cinematic harmonic shift!
      [0, 'A5', 1.0], [1, 'B5', 0.5], [1.5, 'C#6', 0.5], [2, 'F#6', 1.5, 116, 'hold'], [3.5, 'E6', 0.5],
      [4, 'F6', 1.5, 118, 'slide'], [5.5, 'E6', 0.5], [6, 'D6', 1.0], [7, 'A5', 1.0],
      [8, 'G#5', 0.5], [8.5, 'B5', 0.5], [9, 'E6', 1.25, 116, 'hold'], [10.5, 'C#6', 0.5], [11, 'B5', 1.0],
      [12, 'A5', 0.5], [12.5, 'C#6', 0.5], [13, 'F#6', 1.5, 120, 'slide'], [15, 'E6', 0.5], [15.5, 'C#6', 0.5],
      [16, 'D6', 0.5], [16.5, 'F#6', 0.5], [17, 'B6', 1.25, 122, 'hold'], [18.5, 'A6', 0.5], [19, 'F#6', 1.0],
      [20, 'G#6', 0.5], [20.5, 'F#6', 0.5], [21, 'E6', 0.5], [21.5, 'B5', 0.5], [22, 'E6', 1.5, 118, 'slide'],
      [24, 'A6', 0.75, 122, 'accent'], [24.75, 'G#6', 0.5], [25.25, 'E6', 0.75], [26, 'C#6', 1.0], [27, 'E6', 1.0],
      [28, 'D#6', 0.5, 120, 'accent'], [28.5, 'F#6', 0.5], [29, 'A#6', 0.5], [29.5, 'B6', 0.5], [30, 'C#7', 1.75, 124, 'hold'],
    ],
    outro: [
      [0, 'A6', 0.5], [0.5, 'F#6', 0.5], [1, 'E6', 0.5], [1.5, 'D6', 0.5], [2, 'C#6', 1.5, 114, 'hold'],
      [4, 'G#6', 0.5], [4.5, 'E6', 0.5], [5, 'B5', 0.5], [5.5, 'E6', 0.5], [6, 'G#6', 1.5, 116, 'slide'],
      [8, 'F#6', 0.5], [8.5, 'C#6', 0.5], [9, 'A5', 0.5], [9.5, 'C#6', 0.5], [10, 'F#6', 1.5, 114, 'hold'],
      [12, 'D6', 0.5], [12.5, 'F#6', 0.5], [13, 'A6', 1.0], [14, 'F#6', 1.0],
      [16, 'G#6', 0.5], [16.5, 'E6', 0.5], [17, 'B5', 1.0], [18, 'E6', 1.5, 112, 'slide'],
      [20, 'F#6', 3.0, 116, 'hold'],
    ],
  };

  let curBeat = 0;
  for (const sec of sections) {
    sec.chords.forEach((rawCh, idx) => {
      const ch = transposeChord(rawCh, sec.tr);
      addGrooveBar(tracks, curBeat + idx * 4, ch, sec.style, idx, sec.name, accentLog);
    });
    const melKey = sec.name === 'finalChorus' ? 'chorusA' : sec.name;
    const targetTrack = sec.name === 'bridge' ? soloTrack : leadTrack;
    addPhrase(targetTrack, melodyEvents, curBeat, MEL[melKey], sec.tr, sec.name === 'finalChorus' ? 1.04 : 1.0, sec.name, 2);
    if (sec.name === 'finalChorus' || sec.name === 'chorusA') {
      addPhrase(soloTrack, null, curBeat, MEL.chorusA, sec.tr, sec.name === 'finalChorus' ? 0.96 : 0.78, sec.name, 1);
    }
    curBeat += sec.chords.length * 4;
  }

  return {
    songId: 'starlight-overdrive',
    title: 'Starlight Overdrive',
    artist: 'Nocturne Pulse',
    genre: 'Melodic Artcore',
    bpm,
    biome: 'starlight-twilight',
    cover: './covers/starlight-overdrive.jpg',
    audioUrl: './audio/starlight-overdrive.mp3',
    totalBeats: curBeat,
    midiBuffer: encodeMidiFile([tempoTrack, leadTrack, soloTrack, chordTrack, bassTrack, arpTrack, padTrack, drumTrack]),
    melodyEvents,
    accentLog,
    levels: { easy: 4, normal: 7, hard: 10, expert: 13 },
  };
}

export function createAllBuiltinSongs() {
  const newStudioSongs = createNewStudioSongs();

  const classicLevelMap = {
    'sunlit-morning': { easy: 2, normal: 4, hard: 6, expert: 8 },
    'sakura-drift': { easy: 2, normal: 5, hard: 7, expert: 10 },
    'amber-boulevard': { easy: 3, normal: 5, hard: 8, expert: 10 },
    'autumn-velocity': { easy: 3, normal: 6, hard: 9, expert: 11 },
    'starlight-overdrive': { easy: 4, normal: 7, hard: 10, expert: 13 },
  };

  const classicComposers = [
    composeSunlitMorning,
    composeSakuraDrift,
    composeAmberBoulevard,
    composeAutumnVelocity,
    composeStarlightOverdrive,
  ];

  const classicSongs = classicComposers.map((fn) => {
    const raw = fn();
    const upgradedLevels = classicLevelMap[raw.songId] ?? { easy: 2, normal: 5, hard: 8, expert: 11 };
    // Synthesize light rhythmic counter-events on Chorus/FinalChorus downbeats & offbeats for Expert craft
    const counterEvents = [];
    for (const ev of raw.melodyEvents) {
      if ((ev.section === 'chorusA' || ev.section === 'finalChorus' || ev.section === 'preChorus') && ev.dur >= 0.75) {
        counterEvents.push({
          beat: ev.beat + 0.5,
          dur: 0.5,
          pitch: ev.pitch - 2,
          vel: 94,
          section: ev.section,
          layer: 'counter',
        });
      }
    }
    return {
      ...raw,
      isHybridStudio: false,
      counterEvents,
      levels: upgradedLevels,
      chartProfile: {
        tier: raw.bpm >= 145 ? 'hard' : 'normal',
        baseDensity: raw.bpm >= 145 ? 1.05 : 0.95,
      },
    };
  });

  const allRaw = [...newStudioSongs, ...classicSongs];

  return allRaw.map((raw) => ({
    ...raw,
    charts: buildAllFourDifficultyCharts(raw),
  }));
}
