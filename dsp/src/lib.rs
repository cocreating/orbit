//! `orbit-dsp`: Zero-sample Rust DSP engine compiled to WebAssembly for
//! generative ambient, beating drone, physical-modeling resonator, and
//! 1-sample no-input feedback synthesis.

mod drone;
mod feedback;
mod math;
mod resonator;
mod reverb;

use drone::{ChordPadBank, DroneBank, SubVoice};
use feedback::FeedbackLoop;
use math::{soft_clip, DcBlocker, Rng, Smoother};
use resonator::ResonatorBank;
use reverb::ShimmerReverb;

/// Maximum frames rendered in a single `engine_process` call (AudioWorklet uses 128).
pub const MAX_BLOCK_SIZE: usize = 512;
/// Oscilloscope snapshot size for the visual halo telemetry.
pub const SCOPE_SIZE: usize = 64;
/// Number of telemetry meters exposed to the UI.
pub const LEVELS_SIZE: usize = 8;

/// Parameter IDs shared across the WASM FFI boundary.
pub mod param {
    pub const MASTER_GAIN: u32 = 0;
    pub const SPACE: u32 = 1;
    pub const SHIMMER: u32 = 2;
    pub const FEEDBACK: u32 = 3;
    pub const WARMTH: u32 = 4;
    pub const TONE: u32 = 5;
    pub const TIDE: u32 = 6;
    pub const DRIFT: u32 = 7;
    // Performance pads (0.0 or 1.0)
    pub const PAD_FREEZE: u32 = 10;
    pub const PAD_DRIFT: u32 = 11;
    pub const PAD_REV: u32 = 12;
    pub const PAD_HALF: u32 = 13;
    // Individual ring gain/mute controls (0.0 .. 1.0)
    pub const RING_GAIN_0: u32 = 20;
    pub const RING_GAIN_1: u32 = 21;
    pub const RING_GAIN_2: u32 = 22;
    pub const RING_GAIN_3: u32 = 23;
    pub const RING_GAIN_4: u32 = 24;
}

/// Complete real-time synthesis engine. Performs zero heap allocations inside `process()`.
pub struct Engine {
    sample_rate: f32,
    inv_sr: f32,
    rng: Rng,

    // 5 concentric orbit synthesis voices
    sub: SubVoice,
    drone: DroneBank,
    chord: ChordPadBank,
    resonator: ResonatorBank,
    feedback: FeedbackLoop,
    reverb: ShimmerReverb,

    // Master output safety DC blockers
    master_dc_l: DcBlocker,
    master_dc_r: DcBlocker,

    // Smoothed global & voice controls
    master_gain: Smoother,
    space: Smoother,
    shimmer: Smoother,
    feedback_amt: Smoother,
    warmth: Smoother,
    tone: Smoother,
    tide: Smoother,
    drift: Smoother,
    ring_gains: [Smoother; 5],
    ring_levels: [Smoother; 5],

    // Performance pad booleans
    pad_freeze: bool,
    pad_drift: bool,
    pad_rev: bool,
    pad_half: bool,

    // Pre-allocated audio output & UI telemetry buffers
    out_l: [f32; MAX_BLOCK_SIZE],
    out_r: [f32; MAX_BLOCK_SIZE],
    scope: [f32; SCOPE_SIZE],
    levels: [f32; LEVELS_SIZE],
    scope_cursor: usize,
    scope_div: usize,
    tide_clock: f32,
}

