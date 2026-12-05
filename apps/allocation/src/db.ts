import { createDb } from '@ph/common';

export const SCHEMA = 'allocation';
export const { pool, db } = createDb({ max: Number(process.env.DB_POOL ?? 10) });

export const CARD_QUEUE = 'admitcards';
/** Urgent reissues get their own queue and worker slots so they never wait behind a bulk chunk in progress. */
export const URGENT_CARD_QUEUE = 'admitcards.urgent';
export const ALLOCATION_QUEUE = 'allocation.runs';
export const CARD_CHUNK = 500;
export const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL ?? 'http://localhost:3002';

export const DISTRICTS = [
  'Saptagiri Nagar', 'Anantapur', 'Bhadrachalam', 'Chandragiri', 'Devarakonda', 'Eluru', 'Gooty', 'Hanamkonda', 'Ichapuram', 'Jangaon',
  'Kadiri', 'Lakkavaram', 'Madanapalle', 'Nandyal', 'Ongole', 'Palakonda', 'Rayachoti', 'Srikakulam', 'Tadipatri', 'Udayagiri',
  'Vinukonda', 'Warangal Rural', 'Yellandu', 'Zaheerabad', 'Addanki', 'Bapatla', 'Chirala', 'Dharmavaram', 'Giddalur', 'Hindupur',
];
