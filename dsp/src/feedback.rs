//! Ring 4 (WIRE): 1-sample stereo No-Input Feedback Matrix & Live Tape Loop.
//!
//! Combines two intertwined analog-inspired systems:
//! 1. A cross-coupled stereo resonant feedback loop (self-oscillating overtones,
//!    beating harmonics, pink-noise air, and warm nonlinear saturation).
//! 2. A click-free dual-head crossfaded stereo tape buffer powering the live
//!    performance pads: `FREEZE`, `DRIFT` (wow/flutter), `REV`, and `HALF`.

use core::f32::consts::TAU;

use crate::math::{
    advance_phase, flush_denormal, soft_clip, warm_saturate, DcBlocker, PinkNoise, Rng, Smoother,
    ZdfSvf,
};

/// Stereo circular tape buffer length (~3.5s at 48 kHz).
const TAPE_LEN: usize = 168_000;
/// Short feedback waveguide length for resonant no-input beating (~85ms at 48 kHz).
const FB_LEN: usize = 4096;

pub struct FeedbackLoop {
    // 1-sample cross-coupled no-input resonant delay lines
    fb_l: Box<[f32]>,
    fb_r: Box<[f32]>,
    fb_write: usize,
    svf_l: ZdfSvf,
    svf_r: ZdfSvf,
    dc_l: DcBlocker,
    dc_r: DcBlocker,
    res_freq: Smoother,
    excite_env: f32,
    pink: PinkNoise,

    // Stereo performance tape buffer (FREEZE / REV / HALF / DRIFT)
    tape_l: Box<[f32]>,
    tape_r: Box<[f32]>,
    tape_write: usize,
    read_pos_a: f32,
    read_pos_b: f32,
    grain_phase: f32,
    wow_phase: f32,
    flutter_phase: f32,

    // Smoothed pad states for zero-click transitions
    freeze_mix: Smoother,
    tape_fx_mix: Smoother,
    playback_rate: Smoother,
    energy: f32,
}

impl FeedbackLoop {
    pub fn new(sample_rate: f32) -> Self {
        Self {
            fb_l: vec![0.0; FB_LEN].into_boxed_slice(),
            fb_r: vec![0.0; FB_LEN].into_boxed_slice(),
            fb_write: 0,
            svf_l: ZdfSvf::default(),
            svf_r: ZdfSvf::default(),
            dc_l: DcBlocker::default(),
            dc_r: DcBlocker::default(),
            res_freq: Smoother::new(sample_rate, 180.0, 293.66), // D4
            excite_env: 0.0,
            pink: PinkNoise::default(),
            tape_l: vec![0.0; TAPE_LEN].into_boxed_slice(),
            tape_r: vec![0.0; TAPE_LEN].into_boxed_slice(),
            tape_write: 0,
            read_pos_a: 0.0,
            read_pos_b: 0.0,
            grain_phase: 0.0,
            wow_phase: 0.0,
            flutter_phase: 0.31,
            freeze_mix: Smoother::new(sample_rate, 45.0, 0.0),
            tape_fx_mix: Smoother::new(sample_rate, 45.0, 0.0),
            playback_rate: Smoother::new(sample_rate, 55.0, 1.0),
            energy: 0.0,
        }
    }

    /// Tunes the resonant feedback matrix to a scale pitch and injects a gentle burst.
    pub fn trigger(&mut self, freq_hz: f32, velocity: f32) {
        self.res_freq.set_target(freq_hz.clamp(95.0, 2400.0));
        self.excite_env = (self.excite_env + velocity.clamp(0.05, 1.0) * 0.75).min(1.0);
    }

    pub fn set_pads(&mut self, freeze: bool, reverse: bool, half: bool) {
        self.freeze_mix.set_target(if freeze { 1.0 } else { 0.0 });
        let fx_active = freeze || reverse || half;
        self.tape_fx_mix.set_target(if fx_active { 1.0 } else { 0.0 });

        let speed = if half { 0.5 } else { 1.0 };
        let dir = if reverse { -1.0 } else { 1.0 };
        self.playback_rate.set_target(speed * dir);
    }

    #[inline]
    pub fn feedback_energy(&self) -> f32 {
        self.energy
    }

