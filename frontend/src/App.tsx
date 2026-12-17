import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  Authenticated,
  CanAccess,
  Refine,
  useGetIdentity,
  useList,
} from '@refinedev/core';
import routerBindings from '@refinedev/react-router-v6';
import {
  BrowserRouter,
  Link,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import {
  ArrowUpRight,
  CalendarDays,
  CheckCheck,
  MessagesSquare,
  Sparkles,
  UsersRound,
} from 'lucide-react';
import { Navbar } from './components/layout/Navbar';
import { GroupProvider, useGroupContext } from './components/layout/GroupContext';
import { Sidebar } from './components/layout/Sidebar';
import { Button } from './components/ui/button';
import { Toaster } from './components/ui/sonner';
import { TooltipProvider } from './components/ui/tooltip';
import { LoginPage } from './features/auth/LoginPage';
import { AdminDashboardPage } from './features/admin-console/AdminDashboardPage';
import { AuditLogsPage } from './features/group-settings/AuditLogsPage';
import { GroupSettingsPage } from './features/group-settings/GroupSettingsPage';
import { MeetingsListPage } from './features/meeting-hub/MeetingsListPage';
import { MeetingSummaryPage } from './features/ai-workspace/MeetingSummaryPage';
import { TasksBoardPage } from './features/my-tasks/TasksBoardPage';
import { accessControlProvider } from './providers/accessControl';
import { authProvider } from './providers/authProvider';
import { dataProvider } from './providers/dataProvider';
import { savePostLoginRedirect } from './providers/loginRedirect';
import {
  AUTH_TOKEN_KEY,
  apiClient,
  clearAuthStorage,
  saveIdentity,
  type ActionItemRecord,
  type AuthResponse,
  type AuthIdentity,
  type MeetingRecord,
} from './types/api.types';

const LiveMeetingPage = lazy(() =>
  import('./features/meeting-hub/LiveMeetingPage').then((module) => ({
    default: module.LiveMeetingPage,
  })),
);

function WorkspaceLayout() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  return (
    <div className="min-h-screen bg-background md:flex">
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((prev) => !prev)}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <Navbar onOpenMobileNav={() => setMobileNavOpen(true)} />
        <main className="flex-1 px-4 py-6 md:px-8 md:py-8">
          <div className="mx-auto w-full max-w-6xl">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}

function DashboardPage() {
  const { data } = useGetIdentity<AuthIdentity>();
  const { selectedGroup, selectedGroupId, groups } = useGroupContext();
  const { data: meetingsData } = useList<MeetingRecord>({
    resource: 'meetings',
    meta: selectedGroupId ? { groupId: selectedGroupId } : undefined,
    queryOptions: { enabled: Boolean(selectedGroupId) },
    successNotification: false,
    errorNotification: false,
  });
  const { data: tasksData } = useList<ActionItemRecord>({
    resource: 'tasks',
    meta: selectedGroupId ? { groupId: selectedGroupId } : undefined,
    queryOptions: { enabled: Boolean(selectedGroupId) },
    successNotification: false,
    errorNotification: false,
  });

  const meetings = meetingsData?.data ?? [];
  const tasks = tasksData?.data ?? [];
  const upcomingOrLiveCount = meetings.filter(
    (meeting) => meeting.status === 'SCHEDULED' || meeting.status === 'LIVE',
  ).length;
  const completedReportsCount = meetings.filter(
    (meeting) => meeting.status === 'ENDED',
  ).length;
  const openTasksCount = tasks.filter((task) => task.status !== 'DONE').length;

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
            Workspace overview
          </p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">
            Welcome back, {data?.user.displayName.split(' ')[0] ?? 'there'}
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {selectedGroup
              ? `Viewing ${selectedGroup.title} — meetings, multimodal AI reports, and follow-ups.`
              : 'Select a linked Telegram group from the sidebar to explore your workspace.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            to="/meetings"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200/80 bg-card px-3.5 text-sm font-medium shadow-xs transition-colors hover:bg-muted/60 dark:border-zinc-800"
          >
            Open Meetings Hub
            <ArrowUpRight className="size-4 text-muted-foreground" />
          </Link>
        </div>
      </header>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          {
            label: 'Upcoming & Live',
            value: String(upcomingOrLiveCount),
            hint: 'Scheduled or active rooms',
            icon: CalendarDays,
            to: '/meetings',
          },
          {
            label: 'Completed Meetings',
            value: String(completedReportsCount),
            hint: 'Ready for AI intelligence',
            icon: Sparkles,
            to: '/meetings',
          },
          {
            label: 'Open Action Items',
            value: String(openTasksCount),
            hint: 'Pending team follow-ups',
            icon: CheckCheck,
            to: '/tasks',
          },
          {
            label: 'Linked Workspaces',
            value: String(groups.length),
            hint: selectedGroup ? `Active: ${selectedGroup.role}` : 'No active group',
            icon: MessagesSquare,
            to: selectedGroup?.role === 'OWNER' ? '/group-settings' : '/meetings',
          },
        ].map(({ label, value, hint, icon: Icon, to }) => (
          <Link
            key={label}
            to={to}
            className="group rounded-xl border border-slate-200/80 bg-card p-5 shadow-xs transition-all hover:border-indigo-300/80 hover:shadow-sm dark:border-zinc-800 dark:hover:border-indigo-800/70"
          >
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-muted-foreground">{label}</p>
              <span className="flex size-8 items-center justify-center rounded-lg bg-indigo-600/10 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400">
                <Icon className="size-4" />
              </span>
            </div>
            <p className="mt-4 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
            <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
          </Link>
        ))}
      </div>

      <section className="rounded-xl border border-slate-200/80 bg-card p-6 shadow-xs dark:border-zinc-800">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
              <UsersRound className="size-3.5" />
              Automated Multimodal Pipeline
            </div>
            <h2 className="text-lg font-semibold">
              Every Telegram team meeting turned into structured decisions
            </h2>
            <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
              MeetMind records your LiveKit sessions, captures screen shares and member attendance, extracts action items with Gemini, and posts summaries straight back to your group.
            </p>
          </div>
          <Link
            to="/tasks"
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white shadow-xs transition-colors hover:bg-indigo-700"
          >
            View Action Items
            <ArrowUpRight className="size-4" />
          </Link>
        </div>
      </section>
    </div>
  );
}

