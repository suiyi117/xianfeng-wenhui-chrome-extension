"use strict";

const LIST_URL = "https://tougao.12371.cn/tuijian.php";
const ALLOWED_ORIGIN = "https://tougao.12371.cn";
const NOTICE_TID = "3208646";
const MAX_HISTORY = 2000;
const HANDLE_DB_NAME = "wenhui-file-handles";
const HANDLE_STORE_NAME = "handles";
const OUTPUT_HANDLE_KEY = "output-directory";

const DEFAULT_SETTINGS = {
  saveMode: "downloads",
  folder: "先锋文汇",
  conflictAction: "uniquify",
  requestDelay: 100,
  skipHistory: true,
  prefixDate: false,
  includeByline: true,
  includeDate: true,
  includeUrl: true,
  concurrency: 6,
};

const state = {
  articles: [],
  history: {},
  settings: { ...DEFAULT_SETTINGS },
  scanning: false,
  downloading: false,
  paused: false,
  cancelled: false,
  failed: [],
  scanController: null,
  downloadController: null,
  directoryHandle: null,
  writeChain: Promise.resolve(),
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const elements = {
  tabs: $$(".tab"),
  panels: $$(".tab-panel"),
  startPage: $("#start-page"),
  pageCount: $("#page-count"),
  concurrency: $("#concurrency"),
  scanButton: $("#scan-button"),
  cancelScanButton: $("#cancel-scan-button"),
  filterCard: $("#filter-card"),
  scanSummary: $("#scan-summary"),
  keywordFilter: $("#keyword-filter"),
  dateFrom: $("#date-from"),
  dateTo: $("#date-to"),
  historyFilter: $("#history-filter"),
  selectAllButton: $("#select-all-button"),
  invertButton: $("#invert-button"),
  clearSelectionButton: $("#clear-selection-button"),
  selectionCount: $("#selection-count"),
  exportCsvButton: $("#export-csv-button"),
  taskCard: $("#task-card"),
  taskTitle: $("#task-title"),
  taskCounter: $("#task-counter"),
  taskProgress: $("#task-progress"),
  taskStatus: $("#task-status"),
  pauseButton: $("#pause-button"),
  cancelDownloadButton: $("#cancel-download-button"),
  retryButton: $("#retry-button"),
  resultsToolbar: $("#results-toolbar"),
  visibleCount: $("#visible-count"),
  downloadedHint: $("#downloaded-hint"),
  downloadSelectedButton: $("#download-selected-button"),
  articleList: $("#article-list"),
  emptyResults: $("#empty-results"),
  currentUrl: $("#current-url"),
  detectCurrentButton: $("#detect-current-button"),
  downloadCurrentButton: $("#download-current-button"),
  currentStatus: $("#current-status"),
  historySummary: $("#history-summary"),
  historySearch: $("#history-search"),
  historyList: $("#history-list"),
  emptyHistory: $("#empty-history"),
  exportHistoryButton: $("#export-history-button"),
  clearHistoryButton: $("#clear-history-button"),
  saveModeDownloads: $("#save-mode-downloads"),
  saveModeCustom: $("#save-mode-custom"),
  customFolderPanel: $("#custom-folder-panel"),
  customFolderName: $("#custom-folder-name"),
  customFolderPermission: $("#custom-folder-permission"),
  folderPermissionBadge: $("#folder-permission-badge"),
  chooseFolderButton: $("#choose-folder-button"),
  reauthorizeFolderButton: $("#reauthorize-folder-button"),
  forgetFolderButton: $("#forget-folder-button"),
  downloadFolder: $("#download-folder"),
  folderHelp: $("#folder-help"),
  conflictAction: $("#conflict-action"),
  requestDelay: $("#request-delay"),
  skipHistory: $("#skip-history"),
  prefixDate: $("#prefix-date"),
  includeByline: $("#include-byline"),
  includeDate: $("#include-date"),
  includeUrl: $("#include-url"),
  saveSettingsButton: $("#save-settings-button"),
  settingsStatus: $("#settings-status"),
  toast: $("#toast"),
};

function normalizeText(value) {
  return String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function positiveInteger(value, label, maximum = null) {
  const number = Number.parseInt(value, 10);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`${label}必须是大于 0 的整数`);
  }
  if (maximum !== null && number > maximum) {
    throw new Error(`${label}不能超过 ${maximum}`);
  }
  return number;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function openHandleDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(HANDLE_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(HANDLE_STORE_NAME)) {
        database.createObjectStore(HANDLE_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("无法打开目录授权存储"));
  });
}

async function getStoredDirectoryHandle() {
  const database = await openHandleDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction(HANDLE_STORE_NAME, "readonly")
        .objectStore(HANDLE_STORE_NAME)
        .get(OUTPUT_HANDLE_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error("无法读取目录授权"));
    });
  } finally {
    database.close();
  }
}

