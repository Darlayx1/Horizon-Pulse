/**
 * Horizon Pulse — Gemini 4 Helium (`gemini-helium`, Effort: High) Chart Architect.
 *
 * Uses a hybrid Multimodal Audio + STFT Spectral Anchor pipeline:
 * 1. Sends the real song audio inline (`inlineData`) so Gemini hears vocals, grooves,
 *    dynamics, risers, drops, silence breaks, and emotional peaks directly.
 * 2. Attaches a compact STFT beat-anchor blueprint (BPM, offset, sections, strongest onsets
 *    with Bass/Mid/Melody/High salience, pitch height, sustain, glide & crash flags) so
 *    generated beat coordinates lock accurately to the song grid.
 * 3. Calls `gemini-helium` with `thinkingLevel: "high"` and strict JSON schema output.
 * 4. Converts compact beat-indexed notes back to ms timestamps and passes them through
 *    `enforceErgonomicInvariants` (0 overlaps, max 2 active fingers, sorted slide points).
 */

import type { ChartNote, LaneIndex, SlidePoint } from '../types/chart';
import type {
  AiChartGenerationResult,
  AiDifficulty,
  AiTokenUsage,
  DeepAudioFeatures,
  GeminiChartConfig,
  MusicalSectionKind,
  SongSectionSegment,
} from '../types/editor';
import { GEMINI_MODEL_ID, GEMINI_THINKING_LEVEL } from '../storage/geminiConfig';
import { computeAiChartStats, enforceErgonomicInvariants } from './AiChartComposer';
import { prepareAudioForGemini, type PreparedAudioPayload } from './AudioPayloadEncoder';

export const GEMINI_HELIUM_MODEL = GEMINI_MODEL_ID;
export const GEMINI_THINKING_EFFORT = GEMINI_THINKING_LEVEL;
export const GEMINI_MAX_OUTPUT_TOKENS = 65536;
export const GEMINI_GENERATE_ENDPOINT =
  `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_HELIUM_MODEL}:generateContent`;

const DIFFICULTY_GUIDES: Record<AiDifficulty, string> = {
  easy: 'Easy (Lv 1–5): Relaxed, accessible flow. Target ~1.2–1.9 NPS, mostly 1/1 and 1/2 beat grid, max jump 1 lane whenever possible, gentle Holds, occasional simple 2-point Slides, almost no Double Chords (0–2 in chorus climaxes only).',
  normal: 'Normal (Lv 4–8): Musical & balanced. Target ~2.1–3.0 NPS, mostly 1/2 beat with light 1/4 accents in chorus, max jump 2 lanes, warm Holds on sustained notes, flowing 2-point Slides on sweeps, tasteful Doubles on strong downbeats/crashes.',
  hard: 'Hard (Lv 7–11): Energetic & expressive. Target ~3.1–4.4 NPS, rich 1/4 beat phrasing, drum-fill staircases before drops, 2- and 3-point S-curve Slides, intentional Cyan Special accents, Doubles on impacts, light hand independence (Hold + opposite-hand Tap).',
  expert: 'Expert (Lv 10–14): High-craft arcade choreography. Target ~4.4–5.8 NPS, fast 1/4 melodic streams & syncopation, sharp hand alternation, rhythmic trills, mirrored Chorus motifs, sculpted 2–4 point Slides, dramatic Hold+Tap independence, bold Double Chords.',
  master: 'Master (Lv 13–15): Tour-de-force artistry. Target ~5.6–7.4 NPS, intricate 1/4 and selective 1/8 bursts, cross-lane sweeps, tight rhythmic call-and-response, complex yet strictly fair 2-finger ergonomics, thrilling mirrored final chorus.',
};

const VALID_SECTIONS = new Set<MusicalSectionKind>([
  'intro',
  'verse',
  'buildup',
  'chorus',
  'bridge',
  'outro',
]);

