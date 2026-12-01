import './ui/styles.css';

import { OrbitAudioEngine } from './audio/engine';
import { OrbitSequencer, RING_META } from './generative/sequencer';
import { OrbitCanvas } from './ui/canvas';
import { DeckController } from './ui/controls';

function bootstrap(): void {
  const canvasEl = document.getElementById('orbit-canvas') as HTMLCanvasElement | null;
  if (!canvasEl) {
    throw new Error('Missing #orbit-canvas element');
  }

  const engine = new OrbitAudioEngine();
  const seq = new OrbitSequencer();

  // Restore shared patch from URL hash, or pre-selected plate from /about (?plate=0..4)
  const loadedFromLink = seq.tryLoadFromHash(window.location.hash);
  let loadedPlateName: string | null = null;
  if (!loadedFromLink) {
    const plateParam = new URLSearchParams(window.location.search).get('plate');
    if (plateParam !== null && /^\d+$/.test(plateParam)) {
      const idx = Number(plateParam);
      if (idx >= 0 && idx < 5) {
        const plate = seq.loadPlate(idx);
        loadedPlateName = `PLATE ${plate.num} · ${plate.name}`;
      }
    }
  }

  let toastTimer: number | null = null;
  const showToast = (msg: string): void => {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('visible');
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      el.classList.remove('visible');
    }, 1700);
  };

  let playing = false;
  let bootedOnce = false;

  const togglePlay = async (): Promise<void> => {
    try {
      if (!playing) {
        await engine.setRunning(true);
        seq.syncAllToEngine(engine);
        if (!bootedOnce) {
          seq.seedInitialChord(engine);
          bootedOnce = true;
        }
        playing = true;
        deck.setPlayingVisual(true);
        showToast('RUST WASM ENGINE ACTIVE');
      } else {
        await engine.setRunning(false);
        playing = false;
        deck.setPlayingVisual(false);
        showToast('PAUSED');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`AUDIO ERROR: ${msg}`);
    }
  };

  const deck = new DeckController({
    seq,
    engine,
    onTogglePlay: togglePlay,
    onToast: showToast,
  });

  const orbitCanvas = new OrbitCanvas(canvasEl, seq, engine, {
    onSelectRing: () => {
      deck.refreshAll();
    },
    onTogglePin: (ringIdx, step, state) => {
      const label = state === 1 ? 'PINNED' : state === -1 ? 'SILENCED' : 'RIDGE';
      showToast(`${RING_META[ringIdx].name} · STEP ${step + 1} ${label}`);
    },
    onCenterTap: () => {
      void togglePlay();
    },
  });

  if (loadedFromLink) {
    deck.applyTheme();
    deck.refreshAll();
    showToast('LOADED SHARED PATCH');
  } else if (loadedPlateName) {
    deck.applyTheme();
    deck.refreshAll();
    showToast(loadedPlateName);
  }

  // Main 60fps animation & polyrhythmic scheduler loop
  let lastTs = performance.now();
  const tick = (nowMs: number): void => {
    const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - lastTs) / 1000));
    lastTs = nowMs;
    const nowSec = nowMs / 1000;

    seq.advance(dtSec, nowSec, engine, playing);
    orbitCanvas.render(nowSec, playing);
    deck.refreshLiveMeters();

    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  // Register offline-capable PWA Service Worker (production & HTTPS/localhost)
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // Non-fatal in dev or restricted contexts
      });
    });
  }
}

bootstrap();
