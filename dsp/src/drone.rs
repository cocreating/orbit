//! Continuous beating drone voices, sub-fundamental anchor, and slow-attack
//! felt/glass harmonic chord pads — 100% pure synthesis, zero samples.

use core::f32::consts::TAU;

use crate::math::{advance_phase, pan_gains, soft_clip, warm_saturate, Smoother, ZdfSvf};

const DRONE_VOICES: usize = 4;
const PAD_VOICES: usize = 6;

/// Ring 0: Tectonic warm sub-anchor oscillator with subtle acoustic beating
/// and harmonic body warmth.
pub struct SubVoice {
    phase_a: f32,
    phase_b: f32,
    freq: Smoother,
    env: f32,
    env_target: f32,
    lfo_phase: f32,
    svf: ZdfSvf,
}

impl SubVoice {
    pub fn new(sample_rate: f32) -> Self {
        Self {
            phase_a: 0.0,
            phase_b: 0.25,
            freq: Smoother::new(sample_rate, 380.0, 73.42), // D2
            env: 0.25,
            env_target: 0.35,
            lfo_phase: 0.0,
            svf: ZdfSvf::default(),
        }
    }

    pub fn trigger(&mut self, freq_hz: f32, velocity: f32) {
        let clamped = freq_hz.clamp(28.0, 165.0);
        self.freq.set_target(clamped);
        self.env_target = (0.35 + velocity.clamp(0.0, 1.0) * 0.65).min(1.0);
    }

    #[inline]
    pub fn process(
        &mut self,
        sample_rate: f32,
        inv_sr: f32,
        ring_level: f32,
        warmth: f32,
        drift: f32,
        tide: f32,
    ) -> (f32, f32) {
        let lfo_hz = 0.043 + tide * 0.07;
        let lfo = (advance_phase(&mut self.lfo_phase, lfo_hz, inv_sr) * TAU).sin();
        let base_freq = self.freq.next() * (1.0 + lfo * (0.0008 + drift * 0.0055));

        let pa = advance_phase(&mut self.phase_a, base_freq, inv_sr);
        let pb = advance_phase(&mut self.phase_b, base_freq + 0.19 + drift * 0.45, inv_sr);

        let fund = (pa * TAU).sin() * 0.68 + (pb * TAU).sin() * 0.32;
        let overtone = ((pa * 2.0) * TAU).sin() * (0.10 + warmth * 0.24);
        let raw = warm_saturate(fund + overtone, warmth * 0.7);

        let cutoff = 110.0 + warmth * 260.0 + ring_level * 120.0;
        let filtered = self.svf.process(raw, cutoff, 0.14, sample_rate).lp;

        // Smooth organic breathing envelope modulated by ring ridge height.
        let desired = (0.14 + ring_level * 0.86) * self.env_target * (0.78 + 0.22 * lfo * tide);
        self.env += (desired - self.env) * (inv_sr * 1.8);
        self.env_target += (0.38 - self.env_target) * (inv_sr * 0.18);

        let out = filtered * self.env * 0.42;
        // Subtle low-end stereo micro-width from phase_b offset.
        let micro = ((pb * TAU).cos() * 0.04) * out;
        (out + micro, out - micro)
    }

    pub fn reset(&mut self) {
        self.svf.reset();
        self.env = 0.0;
    }
}

/// Single continuous beating harmonic drone voice.
struct DroneVoice {
    phase_a: f32,
    phase_b: f32,
    phase_harm: f32,
    lfo_phase: f32,
    lfo_rate: f32,
    freq: Smoother,
    amp: Smoother,
    pan: Smoother,
    detune_hz: f32,
}

impl DroneVoice {
    fn new(sample_rate: f32, init_freq: f32, lfo_rate: f32, detune_hz: f32, pan: f32) -> Self {
        Self {
            phase_a: 0.0,
            phase_b: 0.37,
            phase_harm: 0.19,
            lfo_phase: pan * 0.5 + 0.5,
            lfo_rate,
            freq: Smoother::new(sample_rate, 680.0, init_freq),
            amp: Smoother::new(sample_rate, 420.0, 0.22),
            pan: Smoother::new(sample_rate, 500.0, pan),
            detune_hz,
        }
    }
}

