import { PARAM_KEY_TO_ID, type OrbitAudioEngine, type ParamKey } from '../audio/engine';
import { NOTE_NAMES, SCALES, getScale } from '../audio/scales';
import { ARP_MODES, type ArpMode } from '../generative/arpeggiator';
import { PLATES } from '../generative/presets';
import {
  DIVISIONS,
  RING_META,
  type OrbitSequencer,
  type PadName,
} from '../generative/sequencer';

/** 1px architectural micro-glyphs inspired by yawp's voice edge rail. */
const VOICE_GLYPHS: readonly string[] = [
  // 0: SUB — concentric target
  `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="8" cy="8" r="1.8" fill="currentColor"/></svg>`,
  // 1: DRONE — dual beating waves
  `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M1.5 6.5 Q4.75 2.5 8 6.5 T14.5 6.5" fill="none" stroke="currentColor" stroke-width="1.15"/><path d="M1.5 10 Q4.75 6 8 10 T14.5 10" fill="none" stroke="currentColor" stroke-width="1.15" opacity="0.55"/></svg>`,
  // 2: CHORD — stacked harmonic bars
  `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><line x1="2.5" y1="4.5" x2="13.5" y2="4.5" stroke="currentColor" stroke-width="1.2"/><line x1="2.5" y1="8" x2="11" y2="8" stroke="currentColor" stroke-width="1.2"/><line x1="2.5" y1="11.5" x2="13.5" y2="11.5" stroke="currentColor" stroke-width="1.2"/></svg>`,
  // 3: PLUCK — resonant string peak
  `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><polyline points="1.5,9.5 5.5,3.5 9.5,12 12.5,7 14.5,9.5" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>`,
  // 4: WIRE — feedback loop infinity
  `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M5 5.5 C2.5 5.5 2.5 10.5 5 10.5 C7.2 10.5 8.8 5.5 11 5.5 C13.5 5.5 13.5 10.5 11 10.5 C8.8 10.5 7.2 5.5 5 5.5 Z" fill="none" stroke="currentColor" stroke-width="1.15"/></svg>`,
];

interface SliderSpec {
  key: ParamKey | 'arpRate';
  label: string;
}

const SCULPT_SLIDERS: readonly SliderSpec[] = [
  { key: 'space', label: 'SPACE' },
  { key: 'shimmer', label: 'SHIMMER' },
  { key: 'feedback', label: 'VELVET' },
  { key: 'warmth', label: 'WARMTH' },
  { key: 'tone', label: 'TONE' },
  { key: 'tide', label: 'TIDE' },
  { key: 'drift', label: 'DRIFT' },
  { key: 'arpRate', label: 'ARP RATE' },
  { key: 'master', label: 'LEVEL' },
];

export interface DeckControllerOptions {
  seq: OrbitSequencer;
  engine: OrbitAudioEngine;
  onTogglePlay: () => Promise<void>;
  onToast: (msg: string) => void;
}

const THEME_KEY = 'orbit:theme';

export class DeckController {
  private seq: OrbitSequencer;
  private engine: OrbitAudioEngine;
  private onTogglePlay: () => Promise<void>;
  private onToast: (msg: string) => void;

  private voiceButtons: HTMLButtonElement[] = [];
  private voiceMeters: HTMLSpanElement[] = [];
  private sliderEls = new Map<
    ParamKey | 'arpRate',
    { fill: HTMLDivElement; cursor: HTMLDivElement; val: HTMLSpanElement }
  >();
  private arpButtons: HTMLButtonElement[] = [];
  private rootButtons: HTMLButtonElement[] = [];
  private scaleButtons: HTMLButtonElement[] = [];
  private padButtons = new Map<PadName, HTMLButtonElement>();
  private lastPadTapAt = new Map<PadName, number>();

