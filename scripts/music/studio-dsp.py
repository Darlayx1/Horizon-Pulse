#!/usr/bin/env python3
"""
Horizon Pulse — Hybrid Multi-Stem Studio DSP Synthesizer & Mastering Mixer.

Combines dry high-resolution FluidSynth acoustic stems (MuseScore_General_Full.sf3)
with studio-grade modern electronic synthesis (detuned stereo supersaws, warm sub/reese bass,
glassy FM plucks, layered modern drums, risers, impacts) and mixes them through:
  - Per-stem frequency sculpting (Butterworth HPF / LPF / presence shelves)
  - Kick-triggered smooth sidechain ducking
  - Tempo-synced stereo ping-pong delay (with warm feedback filtering)
  - Lush stereo studio plate/hall reverb (Freeverb-style 8-comb + 4-allpass stereo decorrelated network)
  - Analog warmth soft-clipper & peak protection
"""

import json
import math
import sys
import wave
import numpy as np
from scipy.signal import butter, sosfilt, lfilter

SR = 44100


def midi_to_hz(note: float) -> float:
    return 440.0 * (2.0 ** ((note - 69.0) / 12.0))


def load_wav_stereo(path: str, target_len: int) -> np.ndarray:
    with wave.open(path, 'rb') as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        n = wf.getnframes()
        raw = wf.readframes(n)
    if sw == 2:
        data = np.frombuffer(raw, dtype=np.int16).astype(np.float64) / 32768.0
    elif sw == 4:
        data = np.frombuffer(raw, dtype=np.int32).astype(np.float64) / 2147483648.0
    else:
        raise ValueError(f"Unsupported sample width {sw}")
    if ch == 1:
        stereo = np.stack([data, data], axis=1)
    else:
        stereo = data.reshape(-1, ch)[:, :2]
    out = np.zeros((target_len, 2), dtype=np.float64)
    copy_n = min(target_len, stereo.shape[0])
    out[:copy_n] = stereo[:copy_n]
    return out