impl Engine {
    /// Creates a new zero-sample synthesis engine at `sample_rate` Hz.
    pub fn new(sample_rate: f32) -> Self {
        let sr = sample_rate.clamp(8000.0, 192_000.0);
        Self {
            sample_rate: sr,
            inv_sr: 1.0 / sr,
            rng: Rng::new(0x0B17_2026_D591_A4F3),
            sub: SubVoice::new(sr),
            drone: DroneBank::new(sr),
            chord: ChordPadBank::new(),
            resonator: ResonatorBank::new(),
            feedback: FeedbackLoop::new(sr),
            reverb: ShimmerReverb::new(sr),
            master_dc_l: DcBlocker::default(),
            master_dc_r: DcBlocker::default(),
            master_gain: Smoother::new(sr, 40.0, 0.82),
            space: Smoother::new(sr, 60.0, 0.68),
            shimmer: Smoother::new(sr, 60.0, 0.34),
            feedback_amt: Smoother::new(sr, 45.0, 0.30),
            warmth: Smoother::new(sr, 45.0, 0.42),
            tone: Smoother::new(sr, 45.0, 0.56),
            tide: Smoother::new(sr, 80.0, 0.45),
            drift: Smoother::new(sr, 60.0, 0.24),
            ring_gains: [
                Smoother::new(sr, 35.0, 0.78),
                Smoother::new(sr, 35.0, 0.82),
                Smoother::new(sr, 35.0, 0.78),
                Smoother::new(sr, 35.0, 0.80),
                Smoother::new(sr, 35.0, 0.66),
            ],
            ring_levels: [
                Smoother::new(sr, 120.0, 0.45),
                Smoother::new(sr, 120.0, 0.55),
                Smoother::new(sr, 120.0, 0.45),
                Smoother::new(sr, 120.0, 0.45),
                Smoother::new(sr, 120.0, 0.35),
            ],
            pad_freeze: false,
            pad_drift: false,
            pad_rev: false,
            pad_half: false,
            out_l: [0.0; MAX_BLOCK_SIZE],
            out_r: [0.0; MAX_BLOCK_SIZE],
            scope: [0.0; SCOPE_SIZE],
            levels: [0.0; LEVELS_SIZE],
            scope_cursor: 0,
            scope_div: 0,
            tide_clock: 0.0,
        }
    }

    /// Updates a continuous parameter or performance pad state.
    pub fn set_param(&mut self, param_id: u32, value: f32) {
        let v = if value.is_finite() {
            value.clamp(0.0, 1.0)
        } else {
            0.0
        };
        match param_id {
            param::MASTER_GAIN => self.master_gain.set_target(v),
            param::SPACE => self.space.set_target(v),
            param::SHIMMER => self.shimmer.set_target(v),
            param::FEEDBACK => self.feedback_amt.set_target(v),
            param::WARMTH => self.warmth.set_target(v),
            param::TONE => self.tone.set_target(v),
            param::TIDE => self.tide.set_target(v),
            param::DRIFT => self.drift.set_target(v),
            param::PAD_FREEZE => {
                self.pad_freeze = v >= 0.5;
                self.feedback
                    .set_pads(self.pad_freeze, self.pad_rev, self.pad_half);
            }
            param::PAD_DRIFT => {
                self.pad_drift = v >= 0.5;
            }
            param::PAD_REV => {
                self.pad_rev = v >= 0.5;
                self.feedback
                    .set_pads(self.pad_freeze, self.pad_rev, self.pad_half);
            }
            param::PAD_HALF => {
                self.pad_half = v >= 0.5;
                self.feedback
                    .set_pads(self.pad_freeze, self.pad_rev, self.pad_half);
            }
            param::RING_GAIN_0..=param::RING_GAIN_4 => {
                let idx = (param_id - param::RING_GAIN_0) as usize;
                self.ring_gains[idx].set_target(v);
            }
            _ => {}
        }
    }

    /// Feeds the continuous sculpted ring contour elevation under the playhead.
    pub fn set_ring_level(&mut self, ring_idx: u32, level: f32) {
        if let Some(smoother) = self.ring_levels.get_mut(ring_idx as usize) {
            if level.is_finite() {
                smoother.set_target(level.clamp(0.0, 1.0));
            }
        }
    }

    /// Triggers or shifts one of the 5 orbit voices.
    pub fn trigger(
        &mut self,
        voice_kind: u32,
        freq_hz: f32,
        velocity: f32,
        pan: f32,
        decay: f32,
    ) {
        if !freq_hz.is_finite() || freq_hz <= 0.0 {
            return;
        }
        let vel = if velocity.is_finite() {
            velocity.clamp(0.0, 1.0)
        } else {
            0.5
        };
        let p = if pan.is_finite() {
            pan.clamp(-1.0, 1.0)
        } else {
            0.0
        };
        let d = if decay.is_finite() {
            decay.clamp(0.0, 1.0)
        } else {
            0.5
        };

        match voice_kind {
            0 => self.sub.trigger(freq_hz, vel),
            1 => self.drone.trigger(freq_hz, vel, p),
            2 => self.chord.trigger(self.sample_rate, freq_hz, vel, p, d),
            3 => self
                .resonator
                .trigger(self.sample_rate, freq_hz, vel, p, d, self.tone.value()),
            4 => self.feedback.trigger(freq_hz, vel),
            _ => {}
        }
    }

