import { useEffect, useMemo, useState } from 'react';
import { useGetIdentity, useList } from '@refinedev/core';
import { CalendarClock, CheckSquare, ExternalLink } from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { useGroupContext } from '../../components/layout/GroupContext';
import { Avatar, AvatarFallback } from '../../components/ui/avatar';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { Skeleton } from '../../components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { apiClient, type ActionItemRecord, type AuthIdentity } from '../../types/api.types';

type TaskFilter = 'ALL' | 'MINE' | 'OPEN' | 'IN_PROGRESS' | 'DONE';
type Priority = 'HIGH' | 'MEDIUM' | 'LOW';

const filters: Array<{ value: TaskFilter; label: string }> = [
  { value: 'ALL', label: 'All Tasks' },
  { value: 'MINE', label: 'Assigned to Me' },
  { value: 'OPEN', label: 'Open' },
  { value: 'IN_PROGRESS', label: 'In Progress' },
  { value: 'DONE', label: 'Done' },
];

const statuses: Array<ActionItemRecord['status']> = ['OPEN', 'IN_PROGRESS', 'DONE', 'UNRESOLVED'];

function extractPriority(description: string | null): {
  priority: Priority | null;
  detailText: string | null;
} {
  if (!description) {
    return { priority: null, detailText: null };
  }
  const match = description.match(/Priority:\s*(HIGH|MEDIUM|LOW)/i);
  const priority = match ? (match[1].toUpperCase() as Priority) : null;
  const cleaned = description
    .replace(/Priority:\s*(HIGH|MEDIUM|LOW)/gi, '')
    .trim();
  return { priority, detailText: cleaned || null };
}

function priorityBadgeClass(priority: Priority): string {
  if (priority === 'HIGH') {
    return 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/60 dark:text-rose-300';
  }
  if (priority === 'MEDIUM') {
    return 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/60 dark:text-amber-300';
  }
  return 'border-slate-200/80 bg-slate-100/70 text-slate-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400';
}

