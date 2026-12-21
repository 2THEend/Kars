import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Offline mode"
      title="Offline mode"
      className="fixed z-30 top-[max(0.9rem,env(safe-area-inset-top))] left-[max(4rem,calc(env(safe-area-inset-left)+3.15rem))] sm:top-[max(1.25rem,env(safe-area-inset-top))] sm:left-[max(4.85rem,calc(env(safe-area-inset-left)+3.35rem))] flex items-center justify-center w-10 h-10 sm:w-11 sm:h-11 rounded-full border border-white/38 bg-slate-900/38 text-white/90 pointer-events-none"
    >
      <WifiOff className="w-4 h-4 sm:w-[18px] sm:h-[18px]" strokeWidth={2.2} aria-hidden="true" />
    </div>
  );
}