function GroupSettingsAccess() {
  const { selectedGroupId } = useGroupContext();

  return (
    <CanAccess
      resource="groups"
      action="update"
      params={{ groupId: selectedGroupId ?? '' }}
      fallback={<Navigate to="/" replace />}
    >
      <GroupSettingsPage />
    </CanAccess>
  );
}

function AuditLogsAccess() {
  const { selectedGroupId } = useGroupContext();

  return (
    <CanAccess
      resource="auditLogs"
      action="list"
      params={{ groupId: selectedGroupId ?? '' }}
      fallback={<Navigate to="/" replace />}
    >
      <AuditLogsPage />
    </CanAccess>
  );
}

function LoginRedirect() {
  const location = useLocation();
  const target = location.pathname + location.search;

  useLayoutEffect(() => {
    savePostLoginRedirect(target);
  }, [target]);

  return <Navigate to={`/login?redirect=${encodeURIComponent(target)}`} replace />;
}

function isAuthResponse(value: unknown): value is AuthResponse {
  return (
    typeof value === 'object' &&
    value !== null &&
    'token' in value &&
    typeof value.token === 'string' &&
    'user' in value &&
    'memberships' in value &&
    Array.isArray(value.memberships)
  );
}

function TelegramCodeBootstrap({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const requestLocationKey = `${location.pathname}${location.search}${location.hash}`;
  const requestLocationKeyRef = useRef(requestLocationKey);
  requestLocationKeyRef.current = requestLocationKey;
  const legacyQueryToken = new URLSearchParams(location.search).get('autoToken');
  const fragmentParams = new URLSearchParams(location.hash.slice(1));
  const loginCode = fragmentParams.get('loginCode');
  const [installedLocationKey, setInstalledLocationKey] = useState<string | null>(null);
  const [confirmedLocationKey, setConfirmedLocationKey] = useState<string | null>(null);
  const [isExchanging, setIsExchanging] = useState(false);
  const [exchangeError, setExchangeError] = useState('');
  const [pendingAuthResponse, setPendingAuthResponse] = useState<{
    code: string;
    locationKey: string;
    response: AuthResponse;
  } | null>(null);
  const exchangeInProgress = useRef<{
    locationKey: string;
    controller: AbortController;
  } | null>(null);
  const confirmedLocationKeyRef = useRef<string | null>(confirmedLocationKey);
  confirmedLocationKeyRef.current = confirmedLocationKey;

  useLayoutEffect(() => {
    const activeRequest = exchangeInProgress.current;
    if (activeRequest && activeRequest.locationKey !== requestLocationKey) {
      activeRequest.controller.abort();
      exchangeInProgress.current = null;
    }
    confirmedLocationKeyRef.current = null;
    setConfirmedLocationKey(null);
    setIsExchanging(false);
    setExchangeError('');
    setPendingAuthResponse(null);
  }, [requestLocationKey]);

  useLayoutEffect(() => {
    if (!legacyQueryToken) {
      return;
    }

    const searchParams = new URLSearchParams(location.search);
    searchParams.delete('autoToken');
    const remainingSearch = searchParams.toString();
    navigate(
      {
        pathname: location.pathname,
        search: remainingSearch ? `?${remainingSearch}` : '',
        hash: location.hash,
      },
      { replace: true },
    );
  }, [legacyQueryToken, location.hash, location.pathname, location.search, navigate]);

  const installAuthResponse = useCallback((
    response: AuthResponse,
    code: string,
    locationKey: string,
  ) => {
    const currentFragment = new URLSearchParams(window.location.hash.slice(1));
    if (
      requestLocationKeyRef.current !== locationKey ||
      currentFragment.get('loginCode') !== code
    ) {
      return;
    }
    if (
      localStorage.getItem(AUTH_TOKEN_KEY) &&
      confirmedLocationKeyRef.current !== locationKey
    ) {
      return;
    }

    clearAuthStorage();
    localStorage.setItem(AUTH_TOKEN_KEY, response.token);
    saveIdentity(response);
    setPendingAuthResponse(null);
    setInstalledLocationKey(locationKey);

    const remainingFragment = currentFragment;
    remainingFragment.delete('loginCode');
    const fragment = remainingFragment.toString();
    navigate(
      {
        pathname: window.location.pathname,
        search: window.location.search,
        hash: fragment ? `#${fragment}` : '',
      },
      { replace: true },
    );
  }, [navigate]);

  const exchangeLoginCode = useCallback(async () => {
    if (!loginCode) {
      return;
    }
    const locationKey = requestLocationKey;
    if (exchangeInProgress.current?.locationKey === locationKey) {
      return;
    }
    exchangeInProgress.current?.controller.abort();

    if (
      localStorage.getItem(AUTH_TOKEN_KEY) &&
      confirmedLocationKeyRef.current !== locationKey
    ) {
      return;
    }

    const controller = new AbortController();
    const activeRequest = { locationKey, controller };
    exchangeInProgress.current = activeRequest;
    setIsExchanging(true);
    setExchangeError('');
    try {
      const response = await apiClient.post<unknown>(
        '/api/auth/exchange-meeting-code',
        { code: loginCode },
        { signal: controller.signal },
      );
      if (
        exchangeInProgress.current !== activeRequest ||
        requestLocationKeyRef.current !== locationKey ||
        window.location.pathname + window.location.search + window.location.hash !== locationKey
      ) {
        return;
      }
      if (!isAuthResponse(response.data)) {
        throw new Error('The server returned an invalid Telegram sign-in response.');
      }
      if (
        localStorage.getItem(AUTH_TOKEN_KEY) &&
        confirmedLocationKeyRef.current !== locationKey
      ) {
        setPendingAuthResponse({ code: loginCode, locationKey, response: response.data });
        return;
      }
      installAuthResponse(response.data, loginCode, locationKey);
    } catch (error) {
      if (
        !controller.signal.aborted &&
        exchangeInProgress.current === activeRequest &&
        requestLocationKeyRef.current === locationKey
      ) {
        setExchangeError(
          error instanceof Error ? error.message : 'Unable to complete Telegram sign-in.',
        );
      }
    } finally {
      if (exchangeInProgress.current === activeRequest) {
        exchangeInProgress.current = null;
        setIsExchanging(false);
      }
    }
  }, [installAuthResponse, loginCode, requestLocationKey, confirmedLocationKey]);

  useEffect(() => {
    if (!loginCode || installedLocationKey === requestLocationKey) {
      return;
    }
    if (
      localStorage.getItem(AUTH_TOKEN_KEY) &&
      confirmedLocationKey !== requestLocationKey
    ) {
      return;
    }
    void exchangeLoginCode();
  }, [exchangeLoginCode, installedLocationKey, loginCode, requestLocationKey, confirmedLocationKey]);

  function confirmAccountSwitch(): void {
    confirmedLocationKeyRef.current = requestLocationKey;
    setConfirmedLocationKey(requestLocationKey);
    if (
      pendingAuthResponse?.code === loginCode &&
      pendingAuthResponse.locationKey === requestLocationKey
    ) {
      installAuthResponse(
        pendingAuthResponse.response,
        pendingAuthResponse.code,
        pendingAuthResponse.locationKey,
      );
    }
  }

  function keepCurrentAccount() {
    setPendingAuthResponse(null);
    const remainingFragment = new URLSearchParams(location.hash.slice(1));
    remainingFragment.delete('loginCode');
    const fragment = remainingFragment.toString();
    navigate(
      {
        pathname: location.pathname,
        search: location.search,
        hash: fragment ? `#${fragment}` : '',
      },
      { replace: true },
    );
  }

  if (loginCode && installedLocationKey !== requestLocationKey) {
    const hasExistingSession = Boolean(localStorage.getItem(AUTH_TOKEN_KEY));
    const accountSwitchConfirmed = confirmedLocationKey === requestLocationKey;
    if (hasExistingSession && !accountSwitchConfirmed) {
      return (
        <div className="flex min-h-screen items-center justify-center px-4">
          <section className="w-full max-w-md space-y-4 rounded-xl border bg-card p-6 text-center shadow-sm">
            <h1 className="text-lg font-semibold">Switch Telegram account?</h1>
            <p className="text-sm text-muted-foreground">
              This meeting link will sign you in with the Telegram account that opened it and replace your current account.
            </p>
            <div className="flex flex-col justify-center gap-2 sm:flex-row">
              <Button
                type="button"
                onClick={confirmAccountSwitch}
              >
                Continue and switch
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={keepCurrentAccount}
              >
                Keep current account
              </Button>
            </div>
          </section>
        </div>
      );
    }

    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-4 text-center">
        <p className="text-sm text-muted-foreground">
          {isExchanging ? 'Verifying Telegram sign-in…' : 'Telegram sign-in could not be completed.'}
        </p>
        {exchangeError && <p role="alert" className="max-w-md text-sm text-destructive">{exchangeError}</p>}
        {!isExchanging && (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button type="button" onClick={() => void exchangeLoginCode()}>
              Retry sign-in
            </Button>
            <Button type="button" variant="outline" onClick={keepCurrentAccount}>
              {hasExistingSession ? 'Keep current account' : 'Continue without this meeting link'}
            </Button>
          </div>
        )}
      </div>
    );
  }

  return children;
}

