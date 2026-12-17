import { useCallback, useEffect, useState } from 'react';
import { useGetIdentity, useList } from '@refinedev/core';
import {
  Ban,
  CalendarDays,
  CheckCircle2,
  LoaderCircle,
  MessagesSquare,
  Save,
  Shield,
  Sparkles,
  UsersRound,
} from 'lucide-react';
import { toast } from 'sonner';
import { Avatar, AvatarFallback } from '../../components/ui/avatar';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Progress } from '../../components/ui/progress';
import { Skeleton } from '../../components/ui/skeleton';
import { Switch } from '../../components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import {
  apiClient,
  type AdminGroupRecord,
  type AdminOverview,
  type AdminUserRecord,
  type AuthIdentity,
} from '../../types/api.types';

function errorMessage(error: unknown, fallback: string): string {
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

function getInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

export function AdminDashboardPage() {
  const { data: identity } = useGetIdentity<AuthIdentity>();
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [quotaDrafts, setQuotaDrafts] = useState<Record<string, string>>({});
  const [savingGroupIds, setSavingGroupIds] = useState<Record<string, boolean>>({});
  const [savingUserIds, setSavingUserIds] = useState<Record<string, boolean>>({});

  const {
    data: groupsData,
    isLoading: loadingGroups,
    refetch: refetchGroups,
  } = useList<AdminGroupRecord>({
    resource: 'adminGroups',
    successNotification: false,
    errorNotification: false,
  });

  const {
    data: usersData,
    isLoading: loadingUsers,
    refetch: refetchUsers,
  } = useList<AdminUserRecord>({
    resource: 'adminUsers',
    successNotification: false,
    errorNotification: false,
  });

  const groups = groupsData?.data ?? [];
  const platformUsers = usersData?.data ?? [];

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const response = await apiClient.get<AdminOverview>('/api/admin/overview');
      setOverview(response.data);
    } catch (error) {
      toast.error(errorMessage(error, 'Could not load admin overview.'));
    } finally {
      setLoadingOverview(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    setQuotaDrafts((prev) => {
      const next: Record<string, string> = {};
      for (const group of groups) {
        next[group.id] = prev[group.id] ?? String(group.monthlyAiQuotaMinutes);
      }
      return next;
    });
  }, [groups]);

  async function toggleGroupSuspended(group: AdminGroupRecord, isSuspended: boolean) {
    setSavingGroupIds((prev) => ({ ...prev, [group.id]: true }));
    try {
      await apiClient.patch(`/api/admin/groups/${encodeURIComponent(group.id)}`, {
        isSuspended,
      });
      toast.success(
        isSuspended
          ? `"${group.title}" suspended.`
          : `"${group.title}" restored.`,
      );
      await Promise.all([refetchGroups(), loadOverview()]);
    } catch (error) {
      toast.error(errorMessage(error, 'Could not update workspace suspension.'));
    } finally {
      setSavingGroupIds((prev) => ({ ...prev, [group.id]: false }));
    }
  }

  async function saveGroupQuota(group: AdminGroupRecord) {
    const raw = quotaDrafts[group.id] ?? String(group.monthlyAiQuotaMinutes);
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0) {
      toast.error('Monthly AI quota must be a whole number (0 or higher).');
      return;
    }

    setSavingGroupIds((prev) => ({ ...prev, [group.id]: true }));
    try {
      await apiClient.patch(`/api/admin/groups/${encodeURIComponent(group.id)}`, {
        monthlyAiQuotaMinutes: parsed,
      });
      toast.success(`AI quota updated for "${group.title}".`);
      await Promise.all([refetchGroups(), loadOverview()]);
    } catch (error) {
      toast.error(errorMessage(error, 'Could not update AI quota.'));
    } finally {
      setSavingGroupIds((prev) => ({ ...prev, [group.id]: false }));
    }
  }

  async function toggleUserBan(user: AdminUserRecord, isBanned: boolean) {
    if (user.id === identity?.user.id) {
      toast.error('You cannot ban your own account.');
      return;
    }

    setSavingUserIds((prev) => ({ ...prev, [user.id]: true }));
    try {
      await apiClient.patch(`/api/admin/users/${encodeURIComponent(user.id)}/ban`, {
        isBanned,
      });
      toast.success(
        isBanned
          ? `${user.displayName} has been banned.`
          : `${user.displayName} has been unbanned.`,
      );
      await Promise.all([refetchUsers(), loadOverview()]);
    } catch (error) {
      toast.error(errorMessage(error, 'Could not update user ban status.'));
    } finally {
      setSavingUserIds((prev) => ({ ...prev, [user.id]: false }));
    }
  }

  const statCards = [
    {
      label: 'Total Users',
      value: overview?.totalUsers ?? 0,
      hint: 'Registered Telegram accounts',
      icon: UsersRound,
      accent: 'bg-indigo-600/10 text-indigo-600 dark:text-indigo-400',
    },
    {
      label: 'Connected Workspaces',
      value: overview?.totalGroups ?? 0,
      hint: 'Linked Telegram groups',
      icon: MessagesSquare,
      accent: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
    },
    {
      label: 'Total Meetings',
      value: overview?.totalMeetings ?? 0,
      hint: 'Scheduled, live & ended sessions',
      icon: CalendarDays,
      accent: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    },
    {
      label: 'Total AI Minutes Used',
      value: overview?.totalAiMinutesUsed ?? 0,
      hint: 'Multimodal Gemini processing',
      icon: Sparkles,
      accent: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
    },
  ];

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
            Platform Governance
          </p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">System Admin Console</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Monitor platform usage, adjust workspace AI quotas, suspend groups, and manage user access.
          </p>
        </div>
        <Badge
          variant="outline"
          className="w-fit gap-1.5 border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/60 dark:text-amber-300"
        >
          <Shield className="size-3.5" />
          SYSTEM ADMIN
        </Badge>
      </header>

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {statCards.map(({ label, value, hint, icon: Icon, accent }) => (
          <div
            key={label}
            className="rounded-xl border border-slate-200/80 bg-card p-5 shadow-xs dark:border-zinc-800"
          >
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-muted-foreground">{label}</p>
              <span className={`flex size-8 items-center justify-center rounded-lg ${accent}`}>
                <Icon className="size-4" />
              </span>
            </div>
            {loadingOverview ? (
              <Skeleton className="mt-4 h-8 w-20" />
            ) : (
              <p className="mt-3 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
            )}
            <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
          </div>
        ))}
      </section>

      <Tabs defaultValue="workspaces">
        <TabsList className="bg-muted/60 p-1">
          <TabsTrigger value="workspaces" className="tabular-nums">
            Connected Workspaces ({groups.length})
          </TabsTrigger>
          <TabsTrigger value="users" className="tabular-nums">
            Platform Users ({platformUsers.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="workspaces" className="mt-4">
          {loadingGroups ? (
            <div className="space-y-3 rounded-xl border border-slate-200/80 bg-card p-5 shadow-xs dark:border-zinc-800">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-card shadow-xs dark:border-zinc-800">
              <Table>
                <TableHeader className="bg-muted/40">
                  <TableRow className="hover:bg-transparent">
                    <TableHead>Workspace</TableHead>
                    <TableHead>Owner</TableHead>
                    <TableHead>Members</TableHead>
                    <TableHead>AI Usage &amp; Quota (min)</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Suspend</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {groups.map((group) => {
                    const busy = Boolean(savingGroupIds[group.id]);
                    const quotaPercent =
                      group.monthlyAiQuotaMinutes > 0
                        ? Math.min(
                            100,
                            Math.round((group.usedAiMinutes / group.monthlyAiQuotaMinutes) * 100),
                          )
                        : 0;
                    return (
                      <TableRow key={group.id} className="hover:bg-muted/30">
                        <TableCell className="min-w-48 py-4">
                          <p className="font-semibold text-foreground">{group.title}</p>
                          <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                            TG ID: {group.telegramGroupId} · {group.retentionDays}d retention
                          </p>
                        </TableCell>

                        <TableCell className="py-4">
                          {group.ownerDisplayName ? (
                            <div>
                              <p className="text-sm font-medium">{group.ownerDisplayName}</p>
                              <p className="text-xs text-muted-foreground">
                                {group.ownerTelegramUsername
                                  ? `@${group.ownerTelegramUsername}`
                                  : 'No handle'}
                              </p>
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">Unassigned</span>
                          )}
                        </TableCell>

                        <TableCell className="py-4 tabular-nums font-medium">
                          {group.memberCount}
                        </TableCell>

                        <TableCell className="min-w-60 py-4">
                          <div className="space-y-2">
                            <div className="flex items-center gap-2">
                              <Input
                                type="number"
                                min={0}
                                step={1}
                                aria-label={`Monthly AI quota for ${group.title}`}
                                value={quotaDrafts[group.id] ?? String(group.monthlyAiQuotaMinutes)}
                                onChange={(event) =>
                                  setQuotaDrafts((prev) => ({
                                    ...prev,
                                    [group.id]: event.target.value,
                                  }))
                                }
                                disabled={busy}
                                className="h-8 w-24 tabular-nums text-xs"
                              />
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => void saveGroupQuota(group)}
                                className="h-8"
                              >
                                {busy ? (
                                  <LoaderCircle className="size-3.5 animate-spin" />
                                ) : (
                                  <Save className="size-3.5" />
                                )}
                                Save
                              </Button>
                            </div>
                            <div className="space-y-1">
                              <p className="text-[11px] tabular-nums text-muted-foreground">
                                Used: {group.usedAiMinutes} min
                                {group.monthlyAiQuotaMinutes > 0
                                  ? ` / ${group.monthlyAiQuotaMinutes} min`
                                  : ' (unlimited quota)'}
                              </p>
                              {group.monthlyAiQuotaMinutes > 0 && (
                                <Progress value={quotaPercent} />
                              )}
                            </div>
                          </div>
                        </TableCell>

                        <TableCell className="py-4">
                          <Badge
                            variant="outline"
                            className={
                              group.isSuspended
                                ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/60 dark:text-rose-300'
                                : 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/60 dark:text-emerald-300'
                            }
                          >
                            {group.isSuspended ? 'Suspended' : 'Active'}
                          </Badge>
                        </TableCell>

                        <TableCell className="py-4 text-right">
                          <div className="inline-flex items-center justify-end">
                            <Switch
                              checked={group.isSuspended}
                              disabled={busy}
                              aria-label={`Suspend ${group.title}`}
                              onCheckedChange={(checked) =>
                                void toggleGroupSuspended(group, checked)
                              }
                            />
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {groups.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={6} className="h-24 text-center text-sm text-muted-foreground">
                        No Telegram workspaces connected yet.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="users" className="mt-4">
          {loadingUsers ? (
            <div className="space-y-3 rounded-xl border border-slate-200/80 bg-card p-5 shadow-xs dark:border-zinc-800">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-card shadow-xs dark:border-zinc-800">
              <Table>
                <TableHeader className="bg-muted/40">
                  <TableRow className="hover:bg-transparent">
                    <TableHead>User</TableHead>
                    <TableHead>Telegram</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Joined</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {platformUsers.map((user) => {
                    const isSelf = user.id === identity?.user.id;
                    const busy = Boolean(savingUserIds[user.id]);
                    return (
                      <TableRow key={user.id} className="hover:bg-muted/30">
                        <TableCell className="py-3.5">
                          <div className="flex items-center gap-2.5">
                            <Avatar className="size-8 border border-slate-200/80 dark:border-zinc-800">
                              <AvatarFallback className="bg-indigo-600/10 text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                                {getInitials(user.displayName)}
                              </AvatarFallback>
                            </Avatar>
                            <div>
                              <p className="font-medium text-foreground">
                                {user.displayName}
                                {isSelf && (
                                  <span className="ml-1.5 text-xs text-muted-foreground">(You)</span>
                                )}
                              </p>
                            </div>
                          </div>
                        </TableCell>

                        <TableCell className="py-3.5 text-xs text-muted-foreground">
                          <div>{user.telegramUsername ? `@${user.telegramUsername}` : '—'}</div>
                          {user.telegramUserId && (
                            <div className="tabular-nums">ID: {user.telegramUserId}</div>
                          )}
                        </TableCell>

                        <TableCell className="py-3.5">
                          {user.isSystemAdmin ? (
                            <Badge
                              variant="outline"
                              className="border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/60 dark:text-amber-300"
                            >
                              System Admin
                            </Badge>
                          ) : (
                            <Badge variant="secondary">User</Badge>
                          )}
                        </TableCell>

                        <TableCell className="py-3.5 text-xs tabular-nums text-muted-foreground">
                          {new Date(user.createdAt).toLocaleDateString()}
                        </TableCell>

                        <TableCell className="py-3.5">
                          <Badge
                            variant="outline"
                            className={
                              user.isBanned
                                ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/60 dark:text-rose-300'
                                : 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/60 dark:text-emerald-300'
                            }
                          >
                            {user.isBanned ? 'Banned' : 'Active'}
                          </Badge>
                        </TableCell>

                        <TableCell className="py-3.5 text-right">
                          <Button
                            type="button"
                            size="sm"
                            variant={user.isBanned ? 'outline' : 'destructive'}
                            disabled={busy || isSelf}
                            onClick={() => void toggleUserBan(user, !user.isBanned)}
                          >
                            {busy ? (
                              <LoaderCircle className="size-3.5 animate-spin" />
                            ) : user.isBanned ? (
                              <CheckCircle2 className="size-3.5" />
                            ) : (
                              <Ban className="size-3.5" />
                            )}
                            {user.isBanned ? 'Unban' : 'Ban'}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {platformUsers.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={6} className="h-24 text-center text-sm text-muted-foreground">
                        No users found.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

