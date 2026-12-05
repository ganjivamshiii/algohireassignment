import { useState, type FormEvent } from 'react';
import { ErrorNote, Field, Status } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, login } from '@/lib/api';
import { navigate } from '@/lib/hooks';
import { ResultView } from '@/pages/ResultView';

export default function Home() {
  return (
    <div className="grid gap-6 lg:grid-cols-[1.3fr_1fr]">
      <ResultLookup />
      <Card>
        <CardHeader>
          <CardTitle>Sign in</CardTitle>
          <CardDescription>Candidates use their application number and date of birth.</CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue="candidate">
            <TabsList className="w-full">
              <TabsTrigger value="candidate">Candidate</TabsTrigger>
              <TabsTrigger value="staff">Staff</TabsTrigger>
            </TabsList>
            <TabsContent value="candidate">
              <LoginForm fields={[['applicationNo', 'Application number', 'PH26000001'], ['dob', 'Date of birth', 'YYYY-MM-DD']]} to="/candidate" />
            </TabsContent>
            <TabsContent value="staff">
              <LoginForm fields={[['username', 'Username', 'admin'], ['password', 'Password', '']]} to="/staff" />
              <p className="text-muted-foreground mt-4 text-xs">Demo: admin/admin123 · expert/expert123 · finance/finance123 · hub01/hub123</p>
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </div>
  );
}

function LoginForm({ fields, to }: { fields: [string, string, string][]; to: string }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await login(values);
      navigate(to);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="grid gap-4 pt-2">
      {fields.map(([name, label, placeholder]) => (
        <div key={name} className="grid gap-2">
          <Label htmlFor={name}>{label}</Label>
          <Input id={name} type={name === 'password' ? 'password' : 'text'} placeholder={placeholder} value={values[name] ?? ''} onChange={(e) => setValues({ ...values, [name]: e.target.value })} required />
        </div>
      ))}
      <ErrorNote message={error} title="Could not sign in" />
      <Button type="submit" disabled={busy}>
        Sign in
      </Button>
    </form>
  );
}

function ResultLookup() {
  const [no, setNo] = useState('');
  const [dob, setDob] = useState('');
  const [result, setResult] = useState<any>();
  const [error, setError] = useState<string>();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setResult(undefined);
    setError(undefined);
    try {
      setResult(await api('results', `/results/${encodeURIComponent(no.trim())}?dob=${encodeURIComponent(dob.trim())}`, { auth: false }));
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Check your result</CardTitle>
        <CardDescription>Results appear at the announced minute for everyone at once.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div className="grid gap-2">
            <Label htmlFor="r-no">Application number</Label>
            <Input id="r-no" value={no} onChange={(e) => setNo(e.target.value)} placeholder="PH26000001" required />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="r-dob">Date of birth</Label>
            <Input id="r-dob" value={dob} onChange={(e) => setDob(e.target.value)} placeholder="YYYY-MM-DD" required />
          </div>
          <Button type="submit">Look up</Button>
        </form>
        <ErrorNote message={error} title="No result" />
        {result && <ResultView result={result} />}
        {!result && !error && (
          <div className="text-muted-foreground grid grid-cols-3 gap-4 rounded-lg border border-dashed p-4 text-sm">
            <Field label="Marks">—</Field>
            <Field label="Rank">—</Field>
            <Field label="Status">
              <Status value="NOT_LOOKED_UP" />
            </Field>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
