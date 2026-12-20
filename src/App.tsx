import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Code2,
  Compass,
  Gamepad2,
  Grid3x3,
  RotateCcw,
  X,
} from 'lucide-react';
import mainJsSource from '../main.js?raw';
import {
  CAR_CONFIG,
  createRacingBaseWorld,
  type CarLoadStatus,
  type WorldController,
  type WorldTelemetry,
} from './game/createWorld';
import type { DrivingInputState } from './game/vehicleHelpers';
import { CAMERA_PRESETS, WORLD_CONFIG, type CameraPresetId } from './game/worldConfig';
import { CodeViewerModal } from './components/CodeViewerModal';
import { MobileCarControls } from './components/MobileCarControls';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';

const PRESET_ORDER: CameraPresetId[] = ['chase', 'overview', 'low', 'top'];

function detectTouchViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(pointer: coarse), (max-width: 900px)').matches;
}

export default function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<WorldController | null>(null);

  const [ready, setReady] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [gridVisible, setGridVisible] = useState(true);
  const [axesVisible, setAxesVisible] = useState(true);
  const [activePreset, setActivePreset] = useState<CameraPresetId>('chase');
  const [dockCollapsed, setDockCollapsed] = useState(() => detectTouchViewport());
  const [touchControlsVisible, setTouchControlsVisible] = useState(() => detectTouchViewport());
  const [codeModalOpen, setCodeModalOpen] = useState(false);
  const [carStatus, setCarStatus] = useState<CarLoadStatus>({ state: 'idle' });
  const [carNoticeDismissed, setCarNoticeDismissed] = useState(false);
  const [telemetry, setTelemetry] = useState<WorldTelemetry>({
    physicsSteps: 0,
    groundY: 0,
    ready: false,
    rendererLabel: '',
    speedKmh: 0,
    directionLabel: 'N',
    configName: CAR_CONFIG.name,
    carReady: false,
  });

  useEffect(() => {
    const container = canvasMountRef.current;
    if (!container) return;

    let cancelled = false;

    createRacingBaseWorld({
      container,
      onTelemetry: (next) => {
        if (cancelled) return;
        setTelemetry(next);
        if (next.ready) setReady(true);
      },
      onCarStatus: (status) => {
        if (cancelled) return;
        setCarStatus(status);
        if (status.state === 'slow' || status.state === 'error') {
          setCarNoticeDismissed(false);
        }
      },
      onError: (msg) => {
        if (cancelled) return;
        setErrorMessage(msg);
      },
    })
      .then((controller) => {
        if (cancelled) {
          controller.dispose();
          return;
        }
        controllerRef.current = controller;
        setReady(true);
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Unable to start 3D physics scene.';
        setErrorMessage(msg);
      });

    return () => {
      cancelled = true;
      controllerRef.current?.dispose();
      controllerRef.current = null;
    };
  }, []);

  // Keep touch-control visibility and dock collapse responsive when resizing/rotating
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mql = window.matchMedia('(pointer: coarse), (max-width: 900px)');
    const syncViewportMode = () => {
      const isCompact = mql.matches;
      setTouchControlsVisible(isCompact);
      setDockCollapsed(isCompact);
    };
    mql.addEventListener('change', syncViewportMode);
    return () => mql.removeEventListener('change', syncViewportMode);
  }, []);

  // Keyboard shortcut: 'H' toggles control dock visibility
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (codeModalOpen) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (event.key === 'h' || event.key === 'H') {
        setDockCollapsed((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [codeModalOpen]);

  const handleToggleGrid = useCallback(() => {
    setGridVisible((prev) => {
      const next = !prev;
      controllerRef.current?.setGridVisible(next);
      return next;
    });
  }, []);

  const handleToggleAxes = useCallback(() => {
    setAxesVisible((prev) => {
      const next = !prev;
      controllerRef.current?.setAxesVisible(next);
      return next;
    });
  }, []);

  const handleSelectPreset = useCallback((presetId: CameraPresetId) => {
    setActivePreset(presetId);
    controllerRef.current?.setCameraPreset(presetId);
  }, []);

  const handleResetCar = useCallback(() => {
    controllerRef.current?.resetCar();
  }, []);

  const handleTouchInput = useCallback((partial: Partial<DrivingInputState>) => {
    controllerRef.current?.setTouchInput(partial);
  }, []);

  const appState = errorMessage ? 'error' : ready ? 'ready' : 'loading';
  const showCarNotice =
    !carNoticeDismissed &&
    !errorMessage &&
    (carStatus.state === 'slow' || carStatus.state === 'error') &&
    Boolean(carStatus.message);

  return (
    <main
      className="relative w-full h-full overflow-hidden bg-[#dce5ee]"
      data-app-state={appState}
      data-car-state={carStatus.state}
      data-car-ready={telemetry.carReady ? 'true' : 'false'}
      data-speed-kmh={telemetry.speedKmh}
      data-direction={telemetry.directionLabel}
      data-physics-steps={telemetry.physicsSteps}
      data-grid-visible={gridVisible ? 'true' : 'false'}
      data-axes-visible={axesVisible ? 'true' : 'false'}
      data-camera-preset={activePreset}
    >
      {/* Dedicated isolated container for WebGL canvas */}
      <div ref={canvasMountRef} className="absolute inset-0 w-full h-full" />

      {/* Loading / fallback surface */}
      {!ready && !errorMessage && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#dce5ee] text-slate-800 pointer-events-none">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900">
            Gridline Physics Base
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            Initializing Three.js scene and Rapier3D physics world
          </p>
        </div>
      )}

      {/* Error state */}
      {errorMessage && (
        <div className="absolute inset-0 z-30 flex items-center justify-center p-6 bg-[#dce5ee]">
          <div className="max-w-md w-full bg-[#10151d] text-slate-100 p-6 rounded-xl border border-white/10 shadow-xl">
            <h1 className="font-display text-xl font-semibold text-white">
              3D viewport unavailable
            </h1>
            <p className="mt-2 text-sm text-slate-300 leading-relaxed">{errorMessage}</p>
            <button
              type="button"
              onClick={() => setCodeModalOpen(true)}
              className="mt-5 inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-amber-600 text-white hover:bg-amber-500 transition-colors cursor-pointer"
            >
              <Code2 className="w-4 h-4" />
              <span>View main.js</span>
            </button>
          </div>
        </div>
      )}

      {/* Single responsive top bar row: title on left, speedometer on right (never collides) */}
      <div className="pointer-events-none absolute z-20 flex items-start justify-between gap-2.5 top-[max(0.75rem,env(safe-area-inset-top))] sm:top-[max(1.25rem,env(safe-area-inset-top))] left-[max(0.75rem,env(safe-area-inset-left))] right-[max(0.75rem,env(safe-area-inset-right))] sm:left-[max(1.25rem,env(safe-area-inset-left))] sm:right-[max(1.25rem,env(safe-area-inset-right))]">
        <header className="min-w-0 max-w-[calc(100%-116px)] sm:max-w-sm">
          <div className="inline-block max-w-full px-3 py-2 sm:px-4 sm:py-2.5 rounded-xl bg-[#10151e]/88 border border-white/10 shadow-lg">
            <h1 className="font-display text-sm sm:text-lg font-semibold tracking-wide text-white leading-tight truncate">
              Gridline Physics Base
            </h1>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 sm:gap-x-2 gap-y-0.5 text-[11px] sm:text-xs text-slate-300 tabular-nums">
              <span className="truncate">{telemetry.configName}</span>
              <span aria-hidden="true" className="hidden sm:inline text-slate-500">·</span>
              <span className="hidden sm:inline">{WORLD_CONFIG.groundSize}m pad</span>
              {carStatus.state === 'loaded' && carStatus.size && (
                <>
                  <span aria-hidden="true" className="hidden sm:inline text-slate-500">·</span>
                  <span className="hidden sm:inline">
                    {Math.max(carStatus.size.x, carStatus.size.z).toFixed(1)}m
                  </span>
                </>
              )}
            </div>
          </div>
        </header>

        <div aria-live="polite" className="shrink-0 flex flex-col items-end gap-2">
          <div className="flex items-baseline gap-1.5 sm:gap-2.5 px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl bg-[#10151e]/88 border border-white/10 shadow-lg">
            <span
              data-testid="gear-readout"
              className={`font-display text-xs sm:text-sm font-bold tracking-wider ${
                telemetry.directionLabel === 'R'
                  ? 'text-rose-400'
                  : telemetry.directionLabel === 'D'
                    ? 'text-emerald-400'
                    : 'text-amber-400'
              }`}
            >
              {telemetry.directionLabel}
            </span>
            <span
              data-testid="speed-readout"
              className="font-display text-2xl sm:text-4xl font-bold leading-none text-white tabular-nums"
            >
              {telemetry.speedKmh}
            </span>
            <span className="text-[10px] sm:text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              km/h
            </span>
          </div>

          {/* Non-blocking warning/error banner if GLB takes >5s or fails to load */}
          {showCarNotice && (
            <aside
              role="alert"
              className="pointer-events-auto max-w-xs w-full px-3.5 py-2.5 rounded-xl bg-[#10151e]/92 border border-amber-500/45 shadow-lg text-slate-100"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-amber-300">
                    {carStatus.state === 'slow' ? 'Slow asset load' : 'Car model unavailable'}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-300 leading-relaxed break-words">
                    {carStatus.message}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCarNoticeDismissed(true)}
                  aria-label="Dismiss car load notice"
                  className="p-1 -mr-1 -mt-0.5 rounded-md text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </aside>
          )}
        </div>
      </div>

      {/* Mobile / touch CODM-style car controls */}
      {touchControlsVisible && !codeModalOpen && (
        <MobileCarControls
          onInputChange={handleTouchInput}
          onResetCar={handleResetCar}
        />
      )}

      {/* Unified collapsible bottom control dock (lifts cleanly clear of mobile thumb controls) */}
      <section
        aria-label="Scene controls"
        className={`absolute left-1/2 -translate-x-1/2 z-30 flex flex-col items-center transition-transform duration-200 ease-out max-w-[94vw] ${
          touchControlsVisible
            ? dockCollapsed
              ? 'top-[calc(max(0.75rem,env(safe-area-inset-top))+4.25rem)] md:top-auto md:bottom-[max(1.25rem,env(safe-area-inset-bottom))] md:translate-y-[calc(100%-34px)]'
              : 'top-[calc(max(0.75rem,env(safe-area-inset-top))+4.25rem)] md:top-auto md:bottom-[max(1.25rem,env(safe-area-inset-bottom))] md:translate-y-0'
            : dockCollapsed
              ? 'bottom-[max(1.25rem,env(safe-area-inset-bottom))] translate-y-[calc(100%-34px)]'
              : 'bottom-[max(1.25rem,env(safe-area-inset-bottom))] translate-y-0'
        }`}
      >
        <div className="flex items-center gap-2 mb-1.5">
          <button
            type="button"
            onClick={() => setDockCollapsed((prev) => !prev)}
            aria-expanded={!dockCollapsed}
            aria-label={dockCollapsed ? 'Show controls' : 'Hide controls'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#10151e]/90 border border-white/12 rounded-lg hover:bg-[#192230] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
          >
            {dockCollapsed ? (
              <>
                <ChevronUp className="w-3.5 h-3.5 md:block hidden" />
                <ChevronDown className="w-3.5 h-3.5 md:hidden" />
                <span>Show Controls</span>
              </>
            ) : (
              <>
                <ChevronDown className="w-3.5 h-3.5 md:block hidden" />
                <ChevronUp className="w-3.5 h-3.5 md:hidden" />
                <span>Hide Controls</span>
              </>
            )}
          </button>

          <PWAInstallButton />
        </div>

        <div
          className={`${
            touchControlsVisible && dockCollapsed ? 'hidden md:flex' : 'flex'
          } flex-wrap md:flex-nowrap items-center justify-center gap-1.5 px-2.5 py-2 rounded-xl bg-[#10151e]/92 border border-white/12 shadow-xl text-slate-200`}
        >
          {/* Camera presets */}
          <div
            role="group"
            aria-label="Camera views"
            className="flex items-center gap-0.5 p-1 rounded-lg bg-white/6 shrink-0"
          >
            {PRESET_ORDER.map((id) => {
              const preset = CAMERA_PRESETS[id];
              const isActive = activePreset === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => handleSelectPreset(id)}
                  aria-pressed={isActive}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${
                    isActive
                      ? 'bg-slate-100 text-slate-900 shadow-sm'
                      : 'text-slate-300 hover:text-white hover:bg-white/8'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div aria-hidden="true" className="hidden md:block w-px h-5 bg-white/12 mx-0.5 shrink-0" />

          {/* Visual helper toggles */}
          <button
            type="button"
            onClick={handleToggleGrid}
            aria-pressed={gridVisible}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${
              gridVisible
                ? 'bg-white/14 border-white/25 text-white'
                : 'bg-transparent border-white/10 text-slate-400 hover:text-slate-200 hover:bg-white/6'
            }`}
          >
            <Grid3x3 className="w-3.5 h-3.5" />
            <span>Grid</span>
          </button>

          <button
            type="button"
            onClick={handleToggleAxes}
            aria-pressed={axesVisible}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${
              axesVisible
                ? 'bg-white/14 border-white/25 text-white'
                : 'bg-transparent border-white/10 text-slate-400 hover:text-slate-200 hover:bg-white/6'
            }`}
          >
            <Compass className="w-3.5 h-3.5" />
            <span>Origin</span>
          </button>

          <button
            type="button"
            onClick={() => setTouchControlsVisible((prev) => !prev)}
            aria-pressed={touchControlsVisible}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${
              touchControlsVisible
                ? 'bg-amber-600/25 border-amber-400/50 text-amber-200'
                : 'bg-transparent border-white/10 text-slate-300 hover:text-white hover:bg-white/8'
            }`}
          >
            <Gamepad2 className="w-3.5 h-3.5" />
            <span>Touch Pad</span>
          </button>

          <button
            type="button"
            onClick={handleResetCar}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-white/10 text-slate-300 hover:text-white hover:bg-white/8 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>

          <div aria-hidden="true" className="hidden md:block w-px h-5 bg-white/12 mx-0.5 shrink-0" />

          <button
            type="button"
            onClick={() => setCodeModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-600 text-white hover:bg-amber-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>main.js</span>
          </button>
        </div>

        {!touchControlsVisible && !dockCollapsed && (
          <p className="hidden md:block mt-1.5 text-[11px] text-slate-700 bg-[#dce5ee]/80 px-2.5 py-0.5 rounded-md">
            WASD / Arrows drive · Space handbrake · R reset to origin · H hide dock
          </p>
        )}
      </section>

      <CodeViewerModal
        isOpen={codeModalOpen}
        code={mainJsSource}
        onClose={() => setCodeModalOpen(false)}
      />

      <OfflineIndicator />
    </main>
  );
}
