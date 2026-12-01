# Architecture & DSP Specification

## 1. End-to-End Signal & Control Flow

```mermaid
flowchart LR
  subgraph UI["Main Thread (TypeScript + Canvas 60fps)"]
    SEQ["OrbitSequencer (5 Coprime Phase Rings)"]
    ARP["OrbitalArpeggiator (DRIFT / BLOOM / PENDULUM / CASCADE)"]
    CANVAS["OrbitCanvas (Ridge Sculpting + 12-PC Polygon + Arp Rays)"]
    DECK["DeckController (Pads, Sculpt Sliders, WAV Rec)"]
  end

  subgraph WORKLET["Audio Thread (AudioWorkletProcessor)"]
    BRIDGE["worklet.js (MessagePort + Views)"]
    WASM["dsp.wasm (orbit-dsp Rust Engine)"]
  end

  CANVAS -->|"sculptContour / togglePin"| SEQ
  SEQ -->|"ring triggers + contour"| ARP
  SEQ -->|"trigger + setRingLevel"| BRIDGE
  ARP -->|"rubato pluck/pad triggers"| BRIDGE
  DECK -->|"setParam (smoothed)"| BRIDGE
  BRIDGE -->|"C-ABI FFI (128-frame blocks)"| WASM
  WASM -->|"scope[64] + levels[8] (~30 Hz)"| CANVAS
  WASM -->|"Stereo f32 PCM"| OUT["Web Audio Destination / 16-bit WAV Encoder"]
```

---

## 2. Why Rust + Raw WebAssembly in `AudioWorklet`?

1. **1-Sample Feedback Loops**: Stock Web Audio graph nodes enforce a 128-sample minimum delay inside feedback cycles. Compiling the entire DSP graph into a single Rust module allows true **1-sample feedback**, required for accurate Karplus-Strong string waveguides (`resonator.rs`), Cytomic Zero-Delay-Feedback State Variable Filters (`math.rs`), and cross-coupled stereo no-input mixer oscillation (`feedback.rs`).
2. **Real-Time Determinism (Zero Heap Allocations per Block)**: All delay lines, waveguide buffers, FDN tanks, and telemetry arrays are pre-allocated once inside `Engine::new(sample_rate)`. `Engine::process(frames)` performs zero allocations and zero locks, avoiding garbage-collection dropouts on mobile and desktop browsers.
3. **Zero Header / Hosting Friction**: Instead of relying on `SharedArrayBuffer` (which requires strict `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers that complicate static hosting), `OrbitAudioEngine` fetches `dsp.wasm` on the main thread, transfers the `ArrayBuffer` via `MessagePort` into `worklet.js`, and instantiates WebAssembly directly inside the `AudioWorkletGlobalScope`.

---

## 3. Rust DSP Signal Graph (`dsp/src/`)

```text
[01 SUB]   SubVoice (dual beating sine + 2nd harm + ZDF LP) ─────────┐
[02 DRONE] DroneBank x4 (sine/tri wavefold + fifth + ZDF LP) ────────┼─► Instrument Bus (L/R)
[03 CHORD] ChordPadBank x6 (2-op glass/felt FM + sub + ZDF LP) ──────┤          │
[04 PLUCK] ResonatorBank x6 (1-sample Karplus-Strong + modal BP) ────┘          ▼
                                                                     ┌──────────────────────────┐
[05 WIRE]  Pitch-Locked Velvet Bowed-Glass & Silk-Breath Halo ──────►│ FeedbackLoop + Tape Deck │
           (~3-cent chorus waveguide + 1-pole silk damp + soft SVF)  │ (FREEZE / REV / HALF /   │
                                                                     │  Wow & Flutter / Echo)   │
                                                                     └────────────┬─────────────┘
                                                                                  ▼
                                                                     ┌──────────────────────────┐
                                                                     │ 8-Line Hadamard FDN      │
                                                                     │ + +1 Oct Granular Shimmer│
                                                                     └────────────┬─────────────┘
                                                                                  ▼
                                                                     [DC Blocker + Soft Limiter]
                                                                                  │
                                                                          out_l / out_r
```

### Stability & Headphone Safety Guarantees
- **Denormal Flushing**: Subnormal floats (`|x| < 1e-20` or non-finite values) are flushed to `0.0` inside filter states, feedback waveguides, and FDN lines to prevent CPU spikes during long ambient decays.
- **DC Blocking**: First-order ~10 Hz high-pass blockers (`DcBlocker`) guard the Karplus-Strong loop, the asymmetric no-input feedback loop, the FDN stereo outputs, and the master bus.
- **Bounded Soft Saturation**: Rational Padé `tanh` soft-clipping (`soft_clip`) bounds both internal self-oscillating feedback loops and the master stereo bus within `[-1.05, 1.05]`, verified by automated unit tests under extreme (`100%`) feedback, shimmer, warmth, and drift settings.

---

## 4. WASM C-ABI FFI Contract (`dsp/src/lib.rs`)

| Export | Signature | Purpose |
| :--- | :--- | :--- |
| `engine_new` | `(sample_rate: f32) -> *mut Engine` | Allocates engine state & buffers scaled to host `sampleRate` |
| `engine_free` | `(ptr: *mut Engine)` | Releases boxed `Engine` allocation |
| `engine_process` | `(ptr: *mut Engine, frames: usize)` | Renders up to `512` stereo frames (`128` in standard Web Audio) |
| `engine_set_param` | `(ptr: *mut Engine, id: u32, val: f32)` | Updates smoothed macro (`0..7`), pad (`10..13`), or ring gain (`20..24`) |
| `engine_set_ring_level` | `(ptr: *mut Engine, ring: u32, lvl: f32)` | Streams continuous sculpted contour height `[0, 1]` under playhead |
| `engine_trigger` | `(ptr, voice, freq, vel, pan, decay)` | Excites or retunes `SUB`, `DRONE`, `CHORD`, `PLUCK`, or `WIRE` |
| `engine_reset` | `(ptr: *mut Engine)` | Clears delay, waveguide, tape, and reverb buffers |
| `engine_out_l_ptr` / `r_ptr` | `(ptr: *const Engine) -> *const f32` | Pointers to stereo render buffers in linear WASM memory |
| `engine_scope_ptr` | `(ptr: *const Engine) -> *const f32` | Pointer to 64-point downsampled oscilloscope ring |
| `engine_levels_ptr` | `(ptr: *const Engine) -> *const f32` | Pointer to 8-channel RMS & feedback energy telemetry |

---

## 5. Portability Roadmap

Because `dsp/` has zero Web/DOM dependencies (`core` + `std` math only), the same crate can be reused directly across native targets:
- **Standalone Desktop App (Tauri v2 + `cpal`)**: Wrap `web/` as the UI or drive `orbit_dsp::Engine` directly on a native CoreAudio / WASAPI / ALSA thread.
- **AUv3 / CLAP / VST3 Plugin (`nih-plug`)**: Expose `Engine` parameters and MIDI/internal polyrhythmic modulation inside DAWs.