export const GEMINI_SYSTEM_INSTRUCTION = `You are a master rhythm-game charter crafting a 4-lane chart for "Horizon Pulse" (mobile 2-thumb touchscreen & desktop DFJK).

Your goal is to design a chart that feels INTELLIGENT, MUSICAL, TIMING-ACCURATE, PLAYABLE, and genuinely ARTISTIC — like a celebrated human charter who deeply listens to the song.

### Lane & Note Vocabulary (4 lanes: 0 = far-left, 1 = mid-left, 2 = mid-right, 3 = far-right)
Use compact beat coordinates relative to the chosen \`bpm\` and \`offsetMs\`: \`timeMs = offsetMs + b * (60000 / bpm)\`.
- \`k: "t"\` (Golden Tap): Primary melodic & rhythmic pulses.
- \`k: "s"\` (Cyan Special/Flick Accent): Reserve purposefully for high-impact accents (snare cracks, cymbal crashes, vocal climax punches, phrase endings). Do NOT spam randomly.
- \`k: "h"\` (Golden Hold, requires \`eb\` end beat > \`b\`): Sustained vocal tones, long synth pads, bass drones, or dramatic breathing phrases. Players must press head AND release precisely at \`eb\`, so end \`eb\` cleanly on a musical beat!
- \`k: "l"\` (Pink Curved Slide, requires \`pts\`: 2 to 4 \`{b, l}\` points strictly ascending in beat): Expressive melodic sweeps, pitch bends, risers, vocal runs, or sweeping arcs across lanes. Keep curves graceful and readable.
- Double Chords (Crossbar Gold): Place exactly 2 notes at the SAME beat \`b\` on DIFFERENT lanes for drops, chorus downbeats, and strong crashes.

### Human-Charter Artistry Rules
1. **Listen & Lock to the Real Music**: Match the actual audio you hear AND align timestamps cleanly to the beat grid (0, 0.25, 0.5, 0.75, or clean triplets 0.333/0.667) guided by the Spectral Anchor Blueprint.
2. **Pitch-Contour Choreography**: Low notes gravitate left (0–1), rising melodies step right (0→1→2→3), descending runs sweep left (3→2→1→0). Create recognizable geometric shapes (waves, arches, zig-zags, staircases, hourglasses).
3. **Ergonomic Hand Flow (CRITICAL)**:
   - Left hand comfortably covers lanes 0–1; right hand covers lanes 2–3.
   - Alternate hands during fast passages to prevent tiring same-lane jacks.
   - NEVER place more than 2 simultaneous active fingers at any moment (a Hold/Slide counts as 1 occupied finger until its end beat!).
   - NEVER overlap two notes on the same lane or cross a Slide across a lane occupied by an active Hold.
   - Give at least ~0.25 beat breathing room after a Hold/Slide ends before hitting that same lane again.
4. **Macro Structure & Contrast**:
   - Build clear contrast across Intro (spacious & evocative) → Verse (grooving & melodic) → Build-up (accelerating tension / staircases / riser slides) → Chorus (memorable hooks, doubles, expressive accents) → Bridge (emotional breathing room, graceful holds) → Final Chorus (mirror key motifs left↔right, lane -> 3 - lane, for an unforgettable payoff) → Outro (clean graceful resolution).
   - Ensure full continuity with no unintended dead gaps while music is playing.
5. **Respect Silence & Breaks**: If the music pauses or drops out, leave a dramatic rest before slamming back in on the downbeat.
6. **Artistic Concept**: Write a concise 1–2 sentence summary in Indonesian inside \`artisticConcept\` explaining the choreography concept you designed for this song.

Return strictly valid JSON matching the provided schema. Sort \`notes\` chronologically by \`b\`, then by \`l\`.`;

