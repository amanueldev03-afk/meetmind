import { AlertTriangle, Mic } from 'lucide-react';

export function ConsentBanner() {
  return (
    <div
      role="status"
      className="flex items-start gap-3 border-b border-amber-300 bg-amber-50 px-4 py-3 text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100"
    >
      <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
      <div>
        <p className="font-semibold">Audio recording preference enabled</p>
        <p className="mt-0.5 text-sm">
          This setting is saved for the meeting; this room does not currently capture or transcribe audio.
        </p>
      </div>
      <Mic className="ml-auto mt-0.5 size-5 shrink-0" aria-hidden="true" />
    </div>
  );
}