def save_wav_stereo(path: str, audio: np.ndarray) -> None:
    peak = np.max(np.abs(audio))
    if peak > 0.96:
        audio = audio * (0.96 / peak)
    pcm = np.clip(audio * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(path, 'wb') as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


def hpf(sig: np.ndarray, cutoff: float, order: int = 2) -> np.ndarray:
    if cutoff <= 20:
        return sig
    sos = butter(order, min(cutoff, SR * 0.45) / (SR * 0.5), btype='highpass', output='sos')
    return sosfilt(sos, sig, axis=0)


def lpf(sig: np.ndarray, cutoff: float, order: int = 2) -> np.ndarray:
    if cutoff >= SR * 0.46:
        return sig
    sos = butter(order, max(40.0, min(cutoff, SR * 0.45)) / (SR * 0.5), btype='lowpass', output='sos')
    return sosfilt(sos, sig, axis=0)


def bpf(sig: np.ndarray, low: float, high: float, order: int = 2) -> np.ndarray:
    sos = butter(
        order,
        [max(30.0, low) / (SR * 0.5), min(SR * 0.45, high) / (SR * 0.5)],
        btype='bandpass',
        output='sos',
    )
    return sosfilt(sos, sig, axis=0)


def widen_stereo(sig: np.ndarray, width: float = 1.15) -> np.ndarray:
    mid = 0.5 * (sig[:, 0] + sig[:, 1])
    side = 0.5 * (sig[:, 0] - sig[:, 1]) * width
    return np.stack([mid + side, mid - side], axis=1)


def pan_gains(pan: float):
    # pan in [-1, 1] -> constant-power L/R gains
    ang = (max(-1.0, min(1.0, pan)) + 1.0) * (math.pi * 0.25)
    return math.cos(ang), math.sin(ang)


def add_stereo(buf: np.ndarray, start_idx: int, chunk: np.ndarray) -> None:
    if start_idx >= buf.shape[0] or chunk.shape[0] == 0:
        return
    src_start = 0
    if start_idx < 0:
        src_start = -start_idx
        start_idx = 0
    avail = min(buf.shape[0] - start_idx, chunk.shape[0] - src_start)
    if avail > 0:
        buf[start_idx : start_idx + avail] += chunk[src_start : src_start + avail]


# =============================================================================
# 1. MODERN SYNTHESIS INSTRUMENTS
# =============================================================================

def synth_supersaw_note(pitch: float, dur_s: float, vel: float, cutoff: float, attack_s: float = 0.02, release_s: float = 0.16, detune_cents: float = 11.0, pan: float = 0.0) -> np.ndarray:
    total_s = dur_s + release_s
    n = int(total_s * SR)
    if n < 8:
        return np.zeros((0, 2))
    t = np.arange(n, dtype=np.float64) / SR
    f0 = midi_to_hz(pitch)

    # 5 stereo detuned band-limited sawtooth-like voices (sum of harmonics to avoid harsh aliasing)
    detunes = [-1.0, -0.45, 0.0, 0.45, 1.0]
    pans = [-0.75, -0.35, 0.0, 0.35, 0.75]
    out = np.zeros((n, 2), dtype=np.float64)

    for idx, (dt_f, vpan) in enumerate(zip(detunes, pans)):
        freq = f0 * (2.0 ** ((dt_f * detune_cents) / 1200.0))
        phase0 = (idx * 1.37 + pitch * 0.41) % (2.0 * math.pi)
        # Warm 7-harmonic additive saw (silky, zero aliasing!)
        voice = np.zeros(n, dtype=np.float64)
        max_h = min(9, int((SR * 0.42) / max(freq, 20.0)))
        for h in range(1, max_h + 1):
            amp = (1.0 / h) * (1.0 if h <= 4 else (0.75 ** (h - 4)))
            voice += amp * np.sin(2.0 * math.pi * freq * h * t + phase0 * h)
        gL, gR = pan_gains(max(-1.0, min(1.0, pan + vpan * 0.65)))
        out[:, 0] += voice * gL
        out[:, 1] += voice * gR

    out *= 0.22 * vel

    # Smooth ADSR envelope
    env = np.ones(n, dtype=np.float64)
    atk_n = min(n, max(1, int(attack_s * SR)))
    rel_n = min(n, max(1, int(release_s * SR)))
    env[:atk_n] = np.linspace(0.0, 1.0, atk_n) ** 0.75
    env[-rel_n:] *= np.linspace(1.0, 0.0, rel_n) ** 1.4
    out *= env[:, None]

    # Warm lowpass filter sculpting
    out = lpf(out, cutoff, order=2)
    return out


def synth_sub_bass_note(pitch: float, dur_s: float, vel: float, style: str = 'warm') -> np.ndarray:
    rel_s = 0.08
    n = int((dur_s + rel_s) * SR)
    if n < 8:
        return np.zeros((0, 2))
    t = np.arange(n, dtype=np.float64) / SR
    f0 = midi_to_hz(pitch)

    if style == 'reese':
        # Stereo warm Reese bass (mono sub + stereo detuned mid-harmonic)
        sub = np.sin(2.0 * math.pi * f0 * t)
        f1 = f0 * (2.0 ** (-8.0 / 1200.0))
        f2 = f0 * (2.0 ** (8.0 / 1200.0))
        midL = 0.45 * np.sin(2.0 * math.pi * f1 * 2.0 * t) + 0.22 * np.sin(2.0 * math.pi * f1 * 3.0 * t)
        midR = 0.45 * np.sin(2.0 * math.pi * f2 * 2.0 * t + 0.7) + 0.22 * np.sin(2.0 * math.pi * f2 * 3.0 * t + 1.1)
        sig = np.stack([sub + midL, sub + midR], axis=1)
        sig = np.tanh(sig * 1.35) * 0.78
        sig = lpf(sig, 580.0, order=2)
    else:
        # Ultra-clean punchy warm sub bass (fundamental + gentle 2nd/3rd harmonic)
        mono = (
            1.0 * np.sin(2.0 * math.pi * f0 * t)
            + 0.34 * np.sin(2.0 * math.pi * f0 * 2.0 * t) * np.exp(-t * 2.2)
            + 0.14 * np.sin(2.0 * math.pi * f0 * 3.0 * t) * np.exp(-t * 4.5)
        )
        mono = np.tanh(mono * 1.15) * 0.85
        sig = np.stack([mono, mono], axis=1)
        sig = lpf(sig, 380.0, order=2)

    env = np.ones(n, dtype=np.float64)
    atk_n = min(n, int(0.008 * SR))
    rel_n = min(n, int(rel_s * SR))
    env[:atk_n] = np.linspace(0.0, 1.0, atk_n)
    env[-rel_n:] *= np.linspace(1.0, 0.0, rel_n) ** 1.3
    return sig * env[:, None] * (0.42 * vel)


def synth_glass_pluck(pitch: float, dur_s: float, vel: float, pan: float = 0.0, bright: float = 1.0) -> np.ndarray:
    total_s = max(dur_s + 0.22, 0.28)
    n = int(total_s * SR)
    t = np.arange(n, dtype=np.float64) / SR
    f0 = midi_to_hz(pitch)

    # Crisp FM bell-pluck (expressive anime/artcore sparkle)
    mod_idx = (1.8 * bright) * np.exp(-t * 14.0)
    mod = np.sin(2.0 * math.pi * f0 * 2.0 * t)
    carrier = np.sin(2.0 * math.pi * f0 * t + mod_idx * mod)
    overtone = 0.25 * bright * np.sin(2.0 * math.pi * f0 * 3.0 * t) * np.exp(-t * 16.0)
    mono = (carrier + overtone) * np.exp(-t / max(0.11, dur_s * 0.85))

    atk_n = min(n, max(1, int(0.003 * SR)))
    mono[:atk_n] *= np.linspace(0.0, 1.0, atk_n)
    gL, gR = pan_gains(pan)
    return np.stack([mono * gL, mono * gR], axis=1) * (0.28 * vel)


# =============================================================================
# 2. MODERN STUDIO DRUMS & TRANSITION FX
# =============================================================================

RNG = np.random.default_rng(20261229)


def synth_kick(vel: float, style: str = 'pop') -> np.ndarray:
    dur = 0.34 if style != 'dnb' else 0.24
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float64) / SR
    if style == 'dnb':
        f_start, f_end, tau = 185.0, 54.0, 0.024
        decay = 0.12
    elif style == 'acoustic':
        f_start, f_end, tau = 138.0, 50.0, 0.032
        decay = 0.16
    else:
        f_start, f_end, tau = 165.0, 46.0, 0.028
        decay = 0.15

    # Exact integral of exponential pitch sweep
    phase = 2.0 * math.pi * (f_end * t + (f_start - f_end) * tau * (1.0 - np.exp(-t / tau)))
    body = np.sin(phase) * np.exp(-t / decay)
    click = np.sin(2.0 * math.pi * 2400.0 * t) * np.exp(-t / 0.0045) * 0.28
    noise_tick = lpf(np.stack([RNG.standard_normal(n), RNG.standard_normal(n)], axis=1), 4500.0)[:, 0] * np.exp(-t / 0.005) * 0.18
    mono = np.tanh((body + click + noise_tick) * 1.25) * 0.85 * vel
    atk = min(n, int(0.0015 * SR))
    mono[:atk] *= np.linspace(0.0, 1.0, atk)
    return np.stack([mono, mono], axis=1)


