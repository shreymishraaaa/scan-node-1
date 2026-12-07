const test = require('node:test');
const assert = require('node:assert');
const ExcelJS = require('exceljs');
const { uploadAsCsv } = require('../src/utils/spreadsheetUpload');
const { parseGuestCsv } = require('../src/services/guestImport.service');

async function xlsx(rows, setup) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Guests');
  rows.forEach((row) => sheet.addRow(row));
  if (setup) setup(sheet);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test('CSV uploads pass through unchanged', async () => {
  const buffer = Buffer.from('name,email\nA,a@x.com\n');
  assert.strictEqual(await uploadAsCsv({ buffer, originalname: 'g.csv' }), buffer);
});

test('xlsx guest file imports like the equivalent CSV', async () => {
  const buffer = await xlsx([
    ['Name', 'Email'],
    ['Asha, Rao', { text: 'ASHA@x.com', hyperlink: 'mailto:asha@x.com' }],
    ['Bo "B"', 'bo@x.com'],
    [null, null],
    ['Bo again', 'bo@x.com'],
  ], (sheet) => { sheet.getCell('D1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFF0000' } }; });
  const { guests, rejectedRows } = await parseGuestCsv(await uploadAsCsv({ buffer, originalname: 'guests.xlsx' }));
  assert.deepStrictEqual(guests, [
    { name: 'Asha, Rao', email: 'asha@x.com' },
    { name: 'Bo "B"', email: 'bo@x.com' },
  ]);
  assert.strictEqual(rejectedRows.length, 1);
});

test('old .xls and unreadable files are refused with a clear message', async () => {
  await assert.rejects(uploadAsCsv({ buffer: Buffer.from('x'), originalname: 'g.xls' }), /\.xls files are not supported/);
  await assert.rejects(uploadAsCsv({ buffer: Buffer.from('PK\x03\x04junk'), originalname: 'g.xlsx' }), /Could not read the Excel file/);
});