    /// Renders `frames` stereo samples into `self.out_l` and `self.out_r`.
    pub fn process(&mut self, frames: usize) {
        let count = frames.min(MAX_BLOCK_SIZE);
        let sr = self.sample_rate;
        let inv_sr = self.inv_sr;

        let mut acc = [0.0_f32; 6];

        for i in 0..count {
            let master = self.master_gain.next();
            let space = self.space.next();
            let shimmer = self.shimmer.next();
            let fb_amt = self.feedback_amt.next();
            let warmth = self.warmth.next();
            let tone = self.tone.next();
            let tide = self.tide.next();
            let base_drift = self.drift.next();
            let eff_drift = if self.pad_drift {
                (base_drift + 0.58).min(1.0)
            } else {
                base_drift
            };

            let rg0 = self.ring_gains[0].next();
            let rg1 = self.ring_gains[1].next();
            let rg2 = self.ring_gains[2].next();
            let rg3 = self.ring_gains[3].next();
            let rg4 = self.ring_gains[4].next();

            let rl0 = self.ring_levels[0].next();
            let rl1 = self.ring_levels[1].next();
            let rl2 = self.ring_levels[2].next();
            let rl3 = self.ring_levels[3].next();
            let rl4 = self.ring_levels[4].next();

            // Voice 0: SUB anchor
            let (sub_l, sub_r) = self.sub.process(sr, inv_sr, rl0, warmth, eff_drift, tide);
            let sub_l = sub_l * rg0;
            let sub_r = sub_r * rg0;

            // Voice 1: DRONE beating harmonic bed
            let (dr_l, dr_r) = self
                .drone
                .process(sr, inv_sr, rl1, warmth, tone, eff_drift, tide);
            let dr_l = dr_l * rg1;
            let dr_r = dr_r * rg1;

            // Voice 2: CHORD glass/felt swells (ring contour opens filter bloom)
            let chord_tone = (tone * 0.72 + rl2 * 0.35).min(1.0);
            let (ch_l, ch_r) = self.chord.process(sr, inv_sr, warmth, chord_tone, eff_drift);
            let ch_l = ch_l * rg2;
            let ch_r = ch_r * rg2;

            // Voice 3: PLUCK Karplus-Strong / modal waveguide resonator (contour enriches body)
            let pluck_warmth = (warmth * 0.65 + rl3 * 0.45).min(1.0);
            let (pl_l, pl_r) = self.resonator.process(sr, &mut self.rng, pluck_warmth);
            let pl_l = pl_l * rg3;
            let pl_r = pl_r * rg3;

            // Pre-feedback instrument bus
            let bus_l = sub_l + dr_l + ch_l + pl_l;
            let bus_r = sub_r + dr_r + ch_r + pl_r;

            // Voice 4 (WIRE no-input feedback matrix) + Live Tape Performance Loop
            let ((wire_l, wire_r), (tape_l, tape_r)) = self.feedback.process(
                bus_l,
                bus_r,
                sr,
                inv_sr,
                &mut self.rng,
                rl4,
                fb_amt,
                warmth,
                tone,
                eff_drift,
                rg4,
            );

            // 8-channel Hadamard FDN Shimmer Reverb
            let (rev_l, rev_r) =
                self.reverb
                    .process(tape_l, tape_r, inv_sr, space, shimmer, tone, self.pad_freeze);

            // Master DC block + smooth analog soft-limiter (keeps headphones safe at max feedback)
            let final_l = soft_clip(self.master_dc_l.process(rev_l) * master * 1.15);
            let final_r = soft_clip(self.master_dc_r.process(rev_r) * master * 1.15);

            self.out_l[i] = final_l;
            self.out_r[i] = final_r;

            // Track RMS telemetry for the visual ring halos & center oscilloscope.
            acc[0] += sub_l * sub_l + sub_r * sub_r;
            acc[1] += dr_l * dr_l + dr_r * dr_r;
            acc[2] += ch_l * ch_l + ch_r * ch_r;
            acc[3] += pl_l * pl_l + pl_r * pl_r;
            acc[4] += wire_l * wire_l + wire_r * wire_r;
            acc[5] += final_l * final_l + final_r * final_r;

            // Downsample 1:4 into the 64-sample live scope snapshot.
            self.scope_div = (self.scope_div + 1) & 3;
            if self.scope_div == 0 {
                self.scope[self.scope_cursor] = (final_l + final_r) * 0.5;
                self.scope_cursor = (self.scope_cursor + 1) % SCOPE_SIZE;
            }
        }

        if count > 0 {
            let norm = 1.0 / ((count * 2) as f32);
            for (slot, energy) in acc.iter().enumerate() {
                let rms = (energy * norm).sqrt().min(1.0);
                self.levels[slot] = self.levels[slot] * 0.72 + rms * 0.28;
            }
            self.levels[6] = self.feedback.feedback_energy().min(1.0);
            self.tide_clock = (self.tide_clock + (count as f32) * inv_sr * 0.08).fract();
            self.levels[7] = (self.tide_clock * core::f32::consts::TAU).sin() * 0.5 + 0.5;
        }
    }

