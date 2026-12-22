/**
 * Gerichte-Roster: Gästefotos und „Gericht hinzufügen“ (Google Apps Script)
 *
 * Gäste schicken ein Foto, es landet in einem Drive-Ordner und wartet dort auf die Freigabe.
 * Der Admin bekommt eine E-Mail, prüft das Foto auf der Website und gibt es frei oder lehnt es ab.
 *
 * Vor dem Bereitstellen die zwei Zeilen unter "EINSTELLUNGEN" anpassen.
 */

// ===== EINSTELLUNGEN =====
const REPO = 'waswollenwirkochen/recipes';
const SITE_URL = 'https://waswollenwirkochen.github.io/recipes/';
const SHEET_ID = '15l-JhmsniWkD1ngXnCeOTXcI4LwuaZ-xsvg_b8Rqlj0';   // Google-Tabelle des Rosters (für „Gericht hinzufügen“)
const RECIPE_TAB = 'Rezepte';
// =========================

const FOLDER_NAME = 'Gerichte-Roster Einreichungen';
const MAX_IMAGE_BYTES = 1500000;   // Obergrenze pro Foto
const MAX_PENDING = 200;           // Obergrenze offener Einsendungen

function doGet() { return json_({ ok: true, info: 'Gerichte-Roster Gästefotos' }); }

function doPost(e) {
  try {
    const b = JSON.parse(e.postData.contents);
    switch (b.action) {
      case 'submit': return json_(submit_(b));
      case 'list':   requireAdmin_(b.token); return json_(list_());
      case 'get':    requireAdmin_(b.token); return json_(get_(b.id));
      case 'done':   requireAdmin_(b.token); return json_(trash_(b.id));
      case 'page.fetch':  requireAdmin_(b.token); return json_(pageFetch_(b.url));
      case 'translate':   requireAdmin_(b.token); return json_(translate_(b));
      case 'image.fetch': requireAdmin_(b.token); return json_(imageFetch_(b.url));
      case 'dish.add':    requireAdmin_(b.token); return json_(dishAdd_(b));
      case 'dishes.meta': requireAdmin_(b.token); return json_(dishesMeta_(b));
      case 'dish.update': requireAdmin_(b.token); return json_(dishUpdate_(b));
      case 'dish.delete': requireAdmin_(b.token); return json_(dishDelete_(b));
      default:       return json_({ ok: false, error: 'Unbekannte Aktion' });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function folder_() {
  const it = DriveApp.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
}

function submit_(b) {
  if (b.hp) return { ok: true };                                   // Köderfeld gefüllt: Bot, stillschweigend verwerfen
  if (!/^[a-z0-9-]{1,80}$/.test(String(b.slug || ''))) throw new Error('Ungültiges Gericht');
  const name = String(b.name || '').trim().slice(0, 40);
  if (!name) throw new Error('Name fehlt');
  const dish = String(b.dish || '').trim().slice(0, 120);
  const bytes = Utilities.base64Decode(String(b.image || ''));
  if (bytes.length < 1000 || bytes.length > MAX_IMAGE_BYTES) throw new Error('Foto zu groß oder leer');
  // Apps Script liefert vorzeichenbehaftete Bytes, daher mit & 0xFF vergleichen. Die Website wandelt jedes Foto vorher in JPEG um.
  if (!((bytes[0] & 0xFF) === 0xFF && (bytes[1] & 0xFF) === 0xD8)) throw new Error('Nur JPEG erlaubt');

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const folder = folder_();
    let n = 0; const files = folder.getFiles(); while (files.hasNext()) { files.next(); n++; }
    if (n >= MAX_PENDING) throw new Error('Gerade zu viele offene Einsendungen');
    const t = Date.now();
    const file = folder.createFile(Utilities.newBlob(bytes, 'image/jpeg', t + '_' + b.slug + '.jpg'));
    file.setDescription(JSON.stringify({ slug: b.slug, dish: dish, name: name, t: t }));
  } finally {
    lock.releaseLock();
  }
  try {
    MailApp.sendEmail(
      Session.getEffectiveUser().getEmail(),
      'Neues Foto zur Freigabe: ' + dish,
      name + ' hat ein Foto zu „' + dish + '“ eingesendet.\n\nFreigeben oder ablehnen:\n' + SITE_URL + '#/admin\n'
    );
  } catch (err) { /* Mail ist nur ein Hinweis, die Einsendung bleibt gespeichert */ }
  return { ok: true };
}

function requireAdmin_(token) {
  token = String(token || '');
  if (!token) throw new Error('Nicht angemeldet');
  const cache = CacheService.getScriptCache();
  const key = 'adm_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token));
  if (cache.get(key) === '1') return;
  const res = UrlFetchApp.fetch('https://api.github.com/repos/' + REPO, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'User-Agent': 'gerichte-roster' },
    muteHttpExceptions: true
  });
  const ok = res.getResponseCode() === 200 && JSON.parse(res.getContentText()).permissions && JSON.parse(res.getContentText()).permissions.push === true;
  if (!ok) throw new Error('Keine Berechtigung');
  cache.put(key, '1', 300);
}

