// 复用材料包的 ZIP 写入器，离线生成 Excel。所有来源文本均为内联字符串。
const HomeworkWorkbook = {
    _text(value) {
        return String(value ?? '').slice(0, 32767)
            .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
            .replace(/_x[\dA-Fa-f]{4}_/g, s => '_x005F_' + s.slice(1))
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    },

    _sheet(table, ns) {
        const last = String.fromCharCode(64 + table.header.length) + (table.rows.length + 1);
        const cols = table.widths.map((width, i) =>
            '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + width + '" customWidth="1"/>').join('');
        const rows = [table.header, ...table.rows].map((row, i) => {
            const cells = row.map((value, j) => {
                const ref = String.fromCharCode(65 + j) + (i + 1);
                if (Number.isFinite(value)) {
                    return '<c r="' + ref + '" s="' + (table.rates.includes(j) ? 2 : 0) + '"><v>' + value + '</v></c>';
                }
                return '<c r="' + ref + '" t="inlineStr" s="' + (i ? 3 : 1) +
                    '"><is><t xml:space="preserve">' + this._text(value) + '</t></is></c>';
            });
            return '<row r="' + (i + 1) + '"' + (i ? '' : ' ht="26" customHeight="1"') + '>' + cells.join('') + '</row>';
        }).join('');
        return '<worksheet xmlns="' + ns + '"><dimension ref="A1:' + last + '"/>' +
            '<sheetViews><sheetView workbookViewId="0" showGridLines="1">' +
            '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
            '<sheetFormatPr defaultRowHeight="21"/><cols>' + cols + '</cols><sheetData>' + rows +
            '</sheetData><autoFilter ref="A1:' + last + '"/></worksheet>';
    },

    build(tables) {
        const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
        const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const pkg = 'http://schemas.openxmlformats.org/package/2006/';
        const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
        const entries = [];
        const put = (name, content) => entries.push({
            name, data: ZipWriter._utf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + content)
        });
        const relationships = rows => '<Relationships xmlns="' + pkg + 'relationships">' +
            rows.map(([type, target], index) => '<Relationship Id="rId' + (index + 1) + '" Type="' +
                rel + '/' + type + '" Target="' + target + '"/>').join('') + '</Relationships>';
        const paths = tables.map((_, i) => 'worksheets/sheet' + (i + 1) + '.xml');
        put('[Content_Types].xml', '<Types xmlns="' + pkg + 'content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Override PartName="/xl/workbook.xml" ContentType="' + mime + 'sheet.main+xml"/>' +
            '<Override PartName="/xl/styles.xml" ContentType="' + mime + 'styles+xml"/>' +
            paths.map(path => '<Override PartName="/xl/' + path + '" ContentType="' + mime + 'worksheet+xml"/>').join('') + '</Types>');
        put('_rels/.rels', relationships([['officeDocument', 'xl/workbook.xml']]));
        put('xl/_rels/workbook.xml.rels', relationships([...paths.map(path => ['worksheet', path]), ['styles', 'styles.xml']]));
        put('xl/workbook.xml', '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets>' +
            tables.map((table, i) => '<sheet name="' + this._text(table.name) + '" sheetId="' + (i + 1) +
                '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets></workbook>');
        put('xl/styles.xml', '<styleSheet xmlns="' + main + '">' +
            '<fonts count="2"><font><sz val="11"/><name val="Microsoft YaHei"/></font>' +
            '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font></fonts>' +
            '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
            '<fill><patternFill patternType="solid"><fgColor rgb="FF116B60"/><bgColor indexed="64"/></patternFill></fill></fills>' +
            '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
            '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
            '<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
            '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFill="1" applyFont="1" applyAlignment="1">' +
            '<alignment horizontal="center" vertical="center"/></xf>' +
            '<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1">' +
            '<alignment vertical="center" wrapText="1"/></xf></cellXfs>' +
            '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
        tables.forEach((table, i) => put('xl/' + paths[i], this._sheet(table, main)));
        return ZipWriter.build(entries);
    }
};
