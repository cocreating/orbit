# orbit — generative phase & velvet drone instrument

**orbit** (`Generativeplay-R`) is a minimal, portable, **zero-sample** generative ambient, drone, physical-modeling resonator, and velvet harmonic halo instrument. Every sound is synthesized live inside a zero-dependency **Rust → WebAssembly (`wasm32-unknown-unknown`)** DSP engine running in a Web Audio `AudioWorkletProcessor`, paired with an offline-capable PWA visual-as-score canvas.

---

## Design Philosophy

- **All Sounds Synthesized (`0 Samples`)**: No audio samples or static impulse responses. Drones, pads, plucked strings, velvet bowed-glass harmonics, tape degradation, and reverb shimmer are computed sample-by-sample in Rust.
- **Visual Geometry Is the Score**: Five concentric 1px rings rotate at independent (often coprime) step lengths and clock divisions, drifting out of phase and reconverging organically over time while generative arpeggio rays weave into the central 12-pitch-class polygon.
- **Direct Tactile Manipulation**: Draw smooth radial hills directly onto any ring to shape drone swell, harmonic bloom, and note probability—without banks of skeuomorphic knobs.
- **Dual Editorial Polarity**: Toggle between warm archival **Day Paper (`#e8e3da`)** and matte sumi **Night Ink (`#111110`)** with optional procedural grain.

---

## Signal & Voice Architecture

| Ring | Voice | Synthesis Model (Rust WASM) |
| :--- | :--- | :--- |
| **01** | `SUB` | Tectonic sub-fundamental anchor with dual micro-detuned oscillators, 2nd-harmonic saturation, and slow glide |
| **02** | `DRONE` | 4-voice continuous harmonic bed with irrational LFO `TIDE` breathing, triangle/sine wavefolding, and Cytomic ZDF SVF filtering |
| **03** | `CHORD` | 6-voice polyphonic slow-attack glass/felt 2-operator FM + sub harmonic swells feeding the center 12-pitch-class polygon |
| **04** | `PLUCK` | 6-voice 1-sample fractional-delay Karplus-Strong waveguide with pink-noise mallet excitation and sympathetic modal body filter |
| **05** | `WIRE` | Pitch-locked velvet bowed-glass & silk-breath stereo harmonic waveguide (~3-cent binaural chorus spread, silky 1-pole damping, zero harsh overdrive) + live dual-head Hann-windowed stereo tape engine |
| **GEN** | `ARP` | Generative Orbital Arpeggiator (`OFF`, `DRIFT` Brownian walk, `BLOOM` open 5ths/9ths, `PENDULUM`, and contour-driven `CASCADE` rubato harp flurries) |
| **FX** | `SPACE` | 8-channel orthonormal Walsh-Hadamard Feedback Delay Network (FDN) reverb with modulated lines and `+1 oct` granular `SHIMMER` |

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the complete DSP signal graph, WASM C-ABI FFI specification, and memory layout.

---

## Gestures & Controls

### Canvas & Deck Gestures
- **Center `●` / Tap Center Polygon**: Wake or pause the Rust WASM audio engine.
- **Drag Along Any Ring**: Select the ring and sculpt its continuous radial ridge (height controls drone swell, filter brightness, and trigger probability).
- **Tap a Step Node**: Cycle step state: `Ridge probability` → **Pinned (`●` always fires)** → **Silenced (`×`)** → `Ridge`.
- **Voice Strip (`SUB` · `DRONE` · `CHORD` · `PLUCK` · `WIRE`)**:
  - **Click**: Select voice for inspection in the top-left HUD (`STEPS`, clock `DIV`, `MUTE`, `FLAT`).
  - **Double-click**: Mute / unmute voice.
  - **Hold (0.45s) or `Shift` + Click**: Solo voice.
- **`DEAL` (Die)**:
  - **Tap**: Deal fresh organic hills and pins while preserving scale, tempo, and mutes.
  - **Hold (0.5s)**: **Super Shuffle** — generates a completely new piece (tempo, root, scale, coprime step lengths, contours, and space/feedback balance).
- **Performance Pads (`FREEZE`, `DRIFT`, `REV`, `HALF`)**:
  - **Press & Hold**: Momentary live tape/reverb performance effect.
  - **Double-tap or `Shift` + Click**: Latch / unlatch effect.
- **`ARP` (Generative Orbital Arpeggiator)**:
  - **Tap `ARP · <MODE>`** (or press `A`) to cycle `OFF`, `DRIFT`, `BLOOM`, `PENDULUM`, and `CASCADE` (where taller sculpted hills trigger 2–5 note rubato harp/koto flurries).
  - Adjust **`ARP RATE`** and pick modes directly inside `SCULPT`.