function list_() {
  const items = [];
  const files = folder_().getFiles();
  while (files.hasNext()) {
    const f = files.next();
    try { const m = JSON.parse(f.getDescription()); items.push({ id: f.getId(), slug: m.slug, dish: m.dish, name: m.name, t: m.t }); } catch (e) {}
  }
  items.sort(function (a, b) { return a.t - b.t; });
  return { ok: true, items: items };
}

function inFolder_(id) {
  const f = DriveApp.getFileById(id);
  const parents = f.getParents();
  while (parents.hasNext()) { if (parents.next().getName() === FOLDER_NAME) return f; }
  throw new Error('Datei nicht gefunden');
}

function get_(id) {
  const f = inFolder_(id);
  return { ok: true, image: Utilities.base64Encode(f.getBlob().getBytes()) };
}

function trash_(id) {
  inFolder_(id).setTrashed(true);
  return { ok: true };
}



/* ===================== Gericht hinzufügen (nur Admin) ===================== */
function decode_(t) {
  return t.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(+n); }).replace(/&#x([0-9a-f]+);/gi, function (m, n) { return String.fromCharCode(parseInt(n, 16)); });
}
/* Seite abrufen: liefert strukturierte Rezeptdaten (JSON-LD), Titel, Bild und den sichtbaren Text */
function pageFetch_(url) {
  url = String(url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('Ungültige Adresse');
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Gerichte-Roster)', 'Accept-Language': 'de,en;q=0.8' } });
  const code = res.getResponseCode();
  if (code >= 400) throw new Error('Seite nicht erreichbar (' + code + ')');
  const html = res.getContentText();
  const ld = []; const re = /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi; let m;
  while ((m = re.exec(html)) && ld.length < 20) ld.push(m[1].trim().slice(0, 300000));
  const meta = function (n) {
    const a = new RegExp('<meta[^>]+(?:property|name)=["\']' + n + '["\'][^>]*content=["\']([^"\']*)', 'i').exec(html)
      || new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + n + '["\']', 'i').exec(html);
    return a ? decode_(a[1]) : '';
  };
  const title = meta('og:title') || decode_(((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '').trim());
  let text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(br|\/p|\/li|\/h\d|\/div|\/tr|li|h\d)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ');
  text = decode_(text).split('\n').map(function (l) { return l.replace(/\s+/g, ' ').trim(); }).filter(String).join('\n').slice(0, 60000);
  const lang = ((/<html[^>]*\blang=["']([a-zA-Z-]+)/i.exec(html) || [])[1] || '').toLowerCase();
  return { ok: true, ld: ld, title: title, image: meta('og:image'), lang: lang, text: text };
}
/* Übersetzen mit Google Übersetzer (kostenlos im Apps-Script-Kontingent) */
function translate_(b) {
  const texts = (Array.isArray(b.texts) ? b.texts : []).slice(0, 150);
  const from = String(b.from || ''), to = String(b.to || 'de');
  return { ok: true, texts: texts.map(function (t) { t = String(t || ''); return t.trim() ? LanguageApp.translate(t.slice(0, 4500), from, to) : t; }) };
}
function imageFetch_(url) {
  url = String(url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('Ungültige Bildadresse');
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Gerichte-Roster)' } });
  if (res.getResponseCode() >= 400) throw new Error('Bild nicht erreichbar');
  const blob = res.getBlob(), bytes = blob.getBytes();
  if (bytes.length > 8000000) throw new Error('Bild zu groß');
  return { ok: true, mime: blob.getContentType() || 'image/jpeg', image: Utilities.base64Encode(bytes) };
}
function cell_(v) { v = String(v == null ? '' : v); return /^[=+\-@]/.test(v) ? "'" + v : v; }
/* Gericht in den passenden Reiter und das Rezept in den Reiter „Rezepte“ schreiben */
function dishAdd_(b) {
  const name = String(b.name || '').trim().slice(0, 150);
  if (!name) throw new Error('Name fehlt');
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sh = ss.getSheetByName(String(b.tab || ''));
  if (!sh) throw new Error('Reiter „' + b.tab + '“ nicht gefunden');
  const lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    ensureCols_(sh, META_COLS);
    const last = sh.getLastRow();
    const names = last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0]).trim().toLowerCase(); }) : [];
    if (names.indexOf(name.toLowerCase()) >= 0) throw new Error('„' + name + '“ gibt es in diesem Reiter schon');
    const diet = (Array.isArray(b.diet) ? b.diet : []).map(String);
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim().toLowerCase(); });
    const row = headers.map(function (k) {
      if (k === 'gericht') return name;
      if (k.indexOf('/') >= 0 && k.indexOf('veggie') >= 0) return diet.join('/');
      if (k === 'veggie') return diet.indexOf('veggie') >= 0 ? 'x' : '';
      if (k === 'fleisch') return diet.indexOf('Fleisch') >= 0 ? 'x' : '';
      if (k === 'fisch') return diet.indexOf('Fisch') >= 0 ? 'x' : '';
      if (k === 'küche' || k === 'kueche') return b.kueche || '';
      if (k === 'tags') return b.tags || '';
      if (k.indexOf('süß') >= 0 || k.indexOf('herzhaft') >= 0) return b.suess || '';
      if (k === 'hinweise') return b.hinweise || '';
      if (k === 'variationen') return b.variationen || '';
      if (k === 'dauer') return b.dauer || '';
      if (k === 'personen') return b.personen || '';
      if (k === 'gruppe') return b.gruppe || '';
      if (k === 'vegan') return diet.indexOf('vegan') >= 0 ? 'ja' : 'nein';
      return '';
    }).map(cell_);
    sh.appendRow(row);
    if (b.recipe) {
      const rs = ss.getSheetByName(RECIPE_TAB);
      if (!rs) throw new Error('Reiter „' + RECIPE_TAB + '“ nicht gefunden');
      rs.appendRow([cell_(name), cell_(String(b.recipe).slice(0, 45000))]);
    }
  } finally { lock.releaseLock(); }
  return { ok: true };
}

