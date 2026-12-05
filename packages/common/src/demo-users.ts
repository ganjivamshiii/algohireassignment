import type { Role } from './auth';

export const DEMO_STAFF: { username: string; password: string; role: Role; departmentId?: string; hubId?: string }[] = [
  { username: 'admin', password: 'admin123', role: 'admin' },
  { username: 'finance', password: 'finance123', role: 'finance' },
  { username: 'expert', password: 'expert123', role: 'expert' },
  { username: 'hub01', password: 'hub123', role: 'hub', hubId: 'HUB01' },
  { username: 'dept01', password: 'dept123', role: 'department', departmentId: 'DEPT01' },
];
