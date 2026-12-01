import { PARAM_ID, PARAM_KEY_TO_ID, type OrbitAudioEngine, type ParamKey } from '../audio/engine';
import { SCALES, formatHarmonyLabel, scaleDegreeToNote, type ScaleId } from '../audio/scales';
import {
  ARP_MODES,
  OrbitalArpeggiator,
  type ArpMode,
  type ArpNoteVisual,
} from './arpeggiator';
import { CONTOUR_RES, PLATES, makeHillContour, type PlatePreset } from './presets';

export interface RingMeta {
  id: number;
  name: string;
  desc: string;
  baseOctave: number;
  degreePool: readonly number[];
  decayRange: [number, number];
}

export const RING_META: readonly RingMeta[] = [
  {
    id: 0,
    name: 'SUB',
    desc: 'TECTONIC ANCHOR',
    baseOctave: 1,
    degreePool: [0, 0, 0, 4, 2, 0],
    decayRange: [0.75, 0.98],
  },
  {
    id: 1,
    name: 'DRONE',
    desc: 'BEATING HARMONIC BED',
    baseOctave: 2,
    degreePool: [0, 2, 4, 5, 6, 7, 9],
    decayRange: [0.65, 0.95],
  },
  {
    id: 2,
    name: 'CHORD',
    desc: 'GLASS / FELT SWELLS',
    baseOctave: 3,
    degreePool: [0, 2, 4, 5, 6, 7, 8, 9, 11],
    decayRange: [0.52, 0.92],
  },
  {
    id: 3,
    name: 'PLUCK',
    desc: 'KARPLUS-STRONG RESONATOR',
    baseOctave: 3,
    degreePool: [0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 12],
    decayRange: [0.28, 0.78],
  },
  {
    id: 4,
    name: 'WIRE',
    desc: 'VELVET HALO & TAPE',
    baseOctave: 3,
    degreePool: [0, 4, 7, 9, 11],
    decayRange: [0.45, 0.88],
  },
] as const;

export const DIVISIONS = [0.25, 0.5, 0.75, 1, 1.5, 2] as const;
const PRIME_STEP_CHOICES = [5, 7, 9, 11, 13, 15, 16, 17, 19, 23];

export interface RingState {
  id: number;
  steps: number;
  division: number;
  gain: number;
  muted: boolean;
  solo: boolean;
  contour: number[];
  pins: Partial<Record<number, 1 | -1>>;
  phase: number;
  lastStep: number;
  lastFireTime: number;
  lastPitchClass: number;
}

export interface RippleEvent {
  ringId: number;
  angle: number;
  pitchClass: number;
  velocity: number;
  bornAt: number;
}

export type PadName = 'freeze' | 'drift' | 'rev' | 'half';

export interface PadState {
  held: boolean;
  latched: boolean;
}

export class OrbitSequencer {
  public bpm = 66;
  public rootPc = 2;
  public scaleId: ScaleId = 'lydian';
  public plateIndex = 0;
  public selectedRing = 1;
  public theme: 'day' | 'night' = 'day';
  public grainEnabled = true;

  public params: Record<ParamKey, number> = {
    master: 0.82,
    space: 0.72,
    shimmer: 0.36,
    feedback: 0.28,
    warmth: 0.44,
    tone: 0.58,
    tide: 0.48,
    drift: 0.24,
  };

  public pads: Record<PadName, PadState> = {
    freeze: { held: false, latched: false },
    drift: { held: false, latched: false },
    rev: { held: false, latched: false },
    half: { held: false, latched: false },
  };

  public rings: RingState[] = [];
  public readonly arp = new OrbitalArpeggiator();

  /** Smoothly decaying energy [0..1] for each of the 12 pitch classes (center polygon). */
  public readonly pitchEnergy = new Float32Array(12);
  public ripples: RippleEvent[] = [];
  public arpRays: ArpNoteVisual[] = [];

  private levelSyncAccum = 0;

  constructor() {
    this.loadPlate(0);
  }