  constructor(opts: DeckControllerOptions) {
    this.seq = opts.seq;
    this.engine = opts.engine;
    this.onTogglePlay = opts.onTogglePlay;
    this.onToast = opts.onToast;

    this.buildVoiceStrip();
    this.buildSculptDrawer();
    this.bindTopbar();
    this.bindRingHud();
    this.bindDeckAndPads();
    this.bindModal();
    this.bindKeyboardShortcuts();

    this.applyTheme();
    this.refreshAll();
  }

  private buildVoiceStrip(): void {
    const strip = document.getElementById('voice-strip');
    if (!strip) return;
    strip.innerHTML = '';

    RING_META.forEach((meta, idx) => {
      const btn = document.createElement('button');
      btn.className = 'voice-btn';
      btn.type = 'button';
      btn.title = `${meta.name}: Click to select · Double-click to mute · Hold/Shift-click to solo`;
      btn.innerHTML = `
        ${VOICE_GLYPHS[idx]}
        <span>${meta.name}</span>
        <span class="voice-steps" data-steps="${idx}">${this.seq.rings[idx].steps}</span>
        <span class="voice-meter"></span>
      `;

      let holdTimer: number | null = null;
      let heldSolo = false;

      btn.addEventListener('pointerdown', (e) => {
        if (e.shiftKey) return;
        heldSolo = false;
        holdTimer = window.setTimeout(() => {
          heldSolo = true;
          const ring = this.seq.rings[idx];
          ring.solo = !ring.solo;
          this.seq.syncRingGains(this.engine);
          this.refreshAll();
          this.onToast(ring.solo ? `SOLO · ${meta.name}` : `UNSOLO · ${meta.name}`);
        }, 450);
      });

      const clearHold = () => {
        if (holdTimer !== null) {
          window.clearTimeout(holdTimer);
          holdTimer = null;
        }
      };

      btn.addEventListener('pointerup', clearHold);
      btn.addEventListener('pointerleave', clearHold);
      btn.addEventListener('pointercancel', clearHold);

      btn.addEventListener('click', (e) => {
        if (heldSolo) {
          heldSolo = false;
          return;
        }
        if (e.shiftKey) {
          const ring = this.seq.rings[idx];
          ring.solo = !ring.solo;
          this.seq.syncRingGains(this.engine);
          this.onToast(ring.solo ? `SOLO · ${meta.name}` : `UNSOLO · ${meta.name}`);
        } else {
          this.seq.selectedRing = idx;
        }
        this.refreshAll();
      });

      btn.addEventListener('dblclick', () => {
        const ring = this.seq.rings[idx];
        ring.muted = !ring.muted;
        if (ring.muted) ring.solo = false;
        this.seq.syncRingGains(this.engine);
        this.refreshAll();
        this.onToast(ring.muted ? `MUTED · ${meta.name}` : `ACTIVE · ${meta.name}`);
      });

      strip.appendChild(btn);
      this.voiceButtons.push(btn);
      const meter = btn.querySelector('.voice-meter') as HTMLSpanElement;
      this.voiceMeters.push(meter);
    });
  }