def synth_snare(vel: float, style: str = 'pop') -> np.ndarray:
    dur = 0.26 if style != 'dnb' else 0.22
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float64) / SR

    f0 = 215.0 if style == 'dnb' else 188.0
    body_f = f0 + 70.0 * np.exp(-t / 0.015)
    body = np.sin(2.0 * math.pi * np.cumsum(body_f) / SR) * np.exp(-t / 0.068) * 0.72

    noise = np.stack([RNG.standard_normal(n), RNG.standard_normal(n)], axis=1)
    wire = bpf(noise, 1400.0, 9500.0, order=2) * np.exp(-t[:, None] / (0.105 if style != 'dnb' else 0.088)) * 0.62

    # Subtle micro-spread stereo clap layer on pop/rock/dnb main snares
    clap = np.zeros((n, 2), dtype=np.float64)
    if style in ('pop', 'rock', 'dnb') and vel >= 0.7:
        for offset_ms in (0.0, 9.0, 18.0):
            idx = int((offset_ms / 1000.0) * SR)
            rem = n - idx
            if rem > 16:
                tt = np.arange(rem) / SR
                c_noise = bpf(np.stack([RNG.standard_normal(rem), RNG.standard_normal(rem)], axis=1), 1100.0, 6200.0)
                clap[idx:] += c_noise * np.exp(-tt[:, None] / 0.035) * 0.24

    out = np.tanh((body[:, None] + wire + clap) * 1.15) * 0.68 * vel
    return out