  public loadPlate(index: number, engine?: OrbitAudioEngine): PlatePreset {
    const safeIdx = ((index % PLATES.length) + PLATES.length) % PLATES.length;
    const plate = PLATES[safeIdx];
    this.plateIndex = safeIdx;
    this.bpm = plate.bpm;
    this.rootPc = plate.rootPc;
    this.scaleId = plate.scaleId;
    this.theme = plate.theme;
    this.params = { ...plate.params };
    this.arp.mode = plate.arpMode;
    this.arp.rate = plate.arpRate;
    this.arp.reset();

    this.rings = plate.rings.map((r, id) => ({
      id,
      steps: r.steps,
      division: r.division,
      gain: r.gain,
      muted: false,
      solo: false,
      contour: [...r.contour],
      pins: { ...r.pins },
      phase: (id * 0.17) % 1,
      lastStep: -1,
      lastFireTime: -10,
      lastPitchClass: plate.rootPc,
    }));

    this.pitchEnergy.fill(0);
    this.pitchEnergy[this.rootPc] = 0.85;
    this.ripples = [];
    this.arpRays = [];

    if (engine) {
      this.syncAllToEngine(engine);
      this.seedInitialChord(engine);
    }
    return plate;
  }

  public syncAllToEngine(engine: OrbitAudioEngine): void {
    (Object.keys(this.params) as ParamKey[]).forEach((key) => {
      engine.setParam(PARAM_KEY_TO_ID[key], this.params[key]);
    });
    this.syncRingGains(engine);
    this.syncPads(engine);
    for (const r of this.rings) {
      engine.setRingLevel(r.id, this.sampleContour(r, r.phase));
    }
  }

  public syncRingGains(engine: OrbitAudioEngine): void {
    const anySolo = this.rings.some((r) => r.solo);
    for (const r of this.rings) {
      const audible = anySolo ? r.solo : !r.muted;
      engine.setParam(PARAM_ID.RING_GAIN_0 + r.id, audible ? r.gain : 0);
    }
  }

  public syncPads(engine: OrbitAudioEngine): void {
    engine.setParam(PARAM_ID.PAD_FREEZE, this.isPadActive('freeze') ? 1 : 0);
    engine.setParam(PARAM_ID.PAD_DRIFT, this.isPadActive('drift') ? 1 : 0);
    engine.setParam(PARAM_ID.PAD_REV, this.isPadActive('rev') ? 1 : 0);
    engine.setParam(PARAM_ID.PAD_HALF, this.isPadActive('half') ? 1 : 0);
  }

  public isPadActive(pad: PadName): boolean {
    return this.pads[pad].held || this.pads[pad].latched;
  }

  /** Gently seeds the sub & drone bank on start so ambient resonance blooms immediately. */
  public seedInitialChord(engine: OrbitAudioEngine): void {
    const sub = scaleDegreeToNote(this.rootPc, this.scaleId, 0, 1);
    engine.trigger(0, sub.freq, 0.72, 0, 0.9);
    this.pitchEnergy[sub.pitchClass] = 1;

    const droneDegrees = [0, 4, 2, 6];
    const pans = [-0.45, 0.45, -0.22, 0.25];
    droneDegrees.forEach((deg, idx) => {
      const note = scaleDegreeToNote(this.rootPc, this.scaleId, deg, 2);
      engine.trigger(1, note.freq, 0.58 + idx * 0.05, pans[idx], 0.9);
      this.pitchEnergy[note.pitchClass] = Math.max(this.pitchEnergy[note.pitchClass], 0.85);
    });

    const wire = scaleDegreeToNote(this.rootPc, this.scaleId, 4, 3);
    engine.trigger(4, wire.freq, 0.45, 0, 0.8);
  }

  /** Interpolates the continuous 64-point circular hill contour at phase `[0, 1)`. */
  public sampleContour(ring: RingState, phase: number): number {
    const wrapped = ((phase % 1) + 1) % 1;
    const pos = wrapped * CONTOUR_RES;
    const i0 = Math.floor(pos) % CONTOUR_RES;
    const i1 = (i0 + 1) % CONTOUR_RES;
    const frac = pos - Math.floor(pos);
    return ring.contour[i0] + (ring.contour[i1] - ring.contour[i0]) * frac;
  }