  private buildSculptDrawer(): void {
    const grid = document.getElementById('sculpt-grid');
    if (grid) {
      grid.innerHTML = '';
      for (const spec of SCULPT_SLIDERS) {
        const wrap = document.createElement('div');
        wrap.className = 'hairline-slider';
        wrap.innerHTML = `
          <div class="slider-head">
            <span class="slider-name">${spec.label}</span>
            <span class="slider-val">0%</span>
          </div>
          <div class="slider-track">
            <div class="slider-fill"></div>
            <div class="slider-cursor"></div>
          </div>
        `;
        const track = wrap.querySelector('.slider-track') as HTMLDivElement;
        const fill = wrap.querySelector('.slider-fill') as HTMLDivElement;
        const cursor = wrap.querySelector('.slider-cursor') as HTMLDivElement;
        const valEl = wrap.querySelector('.slider-val') as HTMLSpanElement;

        const updateFromEvent = (e: PointerEvent) => {
          const rect = track.getBoundingClientRect();
          const v = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
          if (spec.key === 'arpRate') {
            this.seq.arp.rate = v;
          } else {
            this.seq.params[spec.key] = v;
            this.engine.setParam(PARAM_KEY_TO_ID[spec.key], v);
          }
          this.updateSliderVisual(spec.key, v);
        };

        wrap.addEventListener('pointerdown', (e) => {
          wrap.setPointerCapture(e.pointerId);
          updateFromEvent(e);
        });
        wrap.addEventListener('pointermove', (e) => {
          if (wrap.hasPointerCapture(e.pointerId)) {
            updateFromEvent(e);
          }
        });

        grid.appendChild(wrap);
        this.sliderEls.set(spec.key, { fill, cursor, val: valEl });
      }
    }

    const arpRow = document.getElementById('arp-chips');
    if (arpRow) {
      arpRow.innerHTML = '';
      ARP_MODES.forEach((m) => {
        const btn = document.createElement('button');
        btn.className = 'chip-btn';
        btn.textContent = m.label;
        btn.dataset.arp = m.id;
        btn.addEventListener('click', () => {
          this.seq.arp.mode = m.id as ArpMode;
          this.seq.arp.reset();
          this.refreshAll();
          this.onToast(`ARP · ${m.label}`);
        });
        arpRow.appendChild(btn);
        this.arpButtons.push(btn);
      });
    }

    const rootRow = document.getElementById('root-chips');
    if (rootRow) {
      rootRow.innerHTML = '';
      NOTE_NAMES.forEach((name, pc) => {
        const btn = document.createElement('button');
        btn.className = 'chip-btn';
        btn.textContent = name;
        btn.addEventListener('click', () => {
          this.seq.rootPc = pc;
          if (this.engine.isRunning()) {
            this.seq.seedInitialChord(this.engine);
          }
          this.refreshAll();
          this.onToast(`ROOT · ${name}`);
        });
        rootRow.appendChild(btn);
        this.rootButtons.push(btn);
      });
    }

    const scaleRow = document.getElementById('scale-chips');
    if (scaleRow) {
      scaleRow.innerHTML = '';
      SCALES.forEach((scale) => {
        const btn = document.createElement('button');
        btn.className = 'chip-btn';
        btn.textContent = scale.label;
        btn.dataset.scale = scale.id;
        btn.addEventListener('click', () => {
          this.seq.scaleId = scale.id;
          if (this.engine.isRunning()) {
            this.seq.seedInitialChord(this.engine);
          }
          this.refreshAll();
          this.onToast(`TUNING · ${scale.label}`);
        });
        scaleRow.appendChild(btn);
        this.scaleButtons.push(btn);
      });
    }
  }

