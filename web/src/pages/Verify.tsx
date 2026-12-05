import { CheckCircle2, XCircle } from 'lucide-react';
import { ErrorNote, Field, Loading } from '@/components/common';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api';
import { useLoad } from '@/lib/hooks';

export default function Verify({ token }: { token: string }) {
  const { data, error, loading } = useLoad(() => api('allocation', `/verify/admit-card/${encodeURIComponent(token)}`, { auth: false }).catch((e) => e.body ?? Promise.reject(e)), [token]);
  return (
    <Card className="mx-auto max-w-md">
      <CardHeader>
        <CardTitle>Admit card check</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        {loading && <Loading />}
        <ErrorNote message={error} />
        {data && (
          <>
            <div className={`flex items-center gap-2 text-lg font-semibold ${data.valid ? 'text-emerald-600' : 'text-destructive'}`}>
              {data.valid ? <CheckCircle2 /> : <XCircle />} {data.valid ? 'Valid card' : `Not valid: ${data.reason}`}
            </div>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Application">{data.applicationNo ?? '—'}</Field>
              <Field label="Card version">{data.cardVersion ? `${data.cardVersion} of ${data.latestVersion}` : '—'}</Field>
              <Field label="Centre">{data.centre ?? '—'}</Field>
              <Field label="Shift">{data.shift ?? '—'}</Field>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