export const GEMINI_CHART_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    bpm: {
      type: 'NUMBER',
      description: 'Confirmed song BPM (40..300).',
    },
    offsetMs: {
      type: 'INTEGER',
      description: 'First beat offset in milliseconds.',
    },
    difficulty: {
      type: 'STRING',
      description: 'Difficulty label: Easy, Normal, Hard, Expert, or Master.',
    },
    level: {
      type: 'INTEGER',
      description: 'Numeric difficulty level from 1 to 15.',
    },
    artisticConcept: {
      type: 'STRING',
      description: 'Concise 1-2 sentence Indonesian explanation of the chart artistry.',
    },
    sections: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          startBeat: { type: 'NUMBER' },
          endBeat: { type: 'NUMBER' },
          kind: {
            type: 'STRING',
            enum: ['intro', 'verse', 'buildup', 'chorus', 'bridge', 'outro'],
          },
        },
        required: ['startBeat', 'endBeat', 'kind'],
      },
    },
    notes: {
      type: 'ARRAY',
      description: 'Chronologically ordered notes from start to end of the target range.',
      items: {
        type: 'OBJECT',
        properties: {
          k: {
            type: 'STRING',
            enum: ['t', 's', 'h', 'l'],
            description: 't=tap, s=special cyan accent, h=hold, l=slide',
          },
          b: {
            type: 'NUMBER',
            description: 'Beat position relative to offsetMs (e.g. 8, 8.5, 8.25).',
          },
          l: {
            type: 'INTEGER',
            description: 'Start lane index 0..3.',
          },
          eb: {
            type: 'NUMBER',
            description: 'End beat (required for hold k="h").',
          },
          pts: {
            type: 'ARRAY',
            description: 'Control points (required for slide k="l", 2..4 points).',
            items: {
              type: 'OBJECT',
              properties: {
                b: { type: 'NUMBER' },
                l: { type: 'INTEGER' },
              },
              required: ['b', 'l'],
            },
          },
        },
        required: ['k', 'b', 'l'],
      },
    },
  },
  required: ['bpm', 'offsetMs', 'difficulty', 'level', 'artisticConcept', 'notes'],
} as const;

export interface GeminiChartMeta {
  title: string;
  artist: string;
  bpm: number;
  offsetMs: number;
  durationMs: number;
}

export interface ComposeWithGeminiOptions {
  apiKey: string;
  features: DeepAudioFeatures;
  chartMeta: GeminiChartMeta;
  config: GeminiChartConfig;
  audioBlob?: Blob | null;
  audioBuffer?: AudioBuffer | null;
  audioFileName?: string;
  existingNotes?: ChartNote[];
  playheadMs?: number;
  signal?: AbortSignal;
  onProgress?: (status: string) => void;
  /** Optional dependency injection for unit testing */
  fetchImpl?: typeof fetch;
}

export interface RawGeminiNote {
  k?: string;
  b?: number;
  l?: number;
  eb?: number;
  pts?: Array<{ b?: number; l?: number }>;
}

export interface RawGeminiChartPayload {
  bpm?: number;
  offsetMs?: number;
  difficulty?: string;
  level?: number;
  artisticConcept?: string;
  sections?: Array<{ startBeat?: number; endBeat?: number; kind?: string }>;
  notes?: RawGeminiNote[];
}

/**
 * Generates a compact, high-signal STFT Spectral Anchor Blueprint indexed in beats
 * so Gemini can align its musical ear to exact downbeats, sections, sustains, and crashes.
 */
