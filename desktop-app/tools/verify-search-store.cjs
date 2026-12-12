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


async function verifyApplicationImports() {
  const fs = require("node:fs/promises");
  const Module = require("node:module");
  const fixture = await fs.mkdtemp(join(tmpdir(), "cronosdesk-import-"));
  const handlers = new Map();
  const callbacks = new Map();
  const previousPortableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  const originalLoad = Module._load;
  const bankOne = join(fixture, "ПБ");
  const bankTwo = join(fixture, "ЦВК");
  const program = join(fixture, "Программа");
  const exported = join(fixture, "results.csv");
  const event = { sender: { isDestroyed: () => false, send() {} } };

  try {
    await Promise.all([bankOne, bankTwo, program].map((folder) => fs.mkdir(folder)));
    const rows = Array.from({ length: 6000 }, (_, index) => (index + 2) + "|Другой|Пользователь");
    await fs.writeFile(join(bankOne, "1.txt"), ["id|surname|name", "1|Спільний|Іван", ...rows].join("\r\n"));
    const electionText = "Системный номер|Прізвище|Ім'я|Дата народження|Адреса мешкання\r\n1|Спільний|Іван|01.01.1990|Тестова\r\n";
    const substitutions = new Map([["І", 0xb2], ["і", 0xb3]]);
    const cp1251 = Buffer.from(Array.from(electionText, (character) => {
      if (substitutions.has(character)) return substitutions.get(character);
      const code = character.charCodeAt(0);
      if (code < 128) return code;
      if (code >= 0x410 && code <= 0x44f) return code - 0x410 + 0xc0;
      throw new Error("Unmapped fixture character: " + character);
    }));
    await fs.writeFile(join(bankTwo, "1.txt"), cp1251);

    process.env.PORTABLE_EXECUTABLE_DIR = program;
    Module._load = function load(request, parent, isMain) {
      if (request !== "electron") return originalLoad.call(this, request, parent, isMain);
      return {
        app: { whenReady: () => ({ then() {} }), on: (name, callback) => callbacks.set(name, callback) },
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        dialog: {
          showOpenDialog: async () => ({ filePaths: [bankOne, bankTwo] }),
          showSaveDialog: async () => ({ filePath: exported })
        }
      };
    };
    try {
      require("../main.cjs");
    } finally {
      Module._load = originalLoad;
    }

    const opened = await handlers.get("db:open")(event);
    assert.equal(opened.ok, true, JSON.stringify(opened.warnings));
    assert.deepEqual(opened.warnings, []);
    assert.deepEqual(opened.banks.map((bank) => bank.label), ["ПБ", "ЦВК"]);
    assert.equal(opened.recordCount, 6002);
    const indexPath = join(bankOne, "CronosDesk.index.sqlite");
    const indexBefore = (await fs.stat(indexPath, { bigint: true })).mtimeNs;
    assert((await fs.stat(join(bankTwo, "CronosDesk.index.sqlite"))).isFile());
    const reopened = await handlers.get("db:open")(event);
    assert.equal(reopened.ok, true, JSON.stringify(reopened.warnings));
    assert.deepEqual(reopened.banks, opened.banks);
    assert.equal((await fs.stat(indexPath, { bigint: true })).mtimeNs, indexBefore);
    assert.deepEqual(opened.tables, ["people", "Выборы"]);

    const bankIds = opened.banks.map((bank) => bank.id);
    const global = handlers.get("db:search")(event, { query: "Спільний", banks: bankIds });
    assert.equal(global.ok, true, global.reason);
    assert.deepEqual(global.records.map((row) => row.bank), ["ПБ", "ЦВК"]);

    handlers.get("db:toggle")(event, bankIds[0], false);
    const filters = { query: "Спільний", banks: [bankIds[1]], field: "surname" };
    const filtered = handlers.get("db:search")(event, filters);
    assert.equal(filtered.total, 1);
    assert.equal(filtered.records[0].fields["Адреса мешкання"], "Тестова");
    const saved = await handlers.get("db:export")(event, filters);
    assert.equal(saved.ok, true, saved.reason);
    assert.equal(saved.count, 1);
    const csv = await fs.readFile(exported, "utf8");
    assert.match(csv, /"ЦВК";"Выборы"/);
    assert.doesNotMatch(csv, /"ПБ";"people"/);

    const journal = await fs.readFile(join(program, "CronosDesk.log"), "utf8");
    assert.match(journal, /Индексирую 1\.txt/);
    assert.match(journal, /Использую готовый индекс/);
    assert.match(journal, /Исключён из поиска: ПБ/);
    assert.match(journal, /Сохранён CSV/);
    assert.doesNotMatch(journal, /Спільний|Тестова/);

    callbacks.get("will-quit")();
    const persisted = new SearchStore(indexPath);
    try {
      assert.equal(persisted.search({ query: "Спільний" }, 80).total, 1);
    } finally {
      persisted.close();
    }
    await fs.appendFile(join(bankOne, "1.txt"), "\r\n90001|ПісляЗміни|Тест");
    const rebuilt = await handlers.get("db:open")(event);
    assert.equal(rebuilt.ok, true, JSON.stringify(rebuilt.warnings));
    assert.equal(rebuilt.recordCount, 6003);
    assert.equal(handlers.get("db:search")(event, { query: "ПісляЗміни" }).total, 1);
    console.log("Per-bank index survives closing, is reused and rebuilds after source file changes");
  } finally {
    try {
      callbacks.get("will-quit")?.();
    } finally {
      if (previousPortableDir === undefined) delete process.env.PORTABLE_EXECUTABLE_DIR;
      else process.env.PORTABLE_EXECUTABLE_DIR = previousPortableDir;
      await fs.rm(fixture, { recursive: true, force: true });
    }
  }
}

