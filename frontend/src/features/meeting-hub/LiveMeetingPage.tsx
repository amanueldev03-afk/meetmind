import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useGetIdentity } from '@refinedev/core';
import axios from 'axios';
import { ArrowLeft, Clock3, Files, LoaderCircle, Video, X } from 'lucide-react';
import { DisconnectReason } from 'livekit-client';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { GroupProvider, useGroupContext } from '../../components/layout/GroupContext';
import { FileDropzone } from '../../components/live-room/FileDropzone';
import { LiveRoom, type LiveRoomHandle } from '../../components/live-room/LiveRoom';
import { Button } from '../../components/ui/button';
import { ScrollArea } from '../../components/ui/scroll-area';
import {
  apiClient,
  AUTH_TOKEN_KEY,
  type AuthIdentity,
  type MeetingRecord,
} from '../../types/api.types';
import { AttendanceTab } from './AttendanceTab';

interface JoinMeetingResponse {
  token: string;
  livekitUrl: string;
  meeting: MeetingRecord;
}

interface JoinError {
  message: string;
  status?: number;
}

function formatCountdown(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function LiveMeetingPage() {
  const { id } = useParams<{ id: string }>();
  if (!localStorage.getItem(AUTH_TOKEN_KEY)) {
    if (id) {
      localStorage.setItem('postLoginRedirect', `/meetings/${encodeURIComponent(id)}/join`);
    }
    return <Navigate to="/login" replace />;
  }

  return (
    <GroupProvider>
      <LiveMeetingRoom />
    </GroupProvider>
  );
}

function LiveMeetingRoom() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const groupJoinToken = searchParams.get('t');
  const { data: identity } = useGetIdentity<AuthIdentity>();
  const { selectedGroup } = useGroupContext();
  const [room, setRoom] = useState<JoinMeetingResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [joinError, setJoinError] = useState<JoinError | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [joinAttempt, setJoinAttempt] = useState(0);
  const [endingMeetingId, setEndingMeetingId] = useState<string | null>(null);
  const [disconnected, setDisconnected] = useState(false);
  const [connectRoom, setConnectRoom] = useState(true);
  const [showSharedFiles, setShowSharedFiles] = useState(false);
  const [endingStatus, setEndingStatus] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const liveRoomRef = useRef<LiveRoomHandle>(null);
  const activeMeetingId = useRef(id);
  const endRequestId = useRef(0);
  const endingByCurrentHost = useRef(false);
  activeMeetingId.current = id;

  useLayoutEffect(() => {
    return () => {
      endRequestId.current += 1;
    };
  }, [id]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!id) {
      setLoading(false);
      setJoinError({ message: 'A meeting ID is required.' });
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setJoinError(null);
    setConnectionError(null);
    setRoom(null);
    setDisconnected(false);
    setConnectRoom(true);
    setShowSharedFiles(false);
    setEndingMeetingId(null);
    endingByCurrentHost.current = false;

    apiClient
      .post<JoinMeetingResponse>(
        `/api/meetings/${encodeURIComponent(id)}/join`,
        groupJoinToken ? { groupJoinToken } : {},
        { signal: controller.signal },
      )
      .then((response) => {
        setRoom(response.data);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }

        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        const backendError = axios.isAxiosError<{ error?: unknown }>(error)
          ? error.response?.data?.error
          : undefined;
        let message = 'Could not join this meeting.';
        if (typeof backendError === 'string') {
          message = backendError;
        } else if (axios.isAxiosError(error)) {
          message = error.message;
        } else if (error instanceof Error) {
          message = error.message;
        }
        setJoinError({ message, status });
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [groupJoinToken, id, joinAttempt]);

  async function uploadRecordedMeeting(meetingId: string, recordingBlob: Blob) {
    const signatureResponse = await apiClient.post<{
      signature: string;
      timestamp: number;
      cloudName: string;
      apiKey: string;
      folder: string;
    }>('/api/files/sign-upload', { meetingId });
    const signature = signatureResponse.data;
    const recordingFileName = `meeting-${meetingId}.webm`;
    const form = new FormData();
    form.append('file', new File([recordingBlob], recordingFileName, { type: 'video/webm' }));
    form.append('api_key', signature.apiKey);
    form.append('timestamp', String(signature.timestamp));
    form.append('signature', signature.signature);
    form.append('folder', signature.folder);

    const uploadUrl =
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(signature.cloudName)}/video/upload`;
    const uploadResponse = await axios.post<{
      secure_url?: string;
      public_id?: string;
      bytes?: number;
    }>(uploadUrl, form);
    const upload = uploadResponse.data;
    if (!upload.secure_url || !upload.public_id) {
      throw new Error('Cloudinary returned incomplete upload details for the recording.');
    }

    await apiClient.post('/api/files', {
      meetingId,
      fileName: recordingFileName,
      fileUrl: upload.secure_url,
      cloudinaryPublicId: upload.public_id,
      fileSizeBytes: upload.bytes ?? recordingBlob.size,
      mimeType: 'video/webm',
    });

    await apiClient.post(`/api/meetings/${encodeURIComponent(meetingId)}/process-ai`, {
      mediaUrl: upload.secure_url,
      mediaMimeType: 'video/webm',
    });
  }

  async function endMeeting() {
    const meetingId = id;
    if (!meetingId || endingMeetingId === meetingId) {
      return;
    }

    const requestId = ++endRequestId.current;
    endingByCurrentHost.current = true;
    setEndingMeetingId(meetingId);
    setEndingStatus('Ending meeting…');
    try {
      const recordingBlob = room?.meeting.recordAudio
        ? await liveRoomRef.current?.stopRecording().catch(() => null)
        : null;

      await apiClient.post(`/api/meetings/${encodeURIComponent(meetingId)}/end`);
      if (
        endRequestId.current !== requestId ||
        activeMeetingId.current !== meetingId
      ) {
        return;
      }

      if (recordingBlob && recordingBlob.size > 0) {
        setEndingStatus('Uploading recording & starting AI…');
        try {
          await uploadRecordedMeeting(meetingId, recordingBlob);
          toast.success('Meeting ended. AI is analyzing the recording.');
        } catch (uploadError) {
          const uploadMessage = axios.isAxiosError<{ error?: string }>(uploadError)
            ? uploadError.response?.data?.error ?? uploadError.message
            : uploadError instanceof Error
              ? uploadError.message
              : 'Could not upload the meeting recording.';
          toast.warning(`Meeting ended, but automatic recording upload failed: ${uploadMessage}`);
        }
      } else {
        toast.success('Meeting ended');
      }

      navigate(`/meetings/${encodeURIComponent(meetingId)}/summary`);
    } catch (error) {
      if (
        endRequestId.current !== requestId ||
        activeMeetingId.current !== meetingId
      ) {
        return;
      }
      endingByCurrentHost.current = false;
      const message = axios.isAxiosError<{ error?: string }>(error)
        ? error.response?.data?.error ?? error.message
        : error instanceof Error
          ? error.message
          : 'Could not end the meeting.';
      toast.error(message);
    } finally {
      if (
        endRequestId.current === requestId &&
        activeMeetingId.current === meetingId
      ) {
        setEndingMeetingId((current) => (current === meetingId ? null : current));
        setEndingStatus(null);
      }
    }
  }

  const ending = endingMeetingId === id;
  const meetingRole = room
    ? identity?.memberships.find((membership) => membership.groupId === room.meeting.groupId)?.role
    : selectedGroup?.role;
  const canEndMeeting = meetingRole === 'OWNER' || meetingRole === 'MANAGER';
  const handleRoomError = useCallback((error: Error) => {
    const meetingId = room?.meeting.id;
    if (meetingId && activeMeetingId.current === meetingId) {
      setConnectionError(error.message);
    }
  }, [room?.meeting.id]);
  const handleRoomDisconnected = useCallback((reason?: DisconnectReason) => {
    const meetingId = room?.meeting.id;
    if (!meetingId || activeMeetingId.current !== meetingId) {
      return;
    }
    setDisconnected(true);
    if (reason === DisconnectReason.CLIENT_INITIATED) {
      setConnectRoom(false);
    }
    if (reason === DisconnectReason.ROOM_DELETED) {
      if (!endingByCurrentHost.current) {
        toast.info('The host has ended this meeting');
        navigate('/meetings');
      }
      return;
    }
  }, [navigate, room?.meeting.id]);

  if (loading) {
    return (
      <div className="dark flex min-h-screen flex-col items-center justify-center gap-4 bg-zinc-950 px-4 text-center text-zinc-100">
        <span className="flex size-12 items-center justify-center rounded-2xl border border-zinc-800 bg-zinc-900">
          <LoaderCircle className="size-6 animate-spin text-indigo-400" aria-hidden="true" />
        </span>
        <div>
          <h1 className="text-base font-semibold">Verifying Telegram membership</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Checking room permissions and issuing a LiveKit access token…
          </p>
        </div>
      </div>
    );
  }

  if (joinError || !room) {
    const title =
      joinError?.status === 410
        ? 'Meeting link expired'
        : joinError?.status === 403
          ? 'Access denied'
          : 'Unable to join meeting';
    return (
      <div className="dark flex min-h-screen items-center justify-center bg-zinc-950 px-4 text-zinc-100">
        <section className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/80 p-8 text-center shadow-2xl">
          <div className="mx-auto flex size-12 items-center justify-center rounded-full border border-zinc-800 bg-zinc-950">
            <Video className="size-6 text-zinc-400" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-xl font-semibold">{title}</h1>
          <p className="mt-2 text-sm text-zinc-400">
            {joinError?.message ?? 'The meeting could not be opened.'}
          </p>
          <Button
            className="mt-6 bg-indigo-600 text-white hover:bg-indigo-700"
            onClick={() => navigate('/meetings')}
          >
            Back to Meetings
          </Button>
        </section>
      </div>
    );
  }

  const expiresAtMs = room.meeting.expiresAt ? new Date(room.meeting.expiresAt).getTime() : null;
  const remainingMs = expiresAtMs !== null ? expiresAtMs - now : null;
  const showScheduledWarning =
    room.meeting.status === 'LIVE' &&
    remainingMs !== null &&
    remainingMs > 0 &&
    remainingMs <= 10 * 60_000;
  const showOvertimeWarning =
    room.meeting.status === 'LIVE' &&
    remainingMs !== null &&
    remainingMs <= 0;

  return (
    <div className="dark min-h-screen bg-zinc-950 text-zinc-100">
      <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-4 md:px-6 md:py-5">
        <header className="sticky top-3 z-30 flex flex-col gap-3 rounded-2xl border border-zinc-800/90 bg-zinc-900/80 px-4 py-3 shadow-xl backdrop-blur-md sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => navigate('/meetings')}
              aria-label="Back to Meetings"
              className="shrink-0 text-zinc-300 hover:bg-zinc-800 hover:text-white"
            >
              <ArrowLeft className="size-4" />
            </Button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-base font-semibold tracking-tight text-white md:text-lg">
                  {room.meeting.title}
                </h1>
                {room.meeting.recordAudio && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/30 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-semibold tracking-wide text-rose-300">
                    <span className="size-1.5 rounded-full bg-rose-500 animate-pulse" aria-hidden="true" />
                    REC
                  </span>
                )}
                {showScheduledWarning && remainingMs !== null && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-amber-300">
                    <Clock3 className="size-3" />
                    {formatCountdown(remainingMs)} left
                  </span>
                )}
                {showOvertimeWarning && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
                    <Clock3 className="size-3" />
                    Overtime · Open until Host ends
                  </span>
                )}
              </div>
              <p className="text-xs text-zinc-400">LiveKit encrypted media room</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant={showSharedFiles ? 'secondary' : 'outline'}
              size="sm"
              aria-expanded={showSharedFiles}
              aria-controls="meeting-shared-files"
              onClick={() => setShowSharedFiles((isOpen) => !isOpen)}
              className="border-zinc-700 bg-zinc-800/70 text-zinc-100 hover:bg-zinc-800"
            >
              <Files className="size-4" aria-hidden="true" />
              Shared Files
            </Button>
            {canEndMeeting && (
              <Button
                type="button"
                size="sm"
                disabled={ending}
                onClick={() => void endMeeting()}
                className="bg-rose-600 text-white shadow-xs hover:bg-rose-700"
              >
                {ending && <LoaderCircle className="size-3.5 animate-spin" />}
                {ending ? (endingStatus ?? 'Ending meeting…') : 'End Meeting'}
              </Button>
            )}
          </div>
        </header>

        <div className="min-w-0 space-y-4">
          <LiveRoom
            ref={liveRoomRef}
            livekitUrl={room.livekitUrl}
            token={room.token}
            connect={connectRoom}
            recordAudio={room.meeting.recordAudio}
            isHost={canEndMeeting}
            showScheduledWarning={showScheduledWarning}
            showOvertimeWarning={showOvertimeWarning}
            onError={handleRoomError}
            onDisconnected={handleRoomDisconnected}
          />
          {connectionError && (
            <div
              role="alert"
              className="flex flex-col gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <p className="text-sm text-rose-200">
                Could not connect to the meeting room: {connectionError}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="border-rose-400/40 text-rose-100 hover:bg-rose-500/20"
                onClick={() => {
                  setConnectionError(null);
                  setJoinAttempt((attempt) => attempt + 1);
                }}
              >
                Retry connection
              </Button>
            </div>
          )}
          {disconnected && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900/70 p-4">
              <p role="status" className="text-sm text-zinc-300">
                You are disconnected from this meeting.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700"
                onClick={() => {
                  setDisconnected(false);
                  setConnectionError(null);
                  setJoinAttempt((attempt) => attempt + 1);
                }}
              >
                Rejoin Meeting
              </Button>
              {canEndMeeting && (
                <p className="text-xs text-zinc-400">
                  If meeting shutdown is still pending, use End Meeting to finalize.
                </p>
              )}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-zinc-800/90 bg-zinc-900/60 p-5">
          <AttendanceTab meetingId={room.meeting.id} />
        </div>
      </div>

      {showSharedFiles && (
        <div className="fixed inset-0 z-40">
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-xs"
            onClick={() => setShowSharedFiles(false)}
            aria-hidden="true"
          />
          <aside
            id="meeting-shared-files"
            aria-label="Shared files"
            className="fixed inset-y-0 right-0 z-50 flex w-full max-w-sm flex-col border-l border-zinc-800 bg-zinc-900/95 text-zinc-100 shadow-2xl backdrop-blur-md"
          >
            <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
              <div className="flex items-center gap-2">
                <Files className="size-4 text-indigo-400" />
                <span className="text-sm font-semibold">Meeting Files</span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => setShowSharedFiles(false)}
                aria-label="Close shared files drawer"
                className="text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                <X className="size-4" />
              </Button>
            </div>
            <ScrollArea className="flex-1 p-5">
              <FileDropzone
                meetingId={room.meeting.id}
                currentUserId={identity?.user.id}
                canManageFiles={meetingRole === 'OWNER' || meetingRole === 'MANAGER'}
              />
            </ScrollArea>
          </aside>
        </div>
      )}
    </div>
  );
}