  /** Sculpt a smooth Gaussian hill directly onto a ring's contour at `phase`. */
  public sculptContour(ringIdx: number, phase: number, height: number): void {
    const ring = this.rings[ringIdx];
    if (!ring) return;
    const target = Math.max(0, Math.min(1, height));
    const sigma = 0.048;

    for (let i = 0; i < CONTOUR_RES; i++) {
      const t = i / CONTOUR_RES;
      let dist = Math.abs(t - phase);
      if (dist > 0.5) dist = 1 - dist;
      const w = Math.exp(-(dist * dist) / (2 * sigma * sigma));
      if (w > 0.02) {
        ring.contour[i] = ring.contour[i] * (1 - w * 0.72) + target * (w * 0.72);
      }
    }
  }

  /** Cycles a step pin: contour (0) -> pinned (1) -> silenced (-1) -> contour (0). */
  public toggleStepPin(ringIdx: number, stepIdx: number): 1 | -1 | 0 {
    const ring = this.rings[ringIdx];
    if (!ring) return 0;
    const step = ((stepIdx % ring.steps) + ring.steps) % ring.steps;
    const current: 1 | -1 | 0 = ring.pins[step] ?? 0;
    if (current === 0) {
      ring.pins[step] = 1;
      return 1;
    }
    if (current === 1) {
      ring.pins[step] = -1;
      return -1;
    }
    delete ring.pins[step];
    return 0;
  }

  public flattenRing(ringIdx: number): void {
    const ring = this.rings[ringIdx];
    if (!ring) return;
    ring.contour.fill(0.08);
    ring.pins = {};
  }

  /**
   * Advances all 5 independent polyrhythmic phase rings.
   * Calls `engine.trigger` and `engine.setRingLevel` directly.
   */
  public advance(dtSec: number, nowSec: number, engine: OrbitAudioEngine, playing: boolean): void {
    // Decay visual pitch polygon energy smoothly even when paused.
    const decayRate = playing ? 0.24 : 0.65;
    for (let i = 0; i < 12; i++) {
      this.pitchEnergy[i] = Math.max(0, this.pitchEnergy[i] - dtSec * decayRate);
    }

    // Prune expired ripples and arp chord rays
    if (this.ripples.length > 0) {
      this.ripples = this.ripples.filter((rp) => nowSec - rp.bornAt < 2.2);
    }
    if (this.arpRays.length > 0) {
      this.arpRays = this.arpRays.filter((ray) => nowSec - ray.bornAt < 1.45);
    }

    if (!playing) return;

    const beatsPerSec = this.bpm / 60;
    const anySolo = this.rings.some((r) => r.solo);
    this.levelSyncAccum += dtSec;
    const pushLevels = this.levelSyncAccum >= 0.032;
    if (pushLevels) this.levelSyncAccum = 0;

    for (const ring of this.rings) {
      const cycleBeats = Math.max(1.5, ring.steps * ring.division);
      const speedMul = this.isPadActive('half') ? 0.5 : 1;
      const dir = this.isPadActive('rev') ? -1 : 1;
      const deltaPhase = ((beatsPerSec * dtSec) / cycleBeats) * speedMul * dir;

      ring.phase = (((ring.phase + deltaPhase) % 1) + 1) % 1;
      const contourVal = this.sampleContour(ring, ring.phase);

      if (pushLevels) {
        engine.setRingLevel(ring.id, contourVal);
      }

      const step = Math.floor(ring.phase * ring.steps) % ring.steps;
      if (step === ring.lastStep) continue;
      ring.lastStep = step;

      const audible = anySolo ? ring.solo : !ring.muted;
      if (!audible) continue;

      const pin = ring.pins[step] ?? 0;
      if (pin === -1) continue;

      const shouldFire =
        pin === 1 || Math.random() < Math.pow(contourVal, 1.25) * 0.94;
      if (!shouldFire) continue;

      this.fireRingStep(ring, step, contourVal, pin === 1, nowSec, engine);
    }

    // Advance the Generative Orbital Arpeggiator
    const pluckRing = this.rings[3];
    const chordRing = this.rings[2];
    const arpAudible = anySolo ? pluckRing.solo || chordRing.solo : !pluckRing.muted || !chordRing.muted;
    if (arpAudible) {
      const contourEnergy =
        (this.sampleContour(pluckRing, pluckRing.phase) +
          this.sampleContour(chordRing, chordRing.phase)) *
        0.5;
      this.arp.advance(
        dtSec,
        nowSec,
        this.bpm,
        this.rootPc,
        this.scaleId,
        contourEnergy,
        this.isPadActive('half'),
        this.isPadActive('rev'),
        engine,
        (vis) => {
          this.pitchEnergy[vis.pitchClass] = Math.min(
            1,
            Math.max(this.pitchEnergy[vis.pitchClass], 0.5 + vis.velocity * 0.45)
          );
          this.arpRays.push(vis);
          if (this.arpRays.length > 24) this.arpRays.shift();
        }
      );
    }
  }

