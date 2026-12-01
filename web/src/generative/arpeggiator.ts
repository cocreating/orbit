import type { OrbitAudioEngine } from '../audio/engine';
import { scaleDegreeToNote, type ScaleId } from '../audio/scales';

export type ArpMode = 'off' | 'drift' | 'bloom' | 'pendulum' | 'cascade';

export const ARP_MODES: ReadonlyArray<{ id: ArpMode; label: string }> = [
  { id: 'off', label: 'OFF' },
  { id: 'drift', label: 'DRIFT' },
  { id: 'bloom', label: 'BLOOM' },
  { id: 'pendulum', label: 'PENDULUM' },
  { id: 'cascade', label: 'CASCADE' },
];

export interface ArpNoteVisual {
  ringId: number;
  angle: number;
  pitchClass: number;
  velocity: number;
  bornAt: number;
}

interface QueuedCascadeNote {
  fireAt: number;
  degree: number;
  octave: number;
  velocity: number;
  pan: number;
  decay: number;
  ringId: number;
  angle: number;
  asPad: boolean;
}

const BLOOM_PATTERN = [0, 4, 6, 7, 9, 11, 7, 4, 2, 6, 9, 4];

/**
 * Organic, rubato-breathing generative arpeggiator driven by the active scale,
 * sculpted ring contours, and polyrhythmic triggers.
 */
export class OrbitalArpeggiator {
  public mode: ArpMode = 'bloom';
  /** Normalized density / rate [0..1]. */
  public rate = 0.48;

  private clockAccum = 0;
  private nextStepInterval = 0.35;
  private walkDegree = 2;
  private bloomIndex = 0;
  private pendIndex = 0;
  private pendDir = 1;
  private phrasePhase = 0;
  private queue: QueuedCascadeNote[] = [];

  public reset(): void {
    this.clockAccum = 0;
    this.nextStepInterval = 0.25;
    this.bloomIndex = 0;
    this.pendIndex = 0;
    this.pendDir = 1;
    this.queue = [];
  }

  /**
   * Called by the sequencer when CHORD (2) or PLUCK (3) fires.
   * In `cascade` mode, tall sculpted hills blossom into delicate 2–5 note rubato harp flurries.
   */
  public onRingTrigger(
    ringId: number,
    contourVal: number,
    angle: number,
    nowSec: number,
    baseDegree: number
  ): void {
    if (this.mode !== 'cascade') return;
    if (ringId !== 2 && ringId !== 3) return;
    if (this.queue.length > 14) return;

    // Higher ridge -> more notes in the harp/koto flourish (2 to 5 notes).
    const count = Math.min(5, Math.max(2, Math.round(1.6 + contourVal * 3.2 + this.rate * 1.1)));
    const baseSpacing = 0.145 - this.rate * 0.072; // 73ms .. 145ms
    let offset = baseSpacing * 0.85;
    const ascending = Math.random() < 0.72;

    for (let i = 0; i < count; i++) {
      // Gentle natural rubato deceleration as the flurry blooms
      const rubato = 1 + i * 0.14 + (Math.random() - 0.5) * 0.16;
      const stepDelta = ascending ? i * 2 + (i % 2) : (count - 1 - i) * 2;
      const deg = baseDegree + stepDelta;
      const vel = Math.max(0.18, (0.28 + contourVal * 0.42) * Math.pow(0.84, i));
      const sweepPan = Math.cos(angle) * 0.5 + ((i / Math.max(1, count - 1)) - 0.5) * 0.7;

      this.queue.push({
        fireAt: nowSec + offset,
        degree: deg,
        octave: i >= 3 ? 4 : 3,
        velocity: vel,
        pan: Math.max(-0.88, Math.min(0.88, sweepPan)),
        decay: 0.38 + contourVal * 0.42,
        ringId,
        angle: angle + i * 0.14,
        asPad: i === count - 1 && contourVal > 0.62,
      });

      offset += baseSpacing * rubato;
    }
  }