    /// Processes the 1-sample No-Input Feedback / Wire texture voice AND applies
    /// live stereo tape modulation / FREEZE / REV / HALF to the composite instrument bus.
    ///
    /// Returns `((wire_l, wire_r), (bus_l, bus_r))`.
    #[inline]
    #[allow(clippy::too_many_arguments)]
    pub fn process(
        &mut self,
        bus_in_l: f32,
        bus_in_r: f32,
        sample_rate: f32,
        inv_sr: f32,
        rng: &mut Rng,
        ring_level: f32,
        feedback_amt: f32,
        warmth: f32,
        tone: f32,
        drift: f32,
        wire_gain: f32,
    ) -> ((f32, f32), (f32, f32)) {
        // --- 1. Analog Wow & Flutter modulation ---
        let wow = (advance_phase(&mut self.wow_phase, 0.34 + drift * 0.65, inv_sr) * TAU).sin();
        let flutter =
            (advance_phase(&mut self.flutter_phase, 5.4 + drift * 3.8, inv_sr) * TAU).sin();
        let mod_depth = 0.0015 + drift * 0.022;
        let pitch_wobble = 1.0 + wow * mod_depth + flutter * (mod_depth * 0.18);

        // --- 2. 1-Sample Stereo No-Input Feedback Matrix (Ring 4: WIRE) ---
        let tune_hz = self.res_freq.next() * pitch_wobble;
        // Left & right waveguides slightly offset by a golden/harmonic ratio for lush beating.
        let delay_l = (sample_rate / tune_hz).clamp(16.0, (FB_LEN - 8) as f32);
        let delay_r = (delay_l * 1.007 + 3.0 + wow * (2.5 + drift * 14.0))
            .clamp(16.0, (FB_LEN - 8) as f32);

        let tap_l = read_interp(&self.fb_l, self.fb_write, delay_l);
        let tap_r = read_interp(&self.fb_r, self.fb_write, delay_r);

        // Cross-couple L & R like two feedback channels on a no-input mixer.
        let cross_l = tap_l * 0.78 - tap_r * 0.24;
        let cross_r = tap_r * 0.78 + tap_l * 0.24;

        let filter_hz = (tune_hz * (1.2 + tone * 2.4)).clamp(140.0, 5600.0);
        let res = (0.42 + feedback_amt * 0.46 + ring_level * 0.08).clamp(0.2, 0.93);
        let f_l = self.svf_l.process(cross_l, filter_hz, res, sample_rate);
        let f_r = self.svf_r.process(cross_r, filter_hz * 1.03, res, sample_rate);

        // Blend resonant bandpass whistle + warm lowpass body.
        let shaped_l = f_l.bp * (0.45 + feedback_amt * 0.40) + f_l.lp * 0.45;
        let shaped_r = f_r.bp * (0.45 + feedback_amt * 0.40) + f_r.lp * 0.45;

        // Subtle pink-noise room/tape air + triggered bursts + tiny bleed from main bus.
        let air = self.pink.next(rng) * (0.018 + ring_level * 0.045 + self.excite_env * 0.22);
        let air_r = self.pink.next(rng) * (0.018 + ring_level * 0.045 + self.excite_env * 0.22);
        self.excite_env *= (-inv_sr * 7.5).exp();

        // Loop gain goes smoothly from gentle shimmer into musical self-oscillation.
        let loop_gain = (0.42 + feedback_amt * 0.56 + ring_level * 0.07).min(1.045);
        let drive = 0.65 + warmth * 1.35 + feedback_amt * 1.1;

        let next_fb_l = self.dc_l.process(warm_saturate(
            shaped_l * loop_gain + air + bus_in_l * (0.06 + feedback_amt * 0.14),
            drive,
        ));
        let next_fb_r = self.dc_r.process(warm_saturate(
            shaped_r * loop_gain + air_r + bus_in_r * (0.06 + feedback_amt * 0.14),
            drive,
        ));

        self.fb_l[self.fb_write] = flush_denormal(next_fb_l);
        self.fb_r[self.fb_write] = flush_denormal(next_fb_r);
        self.fb_write = (self.fb_write + 1) % FB_LEN;

        let wire_scale = (0.14 + ring_level * 0.55 + feedback_amt * 0.38) * wire_gain * 0.42;
        let wire_l = soft_clip(next_fb_l * wire_scale);
        let wire_r = soft_clip(next_fb_r * wire_scale);

        self.energy = self.energy * 0.997 + ((wire_l.abs() + wire_r.abs()) * 0.5) * 0.003;

        // --- 3. Live Stereo Performance Tape Buffer (FREEZE / REV / HALF / DRIFT) ---
        let combined_l = bus_in_l + wire_l;
        let combined_r = bus_in_r + wire_r;

        let freeze_w = self.freeze_mix.next();
        let fx_w = self.tape_fx_mix.next();
        let rate = self.playback_rate.next() * (1.0 + wow * (drift * 0.014) + flutter * (drift * 0.003));

        // Continuously write unless FROZEN (soft-blend write when entering/exiting freeze).
        let write_blend = 1.0 - freeze_w;
        if write_blend > 0.001 {
            let old_l = self.tape_l[self.tape_write];
            let old_r = self.tape_r[self.tape_write];
            self.tape_l[self.tape_write] =
                flush_denormal(old_l * freeze_w + combined_l * write_blend);
            self.tape_r[self.tape_write] =
                flush_denormal(old_r * freeze_w + combined_r * write_blend);
            self.tape_write = (self.tape_write + 1) % TAPE_LEN;
        }

        // Dual staggered Hann-windowed tape heads (~0.75s window) guarantee click-free
        // FREEZE loops, smooth REV reversal, and creamy HALF-speed octave drops!
        let grain_hz = if freeze_w > 0.5 { 1.15 } else { 1.65 };
        let prev_gp = self.grain_phase;
        let gp = advance_phase(&mut self.grain_phase, grain_hz, inv_sr);

        // Anchor each head near the current write pointer when its Hann window crosses zero.
        let anchor_offset = (sample_rate * 0.85).min((TAPE_LEN - 1024) as f32);
        if gp < prev_gp {
            self.read_pos_a = wrap_f32(self.tape_write as f32 - anchor_offset, TAPE_LEN as f32);
        }
        let prev_gp_b = (prev_gp + 0.5).fract();
        let gp_b = (gp + 0.5).fract();
        if gp_b < prev_gp_b {
            self.read_pos_b =
                wrap_f32(self.tape_write as f32 - anchor_offset * 0.62, TAPE_LEN as f32);
        }

        self.read_pos_a = wrap_f32(self.read_pos_a + rate, TAPE_LEN as f32);
        self.read_pos_b = wrap_f32(self.read_pos_b + rate, TAPE_LEN as f32);

        let win_a = 0.5 - 0.5 * (gp * TAU).cos();
        let win_b = 0.5 - 0.5 * (gp_b * TAU).cos();

        let (ta_l, ta_r) = read_stereo_interp(&self.tape_l, &self.tape_r, self.read_pos_a);
        let (tb_l, tb_r) = read_stereo_interp(&self.tape_l, &self.tape_r, self.read_pos_b);

        let tape_l = ta_l * win_a + tb_l * win_b;
        let tape_r = ta_r * win_a + tb_r * win_b;

        // Subtle ambient tape echo bleed even when pads are idle (scaled by drift/feedback).
        let echo_delay = (sample_rate * (0.37 + wow * 0.008 * (0.3 + drift))).min((TAPE_LEN - 64) as f32);
        let echo_l = read_interp(&self.tape_l, self.tape_write, echo_delay);
        let echo_r = read_interp(&self.tape_r, self.tape_write, echo_delay * 1.18);
        let echo_mix = 0.08 + drift * 0.18 + feedback_amt * 0.10;

        let dry_l = combined_l + echo_l * echo_mix;
        let dry_r = combined_r + echo_r * echo_mix;

        // Crossfade seamlessly between live bus and performance tape heads (FREEZE/REV/HALF).
        let out_l = dry_l * (1.0 - fx_w * 0.85) + tape_l * (fx_w * 1.05);
        let out_r = dry_r * (1.0 - fx_w * 0.85) + tape_r * (fx_w * 1.05);

        ((wire_l, wire_r), (out_l, out_r))
    }