def synth_rim(vel: float) -> np.ndarray:
    n = int(0.09 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    click = (
        np.sin(2.0 * math.pi * 430.0 * t) * np.exp(-t / 0.016)
        + 0.7 * np.sin(2.0 * math.pi * 1680.0 * t) * np.exp(-t / 0.008)
    )
    noise = bpf(np.stack([RNG.standard_normal(n), RNG.standard_normal(n)], axis=1), 2000.0, 7500.0) * np.exp(-t[:, None] / 0.012) * 0.25
    gL, gR = pan_gains(-0.18)
    out = np.stack([click * gL, click * gR], axis=1) + noise
    return out * (0.52 * vel)


def synth_hihat(vel: float, is_open: bool = False, pan: float = 0.22) -> np.ndarray:
    dur = 0.34 if is_open else 0.075
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float64) / SR
    noise = np.stack([RNG.standard_normal(n), RNG.standard_normal(n)], axis=1)
    # Metallic shimmer + airy crisp top
    metal = np.zeros(n, dtype=np.float64)
    for f in (3120.0, 4490.0, 5810.0, 7420.0, 9130.0):
        metal += np.sin(2.0 * math.pi * f * t + RNG.uniform(0, 6.28))
    metal *= 0.09
    filtered = hpf(noise + metal[:, None], 6800.0, order=2)
    env = np.exp(-t / (0.135 if is_open else 0.024))
    atk = min(n, int(0.0015 * SR))
    env[:atk] *= np.linspace(0.0, 1.0, atk)
    gL, gR = pan_gains(pan)
    return np.stack([filtered[:, 0] * gL, filtered[:, 1] * gR], axis=1) * env[:, None] * (0.34 * vel)


