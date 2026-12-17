import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  CalendarDays,
  CheckCircle2,
  Clock3,
  FileText,
  Files,
  LoaderCircle,
  MonitorPlay,
  RefreshCw,
  Search,
  Sparkles,
  UsersRound,
} from 'lucide-react';
import { toast } from 'sonner';
import { useGroupContext } from '../../components/layout/GroupContext';
import { Avatar, AvatarFallback, AvatarImage } from '../../components/ui/avatar';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Progress } from '../../components/ui/progress';
import { ScrollArea } from '../../components/ui/scroll-area';
import { Skeleton } from '../../components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { Textarea } from '../../components/ui/textarea';
import {
  apiClient,
  type ActionItemRecord,
  type MeetingArtifactRecord,
  type MeetingAttendanceRecord,
  type MeetingRecord,
  type ParticipantContributionRecord,
  type SharedFileRecord,
} from '../../types/api.types';

interface MeetingSummaryResponse {
  meeting: MeetingRecord;
  meeting_artifacts: MeetingArtifactRecord | null;
  action_items: ActionItemRecord[];
  shared_files: SharedFileRecord[];
  attendance_logs: MeetingAttendanceRecord[];
}

interface MeetingSearchResult {
  meetingId: string;
  title: string;
  scheduledAt: string;
  snippet: string | null;
  distance: number;
}

interface MemberMatrixRow {
  key: string;
  name: string;
  telegramUsername: string | null;
  avatarUrl: string | null;
  joinedAt: string | null;
  leftAt: string | null;
  durationSeconds: number | null;
  spokenSummary: string | null;
  visualOrDemoActions: string | null;
  assignedTasksCount: number;
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'response' in error &&
    typeof error.response === 'object' &&
    error.response !== null &&
    'data' in error.response &&
    typeof error.response.data === 'object' &&
    error.response.data !== null &&
    'error' in error.response.data &&
    typeof error.response.data.error === 'string'
  ) {
    return error.response.data.error;
  }
  return error instanceof Error ? error.message : fallback;
}

function formatDuration(seconds: number | null): string {
  if (seconds == null) {
    return '—';
  }
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safeSeconds / 60);
  const remainingSeconds = safeSeconds % 60;
  return minutes > 0 ? `${minutes}m ${remainingSeconds}s` : `${remainingSeconds}s`;
}

function normalizeName(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/^@/, '');
}

function getInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

function statusBadgeStyle(status: MeetingArtifactRecord['status'] | undefined): string {
  if (status === 'COMPLETED') {
    return 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/60 dark:text-emerald-300';
  }
  if (status === 'FAILED') {
    return 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/60 dark:text-rose-300';
  }
  return 'border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-900/70 dark:bg-indigo-950/60 dark:text-indigo-300';
}

