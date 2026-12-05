import { AlertCircle, Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';

export function Loading() {
  return (
    <div className="text-muted-foreground flex items-center gap-2 text-sm">
      <Loader2 className="size-4 animate-spin" /> Loading
    </div>
  );
}

export function ErrorNote({ message, title = 'Something went wrong' }: { message?: string; title?: string }) {
  if (!message) return null;
  return (
    <Alert variant="destructive">
      <AlertCircle />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

const TONES: Record<string, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  SUCCESS: 'default', PAID: 'default', SETTLED: 'default', READY: 'default', PUBLISHED: 'default', DONE: 'default', DELIVERED: 'default', READ: 'default', GENERATED: 'default', ACTIVE: 'default', FINAL: 'default',
  FAILED: 'destructive', REVOKED: 'destructive', CANCELLED: 'destructive', REJECTED: 'destructive', ABSENT: 'destructive',
};

export function Status({ value }: { value?: string | null }) {
  if (!value) return <Badge variant="outline">—</Badge>;
  return <Badge variant={TONES[value] ?? 'secondary'}>{value.replaceAll('_', ' ')}</Badge>;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className="text-sm font-medium">{children}</div>
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="bg-card rounded-xl border p-4">
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-muted-foreground mt-1 text-xs">{hint}</div>}
    </div>
  );
}

export const fmt = (n?: number | null) => (n == null ? '—' : n.toLocaleString('en-IN'));
export const when = (d?: string | null) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
