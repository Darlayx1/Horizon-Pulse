/**
 * Horizon Pulse — 3 Flagship Studio-Quality Original Compositions (Hybrid FluidSynth + Modern DSP).
 *
 * 1. Komorebi Promenade  (108 BPM, Easy Tier:    Lv.1 / 3 / 5 / 7)  — Warm Acoustic J-Pop / Piano
 * 2. Crimson Skyline     (146 BPM, Hard Tier:    Lv.4 / 7 / 10 / 12) — Energetic Anime Rock / Future-Funk
 * 3. Celestial Requiem   (176 BPM, Extreme Tier: Lv.6 / 9 / 13 / 15) — Symphonic Artcore / Classical Piano-DnB
 *
 * Music-theory craft built in:
 * - Closest-inversion voice leading so chord progressions glide seamlessly like a real pianist/arranger
 * - Real sustain pedal (CC64) + smooth expression arcs (CC11) + subtle human micro-timing & velocity breathing
 * - Separate dry acoustic stems (rendered with MuseScore_General_Full.sf3) combined with studio-dsp.py
 *   modern drums, supersaws, sub/reese bass, glassy FM plucks, risers, impacts, sidechain, delay & hall reverb
 * - Multi-layer musical event stream (melody, counter-melody/arps, rhythm accents) with motif/phrase tags
 *   for our Human-Artistry 4-difficulty chart generator.
 */

import { MidiTrackBuilder, encodeMidiFile } from './midi-writer.mjs';

const GM = {
  GRAND_PIANO: 0,
  BRIGHT_PIANO: 1,
  RHODES: 4,
  NYLON_GUITAR: 24,
  STEEL_GUITAR: 25,
  CLEAN_GUITAR: 27,
  OVERDRIVE_GUITAR: 29,
  FINGER_BASS: 33,
  SLAP_BASS: 36,
  SOLO_VIOLIN: 40,
  STRINGS_ENSEMBLE: 48,
  SLOW_STRINGS: 49,
  BRASS_SECTION: 61,
  ALTO_SAX: 65,
  FLUTE: 73,
  CELESTA: 8,
};

const NOTE_OFFSETS = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, 'E#': 5, Fb: 4, F: 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, 'B#': 12, Cb: -1,
};