async function storeDirectoryHandle(handle) {
  const database = await openHandleDatabase();
  try {
    await new Promise((resolve, reject) => {
      const request = database.transaction(HANDLE_STORE_NAME, "readwrite")
        .objectStore(HANDLE_STORE_NAME)
        .put(handle, OUTPUT_HANDLE_KEY);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error("无法保存目录授权"));
    });
  } finally {
    database.close();
  }
}

async function deleteStoredDirectoryHandle() {
  const database = await openHandleDatabase();
  try {
    await new Promise((resolve, reject) => {
      const request = database.transaction(HANDLE_STORE_NAME, "readwrite")
        .objectStore(HANDLE_STORE_NAME)
        .delete(OUTPUT_HANDLE_KEY);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error("无法删除目录授权"));
    });
  } finally {
    database.close();
  }
}

async function directoryPermission(handle) {
  if (!handle) return "none";
  try {
    return await handle.queryPermission({ mode: "readwrite" });
  } catch {
    return "prompt";
  }
}

function currentSaveMode() {
  return elements.saveModeCustom.checked ? "custom" : "downloads";
}

async function refreshDirectoryStatus() {
  const customMode = currentSaveMode() === "custom";
  elements.customFolderPanel.hidden = !customMode;
  elements.folderHelp.textContent = customMode
    ? "相对于已授权文件夹，可填写多级子目录，例如：先锋文汇/2026；留空则直接保存。"
    : "相对于 Chrome 默认“下载”目录，例如：先锋文汇/2026；留空则直接保存。";

  if (!("showDirectoryPicker" in window)) {
    elements.customFolderName.textContent = "当前浏览器不支持自定义文件夹";
    elements.customFolderPermission.textContent = "请改用 Chrome 默认下载目录模式";
    elements.folderPermissionBadge.textContent = "不支持";
    elements.folderPermissionBadge.classList.remove("granted");
    elements.chooseFolderButton.disabled = true;
    elements.reauthorizeFolderButton.disabled = true;
    elements.forgetFolderButton.disabled = true;
    return;
  }

  elements.chooseFolderButton.disabled = false;
  if (!state.directoryHandle) {
    elements.customFolderName.textContent = "尚未选择文件夹";
    elements.customFolderPermission.textContent = "请选择一个允许插件写入的本地文件夹";
    elements.folderPermissionBadge.textContent = "未选择";
    elements.folderPermissionBadge.classList.remove("granted");
    elements.reauthorizeFolderButton.disabled = true;
    elements.forgetFolderButton.disabled = true;
    return;
  }

  const permission = await directoryPermission(state.directoryHandle);
  elements.customFolderName.textContent = `已选择：${state.directoryHandle.name}`;
  elements.forgetFolderButton.disabled = false;
  if (permission === "granted") {
    elements.customFolderPermission.textContent = "已获得写入权限，可以直接保存文件";
    elements.folderPermissionBadge.textContent = "已授权";
    elements.folderPermissionBadge.classList.add("granted");
    elements.reauthorizeFolderButton.disabled = true;
  } else {
    elements.customFolderPermission.textContent = "Chrome 重启后可能需要重新确认写入权限";
    elements.folderPermissionBadge.textContent = "待授权";
    elements.folderPermissionBadge.classList.remove("granted");
    elements.reauthorizeFolderButton.disabled = false;
  }
}

async function chooseCustomFolder() {
  if (!("showDirectoryPicker" in window)) {
    showToast("当前浏览器不支持自定义文件夹");
    return;
  }
  try {
    const options = {
      id: "wenhui-output-directory",
      mode: "readwrite",
      startIn: state.directoryHandle || "downloads",
    };
    const handle = await window.showDirectoryPicker(options);
    state.directoryHandle = handle;
    await storeDirectoryHandle(handle);
    elements.saveModeCustom.checked = true;
    state.settings = { ...state.settings, ...settingsFromForm(), saveMode: "custom" };
    await chrome.storage.local.set({ settings: state.settings });
    await refreshDirectoryStatus();
    showToast(`已选择文件夹：${handle.name}`);
  } catch (error) {
    if (error.name !== "AbortError") showToast(`选择文件夹失败：${error.message}`);
  }
}

async function reauthorizeCustomFolder() {
  if (!state.directoryHandle) {
    await chooseCustomFolder();
    return;
  }
  try {
    const permission = await state.directoryHandle.requestPermission({ mode: "readwrite" });
    await refreshDirectoryStatus();
    showToast(permission === "granted" ? "文件夹写入权限已恢复" : "未获得文件夹写入权限");
  } catch (error) {
    showToast(`授权失败：${error.message}`);
  }
}

async function forgetCustomFolder() {
  state.directoryHandle = null;
  await deleteStoredDirectoryHandle();
  elements.saveModeDownloads.checked = true;
  state.settings.saveMode = "downloads";
  await chrome.storage.local.set({ settings: state.settings });
  await refreshDirectoryStatus();
  showToast("已取消自定义文件夹关联");
}

async function ensureCustomDirectoryPermission() {
  if (state.settings.saveMode !== "custom") return;
  if (!state.directoryHandle) throw new Error("请先在“设置”中选择自定义文件夹");
  const permission = await state.directoryHandle.requestPermission({ mode: "readwrite" });
  await refreshDirectoryStatus();
  if (permission !== "granted") throw new Error("未获得自定义文件夹的写入权限");
}

