const { DatabaseSync } = require("node:sqlite");
const { fieldKey, CONNECTIONS } = require("./bank-schema.cjs");

const normalize = (value) => String(value ?? "").normalize("NFKC").toLocaleLowerCase("ru").trim();

const APPLICATION_ID = 0x43524453;

class SearchStore {
  constructor(filename) {
    this.db = new DatabaseSync(filename);
    try {
      this.initialize();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  initialize() {
    const { application_id: applicationId } = this.db.prepare("PRAGMA application_id").get();
    const nonempty = this.db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get();
    if (applicationId !== APPLICATION_ID && (applicationId !== 0 || nonempty)) {
      throw new Error("Файл индекса занят другой базой SQLite.");
    }
    this.db.exec("PRAGMA foreign_keys=ON; PRAGMA cache_size=-16384; PRAGMA busy_timeout=5000;");

    if (!nonempty) {
      this.db.exec("BEGIN");
      try {
        this.createSchema();
        this.db.exec("PRAGMA application_id=" + APPLICATION_ID + "; COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    }

    this.indexed = Boolean(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='lookup'").get());
    this.addRecord = this.db.prepare("INSERT INTO records(bank,source,fields) VALUES(?,?,?)");
    this.addField = this.db.prepare("INSERT INTO field(record,bank,source,key,value,norm) VALUES(?,?,?,?,?,?)");
    this.addIndex = this.indexed ? this.db.prepare("INSERT INTO lookup(rowid,text) VALUES(?,?)") : null;
  }

  createSchema() {
    this.db.exec(
      "CREATE TABLE import_state (signature TEXT, warnings TEXT);" +
      "CREATE TABLE banks (id INTEGER PRIMARY KEY, folder TEXT UNIQUE, label TEXT);" +
      "CREATE TABLE sources (bank INTEGER REFERENCES banks(id) ON DELETE CASCADE, name TEXT, fields TEXT, PRIMARY KEY(bank,name));" +
      "CREATE TABLE records (id INTEGER PRIMARY KEY, bank INTEGER REFERENCES banks(id) ON DELETE CASCADE, source TEXT, fields TEXT);" +
      "CREATE INDEX record_source ON records(bank,source,id);" +
      "CREATE TABLE field (record INTEGER REFERENCES records(id) ON DELETE CASCADE, bank INTEGER, source TEXT, key TEXT, value TEXT, norm TEXT);" +
      "CREATE INDEX field_record ON field(record,key);" +
      "CREATE INDEX field_link ON field(bank,source,key,value);"
    );
    try {
      this.db.exec("CREATE VIRTUAL TABLE lookup USING fts5(text, tokenize='trigram')");
    } catch (error) {
      if (!/no such module|no such tokenizer/i.test(error.message)) throw error;
    }

  }

  getSnapshot(signature) {
    const state = this.db.prepare("SELECT warnings FROM import_state WHERE signature=?").get(signature);
    return state ? JSON.parse(state.warnings) : null;
  }

  saveSnapshot(signature, warnings) {
    this.db.exec("DELETE FROM import_state");
    this.db.prepare("INSERT INTO import_state VALUES(?,?)").run(signature, JSON.stringify(warnings));
  }

  close() {
    this.db.close();
  }

  startBank(folder, label) {
    this.db.exec("BEGIN");
    try {
      const old = this.db.prepare("SELECT id FROM banks WHERE folder=?").get(folder);
      if (old) {
        if (this.indexed) this.db.prepare("DELETE FROM lookup WHERE rowid IN (SELECT id FROM records WHERE bank=?)").run(old.id);
        this.db.prepare("DELETE FROM records WHERE bank=?").run(old.id);
        this.db.prepare("DELETE FROM sources WHERE bank=?").run(old.id);
        return old.id;
      }
      return Number(this.db.prepare("INSERT INTO banks(folder,label) VALUES(?,?)").run(folder, label).lastInsertRowid);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  addSource(bank, source, fields) {
    const labels = new Map();
    const existing = this.db.prepare("SELECT fields FROM sources WHERE bank=? AND name=?").get(bank, source);
    if (existing) for (const field of JSON.parse(existing.fields)) labels.set(field.key, field.label);
    for (const label of fields) if (label && !labels.has(fieldKey(label))) labels.set(fieldKey(label), label);
    this.db.prepare("INSERT OR REPLACE INTO sources(bank,name,fields) VALUES(?,?,?)").run(
      bank, source, JSON.stringify(Array.from(labels, ([key, label]) => ({ key, label })))
    );
  }

  insert(bank, source, fields) {
    const id = Number(this.addRecord.run(bank, source, JSON.stringify(fields)).lastInsertRowid);
    const searchable = [];
    for (const [label, value] of Object.entries(fields)) {
      const norm = normalize(value);
      this.addField.run(id, bank, source, fieldKey(label), value, norm);
      if (norm) searchable.push(norm);
    }
    const values = new Map(Object.entries(fields).map(([label, value]) => [fieldKey(label), value]));
    const names = ["surname", "name", "middlename"].map((key) => values.get(key)).filter(Boolean);
    if (names.length > 1) {
      const name = normalize(names.join(" "));
      this.addField.run(id, bank, source, "", "", name);
      searchable.push(name);
    }
    if (this.addIndex) this.addIndex.run(id, searchable.join("\n"));
  }

  describe() {
    const banks = this.db.prepare("SELECT id,label FROM banks ORDER BY id").all();
    const catalog = this.db.prepare("SELECT bank,name,fields FROM sources ORDER BY bank,rowid").all()
      .map((row) => ({ ...row, fields: JSON.parse(row.fields) }));
    const recordCount = this.db.prepare("SELECT count(*) AS value FROM records").get().value;
    return { banks, catalog, recordCount, tableCount: catalog.length, tables: [...new Set(catalog.map((row) => row.name))] };
  }

  filter(payload) {
    const query = normalize(payload.query);
    const conditions = [];
    const params = [];
    const indexed = this.indexed && Array.from(query).length >= 3 && !query.includes("\0");
    const from = indexed ? "lookup JOIN records r ON r.id=lookup.rowid" : "records r";
    if (indexed) {
      conditions.push("lookup MATCH ?");
      params.push('"' + query.replace(/"/g, '""') + '"');
    }
    if (Array.isArray(payload.banks)) {
      const banks = [...new Set(payload.banks.filter(Number.isSafeInteger))];
      conditions.push(banks.length ? "r.bank IN (" + banks.map(() => "?").join(",") + ")" : "0=1");
      params.push(...banks);
    }
    if (payload.table) {
      conditions.push("r.source=?");
      params.push(String(payload.table));
    }
    if (query || payload.field) {
      const field = payload.field ? " AND f.key=?" : "";
      const value = query ? " AND instr(f.norm,?)>0" : "";
      conditions.push("EXISTS(SELECT 1 FROM field f WHERE f.record=r.id" + field + value + ")");
      if (payload.field) params.push(String(payload.field));
      if (query) params.push(query);
    }
    return { from, where: conditions.length ? " WHERE " + conditions.join(" AND ") : "", params };
  }

  row(record) {
    return { recordIndex: record.id, source: record.source, bank: record.label, fields: JSON.parse(record.fields) };
  }

  count(payload) {
    const { from, where, params } = this.filter(payload);
    return this.db.prepare("SELECT count(*) AS value FROM " + from + where).get(...params).value;
  }

  pageRows(payload, limit, offset) {
    const { from, where, params } = this.filter(payload);
    const sql = "SELECT r.*, b.label FROM " + from + " JOIN banks b ON b.id=r.bank" + where + " ORDER BY r.id LIMIT ? OFFSET ?";
    return this.db.prepare(sql).all(...params, limit, offset).map((record) => this.row(record));
  }

  search(payload, pageSize) {
    const total = this.count(payload);
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.max(1, Math.min(pages, Math.trunc(Number(payload.page)) || 1));
    const records = this.pageRows(payload, pageSize, (page - 1) * pageSize);
    return { total, pages, page, records };
  }

  exportRows(payload) {
    const { from, where, params } = this.filter(payload);
    return this.db.prepare("SELECT r.*, b.label FROM " + from + " JOIN banks b ON b.id=r.bank" + where + " ORDER BY r.id").iterate(...params);
  }

  columns(payload) {
    const catalog = this.describe().catalog;
    const selected = catalog.filter((row) => (!Array.isArray(payload.banks) || payload.banks.includes(row.bank)) && (!payload.table || row.name === payload.table));
    return [...new Set(selected.flatMap((row) => row.fields.map((field) => field.label)))];
  }

  related(index) {
    const getRecord = this.db.prepare("SELECT r.*, b.label FROM records r JOIN banks b ON b.id=r.bank WHERE r.id=?");
    const record = getRecord.get(index);
    if (!record) return [];
    const ids = this.directLinks(record);
    const target = record.source === "people" ? "phone" : record.source === "phone" ? "people" : "";
    if (target) {
      for (const id of [...ids]) {
        const join = getRecord.get(id);
        if (join?.source !== "people_phone") continue;
        for (const other of this.directLinks(join)) if (getRecord.get(other)?.source === target) ids.add(other);
      }
    }
    return [...ids].map((id) => this.row(getRecord.get(id)));
  }

  directLinks(record) {
    const ids = new Set();
    const values = new Map(Object.entries(JSON.parse(record.fields)).map(([key, value]) => [fieldKey(key), value]));
    const byValue = this.db.prepare("SELECT record FROM field WHERE bank=? AND source=? AND key=? AND value=? LIMIT 2");
    const references = this.db.prepare(
      "SELECT record,value FROM field WHERE bank=? AND source=? AND key=? AND (value=? OR instr(value,?)>0)"
    );
    for (const [sourceTable, sourceField, targetTable, targetField] of CONNECTIONS) {
      if (record.source === sourceTable) {
        const value = values.get(sourceField) ?? "";
        if (!/^\d+(?:[\s,;]+\d+)*$/.test(value)) continue;
        for (const token of value.split(/[\s,;]+/)) {
          const found = byValue.all(record.bank, targetTable, targetField, token);
          if (found.length === 1) ids.add(found[0].record);
        }
      }
      if (record.source === targetTable) {
        const id = values.get(targetField) ?? "";
        if (!/^\d+$/.test(id) || byValue.all(record.bank, targetTable, targetField, id).length !== 1) continue;
        for (const found of references.iterate(record.bank, sourceTable, sourceField, id, id)) {
          if (/^\d+(?:[\s,;]+\d+)*$/.test(found.value) && found.value.split(/[\s,;]+/).includes(id)) ids.add(found.record);
        }
      }
    }
    return ids;
  }
}

module.exports = { SearchStore };
