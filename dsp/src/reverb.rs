//! Lush 8-channel Hadamard Feedback Delay Network (FDN) reverb with gentle
//! delay-line modulation and an integrated +1 octave granular shimmer loop.

use core::f32::consts::TAU;

use crate::math::{advance_phase, flush_denormal, soft_clip, DcBlocker};

const LINES: usize = 8;
/// Mutually prime delay lengths in samples at 48 kHz (~29ms to ~83ms).
const BASE_DELAYS_48K: [usize; LINES] = [1399, 1667, 1993, 2347, 2719, 3109, 3541, 3989];
/// Independent slow LFO frequencies (Hz) to diffuse metallic comb resonances.
const LFO_RATES: [f32; LINES] = [0.17, 0.23, 0.31, 0.37, 0.43, 0.53, 0.61, 0.71];
/// Granular pitch-shifter ring length for +1 octave shimmer (~85ms at 48 kHz).
const SHIMMER_BUF_LEN: usize = 4096;

pub struct ShimmerReverb {
    lines: [Box<[f32]>; LINES],
    delays: [usize; LINES],
    writes: [usize; LINES],
    damps: [f32; LINES],
    lfo_phases: [f32; LINES],
    // Octave-up shimmer pitch shifter (dual Hann-windowed taps reading at 2x speed)
    shimmer_buf: Box<[f32]>,
    shimmer_write: usize,
    shimmer_phase: f32,
    shimmer_lp: f32,
    dc_l: DcBlocker,
    dc_r: DcBlocker,
}

impl ShimmerReverb {
    pub fn new(sample_rate: f32) -> Self {
        let ratio = (sample_rate / 48_000.0).clamp(0.45, 2.2);
        let delays: [usize; LINES] = core::array::from_fn(|i| {
            ((BASE_DELAYS_48K[i] as f32 * ratio) as usize).max(256)
        });
        let lines: [Box<[f32]>; LINES] =
            core::array::from_fn(|i| vec![0.0; delays[i] + 64].into_boxed_slice());

        Self {
            lines,
            delays,
            writes: [0; LINES],
            damps: [0.0; LINES],
            lfo_phases: core::array::from_fn(|i| (i as f32) * 0.125),
            shimmer_buf: vec![0.0; SHIMMER_BUF_LEN].into_boxed_slice(),
            shimmer_write: 0,
            shimmer_phase: 0.0,
            shimmer_lp: 0.0,
            dc_l: DcBlocker::default(),
            dc_r: DcBlocker::default(),
        }
    }

    #[inline]
    #[allow(clippy::too_many_arguments)]
    pub fn process(
        &mut self,
        in_l: f32,
        in_r: f32,
        inv_sr: f32,
        space: f32,
        shimmer: f32,
        tone: f32,
        freeze: bool,
    ) -> (f32, f32) {
        // Read modulated taps from all 8 FDN lines.
        let mut x = [0.0_f32; LINES];
        let damp_coeff = (0.16 + tone.clamp(0.0, 1.0) * 0.62).clamp(0.12, 0.85);

        for i in 0..LINES {
            let lfo = (advance_phase(&mut self.lfo_phases[i], LFO_RATES[i], inv_sr) * TAU).sin();
            let mod_delay = self.delays[i] as f32 + lfo * 11.5;
            let buf = &self.lines[i];
            let len = buf.len();
            let mut pos = self.writes[i] as f32 - mod_delay;
            if pos < 0.0 {
                pos += len as f32;
            }
            let i0 = (pos as usize) % len;
            let i1 = (i0 + 1) % len;
            let frac = pos - pos.floor();
            let raw = buf[i0] + (buf[i1] - buf[i0]) * frac;

            // 1-pole high-frequency air absorption inside each reverb line.
            self.damps[i] = flush_denormal(self.damps[i] + damp_coeff * (raw - self.damps[i]));
            x[i] = self.damps[i];
        }

        // Fast orthonormal 8x8 Walsh-Hadamard mixing matrix (energy-preserving diffusion).
        let mixed = hadamard_8(x);

        // Compute octave-up (+12 st) shimmer from mono reverb tank sum.
        let mono_tank = (x[0] + x[2] + x[4] + x[6] + x[1] + x[3] + x[5] + x[7]) * 0.16;
        self.shimmer_buf[self.shimmer_write] = mono_tank;
        let sh_out = self.read_octave_up(inv_sr);
        self.shimmer_write = (self.shimmer_write + 1) % SHIMMER_BUF_LEN;
        // Soft lowpass on shimmer keeps upper octave angelic rather than brittle.
        self.shimmer_lp = flush_denormal(self.shimmer_lp + 0.24 * (sh_out - self.shimmer_lp));

        let feedback = if freeze {
            0.9965
        } else {
            // Musical decay curve from intimate room (0.70) to vast cathedral (0.968).
            0.70 + space.clamp(0.0, 1.0).powf(0.65) * 0.268
        };
        let input_gain = if freeze { 0.04 } else { 0.28 };
        let shim_inject = self.shimmer_lp * shimmer.clamp(0.0, 1.0) * 0.34;

        for (i, &mix_val) in mixed.iter().enumerate() {
            let dry_in = if i % 2 == 0 { in_l } else { in_r };
            let sign = if (i / 2) % 2 == 0 { 1.0 } else { -1.0 };
            let next_val = soft_clip(
                mix_val * feedback + (dry_in * sign) * input_gain + shim_inject * sign,
            );
            let len = self.lines[i].len();
            self.lines[i][self.writes[i]] = flush_denormal(next_val);
            self.writes[i] = (self.writes[i] + 1) % len;
        }

        // Stereo decorrelated output tap sum.
        let wet_l = self.dc_l.process((x[0] - x[2] + x[4] - x[6]) * 0.42);
        let wet_r = self.dc_r.process((x[1] - x[3] + x[5] - x[7]) * 0.42);

        let wet_mix = (0.14 + space.clamp(0.0, 1.0) * 0.72).min(0.88);
        let dry_mix = 1.0 - wet_mix * 0.45;
        (in_l * dry_mix + wet_l * wet_mix, in_r * dry_mix + wet_r * wet_mix)
    }

