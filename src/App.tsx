import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Code2,
  Compass,
  Grid3x3,
  RotateCcw,
} from 'lucide-react';
import mainJsSource from '../main.js?raw';
import { createRacingBaseWorld, type WorldController, type WorldTelemetry } from './game/createWorld';
import { CAMERA_PRESETS, WORLD_CONFIG, type CameraPresetId } from './game/worldConfig';
import { CodeViewerModal } from './components/CodeViewerModal';

const PRESET_ORDER: CameraPresetId[] = ['overview', 'low', 'top'];

export default function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<WorldController | null>(null);

  const [ready, setReady] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [gridVisible, setGridVisible] = useState(true);
  const [axesVisible, setAxesVisible] = useState(true);
  const [activePreset, setActivePreset] = useState<CameraPresetId>('overview');
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [codeModalOpen, setCodeModalOpen] = useState(false);
  const [telemetry, setTelemetry] = useState<WorldTelemetry>({
    physicsSteps: 0,
    groundY: 0,
    ready: false,
    rendererLabel: '',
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

  const handleResetView = useCallback(() => {
    setActivePreset('overview');
    controllerRef.current?.resetView();
  }, []);

  const appState = errorMessage ? 'error' : ready ? 'ready' : 'loading';

  return (
    <main
      className="relative w-full h-full overflow-hidden bg-[#dce5ee]"
      data-app-state={appState}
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

      {/* Minimal top-left title overlay (unboxed metadata, no pills, no backdrop-filter) */}
      <header className="pointer-events-none absolute top-5 left-5 z-10 max-w-sm">
        <div className="inline-block px-4 py-2.5 rounded-xl bg-[#10151e]/88 border border-white/10 shadow-lg">
          <h1 className="font-display text-lg font-semibold tracking-wide text-white leading-tight">
            Gridline Physics Base
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-300 tabular-nums">
            <span>{WORLD_CONFIG.groundSize}m × {WORLD_CONFIG.groundSize}m ground</span>
            <span aria-hidden="true" className="text-slate-500">·</span>
            <span>60 Hz Rapier3D</span>
            {ready && (
              <>
                <span aria-hidden="true" className="text-slate-500">·</span>
                <span>Step {telemetry.physicsSteps}</span>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Unified collapsible bottom control dock */}
      <section
        aria-label="Scene controls"
        className={`absolute bottom-5 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center transition-transform duration-200 ease-out max-w-[94vw] ${
          dockCollapsed ? 'translate-y-[calc(100%-36px)]' : 'translate-y-0'
        }`}
      >
        <button
          type="button"
          onClick={() => setDockCollapsed((prev) => !prev)}
          aria-expanded={!dockCollapsed}
          aria-label={dockCollapsed ? 'Show controls' : 'Hide controls'}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 mb-1.5 text-xs font-medium text-slate-200 bg-[#10151e]/90 border border-white/12 rounded-lg hover:bg-[#192230] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
        >
          {dockCollapsed ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              <span>Show Controls</span>
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              <span>Hide Controls</span>
            </>
          )}
        </button>

        <div className="flex flex-wrap items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-[#10151e]/92 border border-white/12 shadow-xl text-slate-200">
          {/* Camera presets */}
          <div
            role="group"
            aria-label="Camera views"
            className="flex items-center gap-1 p-1 rounded-lg bg-white/6"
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
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${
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

          <div aria-hidden="true" className="hidden sm:block w-px h-6 bg-white/12 mx-0.5" />

          {/* Visual helper toggles */}
          <button
            type="button"
            onClick={handleToggleGrid}
            aria-pressed={gridVisible}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${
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
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${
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
            onClick={handleResetView}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-white/10 text-slate-300 hover:text-white hover:bg-white/8 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset View</span>
          </button>

          <div aria-hidden="true" className="hidden sm:block w-px h-6 bg-white/12 mx-0.5" />

          {/* Primary action: inspect & copy standalone runnable main.js */}
          <button
            type="button"
            onClick={() => setCodeModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-amber-600 text-white hover:bg-amber-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>View main.js</span>
          </button>
        </div>
      </section>

      <CodeViewerModal
        isOpen={codeModalOpen}
        code={mainJsSource}
        onClose={() => setCodeModalOpen(false)}
      />
    </main>
  );
}
