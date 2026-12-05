import { Field, Status, when } from '@/components/common';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function ResultView({ result }: { result: any }) {
  const c = result.current;
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-4 rounded-lg border p-4 sm:grid-cols-4">
        <Field label="Normalised marks">{c.normalised?.toFixed?.(2) ?? c.normalised}</Field>
        <Field label="Raw marks">{c.raw}</Field>
        <Field label="Rank">{c.rank?.toLocaleString('en-IN')}</Field>
        <Field label="Selected for">{c.selectedFor ? <Badge>{c.selectedFor}</Badge> : <span className="text-muted-foreground">Not selected</span>}</Field>
      </div>
      {result.revisions.length > 1 && (
        <div className="grid gap-2">
          <div className="text-sm font-medium">Revision history</div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Revision</TableHead>
                <TableHead>Published</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead className="text-right">Marks</TableHead>
                <TableHead className="text-right">Rank</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.revisions.map((r: any) => (
                <TableRow key={r.revisionNo}>
                  <TableCell>#{r.revisionNo}</TableCell>
                  <TableCell>{when(r.publishedAt)}</TableCell>
                  <TableCell className="max-w-xs truncate whitespace-normal">{r.reason}</TableCell>
                  <TableCell className="text-right tabular-nums">{Number(r.normalised).toFixed(2)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.rank}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <div className="text-muted-foreground flex items-center gap-2 text-xs">
        <Status value={result.status} /> Revision #{c.revisionNo ?? result.revisions.at(-1)?.revisionNo}
        {c.reason && <span>· {c.reason}</span>}
      </div>
    </div>
  );
}
