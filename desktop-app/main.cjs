const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const { appendFileSync, createReadStream, createWriteStream, rmSync } = require("node:fs");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { pipeline } = require("node:stream/promises");
const { setImmediate: yieldToApp } = require("node:timers/promises");
const { parse } = require("csv-parse");
const { tableName } = require("./bank-schema.cjs");
const { SearchStore } = require("./search-store.cjs");

let win;
let store;
let indexDirectory;
let busy = false;
const programDirectory = process.env.PORTABLE_EXECUTABLE_DIR || (app.isPackaged ? path.dirname(process.execPath) : __dirname);
const logPath = path.join(programDirectory, "CronosDesk.log");
let logError = "";

function log(level, message) {
  try {
    const time = new Date().toLocaleString("sv-SE");
    appendFileSync(logPath, "[" + time + "] " + level + " " + String(message).replace(/\r?\n/g, " | ") + "\n", "utf8");
    logError = "";
  } catch (error) {
    logError = "Не удалось записать CronosDesk.log: " + (error.code || error.message);
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: "#101821",
    title: "Cronos Desk",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
}

function status(event, message, kind = "info") {
  log(kind.toUpperCase(), message);
  if (!event.sender.isDestroyed()) event.sender.send("app:status", { message, kind });
}

async function runConverter(args, timeoutMs = 20 * 60 * 1000) {
  const converter = app.isPackaged
    ? path.join(process.resourcesPath, "tools", "croconvert.exe")
    : path.join(__dirname, "tools", "dist", "croconvert.exe");

  try {
    await fs.access(converter);
  } catch {
    throw new Error("Не найден локальный модуль чтения Cronos. Пересобери приложение или проверь комплектность установки.");
  }

  return await new Promise((resolve, reject) => {
    const child = spawn(converter, args, { windowsHide: true, env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" } });
    let stdout = "";
    let stderr = "";
    const limit = 16000;
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Попытка чтения превысила " + Math.round(timeoutMs / 60000) + " минут и была остановлена. Проверь размер базы и свободное место на диске."));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => { stdout = (stdout + chunk.toString()).slice(-limit); });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString()).slice(-limit); });
    child.on("error", (err) => { clearTimeout(timer); reject(new Error("Не удалось запустить модуль Cronos: " + err.message)); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else {
        const output = [stderr, stdout].filter(Boolean).join("\n").trim();
        reject(new Error(output || ("Модуль завершился с кодом " + code)));
      }
    });
  });
}



async function getStore() {
  if (store) return store;
  indexDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "cronosdesk-index-"));
  try {
    store = new SearchStore(path.join(indexDirectory, "records.sqlite"));
    log("INFO", store.indexed ? "Локальный полнотекстовый индекс создан." : "SQLite не поддерживает FTS5. Поиск будет выполняться сканированием.");
    return store;
  } catch (error) {
    await fs.rm(indexDirectory, { recursive: true, force: true });
    indexDirectory = undefined;
    throw error;
  }
}

async function textEncoding(filename) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for await (const chunk of createReadStream(filename)) {
    try {
      decoder.decode(chunk, { stream: true });
    } catch {
      return "windows-1251";
    }
  }
  try {
    decoder.decode();
    return "utf-8";
  } catch {
    return "windows-1251";
  }
}

async function detectDelimiter(filename, encoding) {
  const file = await fs.open(filename, "r");
  let first;
  try {
    const bytes = Buffer.alloc(65536);
    const { bytesRead } = await file.read(bytes);
    const text = new TextDecoder(encoding).decode(bytes.subarray(0, bytesRead));
    first = text.split(/\r?\n/, 1)[0] || "";
  } finally {
    await file.close();
  }
  const choices = ["|", "\t", ";", ","];
  return choices.sort((a, b) => first.split(b).length - first.split(a).length)[0];
}