export function buildSpectralBlueprint(
  features: DeepAudioFeatures,
  chartMeta: GeminiChartMeta,
  config: GeminiChartConfig,
  existingNotes?: ChartNote[],
  playheadMs = 0
): string {
  const bpm = Math.max(40, Math.min(300, config.autoSyncTiming ? features.estimatedBpm : chartMeta.bpm));
  const offsetMs = config.autoSyncTiming ? features.estimatedOffsetMs : chartMeta.offsetMs;
  const durationMs = Math.max(2000, features.durationMs || chartMeta.durationMs);
  const beatMs = 60_000 / bpm;
  const totalBeats = Math.max(4, Math.floor((durationMs - offsetMs) / beatMs));
  const startMs = config.scope === 'from-playhead' ? Math.max(0, Math.round(playheadMs)) : Math.max(0, Math.round(offsetMs));
  const startBeat = Math.max(0, (startMs - offsetMs) / beatMs);
  const endBeat = Math.max(startBeat + 2, (durationMs - 350 - offsetMs) / beatMs);

  const lines: string[] = [
    `TITLE: ${chartMeta.title} — ${chartMeta.artist}`,
    `DURATION: ${(durationMs / 1000).toFixed(1)}s (~${totalBeats} beats)`,
    `ACTIVE_TIMING: BPM=${bpm.toFixed(1)}, offsetMs=${Math.round(offsetMs)} (1 beat = ${beatMs.toFixed(1)}ms)`,
    `STFT_DETECTION: BPM=${features.estimatedBpm.toFixed(1)}, offsetMs=${Math.round(features.estimatedOffsetMs)}, confidence=${features.confidence.toFixed(2)}`,
    `TARGET_BEAT_RANGE: ${startBeat.toFixed(2)} .. ${endBeat.toFixed(2)}`,
  ];

  if (features.sections.length > 0) {
    lines.push('DETECTED_SECTIONS:');
    for (const s of features.sections) {
      const sb = Math.max(0, (s.startMs - offsetMs) / beatMs).toFixed(1);
      const eb = Math.max(0, (s.endMs - offsetMs) / beatMs).toFixed(1);
      const repeatTag = s.isRepeatClimax ? ' [REPEAT_CLIMAX: consider mirroring prior motif]' : '';
      lines.push(
        `- ${s.kind.toUpperCase()} b=${sb}..${eb} energy=${Math.round(s.energy * 10)}/10 bright=${Math.round(s.brightness * 10)}/10${repeatTag}`
      );
    }
  }

  // Select up to 420 strongest onset anchors distributed across the target window
  const inRange = features.onsets.filter((o) => o.timeMs >= startMs - 60 && o.timeMs <= durationMs - 250);
  const maxAnchors = 420;
  let selected = inRange;
  if (inRange.length > maxAnchors) {
    const bucketSize = inRange.length / maxAnchors;
    selected = [];
    for (let i = 0; i < maxAnchors; i++) {
      const lo = Math.floor(i * bucketSize);
      const hi = Math.min(inRange.length, Math.max(lo + 1, Math.floor((i + 1) * bucketSize)));
      let best = inRange[lo];
      for (let k = lo + 1; k < hi; k++) {
        if (inRange[k].strength > best.strength) best = inRange[k];
      }
      selected.push(best);
    }
  }

  if (selected.length > 0) {
    lines.push('SPECTRAL_ONSET_ANCHORS (b=beat, B=bass 0-9, M=mid 0-9, L=melody 0-9, H=high 0-9, P=pitch 0-9, S=sustain beats, G=glide +/-, !=crash):');
    const tokens = selected.map((o) => {
      const b = ((o.timeMs - offsetMs) / beatMs).toFixed(2);
      const B = Math.min(9, Math.round(o.bassStrength * 9));
      const M = Math.min(9, Math.round(o.midStrength * 9));
      const L = Math.min(9, Math.round(o.melodyStrength * 9));
      const H = Math.min(9, Math.round(o.highStrength * 9));
      const P = Math.min(9, Math.round(o.pitchNorm * 9));
      const S = (o.sustainMs / beatMs).toFixed(1);
      const G = o.glideDelta >= 0.25 ? '+' : o.glideDelta <= -0.25 ? '-' : '';
      const C = o.isCrash ? '!' : '';
      return `${b}|${B}${M}${L}${H}P${P}S${S}${G}${C}`;
    });
    // Wrap into tidy rows for readability
    for (let i = 0; i < tokens.length; i += 8) {
      lines.push(tokens.slice(i, i + 8).join(' ; '));
    }
  }

  if (config.scope === 'from-playhead' && existingNotes && existingNotes.length > 0) {
    const tail = existingNotes
      .filter((n) => (n.endTimeMs ?? n.timeMs) < startMs)
      .slice(-16);
    if (tail.length > 0) {
      lines.push('PREVIOUS_NOTES_BEFORE_PLAYHEAD (continue the flow seamlessly):');
      lines.push(
        tail
          .map((n) => {
            const b = ((n.timeMs - offsetMs) / beatMs).toFixed(2);
            const k = n.type === 'hold' ? 'h' : n.type === 'slide' ? 'l' : n.special ? 's' : 't';
            return `${k}@b=${b},l=${n.lane}`;
          })
          .join(', ')
      );
    }
  }

  return lines.join('\n');
}

/**
 * Builds the user prompt text including optional difficulty & optional creative instructions.
 */
