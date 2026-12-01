export const PARAM_ID = {
  MASTER_GAIN: 0,
  SPACE: 1,
  SHIMMER: 2,
  FEEDBACK: 3,
  WARMTH: 4,
  TONE: 5,
  TIDE: 6,
  DRIFT: 7,
  PAD_FREEZE: 10,
  PAD_DRIFT: 11,
  PAD_REV: 12,
  PAD_HALF: 13,
  RING_GAIN_0: 20,
  RING_GAIN_1: 21,
  RING_GAIN_2: 22,
  RING_GAIN_3: 23,
  RING_GAIN_4: 24,
} as const;

export type ParamKey =
  | 'master'
  | 'space'
  | 'shimmer'
  | 'feedback'
  | 'warmth'
  | 'tone'
  | 'tide'
  | 'drift';

export const PARAM_KEY_TO_ID: Record<ParamKey, number> = {
  master: PARAM_ID.MASTER_GAIN,
  space: PARAM_ID.SPACE,
  shimmer: PARAM_ID.SHIMMER,
  feedback: PARAM_ID.FEEDBACK,
  warmth: PARAM_ID.WARMTH,
  tone: PARAM_ID.TONE,
  tide: PARAM_ID.TIDE,
  drift: PARAM_ID.DRIFT,
};

export interface TelemetryFrame {
  scope: Float32Array;
  levels: Float32Array;
}

/**
 * Manages the Web Audio `AudioContext`, loads `dsp.wasm` into `worklet.js`,
 * streams real-time synthesis commands and telemetry, and encodes stereo WAV recordings.
 */
export class OrbitAudioEngine {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private readyPromise: Promise<void> | null = null;
  private isReady = false;
  private running = false;

  // Live telemetry updated ~30 Hz from Rust WASM
  public readonly scope = new Float32Array(64);
  public readonly levels = new Float32Array(8);
  public sampleRate = 48000;

  // Lossless stereo recording chunks
  private recording = false;
  private recLeftChunks: Float32Array[] = [];
  private recRightChunks: Float32Array[] = [];
  private recSampleCount = 0;

  public async ensureReady(): Promise<void> {
    if (this.isReady && this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }

    if (this.readyPromise) {
      await this.readyPromise;
      if (this.ctx && this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }

    this.readyPromise = this.bootstrap();
    await this.readyPromise;
  }

  private async bootstrap(): Promise<void> {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx({ latencyHint: 'interactive' });
    this.ctx = ctx;
    this.sampleRate = ctx.sampleRate;

    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    await ctx.audioWorklet.addModule('./worklet.js');

    const response = await fetch('./dsp.wasm');
    if (!response.ok) {
      throw new Error(`Failed to fetch dsp.wasm (${response.status})`);
    }
    const wasmBytes = await response.arrayBuffer();

    const node = new AudioWorkletNode(ctx, 'orbit-wasm-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    node.connect(ctx.destination);
    this.node = node;

    await new Promise<void>((resolve, reject) => {
      node.port.onmessage = (event: MessageEvent) => {
        const msg = event.data;
        if (!msg || !msg.type) return;

        if (msg.type === 'ready') {
          this.isReady = true;
          this.sampleRate = msg.sampleRate || ctx.sampleRate;
          resolve();
        } else if (msg.type === 'error') {
          reject(new Error(msg.message || 'WASM AudioWorklet initialization error'));
        } else if (msg.type === 'telemetry') {
          this.scope.set(msg.scope);
          this.levels.set(msg.levels);
        } else if (msg.type === 'recChunk' && this.recording) {
          this.recLeftChunks.push(msg.left);
          this.recRightChunks.push(msg.right);
          this.recSampleCount += msg.left.length;
        }
      };

      node.port.postMessage({ type: 'init', wasmBytes }, [wasmBytes]);
    });
  }

  public async setRunning(active: boolean): Promise<void> {
    if (active) {
      await this.ensureReady();
    }
    this.running = active;
    if (this.ctx && active && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this.node?.port.postMessage({ type: 'running', value: active });
  }

  public isRunning(): boolean {
    return this.running;
  }

  public setParam(id: number, value: number): void {
    this.node?.port.postMessage({ type: 'param', id, value });
  }

  public setRingLevel(ring: number, level: number): void {
    this.node?.port.postMessage({ type: 'ringLevel', ring, level });
  }

  public trigger(voice: number, freq: number, velocity: number, pan: number, decay: number): void {
    this.node?.port.postMessage({ type: 'trigger', voice, freq, velocity, pan, decay });
  }

  public reset(): void {
    this.node?.port.postMessage({ type: 'reset' });
  }

  public isRecording(): boolean {
    return this.recording;
  }

  public getRecordingSeconds(): number {
    return this.recSampleCount / Math.max(1, this.sampleRate);
  }

  public startRecording(): void {
    this.recLeftChunks = [];
    this.recRightChunks = [];
    this.recSampleCount = 0;
    this.recording = true;
    this.node?.port.postMessage({ type: 'recording', value: true });
  }

  public stopRecordingAndBuildWav(): Blob | null {
    this.recording = false;
    this.node?.port.postMessage({ type: 'recording', value: false });
    if (this.recSampleCount === 0) return null;

    const wav = encodeStereoWav16(this.recLeftChunks, this.recRightChunks, this.recSampleCount, this.sampleRate);
    this.recLeftChunks = [];
    this.recRightChunks = [];
    this.recSampleCount = 0;
    return wav;
  }
}

/** Encodes raw stereo Float32 chunks into a lossless 16-bit PCM WAV Blob. */
function encodeStereoWav16(
  leftChunks: Float32Array[],
  rightChunks: Float32Array[],
  totalFrames: number,
  sampleRate: number
): Blob {
  const numChannels = 2;
  const bytesPerSample = 2;
  const dataBytes = totalFrames * numChannels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let c = 0; c < leftChunks.length; c++) {
    const l = leftChunks[c];
    const r = rightChunks[c];
    for (let i = 0; i < l.length; i++) {
      const ls = Math.max(-1, Math.min(1, l[i]));
      const rs = Math.max(-1, Math.min(1, r[i]));
      view.setInt16(offset, ls < 0 ? ls * 0x8000 : ls * 0x7fff, true);
      offset += 2;
      view.setInt16(offset, rs < 0 ? rs * 0x8000 : rs * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}
