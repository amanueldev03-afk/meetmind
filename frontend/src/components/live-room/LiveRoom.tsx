import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  type MutableRefObject,
  type RefObject,
} from 'react';
import '@livekit/components-styles';
import { LiveKitRoom, VideoConference, useRoomContext } from '@livekit/components-react';
import { RoomEvent, Track, type DisconnectReason, type RemoteTrack, type TrackPublication } from 'livekit-client';
import { ConsentBanner } from './ConsentBanner';

export interface LiveRoomHandle {
  stopRecording: () => Promise<Blob | null>;
}

interface LiveRoomProps {
  livekitUrl: string;
  token: string;
  connect: boolean;
  recordAudio: boolean;
  isHost?: boolean;
  showScheduledWarning: boolean;
  showOvertimeWarning: boolean;
  onError: (error: Error) => void;
  onDisconnected: (reason?: DisconnectReason) => void;
}

function pickSupportedRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') {
    return undefined;
  }
  const candidates = [
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9,opus',
    'video/webm',
  ];
  return candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate));
}

function RoomRecorder({
  enabled,
  containerRef,
  stopHandlerRef,
}: {
  enabled: boolean;
  containerRef: RefObject<HTMLDivElement | null>;
  stopHandlerRef: MutableRefObject<(() => Promise<Blob | null>) | null>;
}) {
  const room = useRoomContext();

  useEffect(() => {
    if (!enabled || typeof MediaRecorder === 'undefined') {
      stopHandlerRef.current = null;
      return;
    }

    let disposed = false;
    let audioContext: AudioContext | null = null;
    let mediaRecorder: MediaRecorder | null = null;
    let drawTimer: number | null = null;
    let canvasStream: MediaStream | null = null;
    const chunks: BlobPart[] = [];
    const connectedAudioTracks = new Map<string, MediaStreamAudioSourceNode>();

    const attachAudioTrack = (track: Track | RemoteTrack | undefined) => {
      if (!track || track.kind !== Track.Kind.Audio || !audioContext) {
        return;
      }
      const mediaStreamTrack = track.mediaStreamTrack;
      if (!mediaStreamTrack || connectedAudioTracks.has(mediaStreamTrack.id)) {
        return;
      }
      try {
        const destination = destinationRef.current;
        if (!destination) {
          return;
        }
        const source = audioContext.createMediaStreamSource(new MediaStream([mediaStreamTrack]));
        source.connect(destination);
        connectedAudioTracks.set(mediaStreamTrack.id, source);
      } catch {
        // Ignore tracks that cannot be attached in this browser context.
      }
    };

    const detachAudioTrack = (track: Track | RemoteTrack | undefined) => {
      const trackId = track?.mediaStreamTrack?.id;
      if (!trackId) {
        return;
      }
      const node = connectedAudioTracks.get(trackId);
      if (node) {
        node.disconnect();
        connectedAudioTracks.delete(trackId);
      }
    };

    const destinationRef: { current: MediaStreamAudioDestinationNode | null } = { current: null };

    const syncAllAudioTracks = () => {
      const syncParticipantTracks = (publications: Iterable<TrackPublication>) => {
        for (const publication of publications) {
          if (publication.track?.kind === Track.Kind.Audio) {
            attachAudioTrack(publication.track);
          }
        }
      };

      syncParticipantTracks(room.localParticipant.audioTrackPublications.values());
      for (const participant of room.remoteParticipants.values()) {
        syncParticipantTracks(participant.audioTrackPublications.values());
      }
    };

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        stopHandlerRef.current = null;
        return;
      }
      audioContext = new AudioCtx();
      destinationRef.current = audioContext.createMediaStreamDestination();
      syncAllAudioTracks();

      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const ctx = canvas.getContext('2d');

      const drawFrame = () => {
        if (disposed || !ctx) {
          return;
        }
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const root = containerRef.current;
        const allVideos = root
          ? Array.from(root.querySelectorAll('video')).filter(
              (video) => video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0,
            )
          : [];

        const screenShareVideos = allVideos.filter((video) => {
          const tile = video.closest('[data-lk-source]');
          return tile?.getAttribute('data-lk-source') === 'screen_share';
        });

        const drawContained = (
          video: HTMLVideoElement,
          x: number,
          y: number,
          width: number,
          height: number,
        ) => {
          const aspect = video.videoWidth / video.videoHeight;
          const targetAspect = width / height;
          let drawWidth = width;
          let drawHeight = height;
          if (aspect > targetAspect) {
            drawHeight = width / aspect;
          } else {
            drawWidth = height * aspect;
          }
          const offsetX = x + (width - drawWidth) / 2;
          const offsetY = y + (height - drawHeight) / 2;
          ctx.drawImage(video, offsetX, offsetY, drawWidth, drawHeight);
        };

        if (screenShareVideos.length > 0) {
          const mainVideo = screenShareVideos[0];
          const cameraVideos = allVideos.filter((video) => video !== mainVideo).slice(0, 3);
          const mainWidth = cameraVideos.length > 0 ? Math.round(canvas.width * 0.78) : canvas.width;
          drawContained(mainVideo, 0, 0, mainWidth, canvas.height);
          if (cameraVideos.length > 0) {
            const sideX = mainWidth;
            const sideWidth = canvas.width - mainWidth;
            const cellHeight = canvas.height / cameraVideos.length;
            cameraVideos.forEach((video, index) => {
              drawContained(video, sideX + 4, index * cellHeight + 4, sideWidth - 8, cellHeight - 8);
            });
          }
        } else if (allVideos.length > 0) {
          const videos = allVideos.slice(0, 4);
          const columns = videos.length === 1 ? 1 : 2;
          const rows = Math.ceil(videos.length / columns);
          const cellWidth = canvas.width / columns;
          const cellHeight = canvas.height / rows;
          videos.forEach((video, index) => {
            const col = index % columns;
            const row = Math.floor(index / columns);
            drawContained(
              video,
              col * cellWidth + 4,
              row * cellHeight + 4,
              cellWidth - 8,
              cellHeight - 8,
            );
          });
        } else {
          ctx.fillStyle = '#94a3b8';
          ctx.font = '600 28px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('MeetMind Live Meeting Recording', canvas.width / 2, canvas.height / 2);
        }
      };

      drawFrame();
      drawTimer = window.setInterval(drawFrame, 100);
      canvasStream = typeof canvas.captureStream === 'function' ? canvas.captureStream(10) : null;

      const combinedTracks: MediaStreamTrack[] = [
        ...(canvasStream?.getVideoTracks() ?? []),
        ...destinationRef.current.stream.getAudioTracks(),
      ];
      if (combinedTracks.length === 0) {
        stopHandlerRef.current = null;
        return;
      }

      const combinedStream = new MediaStream(combinedTracks);
      const mimeType = pickSupportedRecorderMimeType();
      mediaRecorder = mimeType
        ? new MediaRecorder(combinedStream, { mimeType })
        : new MediaRecorder(combinedStream);

      mediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunks.push(event.data);
        }
      };

      const onTrackSubscribed = (track: RemoteTrack) => attachAudioTrack(track);
      const onTrackUnsubscribed = (track: RemoteTrack) => detachAudioTrack(track);
      const onLocalTrackPublished = (publication: TrackPublication) => {
        if (publication.track?.kind === Track.Kind.Audio) {
          attachAudioTrack(publication.track);
        }
      };
      const onLocalTrackUnpublished = (publication: TrackPublication) => {
        if (publication.track?.kind === Track.Kind.Audio) {
          detachAudioTrack(publication.track);
        }
      };

      room.on(RoomEvent.TrackSubscribed, onTrackSubscribed);
      room.on(RoomEvent.TrackUnsubscribed, onTrackUnsubscribed);
      room.on(RoomEvent.LocalTrackPublished, onLocalTrackPublished);
      room.on(RoomEvent.LocalTrackUnpublished, onLocalTrackUnpublished);

      mediaRecorder.start(1000);

      const cleanupStreams = () => {
        room.off(RoomEvent.TrackSubscribed, onTrackSubscribed);
        room.off(RoomEvent.TrackUnsubscribed, onTrackUnsubscribed);
        room.off(RoomEvent.LocalTrackPublished, onLocalTrackPublished);
        room.off(RoomEvent.LocalTrackUnpublished, onLocalTrackUnpublished);
        if (drawTimer !== null) {
          window.clearInterval(drawTimer);
          drawTimer = null;
        }
        canvasStream?.getTracks().forEach((track) => track.stop());
        for (const node of connectedAudioTracks.values()) {
          node.disconnect();
        }
        connectedAudioTracks.clear();
        if (audioContext && audioContext.state !== 'closed') {
          void audioContext.close().catch(() => {});
        }
      };

      stopHandlerRef.current = async () => {
        if (!mediaRecorder || mediaRecorder.state === 'inactive') {
          cleanupStreams();
          return chunks.length > 0 ? new Blob(chunks, { type: 'video/webm' }) : null;
        }
        const recorder = mediaRecorder;
        return new Promise<Blob | null>((resolve) => {
          const timeoutId = window.setTimeout(() => {
            cleanupStreams();
            resolve(chunks.length > 0 ? new Blob(chunks, { type: 'video/webm' }) : null);
          }, 3_000);

          recorder.addEventListener(
            'stop',
            () => {
              window.clearTimeout(timeoutId);
              cleanupStreams();
              resolve(chunks.length > 0 ? new Blob(chunks, { type: 'video/webm' }) : null);
            },
            { once: true },
          );
          try {
            recorder.stop();
          } catch {
            window.clearTimeout(timeoutId);
            cleanupStreams();
            resolve(chunks.length > 0 ? new Blob(chunks, { type: 'video/webm' }) : null);
          }
        });
      };

      return () => {
        disposed = true;
        stopHandlerRef.current = null;
        if (mediaRecorder && mediaRecorder.state !== 'inactive') {
          try {
            mediaRecorder.stop();
          } catch {
            // Ignore stop failures on unmount.
          }
        }
        cleanupStreams();
      };
    } catch {
      stopHandlerRef.current = null;
      return;
    }
  }, [containerRef, enabled, room, stopHandlerRef]);

  return null;
}

export const LiveRoom = forwardRef<LiveRoomHandle, LiveRoomProps>(function LiveRoom(
  {
    livekitUrl,
    token,
    connect,
    recordAudio,
    isHost = false,
    showScheduledWarning,
    showOvertimeWarning,
    onError,
    onDisconnected,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stopHandlerRef = useRef<(() => Promise<Blob | null>) | null>(null);

  useImperativeHandle(
    ref,
    () => ({
      stopRecording: async () => {
        if (!stopHandlerRef.current) {
          return null;
        }
        return stopHandlerRef.current();
      },
    }),
    [],
  );

  return (
    <div
      ref={containerRef}
      className="livekit-room flex h-[min(75vh,800px)] min-h-[480px] flex-col overflow-hidden rounded-xl border bg-black"
    >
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
        <RoomRecorder
          enabled={Boolean(isHost && recordAudio && connect)}
          containerRef={containerRef}
          stopHandlerRef={stopHandlerRef}
        />
        <VideoConference />
      </LiveKitRoom>
    </div>
  );
});
