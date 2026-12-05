import { Download, FileText, RefreshCw, Upload } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ErrorNote, Field, Loading, Status, when } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type Session } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { ResultView } from '@/pages/ResultView';

const returnUrl = () => `${window.location.origin}/#/candidate`;

export default function Candidate({ session }: { session: Session }) {
  const id = session.applicantId!;
  const profile = useLoad(() => api('registration', `/applicants/${id}`), [id]);
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{profile.data?.name ?? 'Your application'}</h1>
        <p className="text-muted-foreground text-sm">{session.applicationNo}</p>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <ApplicationCard profile={profile} />
        <AdmitCard id={id} />
        <SheetCard no={session.applicationNo!} applicantId={id} />
        <MyResult no={session.applicationNo!} />
      </div>
    </div>
  );
}

function ApplicationCard({ profile }: { profile: ReturnType<typeof useLoad<any>> }) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const a = profile.data;
  async function pay() {
    setBusy(true);
    try {
      const r = await api('registration', `/applicants/${a.id}/payments`, { body: {} });
      if (r.payUrl) window.location.href = `${r.payUrl}?return=${encodeURIComponent(returnUrl())}`;
      else await profile.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function photo(file: File) {
    const b64 = await new Promise<string>((res) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result).split(',')[1]);
      fr.readAsDataURL(file);
    });
    try {
      await api('registration', `/applicants/${a.id}/photo`, { body: { imageBase64: b64, contentType: file.type } });
      await profile.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Application</CardTitle>
        <CardDescription>Exam fee ₹500. If a payment is interrupted, paying again resumes the same order.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {profile.loading && !a && <Loading />}
        <ErrorNote message={profile.error ?? error} />
        {a && (
          <>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Date of birth">{a.dob}</Field>
              <Field label="District preferences">{a.districtPrefs.join(', ')}</Field>
              <Field label="Fee">
                <Status value={a.feeStatus} />
              </Field>
              <Field label="Accessibility">{a.pwd ? 'Ground floor seat' : 'None'}</Field>
              <Field label="Photo">version {a.photoVersion}</Field>
            </div>
            <div className="flex flex-wrap gap-2">
              {a.feeStatus !== 'PAID' && a.feeStatus !== 'SETTLED' && (
                <Button onClick={pay} disabled={busy}>
                  Pay ₹500
                </Button>
              )}
              <Button variant="outline" asChild>
                <label className="cursor-pointer">
                  <Upload /> Update photo
                  <input type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => e.target.files?.[0] && photo(e.target.files[0])} />
                </label>
              </Button>
              <Button variant="ghost" onClick={profile.reload}>
                <RefreshCw /> Refresh
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function AdmitCard({ id }: { id: string }) {
  const card = useLoad(() => api('allocation', `/applicants/${id}/admit-card`), [id]);
  const c = card.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Admit card</CardTitle>
        <CardDescription>A new card is issued if your photo or centre changes; only the latest one is valid.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {card.loading && !c && <Loading />}
        <ErrorNote message={card.error} />
        {c && (
          <div className="grid grid-cols-2 gap-4">
            <Field label="Status">
              <Status value={c.state} />
            </Field>
            <Field label="Version">{c.version ?? '—'}</Field>
            {c.state === 'QUEUED' && <Field label="Cards ahead of yours">{c.cardsAhead?.toLocaleString('en-IN')}</Field>}
            {c.state === 'READY' && <Field label="Generated">{when(c.generatedAt)}</Field>}
            {c.state === 'REVOKED' && <Field label="Reason">{c.reason}</Field>}
          </div>
        )}
        <div className="flex gap-2">
          {c?.downloadUrl && (
            <Button asChild>
              <a href={c.downloadUrl} target="_blank" rel="noreferrer">
                <Download /> Download PDF
              </a>
            </Button>
          )}
          <Button variant="ghost" onClick={card.reload}>
            <RefreshCw /> Refresh
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function SheetCard({ no }: { no: string; applicantId: string }) {
  const sheet = useLoad(() => api('scoring', `/candidates/${no}/sheet`).catch((e) => (e.status === 404 ? null : Promise.reject(e))), [no]);
  const [q, setQ] = useState('');
  const [answer, setAnswer] = useState('');
  const [msg, setMsg] = useState<string>();
  const [error, setError] = useState<string>();
  const s = sheet.data;
  const latest = s?.scores?.at(-1);
  async function object(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    try {
      const o = await api('scoring', '/objections', { body: { q: Number(q), claimedAnswer: answer.toUpperCase() } });
      const p = await api('registration', `/applicants/${o.applicantId}/payments`, { body: { objectionId: o.id } });
      setMsg(`Objection on question ${q} filed. Pay ₹100 to submit it.`);
      if (p.payUrl) window.location.href = `${p.payUrl}?return=${encodeURIComponent(returnUrl())}`;
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Answer sheet</CardTitle>
        <CardDescription>Your scanned sheet and marks against each version of the answer key.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {sheet.loading && s === undefined && <Loading />}
        <ErrorNote message={sheet.error} />
        {s === null && <p className="text-muted-foreground text-sm">No answer sheet on record yet.</p>}
        {s && (
          <>
            <div className="grid grid-cols-3 gap-4">
              <Field label="Read by">{s.readBy}</Field>
              <Field label="Shift">{s.shiftId}</Field>
              <Field label="Flag">{s.flag ? <Status value={s.flag} /> : 'None'}</Field>
              <Field label="Marks (latest key)">{latest ? latest.raw : '—'}</Field>
              <Field label="Correct / wrong / blank">{latest ? `${latest.correct} / ${latest.wrong} / ${latest.blank}` : '—'}</Field>
              <Field label="Key">{latest ? `v${latest.keyVersion} ${latest.keyStatus}` : '—'}</Field>
            </div>
            <Button variant="outline" asChild className="w-fit">
              <a href={s.imageUrl} target="_blank" rel="noreferrer">
                <FileText /> View scanned sheet
              </a>
            </Button>
            <form onSubmit={object} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <div className="grid gap-2">
                <Label htmlFor="q">Question</Label>
                <Input id="q" inputMode="numeric" value={q} onChange={(e) => setQ(e.target.value)} placeholder="1–150" required />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="ans">Correct answer is</Label>
                <Input id="ans" value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="A, B, C or D" maxLength={1} required />
              </div>
              <Button type="submit" variant="secondary">
                Object (₹100)
              </Button>
            </form>
            {msg && <p className="text-sm">{msg}</p>}
            <ErrorNote message={error} title="Objection not filed" />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function MyResult({ no }: { no: string }) {
  const r = useLoad(() => api('results', `/results/${no}`).catch((e) => (e.status === 404 ? null : Promise.reject(e))), [no]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Result</CardTitle>
        <CardDescription>Every revision is listed with its reason.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {r.loading && r.data === undefined && <Loading />}
        <ErrorNote message={r.error} />
        {r.data === null && <p className="text-muted-foreground text-sm">Not published yet.</p>}
        {r.data && <ResultView result={r.data} />}
      </CardContent>
    </Card>
  );
}