export default function App() {
  return (
    <TooltipProvider>
      <BrowserRouter>
        <TelegramCodeBootstrap>
        <Refine
          routerProvider={routerBindings}
          authProvider={authProvider}
          dataProvider={dataProvider}
          accessControlProvider={accessControlProvider}
          resources={[
            { name: 'groups', list: '/' },
            { name: 'groupMembers', list: '/group-settings' },
            { name: 'auditLogs', list: '/audit-logs' },
            { name: 'meetings', list: '/meetings' },
            { name: 'actionItems', list: '/tasks' },
            { name: 'systemAdmin', list: '/admin' },
          ]}
          options={{ syncWithLocation: true, warnWhenUnsavedChanges: false }}
        >
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route
              path="/meetings/:id/join"
              element={
                <Suspense
                  fallback={
                    <div className="flex min-h-[50vh] items-center justify-center text-sm text-muted-foreground">
                      Loading live meeting…
                    </div>
                  }
                >
                  <LiveMeetingPage />
                </Suspense>
              }
            />
            <Route
              element={
                <Authenticated
                  key="authenticated-workspace"
                  fallback={<LoginRedirect />}
                  loading={
                    <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
                      Checking your session…
                    </div>
                  }
                >
                  <GroupProvider>
                    <WorkspaceLayout />
                  </GroupProvider>
                </Authenticated>
              }
            >
              <Route index element={<DashboardPage />} />
              <Route path="meetings" element={<MeetingsListPage />} />
              <Route path="meetings/:id/summary" element={<MeetingSummaryPage />} />
              <Route path="tasks" element={<TasksBoardPage />} />
              <Route path="action-items" element={<Navigate to="/tasks" replace />} />
              <Route
                path="group-settings"
                element={<GroupSettingsAccess />}
              />
              <Route
                path="audit-logs"
                element={<AuditLogsAccess />}
              />
              <Route
                path="admin"
                element={
                  <CanAccess resource="systemAdmin" action="list" fallback={<Navigate to="/" replace />}>
                    <AdminDashboardPage />
                  </CanAccess>
                }
              />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          <Toaster />
        </Refine>
      </TelegramCodeBootstrap>
    </BrowserRouter>
  </TooltipProvider>
  );
}