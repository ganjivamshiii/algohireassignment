import { setActor } from './trace';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from './env';

/**
 * Stateless JWT auth shared by all services. Tokens are HMAC-signed with a
 * shared secret, so any service can verify a token minted by another.
 */

export type Role = 'candidate' | 'admin' | 'finance' | 'hub' | 'expert' | 'department' | 'system';

export interface Principal {
  sub: string;
  role: Role;
  applicantId?: string;
  applicationNo?: string;
  departmentId?: string;
  hubId?: string;
}

declare global {
  namespace Express {
    interface Request {
      principal?: Principal;
    }
  }
}

export function signToken(p: Principal, ttl: string | number = '12h'): string {
  return jwt.sign(p, env.jwtSecret, { expiresIn: ttl as any });
}

/**
 * Populates `req.principal` when a valid bearer token is present. Never rejects:
 * routes opt into protection via `requireRole`, so public routes keep working.
 */
export function authenticate(req: Request, _res: Response, next: NextFunction): void {
  const h = req.headers.authorization;
  if (h?.startsWith('Bearer ')) {
    try {
      req.principal = jwt.verify(h.slice(7), env.jwtSecret) as Principal;
      setActor(`${req.principal.role}:${req.principal.sub}`);
    } catch {
      // Invalid/expired token is treated as anonymous; requireRole turns that into a 401.
    }
  }
  next();
}

/** 401 without a principal, 403 for the wrong role. `system` (service-to-service) passes every check. */
export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const p = req.principal;
    if (!p) return void res.status(401).json({ error: 'unauthenticated' });
    if (p.role !== 'system' && !roles.includes(p.role)) return void res.status(403).json({ error: 'forbidden' });
    next();
  };
}

/** Row-level check: candidates may only see their own applicant record; listed staff roles see all. */
export function canSeeApplicant(p: Principal | undefined, applicantId: string, staff: Role[] = ['admin', 'system']): boolean {
  if (!p) return false;
  if (p.role === 'candidate') return p.applicantId === applicantId;
  return staff.includes(p.role) || p.role === 'system';
}
