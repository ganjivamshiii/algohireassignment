export type Service = 'registration' | 'allocation' | 'scoring' | 'results' | 'notifications';

export interface Session {
  token: string;
  role: string;
  applicantId?: string;
  staffId?: string;
  applicationNo?: string;
  username?: string;
}

const KEY = 'ph.session';

export function getSession(): Session | null {
  const raw = localStorage.getItem(KEY);
  return raw ? (JSON.parse(raw) as Session) : null;
}

export function setSession(s: Session | null) {
  if (s) localStorage.setItem(KEY, JSON.stringify(s));
  else localStorage.removeItem(KEY);
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) {
    super(message);
  }
}

export async function api<T = any>(service: Service, path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const s = getSession();
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.auth !== false && s) headers.authorization = `Bearer ${s.token}`;
  const res = await fetch(`/api/${service}${path}`, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  const body = text ? safeJson(text) : undefined;
  if (!res.ok) throw new ApiError(res.status, (body as any)?.message ?? (body as any)?.error ?? res.statusText, body);
  return body as T;
}

export async function apiBlobUrl(service: Service, path: string) {
  const s = getSession();
  const res = await fetch(`/api/${service}${path}`, { headers: s ? { authorization: `Bearer ${s.token}` } : {} });
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  return URL.createObjectURL(await res.blob());
}

function safeJson(t: string) {
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
}

export async function login(body: Record<string, string>): Promise<Session> {
  const r = await api<any>('registration', '/auth/login', { body, auth: false });
  const s: Session = { token: r.token, role: r.role, applicantId: r.applicantId, staffId: r.staffId, applicationNo: body.applicationNo, username: body.username };
  setSession(s);
  return s;
}
