const ExcelJS = require('exceljs');
const AppError = require('./AppError');

// .xlsx files are ZIP archives ("PK\x03\x04"); old .xls files are OLE documents.
const isZip = (buffer) => buffer.length > 3 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
const isOle = (buffer) => buffer.length > 7 && buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));

function cellText(value) {
  if (value == null) return '';
  if (value instanceof Date) {
    // Excel stores the wall-clock time shown in the sheet; ExcelJS returns it as UTC. Keep it as shown.
    const iso = value.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
  }
  if (typeof value !== 'object') return String(value);
  if (Array.isArray(value.richText)) return value.richText.map((part) => part.text).join('');
  if ('text' in value) return cellText(value.text);          // hyperlink cells (e.g. mailto: emails)
  if ('result' in value) return cellText(value.result);      // formula cells: use the computed value
  if ('error' in value) return '';
  return String(value);
}

const csvField = (text) => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

async function xlsxToCsv(buffer) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch {
    throw new AppError(400, 'Could not read the Excel file. Save it as .xlsx or .csv and try again.');
  }
  const sheet = workbook.worksheets.find((ws) => ws.state === 'visible' && ws.actualRowCount > 0)
    || workbook.worksheets[0];
  if (!sheet) throw new AppError(400, 'The Excel file has no sheets');

  const rows = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const cells = [];
    for (let col = 1; col <= sheet.columnCount; col += 1) cells.push(cellText(row.getCell(col).value).trim());
    if (cells.some(Boolean)) rows.push(cells);
  });
  // Excel often reports formatted-but-empty columns; cut every row to the last column holding data.
  const width = Math.max(0, ...rows.map((cells) => cells.findLastIndex(Boolean) + 1));
  return rows.map((cells) => cells.slice(0, width).map(csvField).join(',')).join('\n');
}

/** Returns the upload as CSV bytes: CSV files pass through unchanged, .xlsx files are converted
 * from their first visible sheet. Lets every importer keep a single CSV parser. */
async function uploadAsCsv(file) {
  const name = (file.originalname || '').toLowerCase();
  if (isOle(file.buffer) || name.endsWith('.xls')) {
    throw new AppError(400, 'Old Excel .xls files are not supported. Save the file as .xlsx or .csv and upload again.');
  }
  if (isZip(file.buffer) || name.endsWith('.xlsx')) {
    return Buffer.from(await xlsxToCsv(file.buffer), 'utf8');
  }
  return file.buffer;
}

module.exports = { uploadAsCsv, xlsxToCsv };