  private bindTopbar(): void {
    document.getElementById('btn-plate')?.addEventListener('click', () => {
      const next = (this.seq.plateIndex + 1) % PLATES.length;
      const plate = this.seq.loadPlate(next, this.engine.isRunning() ? this.engine : undefined);
      this.applyTheme();
      this.refreshAll();
      this.onToast(`PLATE ${plate.num} · ${plate.name}`);
    });

    document.getElementById('btn-scale')?.addEventListener('click', () => {
      const idx = SCALES.findIndex((s) => s.id === this.seq.scaleId);
      const nextScale = SCALES[(idx + 1) % SCALES.length];
      this.seq.scaleId = nextScale.id;
      if (this.engine.isRunning()) this.seq.seedInitialChord(this.engine);
      this.refreshAll();
      this.onToast(`TUNING · ${nextScale.label}`);
    });

    // Vertical drag & wheel BPM adjuster (yawp style!)
    const bpmEl = document.getElementById('bpm-drag');
    if (bpmEl) {
      let startY = 0;
      let startBpm = this.seq.bpm;
      bpmEl.addEventListener('pointerdown', (e) => {
        bpmEl.setPointerCapture(e.pointerId);
        startY = e.clientY;
        startBpm = this.seq.bpm;
      });
      bpmEl.addEventListener('pointermove', (e) => {
        if (!bpmEl.hasPointerCapture(e.pointerId)) return;
        const delta = Math.round((startY - e.clientY) * 0.4);
        this.seq.bpm = Math.max(28, Math.min(148, startBpm + delta));
        this.refreshTelemetryText();
      });
      bpmEl.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          const dir = e.deltaY < 0 ? 1 : -1;
          this.seq.bpm = Math.max(28, Math.min(148, this.seq.bpm + dir));
          this.refreshTelemetryText();
        },
        { passive: false }
      );
    }

    document.getElementById('btn-theme')?.addEventListener('click', () => {
      this.seq.theme = this.seq.theme === 'day' ? 'night' : 'day';
      this.applyTheme();
      this.onToast(this.seq.theme === 'day' ? 'DAY PAPER' : 'NIGHT INK');
    });

    const grainBtn = document.getElementById('btn-grain');
    grainBtn?.addEventListener('click', () => {
      this.seq.grainEnabled = !this.seq.grainEnabled;
      document.getElementById('app')?.classList.toggle('no-grain', !this.seq.grainEnabled);
      grainBtn.classList.toggle('active', this.seq.grainEnabled);
    });
    grainBtn?.classList.toggle('active', this.seq.grainEnabled);

    document.getElementById('btn-share')?.addEventListener('click', async () => {
      const hash = this.seq.encodeShareHash();
      window.history.replaceState(null, '', hash);
      try {
        await navigator.clipboard.writeText(window.location.href);
        this.onToast('PATCH LINK COPIED');
      } catch {
        this.onToast('PATCH SAVED IN URL');
      }
    });

    // Lossless stereo WAV recording straight from Rust WASM worklet
    const recBtn = document.getElementById('btn-rec');
    recBtn?.addEventListener('click', async () => {
      if (!this.engine.isRecording()) {
        if (!this.engine.isRunning()) {
          await this.onTogglePlay();
        }
        this.engine.startRecording();
        recBtn.classList.add('recording');
        this.onToast('RECORDING STEREO WAV');
      } else {
        const blob = this.engine.stopRecordingAndBuildWav();
        recBtn.classList.remove('recording');
        const recLabel = document.getElementById('rec-label');
        if (recLabel) recLabel.textContent = 'REC';
        if (blob) {
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          const plate = PLATES[this.seq.plateIndex];
          a.href = url;
          a.download = `orbit-${plate.num}-${plate.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.wav`;
          a.click();
          window.setTimeout(() => URL.revokeObjectURL(url), 3000);
          this.onToast('WAV DOWNLOADED');
        }
      }
    });
  }

  private bindRingHud(): void {
    document.getElementById('btn-steps-dec')?.addEventListener('click', () => {
      const ring = this.seq.rings[this.seq.selectedRing];
      ring.steps = Math.max(3, ring.steps - 1);
      this.refreshAll();
    });

    document.getElementById('btn-steps-inc')?.addEventListener('click', () => {
      const ring = this.seq.rings[this.seq.selectedRing];
      ring.steps = Math.min(32, ring.steps + 1);
      this.refreshAll();
    });

    document.getElementById('btn-div-cycle')?.addEventListener('click', () => {
      const ring = this.seq.rings[this.seq.selectedRing];
      const curIdx = DIVISIONS.findIndex((d) => Math.abs(d - ring.division) < 0.01);
      ring.division = DIVISIONS[(curIdx + 1) % DIVISIONS.length];
      this.refreshAll();
    });

    document.getElementById('btn-ring-mute')?.addEventListener('click', () => {
      const ring = this.seq.rings[this.seq.selectedRing];
      ring.muted = !ring.muted;
      if (ring.muted) ring.solo = false;
      this.seq.syncRingGains(this.engine);
      this.refreshAll();
    });

    document.getElementById('btn-ring-clear')?.addEventListener('click', () => {
      this.seq.flattenRing(this.seq.selectedRing);
      this.onToast(`FLATTENED · ${RING_META[this.seq.selectedRing].name}`);
    });
  }

  private bindDeckAndPads(): void {
    document.getElementById('btn-play')?.addEventListener('click', () => {
      void this.onTogglePlay();
    });

    // DEAL button: tap = deal new ridges, hold 500ms = Super Shuffle!
    const dealBtn = document.getElementById('btn-deal');
    if (dealBtn) {
      let holdTimer: number | null = null;
      let superFired = false;

      dealBtn.addEventListener('pointerdown', () => {
        superFired = false;
        dealBtn.classList.add('holding');
        holdTimer = window.setTimeout(() => {
          superFired = true;
          dealBtn.classList.remove('holding');
          this.seq.deal(true, this.engine.isRunning() ? this.engine : undefined);
          this.refreshAll();
          this.onToast('SUPER SHUFFLE');
        }, 500);
      });

      const releaseDeal = (triggerNormal: boolean) => {
        dealBtn.classList.remove('holding');
        if (holdTimer !== null) {
          window.clearTimeout(holdTimer);
          holdTimer = null;
        }
        if (triggerNormal && !superFired) {
          this.seq.deal(false, this.engine.isRunning() ? this.engine : undefined);
          this.refreshAll();
          this.onToast('DEALT NEW RIDGES');
        }
      };

      dealBtn.addEventListener('pointerup', () => releaseDeal(true));
      dealBtn.addEventListener('pointerleave', () => releaseDeal(false));
      dealBtn.addEventListener('pointercancel', () => releaseDeal(false));
    }

    // ARP mode quick cycle button on deck
    document.getElementById('btn-arp')?.addEventListener('click', () => {
      const idx = ARP_MODES.findIndex((m) => m.id === this.seq.arp.mode);
      const next = ARP_MODES[(idx + 1) % ARP_MODES.length];
      this.seq.arp.mode = next.id;
      this.seq.arp.reset();
      this.refreshAll();
      this.onToast(`ARP · ${next.label}`);
    });

    // SCULPT drawer toggle
    const sculptBtn = document.getElementById('btn-sculpt');
    const drawer = document.getElementById('sculpt-drawer');
    sculptBtn?.addEventListener('click', () => {
      const open = drawer?.classList.toggle('open') ?? false;
      drawer?.setAttribute('aria-hidden', String(!open));
      sculptBtn.classList.toggle('active', open);
      // Trigger canvas resize on next layout tick so concentric orbit stays centered
      requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    });

    // 4 Momentary / Latchable Performance Pads (FREEZE, DRIFT, REV, HALF)
    document.querySelectorAll<HTMLButtonElement>('.pad-btn').forEach((btn) => {
      const pad = btn.dataset.pad as PadName;
      if (!pad) return;
      this.padButtons.set(pad, btn);

      btn.addEventListener('pointerdown', (e) => {
        btn.setPointerCapture(e.pointerId);
        const now = performance.now();
        const prevTap = this.lastPadTapAt.get(pad) ?? 0;
        this.lastPadTapAt.set(pad, now);

        if (e.shiftKey || now - prevTap < 290) {
          this.seq.pads[pad].latched = !this.seq.pads[pad].latched;
          this.seq.pads[pad].held = false;
          this.onToast(
            this.seq.pads[pad].latched
              ? `LATCHED · ${pad.toUpperCase()}`
              : `RELEASED · ${pad.toUpperCase()}`
          );
        } else {
          this.seq.pads[pad].held = true;
        }
        this.seq.syncPads(this.engine);
        this.refreshPads();
      });

      const releasePad = () => {
        if (this.seq.pads[pad].held) {
          this.seq.pads[pad].held = false;
          this.seq.syncPads(this.engine);
          this.refreshPads();
        }
      };

      btn.addEventListener('pointerup', releasePad);
      btn.addEventListener('pointercancel', releasePad);
    });
  }

  private bindModal(): void {
    const modal = document.getElementById('guide-modal');
    const open = () => modal?.removeAttribute('hidden');
    const close = () => modal?.setAttribute('hidden', '');

    document.getElementById('btn-guide')?.addEventListener('click', open);
    document.getElementById('btn-guide-close')?.addEventListener('click', close);
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) close();
    });
  }

  private bindKeyboardShortcuts(): void {
    const padKeyMap: Record<string, PadName> = {
      f: 'freeze',
      w: 'drift',
      r: 'rev',
      h: 'half',
    };

    window.addEventListener('keydown', (e) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();

      if (key === ' ') {
        e.preventDefault();
        void this.onTogglePlay();
      } else if (key >= '1' && key <= '5') {
        this.seq.selectedRing = Number(key) - 1;
        this.refreshAll();
      } else if (key === 'a') {
        const idx = ARP_MODES.findIndex((m) => m.id === this.seq.arp.mode);
        const next = ARP_MODES[(idx + 1) % ARP_MODES.length];
        this.seq.arp.mode = next.id;
        this.seq.arp.reset();
        this.refreshAll();
        this.onToast(`ARP · ${next.label}`);
      } else if (key === 'd') {
        this.seq.deal(e.shiftKey, this.engine.isRunning() ? this.engine : undefined);
        this.refreshAll();
        this.onToast(e.shiftKey ? 'SUPER SHUFFLE' : 'DEALT NEW RIDGES');
      } else if (key === 't') {
        this.seq.theme = this.seq.theme === 'day' ? 'night' : 'day';
        this.applyTheme();
      } else if (key === 'escape') {
        document.getElementById('guide-modal')?.setAttribute('hidden', '');
      } else if (key in padKeyMap) {
        const pad = padKeyMap[key];
        this.seq.pads[pad].held = true;
        this.seq.syncPads(this.engine);
        this.refreshPads();
      }
    });

    window.addEventListener('keyup', (e) => {
      const key = e.key.toLowerCase();
      if (key in padKeyMap) {
        const pad = padKeyMap[key];
        this.seq.pads[pad].held = false;
        this.seq.syncPads(this.engine);
        this.refreshPads();
      }
    });
  }

  public applyTheme(): void {
    document.documentElement.setAttribute('data-theme', this.seq.theme);
    const metaTheme = document.getElementById('meta-theme-color');
    metaTheme?.setAttribute('content', this.seq.theme === 'day' ? '#e8e3da' : '#111110');
    try {
      window.localStorage.setItem(THEME_KEY, this.seq.theme);
    } catch {
      // Ignore storage restrictions
    }
  }

  public setPlayingVisual(playing: boolean): void {
    document.getElementById('btn-play')?.classList.toggle('playing', playing);
    document.getElementById('start-hint')?.classList.toggle('hidden', playing);
  }

  public refreshAll(): void {
    this.refreshTelemetryText();
    this.refreshVoiceStrip();
    this.refreshRingHud();
    this.refreshSlidersAndTuning();
    this.refreshPads();
  }

  public refreshLiveMeters(): void {
    for (let i = 0; i < this.voiceMeters.length; i++) {
      const level = Math.min(1, (this.engine.levels[i] || 0) * 3.8);
      this.voiceMeters[i].style.transform = `scaleX(${level.toFixed(3)})`;
    }

    const chordEl = document.getElementById('readout-chord');
    if (chordEl) {
      chordEl.textContent = this.seq.getHarmonyLabel();
    }

    if (this.engine.isRecording()) {
      const sec = Math.floor(this.engine.getRecordingSeconds());
      const mm = String(Math.floor(sec / 60)).padStart(2, '0');
      const ss = String(sec % 60).padStart(2, '0');
      const recLabel = document.getElementById('rec-label');
      if (recLabel) recLabel.textContent = `${mm}:${ss}`;
    }
  }

  private refreshTelemetryText(): void {
    const plate = PLATES[this.seq.plateIndex];
    const pNum = document.getElementById('plate-num');
    const pName = document.getElementById('plate-name');
    const keyEl = document.getElementById('readout-key');
    const scaleEl = document.getElementById('readout-scale');
    const bpmEl = document.getElementById('readout-bpm');

    if (pNum) pNum.textContent = plate.num;
    if (pName) pName.textContent = plate.name;
    if (keyEl) keyEl.textContent = NOTE_NAMES[this.seq.rootPc];
    if (scaleEl) scaleEl.textContent = getScale(this.seq.scaleId).label;
    if (bpmEl) bpmEl.textContent = String(this.seq.bpm);
  }

  private refreshVoiceStrip(): void {
    this.voiceButtons.forEach((btn, idx) => {
      const ring = this.seq.rings[idx];
      btn.classList.toggle('selected', this.seq.selectedRing === idx);
      btn.classList.toggle('muted', ring.muted);
      btn.classList.toggle('solo', ring.solo);
      const st = btn.querySelector('[data-steps]');
      if (st) st.textContent = String(ring.steps);
    });
  }

  private refreshRingHud(): void {
    const ring = this.seq.rings[this.seq.selectedRing];
    const meta = RING_META[this.seq.selectedRing];
    const nameEl = document.getElementById('hud-ring-name');
    const descEl = document.getElementById('hud-ring-desc');
    const stepsEl = document.getElementById('hud-steps-val');
    const divEl = document.getElementById('hud-div-val');
    const muteBtn = document.getElementById('btn-ring-mute');

    if (nameEl) nameEl.textContent = `0${ring.id + 1} ${meta.name}`;
    if (descEl) descEl.textContent = meta.desc;
    if (stepsEl) stepsEl.textContent = String(ring.steps);
    if (divEl) divEl.textContent = formatDivision(ring.division);
    muteBtn?.classList.toggle('active', ring.muted);
  }

  private refreshSlidersAndTuning(): void {
    for (const spec of SCULPT_SLIDERS) {
      const val = spec.key === 'arpRate' ? this.seq.arp.rate : this.seq.params[spec.key];
      this.updateSliderVisual(spec.key, val);
    }
    const arpBtn = document.getElementById('btn-arp');
    const arpLabel = document.getElementById('arp-btn-label');
    const curArp = ARP_MODES.find((m) => m.id === this.seq.arp.mode) ?? ARP_MODES[0];
    if (arpLabel) arpLabel.textContent = `ARP · ${curArp.label}`;
    arpBtn?.classList.toggle('active', this.seq.arp.mode !== 'off');

    this.arpButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.arp === this.seq.arp.mode);
    });
    this.rootButtons.forEach((btn, pc) => {
      btn.classList.toggle('active', this.seq.rootPc === pc);
    });
    this.scaleButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.scale === this.seq.scaleId);
    });
  }

  private updateSliderVisual(key: ParamKey | 'arpRate', value: number): void {
    const els = this.sliderEls.get(key);
    if (!els) return;
    const pct = Math.round(value * 100);
    els.fill.style.width = `${pct}%`;
    els.cursor.style.left = `calc(${pct}% - 0.75px)`;
    els.val.textContent = `${pct}%`;
  }

  private refreshPads(): void {
    (['freeze', 'drift', 'rev', 'half'] as PadName[]).forEach((pad) => {
      const btn = this.padButtons.get(pad);
      if (!btn) return;
      btn.classList.toggle('active', this.seq.isPadActive(pad));
      btn.classList.toggle('latched', this.seq.pads[pad].latched);
    });
  }
}

function formatDivision(div: number): string {
  if (div === 0.25) return '1/16';
  if (div === 0.5) return '1/8';
  if (div === 0.75) return '3/16';
  if (div === 1) return '1/4';
  if (div === 1.5) return '3/8';
  return '1/2';
}