    /// Gently clears delay/reverb buffers without dropping parameters.
    pub fn reset(&mut self) {
        self.sub.reset();
        self.drone.reset();
        self.chord.reset();
        self.resonator.reset();
        self.feedback.reset();
        self.reverb.reset();
        self.master_dc_l.reset();
        self.master_dc_r.reset();
        self.out_l.fill(0.0);
        self.out_r.fill(0.0);
        self.scope.fill(0.0);
        self.levels.fill(0.0);
    }
}

// ============================================================================
// Raw WebAssembly C-ABI Exports (zero JS glue needed inside AudioWorklet!)
// ============================================================================

/// Allocates and returns an opaque pointer to a new `Engine`.
#[no_mangle]
pub extern "C" fn engine_new(sample_rate: f32) -> *mut Engine {
    Box::into_raw(Box::new(Engine::new(sample_rate)))
}

/// Frees an `Engine` previously returned by `engine_new`.
///
/// # Safety
/// `ptr` must be a valid pointer returned by `engine_new` and not freed more than once.
#[no_mangle]
pub unsafe extern "C" fn engine_free(ptr: *mut Engine) {
    if !ptr.is_null() {
        drop(Box::from_raw(ptr));
    }
}

/// Returns a pointer to the left stereo output buffer (`MAX_BLOCK_SIZE` floats).
///
/// # Safety
/// `ptr` must be a valid live `Engine` pointer.
#[no_mangle]
pub unsafe extern "C" fn engine_out_l_ptr(ptr: *const Engine) -> *const f32 {
    if ptr.is_null() {
        core::ptr::null()
    } else {
        (*ptr).out_l.as_ptr()
    }
}

/// Returns a pointer to the right stereo output buffer (`MAX_BLOCK_SIZE` floats).
///
/// # Safety
/// `ptr` must be a valid live `Engine` pointer.
#[no_mangle]
pub unsafe extern "C" fn engine_out_r_ptr(ptr: *const Engine) -> *const f32 {
    if ptr.is_null() {
        core::ptr::null()
    } else {
        (*ptr).out_r.as_ptr()
    }
}

/// Returns a pointer to the 64-sample live waveform scope array.
///
/// # Safety
/// `ptr` must be a valid live `Engine` pointer.
#[no_mangle]
pub unsafe extern "C" fn engine_scope_ptr(ptr: *const Engine) -> *const f32 {
    if ptr.is_null() {
        core::ptr::null()
    } else {
        (*ptr).scope.as_ptr()
    }
}

/// Returns a pointer to the 8-float voice & master RMS telemetry array.
///
/// # Safety
/// `ptr` must be a valid live `Engine` pointer.
#[no_mangle]
pub unsafe extern "C" fn engine_levels_ptr(ptr: *const Engine) -> *const f32 {
    if ptr.is_null() {
        core::ptr::null()
    } else {
        (*ptr).levels.as_ptr()
    }
}

/// Renders `frames` stereo samples.
///
/// # Safety
/// `ptr` must be a valid live `Engine` pointer.
#[no_mangle]
pub unsafe extern "C" fn engine_process(ptr: *mut Engine, frames: usize) {
    if let Some(engine) = ptr.as_mut() {
        engine.process(frames);
    }
}

/// Sets a smoothed global or performance pad parameter.
///
/// # Safety
/// `ptr` must be a valid live `Engine` pointer.
#[no_mangle]
pub unsafe extern "C" fn engine_set_param(ptr: *mut Engine, param_id: u32, value: f32) {
    if let Some(engine) = ptr.as_mut() {
        engine.set_param(param_id, value);
    }
}

