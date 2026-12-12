const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { parse } = require("csv-parse/sync");
const { tableName, fieldKey, buildCatalog, buildLinks, relatedRecords } = require("./bank-schema.cjs");

let win;
let records = [];
let tableNames = [];
let currentFolderName = "";
let recordLinks = new Map();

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
  if (!event.sender.isDestroyed()) event.sender.send("app:status", { message, kind });
}

function normalize(value) {
  return String(value ?? "").normalize("NFKC").toLocaleLowerCase("ru").trim();
}

function decodeText(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString("utf8");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder("windows-1251").decode(buffer);
  }
}

function detectDelimiter(text) {
  const first = text.split(/\r?\n/, 1)[0] || "";
  const choices = ["|", "\t", ";", ","];
  return choices.sort((a, b) => first.split(b).length - first.split(a).length)[0];
}

function cleanRecord(source, raw) {
  const fields = Object.create(null);
  for (const [key, value] of Object.entries(raw)) {
    const label = String(key ?? "").replace(/^\ufeff/, "").trim();
    if (!label) continue;
    fields[label] = value == null ? "" : String(value).trim();
  }
  return { source, fields };
}

async function readTextExport(filePath, source) {
  const buffer = await fs.readFile(filePath);
  const text = decodeText(buffer);
  const delimiter = detectDelimiter(text);
  const parsed = parse(text, {
    columns: true,
    delimiter,
    bom: true,
    skip_empty_lines: true,
    relax_column_count: true,
    relax_quotes: true,
    trim: false
  });
  return parsed.map((row) => cleanRecord(source, row));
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


async function readConvertedTables(outputDir) {
  let entries = [];
  try {
    entries = await fs.readdir(outputDir, { withFileTypes: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const csvFiles = entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".csv"));
  const loaded = [];
  const tables = [];
  for (const entry of csvFiles) {
    const filePath = path.join(outputDir, entry.name);
    const text = decodeText(await fs.readFile(filePath));
    const parsed = parse(text, {
      columns: true,
      bom: true,
      skip_empty_lines: true,
      relax_column_count: true,
      relax_quotes: true
    });
    const source = tableName(entry.name);
    if (!tables.includes(source)) tables.push(source);
    for (const row of parsed) loaded.push(cleanRecord(source, row));
  }
  return { loaded, tables };
}

async function convertCronosFolder(folder, tempRoot, event) {
  const outputDir = path.join(tempRoot, "tables");
  status(event, "Читаю банк через cronodump…");
  const logs = await runConverter([folder, outputDir]);
  const imported = await readConvertedTables(outputDir);
  if (!imported.tables.length) throw new Error("cronodump не нашёл читаемых таблиц.");
  return { imported, logs };
}

function makeSearch(payload) {
  const query = normalize(payload.query);
  const table = String(payload.table ?? "");
  const field = String(payload.field ?? "");
  const matches = [];
  for (const [index, record] of records.entries()) {
    if (table && record.source !== table) continue;
    const fields = Object.entries(record.fields);
    if (field && !fields.some(([label]) => fieldKey(label) === field)) continue;
    const nameParts = ["surname", "name", "middlename"]
      .map((name) => fields.find(([label]) => fieldKey(label) === name)?.[1])
      .filter(Boolean);
    const matchingField = fields.some(([label, value]) =>
      (!field || fieldKey(label) === field) && normalize(value).includes(query));
    if (!query || matchingField || (!field && nameParts.length > 1 && normalize(nameParts.join(" ")).includes(query))) {
      matches.push(index);
    }
  }
  return matches;
}

ipcMain.handle("db:related", (_event, index) => {
  if (!Number.isInteger(index) || !records[index]) return [];
  return relatedRecords(records, recordLinks, index);
});

ipcMain.handle("db:open", async (event) => {
  const result = await dialog.showOpenDialog(win, { title: "Выбери папку базы Cronos", properties: ["openDirectory"] });
  if (result.canceled || !result.filePaths.length) return { canceled: true };

  const folder = result.filePaths[0];
  status(event, "Проверяю файлы базы…");
  const entries = await fs.readdir(folder, { withFileTypes: true });
  const localFiles = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  const lower = new Set(localFiles.map((name) => name.toLowerCase()));
  const cronosFiles = localFiles.filter((name) => /\.(dat|tad)$/i.test(name));
  const bankFile = [...lower].find((name) => name === "crobank.dat");
  const textFiles = localFiles.filter((name) => /\.(txt|csv|tsv)$/i.test(name) || /^[1-578]$/.test(name));

  let bankReadError;
  if (bankFile) {
    const required = ["crobank.dat", "crobank.tad", "croindex.dat", "croindex.tad", "crostru.dat", "crostru.tad"];
    const missing = required.filter((name) => !lower.has(name));
    if (missing.length) {
      return { ok: false, reason: "Найдены файлы Cronos, но комплект базы неполный.", details: "В папке не хватает: " + missing.join(", ") + ". Выбери папку, где лежат все три пары файлов одной базы: CroBank, CroIndex и CroStru." };
    }
    for (const expectedName of ["crobank.dat", "croindex.dat", "crostru.dat"]) {
      const actualName = localFiles.find((name) => name.toLowerCase() === expectedName);
      const header = await fs.open(path.join(folder, actualName), "r");
      try {
        const bytes = Buffer.alloc(8);
        const { bytesRead } = await header.read(bytes, 0, 8, 0);
        if (bytesRead < 8 || !(bytes.subarray(0, 7).toString("ascii") === "CroFile" && bytes[7] === 0)) {
          return {
            ok: false,
            reason: actualName + " не похож на файл данных Cronos.",
            details: "В начале файла нет сигнатуры CroFile. Возможно, выбран не тот файл или вместо " + actualName + " приложено изображение/другой файл. Выбери оригинальную папку базы Cronos."
          };
        }
      } finally {
        await header.close();
      }
    }
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cronosdesk-"));
    try {
      const result = await convertCronosFolder(folder, tempRoot, event);
      records = result.imported.loaded;
      tableNames = result.imported.tables;
      currentFolderName = path.basename(folder);
      recordLinks = buildLinks(records);
      status(event, "База прочитана: " + records.length.toLocaleString("ru-RU") + " записей.");
      return { ok: true, mode: "cronos", folderName: currentFolderName, fileCount: cronosFiles.length, tableCount: tableNames.length, recordCount: records.length, tables: tableNames, catalog: buildCatalog(tableNames, records), note: result.logs.stderr.trim() || "Таблицы прочитаны через cronodump." };
    } catch (error) {
      records = [];
      tableNames = [];
      currentFolderName = "";
      recordLinks = new Map();
      bankReadError = {
        ok: false,
        reason: "cronodump не смог открыть банк Cronos.",
        details: String(error.message || error).slice(-5000),
        hint: "Открой этот банк в штатном Cronos и выгрузи нужные таблицы в TXT или CSV. Затем выбери папку с выгрузками в Cronos Desk."
      };
      if (!textFiles.length) return bankReadError;
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    }
  }

  if (textFiles.length) {
    status(event, "Читаю текстовые выгрузки локально…");
    const loaded = [];
    const tables = [];
    const failures = [];
    for (const filename of textFiles) {
      try {
        const source = tableName(filename, true);
        const rows = await readTextExport(path.join(folder, filename), source);
        for (const row of rows) loaded.push(row);
        if (!tables.includes(source)) tables.push(source);
      } catch (error) {
        failures.push(filename + ": " + (error.message || error));
      }
    }
    if (!tables.length) {
      return { ok: false, reason: "Текстовые файлы найдены, но ни один не удалось разобрать.", details: failures.join("\n") || "Не найден заголовок таблицы.", hint: bankReadError?.hint };
    }
    records = loaded;
    tableNames = tables;
    currentFolderName = path.basename(folder);
    recordLinks = buildLinks(records);
    status(event, "Текстовые выгрузки открыты: " + records.length.toLocaleString("ru-RU") + " записей.");
    const warnings = bankReadError
      ? ["cronodump не смог открыть банк .dat. Поиск идёт по текстовым выгрузкам из этой папки.", ...failures]
      : failures;
    return { ok: true, mode: "text", folderName: currentFolderName, fileCount: textFiles.length, tableCount: tableNames.length, recordCount: records.length, tables: tableNames, catalog: buildCatalog(tableNames, records), warnings };
  }

  return {
    ok: false,
    reason: "В папке не нашёл CroBank.dat и текстовых таблиц.",
    details: "Найдено файлов Cronos .dat/.tad: " + cronosFiles.length + ". Для прямого открытия выбери полную папку базы с CroBank.dat; для выгрузок подойдут .txt, .csv или .tsv."
  };
});

ipcMain.handle("db:search", async (_event, payload = {}) => {
  if (!tableNames.length) return { ok: false, reason: "Сначала открой папку базы." };
  const query = String(payload.query ?? "");
  const page = Math.max(1, Math.trunc(Number(payload.page)) || 1);
  const pageSize = 80;
  const matches = makeSearch(payload);
  return {
    ok: true,
    query: normalize(query),
    total: matches.length,
    page,
    pageSize,
    pages: Math.max(1, Math.ceil(matches.length / pageSize)),
    records: matches.slice((page - 1) * pageSize, page * pageSize).map((index) => ({ ...records[index], recordIndex: index })),
    tables: tableNames,
    folderName: currentFolderName
  };
});

function csvCell(value) {
  const text = String(value ?? "");
  return '"' + text.replace(/"/g, '""') + '"';
}

ipcMain.handle("db:export", async (_event, payload = {}) => {
  if (!tableNames.length) return { ok: false, reason: "Сначала открой базу." };
  const matches = makeSearch(payload).map((index) => records[index]);
  const columns = [...new Set(["Источник", ...matches.flatMap((record) => Object.keys(record.fields))])];
  const header = columns.map(csvCell).join(";");
  const rows = matches.map((record) => columns.map((column) => csvCell(column === "Источник" ? record.source : record.fields[column] ?? "")).join(";"));
  const save = await dialog.showSaveDialog(win, {
    title: "Сохранить найденные записи",
    defaultPath: "CronosDesk-export.csv",
    filters: [{ name: "CSV", extensions: ["csv"] }]
  });
  if (save.canceled || !save.filePath) return { canceled: true };
  await fs.writeFile(save.filePath, "\ufeff" + [header, ...rows].join("\r\n"), "utf8");
  return { ok: true, count: matches.length, fileName: path.basename(save.filePath) };
});

app.whenReady().then(createWindow);
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });