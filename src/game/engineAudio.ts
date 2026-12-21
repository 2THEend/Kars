/**
 * Pure helper mapping vehicle speed (km/h) and throttle state to an engine loop
 * playbackRate between idle (~0.85x rumble) and full speed (~1.60x scream).
 */
export function computeEnginePlaybackRate(params: {
  speedKmh: number;
  throttlePressed?: boolean;
  minRate?: number;
  maxRate?: number;
  topSpeedKmh?: number;
}): number {
  const {
    speedKmh,
    throttlePressed = false,
    minRate = 0.85,
    maxRate = 1.6,
    topSpeedKmh = 160,
  } = params;

  const safeSpeed = Number.isFinite(speedKmh) ? Math.max(0, speedKmh) : 0;
  const speedRatio = Math.min(1, safeSpeed / Math.max(20, topSpeedKmh));
  // Subtle throttle blip lets the engine breathe immediately on gas press
  const throttleBoost = throttlePressed ? 0.08 : 0;
  const raw = minRate + speedRatio * (maxRate - minRate) + throttleBoost;
  return Math.min(maxRate + 0.05, Math.max(minRate, raw));
}

export function lerpPlaybackRate(
  currentRate: number,
  targetRate: number,
  dt: number,
  responsiveness = 6.5,
): number {
  const safeDt = Math.min(Math.max(dt, 0), 0.1);
  if (safeDt <= 0) return currentRate;
  const alpha = 1 - Math.exp(-responsiveness * safeDt);
  return currentRate + (targetRate - currentRate) * alpha;
}

export type EngineSoundSlot = 1 | 2 | 3;

export interface EngineAudioController {
  unlock(): void;
  setSlot(slot: EngineSoundSlot): void;
  getSlot(): EngineSoundSlot;
  update(speedKmh: number, throttlePressed: boolean, dt: number): void;
  dispose(): void;
}

/**
 * Candidate URLs per debug slot (keys 1 / 2 / 3).
 * Uses the actual sound files found in public/sounds/, with standard
 * engine1/engine2/engine3 fallbacks if the user renames them later.
 */
function buildSlotCandidates(baseUrl: string): Record<EngineSoundSlot, string[]> {
  return {
    1: [
      `${baseUrl}sounds/369053__andrewalexander__car_idle_loop.wav`,
      `${baseUrl}sounds/engine1.mp3`,
      `${baseUrl}sounds/engine1.wav`,
    ],
    2: [
      `${baseUrl}sounds/325821__vincepest11__faw-v2-car-start.wav`,
      `${baseUrl}sounds/engine2.mp3`,
      `${baseUrl}sounds/engine2.wav`,
    ],
    3: [
      `${baseUrl}sounds/engine3.mp3`,
      `${baseUrl}sounds/engine3.wav`,
      `${baseUrl}sounds/592403__dan_audiofile__car_engine_loop.wav`,
    ],
  };
}

/**
 * Web Audio API looping engine sound with:
 * - explicit AudioContext unlock on first user gesture (autoplay compliant)
 * - master gain node at ~0.5 volume
 * - smooth speed-mapped playbackRate (0.85x idle -> 1.60x full speed)
 * - hidden 1/2/3 slot switcher (no UI)
 */
export function createEngineAudioController(
  baseUrl = '/',
  masterVolume = 0.5,
): EngineAudioController {
  const candidates = buildSlotCandidates(baseUrl);
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let activeSource: AudioBufferSourceNode | null = null;
  let activeSlot: EngineSoundSlot = 1;
  let currentRate = 0.85;
  let unlocked = false;
  let disposed = false;

  const bufferCache = new Map<EngineSoundSlot, AudioBuffer>();
  const loadingSlots = new Set<EngineSoundSlot>();
  const unavailableSlots = new Set<EngineSoundSlot>();

  const ensureContext = (): AudioContext | null => {
    if (disposed || typeof window === 'undefined') return null;
    if (!ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      ctx = new AudioCtx();
      masterGain = ctx.createGain();
      masterGain.gain.value = masterVolume;
      masterGain.connect(ctx.destination);
    }
    return ctx;
  };

  const stopActiveSource = () => {
    if (!activeSource) return;
    try {
      activeSource.stop();
    } catch {
      // Ignore InvalidStateError if already stopped
    }
    activeSource.disconnect();
    activeSource = null;
  };

  const startLoopForBuffer = (buffer: AudioBuffer) => {
    if (disposed || !unlocked) return;
    const audioCtx = ensureContext();
    if (!audioCtx || !masterGain) return;

    stopActiveSource();
    const source = audioCtx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.playbackRate.value = currentRate;
    source.connect(masterGain);
    source.start(0);
    activeSource = source;
  };

  const loadSlotBuffer = async (slot: EngineSoundSlot): Promise<AudioBuffer | null> => {
    if (bufferCache.has(slot)) return bufferCache.get(slot)!;
    if (unavailableSlots.has(slot) || loadingSlots.has(slot)) return null;

    const audioCtx = ensureContext();
    if (!audioCtx) return null;

    loadingSlots.add(slot);
    try {
      for (const url of candidates[slot]) {
        try {
          const response = await fetch(url);
          if (!response.ok) continue;
          const contentType = response.headers.get('content-type') ?? '';
          // Skip SPA HTML fallbacks served with 200 OK
          if (contentType.includes('text/html')) continue;
          const arrayBuf = await response.arrayBuffer();
          if (arrayBuf.byteLength < 64) continue;
          const decoded = await audioCtx.decodeAudioData(arrayBuf.slice(0));
          bufferCache.set(slot, decoded);
          return decoded;
        } catch {
          // Try next candidate URL
        }
      }
      unavailableSlots.add(slot);
      return null;
    } finally {
      loadingSlots.delete(slot);
    }
  };

  const activateSlot = (slot: EngineSoundSlot) => {
    activeSlot = slot;
    if (!unlocked || disposed) return;
    const cached = bufferCache.get(slot);
    if (cached) {
      startLoopForBuffer(cached);
      return;
    }
    void loadSlotBuffer(slot).then((decoded) => {
      if (!disposed && decoded && activeSlot === slot && unlocked) {
        startLoopForBuffer(decoded);
      }
    });
  };

  return {
    unlock() {
      if (disposed) return;
      const audioCtx = ensureContext();
      if (!audioCtx) return;
      unlocked = true;
      if (audioCtx.state === 'suspended') {
        void audioCtx.resume();
      }
      if (!activeSource) {
        activateSlot(activeSlot);
      }
    },
    setSlot(slot) {
      if (disposed) return;
      activeSlot = slot;
      if (unlocked) {
        activateSlot(slot);
      }
    },
    getSlot() {
      return activeSlot;
    },
    update(speedKmh, throttlePressed, dt) {
      if (disposed) return;
      const targetRate = computeEnginePlaybackRate({ speedKmh, throttlePressed });
      currentRate = lerpPlaybackRate(currentRate, targetRate, dt);
      if (activeSource && ctx && ctx.state === 'running') {
        activeSource.playbackRate.setTargetAtTime(currentRate, ctx.currentTime, 0.04);
      }
    },
    dispose() {
      disposed = true;
      stopActiveSource();
      if (masterGain) {
        masterGain.disconnect();
        masterGain = null;
      }
      if (ctx) {
        void ctx.close().catch(() => undefined);
        ctx = null;
      }
      bufferCache.clear();
    },
  };
}
