/* فريق النمور الرياضي | ALNMOOR — PWA bridge (web version).
   Implements the same window.AndroidBridge interface the shared UI
   (app.js) uses on Android/iOS, backed by IndexedDB on this device
   only. No server, no sync, no network calls for user data.
   The encrypted backup uses the exact ALNMOOR1 format of the native
   apps so data moves between tablet, iPhone and web by file. */
(function (global) {
  'use strict';

  var PIN_ITERATIONS = 120000;
  var BACKUP_ITERATIONS = 200000;
  var BACKUP_MAGIC = 'ALNMOOR1';
  var BACKUP_VERSION = 1;

  /* ---------- small utilities ---------- */
  function ok(extra) {
    var o = { ok: true };
    if (extra) for (var k in extra) o[k] = extra[k];
    return JSON.stringify(o);
  }
  function fail(error, extra) {
    var o = { ok: false, error: error };
    if (extra) for (var k in extra) o[k] = extra[k];
    return JSON.stringify(o);
  }
  function nowIso() { return new Date().toISOString().replace(/\.\d+Z$/, 'Z'); }
  function basename(p) {
    return String(p == null ? '' : p).split(/[\\/]/).pop();
  }
  function isBasename(p) {
    return !!p && p === basename(p) && p !== '.' && p !== '..' &&
      p.indexOf('\0') === -1;
  }
  /* Same Arabic normalisation as the UI and the native bridges. */
  function normalizeName(s) {
    return String(s == null ? '' : s)
      .replace(/[ً-ٰٟـۖ-ۭ]/g, '')
      .replace(/[إأآٱ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }
  function utf8(str) { return new TextEncoder().encode(String(str)); }
  function bytesToB64(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }
  function b64ToBytes(b64) {
    var bin = atob(String(b64 || ''));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function concatBytes(parts) {
    var total = 0, i;
    for (i = 0; i < parts.length; i++) total += parts[i].length;
    var out = new Uint8Array(total), off = 0;
    for (i = 0; i < parts.length; i++) { out.set(parts[i], off); off += parts[i].length; }
    return out;
  }
  function timingSafeEqual(a, b) {
    if (a.length !== b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
  }
  function mimeForName(name) {
    var ext = String(name).split('.').pop().toLowerCase();
    return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
      gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
      heif: 'image/heif' }[ext] || 'application/octet-stream';
  }
  function extForMime(mime) {
    return { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif',
      'image/webp': 'webp', 'image/heic': 'heic',
      'image/heif': 'heif' }[mime] || 'bin';
  }

  /* ---------- crypto (WebCrypto) ---------- */
  function subtle() {
    var c = global.crypto;
    if (!c || !c.subtle) {
      throw new Error('المتصفح لا يدعم التشفير المطلوب — افتح التطبيق عبر HTTPS');
    }
    return c.subtle;
  }
  function randomBytes(n) {
    var b = new Uint8Array(n);
    global.crypto.getRandomValues(b);
    return b;
  }
  function pbkdf2(secret, salt, iterations) {
    return subtle().importKey('raw', utf8(secret), 'PBKDF2', false,
      ['deriveBits']).then(function (key) {
      return subtle().deriveBits(
        { name: 'PBKDF2', salt: salt, iterations: iterations, hash: 'SHA-256' },
        key, 256);
    }).then(function (bits) { return new Uint8Array(bits); });
  }
  function sha256Hex(bytes) {
    return subtle().digest('SHA-256', bytes).then(function (digest) {
      return Array.prototype.map.call(new Uint8Array(digest), function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('');
    });
  }
  function aesGcmEncrypt(keyBytes, iv, plain) {
    return subtle().importKey('raw', keyBytes, 'AES-GCM', false,
      ['encrypt']).then(function (key) {
      return subtle().encrypt({ name: 'AES-GCM', iv: iv, tagLength: 128 },
        key, plain);
    }).then(function (ct) { return new Uint8Array(ct); });
  }
  function aesGcmDecrypt(keyBytes, iv, cipher) {
    return subtle().importKey('raw', keyBytes, 'AES-GCM', false,
      ['decrypt']).then(function (key) {
      return subtle().decrypt({ name: 'AES-GCM', iv: iv, tagLength: 128 },
        key, cipher);
    }).then(function (pt) { return new Uint8Array(pt); });
  }

  /* ---------- ZIP (store writer, store+deflate reader) ---------- */
  var CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Int32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        CRC_TABLE[n] = c;
      }
    }
    var crc = -1;
    for (var i = 0; i < bytes.length; i++) {
      crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xFF];
    }
    return (crc ^ -1) >>> 0;
  }
  function zipWrite(entries) { // [{name, bytes}] stored, UTF-8 names
    var chunks = [], central = [], offset = 0;
    var now = new Date();
    var dosTime = ((now.getHours() & 31) << 11) |
      ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
    var dosDate = (((now.getFullYear() - 1980) & 127) << 9) |
      (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
    entries.forEach(function (e) {
      var nameBytes = utf8(e.name);
      var crc = crc32(e.bytes);
      var local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // UTF-8 filename flag
      local.setUint16(8, 0, true);      // store
      local.setUint16(10, dosTime, true);
      local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, e.bytes.length, true);
      local.setUint32(22, e.bytes.length, true);
      local.setUint16(26, nameBytes.length, true);
      local.setUint16(28, 0, true);
      chunks.push(new Uint8Array(local.buffer), nameBytes, e.bytes);

      var cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true);
      cen.setUint16(4, 20, true);
      cen.setUint16(6, 20, true);
      cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, 0, true);
      cen.setUint16(12, dosTime, true);
      cen.setUint16(14, dosDate, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, e.bytes.length, true);
      cen.setUint32(24, e.bytes.length, true);
      cen.setUint16(28, nameBytes.length, true);
      cen.setUint32(42, offset, true);
      central.push(new Uint8Array(cen.buffer), nameBytes);
      offset += 30 + nameBytes.length + e.bytes.length;
    });
    var centralSize = central.reduce(function (s, c) { return s + c.length; }, 0);
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    return concatBytes(chunks.concat(central, [new Uint8Array(end.buffer)]));
  }
  function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') {
      return Promise.reject(new Error('المتصفح لا يدعم فك ضغط النسخة الاحتياطية'));
    }
    var stream = new Blob([bytes]).stream()
      .pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(stream).arrayBuffer()
      .then(function (buf) { return new Uint8Array(buf); });
  }
  function zipRead(bytes) { // -> Promise<{name: Uint8Array}>
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var eocd = -1;
    for (var i = bytes.length - 22; i >= 0 && i >= bytes.length - 22 - 65536; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return Promise.reject(new Error('ملف ZIP غير صالح'));
    var count = view.getUint16(eocd + 10, true);
    var pos = view.getUint32(eocd + 16, true);
    var jobs = [];
    var total = 0;
    for (var n = 0; n < count; n++) {
      if (pos + 46 > bytes.length ||
          view.getUint32(pos, true) !== 0x02014b50) {
        return Promise.reject(new Error('ملف ZIP تالف'));
      }
      var method = view.getUint16(pos + 10, true);
      var crc = view.getUint32(pos + 16, true);
      var compSize = view.getUint32(pos + 20, true);
      var size = view.getUint32(pos + 24, true);
      var nameLen = view.getUint16(pos + 28, true);
      var extraLen = view.getUint16(pos + 30, true);
      var commentLen = view.getUint16(pos + 32, true);
      var localOff = view.getUint32(pos + 42, true);
      var name = new TextDecoder('utf-8')
        .decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      total += size;
      if (total > 512 * 1024 * 1024) {
        return Promise.reject(new Error('النسخة الاحتياطية أكبر من الحد المسموح'));
      }
      (function (name, method, crc, compSize, size, localOff) {
        jobs.push(Promise.resolve().then(function () {
          if (localOff + 30 > bytes.length ||
              view.getUint32(localOff, true) !== 0x04034b50) {
            throw new Error('ملف ZIP تالف');
          }
          var lName = view.getUint16(localOff + 26, true);
          var lExtra = view.getUint16(localOff + 28, true);
          var start = localOff + 30 + lName + lExtra;
          var comp = bytes.subarray(start, start + compSize);
          var plain = method === 0 ? Promise.resolve(comp.slice())
            : method === 8 ? inflateRaw(comp)
            : Promise.reject(new Error('طريقة ضغط غير مدعومة في النسخة الاحتياطية'));
          return plain.then(function (data) {
            if (data.length !== size || crc32(data) !== crc) {
              throw new Error('ملف النسخة الاحتياطية تالف');
            }
            return { name: name, bytes: data };
          });
        }));
      })(name, method, crc, compSize, size, localOff);
      pos += 46 + nameLen + extraLen + commentLen;
    }
    return Promise.all(jobs).then(function (list) {
      var out = {};
      list.forEach(function (e) { out[e.name] = e.bytes; });
      return out;
    });
  }

  /* ---------- SQLite (sql.js, lazily initialised) ---------- */
  var sqlPromise = null;
  function loadSql() {
    if (sqlPromise) return sqlPromise;
    if (global.__SQL_FOR_TEST) { sqlPromise = Promise.resolve(global.__SQL_FOR_TEST); return sqlPromise; }
    if (typeof global.initSqlJs !== 'function' || !global.__SQL_WASM_B64) {
      return Promise.reject(new Error('مكتبة قاعدة البيانات غير محمّلة'));
    }
    var wasm = b64ToBytes(global.__SQL_WASM_B64);
    sqlPromise = global.initSqlJs({ wasmBinary: wasm.buffer });
    return sqlPromise;
  }
  var SCHEMA = [
    'CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
      'name TEXT UNIQUE NOT NULL, sort_order INTEGER)',
    'CREATE TABLE coaches (id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
      'name TEXT NOT NULL, name_norm TEXT, job_title TEXT, ' +
      'created_at TEXT, updated_at TEXT)',
    'CREATE TABLE coach_categories (coach_id INTEGER NOT NULL ' +
      'REFERENCES coaches(id) ON DELETE CASCADE, category_id INTEGER ' +
      'NOT NULL REFERENCES categories(id), ' +
      'PRIMARY KEY (coach_id, category_id))',
    'CREATE TABLE players (id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
      'name TEXT NOT NULL, name_norm TEXT, number TEXT, ' +
      'birth_year INTEGER, category_id INTEGER REFERENCES categories(id), ' +
      'phone TEXT, guardian_phone TEXT, created_at TEXT, updated_at TEXT)',
    'CREATE TABLE documents (id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
      'owner_type TEXT NOT NULL, owner_id INTEGER NOT NULL, kind TEXT, ' +
      'file_path TEXT NOT NULL, mime TEXT, size INTEGER, sha256 TEXT, ' +
      'created_at TEXT)',
    'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)',
    'CREATE INDEX idx_players_name_norm ON players(name_norm)',
    'CREATE INDEX idx_coaches_name_norm ON coaches(name_norm)',
    'CREATE INDEX idx_players_number ON players(number)',
    'CREATE INDEX idx_players_category ON players(category_id)',
    'CREATE INDEX idx_coach_categories_category ON coach_categories(category_id)',
    'CREATE INDEX idx_documents_owner ON documents(owner_type, owner_id)'
  ];
  function queryAll(db, sql, params) {
    var stmt = db.prepare(sql);
    try {
      if (params) stmt.bind(params);
      var rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally { stmt.free(); }
  }
  function tableColumns(db, table) {
    return queryAll(db, 'PRAGMA table_info(' + table + ')')
      .map(function (r) { return r.name; });
  }

  /* ---------- core store + bridge ---------- */
  function emptyStore() {
    return {
      theme: 'light', pin_salt: null, pin_hash: null,
      pin_iterations: null, categories: [], players: [], coaches: [],
      nextId: 1, nextDocId: 1
    };
  }

  function createBridge(env) {
    // env: {store, files:Map(name->file), persist(), download(bytes,name,mime),
    //       pickImage(source), pickImportFile(), pickRestoreFile(),
    //       exportPdf(html, filename)}
    var store = env.store;
    var files = env.files;
    var downloads = {};
    var pendingRestoreBytes = null;

    function persist() { try { env.persist(); } catch (e) { /* surfaced on next save */ } }
    function fileDataUrl(file) {
      if (!file.dataUrl) {
        file.dataUrl = 'data:' + (file.mime || mimeForName(file.name)) +
          ';base64,' + bytesToB64(file.bytes);
      }
      return file.dataUrl;
    }
    function referencedPaths() {
      var set = {};
      store.players.concat(store.coaches).forEach(function (p) {
        (p.docs || []).forEach(function (d) { set[d.path] = true; });
      });
      return set;
    }
    function gcFiles(keepPending) {
      var ref = referencedPaths();
      Array.from(files.keys()).forEach(function (name) {
        if (!ref[name] && !(keepPending && files.get(name).pending)) {
          files.delete(name);
        }
      });
    }
    function categoryName(id) {
      var c = store.categories.find(function (x) { return x.id === id; });
      return c ? c.name : null;
    }
    function duplicateError(list, ownerType, name, selfId) {
      var norm = normalizeName(name);
      if (!norm) return null;
      if (selfId > 0) {
        var self = list.find(function (x) { return x.id === selfId; });
        if (self && normalizeName(self.name) === norm) return null;
      }
      var existing = list.find(function (x) {
        return x.id !== selfId && normalizeName(x.name) === norm;
      });
      if (!existing) return null;
      var isPlayer = ownerType === 'player';
      var msg = (isPlayer ? 'هذا اللاعب مسجل مسبقاً: ' :
        'هذا المدرب مسجل مسبقاً: ') + existing.name;
      if (isPlayer) {
        if (existing.birth_year != null) msg += ' — مواليد ' + existing.birth_year;
        var cn = categoryName(existing.category_id);
        if (cn) msg += ' — فئة ' + cn;
      } else {
        var cats = (existing.category_ids || [])
          .map(categoryName).filter(Boolean);
        if (cats.length) {
          msg += (cats.length > 1 ? ' — فئات ' : ' — فئة ') + cats.join('، ');
        }
        if (existing.job_title) msg += ' — ' + existing.job_title;
      }
      return fail(msg, { duplicate: true, existing_id: existing.id,
        existing_type: ownerType });
    }
    function validPin(pin) { return /^\d{4,6}$/.test(String(pin || '')); }
    function storePin(pin) {
      var salt = randomBytes(16);
      return pbkdf2(String(pin), salt, PIN_ITERATIONS).then(function (hash) {
        store.pin_salt = bytesToB64(salt);
        store.pin_hash = bytesToB64(hash);
        store.pin_iterations = PIN_ITERATIONS;
        persist();
      });
    }
    function checkPin(pin) {
      if (!store.pin_salt || !store.pin_hash) return Promise.resolve(false);
      var iterations = parseInt(store.pin_iterations, 10) || PIN_ITERATIONS;
      return pbkdf2(String(pin), b64ToBytes(store.pin_salt), iterations)
        .then(function (actual) {
          return timingSafeEqual(actual, b64ToBytes(store.pin_hash));
        });
    }

    function savePerson(list, ownerType, input, fields) {
      var name = String(input.name || '').trim();
      if (!name) return fail('الاسم مطلوب');
      var id = parseInt(input.id, 10) || 0;
      if (!input.allow_duplicate) {
        var dup = duplicateError(list, ownerType, name, id);
        if (dup) return dup;
      }
      // Validate documents first.
      var wanted = [];
      var seen = {};
      (input.docs || []).forEach(function (d) {
        if (!d) return;
        var path = basename(String(d.path || '').trim());
        if (!path || seen[path]) return;
        seen[path] = true;
        wanted.push({ kind: String(d.kind || '').trim() || 'photo', path: path });
      });
      for (var i = 0; i < wanted.length; i++) {
        if (!files.has(wanted[i].path)) {
          return fail('أحد ملفات الوثائق غير موجود، أعد إرفاقه');
        }
      }
      var isCoach = ownerType === 'coach';
      var categoryId = null, coachCategoryIds = [];
      if (isCoach) {
        (input.category_ids || []).forEach(function (cid) {
          cid = parseInt(cid, 10) || 0;
          if (cid > 0 && coachCategoryIds.indexOf(cid) === -1) {
            coachCategoryIds.push(cid);
          }
        });
        if (!coachCategoryIds.length && input.category_id != null) {
          var single = parseInt(input.category_id, 10) || 0;
          if (single > 0) coachCategoryIds.push(single);
        }
        if (!coachCategoryIds.length) {
          return fail('اختر فئة واحدة على الأقل للمدرب');
        }
        for (var j = 0; j < coachCategoryIds.length; j++) {
          if (!categoryName(coachCategoryIds[j])) {
            return fail('إحدى الفئات المحددة غير موجودة');
          }
        }
      } else if (input.category_id != null) {
        var cid2 = parseInt(input.category_id, 10) || 0;
        if (cid2 > 0) {
          if (!categoryName(cid2)) return fail('الفئة المحددة غير موجودة');
          categoryId = cid2;
        }
      }
      var item;
      var now = nowIso();
      if (id > 0) {
        item = list.find(function (x) { return x.id === id; });
        if (!item) return fail('السجل غير موجود');
      } else {
        item = { id: store.nextId++, created_at: now, docs: [] };
        list.push(item);
      }
      item.name = name;
      fields.forEach(function (f) { item[f] = input[f]; });
      if (isCoach) item.category_ids = coachCategoryIds;
      else item.category_id = categoryId;
      item.updated_at = now;
      var oldDocs = {};
      (item.docs || []).forEach(function (d) { oldDocs[d.path] = d; });
      item.docs = wanted.map(function (d) {
        var kept = oldDocs[d.path];
        return { id: kept ? kept.id : store.nextDocId++,
          kind: d.kind, path: d.path };
      });
      wanted.forEach(function (d) {
        var f = files.get(d.path);
        if (f) delete f.pending;
      });
      gcFiles(true);
      persist();
      return ok({ id: item.id });
    }
    function deletePerson(list, id, label) {
      var idx = list.findIndex(function (x) { return x.id === id; });
      if (idx === -1) return fail(label + ' غير موجود');
      list.splice(idx, 1);
      gcFiles(true);
      persist();
      return ok();
    }
    function personOut(p, isCoach) {
      var docs = (p.docs || []).map(function (d) {
        var f = files.get(d.path);
        return { id: d.id, kind: d.kind || '', path: d.path,
          url: f ? fileDataUrl(f) : '' };
      });
      if (isCoach) {
        return { id: p.id, name: p.name,
          category_ids: (p.category_ids || []).slice(),
          category_id: (p.category_ids && p.category_ids.length) ?
            p.category_ids[0] : null,
          job_title: p.job_title || '', docs: docs };
      }
      return { id: p.id, name: p.name, number: p.number || '',
        birth_year: p.birth_year == null ? null : p.birth_year,
        category_id: p.category_id == null ? null : p.category_id,
        phone: p.phone || '', guardian_phone: p.guardian_phone || '',
        docs: docs };
    }

    /* ----- backup: build SQLite + ZIP + encrypt (ALNMOOR1) ----- */
    function buildDatabaseBytes() {
      return loadSql().then(function (SQL) {
        var db = new SQL.Database();
        try {
          db.run('PRAGMA page_size = 1024');
          SCHEMA.forEach(function (sql) { db.run(sql); });
          db.run('PRAGMA user_version = 3');
          var stmt;
          stmt = db.prepare('INSERT INTO categories (id, name, sort_order) VALUES (?, ?, ?)');
          store.categories.forEach(function (c) {
            stmt.run([c.id, c.name, c.sort_order || 0]);
          });
          stmt.free();
          stmt = db.prepare('INSERT INTO coaches (id, name, name_norm, job_title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
          store.coaches.forEach(function (c) {
            stmt.run([c.id, c.name, normalizeName(c.name),
              c.job_title || '', c.created_at || null, c.updated_at || null]);
          });
          stmt.free();
          stmt = db.prepare('INSERT OR IGNORE INTO coach_categories (coach_id, category_id) VALUES (?, ?)');
          store.coaches.forEach(function (c) {
            (c.category_ids || []).forEach(function (cid) {
              stmt.run([c.id, cid]);
            });
          });
          stmt.free();
          stmt = db.prepare('INSERT INTO players (id, name, name_norm, number, birth_year, category_id, phone, guardian_phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
          store.players.forEach(function (p) {
            stmt.run([p.id, p.name, normalizeName(p.name), p.number || '',
              p.birth_year == null ? null : p.birth_year,
              p.category_id == null ? null : p.category_id,
              p.phone || '', p.guardian_phone || '',
              p.created_at || null, p.updated_at || null]);
          });
          stmt.free();
          stmt = db.prepare('INSERT INTO documents (id, owner_type, owner_id, kind, file_path, mime, size, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
          [['player', store.players], ['coach', store.coaches]]
            .forEach(function (pair) {
              pair[1].forEach(function (p) {
                (p.docs || []).forEach(function (d) {
                  var f = files.get(d.path);
                  stmt.run([d.id, pair[0], p.id, d.kind || '', d.path,
                    f ? (f.mime || mimeForName(d.path)) : mimeForName(d.path),
                    f ? f.bytes.length : 0,
                    f && f.sha256 ? f.sha256 : '',
                    p.created_at || null]);
                });
              });
            });
          stmt.free();
          stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
          [['theme', store.theme || 'light'],
           ['pin_salt', store.pin_salt], ['pin_hash', store.pin_hash],
           ['pin_iterations', store.pin_iterations == null ? null :
             String(store.pin_iterations)]].forEach(function (pair) {
            if (pair[1] != null) stmt.run(pair);
          });
          stmt.free();
          db.run('VACUUM');
          return db.export();
        } finally { db.close(); }
      });
    }
    function referencedFiles() {
      var ref = referencedPaths();
      return Array.from(files.values()).filter(function (f) {
        return ref[f.name];
      });
    }
    function createBackupBytes(password) {
      if (!password) return Promise.reject(new Error('أدخل كلمة مرور للنسخة الاحتياطية'));
      var docs = referencedFiles();
      // Fill in any missing file hashes first.
      var hashJobs = docs.filter(function (f) { return !f.sha256; })
        .map(function (f) {
          return sha256Hex(f.bytes).then(function (h) { f.sha256 = h; });
        });
      return Promise.all(hashJobs).then(buildDatabaseBytes)
        .then(function (dbBytes) {
          var manifest = {
            app: 'com.alnmoor.sports', format: BACKUP_VERSION,
            created_at: nowIso(), database: 'alnmoor.db', db_version: 3,
            documents: docs.map(function (f) { return f.name; })
          };
          var entries = [{ name: 'alnmoor.db', bytes: dbBytes }];
          docs.forEach(function (f) {
            entries.push({ name: 'documents/' + f.name, bytes: f.bytes });
          });
          entries.push({ name: 'manifest.json',
            bytes: utf8(JSON.stringify(manifest)) });
          var zip = zipWrite(entries);
          var salt = randomBytes(16), iv = randomBytes(12);
          return pbkdf2(String(password), salt, BACKUP_ITERATIONS)
            .then(function (key) { return aesGcmEncrypt(key, iv, zip); })
            .then(function (cipher) {
              return concatBytes([
                utf8(BACKUP_MAGIC),
                new Uint8Array([BACKUP_VERSION, salt.length]), salt,
                new Uint8Array([iv.length]), iv, cipher
              ]);
            });
        });
    }
    function parseBackup(bytes, password) {
      if (!bytes || bytes.length < 8 + 1 + 1 + 1 ||
          new TextDecoder().decode(bytes.subarray(0, 8)) !== BACKUP_MAGIC) {
        return Promise.reject(new Error('هذا الملف ليس نسخة احتياطية صالحة للتطبيق'));
      }
      var pos = 8;
      var version = bytes[pos++];
      if (version !== BACKUP_VERSION) {
        return Promise.reject(new Error('إصدار النسخة الاحتياطية غير مدعوم'));
      }
      var saltLen = bytes[pos++];
      if (saltLen < 8 || saltLen > 64 || pos + saltLen >= bytes.length) {
        return Promise.reject(new Error('ملف النسخة الاحتياطية تالف'));
      }
      var salt = bytes.subarray(pos, pos + saltLen); pos += saltLen;
      var ivLen = bytes[pos++];
      if (ivLen < 8 || ivLen > 32 || pos + ivLen >= bytes.length) {
        return Promise.reject(new Error('ملف النسخة الاحتياطية تالف'));
      }
      var iv = bytes.subarray(pos, pos + ivLen); pos += ivLen;
      var cipher = bytes.subarray(pos);
      return pbkdf2(String(password), salt, BACKUP_ITERATIONS)
        .then(function (key) { return aesGcmDecrypt(key, iv, cipher); })
        .catch(function () {
          throw new Error('كلمة المرور غير صحيحة أو ملف النسخة الاحتياطية تالف');
        })
        .then(zipRead);
    }
    function storeFromDatabase(dbBytes, zipEntries) {
      return loadSql().then(function (SQL) {
        var db;
        try { db = new SQL.Database(dbBytes); }
        catch (e) { throw new Error('قاعدة بيانات النسخة الاحتياطية غير صالحة'); }
        try {
          var integrity = queryAll(db, 'PRAGMA integrity_check');
          if (!integrity.length ||
              String(Object.values(integrity[0])[0]).toLowerCase() !== 'ok') {
            throw new Error('قاعدة بيانات النسخة الاحتياطية تالفة');
          }
          var tables = queryAll(db,
            "SELECT name FROM sqlite_master WHERE type='table'")
            .map(function (r) { return r.name; });
          ['categories', 'coaches', 'players', 'documents', 'settings']
            .forEach(function (t) {
              if (tables.indexOf(t) === -1) {
                throw new Error('قاعدة بيانات النسخة الاحتياطية ناقصة');
              }
            });
          var versionRows = queryAll(db, 'PRAGMA user_version');
          var dbVersion = versionRows.length ?
            parseInt(Object.values(versionRows[0])[0], 10) || 0 : 0;
          if (dbVersion > 3) {
            throw new Error('النسخة الاحتياطية من إصدار أحدث من التطبيق');
          }
          var coachCols = tableColumns(db, 'coaches');
          var playerCols = tableColumns(db, 'players');
          var categories = queryAll(db,
            'SELECT id, name, sort_order FROM categories ' +
            'ORDER BY sort_order ASC, name ASC').map(function (r) {
            return { id: r.id, name: r.name, sort_order: r.sort_order || 0 };
          });
          var catIds = {};
          categories.forEach(function (c) { catIds[c.id] = true; });

          var coachCats = {};
          if (tables.indexOf('coach_categories') !== -1) {
            queryAll(db, 'SELECT coach_id, category_id FROM coach_categories')
              .forEach(function (r) {
                if (!catIds[r.category_id]) return;
                (coachCats[r.coach_id] = coachCats[r.coach_id] || [])
                  .push(r.category_id);
              });
          }
          var coaches = queryAll(db, 'SELECT * FROM coaches').map(function (r) {
            var cats = coachCats[r.id] || [];
            if (!cats.length && coachCols.indexOf('category_id') !== -1 &&
                r.category_id != null && catIds[r.category_id]) {
              cats = [r.category_id]; // v1 single-category migration
            }
            return { id: r.id, name: r.name, job_title: r.job_title || '',
              category_ids: cats, created_at: r.created_at || null,
              updated_at: r.updated_at || null, docs: [] };
          });
          function birthYearOf(r) {
            if (playerCols.indexOf('birth_year') !== -1 &&
                r.birth_year != null) {
              var y = parseInt(r.birth_year, 10);
              return isNaN(y) ? null : y;
            }
            var raw = String(r.birth_date || '').trim();
            var m = raw.match(/^(\d{4})/) ||
              raw.match(/^\d{2}\/\d{2}\/(\d{4})/);
            if (!m) return null;
            var year = parseInt(m[1], 10);
            return year >= 1950 && year <= new Date().getFullYear() ?
              year : null;
          }
          var players = queryAll(db, 'SELECT * FROM players').map(function (r) {
            return { id: r.id, name: r.name,
              number: r.number == null ? '' : String(r.number),
              birth_year: birthYearOf(r),
              category_id: r.category_id != null && catIds[r.category_id] ?
                r.category_id : null,
              phone: r.phone || '', guardian_phone: r.guardian_phone || '',
              created_at: r.created_at || null,
              updated_at: r.updated_at || null, docs: [] };
          });
          var byKey = {};
          players.forEach(function (p) { byKey['player:' + p.id] = p; });
          coaches.forEach(function (c) { byKey['coach:' + c.id] = c; });
          var newFiles = new Map();
          var maxDocId = 0;
          queryAll(db, 'SELECT * FROM documents ORDER BY id ASC')
            .forEach(function (r) {
              var owner = byKey[r.owner_type + ':' + r.owner_id];
              var path = basename(r.file_path || '');
              if (!owner || !isBasename(path)) return;
              var bytes = zipEntries['documents/' + path];
              if (!bytes) return; // missing file: drop the dangling row
              if (!newFiles.has(path)) {
                newFiles.set(path, { name: path,
                  mime: r.mime || mimeForName(path), bytes: bytes,
                  sha256: r.sha256 || '', size: bytes.length });
              }
              owner.docs.push({ id: r.id, kind: r.kind || '', path: path });
              if (r.id > maxDocId) maxDocId = r.id;
            });
          var settings = {};
          queryAll(db, 'SELECT key, value FROM settings').forEach(function (r) {
            settings[r.key] = r.value;
          });
          var maxId = 0;
          categories.concat(players, coaches).forEach(function (x) {
            if (x.id > maxId) maxId = x.id;
          });
          return {
            store: {
              theme: settings.theme || 'light',
              pin_salt: settings.pin_salt || null,
              pin_hash: settings.pin_hash || null,
              pin_iterations: settings.pin_iterations ?
                parseInt(settings.pin_iterations, 10) : null,
              categories: categories, players: players, coaches: coaches,
              nextId: maxId + 1, nextDocId: maxDocId + 1
            },
            files: newFiles
          };
        } finally { db.close(); }
      });
    }
    function restoreFromBytes(bytes, password) {
      return parseBackup(bytes, password).then(function (entries) {
        if (!entries['alnmoor.db']) {
          throw new Error('النسخة الاحتياطية لا تحتوي قاعدة البيانات');
        }
        return storeFromDatabase(entries['alnmoor.db'], entries);
      }).then(function (restored) {
        // Preserve the current PIN and theme, like the native apps.
        var keep = { theme: store.theme, pin_salt: store.pin_salt,
          pin_hash: store.pin_hash, pin_iterations: store.pin_iterations };
        Object.keys(store).forEach(function (k) { delete store[k]; });
        Object.assign(store, restored.store, keep);
        files.clear();
        restored.files.forEach(function (f, name) { files.set(name, f); });
        persist();
      });
    }

    var bridge = {
      getAppState: function () {
        return ok({ hasPin: !!store.pin_hash, theme: store.theme || 'light' });
      },
      setTheme: function (theme) {
        if (['light', 'dark', 'system'].indexOf(theme) === -1) {
          return fail('مظهر غير صالح');
        }
        store.theme = theme; persist(); return ok();
      },
      setPin: function (pin) {
        if (!validPin(pin)) return Promise.resolve(fail('رمز PIN يجب أن يكون من 4 إلى 6 أرقام'));
        if (store.pin_hash) return Promise.resolve(fail('رمز PIN موجود مسبقاً'));
        return storePin(pin).then(function () { return ok(); })
          .catch(function () { return fail('تعذّر إنشاء رمز PIN'); });
      },
      verifyPin: function (pin) {
        if (!store.pin_hash) return Promise.resolve(fail('لم يُنشأ رمز PIN بعد'));
        return checkPin(pin).then(function (good) {
          return good ? ok() : fail('رمز PIN غير صحيح');
        }).catch(function () { return fail('تعذّر التحقق من رمز PIN'); });
      },
      changePin: function (oldPin, newPin) {
        if (!validPin(newPin)) {
          return Promise.resolve(fail('رمز PIN يجب أن يكون من 4 إلى 6 أرقام'));
        }
        return checkPin(oldPin).then(function (good) {
          if (!good) return fail('رمز PIN الحالي غير صحيح');
          return storePin(newPin).then(function () { return ok(); });
        }).catch(function () { return fail('تعذّر تغيير رمز PIN'); });
      },
      listData: function () {
        return ok({
          categories: store.categories.slice()
            .sort(function (a, b) {
              return (a.sort_order || 0) - (b.sort_order || 0) ||
                String(a.name).localeCompare(String(b.name), 'ar');
            })
            .map(function (c) {
              return { id: c.id, name: c.name, sort_order: c.sort_order || 0 };
            }),
          players: store.players.map(function (p) { return personOut(p, false); }),
          coaches: store.coaches.map(function (c) { return personOut(c, true); })
        });
      },
      saveCategory: function (json) {
        var input;
        try { input = JSON.parse(json || '{}'); } catch (e) { return fail('بيانات غير صالحة'); }
        var name = String(input.name || '').trim();
        if (!name) return fail('اسم الفئة مطلوب');
        var id = parseInt(input.id, 10) || 0;
        var dup = store.categories.some(function (c) {
          return c.id !== id && normalizeName(c.name) === normalizeName(name);
        });
        if (dup) return fail('توجد فئة بهذا الاسم مسبقاً');
        if (id > 0) {
          var cat = store.categories.find(function (c) { return c.id === id; });
          if (!cat) return fail('الفئة غير موجودة');
          cat.name = name;
        } else {
          var maxSort = store.categories.reduce(function (m, c) {
            return Math.max(m, c.sort_order || 0);
          }, 0);
          cat = { id: store.nextId++, name: name, sort_order: maxSort + 1 };
          store.categories.push(cat);
        }
        persist();
        return ok({ id: cat.id });
      },
      deleteCategory: function (id) {
        id = parseInt(id, 10) || 0;
        var players = store.players.filter(function (p) {
          return p.category_id === id;
        }).length;
        var coaches = store.coaches.filter(function (c) {
          return (c.category_ids || []).indexOf(id) !== -1;
        }).length;
        if (players > 0 || coaches > 0) {
          return fail('لا يمكن حذف الفئة لأنها تحتوي على ' + players +
            ' لاعب و' + coaches + ' مدرب. انقلهم إلى فئة أخرى أولاً');
        }
        var idx = store.categories.findIndex(function (c) { return c.id === id; });
        if (idx === -1) return fail('الفئة غير موجودة');
        store.categories.splice(idx, 1);
        persist();
        return ok();
      },
      savePlayer: function (json) {
        var input;
        try { input = JSON.parse(json || '{}'); } catch (e) { return fail('بيانات غير صالحة'); }
        var yearIn = input.birth_year;
        if (yearIn == null && input.birth_date != null) {
          var legacy = String(input.birth_date).trim();
          yearIn = legacy.length >= 4 ? legacy.substring(0, 4) : legacy;
        }
        var birthYear = null;
        if (yearIn != null && String(yearIn).trim() !== '') {
          if (!/^\d+$/.test(String(yearIn).trim())) {
            return fail('سنة الميلاد يجب أن تكون سنة من 4 أرقام، مثال: 2010');
          }
          birthYear = parseInt(yearIn, 10);
          var currentYear = new Date().getFullYear();
          if (birthYear < 1950 || birthYear > currentYear) {
            return fail('سنة الميلاد يجب أن تكون بين 1950 و' + currentYear);
          }
        }
        input.number = input.number == null ? '' : String(input.number).trim();
        input.birth_year = birthYear;
        input.phone = String(input.phone || '').trim();
        input.guardian_phone = String(input.guardian_phone || '').trim();
        return savePerson(store.players, 'player', input,
          ['number', 'birth_year', 'phone', 'guardian_phone']);
      },
      saveCoach: function (json) {
        var input;
        try { input = JSON.parse(json || '{}'); } catch (e) { return fail('بيانات غير صالحة'); }
        input.job_title = String(input.job_title || '').trim();
        return savePerson(store.coaches, 'coach', input, ['job_title']);
      },
      deletePlayer: function (id) {
        return deletePerson(store.players, parseInt(id, 10) || 0, 'اللاعب');
      },
      deleteCoach: function (id) {
        return deletePerson(store.coaches, parseInt(id, 10) || 0, 'المدرب');
      },
      pickImage: function (source) { env.pickImage(source); return ok(); },
      pickImportFile: function () { env.pickImportFile(); return ok(); },
      pickRestoreFile: function () { env.pickRestoreFile(); return ok(); },
      exportPdf: function (html, filename) {
        env.exportPdf(html, filename); return ok();
      },
      closeApp: function () { return ok(); },
      downloadBegin: function (filename, mime) {
        var id = 'dl' + Date.now() + '-' +
          Math.floor(Math.random() * 1e9).toString(36);
        downloads[id] = { filename: filename, mime: mime, chunks: [] };
        return ok({ id: id });
      },
      downloadChunk: function (id, base64) {
        var dl = downloads[id];
        if (!dl) return fail('جلسة تصدير غير معروفة');
        try { dl.chunks.push(b64ToBytes(base64 || '')); }
        catch (e) { delete downloads[id]; return fail('تعذرت كتابة بيانات التصدير'); }
        return ok();
      },
      downloadEnd: function (id) {
        var dl = downloads[id];
        if (!dl) return fail('جلسة تصدير غير معروفة');
        delete downloads[id];
        var bytes = concatBytes(dl.chunks);
        try {
          env.download(bytes, dl.filename, dl.mime);
          return ok({ filename: dl.filename });
        } catch (e) {
          return fail('تعذّر حفظ الملف');
        }
      },
      createBackup: function (password) {
        if (!password) return Promise.resolve(fail('أدخل كلمة مرور للنسخة الاحتياطية'));
        var d = new Date(), p = function (n) { return String(n).padStart(2, '0'); };
        var filename = 'alnmoor-backup-' + d.getFullYear() +
          p(d.getMonth() + 1) + p(d.getDate()) + '-' +
          p(d.getHours()) + p(d.getMinutes()) + '.alnmoor';
        return createBackupBytes(password).then(function (bytes) {
          return env.download(bytes, filename, 'application/octet-stream');
        }).then(function () {
          persist(); // file hashes may have been filled in
          return ok({ filename: filename });
        }).catch(function (e) {
          return fail(e && e.message ? e.message : 'تعذر إنشاء النسخة الاحتياطية');
        });
      },
      restoreBackup: function (password) {
        if (!pendingRestoreBytes) {
          return Promise.resolve(fail('اختر ملف النسخة الاحتياطية أولاً'));
        }
        if (!password) {
          return Promise.resolve(fail('أدخل كلمة مرور النسخة الاحتياطية'));
        }
        var bytes = pendingRestoreBytes;
        return restoreFromBytes(bytes, password).then(function () {
          pendingRestoreBytes = null;
          return ok();
        }).catch(function (e) {
          return fail(e && e.message ? e.message :
            'تعذرت استعادة النسخة الاحتياطية، لم يتغير أي شيء');
        });
      }
    };

    return {
      bridge: bridge,
      store: store,
      files: files,
      setPendingRestore: function (bytes) { pendingRestoreBytes = bytes; },
      addPickedFile: function (file) { files.set(file.name, file); },
      gcFiles: gcFiles,
      createBackupBytes: createBackupBytes,
      restoreFromBytes: restoreFromBytes,
      fileDataUrl: fileDataUrl
    };
  }

  /* ---------- browser glue: IndexedDB + pickers + download ---------- */
  function idbOpen() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open('alnmoor-pwa', 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('files')) {
          db.createObjectStore('files', { keyPath: 'name' });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  function idbTx(db, stores, mode, work) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(stores, mode);
      var result;
      tx.oncomplete = function () { resolve(result); };
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error); };
      try { result = work(tx); } catch (e) { reject(e); }
    });
  }
  function idbGet(db, storeName, key) {
    return new Promise(function (resolve, reject) {
      var req = db.transaction(storeName, 'readonly')
        .objectStore(storeName).get(key);
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  function idbGetAll(db, storeName) {
    return new Promise(function (resolve, reject) {
      var req = db.transaction(storeName, 'readonly')
        .objectStore(storeName).getAll();
      req.onsuccess = function () { resolve(req.result || []); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function browserMain() {
    var core = null;
    var dbPromise = idbOpen();
    var persistQueue = Promise.resolve();
    var lastPersistError = null;

    function persist() {
      if (!core) return;
      var snapshot = JSON.parse(JSON.stringify(core.store));
      var fileRows = Array.from(core.files.values()).map(function (f) {
        return { name: f.name, mime: f.mime, sha256: f.sha256 || '',
          bytes: f.bytes.buffer.slice(f.bytes.byteOffset,
            f.bytes.byteOffset + f.bytes.byteLength) };
      });
      persistQueue = persistQueue.then(function () {
        return dbPromise.then(function (db) {
          return idbTx(db, ['kv', 'files'], 'readwrite', function (tx) {
            tx.objectStore('kv').put(snapshot, 'store');
            var filesStore = tx.objectStore('files');
            filesStore.clear();
            fileRows.forEach(function (row) { filesStore.put(row); });
          });
        });
      }).catch(function (e) {
        lastPersistError = e;
        if (global.console) console.error('persist failed', e);
      });
      return persistQueue;
    }

    function triggerDownload(bytes, filename, mime) {
      var blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    }
    function pickFile(accept, capture, cb) {
      var input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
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
      input.addEventListener('cancel', function () {
        if (!done) { input.remove(); cb(null); }
      });
      input.click();
    }
    function downscaleImage(file) {
      // Max 2048px JPEG (strips EXIF), like the iOS version.
      return createImageBitmap(file).then(function (bitmap) {
        var scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
        var w = Math.max(1, Math.round(bitmap.width * scale));
        var h = Math.max(1, Math.round(bitmap.height * scale));
        var canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
        if (bitmap.close) bitmap.close();
        return new Promise(function (resolve, reject) {
          canvas.toBlob(function (blob) {
            if (!blob) { reject(new Error('تعذّرت معالجة الصورة')); return; }
            blob.arrayBuffer().then(function (buf) {
              resolve({ bytes: new Uint8Array(buf), mime: 'image/jpeg' });
            }, reject);
          }, 'image/jpeg', 0.88);
        });
      }).catch(function () {
        return file.arrayBuffer().then(function (buf) {
          return { bytes: new Uint8Array(buf),
            mime: file.type || 'image/jpeg' };
        });
      });
    }

    var env = {
      store: emptyStore(),
      files: new Map(),
      persist: persist,
      download: triggerDownload,
      pickImage: function (source) {
        pickFile('image/*', source === 'camera', function (file) {
          if (!file) {
            global.__onPickImage(fail('تم إلغاء اختيار الصورة'));
            return;
          }
          downscaleImage(file).then(function (img) {
            return sha256Hex(img.bytes).then(function (hash) {
              var name = 'doc-' + Date.now().toString(36) + '-' +
                Math.floor(Math.random() * 1e9).toString(36) + '.' +
                extForMime(img.mime);
              var record = { name: name, mime: img.mime, bytes: img.bytes,
                sha256: hash, pending: true };
              core.addPickedFile(record);
              global.__onPickImage(ok({ path: name,
                url: core.fileDataUrl(record) }));
            });
          }).catch(function () {
            global.__onPickImage(fail('تعذّرت قراءة الصورة'));
          });
        });
      },
      pickImportFile: function () {
        pickFile('.xlsx,.csv', false, function (file) {
          if (!file) {
            global.__onPickImport(fail('تم إلغاء اختيار الملف'));
            return;
          }
          file.arrayBuffer().then(function (buf) {
            global.__onPickImport(ok({ name: file.name,
              base64: bytesToB64(new Uint8Array(buf)) }));
          }).catch(function () {
            global.__onPickImport(fail('تعذّرت قراءة الملف'));
          });
        });
      },
      pickRestoreFile: function () {
        pickFile('.alnmoor,application/octet-stream', false, function (file) {
          if (!file) {
            global.__onPickRestore(fail('تم إلغاء اختيار الملف'));
            return;
          }
          file.arrayBuffer().then(function (buf) {
            core.setPendingRestore(new Uint8Array(buf));
            global.__onPickRestore(ok({ name: file.name }));
          }).catch(function () {
            global.__onPickRestore(fail('تعذّرت قراءة الملف'));
          });
        });
      },
      exportPdf: function (html, filename) {
        var blob = new Blob([html], { type: 'text/html;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var win = global.open(url, '_blank');
        if (win) {
          var printed = false;
          var tryPrint = function () {
            if (printed) return;
            printed = true;
            try { win.focus(); win.print(); } catch (e) { /* user prints manually */ }
            global.__onPdf(ok({ filename: filename }));
          };
          win.addEventListener('load', function () {
            setTimeout(tryPrint, 400);
          });
          setTimeout(tryPrint, 2500);
        } else {
          // Popup blocked: print from a hidden iframe instead.
          var frame = document.createElement('iframe');
          frame.style.cssText =
            'position:fixed;inset:0;width:100%;height:100%;border:0;visibility:hidden';
          frame.srcdoc = html;
          frame.onload = function () {
            setTimeout(function () {
              try {
                frame.contentWindow.focus();
                frame.contentWindow.print();
              } catch (e) { /* ignore */ }
              global.__onPdf(ok({ filename: filename }));
              setTimeout(function () { frame.remove(); }, 60000);
            }, 400);
          };
          document.body.appendChild(frame);
        }
        setTimeout(function () { URL.revokeObjectURL(url); }, 120000);
      }
    };
    core = createBridge(env);
    global.AndroidBridge = core.bridge;
    global.__PWA = true;

    global.__pwaReady = dbPromise.then(function (db) {
      return Promise.all([idbGet(db, 'kv', 'store'), idbGetAll(db, 'files')]);
    }).then(function (loaded) {
      var saved = loaded[0], fileRows = loaded[1];
      if (saved) Object.assign(env.store, saved);
      fileRows.forEach(function (row) {
        env.files.set(row.name, { name: row.name, mime: row.mime,
          sha256: row.sha256 || '', bytes: new Uint8Array(row.bytes) });
      });
      core.gcFiles(false); // drop picked-but-never-saved files
      persist();
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(function () {});
      }
    }).catch(function (e) {
      if (global.console) console.error('IndexedDB load failed', e);
    });

    // Auto-lock after >60s in the background, like the native apps.
    var hiddenAt = null;
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
      } else if (hiddenAt && Date.now() - hiddenAt > 60000) {
        hiddenAt = null;
        if (global.__lockApp) global.__lockApp();
      } else {
        hiddenAt = null;
      }
    });

    // Service worker (offline after first open).
    if ('serviceWorker' in navigator) {
      global.addEventListener('load', function () {
        navigator.serviceWorker.register('sw.js').catch(function (e) {
          if (global.console) console.error('SW register failed', e);
        });
      });
    }

    // Install hint for Safari (not shown when already installed).
    function maybeShowInstallHint() {
      var standalone = global.navigator.standalone === true ||
        (global.matchMedia &&
         global.matchMedia('(display-mode: standalone)').matches);
      var isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      var dismissed = false;
      try {
        dismissed = localStorage.getItem('alnmoor_install_hint') === 'done';
      } catch (e) { /* private mode */ }
      var banner = document.getElementById('installHint');
      if (!banner || standalone || !isIos || dismissed) return;
      banner.hidden = false;
      var close = document.getElementById('installHintClose');
      if (close) {
        close.addEventListener('click', function () {
          banner.hidden = true;
          try { localStorage.setItem('alnmoor_install_hint', 'done'); }
          catch (e) { /* ignore */ }
        });
      }
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', maybeShowInstallHint);
    } else {
      maybeShowInstallHint();
    }
    // Brand logo from the embedded copy (no binary file in the bundle).
    function setLogo() {
      var img = document.querySelector('.brand-logo');
      if (img && global.__ALNMOOR_LOGO) img.src = global.__ALNMOOR_LOGO;
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', setLogo);
    } else { setLogo(); }
  }

  var api = {
    createBridge: createBridge,
    emptyStore: emptyStore,
    normalizeName: normalizeName,
    zipWrite: zipWrite,
    zipRead: zipRead,
    crc32: crc32,
    ok: ok,
    fail: fail
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.__AlnmoorPwa = api;
  if (typeof document !== 'undefined' && typeof indexedDB !== 'undefined') {
    browserMain();
  }
})(typeof window !== 'undefined' ? window : globalThis);
