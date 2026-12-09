import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateBottleLabelsPdfBytes,
  LABELS_PER_PDF,
  PDF_LABEL_SPEC,
  splitBottlesIntoPdfBatches,
} from '../src/utils/pdfLabels.js';

function makeSampleBottles(count, refName = 'MONTAROLE UPE 2000') {
  return Array.from({ length: count }, (_, idx) => ({
    id: `ref-1__A-${idx + 1}`,
    bottleId: `A-${idx + 1}`,
    referenceName: refName,
    productionDate: '2026-12-01',
    receivingDate: '2026-12-02',
    expirationDate: '2027-06-01',
  }));
}

test('1. Splits deliveries strictly 8 labels per PDF file', () => {
  assert.equal(LABELS_PER_PDF, 8);

  const b1 = splitBottlesIntoPdfBatches(makeSampleBottles(1));
  assert.equal(b1.length, 1);
  assert.equal(b1[0].count, 1);
  assert.ok(b1[0].filename.endsWith('.pdf'));

  const b8 = splitBottlesIntoPdfBatches(makeSampleBottles(8));
  assert.equal(b8.length, 1);
  assert.equal(b8[0].count, 8);
  assert.equal(b8[0].startBottleId, 'A-1');
  assert.equal(b8[0].endBottleId, 'A-8');

  const b13 = splitBottlesIntoPdfBatches(makeSampleBottles(13));
  assert.equal(b13.length, 2);
  assert.equal(b13[0].count, 8);
  assert.equal(b13[0].startBottleId, 'A-1');
  assert.equal(b13[0].endBottleId, 'A-8');
  assert.equal(b13[1].count, 5);
  assert.equal(b13[1].startBottleId, 'A-9');
  assert.equal(b13[1].endBottleId, 'A-13');
  assert.ok(b13[0].filename.includes('PDF1of2.pdf'));
  assert.ok(b13[1].filename.includes('PDF2of2.pdf'));
});

test('2. Generates valid single-page A4 Portrait PDF 1.4 with calibrated 2x4 label content', () => {
  const bottles = makeSampleBottles(8);
  const bytes = generateBottleLabelsPdfBytes(bottles);
  assert.ok(bytes instanceof Uint8Array);
  assert.ok(bytes.length > 1000);

  const text = new TextDecoder('latin1').decode(bytes);
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.includes('/Count 1'));
  assert.ok(text.includes('/MediaBox [0 0 595.276 841.890]'));
  assert.ok(text.includes('/BaseFont /Helvetica '));
  assert.ok(text.includes('/BaseFont /Helvetica-Bold '));
  assert.ok(text.includes('xref\n'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));

  assert.equal(PDF_LABEL_SPEC.widthMm, 90.0);
  assert.equal(PDF_LABEL_SPEC.heightMm, 61.0);

  for (let i = 1; i <= 8; i++) {
    assert.ok(text.includes(`(A-${i}) Tj`), `Missing label A-${i}`);
  }
  assert.ok(text.includes('(MONTAROLE UPE 2000) Tj'));
  assert.ok(text.includes('(01/12/2026) Tj'));
  assert.ok(text.includes('(02/12/2026) Tj'));
  assert.ok(text.includes('(01/06/2027) Tj'));
  assert.ok(text.includes('(COLA STOCK MANAGEMENT) Tj'));
});

test('3. Auto-scales long reference names and supports accented characters safely', () => {
  const longRef = 'ADHÉSIF POLYURÉTHANE INDUSTRIEL HAUTE RÉSISTANCE 9900-EXTRA';
  const bytes = generateBottleLabelsPdfBytes(makeSampleBottles(2, longRef));
  const text = new TextDecoder('latin1').decode(bytes);
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.includes('/Encoding /WinAnsiEncoding'));
  // Font size should shrink below 13.5 pt for very long names
  assert.ok(!text.includes('/F2 13.5 Tf'));
});

test('4. Rejects empty input and > 8 bottles in a single PDF call', () => {
  assert.throws(() => generateBottleLabelsPdfBytes([]), /At least one bottle/);
  assert.throws(
    () => generateBottleLabelsPdfBytes(makeSampleBottles(9)),
    /supports up to 8 labels/
  );
});