async function importTable(database, bank, filename, event, fileLabel, converted = false) {
  const encoding = converted ? "utf-8" : await textEncoding(filename);
  const delimiter = converted ? "," : await detectDelimiter(filename, encoding);
  const decoder = new TextDecoder(encoding);
  let header;
  let source;
  const parser = parse({
    columns: (columns) => {
      header = columns.map((column) => column.trim());
      source = tableName(fileLabel, !converted, header);
      return header;
    },
    delimiter,
    bom: true,
    skip_empty_lines: true,
    relax_column_count: true,
    relax_quotes: true
  });
  let count = 0;
  await pipeline(
    createReadStream(filename),
    async function* decode(chunks) {
      for await (const chunk of chunks) yield decoder.decode(chunk, { stream: true });
      yield decoder.decode();
    },
    parser,
    async function consume(rows) {
      for await (const row of rows) {
        const fields = Object.fromEntries(Object.entries(row)
          .filter(([key]) => key)
          .map(([key, value]) => [key, String(value ?? "").trim()]));
        database.insert(bank, source, fields);
        count += 1;
        if (count % 5000 === 0) {
          status(event, "Индексирую " + fileLabel + " · " + count.toLocaleString("ru-RU") + " записей");
          await yieldToApp();
        }
      }
    }
  );
  if (!header?.some(Boolean)) throw new Error("Не найден заголовок таблицы.");
  database.addSource(bank, source, header.filter(Boolean));
}

async function verifyBankFiles(folder, files) {
  const map = new Map(files.map((name) => [name.toLowerCase(), name]));
  const required = ["crobank.dat", "crobank.tad", "croindex.dat", "croindex.tad", "crostru.dat", "crostru.tad"];
  const missing = required.filter((name) => !map.has(name));
  if (missing.length) throw new Error("В папке не хватает файлов Cronos: " + missing.join(", "));
  for (const name of required.filter((entry) => entry.endsWith(".dat"))) {
    const file = await fs.open(path.join(folder, map.get(name)), "r");
    try {
      const bytes = Buffer.alloc(8);
      const { bytesRead } = await file.read(bytes);
      if (bytesRead !== 8 || bytes.toString("ascii") !== "CroFile\0") {
        throw new Error(map.get(name) + " не содержит ожидаемую сигнатуру CroFile.");
      }
    } finally {
      await file.close();
    }
  }
}