/// Ring 1: 4-voice continuous harmonic drone bank with irrational LFO tides,
/// wavefolding warmth, and stereo ZDF filtering.
pub struct DroneBank {
    voices: [DroneVoice; DRONE_VOICES],
    next_voice: usize,
    svf_l: ZdfSvf,
    svf_r: ZdfSvf,
}

impl DroneBank {
    pub fn new(sample_rate: f32) -> Self {
        // Default D Lydian open chord (D3, A3, E4, F#4)
        let voices = [
            DroneVoice::new(sample_rate, 146.83, 0.031, 0.33, -0.45),
            DroneVoice::new(sample_rate, 220.00, 0.047, 0.49, 0.42),
            DroneVoice::new(sample_rate, 329.63, 0.067, 0.61, -0.22),
            DroneVoice::new(sample_rate, 369.99, 0.089, 0.77, 0.28),
        ];
        Self {
            voices,
            next_voice: 0,
            svf_l: ZdfSvf::default(),
            svf_r: ZdfSvf::default(),
        }
    }

    pub fn trigger(&mut self, freq_hz: f32, velocity: f32, pan: f32) {
        let idx = self.next_voice % DRONE_VOICES;
        self.next_voice = self.next_voice.wrapping_add(1);
        let v = &mut self.voices[idx];
        v.freq.set_target(freq_hz.clamp(55.0, 1400.0));
        v.amp.set_target(0.18 + velocity.clamp(0.0, 1.0) * 0.55);
        v.pan.set_target(pan.clamp(-0.85, 0.85));
    }

    #[inline]
    #[allow(clippy::too_many_arguments)]
    pub fn process(
        &mut self,
        sample_rate: f32,
        inv_sr: f32,
        ring_level: f32,
        warmth: f32,
        tone: f32,
        drift: f32,
        tide: f32,
    ) -> (f32, f32) {
        let mut sum_l = 0.0_f32;
        let mut sum_r = 0.0_f32;

        for voice in &mut self.voices {
            let lfo_hz = voice.lfo_rate * (0.65 + tide * 1.65);
            let lfo = (advance_phase(&mut voice.lfo_phase, lfo_hz, inv_sr) * TAU).sin();

            let pitch_drift = 1.0 + lfo * (0.0012 + drift * 0.011);
            let f = voice.freq.next() * pitch_drift;
            let pa = advance_phase(&mut voice.phase_a, f, inv_sr);
            let pb = advance_phase(
                &mut voice.phase_b,
                f + voice.detune_hz * (0.7 + drift * 2.1),
                inv_sr,
            );
            let ph = advance_phase(&mut voice.phase_harm, f * 1.5, inv_sr); // natural fifth shimmer

            // Soft triangle-sine morph + gentle odd/even harmonic warmth.
            let sine_a = (pa * TAU).sin();
            let tri_b = 1.0 - 4.0 * (pb - 0.5).abs();
            let fifth = (ph * TAU).sin() * (0.06 + warmth * 0.16);
            let folded = soft_clip((sine_a * 0.62 + tri_b * 0.38 + fifth) * (1.0 + warmth * 1.65));

            let tide_swell = 1.0 - tide * 0.52 + tide * 0.52 * (0.5 + 0.5 * lfo);
            let ridge_gain = 0.20 + ring_level * 0.80;
            let amp = voice.amp.next() * tide_swell * ridge_gain;

            let (gl, gr) = pan_gains(voice.pan.next() + lfo * 0.16 * tide);
            sum_l += folded * amp * gl;
            sum_r += folded * amp * gr;
        }

        let cutoff = 260.0 + tone * tone * 3400.0 + ring_level * 650.0;
        let res = 0.12 + warmth * 0.22;
        let out_l = self.svf_l.process(sum_l * 0.24, cutoff, res, sample_rate).lp;
        let out_r = self.svf_r.process(sum_r * 0.24, cutoff, res, sample_rate).lp;
        (out_l, out_r)
    }

    pub fn reset(&mut self) {
        self.svf_l.reset();
        self.svf_r.reset();
    }
}

/// Single polyphonic glass/felt harmonic swell voice.
#[derive(Clone, Copy)]
struct PadVoice {
    active: bool,
    carrier_phase: f32,
    mod_phase: f32,
    sub_phase: f32,
    freq: f32,
    env: f32,
    stage: u8, // 0 = idle, 1 = attack, 2 = release
    attack_inc: f32,
    release_mul: f32,
    velocity: f32,
    pan: f32,
    age: u32,
}

