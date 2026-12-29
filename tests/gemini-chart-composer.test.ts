import { describe, it, expect, vi, beforeEach } from 'vitest';
import { extractDeepAudioFeatures } from '../src/audio/AudioAnalyzer';
import {
  inferAutoDifficultyFromFeatures,
} from '../src/editor/AiChartComposer';
import {
  encodeMonoPcm16Wav,
  normalizeAudioMimeType,
  prepareAudioForGemini,
  uint8ArrayToBase64,
} from '../src/editor/AudioPayloadEncoder';
import {
  GEMINI_GENERATE_ENDPOINT,
  GEMINI_HELIUM_MODEL,
  GEMINI_MAX_OUTPUT_TOKENS,
  GEMINI_THINKING_EFFORT,
  buildGeminiChartPrompt,
  buildGeminiRequestPayload,
  buildSpectralBlueprint,
  composeChartWithGemini,
  extractTextFromGeminiResponse,
  formatGeminiError,
  parseAndValidateGeminiChart,
} from '../src/editor/GeminiChartComposer';
import { EditorStateStore } from '../src/editor/EditorStateStore';
import {
  GOOGLE_AI_STUDIO_API_KEY_URL,
  clearGeminiApiKey,
  loadAiPrefs,
  loadGeminiApiKey,
  saveAiPrefs,
  saveGeminiApiKey,
} from '../src/storage/geminiConfig';
import { computeTotalJudgments, type ChartData, type ChartNote } from '../src/types/chart';
import type { GeminiChartConfig } from '../src/types/editor';

