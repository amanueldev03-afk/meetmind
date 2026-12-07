import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useGetIdentity } from '@refinedev/core';
import axios from 'axios';
import { LoaderCircle, Video } from 'lucide-react';
import { DisconnectReason } from 'livekit-client';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { useGroupContext } from '../../components/layout/GroupContext';
import { LiveRoom } from '../../components/live-room/LiveRoom';
import { Button } from '../../components/ui/button';
import { apiClient, type AuthIdentity, type MeetingRecord } from '../../types/api.types';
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

export function LiveMeetingPage() {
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
  const [now, setNow] = useState(() => Date.now());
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

  async function endMeeting() {
    const meetingId = id;
    if (!meetingId || endingMeetingId === meetingId) {
      return;
    }

    const requestId = ++endRequestId.current;
    endingByCurrentHost.current = true;
    setEndingMeetingId(meetingId);
    try {
      await apiClient.post(`/api/meetings/${encodeURIComponent(meetingId)}/end`);
      if (
        endRequestId.current !== requestId ||
        activeMeetingId.current !== meetingId
      ) {
        return;
      }
      toast.success('Meeting ended');
      navigate('/meetings');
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
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4 text-center">
        <LoaderCircle className="size-8 animate-spin text-muted-foreground" aria-hidden="true" />
        <div>
          <h1 className="font-semibold">Verifying group membership</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Checking access before connecting to the meeting…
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
      <section className="mx-auto max-w-xl rounded-xl border bg-card p-8 text-center shadow-sm">
        <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-muted">
          <Video className="size-6 text-muted-foreground" aria-hidden="true" />
        </div>
        <h1 className="mt-4 text-xl font-semibold">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {joinError?.message ?? 'The meeting could not be opened.'}
        </p>
        <Button className="mt-6" onClick={() => navigate('/meetings')}>
          Back to Meetings
        </Button>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm text-muted-foreground">Live meeting</p>
          <h1 className="text-2xl font-semibold tracking-tight">{room.meeting.title}</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => navigate('/meetings')}>
            Back to Meetings
          </Button>
          {canEndMeeting && (
            <Button
              type="button"
              variant="destructive"
              disabled={ending}
              onClick={() => void endMeeting()}
            >
              {ending ? 'Ending meeting…' : 'End Meeting'}
            </Button>
          )}
        </div>
      </header>

      <LiveRoom
        livekitUrl={room.livekitUrl}
        token={room.token}
        connect={connectRoom}
        recordAudio={room.meeting.recordAudio}
        showScheduledWarning={
          room.meeting.status === 'LIVE' &&
          room.meeting.expiresAt !== null &&
          new Date(room.meeting.expiresAt).getTime() - now > 0 &&
          new Date(room.meeting.expiresAt).getTime() - now <= 10 * 60_000
        }
        showOvertimeWarning={
          room.meeting.status === 'LIVE' &&
          room.meeting.expiresAt !== null &&
          now >= new Date(room.meeting.expiresAt).getTime()
        }
        onError={handleRoomError}
        onDisconnected={handleRoomDisconnected}
      />
      {connectionError && (
        <div role="alert" className="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-destructive">
            Could not connect to the meeting room: {connectionError}
          </p>
          <Button
            type="button"
            variant="outline"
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
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="text-sm text-muted-foreground">
            You are disconnected from this meeting.
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setDisconnected(false);
              setConnectionError(null);
              setJoinAttempt((attempt) => attempt + 1);
            }}
          >
            Rejoin Meeting
          </Button>
          {canEndMeeting && (
            <p className="text-sm text-muted-foreground">
              If meeting shutdown is still pending, use End Meeting to retry.
            </p>
          )}
        </div>
      )}
      <AttendanceTab meetingId={room.meeting.id} />
    </div>
  );
}