impl Default for PadVoice {
    fn default() -> Self {
        Self {
            active: false,
            carrier_phase: 0.0,
            mod_phase: 0.0,
            sub_phase: 0.0,
            freq: 220.0,
            env: 0.0,
            stage: 0,
            attack_inc: 0.0001,
            release_mul: 0.9999,
            velocity: 0.0,
            pan: 0.0,
            age: 0,
        }
    }
}

/// Ring 2: 6-voice polyphonic felt/glass harmonic pad synthesizer.
pub struct ChordPadBank {
    voices: [PadVoice; PAD_VOICES],
    svf_l: ZdfSvf,
    svf_r: ZdfSvf,
}

impl ChordPadBank {
    pub fn new() -> Self {
        Self {
            voices: [PadVoice::default(); PAD_VOICES],
            svf_l: ZdfSvf::default(),
            svf_r: ZdfSvf::default(),
        }
    }

    pub fn trigger(&mut self, sample_rate: f32, freq_hz: f32, velocity: f32, pan: f32, decay: f32) {
        // Pick an inactive slot or steal the oldest sounding voice.
        let mut slot = 0;
        let mut max_age = 0_u32;
        for (i, v) in self.voices.iter().enumerate() {
            if !v.active {
                slot = i;
                break;
            }
            if v.age >= max_age {
                max_age = v.age;
                slot = i;
            }
        }

        let sr = sample_rate.max(8000.0);
        let attack_sec = 0.09 + (1.0 - velocity.clamp(0.0, 1.0)) * 0.28;
        let release_sec = 2.2 + decay.clamp(0.0, 1.0) * 5.8;

        let v = &mut self.voices[slot];
        v.active = true;
        v.freq = freq_hz.clamp(80.0, 2600.0);
        v.stage = 1;
        v.attack_inc = 1.0 / (attack_sec * sr);
        v.release_mul = (-4.6 / (release_sec * sr)).exp();
        v.velocity = velocity.clamp(0.05, 1.0);
        v.pan = pan.clamp(-0.9, 0.9);
        v.age = 0;
    }

    #[inline]
    pub fn process(
        &mut self,
        sample_rate: f32,
        inv_sr: f32,
        warmth: f32,
        tone: f32,
        drift: f32,
    ) -> (f32, f32) {
        let mut sum_l = 0.0_f32;
        let mut sum_r = 0.0_f32;

        for v in &mut self.voices {
            if !v.active {
                continue;
            }
            v.age = v.age.wrapping_add(1);
            if v.stage == 1 {
                v.env += v.attack_inc;
                if v.env >= 1.0 {
                    v.env = 1.0;
                    v.stage = 2;
                }
            } else {
                v.env *= v.release_mul;
                if v.env < 0.00025 {
                    v.env = 0.0;
                    v.active = false;
                    v.stage = 0;
                    continue;
                }
            }

            let vibrato = 1.0 + ((v.age as f32 * inv_sr * 1.1).sin()) * (0.0005 + drift * 0.004);
            let f = v.freq * vibrato;
            let mp = advance_phase(&mut v.mod_phase, f * 2.0, inv_sr);
            let cp = advance_phase(&mut v.carrier_phase, f, inv_sr);
            let sp = advance_phase(&mut v.sub_phase, f * 0.5, inv_sr);

            // Soft glass-to-felt FM modulation index decays faster than amplitude.
            let fm_index = (0.35 + warmth * 0.95) * v.env * v.env;
            let mod_sig = (mp * TAU).sin() * fm_index;
            let body = (cp * TAU + mod_sig).sin() * 0.78 + (sp * TAU).sin() * 0.22;

            let shaped = body * v.env * v.velocity;
            let (gl, gr) = pan_gains(v.pan);
            sum_l += shaped * gl;
            sum_r += shaped * gr;
        }

        let cutoff = 520.0 + tone * tone * 5200.0;
        let out_l = self.svf_l.process(sum_l * 0.26, cutoff, 0.12, sample_rate).lp;
        let out_r = self.svf_r.process(sum_r * 0.26, cutoff, 0.12, sample_rate).lp;
        (out_l, out_r)
    }

    pub fn reset(&mut self) {
        for v in &mut self.voices {
            *v = PadVoice::default();
        }
        self.svf_l.reset();
        self.svf_r.reset();
    }
}
