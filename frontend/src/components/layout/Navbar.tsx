import { useEffect, useRef, useState } from 'react';
import { useInvalidate } from '@refinedev/core';
import { ChevronRight, LoaderCircle, Menu, Search, Sparkles } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { ScheduleMeetingModal } from '../../features/meeting-hub/ScheduleMeetingModal';
import { apiClient } from '../../types/api.types';
import { useGroupContext } from './GroupContext';

interface SearchResultItem {
  meetingId: string;
  title: string;
  scheduledAt: string;
  snippet: string | null;
}

interface NavbarProps {
  onOpenMobileNav?: () => void;
}

function getRouteLabel(pathname: string): string {
  if (pathname === '/') return 'Dashboard';
  if (pathname.startsWith('/meetings/') && pathname.endsWith('/summary')) {
    return 'AI Intelligence Report';
  }
  if (pathname.startsWith('/meetings')) return 'Meetings';
  if (pathname.startsWith('/tasks') || pathname.startsWith('/action-items')) {
    return 'Action Items';
  }
  if (pathname.startsWith('/group-settings')) return 'Group Settings';
  if (pathname.startsWith('/audit-logs')) return 'Audit Logs';
  if (pathname.startsWith('/admin')) return 'System Admin';
  return 'Workspace';
}

export function Navbar({ onOpenMobileNav }: NavbarProps) {
  const location = useLocation();
  const invalidate = useInvalidate();
  const { groups, selectedGroup, selectedGroupId } = useGroupContext();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const searchContainerRef = useRef<HTMLDivElement>(null);

  const routeLabel = getRouteLabel(location.pathname);
  const canSchedule =
    selectedGroup?.role === 'OWNER' ||
    selectedGroup?.role === 'MANAGER' ||
    (!selectedGroupId &&
      groups.some((group) => group.role === 'OWNER' || group.role === 'MANAGER'));

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target as Node)
      ) {
        setSearchOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!selectedGroupId || trimmed.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const response = await apiClient.get<{ results: SearchResultItem[] }>(
          '/api/meetings/search',
          {
            params: { groupId: selectedGroupId, q: trimmed },
            signal: controller.signal,
          },
        );
        if (!controller.signal.aborted) {
          setResults(response.data.results);
        }
      } catch {
        if (!controller.signal.aborted) {
          setResults([]);
        }
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    }, 280);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, selectedGroupId]);

  return (
    <header className="sticky top-0 z-30 flex min-h-16 items-center justify-between gap-3 border-b border-slate-200/80 bg-background/85 px-4 backdrop-blur-md md:px-8 dark:border-zinc-800">
      <div className="flex min-w-0 items-center gap-3">
        {onOpenMobileNav && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onOpenMobileNav}
            aria-label="Open navigation menu"
            className="md:hidden"
          >
            <Menu className="size-5" />
          </Button>
        )}
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-sm">
          <span className="hidden truncate text-muted-foreground sm:inline">
            {selectedGroup?.title ?? 'MeetMind'}
          </span>
          <ChevronRight className="hidden size-3.5 shrink-0 text-muted-foreground/70 sm:inline" />
          <span className="truncate font-semibold text-foreground">{routeLabel}</span>
        </nav>
      </div>

      <div className="flex items-center gap-2.5">
        <div ref={searchContainerRef} className="relative hidden w-64 sm:block lg:w-80">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            type="search"
            value={query}
            onFocus={() => setSearchOpen(true)}
            onChange={(event) => {
              setQuery(event.target.value);
              setSearchOpen(true);
            }}
            placeholder="Search past meetings & AI notes..."
            aria-label="Search past meetings and AI notes"
            className="h-9 border-slate-200/80 bg-muted/40 pl-8 text-xs shadow-xs focus-visible:bg-background dark:border-zinc-800"
          />
          {searchOpen && query.trim().length >= 2 && (
            <div className="absolute right-0 left-0 top-11 z-40 rounded-xl border border-slate-200/80 bg-popover p-2 shadow-lg dark:border-zinc-800">
              {searching ? (
                <div className="flex items-center gap-2 px-3 py-4 text-xs text-muted-foreground">
                  <LoaderCircle className="size-3.5 animate-spin text-indigo-600" />
                  Searching AI meeting memory…
                </div>
              ) : results.length === 0 ? (
                <p className="px-3 py-4 text-xs text-muted-foreground">
                  No matching meetings found.
                </p>
              ) : (
                <ul className="max-h-72 space-y-1 overflow-y-auto">
                  {results.map((item) => (
                    <li key={item.meetingId}>
                      <Link
                        to={`/meetings/${item.meetingId}/summary`}
                        onClick={() => {
                          setSearchOpen(false);
                          setQuery('');
                        }}
                        className="block rounded-lg px-3 py-2 transition-colors hover:bg-muted/70"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 truncate text-xs font-semibold">
                            <Sparkles className="size-3 shrink-0 text-indigo-600" />
                            {item.title}
                          </span>
                          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                            {new Date(item.scheduledAt).toLocaleDateString()}
                          </span>
                        </div>
                        {item.snippet && (
                          <p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">
                            {item.snippet}
                          </p>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {canSchedule && (
          <ScheduleMeetingModal
            onScheduled={() => {
              void invalidate({ resource: 'meetings', invalidates: ['list'] });
            }}
          />
        )}
      </div>
    </header>
  );
}
