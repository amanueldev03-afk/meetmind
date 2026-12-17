import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLogin } from '@refinedev/core';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  LoaderCircle,
  LockKeyhole,
  MessagesSquare,
  Sparkles,
  Video,
} from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { consumePostLoginRedirect } from '../../providers/loginRedirect';

declare global {
  interface Window {
    onTelegramAuth?: (payload: Record<string, unknown>) => void;
  }
}

const showcaseFeatures = [
  {
    icon: Video,
    title: 'LiveKit HD Rooms',
    description: 'Low-latency video, screen sharing, and automatic room recording.',
  },
  {
    icon: MessagesSquare,
    title: 'Telegram Group Sync',
    description: 'Real-time role verification, one-tap join links, and instant recaps.',
  },
  {
    icon: Sparkles,
    title: 'Multimodal AI Summaries',
    description: 'Gemini watches screen shares, maps member actions, and logs tasks.',
  },
  {
    icon: CheckCircle2,
    title: 'Action Item Tracking',
    description: 'Carry-over accountability across recurring team syncs.',
  },
];

export function LoginPage() {
  const [identifier, setIdentifier] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const widgetContainer = useRef<HTMLDivElement>(null);
  const { mutateAsync: login, isLoading } = useLogin<Record<string, unknown>>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTarget = searchParams.get('redirect');
  const botUsername = import.meta.env.VITE_TELEGRAM_BOT_USERNAME as string | undefined;
  const widgetFlag = import.meta.env.VITE_ENABLE_TELEGRAM_WIDGET;
  const telegramWidgetEnabled = widgetFlag !== 'false';
  const canUseTelegramWidget = telegramWidgetEnabled && Boolean(botUsername);
  const isLocalhost =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

  function redirectAfterLogin(): void {
    navigate(consumePostLoginRedirect(redirectTarget) ?? '/', { replace: true });
  }

  useEffect(() => {
    if (!canUseTelegramWidget || !botUsername || !widgetContainer.current) return;

    window.onTelegramAuth = async (payload) => {
      setErrorMessage('');
      const result = await login(payload);
      if (!result.success) {
        setErrorMessage(result.error?.message ?? 'Telegram login failed.');
      } else {
        redirectAfterLogin();
      }
    };

    const script = document.createElement('script');
    script.src = 'https://telegram.org/js/telegram-widget.js?22';
    script.async = true;
    script.setAttribute('data-telegram-login', botUsername);
    script.setAttribute('data-size', 'large');
    script.setAttribute('data-userpic', 'false');
    script.setAttribute('data-request-access', 'write');
    script.setAttribute('data-onauth', 'onTelegramAuth(user)');
    widgetContainer.current.appendChild(script);

    return () => {
      window.onTelegramAuth = undefined;
      script.remove();
    };
  }, [botUsername, canUseTelegramWidget, login, navigate, redirectTarget]);

  async function submitDevLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage('');
    if (!isLocalhost) {
      setErrorMessage(
        telegramWidgetEnabled && botUsername
          ? 'Use the verified Telegram Login button to sign in from this domain.'
          : 'Identifier sign-in is development-only. Verified Telegram sign-in is not enabled for this domain.',
      );
      return;
    }

    const result = await login({ identifier });
    if (!result.success) {
      setErrorMessage(result.error?.message ?? 'Developer login failed.');
    } else {
      redirectAfterLogin();
    }
  }

  return (
    <main className="grid min-h-screen lg:grid-cols-2">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-gradient-to-br from-indigo-950 via-slate-900 to-slate-950 p-10 text-white lg:flex xl:p-14">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_20%_20%,rgba(99,102,241,0.28),transparent_45%),radial-gradient(circle_at_80%_75%,rgba(56,189,248,0.16),transparent_40%)]"
        />
        <div className="relative flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-lg shadow-indigo-950/50 ring-1 ring-white/15">
            <Activity className="size-5" />
          </span>
          <div>
            <p className="text-lg font-semibold tracking-tight">MeetMind</p>
            <p className="text-xs text-indigo-200/80">Meeting Intelligence Workspace</p>
          </div>
        </div>

        <div className="relative my-auto max-w-lg space-y-8 py-12">
          <div className="space-y-4">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-medium text-indigo-100 backdrop-blur-md">
              <Sparkles className="size-3.5 text-indigo-300" />
              Built for Telegram-native teams
            </span>
            <h1 className="text-4xl font-semibold leading-tight tracking-tight text-white">
              Turn every team call into clear decisions and trackable work.
            </h1>
            <p className="text-base leading-relaxed text-slate-300">
              Host HD LiveKit meetings linked directly to your Telegram groups, capture screen shares automatically, and receive AI-mapped action items in seconds.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {showcaseFeatures.map(({ icon: Icon, title, description }) => (
              <div
                key={title}
                className="rounded-xl border border-white/10 bg-white/5 p-4 backdrop-blur-md transition-colors hover:bg-white/10"
              >
                <div className="flex items-center gap-2.5">
                  <span className="flex size-7 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-300">
                    <Icon className="size-4" />
                  </span>
                  <p className="text-sm font-semibold text-white">{title}</p>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-300">{description}</p>
              </div>
            ))}
          </div>
        </div>

        <p className="relative text-xs text-slate-400">
          Verified group membership powered by Telegram &amp; LiveKit.
        </p>
      </section>

      <section className="flex flex-col items-center justify-center bg-background px-4 py-12 sm:px-8">
        <div className="w-full max-w-md space-y-6">
          <div className="flex flex-col items-center text-center lg:hidden">
            <span className="mb-3 flex size-11 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs">
              <Activity className="size-5" />
            </span>
            <h1 className="text-2xl font-semibold tracking-tight">MeetMind</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Sign in to access your Telegram team meetings and AI notes.
            </p>
          </div>

          <Card className="border-slate-200/80 shadow-xs dark:border-zinc-800">
            <CardHeader className="space-y-1.5 pb-4">
              <CardTitle className="text-2xl font-semibold tracking-tight">
                Sign in to MeetMind
              </CardTitle>
              <CardDescription>
                Authenticate with your Telegram account to enter your workspace.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {canUseTelegramWidget && botUsername && (
                <div className="flex min-h-12 justify-center rounded-lg border border-slate-200/80 bg-muted/20 p-3 dark:border-zinc-800" ref={widgetContainer} />
              )}

              {canUseTelegramWidget && botUsername && isLocalhost && (
                <div className="relative flex items-center">
                  <div className="grow border-t border-slate-200/80 dark:border-zinc-800" />
                  <span className="mx-3 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    Or local developer access
                  </span>
                  <div className="grow border-t border-slate-200/80 dark:border-zinc-800" />
                </div>
              )}

              {!isLocalhost && !canUseTelegramWidget && !telegramWidgetEnabled && (
                <p className="rounded-lg border border-dashed border-slate-200/80 p-4 text-center text-sm text-muted-foreground dark:border-zinc-800">
                  Verified Telegram sign-in is not enabled for this domain. Please contact your administrator.
                </p>
              )}

              {telegramWidgetEnabled && !botUsername && (
                <p className="rounded-lg border border-dashed border-slate-200/80 p-4 text-center text-sm text-muted-foreground dark:border-zinc-800">
                  Telegram sign-in is enabled but not configured. Please contact your administrator.
                </p>
              )}

              {isLocalhost && (
                <form className="space-y-4" onSubmit={submitDevLogin}>
                  <div className="space-y-2">
                    <Label htmlFor="identifier">Telegram @username or Numeric ID</Label>
                    <Input
                      id="identifier"
                      autoCapitalize="none"
                      autoCorrect="off"
                      placeholder="e.g. @username or 7179974477"
                      required
                      disabled={isLoading}
                      value={identifier}
                      onChange={(event) => setIdentifier(event.target.value)}
                      className="h-10 border-slate-200/80 dark:border-zinc-800"
                    />
                    <p className="text-xs text-muted-foreground">
                      Enter the Telegram handle or numeric ID synced via your bot&apos;s <code className="rounded bg-muted px-1 py-0.5 text-[11px]">/link</code> command.
                    </p>
                  </div>
                  <Button
                    className="h-10 w-full bg-indigo-600 text-white shadow-xs hover:bg-indigo-700"
                    type="submit"
                    disabled={isLoading || !identifier.trim()}
                  >
                    {isLoading ? (
                      <LoaderCircle className="size-4 animate-spin" />
                    ) : (
                      <LockKeyhole className="size-4" />
                    )}
                    <span>{isLoading ? 'Signing in…' : 'Sign In'}</span>
                    {!isLoading && <ArrowRight className="ml-auto size-4" />}
                  </Button>
                </form>
              )}

              {errorMessage && (
                <p
                  role="alert"
                  className="rounded-lg border border-destructive/20 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
                >
                  {errorMessage}
                </p>
              )}
            </CardContent>
          </Card>

          <p className="text-center text-xs text-muted-foreground">
            Protected by Telegram membership verification and scoped JWT sessions.
          </p>
        </div>
      </section>
    </main>
  );
}
