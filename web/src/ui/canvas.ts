import type { OrbitAudioEngine } from '../audio/engine';
import { NOTE_NAMES, getScale } from '../audio/scales';
import { CONTOUR_RES } from '../generative/presets';
import { RING_META, type OrbitSequencer } from '../generative/sequencer';

const TAU = Math.PI * 2;
const TOP_OFFSET = -Math.PI / 2;

export interface OrbitCanvasCallbacks {
  onSelectRing: (ringIdx: number) => void;
  onTogglePin: (ringIdx: number, step: number, state: 1 | -1 | 0) => void;
  onCenterTap: () => void;
}

/**
 * High-DPI interactive Orbit Visual-as-Score canvas:
 * - 5 concentric 1px phase rings with sculpted radial hills (yawp + m0x0mo fusion)
 * - Direct pointer/touch drawing to sculpt ridges & tap-to-pin step dots
 * - Central 12-pitch-class harmonic polygon & live Rust WASM oscilloscope ring
 * - Audio-reactive WIRE no-input feedback tremor & expanding ink ripples
 */
export class OrbitCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private seq: OrbitSequencer;
  private engine: OrbitAudioEngine;
  private callbacks: OrbitCanvasCallbacks;

  private width = 0;
  private height = 0;
  private cx = 0;
  private cy = 0;
  private maxRadius = 200;
  private ringRadii: number[] = [72, 106, 140, 174, 208];
  private ringBandWidth = 34;

  // Pointer interaction state
  private activePointerId: number | null = null;
  private draggingRing = -1;
  private pointerDownPos: { x: number; y: number } | null = null;
  private didDrag = false;
  private hoverRing = -1;
  private hoverAngle = 0;

  constructor(
    canvas: HTMLCanvasElement,
    seq: OrbitSequencer,
    engine: OrbitAudioEngine,
    callbacks: OrbitCanvasCallbacks
  ) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D canvas context');
    }
    this.ctx = ctx;
    this.seq = seq;
    this.engine = engine;
    this.callbacks = callbacks;

    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.bindPointerEvents();
  }

  public resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.cx = this.width * 0.5;
    // Give the top-left selected-ring HUD comfortable breathing room on narrow/square viewports
    const compactStage = this.width < 920;
    this.cy = this.height * (compactStage ? 0.535 : 0.5);
    this.maxRadius = Math.min(this.width, this.height) * (compactStage ? 0.375 : 0.405);

    const innerStart = this.maxRadius * 0.34;
    const outerEnd = this.maxRadius * 0.94;
    const step = (outerEnd - innerStart) / 4;
    this.ringBandWidth = step;
    this.ringRadii = [0, 1, 2, 3, 4].map((i) => innerStart + i * step);
  }

  private bindPointerEvents(): void {
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.activePointerId !== null) return;
      this.activePointerId = e.pointerId;
      this.canvas.setPointerCapture(e.pointerId);

      const { x, y, dist, angle } = this.pointerPolar(e);
      this.pointerDownPos = { x, y };
      this.didDrag = false;

      // Tap inside the central harmonic polygon -> toggle play/pause
      if (dist < this.ringRadii[0] - this.ringBandWidth * 0.45) {
        this.draggingRing = -2;
        return;
      }

      const ringIdx = this.nearestRing(dist);
      this.draggingRing = ringIdx;
      this.seq.selectedRing = ringIdx;
      this.callbacks.onSelectRing(ringIdx);
      this.hoverRing = ringIdx;
      this.hoverAngle = angle;
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const { x, y, dist, angle } = this.pointerPolar(e);
      this.hoverAngle = angle;

      if (this.activePointerId !== e.pointerId) {
        this.hoverRing = dist < this.ringRadii[0] - this.ringBandWidth * 0.45 ? -1 : this.nearestRing(dist);
        return;
      }

      if (this.draggingRing < 0 || !this.pointerDownPos) return;

      const moved = Math.hypot(x - this.pointerDownPos.x, y - this.pointerDownPos.y);
      if (moved > 5) {
        this.didDrag = true;
      }

      if (this.didDrag) {
        this.applySculpt(this.draggingRing, dist, angle);
      }
    });

    const finishPointer = (e: PointerEvent) => {
      if (this.activePointerId !== e.pointerId) return;
      const { dist, angle } = this.pointerPolar(e);

      if (!this.didDrag) {
        if (this.draggingRing === -2) {
          this.callbacks.onCenterTap();
        } else if (this.draggingRing >= 0) {
          // Tap on a ring: if close to a step node, toggle its pin; else nudge contour at tap
          const ring = this.seq.rings[this.draggingRing];
          const phase = angleToPhase(angle);
          const stepFloat = phase * ring.steps;
          const nearestStep = Math.round(stepFloat) % ring.steps;
          const angularStepDist = Math.abs(stepFloat - Math.round(stepFloat));
          if (angularStepDist < 0.32) {
            const nextPin = this.seq.toggleStepPin(this.draggingRing, nearestStep);
            this.callbacks.onTogglePin(this.draggingRing, nearestStep, nextPin);
          } else {
            this.applySculpt(this.draggingRing, dist, angle);
          }
        }
      }

      this.activePointerId = null;
      this.draggingRing = -1;
      this.pointerDownPos = null;
      this.didDrag = false;
    };

    this.canvas.addEventListener('pointerup', finishPointer);
    this.canvas.addEventListener('pointercancel', finishPointer);
    this.canvas.addEventListener('pointerleave', () => {
      if (this.activePointerId === null) {
        this.hoverRing = -1;
      }
    });
  }

  private pointerPolar(e: PointerEvent): { x: number; y: number; dist: number; angle: number } {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const dx = x - this.cx;
    const dy = y - this.cy;
    return { x, y, dist: Math.hypot(dx, dy), angle: Math.atan2(dy, dx) };
  }

  private nearestRing(dist: number): number {
    let best = 0;
    let minDiff = Infinity;
    for (let i = 0; i < this.ringRadii.length; i++) {
      const diff = Math.abs(dist - this.ringRadii[i]);
      if (diff < minDiff) {
        minDiff = diff;
        best = i;
      }
    }
    return best;
  }

  private applySculpt(ringIdx: number, dist: number, angle: number): void {
    const baseR = this.ringRadii[ringIdx];
    const maxLift = this.ringBandWidth * 0.78;
    // Outward distance above baseline lifts the hill; pushing slightly inward flattens it.
    const raw = (dist - (baseR - this.ringBandWidth * 0.14)) / maxLift;
    const height = Math.max(0.02, Math.min(1, raw));
    this.seq.sculptContour(ringIdx, angleToPhase(angle), height);
  }

  public render(nowSec: number, playing: boolean): void {
    const ctx = this.ctx;
    const isNight = this.seq.theme === 'night';
    const inkRgb = isNight ? '231, 226, 216' : '22, 22, 20';
    const bgHex = isNight ? '#111110' : '#e8e3da';

    ctx.clearRect(0, 0, this.width, this.height);

    // 1. Subtle architectural crosshair & outer compass ticks
    this.drawCoordinateFrame(ctx, inkRgb);

    // 2. Expanding hairline ink ripples & generative arpeggiator chord rays
    this.drawRipples(ctx, inkRgb, nowSec);
    this.drawArpRays(ctx, inkRgb, nowSec);

    // 3. Five concentric phase rings + sculpted radial hills + step nodes + playheads
    for (let i = 0; i < this.seq.rings.length; i++) {
      this.drawRing(ctx, i, inkRgb, bgHex, nowSec, playing);
    }

    // 4. Live central 12-pitch-class harmonic polygon & Rust WASM oscilloscope halo
    this.drawCenterHarmony(ctx, inkRgb, bgHex, playing);
  }

  private drawCoordinateFrame(ctx: CanvasRenderingContext2D, inkRgb: string): void {
    const outerR = this.ringRadii[4] + this.ringBandWidth * 0.72;
    ctx.save();

    // Subtle full-bleed crosshairs
    ctx.strokeStyle = `rgba(${inkRgb}, 0.065)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(this.cx - outerR - 26, this.cy);
    ctx.lineTo(this.cx + outerR + 26, this.cy);
    ctx.moveTo(this.cx, this.cy - outerR - 26);
    ctx.lineTo(this.cx, this.cy + outerR + 26);
    ctx.stroke();

    // Outer technical degree frame
    ctx.strokeStyle = `rgba(${inkRgb}, 0.10)`;
    ctx.beginPath();
    ctx.arc(this.cx, this.cy, outerR, 0, TAU);
    ctx.stroke();

    // 36 delicate perimeter ticks
    for (let i = 0; i < 36; i++) {
      const a = TOP_OFFSET + (i / 36) * TAU;
      const major = i % 9 === 0;
      const len = major ? 7 : 3;
      ctx.strokeStyle = `rgba(${inkRgb}, ${major ? 0.28 : 0.12})`;
      ctx.beginPath();
      ctx.moveTo(this.cx + Math.cos(a) * outerR, this.cy + Math.sin(a) * outerR);
      ctx.lineTo(this.cx + Math.cos(a) * (outerR + len), this.cy + Math.sin(a) * (outerR + len));
      ctx.stroke();
    }

    // Minimal compass degree tags
    ctx.fillStyle = `rgba(${inkRgb}, 0.28)`;
    ctx.font = '400 8.5px "Geist Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const labels: Array<[number, string]> = [
      [TOP_OFFSET, '000°'],
      [0, '090°'],
      [Math.PI / 2, '180°'],
      [Math.PI, '270°'],
    ];
    for (const [a, text] of labels) {
      ctx.fillText(text, this.cx + Math.cos(a) * (outerR + 18), this.cy + Math.sin(a) * (outerR + 18));
    }

    ctx.restore();
  }

  private drawRipples(ctx: CanvasRenderingContext2D, inkRgb: string, nowSec: number): void {
    ctx.save();
    for (const rp of this.seq.ripples) {
      const age = nowSec - rp.bornAt;
      if (age < 0 || age > 2.2) continue;
      const t = age / 2.2;
      const r0 = this.ringRadii[rp.ringId] ?? this.ringRadii[0];
      const rx = this.cx + Math.cos(rp.angle) * r0;
      const ry = this.cy + Math.sin(rp.angle) * r0;
      const expand = 5 + t * (28 + rp.velocity * 32);
      const alpha = (1 - t) * (1 - t) * (0.35 + rp.velocity * 0.28);

      ctx.strokeStyle = `rgba(${inkRgb}, ${alpha.toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(rx, ry, expand, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawArpRays(ctx: CanvasRenderingContext2D, inkRgb: string, nowSec: number): void {
    if (this.seq.arpRays.length === 0) return;
    const clockR = Math.max(28, this.ringRadii[0] - this.ringBandWidth * 0.56) * 0.84;

    ctx.save();
    for (const ray of this.seq.arpRays) {
      const age = nowSec - ray.bornAt;
      if (age < 0 || age > 1.45) continue;
      const t = age / 1.45;
      const fade = (1 - t) * (1 - t);
      const r0 = this.ringRadii[ray.ringId] ?? this.ringRadii[3];

      const ox = this.cx + Math.cos(ray.angle) * r0;
      const oy = this.cy + Math.sin(ray.angle) * r0;

      const pcAngle = TOP_OFFSET + (ray.pitchClass / 12) * TAU;
      const px = this.cx + Math.cos(pcAngle) * clockR;
      const py = this.cy + Math.sin(pcAngle) * clockR;

      // Delicate geometric chord tether from firing orbit to central pitch polygon vertex
      ctx.strokeStyle = `rgba(${inkRgb}, ${(fade * (0.28 + ray.velocity * 0.25)).toFixed(3)})`;
      ctx.lineWidth = 0.85;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(px, py);
      ctx.stroke();
      ctx.setLineDash([]);

      // Small luminous spark node on the orbit ring
      ctx.fillStyle = `rgba(${inkRgb}, ${(fade * 0.85).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(ox, oy, 2.2 + fade * 1.8, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawRing(
    ctx: CanvasRenderingContext2D,
    ringIdx: number,
    inkRgb: string,
    bgHex: string,
    nowSec: number,
    playing: boolean
  ): void {
    const ring = this.seq.rings[ringIdx];
    const baseR = this.ringRadii[ringIdx];
    const maxLift = this.ringBandWidth * 0.64;
    const isSelected = this.seq.selectedRing === ringIdx;
    const isHovered = this.hoverRing === ringIdx;
    const anySolo = this.seq.rings.some((r) => r.solo);
    const audible = anySolo ? ring.solo : !ring.muted;
    const rms = this.engine.levels[ringIdx] || 0;
    const fbEnergy = ringIdx === 4 ? this.engine.levels[6] || 0 : 0;

    ctx.save();
    const opacityMul = audible ? 1 : 0.26;

    // 1. Baseline 1px ring circle
    ctx.strokeStyle = `rgba(${inkRgb}, ${(isSelected ? 0.34 : isHovered ? 0.24 : 0.15) * opacityMul})`;
    ctx.lineWidth = isSelected ? 1.25 : 1;
    ctx.beginPath();
    ctx.arc(this.cx, this.cy, baseR, 0, TAU);
    ctx.stroke();

    // 2. Sculpted continuous radial hill contour (yawp hill wrapped around orbit!)
    const contourPts: Array<[number, number]> = [];
    for (let i = 0; i < CONTOUR_RES; i++) {
      const a = TOP_OFFSET + (i / CONTOUR_RES) * TAU;
      const h = ring.contour[i];
      // Subtle organic feedback tremor on WIRE ring proportional to WASM feedback energy
      const tremor =
        ringIdx === 4 && fbEnergy > 0.01
          ? Math.sin(i * 1.9 + nowSec * 14) * fbEnergy * 4.5
          : 0;
      const r = baseR + h * maxLift + rms * 4.5 + tremor;
      contourPts.push([this.cx + Math.cos(a) * r, this.cy + Math.sin(a) * r]);
    }

    // Soft ink-wash ribbon between baseline circle and outer contour curve
    ctx.beginPath();
    contourPts.forEach(([x, y], idx) => {
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.moveTo(this.cx + baseR, this.cy);
    ctx.arc(this.cx, this.cy, baseR, 0, TAU, true);
    ctx.fillStyle = `rgba(${inkRgb}, ${((isSelected ? 0.13 : 0.06) + rms * 0.08) * opacityMul})`;
    ctx.fill('evenodd');

    // Crisp 1px outer hill stroke
    ctx.beginPath();
    contourPts.forEach(([x, y], idx) => {
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.strokeStyle = `rgba(${inkRgb}, ${((isSelected ? 0.72 : 0.36) + rms * 0.25) * opacityMul})`;
    ctx.lineWidth = isSelected ? 1.35 : 0.95;
    ctx.stroke();

    // Delicate architectural hatch spokes inside tall peaks on selected ring
    if (isSelected && audible) {
      ctx.strokeStyle = `rgba(${inkRgb}, 0.16)`;
      ctx.lineWidth = 0.75;
      for (let i = 0; i < CONTOUR_RES; i += 2) {
        const h = ring.contour[i];
        if (h < 0.22) continue;
        const a = TOP_OFFSET + (i / CONTOUR_RES) * TAU;
        const rOut = baseR + h * maxLift;
        ctx.beginPath();
        ctx.moveTo(this.cx + Math.cos(a) * baseR, this.cy + Math.sin(a) * baseR);
        ctx.lineTo(this.cx + Math.cos(a) * rOut, this.cy + Math.sin(a) * rOut);
        ctx.stroke();
      }
    }

    // 3. Polyrhythmic step ticks & pins along the ring
    for (let s = 0; s < ring.steps; s++) {
      const phase = s / ring.steps;
      const a = TOP_OFFSET + phase * TAU;
      const h = this.seq.sampleContour(ring, phase);
      const pin = ring.pins[s] ?? 0;
      const sx = this.cx + Math.cos(a) * baseR;
      const sy = this.cy + Math.sin(a) * baseR;

      if (pin === 1) {
        // Pinned: crisp solid ink node + concentric target ring
        ctx.fillStyle = `rgba(${inkRgb}, ${0.95 * opacityMul})`;
        ctx.beginPath();
        ctx.arc(sx, sy, isSelected ? 3.5 : 2.8, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = `rgba(${inkRgb}, ${0.42 * opacityMul})`;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.arc(sx, sy, isSelected ? 6.2 : 5, 0, TAU);
        ctx.stroke();
      } else if (pin === -1) {
        // Silenced: delicate x cross
        ctx.strokeStyle = `rgba(${inkRgb}, ${0.45 * opacityMul})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(sx - 2.6, sy - 2.6);
        ctx.lineTo(sx + 2.6, sy + 2.6);
        ctx.moveTo(sx + 2.6, sy - 2.6);
        ctx.lineTo(sx - 2.6, sy + 2.6);
        ctx.stroke();
      } else {
        // Normal step dot sized gently by local hill height
        const dotR = 1.15 + h * (isSelected ? 1.65 : 1.15);
        ctx.fillStyle = `rgba(${inkRgb}, ${(0.22 + h * 0.48) * opacityMul})`;
        ctx.beginPath();
        ctx.arc(sx, sy, dotR, 0, TAU);
        ctx.fill();
      }
    }

    // 4. Sweeping Phase Playhead + Trailing Arc Wake
    const headAngle = TOP_OFFSET + ring.phase * TAU;
    const headHeight = this.seq.sampleContour(ring, ring.phase);
    const headOuterR = baseR + headHeight * maxLift;
    const fireFlash = Math.max(0, 1 - (nowSec - ring.lastFireTime) * 2.4);

    if (playing && audible) {
      // Soft directional phase wake
      const wakeSpan = this.seq.isPadActive('rev') ? 0.24 : -0.24;
      ctx.strokeStyle = `rgba(${inkRgb}, ${0.28 + fireFlash * 0.45})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(
        this.cx,
        this.cy,
        baseR,
        Math.min(headAngle, headAngle + wakeSpan),
        Math.max(headAngle, headAngle + wakeSpan)
      );
      ctx.stroke();
    }

    // Playhead needle connecting baseline to current ridge peak
    ctx.strokeStyle = `rgba(${inkRgb}, ${(isSelected ? 0.92 : 0.65) * opacityMul})`;
    ctx.lineWidth = isSelected ? 1.5 : 1.1;
    ctx.beginPath();
    ctx.moveTo(this.cx + Math.cos(headAngle) * (baseR - 3), this.cy + Math.sin(headAngle) * (baseR - 3));
    ctx.lineTo(
      this.cx + Math.cos(headAngle) * (headOuterR + 3),
      this.cy + Math.sin(headAngle) * (headOuterR + 3)
    );
    ctx.stroke();

    // Playhead bead
    const bx = this.cx + Math.cos(headAngle) * baseR;
    const by = this.cy + Math.sin(headAngle) * baseR;
    ctx.fillStyle = fireFlash > 0.15 ? `rgba(${inkRgb}, 1)` : bgHex;
    ctx.strokeStyle = `rgba(${inkRgb}, ${0.95 * opacityMul})`;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(bx, by, 3.2 + fireFlash * 2.2, 0, TAU);
    ctx.fill();
    ctx.stroke();

    // 5. Minimal architectural voice micro-label anchored cleanly near top-right diagonal
    const labelAngle = -Math.PI / 4 + (ringIdx - 2) * 0.08;
    const lx = this.cx + Math.cos(labelAngle) * (baseR + 2);
    const ly = this.cy + Math.sin(labelAngle) * (baseR + 2);
    ctx.fillStyle = `rgba(${inkRgb}, ${(isSelected ? 0.85 : 0.34) * opacityMul})`;
    ctx.font = `${isSelected ? 600 : 400} 8.5px "Geist Mono", monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${RING_META[ringIdx].name}·${ring.steps}`, lx + 5, ly - 2);

    // Subtle pointer hover cursor on ring
    if (isHovered && this.activePointerId === null) {
      const hx = this.cx + Math.cos(this.hoverAngle) * baseR;
      const hy = this.cy + Math.sin(this.hoverAngle) * baseR;
      ctx.strokeStyle = `rgba(${inkRgb}, 0.45)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(hx, hy, 5.5, 0, TAU);
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawCenterHarmony(
    ctx: CanvasRenderingContext2D,
    inkRgb: string,
    bgHex: string,
    playing: boolean
  ): void {
    const clockR = Math.max(28, this.ringRadii[0] - this.ringBandWidth * 0.56);
    const scale = getScale(this.seq.scaleId);
    const scalePcs = new Set(scale.semitones.map((s) => (((this.seq.rootPc + s) % 12) + 12) % 12));

    ctx.save();

    // Clean inner backing disc
    ctx.fillStyle = bgHex;
    ctx.beginPath();
    ctx.arc(this.cx, this.cy, clockR + 5, 0, TAU);
    ctx.fill();

    // Live circular Rust WASM oscilloscope ring
    const scope = this.engine.scope;
    const masterRms = this.engine.levels[5] || 0;
    ctx.beginPath();
    for (let i = 0; i <= scope.length; i++) {
      const idx = i % scope.length;
      const a = TOP_OFFSET + (i / scope.length) * TAU;
      const amp = playing ? scope[idx] * (12 + masterRms * 10) : 0;
      const r = clockR + amp;
      const x = this.cx + Math.cos(a) * r;
      const y = this.cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = `rgba(${inkRgb}, ${playing ? 0.34 : 0.16})`;
    ctx.lineWidth = 1;
    ctx.stroke();

    // 12 pitch-class clock vertices & live harmonic polygon (m0x0mo NO.06 style!)
    const activeVerts: Array<[number, number, number]> = [];
    for (let pc = 0; pc < 12; pc++) {
      const a = TOP_OFFSET + (pc / 12) * TAU;
      const vx = this.cx + Math.cos(a) * (clockR * 0.84);
      const vy = this.cy + Math.sin(a) * (clockR * 0.84);
      const energy = this.seq.pitchEnergy[pc];
      const inScale = scalePcs.has(pc);

      if (energy > 0.12) {
        activeVerts.push([vx, vy, energy]);
      }

      // Tick dot for each of the 12 pitch classes
      ctx.fillStyle = `rgba(${inkRgb}, ${energy > 0.12 ? 0.92 : inScale ? 0.36 : 0.12})`;
      ctx.beginPath();
      ctx.arc(vx, vy, energy > 0.12 ? 2.4 : inScale ? 1.35 : 0.9, 0, TAU);
      ctx.fill();

      // Tiny root marker
      if (pc === this.seq.rootPc) {
        ctx.strokeStyle = `rgba(${inkRgb}, 0.62)`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(vx, vy, 4.6, 0, TAU);
        ctx.stroke();
      }
    }

    // Shaded geometric chord polygon connecting currently sounding pitch classes
    if (activeVerts.length >= 2) {
      ctx.beginPath();
      activeVerts.forEach(([x, y], idx) => {
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.fillStyle = `rgba(${inkRgb}, ${0.09 + masterRms * 0.12})`;
      ctx.fill();
      ctx.strokeStyle = `rgba(${inkRgb}, 0.55)`;
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }

    // Center harmonic chord label & active performance pad badge
    const chordText = this.seq.getHarmonyLabel();
    ctx.fillStyle = `rgba(${inkRgb}, 0.92)`;
    ctx.font = `500 ${clockR > 42 ? 10.5 : 9}px "Geist Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(chordText, this.cx, this.cy - 4);

    const activePads: string[] = [];
    if (this.seq.isPadActive('freeze')) activePads.push('FRZ');
    if (this.seq.isPadActive('drift')) activePads.push('DRF');
    if (this.seq.isPadActive('rev')) activePads.push('REV');
    if (this.seq.isPadActive('half')) activePads.push('½×');

    const subText =
      activePads.length > 0
        ? activePads.join('·')
        : playing
          ? `${NOTE_NAMES[this.seq.rootPc]}·LIVE`
          : 'IDLE';

    ctx.fillStyle = `rgba(${inkRgb}, ${activePads.length > 0 ? 0.85 : 0.42})`;
    ctx.font = '400 8px "Geist Mono", monospace';
    ctx.fillText(subText, this.cx, this.cy + 9);

    ctx.restore();
  }
}

function angleToPhase(angle: number): number {
  const shifted = angle - TOP_OFFSET;
  return (((shifted / TAU) % 1) + 1) % 1;
}