export function buildGeminiChartPrompt(
  config: GeminiChartConfig,
  blueprint: string
): string {
  const parts: string[] = [
    'Listen carefully to the attached audio track AND use the STFT Spectral Anchor Blueprint below to compose a breathtaking, timing-accurate, playable 4-lane Horizon Pulse chart.',
  ];

  if (config.difficulty === 'auto') {
    parts.push(
      '### Difficulty Setting\nNo fixed difficulty was requested — IGNORE any preset tier and choose the most natural, fitting difficulty (Easy / Normal / Hard / Expert / Master) and numeric level (1–15) that best expresses the energy, tempo, and mood of this song.'
    );
  } else {
    parts.push(
      `### Target Difficulty\n${DIFFICULTY_GUIDES[config.difficulty]}`
    );
  }

  const extra = config.customInstructions.trim();
  if (extra.length > 0) {
    parts.push(
      `### User Creative Direction (Optional — Honor Expressively While Keeping Chart Playable)\n${extra}`
    );
  }

  if (config.scope === 'from-playhead') {
    parts.push(
      '### Scope\nGenerate notes ONLY within TARGET_BEAT_RANGE (from the playhead to the end of the song), seamlessly continuing the phrasing of the previous notes.'
    );
  } else {
    parts.push(
      '### Scope\nGenerate the COMPLETE chart from the opening phrase right up to the outro resolution.'
    );
  }

  if (config.autoSyncTiming) {
    parts.push(
      '### Timing Sync\nYou may refine `bpm` and `offsetMs` slightly if the audio reveals a more accurate tempo or beat-1 downbeat than the active timing.'
    );
  } else {
    parts.push(
      '### Timing Lock\nKeep `bpm` and `offsetMs` anchored to `ACTIVE_TIMING` so beat positions stay tightly locked to the editor grid.'
    );
  }

  parts.push(`### Spectral Anchor Blueprint\n${blueprint}`);
  return parts.join('\n\n');
}

/**
 * Builds the exact REST JSON body for `gemini-helium:generateContent` with `thinkingLevel: "high"`.
 * Intentionally omits `temperature`, `topP`, `topK`, and deprecated `thinkingBudget`.
 */
export function buildGeminiRequestPayload(
  audio: PreparedAudioPayload,
  userPrompt: string
): Record<string, unknown> {
  return {
    systemInstruction: {
      parts: [{ text: GEMINI_SYSTEM_INSTRUCTION }],
    },
    contents: [
      {
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType: audio.mimeType,
              data: audio.base64,
            },
          },
          { text: userPrompt },
        ],
      },
    ],
    generationConfig: {
      thinkingConfig: {
        thinkingLevel: GEMINI_THINKING_EFFORT,
      },
      maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS,
      responseMimeType: 'application/json',
      responseSchema: GEMINI_CHART_RESPONSE_SCHEMA,
    },
  };
}

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string; thought?: boolean }>;
    };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

/**
 * Extracts final JSON text (skipping thought summary parts) and token usage from a Gemini REST response.
 */
export function extractTextFromGeminiResponse(apiJson: unknown): {
  text: string;
  usage: AiTokenUsage;
  finishReason?: string;
} {
  const data = (apiJson ?? {}) as GeminiApiResponse;
  const candidate = data.candidates?.[0];
  if (!candidate) {
    throw new Error('Gemini tidak mengembalikan hasil chart. Coba lagi dalam beberapa saat.');
  }

  const finishReason = candidate.finishReason;
  const parts = candidate.content?.parts ?? [];
  const textParts = parts
    .filter((p) => p && !p.thought && typeof p.text === 'string')
    .map((p) => p.text as string);

  const text = textParts.join('').trim();
  if (!text) {
    if (finishReason === 'MAX_TOKENS') {
      throw new Error(
        'Respons Gemini terpotong karena batas token output. Coba bagi lagu atau kurangi cakupan (Playhead → Akhir).'
      );
    }
    throw new Error(
      finishReason
        ? `Gemini tidak menghasilkan JSON chart (status: ${finishReason}).`
        : 'Gemini mengembalikan respons kosong.'
    );
  }

  const usage: AiTokenUsage = {
    inputTokens: data.usageMetadata?.promptTokenCount,
    outputTokens: data.usageMetadata?.candidatesTokenCount,
    thoughtTokens: data.usageMetadata?.thoughtsTokenCount,
  };

  return { text, usage, finishReason };
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
  }
  return trimmed;
}

