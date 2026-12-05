// The only place scoring's storage layout lives; files are named by the id of the row they belong to.
export const sheetImagePath = (sheetId: string) => `scoring/omr-sheets/${sheetId}.svg`;
export const normalisationSnapshotPath = (normVersionId: string) => `scoring/normalisation-snapshots/${normVersionId}.ndjson.gz`;
