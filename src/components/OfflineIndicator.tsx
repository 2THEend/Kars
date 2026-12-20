import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed left-1/2 -translate-x-1/2 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#10151e]/94 border border-amber-500/50 text-xs font-medium text-amber-200 shadow-lg pointer-events-none whitespace-nowrap"
    >
      <WifiOff className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
      <span>Offline mode — using cached files</span>
    </div>
  );
}
