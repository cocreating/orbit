//! Ring 3: 6-voice polyphonic 1-sample fractional-delay Karplus-Strong & modal
//! waveguide resonator — pure physical modeling synthesis, zero samples.

use crate::math::{flush_denormal, pan_gains, soft_clip, DcBlocker, PinkNoise, Rng, ZdfSvf};

const PLUCK_VOICES: usize = 6;
/// Supports fundamentals down to ~36 Hz at 96 kHz.
const MAX_STRING_LEN: usize = 2688;

struct StringVoice {
    active: bool,
    buf: Box<[f32]>,
    write_pos: usize,
    delay_samples: f32,
    lp_state: f32,
    feedback_gain: f32,
    damping: f32,
    pan: f32,
    energy: f32,
    age: u32,
    dc: DcBlocker,
    body_svf: ZdfSvf,
    body_freq: f32,
    exciter_remaining: usize,
    exciter_len: usize,
    exciter_vel: f32,
}

impl StringVoice {
    fn new() -> Self {
        Self {
            active: false,
            buf: vec![0.0; MAX_STRING_LEN].into_boxed_slice(),
            write_pos: 0,
            delay_samples: 200.0,
            lp_state: 0.0,
            feedback_gain: 0.992,
            damping: 0.45,
            pan: 0.0,
            energy: 0.0,
            age: 0,
            dc: DcBlocker::default(),
            body_svf: ZdfSvf::default(),
            body_freq: 440.0,
            exciter_remaining: 0,
            exciter_len: 1,
            exciter_vel: 0.0,
        }
    }

    fn trigger(
        &mut self,
        sample_rate: f32,
        freq_hz: f32,
        velocity: f32,
        pan: f32,
        decay: f32,
        tone: f32,
    ) {
        let sr = sample_rate.max(8000.0);
        let f = freq_hz.clamp(65.0, 2800.0);
        // Subtract ~0.5 samples to compensate for 1-pole loop lowpass phase delay.
        let delay = (sr / f - 0.5).clamp(4.0, (MAX_STRING_LEN - 4) as f32);

        self.active = true;
        self.delay_samples = delay;
        self.body_freq = (f * 2.0).clamp(180.0, 4200.0);
        self.pan = pan.clamp(-0.92, 0.92);
        self.age = 0;

        // Compute RT60-consistent per-cycle gain so low & high pitches decay naturally.
        let rt60_sec = 0.75 + decay.clamp(0.0, 1.0) * 4.8;
        let cycles = (rt60_sec * f).max(6.0);
        self.feedback_gain = 10.0_f32.powf(-3.0 / cycles).clamp(0.92, 0.9988);

        // Higher tone -> less damping (brighter plucked string/glass).
        self.damping = (0.14 + tone.clamp(0.0, 1.0) * 0.68).clamp(0.12, 0.86);

        // Soft felt-mallet / acoustic-pluck excitation window (~2.5ms to ~6ms).
        let burst = ((sr * (0.0025 + (1.0 - velocity.clamp(0.0, 1.0)) * 0.0035)) as usize)
            .clamp(16, 256);
        self.exciter_len = burst;
        self.exciter_remaining = burst;
        self.exciter_vel = velocity.clamp(0.05, 1.0);
        self.energy = 1.0;

        // Clear a gentle decay on existing buffer so stolen notes blend smoothly without clicking.
        for s in self.buf.iter_mut() {
            *s *= 0.25;
        }
        self.lp_state *= 0.25;
    }

    #[inline]
    fn process(&mut self, sample_rate: f32, rng: &mut Rng, pink: &mut PinkNoise, warmth: f32) -> (f32, f32) {
        if !self.active {
            return (0.0, 0.0);
        }
        self.age = self.age.wrapping_add(1);

        // Fractional delay read with linear interpolation for accurate tuning.
        let len = self.buf.len();
        let read_pos = (self.write_pos as f32) - self.delay_samples;
        let wrapped = if read_pos < 0.0 {
            read_pos + len as f32
        } else {
            read_pos
        };
        let i0 = (wrapped as usize) % len;
        let i1 = (i0 + 1) % len;
        let frac = wrapped - wrapped.floor();
        let delayed = self.buf[i0] + (self.buf[i1] - self.buf[i0]) * frac;

        // 1-pole Karplus-Strong string damping filter + DC guard.
        self.lp_state = flush_denormal(self.lp_state + self.damping * (delayed - self.lp_state));
        let loop_sig = self.dc.process(self.lp_state) * self.feedback_gain;

        // Soft Hann-windowed pink-noise + cosine mallet exciter burst.
        let mut excite = 0.0_f32;
        if self.exciter_remaining > 0 {
            let progress = 1.0 - (self.exciter_remaining as f32 / self.exciter_len as f32);
            let win = (progress * core::f32::consts::PI).sin();
            let noise = pink.next(rng) * 2.4 + rng.next_bipolar() * 0.22;
            excite = (noise * 0.72 + win * 0.35) * win * self.exciter_vel * 0.85;
            self.exciter_remaining -= 1;
        }

        let next_sample = soft_clip(loop_sig + excite);
        self.buf[self.write_pos] = next_sample;
        self.write_pos = (self.write_pos + 1) % len;

        // Sympathetic acoustic body resonance (subtle Mutable Rings-style wood/glass halo).
        let body = self
            .body_svf
            .process(next_sample, self.body_freq, 0.58, sample_rate)
            .bp;
        let out = next_sample * 0.78 + body * (0.14 + warmth * 0.22);

        self.energy = self.energy * 0.9992 + out.abs() * 0.0008;
        if self.exciter_remaining == 0 && self.energy < 0.00018 && self.age > 2048 {
            self.active = false;
            return (0.0, 0.0);
        }

        let (gl, gr) = pan_gains(self.pan);
        (out * gl, out * gr)
    }

    fn reset(&mut self) {
        self.active = false;
        self.buf.fill(0.0);
        self.lp_state = 0.0;
        self.energy = 0.0;
        self.exciter_remaining = 0;
        self.dc.reset();
        self.body_svf.reset();
    }
}

/// Polyphonic bank of 6 physical-modeling Karplus-Strong / modal resonators.
pub struct ResonatorBank {
    voices: [StringVoice; PLUCK_VOICES],
    pink: PinkNoise,
}

impl ResonatorBank {
    pub fn new() -> Self {
        Self {
            voices: core::array::from_fn(|_| StringVoice::new()),
            pink: PinkNoise::default(),
        }
    }

    pub fn trigger(
        &mut self,
        sample_rate: f32,
        freq_hz: f32,
        velocity: f32,
        pan: f32,
        decay: f32,
        tone: f32,
    ) {
        let mut slot = 0;
        let mut oldest = 0_u32;
        for (i, v) in self.voices.iter().enumerate() {
            if !v.active {
                slot = i;
                break;
            }
            if v.age >= oldest {
                oldest = v.age;
                slot = i;
            }
        }
        self.voices[slot].trigger(sample_rate, freq_hz, velocity, pan, decay, tone);
    }

    #[inline]
    pub fn process(&mut self, sample_rate: f32, rng: &mut Rng, warmth: f32) -> (f32, f32) {
        let mut sum_l = 0.0_f32;
        let mut sum_r = 0.0_f32;
        for v in &mut self.voices {
            let (l, r) = v.process(sample_rate, rng, &mut self.pink, warmth);
            sum_l += l;
            sum_r += r;
        }
        (sum_l * 0.44, sum_r * 0.44)
    }

    pub fn reset(&mut self) {
        for v in &mut self.voices {
            v.reset();
        }
    }
}
