const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { parse } = require("csv-parse/sync");

let win;
let records = [];
let tableNames = [];
let currentFolderName = "";
let cronosInstallFolder = "";
let lastQuery = null;
let lastMatches = [];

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
  const fields = {};
  for (const [key, value] of Object.entries(raw)) {
    const label = String(key ?? "").replace(/^\ufeff/, "").trim();
    if (!label) continue;
    fields[label] = value == null ? "" : String(value).trim();
  }
  return { source, fields };
}

async function readTextExport(filePath) {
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
  return parsed.map((row) => cleanRecord(path.basename(filePath), row));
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


async function recoverKOD(sourceFolder, useSystem, event, label) {
  const fixes = new Set();
  const summaries = [];
  for (let round = 0; round < 3; round++) {
    status(event, label + (round ? " — применяю подсказки " + round + "/2…" : "…"));
    const args = ["crack", "strucrack"];
    if (useSystem) args.push("--sys");
    args.push("--width", "24");
    for (const fix of fixes) args.push("--fix", fix);
    args.push(sourceFolder);

    let result;
    try {
      result = await runConverter(args, 3 * 60 * 1000);
    } catch (error) {
      summaries.push(String(error.message || error).slice(-4000));
      break;
    }

    const key = result.stdout.match(/(?:^|\s)([0-9a-f]{512})(?:\s|$)/i)?.[1];
    if (key) return { key, summary: "" };

    const output = [result.stdout, result.stderr].filter(Boolean).join("\n");
    const hints = [...output.matchAll(/-f\s+([0-9a-f]{4}=[^\s]+|[0-9a-f]{6})/gi)].map((match) => match[1]);
    const added = hints.filter((fix) => !fixes.has(fix));
    for (const fix of added) fixes.add(fix);

    const usefulLines = output.split(/\r?\n/)
      .filter((line) => /Found |Add the following switches|^-f |Ambiguous result|entries unsolved|KOD estimate|recovered KOD|header rejects/i.test(line))
      .filter((line) => !/KOD estimate/i.test(line))
      .slice(0, 40);
    summaries.push(usefulLines.join("\n") || "Автоматически определить полный ключ не удалось.");
    if (!added.length) break;
  }
  return { key: "", summary: summaries.filter(Boolean).join("\n") };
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
    tables.push(entry.name);
    for (const row of parsed) loaded.push(cleanRecord(entry.name, row));
  }
  return { loaded, tables };
}

async function convertCronosFolder(folder, tempRoot, event, systemFolder = "") {
  const reports = [];
  const standardDir = path.join(tempRoot, "standard");
  status(event, "Пробую обычное чтение базы…");
  try {
    const logs = await runConverter(["export", "--csv", "--no-files", "-o", standardDir, folder], 20 * 60 * 1000);
    const imported = await readConvertedTables(standardDir);
    if (imported.tables.length) return { imported, logs, mode: "standard" };
    const log = [logs.stderr, logs.stdout].filter(Boolean).join("\n").trim();
    reports.push("standard: Конвертер завершился, но не нашёл таблиц." + (log ? "\n" + log.slice(-5000) : ""));
  } catch (error) {
    reports.push("standard: " + String(error.message || error).slice(-5000));
  }

  if (reports.some((report) => /mismatched_kod/i.test(report))) {
    const error = new Error("Конвертер обнаружил несовпадение KOD в CroStru.dat.");
    error.code = "CRONOS_KOD_MISMATCH";
    throw error;
  }

  const legacyDir = path.join(tempRoot, "cronodump");
  status(event, "Пробую прочитать базу через cronodump…");
  try {
    const logs = await runConverter(["legacy-csv", folder, legacyDir], 5 * 60 * 1000);
    const imported = await readConvertedTables(legacyDir);
    if (imported.tables.length) return { imported, logs, mode: "cronodump" };
    reports.push("cronodump: таблицы не найдены.");
  } catch (error) {
    reports.push("cronodump: " + String(error.message || error).slice(-3000));
  }

  if (systemFolder) {
    const recovery = await recoverKOD(systemFolder, true, event, "Восстанавливаю ключ по CroSys");
    if (recovery.key) {
      try {
        const outputDir = path.join(tempRoot, "sys-kod");
        const logs = await runConverter(["export", "--csv", "--no-files", "--kod", recovery.key, "-o", outputDir, folder], 20 * 60 * 1000);
        const imported = await readConvertedTables(outputDir);
        if (imported.tables.length) return { imported, logs, mode: "CroSys" };
        reports.push("CroSys: ключ найден, но таблицы не выгрузились.");
      } catch (error) {
        reports.push("CroSys: ключ найден, ошибка выгрузки: " + String(error.message || error).slice(-3000));
      }
    } else {
      reports.push("CroSys: " + recovery.summary);
    }
  } else {
    reports.push("CroSys: папка Cronos не выбрана; укажи её кнопкой «Папка Cronos», чтобы проверить CroSys.dat.");
  }

  const struRecovery = await recoverKOD(folder, false, event, "Восстанавливаю ключ по CroStru");
  if (struRecovery.key) {
    try {
      const outputDir = path.join(tempRoot, "stru-kod");
      const logs = await runConverter(["export", "--csv", "--no-files", "--kod", struRecovery.key, "-o", outputDir, folder], 20 * 60 * 1000);
      const imported = await readConvertedTables(outputDir);
      if (imported.tables.length) return { imported, logs, mode: "CroStru" };
      reports.push("CroStru: ключ найден, но таблицы не выгрузились.");
    } catch (error) {
      reports.push("CroStru: ключ найден, ошибка выгрузки: " + String(error.message || error).slice(-3000));
    }
  } else {
    reports.push("CroStru: " + struRecovery.summary);
  }

  const outputDir = path.join(tempRoot, "dbcrack");
  try {
    status(event, "Пробую восстановить ключ по CroBank/CroIndex…");
    const logs = await runConverter(["export", "--csv", "--no-files", "--crack", "dbcrack", "-o", outputDir, folder], 5 * 60 * 1000);
    const imported = await readConvertedTables(outputDir);
    if (imported.tables.length) return { imported, logs, mode: "dbcrack" };
    reports.push("dbcrack: Конвертер завершился, но не нашёл таблиц.");
  } catch (error) {
    reports.push("dbcrack: " + String(error.message || error).slice(-4000));
  }

  throw new Error(reports.join("\n\n"));
}