function articleTid(url) {
  try {
    return new URL(url).searchParams.get("tid") || "";
  } catch {
    return "";
  }
}

function validateArticleUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("请输入有效的文章网址");
  }
  const tid = url.searchParams.get("tid");
  if (
    url.origin !== ALLOWED_ORIGIN ||
    !url.pathname.endsWith("/gaojian.php") ||
    !/^\d+$/.test(tid || "")
  ) {
    throw new Error("网址必须是先锋文汇文章页面（gaojian.php?tid=…）");
  }
  return url.href;
}

async function requestHtml(url, signal) {
  const parsed = new URL(url);
  if (parsed.origin !== ALLOWED_ORIGIN) {
    throw new Error("已阻止访问非目标网站");
  }
  const response = await fetch(parsed.href, {
    method: "GET",
    credentials: "omit",
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new Error(`网站返回 ${response.status}`);
  }
  return response.text();
}

function dateFromText(text) {
  const match = String(text || "").match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (!match) return "";
  return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
}

function parseListPage(htmlText, pageNumber) {
  const documentNode = new DOMParser().parseFromString(htmlText, "text/html");
  const results = [];
  const seen = new Set();

  const anchors = [...documentNode.querySelectorAll(".new_laigao a[href*='gaojian.php?tid=']")];
  for (const [position, anchor] of anchors.entries()) {
    const url = new URL(anchor.getAttribute("href"), LIST_URL).href;
    const tid = articleTid(url);
    if (!tid || tid === NOTICE_TID || seen.has(tid)) continue;
    seen.add(tid);
    const row = anchor.closest("li");
    const dateCandidates = row ? [...row.querySelectorAll(".fabu_time")] : [];
    const rawDate = dateCandidates.map((node) => normalizeText(node.textContent)).find((value) => /20\d{2}-\d{1,2}-\d{1,2}/.test(value)) || "";
    const rawViews = dateCandidates.map((node) => normalizeText(node.textContent)).find((value) => /^\d+$/.test(value)) || "";
    results.push({
      tid,
      url,
      title: normalizeText(anchor.textContent),
      author: normalizeText(row?.querySelector(".faburen")?.textContent),
      board: normalizeText(row?.querySelector(".yuedu_renshu")?.textContent),
      date: dateFromText(rawDate),
      dateText: rawDate,
      views: rawViews,
      order: pageNumber * 1000 + position,
      selected: true,
    });
  }

  if (results.length === 0) {
    const fallbackRows = [...documentNode.querySelectorAll(".questionList li")];
    for (const [position, row] of fallbackRows.entries()) {
      const anchor = row.querySelector("a[href*='gaojian.php?tid=']");
      if (!anchor) continue;
      const url = new URL(anchor.getAttribute("href"), LIST_URL).href;
      const tid = articleTid(url);
      if (!tid || tid === NOTICE_TID || seen.has(tid)) continue;
      seen.add(tid);
      const rawDate = normalizeText(row.querySelector(".questionTime")?.textContent);
      results.push({
        tid,
        url,
        title: normalizeText(row.querySelector(".questionTit")?.textContent || anchor.textContent),
        author: "",
        board: "",
        date: dateFromText(rawDate),
        dateText: rawDate,
        views: "",
        order: pageNumber * 1000 + position,
        selected: true,
      });
    }
  }

  return results;
}

function extractArticle(htmlText, url) {
  const documentNode = new DOMParser().parseFromString(htmlText, "text/html");
  const bodyElement = documentNode.querySelector(".word");
  if (!bodyElement) {
    throw new Error("没有找到文章正文，网站结构可能已变化");
  }

  let title = normalizeText(documentNode.querySelector(".big_title")?.textContent);
  if (!title) {
    title = normalizeText(documentNode.title).replace(/_先锋文汇.*$/, "");
  }
  if (!title) throw new Error("没有找到文章标题");

  const blockNodes = [...bodyElement.querySelectorAll("p, li, blockquote")];
  let paragraphs = blockNodes
    .map((node) => normalizeText(node.textContent))
    .filter(Boolean);
  if (paragraphs.length === 0) {
    const fallback = normalizeText(bodyElement.textContent);
    paragraphs = fallback ? [fallback] : [];
  }
  if (paragraphs.length === 0) throw new Error("文章正文为空");

  const infoText = normalizeText(documentNode.body?.textContent);
  const dateTimeMatch = infoText.match(/发布时间\s*[：:]\s*(20\d{2}-\d{1,2}-\d{1,2}(?:\s+\d{1,2}:\d{2})?)/);
  const published = dateTimeMatch ? dateTimeMatch[1] : "";
  return {
    tid: articleTid(url),
    url,
    title,
    byline: normalizeText(documentNode.querySelector(".small_title")?.textContent),
    published,
    date: dateFromText(published),
    body: paragraphs.join("\n\n"),
  };
}

function safeComponent(value, fallback = "未命名文章") {
  let result = normalizeText(value)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 120);
  if (!result) result = fallback;
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(result)) result = `_${result}`;
  return result;
}