function normalizeDifficultyLabel(raw: string | undefined, level: number): { label: string; key: AiDifficulty } {
  const clean = (raw ?? '').trim().toLowerCase();
  if (clean.includes('master')) return { label: 'Master', key: 'master' };
  if (clean.includes('expert')) return { label: 'Expert', key: 'expert' };
  if (clean.includes('hard')) return { label: 'Hard', key: 'hard' };
  if (clean.includes('normal')) return { label: 'Normal', key: 'normal' };
  if (clean.includes('easy')) return { label: 'Easy', key: 'easy' };
  if (level >= 13) return { label: 'Master', key: 'master' };
  if (level >= 10) return { label: 'Expert', key: 'expert' };
  if (level >= 7) return { label: 'Hard', key: 'hard' };
  if (level <= 3) return { label: 'Easy', key: 'easy' };
  return { label: 'Normal', key: 'normal' };
}

function clampLane(raw: number | undefined): LaneIndex {
  const n = Number.isFinite(raw) ? Math.round(raw as number) : 0;
  return Math.max(0, Math.min(3, n)) as LaneIndex;
}

/**
 * Parses Gemini's beat-indexed JSON chart, converts timestamps to ms, merges scope if needed,
 * and enforces strict Horizon Pulse ergonomic playability invariants.
 */