function makeSearch(query) {
  const q = normalize(query);
  const matches = [];
  for (const record of records) {
    if (!q || Object.values(record.fields).some((value) => normalize(value).includes(q))) matches.push(record);
  }
  lastQuery = q;
  lastMatches = matches;
  return matches;
}

ipcMain.handle("cronos:select-install-folder", async () => {
  const result = await dialog.showOpenDialog(win, { title: "Выбери папку программы Cronos с CroSys.dat", properties: ["openDirectory"] });
  if (result.canceled || !result.filePaths.length) return { canceled: true };
  const folder = result.filePaths[0];
  const names = new Set((await fs.readdir(folder, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name.toLowerCase()));
  const missing = ["crosys.dat", "crosys.tad"].filter((name) => !names.has(name));
  if (missing.length) return { ok: false, reason: "В выбранной папке нет " + missing.join(" и ") + ". Выбери папку Cronos, где лежат файлы CroSys." };
  cronosInstallFolder = folder;
  return { ok: true, folderName: path.basename(folder) };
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
  const textFiles = localFiles.filter((name) => /\.(txt|csv|tsv)$/i.test(name));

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
      const result = await convertCronosFolder(folder, tempRoot, event, cronosInstallFolder);
      records = result.imported.loaded;
      tableNames = result.imported.tables;
      currentFolderName = path.basename(folder);
      lastQuery = null;
      lastMatches = [];
      status(event, "База прочитана: " + records.length.toLocaleString("ru-RU") + " записей.");
      const recoveryNote = result.mode === "cronodump"
        ? "База прочитана через cronodump. "
        : result.mode === "standard" ? "" : "Использован режим восстановления: " + result.mode + ". ";
      return { ok: true, mode: "cronos", folderName: currentFolderName, fileCount: cronosFiles.length, tableCount: tableNames.length, recordCount: records.length, tables: tableNames, note: recoveryNote + (result.logs.stderr.trim() || "") };
    } catch (error) {
      records = [];
      tableNames = [];
      currentFolderName = "";
      lastQuery = null;
      lastMatches = [];
      if (error.code !== "CRONOS_KOD_MISMATCH") {
        return {
          ok: false,
          reason: "Не удалось прочитать CroBank.dat выбранным способом.",
          details: String(error.message || error),
          hint: "Проверь, что выбран полный комплект файлов одной базы. Для защищённой базы дополнительно нажми «Папка Cronos» и укажи папку установки с CroSys.dat и CroSys.tad."
        };
      }
      bankReadError = {
        ok: false,
        reason: "Банк Cronos не открылся из-за несовпадения KOD.",
        details: error.message,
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
        const rows = await readTextExport(path.join(folder, filename));
        loaded.push(...rows);
        tables.push(filename);
      } catch (error) {
        failures.push(filename + ": " + (error.message || error));
      }
    }
    if (!loaded.length) {
      return { ok: false, reason: "Текстовые файлы найдены, но ни один не удалось разобрать.", details: failures.join("\n") || "Не найден заголовок таблицы.", hint: bankReadError?.hint };
    }
    records = loaded;
    tableNames = tables;
    currentFolderName = path.basename(folder);
    lastQuery = null;
    lastMatches = [];
    status(event, "Текстовые выгрузки открыты: " + records.length.toLocaleString("ru-RU") + " записей.");
    const warnings = bankReadError
      ? ["Банк .dat не открылся из-за несовпадения KOD. Поиск идёт по текстовым выгрузкам из этой папки.", ...failures]
      : failures;
    return { ok: true, mode: "text", folderName: currentFolderName, fileCount: textFiles.length, tableCount: tableNames.length, recordCount: records.length, tables: tableNames, warnings };
  }

  return {
    ok: false,
    reason: "В папке не нашёл CroBank.dat и текстовых таблиц.",
    details: "Найдено файлов Cronos .dat/.tad: " + cronosFiles.length + ". Для прямого открытия выбери полную папку базы с CroBank.dat; для выгрузок подойдут .txt, .csv или .tsv."
  };
});

ipcMain.handle("db:search", async (_event, payload = {}) => {
  if (!records.length) return { ok: false, reason: "Сначала открой папку базы." };
  const query = String(payload.query ?? "");
  const page = Math.max(1, Number(payload.page) || 1);
  const pageSize = 80;
  const matches = makeSearch(query);
  return {
    ok: true,
    query: normalize(query),
    total: matches.length,
    page,
    pageSize,
    pages: Math.max(1, Math.ceil(matches.length / pageSize)),
    records: matches.slice((page - 1) * pageSize, page * pageSize),
    tables: tableNames,
    folderName: currentFolderName
  };
});

function csvCell(value) {
  const text = String(value ?? "");
  return '"' + text.replace(/"/g, '""') + '"';
}

ipcMain.handle("db:export", async (_event, query = "") => {
  if (!records.length) return { ok: false, reason: "Сначала открой базу." };
  const matches = makeSearch(query);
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