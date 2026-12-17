import { useMemo, useState } from 'react';
import { useList } from '@refinedev/core';
import {
  CalendarPlus,
  Clock3,
  Link2,
  RefreshCw,
  ScrollText,
  Search,
  Settings2,
  ShieldAlert,
  Sparkles,
  Trash2,
  UserCog,
} from 'lucide-react';
import { useGroupContext } from '../../components/layout/GroupContext';
import { Avatar, AvatarFallback } from '../../components/ui/avatar';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Skeleton } from '../../components/ui/skeleton';
import type { AuditLogRecord } from '../../types/api.types';

const primaryActionFilters = [
  'ALL',
  'GROUP_LINKED',
  'ROLE_CHANGED',
  'MEETING_SCHEDULED',
  'AI_MEETING_PROCESSED',
  'GROUP_SETTINGS_UPDATED',
] as const;

type ActionFilter = (typeof primaryActionFilters)[number];

function formatActionLabel(action: string): string {
  return action.replaceAll('_', ' ');
}

function getActionMeta(action: string): {
  icon: typeof ScrollText;
  badgeClass: string;
} {
  switch (action) {
    case 'GROUP_LINKED':
      return {
        icon: Link2,
        badgeClass:
          'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/60 dark:text-emerald-300',
      };
    case 'ROLE_CHANGED':
      return {
        icon: UserCog,
        badgeClass:
          'border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-900/70 dark:bg-indigo-950/60 dark:text-indigo-300',
      };
    case 'MEETING_SCHEDULED':
      return {
        icon: CalendarPlus,
        badgeClass:
          'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/60 dark:text-sky-300',
      };
    case 'AI_MEETING_PROCESSED':
      return {
        icon: Sparkles,
        badgeClass:
          'border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900/70 dark:bg-violet-950/60 dark:text-violet-300',
      };
    case 'GROUP_SETTINGS_UPDATED':
    case 'ADMIN_GROUP_UPDATED':
      return {
        icon: Settings2,
        badgeClass:
          'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/60 dark:text-amber-300',
      };
    case 'RETENTION_PURGE':
    case 'FILE_DELETED':
    case 'MEETING_CANCELLED':
      return {
        icon: Trash2,
        badgeClass:
          'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/60 dark:text-rose-300',
      };
    default:
      return {
        icon: ShieldAlert,
        badgeClass:
          'border-slate-200/80 bg-slate-100/70 text-slate-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300',
      };
  }
}