verifyApplicationImports().then(verifyDemoBanks).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

async function verifyDemoBanks() {
  const Module = require("node:module");
  const fs = require("node:fs/promises");
  const directory = await fs.mkdtemp(join(tmpdir(), "cronosdesk-demo-check-"));
  const priorDirectory = process.env.PORTABLE_EXECUTABLE_DIR;
  const originalLoad = Module._load;
  const mainModule = require.resolve("../main.cjs");
  const demo = join(__dirname, "..", "demo-banks");
  const event = { sender: { isDestroyed: () => false, send() {} } };
  const handlers = new Map();
  let close;
  try {
    const demoCopy = join(directory, "banks");
    await fs.cp(demo, demoCopy, { recursive: true });
    process.env.PORTABLE_EXECUTABLE_DIR = directory;
    delete require.cache[mainModule];
    Module._load = function load(request, parent, isMain) {
      if (request !== "electron") return originalLoad.call(this, request, parent, isMain);
      return {
        app: {
          whenReady: () => ({ then() {} }),
          on: (name, callback) => { if (name === "will-quit") close = callback; }
        },
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        dialog: { showOpenDialog: async () => ({ filePaths: [join(demoCopy, "ПБ"), join(demoCopy, "ЦВК")] }) }
      };
    };
    try {
      require(mainModule);
    } finally {
      Module._load = originalLoad;
    }
    const response = await handlers.get("db:open")(event);
    assert.equal(response.ok, true, JSON.stringify(response.warnings));
    assert.deepEqual(response.warnings, []);
    assert.equal(response.recordCount, 14);
    const ids = response.banks.map(({ id }) => id);
    const search = handlers.get("db:search");
    const global = search(event, { query: "Тестенко", banks: ids });
    assert.deepEqual(global.records.map(({ bank, source }) => [bank, source]), [["ПБ", "people"], ["ЦВК", "Выборы"]]);
    assert.deepEqual(search(event, { query: "Тестенко", banks: [ids[1]] }).records.map(({ bank }) => bank), ["ЦВК"]);
    assert.equal(search(event, { query: "01.01.1990", banks: ids, field: "dateb" }).total, 2);
    assert.equal(search(event, { query: "", banks: ids }).total, 14);
    console.log("Демо · 14 записей · Тестенко: ПБ + ЦВК · после выключения ПБ: только ЦВК");
  } finally {
    try {
      close?.();
    } finally {
      if (priorDirectory === undefined) delete process.env.PORTABLE_EXECUTABLE_DIR;
      else process.env.PORTABLE_EXECUTABLE_DIR = priorDirectory;
      await fs.rm(directory, { recursive: true, force: true });
    }
  }
}