/* Zusatzspalten für Zeitaufwand, Personenzahl, Gruppen-Eignung und vegan */
const META_COLS = ['Dauer', 'Personen', 'Gruppe', 'Vegan', 'Küche', 'Tags', 'Hinweise'];
const META_FIELDS = ['dauer', 'personen', 'gruppe', 'vegan', 'küche', 'tags', 'hinweise'];
const SCRIPT_VERSION = 3;   // die Seite prüft daran, ob Hinweise gespeichert werden können
function ensureCols_(sh, names) {
  const n = sh.getLastColumn();
  const headers = sh.getRange(1, 1, 1, n).getValues()[0].map(function (h) { return String(h).trim().toLowerCase(); });
  let col = n;
  names.forEach(function (name) {
    if (headers.indexOf(name.toLowerCase()) < 0) { col++; sh.getRange(1, col).setValue(name); headers.push(name.toLowerCase()); }
  });
  return headers;
}
/* Dauer/Personen/Gruppe für viele Gerichte auf einmal eintragen; vorhandene Werte bleiben, außer overwrite ist gesetzt */
function dishesMeta_(b) {
  const items = Array.isArray(b.items) ? b.items : [];
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const byTab = {}; items.forEach(function (it) { (byTab[it.tab] = byTab[it.tab] || []).push(it); });
  let updated = 0; const missing = [];
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    Object.keys(byTab).forEach(function (tab) {
      const sh = ss.getSheetByName(tab);
      if (!sh) { byTab[tab].forEach(function (it) { missing.push(tab + ': ' + it.name); }); return; }
      const headers = ensureCols_(sh, META_COLS);
      const last = sh.getLastRow(); if (last < 2) return;
      // nur die drei Zusatzspalten lesen und schreiben, damit Links und Formatierungen in anderen Spalten unberührt bleiben
      const iName = headers.indexOf('gericht');
      const names = sh.getRange(1, iName + 1, last, 1).getValues().map(function (r) { return String(r[0]).trim().toLowerCase(); });
      const rowOf = {}; for (let r = 1; r < names.length; r++) { if (names[r] && !(names[r] in rowOf)) rowOf[names[r]] = r; }
      const cols = {};
      META_FIELDS.forEach(function (f) { const c = headers.indexOf(f); cols[f] = { c: c, rng: sh.getRange(1, c + 1, last, 1) }; cols[f].vals = cols[f].rng.getValues(); cols[f].ch = false; });
      byTab[tab].forEach(function (it) {
        const r = rowOf[String(it.name || '').trim().toLowerCase()];
        if (r == null) { missing.push(tab + ': ' + it.name); return; }
        let ch = false;
        META_FIELDS.forEach(function (f) {
          const v = it[f] == null ? '' : String(it[f]), col = cols[f];
          if (v === '') return;
          if (b.overwrite || String(col.vals[r][0]).trim() === '') { col.vals[r][0] = v; col.ch = true; ch = true; }
        });
        if (ch) updated++;
      });
      META_FIELDS.forEach(function (f) { if (cols[f].ch) cols[f].rng.setValues(cols[f].vals); });
    });
  } finally { lock.releaseLock(); }
  return { ok: true, updated: updated, missing: missing, fields: META_FIELDS };
}

