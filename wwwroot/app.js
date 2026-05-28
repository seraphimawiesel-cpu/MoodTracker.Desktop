const DB_NAME = "bipolarMoodTracker";
const DB_VERSION = 1;
const ENTRY_STORE = "entries";
const SETTINGS_STORE = "settings";
const SQL_BRIDGE_TIMEOUT = 8000;

const defaultTriggers = ["Недосып", "Стресс", "Конфликт", "Перегруз", "Изоляция", "Смена рутины"];
const defaultSupportText = "Если есть риск причинить себе вред или ощущение, что вы не в безопасности, обратитесь за срочной помощью: местные экстренные службы, кризисная линия или близкий человек рядом.";
const crisisWords = ["суицид", "самоуб", "умереть", "не хочу жить", "самоповреж", "порез", "смерт"];

const state = {
  db: null,
  storageKind: "indexeddb",
  sqlRequests: new Map(),
  entries: [],
  settings: {
    theme: "light",
    medicationNames: "",
    customTriggers: "",
    supportText: defaultSupportText
  },
  chartDays: 30,
  deferredInstallPrompt: null
};

const form = document.querySelector("#entryForm");
const settingsForm = document.querySelector("#settingsForm");
const triggerGroup = document.querySelector("#triggerGroup");
const crisisNotice = document.querySelector("#crisisNotice");
const saveState = document.querySelector("#saveState");
const chart = document.querySelector("#moodChart");

const rangeIds = ["mood", "energy", "anxiety", "irritability"];

document.addEventListener("DOMContentLoaded", init);

async function init() {
  bindSqlBridge();
  state.db = await openStorage();
  state.settings = { ...state.settings, ...(await getSetting("profile")) };
  document.body.dataset.theme = state.settings.theme;

  document.querySelector("#date").value = todayKey();
  hydrateSettingsForm();
  renderTriggers();
  bindEvents();
  await loadEntries();
  await loadEntryForDate(document.querySelector("#date").value);
  updateRangeLabels();
  renderAll();
  registerServiceWorker();
}

function bindEvents() {
  form.addEventListener("submit", onEntrySubmit);
  form.addEventListener("input", () => {
    updateRangeLabels();
    updateCrisisNotice(readFormEntry(false));
  });
  document.querySelector("#date").addEventListener("change", (event) => loadEntryForDate(event.target.value));
  document.querySelector("#resetButton").addEventListener("click", resetCurrentDay);
  document.querySelector("#weekView").addEventListener("click", () => setChartDays(7));
  document.querySelector("#monthView").addEventListener("click", () => setChartDays(30));
  document.querySelector("#themeToggle").addEventListener("click", toggleTheme);
  settingsForm.addEventListener("submit", saveSettings);
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    state.deferredInstallPrompt = event;
    document.querySelector("#installButton").hidden = false;
  });
  document.querySelector("#installButton").addEventListener("click", promptInstall);
}

async function openStorage() {
  if (isSqlBridgeAvailable()) {
    await sendSql("ping");
    state.storageKind = "sqlite";
    return null;
  }

  state.storageKind = "indexeddb";
  return openIndexedDbDatabase();
}

function isSqlBridgeAvailable() {
  return Boolean(window.chrome?.webview?.postMessage);
}

function bindSqlBridge() {
  if (!window.chrome?.webview?.addEventListener) return;

  window.chrome.webview.addEventListener("message", (event) => {
    const message = event.data;
    if (!message || message.source !== "mood-tracker-sql" || !message.requestId) return;

    const pending = state.sqlRequests.get(message.requestId);
    if (!pending) return;

    window.clearTimeout(pending.timeout);
    state.sqlRequests.delete(message.requestId);

    if (message.ok) {
      pending.resolve(message.result ?? null);
    } else {
      pending.reject(new Error(message.error || "SQL storage error"));
    }
  });
}