function getInitials(name: string | null | undefined): string {
  if (!name) return 'SY';
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

export function AuditLogsPage() {
  const { selectedGroup, selectedGroupId } = useGroupContext();
  const [actionFilter, setActionFilter] = useState<ActionFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const {
    data,
    isLoading,
    isFetching,
    isError,
    error,
    refetch,
  } = useList<AuditLogRecord>({
    resource: 'auditLogs',
    meta: selectedGroupId ? { groupId: selectedGroupId } : undefined,
    queryOptions: { enabled: Boolean(selectedGroupId) },
    successNotification: false,
    errorNotification: false,
  });

  const logs = data?.data ?? [];

  const filteredLogs = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return logs.filter((entry) => {
      if (actionFilter !== 'ALL' && entry.action !== actionFilter) {
        return false;
      }
      if (!query) {
        return true;
      }
      const metadataString = entry.metadata ? JSON.stringify(entry.metadata).toLowerCase() : '';
      return (
        entry.action.toLowerCase().includes(query) ||
        (entry.actorDisplayName ?? '').toLowerCase().includes(query) ||
        (entry.actorTelegramUsername ?? '').toLowerCase().includes(query) ||
        metadataString.includes(query)
      );
    });
  }, [actionFilter, logs, searchQuery]);

  if (!selectedGroup) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200/80 bg-card p-12 text-center shadow-xs dark:border-zinc-800">
        <ScrollText className="mx-auto size-9 text-muted-foreground" />
        <h1 className="mt-3 font-semibold">No group selected</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Select a linked workspace from the sidebar to review its audit timeline.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
            Security &amp; Compliance Timeline
          </p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">Audit Logs</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Latest 100 security, role, meeting, and AI events for{' '}
            <span className="font-medium text-foreground">{selectedGroup.title}</span>.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isFetching}
          onClick={() => void refetch()}
          className="w-fit border-slate-200/80 shadow-xs dark:border-zinc-800"
        >
          <RefreshCw className={`size-3.5 ${isFetching ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </header>

      <div className="flex flex-col gap-3 rounded-xl border border-slate-200/80 bg-card p-4 shadow-xs dark:border-zinc-800">
        <div className="relative max-w-md">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Search by action, actor, or metadata…"
            className="pl-8"
          />
        </div>

        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by audit action">
          {primaryActionFilters.map((filterKey) => {
            const active = actionFilter === filterKey;
            return (
              <Button
                key={filterKey}
                type="button"
                size="sm"
                variant={active ? 'default' : 'outline'}
                aria-pressed={active}
                onClick={() => setActionFilter(filterKey)}
                className={`rounded-full text-xs ${
                  active
                    ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                    : 'border-slate-200/80 dark:border-zinc-800'
                }`}
              >
                {filterKey === 'ALL' ? 'All Actions' : formatActionLabel(filterKey)}
              </Button>
            );
          })}
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
      ) : isError ? (
        <div
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-sm text-destructive"
        >
          {error instanceof Error ? error.message : 'Could not load audit logs.'}
        </div>
      ) : filteredLogs.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200/80 bg-card p-12 text-center shadow-xs dark:border-zinc-800">
          <ScrollText className="mx-auto size-8 text-muted-foreground" />
          <p className="mt-3 font-semibold">No matching audit events</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Try clearing your search or selecting &ldquo;All Actions&rdquo;.
          </p>
        </div>
      ) : (
        <ol className="space-y-3 border-l border-slate-200/80 pl-5 dark:border-zinc-800">
          {filteredLogs.map((entry) => {
            const { icon: Icon, badgeClass } = getActionMeta(entry.action);
            const metadataEntries = entry.metadata ? Object.entries(entry.metadata) : [];
            const actorLabel = entry.actorDisplayName
              ? `${entry.actorDisplayName}${
                  entry.actorTelegramUsername ? ` (@${entry.actorTelegramUsername})` : ''
                }`
              : 'System Worker';

            return (
              <li
                key={entry.id}
                className="relative rounded-xl border border-slate-200/80 bg-card p-4 shadow-xs dark:border-zinc-800"
              >
                <span
                  aria-hidden="true"
                  className="absolute -left-[25px] top-5 size-2.5 rounded-full bg-indigo-600 ring-4 ring-background"
                />
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex items-start gap-3">
                    <Avatar className="mt-0.5 size-8 shrink-0 border border-slate-200/80 dark:border-zinc-800">
                      <AvatarFallback className="bg-indigo-600/10 text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                        {getInitials(entry.actorDisplayName)}
                      </AvatarFallback>
                    </Avatar>
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline" className={`gap-1 font-medium ${badgeClass}`}>
                          <Icon className="size-3" />
                          {formatActionLabel(entry.action)}
                        </Badge>
                        <span className="text-sm font-medium text-foreground">{actorLabel}</span>
                      </div>

                      {metadataEntries.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {metadataEntries.map(([key, value]) => (
                            <span
                              key={key}
                              className="inline-flex items-center rounded-md border border-slate-200/80 bg-muted/40 px-2 py-0.5 font-mono text-[11px] text-muted-foreground dark:border-zinc-800"
                            >
                              {key}: {typeof value === 'object' ? JSON.stringify(value) : String(value)}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <span className="inline-flex shrink-0 items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
                    <Clock3 className="size-3.5" />
                    {new Date(entry.createdAt).toLocaleString()}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