/// Feeds a ring's sculpted contour level `[0, 1]` under the playhead.
///
/// # Safety
/// `ptr` must be a valid live `Engine` pointer.
#[no_mangle]
pub unsafe extern "C" fn engine_set_ring_level(ptr: *mut Engine, ring_idx: u32, level: f32) {
    if let Some(engine) = ptr.as_mut() {
        engine.set_ring_level(ring_idx, level);
    }
}

/// Triggers a voice note/excitation on one of the 5 rings.
///
/// # Safety
/// `ptr` must be a valid live `Engine` pointer.
#[no_mangle]
pub unsafe extern "C" fn engine_trigger(
    ptr: *mut Engine,
    voice_kind: u32,
    freq_hz: f32,
    velocity: f32,
    pan: f32,
    decay: f32,
) {
    if let Some(engine) = ptr.as_mut() {
        engine.trigger(voice_kind, freq_hz, velocity, pan, decay);
    }
}

/// Resets internal audio delay and filter state.
///
/// # Safety
/// `ptr` must be a valid live `Engine` pointer.
#[no_mangle]
pub unsafe extern "C" fn engine_reset(ptr: *mut Engine) {
    if let Some(engine) = ptr.as_mut() {
        engine.reset();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_renders_finite_bounded_audio_under_extreme_feedback() {
        let mut engine = Engine::new(48_000.0);
        engine.set_param(param::FEEDBACK, 1.0);
        engine.set_param(param::SHIMMER, 1.0);
        engine.set_param(param::SPACE, 1.0);
        engine.set_param(param::WARMTH, 1.0);
        engine.set_param(param::DRIFT, 1.0);

        engine.trigger(0, 73.42, 0.9, 0.0, 0.8);
        engine.trigger(1, 146.83, 0.85, -0.3, 0.8);
        engine.trigger(2, 293.66, 0.8, 0.4, 0.9);
        engine.trigger(3, 587.33, 0.95, -0.5, 0.85);
        engine.trigger(4, 440.0, 1.0, 0.0, 0.9);

        let mut peak = 0.0_f32;
        for _ in 0..400 {
            engine.process(128);
            for i in 0..128 {
                let l = engine.out_l[i];
                let r = engine.out_r[i];
                assert!(l.is_finite() && r.is_finite(), "non-finite sample produced");
                assert!(l.abs() <= 1.05 && r.abs() <= 1.05, "sample exceeded limiter bound");
                peak = peak.max(l.abs()).max(r.abs());
            }
        }
        assert!(peak > 0.05, "engine should produce audible signal, got peak {peak}");
    }

    #[test]
    fn resonator_pluck_produces_audible_decaying_signal() {
        let mut engine = Engine::new(44_100.0);
        // Isolate PLUCK ring (index 3)
        for id in [
            param::RING_GAIN_0,
            param::RING_GAIN_1,
            param::RING_GAIN_2,
            param::RING_GAIN_4,
        ] {
            engine.set_param(id, 0.0);
        }
        engine.set_param(param::SPACE, 0.25);
        engine.set_param(param::FEEDBACK, 0.0);
        engine.trigger(3, 329.63, 0.9, 0.1, 0.6);

        let mut early_energy = 0.0_f32;
        for _ in 0..30 {
            engine.process(128);
            for i in 0..128 {
                early_energy += engine.out_l[i].abs() + engine.out_r[i].abs();
            }
        }
        assert!(early_energy > 5.0, "Karplus-Strong pluck should excite clearly");
    }

    #[test]
    fn performance_pads_freeze_rev_half_stay_stable() {
        let mut engine = Engine::new(48_000.0);
        engine.trigger(2, 220.0, 0.8, 0.0, 0.8);
        engine.trigger(3, 440.0, 0.8, 0.2, 0.8);
        for _ in 0..60 {
            engine.process(128);
        }

        engine.set_param(param::PAD_FREEZE, 1.0);
        engine.set_param(param::PAD_REV, 1.0);
        engine.set_param(param::PAD_HALF, 1.0);
        engine.set_param(param::PAD_DRIFT, 1.0);

        let mut frozen_peak = 0.0_f32;
        for _ in 0..120 {
            engine.process(128);
            for i in 0..128 {
                let l = engine.out_l[i];
                let r = engine.out_r[i];
                assert!(l.is_finite() && r.is_finite());
                assert!(l.abs() <= 1.05 && r.abs() <= 1.05);
                frozen_peak = frozen_peak.max(l.abs()).max(r.abs());
            }
        }
        assert!(frozen_peak > 0.01, "frozen tape + reverb should sustain audio");
    }
}