function getInitials(name: string | null | undefined): string {
  if (!name) return '?';
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

export function TasksBoardPage() {
  const { selectedGroupId, selectedGroup } = useGroupContext();
  const { data: identity } = useGetIdentity<AuthIdentity>();
  const [filter, setFilter] = useState<TaskFilter>('ALL');
  const [tasks, setTasks] = useState<ActionItemRecord[]>([]);
  const [updatingTaskIds, setUpdatingTaskIds] = useState<string[]>([]);
  const {
    data,
    isLoading,
    isError,
    error,
    refetch,
  } = useList<ActionItemRecord>({
    resource: 'tasks',
    meta: selectedGroupId ? { groupId: selectedGroupId } : undefined,
    queryOptions: { enabled: Boolean(selectedGroupId) },
    successNotification: false,
    errorNotification: false,
  });

  useEffect(() => {
    setTasks(data?.data ?? []);
  }, [data?.data]);

  const counts = useMemo<Record<TaskFilter, number>>(() => ({
    ALL: tasks.length,
    MINE: tasks.filter((task) => task.assigneeId === identity?.user.id).length,
    OPEN: tasks.filter((task) => task.status === 'OPEN').length,
    IN_PROGRESS: tasks.filter((task) => task.status === 'IN_PROGRESS').length,
    DONE: tasks.filter((task) => task.status === 'DONE').length,
  }), [identity?.user.id, tasks]);

  const visibleTasks = useMemo(() => {
    switch (filter) {
      case 'MINE':
        return tasks.filter((task) => task.assigneeId === identity?.user.id);
      case 'OPEN':
        return tasks.filter((task) => task.status === 'OPEN');
      case 'IN_PROGRESS':
        return tasks.filter((task) => task.status === 'IN_PROGRESS');
      case 'DONE':
        return tasks.filter((task) => task.status === 'DONE');
      default:
        return tasks;
    }
  }, [filter, identity?.user.id, tasks]);

  async function updateStatus(task: ActionItemRecord, status: ActionItemRecord['status']) {
    const previousTasks = tasks;
    setTasks((current) =>
      current.map((item) => item.id === task.id ? { ...item, status } : item),
    );
    setUpdatingTaskIds((current) => [...current, task.id]);
    try {
      await apiClient.patch(`/api/tasks/${encodeURIComponent(task.id)}`, { status });
      toast.success('Task updated.');
      await refetch();
    } catch (updateError) {
      setTasks(previousTasks);
      toast.error(
        updateError instanceof Error ? updateError.message : 'Could not update task.',
      );
    } finally {
      setUpdatingTaskIds((current) => current.filter((id) => id !== task.id));
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
            Action Items &amp; Follow-ups
          </p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">Action items</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {selectedGroup
              ? `Tasks extracted from ${selectedGroup.title} meetings.`
              : 'Select a workspace to manage team tasks.'}
          </p>
        </div>
      </header>

      <div
        role="group"
        aria-label="Filter tasks"
        className="inline-flex flex-wrap gap-1 rounded-xl border border-slate-200/80 bg-muted/40 p-1 shadow-xs dark:border-zinc-800"
      >
        {filters.map((item) => {
          const active = filter === item.value;
          return (
            <Button
              key={item.value}
              type="button"
              size="sm"
              variant={active ? 'default' : 'ghost'}
              aria-pressed={active}
              onClick={() => setFilter(item.value)}
              className={`gap-1.5 rounded-lg ${
                active
                  ? 'bg-indigo-600 text-white shadow-xs hover:bg-indigo-700'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <span>{item.label}</span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                  active ? 'bg-white/20 text-white' : 'bg-background text-muted-foreground'
                }`}
              >
                {counts[item.value]}
              </span>
            </Button>
          );
        })}
      </div>

      {!selectedGroupId ? (
        <div className="rounded-xl border border-dashed border-slate-200/80 bg-card p-12 text-center shadow-xs dark:border-zinc-800">
          <CheckSquare className="mx-auto size-9 text-muted-foreground" />
          <p className="mt-3 font-semibold">Select a group</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Choose a linked Telegram workspace from the sidebar to view action items.
          </p>
        </div>
      ) : isLoading ? (
        <div className="space-y-3 rounded-xl border border-slate-200/80 bg-card p-5 shadow-xs dark:border-zinc-800">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : isError ? (
        <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-sm text-destructive">
          {error instanceof Error ? error.message : 'Could not load tasks.'}
        </p>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-card shadow-xs dark:border-zinc-800">
          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                <TableHead>Task</TableHead>
                <TableHead>Priority</TableHead>
                <TableHead>Meeting</TableHead>
                <TableHead>Assignee</TableHead>
                <TableHead>Due date</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleTasks.map((task) => {
                const { priority, detailText } = extractPriority(task.description);
                const isOverdue =
                  task.dueAt !== null &&
                  task.status !== 'DONE' &&
                  new Date(task.dueAt).getTime() < Date.now();
                return (
                  <TableRow key={task.id} className="hover:bg-muted/30">
                    <TableCell className="min-w-60 py-3.5">
                      <p className="font-medium text-foreground">{task.title}</p>
                      {detailText && (
                        <p className="mt-1 text-xs text-muted-foreground">{detailText}</p>
                      )}
                    </TableCell>
                    <TableCell className="py-3.5">
                      {priority ? (
                        <Badge variant="outline" className={`font-medium ${priorityBadgeClass(priority)}`}>
                          {priority}
                        </Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="py-3.5">
                      {task.meetingId ? (
                        <Link
                          to={`/meetings/${task.meetingId}/summary`}
                          className="inline-flex items-center gap-1 text-sm font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                        >
                          <span className="max-w-44 truncate">{task.meetingTitle ?? 'View meeting'}</span>
                          <ExternalLink className="size-3 shrink-0" />
                        </Link>
                      ) : '—'}
                    </TableCell>
                    <TableCell className="py-3.5">
                      <div className="flex items-center gap-2">
                        <Avatar className="size-6 border border-slate-200/80 dark:border-zinc-800">
                          <AvatarFallback className="bg-indigo-600/10 text-[10px] font-semibold text-indigo-600 dark:text-indigo-400">
                            {getInitials(task.assigneeName)}
                          </AvatarFallback>
                        </Avatar>
                        <span className="text-sm">
                          {task.assigneeName ?? 'Unassigned'}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="py-3.5">
                      {task.dueAt ? (
                        <span
                          className={`inline-flex items-center gap-1.5 text-xs font-medium tabular-nums ${
                            isOverdue ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'
                          }`}
                        >
                          <CalendarClock className="size-3.5" />
                          {new Date(task.dueAt).toLocaleDateString()}
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="py-3.5">
                      <Select
                        value={task.status}
                        disabled={updatingTaskIds.includes(task.id)}
                        onValueChange={(value) => {
                          if (value && statuses.includes(value as ActionItemRecord['status'])) {
                            void updateStatus(task, value as ActionItemRecord['status']);
                          }
                        }}
                      >
                        <SelectTrigger className="h-8 w-36 border-slate-200/80 text-xs font-medium dark:border-zinc-800">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {statuses.map((status) => (
                            <SelectItem key={status} value={status}>
                              {status.replace('_', ' ')}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                  </TableRow>
                );
              })}
              {visibleTasks.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="h-28 text-center text-sm text-muted-foreground">
                    No tasks match this filter.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
