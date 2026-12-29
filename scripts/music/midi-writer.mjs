/**
 * Expressive zero-dependency Standard MIDI File (Format 1) encoder.
 * Supports multi-track arrangements, tempo, program changes, CC (volume, pan, expression,
 * sustain pedal CC64, modulation, reverb, chorus), pitch bend, and 480 PPQ note timing.
 */

export const PPQ = 480;

function writeVarLen(value) {
  let v = Math.max(0, Math.round(value));
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function uint32BE(n) {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function uint16BE(n) {
  return [(n >>> 8) & 0xff, n & 0xff];
}

export class MidiTrackBuilder {
  constructor(name = 'Track', channel = 0) {
    this.name = name;
    this.channel = channel & 0x0f;
    this.events = [];
    this.seq = 0;
  }

  _push(tick, order, bytes) {
    this.events.push({
      tick: Math.max(0, Math.round(tick)),
      order,
      seq: this.seq++,
      bytes,
    });
  }

  setTempo(bpm, beat = 0) {
    const usPerBeat = Math.round(60_000_000 / bpm);
    this._push(beat * PPQ, 0, [
      0xff,
      0x51,
      0x03,
      (usPerBeat >>> 16) & 0xff,
      (usPerBeat >>> 8) & 0xff,
      usPerBeat & 0xff,
    ]);
  }

  setTimeSignature(numerator = 4, denominator = 4, beat = 0) {
    const denomPow = Math.round(Math.log2(denominator));
    this._push(beat * PPQ, 0, [0xff, 0x58, 0x04, numerator, denomPow, 24, 8]);
  }

  setProgram(program, beat = 0) {
    this._push(beat * PPQ, 1, [0xc0 | this.channel, program & 0x7f]);
  }

  setCC(cc, value, beat = 0) {
    this._push(beat * PPQ, 2, [
      0xb0 | this.channel,
      cc & 0x7f,
      Math.max(0, Math.min(127, Math.round(value))),
    ]);
  }

  /** Piano/Keys sustain pedal (CC64) for natural harmonic resonance */
  setSustain(on, beat = 0) {
    this.setCC(64, on ? 127 : 0, beat);
  }

  /** Smooth CC11 Expression ramp for human phrasing & orchestral swells */
  addExpressionArc(startBeat, durBeats, fromVal, toVal, steps = 8) {
    const n = Math.max(2, steps);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const val = fromVal + (toVal - fromVal) * eased;
      this.setCC(11, val, startBeat + durBeats * t);
    }
  }

  /** Pitch bend in semitones (assumes standard ±2 semitone bend range) */
  setPitchBend(semitones, beat = 0) {
    const norm = Math.max(-1, Math.min(1, semitones / 2));
    const val = Math.max(0, Math.min(16383, Math.round(8192 + norm * 8191)));
    const lsb = val & 0x7f;
    const msb = (val >>> 7) & 0x7f;
    this._push(beat * PPQ, 2, [0xe0 | this.channel, lsb, msb]);
  }

  addNote(pitch, startBeat, durBeats, velocity = 90) {
    const p = Math.max(0, Math.min(127, Math.round(pitch)));
    const v = Math.max(1, Math.min(127, Math.round(velocity)));
    const t0 = Math.round(startBeat * PPQ);
    const t1 = Math.max(t0 + 14, Math.round((startBeat + durBeats) * PPQ));
    this._push(t0, 4, [0x90 | this.channel, p, v]);
    this._push(t1, 3, [0x80 | this.channel, p, 0]);
  }

  encode() {
    const nameBytes = Array.from(Buffer.from(this.name, 'ascii'));
    const all = [
      { tick: 0, order: -1, seq: -1, bytes: [0xff, 0x03, nameBytes.length, ...nameBytes] },
      ...this.events,
    ];
    all.sort((a, b) => a.tick - b.tick || a.order - b.order || a.seq - b.seq);

    const data = [];
    let prevTick = 0;
    for (const ev of all) {
      const delta = Math.max(0, ev.tick - prevTick);
      prevTick = ev.tick;
      data.push(...writeVarLen(delta), ...ev.bytes);
    }
    // End of track
    data.push(0x00, 0xff, 0x2f, 0x00);

    return Buffer.from([
      0x4d, 0x54, 0x72, 0x6b, // MTrk
      ...uint32BE(data.length),
      ...data,
    ]);
  }
}

export function encodeMidiFile(tracks) {
  const header = Buffer.from([
    0x4d, 0x54, 0x68, 0x64, // MThd
    ...uint32BE(6),
    ...uint16BE(1), // Format 1 (multi-track)
    ...uint16BE(tracks.length),
    ...uint16BE(PPQ),
  ]);
  return Buffer.concat([header, ...tracks.map((t) => t.encode())]);
}