function safeFolder(value) {
  return String(value || "")
    .split(/[\\/]+/)
    .map((part) => safeComponent(part, ""))
    .filter((part) => part && part !== "." && part !== "..")
    .join("/");
}

function buildText(article) {
  const lines = [article.title];
  if (state.settings.includeByline && article.byline) lines.push("", article.byline);
  if (state.settings.includeDate && article.published) lines.push(`发布时间：${article.published}`);
  if (state.settings.includeUrl) lines.push(`原文链接：${article.url}`);
  lines.push("", article.body, "");
  return lines.join("\n");
}

function articleFilename(article) {
  const prefix = state.settings.prefixDate && article.date ? `${article.date}_` : "";
  const name = `${prefix}${safeComponent(article.title)}.txt`;
  const folder = safeFolder(state.settings.folder);
  return folder ? `${folder}/${name}` : name;
}

async function saveBlob(content, filename, mimeType, conflictAction = "uniquify") {
  const blob = new Blob(["\ufeff", content], { type: mimeType });
  if (state.settings.saveMode === "custom") {
    return writeCustomBlob(blob, filename, conflictAction);
  }
  const blobUrl = URL.createObjectURL(blob);
  try {
    const downloadId = await chrome.downloads.download({
      url: blobUrl,
      filename,
      conflictAction,
      saveAs: false,
    });
    return { downloadId, filename, saveMode: "downloads" };
  } finally {
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  }
}

async function withWriteLock(operation) {
  const previous = state.writeChain;
  let release;
  state.writeChain = new Promise((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await operation();
  } finally {
    release();
  }
}

async function customFileExists(directoryHandle, filename) {
  try {
    await directoryHandle.getFileHandle(filename);
    return true;
  } catch (error) {
    if (error.name === "NotFoundError") return false;
    throw error;
  }
}

async function uniqueCustomFilename(directoryHandle, filename, conflictAction) {
  if (conflictAction === "overwrite") return filename;
  if (!(await customFileExists(directoryHandle, filename))) return filename;
  const dotIndex = filename.lastIndexOf(".");
  const stem = dotIndex > 0 ? filename.slice(0, dotIndex) : filename;
  const extension = dotIndex > 0 ? filename.slice(dotIndex) : "";
  for (let counter = 2; counter < 10000; counter += 1) {
    const candidate = `${stem} (${counter})${extension}`;
    if (!(await customFileExists(directoryHandle, candidate))) return candidate;
  }
  throw new Error("同名文件过多，无法生成可用文件名");
}

async function writeCustomBlob(blob, relativePath, conflictAction) {
  if (!state.directoryHandle) throw new Error("自定义文件夹尚未授权");
  return withWriteLock(async () => {
    const parts = relativePath.split("/").filter(Boolean);
    if (parts.length === 0) throw new Error("文件名为空");
    let directory = state.directoryHandle;
    for (const part of parts.slice(0, -1)) {
      directory = await directory.getDirectoryHandle(part, { create: true });
    }
    const requestedName = parts.at(-1);
    const actualName = await uniqueCustomFilename(directory, requestedName, conflictAction);
    const fileHandle = await directory.getFileHandle(actualName, { create: true });
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(blob);
    } finally {
      await writable.close();
    }
    const actualPath = [...parts.slice(0, -1), actualName].join("/");
    return { downloadId: null, filename: actualPath, saveMode: "custom" };
  });
}

async function downloadArticle(item, signal) {
  const url = validateArticleUrl(item.url);
  const htmlText = await requestHtml(url, signal);
  const article = extractArticle(htmlText, url);
  const filename = articleFilename(article);
  const saveResult = await saveBlob(
    buildText(article),
    filename,
    "text/plain;charset=utf-8",
    state.settings.conflictAction,
  );
  const record = {
    tid: article.tid,
    title: article.title,
    url: article.url,
    byline: article.byline,
    date: article.date,
    published: article.published,
    filename: saveResult.filename,
    downloadId: saveResult.downloadId,
    saveMode: saveResult.saveMode,
    savedAt: new Date().toISOString(),
  };
  state.history[record.tid] = record;
  const known = state.articles.find((candidate) => candidate.tid === record.tid);
  if (known) known.downloaded = true;
  return record;
}

function pruneHistory() {
  const records = Object.values(state.history).sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
  state.history = Object.fromEntries(records.slice(0, MAX_HISTORY).map((record) => [record.tid, record]));
}

async function persistHistory() {
  pruneHistory();
  await chrome.storage.local.set({ history: state.history });
}

async function runPool(items, concurrency, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      if (state.cancelled) return;
      while (state.paused && !state.cancelled) await delay(150);
      if (state.cancelled) return;
      const index = cursor;
      cursor += 1;
      await worker(items[index], index);
      if (state.settings.requestDelay > 0 && cursor < items.length) {
        await delay(state.settings.requestDelay);
      }
    }
  });
  await Promise.all(runners);
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("show");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => elements.toast.classList.remove("show"), 2600);
}

