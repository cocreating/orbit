// AudioWorkletProcessor hosting the zero-allocation Rust WASM DSP engine.

const SCOPE_SIZE = 64;
const LEVELS_SIZE = 8;

class OrbitWasmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.exports = null;
    this.enginePtr = 0;
    this.outLPtr = 0;
    this.outRPtr = 0;
    this.scopePtr = 0;
    this.levelsPtr = 0;

    this.cachedBuffer = null;
    this.outLView = null;
    this.outRView = null;
    this.scopeView = null;
    this.levelsView = null;

    this.running = false;
    this.recording = false;
    this.pendingMessages = [];
    this.telemetryCounter = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || !msg.type) return;

      if (msg.type === 'init') {
        this.initWasm(msg.wasmBytes);
        return;
      }

      if (!this.exports) {
        this.pendingMessages.push(msg);
        return;
      }

      this.handleMessage(msg);
    };
  }

  async initWasm(wasmBytes) {
    try {
      const { instance } = await WebAssembly.instantiate(wasmBytes, {});
      this.exports = instance.exports;
      this.enginePtr = this.exports.engine_new(sampleRate);
      this.outLPtr = this.exports.engine_out_l_ptr(this.enginePtr);
      this.outRPtr = this.exports.engine_out_r_ptr(this.enginePtr);
      this.scopePtr = this.exports.engine_scope_ptr(this.enginePtr);
      this.levelsPtr = this.exports.engine_levels_ptr(this.enginePtr);
      this.refreshViews();

      for (const queued of this.pendingMessages) {
        this.handleMessage(queued);
      }
      this.pendingMessages.length = 0;

      this.port.postMessage({ type: 'ready', sampleRate });
    } catch (err) {
      this.port.postMessage({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  refreshViews() {
    const buf = this.exports.memory.buffer;
    if (this.cachedBuffer === buf) return;
    this.cachedBuffer = buf;
    this.outLView = new Float32Array(buf, this.outLPtr, 512);
    this.outRView = new Float32Array(buf, this.outRPtr, 512);
    this.scopeView = new Float32Array(buf, this.scopePtr, SCOPE_SIZE);
    this.levelsView = new Float32Array(buf, this.levelsPtr, LEVELS_SIZE);
  }

  handleMessage(msg) {
    switch (msg.type) {
      case 'param':
        this.exports.engine_set_param(this.enginePtr, msg.id, msg.value);
        break;
      case 'ringLevel':
        this.exports.engine_set_ring_level(this.enginePtr, msg.ring, msg.level);
        break;
      case 'trigger':
        this.exports.engine_trigger(
          this.enginePtr,
          msg.voice,
          msg.freq,
          msg.velocity,
          msg.pan,
          msg.decay
        );
        break;
      case 'running':
        this.running = Boolean(msg.value);
        break;
      case 'recording':
        this.recording = Boolean(msg.value);
        break;
      case 'reset':
        this.exports.engine_reset(this.enginePtr);
        break;
      default:
        break;
    }
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const left = output[0];
    const right = output[1] || output[0];
    const frames = left.length;

    if (!this.exports || !this.enginePtr || !this.running) {
      left.fill(0);
      if (right !== left) right.fill(0);
      return true;
    }

    this.exports.engine_process(this.enginePtr, frames);
    this.refreshViews();

    left.set(this.outLView.subarray(0, frames));
    if (right !== left) {
      right.set(this.outRView.subarray(0, frames));
    }

    if (this.recording) {
      const recL = new Float32Array(frames);
      const recR = new Float32Array(frames);
      recL.set(left);
      recR.set(right);
      this.port.postMessage({ type: 'recChunk', left: recL, right: recR }, [
        recL.buffer,
        recR.buffer,
      ]);
    }

    this.telemetryCounter += 1;
    if (this.telemetryCounter >= 12) {
      this.telemetryCounter = 0;
      const scopeCopy = new Float32Array(SCOPE_SIZE);
      const levelsCopy = new Float32Array(LEVELS_SIZE);
      scopeCopy.set(this.scopeView);
      levelsCopy.set(this.levelsView);
      this.port.postMessage({ type: 'telemetry', scope: scopeCopy, levels: levelsCopy }, [
        scopeCopy.buffer,
        levelsCopy.buffer,
      ]);
    }

    return true;
  }
}

registerProcessor('orbit-wasm-processor', OrbitWasmProcessor);
