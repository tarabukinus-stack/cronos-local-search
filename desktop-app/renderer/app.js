const api = window.cronosDesk;
const statusCard = document.getElementById("statusCard");
const statusTitle = document.getElementById("statusTitle");
const statusMessage = document.getElementById("statusMessage");
const statusDetails = document.getElementById("statusDetails");
const resultsNode = document.getElementById("results");
const queryNode = document.getElementById("query");
let loaded = false;
const tableFilter = document.getElementById("tableFilter");
const fieldFilter = document.getElementById("fieldFilter");
let catalog = [];
let banks = [];
const disabledBanks = new Set();
let activeSearch = {};
let searchVersion = 0;
let detailVersion = 0;
let currentPage = 1;
let totalPages = 1;

function setStatus(title, message, details = "", kind = "") {
  statusCard.className = "status-card" + (kind ? " " + kind : "");
  statusTitle.textContent = title;
  statusMessage.textContent = message;
  statusDetails.textContent = details;
}
function formatCount(value) {
  return Number(value || 0).toLocaleString("ru-RU");
}
function textNode(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text == null ? "" : String(text);
  return element;
}
function setOptions(select, placeholder, options) {
  const first = new Option(placeholder, "");
  select.replaceChildren(first, ...options.map(({ value, label }) => new Option(label, value)));
  select.disabled = options.length === 0;
}

function enabledBankIds() {
  return banks.filter(({ id }) => !disabledBanks.has(id)).map(({ id }) => id);
}

function updateFields(preferred = "") {
  const enabled = new Set(enabledBankIds());
  const sources = catalog.filter((table) => enabled.has(table.bank) && (!tableFilter.value || table.name === tableFilter.value));
  const fields = new Map();
  for (const table of sources) {
    for (const { key, label } of table.fields) {
      if (!fields.has(key)) fields.set(key, label);
    }
  }
  setOptions(fieldFilter, "Все поля", Array.from(fields, ([value, label]) => ({ value, label })));
  if (fields.has(preferred)) fieldFilter.value = preferred;
}

function updateBankFilters() {
  const selectedTable = tableFilter.value;
  const selectedField = fieldFilter.value;
  const ids = new Set(enabledBankIds());
  const names = [...new Set(catalog.filter((table) => ids.has(table.bank)).map((table) => table.name))];
  setOptions(tableFilter, "Все таблицы", names.map((name) => ({ value: name, label: name })));
  if (names.includes(selectedTable)) tableFilter.value = selectedTable;
  updateFields(selectedField);
  document.getElementById("sourceNote").textContent = ids.size + " из " + banks.length + " банков включено";
  document.getElementById("databaseName").textContent = formatCount(banks.length);
  document.getElementById("searchButton").disabled = ids.size === 0;
}

function renderBanks() {
  const list = document.getElementById("bankList");
  list.replaceChildren();
  document.getElementById("banksPanel").hidden = banks.length === 0;
  for (const bank of banks) {
    const label = textNode("label", "bank-toggle", "");
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = !disabledBanks.has(bank.id);
    check.addEventListener("change", () => {
      if (check.checked) disabledBanks.delete(bank.id);
      else disabledBanks.add(bank.id);
      api.toggleBank(bank.id, check.checked).catch(() => {});
      updateBankFilters();
      document.getElementById("exportButton").disabled = true;
      document.getElementById("pagination").hidden = true;
      if (enabledBankIds().length) search();
      else {
        ++searchVersion;
        showEmpty("Все банки выключены", "Включи нужный банк, чтобы продолжить поиск.");
        document.getElementById("resultSummary").textContent = "Все банки выключены.";
      }
    });
    label.append(check, textNode("span", "", bank.label));
    list.append(label);
  }
}

function recordTitle(record) {
  const fields = record.fields ?? {};
  const names = [fields.surname, fields.name, fields.middlename].filter(Boolean).join(" ");
  return names || fields["Ф.И.О."] || fields.phone || fields.address || fields.series || Object.values(fields).find(Boolean) || "Запись";
}