function switchTab(name) {
  for (const tab of elements.tabs) tab.classList.toggle("is-active", tab.dataset.tab === name);
  for (const panel of elements.panels) panel.classList.toggle("is-active", panel.id === `tab-${name}`);
  if (name === "history") renderHistory();
  if (name === "current") detectCurrentPage(false);
}

function filteredArticles() {
  const keyword = normalizeText(elements.keywordFilter.value).toLocaleLowerCase("zh-CN");
  const from = elements.dateFrom.value;
  const to = elements.dateTo.value;
  const historyFilter = elements.historyFilter.value;
  return state.articles.filter((article) => {
    const haystack = `${article.title} ${article.author} ${article.board}`.toLocaleLowerCase("zh-CN");
    if (keyword && !haystack.includes(keyword)) return false;
    if (from && (!article.date || article.date < from)) return false;
    if (to && (!article.date || article.date > to)) return false;
    const downloaded = Boolean(state.history[article.tid]);
    if (historyFilter === "new" && downloaded) return false;
    if (historyFilter === "downloaded" && !downloaded) return false;
    return true;
  });
}

function openArticle(url) {
  chrome.tabs.create({ url });
}

function articleNode(article) {
  const row = document.createElement("article");
  row.className = `article-item${state.history[article.tid] ? " is-downloaded" : ""}`;

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.className = "article-check";
  checkbox.checked = Boolean(article.selected);
  checkbox.setAttribute("aria-label", `选择 ${article.title}`);
  checkbox.addEventListener("change", () => {
    article.selected = checkbox.checked;
    updateSelectionCount();
  });

  const content = document.createElement("div");
  const title = document.createElement("button");
  title.type = "button";
  title.className = "article-title";
  title.textContent = article.title;
  title.addEventListener("click", () => openArticle(article.url));
  content.append(title);

  const meta = document.createElement("div");
  meta.className = "article-meta";
  const values = [article.dateText || article.date, article.board, article.author, article.views ? `阅读 ${article.views}` : ""].filter(Boolean);
  for (const value of values) {
    const span = document.createElement("span");
    span.textContent = value;
    meta.append(span);
  }
  content.append(meta);

  const action = document.createElement("div");
  if (state.history[article.tid]) {
    const badge = document.createElement("span");
    badge.className = "status-pill";
    badge.textContent = "已下载";
    action.append(badge);
  } else {
    const link = document.createElement("button");
    link.type = "button";
    link.className = "open-link";
    link.textContent = "打开 ↗";
    link.addEventListener("click", () => openArticle(article.url));
    action.append(link);
  }

  row.append(checkbox, content, action);
  return row;
}

function updateSelectionCount() {
  const selected = state.articles.filter((article) => article.selected).length;
  const visibleSelected = filteredArticles().filter((article) => article.selected).length;
  elements.selectionCount.textContent = selected === visibleSelected
    ? `已选 ${selected} 篇`
    : `已选 ${selected} 篇（当前结果 ${visibleSelected}）`;
  elements.downloadSelectedButton.disabled = selected === 0 || state.downloading;
  elements.downloadSelectedButton.textContent = selected ? `下载所选文章（${selected}）` : "下载所选文章";
}

function renderArticles() {
  const articles = filteredArticles();
  elements.articleList.replaceChildren(...articles.map(articleNode));
  elements.visibleCount.textContent = `${articles.length} 篇结果`;
  const downloaded = state.articles.filter((article) => state.history[article.tid]).length;
  elements.downloadedHint.textContent = downloaded ? `扫描结果中已有 ${downloaded} 篇下载过` : "";
  elements.emptyResults.hidden = articles.length !== 0;
  updateSelectionCount();
}

function setScanRunning(running) {
  state.scanning = running;
  elements.scanButton.disabled = running || state.downloading;
  elements.cancelScanButton.disabled = !running;
  elements.scanButton.textContent = running ? "正在扫描…" : "扫描文章";
}

