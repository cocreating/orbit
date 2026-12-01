//! Ring 4 (WIRE): Soft, sensual velvet bowed-glass / silk-breath harmonic halo
//! paired with a click-free dual-head Hann-windowed stereo tape engine.
//!
//! Strictly pitch-locked to the active musical scale with ~3-cent binaural
//! chorus warmth, silky 1-pole damping, and zero harsh recursive overdrive.

use core::f32::consts::TAU;

use crate::math::{
    advance_phase, flush_denormal, soft_clip, DcBlocker, PinkNoise, Rng, Smoother, ZdfSvf,
};

/// Stereo circular tape buffer length (~3.5s at 48 kHz).
const TAPE_LEN: usize = 168_000;
/// Pitch-locked stereo harmonic waveguide length (~85ms at 48 kHz).
const FB_LEN: usize = 4096;

pub struct FeedbackLoop {
    // Pitch-locked silky stereo harmonic waveguides (Ring 4: WIRE)
    fb_l: Box<[f32]>,
    fb_r: Box<[f32]>,
    fb_write: usize,
    damp_l: f32,
    damp_r: f32,
    breath_lp_l: f32,
    breath_lp_r: f32,
    svf_l: ZdfSvf,
    svf_r: ZdfSvf,
    dc_l: DcBlocker,
    dc_r: DcBlocker,
    res_freq: Smoother,
    excite_env: f32,
    breath_lfo: f32,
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
            damp_l: 0.0,
            damp_r: 0.0,
            breath_lp_l: 0.0,
            breath_lp_r: 0.0,
            svf_l: ZdfSvf::default(),
            svf_r: ZdfSvf::default(),
            dc_l: DcBlocker::default(),
            dc_r: DcBlocker::default(),
            // Smooth 320ms portamento so harmonic shifts glide like bowed glass
            res_freq: Smoother::new(sample_rate, 320.0, 293.66), // D4
            excite_env: 0.0,
            breath_lfo: 0.17,
            pink: PinkNoise::default(),
            tape_l: vec![0.0; TAPE_LEN].into_boxed_slice(),
            tape_r: vec![0.0; TAPE_LEN].into_boxed_slice(),
            tape_write: 0,
            read_pos_a: 0.0,
            read_pos_b: 0.0,
            grain_phase: 0.0,
            wow_phase: 0.0,
            flutter_phase: 0.31,
            freeze_mix: Smoother::new(sample_rate, 55.0, 0.0),
            tape_fx_mix: Smoother::new(sample_rate, 55.0, 0.0),
            playback_rate: Smoother::new(sample_rate, 65.0, 1.0),
            energy: 0.0,
        }
    }

    /// Smoothly glides the velvet resonator to a musical scale pitch with soft breath swell.
    pub fn trigger(&mut self, freq_hz: f32, velocity: f32) {
        self.res_freq.set_target(freq_hz.clamp(110.0, 1480.0));
        self.excite_env = (self.excite_env + velocity.clamp(0.05, 1.0) * 0.45).min(0.85);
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

    /// Processes the soft, pitch-locked velvet harmonic halo (Ring 4: WIRE)
    /// and applies live stereo tape modulation / FREEZE / REV / HALF to the bus.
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
        // --- 1. Subtle, musical analog Wow & Flutter ---
        let wow = (advance_phase(&mut self.wow_phase, 0.28 + drift * 0.42, inv_sr) * TAU).sin();
        let flutter =
            (advance_phase(&mut self.flutter_phase, 4.6 + drift * 2.4, inv_sr) * TAU).sin();
        let breath =
            (advance_phase(&mut self.breath_lfo, 0.075 + drift * 0.08, inv_sr) * TAU).sin() * 0.5
                + 0.5;

        // --- 2. Pitch-Locked Velvet Bowed-Glass & Silk-Breath Resonator (Ring 4: WIRE) ---
        // Gentle ±4-cent micro-vibrato keeps the resonance lush and strictly in key.
        let micro_vib = 1.0 + wow * (0.0006 + drift * 0.0024);
        let tune_hz = self.res_freq.next() * micro_vib;

        // Compensate 1-pole loop damping phase delay (~0.5 samples) for accurate pitch lock.
        // Right channel uses a pure ~3-cent binaural chorus spread (1.0018x), never out of key.
        let delay_l = (sample_rate / tune_hz - 0.5).clamp(16.0, (FB_LEN - 8) as f32);
        let delay_r = (sample_rate / (tune_hz * 1.0018) - 0.5).clamp(16.0, (FB_LEN - 8) as f32);

        let tap_l = read_interp(&self.fb_l, self.fb_write, delay_l);
        let tap_r = read_interp(&self.fb_r, self.fb_write, delay_r);

        // Silky 1-pole high-frequency absorption inside the loop removes all harsh buzz.
        let silk_damp = (0.12 + tone * 0.28).clamp(0.10, 0.42);
        self.damp_l = flush_denormal(self.damp_l + silk_damp * (tap_l - self.damp_l));
        self.damp_r = flush_denormal(self.damp_r + silk_damp * (tap_r - self.damp_r));

        // Gentle warm stereo cross-bloom (positive phase, no chaotic cancellation).
        let bloom_l = self.damp_l * 0.92 + self.damp_r * 0.08;
        let bloom_r = self.damp_r * 0.92 + self.damp_l * 0.08;

        // Warm, low-passed pink-noise "silk breath" exciter (no sharp white hiss).
        let raw_air_l = self.pink.next(rng);
        let raw_air_r = self.pink.next(rng);
        self.breath_lp_l = flush_denormal(self.breath_lp_l + 0.075 * (raw_air_l - self.breath_lp_l));
        self.breath_lp_r = flush_denormal(self.breath_lp_r + 0.075 * (raw_air_r - self.breath_lp_r));

        let breath_gain = (0.012 + ring_level * 0.032 + self.excite_env * 0.085)
            * (0.65 + 0.35 * breath);
        self.excite_env *= (-inv_sr * 2.8).exp();

        // Sympathetic harmonic bleed from the main instrument bus excites the glass waveguide softly.
        let symp = 0.035 + feedback_amt * 0.065;
        // Loop decay stays strictly below clipping: lush endless sustain without harsh distortion.
        let loop_gain = (0.68 + feedback_amt * 0.255 + ring_level * 0.035).min(0.968);

        let next_fb_l = self.dc_l.process(soft_clip(
            (bloom_l * loop_gain + self.breath_lp_l * breath_gain + bus_in_l * symp) * 0.92,
        ));
        let next_fb_r = self.dc_r.process(soft_clip(
            (bloom_r * loop_gain + self.breath_lp_r * breath_gain + bus_in_r * symp) * 0.92,
        ));

        self.fb_l[self.fb_write] = flush_denormal(next_fb_l);
        self.fb_r[self.fb_write] = flush_denormal(next_fb_r);
        self.fb_write = (self.fb_write + 1) % FB_LEN;

        // Post-waveguide harmonic sculpting: locked strictly to fundamental/octave warmth.
        let harmonic_mul = 1.0 + tone * 1.0; // smooth 1.0x (fundamental) to 2.0x (pure octave)
        let filt_hz = (tune_hz * harmonic_mul).clamp(160.0, 2600.0);
        let soft_res = (0.18 + warmth * 0.22 + feedback_amt * 0.14).clamp(0.15, 0.54);
        let f_l = self.svf_l.process(next_fb_l, filt_hz, soft_res, sample_rate);
        let f_r = self.svf_r.process(next_fb_r, filt_hz, soft_res, sample_rate);

        // Mostly silky low-pass body with a whisper of resonant glass halo.
        let velvet_l = f_l.lp * 0.78 + f_l.bp * 0.22;
        let velvet_r = f_r.lp * 0.78 + f_r.bp * 0.22;

        let wire_scale = (0.16 + ring_level * 0.46 + feedback_amt * 0.28) * wire_gain * 0.36;
        let wire_l = soft_clip(velvet_l * wire_scale);
        let wire_r = soft_clip(velvet_r * wire_scale);

        self.energy = self.energy * 0.996 + ((wire_l.abs() + wire_r.abs()) * 0.5) * 0.004;

        // --- 3. Live Stereo Performance Tape Buffer (FREEZE / REV / HALF / DRIFT) ---
        let combined_l = bus_in_l + wire_l;
        let combined_r = bus_in_r + wire_r;

        let freeze_w = self.freeze_mix.next();
        let fx_w = self.tape_fx_mix.next();
        let rate = self.playback_rate.next()
            * (1.0 + wow * (drift * 0.009) + flutter * (drift * 0.002));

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

        // Dual staggered Hann-windowed tape heads for click-free FREEZE / REV / HALF.
        let grain_hz = if freeze_w > 0.5 { 1.10 } else { 1.55 };
        let prev_gp = self.grain_phase;
        let gp = advance_phase(&mut self.grain_phase, grain_hz, inv_sr);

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

        // Subtle dreamy ambient tape echo bleed.
        let echo_delay =
            (sample_rate * (0.39 + wow * 0.005 * (0.25 + drift))).min((TAPE_LEN - 64) as f32);
        let echo_l = read_interp(&self.tape_l, self.tape_write, echo_delay);
        let echo_r = read_interp(&self.tape_r, self.tape_write, echo_delay * 1.18);
        let echo_mix = 0.08 + drift * 0.14 + feedback_amt * 0.08;

        let dry_l = combined_l + echo_l * echo_mix;
        let dry_r = combined_r + echo_r * echo_mix;

        let out_l = dry_l * (1.0 - fx_w * 0.85) + tape_l * (fx_w * 1.05);
        let out_r = dry_r * (1.0 - fx_w * 0.85) + tape_r * (fx_w * 1.05);

        ((wire_l, wire_r), (out_l, out_r))
    }

    pub fn reset(&mut self) {
        self.fb_l.fill(0.0);
        self.fb_r.fill(0.0);
        self.damp_l = 0.0;
        self.damp_r = 0.0;
        self.breath_lp_l = 0.0;
        self.breath_lp_r = 0.0;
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
