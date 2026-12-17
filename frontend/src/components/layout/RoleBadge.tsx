import { Badge } from '../ui/badge';
import { useGroupContext } from './GroupContext';
import { AUTH_USER_KEY, type UserProfile } from '../../types/api.types';

export function RoleBadge({ className = '' }: { className?: string }) {
  const { selectedGroup } = useGroupContext();
  let isSystemAdmin = false;
  const storedUser = localStorage.getItem(AUTH_USER_KEY);
  if (storedUser) {
    try {
      isSystemAdmin = (JSON.parse(storedUser) as UserProfile).isSystemAdmin;
    } catch {
      isSystemAdmin = false;
    }
  }

  const label = isSystemAdmin ? 'SYSTEM ADMIN' : selectedGroup?.role ?? 'MEMBER';
  const style =
    label === 'OWNER'
      ? 'border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-900/70 dark:bg-indigo-950/60 dark:text-indigo-300'
      : label === 'MANAGER'
        ? 'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/60 dark:text-sky-300'
        : label === 'SYSTEM ADMIN'
          ? 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/60 dark:text-amber-300'
          : 'border-slate-200/80 bg-slate-100/70 text-slate-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400';

  return (
    <Badge variant="outline" className={`font-medium tracking-wide ${style} ${className}`}>
      {label}
    </Badge>
  );
}