/* Bestehendes Gericht bearbeiten: nur die übergebenen Zellen werden geschrieben (Links und Formatierung anderer Zellen bleiben),
   das Rezept im Reiter „Rezepte“ wird ersetzt oder neu angelegt. */
function dishUpdate_(b) {
  const oldName = String(b.name || '').trim();
  if (!oldName) throw new Error('Name fehlt');
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sh = ss.getSheetByName(String(b.tab || ''));
  if (!sh) throw new Error('Reiter „' + b.tab + '“ nicht gefunden');
  const set = b.set && typeof b.set === 'object' ? b.set : {};
  const lock = LockService.getScriptLock(); lock.waitLock(15000);
  let changed = 0, newName = oldName;
  try {
    let headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim().toLowerCase(); });
    const metaLower = META_COLS.map(function (c) { return c.toLowerCase(); });
    if (Object.keys(set).some(function (k) { return headers.indexOf(k) < 0 && metaLower.indexOf(k) >= 0; })) headers = ensureCols_(sh, META_COLS);
    const iName = headers.indexOf('gericht'); if (iName < 0) throw new Error('Spalte „Gericht“ fehlt');
    const last = sh.getLastRow();
    const names = last > 1 ? sh.getRange(2, iName + 1, last - 1, 1).getValues().map(function (r) { return String(r[0]).trim().toLowerCase(); }) : [];
    const idx = names.indexOf(oldName.toLowerCase());
    if (idx < 0) throw new Error('„' + oldName + '“ wurde im Reiter nicht gefunden – wurde es in der Tabelle umbenannt?');
    const row = idx + 2;
    if (set.gericht != null) {
      newName = String(set.gericht).trim().slice(0, 150);
      if (!newName) throw new Error('Name fehlt');
      if (newName.toLowerCase() !== oldName.toLowerCase() && names.indexOf(newName.toLowerCase()) >= 0) throw new Error('„' + newName + '“ gibt es in diesem Reiter schon');
      set.gericht = newName;
    }
    Object.keys(set).forEach(function (k) {
      const c = headers.indexOf(k); if (c < 0 || k === 'bild') return;
      const cell = sh.getRange(row, c + 1), v = cell_(String(set[k] == null ? '' : set[k]).slice(0, 45000));
      if (String(cell.getValue()) !== v) { cell.setValue(v); changed++; }
    });
    // Rezept im Reiter „Rezepte“
    const ref = b.recipeRef || null, text = b.recipe == null ? null : String(b.recipe).slice(0, 45000);
    const rs = ss.getSheetByName(RECIPE_TAB);
    if (rs && (text || (ref && newName !== oldName))) {
      let rr = 0;
      if (ref && ref.name) {
        const want = String(ref.name).trim().toLowerCase(), rlast = rs.getLastRow();
        if (ref.row && ref.row <= rlast && String(rs.getRange(ref.row, 1).getValue()).trim().toLowerCase() === want) rr = ref.row;
        else if (rlast > 1) { const rn = rs.getRange(2, 1, rlast - 1, 1).getValues().map(function (r) { return String(r[0]).trim().toLowerCase(); }); const j = rn.indexOf(want); if (j >= 0) rr = j + 2; }
        if (!rr && text) throw new Error('Die Rezeptzeile „' + ref.name + '“ wurde nicht gefunden – bitte Seite neu laden.');
      }
      if (rr) {
        if (text) { const c = rs.getRange(rr, 2); if (String(c.getValue()) !== text) { c.setValue(cell_(text)); changed++; } }
        if (newName !== oldName && String(rs.getRange(rr, 1).getValue()).trim().toLowerCase() === oldName.toLowerCase()) { rs.getRange(rr, 1).setValue(cell_(newName)); changed++; }
      } else if (text) { rs.appendRow([cell_(newName), cell_(text)]); changed++; }
    } else if (text && !rs) throw new Error('Reiter „' + RECIPE_TAB + '“ nicht gefunden');
  } finally { lock.releaseLock(); }
  return { ok: true, changed: changed, name: newName, v: SCRIPT_VERSION };
}

