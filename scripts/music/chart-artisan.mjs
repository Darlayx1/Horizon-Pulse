/**
 * Horizon Pulse — Human-Artistry 4-Difficulty Chart Engine (Easy / Normal / Hard / Expert).
 *
 * Designs charts with the craft and musical intuition of a human rhythm-game charter:
 * - Contour & Phrase-Aware Lane Choreography (smooth staircases, hand alternation, anti-jack runs)
 * - Motif Mirroring (Final Chorus mirrors Chorus A left<->right for thrilling payoff!)
 * - Hand Independence in Hard/Expert (Hold on one hand while tapping syncopated accents on the other)
 * - Expressive 2-point & 3-point S-curve Slides reserved strictly for glides, risers & melodic sweeps
 * - Purposeful Cyan Special Accents (`special: true`) locked to crashes, snare peaks & phrase climaxes
 * - Strict Ergonomic Invariants: zero lane overlap, max 2 simultaneous fingers (mobile thumb + DFJK friendly)
 */

const DIFF_LABELS = {
  easy: 'Easy',
  normal: 'Normal',
  hard: 'Hard',
  expert: 'Expert',
};

const DIFF_CONFIG = {
  easy: {
    minGap: 0.95,
    useCounter: false,
    allowHoldCounterTap: false,
    allow3PtSlide: false,
    slideCooldown: 12.0,
    doubleCooldown: 12.0,
    allowChorusDoubles: false,
    specialRate: 0.08,
    maxJump: 1,
    holdMinDur: 1.4,
    fillStream: false,
  },
  normal: {
    minGap: 0.5,
    useCounter: false,
    allowHoldCounterTap: false,
    allow3PtSlide: false,
    slideCooldown: 8.5,
    doubleCooldown: 6.5,
    allowChorusDoubles: true,
    specialRate: 0.14,
    maxJump: 2,
    holdMinDur: 1.2,
    fillStream: false,
  },
  hard: {
    minGap: 0.25,
    useCounter: true,
    counterSections: new Set(['chorusA', 'finalChorus', 'cadenza', 'postChorus']),
    allowHoldCounterTap: true,
    allow3PtSlide: true,
    slideCooldown: 5.5,
    doubleCooldown: 3.5,
    allowChorusDoubles: true,
    specialRate: 0.2,
    maxJump: 3,
    holdMinDur: 1.0,
    fillStream: true,
  },
  expert: {
    minGap: 0.25,
    useCounter: true,
    counterSections: new Set(['intro', 'awakening', 'preChorus', 'chorusA', 'finalChorus', 'cadenza', 'postChorus', 'verseB']),
    allowHoldCounterTap: true,
    allow3PtSlide: true,
    slideCooldown: 4.5,
    doubleCooldown: 2.0,
    allowChorusDoubles: true,
    specialRate: 0.26,
    maxJump: 3,
    holdMinDur: 0.95,
    fillStream: true,
  },
};

function clampLane(l) {
  return Math.max(0, Math.min(3, Math.round(l)));
}

function mirrorLane(l) {
  return 3 - clampLane(l);
}

/**
 * Generates an artistic, ergonomically validated 4-lane chart for a specific difficulty.
 */
