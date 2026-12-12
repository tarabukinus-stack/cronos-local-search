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

module.exports = { tableName, fieldKey, CONNECTIONS };
