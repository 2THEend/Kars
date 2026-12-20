import { useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ArrowUp,
  ArrowDown,
  RotateCcw,
} from 'lucide-react';
import type { DrivingInputState } from '../game/vehicleHelpers';

interface MobileCarControlsProps {
  onInputChange: (partial: Partial<DrivingInputState>) => void;
  onResetCar: () => void;
}

interface PedalButtonProps {
  label: string;
  controlKey: keyof DrivingInputState;
  active: boolean;
  className: string;
  onPressChange: (key: keyof DrivingInputState, pressed: boolean) => void;
  children: React.ReactNode;
}

function PedalButton({
  label,
  controlKey,
  active,
  className,
  onPressChange,
  children,
}: PedalButtonProps) {
  const handleDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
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
      className={`touch-none select-none flex flex-col items-center justify-center rounded-xl border transition-transform duration-75 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${
        active ? 'scale-95' : 'scale-100'
      } ${className}`}
    >
      {children}
    </button>
  );
}

export function MobileCarControls({
  onInputChange,
  onResetCar,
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

  return (
    <div
      aria-label="Touch driving controls"
      className="pointer-events-none fixed inset-x-0 bottom-[max(1.25rem,env(safe-area-inset-bottom))] sm:bottom-[max(1.5rem,env(safe-area-inset-bottom))] z-20 flex items-end justify-between pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] sm:pl-[max(1.75rem,env(safe-area-inset-left))] sm:pr-[max(1.75rem,env(safe-area-inset-right))]"
    >
      {/* Left thumb zone: steering arrows */}
      <div className="pointer-events-auto flex items-center gap-3">
        <PedalButton
          label="Steer left"
          controlKey="left"
          active={pressed.left}
          onPressChange={handlePressChange}
          className={`w-16 h-16 sm:w-[70px] sm:h-[70px] shadow-xl ${
            pressed.left
              ? 'bg-amber-600/95 border-amber-300 text-white'
              : 'bg-[#10151e]/82 border-white/18 text-slate-100'
          }`}
        >
          <ChevronLeft className="w-8 h-8" strokeWidth={2.5} />
        </PedalButton>

        <PedalButton
          label="Steer right"
          controlKey="right"
          active={pressed.right}
          onPressChange={handlePressChange}
          className={`w-16 h-16 sm:w-[70px] sm:h-[70px] shadow-xl ${
            pressed.right
              ? 'bg-amber-600/95 border-amber-300 text-white'
              : 'bg-[#10151e]/82 border-white/18 text-slate-100'
          }`}
        >
          <ChevronRight className="w-8 h-8" strokeWidth={2.5} />
        </PedalButton>
      </div>

      {/* Right thumb zone: reset + handbrake + brake/reverse + tall gas pedal */}
      <div className="pointer-events-auto flex flex-col items-end gap-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onResetCar}
            aria-label="Reset car to origin"
            className="touch-none select-none inline-flex items-center justify-center gap-1 h-11 px-3 rounded-xl bg-[#10151e]/82 border border-white/16 text-xs font-semibold text-slate-200 active:scale-95 active:bg-white/20 transition-transform shadow-lg cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>

          <PedalButton
            label="Handbrake"
            controlKey="handbrake"
            active={pressed.handbrake}
            onPressChange={handlePressChange}
            className={`h-11 px-4 text-xs font-bold tracking-wider shadow-lg ${
              pressed.handbrake
                ? 'bg-red-600/95 border-red-300 text-white'
                : 'bg-[#10151e]/82 border-white/18 text-red-300'
            }`}
          >
            <span>P · DRIFT</span>
          </PedalButton>
        </div>

        <div className="flex items-end gap-3">
          <PedalButton
            label="Brake or reverse"
            controlKey="brake"
            active={pressed.brake}
            onPressChange={handlePressChange}
            className={`w-[62px] h-[74px] sm:w-[68px] sm:h-[82px] shadow-xl ${
              pressed.brake
                ? 'bg-rose-600/95 border-rose-300 text-white'
                : 'bg-[#10151e]/84 border-white/18 text-slate-100'
            }`}
          >
            <ArrowDown className="w-6 h-6" strokeWidth={2.5} />
            <span className="mt-1 text-[10px] font-semibold tracking-wider uppercase">
              Brake
            </span>
          </PedalButton>

          <PedalButton
            label="Accelerate"
            controlKey="throttle"
            active={pressed.throttle}
            onPressChange={handlePressChange}
            className={`w-[68px] h-[96px] sm:w-[74px] sm:h-[106px] shadow-xl ${
              pressed.throttle
                ? 'bg-emerald-500/95 border-emerald-200 text-slate-950'
                : 'bg-[#10151e]/84 border-emerald-400/55 text-emerald-300'
            }`}
          >
            <ArrowUp className="w-7 h-7" strokeWidth={2.75} />
            <span className="mt-1 text-[11px] font-bold tracking-wider uppercase">
              Gas
            </span>
          </PedalButton>
        </div>
      </div>
    </div>
  );
}
