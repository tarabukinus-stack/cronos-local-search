const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { tableName } = require("../bank-schema.cjs");
const { SearchStore } = require("../search-store.cjs");

const directory = mkdtempSync(join(tmpdir(), "cronosdesk-verify-"));
let store;
try {
  store = new SearchStore(join(directory, "verify.sqlite"));
  assert.equal(store.indexed, true, "Electron must provide the trigram index");

  const first = store.startBank("one", "Первый");
  store.addSource(first, "people", ["id", "surname", "name"]);
  store.insert(first, "people", { id: "1", surname: "Проверочный", name: "Иван" });
  store.addSource(first, "people_phone", ["peopleID", "phoneID"]);
  store.insert(first, "people_phone", { peopleID: "1", phoneID: "8" });
  store.addSource(first, "phone", ["id", "phone"]);
  store.insert(first, "phone", { id: "8", phone: "00010001" });
  store.db.exec("COMMIT");

  const second = store.startBank("two", "Второй");
  const electionFields = ["Системный номер", "Прізвище", "Ім’я", "По-батькові", "Дата народження", "Адреса мешкання"];
  assert.equal(tableName("1.txt", true, electionFields), "Выборы");
  assert.equal(tableName("1.txt", true, ["surname", "name", "dateB"]), "people");
  store.addSource(second, "Выборы", electionFields);
  store.insert(second, "Выборы", {
    "Системный номер": "1", Прізвище: "Проверочный", "Ім’я": "Іван", "Дата народження": "01.01.1990", "Адреса мешкання": "Тестова"
  });
  store.addSource(second, "phone", ["id", "phone"]);
  store.insert(second, "phone", { id: "8", phone: "00020002" });
  store.db.exec("COMMIT");

  const global = store.search({ query: "ОВЕРОЧ", banks: [first, second] }, 80);
  assert.equal(global.total, 2);
  assert.equal(store.search({ query: "Проверочный Іван", banks: [first, second] }, 80).records[0].source, "Выборы");
  assert.equal(store.search({ query: "1990", field: "dateb", banks: [first, second] }, 80).total, 1);
  const filtered = store.search({ query: "очный", banks: [first], table: "people", field: "surname" }, 80);
  assert.equal(filtered.total, 1);
  assert.equal(store.search({ query: "01", banks: [first] }, 80).total, 1);
  assert.equal(store.search({ query: "", banks: [] }, 80).total, 0);
  assert.equal(Array.from(store.exportRows({ query: "очный", banks: [second] })).length, 1);
  const links = store.related(filtered.records[0].recordIndex);
  assert.equal(links.find(({ source }) => source === "phone").fields.phone, "00010001");
  assert(links.every(({ bank }) => bank === "Первый"));

  assert.equal(store.startBank("one", "Первый"), first);
  store.addSource(first, "people", ["surname"]);
  store.insert(first, "people", { surname: "Обновлено" });
  store.db.exec("COMMIT");
  assert.equal(store.search({ query: "проверочный", banks: [first] }, 80).total, 0);
  assert.equal(store.search({ query: "обновлено", banks: [first] }, 80).total, 1);
  console.log("Disk index, two banks, filtered search, export and bank-local links passed");
} finally {
  if (store) store.close();
  rmSync(directory, { recursive: true, force: true });
}
