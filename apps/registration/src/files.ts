import { hashUuid, sha256 } from '@ph/common';

// The only place registration's storage layout lives; tables keep ids or file names, never folders.
export const photoPath = (file: string) => `registration/photos/${file}`;
// Named by (applicant, image bytes): a retried upload of the same image maps to the same file.
export const photoFileFor = (applicantId: string, bytes: Buffer, ext: string) => `${hashUuid(`${applicantId}:${sha256(bytes)}`)}.${ext}`;
export const snapshotPath = (id: string) => `registration/snapshots/${id}.ndjson.gz`;