function midiNote(name) {
  const m = /^([A-G][#b]?)(-?\d)$/.exec(name);
  if (!m || NOTE_OFFSETS[m[1]] === undefined) throw new Error(`Invalid note: ${name}`);
  return (parseInt(m[2], 10) + 1) * 12 + NOTE_OFFSETS[m[1]];
}

function parseChord(symbol) {
  const [main, bassStr] = symbol.split('/');
  const m = /^([A-G][#b]?)(.*)$/.exec(main);
  if (!m) throw new Error(`Invalid chord: ${symbol}`);
  const rootPc = NOTE_OFFSETS[m[1]] % 12;
  const bassPc = bassStr ? NOTE_OFFSETS[bassStr] % 12 : rootPc;
  const qual = m[2];

  let intervals = [0, 4, 7];
  if (qual === 'm') intervals = [0, 3, 7];
  else if (qual === 'maj7') intervals = [0, 4, 7, 11];
  else if (qual === 'maj9') intervals = [0, 4, 7, 11, 14];
  else if (qual === 'm7') intervals = [0, 3, 7, 10];
  else if (qual === 'm9') intervals = [0, 3, 7, 10, 14];
  else if (qual === 'm6') intervals = [0, 3, 7, 9];
  else if (qual === 'm11') intervals = [0, 3, 7, 10, 14, 17];
  else if (qual === '7') intervals = [0, 4, 7, 10];
  else if (qual === '9') intervals = [0, 4, 7, 10, 14];
  else if (qual === '7sus4') intervals = [0, 5, 7, 10];
  else if (qual === 'sus4') intervals = [0, 5, 7];
  else if (qual === 'sus2') intervals = [0, 2, 7];
  else if (qual === 'add9') intervals = [0, 4, 7, 14];
  else if (qual === 'madd9') intervals = [0, 3, 7, 14];
  else if (qual === 'dim7') intervals = [0, 3, 6, 9];
  else if (qual === 'm7b5') intervals = [0, 3, 6, 10];
  else if (qual === '6') intervals = [0, 4, 7, 9];
  else if (qual === '5') intervals = [0, 7, 12];

  return { rootPc, bassPc, intervals };
}

/**
 * Closest-inversion voice leading around a target center MIDI note (e.g. 62 = D4).
 * Produces smooth, professional pianist voicings instead of blocky jumping root chords.
 */
function voiceLeadChord(symbol, transpose = 0, centerMidi = 62, prevVoicing = null) {
  const { rootPc, bassPc, intervals } = parseChord(symbol);
  const bassMidi = 36 + ((bassPc + transpose + 120) % 12);
  const adjustedBass = bassMidi > 47 ? bassMidi - 12 : bassMidi;

  const pcs = intervals.map((iv) => (rootPc + iv + transpose + 120) % 12);
  const uniquePcs = [...new Set(pcs)];

  const targetCenter = prevVoicing
    ? prevVoicing.reduce((a, b) => a + b, 0) / prevVoicing.length
    : centerMidi;

  const voiced = uniquePcs.map((pc) => {
    let best = 48 + pc;
    let bestDist = 999;
    for (let oct = 3; oct <= 5; oct++) {
      const cand = (oct + 1) * 12 + pc;
      if (cand < 52 || cand > 76) continue;
      const dist = Math.abs(cand - targetCenter);
      if (dist < bestDist) {
        bestDist = dist;
        best = cand;
      }
    }
    return best;
  });

  voiced.sort((a, b) => a - b);
  return { bass: adjustedBass, chord: voiced };
}

/** Deterministic subtle musical humanization (never robotic, never sloppy) */
function humanize(beat, seed) {
  const h = Math.sin(beat * 12.9898 + seed * 78.233) * 43758.5453;
  const frac = h - Math.floor(h); // [0..1)
  return (frac - 0.5) * 2.0; // [-1..1)
}

/**
 * Adds a human-phrased melody line to a MIDI track AND logs structured chart events
 * (keeping chart beats strictly quantized to the musical beat grid for crisp rhythm-game judgment!).
 * Item format: [offsetBeat, noteName, durBeats, vel?, tag?, motif?]
 */
function emitMelody(track, melodyEvents, baseBeat, items, { transpose = 0, velScale = 1.0, section = 'verse', motif = 'A', humanMs = 0.008, legato = 0.94, alsoTrack = null, alsoVelScale = 0.8 }) {
  for (let i = 0; i < items.length; i++) {
    const [off, noteSpec, dur, rawVel = 98, tag = 'normal', itemMotif] = items[i];
    const pitch = (typeof noteSpec === 'number' ? noteSpec : midiNote(noteSpec)) + transpose;
    const exactBeat = baseBeat + off;

    // Subtle phrase shaping (gentle arch inside every 4-bar phrase + tiny micro-timing)
    const phrasePos = (off % 8) / 8;
    const phraseCurve = 0.94 + 0.1 * Math.sin(phrasePos * Math.PI);
    const velJitter = humanize(exactBeat, pitch) * 4;
    const vel = Math.min(124, Math.max(40, Math.round(rawVel * velScale * phraseCurve + velJitter)));
    const microBeat = Math.max(0, exactBeat + humanize(exactBeat, i + 7) * humanMs);

    track.addNote(pitch, microBeat, Math.max(0.11, dur * legato), vel);
    if (alsoTrack) {
      alsoTrack.addNote(pitch, microBeat + 0.004, Math.max(0.12, dur * legato), Math.round(vel * alsoVelScale));
    }

    if (melodyEvents) {
      melodyEvents.push({
        beat: exactBeat,
        dur,
        pitch,
        vel,
        tag,
        section,
        motif: itemMotif ?? motif,
        layer: 'melody',
      });
    }
  }
}

function makeTempoTrack(bpm) {
  const t = new MidiTrackBuilder('Tempo', 0);
  t.setTempo(bpm, 0);
  t.setTimeSignature(4, 4, 0);
  return t;
}

// ============================================================================
// SONG 1 (EASY TIER): KOMOREBI PROMENADE — 108 BPM (G Major -> A Major, ~116s)
// Warm Acoustic J-Pop / Studio Piano, Fingerpicked Guitar, Solo Flute & Strings
// ============================================================================
export function composeKomorebiPromenade() {
  const bpm = 108;
  const tempo = makeTempoTrack(bpm);

  // Stem A: Concert Grand Piano (Lead & Warm Accompaniment) + Celesta accents
  const pianoLead = new MidiTrackBuilder('GrandPianoLead', 0);
  pianoLead.setProgram(GM.GRAND_PIANO, 0);
  pianoLead.setCC(7, 114); pianoLead.setCC(10, 62);

  const pianoComp = new MidiTrackBuilder('GrandPianoComp', 1);
  pianoComp.setProgram(GM.GRAND_PIANO, 0);
  pianoComp.setCC(7, 92); pianoComp.setCC(10, 52);

  const rhodesTrack = new MidiTrackBuilder('WarmRhodes', 2);
  rhodesTrack.setProgram(GM.RHODES, 0);
  rhodesTrack.setCC(7, 74); rhodesTrack.setCC(10, 76);

  // Stem B: Acoustic Guitar + Finger Bass
  const guitarTrack = new MidiTrackBuilder('AcousticGuitar', 3);
  guitarTrack.setProgram(GM.NYLON_GUITAR, 0);
  guitarTrack.setCC(7, 86); guitarTrack.setCC(10, 38);

  const bassTrack = new MidiTrackBuilder('FingerBass', 4);
  bassTrack.setProgram(GM.FINGER_BASS, 0);
  bassTrack.setCC(7, 102); bassTrack.setCC(10, 64);

  // Stem C: Expressive Solo Flute + Legato Strings Ensemble
  const fluteTrack = new MidiTrackBuilder('SoloFlute', 5);
  fluteTrack.setProgram(GM.FLUTE, 0);
  fluteTrack.setCC(7, 102); fluteTrack.setCC(10, 72);

  const stringsTrack = new MidiTrackBuilder('LegatoStrings', 6);
  stringsTrack.setProgram(GM.SLOW_STRINGS, 0);
  stringsTrack.setCC(7, 82); stringsTrack.setCC(10, 64);

  // Modern DSP layers (soft drums, warm sub, glassy sparkle plucks, gentle pads, risers)
  const drums = [];
  const supersaws = [];
  const subs = [];
  const plucks = [];
  const fx = [];

  const melodyEvents = [];
  const counterEvents = [];
  const rhythmEvents = [];

  const sections = [
    { name: 'intro', chords: ['Gmaj7', 'D/F#', 'Em7', 'Cmaj9'], tr: 0, energy: 0.35, drumMode: 'none' },
    { name: 'verseA', chords: ['Gmaj7', 'Bm7', 'Cmaj7', 'D9', 'Em7', 'Bm7', 'Am7', 'D7sus4'], tr: 0, energy: 0.62, drumMode: 'acoustic' },
    { name: 'preChorus', chords: ['Cmaj7', 'D/C', 'Bm7', 'Em7'], tr: 0, energy: 0.78, drumMode: 'buildup' },
    { name: 'chorusA', chords: ['Cmaj9', 'D9', 'Bm7', 'Em7', 'Am7', 'D9', 'Gmaj7', 'G9'], tr: 0, energy: 0.94, drumMode: 'jpop' },
    { name: 'interlude', chords: ['Cmaj7', 'Bm7', 'Am7', 'D7sus4'], tr: 0, energy: 0.55, drumMode: 'light' },
    { name: 'verseB', chords: ['Em7', 'Cmaj9', 'Gmaj7', 'D/F#', 'Am7', 'Bm7', 'Cmaj7', 'D9'], tr: 0, energy: 0.68, drumMode: 'acoustic' },
    { name: 'bridge', chords: ['Cmaj7', 'Cm6', 'Bm7', 'Em7', 'Am7', 'Bm7', 'Cmaj7', 'E7'], tr: 0, energy: 0.76, drumMode: 'ballad' },
    // Modulate +2 semitones to A Major for radiant final chorus!
    { name: 'finalChorus', chords: ['Cmaj9', 'D9', 'Bm7', 'Em7', 'Am7', 'D9', 'Gmaj7', 'G9'], tr: 2, energy: 1.0, drumMode: 'jpop_full' },
    { name: 'outro', chords: ['Cmaj9', 'D9', 'Bm7', 'Gmaj9'], tr: 2, energy: 0.38, drumMode: 'none' },
  ];

  // Memorable, singable, genuinely human melodies (zero mechanical arpeggio spam)
  const MEL = {
    intro: [
      [0, 'B4', 0.75, 86, 'normal'], [0.75, 'D5', 0.75, 90], [1.5, 'G5', 1.5, 96, 'hold'], [3.0, 'F#5', 1.0, 92],
      [4, 'E5', 0.75, 90], [4.75, 'D5', 0.75, 88], [5.5, 'A4', 1.5, 92, 'hold'], [7.0, 'B4', 1.0, 88],
      [8, 'B4', 0.5, 90], [8.5, 'D5', 0.5, 94], [9, 'G5', 1.0, 98, 'accent'], [10, 'F#5', 0.5, 94], [10.5, 'E5', 0.5, 92], [11, 'D5', 1.0, 94],
      [12, 'E5', 1.5, 96, 'slide'], [13.5, 'D5', 0.5, 90], [14, 'B4', 1.75, 92, 'hold'],
    ],
    verseA: [
      [0, 'D5', 0.5, 94], [0.5, 'B4', 0.5, 90], [1, 'G4', 1.0, 92], [2, 'A4', 0.5, 92], [2.5, 'B4', 0.5, 95], [3, 'D5', 1.0, 98, 'hold'],
      [4, 'F#5', 0.75, 100, 'accent'], [4.75, 'E5', 0.75, 96], [5.5, 'D5', 1.0, 94], [6.5, 'B4', 0.5, 90], [7, 'D5', 1.0, 94],
      [8, 'E5', 0.75, 102], [8.75, 'D5', 0.75, 96], [9.5, 'C5', 1.0, 94], [10.5, 'B4', 0.5, 92], [11, 'G4', 1.0, 92],
      [12, 'A4', 0.5, 94], [12.5, 'B4', 0.5, 96], [13, 'D5', 1.5, 100, 'slide'], [14.5, 'C5', 0.5, 94], [15, 'A4', 1.0, 92],
      [16, 'G5', 0.75, 104, 'accent'], [16.75, 'F#5', 0.75, 98], [17.5, 'E5', 1.0, 96], [18.5, 'D5', 0.5, 94], [19, 'B4', 1.0, 96],
      [20, 'F#5', 0.5, 100], [20.5, 'E5', 0.5, 96], [21, 'D5', 1.25, 98, 'hold'], [22.5, 'B4', 0.5, 92], [23, 'A4', 1.0, 92],
      [24, 'C5', 0.5, 94], [24.5, 'D5', 0.5, 96], [25, 'E5', 0.75, 100], [25.75, 'G5', 0.75, 104], [26.5, 'F#5', 1.0, 102],
      [28, 'E5', 0.5, 98], [28.5, 'D5', 0.5, 96], [29, 'E5', 0.5, 100], [29.5, 'G5', 0.5, 104], [30, 'A5', 1.5, 106, 'hold'],
    ],
    preChorus: [
      [0, 'G5', 0.75, 106, 'accent'], [0.75, 'E5', 0.5, 100], [1.25, 'C5', 0.75, 98], [2, 'D5', 1.0, 102], [3, 'E5', 1.0, 104],
      [4, 'F#5', 0.75, 108, 'accent'], [4.75, 'G5', 0.5, 106], [5.25, 'A5', 1.25, 110, 'hold'], [6.5, 'G5', 0.5, 104], [7, 'F#5', 1.0, 106],
      [8, 'F#5', 0.5, 106], [8.5, 'D5', 0.5, 102], [9, 'B4', 0.75, 100], [9.75, 'D5', 0.75, 104], [10.5, 'F#5', 1.0, 108],
      [12, 'G5', 0.5, 108], [12.5, 'A5', 0.5, 110], [13, 'B5', 1.5, 116, 'slide'], [14.5, 'A5', 0.5, 108], [15, 'G5', 1.0, 110],
    ],
    chorusA: [
      [0, 'B5', 0.75, 114, 'accent'], [0.75, 'A5', 0.5, 108], [1.25, 'G5', 0.75, 110], [2, 'E5', 0.5, 104], [2.5, 'G5', 0.5, 108], [3, 'A5', 1.0, 112, 'hold'],
      [4, 'A5', 0.75, 114, 'accent'], [4.75, 'G5', 0.5, 108], [5.25, 'F#5', 0.75, 110], [6, 'D5', 0.5, 102], [6.5, 'E5', 0.5, 106], [7, 'F#5', 1.0, 110],
      [8, 'B5', 0.5, 114, 'accent'], [8.5, 'C6', 0.5, 116], [9, 'B5', 0.5, 112], [9.5, 'A5', 0.5, 110], [10, 'G5', 1.5, 114, 'slide'], [11.5, 'E5', 0.5, 106],
      [12, 'G5', 0.75, 112], [12.75, 'A5', 0.75, 114], [13.5, 'B5', 1.5, 116, 'hold'], [15, 'A5', 0.5, 108], [15.5, 'G5', 0.5, 108],
      [16, 'C6', 0.75, 116, 'accent'], [16.75, 'B5', 0.5, 112], [17.25, 'A5', 0.75, 110], [18, 'G5', 0.5, 106], [18.5, 'E5', 0.5, 104], [19, 'G5', 1.0, 110],
      [20, 'A5', 0.5, 112], [20.5, 'B5', 0.5, 114], [21, 'C6', 1.25, 116, 'hold'], [22.5, 'B5', 0.5, 110], [23, 'A5', 1.0, 112],
      [24, 'B5', 0.75, 118, 'accent'], [24.75, 'G5', 0.5, 110], [25.25, 'D5', 0.75, 106], [26, 'G5', 0.5, 110], [26.5, 'A5', 0.5, 112], [27, 'B5', 1.0, 114],
      [28, 'A5', 0.5, 110], [28.5, 'G5', 0.5, 108], [29, 'F#5', 0.5, 108], [29.5, 'A5', 0.5, 112], [30, 'G5', 1.75, 114, 'hold'],
    ],
    interlude: [
      [0, 'E5', 0.5, 98], [0.5, 'G5', 0.5, 100], [1, 'B5', 1.0, 104, 'hold'], [2, 'A5', 0.5, 98], [2.5, 'G5', 0.5, 96], [3, 'E5', 1.0, 96],
      [4, 'D5', 0.5, 96], [4.5, 'F#5', 0.5, 100], [5, 'A5', 1.25, 104, 'slide'], [6.5, 'G5', 0.5, 98], [7, 'F#5', 1.0, 98],
      [8, 'E5', 0.5, 96], [8.5, 'C5', 0.5, 94], [9, 'G5', 1.0, 102], [10.5, 'F#5', 0.5, 98], [11, 'E5', 1.0, 98],
      [12, 'D5', 0.75, 98], [12.75, 'E5', 0.75, 100], [13.5, 'F#5', 1.5, 104, 'hold'],
    ],
    verseB: [
      [0, 'B4', 0.5, 94], [0.5, 'E5', 0.5, 96], [1, 'G5', 0.75, 102, 'accent'], [1.75, 'F#5', 0.75, 98], [2.5, 'E5', 1.0, 96],
      [4, 'E5', 0.5, 96], [4.5, 'G5', 0.5, 100], [5, 'B5', 1.25, 106, 'hold'], [6.5, 'A5', 0.5, 98], [7, 'G5', 1.0, 100],
      [8, 'D5', 0.5, 96], [8.5, 'G5', 0.5, 100], [9, 'B5', 0.75, 104], [9.75, 'A5', 0.75, 100], [10.5, 'G5', 1.0, 98],
      [12, 'F#5', 0.5, 98], [12.5, 'G5', 0.5, 100], [13, 'A5', 1.5, 104, 'slide'], [14.5, 'F#5', 0.5, 98], [15, 'D5', 1.0, 96],
      [16, 'C5', 0.5, 96], [16.5, 'E5', 0.5, 98], [17, 'G5', 0.5, 102], [17.5, 'A5', 0.5, 104], [18, 'G5', 1.0, 100], [19, 'E5', 1.0, 96],
      [20, 'D5', 0.5, 98], [20.5, 'F#5', 0.5, 100], [21, 'B5', 1.25, 106, 'hold'], [22.5, 'A5', 0.5, 100], [23, 'F#5', 1.0, 100],
      [24, 'G5', 0.75, 104, 'accent'], [24.75, 'A5', 0.5, 102], [25.25, 'B5', 0.75, 106], [26, 'G5', 1.0, 102], [27, 'E5', 1.0, 98],
      [28, 'F#5', 0.5, 102], [28.5, 'G5', 0.5, 104], [29, 'A5', 1.0, 108], [30, 'C6', 1.5, 110, 'hold'],
    ],
    bridge: [
      // Soaring Flute Solo over borrowed Cm6 -> Bm7 -> E7 (modulating cleanly into A Major!)
      [0, 'G5', 1.0, 102, 'hold'], [1, 'A5', 0.5, 100], [1.5, 'B5', 0.5, 104], [2, 'E6', 1.5, 110, 'slide'], [3.5, 'D6', 0.5, 104],
      [4, 'Eb6', 1.5, 112, 'hold'], [5.5, 'D6', 0.5, 106], [6, 'C6', 1.0, 104], [7, 'G5', 1.0, 100],
      [8, 'A5', 0.75, 106, 'accent'], [8.75, 'B5', 0.5, 104], [9.25, 'D6', 0.75, 108], [10, 'B5', 1.5, 106, 'hold'],
      [12, 'G5', 0.5, 102], [12.5, 'A5', 0.5, 104], [13, 'B5', 0.75, 108], [13.75, 'D6', 0.75, 110], [14.5, 'E6', 1.25, 112, 'slide'],
      [16, 'C6', 0.75, 108], [16.75, 'B5', 0.5, 104], [17.25, 'A5', 0.75, 104], [18, 'G5', 1.0, 102], [19, 'A5', 1.0, 104],
      [20, 'B5', 0.75, 108], [20.75, 'D6', 0.75, 110], [21.5, 'F#6', 1.5, 114, 'hold'], [23, 'E6', 1.0, 110],
      [24, 'E6', 0.5, 112, 'accent'], [24.5, 'D6', 0.5, 108], [25, 'C6', 0.5, 106], [25.5, 'B5', 0.5, 104], [26, 'G5', 1.0, 104], [27, 'B5', 1.0, 108],
      [28, 'B5', 0.5, 110, 'accent'], [28.5, 'G#5', 0.5, 108], [29, 'B5', 0.5, 112], [29.5, 'D6', 0.5, 114], [30, 'E6', 1.75, 118, 'slide'],
    ],
    outro: [
      [0, 'B5', 0.75, 100], [0.75, 'A5', 0.5, 96], [1.25, 'G5', 0.75, 94], [2, 'E5', 1.5, 92, 'hold'],
      [4, 'A5', 0.75, 98], [4.75, 'G5', 0.5, 94], [5.25, 'F#5', 0.75, 92], [6, 'D5', 1.5, 90, 'hold'],
      [8, 'B4', 0.5, 90], [8.5, 'D5', 0.5, 92], [9, 'G5', 1.5, 98, 'slide'], [10.5, 'F#5', 0.5, 92], [11, 'E5', 1.0, 90],
      [12, 'G5', 3.25, 96, 'hold'],
    ],
  };

  let curBeat = 0;
  let prevVoicing = null;

  for (const sec of sections) {
    const nBars = sec.chords.length;

    // Smooth expression swells on strings & flute
    stringsTrack.addExpressionArc(curBeat, nBars * 4, Math.round(58 + sec.energy * 36), Math.round(74 + sec.energy * 42), 10);

    // Pre-chorus & Bridge risers into the Chorus!
    if (sec.name === 'preChorus' || sec.name === 'bridge') {
      fx.push({ kind: 'riser', beat: curBeat + (nBars - 1) * 4, durBeats: 4.0, vel: 0.55 });
    }
    if (sec.name === 'chorusA' || sec.name === 'finalChorus') {
      fx.push({ kind: 'impact', beat: curBeat, vel: 0.62 });
      drums.push({ kind: 'crash', beat: curBeat, vel: 0.78, pan: 0.25 });
      rhythmEvents.push({ beat: curBeat, kind: 'crash', strength: 1.0, section: sec.name });
    }

    sec.chords.forEach((sym, barIdx) => {
      const b0 = curBeat + barIdx * 4;
      const { bass, chord } = voiceLeadChord(sym, sec.tr, 62, prevVoicing);
      prevVoicing = chord;
      const isLast4 = barIdx % 4 === 3;
      const isLast8 = barIdx % 8 === 7;

      // 1. Piano comping with genuine CC64 sustain pedal lift/press on every bar
      pianoComp.setSustain(false, Math.max(0, b0 - 0.04));
      pianoComp.setSustain(true, b0 + 0.04);

      if (sec.name === 'intro' || sec.name === 'outro') {
        // Warm arpeggiated piano ballad texture
        const pattern = [bass + 12, chord[0], chord[1], chord[2] ?? chord[0] + 12, chord[1], chord[0], chord[2] ?? chord[1] + 5, chord[1]];
        for (let s = 0; s < 8; s++) {
          const p = pattern[s % pattern.length];
          pianoComp.addNote(p, b0 + s * 0.5 + humanize(b0 + s * 0.5, s) * 0.009, 0.7, 68 + (s % 4 === 0 ? 10 : 0));
          if (s % 2 === 0 && sec.name === 'intro' && b0 + s * 0.5 >= 2) {
            counterEvents.push({ beat: b0 + s * 0.5, dur: 0.5, pitch: p, vel: 78, section: sec.name, layer: 'counter' });
          }
        }
      } else {
        // Warm rhythmic J-Pop piano comping (rolled chord on beat 1 + gentle syncopated comps)
        chord.forEach((n, idx) => {
          pianoComp.addNote(n, b0 + idx * 0.016, 1.45, Math.round(72 + sec.energy * 16));
          pianoComp.addNote(n, b0 + 1.5 + idx * 0.014, 0.9, Math.round(64 + sec.energy * 14));
          pianoComp.addNote(n, b0 + 2.5 + idx * 0.014, 1.3, Math.round(70 + sec.energy * 16));
        });
      }

      // 2. Rhodes warmth in Verse B / Chorus
      if (sec.name === 'verseB' || sec.name === 'chorusA' || sec.name === 'finalChorus') {
        chord.forEach((n) => rhodesTrack.addNote(n, b0, 3.8, 62));
      }

      // 3. Acoustic Nylon Guitar fingerpicking pattern
      if (sec.name !== 'intro' && sec.name !== 'outro') {
        const gSeq = [0, 1, 2, 1, 0, 2, 1, 2];
        for (let s = 0; s < 8; s++) {
          const p = chord[gSeq[s] % chord.length];
          guitarTrack.addNote(p, b0 + s * 0.5 + humanize(b0, s) * 0.008, 0.48, 66 + (s % 2 === 0 ? 10 : 0));
        }
      }

      // 4. Legato Strings pad
      if (sec.energy >= 0.55) {
        chord.slice(0, 3).forEach((n) => stringsTrack.addNote(n + 12, b0, 3.9, Math.round(52 + sec.energy * 26)));
      }

      // 5. Finger Bass + Warm Sub-Bass foundation
      if (sec.name === 'intro' || sec.name === 'outro') {
        bassTrack.addNote(bass, b0, 3.7, 74);
        subs.push({ beat: b0, pitch: bass, dur: 3.6, vel: 0.42, style: 'warm' });
      } else {
        bassTrack.addNote(bass, b0, 1.35, 92);
        bassTrack.addNote(bass + 7, b0 + 1.5, 0.45, 80);
        bassTrack.addNote(bass, b0 + 2.0, 0.9, 88);
        bassTrack.addNote(bass + 12, b0 + 3.0, 0.45, 82);
        bassTrack.addNote(bass + 7, b0 + 3.5, 0.42, 84);
        subs.push({ beat: b0, pitch: bass, dur: 1.9, vel: 0.55 * sec.energy, style: 'warm' });
        subs.push({ beat: b0 + 2.0, pitch: bass, dur: 1.85, vel: 0.50 * sec.energy, style: 'warm' });
      }

      // 6. Glassy sparkle plucks in Chorus & Interlude (also feeds Expert/Hard counter-events!)
      if (sec.name === 'chorusA' || sec.name === 'finalChorus' || sec.name === 'interlude') {
        const arpNotes = [...chord, chord[0] + 12];
        for (let s = 0; s < 8; s++) {
          const p = arpNotes[[0, 2, 1, 3, 2, 1, 3, 2][s] % arpNotes.length] + 12;
          const pan = s % 2 === 0 ? -0.35 : 0.35;
          plucks.push({ beat: b0 + s * 0.5, pitch: p, dur: 0.42, vel: 0.45 * sec.energy, pan, bright: 0.85 });
          counterEvents.push({ beat: b0 + s * 0.5, dur: 0.5, pitch: p, vel: 88, section: sec.name, layer: 'counter' });
        }
      }

      // 7. Gentle warm supersaw lift exclusively during Final Chorus
      if (sec.name === 'finalChorus') {
        chord.forEach((n) => {
          supersaws.push({ beat: b0, pitch: n, dur: 3.85, vel: 0.38, cutoff: 2600, attack: 0.08, release: 0.25, detune: 9 });
        });
      }

      // 8. Human Acoustic Pop Drums
      if (sec.drumMode === 'light' || sec.drumMode === 'ballad') {
        drums.push({ kind: 'kick', beat: b0, vel: 0.68 });
        drums.push({ kind: 'rim', beat: b0 + 1.0, vel: 0.65 });
        drums.push({ kind: 'kick', beat: b0 + 2.5, vel: 0.62 });
        drums.push({ kind: 'rim', beat: b0 + 3.0, vel: 0.70 });
        for (let s = 0; s < 8; s++) {
          drums.push({ kind: 'shaker', beat: b0 + s * 0.5, vel: s % 2 === 0 ? 0.52 : 0.34 });
        }
        rhythmEvents.push({ beat: b0, kind: 'kick', strength: 0.7, section: sec.name });
      } else if (sec.drumMode === 'acoustic') {
        drums.push({ kind: 'kick', beat: b0, vel: 0.82 });
        drums.push({ kind: 'snare', beat: b0 + 1.0, vel: 0.74 });
        drums.push({ kind: 'kick', beat: b0 + 2.0, vel: 0.76 });
        drums.push({ kind: 'kick', beat: b0 + 2.5, vel: 0.68 });
        drums.push({ kind: 'snare', beat: b0 + 3.0, vel: 0.78 });
        // Subtle ghost snare for human groove
        drums.push({ kind: 'snare', beat: b0 + 1.75, vel: 0.26 });
        for (let s = 0; s < 8; s++) {
          drums.push({ kind: s === 7 && isLast4 ? 'hh_open' : 'hh_closed', beat: b0 + s * 0.5, vel: s % 2 === 0 ? 0.58 : 0.38 });
        }
        rhythmEvents.push({ beat: b0, kind: 'kick', strength: 0.8, section: sec.name });
        rhythmEvents.push({ beat: b0 + 1.0, kind: 'snare', strength: 0.75, section: sec.name });
        rhythmEvents.push({ beat: b0 + 3.0, kind: 'snare', strength: 0.75, section: sec.name });
      } else if (sec.drumMode === 'buildup') {
        for (let s = 0; s < 8; s++) {
          const ramp = 0.45 + (s / 8) * 0.45;
          drums.push({ kind: 'kick', beat: b0 + s * 0.5, vel: s % 2 === 0 ? ramp : 0.0 });
          if (isLast4) {
            drums.push({ kind: 'snare', beat: b0 + s * 0.5, vel: ramp * 0.85 });
            if (s >= 4) drums.push({ kind: 'snare', beat: b0 + s * 0.5 + 0.25, vel: ramp * 0.72 });
          } else if (s === 2 || s === 6) {
            drums.push({ kind: 'snare', beat: b0 + s * 0.5, vel: 0.78 });
          }
          drums.push({ kind: 'hh_closed', beat: b0 + s * 0.5, vel: 0.55 });
        }
        if (isLast4) rhythmEvents.push({ beat: b0 + 3.0, kind: 'fill', strength: 0.9, section: sec.name });
      } else if (sec.drumMode === 'jpop' || sec.drumMode === 'jpop_full') {
        const boost = sec.drumMode === 'jpop_full' ? 1.06 : 1.0;
        drums.push({ kind: 'kick', beat: b0, vel: 0.92 * boost });
        drums.push({ kind: 'kick', beat: b0 + 1.5, vel: 0.74 * boost });
        drums.push({ kind: 'kick', beat: b0 + 2.0, vel: 0.88 * boost });
        drums.push({ kind: 'kick', beat: b0 + 2.5, vel: 0.76 * boost });
        drums.push({ kind: 'snare', beat: b0 + 1.0, vel: 0.86 * boost });
        drums.push({ kind: 'snare', beat: b0 + 3.0, vel: 0.90 * boost });
        drums.push({ kind: 'snare', beat: b0 + 3.75, vel: 0.30 }); // ghost
        for (let s = 0; s < 8; s++) {
          drums.push({ kind: s === 6 ? 'hh_open' : 'hh_closed', beat: b0 + s * 0.5, vel: s % 2 === 0 ? 0.68 : 0.46 });
          drums.push({ kind: 'shaker', beat: b0 + s * 0.5 + 0.25, vel: 0.28 });
        }
        rhythmEvents.push({ beat: b0, kind: 'kick', strength: 0.9, section: sec.name });
        rhythmEvents.push({ beat: b0 + 1.0, kind: 'snare', strength: 0.85, section: sec.name });
        rhythmEvents.push({ beat: b0 + 3.0, kind: 'snare', strength: 0.85, section: sec.name });
      }

      // Expressive tom fills at 8-bar turnarounds
      if (isLast8 && sec.drumMode !== 'none' && sec.drumMode !== 'buildup') {
        drums.push({ kind: 'tom_hi', beat: b0 + 3.0, vel: 0.78 });
        drums.push({ kind: 'tom_mid', beat: b0 + 3.25, vel: 0.82 });
        drums.push({ kind: 'tom_lo', beat: b0 + 3.5, vel: 0.86 });
        drums.push({ kind: 'snare', beat: b0 + 3.75, vel: 0.90 });
        rhythmEvents.push({ beat: b0 + 3.0, kind: 'fill', strength: 0.92, section: sec.name });
      }
    });

    // Emit Melody onto expressive lead instrument
    const melKey = sec.name === 'finalChorus' ? 'chorusA' : sec.name;
    const isFluteLead = sec.name === 'bridge' || sec.name === 'interlude';
    emitMelody(isFluteLead ? fluteTrack : pianoLead, melodyEvents, curBeat, MEL[melKey], {
      transpose: sec.tr,
      velScale: sec.name === 'finalChorus' ? 1.05 : sec.name === 'intro' || sec.name === 'outro' ? 0.88 : 1.0,
      section: sec.name,
      motif: melKey,
      alsoTrack: sec.name === 'finalChorus' ? fluteTrack : null,
      alsoVelScale: 0.76,
    });

    curBeat += nBars * 4;
  }

  return {
    songId: 'komorebi-promenade',
    title: 'Komorebi Promenade',
    artist: 'Haru & Hikari Studio',
    genre: 'Acoustic J-Pop',
    tierTag: 'EASY',
    bpm,
    biome: 'sakura-breeze',
    cover: './covers/komorebi-promenade.jpg',
    audioUrl: './audio/komorebi-promenade.mp3',
    totalBeats: curBeat,
    previewRatio: 0.34,
    isHybridStudio: true,
    stems: [
      {
        name: 'keys',
        midiBuffer: encodeMidiFile([tempo, pianoLead, pianoComp, rhodesTrack]),
        hpf: 75, lpf: 13500, width: 1.08, gain: 1.05, reverb: 0.30, delay: 0.10,
      },
      {
        name: 'acoustic_rhythm',
        midiBuffer: encodeMidiFile([tempo, guitarTrack, bassTrack]),
        hpf: 36, lpf: 11500, width: 1.05, gain: 0.96, reverb: 0.16, delay: 0.0,
      },
      {
        name: 'orchestra',
        midiBuffer: encodeMidiFile([tempo, fluteTrack, stringsTrack]),
        hpf: 140, lpf: 12000, width: 1.24, gain: 0.88, reverb: 0.44, delay: 0.14, sidechain: true, sidechainAmt: 0.25,
      },
    ],
    dspSpec: {
      bpm,
      totalBeats: curBeat,
      drumStyle: 'acoustic',
      drumGain: 0.78,
      padGain: 0.56,
      subGain: 0.62,
      pluckGain: 0.64,
      sidechainDepth: 0.22,
      sidechainRelease: 0.13,
      delayBeats: 0.75,
      reverbRoom: 0.78,
      reverbDamp: 0.40,
      reverbWet: 0.28,
      drums,
      supersaws,
      subs,
      plucks,
      fx,
    },
    melodyEvents,
    counterEvents,
    rhythmEvents,
    levels: { easy: 1, normal: 3, hard: 5, expert: 7 },
    chartProfile: { tier: 'easy', baseDensity: 0.82 },
  };
}

// ============================================================================
// SONG 2 (HARD TIER): CRIMSON SKYLINE — 146 BPM (Em / G -> F#m / A, ~114s)
// Energetic Anime Rock / Future-Funk Fusion — Bright Piano, Rock Guitar, Slap Bass, Supersaws
// ============================================================================
export function composeCrimsonSkyline() {
  const bpm = 146;
  const tempo = makeTempoTrack(bpm);

  const leadPiano = new MidiTrackBuilder('BrightPianoLead', 0);
  leadPiano.setProgram(GM.BRIGHT_PIANO, 0);
  leadPiano.setCC(7, 118); leadPiano.setCC(10, 62);

  const rockGuitar = new MidiTrackBuilder('OverdriveGuitar', 1);
  rockGuitar.setProgram(GM.OVERDRIVE_GUITAR, 0);
  rockGuitar.setCC(7, 94); rockGuitar.setCC(10, 32);

  const cleanGuitar = new MidiTrackBuilder('FunkGuitar', 2);
  cleanGuitar.setProgram(GM.CLEAN_GUITAR, 0);
  cleanGuitar.setCC(7, 88); cleanGuitar.setCC(10, 96);

  const slapBass = new MidiTrackBuilder('SlapBass', 3);
  slapBass.setProgram(GM.SLAP_BASS, 0);
  slapBass.setCC(7, 108); slapBass.setCC(10, 64);

  const brassTrack = new MidiTrackBuilder('AnimeBrass', 4);
  brassTrack.setProgram(GM.BRASS_SECTION, 0);
  brassTrack.setCC(7, 92); brassTrack.setCC(10, 74);

  const violinTrack = new MidiTrackBuilder('LeadViolin', 5);
  violinTrack.setProgram(GM.SOLO_VIOLIN, 0);
  violinTrack.setCC(7, 104); violinTrack.setCC(10, 56);

  const stringsTrack = new MidiTrackBuilder('Strings', 6);
  stringsTrack.setProgram(GM.STRINGS_ENSEMBLE, 0);
  stringsTrack.setCC(7, 82); stringsTrack.setCC(10, 64);

  const drums = [];
  const supersaws = [];
  const subs = [];
  const plucks = [];
  const fx = [];

  const melodyEvents = [];
  const counterEvents = [];
  const rhythmEvents = [];

  const sections = [
    { name: 'intro', chords: ['Cmaj7', 'D9', 'Bm7', 'Em7', 'Am7', 'Bm7', 'Cmaj7', 'B7'], tr: 0, energy: 0.78, drumMode: 'funk' },
    { name: 'verseA', chords: ['Em7', 'Cmaj7', 'Gmaj7', 'D9', 'Em7', 'Bm7', 'Cmaj7', 'B7'], tr: 0, energy: 0.70, drumMode: 'funk' },
    { name: 'preChorus', chords: ['Cmaj7', 'D9', 'Bm7', 'Em7', 'Am7', 'Bm7', 'Cmaj7', 'D7sus4'], tr: 0, energy: 0.86, drumMode: 'buildup' },
    { name: 'chorusA', chords: ['Cmaj9', 'D9', 'Bm7', 'Em7', 'Am7', 'B7', 'Em7', 'D/F#'], tr: 0, energy: 1.0, drumMode: 'animeRock' },
    { name: 'postChorus', chords: ['Cmaj7', 'D9', 'Em7', 'G/B'], tr: 0, energy: 0.88, drumMode: 'funk' },
    { name: 'verseB', chords: ['Am7', 'Bm7', 'Em7', 'Gmaj7', 'Cmaj7', 'Am7', 'F#m7b5', 'B7'], tr: 0, energy: 0.76, drumMode: 'funk' },
    { name: 'bridge', chords: ['Cmaj7', 'Cm6', 'Bm7', 'Em7', 'Am7', 'D9', 'Gmaj7', 'C#7'], tr: 0, energy: 0.72, drumMode: 'halftime' },
    // Modulated +2 semitones to F#m / A Major for electrifying finale!
    { name: 'finalChorus', chords: ['Cmaj9', 'D9', 'Bm7', 'Em7', 'Am7', 'B7', 'Em7', 'D/F#'], tr: 2, energy: 1.08, drumMode: 'animeRock' },
    { name: 'outro', chords: ['Cmaj9', 'D9', 'Bm7', 'Em9'], tr: 2, energy: 0.82, drumMode: 'outro' },
  ];

  const MEL = {
    intro: [
      [0, 'E5', 0.5, 110, 'accent'], [0.5, 'G5', 0.5], [1, 'B5', 0.75, 114, 'accent'], [1.75, 'A5', 0.5], [2.25, 'G5', 0.75], [3, 'E5', 0.5], [3.5, 'F#5', 0.5],
      [4, 'A5', 0.75, 114, 'accent'], [4.75, 'G5', 0.5], [5.25, 'F#5', 0.75], [6, 'D5', 0.5], [6.5, 'E5', 0.5], [7, 'F#5', 1.0],
      [8, 'B5', 0.5, 116, 'accent'], [8.5, 'A5', 0.5], [9, 'G5', 0.5], [9.5, 'F#5', 0.5], [10, 'D5', 1.25, 112, 'hold'], [11.5, 'E5', 0.5],
      [12, 'G5', 0.5], [12.5, 'A5', 0.5], [13, 'B5', 1.5, 118, 'slide'], [14.5, 'A5', 0.5], [15, 'G5', 1.0],
      [16, 'C6', 0.5, 116, 'accent'], [16.5, 'B5', 0.5], [17, 'A5', 0.5], [17.5, 'G5', 0.5], [18, 'E5', 0.75], [18.75, 'G5', 0.75], [19.5, 'A5', 0.5],
      [20, 'B5', 0.5], [20.5, 'A5', 0.5], [21, 'F#5', 0.5], [21.5, 'D5', 0.5], [22, 'F#5', 1.25, 114, 'hold'], [23.5, 'G5', 0.5],
      [24, 'E5', 0.5, 114, 'accent'], [24.5, 'G5', 0.5], [25, 'B5', 0.5], [25.5, 'C6', 0.5], [26, 'B5', 1.0], [27, 'G5', 1.0],
      [28, 'F#5', 0.5, 116, 'accent'], [28.5, 'A5', 0.5], [29, 'B5', 0.5], [29.5, 'D#6', 0.5], [30, 'B5', 1.5, 118, 'hold'],
    ],
    verseA: [
      [0, 'B4', 0.5, 100], [0.5, 'E5', 0.5], [1, 'G5', 0.5], [1.5, 'F#5', 0.5], [2, 'E5', 0.75], [2.75, 'D5', 0.75], [3.5, 'B4', 0.5],
      [4, 'C5', 0.5], [4.5, 'E5', 0.5], [5, 'G5', 1.25, 106, 'hold'], [6.5, 'F#5', 0.5], [7, 'E5', 1.0],
      [8, 'D5', 0.5], [8.5, 'G5', 0.5], [9, 'B5', 0.75, 110, 'accent'], [9.75, 'A5', 0.75], [10.5, 'G5', 1.0],
      [12, 'F#5', 0.5], [12.5, 'E5', 0.5], [13, 'D5', 0.5], [13.5, 'E5', 0.5], [14, 'F#5', 1.5, 108, 'slide'],
      [16, 'G5', 0.5, 108, 'accent'], [16.5, 'F#5', 0.5], [17, 'E5', 0.5], [17.5, 'B4', 0.5], [18, 'E5', 0.75], [18.75, 'G5', 0.75], [19.5, 'A5', 0.5],
      [20, 'B5', 0.5], [20.5, 'A5', 0.5], [21, 'F#5', 1.0, 108, 'hold'], [22.5, 'D5', 0.5], [23, 'F#5', 1.0],
      [24, 'G5', 0.5], [24.5, 'A5', 0.5], [25, 'B5', 0.5], [25.5, 'C6', 0.5], [26, 'B5', 0.75], [26.75, 'G5', 0.75], [27.5, 'E5', 0.5],
      [28, 'F#5', 0.5, 112, 'accent'], [28.5, 'G5', 0.5], [29, 'A5', 0.5], [29.5, 'B5', 0.5], [30, 'F#5', 1.5, 110, 'hold'],
    ],
    preChorus: [
      [0, 'G5', 0.5, 112, 'accent'], [0.5, 'A5', 0.5], [1, 'B5', 0.75], [1.75, 'C6', 0.75], [2.5, 'B5', 1.0],
      [4, 'A5', 0.5], [4.5, 'B5', 0.5], [5, 'D6', 1.25, 116, 'hold'], [6.5, 'C6', 0.5], [7, 'A5', 1.0],
      [8, 'B5', 0.5, 114, 'accent'], [8.5, 'A5', 0.5], [9, 'F#5', 0.5], [9.5, 'A5', 0.5], [10, 'B5', 1.5, 114, 'slide'],
      [12, 'E5', 0.5], [12.5, 'G5', 0.5], [13, 'B5', 0.5], [13.5, 'D6', 0.5], [14, 'E6', 1.5, 118, 'hold'],
      [16, 'C6', 0.5, 116, 'accent'], [16.5, 'B5', 0.5], [17, 'A5', 0.5], [17.5, 'G5', 0.5], [18, 'E5', 0.75], [18.75, 'A5', 0.75], [19.5, 'C6', 0.5],
      [20, 'B5', 0.5], [20.5, 'C6', 0.5], [21, 'D6', 1.0, 118, 'hold'], [22.5, 'B5', 0.5], [23, 'F#5', 1.0],
      [24, 'G5', 0.5, 116, 'accent'], [24.5, 'A5', 0.5], [25, 'B5', 0.5], [25.5, 'C6', 0.5], [26, 'D6', 1.0], [27, 'E6', 1.0],
      [28, 'D6', 0.5, 120, 'accent'], [28.5, 'E6', 0.5], [29, 'F#6', 0.5], [29.5, 'G6', 0.5], [30, 'A6', 1.5, 122, 'slide'],
    ],
    chorusA: [
      [0, 'G6', 0.5, 122, 'accent'], [0.5, 'F#6', 0.5], [1, 'E6', 0.5], [1.5, 'D6', 0.5], [2, 'B5', 0.75], [2.75, 'D6', 0.75], [3.5, 'E6', 0.5],
      [4, 'F#6', 0.75, 122, 'accent'], [4.75, 'E6', 0.5], [5.25, 'D6', 0.75], [6, 'A5', 0.5], [6.5, 'B5', 0.5], [7, 'D6', 1.0],
      [8, 'F#6', 0.5, 120, 'accent'], [8.5, 'G6', 0.5], [9, 'F#6', 0.5], [9.5, 'D6', 0.5], [10, 'B5', 1.5, 118, 'slide'], [11.5, 'D6', 0.5],
      [12, 'E6', 0.5], [12.5, 'F#6', 0.5], [13, 'G6', 1.0, 120, 'hold'], [14.5, 'F#6', 0.5], [15, 'E6', 1.0],
      [16, 'E6', 0.5, 120, 'accent'], [16.5, 'D6', 0.5], [17, 'C6', 0.5], [17.5, 'B5', 0.5], [18, 'A5', 0.75], [18.75, 'C6', 0.75], [19.5, 'E6', 0.5],
      [20, 'D#6', 0.5, 120, 'accent'], [20.5, 'E6', 0.5], [21, 'F#6', 0.5], [21.5, 'D#6', 0.5], [22, 'B5', 1.5, 118, 'slide'],
      [24, 'E6', 0.5, 122, 'accent'], [24.5, 'G6', 0.5], [25, 'F#6', 0.5], [25.5, 'E6', 0.5], [26, 'D6', 0.75], [26.75, 'B5', 0.75], [27.5, 'G5', 0.5],
      [28, 'A5', 0.5, 118, 'accent'], [28.5, 'B5', 0.5], [29, 'D6', 0.5], [29.5, 'F#6', 0.5], [30, 'E6', 1.5, 122, 'hold'],
    ],
    postChorus: [
      [0, 'G5', 0.5, 114, 'accent'], [0.5, 'B5', 0.5], [1, 'E6', 0.5], [1.5, 'D6', 0.5], [2, 'C6', 0.75], [2.75, 'B5', 0.75], [3.5, 'G5', 0.5],
      [4, 'A5', 0.5], [4.5, 'D6', 0.5], [5, 'F#6', 1.0, 116, 'hold'], [6.5, 'E6', 0.5], [7, 'D6', 1.0],
      [8, 'B5', 0.5, 116, 'accent'], [8.5, 'E6', 0.5], [9, 'G6', 0.5], [9.5, 'F#6', 0.5], [10, 'E6', 1.5, 116, 'slide'],
      [12, 'D6', 0.5], [12.5, 'B5', 0.5], [13, 'A5', 0.5], [13.5, 'G5', 0.5], [14, 'B5', 1.5, 112, 'hold'],
    ],
    verseB: [
      [0, 'C6', 0.5, 110, 'accent'], [0.5, 'B5', 0.5], [1, 'A5', 0.5], [1.5, 'G5', 0.5], [2, 'E5', 0.5], [2.5, 'G5', 0.5], [3, 'A5', 1.0],
      [4, 'B5', 0.5], [4.5, 'A5', 0.5], [5, 'F#5', 0.5], [5.5, 'A5', 0.5], [6, 'B5', 1.25, 112, 'hold'], [7.5, 'D6', 0.5],
      [8, 'E6', 0.75, 114, 'accent'], [8.75, 'D6', 0.5], [9.25, 'B5', 0.75], [10, 'G5', 1.5, 110, 'slide'],
      [12, 'G5', 0.5], [12.5, 'B5', 0.5], [13, 'D6', 0.75], [13.75, 'C6', 0.75], [14.5, 'B5', 1.0],
      [16, 'G5', 0.5, 112, 'accent'], [16.5, 'C6', 0.5], [17, 'E6', 0.5], [17.5, 'D6', 0.5], [18, 'C6', 0.5], [18.5, 'B5', 0.5], [19, 'G5', 1.0],
      [20, 'A5', 0.5], [20.5, 'C6', 0.5], [21, 'E6', 1.0, 114, 'hold'], [22.5, 'D6', 0.5], [23, 'C6', 1.0],
      [24, 'C6', 0.5, 114, 'accent'], [24.5, 'A5', 0.5], [25, 'F#5', 0.5], [25.5, 'A5', 0.5], [26, 'C6', 1.0], [27, 'B5', 1.0],
      [28, 'D#6', 0.5, 118, 'accent'], [28.5, 'B5', 0.5], [29, 'F#5', 0.5], [29.5, 'A5', 0.5], [30, 'B5', 1.5, 116, 'hold'],
    ],
    bridge: [
      // Emotional Half-time Guitar/Violin & Piano Solo building into C#7 modulation!
      [0, 'G5', 1.0, 108, 'hold'], [1, 'A5', 0.5], [1.5, 'B5', 0.5], [2, 'E6', 1.5, 114, 'slide'], [3.5, 'D6', 0.5],
      [4, 'Eb6', 1.5, 116, 'hold'], [5.5, 'D6', 0.5], [6, 'C6', 0.75], [6.75, 'G5', 0.75], [7.5, 'A5', 0.5],
      [8, 'B5', 0.5, 112, 'accent'], [8.5, 'D6', 0.5], [9, 'F#6', 1.25, 118, 'hold'], [10.5, 'E6', 0.5], [11, 'D6', 1.0],
      [12, 'B5', 0.5], [12.5, 'E6', 0.5], [13, 'G6', 1.5, 120, 'slide'], [14.5, 'F#6', 0.5], [15, 'E6', 1.0],
      [16, 'C6', 0.5, 114, 'accent'], [16.5, 'E6', 0.5], [17, 'A6', 0.75], [17.75, 'G6', 0.75], [18.5, 'E6', 1.0],
      [20, 'F#6', 0.5], [20.5, 'E6', 0.5], [21, 'D6', 0.5], [21.5, 'A5', 0.5], [22, 'D6', 1.5, 116, 'hold'],
      [24, 'B5', 0.5, 116, 'accent'], [24.5, 'D6', 0.5], [25, 'G6', 0.75], [25.75, 'F#6', 0.75], [26.5, 'D6', 1.0],
      [28, 'C#6', 0.5, 120, 'accent'], [28.5, 'E#6', 0.5], [29, 'G#6', 0.5], [29.5, 'B6', 0.5], [30, 'G#6', 1.75, 124, 'slide'],
    ],
    outro: [
      [0, 'G6', 0.5, 118, 'accent'], [0.5, 'F#6', 0.5], [1, 'E6', 0.5], [1.5, 'D6', 0.5], [2, 'B5', 1.5, 114, 'hold'],
      [4, 'F#6', 0.5, 118, 'accent'], [4.5, 'E6', 0.5], [5, 'D6', 0.5], [5.5, 'B5', 0.5], [6, 'A5', 1.5, 114, 'slide'],
      [8, 'B5', 0.5], [8.5, 'D6', 0.5], [9, 'F#6', 1.0, 118, 'accent'], [10, 'E6', 0.5], [10.5, 'D6', 0.5], [11, 'B5', 1.0],
      [12, 'E6', 2.75, 122, 'hold'],
    ],
  };

  let curBeat = 0;
  let prevVoicing = null;

  for (const sec of sections) {
    const nBars = sec.chords.length;
    stringsTrack.addExpressionArc(curBeat, nBars * 4, Math.round(64 + sec.energy * 32), Math.round(80 + sec.energy * 38), 10);

    if (sec.name === 'preChorus' || sec.name === 'bridge') {
      fx.push({ kind: 'riser', beat: curBeat + (nBars - 2) * 4, durBeats: 8.0, vel: 0.75 });
    }
    if (sec.name === 'chorusA' || sec.name === 'finalChorus' || sec.name === 'intro') {
      fx.push({ kind: 'impact', beat: curBeat, vel: sec.name === 'intro' ? 0.65 : 0.9 });
      drums.push({ kind: 'crash', beat: curBeat, vel: 0.92, pan: 0.22 });
      rhythmEvents.push({ beat: curBeat, kind: 'crash', strength: 1.0, section: sec.name });
    }

    sec.chords.forEach((sym, barIdx) => {
      const b0 = curBeat + barIdx * 4;
      const { bass, chord } = voiceLeadChord(sym, sec.tr, 62, prevVoicing);
      prevVoicing = chord;
      const isLast4 = barIdx % 4 === 3;
      const isLast8 = barIdx % 8 === 7;

      // 1. Slap Bass + Punchy Sub-Bass
      if (sec.drumMode === 'halftime') {
        slapBass.addNote(bass, b0, 1.9, 98);
        slapBass.addNote(bass + 7, b0 + 2.0, 1.8, 92);
        subs.push({ beat: b0, pitch: bass, dur: 3.85, vel: 0.72, style: 'reese' });
      } else {
        const bPat = [
          [0, bass, 0.42, 106], [0.75, bass + 12, 0.24, 92], [1.25, bass, 0.42, 98],
          [2.0, bass + 7, 0.42, 96], [2.5, bass + 12, 0.35, 98], [3.25, bass + 10, 0.28, 90], [3.5, bass + 7, 0.42, 96],
        ];
        for (const [o, p, d, v] of bPat) slapBass.addNote(p, b0 + o, d, v);
        for (let b = 0; b < 4; b++) {
          subs.push({ beat: b0 + b, pitch: bass, dur: 0.88, vel: 0.68 * sec.energy, style: 'warm' });
        }
      }

      // 2. Rock Overdrive Power Chords + Funk Clean Guitar Chops
      if (sec.name === 'chorusA' || sec.name === 'finalChorus' || sec.name === 'preChorus' || sec.name === 'outro') {
        for (let s = 0; s < 8; s++) {
          const acc = s === 0 || s === 3 || s === 6;
          const v = acc ? 96 : 74;
          rockGuitar.addNote(bass + 12, b0 + s * 0.5, 0.42, v);
          rockGuitar.addNote(bass + 19, b0 + s * 0.5, 0.42, Math.round(v * 0.92));
        }
      }
      if (sec.name === 'verseA' || sec.name === 'verseB' || sec.name === 'postChorus' || sec.name === 'intro') {
        // Crisp 16th-syncopated Future-Funk guitar stabs
        const stabs = [0, 0.75, 1.5, 2.25, 3.0, 3.5];
        for (const o of stabs) {
          chord.slice(0, 3).forEach((n, idx) => cleanGuitar.addNote(n, b0 + o + idx * 0.01, 0.26, 80));
        }
        rhythmEvents.push({ beat: b0 + 1.5, kind: 'stab', strength: 0.75, section: sec.name });
      }

      // 3. Lush Sidechained Supersaw Chords (with progressive filter opening during Pre-Chorus!)
      if (sec.name === 'preChorus') {
        const cutoff = 1200 + (barIdx / nBars) * 4200;
        chord.forEach((n) => {
          supersaws.push({ beat: b0, pitch: n, dur: 3.85, vel: 0.56, cutoff, attack: 0.03, release: 0.16, detune: 13 });
        });
      } else if (sec.name === 'chorusA' || sec.name === 'finalChorus') {
        const cutoff = sec.name === 'finalChorus' ? 5600 : 4600;
        for (const off of [0, 1.5, 2.5]) {
          const d = off === 1.5 ? 0.95 : 1.4;
          chord.forEach((n) => {
            supersaws.push({ beat: b0 + off, pitch: n, dur: d, vel: 0.64, cutoff, attack: 0.015, release: 0.16, detune: 14 });
          });
        }
      } else if (sec.name === 'bridge') {
        chord.forEach((n) => {
          supersaws.push({ beat: b0, pitch: n, dur: 3.85, vel: 0.45, cutoff: 1900, attack: 0.12, release: 0.28, detune: 11 });
        });
      }

      // 4. Sparkling FM Glass Pluck Counter-Arps (also logged for Hard/Expert chart artistry!)
      if (sec.name === 'chorusA' || sec.name === 'finalChorus' || sec.name === 'postChorus' || sec.name === 'preChorus') {
        const arp = [...chord, chord[0] + 12];
        const steps = sec.name === 'finalChorus' ? 8 : 8;
        for (let s = 0; s < steps; s++) {
          const p = arp[[0, 1, 2, 3, 2, 3, 1, 2][s] % arp.length] + 12;
          plucks.push({ beat: b0 + s * 0.5, pitch: p, dur: 0.34, vel: 0.54 * sec.energy, pan: s % 2 === 0 ? -0.45 : 0.45, bright: 1.15 });
          counterEvents.push({ beat: b0 + s * 0.5, dur: 0.5, pitch: p, vel: 96, section: sec.name, layer: 'counter' });
        }
      }

      // 5. Brass Hits & Strings
      if (sec.name === 'chorusA' || sec.name === 'finalChorus' || sec.name === 'intro') {
        chord.slice(0, 3).forEach((n) => {
          brassTrack.addNote(n, b0, 0.55, 86);
          stringsTrack.addNote(n + 12, b0, 3.85, 72);
        });
      } else if (sec.name === 'bridge') {
        chord.slice(0, 3).forEach((n) => stringsTrack.addNote(n + 12, b0, 3.85, 84));
      }

      // 6. Modern Anime-Rock / Future-Funk Drums
      if (sec.drumMode === 'funk') {
        drums.push({ kind: 'kick', beat: b0, vel: 0.94 });
        drums.push({ kind: 'kick', beat: b0 + 1.5, vel: 0.78 });
        drums.push({ kind: 'kick', beat: b0 + 2.0, vel: 0.88 });
        drums.push({ kind: 'kick', beat: b0 + 2.75, vel: 0.74 });
        drums.push({ kind: 'snare', beat: b0 + 1.0, vel: 0.90 });
        drums.push({ kind: 'snare', beat: b0 + 3.0, vel: 0.94 });
        drums.push({ kind: 'snare', beat: b0 + 1.75, vel: 0.34 });
        for (let s = 0; s < 8; s++) {
          drums.push({ kind: s === 3 || s === 7 ? 'hh_open' : 'hh_closed', beat: b0 + s * 0.5, vel: s % 2 === 0 ? 0.68 : 0.48 });
        }
        rhythmEvents.push({ beat: b0, kind: 'kick', strength: 0.9, section: sec.name });
        rhythmEvents.push({ beat: b0 + 1.0, kind: 'snare', strength: 0.9, section: sec.name });
        rhythmEvents.push({ beat: b0 + 3.0, kind: 'snare', strength: 0.9, section: sec.name });
      } else if (sec.drumMode === 'buildup') {
        for (let b = 0; b < 4; b++) drums.push({ kind: 'kick', beat: b0 + b, vel: 0.92 });
        if (isLast4 && barIdx >= 4) {
          for (let s = 0; s < 16; s++) {
            drums.push({ kind: 'snare', beat: b0 + s * 0.25, vel: 0.42 + (s / 16) * 0.56 });
          }
          rhythmEvents.push({ beat: b0 + 2.0, kind: 'fill', strength: 1.0, section: sec.name });
        } else {
          for (let s = 0; s < 8; s++) {
            drums.push({ kind: 'snare', beat: b0 + s * 0.5, vel: 0.52 + (s / 8) * 0.36 });
          }
        }
      } else if (sec.drumMode === 'animeRock' || sec.drumMode === 'outro') {
        // Driving 4-on-floor + double-kick anime rock energy
        for (let b = 0; b < 4; b++) {
          drums.push({ kind: 'kick', beat: b0 + b, vel: 0.98 });
          drums.push({ kind: 'hh_open', beat: b0 + b + 0.5, vel: 0.66 });
        }
        drums.push({ kind: 'kick', beat: b0 + 2.5, vel: 0.84 });
        drums.push({ kind: 'snare', beat: b0 + 1.0, vel: 0.96 });
        drums.push({ kind: 'snare', beat: b0 + 3.0, vel: 0.98 });
        if (sec.drumMode === 'animeRock' && barIdx % 2 === 1) {
          drums.push({ kind: 'snare', beat: b0 + 3.5, vel: 0.72 });
        }
        rhythmEvents.push({ beat: b0, kind: 'kick', strength: 1.0, section: sec.name });
        rhythmEvents.push({ beat: b0 + 1.0, kind: 'snare', strength: 0.95, section: sec.name });
        rhythmEvents.push({ beat: b0 + 3.0, kind: 'snare', strength: 0.95, section: sec.name });
      } else if (sec.drumMode === 'halftime') {
        drums.push({ kind: 'kick', beat: b0, vel: 0.92 });
        drums.push({ kind: 'snare', beat: b0 + 2.0, vel: 0.88 });
        drums.push({ kind: 'kick', beat: b0 + 3.5, vel: 0.78 });
        for (let s = 0; s < 8; s++) {
          drums.push({ kind: 'hh_closed', beat: b0 + s * 0.5, vel: s % 2 === 0 ? 0.54 : 0.34 });
        }
        rhythmEvents.push({ beat: b0, kind: 'kick', strength: 0.85, section: sec.name });
        rhythmEvents.push({ beat: b0 + 2.0, kind: 'snare', strength: 0.9, section: sec.name });
      }

      if (isLast8 && sec.drumMode !== 'buildup' && sec.drumMode !== 'outro') {
        drums.push({ kind: 'tom_hi', beat: b0 + 2.5, vel: 0.84 });
        drums.push({ kind: 'tom_hi', beat: b0 + 2.75, vel: 0.86 });
        drums.push({ kind: 'tom_mid', beat: b0 + 3.0, vel: 0.88 });
        drums.push({ kind: 'tom_mid', beat: b0 + 3.25, vel: 0.90 });
        drums.push({ kind: 'tom_lo', beat: b0 + 3.5, vel: 0.94 });
        drums.push({ kind: 'snare', beat: b0 + 3.75, vel: 0.98 });
        rhythmEvents.push({ beat: b0 + 2.5, kind: 'fill', strength: 0.96, section: sec.name });
      }
    });

    const melKey = sec.name === 'finalChorus' ? 'chorusA' : sec.name;
    const targetTrack = sec.name === 'bridge' ? violinTrack : leadPiano;
    emitMelody(targetTrack, melodyEvents, curBeat, MEL[melKey], {
      transpose: sec.tr,
      velScale: sec.name === 'finalChorus' ? 1.04 : 1.0,
      section: sec.name,
      motif: melKey,
      alsoTrack: sec.name === 'chorusA' || sec.name === 'finalChorus' ? violinTrack : null,
      alsoVelScale: sec.name === 'finalChorus' ? 0.88 : 0.72,
    });

    curBeat += nBars * 4;
  }

  return {
    songId: 'crimson-skyline',
    title: 'Crimson Skyline',
    artist: 'Akane Drive',
    genre: 'Anime Rock Fusion',
    tierTag: 'HARD',
    bpm,
    biome: 'amber-sunset',
    cover: './covers/crimson-skyline.jpg',
    audioUrl: './audio/crimson-skyline.mp3',
    totalBeats: curBeat,
    previewRatio: 0.36,
    isHybridStudio: true,
    stems: [
      {
        name: 'lead_keys',
        midiBuffer: encodeMidiFile([tempo, leadPiano]),
        hpf: 120, lpf: 14500, width: 1.12, gain: 1.06, reverb: 0.28, delay: 0.14,
      },
      {
        name: 'band_rhythm',
        midiBuffer: encodeMidiFile([tempo, rockGuitar, cleanGuitar, slapBass]),
        hpf: 38, lpf: 11000, width: 1.18, gain: 0.92, reverb: 0.14, delay: 0.0,
      },
      {
        name: 'strings_brass',
        midiBuffer: encodeMidiFile([tempo, brassTrack, violinTrack, stringsTrack]),
        hpf: 150, lpf: 13000, width: 1.24, gain: 0.86, reverb: 0.36, delay: 0.10, sidechain: true, sidechainAmt: 0.32,
      },
    ],
    dspSpec: {
      bpm,
      totalBeats: curBeat,
      drumStyle: 'rock',
      drumGain: 0.92,
      padGain: 0.72,
      subGain: 0.74,
      pluckGain: 0.68,
      sidechainDepth: 0.38,
      sidechainRelease: 0.13,
      delayBeats: 0.5,
      reverbRoom: 0.80,
      reverbDamp: 0.36,
      reverbWet: 0.27,
      drums,
      supersaws,
      subs,
      plucks,
      fx,
    },
    melodyEvents,
    counterEvents,
    rhythmEvents,
    levels: { easy: 4, normal: 7, hard: 10, expert: 12 },
    chartProfile: { tier: 'hard', baseDensity: 1.05 },
  };
}

// ============================================================================
// SONG 3 (EXTREME / BOSS TIER): CELESTIAL REQUIEM — 176 BPM (C#m -> D#m, ~114s)
// Symphonic Artcore / Classical Piano-DnB — Virtuoso Piano, Solo Violin, Orchestra, Liquid DnB
// ============================================================================
export function composeCelestialRequiem() {
  const bpm = 176;
  const tempo = makeTempoTrack(bpm);

  const pianoVirtuoso = new MidiTrackBuilder('VirtuosoPiano', 0);
  pianoVirtuoso.setProgram(GM.GRAND_PIANO, 0);
  pianoVirtuoso.setCC(7, 122); pianoVirtuoso.setCC(10, 60);

  const pianoArp = new MidiTrackBuilder('ClassicalPianoArp', 1);
  pianoArp.setProgram(GM.BRIGHT_PIANO, 0);
  pianoArp.setCC(7, 92); pianoArp.setCC(10, 42);

  const celestaTrack = new MidiTrackBuilder('CelestaSparkle', 2);
  celestaTrack.setProgram(GM.CELESTA, 0);
  celestaTrack.setCC(7, 86); celestaTrack.setCC(10, 86);

  const soloViolin = new MidiTrackBuilder('SoloViolin', 3);
  soloViolin.setProgram(GM.SOLO_VIOLIN, 0);
  soloViolin.setCC(7, 112); soloViolin.setCC(10, 72);

  const orchestra = new MidiTrackBuilder('SymphonicStrings', 4);
  orchestra.setProgram(GM.STRINGS_ENSEMBLE, 0);
  orchestra.setCC(7, 94); orchestra.setCC(10, 64);

  const drums = [];
  const supersaws = [];
  const subs = [];
  const plucks = [];
  const fx = [];

  const melodyEvents = [];
  const counterEvents = [];
  const rhythmEvents = [];

  const sections = [
    { name: 'prologue', chords: ['C#m9', 'Amaj7', 'Emaj7', 'Badd9', 'C#m9', 'Amaj7', 'F#m7', 'G#7'], tr: 0, energy: 0.45, drumMode: 'none' },
    { name: 'awakening', chords: ['C#m7', 'Amaj7', 'Badd9', 'G#m7', 'Amaj7', 'F#m7', 'G#7sus4', 'G#7'], tr: 0, energy: 0.72, drumMode: 'halftime' },
    { name: 'verseA', chords: ['C#m7', 'G#m7', 'Amaj7', 'Emaj7', 'F#m7', 'C#m7', 'D#m7b5', 'G#7'], tr: 0, energy: 0.85, drumMode: 'dnb' },
    { name: 'preChorus', chords: ['Amaj7', 'Badd9', 'G#m7', 'C#m7', 'F#m7', 'G#m7', 'Amaj7', 'G#7'], tr: 0, energy: 0.94, drumMode: 'buildup' },
    { name: 'chorusA', chords: ['Amaj9', 'Badd9', 'C#m7', 'G#m7', 'Amaj9', 'Badd9', 'Emaj7', 'G#7'], tr: 0, energy: 1.05, drumMode: 'dnb_climax' },
    { name: 'cadenza', chords: ['C#m7', 'Amaj7', 'F#m7', 'G#7', 'Amaj7', 'F#m7', 'D#m7b5', 'G#7'], tr: 0, energy: 0.92, drumMode: 'dnb' },
    { name: 'verseB', chords: ['Emaj7', 'Badd9', 'C#m7', 'G#m7', 'Amaj7', 'Emaj7', 'F#m7', 'B7'], tr: 0, energy: 0.88, drumMode: 'dnb' },
    { name: 'bridge', chords: ['Amaj7', 'Am6', 'G#m7', 'C#m7', 'F#m7', 'Badd9', 'Emaj7', 'A#7'], tr: 0, energy: 0.62, drumMode: 'halftime' },
    // Climactic +2 semitone modulation to D# Minor (true Boss Finale!)
    { name: 'finalChorus', chords: ['Amaj9', 'Badd9', 'C#m7', 'G#m7', 'Amaj9', 'Badd9', 'Emaj7', 'G#7'], tr: 2, energy: 1.12, drumMode: 'dnb_climax' },
    { name: 'epilogue', chords: ['Amaj9', 'Badd9', 'C#m9', 'C#m9'], tr: 2, energy: 0.42, drumMode: 'none' },
  ];

  // Virtuosic, dramatic, deeply melodic classical-artcore writing
  const MEL = {
    prologue: [
      [0, 'G#5', 1.0, 96, 'hold'], [1, 'E5', 0.5], [1.5, 'C#5', 0.5], [2, 'E5', 1.0], [3, 'G#5', 1.0],
      [4, 'A5', 1.5, 102, 'hold'], [5.5, 'G#5', 0.5], [6, 'E5', 1.0], [7, 'C#5', 1.0],
      [8, 'B5', 1.0, 104, 'accent'], [9, 'G#5', 0.5], [9.5, 'E5', 0.5], [10, 'G#5', 1.5, 100, 'slide'],
      [12, 'F#5', 1.0], [13, 'D#5', 0.5], [13.5, 'F#5', 0.5], [14, 'B5', 1.75, 106, 'hold'],
      [16, 'C#6', 0.5, 108, 'accent'], [16.5, 'B5', 0.5], [17, 'G#5', 0.5], [17.5, 'E5', 0.5], [18, 'G#5', 1.0], [19, 'C#6', 1.0],
      [20, 'E6', 1.0, 112, 'hold'], [21, 'C#6', 0.5], [21.5, 'A5', 0.5], [22, 'B5', 1.0], [23, 'A5', 1.0],
      [24, 'A5', 0.5], [24.5, 'F#5', 0.5], [25, 'C#5', 0.5], [25.5, 'F#5', 0.5], [26, 'A5', 1.0], [27, 'B5', 1.0],
      [28, 'G#5', 0.5, 110, 'accent'], [28.5, 'B#5', 0.5], [29, 'D#6', 0.5], [29.5, 'F#6', 0.5], [30, 'G#6', 1.75, 116, 'slide'],
    ],
    awakening: [
      [0, 'E6', 0.5, 112, 'accent'], [0.5, 'C#6', 0.5], [1, 'G#5', 0.5], [1.5, 'C#6', 0.5], [2, 'E6', 1.0], [3, 'D#6', 1.0],
      [4, 'C#6', 0.5], [4.5, 'A5', 0.5], [5, 'E5', 0.5], [5.5, 'A5', 0.5], [6, 'C#6', 1.5, 112, 'hold'],
      [8, 'D#6', 0.5, 114, 'accent'], [8.5, 'B5', 0.5], [9, 'F#5', 0.5], [9.5, 'B5', 0.5], [10, 'D#6', 1.0], [11, 'E6', 1.0],
      [12, 'D#6', 0.5], [12.5, 'B5', 0.5], [13, 'G#5', 0.5], [13.5, 'B5', 0.5], [14, 'D#6', 1.5, 114, 'slide'],
      [16, 'E6', 0.5, 116, 'accent'], [16.5, 'C#6', 0.5], [17, 'A5', 0.5], [17.5, 'C#6', 0.5], [18, 'E6', 0.5], [18.5, 'F#6', 0.5], [19, 'E6', 1.0],
      [20, 'C#6', 0.5], [20.5, 'A5', 0.5], [21, 'F#5', 0.5], [21.5, 'A5', 0.5], [22, 'C#6', 1.0], [23, 'D#6', 1.0],
      [24, 'C#6', 0.5, 116, 'accent'], [24.5, 'G#5', 0.5], [25, 'C#6', 0.5], [25.5, 'D#6', 0.5], [26, 'E6', 1.0], [27, 'D#6', 1.0],
      [28, 'B#5', 0.5, 118, 'accent'], [28.5, 'D#6', 0.5], [29, 'G#6', 0.5], [29.5, 'F#6', 0.5], [30, 'D#6', 1.5, 118, 'hold'],
    ],
    verseA: [
      [0, 'G#5', 0.5, 114, 'accent'], [0.5, 'C#6', 0.5], [1, 'E6', 0.5], [1.5, 'D#6', 0.5], [2, 'C#6', 0.5], [2.5, 'B5', 0.5], [3, 'G#5', 1.0],
      [4, 'B5', 0.5], [4.5, 'D#6', 0.5], [5, 'G#6', 1.0, 118, 'hold'], [6, 'F#6', 0.5], [6.5, 'E6', 0.5], [7, 'D#6', 1.0],
      [8, 'C#6', 0.5, 116, 'accent'], [8.5, 'E6', 0.5], [9, 'A6', 0.5], [9.5, 'G#6', 0.5], [10, 'E6', 1.25, 116, 'slide'], [11.5, 'C#6', 0.5],
      [12, 'B5', 0.5], [12.5, 'E6', 0.5], [13, 'G#6', 0.5], [13.5, 'F#6', 0.5], [14, 'E6', 1.5, 114, 'hold'],
      [16, 'F#6', 0.5, 118, 'accent'], [16.5, 'E6', 0.5], [17, 'C#6', 0.5], [17.5, 'A5', 0.5], [18, 'C#6', 0.5], [18.5, 'E6', 0.5], [19, 'F#6', 1.0],
      [20, 'E6', 0.5], [20.5, 'C#6', 0.5], [21, 'G#5', 0.5], [21.5, 'C#6', 0.5], [22, 'E6', 1.5, 116, 'slide'],
      [24, 'F#6', 0.5, 118, 'accent'], [24.5, 'D#6', 0.5], [25, 'C6', 0.5], [25.5, 'A5', 0.5], [26, 'D#6', 1.0], [27, 'F#6', 1.0],
      [28, 'G#6', 0.5, 120, 'accent'], [28.5, 'F#6', 0.5], [29, 'D#6', 0.5], [29.5, 'B#5', 0.5], [30, 'G#5', 1.5, 118, 'hold'],
    ],
    preChorus: [
      [0, 'A5', 0.5, 118, 'accent'], [0.5, 'C#6', 0.5], [1, 'E6', 0.5], [1.5, 'A6', 0.5], [2, 'G#6', 0.5], [2.5, 'E6', 0.5], [3, 'C#6', 1.0],
      [4, 'B5', 0.5], [4.5, 'D#6', 0.5], [5, 'F#6', 0.5], [5.5, 'B6', 0.5], [6, 'A6', 1.0, 120, 'hold'], [7, 'F#6', 1.0],
      [8, 'G#6', 0.5, 120, 'accent'], [8.5, 'F#6', 0.5], [9, 'D#6', 0.5], [9.5, 'B5', 0.5], [10, 'D#6', 1.5, 118, 'slide'],
      [12, 'E6', 0.5], [12.5, 'G#6', 0.5], [13, 'C#7', 1.0, 122, 'hold'], [14, 'B6', 0.5], [14.5, 'G#6', 0.5], [15, 'E6', 1.0],
      [16, 'F#6', 0.5, 120, 'accent'], [16.5, 'C#6', 0.5], [17, 'A5', 0.5], [17.5, 'C#6', 0.5], [18, 'F#6', 0.5], [18.5, 'A6', 0.5], [19, 'C#7', 1.0],
      [20, 'B6', 0.5], [20.5, 'G#6', 0.5], [21, 'D#6', 0.5], [21.5, 'G#6', 0.5], [22, 'B6', 1.0], [23, 'G#6', 1.0],
      [24, 'A6', 0.5, 122, 'accent'], [24.5, 'E6', 0.5], [25, 'C#6', 0.5], [25.5, 'E6', 0.5], [26, 'A6', 0.5], [26.5, 'B6', 0.5], [27, 'C#7', 1.0],
      [28, 'B#6', 0.25, 124, 'accent'], [28.25, 'C#7', 0.25], [28.5, 'B#6', 0.25], [28.75, 'G#6', 0.25], [29, 'D#6', 0.5], [29.5, 'G#6', 0.5], [30, 'B#6', 1.5, 124, 'slide'],
    ],
    chorusA: [
      [0, 'C#7', 0.5, 124, 'accent'], [0.5, 'B6', 0.5], [1, 'A6', 0.5], [1.5, 'G#6', 0.5], [2, 'E6', 0.5], [2.5, 'F#6', 0.5], [3, 'G#6', 1.0, 120, 'hold'],
      [4, 'B6', 0.5, 124, 'accent'], [4.5, 'A6', 0.5], [5, 'F#6', 0.5], [5.5, 'D#6', 0.5], [6, 'F#6', 0.5], [6.5, 'G#6', 0.5], [7, 'A6', 1.0],
      [8, 'G#6', 0.5, 124, 'accent'], [8.5, 'C#7', 0.5], [9, 'B6', 0.5], [9.5, 'G#6', 0.5], [10, 'E6', 1.5, 122, 'slide'], [11.5, 'F#6', 0.5],
      [12, 'G#6', 0.5], [12.5, 'B6', 0.5], [13, 'D#7', 1.0, 124, 'hold'], [14, 'C#7', 0.5], [14.5, 'B6', 0.5], [15, 'G#6', 1.0],
      [16, 'A6', 0.5, 122, 'accent'], [16.5, 'G#6', 0.5], [17, 'E6', 0.5], [17.5, 'C#6', 0.5], [18, 'E6', 0.5], [18.5, 'G#6', 0.5], [19, 'A6', 1.0],
      [20, 'B6', 0.5, 124, 'accent'], [20.5, 'A6', 0.5], [21, 'F#6', 0.5], [21.5, 'D#6', 0.5], [22, 'B5', 1.5, 120, 'slide'],
      [24, 'E6', 0.5, 124, 'accent'], [24.5, 'G#6', 0.5], [25, 'B6', 0.5], [25.5, 'E7', 0.5], [26, 'D#7', 0.5], [26.5, 'C#7', 0.5], [27, 'B6', 1.0],
      [28, 'B#6', 0.5, 124, 'accent'], [28.5, 'G#6', 0.5], [29, 'D#6', 0.5], [29.5, 'G#6', 0.5], [30, 'C#7', 1.5, 124, 'hold'],
    ],
    cadenza: [
      // Sparkling Baroque/Chopin-inspired piano virtuoso streams!
      [0, 'C#6', 0.25, 118, 'accent'], [0.25, 'E6', 0.25], [0.5, 'G#6', 0.25], [0.75, 'C#7', 0.25], [1, 'B6', 0.5], [1.5, 'G#6', 0.5], [2, 'E6', 0.5], [2.5, 'C#6', 0.5], [3, 'G#5', 1.0],
      [4, 'A5', 0.25, 118, 'accent'], [4.25, 'C#6', 0.25], [4.5, 'E6', 0.25], [4.75, 'A6', 0.25], [5, 'G#6', 0.5], [5.5, 'E6', 0.5], [6, 'C#6', 1.5, 116, 'hold'],
      [8, 'F#5', 0.25, 118, 'accent'], [8.25, 'A5', 0.25], [8.5, 'C#6', 0.25], [8.75, 'F#6', 0.25], [9, 'E6', 0.5], [9.5, 'C#6', 0.5], [10, 'A5', 1.5, 116, 'slide'],
      [12, 'G#5', 0.25, 120, 'accent'], [12.25, 'B#5', 0.25], [12.5, 'D#6', 0.25], [12.75, 'G#6', 0.25], [13, 'F#6', 0.5], [13.5, 'D#6', 0.5], [14, 'B#5', 1.5, 118, 'hold'],
      [16, 'A6', 0.5, 120, 'accent'], [16.5, 'E6', 0.5], [17, 'C#6', 0.5], [17.5, 'E6', 0.5], [18, 'A6', 0.25], [18.25, 'G#6', 0.25], [18.5, 'F#6', 0.25], [18.75, 'E6', 0.25], [19, 'C#6', 1.0],
      [20, 'F#6', 0.5], [20.5, 'C#6', 0.5], [21, 'A5', 0.5], [21.5, 'C#6', 0.5], [22, 'F#6', 1.5, 118, 'slide'],
      [24, 'D#6', 0.5, 120, 'accent'], [24.5, 'F#6', 0.5], [25, 'A6', 0.5], [25.5, 'C7', 0.5], [26, 'A6', 1.0], [27, 'F#6', 1.0],
      [28, 'G#6', 0.25, 122, 'accent'], [28.25, 'F#6', 0.25], [28.5, 'D#6', 0.25], [28.75, 'B#5', 0.25], [29, 'D#6', 0.5], [29.5, 'G#6', 0.5], [30, 'C#7', 1.5, 124, 'hold'],
    ],
    verseB: [
      [0, 'G#6', 0.5, 116, 'accent'], [0.5, 'E6', 0.5], [1, 'B5', 0.5], [1.5, 'E6', 0.5], [2, 'F#6', 0.5], [2.5, 'G#6', 0.5], [3, 'B6', 1.0],
      [4, 'A6', 0.5], [4.5, 'F#6', 0.5], [5, 'D#6', 0.5], [5.5, 'F#6', 0.5], [6, 'B6', 1.5, 118, 'hold'],
      [8, 'G#6', 0.5, 118, 'accent'], [8.5, 'E6', 0.5], [9, 'C#6', 0.5], [9.5, 'E6', 0.5], [10, 'G#6', 1.5, 118, 'slide'],
      [12, 'F#6', 0.5], [12.5, 'D#6', 0.5], [13, 'B5', 0.5], [13.5, 'D#6', 0.5], [14, 'G#6', 1.5, 116, 'hold'],
      [16, 'E6', 0.5, 118, 'accent'], [16.5, 'C#6', 0.5], [17, 'A5', 0.5], [17.5, 'C#6', 0.5], [18, 'E6', 0.5], [18.5, 'F#6', 0.5], [19, 'A6', 1.0],
      [20, 'G#6', 0.5], [20.5, 'E6', 0.5], [21, 'B5', 0.5], [21.5, 'E6', 0.5], [22, 'G#6', 1.5, 118, 'slide'],
      [24, 'F#6', 0.5, 120, 'accent'], [24.5, 'E6', 0.5], [25, 'C#6', 0.5], [25.5, 'A5', 0.5], [26, 'C#6', 1.0], [27, 'E6', 1.0],
      [28, 'D#6', 0.5, 120, 'accent'], [28.5, 'F#6', 0.5], [29, 'B6', 1.0], [30, 'A6', 1.5, 120, 'hold'],
    ],
    bridge: [
      // Heart-wrenching Solo Violin Requiem over dramatic orchestral shift into A#7 -> D#m!
      [0, 'E6', 1.5, 110, 'hold'], [1.5, 'F#6', 0.5], [2, 'G#6', 1.5, 114, 'slide'], [3.5, 'E6', 0.5],
      [4, 'G6', 1.5, 118, 'hold'], [5.5, 'F#6', 0.5], [6, 'E6', 1.0], [7, 'C6', 1.0],
      [8, 'B5', 1.0, 112, 'accent'], [9, 'D#6', 0.5], [9.5, 'F#6', 0.5], [10, 'G#6', 1.5, 116, 'hold'],
      [12, 'E6', 0.5], [12.5, 'G#6', 0.5], [13, 'C#7', 1.5, 120, 'slide'], [14.5, 'B6', 0.5], [15, 'G#6', 1.0],
      [16, 'A6', 1.0, 116, 'hold'], [17, 'F#6', 0.5], [17.5, 'C#6', 0.5], [18, 'E6', 1.0], [19, 'F#6', 1.0],
      [20, 'D#6', 0.5], [20.5, 'F#6', 0.5], [21, 'B6', 1.5, 120, 'hold'], [22.5, 'A6', 0.5], [23, 'F#6', 1.0],
      [24, 'G#6', 1.0, 118, 'accent'], [25, 'B6', 0.5], [25.5, 'E7', 0.5], [26, 'D#7', 1.0], [27, 'B6', 1.0],
      [28, 'A#6', 0.5, 122, 'accent'], [28.5, 'C##7', 0.5], [29, 'E#7', 0.5], [29.5, 'G#7', 0.5], [30, 'E#7', 1.75, 124, 'slide'],
    ],
    epilogue: [
      [0, 'C#7', 0.75, 106], [0.75, 'B6', 0.75], [1.5, 'A6', 1.0], [2.5, 'G#6', 1.5, 102, 'hold'],
      [4, 'B6', 0.75, 104], [4.75, 'A6', 0.75], [5.5, 'F#6', 1.0], [6.5, 'D#6', 1.5, 100, 'hold'],
      [8, 'G#6', 0.5, 102], [8.5, 'E6', 0.5], [9, 'C#6', 1.5, 104, 'slide'], [11, 'G#5', 1.0],
      [12, 'C#6', 3.5, 108, 'hold'],
    ],
  };

  // Fix accidental C##7 -> D7 / E#7 -> F7 helper inline cleanly
  MEL.bridge[MEL.bridge.length - 4][1] = 'D7';
  MEL.bridge[MEL.bridge.length - 3][1] = 'F7';
  MEL.bridge[MEL.bridge.length - 1][1] = 'F7';

  let curBeat = 0;
  let prevVoicing = null;

  for (const sec of sections) {
    const nBars = sec.chords.length;
    orchestra.addExpressionArc(curBeat, nBars * 4, Math.round(62 + sec.energy * 34), Math.round(78 + sec.energy * 38), 12);

    if (sec.name === 'preChorus' || sec.name === 'bridge' || sec.name === 'awakening') {
      fx.push({ kind: 'riser', beat: curBeat + (nBars - 2) * 4, durBeats: 8.0, vel: 0.82 });
    }
    if (sec.name === 'chorusA' || sec.name === 'finalChorus' || sec.name === 'cadenza') {
      fx.push({ kind: 'impact', beat: curBeat, vel: 0.95 });
      drums.push({ kind: 'crash', beat: curBeat, vel: 0.96, pan: 0.18 });
      rhythmEvents.push({ beat: curBeat, kind: 'crash', strength: 1.0, section: sec.name });
    }

    sec.chords.forEach((sym, barIdx) => {
      const b0 = curBeat + barIdx * 4;
      const { bass, chord } = voiceLeadChord(sym, sec.tr, 61, prevVoicing);
      prevVoicing = chord;
      const isLast4 = barIdx % 4 === 3;
      const isLast8 = barIdx % 8 === 7;

      // 1. Classical Broken-Chord Piano Arpeggios (with real pedal changes!)
      pianoArp.setSustain(false, Math.max(0, b0 - 0.04));
      pianoArp.setSustain(true, b0 + 0.04);
      const arpSeq = [bass + 12, chord[0], chord[1], chord[2] ?? chord[0] + 12, chord[chord.length - 1], chord[2] ?? chord[1], chord[1], chord[0]];
      const arpCount = sec.name === 'prologue' || sec.name === 'epilogue' || sec.name === 'bridge' ? 8 : 8;
      for (let s = 0; s < arpCount; s++) {
        const p = arpSeq[s % arpSeq.length];
        pianoArp.addNote(p, b0 + s * 0.5 + humanize(b0 + s * 0.5, s) * 0.006, 0.55, Math.round(66 + sec.energy * 22 + (s % 4 === 0 ? 10 : 0)));
      }

      // 2. Symphonic Strings & Celesta shimmer
      chord.slice(0, 3).forEach((n) => {
        orchestra.addNote(n + 12, b0, 3.9, Math.round(58 + sec.energy * 28));
      });
      if (sec.name === 'prologue' || sec.name === 'epilogue' || sec.name === 'chorusA' || sec.name === 'finalChorus') {
        for (let s = 0; s < 4; s++) {
          const p = chord[s % chord.length] + 24;
          celestaTrack.addNote(p, b0 + s * 1.0, 0.85, 76);
        }
      }

      // 3. Deep Reese Bass & Clean Sub
      if (sec.name !== 'prologue' && sec.name !== 'epilogue') {
        subs.push({
          beat: b0,
          pitch: bass,
          dur: 3.85,
          vel: 0.74 * Math.min(1.0, sec.energy),
          style: sec.name === 'chorusA' || sec.name === 'finalChorus' || sec.name === 'bridge' ? 'reese' : 'warm',
        });
      } else {
        subs.push({ beat: b0, pitch: bass, dur: 3.85, vel: 0.42, style: 'warm' });
      }

      // 4. Sidechained Atmospheric Supersaws
      if (sec.name === 'preChorus') {
        const cutoff = 1100 + (barIdx / nBars) * 4800;
        chord.forEach((n) => supersaws.push({ beat: b0, pitch: n, dur: 3.85, vel: 0.54, cutoff, attack: 0.04, release: 0.2, detune: 14 }));
      } else if (sec.name === 'chorusA' || sec.name === 'finalChorus') {
        const cutoff = sec.name === 'finalChorus' ? 6000 : 4900;
        chord.forEach((n) => supersaws.push({ beat: b0, pitch: n, dur: 3.85, vel: 0.62, cutoff, attack: 0.02, release: 0.2, detune: 15 }));
      }

      // 5. Crystalline Artcore FM Plucks (feeds Expert high-speed streams!)
      if (sec.name !== 'prologue' && sec.name !== 'epilogue' && sec.name !== 'bridge') {
        const up = [...chord, chord[0] + 12];
        for (let s = 0; s < 8; s++) {
          const p = up[[0, 1, 2, 3, 4, 3, 2, 1][s] % up.length] + 12;
          plucks.push({ beat: b0 + s * 0.5, pitch: p, dur: 0.26, vel: 0.52 * Math.min(1, sec.energy), pan: (s % 4 - 1.5) * 0.32, bright: 1.25 });
          counterEvents.push({ beat: b0 + s * 0.5, dur: 0.5, pitch: p, vel: 102, section: sec.name, layer: 'counter' });
        }
      }

      // 6. Liquid Drum & Bass Breakbeats (176 BPM!)
      if (sec.drumMode === 'halftime') {
        drums.push({ kind: 'kick', beat: b0, vel: 0.94 });
        drums.push({ kind: 'snare', beat: b0 + 2.0, vel: 0.90 });
        drums.push({ kind: 'kick', beat: b0 + 3.25, vel: 0.72 });
        for (let s = 0; s < 8; s++) {
          drums.push({ kind: 'hh_closed', beat: b0 + s * 0.5, vel: s % 2 === 0 ? 0.54 : 0.34 });
        }
        rhythmEvents.push({ beat: b0, kind: 'kick', strength: 0.85, section: sec.name });
        rhythmEvents.push({ beat: b0 + 2.0, kind: 'snare', strength: 0.9, section: sec.name });
      } else if (sec.drumMode === 'dnb' || sec.drumMode === 'dnb_climax') {
        // Authentic 176 BPM Liquid DnB two-step breakbeat!
        const hi = sec.drumMode === 'dnb_climax' ? 1.05 : 0.95;
        drums.push({ kind: 'kick', beat: b0, vel: 0.98 * hi });
        drums.push({ kind: 'snare', beat: b0 + 1.0, vel: 0.96 * hi });
        drums.push({ kind: 'snare', beat: b0 + 1.75, vel: 0.38 }); // crisp DnB ghost snare
        drums.push({ kind: 'snare', beat: b0 + 2.25, vel: 0.34 }); // ghost
        drums.push({ kind: 'kick', beat: b0 + 2.5, vel: 0.92 * hi });
        drums.push({ kind: 'snare', beat: b0 + 3.0, vel: 0.98 * hi });
        drums.push({ kind: 'snare', beat: b0 + 3.75, vel: 0.40 }); // ghost pickup
        for (let s = 0; s < 8; s++) {
          drums.push({ kind: s === 6 ? 'hh_open' : 'hh_closed', beat: b0 + s * 0.5, vel: s % 2 === 0 ? 0.72 : 0.50 });
          drums.push({ kind: 'shaker', beat: b0 + s * 0.5 + 0.25, vel: 0.34 });
        }
        rhythmEvents.push({ beat: b0, kind: 'kick', strength: 1.0, section: sec.name });
        rhythmEvents.push({ beat: b0 + 1.0, kind: 'snare', strength: 0.95, section: sec.name });
        rhythmEvents.push({ beat: b0 + 2.5, kind: 'kick', strength: 0.92, section: sec.name });
        rhythmEvents.push({ beat: b0 + 3.0, kind: 'snare', strength: 0.98, section: sec.name });
      } else if (sec.drumMode === 'buildup') {
        for (let b = 0; b < 4; b++) drums.push({ kind: 'kick', beat: b0 + b, vel: 0.94 });
        const step = isLast4 && barIdx >= 4 ? 0.25 : 0.5;
        for (let t = 0; t < 4; t += step) {
          drums.push({ kind: 'snare', beat: b0 + t, vel: 0.45 + (t / 4) * 0.54 });
        }
        if (isLast4) rhythmEvents.push({ beat: b0 + 2.0, kind: 'fill', strength: 1.0, section: sec.name });
      }

      // Blistering DnB/Tom turnaround fills at phrase endings
      if (isLast8 && (sec.drumMode === 'dnb' || sec.drumMode === 'dnb_climax')) {
        drums.push({ kind: 'tom_hi', beat: b0 + 2.5, vel: 0.88 });
        drums.push({ kind: 'snare', beat: b0 + 2.75, vel: 0.90 });
        drums.push({ kind: 'tom_mid', beat: b0 + 3.0, vel: 0.92 });
        drums.push({ kind: 'snare', beat: b0 + 3.25, vel: 0.94 });
        drums.push({ kind: 'tom_lo', beat: b0 + 3.5, vel: 0.96 });
        drums.push({ kind: 'snare', beat: b0 + 3.75, vel: 1.0 });
        rhythmEvents.push({ beat: b0 + 2.5, kind: 'fill', strength: 1.0, section: sec.name });
      }
    });

    const melKey = sec.name === 'finalChorus' ? 'chorusA' : sec.name;
    const isViolinSolo = sec.name === 'bridge';
    emitMelody(isViolinSolo ? soloViolin : pianoVirtuoso, melodyEvents, curBeat, MEL[melKey], {
      transpose: sec.tr,
      velScale: sec.name === 'finalChorus' ? 1.04 : sec.name === 'prologue' || sec.name === 'epilogue' ? 0.9 : 1.0,
      section: sec.name,
      motif: melKey,
      alsoTrack: sec.name === 'chorusA' || sec.name === 'finalChorus' ? soloViolin : null,
      alsoVelScale: sec.name === 'finalChorus' ? 0.92 : 0.78,
    });

    curBeat += nBars * 4;
  }

  return {
    songId: 'celestial-requiem',
    title: 'Celestial Requiem',
    artist: 'Astral Nocturne',
    genre: 'Symphonic Artcore',
    tierTag: 'EXTREME',
    bpm,
    biome: 'starlight-twilight',
    cover: './covers/celestial-requiem.jpg',
    audioUrl: './audio/celestial-requiem.mp3',
    totalBeats: curBeat,
    previewRatio: 0.42,
    isHybridStudio: true,
    stems: [
      {
        name: 'piano',
        midiBuffer: encodeMidiFile([tempo, pianoVirtuoso, pianoArp, celestaTrack]),
        hpf: 80, lpf: 14800, width: 1.14, gain: 1.08, reverb: 0.34, delay: 0.14,
      },
      {
        name: 'orchestra',
        midiBuffer: encodeMidiFile([tempo, soloViolin, orchestra]),
        hpf: 135, lpf: 13500, width: 1.26, gain: 0.94, reverb: 0.46, delay: 0.10, sidechain: true, sidechainAmt: 0.34,
      },
    ],
    dspSpec: {
      bpm,
      totalBeats: curBeat,
      drumStyle: 'dnb',
      drumGain: 0.94,
      padGain: 0.68,
      subGain: 0.76,
      pluckGain: 0.68,
      sidechainDepth: 0.36,
      sidechainRelease: 0.11,
      delayBeats: 0.75,
      reverbRoom: 0.84,
      reverbDamp: 0.34,
      reverbWet: 0.30,
      drums,
      supersaws,
      subs,
      plucks,
      fx,
    },
    melodyEvents,
    counterEvents,
    rhythmEvents,
    levels: { easy: 6, normal: 9, hard: 13, expert: 15 },
    chartProfile: { tier: 'extreme', baseDensity: 1.22 },
  };
}

export function createNewStudioSongs() {
  return [
    composeKomorebiPromenade(),
    composeCrimsonSkyline(),
    composeCelestialRequiem(),
  ];
}