async function importFolder(database, folder, event) {
  const absolute = await fs.realpath(folder);
  const entries = await fs.readdir(absolute, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  const texts = files.filter((name) => /\.(txt|csv|tsv)$/i.test(name) || /^[1-578]$/.test(name));
  const hasBank = files.some((file) => file.toLowerCase() === "crobank.dat");
  const label = path.basename(absolute) || absolute;
  const warnings = [];
  let tempRoot;
  let converted = false;
  let importDirectory = absolute;
  let importFiles = texts;
  try {
    if (hasBank) {
      try {
        await verifyBankFiles(absolute, files);
        status(event, "Читаю банк " + label + " через cronodump…");
        tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cronosdesk-export-"));
        importDirectory = path.join(tempRoot, "tables");
        await runConverter([absolute, importDirectory]);
        importFiles = (await fs.readdir(importDirectory)).filter((file) => file.toLowerCase().endsWith(".csv"));
        converted = importFiles.length > 0;
        if (!converted) throw new Error("Конвертер не нашёл читаемых таблиц.");
      } catch (error) {
        if (!texts.length) throw error;
        warnings.push(label + " · поиск будет идти по текстовым выгрузкам из этой папки.");
        importDirectory = absolute;
        importFiles = texts;
      }
    }
    if (!importFiles.length) throw new Error("В папке нет распознанных файлов банка или текстовых выгрузок.");

    const bank = database.startBank(process.platform === "win32" ? absolute.toLowerCase() : absolute, label);
    try {
      let loaded = 0;
      for (const file of importFiles) {
        status(event, "Читаю " + file + " · " + label);
        database.db.exec("SAVEPOINT import_table");
        try {
          await importTable(database, bank, path.join(importDirectory, file), event, file, converted);
          database.db.exec("RELEASE import_table");
          loaded += 1;
        } catch (error) {
          database.db.exec("ROLLBACK TO import_table; RELEASE import_table");
          warnings.push(file + " · " + String(error.message || error).slice(-500));
        }
      }
      if (!loaded) throw new Error(warnings.join("\n") || "Не удалось импортировать таблицы.");
      database.db.exec("COMMIT");
      log("INFO", "Банк подключён: " + label + " · файлов: " + loaded);
    } catch (error) {
      database.db.exec("ROLLBACK");
      throw error;
    }
    return warnings;
  } finally {
    if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

ipcMain.handle("db:open", async (event) => {
  if (busy) return { ok: false, reason: "Дождись завершения текущей операции." };
  busy = true;
  try {
    const selected = await dialog.showOpenDialog(win, {
      title: "Подключить папки банков",
      properties: ["openDirectory", "multiSelections"]
    });
    if (selected.canceled || !selected.filePaths.length) return { canceled: true };
    const database = await getStore();
    const warnings = [];
    let connected = 0;
    for (const folder of selected.filePaths) {
      try {
        warnings.push(...await importFolder(database, folder, event));
        connected += 1;
      } catch (error) {
        warnings.push(path.basename(folder) + " · " + String(error.message || error).slice(-1500));
      }
    }
    for (const warning of warnings) log("WARN", warning);
    return { ok: connected > 0, reason: "Не удалось подключить выбранные папки.", warnings, logError, ...database.describe() };
  } catch (error) {
    log("ERROR", error.message || error);
    return { ok: false, reason: "Ошибка подключения банка.", warnings: [String(error.message || error)], logError };
  } finally {
    busy = false;
  }
});

ipcMain.handle("db:search", (_event, payload = {}) => {
  if (busy || !store) return { ok: false, reason: "Подключи банк и дождись окончания импорта." };
  try {
    const result = store.search(payload, 80);
    log("INFO", "Поиск · банков включено: " + (payload.banks?.length ?? "все") + " · результатов: " + result.total + " · страница: " + result.page);
    return { ok: true, ...result };
  } catch (error) {
    log("ERROR", "Поиск · " + (error.message || error));
    return { ok: false, reason: "Ошибка поиска. Подробности в CronosDesk.log." };
  }
});

ipcMain.handle("db:toggle", (_event, id, enabled) => {
  if (!store || !Number.isSafeInteger(id)) return;
  const bank = store.db.prepare("SELECT label FROM banks WHERE id=?").get(id);
  if (bank) log("INFO", (enabled ? "Включён в поиск: " : "Исключён из поиска: ") + bank.label);
});

ipcMain.handle("db:related", (_event, index) => {
  if (busy || !store || !Number.isSafeInteger(index)) return [];
  try {
    return store.related(index);
  } catch (error) {
    log("ERROR", "Связанные записи · " + (error.message || error));
    throw error;
  }
});

function csvCell(value) {
  return '"' + String(value ?? "").replace(/"/g, '""') + '"';
}

ipcMain.handle("db:export", async (_event, payload = {}) => {
  if (busy || !store) return { ok: false, reason: "Подключи банк и дождись окончания импорта." };
  busy = true;
  try {
    const save = await dialog.showSaveDialog(win, {
      title: "Сохранить найденные записи",
      defaultPath: "CronosDesk-export.csv",
      filters: [{ name: "CSV", extensions: ["csv"] }]
    });
    if (save.canceled || !save.filePath) return { canceled: true };
    const columns = store.columns(payload);
    let count = 0;
    function* generate() {
      yield "\uFEFF" + ["Банк", "Таблица", ...columns].map(csvCell).join(";") + "\r\n";
      for (const raw of store.exportRows(payload)) {
        const row = store.row(raw);
        yield [row.bank, row.source, ...columns.map((column) => row.fields[column])].map(csvCell).join(";") + "\r\n";
        count += 1;
      }
    }
    await pipeline(generate(), createWriteStream(save.filePath, { encoding: "utf8" }));
    log("INFO", "Сохранён CSV: " + path.basename(save.filePath) + " · записей: " + count);
    return { ok: true, count, fileName: path.basename(save.filePath) };
  } catch (error) {
    log("ERROR", "Экспорт CSV · " + (error.message || error));
    return { ok: false, reason: String(error.message || error) };
  } finally {
    busy = false;
  }
});

app.whenReady().then(() => {
  log("INFO", "Cronos Desk запущен, версия " + app.getVersion());
  createWindow();
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
app.on("will-quit", () => {
  log("INFO", "Cronos Desk закрыт.");
  if (store) store.close();
  if (indexDirectory) {
    try { rmSync(indexDirectory, { recursive: true, force: true }); } catch {}
  }
});