    #[inline]
    fn read_octave_up(&mut self, inv_sr: f32) -> f32 {
        // Dual staggered Hann windows advancing delay backwards at -1x -> net +2x read speed (+1 oct).
        let window_samples = (SHIMMER_BUF_LEN as f32) * 0.75;
        let grain_hz = 1.0 / (window_samples * inv_sr);
        let p_a = advance_phase(&mut self.shimmer_phase, grain_hz, inv_sr);
        let p_b = (p_a + 0.5).fract();

        let delay_a = (1.0 - p_a) * window_samples + 16.0;
        let delay_b = (1.0 - p_b) * window_samples + 16.0;

        let win_a = 0.5 - 0.5 * (p_a * TAU).cos();
        let win_b = 0.5 - 0.5 * (p_b * TAU).cos();

        let s_a = read_ring(&self.shimmer_buf, self.shimmer_write, delay_a);
        let s_b = read_ring(&self.shimmer_buf, self.shimmer_write, delay_b);
        s_a * win_a + s_b * win_b
    }

    pub fn reset(&mut self) {
        for line in &mut self.lines {
            line.fill(0.0);
        }
        self.damps.fill(0.0);
        self.shimmer_buf.fill(0.0);
        self.shimmer_lp = 0.0;
        self.dc_l.reset();
        self.dc_r.reset();
    }
}

/// Fast orthonormal 8x8 Walsh-Hadamard transform (scaled by 1/sqrt(8)).
#[inline]
fn hadamard_8(mut v: [f32; 8]) -> [f32; 8] {
    // Stage 1 (stride 1)
    for i in (0..8).step_by(2) {
        let a = v[i];
        let b = v[i + 1];
        v[i] = a + b;
        v[i + 1] = a - b;
    }
    // Stage 2 (stride 2)
    for i in (0..8).step_by(4) {
        for j in 0..2 {
            let a = v[i + j];
            let b = v[i + j + 2];
            v[i + j] = a + b;
            v[i + j + 2] = a - b;
        }
    }
    // Stage 3 (stride 4)
    for j in 0..4 {
        let a = v[j];
        let b = v[j + 4];
        v[j] = (a + b) * 0.353_553_38;
        v[j + 4] = (a - b) * 0.353_553_38;
    }
    v
}

#[inline]
fn read_ring(buf: &[f32], write_pos: usize, delay: f32) -> f32 {
    let len = buf.len();
    let mut pos = write_pos as f32 - delay;
    while pos < 0.0 {
        pos += len as f32;
    }
    let i0 = (pos as usize) % len;
    let i1 = (i0 + 1) % len;
    let frac = pos - pos.floor();
    buf[i0] + (buf[i1] - buf[i0]) * frac
}
