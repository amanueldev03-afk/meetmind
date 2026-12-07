import '@livekit/components-styles';
import { LiveKitRoom, VideoConference } from '@livekit/components-react';
import type { DisconnectReason } from 'livekit-client';
import { ConsentBanner } from './ConsentBanner';

interface LiveRoomProps {
  livekitUrl: string;
  token: string;
  connect: boolean;
  recordAudio: boolean;
  showScheduledWarning: boolean;
  showOvertimeWarning: boolean;
  onError: (error: Error) => void;
  onDisconnected: (reason?: DisconnectReason) => void;
}

export function LiveRoom({
  livekitUrl,
  token,
  connect,
  recordAudio,
  showScheduledWarning,
  showOvertimeWarning,
  onError,
  onDisconnected,
}: LiveRoomProps) {
  return (
    <div className="livekit-room flex h-[min(75vh,800px)] min-h-[480px] flex-col overflow-hidden rounded-xl border bg-black">
      {recordAudio && <ConsentBanner />}
      {showScheduledWarning && (
        <div
          role="status"
          className="bg-yellow-300 px-4 py-3 text-center text-sm font-semibold text-yellow-950"
        >
          ⚠️ Scheduled time warning: Less than 10 minutes remaining (Room will stay open until Host clicks End Meeting).
        </div>
      )}
      {showOvertimeWarning && (
        <div
          role="status"
          className="bg-amber-400 px-4 py-3 text-center text-sm font-semibold text-amber-950"
        >
          ⏰ Scheduled time has passed (Overtime) — Room remains active until Host ends the meeting.
        </div>
      )}
      <LiveKitRoom
        serverUrl={livekitUrl}
        token={token}
        connect={connect}
        video={true}
        audio={true}
        onError={onError}
        onDisconnected={onDisconnected}
        data-lk-theme="default"
        className="min-h-0 flex-1"
      >
        <VideoConference />
      </LiveKitRoom>
    </div>
  );
}
