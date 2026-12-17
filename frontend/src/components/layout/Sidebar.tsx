import { useGetIdentity, useLogout } from '@refinedev/core';
import {
  Activity,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  LayoutDashboard,
  LogOut,
  ScrollText,
  Settings2,
  Shield,
  X,
} from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { Avatar, AvatarFallback, AvatarImage } from '../ui/avatar';
import { Button } from '../ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { AUTH_USER_KEY, type AuthIdentity, type UserProfile } from '../../types/api.types';
import { useGroupContext } from './GroupContext';
import { GroupSwitcher } from './GroupSwitcher';
import { RoleBadge } from './RoleBadge';

interface NavigationItem {
  label: string;
  path: string;
  icon: typeof LayoutDashboard;
  matchPaths?: string[];
}

interface SidebarProps {
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

export function Sidebar({
  collapsed = false,
  onToggleCollapse,
  mobileOpen = false,
  onCloseMobile,
}: SidebarProps) {
  const { selectedGroup } = useGroupContext();
  const location = useLocation();
  const { data: identity } = useGetIdentity<AuthIdentity>();
  const { mutate: logout, isLoading: loggingOut } = useLogout();

  let fallbackUser: UserProfile | undefined;
  try {
    const stored = localStorage.getItem(AUTH_USER_KEY);
    fallbackUser = stored ? (JSON.parse(stored) as UserProfile) : undefined;
  } catch {
    fallbackUser = undefined;
  }

  const user = identity?.user ?? fallbackUser;
  const initials =
    user?.displayName
      .split(/\s+/)
      .map((part) => part[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() ?? 'MM';

  const workspaceItems: NavigationItem[] = [
    { label: 'Dashboard', path: '/', icon: LayoutDashboard },
    {
      label: 'Meetings',
      path: '/meetings',
      icon: CalendarDays,
      matchPaths: ['/meetings'],
    },
    {
      label: 'Action Items',
      path: '/tasks',
      icon: ClipboardList,
      matchPaths: ['/tasks', '/action-items'],
    },
  ];

  const adminItems: NavigationItem[] = [];
  if (selectedGroup?.role === 'OWNER') {
    adminItems.push({
      label: 'Group Settings',
      path: '/group-settings',
      icon: Settings2,
    });
    adminItems.push({
      label: 'Audit Logs',
      path: '/audit-logs',
      icon: ScrollText,
    });
  }
  if (user?.isSystemAdmin) {
    adminItems.push({
      label: 'System Admin',
      path: '/admin',
      icon: Shield,
    });
  }

  const isActivePath = (item: NavigationItem) => {
    if (item.path === '/') {
      return location.pathname === '/';
    }
    if (item.matchPaths) {
      return item.matchPaths.some((prefix) => location.pathname.startsWith(prefix));
    }
    return location.pathname.startsWith(item.path);
  };

  const renderNavLink = (item: NavigationItem, compact: boolean) => {
    const Icon = item.icon;
    const active = isActivePath(item);
    const link = (
      <Link
        key={item.path}
        to={item.path}
        onClick={onCloseMobile}
        className={`group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-all ${
          compact ? 'justify-center px-2' : ''
        } ${
          active
            ? 'bg-indigo-600 text-white shadow-xs'
            : 'text-muted-foreground hover:bg-muted/80 hover:text-foreground'
        }`}
      >
        <Icon className={`size-4 shrink-0 ${active ? 'text-white' : 'text-muted-foreground group-hover:text-foreground'}`} />
        {!compact && <span className="truncate">{item.label}</span>}
      </Link>
    );

    if (compact) {
      return (
        <Tooltip key={item.path}>
          <TooltipTrigger render={link} />
          <TooltipContent side="right">{item.label}</TooltipContent>
        </Tooltip>
      );
    }

    return link;
  };

  const renderSidebarBody = (compact: boolean) => (
    <div className="flex h-full flex-col">
      <div className={`flex items-center ${compact ? 'justify-center' : 'justify-between'} pb-5`}>
        <Link
          to="/"
          onClick={onCloseMobile}
          className="flex items-center gap-2.5 px-1 text-base font-semibold tracking-tight"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-xs">
            <Activity className="size-4" />
          </span>
          {!compact && <span>MeetMind</span>}
        </Link>
        {onToggleCollapse && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onToggleCollapse}
            aria-label={compact ? 'Expand sidebar' : 'Collapse sidebar'}
            className="hidden text-muted-foreground md:inline-flex"
          >
            {compact ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
          </Button>
        )}
        {onCloseMobile && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="md:hidden"
          >
            <X className="size-4" />
          </Button>
        )}
      </div>

      {!compact && (
        <div className="mb-5 rounded-xl border border-slate-200/80 bg-muted/30 p-3 shadow-xs dark:border-zinc-800">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Workspace
            </span>
            <RoleBadge className="text-[10px]" />
          </div>
          <GroupSwitcher />
        </div>
      )}

      <nav className="flex-1 space-y-6 overflow-y-auto pr-0.5">
        <div className="space-y-1">
          {!compact && (
            <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Workspace
            </p>
          )}
          {workspaceItems.map((item) => renderNavLink(item, compact))}
        </div>

        {adminItems.length > 0 && (
          <div className="space-y-1">
            {!compact && (
              <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Administration
              </p>
            )}
            {adminItems.map((item) => renderNavLink(item, compact))}
          </div>
        )}
      </nav>

      <div className="mt-auto border-t border-slate-200/80 pt-4 dark:border-zinc-800">
        {compact ? (
          <div className="flex flex-col items-center gap-2">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Avatar className="size-8 border border-slate-200/80 dark:border-zinc-800">
                    {user?.avatarUrl && <AvatarImage src={user.avatarUrl} alt="" />}
                    <AvatarFallback className="text-xs font-medium">{initials}</AvatarFallback>
                  </Avatar>
                }
              />
              <TooltipContent side="right">
                {user?.displayName ?? 'Workspace user'}
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={loggingOut}
                    onClick={() => logout()}
                    aria-label="Log out"
                  >
                    <LogOut className="size-4 text-muted-foreground" />
                  </Button>
                }
              />
              <TooltipContent side="right">Log out</TooltipContent>
            </Tooltip>
          </div>
        ) : (
          <div className="flex items-center gap-2.5 rounded-xl border border-slate-200/80 bg-card p-2.5 shadow-xs dark:border-zinc-800">
            <Avatar className="size-8 shrink-0 border border-slate-200/80 dark:border-zinc-800">
              {user?.avatarUrl && <AvatarImage src={user.avatarUrl} alt="" />}
              <AvatarFallback className="bg-indigo-600/10 text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                {initials}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold">
                {user?.displayName ?? 'Workspace user'}
              </p>
              <div className="mt-0.5 flex items-center gap-1.5">
                <RoleBadge className="px-1.5 py-0 text-[10px]" />
              </div>
            </div>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={loggingOut}
                    onClick={() => logout()}
                    aria-label="Log out"
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    <LogOut className="size-4" />
                  </Button>
                }
              />
              <TooltipContent side="top">Log out</TooltipContent>
            </Tooltip>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      <aside
        className={`hidden shrink-0 flex-col border-r border-slate-200/80 bg-sidebar p-4 transition-[width] duration-200 md:sticky md:top-0 md:flex md:h-screen dark:border-zinc-800 ${
          collapsed ? 'w-[76px]' : 'w-68'
        }`}
      >
        {renderSidebarBody(collapsed)}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-xs"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside
            aria-label="Mobile navigation"
            className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r border-slate-200/80 bg-sidebar p-4 shadow-xl dark:border-zinc-800"
          >
            {renderSidebarBody(false)}
          </aside>
        </div>
      )}
    </>
  );
}