- **Top Telemetry Bar**:
  - **Plate (`01`–`05`)**: Cycle curated starting plates (`FIRST LIGHT`, `VELVET HALO`, `STILL WATER`, `GLASS RAIN`, `SALT & SILK`).
  - **Scale / Root & `SCULPT`**: Switch across 7 tunings (`LYDIAN`, `MINOR 9`, `HIRAJOSHI`, `JUST 5-LIM` pure Just Intonation, `DORIAN`, `PENTA`, `PHRYGIAN`) and 9 hairline macro sliders (`SPACE`, `SHIMMER`, `VELVET`, `WARMTH`, `TONE`, `TIDE`, `DRIFT`, `ARP RATE`, `LEVEL`).
  - **`BPM`**: Drag vertically or scroll mousewheel (`28–148 BPM`).
  - **`REC`**: Record bit-accurate 16-bit stereo `.wav` directly from the Rust WASM `AudioWorklet` output.
  - **`LINK`**: Encode the entire patch (ridges, pins, steps, arp mode/rate, tuning, parameters) into a shareable URL hash and copy to clipboard.
  - **`ABOUT` (`/about/`)**: Open the minimal standalone overview & field guide page (shares the Day Paper / Night Ink theme and links directly to each starting plate via `?plate=0`–`4`).

### Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `Space` | Play / Pause audio engine |
| `1` – `5` | Select ring `01 SUB` through `05 WIRE` |
| `A` | Cycle Generative Arpeggiator mode (`OFF` / `DRIFT` / `BLOOM` / `PENDULUM` / `CASCADE`) |
| `D` / `Shift + D` | Deal new ridges / Super Shuffle |
| `F` / `W` / `R` / `H` | Momentary `FREEZE` / `DRIFT` / `REV` / `HALF` |
| `T` | Toggle Day Paper / Night Ink theme |
| `Esc` | Close Field Guide modal |

---

## Project Structure

```text
Generativeplay-R/
├── Cargo.toml                  # Rust workspace & size/speed release profile
├── dsp/                        # Zero-dependency Rust DSP crate (orbit-dsp)
│   ├── Cargo.toml
│   └── src/
│       ├── lib.rs              # Engine orchestrator, WASM C-ABI exports & unit tests
│       ├── math.rs             # Xorshift64* RNG, PinkNoise, Smoother, DcBlocker, ZDF SVF
│       ├── drone.rs            # SubVoice, 4-voice DroneBank, 6-voice ChordPadBank
│       ├── resonator.rs        # 6-voice 1-sample Karplus-Strong + modal body waveguide
│       ├── feedback.rs         # Velvet pitch-locked harmonic halo + dual-head tape loop
│       └── reverb.rs           # 8-channel Hadamard FDN + octave-up shimmer pitch shifter
├── scripts/
│   └── build-dsp.sh            # Compiles wasm32-unknown-unknown --release -> web/public/dsp.wasm
├── docs/
│   └── ARCHITECTURE.md         # Signal flow, WASM FFI contract & portability guide
└── web/                        # TypeScript + Vite offline-ready PWA
    ├── index.html
    ├── about/
    │   └── index.html          # Standalone minimal /about/ overview & guide page
    ├── public/
    │   ├── dsp.wasm            # Compiled release Rust DSP module (~78 KB)
    │   ├── worklet.js          # Zero-allocation AudioWorkletProcessor host
    │   ├── sw.js               # Offline cache-first Service Worker
    │   ├── manifest.webmanifest
    │   └── icon.svg
    └── src/
        ├── main.ts             # App lifecycle, animation loop & PWA registration
        ├── about.ts            # Standalone /about/ theme sync & keyboard shortcut
        ├── audio/              # AudioContext/Worklet bridge, WAV encoder & JI/ET scales
        ├── generative/         # Polyrhythmic OrbitSequencer, OrbitalArpeggiator, Plates & URL codec
        └── ui/                 # High-DPI OrbitCanvas, DeckController & Day/Night CSS
```

---

## Development & Build

### Prerequisites
- **Rust** (`1.75+`) with `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`)
- **Node.js** (`20+`) and `npm`

### Commands

```bash
# 1. Run Rust DSP unit tests & Clippy lints
cargo test
cargo clippy --all-targets -- -D warnings

# 2. Recompile Rust DSP to web/public/dsp.wasm
./scripts/build-dsp.sh

# 3. Start local Vite dev server (http://localhost:5173)
cd web
npm install
npm run dev

# 4. Build portable production PWA bundle (web/dist/)
npm run build
```
