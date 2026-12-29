/**
 * Horizon Pulse — Browser-native Audio Payload Encoder for Gemini 4 Helium.
 *
 * Keeps inline multimodal audio payloads safely under Gemini's 20 MB request cap:
 * - Passes supported compressed audio blobs (MP3/OGG/M4A/AAC/WebM/WAV/FLAC) straight through
 *   when <= 12 MB raw (~16 MB base64).
 * - Otherwise downsamples & encodes an `AudioBuffer` into compact mono 16-bit PCM WAV
 *   (16 kHz default, automatically stepping down to 12 kHz or 8 kHz for very long tracks).
 */

export const MAX_INLINE_AUDIO_BYTES = 12 * 1024 * 1024; // 12 MB raw (~16 MB base64)

const MIME_BY_EXT: Record<string, string> = {
  mp3: 'audio/mp3',
  mpeg: 'audio/mpeg',
  wav: 'audio/wav',
  wave: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  m4a: 'audio/m4a',
  mp4: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  webm: 'audio/webm',
  opus: 'audio/opus',
};

export const SUPPORTED_GEMINI_AUDIO_MIMES = new Set<string>([
  'audio/mp3',
  'audio/mpeg',
  'audio/wav',
  'audio/x-wav',
  'audio/ogg',
  'audio/m4a',
  'audio/x-m4a',
  'audio/mp4',
  'audio/aac',
  'audio/flac',
  'audio/x-flac',
  'audio/webm',
  'audio/opus',
  'audio/aiff',
]);

export interface PreparedAudioPayload {
  base64: string;
  mimeType: string;
  byteLength: number;
  transcoded: boolean;
}

export function normalizeAudioMimeType(rawMime?: string, fileName?: string): string {
  const cleaned = (rawMime ?? '').split(';')[0].trim().toLowerCase();
  if (cleaned === 'audio/x-wav' || cleaned === 'audio/wave') return 'audio/wav';
  if (cleaned === 'audio/x-m4a' || cleaned === 'audio/mp4') return 'audio/m4a';
  if (cleaned === 'audio/x-flac') return 'audio/flac';
  if (cleaned && SUPPORTED_GEMINI_AUDIO_MIMES.has(cleaned)) return cleaned;

  if (fileName) {
    const ext = fileName.split('.').pop()?.trim().toLowerCase() ?? '';
    if (ext && MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  }
  return 'audio/mp3';
}

/**
 * Encodes an `AudioBuffer` into a compact mono 16-bit PCM WAV byte array.
 * Automatically picks a lower sample rate for very long tracks so raw size stays <= 12 MB.
 */
export function encodeMonoPcm16Wav(
  audioBuffer: AudioBuffer,
  preferredSampleRate = 16000
): Uint8Array {
  const durationSec = Math.max(0.1, audioBuffer.duration);
  const srcRate = Math.max(8000, audioBuffer.sampleRate);

  // Pick a target sample rate that stays comfortably below MAX_INLINE_AUDIO_BYTES
  let targetRate = Math.min(srcRate, preferredSampleRate);
  const headerBytes = 44;
  const maxSamples = Math.floor((MAX_INLINE_AUDIO_BYTES - headerBytes) / 2);
  if (durationSec * targetRate > maxSamples) {
    if (durationSec * 12000 <= maxSamples) targetRate = 12000;
    else if (durationSec * 8000 <= maxSamples) targetRate = 8000;
    else targetRate = Math.max(4000, Math.floor(maxSamples / durationSec));
  }

  const outLength = Math.max(1, Math.min(maxSamples, Math.floor(durationSec * targetRate)));
  const numChannels = Math.max(1, audioBuffer.numberOfChannels);
  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }

  const dataBytes = outLength * 2;
  const wav = new Uint8Array(headerBytes + dataBytes);
  const view = new DataView(wav.buffer);

  // RIFF header
  writeAscii(wav, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(wav, 8, 'WAVE');

  // fmt chunk
  writeAscii(wav, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format = 1
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample

  // data chunk
  writeAscii(wav, 36, 'data');
  view.setUint32(40, dataBytes, true);

  // Box-averaged resampling for cleaner anti-aliased downsampling
  const srcLen = audioBuffer.length;
  const ratio = srcLen / outLength;
  for (let i = 0; i < outLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.max(start + 1, Math.min(srcLen, Math.floor((i + 1) * ratio)));
    let sum = 0;
    let count = 0;
    for (let s = start; s < end; s++) {
      let frameSample = 0;
      for (let c = 0; c < numChannels; c++) frameSample += channels[c][s];
      sum += frameSample / numChannels;
      count++;
    }
    const clamped = Math.max(-1, Math.min(1, count > 0 ? sum / count : 0));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(headerBytes + i * 2, int16, true);
  }

  return wav;
}

function writeAscii(target: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    target[offset + i] = text.charCodeAt(i);
  }
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Chunk-safe Base64 encoder that works identically in browsers and Node/Vitest.
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    const CHUNK_SIZE = 0x8000; // 32 KB chunks prevent call-stack overflows
    const parts: string[] = [];
    for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
      const slice = bytes.subarray(i, Math.min(bytes.length, i + CHUNK_SIZE));
      parts.push(String.fromCharCode(...slice));
    }
    return btoa(parts.join(''));
  }

  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triplet = (a << 16) | (b << 8) | c;
    out += B64_CHARS[(triplet >> 18) & 63];
    out += B64_CHARS[(triplet >> 12) & 63];
    out += i + 1 < bytes.length ? B64_CHARS[(triplet >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64_CHARS[triplet & 63] : '=';
  }
  return out;
}

/**
 * Prepares an inline audio payload ready for Gemini multimodal `inlineData`.
 */
export async function prepareAudioForGemini(source: {
  blob?: Blob | null;
  buffer?: AudioBuffer | null;
  fileName?: string;
}): Promise<PreparedAudioPayload> {
  const { blob, buffer, fileName } = source;

  if (blob && blob.size > 0 && blob.size <= MAX_INLINE_AUDIO_BYTES) {
    const mimeType = normalizeAudioMimeType(blob.type, fileName);
    const arr = new Uint8Array(await blob.arrayBuffer());
    return {
      base64: uint8ArrayToBase64(arr),
      mimeType,
      byteLength: arr.byteLength,
      transcoded: false,
    };
  }

  if (buffer) {
    const wavBytes = encodeMonoPcm16Wav(buffer, 16000);
    return {
      base64: uint8ArrayToBase64(wavBytes),
      mimeType: 'audio/wav',
      byteLength: wavBytes.byteLength,
      transcoded: true,
    };
  }

  if (blob && blob.size > 0) {
    throw new Error(
      `Ukuran file audio terlalu besar (${(blob.size / (1024 * 1024)).toFixed(1)} MB) dan buffer audio belum siap untuk dikompresi.`
    );
  }

  throw new Error('Data audio lagu tidak tersedia untuk dianalisis Gemini.');
}