function sendSql(action, payload = {}) {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
    const timeout = window.setTimeout(() => {
      state.sqlRequests.delete(requestId);
      reject(new Error(`SQL request timed out: ${action}`));
    }, SQL_BRIDGE_TIMEOUT);

    state.sqlRequests.set(requestId, { resolve, reject, timeout });
    window.chrome.webview.postMessage({
      source: "mood-tracker",
      requestId,
      action,
      payload
    });
  });
}

function openIndexedDbDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(ENTRY_STORE)) {
        db.createObjectStore(ENTRY_STORE, { keyPath: "date" });
      }
      if (!db.objectStoreNames.contains(SETTINGS_STORE)) {
        db.createObjectStore(SETTINGS_STORE, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function storeTransaction(storeName, mode = "readonly") {
  return state.db.transaction(storeName, mode).objectStore(storeName);
}

function getSetting(key) {
  if (state.storageKind === "sqlite") {
    return sendSql("getSetting", { key });
  }

  return new Promise((resolve, reject) => {
    const request = storeTransaction(SETTINGS_STORE).get(key);
    request.onsuccess = () => resolve(request.result?.value || null);
    request.onerror = () => reject(request.error);
  });
}

function putSetting(key, value) {
  if (state.storageKind === "sqlite") {
    return sendSql("putSetting", { key, value });
  }

  return new Promise((resolve, reject) => {
    const request = storeTransaction(SETTINGS_STORE, "readwrite").put({ key, value });
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

function putEntry(entry) {
  if (state.storageKind === "sqlite") {
    return sendSql("putEntry", { entry });
  }

  return new Promise((resolve, reject) => {
    const request = storeTransaction(ENTRY_STORE, "readwrite").put(entry);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

function deleteEntry(date) {
  if (state.storageKind === "sqlite") {
    return sendSql("deleteEntry", { date });
  }

  return new Promise((resolve, reject) => {
    const request = storeTransaction(ENTRY_STORE, "readwrite").delete(date);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

function getEntry(date) {
  if (state.storageKind === "sqlite") {
    return sendSql("getEntry", { date });
  }

  return new Promise((resolve, reject) => {
    const request = storeTransaction(ENTRY_STORE).get(date);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

function getAllEntries() {
  if (state.storageKind === "sqlite") {
    return sendSql("getAllEntries");
  }

  return new Promise((resolve, reject) => {
    const request = storeTransaction(ENTRY_STORE).getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

async function loadEntries() {
  state.entries = (await getAllEntries()).sort((a, b) => b.date.localeCompare(a.date));
}

async function loadEntryForDate(date) {
  const entry = await getEntry(date);
  if (entry) {
    fillForm(entry);
    setSaveState("Запись найдена");
  } else {
    fillForm(blankEntry(date));
    setSaveState("Новый день");
  }
  updateRangeLabels();
  updateCrisisNotice(readFormEntry(false));
}

async function onEntrySubmit(event) {
  event.preventDefault();
  const date = document.querySelector("#date").value;
  const existing = await getEntry(date);
  const now = new Date().toISOString();
  const entry = {
    ...readFormEntry(true),
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };

  await putEntry(entry);
  await loadEntries();
  renderAll();
  setSaveState("Сохранено");
}

function readFormEntry(includeDate) {
  const data = new FormData(form);
  return {
    ...(includeDate ? { date: data.get("date") } : {}),
    mood: Number(data.get("mood")),
    energy: Number(data.get("energy")),
    sleepHours: Number(data.get("sleepHours") || 0),
    sleepQuality: data.get("sleepQuality"),
    anxiety: Number(data.get("anxiety")),
    irritability: Number(data.get("irritability")),
    medsTaken: data.has("medsTaken"),
    medsMissed: data.has("medsMissed"),
    caffeine: data.has("caffeine"),
    alcohol: data.has("alcohol"),
    physicalActivity: data.has("physicalActivity"),
    hypomaniaSigns: data.getAll("hypomaniaSigns"),
    depressionSigns: data.getAll("depressionSigns"),
    triggers: data.getAll("triggers"),
    notableEvents: String(data.get("notableEvents") || "").trim(),
    notes: String(data.get("notes") || "").trim()
  };
}

function blankEntry(date) {
  return {
    date,
    mood: 0,
    energy: 4,
    sleepHours: 7,
    sleepQuality: "среднее",
    anxiety: 3,
    irritability: 3,
    medsTaken: false,
    medsMissed: false,
    caffeine: false,
    alcohol: false,
    physicalActivity: false,
    hypomaniaSigns: [],
    depressionSigns: [],
    triggers: [],
    notableEvents: "",
    notes: ""
  };
}

function fillForm(entry) {
  form.reset();
  document.querySelector("#date").value = entry.date;
  setValue("#mood", entry.mood);
  setValue("#energy", entry.energy);
  setValue("#sleepHours", entry.sleepHours);
  setValue("#sleepQuality", entry.sleepQuality);
  setValue("#anxiety", entry.anxiety);
  setValue("#irritability", entry.irritability);
  setChecked("#medsTaken", entry.medsTaken);
  setChecked("#medsMissed", entry.medsMissed);
  setChecked("#caffeine", entry.caffeine);
  setChecked("#alcohol", entry.alcohol);
  setChecked("#physicalActivity", entry.physicalActivity);
  setValue("#notableEvents", entry.notableEvents || "");
  setValue("#notes", entry.notes || "");
  checkValues("hypomaniaSigns", entry.hypomaniaSigns || []);
  checkValues("depressionSigns", entry.depressionSigns || []);
  checkValues("triggers", entry.triggers || []);
}

function setValue(selector, value) {
  document.querySelector(selector).value = value ?? "";
}

function setChecked(selector, value) {
  document.querySelector(selector).checked = Boolean(value);
}

function checkValues(name, selectedValues) {
  document.querySelectorAll(`input[name="${name}"]`).forEach((input) => {
    input.checked = selectedValues.includes(input.value);
  });
}

async function resetCurrentDay() {
  const date = document.querySelector("#date").value;
  await deleteEntry(date);
  await loadEntries();
  fillForm(blankEntry(date));
  updateRangeLabels();
  updateCrisisNotice(readFormEntry(false));
  renderAll();
  setSaveState("Очищено");
}

function renderTriggers() {
  const custom = state.settings.customTriggers
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const triggers = [...new Set([...defaultTriggers, ...custom])];
  triggerGroup.querySelectorAll("label").forEach((label) => label.remove());
  triggers.forEach((trigger) => {
    const label = document.createElement("label");
    label.innerHTML = `<input name="triggers" value="${escapeHtml(trigger)}" type="checkbox"> ${escapeHtml(trigger)}`;
    triggerGroup.append(label);
  });
}

function renderAll() {
  renderStats();
  renderChart();
  renderHistory();
}

function renderStats() {
  const recent = getRecentEntries(30);
  const statsGrid = document.querySelector("#statsGrid");
  if (!recent.length) {
    statsGrid.innerHTML = `<div class="empty-state">Пока нет сохраненных записей.</div>`;
    return;
  }

  const averageMood = average(recent.map((entry) => entry.mood));
  const averageSleep = average(recent.map((entry) => entry.sleepHours));
  const riskDays = recent.filter(isRiskEntry).length;

  statsGrid.innerHTML = [
    statCard("Среднее настроение", formatSigned(averageMood)),
    statCard("Средний сон", `${averageSleep.toFixed(1)} ч`),
    statCard("Дни риска", String(riskDays))
  ].join("");
}

function statCard(label, value) {
  return `<div class="stat-card"><span>${label}</span><strong>${value}</strong></div>`;
}

function renderChart() {
  const ctx = chart.getContext("2d");
  const width = chart.width;
  const height = chart.height;
  ctx.clearRect(0, 0, width, height);

  const entries = getContinuousEntries(state.chartDays);
  const styles = getComputedStyle(document.body);
  const colors = {
    grid: styles.getPropertyValue("--line").trim(),
    text: styles.getPropertyValue("--muted").trim(),
    mood: styles.getPropertyValue("--mood").trim(),
    sleep: styles.getPropertyValue("--sleep").trim(),
    energy: styles.getPropertyValue("--energy").trim()
  };

  const pad = { top: 24, right: 20, bottom: 34, left: 42 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = 1;
  ctx.font = "12px Segoe UI, sans-serif";
  ctx.fillStyle = colors.text;

  for (let i = 0; i <= 4; i += 1) {
    const y = pad.top + (plotH / 4) * i;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();
  }

  ctx.fillText("+3", 8, pad.top + 7);
  ctx.fillText("0", 18, pad.top + plotH / 2 + 7);
  ctx.fillText("-3", 10, pad.top + plotH + 7);

  drawSeries(ctx, entries, (entry) => entry?.mood, -3, 3, colors.mood, pad, plotW, plotH);
  drawSeries(ctx, entries, (entry) => entry?.sleepHours, 0, 12, colors.sleep, pad, plotW, plotH);
  drawSeries(ctx, entries, (entry) => entry?.energy, 0, 10, colors.energy, pad, plotW, plotH);

  const step = plotW / Math.max(entries.length - 1, 1);
  entries.forEach((item, index) => {
    if (index % Math.ceil(entries.length / 6) === 0 || index === entries.length - 1) {
      const x = pad.left + step * index;
      ctx.fillText(item.date.slice(5), x - 24, height - 8);
    }
  });
}

function drawSeries(ctx, entries, getValue, min, max, color, pad, plotW, plotH) {
  const step = plotW / Math.max(entries.length - 1, 1);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 4;
  ctx.beginPath();
  let started = false;

  entries.forEach((item, index) => {
    const value = getValue(item.entry);
    if (value === undefined || Number.isNaN(value)) {
      started = false;
      return;
    }
    const x = pad.left + step * index;
    const normalized = (value - min) / (max - min);
    const y = pad.top + plotH - normalized * plotH;
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
  });
  ctx.stroke();

  entries.forEach((item, index) => {
    const value = getValue(item.entry);
    if (value === undefined || Number.isNaN(value)) return;
    const x = pad.left + step * index;
    const normalized = (value - min) / (max - min);
    const y = pad.top + plotH - normalized * plotH;
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fill();
  });
}

function renderHistory() {
  const historyList = document.querySelector("#historyList");
  const entries = state.entries.slice(0, 10);
  if (!entries.length) {
    historyList.innerHTML = `<div class="empty-state">Сохраните первую запись, и она появится здесь.</div>`;
    return;
  }

  historyList.innerHTML = entries.map((entry) => {
    const tags = [...entry.triggers, ...entry.hypomaniaSigns, ...entry.depressionSigns].slice(0, 7);
    const routine = [
      entry.medsTaken ? "препараты приняты" : "",
      entry.medsMissed ? "пропуск приема" : "",
      entry.physicalActivity ? "активность" : "",
      entry.alcohol ? "алкоголь" : "",
      entry.caffeine ? "кофеин" : ""
    ].filter(Boolean);

    return `
      <article class="history-item ${isRiskEntry(entry) ? "is-risk" : ""}">
        <div class="history-item__top">
          <span class="history-date">${formatDate(entry.date)}</span>
          <button type="button" data-edit-date="${entry.date}">Открыть</button>
        </div>
        <div class="history-meta">Настроение ${formatSigned(entry.mood)} · сон ${entry.sleepHours} ч · энергия ${entry.energy}/10</div>
        <div class="history-tags">
          ${routine.map((item) => `<span class="tag">${escapeHtml(item)}</span>`).join("")}
          ${tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("")}
        </div>
      </article>
    `;
  }).join("");

  historyList.querySelectorAll("[data-edit-date]").forEach((button) => {
    button.addEventListener("click", async () => {
      document.querySelector("#date").value = button.dataset.editDate;
      await loadEntryForDate(button.dataset.editDate);
      document.querySelector("#checkinTitle").scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
}

function getRecentEntries(days) {
  const keys = new Set(lastDateKeys(days));
  return state.entries.filter((entry) => keys.has(entry.date));
}

function getContinuousEntries(days) {
  const byDate = new Map(state.entries.map((entry) => [entry.date, entry]));
  return lastDateKeys(days).map((date) => ({ date, entry: byDate.get(date) }));
}

function lastDateKeys(days) {
  const keys = [];
  const current = parseDateKey(todayKey());
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(current);
    date.setDate(current.getDate() - offset);
    keys.push(toDateKey(date));
  }
  return keys;
}

function isRiskEntry(entry) {
  const hypomaniaRisk = entry.mood >= 2 && entry.sleepHours < 5;
  const loadedHypomania = entry.hypomaniaSigns.length >= 3 && entry.energy >= 7;
  const depressionRisk = entry.mood <= -2 && entry.depressionSigns.length >= 2;
  const crisisRisk = hasCrisisSignal(entry);
  return hypomaniaRisk || loadedHypomania || depressionRisk || crisisRisk;
}

function hasCrisisSignal(entry) {
  const hasSevereCheckbox = entry.depressionSigns.includes("Мысли о смерти или самоповреждении");
  const note = `${entry.notes || ""} ${entry.notableEvents || ""}`.toLowerCase();
  return hasSevereCheckbox || crisisWords.some((word) => note.includes(word));
}

function updateCrisisNotice(entry) {
  crisisNotice.hidden = !hasCrisisSignal({
    ...entry,
    depressionSigns: entry.depressionSigns || [],
    hypomaniaSigns: entry.hypomaniaSigns || []
  });
  crisisNotice.textContent = state.settings.supportText || defaultSupportText;
}

function updateRangeLabels() {
  rangeIds.forEach((id) => {
    document.querySelector(`#${id}Value`).textContent = document.querySelector(`#${id}`).value;
  });
}

function setChartDays(days) {
  state.chartDays = days;
  document.querySelector("#weekView").classList.toggle("is-active", days === 7);
  document.querySelector("#monthView").classList.toggle("is-active", days === 30);
  renderChart();
}

async function toggleTheme() {
  state.settings.theme = document.body.dataset.theme === "dark" ? "light" : "dark";
  document.body.dataset.theme = state.settings.theme;
  await putSetting("profile", state.settings);
  renderChart();
}

function hydrateSettingsForm() {
  setValue("#medicationNames", state.settings.medicationNames || "");
  setValue("#customTriggers", state.settings.customTriggers || "");
  setValue("#supportText", state.settings.supportText || defaultSupportText);
}

async function saveSettings(event) {
  event.preventDefault();
  state.settings.medicationNames = document.querySelector("#medicationNames").value.trim();
  state.settings.customTriggers = document.querySelector("#customTriggers").value.trim();
  state.settings.supportText = document.querySelector("#supportText").value.trim() || defaultSupportText;
  await putSetting("profile", state.settings);
  renderTriggers();
  await loadEntryForDate(document.querySelector("#date").value);
  setSaveState("Настройки сохранены");
}

async function promptInstall() {
  if (!state.deferredInstallPrompt) return;
  state.deferredInstallPrompt.prompt();
  await state.deferredInstallPrompt.userChoice;
  state.deferredInstallPrompt = null;
  document.querySelector("#installButton").hidden = true;
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {
      setSaveState("Офлайн недоступен");
    });
  }
}

function average(values) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function formatSigned(value) {
  const rounded = Number(value.toFixed(1));
  return rounded > 0 ? `+${rounded}` : String(rounded);
}

function todayKey() {
  return toDateKey(new Date());
}

function toDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseDateKey(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function formatDate(key) {
  return parseDateKey(key).toLocaleDateString("ru-RU", {
    day: "2-digit",
    month: "short",
    weekday: "short"
  });
}

function setSaveState(text) {
  saveState.textContent = text;
  window.clearTimeout(setSaveState.timeout);
  setSaveState.timeout = window.setTimeout(() => {
    saveState.textContent = "Готово";
  }, 2200);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