  /**
   * Advances the generative arpeggiator and emits notes + visual rays.
   */
  public advance(
    dtSec: number,
    nowSec: number,
    bpm: number,
    rootPc: number,
    scaleId: ScaleId,
    contourEnergy: number,
    halfTime: boolean,
    reverse: boolean,
    engine: OrbitAudioEngine,
    onNote: (vis: ArpNoteVisual) => void
  ): void {
    if (this.mode === 'off') {
      this.queue.length = 0;
      return;
    }

    // 1. Drain any due micro-timed cascade flurry notes
    if (this.queue.length > 0) {
      let remaining: QueuedCascadeNote[] | null = null;
      for (const item of this.queue) {
        if (nowSec >= item.fireAt) {
          this.emitNote(item, rootPc, scaleId, nowSec, engine, onNote);
        } else {
          if (!remaining) remaining = [];
          remaining.push(item);
        }
      }
      this.queue = remaining ?? [];
    }

    // In pure cascade mode, also allow tall ridges to spawn occasional delicate grace echoes
    if (this.mode === 'cascade') {
      return;
    }

    // 2. Continuous organic pulse for DRIFT, BLOOM, PENDULUM
    const speedMul = halfTime ? 0.5 : 1;
    this.clockAccum += dtSec * speedMul;
    this.phrasePhase = (this.phrasePhase + dtSec * 0.18) % 1;

    if (this.clockAccum < this.nextStepInterval) return;
    this.clockAccum = 0;

    // Musical rubato step interval scaled by BPM and arpRate
    const beatSec = 60 / Math.max(28, bpm);
    const baseSubdiv = 1.0 - this.rate * 0.72; // ~1.0 beat down to ~0.28 beat
    const humanize = 0.86 + Math.random() * 0.34;
    this.nextStepInterval = Math.max(0.11, beatSec * baseSubdiv * humanize);

    // Breathing musical rests so the arpeggio never sounds mechanical
    const restProb = Math.max(0.08, 0.44 - this.rate * 0.24 - contourEnergy * 0.14);
    if (Math.random() < restProb) return;

    const dir = reverse ? -1 : 1;
    let degree = 0;
    let octave = 3;

    if (this.mode === 'drift') {
      // Brownian random walk with gentle gravity back toward the center register
      const moves = [-2, -1, -1, 1, 1, 2];
      const delta = moves[Math.floor(Math.random() * moves.length)] * dir;
      this.walkDegree = Math.max(0, Math.min(11, this.walkDegree + delta));
      if (this.walkDegree > 9 && Math.random() < 0.45) this.walkDegree -= 2;
      degree = this.walkDegree;
      octave = Math.random() < 0.22 ? 4 : 3;
    } else if (this.mode === 'bloom') {
      this.bloomIndex = (this.bloomIndex + dir + BLOOM_PATTERN.length) % BLOOM_PATTERN.length;
      degree = BLOOM_PATTERN[this.bloomIndex];
      octave = degree >= 7 && Math.random() < 0.45 ? 4 : 3;
    } else {
      // PENDULUM: breathing sweep across 10 scale degrees with occasional octave lift
      this.pendIndex += this.pendDir * dir;
      if (this.pendIndex >= 9) {
        this.pendIndex = 9;
        this.pendDir = -1;
      } else if (this.pendIndex <= 0) {
        this.pendIndex = 0;
        this.pendDir = 1;
      }
      degree = this.pendIndex;
      octave = this.pendIndex >= 6 && Math.random() < 0.35 ? 4 : 3;
    }

    const phraseWave = Math.sin(this.phrasePhase * Math.PI * 2) * 0.5 + 0.5;
    const velocity = Math.max(0.16, Math.min(0.76, 0.22 + phraseWave * 0.30 + contourEnergy * 0.24));
    const angle = (degree / 12) * Math.PI * 2 - Math.PI / 2 + (Math.random() - 0.5) * 0.25;
    const pan = Math.sin(this.phrasePhase * Math.PI * 2 + degree * 0.4) * 0.68;

    this.emitNote(
      {
        fireAt: nowSec,
        degree,
        octave,
        velocity,
        pan,
        decay: 0.36 + (1 - this.rate) * 0.38,
        ringId: 3,
        angle,
        asPad: phraseWave > 0.78 && Math.random() < 0.32,
      },
      rootPc,
      scaleId,
      nowSec,
      engine,
      onNote
    );
  }

  private emitNote(
    item: QueuedCascadeNote,
    rootPc: number,
    scaleId: ScaleId,
    nowSec: number,
    engine: OrbitAudioEngine,
    onNote: (vis: ArpNoteVisual) => void
  ): void {
    const { freq, pitchClass } = scaleDegreeToNote(rootPc, scaleId, item.degree, item.octave);

    // Primary luminous Karplus-Strong harp/koto voice
    engine.trigger(3, freq, item.velocity, item.pan, item.decay);

    // Occasional soft felt/glass chord shimmer double on phrase peaks
    if (item.asPad) {
      engine.trigger(2, freq * 0.5, item.velocity * 0.52, -item.pan * 0.6, 0.72);
    }

    onNote({
      ringId: item.ringId,
      angle: item.angle,
      pitchClass,
      velocity: item.velocity,
      bornAt: nowSec,
    });
  }
}