async function scanArticles() {
  if (state.scanning || state.downloading) return;
  let startPage;
  let pageCount;
  let concurrency;
  try {
    startPage = positiveInteger(elements.startPage.value, "起始页");
    pageCount = positiveInteger(elements.pageCount.value, "扫描页数", 500);
    concurrency = positiveInteger(elements.concurrency.value, "并发数", 16);
  } catch (error) {
    showToast(error.message);
    return;
  }

  setScanRunning(true);
  state.cancelled = false;
  state.scanController = new AbortController();
  elements.filterCard.hidden = true;
  elements.resultsToolbar.hidden = true;
  elements.emptyResults.hidden = true;
  elements.articleList.replaceChildren();
  elements.taskCard.hidden = false;
  elements.taskTitle.textContent = "正在扫描文章列表";
  elements.taskCounter.textContent = `0 / ${pageCount} 页`;
  elements.taskProgress.max = pageCount;
  elements.taskProgress.value = 0;
  elements.taskStatus.textContent = "正在连接网站…";

  const pages = Array.from({ length: pageCount }, (_, index) => startPage + index);
  const collected = [];
  let completed = 0;
  let failed = 0;
  try {
    await runPool(pages, Math.min(4, concurrency), async (page) => {
      if (state.cancelled) return;
      try {
        const url = `${LIST_URL}?page=${page}`;
        const htmlText = await requestHtml(url, state.scanController.signal);
        const articles = parseListPage(htmlText, page);
        collected.push(...articles);
      } catch (error) {
        if (error.name !== "AbortError") failed += 1;
      } finally {
        completed += 1;
        elements.taskProgress.value = completed;
        elements.taskCounter.textContent = `${completed} / ${pageCount} 页`;
        elements.taskStatus.textContent = `已读取 ${completed} 页，发现 ${collected.length} 篇文章`;
      }
    });

    const unique = new Map();
    for (const article of collected.sort((a, b) => a.order - b.order)) {
      if (!unique.has(article.tid)) unique.set(article.tid, article);
    }
    state.articles = [...unique.values()].map((article) => ({
      ...article,
      downloaded: Boolean(state.history[article.tid]),
      selected: state.settings.skipHistory ? !state.history[article.tid] : true,
    }));

    elements.scanSummary.textContent = `扫描到 ${state.articles.length} 篇文章${failed ? `，${failed} 页读取失败` : ""}`;
    elements.filterCard.hidden = false;
    elements.resultsToolbar.hidden = false;
    elements.taskStatus.textContent = state.cancelled ? "扫描已停止" : `扫描完成，共 ${state.articles.length} 篇`;
    renderArticles();
    showToast(state.cancelled ? "扫描已停止" : `已找到 ${state.articles.length} 篇文章`);
  } catch (error) {
    if (error.name !== "AbortError") showToast(`扫描失败：${error.message}`);
  } finally {
    setScanRunning(false);
    state.scanController = null;
  }
}

function cancelScan() {
  state.cancelled = true;
  state.scanController?.abort();
  elements.taskStatus.textContent = "正在停止扫描…";
}

function setDownloadRunning(running) {
  state.downloading = running;
  elements.downloadSelectedButton.disabled = running;
  elements.scanButton.disabled = running || state.scanning;
  elements.pauseButton.disabled = !running;
  elements.cancelDownloadButton.disabled = !running;
  if (!running) {
    elements.pauseButton.textContent = "暂停";
    state.paused = false;
  }
  updateSelectionCount();
}

async function downloadItems(items, label = "批量下载") {
  if (state.downloading || items.length === 0) return;
  const concurrency = positiveInteger(elements.concurrency.value, "并发数", 16);
  try {
    await ensureCustomDirectoryPermission();
  } catch (error) {
    showToast(error.message);
    switchTab("settings");
    return;
  }
  setDownloadRunning(true);
  state.cancelled = false;
  state.paused = false;
  state.failed = [];
  state.downloadController = new AbortController();
  elements.taskCard.hidden = false;
  elements.taskTitle.textContent = label;
  elements.taskProgress.max = items.length;
  elements.taskProgress.value = 0;
  elements.taskCounter.textContent = `0 / ${items.length}`;
  elements.taskStatus.textContent = `使用 ${Math.min(concurrency, items.length)} 路并发`;
  elements.retryButton.disabled = true;

  let completed = 0;
  let success = 0;
  try {
    await runPool(items, concurrency, async (item) => {
      if (state.cancelled) return;
      try {
        await downloadArticle(item, state.downloadController.signal);
        success += 1;
      } catch (error) {
        if (error.name !== "AbortError") state.failed.push(item);
      } finally {
        completed += 1;
        elements.taskProgress.value = completed;
        elements.taskCounter.textContent = `${completed} / ${items.length}`;
        elements.taskStatus.textContent = state.paused
          ? "任务已暂停"
          : `成功 ${success} 篇，失败 ${state.failed.length} 篇`;
      }
    });
    await persistHistory();
    renderArticles();
    renderHistory();
    const message = state.cancelled
      ? `已取消：成功 ${success} 篇`
      : `完成：成功 ${success} 篇，失败 ${state.failed.length} 篇`;
    elements.taskStatus.textContent = message;
    showToast(message);
  } finally {
    state.downloadController = null;
    setDownloadRunning(false);
    elements.retryButton.disabled = state.failed.length === 0;
  }
}

function togglePause() {
  if (!state.downloading) return;
  state.paused = !state.paused;
  elements.pauseButton.textContent = state.paused ? "继续" : "暂停";
  elements.taskStatus.textContent = state.paused ? "任务已暂停（当前请求完成后生效）" : "任务继续运行";
}

function cancelDownload() {
  if (!state.downloading) return;
  state.cancelled = true;
  state.paused = false;
  state.downloadController?.abort();
  elements.taskStatus.textContent = "正在取消任务…";
  elements.pauseButton.disabled = true;
  elements.cancelDownloadButton.disabled = true;
}

