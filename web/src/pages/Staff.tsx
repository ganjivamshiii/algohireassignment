import { CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ErrorNote, fmt, Loading, Stat, Status, when } from '@/components/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, apiBlobUrl, type Service, type Session } from '@/lib/api';
import { useLoad } from '@/lib/hooks';

const TABS: { id: string; label: string; roles: string[] }[] = [
  { id: 'overview', label: 'Overview', roles: ['admin'] },
  { id: 'results', label: 'Results', roles: ['admin'] },
  { id: 'review', label: 'Sheet review', roles: ['admin', 'expert'] },
  { id: 'roster', label: 'Roster', roles: ['admin', 'hub'] },
  { id: 'health', label: 'Alerts & invariants', roles: ['admin', 'finance'] },
];

export default function Staff({ session }: { session: Session }) {
  const tabs = TABS.filter((t) => t.roles.includes(session.role));
  if (!tabs.length) return <p className="text-muted-foreground text-sm">No console for the {session.role} role.</p>;
  return (
    <Tabs defaultValue={tabs[0].id}>
      <TabsList>
        {tabs.map((t) => (
          <TabsTrigger key={t.id} value={t.id}>
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="overview">
        <Overview />
      </TabsContent>
      <TabsContent value="results">
        <Results />
      </TabsContent>
      <TabsContent value="review">
        <Review />
      </TabsContent>
      <TabsContent value="roster">
        <Roster />
      </TabsContent>
      <TabsContent value="health">
        <Health role={session.role} />
      </TabsContent>
    </Tabs>
  );
}

function Overview() {
  const d = useLoad(async () => {
    const [snap, runs, occ, scoring, revs, notif, deliveries] = await Promise.all([
      api('registration', '/admin/registration/snapshot'),
      api('allocation', '/admin/allocation/runs'),
      api('allocation', '/admin/centres/occupancy'),
      api('scoring', '/admin/scoring/status'),
      api('results', '/admin/results/revisions'),
      api('notifications', '/admin/notifications/summary'),
      api('results', '/admin/departments/deliveries'),
    ]);
    return { snap, runs, occ, scoring, revs, notif, deliveries };
  });
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <ErrorNote message={d.error} />;
  const { snap, runs, occ, scoring, revs, notif, deliveries } = d.data!;
  const commit = runs.find((r: any) => r.kind === 'COMMIT' && r.status === 'DONE');
  const shifts = new Map<number, { seats: number; assigned: number }>();
  for (const o of occ) {
    const s = shifts.get(o.shift_id) ?? { seats: 0, assigned: 0 };
    s.seats += o.seats;
    s.assigned += o.assigned;
    shifts.set(o.shift_id, s);
  }
  const sheetsRead = scoring.sheets.filter((s: any) => s.read_status === 'READ').reduce((a: number, s: any) => a + s.n, 0);
  const review = scoring.sheets.filter((s: any) => s.read_status === 'NEEDS_REVIEW').reduce((a: number, s: any) => a + s.n, 0);
  const latestRev = revs.at(-1);
  const delivered = notif.filter((n: any) => n.status === 'DELIVERED').reduce((a: number, n: any) => a + n.n, 0);
  const pendingDept = deliveries.filter((x: any) => x.status !== 'DELIVERED').reduce((a: number, x: any) => a + x.n, 0);
  return (
    <div className="grid gap-6">
      <div className="flex justify-end">
        <Button variant="ghost" size="sm" onClick={d.reload}>
          <RefreshCw /> Refresh
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Registration snapshot" value={fmt(snap[0]?.count)} hint={snap[0] ? `closed ${when(snap[0].createdAt)}` : 'registration open'} />
        <Stat label="Seated" value={fmt(commit?.assigned)} hint={commit ? `${fmt(commit.unallocated)} unallocated · ${fmt(commit.outsidePreference)} outside preference` : 'no committed run'} />
        <Stat label="Sheets read" value={fmt(sheetsRead)} hint={`${fmt(review)} awaiting human review · ${fmt(scoring.rejectedImages)} rejected images`} />
        <Stat label="Latest result revision" value={latestRev ? `#${latestRev.revisionNo}` : '—'} hint={latestRev ? `${latestRev.status} · ${when(latestRev.publishAt)}` : 'nothing scheduled'} />
        <Stat label="Notifications delivered" value={fmt(delivered)} />
        <Stat label="Department deliveries pending" value={fmt(pendingDept)} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Seats by shift</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Shift</TableHead>
                  <TableHead className="text-right">Seats</TableHead>
                  <TableHead className="text-right">Assigned</TableHead>
                  <TableHead className="text-right">Fill</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...shifts.entries()].map(([id, s]) => (
                  <TableRow key={id}>
                    <TableCell>{id}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmt(s.seats)}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmt(s.assigned)}</TableCell>
                    <TableCell className="text-right tabular-nums">{((s.assigned / s.seats) * 100).toFixed(1)}%</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Scoring readiness</CardTitle>
            <CardDescription>{scoring.completeness.complete ? 'Every shift is ready for normalisation.' : 'Not every shift is ready yet.'}</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Shift</TableHead>
                  <TableHead>Key</TableHead>
                  <TableHead className="text-right">Present</TableHead>
                  <TableHead className="text-right">Scored</TableHead>
                  <TableHead className="text-right">Review</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {scoring.completeness.shifts.map((s: any) => (
                  <TableRow key={s.shiftId}>
                    <TableCell>{s.shiftId}</TableCell>
                    <TableCell>
                      v{s.keyVersion} <Status value={s.keyStatus} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{fmt(s.present)}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmt(s.scored)}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmt(s.needsReview)}</TableCell>
                    <TableCell>{s.ready ? <CheckCircle2 className="size-4 text-emerald-600" /> : <XCircle className="text-destructive size-4" />}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function Results() {
  const d = useLoad(async () => ({
    revs: await api('results', '/admin/results/revisions'),
    versions: (await api('scoring', '/admin/scoring/status')).normalisationVersions as any[],
  }));
  const [normVersionId, setNorm] = useState('');
  const [publishAt, setPublishAt] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string>();
  const [selected, setSelected] = useState<number>();
  const merit = useLoad(() => (selected ? api('results', `/admin/results/revisions/${selected}/merit?limit=50`) : Promise.resolve(null)), [selected]);
  useEffect(() => {
    if (d.data && !normVersionId) setNorm(d.data.versions.at(-1)?.id ?? '');
  }, [d.data]);
  async function schedule(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    try {
      await api('results', '/admin/results/revisions', { body: { normVersionId, publishAt: publishAt ? new Date(publishAt).toISOString() : undefined, reason } });
      setReason('');
      await d.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  if (d.loading && !d.data) return <Loading />;
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_1.4fr]">
      <Card>
        <CardHeader>
          <CardTitle>Schedule a revision</CardTitle>
          <CardDescription>Nobody sees it before the minute you choose. Corrections need a reason.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={schedule} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="nv">Normalisation version</Label>
              <select id="nv" className="border-input h-9 rounded-md border bg-transparent px-3 text-sm" value={normVersionId} onChange={(e) => setNorm(e.target.value)}>
                {d.data?.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.version} · {fmt(v.candidates)} candidates · {v.reason}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="pa">Publish at</Label>
              <Input id="pa" type="datetime-local" value={publishAt} onChange={(e) => setPublishAt(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="rs">Reason</Label>
              <Input id="rs" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Result published" />
            </div>
            <ErrorNote message={error} title="Not scheduled" />
            <Button type="submit">Schedule</Button>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Revisions</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <ErrorNote message={d.error} />
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>#</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Publish at</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead className="text-right">Changed</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {d.data?.revs.map((r: any) => (
                <TableRow key={r.id} className="cursor-pointer" onClick={() => setSelected(r.revisionNo)}>
                  <TableCell>{r.revisionNo}</TableCell>
                  <TableCell>
                    <Status value={r.status} />
                  </TableCell>
                  <TableCell>{when(r.publishAt)}</TableCell>
                  <TableCell className="max-w-56 truncate">{r.reason}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.changed == null ? '—' : fmt(r.changed)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {merit.data && (
            <div className="grid gap-2">
              <div className="text-sm font-medium">
                Top of merit list, revision #{merit.data.revisionNo} <span className="text-muted-foreground font-mono text-xs">{merit.data.meritHash.slice(0, 12)}</span>
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Rank</TableHead>
                    <TableHead>Application</TableHead>
                    <TableHead className="text-right">Normalised</TableHead>
                    <TableHead className="text-right">Raw</TableHead>
                    <TableHead>Department</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {merit.data.rows.map((m: any) => (
                    <TableRow key={m.application_no}>
                      <TableCell>{m.rank}</TableCell>
                      <TableCell className="font-mono">{m.application_no}</TableCell>
                      <TableCell className="text-right tabular-nums">{m.normalised.toFixed(2)}</TableCell>
                      <TableCell className="text-right tabular-nums">{m.raw}</TableCell>
                      <TableCell>{m.department_id ? <Badge variant="secondary">{m.department_id}</Badge> : '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Review() {
  const queue = useLoad(() => api('scoring', '/admin/review-queue?limit=20'));
  const [current, setCurrent] = useState<any>();
  const [img, setImg] = useState<string>();
  const [responses, setResponses] = useState('');
  const [error, setError] = useState<string>();
  useEffect(() => {
    const next = queue.data?.items?.[0];
    setCurrent(next);
    setResponses('');
    setImg(undefined);
    if (next) apiBlobUrl('scoring', `/admin/sheets/${next.id}/image?raw=1`).then(setImg, (e) => setError(e.message));
  }, [queue.data]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    try {
      await api('scoring', `/admin/review/${current.id}`, { body: { responses: responses.toUpperCase() } });
      await queue.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  if (queue.loading && !queue.data) return <Loading />;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sheets the machine could not read</CardTitle>
        <CardDescription>{fmt(queue.data?.total)} waiting. Scoring of every other sheet carries on meanwhile.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <ErrorNote message={queue.error ?? error} />
        {!current && <p className="text-muted-foreground text-sm">The review queue is empty.</p>}
        {current && (
          <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
            <div className="bg-background max-h-[560px] overflow-auto rounded-lg border p-2">{img ? <img src={img} alt="Scanned answer sheet" className="w-full" /> : <Loading />}</div>
            <form onSubmit={submit} className="grid content-start gap-4">
              <div className="text-sm">
                <span className="font-mono">{current.application_no}</span> · shift {current.shift_id} · centre {current.centre_code}
              </div>
              <div className="grid gap-2">
                <Label htmlFor="resp">Responses (150 characters, A–D or - for blank)</Label>
                <textarea
                  id="resp"
                  className="border-input min-h-40 rounded-md border bg-transparent p-3 font-mono text-sm"
                  value={responses}
                  onChange={(e) => setResponses(e.target.value.replace(/[^abcdABCD-]/g, ''))}
                />
                <div className="text-muted-foreground text-xs">{responses.length}/150</div>
              </div>
              <Button type="submit" disabled={responses.length !== 150}>
                Submit reading
              </Button>
            </form>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Roster() {
  const [after, setAfter] = useState('');
  const page = useLoad(() => api('allocation', `/admin/roster?limit=50&after=${encodeURIComponent(after)}`), [after]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Seat roster</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <ErrorNote message={page.error} />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Application</TableHead>
              <TableHead>Centre</TableHead>
              <TableHead>Shift</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {page.data?.map((r: any) => (
              <TableRow key={r.application_no}>
                <TableCell className="font-mono">{r.application_no}</TableCell>
                <TableCell>{r.centre_code}</TableCell>
                <TableCell>{r.shift_id}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setAfter('')} disabled={!after}>
            First page
          </Button>
          <Button variant="outline" size="sm" onClick={() => setAfter(page.data?.at(-1)?.application_no ?? '')} disabled={!page.data?.length}>
            Next page
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

const AUDITS: Service[] = ['registration', 'allocation', 'scoring', 'results', 'notifications'];

function Health({ role }: { role: string }) {
  const services = useMemo(() => (role === 'finance' ? (['registration'] as Service[]) : AUDITS), [role]);
  const d = useLoad(async () => {
    const audits = await Promise.all(services.map(async (s) => [s, await api(s, '/_audit/invariants').catch((e) => ({ error: e.message }))] as const));
    const alerts = await api('registration', '/_ops/alerts').catch(() => []);
    return { audits, alerts };
  }, [services]);
  if (d.loading && !d.data) return <Loading />;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Invariants</CardTitle>
          <CardDescription>Checked live against each service's own data.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-1">
          <ErrorNote message={d.error} />
          {d.data?.audits.flatMap(([svc, res]: any) =>
            res.error
              ? [<div key={svc} className="text-destructive text-sm">{svc}: {res.error}</div>]
              : Object.entries(res).map(([name, v]: any) => (
                  <div key={`${svc}.${name}`} className="flex items-center justify-between gap-4 border-b py-1.5 text-sm last:border-0">
                    <span>
                      <span className="text-muted-foreground">{svc} · </span>
                      {name}
                    </span>
                    {v.ok ? <Badge>pass</Badge> : <Badge variant="destructive">{v.count} violations</Badge>}
                  </div>
                )),
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Alerts</CardTitle>
          <CardDescription>Things that need a person: corrupt images, failing deliveries, unreachable candidates.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2">
          {d.data?.alerts.length === 0 && <p className="text-muted-foreground text-sm">No alerts.</p>}
          {d.data?.alerts.slice(0, 30).map((a: any, i: number) => (
            <div key={i} className="grid gap-0.5 rounded-md border p-2 text-sm">
              <div className="flex items-center justify-between gap-2">
                <Badge variant="secondary">{a.kind}</Badge>
                <span className="text-muted-foreground text-xs">{when(a.at)}</span>
              </div>
              <div>{a.message}</div>
              <div className="text-muted-foreground font-mono text-xs">
                {a.service} · trace {a.traceId?.slice(0, 8)}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
