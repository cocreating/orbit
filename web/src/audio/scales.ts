export const NOTE_NAMES = [
  'C',
  'C#',
  'D',
  'Eb',
  'E',
  'F',
  'F#',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
] as const;

export type ScaleId =
  | 'lydian'
  | 'minor9'
  | 'hirajoshi'
  | 'just5'
  | 'dorian'
  | 'penta'
  | 'phrygian';

export interface ScaleDef {
  id: ScaleId;
  label: string;
  chordSuffix: string;
  /** Semitone offsets from root (used for visual 12-PC clock & ET tuning). */
  semitones: readonly number[];
  /** Optional pure Just Intonation frequency ratios matching `semitones`. */
  ratios?: readonly number[];
}

export const SCALES: readonly ScaleDef[] = [
  {
    id: 'lydian',
    label: 'LYDIAN',
    chordSuffix: 'MAJ9#11',
    semitones: [0, 2, 4, 6, 7, 9, 11],
  },
  {
    id: 'minor9',
    label: 'MINOR 9',
    chordSuffix: 'M9',
    semitones: [0, 2, 3, 5, 7, 10],
  },
  {
    id: 'hirajoshi',
    label: 'HIRAJOSHI',
    chordSuffix: 'SUSb6',
    semitones: [0, 2, 3, 7, 8],
  },
  {
    id: 'just5',
    label: 'JUST 5-LIM',
    chordSuffix: 'JI·9',
    semitones: [0, 2, 4, 7, 9, 11],
    ratios: [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3, 15 / 8],
  },
  {
    id: 'dorian',
    label: 'DORIAN',
    chordSuffix: 'M11',
    semitones: [0, 2, 3, 5, 7, 9, 10],
  },
  {
    id: 'penta',
    label: 'PENTA',
    chordSuffix: 'ADD9',
    semitones: [0, 2, 4, 7, 9],
  },
  {
    id: 'phrygian',
    label: 'PHRYGIAN',
    chordSuffix: 'Mb9',
    semitones: [0, 1, 3, 5, 7, 8, 10],
  },
] as const;

export function getScale(id: ScaleId): ScaleDef {
  return SCALES.find((s) => s.id === id) ?? SCALES[0];
}

/** Converts MIDI note number to Hz (A4 = 440 Hz). */
export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Resolves a scale degree + octave into exact frequency and 12-TET pitch class. */
export function scaleDegreeToNote(
  rootPc: number,
  scaleId: ScaleId,
  degree: number,
  baseOctave: number
): { freq: number; pitchClass: number } {
  const scale = getScale(scaleId);
  const len = scale.semitones.length;
  const octaveOffset = Math.floor(degree / len);
  const idx = ((degree % len) + len) % len;
  const semi = scale.semitones[idx];
  const pitchClass = (((rootPc + semi) % 12) + 12) % 12;

  const rootMidi = 12 * (baseOctave + 1) + rootPc;
  if (scale.ratios) {
    const rootHz = midiToHz(rootMidi);
    const freq = rootHz * scale.ratios[idx] * Math.pow(2, octaveOffset);
    return { freq, pitchClass };
  }

  const midi = rootMidi + semi + octaveOffset * 12;
  return { freq: midiToHz(midi), pitchClass };
}

/** Formats a clean architectural harmony label for the telemetry bar & center polygon. */
export function formatHarmonyLabel(rootPc: number, scaleId: ScaleId, activeCount: number): string {
  const rootName = NOTE_NAMES[((rootPc % 12) + 12) % 12];
  const scale = getScale(scaleId);
  if (activeCount <= 1) return `${rootName}·DRONE`;
  return `${rootName}${scale.chordSuffix}`;
}