function createSyntheticSongBuffer(durationSec = 24, bpm = 120): AudioBuffer {
  const sampleRate = 22050;
  const totalSamples = Math.floor(durationSec * sampleRate);
  const data = new Float32Array(totalSamples);
  const beatSec = 60 / bpm;

  for (let beat = 0; beat < Math.floor(durationSec / beatSec); beat++) {
    const startSample = Math.floor(beat * beatSec * sampleRate);
    const freq = 220 * Math.pow(2, (beat % 8) / 12);
    const burstLen = Math.min(totalSamples - startSample, Math.floor(sampleRate * 0.2));
    for (let i = 0; i < burstLen; i++) {
      const t = i / sampleRate;
      const env = Math.exp(-t * 14);
      data[startSample + i] +=
        (Math.sin(2 * Math.PI * 65 * t) * 0.55 + Math.sin(2 * Math.PI * freq * t) * 0.45) * env;
    }
  }

  return {
    duration: durationSec,
    sampleRate,
    length: totalSamples,
    numberOfChannels: 1,
    getChannelData: () => data,
  } as unknown as AudioBuffer;
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe('Gemini 4 Helium (`gemini-helium`, Effort High) Integration', () => {
  const synthBuf = createSyntheticSongBuffer(24, 120);
  const features = extractDeepAudioFeatures(synthBuf);
  const chartMeta = {
    title: 'Neon Horizon',
    artist: 'Studio Test',
    bpm: 120,
    offsetMs: 100,
    durationMs: features.durationMs,
  };

  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  it('targets official gemini-helium endpoint with thinkingLevel=high and omits forbidden sampling params', () => {
    expect(GEMINI_HELIUM_MODEL).toBe('gemini-helium');
    expect(GEMINI_THINKING_EFFORT).toBe('high');
    expect(GEMINI_GENERATE_ENDPOINT).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent'
    );
    expect(GOOGLE_AI_STUDIO_API_KEY_URL).toBe('https://aistudio.google.com/apikey');

    const payload = buildGeminiRequestPayload(
      { base64: 'AAA=', mimeType: 'audio/mp3', byteLength: 2, transcoded: false },
      'Test prompt'
    ) as {
      generationConfig: Record<string, unknown>;
      contents: Array<{ parts: Array<Record<string, unknown>> }>;
    };

    expect(payload.generationConfig.maxOutputTokens).toBe(GEMINI_MAX_OUTPUT_TOKENS);
    expect(payload.generationConfig.responseMimeType).toBe('application/json');
    expect(payload.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'high' });
    // Ensure deprecated/ignored params for Gemini 4 Helium are NOT sent
    expect(payload.generationConfig.thinkingBudget).toBeUndefined();
    expect(payload.generationConfig.temperature).toBeUndefined();
    expect(payload.generationConfig.topP).toBeUndefined();
    expect(payload.generationConfig.topK).toBeUndefined();
    expect(payload.contents[0].parts[0].inlineData).toEqual({
      mimeType: 'audio/mp3',
      data: 'AAA=',
    });
  });

  it('respects optional difficulty (auto vs explicit) and optional custom instructions in prompt', () => {
    const autoCfg: GeminiChartConfig = {
      difficulty: 'auto',
      customInstructions: '',
      scope: 'full',
      autoSyncTiming: false,
      applyMetadata: true,
    };
    const blueprint = buildSpectralBlueprint(features, chartMeta, autoCfg);
    const autoPrompt = buildGeminiChartPrompt(autoCfg, blueprint);
    expect(autoPrompt).toContain('IGNORE any preset tier');
    expect(autoPrompt).not.toContain('User Creative Direction');

    const customCfg: GeminiChartConfig = {
      difficulty: 'hard',
      customInstructions: 'Beri banyak slide pink halus di reff dan minimalkan jack.',
      scope: 'from-playhead',
      autoSyncTiming: true,
      applyMetadata: true,
    };
    const customPrompt = buildGeminiChartPrompt(customCfg, blueprint);
    expect(customPrompt).toContain('Target Difficulty');
    expect(customPrompt).toContain('Hard (Lv 7–11)');
    expect(customPrompt).toContain('User Creative Direction');
    expect(customPrompt).toContain('slide pink halus');
    expect(customPrompt).toContain('TARGET_BEAT_RANGE');

    // Local AI auto difficulty helper also resolves cleanly to a valid tier
    const inferred = inferAutoDifficultyFromFeatures(features);
    expect(['easy', 'normal', 'hard', 'expert', 'master']).toContain(inferred);
  });

  it('encodes audio buffers into valid mono 16-bit RIFF WAV and passes small blobs directly', async () => {
    expect(normalizeAudioMimeType('audio/x-m4a', 'track.m4a')).toBe('audio/m4a');
    expect(normalizeAudioMimeType('', 'demo.flac')).toBe('audio/flac');

    const wav = encodeMonoPcm16Wav(synthBuf, 16000);
    const ascii = String.fromCharCode(wav[0], wav[1], wav[2], wav[3]);
    const waveTag = String.fromCharCode(wav[8], wav[9], wav[10], wav[11]);
    expect(ascii).toBe('RIFF');
    expect(waveTag).toBe('WAVE');
    expect(wav.byteLength).toBeGreaterThan(44);
    expect(uint8ArrayToBase64(wav.subarray(0, 4))).toBe(btoa('RIFF'));

    const smallBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/mp3' });
    const direct = await prepareAudioForGemini({ blob: smallBlob, buffer: synthBuf });
    expect(direct.transcoded).toBe(false);
    expect(direct.mimeType).toBe('audio/mp3');

    const fallback = await prepareAudioForGemini({ blob: null, buffer: synthBuf });
    expect(fallback.transcoded).toBe(true);
    expect(fallback.mimeType).toBe('audio/wav');
  });

  it('skips thought summary parts and validates ergonomic beat-locked chart output', () => {
    const mockChartJson = JSON.stringify({
      bpm: 120,
      offsetMs: 100,
      difficulty: 'Hard',
      level: 9,
      artisticConcept: 'Alur melodi kiri ke kanan dengan aksen cyan dan slide S-curve di klimaks.',
      sections: [
        { startBeat: 0, endBeat: 16, kind: 'intro' },
        { startBeat: 16, endBeat: 40, kind: 'chorus' },
      ],
      notes: [
        { k: 't', b: 2, l: 0 },
        { k: 's', b: 3, l: 3 },
        // Double chord on beat 4
        { k: 't', b: 4, l: 0 },
        { k: 't', b: 4, l: 3 },
        // Hold from beat 6 to 8
        { k: 'h', b: 6, l: 1, eb: 8 },
        // Counter-tap on right hand during hold (allowed by 2-finger rule!)
        { k: 't', b: 7, l: 3 },
        // 3-point S-curve slide
        {
          k: 'l',
          b: 10,
          l: 0,
          pts: [
            { b: 10, l: 0 },
            { b: 11, l: 2 },
            { b: 12, l: 1 },
          ],
        },
        // Illegal 3rd simultaneous note at beat 4 must be pruned by ergonomic validator
        { k: 't', b: 4, l: 1 },
      ],
    });

    const apiResponse = {
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [
              { thought: true, text: 'Internal reasoning about chorus dynamics...' },
              { text: mockChartJson },
            ],
          },
        },
      ],
      usageMetadata: {
        promptTokenCount: 1200,
        candidatesTokenCount: 650,
        thoughtsTokenCount: 1800,
      },
    };

    const extracted = extractTextFromGeminiResponse(apiResponse);
    expect(extracted.text).toBe(mockChartJson);
    expect(extracted.usage.thoughtTokens).toBe(1800);

    const result = parseAndValidateGeminiChart(extracted.text, {
      features,
      chartMeta,
      config: {
        difficulty: 'auto',
        customInstructions: '',
        scope: 'full',
        autoSyncTiming: false,
        applyMetadata: true,
      },
      tokenUsage: extracted.usage,
    });

    expect(result.engine).toBe('gemini');
    expect(result.modelId).toBe('gemini-helium');
    expect(result.suggestedDifficulty).toBe('Hard');
    expect(result.suggestedLevel).toBe(9);
    expect(result.artisticConcept).toContain('Alur melodi');
    expect(result.stats.totalJudgments).toBe(computeTotalJudgments(result.notes));
    expect(result.stats.specialCount).toBe(1);
    expect(result.stats.holdCount).toBe(1);
    expect(result.stats.slideCount).toBe(1);
    // Double chord on beat 4 = 2100ms, illegal 3rd note pruned!
    expect(result.notes.filter((n) => n.timeMs === 2100).length).toBe(2);
    // Verify 3-point slide converted cleanly (120 BPM, offset 100 => beat 10 = 5100ms, beat 12 = 6100ms)
    const slide = result.notes.find((n) => n.type === 'slide');
    expect(slide?.timeMs).toBe(5100);
    expect(slide?.endTimeMs).toBe(6100);
    expect(slide?.points?.length).toBe(3);
  });

  it('merges playhead scope cleanly and stores API key locally without leaking into chart JSON', async () => {
    saveGeminiApiKey('AIza-test-secret-key');
    expect(loadGeminiApiKey()).toBe('AIza-test-secret-key');
    saveAiPrefs({ lastEngine: 'gemini', rememberKey: true });
    expect(loadAiPrefs().lastEngine).toBe('gemini');

    const captured: { url?: string; headers?: Record<string, string> } = {};
    const mockFetch: typeof fetch = async (input, init) => {
      captured.url = String(input);
      captured.headers = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      bpm: 120,
                      offsetMs: 0,
                      difficulty: 'Normal',
                      level: 6,
                      artisticConcept: 'Sambungan mulus dari playhead.',
                      notes: [
                        { k: 't', b: 20, l: 1 },
                        { k: 's', b: 22, l: 2 },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const existingPrefix: ChartNote[] = [{ id: 'manual-keep', type: 'tap', lane: 0, timeMs: 1000 }];
    const result = await composeChartWithGemini({
      apiKey: loadGeminiApiKey(),
      features,
      chartMeta: { ...chartMeta, offsetMs: 0 },
      config: {
        difficulty: 'auto',
        customInstructions: 'Sambung lembut',
        scope: 'from-playhead',
        autoSyncTiming: false,
        applyMetadata: true,
      },
      audioBuffer: synthBuf,
      existingNotes: existingPrefix,
      playheadMs: 9000,
      fetchImpl: mockFetch,
    });

    // API key sent via header, NEVER in URL query string
    expect(captured.url).toBe(GEMINI_GENERATE_ENDPOINT);
    expect(captured.url).not.toContain('AIza-test-secret-key');
    expect(captured.headers?.['x-goog-api-key']).toBe('AIza-test-secret-key');

    expect(result.notes[0].id).toBe('manual-keep');
    expect(result.notes.length).toBe(3);

    const chart: ChartData = {
      id: 'export-check',
      songId: 'export-check',
      title: 'Export Safety',
      artist: 'Tester',
      difficulty: 'Custom',
      level: 5,
      bpm: 120,
      offsetMs: 0,
      durationMs: 24000,
      biome: 'sunlit-morning',
      cover: '',
      totalJudgments: 1,
      notes: existingPrefix,
    };
    const store = new EditorStateStore(chart);
    store.applyAiGeneration({
      notes: result.notes,
      difficulty: result.suggestedDifficulty,
      level: result.suggestedLevel,
    });
    expect(store.exportJson()).not.toContain('AIza-test-secret-key');
    expect(store.undo()).toBe(true);
    expect(store.getChart().notes.length).toBe(1);

    clearGeminiApiKey();
    expect(loadGeminiApiKey()).toBe('');
  });

  it('maps HTTP errors to helpful Indonesian messages', () => {
    expect(formatGeminiError(401)).toContain('Akses ditolak');
    expect(formatGeminiError(429)).toContain('Kuota / rate limit');
    expect(formatGeminiError(400, 'API key not valid')).toContain('API Key Gemini tidak valid');
    expect(formatGeminiError(503)).toContain('Server Google AI');
  });
});