function csvEscape(value) {
  const text = String(value ?? "");
  return `"${text.replace(/"/g, '""')}"`;
}

async function exportCsv(records, filenamePrefix) {
  if (records.length === 0) {
    showToast("没有可导出的记录");
    return;
  }
  try {
    await ensureCustomDirectoryPermission();
  } catch (error) {
    showToast(error.message);
    switchTab("settings");
    return;
  }
  const headers = ["标题", "作者/单位", "所属板块", "发布日期", "阅读数", "原文链接", "下载时间", "文件名"];
  const rows = records.map((record) => [
    record.title,
    record.author || record.byline || "",
    record.board || "",
    record.date || "",
    record.views || "",
    record.url || "",
    record.savedAt ? new Date(record.savedAt).toLocaleString("zh-CN") : "",
    record.filename || "",
  ]);
  const csv = [headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\r\n");
  const stamp = new Date().toISOString().slice(0, 10);
  await saveBlob(csv, `${filenamePrefix}_${stamp}.csv`, "text/csv;charset=utf-8", "uniquify");
  showToast(`已导出 ${records.length} 条记录`);
}

async function detectCurrentPage(showMessage = true) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = validateArticleUrl(tab?.url || "");
    elements.currentUrl.value = url;
    elements.currentStatus.textContent = "已识别当前文章页面";
    if (showMessage) showToast("已识别当前文章");
  } catch {
    elements.currentStatus.textContent = "当前标签页不是先锋文汇文章，可手动粘贴网址。";
    if (showMessage) showToast("当前页面不是可识别的文章页");
  }
}

async function downloadCurrentArticle() {
  if (state.downloading) {
    showToast("请等待批量任务结束");
    return;
  }
  let url;
  try {
    url = validateArticleUrl(elements.currentUrl.value);
  } catch (error) {
    elements.currentStatus.textContent = error.message;
    return;
  }
  try {
    await ensureCustomDirectoryPermission();
  } catch (error) {
    elements.currentStatus.textContent = error.message;
    switchTab("settings");
    return;
  }
  elements.downloadCurrentButton.disabled = true;
  elements.currentStatus.textContent = "正在读取并保存文章…";
  const controller = new AbortController();
  try {
    const record = await downloadArticle({ url, tid: articleTid(url) }, controller.signal);
    await persistHistory();
    renderArticles();
    renderHistory();
    elements.currentStatus.textContent = `已保存：${record.title}`;
    showToast(record.saveMode === "custom" ? "文章已写入自定义文件夹" : "文章已加入 Chrome 下载任务");
  } catch (error) {
    elements.currentStatus.textContent = `下载失败：${error.message}`;
  } finally {
    elements.downloadCurrentButton.disabled = false;
  }
}

function historyNode(record) {
  const row = document.createElement("article");
  row.className = "history-item";
  const content = document.createElement("div");
  const title = document.createElement("button");
  title.type = "button";
  title.className = "history-title";
  title.textContent = record.title;
  title.addEventListener("click", () => openArticle(record.url));
  const meta = document.createElement("div");
  meta.className = "history-meta";
  const saved = record.savedAt ? new Date(record.savedAt).toLocaleString("zh-CN") : "";
  for (const value of [record.date, saved ? `下载于 ${saved}` : "", record.filename].filter(Boolean)) {
    const span = document.createElement("span");
    span.textContent = value;
    meta.append(span);
  }
  content.append(title, meta);
  const open = document.createElement("button");
  open.type = "button";
  open.className = "open-link";
  open.textContent = "原文 ↗";
  open.addEventListener("click", () => openArticle(record.url));
  row.append(content, open);
  return row;
}

function sortedHistory() {
  return Object.values(state.history).sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
}

function renderHistory() {
  const keyword = normalizeText(elements.historySearch.value).toLocaleLowerCase("zh-CN");
  const allRecords = sortedHistory();
  const records = allRecords.filter((record) => `${record.title} ${record.byline || ""}`.toLocaleLowerCase("zh-CN").includes(keyword));
  elements.historyList.replaceChildren(...records.map(historyNode));
  elements.historySummary.textContent = `共 ${allRecords.length} 条记录${keyword ? `，显示 ${records.length} 条` : ""}`;
  elements.emptyHistory.hidden = records.length !== 0;
  elements.exportHistoryButton.disabled = allRecords.length === 0;
  elements.clearHistoryButton.disabled = allRecords.length === 0;
}

async function clearHistory() {
  if (Object.keys(state.history).length === 0) return;
  if (!confirm("确定清空插件内的下载历史吗？这不会删除已经下载的 TXT 文件。")) return;
  state.history = {};
  await persistHistory();
  for (const article of state.articles) article.downloaded = false;
  renderArticles();
  renderHistory();
  showToast("下载历史已清空");
}

