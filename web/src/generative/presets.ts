import type { ParamKey } from '../audio/engine';
import type { ScaleId } from '../audio/scales';
import type { ArpMode } from './arpeggiator';

export const CONTOUR_RES = 64;

export interface RingPreset {
  steps: number;
  division: number;
  gain: number;
  contour: number[];
  pins: Partial<Record<number, 1 | -1>>;
}

export interface PlatePreset {
  num: string;
  name: string;
  theme: 'day' | 'night';
  bpm: number;
  rootPc: number;
  scaleId: ScaleId;
  arpMode: ArpMode;
  arpRate: number;
  params: Record<ParamKey, number>;
  rings: RingPreset[];
}

/** Helper to sculpt smooth organic hills around a 64-point circular contour. */
export function makeHillContour(peaks: Array<[number, number, number]>, floor = 0.08): number[] {
  const out = new Array<number>(CONTOUR_RES).fill(floor);
  for (let i = 0; i < CONTOUR_RES; i++) {
    const t = i / CONTOUR_RES;
    let val = floor;
    for (const [center, height, width] of peaks) {
      let dist = Math.abs(t - center);
      if (dist > 0.5) dist = 1 - dist;
      const w = Math.max(0.03, width);
      val += height * Math.exp(-(dist * dist) / (2 * w * w));
    }
    out[i] = Math.max(0, Math.min(1, val));
  }
  return out;
}

