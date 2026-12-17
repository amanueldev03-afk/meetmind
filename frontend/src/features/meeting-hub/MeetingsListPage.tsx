import { useEffect, useState } from 'react';
import { useList, useUpdate } from '@refinedev/core';
import {
  CalendarDays,
  Clock3,
  Eye,
  EyeOff,
  Repeat,
  ShieldCheck,
  Sparkles,
  Video,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useGroupContext } from '../../components/layout/GroupContext';
import { RoleBadge } from '../../components/layout/RoleBadge';
import { Avatar, AvatarFallback } from '../../components/ui/avatar';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import type { MeetingRecord } from '../../types/api.types';
import { ScheduleMeetingModal } from './ScheduleMeetingModal';

function formatLocalTime(value: string | null): string {
  if (!value) {
    return 'No expiry';
  }
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function formatCountdown(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function getInitials(name: string | null | undefined): string {
  const clean = (name ?? 'Host').trim();
  if (!clean) return 'H';
  return clean
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

function getAvailability(
  meeting: MeetingRecord,
  now: number,
): { label: string; tone: string; dot: string } {
  if (meeting.status === 'CANCELLED') {
    return {
      label: 'CANCELLED',
      tone: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/60 dark:text-rose-300',
      dot: 'bg-rose-500',
    };
  }
  if (meeting.status === 'ENDED') {
    return {
      label: 'ENDED',
      tone: 'border-slate-200/80 bg-slate-100/70 text-slate-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400',
      dot: 'bg-slate-400',
    };
  }
  if (meeting.status === 'ENDING') {
    return {
      label: 'ENDING',
      tone: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/60 dark:text-amber-300',
      dot: 'bg-amber-500',
    };
  }

  const scheduledAt = new Date(meeting.scheduledAt).getTime();
  const expiresAt = meeting.expiresAt ? new Date(meeting.expiresAt).getTime() : null;

  if (scheduledAt > now && meeting.status !== 'LIVE') {
    return {
      label: `Starts in ${formatCountdown(scheduledAt - now)}`,
      tone: 'border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-900/70 dark:bg-indigo-950/60 dark:text-indigo-300',
      dot: 'bg-indigo-500',
    };
  }

  const liveDetails =
    expiresAt === null
      ? 'LIVE'
      : now >= expiresAt
        ? 'LIVE · Overtime'
        : `LIVE · ${formatCountdown(expiresAt - now)} left`;
  return {
    label: liveDetails,
    tone: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/60 dark:text-emerald-300',
    dot: 'bg-emerald-500 animate-pulse',
  };
}

export function MeetingsListPage() {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const navigate = useNavigate();
  const { groups, selectedGroup, selectedGroupId } = useGroupContext();
  const {
    data,
    isLoading,
    isError,
    error,
    refetch,
  } = useList<MeetingRecord>({
    resource: 'meetings',
    meta: selectedGroupId ? { groupId: selectedGroupId } : undefined,
    queryOptions: { enabled: Boolean(selectedGroupId) },
    successNotification: false,
    errorNotification: false,
  });
  const { mutate: updateMeeting, isLoading: isCancelling } = useUpdate<MeetingRecord>({
    successNotification: false,
    errorNotification: false,
  });
  const [hiddenMeetingIds, setHiddenMeetingIds] = useState<string[]>([]);
  const [showHidden, setShowHidden] = useState(false);

  const meetings = data?.data ?? [];
  const canManage = selectedGroup?.role === 'OWNER' || selectedGroup?.role === 'MANAGER';
  const canScheduleFromFallback =
    !selectedGroupId &&
    groups.some((group) => group.role === 'OWNER' || group.role === 'MANAGER');
  const hiddenMeetingStorageKey = selectedGroupId
    ? `meetmind.hiddenMeetingIds.${selectedGroupId}`
    : null;
  const hiddenIdSet = new Set(hiddenMeetingIds);
  const hiddenCount = meetings.filter((meeting) => hiddenIdSet.has(meeting.id)).length;
  const displayedMeetings = showHidden
    ? meetings
    : meetings.filter((meeting) => !hiddenIdSet.has(meeting.id));

  const upcomingOrLiveCount = meetings.filter(
    (meeting) => meeting.status === 'SCHEDULED' || meeting.status === 'LIVE',
  ).length;
  const completedReportsCount = meetings.filter(
    (meeting) => meeting.status === 'ENDED',
  ).length;

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    setShowHidden(false);
    if (!hiddenMeetingStorageKey) {
      setHiddenMeetingIds([]);
      return;
    }

    try {
      const storedIds = localStorage.getItem(hiddenMeetingStorageKey);
      if (!storedIds) {
        setHiddenMeetingIds([]);
        return;
      }

      const parsed: unknown = JSON.parse(storedIds);
      if (!Array.isArray(parsed)) {
        throw new Error('Stored hidden meeting IDs must be an array.');
      }
      setHiddenMeetingIds(parsed.filter((id): id is string => typeof id === 'string'));
    } catch {
      setHiddenMeetingIds([]);
      toast.error('Could not load hidden meetings for this group.');
    }
  }, [hiddenMeetingStorageKey]);

  function persistHiddenMeetingIds(nextIds: string[]) {
    if (!hiddenMeetingStorageKey) {
      return;
    }
    try {
      localStorage.setItem(hiddenMeetingStorageKey, JSON.stringify(nextIds));
      setHiddenMeetingIds(nextIds);
    } catch {
      toast.error('Could not update hidden meetings.');
    }
  }

  function hideMeeting(meetingId: string) {
    persistHiddenMeetingIds([...new Set([...hiddenMeetingIds, meetingId])]);
  }

  function restoreMeeting(meetingId: string) {
    persistHiddenMeetingIds(hiddenMeetingIds.filter((id) => id !== meetingId));
  }

  function cancelMeeting(meetingId: string) {
    updateMeeting(
      {
        resource: 'meetings',
        id: meetingId,
        values: { status: 'CANCELLED' },
      },
      {
        onSuccess: () => {
          toast.success('Meeting cancelled.');
          void refetch();
        },
        onError: (cancelError) => {
          toast.error(cancelError.message || 'Could not cancel the meeting.');
        },
      },
    );
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
            Executive Meetings Hub
          </p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">Meetings</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {selectedGroup
              ? `Live sessions, scheduled calls, and multimodal AI reports for ${selectedGroup.title}.`
              : 'Select a linked Telegram group to view its meetings.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hiddenCount > 0 && (
            <Button
              type="button"
              variant={showHidden ? 'secondary' : 'outline'}
              size="sm"
              aria-expanded={showHidden}
              onClick={() => setShowHidden((current) => !current)}
              className="rounded-full border-slate-200/80 shadow-xs dark:border-zinc-800"
            >
              {showHidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              <span className="tabular-nums">
                {showHidden ? 'Hide Hidden' : 'Show Hidden'} ({hiddenCount})
              </span>
            </Button>
          )}
          {(canManage || canScheduleFromFallback) && (
            <ScheduleMeetingModal onScheduled={() => void refetch()} />
          )}
        </div>
      </header>

      <section className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200/80 bg-card p-5 shadow-xs dark:border-zinc-800">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-muted-foreground">Upcoming &amp; Live Meetings</p>
            <span className="flex size-8 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <Video className="size-4" />
            </span>
          </div>
          <p className="mt-3 text-2xl font-semibold tracking-tight tabular-nums">
            {upcomingOrLiveCount}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Active or scheduled in current workspace
          </p>
        </div>

        <div className="rounded-xl border border-slate-200/80 bg-card p-5 shadow-xs dark:border-zinc-800">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-muted-foreground">Completed AI Reports</p>
            <span className="flex size-8 items-center justify-center rounded-lg bg-indigo-600/10 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400">
              <Sparkles className="size-4" />
            </span>
          </div>
          <p className="mt-3 text-2xl font-semibold tracking-tight tabular-nums">
            {completedReportsCount}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Ended meetings with notes &amp; transcripts
          </p>
        </div>

        <div className="rounded-xl border border-slate-200/80 bg-card p-5 shadow-xs dark:border-zinc-800">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-muted-foreground">Linked Workspace Role</p>
            <span className="flex size-8 items-center justify-center rounded-lg bg-slate-500/10 text-slate-600 dark:text-zinc-300">
              <ShieldCheck className="size-4" />
            </span>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <RoleBadge className="px-2.5 py-0.5 text-xs" />
          </div>
          <p className="mt-2 truncate text-xs text-muted-foreground">
            {selectedGroup ? selectedGroup.title : 'No workspace selected'}
          </p>
        </div>
      </section>

      {!selectedGroupId ? (
        <section className="rounded-xl border border-dashed border-slate-200/80 bg-card p-12 text-center shadow-xs dark:border-zinc-800">
          <CalendarDays className="mx-auto size-9 text-muted-foreground" />
          <h2 className="mt-3 font-semibold">Choose a group</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Select a linked Telegram group from the sidebar to see its meeting schedule.
          </p>
        </section>
      ) : isLoading ? (
        <div className="space-y-3 rounded-xl border border-slate-200/80 bg-card p-5 shadow-xs dark:border-zinc-800">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : isError ? (
        <div
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive"
        >
          {error instanceof Error ? error.message : 'Could not load meetings.'}
        </div>
      ) : meetings.length === 0 ? (
        <section className="rounded-xl border border-dashed border-slate-200/80 bg-card p-12 text-center shadow-xs dark:border-zinc-800">
          <CalendarDays className="mx-auto size-9 text-muted-foreground" />
          <h2 className="mt-3 font-semibold">No meetings scheduled</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {canManage
              ? 'Schedule a meeting to invite your Telegram team and enable AI summaries.'
              : 'Meetings scheduled for this group will appear here.'}
          </p>
        </section>
      ) : displayedMeetings.length === 0 ? (
        <section className="rounded-xl border border-dashed border-slate-200/80 bg-card p-12 text-center shadow-xs dark:border-zinc-800">
          <EyeOff className="mx-auto size-9 text-muted-foreground" />
          <h2 className="mt-3 font-semibold">All meetings are hidden</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Use &ldquo;Show Hidden&rdquo; above to restore hidden meetings to this list.
          </p>
        </section>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-card shadow-xs dark:border-zinc-800">
          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                <TableHead>Meeting &amp; Host</TableHead>
                <TableHead>Schedule</TableHead>
                <TableHead>Status &amp; Countdown</TableHead>
                <TableHead>Series</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {displayedMeetings.map((meeting) => {
                const availability = getAvailability(meeting, nowMs);
                const scheduledAtMs = new Date(meeting.scheduledAt).getTime();
                const hasStarted = nowMs >= scheduledAtMs;
                const meetingExpired =
                  meeting.expiresAt !== null &&
                  nowMs >= new Date(meeting.expiresAt).getTime();
                const isClosed =
                  meeting.status === 'ENDED' ||
                  meeting.status === 'CANCELLED' ||
                  meeting.status === 'ENDING';
                const canJoin = hasStarted && !isClosed && !meetingExpired;
                const isHidden = hiddenIdSet.has(meeting.id);

                return (
                  <TableRow key={meeting.id} className="group transition-colors hover:bg-muted/30">
                    <TableCell className="min-w-60 py-4">
                      <div className="flex items-start gap-3">
                        <Avatar className="mt-0.5 size-8 shrink-0 border border-slate-200/80 dark:border-zinc-800">
                          <AvatarFallback className="bg-indigo-600/10 text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                            {getInitials(meeting.creatorDisplayName)}
                          </AvatarFallback>
                        </Avatar>
                        <div className="min-w-0">
                          <p className="font-semibold text-foreground">{meeting.title}</p>
                          {meeting.agenda && (
                            <p className="mt-0.5 max-w-sm truncate text-xs text-muted-foreground">
                              {meeting.agenda}
                            </p>
                          )}
                          <p className="mt-1 text-[11px] text-muted-foreground">
                            Host: {meeting.creatorDisplayName ?? 'Group Organizer'}
                            {meeting.recordAudio ? ' · AI Recording On' : ''}
                          </p>
                        </div>
                      </div>
                    </TableCell>

                    <TableCell className="py-4">
                      <div className="space-y-1 text-xs">
                        <p className="inline-flex items-center gap-1.5 font-medium tabular-nums text-foreground">
                          <Clock3 className="size-3.5 text-muted-foreground" />
                          {formatLocalTime(meeting.scheduledAt)}
                        </p>
                        <p className="text-muted-foreground tabular-nums">
                          Closes: {formatLocalTime(meeting.expiresAt)}
                        </p>
                      </div>
                    </TableCell>

                    <TableCell className="py-4">
                      <span
                        className={`inline-flex items-center gap-2 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-medium tabular-nums ${availability.tone}`}
                      >
                        <span className={`size-2 rounded-full ${availability.dot}`} aria-hidden="true" />
                        {availability.label}
                      </span>
                    </TableCell>

                    <TableCell className="py-4">
                      {meeting.seriesId ? (
                        <Badge
                          variant="secondary"
                          className="gap-1 border border-slate-200/80 bg-muted/60 font-medium dark:border-zinc-800"
                        >
                          <Repeat className="size-3 text-indigo-600 dark:text-indigo-400" />
                          Recurring
                        </Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">Single</span>
                      )}
                    </TableCell>

                    <TableCell className="py-4">
                      <div className="flex flex-wrap justify-end gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant={canJoin ? 'default' : 'outline'}
                          disabled={!canJoin}
                          className={
                            canJoin
                              ? 'bg-indigo-600 text-white shadow-xs hover:bg-indigo-700'
                              : 'tabular-nums'
                          }
                          onClick={() => navigate(`/meetings/${meeting.id}/join`)}
                        >
                          <Video className="size-3.5" />
                          {isClosed
                            ? meeting.status === 'CANCELLED'
                              ? 'Cancelled'
                              : meeting.status === 'ENDING'
                                ? 'Ending'
                                : 'Ended'
                            : meetingExpired
                              ? 'Closed'
                              : hasStarted
                                ? '🎥 Join Meeting'
                                : `Starts in ${formatCountdown(scheduledAtMs - nowMs)}`}
                        </Button>

                        {meeting.status === 'ENDED' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="border-indigo-200 bg-indigo-50/70 text-indigo-700 hover:bg-indigo-100 dark:border-indigo-900/70 dark:bg-indigo-950/50 dark:text-indigo-300"
                            onClick={() => navigate(`/meetings/${meeting.id}/summary`)}
                          >
                            <Sparkles className="size-3.5" />
                            ✨ View AI Notes
                          </Button>
                        )}

                        {canManage && meeting.status === 'SCHEDULED' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={isCancelling}
                            onClick={() => cancelMeeting(meeting.id)}
                          >
                            Cancel
                          </Button>
                        )}

                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label={`${isHidden ? 'Restore' : 'Hide'} ${meeting.title}`}
                          onClick={() =>
                            isHidden ? restoreMeeting(meeting.id) : hideMeeting(meeting.id)
                          }
                        >
                          {isHidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                          {isHidden ? 'Restore' : 'Hide'}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
