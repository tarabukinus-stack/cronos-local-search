const path = require("node:path");

const TABLES = {
  1: "people",
  2: "phone",
  3: "people_phone",
  4: "address",
  5: "passport",
  7: "anketa",
  8: "Временная"
};

const CONNECTIONS = [
  ["people_phone", "peopleid", "people", "id"],
  ["people_phone", "phoneid", "phone", "id"],
  ["people_phone", "conn_people", "people", "sn"],
  ["people_phone", "conn_phone", "phone", "sn"],
  ["people", "phonelist_conn", "people_phone", "sn"],
  ["phone", "phonelist_conn", "people_phone", "sn"],
  ["address", "people_conn", "people", "sn"],
  ["passport", "people_conn", "people", "sn"],
  ["anketa", "people_conn", "people", "sn"],
  ["people", "address_conn", "address", "sn"],
  ["people", "passport_conn", "passport", "sn"],
  ["people", "anketa_conn", "anketa", "sn"]
];

function fieldKey(field) {
  const key = String(field ?? "").trim().toLowerCase();
  return key === "системный номер" ? "sn" : key;
}

function tableName(filename, numberedExport = false) {
  const stem = filename.slice(0, filename.length - path.extname(filename).length);
  if (numberedExport && Object.hasOwn(TABLES, stem)) return TABLES[stem];

  // cronodump prefixes CSV filenames with the export order.
  const name = numberedExport ? stem : stem.replace(/^\d+ /, "");
  const known = Object.values(TABLES).find((table) => table.toLowerCase() === name.toLowerCase());
  return known ?? filename;
}

function buildCatalog(tables, records) {
  const catalog = new Map(tables.map((table) => [table, new Map()]));
  for (const record of records) {
    const fields = catalog.get(record.source);
    for (const label of Object.keys(record.fields)) {
      const key = fieldKey(label);
      if (!fields.has(key)) fields.set(key, label);
    }
  }
  return Array.from(catalog, ([name, fields]) => ({
    name,
    fields: Array.from(fields, ([key, label]) => ({ key, label }))
  }));
}

function buildLinks(records) {
  const tables = new Map();
  const links = new Map();
  const indexes = new Map();

  records.forEach((record, index) => {
    if (!Object.values(TABLES).includes(record.source)) return;
    const values = new Map(Object.entries(record.fields).map(([field, value]) => [fieldKey(field), value]));
    if (!tables.has(record.source)) tables.set(record.source, []);
    tables.get(record.source).push({ index, values });
  });

  function findTarget(table, field, id) {
    const key = table + ":" + field;
    if (!indexes.has(key)) {
      const index = new Map();
      for (const entry of tables.get(table) ?? []) {
        const value = entry.values.get(field);
        if (!/^\d+$/.test(value ?? "")) continue;
        index.set(value, index.has(value) ? null : entry.index);
      }
      indexes.set(key, index);
    }
    return indexes.get(key).get(id);
  }

  function connect(source, target) {
    if (!links.has(source)) links.set(source, new Set());
    links.get(source).add(target);
  }

  for (const [sourceTable, sourceField, targetTable, targetField] of CONNECTIONS) {
    for (const { index, values } of tables.get(sourceTable) ?? []) {
      const value = values.get(sourceField) ?? "";
      if (!/^\d+(?:[\s,;]+\d+)*$/.test(value)) continue;
      for (const id of value.split(/[\s,;]+/)) {
        const target = findTarget(targetTable, targetField, id);
        if (target == null) continue;
        connect(index, target);
        connect(target, index);
      }
    }
  }

  return links;
}

function relatedRecords(records, links, index) {
  const direct = links.get(index) ?? new Set();
  const result = new Set(direct);
  const source = records[index]?.source;
  if (source === "people" || source === "phone") {
    const target = source === "people" ? "phone" : "people";
    for (const id of direct) {
      if (records[id].source !== "people_phone") continue;
      for (const related of links.get(id) ?? []) {
        if (records[related].source === target) result.add(related);
      }
    }
  }
  return Array.from(result, (id) => ({ ...records[id], recordIndex: id }));
}

module.exports = { tableName, fieldKey, buildCatalog, buildLinks, relatedRecords };
