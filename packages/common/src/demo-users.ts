import type { Role } from './auth';

// Fixed uuids so a staff login has a stable identity like any other row (demo accounts, not a user table).
export const DEMO_STAFF: { id: string; username: string; password: string; role: Role; departmentId?: string; hubId?: string }[] = [
  { id: '75629727-b8e7-4bf9-83bd-d24c63119394', username: 'admin', password: 'admin123', role: 'admin' },
  { id: 'a5593c54-4382-4c52-bb06-68436a6ce2eb', username: 'finance', password: 'finance123', role: 'finance' },
  { id: '37996e42-349a-4269-b0e4-1191445e0766', username: 'expert', password: 'expert123', role: 'expert' },
  { id: '6c2eccb3-0d85-4944-8445-ff689381409c', username: 'hub01', password: 'hub123', role: 'hub', hubId: 'HUB01' },
  { id: '56fa04a0-c826-4aa2-8763-311b8182cd3d', username: 'dept01', password: 'dept123', role: 'department', departmentId: 'DEPT01' },
];