  private fireRingStep(
    ring: RingState,
    step: number,
    contourVal: number,
    pinned: boolean,
    nowSec: number,
    engine: OrbitAudioEngine
  ): void {
    const meta = RING_META[ring.id];
    const pool = meta.degreePool;
    // Map ridge elevation + subtle phase-locked variation to scale degree so taller hills bloom higher!
    const heightBias = Math.floor(contourVal * (pool.length - 1));
    const jitter = Math.floor((Math.random() - 0.35) * 3);
    const poolIdx = Math.max(0, Math.min(pool.length - 1, heightBias + jitter));
    const degree = pool[poolIdx];

    const { freq, pitchClass } = scaleDegreeToNote(
      this.rootPc,
      this.scaleId,
      degree,
      meta.baseOctave
    );

    const velocity = pinned
      ? Math.max(0.62, Math.min(1, 0.45 + contourVal * 0.55))
      : Math.max(0.22, Math.min(1, 0.25 + contourVal * 0.72));

    const angle = (step / ring.steps) * Math.PI * 2 - Math.PI / 2;
    const pan = Math.cos(angle) * (ring.id === 0 ? 0.12 : 0.72);
    const [minD, maxD] = meta.decayRange;
    const decay = minD + contourVal * (maxD - minD);

    engine.trigger(ring.id, freq, velocity, pan, decay);
    this.arp.onRingTrigger(ring.id, contourVal, angle, nowSec, degree);

    ring.lastFireTime = nowSec;
    ring.lastPitchClass = pitchClass;
    this.pitchEnergy[pitchClass] = Math.min(1, Math.max(this.pitchEnergy[pitchClass], 0.55 + velocity * 0.45));

    this.ripples.push({
      ringId: ring.id,
      angle,
      pitchClass,
      velocity,
      bornAt: nowSec,
    });
    if (this.ripples.length > 28) {
      this.ripples.shift();
    }
  }

  /**
   * Tap DEAL: generates fresh organic contours & sparse pins, keeping current scale & mutes.
   * Hold DEAL (superShuffle = true): deals a whole new ambient world (scale, root, tempo, lengths, space).
   */
  public deal(superShuffle: boolean, engine?: OrbitAudioEngine): void {
    if (superShuffle) {
      this.bpm = Math.round(44 + Math.random() * 48);
      this.rootPc = Math.floor(Math.random() * 12);
      this.scaleId = SCALES[Math.floor(Math.random() * SCALES.length)].id;
      this.params.space = 0.55 + Math.random() * 0.35;
      this.params.shimmer = 0.12 + Math.random() * 0.58;
      this.params.feedback = 0.16 + Math.random() * 0.60;
      this.params.warmth = 0.25 + Math.random() * 0.55;
      this.params.tone = 0.34 + Math.random() * 0.48;
      this.params.tide = 0.30 + Math.random() * 0.50;
      this.params.drift = 0.14 + Math.random() * 0.38;
      this.arp.mode = ARP_MODES[Math.floor(Math.random() * ARP_MODES.length)].id;
      this.arp.rate = 0.25 + Math.random() * 0.52;
    }

    const usedLengths = new Set<number>();
    for (const ring of this.rings) {
      if (superShuffle) {
        let len = PRIME_STEP_CHOICES[Math.floor(Math.random() * PRIME_STEP_CHOICES.length)];
        let tries = 0;
        while (usedLengths.has(len) && tries < 10) {
          len = PRIME_STEP_CHOICES[Math.floor(Math.random() * PRIME_STEP_CHOICES.length)];
          tries++;
        }
        usedLengths.add(len);
        ring.steps = len;
        ring.division =
          ring.id === 0
            ? 2
            : ring.id === 1
              ? 1.5
              : DIVISIONS[1 + Math.floor(Math.random() * 3)];
      }

      const numPeaks = 1 + Math.floor(Math.random() * 3);
      const peaks: Array<[number, number, number]> = [];
      for (let p = 0; p < numPeaks; p++) {
        peaks.push([
          Math.random(),
          0.48 + Math.random() * 0.45,
          0.07 + Math.random() * 0.13,
        ]);
      }
      const floor = ring.id <= 1 ? 0.16 : 0.05;
      ring.contour = makeHillContour(peaks, floor);
      ring.pins = {};
      if (ring.id <= 2 || Math.random() < 0.65) {
        ring.pins[Math.floor(Math.random() * ring.steps)] = 1;
      }
    }

    if (engine) {
      this.syncAllToEngine(engine);
      if (superShuffle) {
        this.seedInitialChord(engine);
      }
    }
  }