/* Gericht löschen: Zeile im Reiter und das zugehörige Rezept im Reiter „Rezepte“ (nur wenn kein anderes Gericht gleichen Namens es nutzt) */
function dishDelete_(b) {
  const name = String(b.name || '').trim();
  if (!name) throw new Error('Name fehlt');
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sh = ss.getSheetByName(String(b.tab || ''));
  if (!sh) throw new Error('Reiter „' + b.tab + '“ nicht gefunden');
  const lock = LockService.getScriptLock(); lock.waitLock(15000);
  let recDeleted = 0;
  try {
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim().toLowerCase(); });
    const iName = headers.indexOf('gericht'); if (iName < 0) throw new Error('Spalte „Gericht“ fehlt');
    const last = sh.getLastRow();
    const names = last > 1 ? sh.getRange(2, iName + 1, last - 1, 1).getValues().map(function (r) { return String(r[0]).trim().toLowerCase(); }) : [];
    const idx = names.indexOf(name.toLowerCase());
    if (idx < 0) throw new Error('„' + name + '“ wurde im Reiter nicht gefunden');
    sh.deleteRow(idx + 2);
    // Rezept nur löschen, wenn kein anderer Reiter ein Gericht mit diesem Namen hat
    const recName = String(b.recipeName || name).trim().toLowerCase();
    const others = ss.getSheets().some(function (t) {
      if (t.getName() === RECIPE_TAB || t.getLastRow() < 2) return false;
      const h = t.getRange(1, 1, 1, t.getLastColumn()).getValues()[0].map(function (x) { return String(x).trim().toLowerCase(); });
      const c = h.indexOf('gericht'); if (c < 0) return false;
      return t.getRange(2, c + 1, t.getLastRow() - 1, 1).getValues().some(function (r) { return String(r[0]).trim().toLowerCase() === recName; });
    });
    const rs = ss.getSheetByName(RECIPE_TAB);
    if (rs && !others && rs.getLastRow() > 1) {
      const rn = rs.getRange(2, 1, rs.getLastRow() - 1, 1).getValues();
      for (let i = rn.length - 1; i >= 0; i--) if (String(rn[i][0]).trim().toLowerCase() === recName) { rs.deleteRow(i + 2); recDeleted++; }
    }
  } finally { lock.releaseLock(); }
  return { ok: true, recipeDeleted: recDeleted };
}