def synth_shaker(vel: float, pan: float = -0.28) -> np.ndarray:
    n = int(0.065 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    noise = bpf(np.stack([RNG.standard_normal(n), RNG.standard_normal(n)], axis=1), 4800.0, 12500.0)
    env = np.sin(math.pi * (t / 0.065)) ** 1.4
    gL, gR = pan_gains(pan)
    return np.stack([noise[:, 0] * gL, noise[:, 1] * gR], axis=1) * env[:, None] * (0.22 * vel)


def synth_tom(vel: float, pitch_hz: float, pan: float = 0.0) -> np.ndarray:
    n = int(0.32 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    freq = pitch_hz * (1.0 + 0.45 * np.exp(-t / 0.032))
    body = np.sin(2.0 * math.pi * np.cumsum(freq) / SR) * np.exp(-t / 0.13)
    gL, gR = pan_gains(pan)
    return np.stack([body * gL, body * gR], axis=1) * (0.58 * vel)


def synth_crash(vel: float, pan: float = 0.15) -> np.ndarray:
    n = int(1.9 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    noise = np.stack([RNG.standard_normal(n), RNG.standard_normal(n)], axis=1)
    shim = hpf(noise, 4200.0, order=2) * 0.65 + bpf(noise, 1800.0, 5200.0, order=2) * 0.35
    env = np.exp(-t / 0.65)
    atk = min(n, int(0.008 * SR))
    env[:atk] *= np.linspace(0.0, 1.0, atk)
    gL, gR = pan_gains(pan)
    return np.stack([shim[:, 0] * gL, shim[:, 1] * gR], axis=1) * env[:, None] * (0.36 * vel)


def synth_riser(dur_s: float, vel: float = 0.6) -> np.ndarray:
    n = int(dur_s * SR)
    if n < 64:
        return np.zeros((0, 2))
    t = np.arange(n, dtype=np.float64) / SR
    p = t / dur_s
    noise = np.stack([RNG.standard_normal(n), RNG.standard_normal(n)], axis=1)
    # Chunked filter sweep for fast smooth resonant riser
    out = np.zeros_like(noise)
    blocks = 24
    bsize = n // blocks
    for i in range(blocks):
        i0 = i * bsize
        i1 = n if i == blocks - 1 else (i + 1) * bsize
        frac = (i + 0.5) / blocks
        fc = 320.0 * (28.0 ** frac)
        seg = bpf(noise[max(0, i0 - 128) : i1], max(120.0, fc * 0.55), min(14000.0, fc * 1.45), order=2)
        out[i0:i1] = seg[-(i1 - i0) :]
    # Subtle rising harmonic shimmer
    tone_f = 220.0 * (4.0 ** (p ** 1.4))
    tone = np.sin(2.0 * math.pi * np.cumsum(tone_f) / SR) * 0.16
    env = (p ** 2.2) * np.clip((1.0 - p) * 28.0, 0.0, 1.0)
    out[:, 0] = (out[:, 0] + tone) * env * 0.32 * vel
    out[:, 1] = (out[:, 1] - tone * 0.85) * env * 0.32 * vel
    return out


def synth_impact(vel: float = 0.85) -> np.ndarray:
    n = int(1.6 * SR)
    t = np.arange(n, dtype=np.float64) / SR
    freq = 92.0 * np.exp(-t / 0.16) + 34.0
    sub = np.sin(2.0 * math.pi * np.cumsum(freq) / SR) * np.exp(-t / 0.52)
    air = lpf(np.stack([RNG.standard_normal(n), RNG.standard_normal(n)], axis=1), 2400.0) * np.exp(-t[:, None] / 0.42) * 0.25
    out = np.stack([sub, sub], axis=1) * 0.55 + air
    return out * vel


# =============================================================================
# 3. STUDIO BUS FX: STEREO PING-PONG DELAY & STEREO PLATE/HALL REVERB
# =============================================================================

def stereo_ping_pong_delay(sig: np.ndarray, delay_s: float, feedback: float = 0.36, mix: float = 0.22) -> np.ndarray:
    d = max(64, int(delay_s * SR))
    wet = np.zeros_like(sig)
    # Warm filtered source into delay line
    tap = lpf(hpf(sig, 260.0), 4600.0)
    gain = 1.0
    for bounce in range(1, 7):
        shift = bounce * d
        if shift >= sig.shape[0]:
            break
        gain *= feedback
        if bounce % 2 == 1:
            wet[shift:, 0] += tap[:-shift, 1] * gain
            wet[shift:, 1] += tap[:-shift, 0] * gain * 0.65
        else:
            wet[shift:, 0] += tap[:-shift, 0] * gain * 0.65
            wet[shift:, 1] += tap[:-shift, 1] * gain
    return wet * mix


def comb_filter(x: np.ndarray, delay: int, fb: float, damp: float) -> np.ndarray:
    # Fast vectorized IIR comb with gentle lowpass damping via scipy lfilter
    # y[n] = x[n - D] + fb * ((1 - damp)*y[n - D] + damp*y[n - D - 1])
    b = np.zeros(delay + 1, dtype=np.float64)
    b[delay] = 1.0
    a = np.zeros(delay + 2, dtype=np.float64)
    a[0] = 1.0
    a[delay] = -fb * (1.0 - damp)
    a[delay + 1] = -fb * damp
    return lfilter(b, a, x)


def allpass_filter(x: np.ndarray, delay: int, g: float = 0.5) -> np.ndarray:
    b = np.zeros(delay + 1, dtype=np.float64)
    b[0] = -g
    b[delay] = 1.0
    a = np.zeros(delay + 1, dtype=np.float64)
    a[0] = 1.0
    a[delay] = -g
    return lfilter(b, a, x)


def stereo_studio_reverb(sig: np.ndarray, room: float = 0.82, damp: float = 0.38, predelay_ms: float = 22.0) -> np.ndarray:
    """Lush decorrelated stereo hall/plate reverb with clean high-pass input."""
    clean = lpf(hpf(sig, 180.0), 8200.0)
    pd = int((predelay_ms / 1000.0) * SR)
    inp = np.zeros_like(clean)
    if pd < clean.shape[0]:
        inp[pd:] = clean[:-pd]

    mono = 0.5 * (inp[:, 0] + inp[:, 1])
    combs_L = [1116, 1188, 1277, 1356, 1422, 1491]
    combs_R = [1139, 1211, 1300, 1379, 1445, 1514]
    ap_L = [225, 556]
    ap_R = [248, 579]

    outL = np.zeros_like(mono)
    outR = np.zeros_like(mono)
    for d in combs_L:
        outL += comb_filter(mono, d, room, damp)
    for d in combs_R:
        outR += comb_filter(mono, d, room, damp)
    outL *= 1.0 / len(combs_L)
    outR *= 1.0 / len(combs_R)

    for d in ap_L:
        outL = allpass_filter(outL, d, 0.5)
    for d in ap_R:
        outR = allpass_filter(outR, d, 0.5)

    return np.stack([outL, outR], axis=1)


def build_sidechain_envelope(total_len: int, kick_times_s: list[float], depth: float = 0.42, release_s: float = 0.14) -> np.ndarray:
    env = np.ones(total_len, dtype=np.float64)
    if depth <= 0.001 or not kick_times_s:
        return env
    atk_n = int(0.006 * SR)
    rel_n = int(release_s * SR)
    for kt in kick_times_s:
        idx = int(kt * SR)
        if idx < 0 or idx >= total_len:
            continue
        # Quick duck down then smooth musical release back to 1.0
        a_end = min(total_len, idx + atk_n)
        if a_end > idx:
            duck_a = np.linspace(1.0, 1.0 - depth, a_end - idx)
            env[idx:a_end] = np.minimum(env[idx:a_end], duck_a)
        r_start = a_end
        r_end = min(total_len, r_start + rel_n)
        if r_end > r_start:
            curve = np.linspace(0.0, 1.0, r_end - r_start) ** 0.7
            duck_r = (1.0 - depth) + depth * curve
            env[r_start:r_end] = np.minimum(env[r_start:r_end], duck_r)
    return env


# =============================================================================
# 4. MAIN PIPELINE ENTRYPOINT
# =============================================================================

def render_song(spec_path: str, out_wav_path: str) -> None:
    with open(spec_path, 'r', encoding='utf-8') as f:
        spec = json.load(f)

    bpm = float(spec['bpm'])
    beat_s = 60.0 / bpm
    total_beats = float(spec['totalBeats'])
    total_len = int((total_beats + 5.5) * beat_s * SR)

    mix_dry = np.zeros((total_len, 2), dtype=np.float64)
    reverb_send = np.zeros((total_len, 2), dtype=np.float64)
    delay_send = np.zeros((total_len, 2), dtype=np.float64)

    # 1. Render Modern Drums & Track Kick Times for Sidechain Ducking
    drum_bus = np.zeros((total_len, 2), dtype=np.float64)
    kick_times_s = []
    drum_style = spec.get('drumStyle', 'pop')
    for ev in spec.get('drums', []):
        t_s = float(ev['beat']) * beat_s
        idx = int(t_s * SR)
        vel = float(ev.get('vel', 0.85))
        kind = ev['kind']
        if kind == 'kick':
            kick_times_s.append(t_s)
            add_stereo(drum_bus, idx, synth_kick(vel, drum_style))
        elif kind == 'snare':
            sn = synth_snare(vel, drum_style)
            add_stereo(drum_bus, idx, sn)
            add_stereo(reverb_send, idx, sn * 0.22)
        elif kind == 'rim':
            rm = synth_rim(vel)
            add_stereo(drum_bus, idx, rm)
            add_stereo(reverb_send, idx, rm * 0.16)
        elif kind == 'hh_closed':
            add_stereo(drum_bus, idx, synth_hihat(vel, False, float(ev.get('pan', 0.24))))
        elif kind == 'hh_open':
            add_stereo(drum_bus, idx, synth_hihat(vel, True, float(ev.get('pan', 0.24))))
        elif kind == 'shaker':
            add_stereo(drum_bus, idx, synth_shaker(vel, float(ev.get('pan', -0.28))))
        elif kind == 'tom_hi':
            tm = synth_tom(vel, 165.0, -0.3)
            add_stereo(drum_bus, idx, tm)
            add_stereo(reverb_send, idx, tm * 0.24)
        elif kind == 'tom_mid':
            tm = synth_tom(vel, 125.0, 0.05)
            add_stereo(drum_bus, idx, tm)
            add_stereo(reverb_send, idx, tm * 0.24)
        elif kind == 'tom_lo':
            tm = synth_tom(vel, 92.0, 0.35)
            add_stereo(drum_bus, idx, tm)
            add_stereo(reverb_send, idx, tm * 0.24)
        elif kind == 'crash':
            cr = synth_crash(vel, float(ev.get('pan', 0.2)))
            add_stereo(drum_bus, idx, cr)
            add_stereo(reverb_send, idx, cr * 0.36)

    # 2. Transition Risers & Sub-Impacts
    fx_bus = np.zeros((total_len, 2), dtype=np.float64)
    for fx in spec.get('fx', []):
        idx = int(float(fx['beat']) * beat_s * SR)
        if fx['kind'] == 'riser':
            rs = synth_riser(float(fx['durBeats']) * beat_s, float(fx.get('vel', 0.65)))
            add_stereo(fx_bus, idx, rs)
            add_stereo(reverb_send, idx, rs * 0.35)
        elif fx['kind'] == 'impact':
            imp = synth_impact(float(fx.get('vel', 0.85)))
            add_stereo(fx_bus, idx, imp)
            add_stereo(reverb_send, idx, imp * 0.28)

    # Sidechain envelope driven by kicks
    sc_depth = float(spec.get('sidechainDepth', 0.32))
    sc_rel = float(spec.get('sidechainRelease', 0.14))
    sc_env = build_sidechain_envelope(total_len, kick_times_s, sc_depth, sc_rel)

    # 3. Synthesize Modern Electronic Layers (Supersaw Chords, Sub/Reese Bass, Glass Plucks)
    synth_pad_bus = np.zeros((total_len, 2), dtype=np.float64)
    sub_bus = np.zeros((total_len, 2), dtype=np.float64)
    pluck_bus = np.zeros((total_len, 2), dtype=np.float64)

    for n_ev in spec.get('supersaws', []):
        idx = int(float(n_ev['beat']) * beat_s * SR)
        chunk = synth_supersaw_note(
            float(n_ev['pitch']),
            float(n_ev['dur']) * beat_s,
            float(n_ev.get('vel', 0.7)),
            float(n_ev.get('cutoff', 3600.0)),
            float(n_ev.get('attack', 0.025)),
            float(n_ev.get('release', 0.18)),
            float(n_ev.get('detune', 12.0)),
            float(n_ev.get('pan', 0.0)),
        )
        add_stereo(synth_pad_bus, idx, chunk)

    for b_ev in spec.get('subs', []):
        idx = int(float(b_ev['beat']) * beat_s * SR)
        chunk = synth_sub_bass_note(
            float(b_ev['pitch']),
            float(b_ev['dur']) * beat_s,
            float(b_ev.get('vel', 0.85)),
            b_ev.get('style', 'warm'),
        )
        add_stereo(sub_bus, idx, chunk)

    for p_ev in spec.get('plucks', []):
        idx = int(float(p_ev['beat']) * beat_s * SR)
        chunk = synth_glass_pluck(
            float(p_ev['pitch']),
            float(p_ev['dur']) * beat_s,
            float(p_ev.get('vel', 0.75)),
            float(p_ev.get('pan', 0.0)),
            float(p_ev.get('bright', 1.0)),
        )
        add_stereo(pluck_bus, idx, chunk)

    # Sculpt & apply sidechain to synth pads and sub bass
    synth_pad_bus = hpf(synth_pad_bus, 175.0, order=2) * sc_env[:, None]
    synth_pad_bus = widen_stereo(synth_pad_bus, 1.2)
    sub_bus = sub_bus * (0.45 + 0.55 * sc_env[:, None])
    pluck_bus = hpf(pluck_bus, 220.0, order=2)

    reverb_send += synth_pad_bus * 0.34 + pluck_bus * 0.28
    delay_send += pluck_bus * 0.45

    # 4. Load & Sculpt Dry FluidSynth Acoustic Stems
    for stem in spec.get('stems', []):
        raw = load_wav_stereo(stem['wavPath'], total_len)
        hp = float(stem.get('hpf', 0))
        lp = float(stem.get('lpf', 0))
        if hp > 20:
            raw = hpf(raw, hp, order=2)
        if lp > 200:
            raw = lpf(raw, lp, order=2)
        width = float(stem.get('width', 1.0))
        if abs(width - 1.0) > 0.02:
            raw = widen_stereo(raw, width)
        gain = float(stem.get('gain', 1.0))
        raw *= gain
        if stem.get('sidechain', False):
            sc_amt = float(stem.get('sidechainAmt', 0.6))
            raw *= (1.0 - sc_amt) + sc_amt * sc_env[:, None]
        mix_dry += raw
        rev_amt = float(stem.get('reverb', 0.25))
        if rev_amt > 0.001:
            reverb_send += raw * rev_amt
        del_amt = float(stem.get('delay', 0.0))
        if del_amt > 0.001:
            delay_send += raw * del_amt

    # 5. Process Shared Studio Delay & Reverb Buses
    delay_beats = float(spec.get('delayBeats', 0.75))
    delay_out = stereo_ping_pong_delay(delay_send, delay_beats * beat_s, feedback=0.34, mix=0.35)
    reverb_send += delay_out * 0.35

    rev_room = float(spec.get('reverbRoom', 0.80))
    rev_damp = float(spec.get('reverbDamp', 0.36))
    rev_wet = float(spec.get('reverbWet', 0.30))
    reverb_out = stereo_studio_reverb(reverb_send, room=rev_room, damp=rev_damp, predelay_ms=20.0) * rev_wet

    # 6. Combine Buses with Studio Gain Staging & Gentle Warm Analog Glue
    drum_gain = float(spec.get('drumGain', 0.88))
    pad_gain = float(spec.get('padGain', 0.72))
    sub_gain = float(spec.get('subGain', 0.76))
    pluck_gain = float(spec.get('pluckGain', 0.70))

    master = (
        mix_dry
        + drum_bus * drum_gain
        + synth_pad_bus * pad_gain
        + sub_bus * sub_gain
        + pluck_bus * pluck_gain
        + fx_bus * 0.85
        + delay_out
        + reverb_out
    )

    # Clean sub-rumble cut + gentle analog soft-clipping glue (prevents harsh digital overs)
    master = hpf(master, 28.0, order=2)
    rms = float(np.sqrt(np.mean(master ** 2))) + 1e-9
    target_rms = 0.20
    master *= min(2.4, target_rms / rms)
    master = np.tanh(master * 1.08) / math.tanh(1.08)

    # Smooth fade-out tail on final 0.5s
    fade_n = int(0.5 * SR)
    if fade_n < master.shape[0]:
        master[-fade_n:] *= np.linspace(1.0, 0.0, fade_n)[:, None]

    save_wav_stereo(out_wav_path, master)


if __name__ == '__main__':
    if len(sys.argv) != 3:
        print("Usage: studio-dsp.py <spec.json> <output.wav>", file=sys.stderr)
        sys.exit(1)
    render_song(sys.argv[1], sys.argv[2])
