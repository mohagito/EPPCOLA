import JSZip from 'jszip';

export const LABELS_PER_EXCEL = 8;
export const LABEL_COLUMNS_PER_SHEET = 2;
export const LABEL_ROWS_PER_SHEET = 4;

// Calibrated 97.0 mm × 67.7 mm layout for A4 Portrait (210 × 297 mm)
// Horizontal: 6.0 mm left + 97.0 mm label + 4.0 mm gutter + 97.0 mm label + 6.0 mm right = 210.0 mm
// Vertical:   13.1 mm top + 4 × 67.7 mm labels (270.8 mm) + 13.1 mm bottom = 297.0 mm
export const LABEL_SPEC = Object.freeze({
  widthMm: 97.0,
  heightMm: 67.7,
  gutterMm: 4.0,
  marginLeftMm: 6.0,
  marginRightMm: 6.0,
  marginTopMm: 13.1,
  marginBottomMm: 13.1,
  labelsPerExcel: LABELS_PER_EXCEL,
  columns: LABEL_COLUMNS_PER_SHEET,
  rows: LABEL_ROWS_PER_SHEET,
  sheetName: 'PRINT LABELS',
  footerText: 'COLA STOCK MANAGEMENT',
});

// 12 rows per label summing to exactly 192.0 pt (67.73 mm)
const LABEL_ROW_HEIGHTS = [
  6.5,  // +0  Top outer padding
  26.0, // +1  Reference Name (14 pt Bold)
  6.0,  // +2  Gap + Horizontal Line 1
  44.5, // +3  Bottle ID (26 pt Bold)
  4.0,  // +4  Gap + Horizontal Line 2
  8.0,  // +5  Padding above dates
  19.0, // +6  Production date
  19.0, // +7  Receiving date
  19.0, // +8  Expiration date
  8.0,  // +9  Gap + Horizontal Line 3
  26.0, // +10 Footer (COLA STOCK MANAGEMENT)
  6.0,  // +11 Bottom outer padding
];
const LABEL_ROW_COUNT = LABEL_ROW_HEIGHTS.length; // 12

// Column widths in Excel character units matching 97.0 mm per label + 4.0 mm center gutter
// 1 label = 2.6 + 25.0 + 21.2 + 2.6 = 51.4 chars (~97.0 mm)
// Gutter  = 2.1 chars (~4.0 mm)
const SHEET_COLUMN_WIDTHS = [
  2.6,  // A: Left label left padding
  25.0, // B: Left label description col
  21.2, // C: Left label value col
  2.6,  // D: Left label right padding
  2.1,  // E: Center gutter (4.0 mm)
  2.6,  // F: Right label left padding
  25.0, // G: Right label description col
  21.2, // H: Right label value col
  2.6,  // I: Right label right padding
];

const COL_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'];
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Converts a YYYY-MM-DD calendar date string to an Excel serial date number
 * (1900 date system, UTC-safe, zero timezone drift).
 */
export function dateStrToExcelSerial(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const excelEpochMs = Date.UTC(1899, 11, 30);
  return Math.round((utcMs - excelEpochMs) / 86400000);
}

/**
 * Sanitizes a reference name or Bottle ID for safe cross-platform Excel filenames.
 */
