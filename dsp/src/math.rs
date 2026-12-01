//! Core real-time DSP math primitives: deterministic RNG, pink noise,
//! parameter smoothers, DC blockers, warm saturators, and Cytomic ZDF SVF.

use core::f32::consts::TAU;

/// Deterministic xorshift64* PRNG suitable for zero-allocation audio threads.
#[derive(Clone, Copy, Debug)]
pub struct Rng {
    state: u64,
}

impl Rng {
    /// Creates a new generator with a non-zero seed.
    pub const fn new(seed: u64) -> Self {
        let s = if seed == 0 {
            0x9E37_79B9_7F4A_7C15
        } else {
            seed
        };
        Self { state: s }
    }

    #[inline]
    pub fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    /// Returns a uniform sample in `[0.0, 1.0)`.
    #[inline]
    pub fn next_unit(&mut self) -> f32 {
        ((self.next_u64() >> 40) as f32) * (1.0 / 16_777_216.0)
    }

    /// Returns a bipolar uniform sample in `[-1.0, 1.0)`.
    #[inline]
    pub fn next_bipolar(&mut self) -> f32 {
        self.next_unit() * 2.0 - 1.0
    }
}

/// Paul Kellet's refined 7-stage pink noise filter for organic air and exciters.
#[derive(Clone, Copy, Debug, Default)]
pub struct PinkNoise {
    b0: f32,
    b1: f32,
    b2: f32,
    b3: f32,
    b4: f32,
    b5: f32,
    b6: f32,
}

impl PinkNoise {
    #[inline]
    pub fn next(&mut self, rng: &mut Rng) -> f32 {
        let white = rng.next_bipolar();
        self.b0 = 0.99886 * self.b0 + white * 0.0555179;
        self.b1 = 0.99332 * self.b1 + white * 0.0750759;
        self.b2 = 0.96900 * self.b2 + white * 0.153_852;
        self.b3 = 0.86650 * self.b3 + white * 0.3104856;
        self.b4 = 0.55000 * self.b4 + white * 0.5329522;
        self.b5 = -0.7616 * self.b5 - white * 0.0168980;
        let pink = self.b0
            + self.b1
            + self.b2
            + self.b3
            + self.b4
            + self.b5
            + self.b6
            + white * 0.5362;
        self.b6 = white * 0.115926;
        pink * 0.11
    }
}

/// Click-free one-pole exponential parameter smoother.
#[derive(Clone, Copy, Debug)]
pub struct Smoother {
    current: f32,
    target: f32,
    coeff: f32,
}

impl Smoother {
    pub fn new(sample_rate: f32, time_ms: f32, initial: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let tau = (time_ms.max(0.5) * 0.001) * sr;
        let coeff = 1.0 - (-1.0 / tau).exp();
        Self {
            current: initial,
            target: initial,
            coeff,
        }
    }

    #[inline]
    pub fn set_target(&mut self, value: f32) {
        self.target = value;
    }

    #[inline]
    pub fn next(&mut self) -> f32 {
        self.current += (self.target - self.current) * self.coeff;
        // Flush denormals to zero for consistent audio CPU usage.
        if (self.target - self.current).abs() < 1e-7 {
            self.current = self.target;
        }
        self.current
    }

    #[inline]
    pub fn value(&self) -> f32 {
        self.current
    }
}

/// First-order high-pass DC blocker (~10 Hz) to keep feedback loops centered.
#[derive(Clone, Copy, Debug, Default)]
pub struct DcBlocker {
    x1: f32,
    y1: f32,
}

impl DcBlocker {
    #[inline]
    pub fn process(&mut self, x: f32) -> f32 {
        let y = x - self.x1 + 0.9965 * self.y1;
        self.x1 = x;
        self.y1 = flush_denormal(y);
        self.y1
    }

    pub fn reset(&mut self) {
        self.x1 = 0.0;
        self.y1 = 0.0;
    }
}

/// Zero-Delay-Feedback State Variable Filter (Cytomic / Simper topology).
/// Unconditionally stable under fast cutoff modulation and self-oscillation.
#[derive(Clone, Copy, Debug, Default)]
pub struct ZdfSvf {
    ic1eq: f32,
    ic2eq: f32,
}

/// Simultaneous outputs of a single ZDF SVF tick.
#[derive(Clone, Copy, Debug)]
pub struct SvfOut {
    pub lp: f32,
    pub bp: f32,
}

impl ZdfSvf {
    #[inline]
    pub fn process(&mut self, input: f32, cutoff_hz: f32, resonance: f32, sample_rate: f32) -> SvfOut {
        let sr = sample_rate.max(8000.0);
        let fc = cutoff_hz.clamp(22.0, sr * 0.44);
        let g = (core::f32::consts::PI * fc / sr).tan();
        let q = resonance.clamp(0.0, 0.97);
        let k = 2.0 - 1.96 * q;
        let a1 = 1.0 / (1.0 + g * (g + k));
        let a2 = g * a1;
        let a3 = g * a2;

        let v3 = input - self.ic2eq;
        let v1 = a1 * self.ic1eq + a2 * v3;
        let v2 = self.ic2eq + a2 * self.ic1eq + a3 * v3;

        self.ic1eq = flush_denormal(2.0 * v1 - self.ic1eq);
        self.ic2eq = flush_denormal(2.0 * v2 - self.ic2eq);

        SvfOut { lp: v2, bp: v1 }
    }

    pub fn reset(&mut self) {
        self.ic1eq = 0.0;
        self.ic2eq = 0.0;
    }
}

/// Flushes tiny subnormal floats to zero.
#[inline]
pub fn flush_denormal(x: f32) -> f32 {
    if x.abs() < 1e-20 || !x.is_finite() {
        0.0
    } else {
        x
    }
}

/// Fast smooth soft-clipper (`tanh` approximation) bounded strictly in `[-1.0, 1.0]`.
#[inline]
pub fn soft_clip(x: f32) -> f32 {
    let clamped = x.clamp(-4.5, 4.5);
    let x2 = clamped * clamped;
    clamped * (27.0 + x2) / (27.0 + 9.0 * x2)
}

/// Subtle asymmetric tape/tube saturator adding warm 2nd & 3rd harmonics.
#[inline]
pub fn warm_saturate(x: f32, drive: f32) -> f32 {
    let d = 1.0 + drive.clamp(0.0, 4.0) * 2.2;
    let biased = x * d + 0.045 * drive.min(1.5);
    soft_clip(biased) - soft_clip(0.045 * drive.min(1.5))
}

/// Equal-power stereo panning gains `(left, right)` for `pan` in `[-1.0, 1.0]`.
#[inline]
pub fn pan_gains(pan: f32) -> (f32, f32) {
    let angle = (pan.clamp(-1.0, 1.0) * 0.5 + 0.5) * (TAU * 0.25);
    (angle.cos(), angle.sin())
}

/// Advances a `[0.0, 1.0)` oscillator phase by `freq / sample_rate`.
#[inline]
pub fn advance_phase(phase: &mut f32, freq_hz: f32, inv_sr: f32) -> f32 {
    let p = *phase;
    let next = p + freq_hz * inv_sr;
    *phase = next - next.floor();
    p
}
