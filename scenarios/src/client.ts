// Propagates the trace id on every call so a scenario's requests can be followed across services.
import { randomUUID } from 'node:crypto';

export const urls = {
  registration: process.env.REGISTRATION_URL ?? 'http://localhost:3001',
  allocation: process.env.ALLOCATION_URL ?? 'http://localhost:3002',
  gateway: process.env.GATEWAY_SIM_URL ?? 'http://localhost:4001',
  scoring: process.env.SCORING_URL ?? 'http://localhost:3003',
  hub: process.env.HUB_SIM_URL ?? 'http://localhost:4002',
  results: process.env.RESULTS_URL ?? 'http://localhost:3004',
  notifications: process.env.NOTIFICATIONS_URL ?? 'http://localhost:3005',
  sms: process.env.SMS_SIM_URL ?? 'http://localhost:4003',
  whatsapp: process.env.WHATSAPP_SIM_URL ?? 'http://localhost:4004',
  dept: process.env.DEPT_SIM_URL ?? 'http://localhost:4005',
  // The nginx front door the browser uses, so uploads are tested through its limits too.
  web: process.env.WEB_URL ?? 'http://localhost:8080',
};

export interface Res<T = any> {
  status: number;
  body: T;
}

export let traceId: string = randomUUID();
export function newTrace(id?: string) {
  traceId = id ?? randomUUID();
  return traceId;
}

export async function call<T = any>(
  method: string,
  url: string,
  opts: { token?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<Res<T>> {
  const res = await fetch(url, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-trace-id': traceId,
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
  });
  const text = await res.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
  }
  return { status: res.status, body };
}

export async function loginStaff(username = 'admin', password = 'admin123'): Promise<string> {
  const r = await call('POST', `${urls.registration}/auth/login`, { body: { username, password } });
  if (r.status !== 200) throw new Error(`staff login failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.token;
}

export async function loginCandidate(applicationNo: string, dob: string): Promise<{ token: string; applicantId: string }> {
  const r = await call('POST', `${urls.registration}/auth/login`, { body: { applicationNo, dob } });
  if (r.status !== 200) throw new Error(`candidate login failed: ${r.status}`);
  return { token: r.body.token, applicantId: r.body.applicantId };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(what: string, fn: () => Promise<T | undefined | false | null>, timeoutMs = 60_000, everyMs = 500): Promise<T> {
  const until = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < until) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(everyMs);
  }
  throw new Error(`timed out waiting for: ${what}${last ? ` (last error: ${(last as Error).message})` : ''}`);
}

export async function waitHealthy(only?: (keyof typeof urls)[]) {
  for (const [name, u] of Object.entries(urls).filter(([n]) => !only || only.includes(n as keyof typeof urls))) await waitFor(`${name} healthy`, async () => (await call('GET', `${u}/health`)).status === 200, 120_000, 1000);
}
