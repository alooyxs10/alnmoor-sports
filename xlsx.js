/* xlsx.js — قارئ وكاتب XLSX مصغّر بلا مكتبات خارجية.
   window.XlsxMini = { writeWorkbook, readWorkbook }
   الكتابة: ZIP بطريقة stored مع CRC32، أوراق RTL، sharedStrings، تنسيق ترويسة.
   القراءة: ZIP (stored + deflate عبر DecompressionStream)، sharedStrings،
   inlineStr، خلايا نص/رقم/منطقي/صيغة، أعمدة متناثرة. */
(function () {
  'use strict';

  /* ---------- أدوات عامة ---------- */
  var TE = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  var TD = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;

  function utf8Encode(str) {
    if (TE) return TE.encode(str);
    var esc = unescape(encodeURIComponent(str));
    var out = new Uint8Array(esc.length);
    for (var i = 0; i < esc.length; i++) out[i] = esc.charCodeAt(i);
    return out;
  }
  function utf8Decode(bytes) {
    if (TD) return TD.decode(bytes);
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(s));
  }

  function xmlEscape(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
      // إزالة محارف تحكم غير صالحة في XML 1.0 (عدا tab/newline/CR)
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  }
  function xmlUnescape(s) {
    if (s == null) return '';
    return String(s)
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) { return String.fromCodePoint(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function (_, d) { return String.fromCodePoint(parseInt(d, 10)); })
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  }
  function attr(tag, name) {
    // يقرأ سمة مع أو بدون بادئة نطاق (مثل r:id)
    var re = new RegExp('(?:^|\\s)(?:[A-Za-z_][\\w.-]*:)?' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*=\\s*"([^"]*)"');
    var m = re.exec(tag);
    if (m) return xmlUnescape(m[1]);
    re = new RegExp('(?:^|\\s)(?:[A-Za-z_][\\w.-]*:)?' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "\\s*=\\s*'([^']*)'");
    m = re.exec(tag);
    return m ? xmlUnescape(m[1]) : null;
  }
  function colToIndex(ref) { // "BC12" -> 54 (0-based)
    var m = /^([A-Z]+)/i.exec(ref || '');
    if (!m) return -1;
    var n = 0, letters = m[1].toUpperCase();
    for (var i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
    return n - 1;
  }
  function indexToCol(idx) {
    var s = '', n = idx + 1;
    while (n > 0) { var r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }

  /* ---------- CRC32 ---------- */
  var CRC_TABLE = (function () {
    var t = new Int32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c;
    }
    return t;
  })();
  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /* ---------- كتابة ZIP (stored) ---------- */
  function zipStored(files) { // files: [{name, data:Uint8Array}]
    var chunks = [], central = [], offset = 0;
    var now = new Date();
    var dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((Math.floor(now.getSeconds() / 2)) & 31);
    var dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
    files.forEach(function (f) {
      var nameBytes = utf8Encode(f.name);
      var crc = crc32(f.data);
      var local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);          // version needed
      local.setUint16(6, 0x0800, true);      // UTF-8 flag
      local.setUint16(8, 0, true);           // stored
      local.setUint16(10, dosTime, true);
      local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, f.data.length, true);
      local.setUint32(22, f.data.length, true);
      local.setUint16(26, nameBytes.length, true);
      local.setUint16(28, 0, true);
      chunks.push(new Uint8Array(local.buffer), nameBytes, f.data);

      var cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true);
      cen.setUint16(4, 20, true);            // version made by
      cen.setUint16(6, 20, true);
      cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, 0, true);
      cen.setUint16(12, dosTime, true);
      cen.setUint16(14, dosDate, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, f.data.length, true);
      cen.setUint32(24, f.data.length, true);
      cen.setUint16(28, nameBytes.length, true);
      cen.setUint32(42, offset, true);
      central.push(new Uint8Array(cen.buffer), nameBytes);
      offset += 30 + nameBytes.length + f.data.length;
    });
    var centralSize = central.reduce(function (a, c) { return a + c.length; }, 0);
    var eocd = new DataView(new ArrayBuffer(22));
    eocd.setUint32(0, 0x06054b50, true);
    eocd.setUint16(8, files.length, true);
    eocd.setUint16(10, files.length, true);
    eocd.setUint32(12, centralSize, true);
    eocd.setUint32(16, offset, true);
    var all = chunks.concat(central, [new Uint8Array(eocd.buffer)]);
    var total = all.reduce(function (a, c) { return a + c.length; }, 0);
    var out = new Uint8Array(total), pos = 0;
    all.forEach(function (c) { out.set(c, pos); pos += c.length; });
    return out;
  }

  /* ---------- كتابة XLSX ---------- */
  function sanitizeSheetName(name, used) {
    var s = String(name == null ? 'ورقة' : name).replace(/[\[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'ورقة';
    var base = s, i = 2;
    while (used[s]) { var suffix = ' (' + i + ')'; s = base.slice(0, 31 - suffix.length) + suffix; i++; }
    used[s] = true;
    return s;
  }

  function writeWorkbook(sheets) {
    sheets = (sheets && sheets.length) ? sheets : [{ name: 'ورقة1', rows: [] }];
    var used = {};
    var norm = sheets.map(function (sh) {
      return { name: sanitizeSheetName(sh.name, used), rows: sh.rows || [] };
    });

    // shared strings
    var shared = [], sharedIndex = Object.create(null), sharedTotal = 0;
    norm.forEach(function (sh) {
      sh.rows.forEach(function (row) {
        (row || []).forEach(function (v) {
          if (typeof v === 'string') {
            sharedTotal++;
            if (!(v in sharedIndex)) { sharedIndex[v] = shared.length; shared.push(v); }
          }
        });
      });
    });

    var sheetXmls = norm.map(function (sh) {
      var maxCol = 0;
      sh.rows.forEach(function (r) { if (r && r.length > maxCol) maxCol = r.length; });
      // عرض الأعمدة من أطول قيمة
      var widths = [];
      for (var c = 0; c < maxCol; c++) widths.push(10);
      sh.rows.forEach(function (row) {
        (row || []).forEach(function (v, ci) {
          if (v != null) {
            var len = String(v).length;
            // العربية أعرض بصرياً قليلاً
            if (/[\u0600-\u06FF]/.test(String(v))) len = Math.ceil(len * 1.15);
            if (len + 2 > widths[ci]) widths[ci] = Math.min(48, len + 2);
          }
        });
      });
      var cols = widths.map(function (w, ci) {
        return '<col min="' + (ci + 1) + '" max="' + (ci + 1) + '" width="' + w + '" customWidth="1"/>';
      }).join('');
      var rowsXml = sh.rows.map(function (row, ri) {
        var cells = '';
        (row || []).forEach(function (v, ci) {
          if (v == null || v === '') return;
          var ref = indexToCol(ci) + (ri + 1);
          var style = ri === 0 ? ' s="1"' : '';
          if (typeof v === 'number' && isFinite(v)) {
            cells += '<c r="' + ref + '"' + style + '><v>' + v + '</v></c>';
          } else if (typeof v === 'boolean') {
            cells += '<c r="' + ref + '" t="b"' + style + '><v>' + (v ? 1 : 0) + '</v></c>';
          } else {
            cells += '<c r="' + ref + '" t="s"' + style + '><v>' + sharedIndex[String(v)] + '</v></c>';
          }
        });
        return '<row r="' + (ri + 1) + '">' + cells + '</row>';
      }).join('');
      var dim = maxCol > 0 && sh.rows.length > 0
        ? 'A1:' + indexToCol(maxCol - 1) + sh.rows.length : 'A1';
      var filter = (sh.rows.length > 1 && maxCol > 0)
        ? '<autoFilter ref="A1:' + indexToCol(maxCol - 1) + sh.rows.length + '"/>' : '';
      return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<dimension ref="' + dim + '"/>' +
        '<sheetViews><sheetView workbookViewId="0" rightToLeft="1">' +
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
        '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>' +
        '<sheetFormatPr defaultRowHeight="15"/>' +
        (cols ? '<cols>' + cols + '</cols>' : '') +
        '<sheetData>' + rowsXml + '</sheetData>' + filter + '</worksheet>';
    });

    var workbookXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      norm.map(function (sh, i) {
        return '<sheet name="' + xmlEscape(sh.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
      }).join('') + '</sheets></workbook>';

    var workbookRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      norm.map(function (_, i) {
        return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
      }).join('') +
      '<Relationship Id="rId' + (norm.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>' +
      '<Relationship Id="rId' + (norm.length + 2) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>';

    var contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      norm.map(function (_, i) {
        return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
      }).join('') +
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>';

    var rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';

    var sharedXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' + sharedTotal + '" uniqueCount="' + shared.length + '">' +
      shared.map(function (s) {
        var preserve = /^\s|\s$/.test(s) ? ' xml:space="preserve"' : '';
        return '<si><t' + preserve + '>' + xmlEscape(s) + '</t></si>';
      }).join('') + '</sst>';

    // styles: 0 افتراضي، 1 ترويسة (عريض، خلفية ذهبية #F2C230، نص فحمي، محاذاة وسط)
    var stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FF1A1A1A"/><name val="Calibri"/></font></fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFF2C230"/><bgColor rgb="FFF2C230"/></patternFill></fill></fills>' +
      '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
      '<border><left style="thin"><color rgb="FFB9B9B9"/></left><right style="thin"><color rgb="FFB9B9B9"/></right>' +
      '<top style="thin"><color rgb="FFB9B9B9"/></top><bottom style="thin"><color rgb="FFB9B9B9"/></bottom><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">' +
      '<alignment horizontal="center" vertical="center" wrapText="1"/></xf></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

    var files = [
      { name: '[Content_Types].xml', data: utf8Encode(contentTypes) },
      { name: '_rels/.rels', data: utf8Encode(rootRels) },
      { name: 'xl/workbook.xml', data: utf8Encode(workbookXml) },
      { name: 'xl/_rels/workbook.xml.rels', data: utf8Encode(workbookRels) },
      { name: 'xl/sharedStrings.xml', data: utf8Encode(sharedXml) },
      { name: 'xl/styles.xml', data: utf8Encode(stylesXml) }
    ];
    sheetXmls.forEach(function (xml, i) {
      files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: utf8Encode(xml) });
    });
    return zipStored(files);
  }

  /* ---------- قراءة ZIP ---------- */
  function readZipEntries(bytes) {
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // البحث عن End Of Central Directory من النهاية
    var eocd = -1;
    var minPos = Math.max(0, bytes.length - 22 - 65536);
    for (var i = bytes.length - 22; i >= minPos; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('الملف ليس ملف XLSX/ZIP صالحاً');
    var count = view.getUint16(eocd + 10, true);
    var cdOffset = view.getUint32(eocd + 16, true);
    var entries = [];
    var pos = cdOffset;
    for (var e = 0; e < count; e++) {
      if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) break;
      var method = view.getUint16(pos + 10, true);
      var compSize = view.getUint32(pos + 20, true);
      var nameLen = view.getUint16(pos + 28, true);
      var extraLen = view.getUint16(pos + 30, true);
      var commentLen = view.getUint16(pos + 32, true);
      var localOffset = view.getUint32(pos + 42, true);
      var name = utf8Decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      entries.push({ name: name, method: method, compSize: compSize, localOffset: localOffset });
      pos += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  function entryData(bytes, entry) {
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var pos = entry.localOffset;
    if (view.getUint32(pos, true) !== 0x04034b50) return Promise.reject(new Error('بنية ZIP تالفة: ' + entry.name));
    var nameLen = view.getUint16(pos + 26, true);
    var extraLen = view.getUint16(pos + 28, true);
    var start = pos + 30 + nameLen + extraLen;
    var comp = bytes.subarray(start, start + entry.compSize);
    if (entry.method === 0) return Promise.resolve(comp.slice());
    if (entry.method === 8) {
      if (typeof DecompressionStream === 'undefined') {
        return Promise.reject(new Error('هذا الجهاز لا يدعم فك ضغط ملفات Excel (DecompressionStream غير متاح)'));
      }
      var ds = new DecompressionStream('deflate-raw');
      var stream = new Blob([comp]).stream().pipeThrough(ds);
      return new Response(stream).arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
    }
    return Promise.reject(new Error('طريقة ضغط غير مدعومة في ملف Excel: ' + entry.method));
  }

  /* ---------- قراءة XLSX ---------- */
  function extractTextNodes(xmlFragment) {
    // يجمع كل <t>...</t> (يشمل النص الغني r/t و inlineStr is/t)
    var out = '', re = /<(?:[A-Za-z_][\w.-]*:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?t>/g, m;
    while ((m = re.exec(xmlFragment)) !== null) out += xmlUnescape(m[1]);
    return out;
  }
  function parseSharedStrings(xml) {
    var strings = [];
    if (!xml) return strings;
    var re = /<(?:[A-Za-z_][\w.-]*:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?si>/g, m;
    while ((m = re.exec(xml)) !== null) strings.push(extractTextNodes(m[1]));
    return strings;
  }
  function parseSheet(xml, shared) {
    var rowsByIndex = Object.create(null);
    var maxRow = -1, maxCol = -1;
    var rowRe = /<(?:[A-Za-z_][\w.-]*:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?row>)/g;
    var rm, sequentialRow = 0;
    while ((rm = rowRe.exec(xml)) !== null) {
      var rowAttrs = rm[1] || '';
      var rowNum = attr(rowAttrs, 'r');
      var rowIdx = rowNum ? parseInt(rowNum, 10) - 1 : sequentialRow;
      sequentialRow = rowIdx + 1;
      var inner = rm[2] || '';
      var cells = rowsByIndex[rowIdx] || (rowsByIndex[rowIdx] = Object.create(null));
      var cellRe = /<(?:[A-Za-z_][\w.-]*:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?c>)/g;
      var cm, sequentialCol = 0;
      while ((cm = cellRe.exec(inner)) !== null) {
        var cAttrs = cm[1] || '', cInner = cm[2] || '';
        var ref = attr(cAttrs, 'r');
        var colIdx = ref ? colToIndex(ref) : sequentialCol;
        if (colIdx < 0) colIdx = sequentialCol;
        sequentialCol = colIdx + 1;
        var type = attr(cAttrs, 't') || 'n';
        var value = null;
        if (type === 'inlineStr') {
          value = extractTextNodes(cInner);
        } else {
          var vm = /<(?:[A-Za-z_][\w.-]*:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?v>/.exec(cInner);
          var raw = vm ? xmlUnescape(vm[1]) : null;
          if (raw != null && raw !== '') {
            if (type === 's') {
              var si = parseInt(raw, 10);
              value = (si >= 0 && si < shared.length) ? shared[si] : '';
            } else if (type === 'b') {
              value = (raw === '1' || raw.toLowerCase() === 'true');
            } else if (type === 'str' || type === 'e') {
              value = raw;
            } else {
              var num = Number(raw);
              value = isNaN(num) ? raw : num;
            }
          }
        }
        cells[colIdx] = value;
        if (colIdx > maxCol) maxCol = colIdx;
      }
      if (rowIdx > maxRow) maxRow = rowIdx;
    }
    var rows = [];
    for (var r = 0; r <= maxRow; r++) {
      var row = [];
      var map = rowsByIndex[r] || {};
      for (var c = 0; c <= maxCol; c++) row.push(c in map ? map[c] : null);
      rows.push(row);
    }
    // حذف صفوف فارغة تماماً من النهاية
    while (rows.length && rows[rows.length - 1].every(function (v) { return v == null || v === ''; })) rows.pop();
    return rows;
  }

  function readWorkbook(arrayBuffer) {
    var bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    var entries;
    try { entries = readZipEntries(bytes); }
    catch (err) { return Promise.reject(err); }
    var byName = Object.create(null);
    entries.forEach(function (e) { byName[e.name.replace(/^\//, '')] = e; });

    function readText(name) {
      var entry = byName[name];
      if (!entry) return Promise.resolve(null);
      return entryData(bytes, entry).then(utf8Decode);
    }

    return Promise.all([readText('xl/workbook.xml'), readText('xl/_rels/workbook.xml.rels'), readText('xl/sharedStrings.xml')])
      .then(function (parts) {
        var workbookXml = parts[0], relsXml = parts[1], sharedXml = parts[2];
        if (!workbookXml) throw new Error('الملف لا يحتوي مصنف Excel صالحاً (xl/workbook.xml مفقود)');
        var shared = parseSharedStrings(sharedXml);
        var relMap = Object.create(null);
        if (relsXml) {
          var relRe = /<(?:[A-Za-z_][\w.-]*:)?Relationship\b([^>]*?)\/?>/g, m;
          while ((m = relRe.exec(relsXml)) !== null) {
            var id = attr(m[1], 'Id'), target = attr(m[1], 'Target');
            if (id && target) relMap[id] = target;
          }
        }
        var sheetDefs = [];
        var sheetRe = /<(?:[A-Za-z_][\w.-]*:)?sheet\b([^>]*?)\/?>/g, sm;
        while ((sm = sheetRe.exec(workbookXml)) !== null) {
          var name = attr(sm[1], 'name') || ('ورقة' + (sheetDefs.length + 1));
          var rid = attr(sm[1], 'id'); // r:id
          var target = rid ? relMap[rid] : null;
          var path = null;
          if (target) {
            target = target.replace(/^\//, '');
            path = target.indexOf('xl/') === 0 ? target : 'xl/' + target.replace(/^\.\//, '');
          }
          if (!path || !byName[path]) {
            var guess = 'xl/worksheets/sheet' + (sheetDefs.length + 1) + '.xml';
            if (byName[guess]) path = guess;
          }
          sheetDefs.push({ name: name, path: path });
        }
        if (!sheetDefs.length) throw new Error('لا توجد أوراق في ملف Excel');
        return Promise.all(sheetDefs.map(function (def) {
          if (!def.path) return { name: def.name, rows: [] };
          return readText(def.path).then(function (xml) {
            return { name: def.name, rows: xml ? parseSheet(xml, shared) : [] };
          });
        }));
      })
      .then(function (sheets) { return { sheets: sheets }; });
  }

  var api = { writeWorkbook: writeWorkbook, readWorkbook: readWorkbook };
  if (typeof window !== 'undefined') window.XlsxMini = api;
  if (typeof globalThis !== 'undefined') globalThis.XlsxMini = api;
})();
