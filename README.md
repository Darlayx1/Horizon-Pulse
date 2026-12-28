# Horizon Pulse

**Horizon Pulse** adalah game rhythm 3D mobile-first (**PWA Landscape**) khusus untuk HP dan tablet dengan lintasan 4 lajur berperspektif 3D, lingkungan 3D realistis (rumah, pepohonan, lampu jalan, bukit, langit dinamis & partikel cuaca), 3 jenis note (**Tap**, **Hold dengan lepas presisi di akhir**, dan **Slide lintas lajur**) lengkap dengan **garis melintang** untuk note bersamaan, **5 lagu bawaan non-repetitif**, serta **Impor Lagu & Mobile Track Editor** yang komprehensif.

## Fitur Utama

- **Dunia 3D Realistis (Three.js WebGL)** — 5 tema bioma berbeda (*Sunlit Morning Village*, *Sakura Breeze Avenue*, *Amber Sunset Boulevard*, *Alpine Autumn Ridge*, *Starlight Twilight Suburb*) dengan tekstur prosedural PBR, objek pooled 60 FPS mobile, dan 3 preset grafis (*Tinggi*, *Seimbang*, *Hemat Baterai*).
- **Gameplay 4 Lajur Touchscreen Multi-Touch**:
  - **Tap Note**: ketuk tepat di garis Perfect.
  - **Hold Note**: tekan kepala note dan **lepas tepat di tutup akhir** (dilengkapi cincin target pengecil) untuk kembali mendapatkan combo.
  - **Slide Note (Geser Lajur)**: ikuti ribbon 3D melengkung antar lajur dengan panduan Guide Orb bercahaya.
  - **Garis Melintang**: setiap 2+ note bersamaan dihubungkan batang cahaya putih-emas dari tepi Note A ke Note B.
  - **Feedback & Combo Progress**: `PERFECT`, `GREAT`, `BAD`, `MISS` (dengan indikator opsional `FAST`/`LATE`), di mana `PERFECT` dan `GREAT` melanjutkan combo dan **Combo Progress** dihitung dari Max/Current Combo terhadap Total Note (100% = Full Combo).
- **5 Lagu Bawaan Non-Repetitif + 2 Tingkat Kesulitan (`Normal` & `Hard`)**:
  1. *Sunlit Morning* (112 BPM — Acoustic Pop)
  2. *Sakura Drift* (126 BPM — City-Pop Funk)
  3. *Amber Boulevard* (120 BPM — Sunset Synth-Pop)
  4. *Autumn Velocity* (138 BPM — Electro-Swing)
  5. *Starlight Overdrive* (152 BPM — Melodic Artcore)
- **Impor Lagu & Mobile Track Editor**:
  - Impor berkas audio perangkat (`.mp3`, `.wav`, `.ogg`, `.m4a`, `.flac`) dengan deteksi **Auto-BPM**, **First-Beat Offset**, dan **Waveform** vertikal.
  - Alat sentuh lengkap: Tap, Hold (tarik panjang), Slide (kurva lintas lajur & handle titik), Select/Move, Erase, **Rekam Langsung (Tap-to-Chart)**, Grid Snap (`1/1`–`1/16` + Bebas), Undo/Redo 50 langkah, Tap Tempo, Offset (ms), Metronome, Kecepatan Putar (`0.5×`–`1.25×`), Mirror Lajur, Quantize, Auto-Chart Draft, Ekspor/Impor `.hpchart.json`, dan **Test 3D Play** langsung dari posisi playhead.

## Menjalankan Proyek

```bash
npm install
npm run dev
```

### Perintah Lainnya

```bash
npm run music:build   # Render ulang 5 lagu bawaan (FluidSynth + FFmpeg) & chart JSON
npm run typecheck     # Pemeriksaan TypeScript strict
npm test              # Uji unit Vitest (JudgmentEngine, EditorStateStore, 5 Chart)
npm run build         # Build produksi PWA ke dist/
```