  public getHarmonyLabel(): string {
    let active = 0;
    for (let i = 0; i < 12; i++) {
      if (this.pitchEnergy[i] > 0.2) active++;
    }
    return formatHarmonyLabel(this.rootPc, this.scaleId, active);
  }

  public encodeShareHash(): string {
    const payload = {
      b: this.bpm,
      r: this.rootPc,
      s: this.scaleId,
      t: this.theme,
      am: this.arp.mode,
      ar: Math.round(this.arp.rate * 100) / 100,
      p: this.params,
      rings: this.rings.map((r) => ({
        st: r.steps,
        dv: r.division,
        g: Math.round(r.gain * 100) / 100,
        m: r.muted ? 1 : 0,
        // Downsample 64 -> 16 contour points for compact shareable URL
        c: Array.from({ length: 16 }, (_, i) => Math.round(r.contour[i * 4] * 100) / 100),
        pins: r.pins,
      })),
    };
    const json = JSON.stringify(payload);
    return '#patch=' + btoa(unescape(encodeURIComponent(json)));
  }

  public tryLoadFromHash(hash: string, engine?: OrbitAudioEngine): boolean {
    if (!hash.startsWith('#patch=')) return false;
    try {
      const json = decodeURIComponent(escape(atob(hash.slice(7))));
      const data = JSON.parse(json);
      if (typeof data.b === 'number') this.bpm = Math.max(24, Math.min(160, data.b));
      if (typeof data.r === 'number') this.rootPc = ((data.r % 12) + 12) % 12;
      if (typeof data.s === 'string') this.scaleId = data.s as ScaleId;
      if (data.t === 'day' || data.t === 'night') this.theme = data.t;
      if (typeof data.am === 'string') this.arp.mode = data.am as ArpMode;
      if (typeof data.ar === 'number') this.arp.rate = Math.max(0, Math.min(1, data.ar));
      if (data.p && typeof data.p === 'object') {
        this.params = { ...this.params, ...data.p };
      }
      if (Array.isArray(data.rings) && data.rings.length === 5) {
        data.rings.forEach((sr: { st: number; dv: number; g: number; m: number; c: number[]; pins: Record<number, 1 | -1> }, idx: number) => {
          const ring = this.rings[idx];
          ring.steps = Math.max(3, Math.min(32, sr.st || ring.steps));
          ring.division = sr.dv || ring.division;
          ring.gain = typeof sr.g === 'number' ? sr.g : ring.gain;
          ring.muted = Boolean(sr.m);
          ring.pins = sr.pins || {};
          if (Array.isArray(sr.c) && sr.c.length === 16) {
            for (let i = 0; i < CONTOUR_RES; i++) {
              const f = (i / CONTOUR_RES) * 16;
              const i0 = Math.floor(f) % 16;
              const i1 = (i0 + 1) % 16;
              const frac = f - Math.floor(f);
              ring.contour[i] = sr.c[i0] + (sr.c[i1] - sr.c[i0]) * frac;
            }
          }
        });
      }
      if (engine) this.syncAllToEngine(engine);
      return true;
    } catch {
      return false;
    }
  }
}
