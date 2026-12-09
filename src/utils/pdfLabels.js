/**
 * Pure, zero-dependency PDF 1.4 vector generator for COLA STOCK MANAGEMENT bottle labels.
 *
 * Calibrated strictly to the user-approved A4 Portrait 2 × 4 die-cut adhesive sheet:
 * - Page:       A4 Portrait (210.0 mm × 297.0 mm = 595.276 × 841.890 pt)
 * - Stickers:   Edge-to-edge 2 cols × 4 rows (105.00 × 74.25 mm nominal)
 * - Artwork:    90.00 mm × 61.03 mm (255.118 × 173.0 pt) centered inside every sticker
 * - Safety:     7.50 mm L/R margin (15.0 mm center gutter), 6.60 mm T/B margin (13.23 mm row gap)
 * - Batch size: Strictly 8 labels per PDF file (1 A4 page per PDF)
 */

export const LABELS_PER_PDF = 8;
export const LABEL_COLUMNS_PER_PAGE = 2;
export const LABEL_ROWS_PER_PAGE = 4;

export const PDF_LABEL_SPEC = Object.freeze({
  pageWidthMm: 210.0,
  pageHeightMm: 297.0,
  widthMm: 90.0,
  heightMm: 61.0,
  colGapMm: 15.0,
  rowGapMm: 13.23,
  marginLeftMm: 7.5,
  marginTopMm: 6.6,
  labelsPerPdf: LABELS_PER_PDF,
  columns: LABEL_COLUMNS_PER_PAGE,
  rows: LABEL_ROWS_PER_PAGE,
  footerText: 'COLA STOCK MANAGEMENT',
});

// 12 vertical bands summing to exactly 173.0 pt (61.03 mm)
const LABEL_ROW_HEIGHTS_PT = [
  4.5,  // +0  Top outer pad
  24.0, // +1  Reference Name (13.5 pt Bold)
  4.5,  // +2  Divider 1
  40.0, // +3  Bottle ID (26 pt Bold)
  4.0,  // +4  Divider 2
  7.0,  // +5  Gap above dates
  17.5, // +6  Production date
  17.5, // +7  Receiving date
  17.5, // +8  Expiration date
  7.5,  // +9  Gap + Divider 3
  25.0, // +10 Footer (COLA STOCK MANAGEMENT)
  4.0,  // +11 Bottom outer pad
];
const LABEL_HEIGHT_PT = 173.0;
const ROW_GAP_PT = 37.5; // 13.23 mm

const PDF_MIME = 'application/pdf';

function mmToPt(mm) {
  return (mm * 72) / 25.4;
}

// Standard Adobe AFM glyph widths (in 1/1000 em) for Helvetica (Regular) ASCII 32..126
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

// Standard Adobe AFM glyph widths (in 1/1000 em) for Helvetica-Bold ASCII 32..126
const HELVETICA_BOLD_WIDTHS = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

function measureTextWidthPt(text, fontSizePt, bold = false) {
  const table = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
  const fallback = bold ? 611 : 556;
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 32 && code <= 126) {
      units += table[code - 32];
    } else if (code >= 192 && code <= 255) {
      units += code < 224 ? (bold ? 722 : 667) : (bold ? 556 : 556);
    } else {
      units += fallback;
    }
  }
  return (units * fontSizePt) / 1000;
}

/**
 * Encodes a string into a PDF WinAnsi literal string `(...)`, escaping special chars
 * and converting Latin-1 / WinAnsi bytes (0x80..0xFF) to octal sequences.
 */
function toPdfLiteral(text) {
  const str = String(text ?? '');
  let out = '(';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code === 0x5c) {
      out += '\\\\';
    } else if (code === 0x28) {
      out += '\\(';
    } else if (code === 0x29) {
      out += '\\)';
    } else if (code >= 0x20 && code <= 0x7e) {
      out += str[i];
    } else if (code >= 0xa0 && code <= 0xff) {
      out += '\\' + code.toString(8).padStart(3, '0');
    } else if (code === 0x2013 || code === 0x2014) {
      out += '-';
    } else if (code === 0x2018 || code === 0x2019) {
      out += "'";
    } else if (code === 0x201c || code === 0x201d) {
      out += '"';
    } else {
      out += ' ';
    }
  }
  out += ')';
  return out;
}

