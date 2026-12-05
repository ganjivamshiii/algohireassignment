import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

export interface CardContent {
  applicationNo: string;
  name: string;
  dob: string;
  version: number;
  centreCode: string;
  centreName: string;
  centreAddress: string;
  shiftLabel: string;
  seatNo: number;
  groundFloor: boolean;
  scribe: boolean;
  verifyUrl: string;
  photo?: Buffer;
}

export async function renderAdmitCard(c: CardContent): Promise<Buffer> {
  const qr = await QRCode.toBuffer(c.verifyUrl, { margin: 1, width: 160 });
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  const chunks: Buffer[] = [];
  doc.on('data', (b: Buffer) => chunks.push(b));
  const done = new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));

  doc.fontSize(16).text('Saptagiri State Recruitment Board', { align: 'center' });
  doc.fontSize(12).text('Written Examination 2026: Admit Card', { align: 'center' });
  doc.moveDown(0.3).fontSize(9).fillColor('#555').text(`Card version ${c.version}. Only the latest version is valid; scan the QR code to check.`, { align: 'center' });
  doc.fillColor('#000').moveDown();

  const top = doc.y;
  if (c.photo) {
    try {
      doc.image(c.photo, 420, top, { fit: [120, 150] });
    } catch {
      doc.rect(420, top, 120, 150).stroke().fontSize(9).text('Photo unavailable', 430, top + 70);
    }
  } else {
    doc.rect(420, top, 120, 150).stroke().fontSize(9).text('No photo on file', 435, top + 70);
  }
  doc.image(qr, 420, top + 165, { width: 120 });

  doc.fontSize(11);
  const row = (k: string, v: string) => doc.font('Helvetica-Bold').text(`${k}: `, 40, doc.y, { continued: true }).font('Helvetica').text(v);
  doc.y = top;
  row('Application No', c.applicationNo);
  row('Name', c.name);
  row('Date of birth', c.dob);
  row('Shift', c.shiftLabel);
  row('Centre', `${c.centreCode}, ${c.centreName}`);
  row('Address', c.centreAddress);
  row('Seat', `${c.seatNo}${c.groundFloor ? ' (ground floor)' : ''}`);
  if (c.scribe) row('Scribe', 'Approved');
  doc.moveDown(2).fontSize(9).text(`Verify: ${c.verifyUrl}`, 40, 360);
  doc.end();
  return done;
}
