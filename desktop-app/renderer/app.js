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

function updateFields() {
  const sources = tableFilter.value ? catalog.filter((table) => table.name === tableFilter.value) : catalog;
  const fields = new Map();
  for (const table of sources) {
    for (const { key, label } of table.fields) {
      if (!fields.has(key)) fields.set(key, label);
    }
  }
  setOptions(fieldFilter, "Все поля", Array.from(fields, ([value, label]) => ({ value, label })));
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
  headline.append(textNode("div", "record-meta", "Таблица: " + (record.source || "Источник")));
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
  document.getElementById("dialogSource").textContent = "Таблица: " + (record.source || "Источник");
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
    const related = await api.related(record.recordIndex);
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
  if (useFilters) activeSearch = { query: queryNode.value.trim(), table: tableFilter.value, field: fieldFilter.value };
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
  button.disabled = true;
  const canSearch = loaded;
  loaded = false;
  ++searchVersion;
  document.getElementById("searchButton").disabled = true;
  document.getElementById("exportButton").disabled = true;
  setStatus("Открываю базу", "Выбери папку с файлами CroBank.dat или с текстовым экспортом.");
  try {
    const response = await api.openDatabase();
    if (response.canceled) {
      loaded = canSearch;
      if (loaded) await search(currentPage, false);
      setStatus("Открытие отменено", "Папка базы не выбрана.");
      return;
    }
    if (!response.ok) {
      loaded = false;
      document.getElementById("recordCount").textContent = "—";
      document.getElementById("tableCount").textContent = "—";
      document.getElementById("databaseName").textContent = "—";
      setStatus(response.reason || "Не удалось открыть базу", response.details || "", response.hint || "", "error");
      showEmpty("База не открыта", response.reason || "Посмотри сообщение об ошибке выше.");
      document.getElementById("exportButton").disabled = true;
      return;
    }
    loaded = true;
    catalog = response.catalog ?? [];
    setOptions(tableFilter, "Все таблицы", catalog.map(({ name }) => ({ value: name, label: name })));
    updateFields();
    document.getElementById("pagination").hidden = true;
    queryNode.value = "";
    document.getElementById("recordCount").textContent = formatCount(response.recordCount);
    document.getElementById("tableCount").textContent = formatCount(response.tableCount);
    document.getElementById("databaseName").textContent = response.folderName;
    document.getElementById("sourceNote").textContent = response.tables.join(" · ");
    const kind = response.mode === "cronos" ? "Прямое чтение CroBank.dat" : "Текстовая выгрузка";
    setStatus("База открыта", kind + ": загружено " + formatCount(response.recordCount) + " записей из " + response.tableCount + " таблиц/файлов.", response.warnings?.join("\n") || response.note || "Данные находятся в памяти приложения до его закрытия.", "success");
    showEmpty("База готова", "Нажми «Искать» без запроса, чтобы показать все записи.");
    document.getElementById("resultSummary").textContent = "Нажми «Искать», чтобы вывести записи.";
    document.getElementById("exportButton").disabled = true;
  } catch (error) {
    loaded = false;
    setStatus("Ошибка приложения", error.message || String(error), "Проверь папку и повтори попытку.", "error");
  } finally {
    button.disabled = false;
    document.getElementById("searchButton").disabled = !loaded;
    if (!loaded) {
      catalog = [];
      setOptions(tableFilter, "Все таблицы", []);
      updateFields();
      document.getElementById("pagination").hidden = true;
    }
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
