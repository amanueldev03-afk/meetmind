import { ChevronsUpDown, MessagesSquare } from 'lucide-react';
import { Button } from '../ui/button';
import { Skeleton } from '../ui/skeleton';
import { useGroupContext } from './GroupContext';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select';

export function GroupSwitcher() {
  const { groups, selectedGroupId, setSelectedGroupId, loading, error, refreshGroups } = useGroupContext();

  if (loading) {
    return <Skeleton className="h-10 w-full rounded-lg" />;
  }

  if (error) {
    return (
      <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
        <p role="alert" className="text-xs text-destructive">{error}</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void refreshGroups().catch(() => undefined)}
        >
          Retry
        </Button>
      </div>
    );
  }

  if (groups.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-200/80 px-3 py-2.5 text-xs text-muted-foreground dark:border-zinc-800">
        No linked Telegram groups
      </div>
    );
  }

  return (
    <Select
      items={groups.map((group) => ({ value: group.id, label: group.title }))}
      value={selectedGroupId ?? ''}
      onValueChange={(value) => {
        if (value) setSelectedGroupId(value);
      }}
    >
      <SelectTrigger
        aria-label="Select workspace group"
        className="h-10 w-full border-slate-200/80 bg-background/80 px-2.5 text-sm font-medium shadow-xs hover:bg-muted/40 dark:border-zinc-800"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-indigo-600/10 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400">
            <MessagesSquare className="size-3.5" />
          </span>
          <SelectValue placeholder="Choose a group" />
        </span>
        <ChevronsUpDown className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
      </SelectTrigger>
      <SelectContent>
        {groups.map((group) => (
          <SelectItem key={group.id} value={group.id}>
            {group.title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