function settingsFromForm() {
  const requestDelay = Number.parseInt(elements.requestDelay.value, 10);
  if (!Number.isInteger(requestDelay) || requestDelay < 0 || requestDelay > 5000) {
    throw new Error("请求间隔必须在 0—5000 毫秒之间");
  }
  return {
    saveMode: currentSaveMode(),
    folder: safeFolder(elements.downloadFolder.value),
    conflictAction: elements.conflictAction.value,
    requestDelay,
    skipHistory: elements.skipHistory.checked,
    prefixDate: elements.prefixDate.checked,
    includeByline: elements.includeByline.checked,
    includeDate: elements.includeDate.checked,
    includeUrl: elements.includeUrl.checked,
    concurrency: positiveInteger(elements.concurrency.value, "并发数", 16),
  };
}

function fillSettingsForm() {
  elements.saveModeCustom.checked = state.settings.saveMode === "custom";
  elements.saveModeDownloads.checked = state.settings.saveMode !== "custom";
  elements.downloadFolder.value = state.settings.folder;
  elements.conflictAction.value = state.settings.conflictAction;
  elements.requestDelay.value = String(state.settings.requestDelay);
  elements.skipHistory.checked = state.settings.skipHistory;
  elements.prefixDate.checked = state.settings.prefixDate;
  elements.includeByline.checked = state.settings.includeByline;
  elements.includeDate.checked = state.settings.includeDate;
  elements.includeUrl.checked = state.settings.includeUrl;
  elements.concurrency.value = String(state.settings.concurrency);
}

async function saveSettings() {
  try {
    state.settings = settingsFromForm();
    if (state.settings.saveMode === "custom" && !state.directoryHandle) {
      throw new Error("请先选择一个自定义本地文件夹");
    }
    await chrome.storage.local.set({ settings: state.settings });
    await refreshDirectoryStatus();
    elements.settingsStatus.textContent = "设置已保存";
    showToast("设置已保存");
    setTimeout(() => (elements.settingsStatus.textContent = ""), 2200);
  } catch (error) {
    elements.settingsStatus.textContent = error.message;
  }
}

function bindEvents() {
  for (const tab of elements.tabs) tab.addEventListener("click", () => switchTab(tab.dataset.tab));
  elements.scanButton.addEventListener("click", scanArticles);
  elements.cancelScanButton.addEventListener("click", cancelScan);
  for (const input of [elements.keywordFilter, elements.dateFrom, elements.dateTo, elements.historyFilter]) {
    input.addEventListener("input", renderArticles);
    input.addEventListener("change", renderArticles);
  }
  elements.selectAllButton.addEventListener("click", () => {
    for (const article of filteredArticles()) article.selected = true;
    renderArticles();
  });
  elements.invertButton.addEventListener("click", () => {
    for (const article of filteredArticles()) article.selected = !article.selected;
    renderArticles();
  });
  elements.clearSelectionButton.addEventListener("click", () => {
    for (const article of state.articles) article.selected = false;
    renderArticles();
  });
  elements.downloadSelectedButton.addEventListener("click", () => {
    downloadItems(state.articles.filter((article) => article.selected), "批量下载文章");
  });
  elements.pauseButton.addEventListener("click", togglePause);
  elements.cancelDownloadButton.addEventListener("click", cancelDownload);
  elements.retryButton.addEventListener("click", () => downloadItems([...state.failed], "重试失败文章"));
  elements.exportCsvButton.addEventListener("click", () => exportCsv(filteredArticles(), "先锋文汇文章清单"));
  elements.detectCurrentButton.addEventListener("click", () => detectCurrentPage(true));
  elements.downloadCurrentButton.addEventListener("click", downloadCurrentArticle);
  elements.historySearch.addEventListener("input", renderHistory);
  elements.exportHistoryButton.addEventListener("click", () => exportCsv(sortedHistory(), "先锋文汇下载历史"));
  elements.clearHistoryButton.addEventListener("click", clearHistory);
  elements.chooseFolderButton.addEventListener("click", chooseCustomFolder);
  elements.reauthorizeFolderButton.addEventListener("click", reauthorizeCustomFolder);
  elements.forgetFolderButton.addEventListener("click", forgetCustomFolder);
  for (const radio of [elements.saveModeDownloads, elements.saveModeCustom]) {
    radio.addEventListener("change", async () => {
      state.settings.saveMode = currentSaveMode();
      await chrome.storage.local.set({ settings: state.settings });
      await refreshDirectoryStatus();
    });
  }
  elements.saveSettingsButton.addEventListener("click", saveSettings);
  elements.concurrency.addEventListener("change", () => {
    state.settings.concurrency = Number.parseInt(elements.concurrency.value, 10);
    chrome.storage.local.set({ settings: state.settings });
  });
}

async function initialize() {
  bindEvents();
  try {
    const stored = await chrome.storage.local.get(["settings", "history"]);
    state.settings = { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
    state.history = stored.history || {};
  } catch (error) {
    showToast(`读取本地设置失败：${error.message}`);
  }
  try {
    state.directoryHandle = await getStoredDirectoryHandle();
  } catch (error) {
    showToast(`读取自定义文件夹失败：${error.message}`);
  }
  fillSettingsForm();
  await refreshDirectoryStatus();
  renderHistory();
  detectCurrentPage(false);
}

initialize();