function showEmpty(title, message) {
  const box = textNode("div", "empty-state", "");
  box.append(textNode("div", "empty-symbol", "⌕"), textNode("strong", "", title), textNode("p", "", message));
  resultsNode.replaceChildren(box);
}
function renderRecord(record) {
  const card = textNode("article", "record-card", "");
  const head = textNode("div", "record-head", "");
  const icon = textNode("div", "record-icon", String(record.source || "T").slice(0, 2).toUpperCase());
  const headline = textNode("div", "", "");
  const fields = Object.entries(record.fields || {}).filter(([, value]) => String(value ?? "").trim() !== "");
  const firstValue = recordTitle(record);
  headline.append(textNode("div", "record-name", firstValue.slice(0, 160)));
  headline.append(textNode("div", "record-meta", "Таблица: " + (record.source || "Источник") + (record.bank ? " · " + record.bank : "")));
  head.append(icon, headline);
  const grid = textNode("div", "field-grid", "");
  fields.slice(0, 8).forEach(([label, value]) => {
    const item = textNode("div", "", "");
    item.append(textNode("div", "field-label", label), textNode("div", "field-value", value));
    grid.append(item);
  });
  const open = textNode("button", "open-record", "Открыть карточку →");
  open.type = "button";
  open.addEventListener("click", () => openDetails(record));
  card.append(head, grid, open);
  return card;
}
async function openDetails(record) {
  const version = ++detailVersion;
  const dialog = document.getElementById("recordDialog");
  document.getElementById("dialogTitle").textContent = recordTitle(record);
  document.getElementById("dialogSource").textContent = "Таблица: " + (record.source || "Источник") + (record.bank ? " · " + record.bank : "");
  const fieldsNode = document.getElementById("dialogFields");
  const fragment = document.createDocumentFragment();
  Object.entries(record.fields || {}).forEach(([label, value]) => {
    const item = textNode("div", "dialog-field", "");
    item.append(textNode("div", "field-label", label), textNode("div", "field-value", value));
    fragment.append(item);
  });
  fieldsNode.replaceChildren(fragment);
  const relatedSection = document.getElementById("dialogRelated");
  const relatedList = document.getElementById("dialogRelatedList");
  relatedSection.hidden = true;
  relatedList.replaceChildren();
  if (!dialog.open) dialog.showModal();
  try {
    const related = await api.related(record.bankId, record.recordIndex);
    if (version !== detailVersion || !dialog.open || !related.length) return;
    relatedSection.hidden = false;
    for (const row of related) {
      const button = textNode("button", "button button-secondary", row.source + " · " + recordTitle(row));
      button.type = "button";
      button.addEventListener("click", () => openDetails(row));
      relatedList.append(button);
    }
  } catch {
    if (version === detailVersion && dialog.open) {
      relatedSection.hidden = false;
      relatedList.textContent = "Не удалось загрузить связанные записи.";
    }
  }
}
function updatePagination(page, pages) {
  currentPage = page;
  totalPages = pages;
  const wrap = document.getElementById("pagination");
  wrap.hidden = false;
  document.getElementById("pageLabel").textContent = "Страница " + page + " из " + pages;
  document.getElementById("prevPage").disabled = page <= 1;
  document.getElementById("nextPage").disabled = page >= pages;
}
async function search(page = 1, useFilters = true) {
  if (!loaded) {
    setStatus("База не открыта", "Сначала нажми «Открыть базу» и выбери папку с Cronos или текстовыми выгрузками.", "", "error");
    return;
  }
  const version = ++searchVersion;
  if (useFilters) activeSearch = { query: queryNode.value.trim(), table: tableFilter.value, field: fieldFilter.value, banks: enabledBankIds() };
  const { query, table } = activeSearch;
  document.getElementById("exportButton").disabled = true;
  resultsNode.replaceChildren(textNode("div", "empty-state", "Ищу записи…"));
  const response = await api.search({ ...activeSearch, page });
  if (version !== searchVersion) return;
  if (!response.ok) {
    setStatus("Поиск не выполнен", response.reason || "Не удалось выполнить поиск.", "", "error");
    showEmpty("Поиск не выполнен", response.reason || "Проверь, что база открыта.");
    return;
  }
  document.getElementById("resultSummary").textContent =
    formatCount(response.total) + " записей" + (table ? " · " + table : "") + (query ? " · «" + query + "»" : "");
  document.getElementById("exportButton").disabled = response.total === 0;
  if (!response.records.length) {
    showEmpty("Ничего не найдено", "Попробуй изменить запрос.");
  } else {
    resultsNode.replaceChildren(...response.records.map(renderRecord));
  }
  updatePagination(response.page, response.pages);
}
async function openDatabase() {
  const button = document.getElementById("openDatabase");
  const previousExport = document.getElementById("exportButton").disabled;
  button.disabled = true;
  loaded = false;
  ++searchVersion;
  document.getElementById("searchButton").disabled = true;
  document.getElementById("exportButton").disabled = true;
  document.getElementById("bankList").inert = true;
  setStatus("Подключаю банки", "Выбери одну или несколько папок с файлами банка либо текстовыми выгрузками.");
  try {
    const response = await api.openDatabase();
    if (response.canceled) {
      document.getElementById("exportButton").disabled = previousExport;
      setStatus("Подключение отменено", "Папки не выбраны.");
      return;
    }
    const details = [...(response.warnings ?? []), response.logError].filter(Boolean).join("\n");
    if (!response.ok) {
      document.getElementById("exportButton").disabled = previousExport;
      setStatus(response.reason || "Не удалось подключить банк", details, "", "error");
      return;
    }

    banks = response.banks;
    catalog = response.catalog;
    renderBanks();
    document.getElementById("recordCount").textContent = formatCount(response.recordCount);
    document.getElementById("tableCount").textContent = formatCount(response.tableCount);
    document.getElementById("pagination").hidden = true;
    document.getElementById("resultSummary").textContent = "Нажми «Искать», чтобы вывести записи.";
    setStatus("Банки подключены", formatCount(response.recordCount) + " записей в " + formatCount(response.tableCount) + " таблицах.", details, "success");
    showEmpty("Банки готовы к поиску", "Пустой запрос покажет все записи из включённых банков.");
  } catch (error) {
    setStatus("Ошибка приложения", error.message || String(error), "", "error");
  } finally {
    button.disabled = false;
    document.getElementById("bankList").inert = false;
    loaded = banks.length > 0;
    updateBankFilters();
  }
}
api.onStatus((payload) => {
  if (payload?.message) setStatus("Обработка базы", payload.message, "Файлы обрабатываются только на этом компьютере.");
});

tableFilter.addEventListener("change", updateFields);
document.getElementById("openDatabase").addEventListener("click", openDatabase);
document.getElementById("searchForm").addEventListener("submit", (event) => { event.preventDefault(); search(1); });
document.getElementById("clearSearch").addEventListener("click", () => { queryNode.value = ""; queryNode.focus(); });
document.getElementById("prevPage").addEventListener("click", () => { if (currentPage > 1) search(currentPage - 1, false); });
document.getElementById("nextPage").addEventListener("click", () => { if (currentPage < totalPages) search(currentPage + 1, false); });
document.getElementById("closeDialog").addEventListener("click", () => document.getElementById("recordDialog").close());
document.getElementById("recordDialog").addEventListener("click", (event) => { if (event.target.id === "recordDialog") event.target.close(); });
document.getElementById("exportButton").addEventListener("click", async () => {
  const result = await api.exportResults(activeSearch);
  if (result.canceled) return;
  if (!result.ok) {
    setStatus("Не удалось сохранить CSV", result.reason || "Ошибка экспорта.", "", "error");
    return;
  }
  setStatus("Экспорт сохранён", "Записей: " + formatCount(result.count) + ". Файл: " + result.fileName, "Сохранение выполнено локально.", "success");
});