    pub fn reset(&mut self) {
        self.fb_l.fill(0.0);
        self.fb_r.fill(0.0);
        self.tape_l.fill(0.0);
        self.tape_r.fill(0.0);
        self.svf_l.reset();
        self.svf_r.reset();
        self.dc_l.reset();
        self.dc_r.reset();
        self.excite_env = 0.0;
        self.energy = 0.0;
    }
}

#[inline]
fn wrap_f32(pos: f32, len: f32) -> f32 {
    let mut p = pos % len;
    if p < 0.0 {
        p += len;
    }
    p
}

#[inline]
fn read_interp(buf: &[f32], write_pos: usize, delay: f32) -> f32 {
    let len = buf.len();
    let pos = wrap_f32(write_pos as f32 - delay, len as f32);
    let i0 = (pos as usize) % len;
    let i1 = (i0 + 1) % len;
    let frac = pos - pos.floor();
    buf[i0] + (buf[i1] - buf[i0]) * frac
}

#[inline]
fn read_stereo_interp(buf_l: &[f32], buf_r: &[f32], pos: f32) -> (f32, f32) {
    let len = buf_l.len();
    let i0 = (pos as usize) % len;
    let i1 = (i0 + 1) % len;
    let frac = pos - pos.floor();
    let l = buf_l[i0] + (buf_l[i1] - buf_l[i0]) * frac;
    let r = buf_r[i0] + (buf_r[i1] - buf_r[i0]) * frac;
    (l, r)
}
