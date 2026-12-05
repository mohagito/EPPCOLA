import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import {
  buildLabelExcelFilename,
  dateStrToExcelSerial,
  generateBottleLabelsWorkbookBuffer,
  LABEL_SPEC,
  LABELS_PER_EXCEL,
  splitBottlesIntoLabelBatches,
} from '../src/utils/excelLabels.js';

function makeSampleBottles(count, referenceName = 'MONTAROLE UPE 2000') {
  return Array.from({ length: count }, (_, idx) => ({
    id: `ref-001__A-${idx + 1}`,
    bottleId: `A-${idx + 1}`,
    referenceId: 'ref-001',
    referenceName,
    liveReferenceName: referenceName,
    productionDate: '2026-12-01',
    receivingDate: '2026-12-02',
    expirationDate: '2027-06-01',
  }));
}

test('1. Splits deliveries strictly into 8 labels per Excel file', () => {
  const b1 = splitBottlesIntoLabelBatches(makeSampleBottles(1));
  assert.equal(b1.length, 1);
  assert.equal(b1[0].count, 1);
  assert.equal(b1[0].filename, 'COLA_Labels_MONTAROLE_UPE_2000_A-1.xlsx');

  const b8 = splitBottlesIntoLabelBatches(makeSampleBottles(8));
  assert.equal(b8.length, 1);
  assert.equal(b8[0].count, 8);
  assert.equal(b8[0].startBottleId, 'A-1');
  assert.equal(b8[0].endBottleId, 'A-8');
  assert.equal(b8[0].filename, 'COLA_Labels_MONTAROLE_UPE_2000_A-1_to_A-8.xlsx');

  const b13 = splitBottlesIntoLabelBatches(makeSampleBottles(13));
  assert.equal(b13.length, 2);
  assert.equal(b13[0].count, 8);
  assert.equal(b13[0].startBottleId, 'A-1');
  assert.equal(b13[0].endBottleId, 'A-8');
  assert.equal(b13[1].count, 5);
  assert.equal(b13[1].startBottleId, 'A-9');
  assert.equal(b13[1].endBottleId, 'A-13');
  assert.match(b13[0].filename, /Sheet1of2\.xlsx$/);
  assert.match(b13[1].filename, /Sheet2of2\.xlsx$/);

  const b25 = splitBottlesIntoLabelBatches(makeSampleBottles(25));
  assert.equal(b25.length, 4);
  assert.deepEqual(
    b25.map((x) => x.count),
    [8, 8, 8, 1]
  );
});

test('2. Converts YYYY-MM-DD dates to exact Excel serial numbers', () => {
  assert.equal(dateStrToExcelSerial('2026-12-01'), 46357);
  assert.equal(dateStrToExcelSerial('2026-12-02'), 46358);
  assert.equal(dateStrToExcelSerial('2027-06-01'), 46539);
  assert.equal(dateStrToExcelSerial('invalid'), null);
});

test('3. Generates valid single-tab 97mm x 67.7mm OOXML .xlsx with max 8 labels', async () => {
  const batches = splitBottlesIntoLabelBatches(makeSampleBottles(13));
  const buf1 = await generateBottleLabelsWorkbookBuffer(batches[0].bottles);
  const buf2 = await generateBottleLabelsWorkbookBuffer(batches[1].bottles);

  assert.ok(buf1 instanceof Uint8Array && buf1.byteLength > 1000);
  assert.ok(buf2 instanceof Uint8Array && buf2.byteLength > 1000);

  // Inspect OOXML archive of Sheet 1 (8 labels: A-1..A-8)
  const zip1 = await JSZip.loadAsync(buf1);
  const files = Object.keys(zip1.files)
    .filter((k) => !zip1.files[k].dir)
    .sort();
  assert.deepEqual(files, [
    '[Content_Types].xml',
    '_rels/.rels',
    'xl/_rels/workbook.xml.rels',
    'xl/styles.xml',
    'xl/workbook.xml',
    'xl/worksheets/sheet1.xml',
  ]);

  const workbookXml = await zip1.file('xl/workbook.xml').async('string');
  // Strictly ONE sheet tab named PRINT LABELS
  const sheetMatches = workbookXml.match(/<sheet\s/g) || [];
  assert.equal(sheetMatches.length, 1);
  assert.ok(workbookXml.includes('name="PRINT LABELS"'));
  assert.ok(workbookXml.includes("'PRINT LABELS'!$A$1:$I$48"));

  const sheetXml1 = await zip1.file('xl/worksheets/sheet1.xml').async('string');
  assert.ok(sheetXml1.includes('showGridLines="0"'));
  assert.ok(sheetXml1.includes('paperSize="9"'));
  assert.ok(sheetXml1.includes('scale="100"'));
  assert.ok(sheetXml1.includes('orientation="portrait"'));

  // All 8 bottle IDs A-1..A-8 present, A-9 NOT present in file 1
  for (let i = 1; i <= 8; i++) {
    assert.ok(sheetXml1.includes(`<t>A-${i}</t>`), `Expected A-${i} in batch 1`);
  }
  assert.ok(!sheetXml1.includes('<t>A-9</t>'));
  assert.ok(sheetXml1.includes('<t>MONTAROLE UPE 2000</t>'));
  assert.ok(sheetXml1.includes('<t>Production date</t>'));
  assert.ok(sheetXml1.includes('<t>Receiving date</t>'));
  assert.ok(sheetXml1.includes('<t>Expiration date</t>'));
  assert.ok(sheetXml1.includes('<t>COLA STOCK MANAGEMENT</t>'));
  assert.ok(sheetXml1.includes('<v>46357</v>')); // 01/12/2026
  assert.ok(sheetXml1.includes('<v>46358</v>')); // 02/12/2026
  assert.ok(sheetXml1.includes('<v>46539</v>')); // 01/06/2027

  // Styles use dd/mm/yyyy format
  const stylesXml = await zip1.file('xl/styles.xml').async('string');
  assert.ok(stylesXml.includes('formatCode="dd/mm/yyyy"'));

  // Inspect Batch 2 (5 labels: A-9..A-13 -> 3 grid rows -> 36 Excel rows)
  const zip2 = await JSZip.loadAsync(buf2);
  const wbXml2 = await zip2.file('xl/workbook.xml').async('string');
  assert.ok(wbXml2.includes("'PRINT LABELS'!$A$1:$I$36"));
  const sheetXml2 = await zip2.file('xl/worksheets/sheet1.xml').async('string');
  for (let i = 9; i <= 13; i++) {
    assert.ok(sheetXml2.includes(`<t>A-${i}</t>`), `Expected A-${i} in batch 2`);
  }
  assert.ok(!sheetXml2.includes('<t>A-8</t>'));

  // Calibrated spec constants match 97mm x 67.7mm
  assert.equal(LABEL_SPEC.widthMm, 97.0);
  assert.equal(LABEL_SPEC.heightMm, 67.7);
  assert.equal(LABELS_PER_EXCEL, 8);
});

test('4. Rejects > 8 bottles in a single workbook call and empty input', async () => {
  await assert.rejects(
    () => generateBottleLabelsWorkbookBuffer(makeSampleBottles(9)),
    /up to 8 labels/i
  );
  await assert.rejects(
    () => generateBottleLabelsWorkbookBuffer([]),
    /At least one bottle/i
  );
  assert.equal(buildLabelExcelFilename([]), 'COLA_Bottle_Labels.xlsx');
});
