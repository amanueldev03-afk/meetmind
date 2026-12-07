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
import { Authenticated, CanAccess, Refine, useGetIdentity } from '@refinedev/core';
import routerBindings from '@refinedev/react-router-v6';
import {
  BrowserRouter,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { CalendarDays, CheckCheck, MessagesSquare, UsersRound } from 'lucide-react';
import { Navbar } from './components/layout/Navbar';
import { GroupProvider, useGroupContext } from './components/layout/GroupContext';
import { Sidebar } from './components/layout/Sidebar';
import { Button } from './components/ui/button';
import { Toaster } from './components/ui/sonner';
import { LoginPage } from './features/auth/LoginPage';
import { GroupSettingsPage } from './features/group-settings/GroupSettingsPage';
import { MeetingsListPage } from './features/meeting-hub/MeetingsListPage';
import { accessControlProvider } from './providers/accessControl';
import { authProvider } from './providers/authProvider';
import { dataProvider } from './providers/dataProvider';
import { savePostLoginRedirect } from './providers/loginRedirect';
import {
  AUTH_TOKEN_KEY,
  apiClient,
  clearAuthStorage,
  saveIdentity,
  type AuthResponse,
  type AuthIdentity,
} from './types/api.types';

const LiveMeetingPage = lazy(() =>
  import('./features/meeting-hub/LiveMeetingPage').then((module) => ({
    default: module.LiveMeetingPage,
  })),
);

function WorkspaceLayout() {
  return (
    <div className="min-h-screen md:flex">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Navbar />
        <main className="flex-1 bg-muted/20 p-5 md:p-8">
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
  const { selectedGroup, groups } = useGroupContext();

  return (
    <div className="space-y-8">
      <div>
        <p className="text-sm text-muted-foreground">Your workspace at a glance</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight">
          Good to see you, {data?.user.displayName.split(' ')[0] ?? 'there'}.
        </h1>
        <p className="mt-2 text-muted-foreground">
          {selectedGroup
            ? `You’re viewing ${selectedGroup.title}.`
            : 'Select a linked group to explore your workspace.'}
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'Meetings', value: 'Stay in sync', icon: CalendarDays },
          { label: 'Action items', value: 'Keep momentum', icon: CheckCheck },
          { label: 'Group members', value: selectedGroup ? 'View your team' : 'Choose a group', icon: UsersRound },
          { label: 'Workspaces', value: String(groups.length), icon: MessagesSquare },
        ].map(({ label, value, icon: Icon }) => (
          <div key={label} className="rounded-xl border bg-card p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <p className="text-sm text-muted-foreground">{label}</p>
              <Icon className="size-4 text-muted-foreground" />
            </div>
            <p className="mt-5 text-lg font-semibold">{value}</p>
          </div>
        ))}
      </div>

      <section className="rounded-xl border bg-card p-6">
        <h2 className="font-semibold">Make your meetings more actionable</h2>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
          MeetMind brings your Telegram team workspace into focus, so decisions and follow-ups are easier to find.
        </p>
      </section>
    </div>
  );
}

function PlaceholderPage({ title, description }: { title: string; description: string }) {
  return (
    <section className="rounded-xl border bg-card p-8">
      <p className="text-sm text-muted-foreground">Workspace</p>
      <h1 className="mt-1 text-2xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{description}</p>
    </section>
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
  const loginCode = fragmentParams.get('loginCode') ?? fragmentParams.get('autoToken');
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
      (currentFragment.get('loginCode') !== code && currentFragment.get('autoToken') !== code)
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
    remainingFragment.delete('autoToken');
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
    remainingFragment.delete('autoToken');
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
            { name: 'meetings', list: '/meetings' },
            { name: 'actionItems', list: '/action-items' },
            { name: 'systemAdmin', list: '/admin' },
          ]}
          options={{ syncWithLocation: true, warnWhenUnsavedChanges: false }}
        >
          <Routes>
            <Route path="/login" element={<LoginPage />} />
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
              <Route
                path="meetings/:id/join"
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
                path="action-items"
                element={
                  <PlaceholderPage
                    title="Action items"
                    description="Keep track of follow-ups from your team meetings."
                  />
                }
              />
              <Route
                path="group-settings"
                element={<GroupSettingsAccess />}
              />
              <Route
                path="admin"
                element={
                  <CanAccess resource="systemAdmin" action="list" fallback={<Navigate to="/" replace />}>
                    <PlaceholderPage
                      title="System admin console"
                      description="System-wide administration tools."
                    />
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
  );
}