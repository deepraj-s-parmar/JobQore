import JSZip from 'jszip';

const EXCEL_EPOCH_OFFSET_MS = Date.UTC(1899, 11, 30);
const MS_PER_DAY = 86_400_000;
const INVALID_XML_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

function escapeXml(value) {
	return String(value ?? '')
		.replace(INVALID_XML_CHARS_RE, '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

function columnNumberToName(colNumber) {
	let n = colNumber;
	let name = '';
	while (n > 0) {
		const remainder = (n - 1) % 26;
		name = String.fromCharCode(65 + remainder) + name;
		n = Math.floor((n - 1) / 26);
	}
	return name || 'A';
}

function parseCellRef(ref) {
	const match = String(ref || '').trim().toUpperCase().match(/^([A-Z]+)(\d+)$/);
	if (!match) {
		throw new Error(`Invalid cell reference: ${ref}`);
	}
	const letters = match[1];
	const rowNumber = Number.parseInt(match[2], 10);
	let colNumber = 0;
	for (let i = 0; i < letters.length; i += 1) {
		colNumber = colNumber * 26 + (letters.charCodeAt(i) - 64);
	}
	return { rowNumber, colNumber };
}

function toExcelSerialDate(date) {
	const localUtcMs = date.getTime() - date.getTimezoneOffset() * 60_000;
	return (localUtcMs - EXCEL_EPOCH_OFFSET_MS) / MS_PER_DAY;
}

function sanitizeSheetName(rawName, usedNames) {
	const base = String(rawName || 'Sheet')
		.replace(/[\\/*?:[\]]/g, ' ')
		.trim()
		.slice(0, 31) || 'Sheet';
	let candidate = base;
	let suffix = 2;
	while (usedNames.has(candidate.toLowerCase())) {
		const suffixText = ` (${suffix})`;
		candidate = `${base.slice(0, Math.max(1, 31 - suffixText.length))}${suffixText}`;
		suffix += 1;
	}
	usedNames.add(candidate.toLowerCase());
	return candidate;
}

class XlsxCell {
	constructor(worksheet, rowNumber, colNumber) {
		this._worksheet = worksheet;
		this.row = rowNumber;
		this.col = colNumber;
		this.value = undefined;
		this._numFmt = undefined;
		this._font = undefined;
	}

	get numFmt() {
		return this._numFmt;
	}

	set numFmt(value) {
		this._numFmt = value;
	}

	get font() {
		return this._font;
	}

	set font(value) {
		this._font = value;
	}
}

class XlsxRow {
	constructor(worksheet, rowNumber) {
		this._worksheet = worksheet;
		this.number = rowNumber;
		this._cells = new Map();
		this._font = undefined;
	}

	get font() {
		return this._font;
	}

	set font(value) {
		this._font = value;
	}

	getCell(colNumber) {
		const idx = Number(colNumber);
		if (!this._cells.has(idx)) {
			this._cells.set(idx, new XlsxCell(this._worksheet, this.number, idx));
		}
		return this._cells.get(idx);
	}

	eachCell(optionsOrCallback, maybeCallback) {
		const options = typeof optionsOrCallback === 'function' ? {} : (optionsOrCallback || {});
		const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback;
		if (typeof callback !== 'function') return;

		const includeEmpty = Boolean(options.includeEmpty);
		const maxCol = Math.max(
			this._worksheet._maxColumnCount(),
			...Array.from(this._cells.keys(), (k) => k),
			0
		);

		if (includeEmpty) {
			for (let col = 1; col <= maxCol; col += 1) {
				callback(this.getCell(col), col);
			}
			return;
		}

		const sortedCols = Array.from(this._cells.keys()).sort((a, b) => a - b);
		for (const col of sortedCols) {
			const cell = this._cells.get(col);
			if (cell && cell.value !== undefined && cell.value !== null && cell.value !== '') {
				callback(cell, col);
			}
		}
	}
}

class XlsxColumn {
	constructor(index, config = {}) {
		this.number = index;
		this.header = config.header;
		this.key = config.key;
		this.width = config.width;
		this.numFmt = config.numFmt;
	}
}

class XlsxWorksheet {
	constructor(name) {
		this.name = name;
		this._rows = new Map();
		this._columns = [];
		this._maxRow = 0;
	}

	get columns() {
		return this._columns;
	}

	set columns(definitions) {
		if (!Array.isArray(definitions)) {
			this._columns = [];
			return;
		}
		this._columns = definitions.map((def, index) => new XlsxColumn(index + 1, def || {}));
		const headers = this._columns.map((col) => col.header);
		if (headers.some((header) => header !== undefined)) {
			const headerRow = this.getRow(1);
			headers.forEach((header, idx) => {
				if (header !== undefined) {
					headerRow.getCell(idx + 1).value = header;
				}
			});
		}
	}

	_maxColumnCount() {
		let max = this._columns.length;
		for (const row of this._rows.values()) {
			for (const col of row._cells.keys()) {
				if (col > max) max = col;
			}
		}
		return max;
	}

	getColumn(colNumber) {
		const idx = Number(colNumber);
		while (this._columns.length < idx) {
			this._columns.push(new XlsxColumn(this._columns.length + 1));
		}
		return this._columns[idx - 1];
	}

	getRow(rowNumber) {
		const idx = Number(rowNumber);
		if (idx > this._maxRow) this._maxRow = idx;
		if (!this._rows.has(idx)) {
			this._rows.set(idx, new XlsxRow(this, idx));
		}
		return this._rows.get(idx);
	}

	getCell(ref) {
		const { rowNumber, colNumber } = parseCellRef(ref);
		return this.getRow(rowNumber).getCell(colNumber);
	}

	addRow(rowData) {
		const nextRowNumber = this._maxRow + 1;
		const row = this.getRow(nextRowNumber);
		if (Array.isArray(rowData)) {
			rowData.forEach((value, idx) => {
				if (value !== undefined) {
					row.getCell(idx + 1).value = value;
				}
			});
		} else if (rowData && typeof rowData === 'object') {
			this._columns.forEach((col, idx) => {
				if (col.key && Object.prototype.hasOwnProperty.call(rowData, col.key)) {
					row.getCell(idx + 1).value = rowData[col.key];
				}
			});
		}
		return row;
	}

	eachRow(optionsOrCallback, maybeCallback) {
		const options = typeof optionsOrCallback === 'function' ? {} : (optionsOrCallback || {});
		const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback;
		if (typeof callback !== 'function') return;

		const includeEmpty = Boolean(options.includeEmpty);
		if (includeEmpty) {
			for (let r = 1; r <= this._maxRow; r += 1) {
				callback(this.getRow(r), r);
			}
			return;
		}

		const sortedRows = Array.from(this._rows.keys()).sort((a, b) => a - b);
		for (const r of sortedRows) {
			callback(this._rows.get(r), r);
		}
	}
}

class StyleRegistry {
	constructor() {
		this._numFmtMap = new Map();
		this._numFmts = [];
		this._nextNumFmtId = 164;
		this._xfMap = new Map();
		this._xfs = [];
		// Index 0 is always the default regular cell format.
		this.registerStyle({ bold: false, numFmt: '' });
	}

	_registerNumFmt(formatCode) {
		if (!formatCode) return 0;
		if (this._numFmtMap.has(formatCode)) {
			return this._numFmtMap.get(formatCode);
		}
		const id = this._nextNumFmtId;
		this._nextNumFmtId += 1;
		this._numFmtMap.set(formatCode, id);
		this._numFmts.push({ id, formatCode });
		return id;
	}

	registerStyle({ bold = false, numFmt = '' } = {}) {
		const numFmtId = this._registerNumFmt(numFmt || '');
		const fontId = bold ? 1 : 0;
		const key = `${fontId}:${numFmtId}`;
		if (this._xfMap.has(key)) {
			return this._xfMap.get(key);
		}
		const xfIndex = this._xfs.length;
		this._xfs.push({ fontId, numFmtId });
		this._xfMap.set(key, xfIndex);
		return xfIndex;
	}

	toStylesXml() {
		const numFmtsXml = this._numFmts.length
			? `<numFmts count="${this._numFmts.length}">${this._numFmts
					.map((fmt) => `<numFmt numFmtId="${fmt.id}" formatCode="${escapeXml(fmt.formatCode)}"/>`)
					.join('')}</numFmts>`
			: '';

		const xfsXml = this._xfs
			.map(
				(xf) =>
					`<xf numFmtId="${xf.numFmtId}" fontId="${xf.fontId}" fillId="0" borderId="0" xfId="0"${
						xf.fontId > 0 ? ' applyFont="1"' : ''
					}${xf.numFmtId > 0 ? ' applyNumberFormat="1"' : ''}/>`
			)
			.join('');

		return [
			'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
			'<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
			numFmtsXml,
			'<fonts count="2">',
			'<font><sz val="11"/><name val="Calibri"/></font>',
			'<font><b/><sz val="11"/><name val="Calibri"/></font>',
			'</fonts>',
			'<fills count="2">',
			'<fill><patternFill patternType="none"/></fill>',
			'<fill><patternFill patternType="gray125"/></fill>',
			'</fills>',
			'<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
			'<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
			`<cellXfs count="${this._xfs.length}">${xfsXml}</cellXfs>`,
			'<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
			'</styleSheet>'
		].join('');
	}
}

function renderCellXml(cellRef, rawValue, styleIndex) {
	const styleAttr = styleIndex > 0 ? ` s="${styleIndex}"` : '';

	if (rawValue === undefined || rawValue === null) {
		return styleIndex > 0 ? `<c r="${cellRef}"${styleAttr}/>` : '';
	}

	if (rawValue instanceof Date) {
		if (Number.isNaN(rawValue.getTime())) return '';
		return `<c r="${cellRef}"${styleAttr}><v>${toExcelSerialDate(rawValue)}</v></c>`;
	}

	if (typeof rawValue === 'number') {
		if (!Number.isFinite(rawValue)) return '';
		return `<c r="${cellRef}"${styleAttr}><v>${rawValue}</v></c>`;
	}

	if (typeof rawValue === 'boolean') {
		return `<c r="${cellRef}" t="b"${styleAttr}><v>${rawValue ? 1 : 0}</v></c>`;
	}

	let text = '';
	if (typeof rawValue === 'object' && Array.isArray(rawValue.richText)) {
		text = rawValue.richText.map((entry) => entry?.text ?? '').join('');
	} else {
		text = String(rawValue);
	}
	const escaped = escapeXml(text);
	const needsPreserve = /^\s|\s$/.test(text);
	const spaceAttr = needsPreserve ? ' xml:space="preserve"' : '';
	return `<c r="${cellRef}" t="inlineStr"${styleAttr}><is><t${spaceAttr}>${escaped}</t></is></c>`;
}

function renderWorksheetXml(worksheet, styleRegistry) {
	const colsXml = worksheet._columns
		.filter((col) => typeof col.width === 'number' && Number.isFinite(col.width) && col.width > 0)
		.map(
			(col) =>
				`<col min="${col.number}" max="${col.number}" width="${col.width.toFixed(2)}" customWidth="1"/>`
		)
		.join('');

	const rowsXmlParts = [];
	const rowNumbers = Array.from(worksheet._rows.keys()).sort((a, b) => a - b);
	for (const rowNumber of rowNumbers) {
		const row = worksheet._rows.get(rowNumber);
		const rowBold = Boolean(row.font?.bold);
		const colNumbers = Array.from(row._cells.keys()).sort((a, b) => a - b);
		const cellsXml = [];

		for (const colNumber of colNumbers) {
			const cell = row._cells.get(colNumber);
			const colDef = worksheet._columns[colNumber - 1];
			const bold = cell.font?.bold !== undefined ? Boolean(cell.font.bold) : rowBold;
			const numFmt = cell.numFmt || colDef?.numFmt || '';
			const styleIndex = styleRegistry.registerStyle({ bold, numFmt });
			const ref = `${columnNumberToName(colNumber)}${rowNumber}`;
			const cellXml = renderCellXml(ref, cell.value, styleIndex);
			if (cellXml) {
				cellsXml.push(cellXml);
			}
		}

		if (cellsXml.length > 0) {
			rowsXmlParts.push(`<row r="${rowNumber}">${cellsXml.join('')}</row>`);
		}
	}

	return [
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
		'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
		colsXml ? `<cols>${colsXml}</cols>` : '',
		`<sheetData>${rowsXmlParts.join('')}</sheetData>`,
		'</worksheet>'
	].join('');
}

export class Workbook {
	constructor() {
		this.creator = 'JobQore';
		this.created = new Date();
		this.worksheets = [];
		this.xlsx = {
			writeBuffer: async () => this._writeBuffer()
		};
	}

	addWorksheet(name) {
		const usedNames = new Set(this.worksheets.map((ws) => ws.name.toLowerCase()));
		const safeName = sanitizeSheetName(name, usedNames);
		const worksheet = new XlsxWorksheet(safeName);
		this.worksheets.push(worksheet);
		return worksheet;
	}

	async _writeBuffer() {
		const zip = new JSZip();
		const styleRegistry = new StyleRegistry();
		const createdIso = (this.created instanceof Date && !Number.isNaN(this.created.getTime())
			? this.created
			: new Date()
		).toISOString();

		const sheets = this.worksheets.length > 0 ? this.worksheets : [new XlsxWorksheet('Sheet1')];
		const sheetFiles = sheets.map((worksheet, index) => ({
			index: index + 1,
			name: worksheet.name,
			target: `worksheets/sheet${index + 1}.xml`,
			xml: renderWorksheetXml(worksheet, styleRegistry)
		}));

		const contentTypeOverrides = [
			'<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
			'<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
			'<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
			'<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
			...sheetFiles.map(
				(sheet) =>
					`<Override PartName="/xl/${sheet.target}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
			)
		].join('');

		zip.file(
			'[Content_Types].xml',
			`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${contentTypeOverrides}</Types>`
		);

		zip.file(
			'_rels/.rels',
			'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>'
		);

		zip.file(
			'docProps/core.xml',
			`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>${escapeXml(this.creator || 'JobQore')}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${createdIso}</dcterms:created></cp:coreProperties>`
		);

		zip.file(
			'docProps/app.xml',
			'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>JobQore</Application></Properties>'
		);

		const workbookRels = [
			...sheetFiles.map(
				(sheet) =>
					`<Relationship Id="rId${sheet.index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${sheet.target}"/>`
			),
			`<Relationship Id="rId${sheetFiles.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
		].join('');

		zip.file(
			'xl/_rels/workbook.xml.rels',
			`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${workbookRels}</Relationships>`
		);

		const workbookSheetsXml = sheetFiles
			.map((sheet) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${sheet.index}" r:id="rId${sheet.index}"/>`)
			.join('');

		zip.file(
			'xl/workbook.xml',
			`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${workbookSheetsXml}</sheets></workbook>`
		);

		zip.file('xl/styles.xml', styleRegistry.toStylesXml());

		for (const sheet of sheetFiles) {
			zip.file(`xl/${sheet.target}`, sheet.xml);
		}

		return zip.generateAsync({
			type: 'nodebuffer',
			compression: 'DEFLATE'
		});
	}
}