export const PLATES: readonly PlatePreset[] = [
  {
    num: '01',
    name: 'FIRST LIGHT',
    theme: 'day',
    bpm: 66,
    rootPc: 2, // D
    scaleId: 'lydian',
    arpMode: 'bloom',
    arpRate: 0.44,
    params: {
      master: 0.82,
      space: 0.74,
      shimmer: 0.36,
      feedback: 0.34,
      warmth: 0.44,
      tone: 0.58,
      tide: 0.48,
      drift: 0.22,
    },
    rings: [
      { steps: 13, division: 2, gain: 0.78, contour: makeHillContour([[0.12, 0.72, 0.16], [0.64, 0.48, 0.14]], 0.18), pins: { 0: 1 } },
      { steps: 11, division: 1.5, gain: 0.82, contour: makeHillContour([[0.25, 0.76, 0.18], [0.76, 0.62, 0.15]], 0.22), pins: { 0: 1, 5: 1 } },
      { steps: 9, division: 1, gain: 0.76, contour: makeHillContour([[0.08, 0.70, 0.12], [0.48, 0.78, 0.11], [0.82, 0.45, 0.10]], 0.08), pins: { 0: 1 } },
      { steps: 7, division: 0.5, gain: 0.78, contour: makeHillContour([[0.18, 0.82, 0.09], [0.55, 0.62, 0.10], [0.88, 0.50, 0.08]], 0.06), pins: { 2: 1 } },
      { steps: 16, division: 0.75, gain: 0.62, contour: makeHillContour([[0.35, 0.64, 0.14], [0.80, 0.52, 0.12]], 0.14), pins: {} },
    ],
  },
  {
    num: '02',
    name: 'VELVET HALO',
    theme: 'night',
    bpm: 54,
    rootPc: 9, // A
    scaleId: 'minor9',
    arpMode: 'drift',
    arpRate: 0.36,
    params: {
      master: 0.82,
      space: 0.84,
      shimmer: 0.28,
      feedback: 0.68,
      warmth: 0.58,
      tone: 0.46,
      tide: 0.62,
      drift: 0.34,
    },
    rings: [
      { steps: 17, division: 2, gain: 0.86, contour: makeHillContour([[0.05, 0.82, 0.20], [0.55, 0.60, 0.18]], 0.24), pins: { 0: 1 } },
      { steps: 13, division: 1.5, gain: 0.80, contour: makeHillContour([[0.32, 0.75, 0.16], [0.78, 0.68, 0.18]], 0.26), pins: { 0: 1 } },
      { steps: 11, division: 1.5, gain: 0.66, contour: makeHillContour([[0.22, 0.64, 0.12], [0.68, 0.56, 0.11]], 0.06), pins: {} },
      { steps: 9, division: 0.75, gain: 0.62, contour: makeHillContour([[0.42, 0.72, 0.08], [0.85, 0.50, 0.08]], 0.04), pins: { 4: 1 } },
      { steps: 15, division: 0.75, gain: 0.82, contour: makeHillContour([[0.15, 0.84, 0.16], [0.58, 0.78, 0.16], [0.90, 0.60, 0.12]], 0.24), pins: { 0: 1, 7: 1 } },
    ],
  },
  {
    num: '03',
    name: 'STILL WATER',
    theme: 'day',
    bpm: 58,
    rootPc: 5, // F
    scaleId: 'just5',
    arpMode: 'off',
    arpRate: 0.32,
    params: {
      master: 0.82,
      space: 0.82,
      shimmer: 0.52,
      feedback: 0.32,
      warmth: 0.36,
      tone: 0.60,
      tide: 0.72,
      drift: 0.14,
    },
    rings: [
      { steps: 19, division: 2, gain: 0.76, contour: makeHillContour([[0.20, 0.70, 0.22]], 0.22), pins: { 0: 1 } },
      { steps: 13, division: 2, gain: 0.88, contour: makeHillContour([[0.10, 0.84, 0.22], [0.62, 0.72, 0.18]], 0.30), pins: { 0: 1, 6: 1 } },
      { steps: 7, division: 1.5, gain: 0.82, contour: makeHillContour([[0.30, 0.78, 0.14], [0.78, 0.66, 0.14]], 0.10), pins: { 0: 1 } },
      { steps: 11, division: 0.75, gain: 0.66, contour: makeHillContour([[0.16, 0.64, 0.09], [0.65, 0.58, 0.09]], 0.04), pins: {} },
      { steps: 17, division: 1, gain: 0.54, contour: makeHillContour([[0.50, 0.54, 0.18]], 0.12), pins: {} },
    ],
  },
  {
    num: '04',
    name: 'GLASS RAIN',
    theme: 'night',
    bpm: 82,
    rootPc: 4, // E
    scaleId: 'hirajoshi',
    arpMode: 'cascade',
    arpRate: 0.62,
    params: {
      master: 0.82,
      space: 0.78,
      shimmer: 0.62,
      feedback: 0.42,
      warmth: 0.34,
      tone: 0.70,
      tide: 0.40,
      drift: 0.20,
    },
    rings: [
      { steps: 11, division: 2, gain: 0.66, contour: makeHillContour([[0.08, 0.62, 0.15]], 0.14), pins: { 0: 1 } },
      { steps: 13, division: 1.5, gain: 0.68, contour: makeHillContour([[0.35, 0.68, 0.16], [0.82, 0.54, 0.14]], 0.18), pins: {} },
      { steps: 9, division: 1, gain: 0.78, contour: makeHillContour([[0.15, 0.74, 0.11], [0.60, 0.70, 0.11]], 0.08), pins: { 0: 1 } },
      { steps: 7, division: 0.5, gain: 0.86, contour: makeHillContour([[0.10, 0.88, 0.09], [0.42, 0.82, 0.09], [0.75, 0.78, 0.08]], 0.12), pins: { 0: 1, 3: 1 } },
      { steps: 12, division: 0.75, gain: 0.64, contour: makeHillContour([[0.28, 0.65, 0.12], [0.72, 0.58, 0.12]], 0.12), pins: {} },
    ],
  },
  {
    num: '05',
    name: 'SALT & SILK',
    theme: 'day',
    bpm: 50,
    rootPc: 0, // C
    scaleId: 'dorian',
    arpMode: 'pendulum',
    arpRate: 0.40,
    params: {
      master: 0.82,
      space: 0.80,
      shimmer: 0.34,
      feedback: 0.58,
      warmth: 0.62,
      tone: 0.46,
      tide: 0.58,
      drift: 0.32,
    },
    rings: [
      { steps: 15, division: 2, gain: 0.86, contour: makeHillContour([[0.15, 0.84, 0.20], [0.68, 0.66, 0.16]], 0.24), pins: { 0: 1 } },
      { steps: 11, division: 2, gain: 0.84, contour: makeHillContour([[0.45, 0.82, 0.20], [0.88, 0.64, 0.16]], 0.24), pins: { 0: 1 } },
      { steps: 8, division: 1.5, gain: 0.70, contour: makeHillContour([[0.26, 0.66, 0.12], [0.74, 0.58, 0.12]], 0.08), pins: {} },
      { steps: 13, division: 0.5, gain: 0.72, contour: makeHillContour([[0.18, 0.76, 0.08], [0.58, 0.68, 0.08]], 0.06), pins: { 2: 1 } },
      { steps: 9, division: 0.75, gain: 0.78, contour: makeHillContour([[0.10, 0.80, 0.14], [0.52, 0.74, 0.14]], 0.20), pins: { 0: 1 } },
    ],
  },
];
