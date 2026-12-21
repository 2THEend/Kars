import { useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ArrowUp,
  ArrowDown,
  RotateCcw,
  Hand,
} from 'lucide-react';
import type { DrivingInputState } from '../game/vehicleHelpers';

interface MobileCarControlsProps {
  onInputChange: (partial: Partial<DrivingInputState>) => void;
  onResetCar: () => void;
  driftActive: boolean;
  onToggleDrift: () => void;
  onUserGesture?: () => void;
}

interface RoundControlButtonProps {
  label: string;
  controlKey: keyof DrivingInputState;
  active: boolean;
  sizeClass: string;
  onPressChange: (key: keyof DrivingInputState, pressed: boolean) => void;
  onUserGesture?: () => void;
  children: React.ReactNode;
}

function RoundControlButton({
  label,
  controlKey,
  active,
  sizeClass,
  onPressChange,
  onUserGesture,
  children,
}: RoundControlButtonProps) {
  const handleDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    onUserGesture?.();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    onPressChange(controlKey, true);
  };

  const handleUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    onPressChange(controlKey, false);
  };

  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      onPointerDown={handleDown}
      onPointerUp={handleUp}
      onPointerCancel={handleUp}
      onLostPointerCapture={() => onPressChange(controlKey, false)}
      onContextMenu={(event) => event.preventDefault()}
      className={`touch-none select-none flex items-center justify-center rounded-full border text-white transition-all duration-75 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 ${sizeClass} ${
        active
          ? 'scale-90 bg-slate-900/65 border-white/85 opacity-95'
          : 'scale-100 bg-slate-900/32 border-white/38 opacity-55 hover:opacity-75'
      }`}
    >
      {children}
    </button>
  );
}

export function MobileCarControls({
  onInputChange,
  onResetCar,
  driftActive,
  onToggleDrift,
  onUserGesture,
}: MobileCarControlsProps) {
  const [pressed, setPressed] = useState<DrivingInputState>({
    throttle: false,
    brake: false,
    left: false,
    right: false,
    handbrake: false,
  });

  const handlePressChange = (key: keyof DrivingInputState, value: boolean) => {
    setPressed((prev) => (prev[key] === value ? prev : { ...prev, [key]: value }));
    onInputChange({ [key]: value });
  };

  const handleResetClick = () => {
    onUserGesture?.();
    onResetCar();
  };

  const handleDriftToggle = () => {
    onUserGesture?.();
    onToggleDrift();
  };

  return (
    <>
      {/* Small round edge utility buttons: Reset (top-left) & Drift/Handbrake (right edge above pedals) */}
      <div className="pointer-events-auto fixed z-20 top-[max(0.9rem,env(safe-area-inset-top))] left-[max(0.9rem,env(safe-area-inset-left))] sm:top-[max(1.25rem,env(safe-area-inset-top))] sm:left-[max(1.5rem,env(safe-area-inset-left))] flex items-center gap-2.5">
        <button
          type="button"
          onClick={handleResetClick}
          aria-label="Reset car to origin"
          className="touch-none select-none flex items-center justify-center w-10 h-10 sm:w-11 sm:h-11 rounded-full border border-white/38 bg-slate-900/32 text-white opacity-55 hover:opacity-75 active:scale-90 active:bg-slate-900/65 active:border-white/85 active:opacity-95 transition-all duration-75 cursor-pointer"
        >
          <RotateCcw className="w-4 h-4 sm:w-[18px] sm:h-[18px]" strokeWidth={2.2} />
        </button>
      </div>

      {/* Main thumb controls along bottom edges */}
      <div
        aria-label="Touch driving controls"
        className="pointer-events-none fixed inset-x-0 bottom-[max(1.25rem,env(safe-area-inset-bottom))] sm:bottom-[max(1.5rem,env(safe-area-inset-bottom))] z-20 flex items-end justify-between pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] sm:pl-[max(1.75rem,env(safe-area-inset-left))] sm:pr-[max(1.75rem,env(safe-area-inset-right))]"
      >
        {/* Left side: translucent circular steer left / right */}
        <div className="pointer-events-auto flex items-center gap-3.5 sm:gap-4">
          <RoundControlButton
            label="Steer left"
            controlKey="left"
            active={pressed.left}
            sizeClass="w-16 h-16 sm:w-[68px] sm:h-[68px]"
            onPressChange={handlePressChange}
            onUserGesture={onUserGesture}
          >
            <ChevronLeft className="w-8 h-8" strokeWidth={2.3} />
          </RoundControlButton>

          <RoundControlButton
            label="Steer right"
            controlKey="right"
            active={pressed.right}
            sizeClass="w-16 h-16 sm:w-[68px] sm:h-[68px]"
            onPressChange={handlePressChange}
            onUserGesture={onUserGesture}
          >
            <ChevronRight className="w-8 h-8" strokeWidth={2.3} />
          </RoundControlButton>
        </div>

        {/* Right side: small round Drift toggle icon button beside stacked Accelerator / Brake circles */}
        <div className="pointer-events-auto flex items-end gap-3">
          <button
            type="button"
            aria-label="Toggle drift mode"
            aria-pressed={driftActive}
            onClick={handleDriftToggle}
            onContextMenu={(event) => event.preventDefault()}
            className={`touch-none select-none flex items-center justify-center rounded-full border text-white transition-all duration-75 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 w-11 h-11 sm:w-12 sm:h-12 mb-1 ${
              driftActive
                ? 'scale-95 bg-slate-900/68 border-white/90 opacity-95'
                : 'scale-100 bg-slate-900/32 border-white/38 opacity-55 hover:opacity-75'
            }`}
          >
            <Hand className="w-5 h-5" strokeWidth={2.1} />
          </button>

          <div className="flex flex-col items-center gap-3">
            <RoundControlButton
              label="Accelerate"
              controlKey="throttle"
              active={pressed.throttle}
              sizeClass="w-16 h-16 sm:w-[68px] sm:h-[68px]"
              onPressChange={handlePressChange}
              onUserGesture={onUserGesture}
            >
              <ArrowUp className="w-7 h-7" strokeWidth={2.4} />
            </RoundControlButton>

            <RoundControlButton
              label="Brake or reverse"
              controlKey="brake"
              active={pressed.brake}
              sizeClass="w-16 h-16 sm:w-[68px] sm:h-[68px]"
              onPressChange={handlePressChange}
              onUserGesture={onUserGesture}
            >
              <ArrowDown className="w-7 h-7" strokeWidth={2.4} />
            </RoundControlButton>
          </div>
        </div>
      </div>
    </>
  );
}
