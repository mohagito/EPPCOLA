import JSZip from 'jszip';
import { BOTTLE_STATUS, compareFefoBottles } from './bottleEngine.js';
import { dateToLocalDateStr, formatDisplayDate, formatTimestamp, getTodayDateStr } from './dates.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetter(index) {
  let n = index;
  let letters = '';
  while (n >= 0) {
    letters = String.fromCharCode(65 + (n % 26)) + letters;
    n = Math.floor(n / 26) - 1;
  }
  return letters;
}

function sanitizeSheetText(value) {
  // Strip control characters that are invalid in XML 1.0
  // eslint-disable-next-line no-control-regex
  return String(value ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function serializeTimestamp(ts) {
  if (!ts) return null;
  if (typeof ts.toDate === 'function') {
    const d = ts.toDate();
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (ts instanceof Date) {
    return Number.isNaN(ts.getTime()) ? null : ts.toISOString();
  }
  return ts;
}

function buildBackupTimestampSuffix() {
  const now = new Date();
  const datePart = dateToLocalDateStr(now) || getTodayDateStr();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${datePart}_${hh}-${mm}`;
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * Escapes a single CSV value safely (quoting + neutralizing Excel formula prefixes on text values).
 */
export function escapeCsvCell(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `"${value}"`;
  }
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text) && !/^[+-]?\d+(\.\d+)?$/.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * Triggers a Windows-Excel-safe UTF-8 CSV download (with BOM and deferred URL cleanup).
 */
export function downloadSafeCsv(header, rows, filename) {
  const csvBody = [header, ...rows]
    .map((cols) => cols.map((cell) => escapeCsvCell(cell)).join(','))
    .join('\r\n');
  const blob = new Blob(['\uFEFF', csvBody], { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(blob, filename);
}

function buildBackupStylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="3">
    <font>
      <sz val="10"/>
      <color rgb="FF0F172A"/>
      <name val="Calibri"/>
    </font>
    <font>
      <b/>
      <sz val="10"/>
      <color rgb="FFFFFFFF"/>
      <name val="Calibri"/>
    </font>
    <font>
      <b/>
      <sz val="11"/>
      <color rgb="FF0F172A"/>
      <name val="Calibri"/>
    </font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFE2E8F0"/></left>
      <right style="thin"><color rgb="FFE2E8F0"/></right>
      <top style="thin"><color rgb="FFE2E8F0"/></top>
      <bottom style="thin"><color rgb="FFE2E8F0"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center"/>
    </xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment vertical="center"/>
    </xf>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center"/>
    </xf>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
</styleSheet>`;
}

function buildWorksheetXml({ columns, rows, headerRowIndex = 0 }) {
  const colCount = Math.max(1, columns.length);
  const lastCol = colIndexToLetter(colCount - 1);
  const lastRow = Math.max(1, rows.length);

  const colsXml = columns
    .map((c, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${c.width || 16}" customWidth="1"/>`)
    .join('');

  const rowsXml = rows
    .map((row, rIdx) => {
      const rowNum = rIdx + 1;
      const isHeader = rIdx === headerRowIndex;
      const isSectionHeader = Boolean(row.__sectionHeader);
      const values = Array.isArray(row) ? row : row.values || [];
      const styleId = isHeader ? 1 : isSectionHeader ? 3 : 2;
      const height = isHeader ? 24 : 20;

      const cellsXml = values
        .map((val, cIdx) => {
          const ref = `${colIndexToLetter(cIdx)}${rowNum}`;
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `<c r="${ref}" s="${styleId}"><v>${val}</v></c>`;
          }
          const clean = sanitizeSheetText(val);
          return `<c r="${ref}" s="${styleId}" t="inlineStr"><is><t>${escapeXml(clean)}</t></is></c>`;
        })
        .join('');

      return `<row r="${rowNum}" ht="${height}" customHeight="1">${cellsXml}</row>`;
    })
    .join('');

  const freezeXml =
    headerRowIndex >= 0
      ? `<pane ySplit="${headerRowIndex + 1}" topLeftCell="A${headerRowIndex + 2}" activePane="bottomLeft" state="frozen"/>`
      : '';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:${lastCol}${lastRow}"/>
  <sheetViews>
    <sheetView workbookViewId="0">${freezeXml}</sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="20"/>
  <cols>${colsXml}</cols>
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

/**
 * Generates and downloads a complete multi-sheet Excel (.xlsx) warehouse data backup
 * covering Summary, Current Stock (FEFO), All Bottles, Movements, Stock Adjustments, and Audit Trail.
 */
export async function exportWarehouseBackupExcel({
  references = [],
  bottles = [],
  movements = [],
  stockAdjustments = [],
  stockAudits = [],
  metrics = {},
  warningThresholdDays = 30,
}) {
  const exportedAt = formatTimestamp(new Date());

  // 1. Summary Sheet
  const summaryRows = [
    ['ColaStock Warehouse Backup Summary', 'Value', 'Notes'],
    ['Exported At', exportedAt, 'Local browser timestamp'],
    ['Warning Threshold (Days)', Number(warningThresholdDays), 'Near-expiration window'],
    ['Available Bottles (IN_STOCK)', Number(metrics.eligibleFefoBottles ?? 0), 'Eligible for Strict FEFO'],
    ['Near Expiration Bottles', Number(metrics.nearExpirationBottles ?? 0), `0 to ${warningThresholdDays} days remaining`],
    ['Expired Bottles', Number(metrics.expiredBottles ?? 0), 'Blocked from consumption'],
    ['Blocked Bottles', Number(metrics.blockedBottles ?? 0), 'Quarantined by Manager'],
    ['Consumed Bottles (Total)', Number(metrics.consumedBottlesTotal ?? 0), 'All historical consumption'],
    ['Voided Bottles (Total)', Number(metrics.voidedBottlesTotal ?? 0), 'Soft-deleted with audit trail'],
    ['Total Tracked Bottles', bottles.length, 'Complete bottle records'],
    ['Active References', Number(metrics.activeReferencesCount ?? 0), `Out of ${references.length} total references`],
    ['Total Movements', movements.length, 'Incoming, Consumed, and Adjustments'],
    ['Total Stock Adjustments', stockAdjustments.length, 'Manager quantity reconciliations'],
    ['Total Bottle Audits', stockAudits.length, 'Edits, voids, and corrections'],
    { __sectionHeader: true, values: ['Stock Breakdown by Reference', 'In Stock', 'Status / Counts'] },
    ...references.map((ref) => {
      const refBottles = bottles.filter((b) => b.referenceId === ref.id);
      const inStock = refBottles.filter((b) => b.effectiveStatus === BOTTLE_STATUS.IN_STOCK).length;
      const expired = refBottles.filter((b) => b.effectiveStatus === BOTTLE_STATUS.EXPIRED).length;
      const blocked = refBottles.filter((b) => b.effectiveStatus === BOTTLE_STATUS.BLOCKED).length;
      const consumed = refBottles.filter((b) => b.effectiveStatus === BOTTLE_STATUS.CONSUMED).length;
      const voided = refBottles.filter((b) => b.effectiveStatus === BOTTLE_STATUS.VOIDED).length;
      return [
        ref.name,
        inStock,
        `${ref.active ? 'Active' : 'Inactive'} · ${consumed} consumed · ${expired} expired · ${blocked} blocked · ${voided} voided`,
      ];
    }),
  ];

  // 2. Current Stock (FEFO) Sheet
  const activeStockBottles = bottles
    .filter(
      (b) =>
        b.effectiveStatus === BOTTLE_STATUS.IN_STOCK ||
        b.effectiveStatus === BOTTLE_STATUS.EXPIRED ||
        b.effectiveStatus === BOTTLE_STATUS.BLOCKED
    )
    .sort((a, b) => {
      const refCmp = String(a.liveReferenceName || '').localeCompare(String(b.liveReferenceName || ''));
      if (refCmp !== 0) return refCmp;
      return compareFefoBottles(a, b);
    });

  const currentStockRows = [
    [
      'Reference',
      'Bottle ID',
      'Status',
      'Production Date',
      'Receiving Date',
      'Expiration Date',
      'Days Remaining',
      'Received By',
      'Incoming Movement',
    ],
    ...activeStockBottles.map((b) => [
      b.liveReferenceName || b.referenceName,
      b.bottleId,
      b.effectiveStatus,
      formatDisplayDate(b.productionDate),
      formatDisplayDate(b.receivingDate),
      formatDisplayDate(b.expirationDate),
      typeof b.daysRemaining === 'number' ? b.daysRemaining : '',
      b.operatorName || '',
      b.incomingMovement?.movementCode || b.incomingMovementId || '',
    ]),
  ];

  // 3. All Bottles Sheet
  const allBottleRows = [
    [
      'Reference',
      'Bottle ID',
      'Sequence',
      'Effective Status',
      'Stored Status',
      'Production Date',
      'Receiving Date',
      'Expiration Date',
      'Consumption Date',
      'Received By',
      'Consumed By',
      'Incoming Movement ID',
      'Outgoing Movement ID',
      'Created At',
    ],
    ...bottles.map((b) => [
      b.liveReferenceName || b.referenceName,
      b.bottleId,
      Number(b.sequenceNumber || 0),
      b.effectiveStatus || b.status,
      b.status,
      b.productionDate || '',
      b.receivingDate || '',
      b.expirationDate || '',
      b.outgoingDate || '',
      b.operatorName || '',
      b.consumedByOperatorName || '',
      b.incomingMovementId || '',
      b.outgoingMovementId || '',
      formatTimestamp(b.createdAt),
    ]),
  ];

  // 4. Movements Sheet
  const movementRows = [
    [
      'Movement Code',
      'Type',
      'Reference',
      'Bottle ID',
      'Quantity',
      'Movement Date',
      'Operator',
      'Timestamp',
    ],
    ...movements.map((m) => [
      m.movementCode || '',
      m.type || '',
      m.liveReferenceName || m.referenceName || '',
      m.bottleId || '',
      m.type === 'OUTGOING' || m.type === 'ADJUSTMENT_OUT'
        ? -Number(m.quantity || 1)
        : Number(m.quantity || 1),
      m.movementDate || '',
      m.operatorName || '',
      formatTimestamp(m.createdAt),
    ]),
  ];

  // 5. Stock Adjustments Sheet
  const adjustmentRows = [
    [
      'Adjustment Code',
      'Reference',
      'Direction',
      'Previous Qty',
      'New Qty',
      'Difference',
      'Affected Bottle IDs',
      'Reason',
      'Manager',
      'Timestamp',
    ],
    ...stockAdjustments.map((a) => [
      a.adjustmentCode || '',
      a.liveReferenceName || a.referenceName || '',
      a.direction || '',
      Number(a.previousQuantity ?? 0),
      Number(a.newQuantity ?? 0),
      Number(a.quantityDifference ?? 0),
      Array.isArray(a.affectedBottleIds) ? a.affectedBottleIds.join(', ') : '',
      a.reason || '',
      a.managerName || '',
      formatTimestamp(a.createdAt),
    ]),
  ];

  // 6. Audit Trail Sheet
  const auditRows = [
    [
      'Audit Code',
      'Action',
      'Sub-Type',
      'Reference',
      'Bottle ID',
      'Previous Status',
      'New Status',
      'Previous Exp',
      'New Exp',
      'Reason',
      'Manager',
      'Timestamp',
    ],
    ...stockAudits.map((a) => [
      a.auditCode || '',
      a.actionType || '',
      a.correctionSubType || '',
      a.referenceName || '',
      a.bottleId || '',
      a.previousValues?.status || '',
      a.newValues?.status || '',
      a.previousValues?.expirationDate || '',
      a.newValues?.expirationDate || '',
      a.reason || '',
      a.managerName || '',
      formatTimestamp(a.createdAt),
    ]),
  ];

  const sheets = [
    {
      name: 'Summary',
      columns: [{ width: 34 }, { width: 22 }, { width: 52 }],
      rows: summaryRows,
    },
    {
      name: 'Current Stock',
      columns: [
        { width: 26 }, { width: 12 }, { width: 14 }, { width: 15 },
        { width: 15 }, { width: 15 }, { width: 15 }, { width: 22 }, { width: 22 },
      ],
      rows: currentStockRows,
    },
    {
      name: 'All Bottles',
      columns: [
        { width: 26 }, { width: 12 }, { width: 10 }, { width: 15 }, { width: 14 },
        { width: 14 }, { width: 14 }, { width: 14 }, { width: 15 }, { width: 20 },
        { width: 20 }, { width: 24 }, { width: 24 }, { width: 20 },
      ],
      rows: allBottleRows,
    },
    {
      name: 'Movements',
      columns: [
        { width: 22 }, { width: 16 }, { width: 26 }, { width: 12 },
        { width: 10 }, { width: 14 }, { width: 22 }, { width: 20 },
      ],
      rows: movementRows,
    },
    {
      name: 'Stock Adjustments',
      columns: [
        { width: 20 }, { width: 26 }, { width: 12 }, { width: 13 }, { width: 12 },
        { width: 12 }, { width: 36 }, { width: 40 }, { width: 20 }, { width: 20 },
      ],
      rows: adjustmentRows,
    },
    {
      name: 'Audit Trail',
      columns: [
        { width: 20 }, { width: 18 }, { width: 22 }, { width: 24 }, { width: 12 },
        { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 38 },
        { width: 20 }, { width: 20 },
      ],
      rows: auditRows,
    },
  ];

  const zip = new JSZip();

  const sheetContentOverrides = sheets
    .map(
      (_, idx) =>
        `  <Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('\n');

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${sheetContentOverrides}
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

  const workbookSheetsXml = sheets
    .map(
      (s, idx) =>
        `    <sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`
    )
    .join('\n');

  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
${workbookSheetsXml}
  </sheets>
</workbook>`
  );

  const workbookRelsXml = sheets
    .map(
      (_, idx) =>
        `  <Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
    )
    .join('\n');

  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${workbookRelsXml}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  );

  zip.file('xl/styles.xml', buildBackupStylesXml());

  sheets.forEach((sheet, idx) => {
    zip.file(
      `xl/worksheets/sheet${idx + 1}.xml`,
      buildWorksheetXml({
        columns: sheet.columns,
        rows: sheet.rows,
        headerRowIndex: 0,
      })
    );
  });

  const bytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const filename = `ColaStock_Full_Backup_${buildBackupTimestampSuffix()}.xlsx`;
  triggerBlobDownload(new Blob([bytes], { type: XLSX_MIME }), filename);
  return { filename, sheetCount: sheets.length };
}

/**
 * Generates and downloads a complete lossless JSON archival snapshot of all warehouse collections.
 */
export function exportWarehouseBackupJson({
  references = [],
  referenceCounters = [],
  bottles = [],
  movements = [],
  stockAdjustments = [],
  stockAudits = [],
  warningThresholdDays = 30,
}) {
  const payload = {
    schemaVersion: 1,
    application: 'ColaStock',
    exportedAt: new Date().toISOString(),
    warningThresholdDays,
    counts: {
      references: references.length,
      referenceCounters: referenceCounters.length,
      bottles: bottles.length,
      movements: movements.length,
      stockAdjustments: stockAdjustments.length,
      stockAudits: stockAudits.length,
    },
    collections: {
      references: references.map((r) => ({
        ...r,
        createdAt: serializeTimestamp(r.createdAt),
        updatedAt: serializeTimestamp(r.updatedAt),
      })),
      referenceCounters: referenceCounters.map((c) => ({
        ...c,
        updatedAt: serializeTimestamp(c.updatedAt),
      })),
      bottles: bottles.map((b) => ({
        id: b.id,
        bottleId: b.bottleId,
        sequenceNumber: b.sequenceNumber,
        referenceId: b.referenceId,
        referenceName: b.referenceName,
        productionDate: b.productionDate,
        receivingDate: b.receivingDate,
        expirationDate: b.expirationDate,
        expirationTimestamp: serializeTimestamp(b.expirationTimestamp),
        incomingMovementId: b.incomingMovementId,
        outgoingMovementId: b.outgoingMovementId,
        outgoingDate: b.outgoingDate,
        operatorId: b.operatorId,
        operatorName: b.operatorName,
        consumedByOperatorId: b.consumedByOperatorId,
        consumedByOperatorName: b.consumedByOperatorName,
        status: b.status,
        effectiveStatus: b.effectiveStatus,
        warehouseId: b.warehouseId,
        createdAt: serializeTimestamp(b.createdAt),
        updatedAt: serializeTimestamp(b.updatedAt),
      })),
      movements: movements.map((m) => ({
        id: m.id,
        movementCode: m.movementCode,
        type: m.type,
        referenceId: m.referenceId,
        referenceName: m.referenceName,
        bottleDocId: m.bottleDocId,
        bottleId: m.bottleId,
        quantity: m.quantity,
        movementDate: m.movementDate,
        operatorId: m.operatorId,
        operatorName: m.operatorName,
        warehouseId: m.warehouseId,
        createdAt: serializeTimestamp(m.createdAt),
      })),
      stockAdjustments: stockAdjustments.map((a) => ({
        ...a,
        createdAt: serializeTimestamp(a.createdAt),
      })),
      stockAudits: stockAudits.map((a) => ({
        ...a,
        createdAt: serializeTimestamp(a.createdAt),
      })),
    },
  };

  const jsonText = JSON.stringify(payload, null, 2);
  const filename = `ColaStock_Backup_${buildBackupTimestampSuffix()}.json`;
  triggerBlobDownload(new Blob([jsonText], { type: 'application/json;charset=utf-8;' }), filename);
  return { filename, counts: payload.counts };
}