export function MeetingSummaryPage() {
  const { id } = useParams<{ id: string }>();
  const { selectedGroup } = useGroupContext();
  const [meeting, setMeeting] = useState<MeetingRecord | null>(null);
  const [artifact, setArtifact] = useState<MeetingArtifactRecord | null>(null);
  const [tasks, setTasks] = useState<ActionItemRecord[]>([]);
  const [files, setFiles] = useState<SharedFileRecord[]>([]);
  const [attendance, setAttendance] = useState<MeetingAttendanceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [mediaUrl, setMediaUrl] = useState('');
  const [manualTranscript, setManualTranscript] = useState('');
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<MeetingSearchResult[]>([]);
  const [searching, setSearching] = useState(false);

  const canManage = Boolean(
    meeting &&
    selectedGroup &&
    meeting.groupId === selectedGroup.id &&
    (selectedGroup.role === 'OWNER' || selectedGroup.role === 'MANAGER'),
  );

  const load = useCallback(async (options?: { silent?: boolean }) => {
    if (!id) return;
    if (!options?.silent) {
      setLoading(true);
    }
    try {
      const response = await apiClient.get<MeetingSummaryResponse>(
        `/api/meetings/${encodeURIComponent(id)}/summary`,
      );
      setMeeting(response.data.meeting);
      setArtifact(response.data.meeting_artifacts);
      setTasks(response.data.action_items);
      setFiles(response.data.shared_files);
      setAttendance(response.data.attendance_logs);
    } catch (error) {
      if (!options?.silent) {
        toast.error(getErrorMessage(error, 'Could not load meeting notes.'));
      }
    } finally {
      if (!options?.silent) {
        setLoading(false);
      }
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const isProcessing =
    artifact?.status === 'PROCESSING' ||
    artifact?.status === 'TRANSCRIBING' ||
    artifact?.status === 'SUMMARIZING';
  const waitingForInitialArtifact =
    !artifact && meeting?.status === 'ENDED' && meeting?.recordAudio;
  const shouldPoll = Boolean(id) && (isProcessing || waitingForInitialArtifact);

  useEffect(() => {
    if (!shouldPoll) {
      return;
    }
    const timer = window.setInterval(() => {
      void load({ silent: true });
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [load, shouldPoll]);

  async function generateSummary(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!id || (!mediaUrl.trim() && manualTranscript.trim().length < 10)) {
      toast.error('Enter a recording URL or at least 10 characters of transcript notes.');
      return;
    }
    setProcessing(true);
    try {
      const result = await apiClient.post<{
        artifact: MeetingArtifactRecord;
        actionItems?: ActionItemRecord[];
      }>(`/api/meetings/${encodeURIComponent(id)}/process-ai`, {
        ...(mediaUrl.trim() ? { mediaUrl: mediaUrl.trim() } : {}),
        ...(manualTranscript.trim() ? { manualTranscript: manualTranscript.trim() } : {}),
      });
      setArtifact(result.data.artifact);
      if (result.data.actionItems) {
        setTasks(result.data.actionItems);
      }
      setDialogOpen(false);
      setMediaUrl('');
      setManualTranscript('');
      await load({ silent: true });
      toast.success(
        result.data.artifact.status === 'COMPLETED'
          ? 'AI summary and action items are ready.'
          : 'AI analysis started. This report will update automatically.',
      );
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not generate the AI summary.'));
    } finally {
      setProcessing(false);
    }
  }

  async function searchPastMeetings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!searchQuery.trim() || !meeting?.groupId) return;
    setSearching(true);
    try {
      const response = await apiClient.get<{ results: MeetingSearchResult[] }>(
        '/api/meetings/search',
        { params: { groupId: meeting.groupId, q: searchQuery.trim() } },
      );
      setSearchResults(response.data.results);
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not search past meetings.'));
    } finally {
      setSearching(false);
    }
  }

  const transcript = artifact?.transcriptJson?.text ?? '';
  const transcriptLines = transcriptQuery.trim()
    ? transcript
        .split('\n')
        .filter((line) => line.toLowerCase().includes(transcriptQuery.trim().toLowerCase()))
        .join('\n')
    : transcript;
  const decisions = artifact?.decisionsJson?.decisions ?? [];
  const visualInsights = artifact?.decisionsJson?.visualInsights ?? [];
  const participantContributions = artifact?.decisionsJson?.participantContributions ?? [];
  const carriedOverUpdates = artifact?.decisionsJson?.carriedOverUpdates ?? [];
  const speakerSegments = artifact?.transcriptJson?.speakerSegments ?? [];

  const memberMatrix = useMemo<MemberMatrixRow[]>(() => {
    const usedContributionIndices = new Set<number>();

    const findContribution = (
      displayName: string | null,
      participantName: string | null,
      telegramUsername: string | null,
    ): ParticipantContributionRecord | undefined => {
      const candidates = [
        normalizeName(displayName),
        normalizeName(participantName),
        normalizeName(telegramUsername),
      ].filter(Boolean);
      const matchIndex = participantContributions.findIndex((contrib, index) => {
        if (usedContributionIndices.has(index)) {
          return false;
        }
        const contribName = normalizeName(contrib.userName);
        return candidates.some(
          (candidate) =>
            candidate === contribName ||
            candidate.includes(contribName) ||
            contribName.includes(candidate),
        );
      });
      if (matchIndex >= 0) {
        usedContributionIndices.add(matchIndex);
        return participantContributions[matchIndex];
      }
      return undefined;
    };

    const rows: MemberMatrixRow[] = attendance.map((person, index) => {
      const name = person.displayName ?? person.participantName ?? 'Guest';
      const contribution = findContribution(
        person.displayName,
        person.participantName,
        person.telegramUsername,
      );
      const matchingTasksCount = tasks.filter(
        (task) =>
          (person.userId && task.assigneeId === person.userId) ||
          normalizeName(task.assigneeName) === normalizeName(name),
      ).length;

      return {
        key: `${person.userId ?? name}-${person.joinedAt}-${index}`,
        name,
        telegramUsername: person.telegramUsername,
        avatarUrl: person.avatarUrl,
        joinedAt: person.joinedAt,
        leftAt: person.leftAt,
        durationSeconds: person.durationSeconds,
        spokenSummary: contribution?.spokenSummary ?? null,
        visualOrDemoActions: contribution?.visualOrDemoActions ?? null,
        assignedTasksCount: contribution?.assignedTasksCount ?? matchingTasksCount,
      };
    });

    participantContributions.forEach((contrib, index) => {
      if (usedContributionIndices.has(index)) {
        return;
      }
      rows.push({
        key: `contrib-${contrib.userName}-${index}`,
        name: contrib.userName,
        telegramUsername: null,
        avatarUrl: null,
        joinedAt: null,
        leftAt: null,
        durationSeconds: null,
        spokenSummary: contrib.spokenSummary,
        visualOrDemoActions: contrib.visualOrDemoActions,
        assignedTasksCount: contrib.assignedTasksCount,
      });
    });

    return rows;
  }, [attendance, participantContributions, tasks]);

  const maxAttendanceSeconds = useMemo(
    () =>
      memberMatrix.reduce(
        (maxSeconds, row) => Math.max(maxSeconds, row.durationSeconds ?? 0),
        0,
      ),
    [memberMatrix],
  );

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="rounded-2xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
          <Skeleton className="h-4 w-44" />
          <Skeleton className="mt-3 h-8 w-80 max-w-full" />
          <Skeleton className="mt-4 h-4 w-64" />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-56 rounded-xl" />
          <Skeleton className="h-56 rounded-xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <header className="rounded-2xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                <Sparkles className="size-3.5" />
                Multimodal Intelligence Report
              </span>
              <Badge
                variant="outline"
                className={statusBadgeStyle(artifact?.status)}
              >
                {artifact?.status ?? 'PENDING'}
              </Badge>
            </div>
            <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">
              {meeting?.title ?? 'Meeting summary'}
            </h1>
            <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
              {meeting?.scheduledAt && (
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <CalendarDays className="size-3.5" />
                  {new Date(meeting.scheduledAt).toLocaleString()}
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <UsersRound className="size-3.5" />
                {attendance.length} attendee{attendance.length === 1 ? '' : 's'}
              </span>
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <Files className="size-3.5" />
                {files.length} shared file{files.length === 1 ? '' : 's'}
              </span>
            </div>
          </div>

          {canManage && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDialogOpen(true)}
              disabled={processing}
              className="shrink-0 border-slate-200/80 shadow-xs dark:border-zinc-800"
            >
              <RefreshCw className="size-3.5" />
              Re-analyze Recording
            </Button>
          )}
        </div>
      </header>

      {shouldPoll && (
        <section className="space-y-4">
          <div
            role="status"
            aria-live="polite"
            className="flex flex-col gap-4 rounded-xl border border-indigo-200/80 bg-indigo-50/70 p-5 shadow-xs sm:flex-row sm:items-center dark:border-indigo-900/70 dark:bg-indigo-950/30"
          >
            <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs">
              <Sparkles className="size-5 animate-pulse" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <LoaderCircle className="size-4 animate-spin text-indigo-600 dark:text-indigo-400" />
                <p className="text-sm font-semibold text-foreground">
                  AI is watching the meeting recording, analyzing screen shares, and mapping member actions...
                </p>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Polling every 3 seconds automatically. This report will populate as soon as Gemini finishes processing.
              </p>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3 rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
              <Skeleton className="h-5 w-48" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-11/12" />
              <Skeleton className="h-4 w-4/5" />
            </div>
            <div className="space-y-3 rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
              <Skeleton className="h-5 w-52" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          </div>
        </section>
      )}

      {artifact?.status === 'FAILED' && (
        <section
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/10 p-5 text-sm text-destructive"
        >
          Automatic AI analysis failed. Use &ldquo;Re-analyze Recording&rdquo; to retry with a recording URL or transcript notes.
        </section>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="border-slate-200/80 sm:max-w-xl dark:border-zinc-800">
          <form onSubmit={generateSummary} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Re-analyze Recording</DialogTitle>
              <DialogDescription>
                Provide a hosted video/audio recording URL (.webm, .mp4, .mp3, .wav) or paste meeting notes. New results replace this meeting&rsquo;s previous AI report.
              </DialogDescription>
            </DialogHeader>
            <label className="block space-y-2 text-sm font-medium">
              Recording URL (Video or Audio)
              <Input
                type="url"
                value={mediaUrl}
                onChange={(event) => setMediaUrl(event.target.value)}
                placeholder="https://res.cloudinary.com/.../meeting-recording.webm"
                disabled={processing}
              />
            </label>
            <div className="text-center text-xs text-muted-foreground">or</div>
            <label className="block space-y-2 text-sm font-medium">
              Transcript notes
              <Textarea
                rows={7}
                value={manualTranscript}
                onChange={(event) => setManualTranscript(event.target.value)}
                placeholder="Paste transcript text or meeting notes (at least 10 characters)"
                disabled={processing}
              />
            </label>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)} disabled={processing}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={processing}
                className="bg-indigo-600 text-white hover:bg-indigo-700"
              >
                {processing && <LoaderCircle className="size-4 animate-spin" />}
                {processing ? 'Starting…' : 'Run AI Analysis'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Tabs defaultValue="report">
        <TabsList className="h-auto w-full flex-wrap justify-start bg-muted/60 p-1">
          <TabsTrigger value="report">Executive Report</TabsTrigger>
          <TabsTrigger value="visuals" className="tabular-nums">
            Visual Highlights ({visualInsights.length})
          </TabsTrigger>
          <TabsTrigger value="members" className="tabular-nums">
            Member Matrix ({memberMatrix.length})
          </TabsTrigger>
          <TabsTrigger value="transcript">Multimodal Transcript</TabsTrigger>
          <TabsTrigger value="files" className="tabular-nums">
            Shared Files ({files.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="report" className="mt-5 space-y-6">
          {!artifact && !shouldPoll ? (
            <section className="rounded-xl border border-dashed border-slate-200/80 bg-card p-10 text-center shadow-xs dark:border-zinc-800">
              <Sparkles className="mx-auto size-8 text-muted-foreground" />
              <p className="mt-3 font-semibold">No AI report yet</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Upload a meeting recording or paste transcript notes using &ldquo;Re-analyze Recording&rdquo; above.
              </p>
            </section>
          ) : artifact?.status === 'COMPLETED' ? (
            <>
              <section className="rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
                <div className="flex items-center gap-2">
                  <span className="flex size-7 items-center justify-center rounded-lg bg-indigo-600/10 text-indigo-600 dark:text-indigo-400">
                    <Sparkles className="size-4" />
                  </span>
                  <h2 className="text-lg font-semibold">Executive Summary</h2>
                </div>
                <div className="mt-4 whitespace-pre-wrap text-sm leading-7 text-foreground/90">
                  {artifact.summaryMd || 'Summary unavailable.'}
                </div>
              </section>

              <section className="rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
                <div className="flex items-center gap-2">
                  <span className="flex size-7 items-center justify-center rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400">
                    <MonitorPlay className="size-4" />
                  </span>
                  <h2 className="text-lg font-semibold">Screen-Share &amp; Visual Highlights</h2>
                </div>
                {visualInsights.length === 0 ? (
                  <p className="mt-3 text-sm text-muted-foreground">
                    No visual or screen-share highlights were recorded.
                  </p>
                ) : (
                  <ol className="mt-4 space-y-3 border-l border-slate-200/80 pl-5 dark:border-zinc-800">
                    {visualInsights.map((insight, index) => (
                      <li key={`${insight.timestamp}-${index}`} className="relative rounded-xl border border-slate-200/80 bg-muted/20 p-4 dark:border-zinc-800">
                        <span
                          aria-hidden="true"
                          className="absolute -left-[25px] top-5 size-2.5 rounded-full bg-indigo-600 ring-4 ring-card"
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="secondary" className="tabular-nums font-mono text-xs">
                            {insight.timestamp}
                          </Badge>
                          <p className="font-semibold">{insight.topic}</p>
                        </div>
                        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                          {insight.visualDescription}
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              <section className="rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
                <div className="flex items-center gap-2">
                  <span className="flex size-7 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                    <UsersRound className="size-4" />
                  </span>
                  <h2 className="text-lg font-semibold">Member Contributions &amp; Attendance Matrix</h2>
                </div>
                {memberMatrix.length === 0 ? (
                  <p className="mt-3 text-sm text-muted-foreground">
                    No member activity or attendance records found.
                  </p>
                ) : (
                  <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200/80 dark:border-zinc-800">
                    <Table>
                      <TableHeader className="bg-muted/40">
                        <TableRow className="hover:bg-transparent">
                          <TableHead>Member</TableHead>
                          <TableHead>Presence &amp; Duration</TableHead>
                          <TableHead>Spoken Summary</TableHead>
                          <TableHead>Visual / Demo Actions</TableHead>
                          <TableHead className="text-right">Tasks</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {memberMatrix.map((row) => {
                          const durationPercent =
                            row.durationSeconds != null && maxAttendanceSeconds > 0
                              ? Math.min(100, Math.round((row.durationSeconds / maxAttendanceSeconds) * 100))
                              : 0;
                          return (
                            <TableRow key={row.key}>
                              <TableCell className="align-top">
                                <div className="flex items-center gap-2.5">
                                  <Avatar className="size-8 border border-slate-200/80 dark:border-zinc-800">
                                    {row.avatarUrl && <AvatarImage src={row.avatarUrl} alt="" />}
                                    <AvatarFallback className="bg-indigo-600/10 text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                                      {getInitials(row.name)}
                                    </AvatarFallback>
                                  </Avatar>
                                  <div>
                                    <div className="font-semibold">{row.name}</div>
                                    {row.telegramUsername && (
                                      <div className="text-xs text-muted-foreground">
                                        @{row.telegramUsername}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </TableCell>
                              <TableCell className="min-w-44 align-top">
                                <div className="space-y-1.5">
                                  <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                                    <span className="font-medium">
                                      {formatDuration(row.durationSeconds)}
                                    </span>
                                    <span className="text-muted-foreground">
                                      {row.joinedAt
                                        ? `${new Date(row.joinedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${
                                            row.leftAt
                                              ? `–${new Date(row.leftAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                                              : '–end'
                                          }`
                                        : 'In recording'}
                                    </span>
                                  </div>
                                  {row.durationSeconds != null && (
                                    <Progress value={durationPercent} />
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className="min-w-52 align-top text-sm text-muted-foreground">
                                {row.spokenSummary || '—'}
                              </TableCell>
                              <TableCell className="min-w-52 align-top text-sm text-muted-foreground">
                                {row.visualOrDemoActions || '—'}
                              </TableCell>
                              <TableCell className="align-top text-right">
                                <Badge variant="secondary" className="tabular-nums">
                                  {row.assignedTasksCount}
                                </Badge>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </section>

              <section className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="size-4 text-indigo-600 dark:text-indigo-400" />
                    <h2 className="text-lg font-semibold">Key Decisions</h2>
                  </div>
                  {decisions.length === 0 ? (
                    <p className="mt-3 text-sm text-muted-foreground">No decisions extracted.</p>
                  ) : (
                    <ul className="mt-4 space-y-3">
                      {decisions.map((decision, index) => (
                        <li
                          key={`${decision.title}-${index}`}
                          className="rounded-lg border border-slate-200/80 bg-muted/20 p-3.5 dark:border-zinc-800"
                        >
                          <p className="font-semibold">{decision.title}</p>
                          <p className="mt-1 text-sm text-muted-foreground">{decision.rationale}</p>
                        </li>
                      ))}
                    </ul>
                  )}

                  {carriedOverUpdates.length > 0 && (
                    <div className="mt-6 border-t border-slate-200/80 pt-4 dark:border-zinc-800">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Series Follow-ups
                      </h3>
                      <ul className="mt-3 space-y-2 text-sm">
                        {carriedOverUpdates.map((update, index) => (
                          <li key={`${update.title}-${index}`}>
                            <span className="font-medium">{update.title}:</span>{' '}
                            <span className="text-muted-foreground">{update.statusNote}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-lg font-semibold">Action Items</h2>
                    <Link
                      to="/tasks"
                      className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      Open Tasks Board
                    </Link>
                  </div>
                  {tasks.length === 0 ? (
                    <p className="mt-3 text-sm text-muted-foreground">No action items extracted.</p>
                  ) : (
                    <ul className="mt-4 space-y-2.5">
                      {tasks.map((task) => (
                        <li key={task.id}>
                          <Link
                            to="/tasks"
                            className="block rounded-lg border border-slate-200/80 p-3.5 transition-colors hover:bg-muted/50 dark:border-zinc-800"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="font-medium">{task.title}</p>
                              <Badge variant="secondary">{task.status}</Badge>
                            </div>
                            <p className="mt-1.5 text-xs tabular-nums text-muted-foreground">
                              {task.assigneeName ?? 'Unassigned'}
                              {task.description ? ` · ${task.description}` : ''}
                              {task.dueAt ? ` · Due ${new Date(task.dueAt).toLocaleDateString()}` : ''}
                            </p>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>

              <section className="rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-2">
                    <FileText className="size-4 text-indigo-600 dark:text-indigo-400" />
                    <h2 className="text-lg font-semibold">Timestamped Multimodal Transcript</h2>
                  </div>
                  <div className="relative w-full sm:max-w-xs">
                    <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
                    <Input
                      value={transcriptQuery}
                      onChange={(event) => setTranscriptQuery(event.target.value)}
                      placeholder="Filter transcript"
                      className="pl-8"
                    />
                  </div>
                </div>
                <ScrollArea className="mt-4 h-[420px] rounded-xl border border-slate-200/80 bg-muted/25 p-4 dark:border-zinc-800">
                  <pre className="whitespace-pre-wrap font-sans text-sm leading-7 text-foreground/90">
                    {transcriptLines || 'No transcript available.'}
                  </pre>
                </ScrollArea>
              </section>
            </>
          ) : null}

          <section className="rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
            <h2 className="font-semibold">Search past meetings</h2>
            <form onSubmit={searchPastMeetings} className="mt-3 flex gap-2">
              <Input
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Search decisions, topics, or notes"
                minLength={2}
              />
              <Button type="submit" variant="outline" disabled={searching || !searchQuery.trim()}>
                {searching ? <LoaderCircle className="size-4 animate-spin" /> : <Search className="size-4" />}
                Search
              </Button>
            </form>
            {searchResults.length > 0 && (
              <ul className="mt-3 space-y-2">
                {searchResults.map((result) => (
                  <li key={result.meetingId}>
                    <Link
                      to={`/meetings/${result.meetingId}/summary`}
                      className="block rounded-lg border border-slate-200/80 p-3 transition-colors hover:bg-muted/50 dark:border-zinc-800"
                    >
                      <p className="font-medium">{result.title}</p>
                      <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                        {new Date(result.scheduledAt).toLocaleDateString()}
                      </p>
                      {result.snippet && (
                        <p className="mt-2 text-sm text-muted-foreground">{result.snippet}</p>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {searchResults.length === 0 && searchQuery && !searching && (
              <p className="mt-3 text-sm text-muted-foreground">No matching meetings.</p>
            )}
          </section>
        </TabsContent>

        <TabsContent value="visuals" className="mt-4">
          <section className="rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
            <h2 className="font-semibold">Visual &amp; Screen-Share Highlights</h2>
            {visualInsights.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">No visual highlights recorded.</p>
            ) : (
              <ul className="mt-4 space-y-3">
                {visualInsights.map((insight, index) => (
                  <li
                    key={`${insight.timestamp}-${index}`}
                    className="rounded-xl border border-slate-200/80 p-4 dark:border-zinc-800"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary" className="tabular-nums font-mono">
                        {insight.timestamp}
                      </Badge>
                      <p className="font-semibold">{insight.topic}</p>
                    </div>
                    <p className="mt-2 text-sm text-muted-foreground">{insight.visualDescription}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </TabsContent>

        <TabsContent value="members" className="mt-4">
          <section className="rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
            <h2 className="font-semibold">Per-Member Activity &amp; Attendance</h2>
            {memberMatrix.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">No attendance or contribution records.</p>
            ) : (
              <ul className="mt-4 divide-y divide-slate-200/80 dark:divide-zinc-800">
                {memberMatrix.map((row) => (
                  <li key={row.key} className="space-y-2 py-4 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">{row.name}</span>
                      <span className="inline-flex items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
                        <Clock3 className="size-3.5" />
                        {row.joinedAt
                          ? `${new Date(row.joinedAt).toLocaleTimeString()}${
                              row.leftAt ? ` – ${new Date(row.leftAt).toLocaleTimeString()}` : ' · Active'
                            } · ${formatDuration(row.durationSeconds)}`
                          : 'Identified in recording'}
                      </span>
                    </div>
                    {row.spokenSummary && (
                      <p className="text-muted-foreground">
                        <span className="font-medium text-foreground">Spoken: </span>
                        {row.spokenSummary}
                      </p>
                    )}
                    {row.visualOrDemoActions && (
                      <p className="text-muted-foreground">
                        <span className="font-medium text-foreground">Screen / Demo: </span>
                        {row.visualOrDemoActions}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </TabsContent>

        <TabsContent value="transcript" className="mt-4 space-y-4">
          <section className="rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
            <div className="relative max-w-md">
              <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input
                value={transcriptQuery}
                onChange={(event) => setTranscriptQuery(event.target.value)}
                placeholder="Search this transcript"
                className="pl-8"
              />
            </div>
            {speakerSegments.length > 0 ? (
              <ScrollArea className="mt-4 h-[60vh]">
                <ol className="space-y-3 pr-4">
                  {speakerSegments
                    .filter((segment) =>
                      !transcriptQuery ||
                      segment.text.toLowerCase().includes(transcriptQuery.toLowerCase()),
                    )
                    .map((segment, index) => (
                      <li key={`${segment.start}-${index}`} className="flex gap-3 text-sm">
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          {Math.floor(segment.start / 60)}:{String(Math.floor(segment.start % 60)).padStart(2, '0')}
                        </span>
                        <span>{segment.speakerId ? `${segment.speakerId}: ` : ''}{segment.text}</span>
                      </li>
                    ))}
                </ol>
              </ScrollArea>
            ) : (
              <ScrollArea className="mt-4 h-[60vh]">
                <pre className="whitespace-pre-wrap pr-4 font-sans text-sm leading-7 text-muted-foreground">
                  {transcriptLines || 'No transcript available.'}
                </pre>
              </ScrollArea>
            )}
          </section>
        </TabsContent>

        <TabsContent value="files" className="mt-4">
          <section className="rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
            <h2 className="font-semibold">Shared files &amp; recordings</h2>
            {files.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">No shared files.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {files.map((file) => (
                  <li key={file.id}>
                    <a
                      href={file.fileUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="block rounded-xl border border-slate-200/80 p-3.5 text-sm font-medium transition-colors hover:bg-muted/50 dark:border-zinc-800"
                    >
                      {file.fileName}
                      <span className="mt-1 block text-xs font-normal tabular-nums text-muted-foreground">
                        {file.uploaderName ? `Shared by ${file.uploaderName} · ` : ''}
                        {new Date(file.createdAt).toLocaleDateString()}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </TabsContent>
      </Tabs>
    </div>
  );
}