function sanitizeFilenamePart(str, fallback = 'LABELS') {
  const clean = String(str ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return clean || fallback;
}

/**
 * Normalizes a bottle object from Firestore/React state into the fields needed for a label.
 */
function normalizeBottleForLabel(bottle) {
  const referenceName = String(
    bottle?.liveReferenceName || bottle?.referenceName || ''
  ).trim();
  const bottleId = String(bottle?.bottleId || '').trim();
  return {
    bottleId,
    referenceName,
    productionDate: String(bottle?.productionDate || '').trim(),
    receivingDate: String(bottle?.receivingDate || '').trim(),
    expirationDate: String(bottle?.expirationDate || '').trim(),
  };
}

/**
 * Builds a clean filename for an Excel label batch (up to 8 labels).
 */
export function buildLabelExcelFilename(bottles, partIndex = 0, totalParts = 1) {
  const normalized = bottles.map(normalizeBottleForLabel).filter((b) => b.bottleId);
  if (normalized.length === 0) return 'COLA_Bottle_Labels.xlsx';

  const uniqueRefs = new Set(normalized.map((b) => b.referenceName).filter(Boolean));
  const refPart =
    uniqueRefs.size === 1
      ? sanitizeFilenamePart([...uniqueRefs][0], 'COLA')
      : 'MIXED_REFS';

  const firstId = sanitizeFilenamePart(normalized[0].bottleId, '1');
  const lastId = sanitizeFilenamePart(normalized[normalized.length - 1].bottleId, firstId);
  const rangePart = firstId === lastId ? firstId : `${firstId}_to_${lastId}`;
  const partSuffix = totalParts > 1 ? `_Sheet${partIndex + 1}of${totalParts}` : '';

  return `COLA_Labels_${refPart}_${rangePart}${partSuffix}.xlsx`;
}

/**
 * Splits any list of bottles into ordered sheets/files of at most 8 labels per Excel workbook.
 */
export function splitBottlesIntoLabelBatches(bottles) {
  if (!Array.isArray(bottles) || bottles.length === 0) return [];
  const normalized = bottles.map(normalizeBottleForLabel).filter((b) => b.bottleId);
  if (normalized.length === 0) return [];

  const totalParts = Math.ceil(normalized.length / LABELS_PER_EXCEL);
  const batches = [];

  for (let i = 0; i < totalParts; i++) {
    const slice = normalized.slice(i * LABELS_PER_EXCEL, (i + 1) * LABELS_PER_EXCEL);
    batches.push({
      partNumber: i + 1,
      totalParts,
      bottles: slice,
      count: slice.length,
      startBottleId: slice[0].bottleId,
      endBottleId: slice[slice.length - 1].bottleId,
      filename: buildLabelExcelFilename(slice, i, totalParts),
    });
  }

  return batches;
}

/**
 * Builds xl/styles.xml with exact typography, fills, borders, alignments, and dd/mm/yyyy numFmt
 * matching the approved reference label design.
 *
 * Style indices (cellXfs):
 *   0  - Default (clean sheet background)
 *   1  - White fill, no border (label interior empty)
 *   2  - White fill, top outer border
 *   3  - White fill, bottom outer border
 *   4  - White fill, left outer border
 *   5  - White fill, right outer border
 *   6  - White fill, top + left outer corner
 *   7  - White fill, top + right outer corner
 *   8  - White fill, bottom + left outer corner
 *   9  - White fill, bottom + right outer corner
 *   10 - White fill, inner separator line (medium bottom #1E293B)
 *   11 - Reference Name: Arial 14pt Bold #161E2E, center/middle, shrinkToFit
 *   12 - Bottle ID: Arial 26pt Bold #161E2E, center/middle
 *   13 - Date Caption: Arial 10.5pt Regular #3B4554, left/middle
 *   14 - Date Value: Arial 10.5pt Bold #161E2E, right/middle, dd/mm/yyyy
 *   15 - Footer: Arial 10pt Bold #161E2E, center/middle
 */
function buildStylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="dd/mm/yyyy"/>
  </numFmts>
  <fonts count="6">
    <font>
      <sz val="10"/>
      <color rgb="FF161E2E"/>
      <name val="Arial"/>
    </font>
    <font>
      <b/>
      <sz val="14"/>
      <color rgb="FF161E2E"/>
      <name val="Arial"/>
    </font>
    <font>
      <b/>
      <sz val="26"/>
      <color rgb="FF161E2E"/>
      <name val="Arial"/>
    </font>
    <font>
      <sz val="10.5"/>
      <color rgb="FF3B4554"/>
      <name val="Arial"/>
    </font>
    <font>
      <b/>
      <sz val="10.5"/>
      <color rgb="FF161E2E"/>
      <name val="Arial"/>
    </font>
    <font>
      <b/>
      <sz val="10"/>
      <color rgb="FF161E2E"/>
      <name val="Arial"/>
    </font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="10">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left/><right/><top style="thin"><color rgb="FFCBD5E1"/></top><bottom/><diagonal/></border>
    <border><left/><right/><top/><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>
    <border><left style="thin"><color rgb="FFCBD5E1"/></left><right/><top/><bottom/><diagonal/></border>
    <border><left/><right style="thin"><color rgb="FFCBD5E1"/></right><top/><bottom/><diagonal/></border>
    <border><left style="thin"><color rgb="FFCBD5E1"/></left><right/><top style="thin"><color rgb="FFCBD5E1"/></top><bottom/><diagonal/></border>
    <border><left/><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom/><diagonal/></border>
    <border><left style="thin"><color rgb="FFCBD5E1"/></left><right/><top/><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>
    <border><left/><right style="thin"><color rgb="FFCBD5E1"/></right><top/><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>
    <border><left/><right/><top/><bottom style="medium"><color rgb="FF1E293B"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="16">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"/>
    <xf numFmtId="0" fontId="0" fillId="2" borderId="1" xfId="0" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="0" fillId="2" borderId="2" xfId="0" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="0" fillId="2" borderId="3" xfId="0" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="0" fillId="2" borderId="4" xfId="0" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="0" fillId="2" borderId="5" xfId="0" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="0" fillId="2" borderId="6" xfId="0" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="0" fillId="2" borderId="7" xfId="0" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="0" fillId="2" borderId="8" xfId="0" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="0" fillId="2" borderId="9" xfId="0" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">
      <alignment horizontal="center" vertical="center" shrinkToFit="1"/>
    </xf>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">
      <alignment horizontal="center" vertical="center"/>
    </xf>
    <xf numFmtId="0" fontId="3" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center"/>
    </xf>
    <xf numFmtId="164" fontId="4" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1">
      <alignment horizontal="right" vertical="center"/>
    </xf>
    <xf numFmtId="0" fontId="5" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">
      <alignment horizontal="center" vertical="center"/>
    </xf>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
</styleSheet>`;
}

function makeInlineStrCell(colIdx, rowNum, styleIdx, text) {
  const ref = `${COL_LETTERS[colIdx]}${rowNum}`;
  return `<c r="${ref}" s="${styleIdx}" t="inlineStr"><is><t>${escapeXml(text)}</t></is></c>`;
}

function makeDateCell(colIdx, rowNum, styleIdx, dateStr) {
  const ref = `${COL_LETTERS[colIdx]}${rowNum}`;
  const serial = dateStrToExcelSerial(dateStr);
  if (serial !== null) {
    return `<c r="${ref}" s="${styleIdx}"><v>${serial}</v></c>`;
  }
  return makeInlineStrCell(colIdx, rowNum, styleIdx, dateStr || '');
}

function makeBlankStyledCell(colIdx, rowNum, styleIdx) {
  const ref = `${COL_LETTERS[colIdx]}${rowNum}`;
  return `<c r="${ref}" s="${styleIdx}"/>`;
}

/**
 * Generates cells for a single label row (rOff in 0..11) occupying 4 columns starting at colBase (0 or 5).
 */
function buildLabelRowCells(bottle, rowNum, rOff, colBase) {
  const c0 = colBase;     // Left pad
  const c1 = colBase + 1; // Content left
  const c2 = colBase + 2; // Content right
  const c3 = colBase + 3; // Right pad

  if (rOff === 0) {
    // Top outer border
    return [
      makeBlankStyledCell(c0, rowNum, 6),
      makeBlankStyledCell(c1, rowNum, 2),
      makeBlankStyledCell(c2, rowNum, 2),
      makeBlankStyledCell(c3, rowNum, 7),
    ];
  }
  if (rOff === 1) {
    // TOP: Material reference name (merged c1:c2)
    return [
      makeBlankStyledCell(c0, rowNum, 4),
      makeInlineStrCell(c1, rowNum, 11, bottle.referenceName),
      makeBlankStyledCell(c2, rowNum, 11),
      makeBlankStyledCell(c3, rowNum, 5),
    ];
  }
  if (rOff === 2 || rOff === 4 || rOff === 9) {
    // Three inset horizontal separator lines (inner cols c1 & c2 only)
    return [
      makeBlankStyledCell(c0, rowNum, 4),
      makeBlankStyledCell(c1, rowNum, 10),
      makeBlankStyledCell(c2, rowNum, 10),
      makeBlankStyledCell(c3, rowNum, 5),
    ];
  }
  if (rOff === 3) {
    // CENTER: Large Bottle ID (merged c1:c2)
    return [
      makeBlankStyledCell(c0, rowNum, 4),
      makeInlineStrCell(c1, rowNum, 12, bottle.bottleId),
      makeBlankStyledCell(c2, rowNum, 12),
      makeBlankStyledCell(c3, rowNum, 5),
    ];
  }
  if (rOff === 5) {
    // Breathing space above date rows
    return [
      makeBlankStyledCell(c0, rowNum, 4),
      makeBlankStyledCell(c1, rowNum, 1),
      makeBlankStyledCell(c2, rowNum, 1),
      makeBlankStyledCell(c3, rowNum, 5),
    ];
  }
  if (rOff === 6) {
    return [
      makeBlankStyledCell(c0, rowNum, 4),
      makeInlineStrCell(c1, rowNum, 13, 'Production date'),
      makeDateCell(c2, rowNum, 14, bottle.productionDate),
      makeBlankStyledCell(c3, rowNum, 5),
    ];
  }
  if (rOff === 7) {
    return [
      makeBlankStyledCell(c0, rowNum, 4),
      makeInlineStrCell(c1, rowNum, 13, 'Receiving date'),
      makeDateCell(c2, rowNum, 14, bottle.receivingDate),
      makeBlankStyledCell(c3, rowNum, 5),
    ];
  }
  if (rOff === 8) {
    return [
      makeBlankStyledCell(c0, rowNum, 4),
      makeInlineStrCell(c1, rowNum, 13, 'Expiration date'),
      makeDateCell(c2, rowNum, 14, bottle.expirationDate),
      makeBlankStyledCell(c3, rowNum, 5),
    ];
  }
  if (rOff === 10) {
    // BOTTOM: COLA STOCK MANAGEMENT (merged c1:c2)
    return [
      makeBlankStyledCell(c0, rowNum, 4),
      makeInlineStrCell(c1, rowNum, 15, LABEL_SPEC.footerText),
      makeBlankStyledCell(c2, rowNum, 15),
      makeBlankStyledCell(c3, rowNum, 5),
    ];
  }
  // rOff === 11: Bottom outer border
  return [
    makeBlankStyledCell(c0, rowNum, 8),
    makeBlankStyledCell(c1, rowNum, 3),
    makeBlankStyledCell(c2, rowNum, 3),
    makeBlankStyledCell(c3, rowNum, 9),
  ];
}

/**
 * Generates xl/worksheets/sheet1.xml for 1 to 8 bottles on a single A4 Portrait sheet
 * calibrated to 97.0 mm × 67.7 mm (2 columns × 4 rows).
 */
function buildSingleTabWorksheetXml(bottles) {
  const capped = bottles.slice(0, LABELS_PER_EXCEL);
  const totalGridRows = Math.ceil(capped.length / LABEL_COLUMNS_PER_SHEET);
  const lastRowNum = totalGridRows * LABEL_ROW_COUNT;

  const colsXml = SHEET_COLUMN_WIDTHS.map(
    (w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`
  ).join('');

  const rowsXml = [];
  const merges = [];

  for (let gridRow = 0; gridRow < totalGridRows; gridRow++) {
    const leftBottle = capped[gridRow * 2] || null;
    const rightBottle = capped[gridRow * 2 + 1] || null;
    const baseRow = 1 + gridRow * LABEL_ROW_COUNT;

    if (leftBottle) {
      merges.push(`B${baseRow + 1}:C${baseRow + 1}`);
      merges.push(`B${baseRow + 3}:C${baseRow + 3}`);
      merges.push(`B${baseRow + 10}:C${baseRow + 10}`);
    }
    if (rightBottle) {
      merges.push(`G${baseRow + 1}:H${baseRow + 1}`);
      merges.push(`G${baseRow + 3}:H${baseRow + 3}`);
      merges.push(`G${baseRow + 10}:H${baseRow + 10}`);
    }

    for (let rOff = 0; rOff < LABEL_ROW_COUNT; rOff++) {
      const rowNum = baseRow + rOff;
      const ht = LABEL_ROW_HEIGHTS[rOff];
      const cells = [];

      if (leftBottle) {
        cells.push(...buildLabelRowCells(leftBottle, rowNum, rOff, 0));
      }
      if (rightBottle) {
        cells.push(...buildLabelRowCells(rightBottle, rowNum, rOff, 5));
      }

      rowsXml.push(
        `<row r="${rowNum}" ht="${ht}" customHeight="1">${cells.join('')}</row>`
      );
    }
  }

  const mergeCellsXml =
    merges.length > 0
      ? `<mergeCells count="${merges.length}">${merges
          .map((m) => `<mergeCell ref="${m}"/>`)
          .join('')}</mergeCells>`
      : '';

  const marginLeftIn = (LABEL_SPEC.marginLeftMm / 25.4).toFixed(4);
  const marginRightIn = (LABEL_SPEC.marginRightMm / 25.4).toFixed(4);
  const marginTopIn = (LABEL_SPEC.marginTopMm / 25.4).toFixed(4);
  const marginBottomIn = (LABEL_SPEC.marginBottomMm / 25.4).toFixed(4);

  return {
    lastRowNum,
    xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <dimension ref="A1:I${lastRowNum}"/>
  <sheetViews>
    <sheetView tabSelected="1" showGridLines="0" workbookViewId="0"/>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="15"/>
  <cols>${colsXml}</cols>
  <sheetData>${rowsXml.join('')}</sheetData>
  ${mergeCellsXml}
  <printOptions horizontalCentered="1" verticalCentered="0"/>
  <pageMargins left="${marginLeftIn}" right="${marginRightIn}" top="${marginTopIn}" bottom="${marginBottomIn}" header="0" footer="0"/>
  <pageSetup paperSize="9" scale="100" orientation="portrait" horizontalDpi="300" verticalDpi="300"/>
</worksheet>`,
  };
}

/**
 * Builds a complete, standards-compliant single-tab .xlsx archive (JSZip instance)
 * containing up to 8 calibrated 97 mm × 67.7 mm bottle labels on 1 A4 Portrait sheet.
 */
export async function generateBottleLabelsWorkbookBuffer(bottles) {
  if (!Array.isArray(bottles) || bottles.length === 0) {
    throw new Error('At least one bottle is required to generate an Excel label sheet.');
  }
  const normalized = bottles.map(normalizeBottleForLabel).filter((b) => b.bottleId);
  if (normalized.length === 0) {
    throw new Error('No valid bottle records found for label generation.');
  }
  if (normalized.length > LABELS_PER_EXCEL) {
    throw new Error(
      `Each Excel label workbook supports up to ${LABELS_PER_EXCEL} labels. Split larger deliveries with splitBottlesIntoLabelBatches().`
    );
  }

  const { lastRowNum, xml: sheet1Xml } = buildSingleTabWorksheetXml(normalized);

  const zip = new JSZip();

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
  );

  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="${escapeXml(LABEL_SPEC.sheetName)}" sheetId="1" r:id="rId1"/>
  </sheets>
  <definedNames>
    <definedName name="_xlnm.Print_Area" localSheetId="0">'${escapeXml(LABEL_SPEC.sheetName)}'!$A$1:$I$${lastRowNum}</definedName>
  </definedNames>
</workbook>`
  );

  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  );

  zip.file('xl/styles.xml', buildStylesXml());
  zip.file('xl/worksheets/sheet1.xml', sheet1Xml);

  return zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

function triggerBrowserXlsxDownload(uint8Array, filename) {
  const blob = new Blob([uint8Array], { type: XLSX_MIME });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * Generates and downloads ONE single-tab Excel file (up to 8 labels, 97 × 67.7 mm).
 */
export async function downloadSingleLabelExcelBatch(batch) {
  const bytes = await generateBottleLabelsWorkbookBuffer(batch.bottles);
  triggerBrowserXlsxDownload(bytes, batch.filename);
  return batch;
}

/**
 * Splits any number of bottles into 8-label single-tab Excel files and triggers clean
 * sequential downloads so browsers never drop multiple files.
 */
export async function downloadBottleLabelsExcel(bottles) {
  const batches = splitBottlesIntoLabelBatches(bottles);
  if (batches.length === 0) {
    throw new Error('No bottles selected for label export.');
  }

  for (let i = 0; i < batches.length; i++) {
    await downloadSingleLabelExcelBatch(batches[i]);
    if (i < batches.length - 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 350));
    }
  }

  return batches;
}