export function parseAndValidateGeminiChart(
  rawJsonText: string,
  context: {
    features: DeepAudioFeatures;
    chartMeta: GeminiChartMeta;
    config: GeminiChartConfig;
    existingNotes?: ChartNote[];
    playheadMs?: number;
    tokenUsage?: AiTokenUsage;
  }
): AiChartGenerationResult {
  const cleaned = stripJsonFences(rawJsonText);
  let parsed: RawGeminiChartPayload;
  try {
    parsed = JSON.parse(cleaned) as RawGeminiChartPayload;
  } catch {
    throw new Error('Format JSON dari Gemini tidak valid atau terpotong.');
  }

  if (!Array.isArray(parsed.notes) || parsed.notes.length === 0) {
    throw new Error('Gemini tidak mengembalikan daftar note yang valid.');
  }

  const { config, chartMeta, features } = context;
  const durationMs = Math.max(2000, features.durationMs || chartMeta.durationMs);
  const bpmRaw =
    config.autoSyncTiming && typeof parsed.bpm === 'number' && Number.isFinite(parsed.bpm)
      ? parsed.bpm
      : chartMeta.bpm;
  const bpm = Math.max(40, Math.min(300, Math.round(bpmRaw * 10) / 10));
  const offsetRaw =
    config.autoSyncTiming && typeof parsed.offsetMs === 'number' && Number.isFinite(parsed.offsetMs)
      ? parsed.offsetMs
      : chartMeta.offsetMs;
  const offsetMs = Math.max(-5000, Math.min(10000, Math.round(offsetRaw)));
  const beatMs = 60_000 / bpm;

  const beatToMs = (beat: number): number => Math.round(offsetMs + beat * beatMs);
  const startBoundaryMs =
    config.scope === 'from-playhead' ? Math.max(0, Math.round(context.playheadMs ?? 0)) : 0;

  const runTag = Date.now().toString(36).slice(-4);
  const converted: ChartNote[] = [];
  for (let i = 0; i < parsed.notes.length; i++) {
    const item = parsed.notes[i];
    if (!item || typeof item.b !== 'number' || !Number.isFinite(item.b) || item.b < -2) continue;

    const kind = (item.k ?? 't').toLowerCase();
    const lane = clampLane(item.l);
    const timeMs = beatToMs(item.b);
    if (timeMs < 0 || timeMs >= durationMs - 80) continue;
    if (config.scope === 'from-playhead' && timeMs < startBoundaryMs - 20) continue;

    const id = `gem-${runTag}-${i}-${timeMs}`;
    if (kind === 'h') {
      const endBeat =
        typeof item.eb === 'number' && Number.isFinite(item.eb) && item.eb > item.b
          ? item.eb
          : item.b + 1;
      converted.push({
        id,
        type: 'hold',
        lane,
        timeMs,
        endTimeMs: Math.min(durationMs - 80, Math.max(timeMs + 160, beatToMs(endBeat))),
      });
    } else if (kind === 'l') {
      const rawPts = Array.isArray(item.pts) ? item.pts : [];
      const pts: SlidePoint[] = rawPts
        .filter((p) => p && typeof p.b === 'number' && Number.isFinite(p.b))
        .map((p) => ({
          timeMs: Math.max(0, Math.min(durationMs - 80, beatToMs(p.b as number))),
          lane: clampLane(p.l),
        }))
        .sort((a, b) => a.timeMs - b.timeMs);

      if (pts.length < 2) {
        const endBeat =
          typeof item.eb === 'number' && Number.isFinite(item.eb) && item.eb > item.b
            ? item.eb
            : item.b + 1;
        pts.length = 0;
        pts.push(
          { timeMs, lane },
          {
            timeMs: Math.min(durationMs - 80, Math.max(timeMs + 220, beatToMs(endBeat))),
            lane: (lane < 2 ? lane + 1 : lane - 1) as LaneIndex,
          }
        );
      }

      converted.push({
        id,
        type: 'slide',
        lane: pts[0].lane,
        timeMs: pts[0].timeMs,
        endTimeMs: pts[pts.length - 1].timeMs,
        points: pts,
      });
    } else if (kind === 's') {
      converted.push({
        id,
        type: 'tap',
        lane,
        timeMs,
        special: true,
      });
    } else {
      converted.push({
        id,
        type: 'tap',
        lane,
        timeMs,
        special: false,
      });
    }
  }

  if (converted.length === 0) {
    throw new Error('Tidak ada note valid dalam rentang lagu yang dihasilkan Gemini.');
  }

  const validatedNew = enforceErgonomicInvariants(converted, durationMs);
  let finalNotes: ChartNote[];
  if (config.scope === 'from-playhead' && context.existingNotes && context.existingNotes.length > 0) {
    const kept = context.existingNotes
      .filter((n) => (n.endTimeMs ?? n.timeMs) < startBoundaryMs - 25)
      .map((n) => ({
        ...n,
        points: n.points ? n.points.map((p) => ({ ...p })) : undefined,
      }));
    finalNotes = enforceErgonomicInvariants([...kept, ...validatedNew], durationMs);
  } else {
    finalNotes = validatedNew;
  }

  const sections: SongSectionSegment[] =
    Array.isArray(parsed.sections) && parsed.sections.length > 0
      ? parsed.sections
          .filter(
            (s) =>
              s &&
              typeof s.startBeat === 'number' &&
              typeof s.endBeat === 'number' &&
              s.endBeat > s.startBeat
          )
          .map((s, idx) => {
            const rawKind = (s.kind ?? 'verse').toLowerCase() as MusicalSectionKind;
            const kind: MusicalSectionKind = VALID_SECTIONS.has(rawKind) ? rawKind : 'verse';
            return {
              startMs: Math.max(0, beatToMs(s.startBeat as number)),
              endMs: Math.min(durationMs, beatToMs(s.endBeat as number)),
              kind,
              energy: kind === 'chorus' ? 0.9 : kind === 'buildup' ? 0.72 : kind === 'verse' ? 0.52 : 0.35,
              brightness: kind === 'chorus' ? 0.85 : 0.5,
              motifGroupId: idx,
              isRepeatClimax: false,
            };
          })
      : features.sections;

  const stats = computeAiChartStats(finalNotes, durationMs);
  const rawLevel =
    typeof parsed.level === 'number' && Number.isFinite(parsed.level)
      ? Math.max(1, Math.min(15, Math.round(parsed.level)))
      : Math.max(1, Math.min(15, Math.round(stats.avgNps * 2 + 1)));
  const resolvedDiff = normalizeDifficultyLabel(
    config.difficulty === 'auto' ? parsed.difficulty : config.difficulty,
    rawLevel
  );

  return {
    notes: finalNotes,
    suggestedLevel: rawLevel,
    suggestedDifficulty: resolvedDiff.label,
    suggestedBpm: bpm,
    suggestedOffsetMs: offsetMs,
    sections,
    stats,
    engine: 'gemini',
    modelId: GEMINI_HELIUM_MODEL,
    artisticConcept:
      typeof parsed.artisticConcept === 'string' && parsed.artisticConcept.trim()
        ? parsed.artisticConcept.trim()
        : undefined,
    tokenUsage: context.tokenUsage,
  };
}