export function buildArtisticChart({
  songId,
  title,
  artist,
  bpm,
  biome,
  cover,
  audioUrl,
  totalBeats,
  melodyEvents,
  counterEvents = [],
  rhythmEvents = [],
  accentLog = [],
  difficulty, // 'easy' | 'normal' | 'hard' | 'expert'
  level,
  chartProfile = { tier: 'normal', baseDensity: 1.0 },
}) {
  const cfg = DIFF_CONFIG[difficulty];
  if (!cfg) throw new Error(`Unknown difficulty: ${difficulty}`);

  const beatMs = 60000 / bpm;
  const offsetMs = 0;
  const durationMs = Math.round((totalBeats + 4) * beatMs);

  // Merge rhythm accents from both new-songs (rhythmEvents) and classic songs (accentLog)
  const accentBeatSet = new Set();
  const crashBeatSet = new Set();
  const fillBeats = [];
  for (const r of rhythmEvents) {
    const q = Math.round(r.beat * 4);
    if (r.strength >= 0.82) accentBeatSet.add(q);
    if (r.kind === 'crash') crashBeatSet.add(q);
    if (r.kind === 'fill') fillBeats.push(r);
  }
  for (const a of accentLog) {
    const q = Math.round(a.beat * 4);
    accentBeatSet.add(q);
    if (a.kind === 'downbeat') crashBeatSet.add(q);
    if (a.kind === 'fill') fillBeats.push({ beat: a.beat, strength: a.strength, kind: 'fill' });
  }

  // Build candidate musical event stream for this difficulty
  const rawPool = [];
  for (const ev of melodyEvents) {
    if (ev.beat < 2) continue; // graceful lead-in before first note
    rawPool.push({
      ...ev,
      layer: 'melody',
      priority: ev.tag === 'accent' || ev.tag === 'slide' || ev.tag === 'hold' ? 3 : 2,
    });
  }

  if (cfg.useCounter && counterEvents.length > 0) {
    for (const cev of counterEvents) {
      if (cev.beat < 2) continue;
      if (cfg.counterSections && !cfg.counterSections.has(cev.section)) continue;
      // In Hard, pick rhythmic off-beat/strong counter accents; in Expert, weave rich streams!
      const frac = Math.round((cev.beat % 1) * 4) / 4;
      if (difficulty === 'hard' && frac !== 0 && frac !== 0.5) continue;
      rawPool.push({
        ...cev,
        tag: 'counter',
        layer: 'counter',
        priority: 1,
      });
    }
  }

  // Synthesize drum-fill staircase bursts in Hard/Expert if melody has breathing room at fills
  if (cfg.fillStream && fillBeats.length > 0) {
    const step = difficulty === 'expert' ? 0.25 : 0.5;
    for (const f of fillBeats) {
      const count = difficulty === 'expert' ? 4 : 2;
      for (let k = 0; k < count; k++) {
        rawPool.push({
          beat: f.beat + k * step,
          dur: step,
          pitch: 72 - k * 3,
          vel: 112,
          tag: k === count - 1 ? 'accent' : 'fill',
          section: f.section ?? 'chorusA',
          layer: 'fill',
          priority: 1.5,
        });
      }
    }
  }

  // Sort strictly by beat then priority
  rawPool.sort((a, b) => a.beat - b.beat || b.priority - a.priority || b.pitch - a.pitch);

  // Adaptive minimum gap scaled cleanly by difficulty & song tier
  let minGap = cfg.minGap;
  if (difficulty === 'easy') {
    minGap = chartProfile.tier === 'easy' ? 1.0 : chartProfile.tier === 'extreme' ? 0.75 : 0.9;
  } else if (difficulty === 'normal') {
    minGap = chartProfile.tier === 'easy' ? 0.5 : 0.5;
  } else if (difficulty === 'hard') {
    minGap = chartProfile.tier === 'easy' ? 0.5 : 0.25;
  } else if (difficulty === 'expert') {
    minGap = 0.25;
  }

  // Filter events with musical intelligence (preserve accents & phrase heads!)
  const events = [];
  for (const ev of rawPool) {
    const prev = events[events.length - 1];
    if (prev) {
      const gap = ev.beat - prev.beat;
      if (gap < 0.04) continue; // duplicate timestamp on same beat
      if (gap < minGap - 0.002) {
        // Keep a fast 16th-note melody turnaround in Expert/Hard even if close
        const allowFastMelody =
          difficulty === 'expert' && ev.layer === 'melody' && gap >= 0.24;
        if (!allowFastMelody) {
          // If the new event is much more important (e.g., strong melody downbeat), replace weak counter
          if (ev.priority > prev.priority + 0.5 && prev.layer !== 'melody') {
            events[events.length - 1] = ev;
          }
          continue;
        }
      }
      // On Easy, thin out dense 8th-note filler in non-chorus sections so it truly feels breezy & relaxing
      if (difficulty === 'easy' && chartProfile.tier === 'easy' && gap < 1.25 && ev.tag === 'normal') {
        const beatInBar = ev.beat % 4;
        const onMainBeat = Math.abs(beatInBar - Math.round(beatInBar)) < 0.05;
        if (!onMainBeat && ev.section !== 'chorusA' && ev.section !== 'finalChorus') {
          continue;
        }
      }
    }
    events.push(ev);
  }

  // Compute pitch contour statistics for musical lane mapping
  const pitches = events.map((e) => e.pitch);
  const minP = Math.min(...pitches);
  const maxP = Math.max(...pitches);
  const pitchSpan = Math.max(1, maxP - minP);

  // Track active holds/slides so we enforce BOTH zero lane overlap AND max 2 simultaneous fingers
  const laneBusyUntil = [0, 0, 0, 0];
  const activeSustains = []; // { startBeat, endBeat, lanes: number[] }
  const timestampUsage = new Map(); // quantizedBeat -> Set<lane>

  function countSustainsAt(beat) {
    let c = 0;
    for (const s of activeSustains) {
      if (beat >= s.startBeat - 0.02 && beat <= s.endBeat + 0.08) c++;
    }
    return c;
  }

  function isLaneBusy(lane, beat) {
    return laneBusyUntil[lane] > beat + 0.015;
  }

  function reserveTimestamp(beat, lane) {
    const q = Math.round(beat * 16);
    if (!timestampUsage.has(q)) timestampUsage.set(q, new Set());
    timestampUsage.get(q).add(lane);
  }

  function countAtTimestamp(beat) {
    const q = Math.round(beat * 16);
    return (timestampUsage.get(q)?.size ?? 0) + countSustainsAt(beat);
  }

  const notes = [];
  let idCounter = 1;
  let prevLane = 1;
  let prevPitch = pitches[0] ?? 64;
  let prevBeat = -4;
  let lastHand = 0; // 0 = left (0,1), 1 = right (2,3)
  let slideCooldownBeat = -16;
  let doubleCooldownBeat = -12;
  let staircaseDir = 1;

  // Motif memory: map (section, relativeBeatIn4Bars) -> lane so chorusA & finalChorus mirror artistically!
  const chorusMotifLanes = new Map();

  function chooseArtisticLane(ev, beat) {
    const relBar = Math.round((beat % 16) * 4);
    const shouldMirrorFinal =
      ev.section === 'finalChorus' &&
      (difficulty === 'hard' || difficulty === 'expert') &&
      chorusMotifLanes.has(relBar);

    let target;
    if (shouldMirrorFinal) {
      target = mirrorLane(chorusMotifLanes.get(relBar));
    } else if (ev.layer === 'fill') {
      // Smooth descending or ascending staircase sweep on drum fills!
      target = clampLane(prevLane + staircaseDir);
      if (target === prevLane) {
        staircaseDir = -staircaseDir;
        target = clampLane(prevLane + staircaseDir);
      }
    } else {
      const norm = (ev.pitch - minP) / pitchSpan;
      target = clampLane(Math.floor(norm * 3.99));
      const pDiff = ev.pitch - prevPitch;
      const dtBeat = beat - prevBeat;

      // Expressive melodic contour following
      if (pDiff >= 2 && target <= prevLane && prevLane < 3) target = prevLane + 1;
      else if (pDiff <= -2 && target >= prevLane && prevLane > 0) target = prevLane - 1;
      else if (pDiff === 0 && dtBeat <= 0.55) {
        // Anti-jack hand alternation on rapid repeated notes in Hard/Expert (smooth trill instead of awkward jack!)
        if (difficulty === 'hard' || difficulty === 'expert') {
          target = prevLane < 2 ? (prevLane === 0 ? 2 : 3) : (prevLane === 3 ? 1 : 0);
        } else {
          // On Easy/Normal, gentle adjacent step or same lane if slow
          target = dtBeat <= 0.35 ? (prevLane < 3 ? prevLane + 1 : prevLane - 1) : prevLane;
        }
      }

      // Limit jump width on Easy/Normal for buttery readability
      if (Math.abs(target - prevLane) > cfg.maxJump) {
        target = clampLane(prevLane + Math.sign(target - prevLane) * cfg.maxJump);
      }

      // On very fast passages (16th-note runs), encourage crisp L<->R hand alternation
      if (dtBeat <= 0.28 && target === prevLane) {
        const nextHand = lastHand === 0 ? 1 : 0;
        target = nextHand === 0 ? (ev.pitch >= prevPitch ? 1 : 0) : (ev.pitch >= prevPitch ? 3 : 2);
      }
    }

    // If lane is busy (active hold/slide), gracefully route to closest free lane
    if (isLaneBusy(target, beat)) {
      const free = [0, 1, 2, 3]
        .filter((l) => !isLaneBusy(l, beat))
        .sort((a, b) => Math.abs(a - target) - Math.abs(b - target));
      if (free.length === 0) return -1;
      target = free[0];
    }

    if (ev.section === 'chorusA' && ev.layer === 'melody') {
      chorusMotifLanes.set(relBar, target);
    }
    return target;
  }

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const next = events[i + 1];
    const beat = Math.round(ev.beat * 16) / 16;
    const nextBeat = next ? next.beat : totalBeats;
    const availGap = nextBeat - beat;

    // Enforce ergonomic max 2 simultaneous active fingers at any beat!
    if (countAtTimestamp(beat) >= 2) continue;

    const lane = chooseArtisticLane(ev, beat);
    if (lane < 0) continue;

    const timeMs = Math.round(beat * beatMs);
    const q4 = Math.round(beat * 4);
    const isStrongSec =
      ev.section === 'chorusA' ||
      ev.section === 'finalChorus' ||
      ev.section === 'bridge' ||
      ev.section === 'cadenza';
    const isCrash = crashBeatSet.has(q4);
    const isAccent = ev.tag === 'accent' || isCrash || accentBeatSet.has(q4);
    const activeSustainsNow = countSustainsAt(beat);

    // 1. Expressive Slide Notes (reserved for glides, phrase sweeps & climaxes!)
    const wantSlide =
      activeSustainsNow === 0 &&
      ev.layer === 'melody' &&
      (ev.tag === 'slide' ||
        (ev.dur >= 1.35 && isStrongSec && beat - slideCooldownBeat >= cfg.slideCooldown)) &&
      availGap >= 1.15;

    if (wantSlide) {
      const slideDurBeats = Math.min(
        Math.max(1.0, Math.round(ev.dur * 2) / 2),
        Math.min(2.5, availGap - 0.25)
      );
      if (slideDurBeats >= 0.75) {
        const nextPitch = next ? next.pitch : ev.pitch + 2;
        const dir = nextPitch >= ev.pitch ? 1 : -1;
        const spanLanes = difficulty === 'easy' ? 1 : difficulty === 'normal' ? 1 : 2;

        let endLane = lane + dir * spanLanes;
        if (endLane < 0 || endLane > 3) endLane = lane - dir * spanLanes;
        endLane = clampLane(endLane);
        if (endLane === lane) endLane = lane < 2 ? lane + 1 : lane - 1;

        const useSCurve =
          cfg.allow3PtSlide &&
          slideDurBeats >= 1.5 &&
          ev.section !== 'verseA' &&
          ev.section !== 'intro';

        const points = [];
        if (useSCurve) {
          const midLane = clampLane(lane + dir);
          const peakLane = midLane === endLane ? (endLane > 1 ? endLane - 1 : endLane + 1) : endLane;
          points.push(
            { timeMs, lane },
            { timeMs: Math.round((beat + slideDurBeats * 0.5) * beatMs), lane: midLane },
            { timeMs: Math.round((beat + slideDurBeats) * beatMs), lane: peakLane }
          );
          endLane = peakLane;
        } else {
          points.push(
            { timeMs, lane },
            { timeMs: Math.round((beat + slideDurBeats) * beatMs), lane: endLane }
          );
        }

        // Verify swept lanes are free
        const minL = Math.min(...points.map((p) => p.lane));
        const maxL = Math.max(...points.map((p) => p.lane));
        let sweepClear = true;
        for (let l = minL; l <= maxL; l++) {
          if (isLaneBusy(l, beat)) sweepClear = false;
        }

        if (sweepClear) {
          const endBeat = beat + slideDurBeats;
          notes.push({
            id: `n${idCounter++}`,
            type: 'slide',
            lane,
            timeMs,
            endTimeMs: points[points.length - 1].timeMs,
            points,
          });
          for (let l = minL; l <= maxL; l++) {
            laneBusyUntil[l] = Math.max(laneBusyUntil[l], endBeat + 0.25);
          }
          activeSustains.push({ startBeat: beat, endBeat, lanes: [lane, endLane] });
          reserveTimestamp(beat, lane);
          slideCooldownBeat = beat;
          prevLane = endLane;
          prevPitch = ev.pitch;
          prevBeat = beat;
          lastHand = endLane < 2 ? 0 : 1;
          continue;
        }
      }
    }

    // 2. Expressive Hold Notes (with optional Hard/Expert opposite-hand counter-taps!)
    const canHold =
      activeSustainsNow === 0 &&
      ev.layer === 'melody' &&
      (ev.tag === 'hold' || ev.dur >= cfg.holdMinDur) &&
      (cfg.allowHoldCounterTap ? ev.dur >= 1.0 : availGap >= 0.85);

    if (canHold) {
      const maxHoldGap = cfg.allowHoldCounterTap ? ev.dur : Math.min(ev.dur, availGap - 0.25);
      const holdBeats = Math.min(3.0, Math.max(0.5, Math.round(maxHoldGap * 4) / 4));
      if (holdBeats >= 0.5) {
        const endBeat = beat + holdBeats;
        const endTimeMs = Math.round(endBeat * beatMs);
        notes.push({
          id: `n${idCounter++}`,
          type: 'hold',
          lane,
          timeMs,
          endTimeMs,
        });
        // Reserve ONLY this hand's lane (and adjacent lane on Easy/Normal so it feels ultra-clean)
        laneBusyUntil[lane] = Math.max(laneBusyUntil[lane], endBeat + 0.25);
        if (!cfg.allowHoldCounterTap) {
          // On Easy/Normal, keep entire highway peaceful during holds
          for (let l = 0; l < 4; l++) {
            laneBusyUntil[l] = Math.max(laneBusyUntil[l], endBeat + 0.22);
          }
        } else {
          // On Hard/Expert, lock the same-hand sibling lane during hold so counter-taps cleanly go to the opposite hand!
          const sibling = lane === 0 ? 1 : lane === 1 ? 0 : lane === 2 ? 3 : 2;
          laneBusyUntil[sibling] = Math.max(laneBusyUntil[sibling], endBeat + 0.12);
        }
        activeSustains.push({ startBeat: beat, endBeat, lanes: [lane] });
        reserveTimestamp(beat, lane);

        // On major Chorus/Climax downbeats, pair the Hold head with a crisp opposite-hand Tap!
        if (
          (isCrash || (isAccent && isStrongSec)) &&
          cfg.allowChorusDoubles &&
          beat - doubleCooldownBeat >= cfg.doubleCooldown &&
          countAtTimestamp(beat) < 2
        ) {
          const oppLanes = lane < 2 ? [3, 2] : [0, 1];
          const pairLane = oppLanes.find((l) => !isLaneBusy(l, beat));
          if (pairLane !== undefined) {
            notes.push({
              id: `n${idCounter++}`,
              type: 'tap',
              lane: pairLane,
              timeMs,
              special: isCrash,
            });
            laneBusyUntil[pairLane] = Math.max(laneBusyUntil[pairLane], beat + 0.24);
            reserveTimestamp(beat, pairLane);
            doubleCooldownBeat = beat;
          }
        }

        prevLane = lane;
        prevPitch = ev.pitch;
        prevBeat = beat;
        lastHand = lane < 2 ? 0 : 1;
        continue;
      }
    }

    // 3. Purposeful Cyan Special Accent vs Golden Tap Note
    const isSpecial =
      isCrash ||
      (ev.tag === 'accent' && isStrongSec && (lane === 0 || lane === 3 || difficulty === 'expert')) ||
      (ev.layer === 'fill' && ev.tag === 'accent');

    notes.push({
      id: `n${idCounter++}`,
      type: 'tap',
      lane,
      timeMs,
      special: Boolean(isSpecial),
    });
    laneBusyUntil[lane] = Math.max(laneBusyUntil[lane], beat + 0.2);
    reserveTimestamp(beat, lane);

    // 4. Musical Simultaneous Double Notes (Horizontal Connector Bar!)
    const wantDouble =
      activeSustainsNow === 0 &&
      countAtTimestamp(beat) < 2 &&
      beat - doubleCooldownBeat >= cfg.doubleCooldown &&
      (isCrash ||
        (cfg.allowChorusDoubles &&
          (isAccent || (difficulty === 'expert' && isStrongSec && Math.abs((beat % 2)) < 0.05))));

    if (wantDouble) {
      // Ergonomic opposite-hand chord (Left 0/1 paired with Right 2/3)
      const oppLanes = lane === 0 ? [3, 2] : lane === 1 ? [3, 2] : lane === 2 ? [0, 1] : [0, 1];
      const pairLane = oppLanes.find((l) => !isLaneBusy(l, beat));
      if (pairLane !== undefined) {
        notes.push({
          id: `n${idCounter++}`,
          type: 'tap',
          lane: pairLane,
          timeMs,
          special: Boolean(isSpecial && isCrash),
        });
        laneBusyUntil[pairLane] = Math.max(laneBusyUntil[pairLane], beat + 0.2);
        reserveTimestamp(beat, pairLane);
        doubleCooldownBeat = beat;
      }
    }

    prevLane = lane;
    prevPitch = ev.pitch;
    prevBeat = beat;
    lastHand = lane < 2 ? 0 : 1;
  }

  // Sort strictly chronologically then left-to-right
  notes.sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);

  // Compute exact totalJudgments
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
    difficulty: DIFF_LABELS[difficulty],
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

export function buildAllFourDifficultyCharts(rawSong) {
  const diffs = ['easy', 'normal', 'hard', 'expert'];
  const charts = {};
  for (const d of diffs) {
    charts[d] = buildArtisticChart({
      ...rawSong,
      difficulty: d,
      level: rawSong.levels[d],
    });
  }
  return charts;
}