function formatDateDdMmYyyy(dateStr) {
  const clean = String(dateStr ?? '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!m) return clean;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function sanitizeFilenamePart(str, fallback = 'LABELS') {
  const clean = String(str ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return clean || fallback;
}

function normalizeBottleForLabel(bottle) {
  return {
    bottleId: String(bottle?.bottleId || '').trim(),
    referenceName: String(bottle?.liveReferenceName || bottle?.referenceName || '').trim(),
    productionDate: String(bottle?.productionDate || '').trim(),
    receivingDate: String(bottle?.receivingDate || '').trim(),
    expirationDate: String(bottle?.expirationDate || '').trim(),
  };
}

export function buildLabelPdfFilename(bottles, partIndex = 0, totalParts = 1) {
  const normalized = bottles.map(normalizeBottleForLabel).filter((b) => b.bottleId);
  if (normalized.length === 0) return 'COLA_Bottle_Labels.pdf';

  const uniqueRefs = new Set(normalized.map((b) => b.referenceName).filter(Boolean));
  const refPart =
    uniqueRefs.size === 1
      ? sanitizeFilenamePart([...uniqueRefs][0], 'COLA')
      : 'MIXED_REFS';

  const firstId = sanitizeFilenamePart(normalized[0].bottleId, '1');
  const lastId = sanitizeFilenamePart(normalized[normalized.length - 1].bottleId, firstId);
  const rangePart = firstId === lastId ? firstId : `${firstId}_to_${lastId}`;
  const partSuffix = totalParts > 1 ? `_PDF${partIndex + 1}of${totalParts}` : '';

  return `COLA_Labels_${refPart}_${rangePart}${partSuffix}.pdf`;
}

/**
 * Splits any list of bottles into ordered batches of at most 8 labels per PDF file.
 */
export function splitBottlesIntoPdfBatches(bottles) {
  if (!Array.isArray(bottles) || bottles.length === 0) return [];
  const normalized = bottles.map(normalizeBottleForLabel).filter((b) => b.bottleId);
  if (normalized.length === 0) return [];

  const totalParts = Math.ceil(normalized.length / LABELS_PER_PDF);
  const batches = [];

  for (let i = 0; i < totalParts; i++) {
    const slice = normalized.slice(i * LABELS_PER_PDF, (i + 1) * LABELS_PER_PDF);
    batches.push({
      partNumber: i + 1,
      totalParts,
      bottles: slice,
      count: slice.length,
      startBottleId: slice[0].bottleId,
      endBottleId: slice[slice.length - 1].bottleId,
      filename: buildLabelPdfFilename(slice, i, totalParts),
    });
  }

  return batches;
}

function fitFontSize(text, maxWidthPt, preferredPt, minPt, bold = true) {
  let size = preferredPt;
  const w = measureTextWidthPt(text, size, bold);
  if (w > maxWidthPt && w > 0) {
    size = Math.max(minPt, Number(((preferredPt * maxWidthPt) / w).toFixed(2)));
  }
  return size;
}

/**
 * Builds the PDF drawing stream for 1..8 bottles arranged strictly in 2 columns × 4 rows
 * centered on an A4 Portrait sheet matching the approved COLA label template.
 */
function buildPageContentStream(bottles) {
  const pageW = mmToPt(PDF_LABEL_SPEC.pageWidthMm);   // 595.276 pt
  const pageH = mmToPt(PDF_LABEL_SPEC.pageHeightMm);  // 841.890 pt
  const labelW = mmToPt(PDF_LABEL_SPEC.widthMm);      // 255.118 pt
  const labelH = LABEL_HEIGHT_PT;                     // 173.0 pt
  const colGap = mmToPt(PDF_LABEL_SPEC.colGapMm);     // 42.520 pt
  const rowGap = ROW_GAP_PT;                          // 37.5 pt
  const padX = mmToPt(4.5);                           // 12.756 pt
  const innerW = labelW - padX * 2;                   // 229.606 pt

  const totalW = labelW * 2 + colGap;
  const totalH = labelH * 4 + rowGap * 3;
  const startX = (pageW - totalW) / 2;                // 21.26 pt (7.50 mm)
  const topMargin = (pageH - totalH) / 2;             // 18.69 pt (6.60 mm)

  const ops = [];
  // Clean white page background
  ops.push(`1 1 1 rg 0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)} re f`);

  const capped = bottles.slice(0, LABELS_PER_PDF);

  for (let idx = 0; idx < capped.length; idx++) {
    const bottle = capped[idx];
    const gridRow = Math.floor(idx / LABEL_COLUMNS_PER_PAGE);
    const gridCol = idx % LABEL_COLUMNS_PER_PAGE;

    const lx = startX + gridCol * (labelW + colGap);
    const topY = pageH - (topMargin + gridRow * (labelH + rowGap));
    const botY = topY - labelH;

    // Label outer card: white fill + thin #CBD5E1 border (0.7 pt)
    ops.push(
      `1 1 1 rg 0.796 0.835 0.882 RG 0.7 w ${lx.toFixed(2)} ${botY.toFixed(2)} ${labelW.toFixed(2)} ${labelH.toFixed(2)} re B`
    );

    // Precompute vertical band coordinates inside the 173.0 pt box
    const rowTops = [];
    let acc = 0;
    for (const h of LABEL_ROW_HEIGHTS_PT) {
      rowTops.push(topY - acc);
      acc += h;
    }
    const rowMid = (rIdx) => rowTops[rIdx] - LABEL_ROW_HEIGHTS_PT[rIdx] / 2;
    const rowBot = (rIdx) => rowTops[rIdx] - LABEL_ROW_HEIGHTS_PT[rIdx];

    const cx = lx + labelW / 2;
    const innerL = lx + padX;
    const innerR = lx + labelW - padX;

    // 1. Reference Name (centered bold, auto-shrunk if long)
    const refText = bottle.referenceName || '—';
    const refFontPt = fitFontSize(refText, innerW, 13.5, 8.5, true);
    const refW = measureTextWidthPt(refText, refFontPt, true);
    const refX = cx - refW / 2;
    const refY = rowMid(1) - refFontPt * 0.34;
    ops.push(
      `BT /F2 ${refFontPt} Tf 0.086 0.118 0.180 rg 1 0 0 1 ${refX.toFixed(2)} ${refY.toFixed(2)} Tm ${toPdfLiteral(refText)} Tj ET`
    );

    // 2. Three inset horizontal dividers (#1E293B, 1.4 pt)
    ops.push('0.118 0.161 0.231 RG 1.4 w');
    for (const dIdx of [2, 4, 9]) {
      const dy = rowBot(dIdx);
      ops.push(`${innerL.toFixed(2)} ${dy.toFixed(2)} m ${innerR.toFixed(2)} ${dy.toFixed(2)} l S`);
    }

    // 3. Large Bottle ID (centered 26 pt Bold, auto-shrunk only if unusually long)
    const idText = bottle.bottleId || '';
    const idFontPt = fitFontSize(idText, innerW, 26, 14, true);
    const idW = measureTextWidthPt(idText, idFontPt, true);
    const idX = cx - idW / 2;
    const idY = rowMid(3) - idFontPt * 0.35;
    ops.push(
      `BT /F2 ${idFontPt} Tf 0.086 0.118 0.180 rg 1 0 0 1 ${idX.toFixed(2)} ${idY.toFixed(2)} Tm ${toPdfLiteral(idText)} Tj ET`
    );

    // 4. Three Date Rows (Left caption 10 pt regular #3B4554, Right value 10 pt bold #161E2E)
    const dateRows = [
      [6, 'Production date', formatDateDdMmYyyy(bottle.productionDate)],
      [7, 'Receiving date', formatDateDdMmYyyy(bottle.receivingDate)],
      [8, 'Expiration date', formatDateDdMmYyyy(bottle.expirationDate)],
    ];
    for (const [rIdx, caption, val] of dateRows) {
      const y = rowMid(rIdx) - 3.4;
      ops.push(
        `BT /F1 10 Tf 0.231 0.271 0.329 rg 1 0 0 1 ${innerL.toFixed(2)} ${y.toFixed(2)} Tm ${toPdfLiteral(caption)} Tj ET`
      );
      if (val) {
        const valW = measureTextWidthPt(val, 10, true);
        const valX = innerR - valW;
        ops.push(
          `BT /F2 10 Tf 0.086 0.118 0.180 rg 1 0 0 1 ${valX.toFixed(2)} ${y.toFixed(2)} Tm ${toPdfLiteral(val)} Tj ET`
        );
      }
    }

    // 5. Footer: COLA STOCK MANAGEMENT (centered 9.5 pt Bold #161E2E)
    const footerText = PDF_LABEL_SPEC.footerText;
    const footerW = measureTextWidthPt(footerText, 9.5, true);
    const footerX = cx - footerW / 2;
    const footerY = rowMid(10) - 3.3;
    ops.push(
      `BT /F2 9.5 Tf 0.086 0.118 0.180 rg 1 0 0 1 ${footerX.toFixed(2)} ${footerY.toFixed(2)} Tm ${toPdfLiteral(footerText)} Tj ET`
    );
  }

  return ops.join('\n') + '\n';
}

/**
 * Generates a valid, standards-compliant PDF 1.4 binary (Uint8Array) containing
 * 1 to 8 labels on a single A4 Portrait page.
 */
export function generateBottleLabelsPdfBytes(bottles) {
  if (!Array.isArray(bottles) || bottles.length === 0) {
    throw new Error('At least one bottle is required to generate a PDF label sheet.');
  }
  const normalized = bottles.map(normalizeBottleForLabel).filter((b) => b.bottleId);
  if (normalized.length === 0) {
    throw new Error('No valid bottle records found for PDF label generation.');
  }
  if (normalized.length > LABELS_PER_PDF) {
    throw new Error(
      `Each PDF label file supports up to ${LABELS_PER_PDF} labels. Split larger deliveries with splitBottlesIntoPdfBatches().`
    );
  }

  const pageW = mmToPt(PDF_LABEL_SPEC.pageWidthMm).toFixed(3);
  const pageH = mmToPt(PDF_LABEL_SPEC.pageHeightMm).toFixed(3);
  const streamContent = buildPageContentStream(normalized);
  const encoder = new TextEncoder();
  const streamBytes = encoder.encode(streamContent);

  const objects = [
    // 1: Catalog
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    // 2: Pages
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    // 3: Single A4 Portrait Page
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n`,
    // 4: Helvetica Regular (WinAnsiEncoding)
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n',
    // 5: Helvetica Bold (WinAnsiEncoding)
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n',
    // 6: Content Stream
    `6 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n${streamContent}endstream\nendobj\n`,
  ];

  const header = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const chunks = [encoder.encode(header)];
  let offset = chunks[0].length;
  const offsets = [0];

  for (const objStr of objects) {
    offsets.push(offset);
    const bytes = encoder.encode(objStr);
    chunks.push(bytes);
    offset += bytes.length;
  }

  const xrefStart = offset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(encoder.encode(xref + trailer));

  const totalLength = chunks.reduce((sum, c) => sum + c.length, 0);
  const pdf = new Uint8Array(totalLength);
  let pos = 0;
  for (const c of chunks) {
    pdf.set(c, pos);
    pos += c.length;
  }
  return pdf;
}

function triggerBrowserPdfDownload(uint8Array, filename) {
  const blob = new Blob([uint8Array], { type: PDF_MIME });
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
 * Generates and downloads ONE A4 Portrait PDF file (up to 8 labels).
 */
export async function downloadSingleLabelPdfBatch(batch) {
  const bytes = generateBottleLabelsPdfBytes(batch.bottles);
  triggerBrowserPdfDownload(bytes, batch.filename);
  return batch;
}

/**
 * Splits any number of bottles into 8-label A4 PDF files and triggers clean
 * sequential downloads so browsers never drop multiple files.
 */
export async function downloadBottleLabelsPdf(bottles) {
  const batches = splitBottlesIntoPdfBatches(bottles);
  if (batches.length === 0) {
    throw new Error('No bottles selected for PDF label export.');
  }

  for (let i = 0; i < batches.length; i++) {
    await downloadSingleLabelPdfBatch(batches[i]);
    if (i < batches.length - 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 350));
    }
  }

  return batches;
}
