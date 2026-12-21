import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import {
  CAR_CONFIG,
  createRacingBaseWorld,
  type CarLoadStatus,
  type WorldController,
  type WorldTelemetry,
} from './game/createWorld';
import type { DrivingInputState } from './game/vehicleHelpers';
import { MobileCarControls } from './components/MobileCarControls';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';

export default function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<WorldController | null>(null);

  const [ready, setReady] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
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
    cameraFov: CAR_CONFIG.baseFov,
    cameraYawOffset: 0,
    driftMode: false,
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

  const [driftMode, setDriftMode] = useState(false);

  const handleResetCar = useCallback(() => {
    controllerRef.current?.resetCar();
  }, []);

  const handleTouchInput = useCallback((partial: Partial<DrivingInputState>) => {
    controllerRef.current?.setTouchInput(partial);
  }, []);

  const handleToggleDrift = useCallback(() => {
    setDriftMode((prev) => {
      const next = !prev;
      controllerRef.current?.setDriftMode(next);
      return next;
    });
  }, []);

  const handleUserGesture = useCallback(() => {
    controllerRef.current?.unlockAudio();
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
      data-camera-fov={telemetry.cameraFov}
      data-camera-yaw={telemetry.cameraYawOffset}
      data-drift-mode={driftMode ? 'on' : 'off'}
    >
      {/* Dedicated isolated container for WebGL canvas (drag to free-look) */}
      <div ref={canvasMountRef} className="absolute inset-0 w-full h-full" />

      {/* Minimal loading surface */}
      {!ready && !errorMessage && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#dce5ee] text-slate-800 pointer-events-none">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900">
            Kars
          </h1>
          <p className="mt-1.5 text-sm text-slate-600">Loading track & vehicle</p>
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
          </div>
        </div>
      )}

      {/* Discreet top-right install button & non-blocking load alert only */}
      <div
        className="pointer-events-none fixed z-20 flex flex-col items-end gap-2 top-[max(0.9rem,env(safe-area-inset-top))] sm:top-[max(1.25rem,env(safe-area-inset-top))] right-[max(0.9rem,env(safe-area-inset-right))] sm:right-[max(1.5rem,env(safe-area-inset-right))]"
      >
        <div className="pointer-events-auto">
          <PWAInstallButton />
        </div>

        {/* Non-blocking warning/error banner if GLB takes >5s or fails to load */}
        {showCarNotice && (
          <aside
            role="alert"
            className="pointer-events-auto max-w-xs w-full px-3.5 py-2.5 rounded-xl bg-[#10151e]/85 border border-amber-500/45 shadow-lg text-slate-100"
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

      {/* Small transparent bottom-center speedometer (no dark card) */}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] sm:bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-20 flex items-baseline justify-center gap-1.5 drop-shadow-[0_1px_5px_rgba(15,23,42,0.88)]"
      >
        <span
          data-testid="gear-readout"
          className="font-display text-xs font-semibold tracking-wider text-white/85"
        >
          {telemetry.directionLabel}
        </span>
        <span
          data-testid="speed-readout"
          className="font-display text-2xl sm:text-[28px] font-bold leading-none text-white tabular-nums"
        >
          {telemetry.speedKmh}
        </span>
        <span className="text-[10px] font-semibold tracking-wider text-white/85 uppercase">
          km/h
        </span>
      </div>

      {/* Translucent circular icon-only controls */}
      <MobileCarControls
        onInputChange={handleTouchInput}
        onResetCar={handleResetCar}
        driftActive={driftMode}
        onToggleDrift={handleToggleDrift}
        onUserGesture={handleUserGesture}
      />

      <OfflineIndicator />
    </main>
  );
}
