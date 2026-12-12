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

const FIELD_ALIASES = new Map([
  ["системный номер", "sn"],
  ["прізвище", "surname"],
  ["ім'я", "name"],
  ["по-батькові", "middlename"],
  ["дата народження", "dateb"],
  ["місце народження", "birthplace"],
  ["адреса мешкання", "address"]
]);

function headerKey(field) {
  return String(field ?? "").normalize("NFKC").trim().toLowerCase().replace(/[’ʼ‘]/g, "'");
}

function fieldKey(field) {
  const key = headerKey(field);
  return FIELD_ALIASES.get(key) ?? key;
}

function isElectionTable(columns) {
  const fields = new Set(columns.map(headerKey));
  return ["прізвище", "ім'я", "дата народження", "адреса мешкання"].every((field) => fields.has(field));
}

function tableName(filename, numberedExport = false, columns = []) {
  if (isElectionTable(columns)) return "Выборы";
  const stem = filename.slice(0, filename.length - path.extname(filename).length);
  if (numberedExport && Object.hasOwn(TABLES, stem)) return TABLES[stem];

  // cronodump prefixes CSV filenames with the export order.
  const name = numberedExport ? stem : stem.replace(/^\d+ /, "");
  if (["выборы", "ua"].includes(name.toLowerCase())) return "Выборы";
  const known = Object.values(TABLES).find((table) => table.toLowerCase() === name.toLowerCase());
  return known ?? filename;
}

module.exports = { tableName, fieldKey, CONNECTIONS };