/**
 * Translates Gemini HTTP/network errors into clear, actionable Indonesian messages.
 */
export function formatGeminiError(status: number, apiMessage?: string): string {
  const detail = apiMessage ? ` (${apiMessage.slice(0, 140)})` : '';
  if (status === 400) {
    if (apiMessage && /api[_ ]?key/i.test(apiMessage)) {
      return `API Key Gemini tidak valid. Periksa kembali key Anda dari Google AI Studio.${detail}`;
    }
    return `Permintaan ke Gemini ditolak${detail}.`;
  }
  if (status === 401 || status === 403) {
    return `Akses ditolak (${status}): pastikan API Key Gemini valid dan memiliki akses ke model ${GEMINI_HELIUM_MODEL}.${detail}`;
  }
  if (status === 404) {
    return `Model ${GEMINI_HELIUM_MODEL} belum tersedia untuk API Key ini.${detail}`;
  }
  if (status === 429) {
    return `Kuota / rate limit Gemini tercapai (429). Tunggu sebentar atau gunakan AI Lokal sementara waktu.`;
  }
  if (status >= 500) {
    return `Server Google AI sedang sibuk (${status}). Coba lagi beberapa saat lagi.`;
  }
  return `Gagal memanggil Gemini (HTTP ${status})${detail}`;
}

/**
 * End-to-end multimodal chart composition using Gemini 4 Helium (`gemini-helium`, Effort: High).
 */
export async function composeChartWithGemini(
  options: ComposeWithGeminiOptions
): Promise<AiChartGenerationResult> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) {
    throw new Error('Masukkan Gemini API Key terlebih dahulu (bisa dibuat gratis di Google AI Studio).');
  }

  options.onProgress?.('Menyiapkan audio lagu & peta spektral STFT...');
  const audioPayload = await prepareAudioForGemini({
    blob: options.audioBlob,
    buffer: options.audioBuffer,
    fileName: options.audioFileName,
  });

  if (options.signal?.aborted) {
    throw new DOMException('Dibatalkan pengguna', 'AbortError');
  }

  const blueprint = buildSpectralBlueprint(
    options.features,
    options.chartMeta,
    options.config,
    options.existingNotes,
    options.playheadMs
  );
  const prompt = buildGeminiChartPrompt(options.config, blueprint);
  const body = buildGeminiRequestPayload(audioPayload, prompt);

  const audioMb = (audioPayload.byteLength / (1024 * 1024)).toFixed(1);
  options.onProgress?.(
    `Mengirim audio (${audioMb} MB${audioPayload.transcoded ? ' WAV' : ''}) ke Gemini 4 Helium • Effort High...`
  );

  const fetcher = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetcher(GEMINI_GENERATE_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new Error('Tidak dapat menghubungi API Gemini. Periksa koneksi internet Anda atau gunakan AI Lokal.');
  }

  let json: GeminiApiResponse | null = null;
  try {
    json = (await response.json()) as GeminiApiResponse;
  } catch {
    json = null;
  }

  if (!response.ok) {
    throw new Error(formatGeminiError(response.status, json?.error?.message));
  }

  options.onProgress?.('Memvalidasi ergonomi & menyelaraskan note ke grid ketukan...');
  const { text, usage } = extractTextFromGeminiResponse(json);

  return parseAndValidateGeminiChart(text, {
    features: options.features,
    chartMeta: options.chartMeta,
    config: options.config,
    existingNotes: options.existingNotes,
    playheadMs: options.playheadMs,
    tokenUsage: usage,
  });
}
