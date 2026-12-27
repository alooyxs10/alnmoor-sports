/* فريق النمور الرياضي | ALNMOOR — واجهة ويب محلية كاملة (نسخة PWA 1.1.3).
   تتواصل مع جسر الويب عبر window.AndroidBridge (pwa-bridge.js):
   البيانات والوثائق في IndexedDB على هذا الجهاز فقط، بلا خادم وبلا مزامنة.
   الأقسام: الرئيسية، اللاعبون، المدربون، البيانات. */
(function () {
  'use strict';

  /* iOS 1.1.3: الشاشة ثابتة — منع زوم الصفحة بإيماءات Safari
     (قرص الأصابع) خارج عارض الوثائق. داخل العارض تبقى الإيماءات
     كما هي حتى يعمل تكبير الصورة نفسها بالقرص والضغطتين. */
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (type) {
    document.addEventListener(type, function (e) {
      var inViewer = e.target && e.target.closest &&
                     e.target.closest('.viewer-stage');
      if (!inViewer) e.preventDefault();
    }, { passive: false });
  });

  /* ================= أدوات نصية ================= */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* تطبيع عربي موحّد: إزالة تشكيل/تطويل، إأآ→ا، ة→ه، ى→ي، ؤ→و، ئ→ي،
     مسافات موحدة، lowercase. يُستخدم للبحث وكشف التكرار ومطابقة الفئات. */
  function normalizeName(s) {
    return String(s == null ? '' : s)
      .replace(/[\u064B-\u065F\u0670\u0640\u06D6-\u06ED]/g, '') // تشكيل + تطويل
      .replace(/[\u0625\u0623\u0622\u0671]/g, '\u0627') // إ أ آ ٱ → ا
      .replace(/\u0629/g, '\u0647')                    // ة → ه
      .replace(/\u0649/g, '\u064A')                    // ى → ي
      .replace(/\u0624/g, '\u0648')                    // ؤ → و
      .replace(/\u0626/g, '\u064A')                    // ئ → ي
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }
  function normalizeHeader(s) {
    return normalizeName(s).replace(/[\s_\-./()]+/g, '');
  }
  function digitsOnly(s) {
    return String(s == null ? '' : s)
      .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); })
      .replace(/\D/g, '');
  }

  /* ================= CSV ================= */
  function detectDelimiter(firstLine) {
    var candidates = [',', ';', '\t'];
    var best = ',', bestCount = -1;
    candidates.forEach(function (d) {
      var count = 0, inQ = false;
      for (var i = 0; i < firstLine.length; i++) {
        var ch = firstLine[i];
        if (ch === '"') inQ = !inQ;
        else if (ch === d && !inQ) count++;
      }
      if (count > bestCount) { bestCount = count; best = d; }
    });
    return best;
  }
  function parseCsv(text) {
    var src = String(text == null ? '' : text).replace(/^\uFEFF/, '');
    if (!src.trim()) return [];
    var firstLine = src.split(/\r\n|\r|\n/)[0] || '';
    var delim = detectDelimiter(firstLine);
    var rows = [], row = [], field = '', inQuotes = false;
    for (var i = 0; i < src.length; i++) {
      var ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else field += ch;
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === delim) {
        row.push(field); field = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && src[i + 1] === '\n') i++;
        row.push(field); field = '';
        rows.push(row); row = [];
      } else field += ch;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    // حذف صفوف فارغة تماماً من النهاية
    while (rows.length && rows[rows.length - 1].every(function (v) { return String(v).trim() === ''; })) rows.pop();
    return rows;
  }
  function buildCsv(rows) {
    // BOM ليفتح Excel العربية صحيحة + CRLF + اقتباس قياسي
    var lines = (rows || []).map(function (row) {
      return (row || []).map(function (v) {
        var s = v == null ? '' : String(v);
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(',');
    });
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  /* ================= حقول الاستيراد ومطابقة الأعمدة ================= */
  var IMPORT_FIELDS = {
    players: [
      { key: 'name', label: 'الاسم', required: true, synonyms: ['الاسم', 'اسم اللاعب', 'اللاعب', 'name', 'player', 'playername', 'fullname'] },
      { key: 'number', label: 'الرقم', synonyms: ['الرقم', 'رقم اللاعب', 'رقم القميص', 'number', 'no', 'num', 'shirt', 'jersey'] },
      { key: 'birth_year', label: 'سنة الميلاد (المواليد)', synonyms: ['سنة الميلاد', 'المواليد', 'تاريخ الميلاد', 'الميلاد', 'تاريخ الولادة', 'birthyear', 'yearofbirth', 'birthdate', 'birth', 'dob', 'dateofbirth'] },
      { key: 'category', label: 'الفئة', synonyms: ['الفئة', 'الفئه', 'التصنيف', 'category', 'cat', 'group', 'team', 'الفريق'] },
      { key: 'phone', label: 'جوال اللاعب', synonyms: ['جوال اللاعب', 'الجوال', 'رقم الجوال', 'الهاتف', 'جوال', 'phone', 'mobile', 'tel', 'playerphone'] },
      { key: 'guardian_phone', label: 'جوال ولي الأمر', synonyms: ['جوال ولي الأمر', 'ولي الأمر', 'جوال ولي الامر', 'guardianphone', 'guardian', 'parentphone', 'parent'] }
    ],
    coaches: [
      { key: 'name', label: 'الاسم', required: true, synonyms: ['الاسم', 'اسم المدرب', 'المدرب', 'name', 'coach', 'coachname', 'fullname'] },
      { key: 'category', label: 'الفئات (يمكن أكثر من فئة مفصولة بـ ، أو /)', synonyms: ['الفئة', 'الفئات', 'الفئه', 'التصنيف', 'category', 'categories', 'cat', 'group', 'team', 'الفريق'] },
      { key: 'job_title', label: 'المسمى الوظيفي', synonyms: ['المسمى الوظيفي', 'المسمى', 'الوظيفة', 'المنصب', 'jobtitle', 'title', 'job', 'role', 'position'] }
    ]
  };
  function guessMapping(headers, type) {
    var fields = IMPORT_FIELDS[type] || IMPORT_FIELDS.players;
    var normHeaders = (headers || []).map(function (h) { return normalizeHeader(h); });
    var mapping = {}, usedCols = {};
    // تمرير أول: تطابق تام مع مرادف
    fields.forEach(function (f) {
      mapping[f.key] = -1;
      var syns = f.synonyms.map(normalizeHeader);
      for (var i = 0; i < normHeaders.length; i++) {
        if (!usedCols[i] && syns.indexOf(normHeaders[i]) !== -1) {
          mapping[f.key] = i; usedCols[i] = true; break;
        }
      }
    });
    // تمرير ثانٍ: احتواء (عنوان يحتوي المرادف أو العكس) لما لم يُطابَق
    fields.forEach(function (f) {
      if (mapping[f.key] !== -1) return;
      var syns = f.synonyms.map(normalizeHeader).filter(function (s) { return s.length >= 3; });
      for (var i = 0; i < normHeaders.length; i++) {
        if (usedCols[i] || !normHeaders[i]) continue;
        var hit = syns.some(function (s) {
          return normHeaders[i].indexOf(s) !== -1 || s.indexOf(normHeaders[i]) !== -1;
        });
        if (hit) { mapping[f.key] = i; usedCols[i] = true; break; }
      }
    });
    return mapping;
  }

  /* كشف التكرار بالاسم المطبّع: مقابل الموجود وداخل الملف نفسه.
     يعيد مصفوفة بالمكررات فقط: [{index, existingId|null, firstIndex|null}] */
  function findDuplicates(records, existing) {
    var existingByName = {};
    (existing || []).forEach(function (e) {
      var key = normalizeName(e && e.name);
      if (key && !(key in existingByName)) existingByName[key] = e.id;
    });
    var firstSeen = {};
    var dups = [];
    (records || []).forEach(function (rec, i) {
      var key = normalizeName(rec && rec.name);
      if (!key) return;
      var existingId = key in existingByName ? existingByName[key] : null;
      var firstIndex = key in firstSeen ? firstSeen[key] : null;
      if (existingId != null || firstIndex != null) {
        dups.push({ index: i, existingId: existingId, firstIndex: firstIndex });
      }
      if (!(key in firstSeen)) firstSeen[key] = i;
    });
    return dups;
  }

  /* تحويل تاريخ: رقم Excel تسلسلي أو dd/mm/yyyy وأشباهه أو ISO -> yyyy-mm-dd */
  function toIsoDate(value) {
    if (value == null || value === '') return '';
    if (typeof value === 'number' && isFinite(value)) {
      // تاريخ Excel التسلسلي (نظام 1900 مع خطأ السنة الكبيسة) — الأساس 1899-12-30
      if (value < 1 || value > 2958465) return '';
      var d = new Date(Math.round((value - 25569) * 86400 * 1000));
      return isoOf(d);
    }
    var s = String(value).trim()
      .replace(/[\u0660-\u0669]/g, function (c) { return String(c.charCodeAt(0) - 0x0660); });
    var m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);       // yyyy-mm-dd
    if (m) return validIso(+m[1], +m[2], +m[3]);
    m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(s);          // dd/mm/yyyy
    if (m) return validIso(+m[3], +m[2], +m[1]);
    m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/.exec(s);         // dd/mm/yy
    if (m) return validIso(2000 + (+m[3]), +m[2], +m[1]);
    var parsed = Date.parse(s);
    if (!isNaN(parsed)) return isoOf(new Date(parsed));
    return '';
  }
  function isoOf(d) {
    if (isNaN(d.getTime())) return '';
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
  }
  function validIso(y, mo, da) {
    if (mo < 1 || mo > 12 || da < 1 || da > 31) return '';
    var d = new Date(Date.UTC(y, mo - 1, da));
    if (d.getUTCFullYear() !== y || d.getUTCMonth() !== mo - 1 || d.getUTCDate() !== da) return '';
    return isoOf(d);
  }
  /* سنة الميلاد فقط: تُقبل سنة (2010) أو تاريخ كامل ويُحفظ عامه فقط */
  function currentYear() { return new Date().getFullYear(); }
  function validBirthYear(y) {
    return Number.isInteger(y) && y >= 1950 && y <= currentYear() ? y : null;
  }
  /* يعيد: '' إن كان فارغاً، السنة رقماً إن صحّت، null إن لم تُفهم/خارج النطاق */
  function parseBirthYear(value) {
    if (value == null || value === '') return '';
    if (typeof value === 'number' && isFinite(value)) {
      if (Number.isInteger(value) && validBirthYear(value) != null) return value;
      var isoNum = toIsoDate(value); // رقم Excel التسلسلي
      return isoNum ? validBirthYear(+isoNum.slice(0, 4)) : null;
    }
    var s = String(value).trim()
      .replace(/[\u0660-\u0669]/g, function (c) { return String(c.charCodeAt(0) - 0x0660); });
    if (!s) return '';
    if (/^\d{4}$/.test(s)) return validBirthYear(+s);
    if (/^\d+$/.test(s)) return null; // رقم ليس سنة من 4 خانات
    var iso = toIsoDate(s);
    return iso ? validBirthYear(+iso.slice(0, 4)) : null;
  }
  /* تحقق حقل النموذج: {ok, year|null, error} — فارغ يعني اختياري */
  function validateBirthYearInput(raw) {
    var s = String(raw == null ? '' : raw).trim()
      .replace(/[\u0660-\u0669]/g, function (c) { return String(c.charCodeAt(0) - 0x0660); });
    if (!s) return { ok: true, year: null };
    if (!/^\d{4}$/.test(s)) {
      return { ok: false, error: 'سنة الميلاد يجب أن تكون سنة من 4 أرقام فقط، مثال: 2010' };
    }
    var y = +s;
    if (validBirthYear(y) == null) {
      return { ok: false, error: 'سنة الميلاد يجب أن تكون بين 1950 و' + currentYear() };
    }
    return { ok: true, year: y };
  }
  function birthYearOf(person) {
    if (!person) return null;
    var v = person.birth_year != null ? person.birth_year : person.birth_date;
    var y = parseBirthYear(v);
    return typeof y === 'number' ? y : null;
  }
  function todayStamp() {
    var d = new Date(), p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function todayAr() {
    var months = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
    var d = new Date();
    return d.getDate() + ' ' + months[d.getMonth()] + ' ' + d.getFullYear();
  }

  /* ================= الجسر ================= */
  var hasRealBridge = !!(window.AndroidBridge && typeof window.AndroidBridge.getAppState === 'function');

  var pending = { pickImage: null, pickImport: null, pickRestore: null, pdf: null };
  function settlePending(key, jsonString) {
    var resolve = pending[key];
    pending[key] = null;
    var data;
    try { data = typeof jsonString === 'string' ? JSON.parse(jsonString) : (jsonString || {}); }
    catch (e) { data = { ok: false, error: 'رد غير صالح من التطبيق' }; }
    if (resolve) resolve(data);
  }
  window.__onPickImage = function (s) { settlePending('pickImage', s); };
  window.__onPickImport = function (s) { settlePending('pickImport', s); };
  window.__onPickRestore = function (s) { settlePending('pickRestore', s); };
  window.__onPdf = function (s) { settlePending('pdf', s); };

  /* ---- محاكاة ذاكرة للمعاينة فقط عند غياب الجسر (لا تُستخدم داخل التطبيق) ---- */
  function createMockBridge() {
    var KEY = 'alnmoor_mock_v1';
    var store = { pin: null, theme: 'light', categories: [], players: [], coaches: [], nextId: 1 };
    try {
      var raw = window.localStorage && localStorage.getItem(KEY);
      if (raw) store = Object.assign(store, JSON.parse(raw));
    } catch (e) { /* ذاكرة فقط */ }
    var downloads = {}, pendingRestoreText = null;
    function persist() {
      try { if (window.localStorage) localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { /* حصة ممتلئة: تبقى بالذاكرة */ }
    }
    function ok(extra) { return JSON.stringify(Object.assign({ ok: true }, extra || {})); }
    function fail(error) { return JSON.stringify({ ok: false, error: error }); }
    function dupFail(list, data, label) {
      if (data.allow_duplicate) return null;
      var key = normalizeName(data.name);
      var existing = list.find(function (x) {
        return x.id !== data.id && normalizeName(x.name) === key;
      });
      if (!existing) return null;
      return JSON.stringify({
        ok: false, duplicate: true, existing_id: existing.id,
        error: label + ' مسجل مسبقاً: ' + existing.name
      });
    }
    function hash(s) { var h = 0; for (var i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0; return String(h); }
    function triggerDownload(blob, filename) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    }
    function pickFile(accept, capture, cb) {
      var input = document.createElement('input');
      input.type = 'file'; input.accept = accept;
      if (capture) input.setAttribute('capture', 'environment');
      input.style.display = 'none';
      document.body.appendChild(input);
      var done = false;
      input.addEventListener('change', function () {
        done = true;
        var file = input.files && input.files[0];
        input.remove();
        cb(file || null);
      });
      input.addEventListener('cancel', function () { if (!done) { input.remove(); cb(null); } });
      input.click();
    }
    function upsert(list, data, fields) {
      var item;
      if (data.id != null) {
        item = list.find(function (x) { return x.id === data.id; });
        if (!item) return null;
      } else { item = { id: store.nextId++ }; list.push(item); }
      fields.forEach(function (f) { item[f] = data[f] != null ? data[f] : null; });
      item.docs = (data.docs || []).map(function (d, i) {
        return { id: item.id * 100 + i + 1, kind: d.kind, path: d.path, url: d.path };
      });
      persist();
      return item;
    }
    return {
      getAppState: function () { return ok({ hasPin: !!store.pin, theme: store.theme }); },
      setPin: function (pin) { store.pin = String(pin); persist(); return ok(); },
      verifyPin: function (pin) { return store.pin === String(pin) ? ok() : fail('رمز PIN غير صحيح'); },
      changePin: function (oldPin, newPin) {
        if (store.pin !== String(oldPin)) return fail('رمز PIN الحالي غير صحيح');
        store.pin = String(newPin); persist(); return ok();
      },
      setTheme: function (theme) { store.theme = theme; persist(); return ok(); },
      listData: function () {
        store.coaches.forEach(function (c) {
          if (!Array.isArray(c.category_ids)) {
            c.category_ids = c.category_id != null ? [c.category_id] : [];
          }
        });
        return ok({
          categories: JSON.parse(JSON.stringify(store.categories)),
          players: JSON.parse(JSON.stringify(store.players)),
          coaches: JSON.parse(JSON.stringify(store.coaches))
        });
      },
      saveCategory: function (json) {
        var d = JSON.parse(json);
        var name = String(d.name || '').trim();
        if (!name) return fail('اسم الفئة مطلوب');
        var dup = store.categories.some(function (c) {
          return normalizeName(c.name) === normalizeName(name) && c.id !== d.id;
        });
        if (dup) return fail('توجد فئة بهذا الاسم مسبقاً');
        var cat;
        if (d.id != null) {
          cat = store.categories.find(function (c) { return c.id === d.id; });
          if (!cat) return fail('الفئة غير موجودة');
          cat.name = name;
        } else {
          cat = { id: store.nextId++, name: name, sort_order: store.categories.length };
          store.categories.push(cat);
        }
        persist(); return ok({ id: cat.id });
      },
      deleteCategory: function (id) {
        var used = store.players.some(function (p) { return p.category_id === id; }) ||
                   store.coaches.some(function (c) { return coachCategoryIds(c).indexOf(id) !== -1; });
        if (used) return fail('لا يمكن حذف فئة مرتبطة بلاعبين أو مدربين. انقلهم لفئة أخرى أولاً.');
        store.categories = store.categories.filter(function (c) { return c.id !== id; });
        persist(); return ok();
      },
      savePlayer: function (json) {
        var d = JSON.parse(json);
        if (!String(d.name || '').trim()) return fail('اسم اللاعب مطلوب');
        var dupP = dupFail(store.players, d, 'هذا اللاعب');
        if (dupP) return dupP;
        var item = upsert(store.players, d, ['name', 'number', 'birth_year', 'category_id', 'phone', 'guardian_phone']);
        return item ? ok({ id: item.id }) : fail('اللاعب غير موجود');
      },
      saveCoach: function (json) {
        var d = JSON.parse(json);
        if (!String(d.name || '').trim()) return fail('اسم المدرب مطلوب');
        var dupC = dupFail(store.coaches, d, 'هذا المدرب');
        if (dupC) return dupC;
        if (!Array.isArray(d.category_ids) || !d.category_ids.length) {
          return fail('اختر فئة واحدة على الأقل للمدرب');
        }
        var item = upsert(store.coaches, d, ['name', 'category_ids', 'job_title']);
        if (item) item.category_id = d.category_ids[0];
        return item ? ok({ id: item.id }) : fail('المدرب غير موجود');
      },
      deletePlayer: function (id) { store.players = store.players.filter(function (p) { return p.id !== id; }); persist(); return ok(); },
      deleteCoach: function (id) { store.coaches = store.coaches.filter(function (c) { return c.id !== id; }); persist(); return ok(); },
      pickImage: function (source) {
        pickFile('image/*', source === 'camera', function (file) {
          if (!file) { window.__onPickImage(fail('تم إلغاء اختيار الصورة')); return; }
          var reader = new FileReader();
          reader.onload = function () {
            window.__onPickImage(ok({ path: String(reader.result), url: String(reader.result) }));
          };
          reader.onerror = function () { window.__onPickImage(fail('تعذّرت قراءة الصورة')); };
          reader.readAsDataURL(file);
        });
      },
      pickImportFile: function () {
        pickFile('.xlsx,.csv', false, function (file) {
          if (!file) { window.__onPickImport(fail('تم إلغاء اختيار الملف')); return; }
          var reader = new FileReader();
          reader.onload = function () {
            var bytes = new Uint8Array(reader.result), bin = '';
            for (var i = 0; i < bytes.length; i += 0x8000) {
              bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
            }
            window.__onPickImport(ok({ name: file.name, base64: btoa(bin) }));
          };
          reader.onerror = function () { window.__onPickImport(fail('تعذّرت قراءة الملف')); };
          reader.readAsArrayBuffer(file);
        });
      },
      pickRestoreFile: function () {
        pickFile('.json,.alnmoor,application/json', false, function (file) {
          if (!file) { window.__onPickRestore(fail('تم إلغاء اختيار الملف')); return; }
          var reader = new FileReader();
          reader.onload = function () {
            pendingRestoreText = String(reader.result);
            window.__onPickRestore(ok({ name: file.name }));
          };
          reader.onerror = function () { window.__onPickRestore(fail('تعذّرت قراءة الملف')); };
          reader.readAsText(file);
        });
      },
      createBackup: function (password) {
        var payload = {
          magic: 'ALNMOOR-MOCK-BACKUP', check: hash(String(password || '')),
          categories: store.categories, players: store.players, coaches: store.coaches,
          nextId: store.nextId, theme: store.theme
        };
        var filename = 'alnmoor-backup-' + todayStamp() + '.json';
        triggerDownload(new Blob([JSON.stringify(payload)], { type: 'application/json' }), filename);
        return ok({ filename: filename });
      },
      restoreBackup: function (password) {
        if (!pendingRestoreText) return fail('اختر ملف النسخة الاحتياطية أولاً');
        try {
          var payload = JSON.parse(pendingRestoreText);
          if (payload.magic !== 'ALNMOOR-MOCK-BACKUP') return fail('ملف النسخة الاحتياطية غير صالح');
          if (payload.check !== hash(String(password || ''))) return fail('كلمة مرور النسخة الاحتياطية غير صحيحة');
          store.categories = payload.categories || [];
          store.players = payload.players || [];
          store.coaches = payload.coaches || [];
          store.nextId = payload.nextId || (store.nextId + 1000);
          if (payload.theme) store.theme = payload.theme;
          pendingRestoreText = null;
          persist(); return ok();
        } catch (e) { return fail('ملف النسخة الاحتياطية غير صالح'); }
      },
      downloadBegin: function (filename, mime) {
        var id = 'dl' + Date.now() + Math.floor(Math.random() * 1e6);
        downloads[id] = { filename: filename, mime: mime, chunks: [] };
        return ok({ id: id });
      },
      downloadChunk: function (id, base64) {
        if (!downloads[id]) return fail('جلسة تنزيل غير موجودة');
        var bin = atob(base64), bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        downloads[id].chunks.push(bytes);
        return ok();
      },
      downloadEnd: function (id) {
        var dl = downloads[id];
        if (!dl) return fail('جلسة تنزيل غير موجودة');
        delete downloads[id];
        triggerDownload(new Blob(dl.chunks, { type: dl.mime }), dl.filename);
        return ok({ filename: dl.filename });
      },
      exportPdf: function (html, filename) {
        var url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
        var win = window.open(url, '_blank');
        setTimeout(function () {
          window.__onPdf(ok({ filename: filename }));
          if (win) { try { win.focus(); win.print(); } catch (e) { /* معاينة فقط */ } }
        }, 350);
      },
      closeApp: function () { try { window.close(); } catch (e) { /* معاينة */ } return ok(); }
    };
  }

  var bridge = hasRealBridge ? window.AndroidBridge : createMockBridge();

  function callBridge(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    try {
      var raw = bridge[method].apply(bridge, args);
      if (raw == null) return { ok: true };
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) {
      return { ok: false, error: 'حدث خطأ في التطبيق: ' + (e && e.message ? e.message : e) };
    }
  }
  /* دوال الجسر التي قد تكون غير متزامنة في نسخة الويب
     (PIN والنسخ الاحتياطي والتنزيل تعتمد WebCrypto) */
  function callBridgeAsync(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    return Promise.resolve().then(function () {
      return bridge[method].apply(bridge, args);
    }).then(function (raw) {
      if (raw == null) return { ok: true };
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    }).catch(function (e) {
      return { ok: false, error: 'حدث خطأ في التطبيق: ' +
        (e && e.message ? e.message : e) };
    });
  }
  function bridgeAsync(method, pendingKey) {
    var args = Array.prototype.slice.call(arguments, 2);
    return new Promise(function (resolve) {
      pending[pendingKey] = resolve;
      try { bridge[method].apply(bridge, args); }
      catch (e) { settlePending(pendingKey, JSON.stringify({ ok: false, error: String(e && e.message || e) })); }
    });
  }

  /* تنزيل ملف عبر downloadBegin/Chunk/End على دفعات base64 */
  function downloadBytes(bytes, filename, mime) {
    var begin = callBridge('downloadBegin', filename, mime);
    if (!begin.ok) return begin;
    var CHUNK = 96 * 1024;
    for (var i = 0; i < bytes.length; i += CHUNK) {
      var slice = bytes.subarray(i, Math.min(bytes.length, i + CHUNK));
      var bin = '';
      for (var j = 0; j < slice.length; j += 0x8000) {
        bin += String.fromCharCode.apply(null, slice.subarray(j, j + 0x8000));
      }
      var res = callBridge('downloadChunk', begin.id, btoa(bin));
      if (!res.ok) return res;
    }
    if (bytes.length === 0) {
      var empty = callBridge('downloadChunk', begin.id, '');
      if (!empty.ok) return empty;
    }
    return callBridge('downloadEnd', begin.id);
  }
  function base64ToBytes(base64) {
    var bin = atob(String(base64 || '').replace(/\s/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  /* ================= الحالة ================= */
  var state = {
    theme: 'light', hasPin: false, unlocked: false,
    categories: [], players: [], coaches: [],
    section: 'home',
    homeQuery: '',
    playerQuery: '', playerCat: 'all', playerSort: 'name',
    coachQuery: '', coachCat: 'all', coachJob: 'all',
    selectMode: { players: false, coaches: false },
    selected: { players: new Set(), coaches: new Set() }
  };
  var DOC_LABELS = { contract: 'العقد', id: 'الهوية', photo: 'الصورة الشخصية' };
  var SECTIONS = [
    { key: 'home', label: 'الرئيسية' },
    { key: 'players', label: 'اللاعبون' },
    { key: 'coaches', label: 'المدربون' },
    { key: 'data', label: 'البيانات' }
  ];

  function icon(name) {
    var paths = {
      home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9.5 21v-6h5v6"/>',
      players: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.4 3.4-5 6.5-5s5.7 1.6 6.5 5"/><path d="M16 5.2a3.5 3.5 0 0 1 0 6.3M18.5 15.4c1.6.7 2.7 2.2 3.1 4.6"/>',
      coaches: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 3.5h8M9 9h6M9 13h6M9 17h4"/>',
      data: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
      search: '<circle cx="11" cy="11" r="7"/><path d="m20.5 20.5-4.6-4.6"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M5 5l1.7 1.7M17.3 17.3 19 19M19 5l-1.7 1.7M6.7 17.3 5 19"/>',
      moon: '<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5Z"/>',
      lock: '<rect x="5" y="11" width="14" height="9.5" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/><circle cx="12" cy="15.7" r="1.4" fill="currentColor" stroke="none"/>',
      export: '<path d="M12 15V4M7.5 8 12 3.5 16.5 8"/><path d="M4 16v3.5A1.5 1.5 0 0 0 5.5 21h13A1.5 1.5 0 0 0 20 19.5V16"/>',
      import: '<path d="M12 4v11M7.5 11 12 15.5 16.5 11"/><path d="M4 16v3.5A1.5 1.5 0 0 0 5.5 21h13A1.5 1.5 0 0 0 20 19.5V16"/>',
      backup: '<path d="M12 3 5 5.8v5.4c0 4.5 3 7.7 7 9.3 4-1.6 7-4.8 7-9.3V5.8Z"/><path d="m9 11.8 2.2 2.2L15.5 9.7"/>',
      edit: '<path d="M4 20h4.5L20 8.5a2.1 2.1 0 0 0-3-3L5.5 17Z"/><path d="m14.5 7 3 3"/>',
      trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/><path d="M10 11.5v5M14 11.5v5"/>',
      camera: '<path d="M4 8h3l2-2.5h6L17 8h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"/><circle cx="12" cy="14" r="3.5"/>',
      image: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="m5 18 5-5 3 3 3-3 3 3"/>',
      check: '<path d="m4.5 12.5 5 5L19.5 7"/>',
      x: '<path d="M6 6l12 12M18 6 6 18"/>',
      phone: '<path d="M5 4h4l1.5 4.5L8 10.5a12 12 0 0 0 5.5 5.5l2-2.5L20 15v4a2 2 0 0 1-2.2 2A17 17 0 0 1 3 6.2 2 2 0 0 1 5 4Z"/>',
      folder: '<path d="M3.5 6.5A1.5 1.5 0 0 1 5 5h4l2 2.5h8A1.5 1.5 0 0 1 20.5 9v8.5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5Z"/>'
    };
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (paths[name] || '') + '</svg>';
  }

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  /* ================= تنبيهات وحوارات ================= */
  function toast(message, kind) {
    var root = $('#toastRoot');
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = message;
    root.appendChild(el);
    setTimeout(function () {
      el.style.opacity = '0'; el.style.transition = 'opacity .3s';
      setTimeout(function () { el.remove(); }, 320);
    }, kind === 'error' ? 5200 : 3400);
  }
  function bridgeError(res, fallback) {
    return (res && res.error) ? String(res.error) : fallback;
  }

  var modalStack = [];
  function openModal(html, opts) {
    opts = opts || {};
    var overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = '<div class="modal" role="dialog" aria-modal="true">' + html + '</div>';
    $('#modalRoot').appendChild(overlay);
    modalStack.push(overlay);
    overlay.addEventListener('mousedown', function (e) {
      if (e.target === overlay && !opts.sticky) closeModal(overlay);
    });
    $all('[data-close-modal]', overlay).forEach(function (btn) {
      btn.addEventListener('click', function () { closeModal(overlay); });
    });
    var first = $('input,select,textarea,button:not([data-close-modal])', overlay);
    if (first && opts.focus !== false && window.matchMedia('(pointer:fine)').matches) {
      setTimeout(function () { first.focus(); }, 60);
    }
    return overlay;
  }
  function closeModal(overlay) {
    var target = overlay || modalStack[modalStack.length - 1];
    if (!target) return false;
    modalStack = modalStack.filter(function (m) { return m !== target; });
    target.remove();
    return true;
  }
  function closeAllModals() {
    modalStack.slice().forEach(closeModal);
  }
  function modalHead(title) {
    return '<div class="modal-head"><h2>' + esc(title) + '</h2>' +
      '<button type="button" class="modal-close" data-close-modal aria-label="إغلاق">' + icon('x') + '</button></div>';
  }
  function confirmDialog(opts) {
    return new Promise(function (resolve) {
      var overlay = openModal(
        modalHead(opts.title) +
        '<p style="margin:0">' + esc(opts.message) + '</p>' +
        (opts.warning ? '<div class="alert danger" style="margin-top:14px">' + esc(opts.warning) + '</div>' : '') +
        '<div class="modal-actions">' +
          '<button type="button" class="btn ghost" data-act="cancel">إلغاء</button>' +
          '<button type="button" class="btn ' + (opts.danger ? 'danger' : 'primary') + '" data-act="ok">' + esc(opts.confirmLabel || 'تأكيد') + '</button>' +
        '</div>'
      );
      $('[data-act="cancel"]', overlay).addEventListener('click', function () { closeModal(overlay); resolve(false); });
      $('[data-act="ok"]', overlay).addEventListener('click', function () { closeModal(overlay); resolve(true); });
    });
  }

  /* ================= عارض الصور (تكبير لمس/أزرار/سحب) ================= */
  var viewerOpen = false;
  function openViewer(url, title) {
    closeViewer();
    viewerOpen = true;
    var root = $('#viewerRoot');
    root.innerHTML =
      '<div class="viewer" role="dialog" aria-modal="true" aria-label="' + esc(title || 'صورة') + '">' +
        '<div class="viewer-bar"><span class="viewer-title">' + esc(title || 'صورة') + '</span>' +
          '<div class="viewer-tools">' +
            '<button type="button" data-v="out" aria-label="تصغير">−</button>' +
            '<button type="button" data-v="reset" aria-label="إعادة الحجم">100%</button>' +
            '<button type="button" data-v="in" aria-label="تكبير">+</button>' +
            '<button type="button" data-v="close" aria-label="إغلاق">✕</button>' +
          '</div></div>' +
        '<div class="viewer-stage"><img src="' + esc(url) + '" alt="' + esc(title || 'صورة') + '"></div>' +
        '<div class="viewer-hint">قرّب إصبعيك أو باعدهما للتكبير، واسحب لتحريك الصورة، واضغط مرتين للتبديل</div>' +
      '</div>';
    var stage = $('.viewer-stage', root);
    var img = $('img', stage);
    var scale = 1, tx = 0, ty = 0;
    var pointers = new Map();
    var pinchStart = null, dragStart = null, lastTap = 0;

    function apply() {
      scale = Math.min(6, Math.max(1, scale));
      if (scale === 1) { tx = 0; ty = 0; }
      img.style.transform = 'translate(-50%,-50%) translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ')';
      $('[data-v="reset"]', root).textContent = Math.round(scale * 100) + '%';
    }
    function zoomBy(factor) { scale *= factor; apply(); }
    $all('[data-v]', root).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.getAttribute('data-v');
        if (act === 'close') closeViewer();
        else if (act === 'in') zoomBy(1.35);
        else if (act === 'out') zoomBy(1 / 1.35);
        else if (act === 'reset') { scale = 1; apply(); }
      });
    });
    stage.addEventListener('pointerdown', function (e) {
      stage.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        var pts = Array.from(pointers.values());
        pinchStart = { dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y), scale: scale };
        dragStart = null;
      } else if (pointers.size === 1) {
        dragStart = { x: e.clientX, y: e.clientY, tx: tx, ty: ty };
        var now = Date.now();
        if (now - lastTap < 320) { scale = scale > 1 ? 1 : 2.4; apply(); lastTap = 0; }
        else lastTap = now;
      }
    });
    stage.addEventListener('pointermove', function (e) {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2 && pinchStart) {
        var pts = Array.from(pointers.values());
        var dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (pinchStart.dist > 0) { scale = pinchStart.scale * (dist / pinchStart.dist); apply(); }
      } else if (pointers.size === 1 && dragStart && scale > 1) {
        tx = dragStart.tx + (e.clientX - dragStart.x);
        ty = dragStart.ty + (e.clientY - dragStart.y);
        apply();
      }
    });
    function endPointer(e) {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchStart = null;
      if (pointers.size === 0) dragStart = null;
      else if (pointers.size === 1) {
        var p = Array.from(pointers.values())[0];
        dragStart = { x: p.x, y: p.y, tx: tx, ty: ty };
      }
    }
    stage.addEventListener('pointerup', endPointer);
    stage.addEventListener('pointercancel', endPointer);
    stage.addEventListener('wheel', function (e) {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15);
    }, { passive: false });
    apply();
  }
  function closeViewer() {
    viewerOpen = false;
    $('#viewerRoot').innerHTML = '';
  }

  /* ================= مساعدات بيانات ================= */
  function sortedCategories() {
    return state.categories.slice().sort(function (a, b) {
      var so = (a.sort_order || 0) - (b.sort_order || 0);
      return so !== 0 ? so : String(a.name).localeCompare(String(b.name), 'ar');
    });
  }
  function categoryName(id) {
    var cat = state.categories.find(function (c) { return c.id === id; });
    return cat ? cat.name : 'بدون فئة';
  }
  /* فئات المدرب: قد يشرف على أكثر من فئة (2009، 2010، 2012) */
  function coachCategoryIds(coach) {
    if (!coach) return [];
    if (Array.isArray(coach.category_ids)) return coach.category_ids.slice();
    return coach.category_id != null ? [coach.category_id] : [];
  }
  function categoryNames(ids) {
    var names = (ids || []).map(categoryName).filter(function (n) { return n !== 'بدون فئة'; });
    return names.length ? names.join('، ') : 'بدون فئة';
  }
  function coachCategoryLabel(coach) { return categoryNames(coachCategoryIds(coach)); }
  function coachInCategory(coach, categoryId) {
    return coachCategoryIds(coach).some(function (id) { return String(id) === String(categoryId); });
  }
  function coachesInCategoryCount(categoryId) {
    return state.coaches.filter(function (c) { return coachInCategory(c, categoryId); }).length;
  }
  /* منع التكرار: نفس الاسم بعد التطبيع العربي داخل نفس القائمة فقط
     (لاعب يطابق اسم مدرب لا يُمنع). المنع الحقيقي في الطبقة الأصلية،
     وهذا فحص الواجهة لعرض الحوار قبل محاولة الحفظ. */
  function findDuplicatePerson(type, name, excludeId) {
    var key = normalizeName(name);
    if (!key) return null;
    if (excludeId != null) {
      var self = state[type].find(function (x) { return x.id === excludeId; });
      if (self && normalizeName(self.name) === key) return null; // اسمه كما هو
    }
    return state[type].find(function (x) {
      return x.id !== excludeId && normalizeName(x.name) === key;
    }) || null;
  }
  function duplicatePersonMessage(type, existing) {
    var parts = [(type === 'players' ? 'هذا اللاعب مسجل مسبقاً: ' : 'هذا المدرب مسجل مسبقاً: ') + existing.name];
    if (type === 'players') {
      if (birthYearOf(existing)) parts.push('مواليد ' + birthYearOf(existing));
      if (existing.category_id != null) parts.push('فئة ' + categoryName(existing.category_id));
    } else {
      var cats = coachCategoryLabel(existing);
      if (cats !== 'بدون فئة') {
        parts.push((coachCategoryIds(existing).length > 1 ? 'فئات ' : 'فئة ') + cats);
      }
      if (existing.job_title) parts.push(existing.job_title);
    }
    return parts.join(' — ');
  }
  /* حوار المنع: يبقى النموذج وبياناته وصوره كما هي خلف الحوار حتى
     يقرر المستخدم: الرجوع للنموذج أو فتح السجل الموجود. */
  function showDuplicateDialog(type, existing, message, formOverlay) {
    var overlay = openModal(
      modalHead(type === 'players' ? 'لاعب مسجل مسبقاً' : 'مدرب مسجل مسبقاً') +
      '<div class="alert warn" style="margin:0">' + esc(message || duplicatePersonMessage(type, existing)) + '</div>' +
      '<p class="muted small-text">لا يمكن إضافة سجل مكرر بنفس الاسم. بيانات النموذج وصوره محفوظة كما هي — ارجع وعدّل الاسم، أو افتح السجل الموجود.</p>' +
      '<div class="modal-actions">' +
        '<button type="button" class="btn ghost" data-act="back">رجوع للنموذج</button>' +
        '<button type="button" class="btn primary" data-act="open">فتح السجل الموجود</button>' +
      '</div>',
      { sticky: true }
    );
    $('[data-act="back"]', overlay).addEventListener('click', function () {
      closeModal(overlay);
      var nameInput = formOverlay && $('#f-name', formOverlay);
      if (nameInput) nameInput.focus();
    });
    $('[data-act="open"]', overlay).addEventListener('click', function () {
      closeModal(overlay);
      if (formOverlay) closeModal(formOverlay);
      reloadData();
      openProfile(type, existing.id);
    });
  }
  /* خلية فئات المدرب في الاستيراد: «2009، 2010 / 2012» أو بفواصل , + */
  function splitCategoryCell(text) {
    var seen = {}, out = [];
    String(text == null ? '' : text).split(/[\u060C,\/+]/).forEach(function (part) {
      var name = part.trim();
      if (!name) return;
      var key = normalizeName(name);
      if (!seen[key]) { seen[key] = true; out.push(name); }
    });
    return out;
  }
  function docOf(person, kind) {
    return (person.docs || []).find(function (d) { return d.kind === kind; }) || null;
  }
  function initials(name) {
    var parts = String(name || '').trim().split(/\s+/);
    return (parts[0] ? parts[0][0] : '؟') + (parts[1] ? parts[1][0] : '');
  }
  function reloadData() {
    var res = callBridge('listData');
    if (!res.ok) { toast(bridgeError(res, 'تعذّر تحميل البيانات'), 'error'); return false; }
    state.categories = res.categories || [];
    state.players = res.players || [];
    state.coaches = res.coaches || [];
    // تنظيف التحديد من عناصر لم تعد موجودة
    ['players', 'coaches'].forEach(function (type) {
      var ids = new Set(state[type].map(function (p) { return p.id; }));
      state.selected[type].forEach(function (id) { if (!ids.has(id)) state.selected[type].delete(id); });
    });
    return true;
  }
  function applyTheme(theme, persist) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    var btn = $('#themeToggle');
    if (btn) btn.innerHTML = icon(state.theme === 'dark' ? 'sun' : 'moon');
    if (persist) {
      var res = callBridge('setTheme', state.theme);
      if (!res.ok) toast(bridgeError(res, 'تعذّر حفظ المظهر'), 'error');
    }
  }

  /* ================= التنقّل والعرض الرئيسي ================= */
  function renderNav() {
    $('#mainNav').innerHTML = SECTIONS.map(function (s) {
      var ic = s.key === 'home' ? 'home' : s.key === 'players' ? 'players' : s.key === 'coaches' ? 'coaches' : 'data';
      return '<button type="button" class="nav-btn' + (state.section === s.key ? ' active' : '') + '" data-section="' + s.key + '">' +
        icon(ic) + '<span>' + s.label + '</span></button>';
    }).join('');
    $all('#mainNav .nav-btn').forEach(function (btn) {
      btn.addEventListener('click', function () { goSection(btn.getAttribute('data-section')); });
    });
  }
  function goSection(section) {
    state.section = section;
    renderNav();
    renderMain();
    $('#main').scrollTop = 0;
    window.scrollTo(0, 0);
  }
  function renderMain() {
    if (!state.unlocked) return;
    var main = $('#main');
    if (state.section === 'home') renderHome(main);
    else if (state.section === 'players') renderPeople(main, 'players');
    else if (state.section === 'coaches') renderPeople(main, 'coaches');
    else renderData(main);
  }

  /* ================= الرئيسية ================= */
  function renderHome(main) {
    var cats = sortedCategories();
    var catCards = cats.length ? cats.map(function (cat) {
      var p = state.players.filter(function (x) { return x.category_id === cat.id; }).length;
      var c = coachesInCategoryCount(cat.id);
      return '<div class="cat-card"><h3>' + esc(cat.name) + '<span class="chip gray">المجموع ' + (p + c) + '</span></h3>' +
        '<div class="cat-counts">' +
          '<button type="button" class="cat-count" data-go-players="' + cat.id + '"><b>' + p + '</b><span>لاعب</span></button>' +
          '<button type="button" class="cat-count" data-go-coaches="' + cat.id + '"><b>' + c + '</b><span>مدرب</span></button>' +
        '</div></div>';
    }).join('') : '<div class="empty"><span class="empty-icon">▦</span><strong>لا توجد فئات بعد</strong>' +
      'أضف أول فئة من قسم البيانات، أو أثناء إضافة لاعب أو مدرب.' +
      '<br><button type="button" class="btn primary" data-go-data>الذهاب إلى البيانات</button></div>';

    main.innerHTML =
      '<h1 class="page-title">الرئيسية</h1>' +
      '<p class="page-sub">نظرة سريعة على لاعبي ومدربي فريق النمور الرياضي.</p>' +
      '<div class="stats-grid">' +
        '<button type="button" class="stat-card" data-go="players"><span class="stat-num">' + state.players.length + '</span>' +
          '<span class="stat-label">إجمالي اللاعبين</span><span class="stat-hint">اضغط لعرض اللاعبين</span></button>' +
        '<button type="button" class="stat-card" data-go="coaches"><span class="stat-num">' + state.coaches.length + '</span>' +
          '<span class="stat-label">إجمالي المدربين</span><span class="stat-hint">اضغط لعرض المدربين</span></button>' +
      '</div>' +
      '<h2 class="section-title">بحث سريع</h2>' +
      '<div class="search-wrap">' + icon('search') +
        '<input class="input" id="homeSearch" type="search" placeholder="ابحث باسم لاعب أو مدرب أو رقم لاعب…" value="' + esc(state.homeQuery) + '" autocomplete="off"></div>' +
      '<div class="search-results" id="homeResults"></div>' +
      '<h2 class="section-title">اختصارات</h2>' +
      '<div class="shortcuts">' +
        '<button type="button" class="shortcut" data-short="add-player">' + icon('plus') + 'إضافة لاعب</button>' +
        '<button type="button" class="shortcut" data-short="add-coach">' + icon('plus') + 'إضافة مدرب</button>' +
        '<button type="button" class="shortcut" data-short="export">' + icon('export') + 'تصدير</button>' +
        '<button type="button" class="shortcut" data-short="import">' + icon('import') + 'استيراد</button>' +
      '</div>' +
      '<h2 class="section-title">الفئات</h2>' +
      '<div class="cat-grid">' + catCards + '</div>';

    $all('[data-go]', main).forEach(function (b) {
      b.addEventListener('click', function () { goSection(b.getAttribute('data-go')); });
    });
    $all('[data-go-players]', main).forEach(function (b) {
      b.addEventListener('click', function () {
        state.playerCat = b.getAttribute('data-go-players'); goSection('players');
      });
    });
    $all('[data-go-coaches]', main).forEach(function (b) {
      b.addEventListener('click', function () {
        state.coachCat = b.getAttribute('data-go-coaches'); goSection('coaches');
      });
    });
    var goData = $('[data-go-data]', main);
    if (goData) goData.addEventListener('click', function () { goSection('data'); });
    $all('[data-short]', main).forEach(function (b) {
      b.addEventListener('click', function () {
        var act = b.getAttribute('data-short');
        if (act === 'add-player') openPersonForm('players', null);
        else if (act === 'add-coach') openPersonForm('coaches', null);
        else if (act === 'export') openExportDialog({});
        else if (act === 'import') openImportDialog();
      });
    });
    var search = $('#homeSearch', main);
    search.addEventListener('input', function () {
      state.homeQuery = search.value;
      renderHomeResults();
    });
    renderHomeResults();
  }
  function renderHomeResults() {
    var box = $('#homeResults');
    if (!box) return;
    var q = normalizeName(state.homeQuery);
    if (!q) { box.innerHTML = ''; return; }
    var qDigits = digitsOnly(state.homeQuery);
    var matches = [];
    state.players.forEach(function (p) {
      if (normalizeName(p.name).indexOf(q) !== -1 ||
          (qDigits && String(p.number == null ? '' : p.number).indexOf(qDigits) !== -1)) {
        matches.push({ type: 'players', person: p });
      }
    });
    state.coaches.forEach(function (c) {
      if (normalizeName(c.name).indexOf(q) !== -1 ||
          normalizeName(c.job_title).indexOf(q) !== -1) {
        matches.push({ type: 'coaches', person: c });
      }
    });
    if (!matches.length) {
      box.innerHTML = '<div class="empty"><strong>لا نتائج</strong>لا يوجد لاعب أو مدرب يطابق «' + esc(state.homeQuery) + '».</div>';
      return;
    }
    box.innerHTML = matches.slice(0, 30).map(function (m) {
      return personRowHtml(m.type, m.person, false);
    }).join('') + (matches.length > 30 ? '<p class="muted small-text">تظهر أول 30 نتيجة من ' + matches.length + ' — ضيّق البحث.</p>' : '');
    bindPersonRows(box);
  }

  /* ================= قوائم اللاعبين والمدربين ================= */
  function personRowHtml(type, person, selectable) {
    var isPlayer = type === 'players';
    var selected = state.selected[type].has(person.id);
    var leading;
    if (isPlayer) {
      leading = '<span class="badge-num">' + esc(person.number == null || person.number === '' ? '—' : person.number) + '</span>';
    } else {
      var photo = docOf(person, 'photo');
      leading = photo && photo.url
        ? '<img class="avatar" src="' + esc(photo.url) + '" alt="">'
        : '<span class="avatar-fallback">' + esc(initials(person.name)) + '</span>';
    }
    var meta = [];
    meta.push('<span>' + esc(isPlayer ? categoryName(person.category_id) : coachCategoryLabel(person)) + '</span>');
    if (isPlayer) {
      var by = birthYearOf(person); if (by) meta.push('<span>مواليد ' + by + '</span>');
      if (person.phone) meta.push('<span dir="ltr">' + esc(person.phone) + '</span>');
    } else if (person.job_title) {
      meta.push('<span>' + esc(person.job_title) + '</span>');
    }
    var kinds = isPlayer ? ['contract', 'id'] : ['photo', 'contract'];
    var dots = '<span class="doc-dots">' + kinds.map(function (k) {
      var has = !!docOf(person, k);
      return '<span class="doc-dot' + (has ? ' has' : '') + '">' + DOC_LABELS[k] + (has ? ' ✓' : '') + '</span>';
    }).join('') + '</span>';
    return '<button type="button" class="person-row' + (selected && selectable ? ' selected' : '') + '"' +
      ' data-person-type="' + type + '" data-person-id="' + person.id + '">' +
      (selectable ? '<input type="checkbox" class="person-check" data-check="' + person.id + '"' + (selected ? ' checked' : '') + ' aria-label="تحديد ' + esc(person.name) + '">' : '') +
      leading +
      '<span class="person-main"><span class="person-name">' + esc(person.name) + '</span>' +
      '<span class="person-meta">' + meta.join('') + '</span></span>' +
      dots + '</button>';
  }
  function bindPersonRows(root) {
    $all('[data-person-id]', root).forEach(function (row) {
      row.addEventListener('click', function (e) {
        var type = row.getAttribute('data-person-type');
        var id = Number(row.getAttribute('data-person-id'));
        if (state.selectMode[type] && (state.section === type)) {
          if (state.selected[type].has(id)) state.selected[type].delete(id);
          else state.selected[type].add(id);
          renderMain();
          return;
        }
        openProfile(type, id);
      });
    });
    $all('[data-check]', root).forEach(function (chk) {
      chk.addEventListener('click', function (e) { e.stopPropagation(); });
      chk.addEventListener('change', function () {
        var row = chk.closest('[data-person-id]');
        if (!row) return;
        var type = row.getAttribute('data-person-type');
        var id = Number(row.getAttribute('data-person-id'));
        if (chk.checked) state.selected[type].add(id);
        else state.selected[type].delete(id);
        renderMain();
      });
    });
  }
  function filteredPeople(type) {
    var isPlayer = type === 'players';
    var q = normalizeName(isPlayer ? state.playerQuery : state.coachQuery);
    var qDigits = digitsOnly(isPlayer ? state.playerQuery : state.coachQuery);
    var cat = isPlayer ? state.playerCat : state.coachCat;
    var list = state[type].filter(function (p) {
      if (cat !== 'all') {
        var inCat = isPlayer ? String(p.category_id) === String(cat) : coachInCategory(p, cat);
        if (!inCat) return false;
      }
      if (!isPlayer && state.coachJob !== 'all' && (p.job_title || '') !== state.coachJob) return false;
      if (!q) return true;
      if (normalizeName(p.name).indexOf(q) !== -1) return true;
      if (isPlayer && qDigits && String(p.number == null ? '' : p.number).indexOf(qDigits) !== -1) return true;
      if (!isPlayer && normalizeName(p.job_title).indexOf(q) !== -1) return true;
      return false;
    });
    list.sort(function (a, b) {
      if (isPlayer && state.playerSort === 'number') {
        var na = a.number == null || a.number === '' ? Infinity : Number(a.number);
        var nb = b.number == null || b.number === '' ? Infinity : Number(b.number);
        if (na !== nb) return na - nb;
      }
      return String(a.name).localeCompare(String(b.name), 'ar');
    });
    return list;
  }
  function categoryOptions(selected) {
    return '<option value="all"' + (selected === 'all' ? ' selected' : '') + '>كل الفئات</option>' +
      sortedCategories().map(function (c) {
        return '<option value="' + c.id + '"' + (String(selected) === String(c.id) ? ' selected' : '') + '>' + esc(c.name) + '</option>';
      }).join('');
  }
  function renderPeople(main, type) {
    var isPlayer = type === 'players';
    var label = isPlayer ? 'اللاعبون' : 'المدربون';
    var singular = isPlayer ? 'لاعب' : 'مدرب';
    var list = filteredPeople(type);
    var selecting = state.selectMode[type];
    var selectedCount = state.selected[type].size;
    var jobs = [];
    if (!isPlayer) {
      state.coaches.forEach(function (c) {
        if (c.job_title && jobs.indexOf(c.job_title) === -1) jobs.push(c.job_title);
      });
      jobs.sort(function (a, b) { return a.localeCompare(b, 'ar'); });
    }

    var listHtml;
    if (!state[type].length) {
      listHtml = '<div class="empty"><span class="empty-icon">' + (isPlayer ? '⚽' : '▤') + '</span>' +
        '<strong>لا يوجد ' + label + ' بعد</strong>ابدأ بإضافة أول ' + singular + '، أو استورد قائمة جاهزة من قسم البيانات.' +
        '<br><button type="button" class="btn primary" data-add>' + icon('plus') + 'إضافة ' + singular + '</button></div>';
    } else if (!list.length) {
      listHtml = '<div class="empty"><strong>لا نتائج مطابقة</strong>جرّب تغيير البحث أو التصفية.</div>';
    } else {
      listHtml = '<div class="list">' + list.map(function (p) { return personRowHtml(type, p, selecting); }).join('') + '</div>';
    }

    main.innerHTML =
      '<h1 class="page-title">' + label + '</h1>' +
      '<p class="page-sub">' + state[type].length + ' ' + singular + (list.length !== state[type].length ? ' — يظهر ' + list.length + ' حسب التصفية' : '') + '</p>' +
      '<div class="fab-row">' +
        '<button type="button" class="btn primary" data-add>' + icon('plus') + 'إضافة ' + singular + '</button>' +
        '<button type="button" class="btn' + (selecting ? ' dark' : '') + '" data-select-mode>' +
          (selecting ? 'إنهاء التحديد' : 'تحديد متعدد') + '</button>' +
        (selecting ? '<button type="button" class="btn" data-select-visible>تحديد الظاهرين (' + list.length + ')</button>' +
                     '<button type="button" class="btn ghost" data-select-clear>مسح التحديد</button>' : '') +
      '</div>' +
      '<div class="toolbar">' +
        '<div class="search-wrap grow">' + icon('search') +
          '<input class="input" id="peopleSearch" type="search" autocomplete="off" placeholder="' +
          (isPlayer ? 'ابحث بالاسم أو الرقم…' : 'ابحث بالاسم أو المسمى…') + '" value="' +
          esc(isPlayer ? state.playerQuery : state.coachQuery) + '"></div>' +
        '<select class="input" id="peopleCat" style="flex:0 1 190px;width:auto" aria-label="تصفية حسب الفئة">' +
          categoryOptions(isPlayer ? state.playerCat : state.coachCat) + '</select>' +
        (isPlayer
          ? '<select class="input" id="peopleSort" style="flex:0 1 180px;width:auto" aria-label="الترتيب">' +
              '<option value="name"' + (state.playerSort === 'name' ? ' selected' : '') + '>ترتيب أبجدي</option>' +
              '<option value="number"' + (state.playerSort === 'number' ? ' selected' : '') + '>ترتيب بالرقم</option></select>'
          : '<select class="input" id="peopleJob" style="flex:0 1 190px;width:auto" aria-label="تصفية حسب المسمى">' +
              '<option value="all"' + (state.coachJob === 'all' ? ' selected' : '') + '>كل المسميات</option>' +
              jobs.map(function (j) {
                return '<option value="' + esc(j) + '"' + (state.coachJob === j ? ' selected' : '') + '>' + esc(j) + '</option>';
              }).join('') + '</select>') +
      '</div>' +
      listHtml +
      (selecting
        ? '<div class="selection-bar"><strong>المحدد: ' + selectedCount + '</strong>' +
            '<button type="button" class="btn primary" data-export-selected' + (selectedCount ? '' : ' disabled') + '>' +
            icon('export') + 'تصدير المحددين</button></div>'
        : '');

    $all('[data-add]', main).forEach(function (b) {
      b.addEventListener('click', function () { openPersonForm(type, null); });
    });
    $('[data-select-mode]', main).addEventListener('click', function () {
      state.selectMode[type] = !state.selectMode[type];
      if (!state.selectMode[type]) state.selected[type].clear();
      renderMain();
    });
    var selVisible = $('[data-select-visible]', main);
    if (selVisible) selVisible.addEventListener('click', function () {
      list.forEach(function (p) { state.selected[type].add(p.id); });
      renderMain();
    });
    var selClear = $('[data-select-clear]', main);
    if (selClear) selClear.addEventListener('click', function () {
      state.selected[type].clear(); renderMain();
    });
    var exportSel = $('[data-export-selected]', main);
    if (exportSel) exportSel.addEventListener('click', function () {
      openExportDialog({ scope: 'selected-' + type });
    });
    var search = $('#peopleSearch', main);
    search.addEventListener('input', function () {
      if (isPlayer) state.playerQuery = search.value; else state.coachQuery = search.value;
      var pos = search.selectionStart;
      renderMain();
      var again = $('#peopleSearch');
      if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (e) { /* بحث */ } }
    });
    $('#peopleCat', main).addEventListener('change', function (e) {
      if (isPlayer) state.playerCat = e.target.value; else state.coachCat = e.target.value;
      renderMain();
    });
    var sort = $('#peopleSort', main);
    if (sort) sort.addEventListener('change', function (e) { state.playerSort = e.target.value; renderMain(); });
    var job = $('#peopleJob', main);
    if (job) job.addEventListener('change', function (e) { state.coachJob = e.target.value; renderMain(); });
    bindPersonRows(main);
  }

  /* ================= ملف لاعب/مدرب ================= */
  function kvItem(k, vHtml) {
    return '<div class="kv-item"><div class="k">' + esc(k) + '</div><div class="v">' + vHtml + '</div></div>';
  }
  function phoneHtml(phone) {
    if (!phone) return '—';
    return '<a href="tel:' + esc(digitsOnly(phone)) + '" dir="ltr">' + esc(phone) + '</a>';
  }
  function docCardHtml(person, kind) {
    var doc = docOf(person, kind);
    var body;
    if (doc && doc.url) {
      body = '<img class="doc-img" src="' + esc(doc.url) + '" alt="' + esc(DOC_LABELS[kind]) + '" data-view-doc="' + kind + '">' +
        '<div class="doc-actions"><button type="button" class="btn small" data-view-doc="' + kind + '">تكبير الصورة</button></div>';
    } else {
      body = '<div class="doc-missing"><span style="font-size:1.8rem">▦</span>لا توجد صورة ' + esc(DOC_LABELS[kind]) + ' محفوظة</div>';
    }
    return '<div class="doc-card"><div class="doc-title">' + esc(DOC_LABELS[kind]) +
      (doc ? '<span class="chip">موجودة ✓</span>' : '<span class="chip gray">غير موجودة</span>') + '</div>' + body + '</div>';
  }
  function openProfile(type, id) {
    var person = state[type].find(function (p) { return p.id === id; });
    if (!person) { toast('هذا السجل لم يعد موجوداً', 'error'); return; }
    var isPlayer = type === 'players';
    var photo = !isPlayer ? docOf(person, 'photo') : null;
    var headLeading = isPlayer
      ? '<span class="badge-num" style="min-width:76px;height:76px;font-size:1.7rem;border-radius:18px">' +
        esc(person.number == null || person.number === '' ? '—' : person.number) + '</span>'
      : (photo && photo.url
          ? '<img class="avatar" src="' + esc(photo.url) + '" alt="" data-view-doc="photo" style="cursor:zoom-in">'
          : '<span class="avatar-fallback">' + esc(initials(person.name)) + '</span>');
    var kv = isPlayer
      ? kvItem('الاسم', esc(person.name)) +
        kvItem('الرقم', esc(person.number == null || person.number === '' ? '—' : person.number)) +
        kvItem('سنة الميلاد (المواليد)', birthYearOf(person) ? 'مواليد ' + birthYearOf(person) : '—') +
        kvItem('الفئة', esc(categoryName(person.category_id))) +
        kvItem('جوال اللاعب', phoneHtml(person.phone)) +
        kvItem('جوال ولي الأمر', phoneHtml(person.guardian_phone))
      : kvItem('الاسم', esc(person.name)) +
        kvItem(coachCategoryIds(person).length > 1 ? 'الفئات' : 'الفئة', esc(coachCategoryLabel(person))) +
        kvItem('المسمى الوظيفي', esc(person.job_title || '—'));

    var overlay = openModal(
      modalHead(isPlayer ? 'ملف اللاعب' : 'ملف المدرب') +
      '<div class="profile-head">' + headLeading +
        '<div><h2>' + esc(person.name) + '</h2>' +
        '<span class="chip">' + esc(isPlayer ? categoryName(person.category_id) : coachCategoryLabel(person)) + '</span>' +
        (!isPlayer && person.job_title ? ' <span class="chip gray">' + esc(person.job_title) + '</span>' : '') +
        '</div></div>' +
      '<div class="kv">' + kv + '</div>' +
      '<h3 class="section-title">الوثائق</h3>' +
      '<div class="docs-grid">' + (isPlayer ? docCardHtml(person, 'contract') + docCardHtml(person, 'id')
                                           : docCardHtml(person, 'photo') + docCardHtml(person, 'contract')) + '</div>' +
      '<div class="modal-actions">' +
        '<button type="button" class="btn primary" data-act="edit">' + icon('edit') + 'تعديل</button>' +
        '<button type="button" class="btn danger-ghost" data-act="delete">' + icon('trash') + 'حذف</button>' +
      '</div>'
    );
    $all('[data-view-doc]', overlay).forEach(function (el) {
      el.addEventListener('click', function () {
        var doc = docOf(person, el.getAttribute('data-view-doc'));
        if (doc && doc.url) openViewer(doc.url, DOC_LABELS[doc.kind] + ' — ' + person.name);
      });
    });
    $('[data-act="edit"]', overlay).addEventListener('click', function () {
      closeModal(overlay);
      openPersonForm(type, person);
    });
    $('[data-act="delete"]', overlay).addEventListener('click', function () {
      deletePerson(type, person, overlay);
    });
  }
  function deletePerson(type, person, overlayToClose) {
    var singular = type === 'players' ? 'اللاعب' : 'المدرب';
    confirmDialog({
      title: 'حذف ' + singular,
      message: 'هل تريد حذف ' + singular + ' «' + person.name + '» نهائياً؟',
      warning: 'سيُحذف السجل وصور وثائقه من الجهاز، ولا يمكن التراجع عن هذا الإجراء.',
      confirmLabel: 'نعم، احذف',
      danger: true
    }).then(function (yes) {
      if (!yes) return;
      var res = callBridge(type === 'players' ? 'deletePlayer' : 'deleteCoach', person.id);
      if (!res.ok) { toast(bridgeError(res, 'تعذّر الحذف'), 'error'); return; }
      if (overlayToClose) closeModal(overlayToClose);
      reloadData();
      renderMain();
      toast('تم حذف «' + person.name + '»', 'ok');
    });
  }

  /* ================= نموذج إضافة/تعديل ================= */
  function docFieldHtml(kind, doc) {
    var has = !!(doc && (doc.url || doc.path));
    return '<div class="doc-field" data-doc-field="' + kind + '">' +
      '<div class="doc-title">' + esc(DOC_LABELS[kind]) +
        (has ? ' <span class="chip">موجودة ✓</span>' : ' <span class="chip gray">اختيارية</span>') + '</div>' +
      (has && doc.url ? '<img class="doc-thumb" src="' + esc(doc.url) + '" alt="' + esc(DOC_LABELS[kind]) + '" data-doc-view="' + kind + '">' : '') +
      '<div class="doc-actions" style="padding:0">' +
        '<button type="button" class="btn small" data-doc-pick="camera" data-kind="' + kind + '">' + icon('camera') + 'كاميرا</button>' +
        '<button type="button" class="btn small" data-doc-pick="gallery" data-kind="' + kind + '">' + icon('image') + 'معرض</button>' +
        (has ? '<button type="button" class="btn small danger-ghost" data-doc-remove="' + kind + '">إزالة</button>' : '') +
      '</div></div>';
  }
  function openPersonForm(type, person) {
    var isPlayer = type === 'players';
    var singular = isPlayer ? 'لاعب' : 'مدرب';
    var editing = !!person;
    var kinds = isPlayer ? ['contract', 'id'] : ['photo', 'contract'];
    // حالة وثائق النموذج: {kind: {kind,path,url}|null}
    var formDocs = {};
    kinds.forEach(function (k) {
      var d = person ? docOf(person, k) : null;
      formDocs[k] = d ? { kind: k, path: d.path, url: d.url } : null;
    });
    var selectedCat = person && person.category_id != null ? String(person.category_id)
      : (sortedCategories().length ? String(sortedCategories()[0].id) : '');
    // المدرب: فئة واحدة أو أكثر برقائق اختيار
    var selectedCats = new Set(isPlayer ? [] :
      (person ? coachCategoryIds(person)
              : (sortedCategories().length ? [sortedCategories()[0].id] : [])));

    function catSelectHtml() {
      var cats = sortedCategories();
      if (!cats.length) {
        return '<div class="alert warn" style="margin:0">لا توجد فئات بعد — أضف فئة سريعة بالأسفل أولاً.</div>';
      }
      if (!isPlayer) {
        return '<div class="cat-chips" role="group" aria-label="فئات المدرب">' + cats.map(function (c) {
          var on = selectedCats.has(c.id);
          return '<button type="button" class="cat-chip' + (on ? ' on' : '') + '" data-cat-chip="' + c.id +
            '" aria-pressed="' + (on ? 'true' : 'false') + '">' + (on ? '✓ ' : '') + esc(c.name) + '</button>';
        }).join('') + '</div>' +
        '<p class="muted small-text" style="margin:8px 0 0">المحدد: ' +
          (selectedCats.size ? esc(categoryNames(Array.from(selectedCats))) : 'لا شيء — اختر فئة واحدة على الأقل') + '</p>';
      }
      return '<select class="input" id="f-category">' + cats.map(function (c) {
        return '<option value="' + c.id + '"' + (String(c.id) === selectedCat ? ' selected' : '') + '>' + esc(c.name) + '</option>';
      }).join('') + '</select>';
    }
    function bindCatChips() {
      $all('[data-cat-chip]', overlay).forEach(function (chip) {
        chip.addEventListener('click', function () {
          var id = Number(chip.getAttribute('data-cat-chip'));
          if (selectedCats.has(id)) selectedCats.delete(id);
          else selectedCats.add(id);
          $('#catSelectWrap', overlay).innerHTML = catSelectHtml();
          bindCatChips();
        });
      });
    }

    var overlay = openModal(
      modalHead((editing ? 'تعديل ' : 'إضافة ') + singular) +
      '<form id="personForm" novalidate>' +
        '<div class="field"><label for="f-name">الاسم *</label>' +
          '<input class="input" id="f-name" type="text" autocomplete="off" placeholder="الاسم الكامل" value="' + esc(person ? person.name : '') + '"></div>' +
        (isPlayer
          ? '<div class="grid-2">' +
              '<div class="field"><label for="f-number">الرقم</label>' +
                '<input class="input" id="f-number" type="number" inputmode="numeric" min="0" max="999" placeholder="مثال: 10" value="' +
                esc(person && person.number != null ? person.number : '') + '"></div>' +
              '<div class="field"><label for="f-birth">سنة الميلاد (المواليد)</label>' +
                '<input class="input" id="f-birth" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" placeholder="مثال: 2010" value="' + esc(person && birthYearOf(person) ? birthYearOf(person) : '') + '"></div>' +
            '</div>'
          : '') +
        '<div class="field"><label' + (isPlayer ? ' for="f-category"' : '') + '>' +
          (isPlayer ? 'الفئة *' : 'الفئات * (اختر واحدة أو أكثر)') + '</label><div id="catSelectWrap">' + catSelectHtml() + '</div>' +
          '<div style="display:flex;gap:8px;margin-top:8px">' +
            '<input class="input" id="f-new-cat" type="text" placeholder="اسم فئة جديدة…" autocomplete="off" style="flex:1">' +
            '<button type="button" class="btn" id="f-add-cat">' + icon('plus') + 'إضافة فئة</button></div></div>' +
        (isPlayer
          ? '<div class="grid-2">' +
              '<div class="field"><label for="f-phone">جوال اللاعب</label>' +
                '<input class="input" id="f-phone" type="tel" dir="ltr" style="text-align:end" autocomplete="off" placeholder="05xxxxxxxx" value="' + esc(person ? (person.phone || '') : '') + '"></div>' +
              '<div class="field"><label for="f-guardian">جوال ولي الأمر</label>' +
                '<input class="input" id="f-guardian" type="tel" dir="ltr" style="text-align:end" autocomplete="off" placeholder="05xxxxxxxx" value="' + esc(person ? (person.guardian_phone || '') : '') + '"></div>' +
            '</div>'
          : '<div class="field"><label for="f-job">المسمى الوظيفي</label>' +
              '<input class="input" id="f-job" type="text" autocomplete="off" placeholder="مثال: مدرب أول، مساعد مدرب، مدرب حراس…" value="' + esc(person ? (person.job_title || '') : '') + '"></div>') +
        '<h3 class="section-title">الوثائق</h3>' +
        '<div id="docFields">' + kinds.map(function (k) { return docFieldHtml(k, formDocs[k]); }).join('') + '</div>' +
        '<p class="muted small-text">صور الوثائق تُحفظ على هذا الجهاز فقط. اضغط الصورة لتكبيرها قبل الحفظ.</p>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn ghost" data-close-modal>إلغاء</button>' +
          '<button type="submit" class="btn primary">' + icon('check') + (editing ? 'حفظ التعديلات' : 'إضافة ' + singular) + '</button>' +
        '</div>' +
      '</form>'
    );

    function refreshDocFields() {
      $('#docFields', overlay).innerHTML = kinds.map(function (k) { return docFieldHtml(k, formDocs[k]); }).join('');
      bindDocFields();
    }
    function bindDocFields() {
      $all('[data-doc-pick]', overlay).forEach(function (btn) {
        btn.addEventListener('click', function () {
          var kind = btn.getAttribute('data-kind');
          var source = btn.getAttribute('data-doc-pick');
          btn.disabled = true;
          bridgeAsync('pickImage', 'pickImage', source).then(function (res) {
            btn.disabled = false;
            if (!res.ok) {
              if (res.error && String(res.error).indexOf('إلغاء') === -1) toast(bridgeError(res, 'تعذّر اختيار الصورة'), 'error');
              return;
            }
            formDocs[kind] = { kind: kind, path: res.path, url: res.url || res.path };
            refreshDocFields();
            toast('تم إرفاق صورة ' + DOC_LABELS[kind], 'ok');
          });
        });
      });
      $all('[data-doc-remove]', overlay).forEach(function (btn) {
        btn.addEventListener('click', function () {
          formDocs[btn.getAttribute('data-doc-remove')] = null;
          refreshDocFields();
        });
      });
      $all('[data-doc-view]', overlay).forEach(function (img) {
        img.addEventListener('click', function () {
          var d = formDocs[img.getAttribute('data-doc-view')];
          if (d && d.url) openViewer(d.url, DOC_LABELS[d.kind]);
        });
      });
    }
    bindDocFields();
    bindCatChips();

    $('#f-add-cat', overlay).addEventListener('click', function () {
      var input = $('#f-new-cat', overlay);
      var name = input.value.trim();
      if (!name) { toast('اكتب اسم الفئة الجديدة أولاً', 'error'); input.focus(); return; }
      var existing = state.categories.find(function (c) { return normalizeName(c.name) === normalizeName(name); });
      if (existing) {
        selectedCat = String(existing.id);
        if (!isPlayer) selectedCats.add(existing.id);
        $('#catSelectWrap', overlay).innerHTML = catSelectHtml();
        bindCatChips();
        input.value = '';
        toast('الفئة «' + existing.name + '» موجودة مسبقاً وتم اختيارها', 'ok');
        return;
      }
      var res = callBridge('saveCategory', JSON.stringify({ name: name }));
      if (!res.ok) { toast(bridgeError(res, 'تعذّرت إضافة الفئة'), 'error'); return; }
      reloadData();
      selectedCat = String(res.id);
      if (!isPlayer) selectedCats.add(res.id);
      $('#catSelectWrap', overlay).innerHTML = catSelectHtml();
      bindCatChips();
      input.value = '';
      toast('تمت إضافة فئة «' + name + '»', 'ok');
    });

    $('#personForm', overlay).addEventListener('submit', function (e) {
      e.preventDefault();
      var name = $('#f-name', overlay).value.trim();
      if (!name) { toast('اسم ' + singular + ' مطلوب', 'error'); $('#f-name', overlay).focus(); return; }
      var catSel = $('#f-category', overlay);
      if (isPlayer && (!catSel || !catSel.value)) {
        toast('اختر فئة، أو أضف فئة سريعة أولاً', 'error');
        var nc = $('#f-new-cat', overlay); if (nc) nc.focus();
        return;
      }
      if (!isPlayer && !selectedCats.size) {
        toast('اختر فئة واحدة على الأقل للمدرب، أو أضف فئة سريعة أولاً', 'error');
        var nc2 = $('#f-new-cat', overlay); if (nc2) nc2.focus();
        return;
      }
      var docs = kinds.filter(function (k) { return formDocs[k]; })
        .map(function (k) { return { kind: k, path: formDocs[k].path }; });
      var payload;
      if (isPlayer) {
        var birthCheck = validateBirthYearInput($('#f-birth', overlay).value);
        if (!birthCheck.ok) {
          toast(birthCheck.error, 'error');
          $('#f-birth', overlay).focus();
          return;
        }
        var numberRaw = $('#f-number', overlay).value.trim();
        payload = {
          name: name,
          number: numberRaw === '' ? null : Number(numberRaw),
          birth_year: birthCheck.year,
          category_id: Number(catSel.value),
          phone: $('#f-phone', overlay).value.trim() || null,
          guardian_phone: $('#f-guardian', overlay).value.trim() || null,
          docs: docs
        };
        if (payload.number != null && (isNaN(payload.number) || payload.number < 0)) {
          toast('رقم اللاعب يجب أن يكون رقماً صحيحاً', 'error'); return;
        }
      } else {
        payload = {
          name: name,
          category_ids: Array.from(selectedCats),
          job_title: $('#f-job', overlay).value.trim() || null,
          docs: docs
        };
      }
      if (editing) payload.id = person.id;
      var dupExisting = findDuplicatePerson(type, name, editing ? person.id : null);
      if (dupExisting) { showDuplicateDialog(type, dupExisting, null, overlay); return; }
      var res = callBridge(isPlayer ? 'savePlayer' : 'saveCoach', JSON.stringify(payload));
      if (!res.ok) {
        if (res.duplicate && res.existing_id != null) {
          reloadData();
          var existingNow = state[type].find(function (x) { return x.id === res.existing_id; });
          if (existingNow) {
            showDuplicateDialog(type, existingNow, bridgeError(res, null), overlay);
            return;
          }
        }
        toast(bridgeError(res, 'تعذّر الحفظ'), 'error'); return;
      }
      closeModal(overlay);
      reloadData();
      renderMain();
      toast(editing ? 'تم حفظ تعديلات «' + name + '»' : 'تمت إضافة «' + name + '»', 'ok');
    });
  }

  /* ================= قسم البيانات ================= */
  var restoreFileName = null;
  function renderData(main) {
    var cats = sortedCategories();
    var catRows = cats.length ? cats.map(function (cat) {
      var p = state.players.filter(function (x) { return x.category_id === cat.id; }).length;
      var c = coachesInCategoryCount(cat.id);
      return '<div class="cat-row"><span class="cat-name">' + esc(cat.name) + '</span>' +
        '<span class="cat-meta">' + p + ' لاعب · ' + c + ' مدرب</span>' +
        '<button type="button" class="btn small" data-cat-edit="' + cat.id + '">' + icon('edit') + 'إعادة تسمية</button>' +
        '<button type="button" class="btn small danger-ghost" data-cat-delete="' + cat.id + '" aria-label="حذف فئة ' + esc(cat.name) + '">' + icon('trash') + '</button></div>';
    }).join('') : '<div class="empty"><strong>لا توجد فئات بعد</strong>أضف أول فئة من الحقل بالأسفل (مثال: براعم، ناشئون، شباب، أول).</div>';

    main.innerHTML =
      '<h1 class="page-title">البيانات</h1>' +
      '<p class="page-sub">إدارة الفئات والتصدير والاستيراد والنسخ الاحتياطي وإعدادات التطبيق. كل البيانات على هذا الجهاز فقط.</p>' +
      '<div class="data-grid">' +

      '<section class="data-card"><h3>' + icon('folder') + 'الفئات</h3>' +
        '<p>فئات اللاعبين والمدربين. لا يمكن حذف فئة مرتبطة بسجلات.</p>' +
        '<div>' + catRows + '</div>' +
        '<div style="display:flex;gap:8px;margin-top:14px">' +
          '<input class="input" id="newCatName" type="text" placeholder="اسم فئة جديدة…" autocomplete="off" style="flex:1">' +
          '<button type="button" class="btn primary" id="addCatBtn">' + icon('plus') + 'إضافة</button></div>' +
      '</section>' +

      '<section class="data-card"><h3>' + icon('export') + 'تصدير</h3>' +
        '<p>تصدير اللاعبين (الكل، أو فئة أو أكثر، أو المحددون من القائمة) أو المدربين بصيغة PDF أو Excel أو CSV. ' +
        'وفي PDF اللاعبين تختار: البيانات فقط، أو العقود فقط، أو الهويات فقط، أو البيانات والوثائق كاملة.</p>' +
        '<button type="button" class="btn primary block" id="openExport">' + icon('export') + 'فتح التصدير</button>' +
        '<h3 style="margin-top:22px">' + icon('import') + 'استيراد</h3>' +
        '<p>استيراد لاعبين أو مدربين من ملف Excel ‏(xlsx) أو CSV مع مطابقة الأعمدة وكشف المكرر قبل الحفظ.</p>' +
        '<button type="button" class="btn dark block" id="openImport">' + icon('import') + 'فتح الاستيراد</button>' +
      '</section>' +

      '<section class="data-card"><h3>' + icon('backup') + 'النسخ الاحتياطي والاستعادة</h3>' +
        '<p>النسخة الاحتياطية محمية بكلمة مرور وتشمل الفئات والسجلات وصور الوثائق. احفظها في مكان آمن.</p>' +
        '<div class="field"><label for="backupPass">كلمة مرور النسخة الاحتياطية</label>' +
          '<input class="input" id="backupPass" type="password" autocomplete="new-password" placeholder="كلمة المرور"></div>' +
        '<div class="field"><label for="backupPass2">تأكيد كلمة المرور</label>' +
          '<input class="input" id="backupPass2" type="password" autocomplete="new-password" placeholder="أعد كتابة كلمة المرور"></div>' +
        '<button type="button" class="btn primary block" id="createBackupBtn">' + icon('backup') + 'إنشاء نسخة احتياطية</button>' +
        '<hr style="border:0;border-top:1px solid var(--border);margin:20px 0">' +
        '<div class="field"><label>ملف الاستعادة</label>' +
          '<button type="button" class="btn block" id="pickRestoreBtn">' + icon('folder') +
            (restoreFileName ? 'الملف المختار: ' + esc(restoreFileName) : 'اختيار ملف النسخة الاحتياطية') + '</button></div>' +
        '<div class="field"><label for="restorePass">كلمة مرور النسخة</label>' +
          '<input class="input" id="restorePass" type="password" autocomplete="off" placeholder="كلمة مرور النسخة الاحتياطية"></div>' +
        '<button type="button" class="btn danger block" id="restoreBtn">استعادة واستبدال البيانات الحالية</button>' +
      '</section>' +

      '<section class="data-card"><h3>' + icon('lock') + 'رمز PIN والمظهر</h3>' +
        '<p>تغيير رمز الدخول. تذكّر: لا توجد طريقة لاسترجاع PIN إذا نسيته.</p>' +
        '<div class="field"><label for="pinCurrent">PIN الحالي</label>' +
          '<input class="input" id="pinCurrent" type="password" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="••••"></div>' +
        '<div class="grid-2">' +
          '<div class="field"><label for="pinNew">PIN الجديد (4–6 أرقام)</label>' +
            '<input class="input" id="pinNew" type="password" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="••••"></div>' +
          '<div class="field"><label for="pinNew2">تأكيد PIN الجديد</label>' +
            '<input class="input" id="pinNew2" type="password" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="••••"></div>' +
        '</div>' +
        '<button type="button" class="btn primary block" id="changePinBtn">تغيير PIN</button>' +
        '<h3 style="margin-top:22px">' + icon(state.theme === 'dark' ? 'moon' : 'sun') + 'المظهر</h3>' +
        '<p>الاختيار يُحفظ ويبقى بعد إغلاق التطبيق.</p>' +
        '<div class="theme-switch">' +
          '<button type="button" class="theme-option' + (state.theme === 'light' ? ' active' : '') + '" data-theme-set="light">' + icon('sun') + 'نهاري</button>' +
          '<button type="button" class="theme-option' + (state.theme === 'dark' ? ' active' : '') + '" data-theme-set="dark">' + icon('moon') + 'ليلي</button>' +
        '</div>' +
      '</section>' +

      (window.__PWA ?
      '<section class="data-card"><h3>' + icon('folder') + 'نسخة الويب على هذا الجهاز</h3>' +
        '<p>هذه نسخة ويب تثبت على الشاشة الرئيسية: في سفاري اضغط زر المشاركة ثم «إضافة إلى الشاشة الرئيسية»، وبعد أول فتح تعمل بدون إنترنت.</p>' +
        '<p>البيانات والوثائق محفوظة داخل متصفح هذا الجهاز فقط، ومساحتها أقل من التطبيق الأصلي. ' +
        'حذف بيانات سفاري أو مسح سجل التصفح قد يمسح بيانات التطبيق نهائياً، لذلك أنشئ نسخة احتياطية مشفرة واحفظها خارج الجهاز بانتظام. ' +
        'النسخة الاحتياطية متوافقة مع نسختي التابلت والآيفون.</p>' +
      '</section>' : '') +
      '</div>';

    /* الفئات */
    function addCategory() {
      var input = $('#newCatName', main);
      var name = input.value.trim();
      if (!name) { toast('اكتب اسم الفئة أولاً', 'error'); input.focus(); return; }
      var res = callBridge('saveCategory', JSON.stringify({ name: name }));
      if (!res.ok) { toast(bridgeError(res, 'تعذّرت إضافة الفئة'), 'error'); return; }
      reloadData(); renderMain();
      toast('تمت إضافة فئة «' + name + '»', 'ok');
    }
    $('#addCatBtn', main).addEventListener('click', addCategory);
    $('#newCatName', main).addEventListener('keydown', function (e) { if (e.key === 'Enter') addCategory(); });
    $all('[data-cat-edit]', main).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var cat = state.categories.find(function (c) { return c.id === Number(btn.getAttribute('data-cat-edit')); });
        if (!cat) return;
        var overlay = openModal(
          modalHead('إعادة تسمية فئة') +
          '<div class="field"><label for="renameCat">اسم الفئة</label>' +
          '<input class="input" id="renameCat" type="text" value="' + esc(cat.name) + '" autocomplete="off"></div>' +
          '<div class="modal-actions"><button type="button" class="btn ghost" data-close-modal>إلغاء</button>' +
          '<button type="button" class="btn primary" data-act="save">حفظ الاسم</button></div>'
        );
        $('[data-act="save"]', overlay).addEventListener('click', function () {
          var name = $('#renameCat', overlay).value.trim();
          if (!name) { toast('اسم الفئة مطلوب', 'error'); return; }
          var res = callBridge('saveCategory', JSON.stringify({ id: cat.id, name: name }));
          if (!res.ok) { toast(bridgeError(res, 'تعذّرت إعادة التسمية'), 'error'); return; }
          closeModal(overlay); reloadData(); renderMain();
          toast('تمت إعادة تسمية الفئة إلى «' + name + '»', 'ok');
        });
      });
    });
    $all('[data-cat-delete]', main).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var cat = state.categories.find(function (c) { return c.id === Number(btn.getAttribute('data-cat-delete')); });
        if (!cat) return;
        confirmDialog({
          title: 'حذف فئة',
          message: 'هل تريد حذف فئة «' + cat.name + '»؟',
          warning: 'إذا كانت الفئة مرتبطة بلاعبين أو مدربين فلن تُحذف حتى تنقلهم لفئة أخرى.',
          confirmLabel: 'نعم، احذف الفئة', danger: true
        }).then(function (yes) {
          if (!yes) return;
          var res = callBridge('deleteCategory', cat.id);
          if (!res.ok) { toast(bridgeError(res, 'تعذّر حذف الفئة'), 'error'); return; }
          reloadData(); renderMain();
          toast('تم حذف فئة «' + cat.name + '»', 'ok');
        });
      });
    });

    /* تصدير / استيراد */
    $('#openExport', main).addEventListener('click', function () { openExportDialog({}); });
    $('#openImport', main).addEventListener('click', function () { openImportDialog(); });

    /* نسخ احتياطي */
    $('#createBackupBtn', main).addEventListener('click', function () {
      var pass = $('#backupPass', main).value;
      var pass2 = $('#backupPass2', main).value;
      if (!pass) { toast('اكتب كلمة مرور للنسخة الاحتياطية', 'error'); return; }
      if (pass.length < 4) { toast('كلمة مرور النسخة الاحتياطية يجب أن تكون 4 أحرف على الأقل', 'error'); return; }
      if (pass !== pass2) { toast('كلمتا المرور غير متطابقتين', 'error'); return; }
      var btn = $('#createBackupBtn', main);
      btn.disabled = true;
      callBridgeAsync('createBackup', pass).then(function (res) {
        btn.disabled = false;
        if (!res.ok) { toast(bridgeError(res, 'تعذّر إنشاء النسخة الاحتياطية'), 'error'); return; }
        $('#backupPass', main).value = ''; $('#backupPass2', main).value = '';
        toast('تم إنشاء النسخة الاحتياطية' + (res.filename ? ': ' + res.filename : ''), 'ok');
      });
    });
    $('#pickRestoreBtn', main).addEventListener('click', function () {
      bridgeAsync('pickRestoreFile', 'pickRestore').then(function (res) {
        if (!res.ok) {
          if (res.error && String(res.error).indexOf('إلغاء') === -1) toast(bridgeError(res, 'تعذّر اختيار الملف'), 'error');
          return;
        }
        restoreFileName = res.name || 'ملف النسخة الاحتياطية';
        renderMain();
        toast('تم اختيار ملف الاستعادة: ' + restoreFileName, 'ok');
      });
    });
    $('#restoreBtn', main).addEventListener('click', function () {
      if (!restoreFileName) { toast('اختر ملف النسخة الاحتياطية أولاً', 'error'); return; }
      var pass = $('#restorePass', main).value;
      if (!pass) { toast('اكتب كلمة مرور النسخة الاحتياطية', 'error'); return; }
      confirmDialog({
        title: 'تأكيد الاستعادة',
        message: 'ستُستبدل كل البيانات الحالية (الفئات واللاعبون والمدربون وصور الوثائق) بمحتوى «' + restoreFileName + '».',
        warning: 'البيانات الحالية ستُحذف ولا يمكن التراجع بعد الاستعادة. يُنصح بإنشاء نسخة احتياطية حالية أولاً.',
        confirmLabel: 'نعم، استعد واستبدل', danger: true
      }).then(function (yes) {
        if (!yes) return;
        callBridgeAsync('restoreBackup', pass).then(function (res) {
          if (!res.ok) { toast(bridgeError(res, 'تعذّرت الاستعادة — تحقق من كلمة المرور والملف'), 'error'); return; }
          restoreFileName = null;
          state.selected.players.clear(); state.selected.coaches.clear();
          var appState = callBridge('getAppState');
          if (appState.ok && appState.theme) applyTheme(appState.theme, false);
          reloadData();
          goSection('home');
          toast('تمت استعادة البيانات بنجاح', 'ok');
        });
      });
    });

    /* PIN والمظهر */
    $('#changePinBtn', main).addEventListener('click', function () {
      var current = digitsOnly($('#pinCurrent', main).value);
      var next = digitsOnly($('#pinNew', main).value);
      var next2 = digitsOnly($('#pinNew2', main).value);
      if (!current) { toast('اكتب PIN الحالي', 'error'); return; }
      if (!/^\d{4,6}$/.test(next)) { toast('PIN الجديد يجب أن يكون من 4 إلى 6 أرقام', 'error'); return; }
      if (next !== next2) { toast('تأكيد PIN الجديد غير مطابق', 'error'); return; }
      callBridgeAsync('changePin', current, next).then(function (res) {
        if (!res.ok) { toast(bridgeError(res, 'تعذّر تغيير PIN — تحقق من PIN الحالي'), 'error'); return; }
        $('#pinCurrent', main).value = ''; $('#pinNew', main).value = ''; $('#pinNew2', main).value = '';
        toast('تم تغيير PIN بنجاح', 'ok');
      });
    });
    $all('[data-theme-set]', main).forEach(function (btn) {
      btn.addEventListener('click', function () {
        applyTheme(btn.getAttribute('data-theme-set'), true);
        renderMain();
      });
    });
  }

  /* ================= التصدير ================= */
  function exportRows(type, people) {
    if (type === 'players') {
      var rows = [['الاسم', 'الرقم', 'سنة الميلاد', 'الفئة', 'جوال اللاعب', 'جوال ولي الأمر']];
      people.forEach(function (p) {
        rows.push([
          p.name,
          p.number == null || p.number === '' ? null : Number(p.number),
          birthYearOf(p) || '',
          categoryName(p.category_id),
          p.phone || '', p.guardian_phone || ''
        ]);
      });
      return rows;
    }
    var crows = [['الاسم', 'الفئة', 'المسمى الوظيفي']];
    people.forEach(function (c) {
      crows.push([c.name, coachCategoryLabel(c), c.job_title || '']);
    });
    return crows;
  }
  function resolveExportScope(scope, categoryId, categoryIds) {
    var sorted = function (list, type) {
      return list.slice().sort(function (a, b) {
        if (type === 'players') {
          var na = a.number == null || a.number === '' ? Infinity : Number(a.number);
          var nb = b.number == null || b.number === '' ? Infinity : Number(b.number);
          if (na !== nb) return na - nb;
        }
        return String(a.name).localeCompare(String(b.name), 'ar');
      });
    };
    if (scope === 'players-all') return { type: 'players', people: sorted(state.players, 'players'), label: 'كل اللاعبين' };
    if (scope === 'coaches-all') return { type: 'coaches', people: sorted(state.coaches, 'coaches'), label: 'كل المدربين' };
    if (scope === 'players-categories') {
      var ids = (categoryIds || []).map(String);
      var inCats = state.players.filter(function (p) { return ids.indexOf(String(p.category_id)) !== -1; });
      return {
        type: 'players', people: sorted(inCats, 'players'), categoryIds: ids,
        label: 'لاعبو فئات ' + categoryNames(ids.map(Number))
      };
    }
    if (scope === 'coaches-category') {
      var cpeople = state.coaches.filter(function (c) { return coachInCategory(c, categoryId); });
      return { type: 'coaches', people: sorted(cpeople, 'coaches'), label: 'مدربو فئة ' + categoryName(Number(categoryId)) };
    }
    if (scope === 'selected-players' || scope === 'selected-coaches') {
      var stype = scope.indexOf('selected-players') === 0 ? 'players' : 'coaches';
      var chosen = state[stype].filter(function (p) { return state.selected[stype].has(p.id); });
      return { type: stype, people: sorted(chosen, stype), label: (stype === 'players' ? 'اللاعبون المحددون' : 'المدربون المحددون') + ' (' + chosen.length + ')' };
    }
    return { type: 'players', people: [], label: '' };
  }
  /* أنواع PDF للاعبين: data بيانات فقط، contracts العقود فقط،
     ids الهويات فقط، full البيانات والوثائق كاملة. المدربون: data/full. */
  var PDF_KIND_LABELS = {
    data: 'البيانات فقط', contracts: 'العقود فقط',
    ids: 'الهويات فقط', full: 'البيانات والوثائق كاملة'
  };
  function buildPdfHtml(type, people, scopeLabel, pdfKind) {
    if (pdfKind === true) pdfKind = 'full';
    if (pdfKind === false || !pdfKind) pdfKind = 'data';
    var isPlayer = type === 'players';
    if (!isPlayer && pdfKind !== 'full') pdfKind = 'data';
    var title = isPlayer
      ? (pdfKind === 'contracts' ? 'عقود اللاعبين'
        : pdfKind === 'ids' ? 'هويات اللاعبين'
        : pdfKind === 'full' ? 'ملفات اللاعبين الكاملة' : 'بيانات اللاعبين')
      : (pdfKind === 'full' ? 'ملفات المدربين الكاملة' : 'بيانات المدربين');
    var docKind = pdfKind === 'contracts' ? 'contract' : pdfKind === 'ids' ? 'id' : null;
    var missingCount = docKind
      ? people.filter(function (p) { return !docOf(p, docKind); }).length : 0;

    var tableHtml = '';
    if (pdfKind === 'data' || pdfKind === 'full') {
      var rows = exportRows(type, people);
      var head = rows[0].map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('');
      var body = rows.slice(1).map(function (r, i) {
        return '<tr><td class="idx">' + (i + 1) + '</td>' + r.map(function (v) {
          return '<td>' + esc(v == null ? '—' : v) + '</td>';
        }).join('') + '</tr>';
      }).join('');
      tableHtml = '<table><thead><tr><th>#</th>' + head + '</tr></thead><tbody>' + body + '</tbody></table>';
    }

    var recordPages = '';
    if (docKind) {
      recordPages = people.map(function (p, i) {
        var doc = docOf(p, docKind);
        return '<section class="record' + (i === 0 ? ' first' : '') + '">' +
          '<h2>' + esc(p.name) + '</h2>' +
          '<p class="rec-meta">الرقم: ' + esc(p.number == null || p.number === '' ? '—' : p.number) +
          ' · الفئة: ' + esc(categoryName(p.category_id)) + '</p>' +
          '<div class="doc"><h3>' + esc(DOC_LABELS[docKind]) + '</h3>' +
          (doc && doc.url
            ? '<img src="' + esc(doc.url) + '" alt="' + esc(DOC_LABELS[docKind]) + ' — ' + esc(p.name) + '">'
            : '<p class="missing">لا توجد صورة ' + esc(DOC_LABELS[docKind]) + ' محفوظة لهذا اللاعب</p>') +
          '</div></section>';
      }).join('');
    } else if (pdfKind === 'full') {
      var kinds = isPlayer ? ['contract', 'id'] : ['photo', 'contract'];
      recordPages = people.map(function (p) {
        var fields = isPlayer
          ? [['الاسم', p.name], ['الرقم', p.number == null ? '—' : p.number],
             ['سنة الميلاد', birthYearOf(p) || '—'], ['الفئة', categoryName(p.category_id)],
             ['جوال اللاعب', p.phone || '—'], ['جوال ولي الأمر', p.guardian_phone || '—']]
          : [['الاسم', p.name],
             [coachCategoryIds(p).length > 1 ? 'الفئات' : 'الفئة', coachCategoryLabel(p)],
             ['المسمى الوظيفي', p.job_title || '—']];
        var fieldRows = fields.map(function (f) {
          return '<tr><th class="fk">' + esc(f[0]) + '</th><td>' + esc(f[1]) + '</td></tr>';
        }).join('');
        var docs = kinds.map(function (k) {
          var doc = docOf(p, k);
          return '<div class="doc"><h3>' + esc(DOC_LABELS[k]) + '</h3>' +
            (doc && doc.url ? '<img src="' + esc(doc.url) + '" alt="' + esc(DOC_LABELS[k]) + '">'
                            : '<p class="missing">لا توجد صورة ' + esc(DOC_LABELS[k]) + ' محفوظة</p>') + '</div>';
        }).join('');
        return '<section class="record"><h2>' + esc(p.name) + '</h2>' +
          '<table class="fields">' + fieldRows + '</table>' + docs + '</section>';
      }).join('');
    }

    var scopeLine = esc(scopeLabel) + ' · ' + people.length + ' ' + (isPlayer ? 'لاعب' : 'مدرب') +
      (docKind
        ? ' · بصورة ' + esc(DOC_LABELS[docKind]) + ': ' + (people.length - missingCount) +
          ' · بدون صورة ' + esc(DOC_LABELS[docKind]) + ': ' + missingCount
        : '');
    return '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">' +
      '<title>' + esc(title) + ' — فريق النمور الرياضي</title><style>' +
      '@page{size:A4;margin:14mm 12mm}' +
      '*{box-sizing:border-box}body{font-family:Tahoma,"Segoe UI",sans-serif;color:#1B1B1B;margin:0;font-size:13px;line-height:1.6}' +
      '.head{display:flex;align-items:center;gap:14px;border-bottom:4px solid #F2C230;padding-bottom:12px;margin-bottom:16px}' +
      '.head img{width:74px;height:74px;object-fit:contain}' +
      '.head h1{margin:0;font-size:22px}.head .en{color:#C79A12;letter-spacing:.25em;font-weight:bold;font-size:11px}' +
      '.meta{margin-inline-start:auto;text-align:left;color:#444;font-size:12px}' +
      'h2.doc-title{font-size:18px;margin:0 0 4px}.scope{color:#555;margin:0 0 14px}' +
      'table{border-collapse:collapse;width:100%}' +
      'th{background:#F2C230;color:#1B1B1B;padding:8px 10px;text-align:right;border:1px solid #C79A12}' +
      'td{padding:7px 10px;border:1px solid #D8D2BE;vertical-align:top}' +
      'tr:nth-child(even) td{background:#FBF8EE}td.idx{text-align:center;color:#777;width:36px}' +
      '.record{page-break-before:always}.record.first{page-break-before:auto}' +
      '.record h2{font-size:19px;border-bottom:3px solid #F2C230;padding-bottom:6px;margin-bottom:4px}' +
      '.rec-meta{color:#444;margin:0 0 12px;font-size:14px}' +
      'table.fields{margin-bottom:16px}table.fields th.fk{width:170px;background:#F6F1DE;border-color:#D8D2BE}' +
      '.doc{margin-bottom:18px;page-break-inside:avoid}.doc h3{margin:0 0 8px;font-size:15px}' +
      '.doc img{max-width:100%;max-height:230mm;border:1px solid #D8D2BE}' +
      '.missing{color:#B42318;border:1px dashed #B42318;padding:14px;text-align:center}' +
      '.foot{margin-top:18px;color:#777;font-size:11px;text-align:center;border-top:1px solid #DDD;padding-top:8px}' +
      '</style></head><body>' +
      '<header class="head"><img src="/logo.png" alt="شعار فريق النمور">' +
      '<div><h1>فريق النمور الرياضي</h1><div class="en">ALNMOOR</div></div>' +
      '<div class="meta">التاريخ: ' + esc(todayAr()) + '<br>النطاق: ' + esc(scopeLabel) +
      '<br>العدد: ' + people.length + '</div></header>' +
      '<h2 class="doc-title">' + esc(title) + '</h2>' +
      '<p class="scope">' + scopeLine + '</p>' +
      tableHtml + recordPages +
      '<div class="foot">فريق النمور الرياضي | ALNMOOR — أُنشئ هذا الملف من تطبيق الإدارة الداخلي بتاريخ ' + esc(todayAr()) + '</div>' +
      '</body></html>';
  }
  function openExportDialog(preset) {
    preset = preset || {};
    var cats = sortedCategories();
    var scopeOptions = [
      { value: 'players-all', label: 'كل اللاعبين (' + state.players.length + ')' },
      { value: 'players-categories', label: 'لاعبو فئة أو أكثر (اختر الفئات)' },
      { value: 'coaches-all', label: 'كل المدربين (' + state.coaches.length + ')' },
      { value: 'coaches-category', label: 'مدربو فئة محددة' }
    ];
    if (state.selected.players.size) scopeOptions.push({ value: 'selected-players', label: 'اللاعبون المحددون (' + state.selected.players.size + ')' });
    if (state.selected.coaches.size) scopeOptions.push({ value: 'selected-coaches', label: 'المدربون المحددون (' + state.selected.coaches.size + ')' });
    var initialScope = preset.scope && scopeOptions.some(function (o) { return o.value === preset.scope; })
      ? preset.scope : 'players-all';
    // فئات اللاعبين المختارة للتصدير (واحدة أو أكثر)
    var exportCatIds = new Set();
    if (state.playerCat !== 'all' && cats.some(function (c) { return String(c.id) === String(state.playerCat); })) {
      exportCatIds.add(String(state.playerCat));
    }

    var overlay = openModal(
      modalHead('تصدير البيانات') +
      '<div class="field"><label for="expScope">من تريد تصديرهم؟</label>' +
        '<select class="input" id="expScope">' + scopeOptions.map(function (o) {
          return '<option value="' + o.value + '"' + (o.value === initialScope ? ' selected' : '') + '>' + esc(o.label) + '</option>';
        }).join('') + '</select></div>' +
      '<div class="field" id="expCatsWrap"><label>اختر فئة أو أكثر من فئات اللاعبين</label>' +
        '<div class="cat-chips" id="expCats"></div>' +
        '<p class="muted small-text" id="expCatsNote" style="margin:8px 0 0"></p></div>' +
      '<div class="field" id="expCatWrap"><label for="expCat">فئة المدربين</label>' +
        '<select class="input" id="expCat">' + (cats.length
          ? cats.map(function (c) { return '<option value="' + c.id + '">' + esc(c.name) + '</option>'; }).join('')
          : '<option value="">لا توجد فئات</option>') + '</select></div>' +
      '<div class="field"><label>الصيغة</label><div class="radio-row">' +
        '<label class="radio-pill"><input type="radio" name="expFormat" value="pdf" checked>PDF</label>' +
        '<label class="radio-pill"><input type="radio" name="expFormat" value="xlsx">Excel ‏(xlsx)</label>' +
        '<label class="radio-pill"><input type="radio" name="expFormat" value="csv">CSV</label>' +
      '</div></div>' +
      '<div class="field" id="expPdfKindWrap"><label>نوع استخراج PDF للاعبين</label><div class="radio-row">' +
        Object.keys(PDF_KIND_LABELS).map(function (k) {
          return '<label class="radio-pill"><input type="radio" name="expPdfKind" value="' + k + '"' +
            (k === 'data' ? ' checked' : '') + '>' + esc(PDF_KIND_LABELS[k]) + '</label>';
        }).join('') +
      '</div><p class="muted small-text" style="margin:8px 0 0">من لا يملك الوثيقة المطلوبة يُذكر في الملف صراحة، ولا يُحذف.</p></div>' +
      '<label class="check-row" id="expFullRow"><input type="checkbox" id="expFull">' +
        '<span><strong>الملفات الكاملة للمدربين</strong> — صفحة لكل مدرب بصورته وعقده.<br>' +
        '<span class="muted small-text">صور الوثائق تظهر في PDF فقط؛ Excel وCSV جداول بيانات بلا صور.</span></span></label>' +
      '<div class="alert" id="expSummary"></div>' +
      '<div class="modal-actions"><button type="button" class="btn ghost" data-close-modal>إلغاء</button>' +
      '<button type="button" class="btn primary" id="expGo">' + icon('export') + 'تصدير الآن</button></div>'
    );

    function renderExportCats() {
      var box = $('#expCats', overlay);
      if (!cats.length) {
        box.innerHTML = '<span class="muted">لا توجد فئات بعد — أضف فئة من قسم البيانات أولاً.</span>';
        $('#expCatsNote', overlay).textContent = '';
        return;
      }
      box.innerHTML = cats.map(function (c) {
        var on = exportCatIds.has(String(c.id));
        var count = state.players.filter(function (p) { return p.category_id === c.id; }).length;
        return '<button type="button" class="cat-chip' + (on ? ' on' : '') + '" data-exp-cat="' + c.id +
          '" aria-pressed="' + (on ? 'true' : 'false') + '">' + (on ? '✓ ' : '') + esc(c.name) +
          ' (' + count + ')</button>';
      }).join('');
      $all('[data-exp-cat]', box).forEach(function (chip) {
        chip.addEventListener('click', function () {
          var id = chip.getAttribute('data-exp-cat');
          if (exportCatIds.has(id)) exportCatIds.delete(id);
          else exportCatIds.add(id);
          renderExportCats();
          refresh();
        });
      });
      $('#expCatsNote', overlay).textContent = exportCatIds.size
        ? 'الفئات المختارة: ' + categoryNames(Array.from(exportCatIds).map(Number))
        : 'لم تختر أي فئة بعد — اضغط فئة أو أكثر (مثال: 2010 و2011 معاً).';
    }

    function current() {
      var scope = $('#expScope', overlay).value;
      var catId = $('#expCat', overlay).value;
      var format = ($('input[name="expFormat"]:checked', overlay) || {}).value || 'pdf';
      var pdfKind = ($('input[name="expPdfKind"]:checked', overlay) || {}).value || 'data';
      return {
        scope: scope, catId: catId, format: format, pdfKind: pdfKind,
        resolved: resolveExportScope(scope, catId, Array.from(exportCatIds))
      };
    }
    function refresh() {
      var cur = current();
      var isPlayers = cur.resolved.type === 'players';
      $('#expCatsWrap', overlay).style.display = cur.scope === 'players-categories' ? '' : 'none';
      $('#expCatWrap', overlay).style.display = cur.scope === 'coaches-category' ? '' : 'none';
      $('#expPdfKindWrap', overlay).style.display = isPlayers && cur.format === 'pdf' ? '' : 'none';
      $('#expFullRow', overlay).style.display = !isPlayers && cur.format === 'pdf' ? '' : 'none';
      var kindNote = cur.format !== 'pdf' ? ' (بيانات فقط، بلا صور وثائق)'
        : isPlayers ? ' — ' + PDF_KIND_LABELS[cur.pdfKind]
        : ($('#expFull', overlay).checked ? ' — الملفات الكاملة بالصور' : ' — البيانات فقط');
      $('#expSummary', overlay).textContent = cur.resolved.people.length
        ? 'سيُصدَّر ' + cur.resolved.people.length + ' سجل: ' + cur.resolved.label +
          ' بصيغة ' + cur.format.toUpperCase() + kindNote + '.'
        : (cur.scope === 'players-categories' && !exportCatIds.size
            ? 'اختر فئة أو أكثر من الأعلى أولاً.'
            : 'لا توجد سجلات في هذا النطاق — أضف سجلات أو غيّر الاختيار.');
      $('#expGo', overlay).disabled = !cur.resolved.people.length;
    }
    ['expScope', 'expCat'].forEach(function (id) {
      $('#' + id, overlay).addEventListener('change', refresh);
    });
    $all('input[name="expFormat"]', overlay).forEach(function (r) { r.addEventListener('change', refresh); });
    $all('input[name="expPdfKind"]', overlay).forEach(function (r) { r.addEventListener('change', refresh); });
    $('#expFull', overlay).addEventListener('change', refresh);
    renderExportCats();
    refresh();

    function exportBaseName(cur) {
      var people = cur.resolved.people;
      var clean = function (t) { return String(t).replace(/[\\\/:*?"<>|]+/g, '-').replace(/\s+/g, '-'); };
      if (cur.resolved.type === 'players') {
        var kindPart = cur.format !== 'pdf' ? 'بيانات'
          : cur.pdfKind === 'contracts' ? 'عقود'
          : cur.pdfKind === 'ids' ? 'هويات'
          : cur.pdfKind === 'full' ? 'ملفات-كاملة' : 'بيانات';
        var scopePart = cur.scope === 'players-categories'
          ? 'فئات-' + Array.from(exportCatIds).map(function (id) { return clean(categoryName(Number(id))); }).join('-')
          : cur.scope === 'selected-players' ? 'محددون' : 'الكل';
        return 'النمور-لاعبون-' + kindPart + '-' + scopePart + '-' + people.length + 'لاعب-' + todayStamp();
      }
      var coachScope = cur.scope === 'coaches-category'
        ? 'فئة-' + clean(categoryName(Number(cur.catId)))
        : cur.scope === 'selected-coaches' ? 'محددون' : 'الكل';
      var coachKind = cur.format === 'pdf' && $('#expFull', overlay).checked ? 'ملفات-كاملة' : 'بيانات';
      return 'النمور-مدربون-' + coachKind + '-' + coachScope + '-' + people.length + 'مدرب-' + todayStamp();
    }

    $('#expGo', overlay).addEventListener('click', function () {
      var cur = current();
      var people = cur.resolved.people;
      if (!people.length) { toast('لا توجد سجلات لتصديرها في هذا النطاق', 'error'); return; }
      var baseName = exportBaseName(cur);
      var btn = $('#expGo', overlay);
      btn.disabled = true;
      btn.innerHTML = '<span class="spin"></span> جارٍ التصدير…';
      function done(res, fallback) {
        btn.disabled = false;
        btn.innerHTML = icon('export') + 'تصدير الآن';
        if (!res.ok) { toast(bridgeError(res, fallback), 'error'); return; }
        closeModal(overlay);
        toast('تم التصدير بنجاح' + (res.filename ? ': ' + res.filename : ''), 'ok');
      }
      try {
        if (cur.format === 'csv') {
          var csvBytes = new TextEncoder().encode(buildCsv(exportRows(cur.resolved.type, people)));
          done(downloadBytes(csvBytes, baseName + '.csv', 'text/csv;charset=utf-8'), 'تعذّر تنزيل ملف CSV');
        } else if (cur.format === 'xlsx') {
          var sheetName = cur.resolved.type === 'players' ? 'اللاعبون' : 'المدربون';
          var xlsxBytes = window.XlsxMini.writeWorkbook([{ name: sheetName, rows: exportRows(cur.resolved.type, people) }]);
          done(downloadBytes(xlsxBytes, baseName + '.xlsx',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), 'تعذّر تنزيل ملف Excel');
        } else {
          var kind = cur.resolved.type === 'players' ? cur.pdfKind
            : ($('#expFull', overlay).checked ? 'full' : 'data');
          var html = buildPdfHtml(cur.resolved.type, people, cur.resolved.label, kind);
          bridgeAsync('exportPdf', 'pdf', html, baseName + '.pdf').then(function (res) {
            done(res, 'تعذّر إنشاء ملف PDF');
          });
        }
      } catch (e) {
        done({ ok: false, error: 'تعذّر التصدير: ' + (e && e.message ? e.message : e) });
      }
    });
  }

  /* ================= الاستيراد ================= */
  function cellText(v) {
    if (v == null) return '';
    if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
    if (typeof v === 'boolean') return v ? 'نعم' : 'لا';
    return String(v).trim();
  }
  function openImportDialog() {
    var imp = {
      type: 'players', fileName: '', sheets: null, sheetIndex: 0,
      headers: [], dataRows: [], mapping: {}, records: [],
      dupByIndex: {}, decisions: {}, defaultCategoryId: ''
    };
    var overlay = openModal('<div id="impBody"></div>', { focus: false });
    var body = $('#impBody', overlay);

    function setBody(html) {
      body.innerHTML = html;
      $all('[data-close-modal]', body).forEach(function (btn) {
        btn.addEventListener('click', function () { closeModal(overlay); });
      });
    }
    function fields() { return IMPORT_FIELDS[imp.type]; }

    /* خطوة 1: النوع والملف */
    function stepPick() {
      setBody(
        modalHead('استيراد البيانات') +
        '<div class="field"><label>نوع السجلات في الملف</label><div class="radio-row">' +
          '<label class="radio-pill"><input type="radio" name="impType" value="players"' + (imp.type === 'players' ? ' checked' : '') + '>لاعبون</label>' +
          '<label class="radio-pill"><input type="radio" name="impType" value="coaches"' + (imp.type === 'coaches' ? ' checked' : '') + '>مدربون</label>' +
        '</div></div>' +
        '<div class="alert">الملف بصيغة <strong>Excel ‏(xlsx)</strong> أو <strong>CSV</strong>، والصف الأول فيه عناوين الأعمدة. ' +
        'ستطابق الأعمدة بنفسك وتراجع المعاينة والمكرر قبل أي حفظ — لن يُحفظ شيء قبل تأكيدك.</div>' +
        '<div class="field"><label>الأعمدة المتوقعة لـ' + (imp.type === 'players' ? 'اللاعبين' : 'المدربين') + '</label>' +
        '<div>' + fields().map(function (f) {
          return '<span class="chip gray" style="margin:0 0 6px 6px">' + esc(f.label) + (f.required ? ' *' : '') + '</span>';
        }).join('') + '</div></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn ghost" id="impTemplate">تنزيل قالب Excel فارغ</button>' +
          '<button type="button" class="btn primary" id="impPick">' + icon('import') + 'اختيار ملف للاستيراد</button>' +
        '</div>'
      );
      $all('input[name="impType"]', body).forEach(function (r) {
        r.addEventListener('change', function () { imp.type = r.value; stepPick(); });
      });
      $('#impTemplate', body).addEventListener('click', function () {
        var headers = fields().map(function (f) { return f.label; });
        var bytes = window.XlsxMini.writeWorkbook([{
          name: imp.type === 'players' ? 'اللاعبون' : 'المدربون', rows: [headers]
        }]);
        var res = downloadBytes(bytes,
          'قالب-استيراد-' + (imp.type === 'players' ? 'اللاعبين' : 'المدربين') + '.xlsx',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        if (!res.ok) toast(bridgeError(res, 'تعذّر تنزيل القالب'), 'error');
        else toast('تم تنزيل القالب الفارغ', 'ok');
      });
      $('#impPick', body).addEventListener('click', function () {
        var btn = $('#impPick', body);
        btn.disabled = true;
        btn.innerHTML = '<span class="spin"></span> جارٍ فتح اختيار الملف…';
        bridgeAsync('pickImportFile', 'pickImport').then(function (res) {
          if (!res.ok) {
            stepPick();
            if (res.error && String(res.error).indexOf('إلغاء') === -1) toast(bridgeError(res, 'تعذّر اختيار الملف'), 'error');
            return;
          }
          imp.fileName = res.name || 'ملف الاستيراد';
          var bytes;
          try { bytes = base64ToBytes(res.base64); }
          catch (e) { stepPick(); toast('تعذّرت قراءة محتوى الملف', 'error'); return; }
          var isZip = bytes.length > 2 && bytes[0] === 0x50 && bytes[1] === 0x4B;
          var isCsv = /\.csv$/i.test(imp.fileName) || !isZip;
          if (isCsv && !isZip) {
            var text = new TextDecoder('utf-8').decode(bytes);
            imp.sheets = [{ name: 'CSV', rows: parseCsv(text) }];
            imp.sheetIndex = 0;
            loadSheet();
          } else {
            window.XlsxMini.readWorkbook(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
              .then(function (wb) {
                imp.sheets = wb.sheets;
                imp.sheetIndex = 0;
                loadSheet();
              })
              .catch(function (err) {
                stepPick();
                toast('تعذّرت قراءة ملف Excel: ' + (err && err.message ? err.message : err), 'error');
              });
          }
        });
      });
    }

    function loadSheet() {
      var sheet = imp.sheets[imp.sheetIndex];
      var rows = (sheet && sheet.rows) || [];
      // تخطي صفوف فارغة في البداية
      while (rows.length && rows[0].every(function (v) { return cellText(v) === ''; })) rows = rows.slice(1);
      if (!rows.length) {
        stepPick();
        toast('الملف فارغ — لا توجد صفوف لاستيرادها', 'error');
        return;
      }
      imp.headers = rows[0].map(function (h, i) { return cellText(h) || ('عمود ' + (i + 1)); });
      imp.dataRows = rows.slice(1).filter(function (r) {
        return r.some(function (v) { return cellText(v) !== ''; });
      });
      if (!imp.dataRows.length) {
        stepPick();
        toast('الملف يحتوي عناوين فقط بلا سجلات', 'error');
        return;
      }
      imp.mapping = guessMapping(imp.headers, imp.type);
      imp.decisions = {};
      recomputeRecords();
      stepMap();
    }

    function recomputeRecords() {
      imp.records = imp.dataRows.map(function (row) {
        var rec = {};
        fields().forEach(function (f) {
          var col = imp.mapping[f.key];
          var raw = col != null && col >= 0 ? row[col] : null;
          if (f.key === 'number') {
            var n = digitsOnly(cellText(raw));
            rec.number = n === '' ? null : Number(n);
          } else if (f.key === 'birth_year') {
            rec.birth_year = parseBirthYear(raw);
            rec._dateWarning = cellText(raw) !== '' && rec.birth_year == null;
            if (rec.birth_year === '') rec.birth_year = null;
          } else if (f.key === 'phone' || f.key === 'guardian_phone') {
            rec[f.key] = cellText(raw);
          } else {
            rec[f.key] = cellText(raw);
          }
        });
        rec._valid = !!String(rec.name || '').trim();
        return rec;
      });
      imp.dupByIndex = {};
      findDuplicates(imp.records, state[imp.type]).forEach(function (d) {
        imp.dupByIndex[d.index] = d;
        if (!imp.decisions[d.index]) imp.decisions[d.index] = 'skip';
      });
    }
    function willSave(rec, index) {
      if (!rec._valid) return false;
      var dup = imp.dupByIndex[index];
      if (dup && imp.decisions[index] === 'skip') return false;
      return true;
    }
    function newCategoriesNeeded() {
      var existing = {};
      state.categories.forEach(function (c) { existing[normalizeName(c.name)] = true; });
      var needed = [], seen = {};
      imp.records.forEach(function (rec, i) {
        if (!willSave(rec, i)) return;
        var names = imp.type === 'coaches'
          ? splitCategoryCell(rec.category)
          : [String(rec.category || '').trim()].filter(Boolean);
        names.forEach(function (name) {
          var key = normalizeName(name);
          if (!existing[key] && !seen[key]) { seen[key] = true; needed.push(name); }
        });
      });
      return needed;
    }

    /* خطوة 2: مطابقة الأعمدة + المعاينة + قرارات المكرر */
    function stepMap() {
      var sheetPicker = imp.sheets.length > 1
        ? '<div class="field"><label for="impSheet">ورقة Excel</label><select class="input" id="impSheet">' +
          imp.sheets.map(function (s, i) {
            return '<option value="' + i + '"' + (i === imp.sheetIndex ? ' selected' : '') + '>' + esc(s.name) + '</option>';
          }).join('') + '</select></div>'
        : '';
      var mappingHtml = fields().map(function (f) {
        var options = '<option value="-1"' + (imp.mapping[f.key] === -1 ? ' selected' : '') + '>— بدون (لا تستورد) —</option>' +
          imp.headers.map(function (h, i) {
            return '<option value="' + i + '"' + (imp.mapping[f.key] === i ? ' selected' : '') + '>' + esc(h) + '</option>';
          }).join('');
        return '<div class="mapping-row"><label>' + esc(f.label) + (f.required ? ' <span class="req">*</span>' : '') + '</label>' +
          '<select class="input" data-map-field="' + f.key + '">' + options + '</select></div>';
      }).join('');

      var cats = sortedCategories();
      setBody(
        modalHead('استيراد ' + (imp.type === 'players' ? 'اللاعبين' : 'المدربين')) +
        '<p class="muted" style="margin-top:0">الملف: <strong>' + esc(imp.fileName) + '</strong> · ' + imp.dataRows.length + ' سجل. ' +
        'راجع مطابقة الأعمدة والمعاينة، واختر قرارك لكل مكرر، ثم نفّذ الاستيراد.</p>' +
        sheetPicker +
        '<h3 class="section-title">مطابقة الأعمدة</h3>' + mappingHtml +
        '<div class="field" style="margin-top:14px"><label for="impDefaultCat">فئة افتراضية لمن لا فئة له في الملف</label>' +
          '<select class="input" id="impDefaultCat">' +
            '<option value=""' + (imp.defaultCategoryId === '' ? ' selected' : '') + '>— بدون (يُتخطى من لا فئة له) —</option>' +
            cats.map(function (c) {
              return '<option value="' + c.id + '"' + (String(imp.defaultCategoryId) === String(c.id) ? ' selected' : '') + '>' + esc(c.name) + '</option>';
            }).join('') +
          '</select></div>' +
        '<h3 class="section-title">المعاينة</h3>' +
        '<div id="impPreview"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn ghost" data-close-modal>إلغاء</button>' +
          '<button type="button" class="btn primary" id="impExecute">' + icon('check') + 'تنفيذ الاستيراد</button>' +
        '</div>'
      );
      var sheetSel = $('#impSheet', body);
      if (sheetSel) sheetSel.addEventListener('change', function () {
        imp.sheetIndex = Number(sheetSel.value);
        loadSheet();
      });
      $all('[data-map-field]', body).forEach(function (sel) {
        sel.addEventListener('change', function () {
          imp.mapping[sel.getAttribute('data-map-field')] = Number(sel.value);
          recomputeRecords();
          renderPreview();
        });
      });
      $('#impDefaultCat', body).addEventListener('change', function (e) {
        imp.defaultCategoryId = e.target.value;
        renderPreview();
      });
      $('#impExecute', body).addEventListener('click', executeImport);
      renderPreview();
    }

    function renderPreview() {
      var box = $('#impPreview', body);
      if (!box) return;
      var nameMapped = imp.mapping.name !== -1;
      var valid = imp.records.filter(function (r) { return r._valid; }).length;
      var invalid = imp.records.length - valid;
      var dupCount = Object.keys(imp.dupByIndex).length;
      var dateWarnings = imp.records.filter(function (r) { return r._dateWarning; }).length;
      var newCats = newCategoriesNeeded();
      var noCategory = imp.records.filter(function (rec, i) {
        var hasCat = imp.type === 'coaches'
          ? splitCategoryCell(rec.category).length > 0
          : !!String(rec.category || '').trim();
        return willSave(rec, i) && !hasCat && !imp.defaultCategoryId &&
          !(imp.dupByIndex[i] && imp.decisions[i] === 'update' && imp.dupByIndex[i].existingId != null);
      }).length;

      var alerts = '';
      if (!nameMapped) alerts += '<div class="alert danger">عمود «الاسم» غير مُطابَق — اختر عمود الاسم من المطابقة بالأعلى قبل الاستيراد.</div>';
      if (newCats.length) {
        alerts += '<div class="alert warn">ستُنشأ <strong>' + newCats.length + ' فئة جديدة</strong> تلقائياً عند الحفظ: ' +
          newCats.map(function (n) { return '«' + esc(n) + '»'; }).join('، ') + '.</div>';
      }
      if (noCategory) {
        alerts += '<div class="alert warn">' + noCategory + ' سجل بلا فئة وبلا فئة افتراضية — سيُتخطى. اختر فئة افتراضية بالأعلى إن أردت استيراده.</div>';
      }
      if (dateWarnings) {
        alerts += '<div class="alert warn">' + dateWarnings + ' سنة ميلاد لم تُفهم وستُحفظ فارغة (اكتب السنة فقط مثل 2010، أو تاريخاً كاملاً dd/mm/yyyy أو yyyy-mm-dd وتُحفظ سنته فقط).</div>';
      }
      var summary = '<div class="alert' + (nameMapped ? ' ok' : '') + '">الإجمالي ' + imp.records.length +
        ' سجل · صالح ' + valid + (invalid ? ' · بلا اسم ' + invalid + ' (يُتخطى)' : '') +
        ' · مكرر ' + dupCount + ' (الافتراضي: تجاوز)</div>';

      var displayCap = 300;
      var headCells = fields().map(function (f) { return '<th>' + esc(f.label) + '</th>'; }).join('') + '<th>الحالة / قرار المكرر</th>';
      var rowsHtml = imp.records.slice(0, displayCap).map(function (rec, i) {
        var dup = imp.dupByIndex[i];
        var cls = !rec._valid ? 'invalid' : dup ? 'dup' : '';
        var cells = fields().map(function (f) {
          var v = f.key === 'birth_year' ? (rec.birth_year ? rec.birth_year : (rec._dateWarning ? 'غير مفهوم' : ''))
            : f.key === 'number' ? (rec.number == null ? '' : rec.number)
            : (rec[f.key] || '');
          return '<td>' + esc(v) + '</td>';
        }).join('');
        var status;
        if (!rec._valid) status = '<span class="chip red">بلا اسم — يُتخطى</span>';
        else if (dup) {
          var why = dup.existingId != null ? 'مكرر مع سجل موجود' : 'مكرر داخل الملف';
          status = '<span class="chip">' + why + '</span><br>' +
            '<select class="input" data-dup-decision="' + i + '" style="margin-top:6px">' +
              '<option value="skip"' + (imp.decisions[i] === 'skip' ? ' selected' : '') + '>تجاوز (لا تستورد)</option>' +
              '<option value="update"' + (imp.decisions[i] === 'update' ? ' selected' : '') + '>تحديث الموجود</option>' +
              '<option value="add"' + (imp.decisions[i] === 'add' ? ' selected' : '') + '>إضافة كجديد</option>' +
            '</select>';
        } else status = '<span class="chip gray">جديد</span>';
        return '<tr class="' + cls + '">' + cells + '<td>' + status + '</td></tr>';
      }).join('');
      var capNote = imp.records.length > displayCap
        ? '<p class="muted small-text">تظهر أول ' + displayCap + ' سجل من ' + imp.records.length +
          ' في المعاينة؛ المكررات بعد ذلك قرارها الافتراضي «تجاوز».</p>' : '';

      box.innerHTML = summary + alerts +
        '<div class="table-wrap"><table class="data-table"><thead><tr>' + headCells + '</tr></thead>' +
        '<tbody>' + rowsHtml + '</tbody></table></div>' + capNote;
      $all('[data-dup-decision]', box).forEach(function (sel) {
        sel.addEventListener('change', function () {
          imp.decisions[Number(sel.getAttribute('data-dup-decision'))] = sel.value;
          renderPreview();
        });
      });
      var execBtn = $('#impExecute', body);
      if (execBtn) execBtn.disabled = !nameMapped || valid === 0;
    }

    /* خطوة 3: التنفيذ والملخص */
    function executeImport() {
      var isPlayer = imp.type === 'players';
      setBody(
        modalHead('جارٍ الاستيراد') +
        '<p id="impProgressText">جارٍ تجهيز الفئات والسجلات…</p>' +
        '<div class="progress"><div id="impProgressBar"></div></div>'
      );
      var bar = $('#impProgressBar', body);
      var text = $('#impProgressText', body);
      var summary = { added: 0, updated: 0, skipped: 0, errors: [] };

      // إنشاء الفئات الجديدة أولاً
      var categoryIdByName = {};
      state.categories.forEach(function (c) { categoryIdByName[normalizeName(c.name)] = c.id; });
      var catErrors = {};
      newCategoriesNeeded().forEach(function (name) {
        var res = callBridge('saveCategory', JSON.stringify({ name: name }));
        if (res.ok) categoryIdByName[normalizeName(name)] = res.id;
        else catErrors[normalizeName(name)] = bridgeError(res, 'تعذّر إنشاء الفئة');
      });
      if (Object.keys(catErrors).length) reloadData();
      else reloadData();

      var existingById = {};
      state[imp.type].forEach(function (p) { existingById[p.id] = p; });
      var createdByName = {}; // normalized name -> {id, payload}
      var total = imp.records.length;
      var index = 0;

      function resolveCategoryIds(rec, basePerson) {
        var names = isPlayer
          ? [String(rec.category || '').trim()].filter(Boolean)
          : splitCategoryCell(rec.category);
        if (names.length) {
          var ids = [];
          for (var i = 0; i < names.length; i++) {
            var key = normalizeName(names[i]);
            if (categoryIdByName[key] == null) {
              return { error: catErrors[key] || 'تعذّر إنشاء فئة «' + names[i] + '»' };
            }
            if (ids.indexOf(categoryIdByName[key]) === -1) ids.push(categoryIdByName[key]);
          }
          return { ids: ids };
        }
        if (basePerson) {
          var baseIds = isPlayer
            ? (basePerson.category_id != null ? [basePerson.category_id] : [])
            : coachCategoryIds(basePerson);
          if (baseIds.length) return { ids: baseIds };
        }
        if (imp.defaultCategoryId) return { ids: [Number(imp.defaultCategoryId)] };
        return { error: 'بلا فئة وبلا فئة افتراضية' };
      }
      function buildPayload(rec, basePerson) {
        var cat = resolveCategoryIds(rec, basePerson);
        if (cat.error) return cat;
        var docs = basePerson && basePerson.docs
          ? basePerson.docs.map(function (d) { return { kind: d.kind, path: d.path }; }) : [];
        if (isPlayer) {
          return {
            payload: {
              name: String(rec.name).trim(),
              number: rec.number != null ? rec.number : (basePerson ? basePerson.number : null),
              birth_year: rec.birth_year != null ? rec.birth_year : (basePerson ? birthYearOf(basePerson) : null),
              category_id: cat.ids[0],
              phone: rec.phone || (basePerson ? basePerson.phone : null),
              guardian_phone: rec.guardian_phone || (basePerson ? basePerson.guardian_phone : null),
              docs: docs
            }
          };
        }
        return {
          payload: {
            name: String(rec.name).trim(),
            category_ids: cat.ids,
            job_title: rec.job_title || (basePerson ? basePerson.job_title : null),
            docs: docs
          }
        };
      }

      function processOne(rec, i) {
        var rowLabel = 'صف ' + (i + 2) + (rec.name ? ' («' + rec.name + '»)' : '');
        if (!rec._valid) { summary.skipped++; return; }
        var dup = imp.dupByIndex[i];
        var decision = dup ? (imp.decisions[i] || 'skip') : 'add';
        if (decision === 'skip') { summary.skipped++; return; }

        var basePerson = null, updateId = null;
        if (decision === 'update' && dup) {
          if (dup.existingId != null && existingById[dup.existingId]) {
            basePerson = existingById[dup.existingId];
            updateId = dup.existingId;
          } else {
            var created = createdByName[normalizeName(rec.name)];
            if (created) { basePerson = created.payload; updateId = created.id; }
          }
        }
        var built = buildPayload(rec, basePerson);
        if (built.error) {
          if (built.error.indexOf('بلا فئة') !== -1) summary.skipped++;
          else summary.errors.push(rowLabel + ': ' + built.error);
          return;
        }
        var payload = built.payload;
        if (updateId != null) payload.id = updateId;
        // الاستثناء الوحيد من منع التكرار: قرار صريح في معاينة
        // الاستيراد «إضافة كجديد» لسجل مكرر.
        if (dup && decision === 'add') payload.allow_duplicate = true;
        var res = callBridge(isPlayer ? 'savePlayer' : 'saveCoach', JSON.stringify(payload));
        if (!res.ok) {
          summary.errors.push(rowLabel + ': ' + bridgeError(res, 'تعذّر الحفظ'));
          return;
        }
        if (updateId != null) summary.updated++;
        else summary.added++;
        var key = normalizeName(rec.name);
        if (!createdByName[key] || updateId != null) {
          createdByName[key] = { id: res.id != null ? res.id : updateId, payload: payload };
        }
      }

      function chunk() {
        var end = Math.min(total, index + 25);
        for (; index < end; index++) processOne(imp.records[index], index);
        var pct = total ? Math.round((index / total) * 100) : 100;
        if (bar) bar.style.width = pct + '%';
        if (text) text.textContent = 'تمت معالجة ' + index + ' من ' + total + ' سجل…';
        if (index < total) { setTimeout(chunk, 0); return; }
        finish();
      }
      function finish() {
        reloadData();
        renderMain();
        var errorList = summary.errors.length
          ? '<h3 class="section-title">الأخطاء (' + summary.errors.length + ')</h3>' +
            '<div class="alert danger" style="max-height:30dvh;overflow:auto">' +
            summary.errors.map(function (e) { return esc(e); }).join('<br>') + '</div>'
          : '';
        setBody(
          modalHead('ملخص الاستيراد') +
          '<div class="stats-grid">' +
            '<div class="stat-card"><span class="stat-num">' + summary.added + '</span><span class="stat-label">أُضيف جديداً</span></div>' +
            '<div class="stat-card"><span class="stat-num">' + summary.updated + '</span><span class="stat-label">حُدّث موجوداً</span></div>' +
            '<div class="stat-card"><span class="stat-num">' + summary.skipped + '</span><span class="stat-label">تُجاوز</span></div>' +
            '<div class="stat-card"><span class="stat-num">' + summary.errors.length + '</span><span class="stat-label">أخطاء</span></div>' +
          '</div>' + errorList +
          '<div class="modal-actions">' +
            '<button type="button" class="btn ghost" data-close-modal>إغلاق</button>' +
            '<button type="button" class="btn primary" id="impGoList">عرض ' + (isPlayer ? 'اللاعبين' : 'المدربين') + '</button>' +
          '</div>'
        );
        $('#impGoList', body).addEventListener('click', function () {
          closeModal(overlay);
          goSection(imp.type);
        });
        toast('اكتمل الاستيراد: أُضيف ' + summary.added + '، حُدّث ' + summary.updated + '، تُجاوز ' + summary.skipped +
          (summary.errors.length ? '، أخطاء ' + summary.errors.length : ''), summary.errors.length ? 'error' : 'ok');
      }
      setTimeout(chunk, 30);
    }

    stepPick();
  }

  /* ================= شاشة PIN والقفل ================= */
  var pinMode = 'enter'; // enter | create1 | create2
  var pinBuffer = '';
  var pinFirst = '';

  function showLock() {
    state.unlocked = false;
    pinBuffer = ''; pinFirst = '';
    pinMode = state.hasPin ? 'enter' : 'create1';
    $('#app').hidden = true;
    var lock = $('#lockScreen');
    lock.hidden = false;
    lock.innerHTML =
      '<div class="lock-card">' +
        '<img class="lock-logo" src="' + (window.__ALNMOOR_LOGO || 'logo.png') + '" alt="شعار فريق النمور">' +
        '<h1 class="lock-title">فريق النمور الرياضي</h1>' +
        '<div class="lock-sub" dir="ltr">ALNMOOR</div>' +
        '<p class="lock-step" id="pinStep"></p>' +
        '<p class="lock-hint" id="pinHint"></p>' +
        '<div class="pin-dots" id="pinDots" aria-label="رمز PIN المدخل"></div>' +
        '<p class="pin-error" id="pinError" role="alert"></p>' +
        '<div class="keypad" id="keypad">' +
          [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (n) {
            return '<button type="button" class="key" data-key="' + n + '">' + n + '</button>';
          }).join('') +
          '<button type="button" class="key util" data-key="clear">مسح</button>' +
          '<button type="button" class="key" data-key="0">0</button>' +
          '<button type="button" class="key util" data-key="back" aria-label="حذف آخر رقم">⌫</button>' +
        '</div>' +
        '<div class="lock-actions">' +
          '<button type="button" class="btn primary block" id="pinConfirm"></button>' +
        '</div>' +
        '<div class="lock-warn" id="pinWarn">تنبيه: لا توجد أي طريقة لاسترجاع رمز PIN إذا نسيته. احفظه في مكان آمن.</div>' +
      '</div>';
    $all('#keypad .key', lock).forEach(function (btn) {
      btn.addEventListener('click', function () { pinKey(btn.getAttribute('data-key')); });
    });
    $('#pinConfirm', lock).addEventListener('click', pinSubmit);
    renderPin();
  }
  function renderPin(error) {
    var step = $('#pinStep'), hint = $('#pinHint'), dots = $('#pinDots'),
        err = $('#pinError'), confirm = $('#pinConfirm'), warn = $('#pinWarn');
    if (!step) return;
    if (pinMode === 'create1') {
      step.textContent = 'إنشاء رمز PIN جديد';
      hint.textContent = 'أول تشغيل: اختر رمزاً من 4 إلى 6 أرقام لحماية بيانات الفريق على هذا الجهاز.';
      confirm.textContent = 'التالي';
      warn.style.display = '';
    } else if (pinMode === 'create2') {
      step.textContent = 'تأكيد رمز PIN';
      hint.textContent = 'أعد إدخال الرمز نفسه للتأكيد.';
      confirm.textContent = 'إنشاء الرمز والدخول';
      warn.style.display = '';
    } else {
      step.textContent = 'أدخل رمز PIN';
      hint.textContent = 'البيانات محمية — أدخل رمزك للدخول.';
      confirm.textContent = 'دخول';
      warn.style.display = 'none';
    }
    var total = Math.max(4, pinBuffer.length);
    var dotsHtml = '';
    for (var i = 0; i < total; i++) {
      dotsHtml += '<span class="pin-dot' + (i < pinBuffer.length ? ' filled' : '') + '"></span>';
    }
    dots.innerHTML = dotsHtml;
    err.textContent = error || '';
    confirm.disabled = pinBuffer.length < 4;
  }
  function pinKey(key) {
    if (key === 'clear') pinBuffer = '';
    else if (key === 'back') pinBuffer = pinBuffer.slice(0, -1);
    else if (/^\d$/.test(key) && pinBuffer.length < 6) pinBuffer += key;
    renderPin();
  }
  function pinFail(message) {
    pinBuffer = '';
    renderPin(message);
    var card = $('.lock-card');
    if (card) {
      card.classList.remove('shake');
      void card.offsetWidth;
      card.classList.add('shake');
    }
    if (navigator.vibrate) { try { navigator.vibrate(120); } catch (e) { /* اهتزاز */ } }
  }
  function pinSubmit() {
    if (pinBuffer.length < 4) return;
    if (pinMode === 'create1') {
      pinFirst = pinBuffer;
      pinBuffer = '';
      pinMode = 'create2';
      renderPin();
      return;
    }
    if (pinMode === 'create2') {
      if (pinBuffer !== pinFirst) {
        pinFirst = '';
        pinMode = 'create1';
        pinFail('الرمزان غير متطابقين — ابدأ إنشاء الرمز من جديد');
        return;
      }
      callBridgeAsync('setPin', pinBuffer).then(function (created) {
        if (!created.ok) { pinFail(bridgeError(created, 'تعذّر إنشاء رمز PIN')); return; }
        state.hasPin = true;
        pinBuffer = ''; pinFirst = '';
        unlock();
        toast('تم إنشاء رمز PIN — مرحباً بك في تطبيق فريق النمور', 'ok');
      });
      return;
    }
    callBridgeAsync('verifyPin', pinBuffer).then(function (res) {
      if (!res.ok) { pinFail(bridgeError(res, 'رمز PIN غير صحيح')); return; }
      pinBuffer = '';
      unlock();
    });
  }
  function unlock() {
    state.unlocked = true;
    state.section = 'home';
    $('#lockScreen').hidden = true;
    $('#lockScreen').innerHTML = '';
    $('#app').hidden = false;
    reloadData();
    renderNav();
    renderMain();
  }
  function lockApp() {
    // مسح العرض والبيانات من الذاكرة والواجهة قبل طلب PIN
    closeViewer();
    closeAllModals();
    state.categories = []; state.players = []; state.coaches = [];
    state.selected.players.clear(); state.selected.coaches.clear();
    state.selectMode.players = false; state.selectMode.coaches = false;
    state.homeQuery = ''; state.playerQuery = ''; state.coachQuery = '';
    restoreFileName = null;
    $('#main').innerHTML = '';
    $('#toastRoot').innerHTML = '';
    showLock();
  }
  window.__lockApp = function () {
    if (state.unlocked) lockApp();
    else if ($('#lockScreen').hidden) showLock();
  };
  window.__onBack = function () {
    if (viewerOpen) { closeViewer(); return; }
    if (modalStack.length) { closeModal(); return; }
    if (!state.unlocked) { callBridge('closeApp'); return; }
    if ((state.section === 'players' || state.section === 'coaches') && state.selectMode[state.section]) {
      state.selectMode[state.section] = false;
      state.selected[state.section].clear();
      renderMain();
      return;
    }
    if (state.section !== 'home') { goSection('home'); return; }
    lockApp();
  };

  /* ================= الإقلاع ================= */
  function init() {
    var appState = callBridge('getAppState');
    if (appState.ok) {
      state.hasPin = !!appState.hasPin;
      applyTheme(appState.theme || 'light', false);
    } else {
      applyTheme('light', false);
    }
    $('#lockBtn').innerHTML = icon('lock');
    $('#themeToggle').addEventListener('click', function () {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark', true);
      if (state.unlocked && state.section === 'data') renderMain();
    });
    $('#lockBtn').addEventListener('click', function () { lockApp(); });
    document.addEventListener('keydown', function (e) {
      if (!state.unlocked) {
        if (/^\d$/.test(e.key)) pinKey(e.key);
        else if (e.key === 'Backspace') pinKey('back');
        else if (e.key === 'Enter') pinSubmit();
        else if (e.key === 'Escape') pinKey('clear');
        return;
      }
      if (e.key === 'Escape') {
        if (viewerOpen) closeViewer();
        else if (modalStack.length) closeModal();
      }
    });
    showLock();
  }

  /* تصدير للاختبار فقط — دون أثر على الاستخدام */
  window.__test = {
    normalizeName: normalizeName,
    parseCsv: parseCsv,
    buildCsv: buildCsv,
    guessMapping: guessMapping,
    findDuplicates: findDuplicates,
    findDuplicatePerson: findDuplicatePerson,
    duplicatePersonMessage: duplicatePersonMessage,
    toIsoDate: toIsoDate,
    parseBirthYear: parseBirthYear,
    validateBirthYearInput: validateBirthYearInput,
    birthYearOf: birthYearOf,
    coachCategoryIds: coachCategoryIds,
    coachCategoryLabel: coachCategoryLabel,
    coachInCategory: coachInCategory,
    coachesInCategoryCount: coachesInCategoryCount,
    splitCategoryCell: splitCategoryCell,
    resolveExportScope: resolveExportScope,
    buildPdfHtml: buildPdfHtml,
    exportRows: exportRows,
    filteredPeople: filteredPeople,
    setStateForTest: function (patch) { Object.assign(state, patch || {}); }
  };

  function boot() {
    Promise.resolve(window.__pwaReady).then(init, init);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
