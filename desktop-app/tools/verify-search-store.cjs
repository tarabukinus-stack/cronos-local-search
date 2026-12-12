const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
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
  store.addSource(second, "people", ["id", "surname"]);
  store.insert(second, "people", { id: "1", surname: "Проверочный" });
  store.addSource(second, "phone", ["id", "phone"]);
  store.insert(second, "phone", { id: "8", phone: "00020002" });
  store.db.exec("COMMIT");

  const global = store.search({ query: "ОВЕРОЧ", banks: [first, second] }, 80);
  assert.equal(global.total, 2);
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
