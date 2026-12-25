(() => {
  'use strict';

  const $ = (selector, scope = document) => scope.querySelector(selector);

  const refs = {
    statusPill: $('#statusPill'),
    statusText: $('#statusText'),
    devicesPill: $('#devicesPill'),
    onlineCount: $('#onlineCount'),
    storagePill: $('#storagePill'),
    storageText: $('#storageText'),
    myDevice: $('#myDevice'),
    dropzone: $('#dropzone'),
    fileInput: $('#fileInput'),
    pickButton: $('#pickButton'),
    maxFileLabel: $('#maxFileLabel'),
    queueCard: $('#queueCard'),
    queueSummary: $('#queueSummary'),
    queueList: $('#queueList'),
    clearQueue: $('#clearQueue'),
    filesEmpty: $('#filesEmpty'),
    fileList: $('#fileList'),
    fileCount: $('#fileCount'),
    fileTotal: $('#fileTotal'),
    storageLine: $('#storageLine'),
    storageLineText: $('#storageLineText'),
    historyBar: $('#historyBar'),
    retentionNote: $('#retentionNote'),
    toggleHistory: $('#toggleHistory'),
    toggleHistoryLabel: $('#toggleHistoryLabel'),
    backupAll: $('#backupAll'),
    backupAllLabel: $('#backupAllLabel'),
    typeFilter: $('#typeFilter'),
    filterEmpty: $('#filterEmpty'),
    resetFilter: $('#resetFilter'),
    textForm: $('#textForm'),
    textInput: $('#textInput'),
    charCount: $('#charCount'),
    sendText: $('#sendText'),
    clearTexts: $('#clearTexts'),
    textEmpty: $('#textEmpty'),
    textList: $('#textList'),
    textCount: $('#textCount'),
    primaryUrl: $('#primaryUrl'),
    copyUrl: $('#copyUrl'),
    qrCard: $('#qrCard'),
    openConnect: $('#openConnect'),
    openConnectFromCard: $('#openConnectFromCard'),
    connectModal: $('#connectModal'),
    qrModal: $('#qrModal'),
    modalUrl: $('#modalUrl'),
    copyModalUrl: $('#copyModalUrl'),
    urlList: $('#urlList'),
    previewModal: $('#previewModal'),
    previewIcon: $('#previewIcon'),
    previewName: $('#previewName'),
    previewMeta: $('#previewMeta'),
    previewDownload: $('#previewDownload'),
    previewStage: $('#previewStage'),
    confirmModal: $('#confirmModal'),
    confirmTitle: $('#confirmTitle'),
    confirmText: $('#confirmText'),
    confirmOk: $('#confirmOk'),
    confirmCancel: $('#confirmCancel'),
    toastStack: $('#toastStack'),
  };

  const FILE_FILTERS = {
    all: '全部',
    image: '图片',
    video: '视频',
    audio: '音频',
    doc: '文档',
    archive: '压缩包',
    other: '其他',
  };

  const TEXT_PREVIEW_BYTES = 256 * 1024;
  const MAX_PARALLEL_UPLOADS = 2;
  const DEVICE_STORAGE_KEY = 'landrop.deviceName.v1';

  const state = {
    files: [],
    messages: [],
    clients: [],
    limits: { maxFileMB: 2048, maxTextLength: 20000, retentionDays: 7 },
    storage: null,
    urls: [],
    primaryUrl: location.origin,
  };

  const collapsedDays = new Set();
  const knownDays = new Set();

  const uploadQueue = [];
  let activeUploads = 0;
  let deviceName = '';
  let initialised = false;
  let lastSignature = '';
  let newFileIds = new Set();
  let newMessageIds = new Set();
  let eventSource = null;
  let sseRetryTimer = null;
  let activeModal = null;
  let lastFocused = null;
  let previewFile = null;
  let previewAbort = null;
  let previewToken = 0;
  let confirmResolver = null;
  let sendingText = false;
  let activeFileFilter = 'all';

  // -------------------------------------------------------------------------
  // Small helpers
  // -------------------------------------------------------------------------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function icon(name) {
    return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function encodeComponent(value) {
    let text = String(value ?? '');
    if (typeof text.toWellFormed === 'function') text = text.toWellFormed();
    try {
      return encodeURIComponent(text);
    } catch {
      return encodeURIComponent(text.replace(/[\uD800-\uDFFF]/g, '\uFFFD'));
    }
  }

  function formatSize(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value < 0) return '—';
    if (value < 1024) return `${value} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let size = value / 1024;
    let index = 0;
    while (size >= 1024 && index < units.length - 1) {
      size /= 1024;
      index += 1;
    }
    const digits = size >= 100 ? 0 : size >= 10 ? 1 : 2;
    return `${size.toFixed(digits).replace(/\.0+$|(\.\d*[1-9])0+$/, '$1')} ${units[index]}`;
  }

  function formatLimit(mb) {
    const value = Number(mb) || 2048;
    if (value >= 1024) {
      const gb = value / 1024;
      return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
    }
    return `${value} MB`;
  }

  function sameDay(a, b) {
    return (
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate()
    );
  }

  function formatWhen(timestamp) {
    const date = new Date(Number(timestamp) || Date.now());
    if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    if (sameDay(date, now)) return time;
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (sameDay(date, yesterday)) return `昨天 ${time}`;
    if (date.getFullYear() === now.getFullYear()) {
      return `${date.getMonth() + 1}月${date.getDate()}日`;
    }
    return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
  }

  function extensionFromName(name) {
    const base = String(name || '');
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  }

  function kindOf(file) {
    const mime = String(file.mime || '');
    const ext = extensionFromName(file.name);
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
    if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(ext)) return 'archive';
    if (['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pages', 'numbers', 'key', 'epub'].includes(ext)) {
      return 'doc';
    }
    if (mime.startsWith('text/') || ['json', 'xml', 'js', 'ts', 'css', 'html', 'py', 'sh', 'md', 'csv'].includes(ext)) {
      return 'code';
    }
    return 'file';
  }

  function iconForKind(kind) {
    const map = {
      image: 'image',
      video: 'video',
      audio: 'music',
      pdf: 'pdf',
      archive: 'archive',
      doc: 'doc',
      code: 'code',
      file: 'file',
    };
    return map[kind] || 'file';
  }

  function filterCategory(file) {
    const kind = kindOf(file);
    if (kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'archive') {
      return kind;
    }
    if (kind === 'pdf' || kind === 'doc' || kind === 'code') return 'doc';
    return 'other';
  }

  function canPreviewImage(file) {
    return [
      'image/png',
      'image/jpeg',
      'image/gif',
      'image/webp',
      'image/avif',
      'image/bmp',
      'image/x-icon',
    ].includes(String(file.mime || ''));
  }

  function canPreviewVideo(file) {
    return ['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'].includes(String(file.mime || ''));
  }

  function canPreviewAudio(file) {
    return String(file.mime || '').startsWith('audio/');
  }

  function isPdf(file) {
    return String(file.mime || '') === 'application/pdf';
  }

  function isTextFile(file) {
    const mime = String(file.mime || '');
    return (
      mime.startsWith('text/') ||
      ['application/json', 'application/xml', 'application/javascript'].includes(mime)
    );
  }

  function fileRawUrl(file) {
    return `/api/files/${encodeURIComponent(file.id)}/raw`;
  }

  function fileDownloadUrl(file) {
    return `/api/files/${encodeURIComponent(file.id)}/download`;
  }

  function isLoopbackHost(hostname) {
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  }

  function interfaceLabel(name) {
    const value = String(name || '');
    if (/^(wl|wifi|wlan)/i.test(value)) return 'Wi-Fi';
    if (/^(en|eth)/i.test(value)) return '有线网络';
    return value || '备用地址';
  }

  function detectDeviceName() {
    const ua = navigator.userAgent || '';
    let system = '浏览器';
    if (/iPhone/i.test(ua)) system = 'iPhone';
    else if (/iPad/i.test(ua)) system = 'iPad';
    else if (/Android/i.test(ua)) system = '安卓手机';
    else if (/Windows/i.test(ua)) system = 'Windows 电脑';
    else if (/Macintosh|Mac OS X/i.test(ua)) system = 'Mac 电脑';
    else if (/Linux/i.test(ua)) system = 'Linux 电脑';

    let browser = '';
    if (/Edg\//i.test(ua)) browser = 'Edge';
    else if (/OPR\//i.test(ua)) browser = 'Opera';
    else if (/Chrome\//i.test(ua)) browser = 'Chrome';
    else if (/Firefox\//i.test(ua)) browser = 'Firefox';
    else if (/Safari\//i.test(ua)) browser = 'Safari';

    return browser ? `${system} · ${browser}` : system;
  }

  function loadDeviceName() {
    try {
      const saved = localStorage.getItem(DEVICE_STORAGE_KEY);
      if (saved && saved.trim()) return saved.trim();
    } catch {
      // localStorage may be unavailable in private mode.
    }
    const name = detectDeviceName();
    try {
      localStorage.setItem(DEVICE_STORAGE_KEY, name);
    } catch {
      // ignore
    }
    return name;
  }

  // -------------------------------------------------------------------------
  // Clipboard, toast and API helpers
  // -------------------------------------------------------------------------

  async function copyToClipboard(text) {
    const value = String(text || '');
    if (!value) return false;
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(value);
        return true;
      } catch {
        // fall through to execCommand
      }
    }
    const active = document.activeElement;
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    let ok = false;
    try {
      textarea.focus();
      textarea.select();
      textarea.setSelectionRange(0, textarea.value.length);
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    } finally {
      textarea.remove();
      if (active && typeof active.focus === 'function' && active.isConnected) {
        active.focus({ preventScroll: true });
      }
    }
    return ok;
  }

  async function copyText(text, successMessage) {
    const ok = await copyToClipboard(text);
    toast(ok ? successMessage || '已复制' : '复制失败，请手动选择复制', ok ? 'success' : 'error');
  }

  function toast(message, type = 'success') {
    const node = el('div', `toast${type === 'error' ? ' error' : ''}`);
    node.innerHTML = icon(type === 'error' ? 'close' : 'check');
    const text = el('span', '', message);
    node.appendChild(text);
    refs.toastStack.appendChild(node);
    while (refs.toastStack.children.length > 3) {
      refs.toastStack.firstElementChild.remove();
    }
    const remove = () => {
      if (!node.isConnected) return;
      node.classList.add('out');
      setTimeout(() => node.remove(), 220);
    };
    setTimeout(remove, type === 'error' ? 3800 : 2600);
  }

  async function apiJson(url, options = {}) {
    const response = await fetch(url, { cache: 'no-store', ...options });
    let payload = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    if (!response.ok) {
      const error = new Error(payload.error || `请求失败（${response.status}）`);
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  // -------------------------------------------------------------------------
  // Connection status / online devices
  // -------------------------------------------------------------------------

  function setConnectionStatus(kind, label) {
    refs.statusPill.classList.remove('live', 'connecting', 'offline');
    refs.statusPill.classList.add(kind);
    refs.statusText.textContent = label;
  }

  function updateDevicesUi() {
    const names = state.clients.filter(Boolean);
    const count = Math.max(1, names.length);
    refs.onlineCount.textContent = `${count} 台设备`;
    const unique = [...new Set(names)];
    refs.devicesPill.title = unique.length ? `在线：${unique.join('、')}` : '当前设备';
  }

  // -------------------------------------------------------------------------
  // State rendering
  // -------------------------------------------------------------------------

  function applyState(data) {
    if (!data || !Array.isArray(data.files)) return;

    const files = [...data.files].sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
    const messages = [...(data.messages || [])].sort(
      (a, b) => Number(b.createdAt) - Number(a.createdAt),
    );
    const clients = Array.isArray(data.clients) ? data.clients : [];

    const signature = JSON.stringify({
      files: files.map((file) => `${file.id}:${file.backedUp ? 1 : 0}`),
      messages: messages.map((message) => message.id),
      clients,
    });

    if (data.limits) updateLimits(data.limits);
    if (data.storage) updateStorage(data.storage);

    if (signature === lastSignature && initialised) {
      updateDevicesUi();
      return;
    }

    const oldFileIds = new Set(state.files.map((file) => file.id));
    const oldMessageIds = new Set(state.messages.map((message) => message.id));

    if (initialised) {
      newFileIds = new Set(files.filter((file) => !oldFileIds.has(file.id)).map((file) => file.id));
      newMessageIds = new Set(
        messages.filter((message) => !oldMessageIds.has(message.id)).map((message) => message.id),
      );
    } else {
      newFileIds = new Set();
      newMessageIds = new Set();
      initialised = true;
    }

    state.files = files;
    state.messages = messages;
    state.clients = clients;
    lastSignature = signature;

    renderFiles();
    renderMessages();
    updateDevicesUi();

    if (previewFile && !state.files.some((file) => file.id === previewFile.id)) {
      closeModal(refs.previewModal);
    }

    if (newFileIds.size || newMessageIds.size) {
      setTimeout(() => {
        newFileIds.clear();
        newMessageIds.clear();
      }, 2600);
    }
  }

  function updateLimits(limits) {
    const mb = Number(limits.maxFileMB);
    if (Number.isFinite(mb) && mb > 0) {
      state.limits.maxFileMB = mb;
      refs.maxFileLabel.textContent = formatLimit(mb);
    }
    const maxText = Number(limits.maxTextLength);
    if (Number.isFinite(maxText) && maxText > 0) {
      state.limits.maxTextLength = maxText;
      refs.textInput.maxLength = maxText;
      updateCharCount();
    }
    const retentionDays = Number(limits.retentionDays);
    if (Number.isFinite(retentionDays) && retentionDays > 0) {
      state.limits.retentionDays = retentionDays;
      const label = Number.isInteger(retentionDays)
        ? String(retentionDays)
        : retentionDays.toFixed(1);
      refs.retentionNote.textContent = `未备份文件保留 ${label} 天`;
      refs.retentionNote.title = `未备份的文件超过 ${label} 天会自动删除；已备份的文件永久保留`;
    }
  }

  function updateStorage(storage) {
    if (!storage || !Number.isFinite(Number(storage.freeBytes))) return;
    const freeBytes = Number(storage.freeBytes);
    const totalBytes = Number(storage.totalBytes) || 0;
    const usedPct = Number(storage.usedPct) || 0;
    const freeText = formatSize(freeBytes);
    const totalText = formatSize(totalBytes);
    const low = totalBytes > 0 && freeBytes / totalBytes < 0.1;
    const title = `快传文件保存在 ${storage.dataDir || '数据目录'}\n磁盘剩余 ${freeText} / 共 ${totalText}（已用 ${usedPct}%）`;

    state.storage = { freeBytes, totalBytes, usedPct, dataDir: storage.dataDir || '' };
    if (refs.storageText) refs.storageText.textContent = `存储 ${freeText} 可用`;
    if (refs.storageLineText) {
      refs.storageLineText.textContent = `存储剩余 ${freeText} / 共 ${totalText}（已用 ${usedPct}%）`;
    }
    if (refs.storagePill) {
      refs.storagePill.title = title;
      refs.storagePill.classList.toggle('low', low);
      refs.storagePill.hidden = false;
    }
    if (refs.storageLine) {
      refs.storageLine.title = title;
      refs.storageLine.classList.toggle('low', low);
      refs.storageLine.hidden = false;
    }
  }

  function localDayKey(value) {
    const date = value instanceof Date ? value : new Date(Number(value) || Date.now());
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
      date.getDate(),
    ).padStart(2, '0')}`;
  }

  function localDayStart(value) {
    const date = value instanceof Date ? value : new Date(Number(value) || Date.now());
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  }

  function dayTitle(date) {
    const now = new Date();
    const difference = Math.round((localDayStart(now) - localDayStart(date)) / 86400000);
    if (difference === 0) return '今天';
    if (difference === 1) return '昨天';
    if (date.getFullYear() === now.getFullYear()) {
      return `${date.getMonth() + 1}月${date.getDate()}日`;
    }
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  }

  function dayDetail(date) {
    const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const now = new Date();
    const difference = Math.round((localDayStart(now) - localDayStart(date)) / 86400000);
    const monthDay = `${date.getMonth() + 1}月${date.getDate()}日`;
    if (difference === 0 || difference === 1) return `${monthDay} · ${weekdays[date.getDay()]}`;
    return weekdays[date.getDay()];
  }

  function groupFilesByDay(files) {
    const groups = new Map();
    const sorted = [...files].sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
    for (const file of sorted) {
      const key = localDayKey(file.createdAt);
      if (!groups.has(key)) {
        const date = new Date(Number(file.createdAt));
        groups.set(key, { key, date, files: [], size: 0 });
      }
      const group = groups.get(key);
      group.files.push(file);
      group.size += Number(file.size) || 0;
    }
    return [...groups.values()];
  }

  function matchesFileFilter(file) {
    return activeFileFilter === 'all' || filterCategory(file) === activeFileFilter;
  }

  function updateFilterCounts(files = state.files) {
    const counts = { all: files.length, image: 0, video: 0, audio: 0, doc: 0, archive: 0, other: 0 };
    for (const file of files) counts[filterCategory(file)] += 1;

    for (const chip of refs.typeFilter.querySelectorAll('[data-filter]')) {
      const key = chip.dataset.filter;
      const count = refs.typeFilter.querySelector(`[data-filter-count="${key}"]`);
      if (count) count.textContent = String(counts[key] || 0);
      const active = key === activeFileFilter;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    }
  }

  function updateBackupAllButton() {
    const unbacked = state.files.filter((file) => !file.backedUp).length;
    refs.backupAll.hidden = unbacked === 0 || state.files.length === 0;
    refs.backupAll.title =
      unbacked === 0
        ? '全部文件都已备份'
        : `把其余 ${unbacked} 个文件标记为已备份，不再自动删除`;
    refs.backupAll.setAttribute(
      'aria-label',
      unbacked === 0 ? '全部文件都已备份' : `备份其余 ${unbacked} 个文件`,
    );
  }

  function renderFiles() {
    if (!state.files.length) activeFileFilter = 'all';

    const filteredFiles =
      activeFileFilter === 'all' ? state.files : state.files.filter(matchesFileFilter);
    const filtered = activeFileFilter !== 'all';
    const totalBytes = state.files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
    const filteredBytes = filteredFiles.reduce((sum, file) => sum + (Number(file.size) || 0), 0);

    refs.fileCount.textContent = String(filteredFiles.length);
    refs.fileCount.title = filtered
      ? `当前筛选 ${filteredFiles.length} 个，共 ${state.files.length} 个`
      : `共 ${state.files.length} 个`;
    refs.fileTotal.textContent = filtered
      ? `全部 ${state.files.length} 个 · ${formatSize(totalBytes)}`
      : state.files.length
        ? `共 ${formatSize(totalBytes)}`
        : '';
    refs.filesEmpty.hidden = state.files.length > 0;
    updateFilterCounts(state.files);
    updateBackupAllButton();

    if (!state.files.length) {
      refs.historyBar.hidden = true;
      refs.typeFilter.hidden = true;
      refs.filterEmpty.hidden = true;
      refs.fileList.hidden = true;
      refs.fileList.replaceChildren();
      return;
    }

    refs.historyBar.hidden = false;
    refs.typeFilter.hidden = false;

    if (!filteredFiles.length) {
      refs.fileList.hidden = true;
      refs.fileList.replaceChildren();
      refs.filterEmpty.hidden = false;
      refs.filesEmpty.hidden = true;
      updateHistoryToggle();
      return;
    }

    refs.filterEmpty.hidden = true;
    const groups = groupFilesByDay(filteredFiles);
    const todayKey = localDayKey(Date.now());
    // 今天有文件就展开今天；否则展开最近的一天，避免凌晨打开时只看到一组收起的标题。
    const expandedKey = groups.some((group) => group.key === todayKey)
      ? todayKey
      : groups[0]?.key;
    for (const group of groups) {
      if (knownDays.has(group.key)) continue;
      knownDays.add(group.key);
      if (group.key !== expandedKey) collapsedDays.add(group.key);
    }

    // 有新文件到达时自动展开其所在日期，避免收起的日期把新文件藏起来。
    for (const group of groups) {
      if (group.files.some((file) => newFileIds.has(file.id))) {
        collapsedDays.delete(group.key);
      }
    }

    refs.fileList.hidden = false;
    refs.fileList.replaceChildren(...groups.map(createDayGroup));
    updateHistoryToggle();
  }

  function createDayGroup(group) {
    const todayKey = localDayKey(Date.now());
    const collapsed = collapsedDays.has(group.key);
    const section = el('section', `file-day${collapsed ? ' collapsed' : ''}`);
    section.dataset.day = group.key;
    if (group.key === todayKey) section.classList.add('is-today');

    const header = el('button', 'day-head');
    header.type = 'button';
    header.dataset.day = group.key;
    header.setAttribute('aria-expanded', String(!collapsed));
    header.setAttribute('aria-controls', `day-list-${group.key}`);
    header.title = `${dayTitle(group.date)} · ${group.files.length} 个文件`;

    const chevron = el('span', 'day-chevron');
    chevron.innerHTML = icon('chevron');
    const name = el('span', 'day-name', dayTitle(group.date));
    const detail = el('span', 'day-date', dayDetail(group.date));
    const count = el(
      'span',
      'day-count',
      `${group.files.length} 个 · ${formatSize(group.size)}`,
    );
    const expandHint = el('span', 'day-toggle-text', collapsed ? '展开' : '收起');
    header.append(chevron, name, detail, count, expandHint);

    const list = el('div', 'day-list');
    list.id = `day-list-${group.key}`;
    list.hidden = collapsed;
    list.append(...group.files.map(createFileRow));

    section.append(header, list);
    return section;
  }

  function applyDayState(section) {
    const key = section.dataset.day;
    const collapsed = collapsedDays.has(key);
    section.classList.toggle('collapsed', collapsed);
    const header = section.querySelector('.day-head');
    if (header) header.setAttribute('aria-expanded', String(!collapsed));
    const list = section.querySelector('.day-list');
    if (list) list.hidden = collapsed;
    const hint = section.querySelector('.day-toggle-text');
    if (hint) hint.textContent = collapsed ? '展开' : '收起';
  }

  function updateHistoryToggle() {
    const sections = [...refs.fileList.querySelectorAll('.file-day')];
    const allExpanded =
      sections.length > 0 && sections.every((section) => !section.classList.contains('collapsed'));
    refs.toggleHistoryLabel.textContent = allExpanded ? '全部收起' : '全部展开';
    refs.toggleHistory.hidden = sections.length === 0;
    refs.toggleHistory.classList.toggle('expanded', allExpanded);
    refs.toggleHistory.setAttribute(
      'aria-label',
      allExpanded ? '收起全部日期的传输记录' : '展开全部日期的传输记录',
    );
  }

  function toggleDay(key) {
    if (collapsedDays.has(key)) collapsedDays.delete(key);
    else collapsedDays.add(key);
    const section = [...refs.fileList.querySelectorAll('.file-day')].find(
      (item) => item.dataset.day === key,
    );
    if (section) applyDayState(section);
    updateHistoryToggle();
  }

  function toggleAllDays() {
    const sections = [...refs.fileList.querySelectorAll('.file-day')];
    const allExpanded = sections.every((section) => !section.classList.contains('collapsed'));
    for (const section of sections) {
      if (allExpanded) collapsedDays.add(section.dataset.day);
      else collapsedDays.delete(section.dataset.day);
      applyDayState(section);
    }
    updateHistoryToggle();
  }

  function expandVisibleDays() {
    for (const section of refs.fileList.querySelectorAll('.file-day')) {
      collapsedDays.delete(section.dataset.day);
      applyDayState(section);
    }
    updateHistoryToggle();
  }

  function createFileRow(file) {
    const kind = kindOf(file);
    const row = el('article', 'file-row');
    row.dataset.id = file.id;
    if (newFileIds.has(file.id)) row.classList.add('is-new');

    const main = el('button', 'file-main');
    main.type = 'button';
    main.title = `预览 ${file.name}`;
    main.setAttribute('aria-label', `预览 ${file.name}`);

    const thumb = el('span', `file-thumb kind-${kind}`);
    if (kind === 'image' && canPreviewImage(file)) {
      const image = document.createElement('img');
      image.src = fileRawUrl(file);
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.addEventListener('error', () => {
        thumb.replaceChildren();
        thumb.innerHTML = icon('image');
      });
      thumb.appendChild(image);
      const overlay = el('span', 'thumb-overlay');
      overlay.innerHTML = icon('eye');
      thumb.appendChild(overlay);
    } else {
      thumb.innerHTML = icon(iconForKind(kind));
    }
    main.appendChild(thumb);

    const info = el('span', 'file-info');
    const name = el('span', 'file-name', file.name);
    name.title = file.name;
    info.appendChild(name);

    const meta = el('span', 'file-meta');
    meta.appendChild(el('span', '', formatSize(file.size)));
    meta.appendChild(el('span', 'dot', '·'));
    meta.appendChild(el('span', '', formatWhen(file.createdAt)));
    meta.appendChild(el('span', 'dot', '·'));
    const device = el('span', 'file-device', `来自 ${file.device || '未知设备'}`);
    device.title = file.device || '未知设备';
    meta.appendChild(device);
    if (file.backedUp) {
      meta.appendChild(el('span', 'dot', '·'));
      const badge = el('span', 'keep-badge');
      badge.title = '已备份，不会被自动删除';
      badge.innerHTML = `${icon('shield')}<span>已备份</span>`;
      meta.appendChild(badge);
    }
    info.appendChild(meta);
    main.appendChild(info);

    main.addEventListener('click', () => openPreview(file));

    const actions = el('div', 'file-actions');
    const download = el('a', 'file-download');
    download.href = fileDownloadUrl(file);
    download.download = file.name;
    download.title = `下载 ${file.name}`;
    download.setAttribute('aria-label', `下载 ${file.name}`);
    download.innerHTML = `${icon('download')}<span>下载</span>`;
    download.addEventListener('click', () => {
      toast(`正在下载「${file.name}」`);
    });

    const backup = el('button', `file-backup${file.backedUp ? ' is-backed' : ''}`);
    backup.type = 'button';
    backup.title = file.backedUp
      ? '已备份，不会被自动删除；点击取消备份'
      : '备份：保留这个文件，不参与自动删除';
    backup.setAttribute(
      'aria-label',
      file.backedUp ? `取消备份 ${file.name}` : `备份 ${file.name}`,
    );
    backup.setAttribute('aria-pressed', String(Boolean(file.backedUp)));
    backup.innerHTML = icon('shield');
    backup.addEventListener('click', () => toggleFileBackup(file));

    const remove = el('button', 'file-delete');
    remove.type = 'button';
    remove.title = `删除 ${file.name}`;
    remove.setAttribute('aria-label', `删除 ${file.name}`);
    remove.innerHTML = icon('trash');
    remove.addEventListener('click', () => requestDeleteFile(file));

    actions.append(download, backup, remove);
    row.append(main, actions);
    return row;
  }

  function renderMessages() {
    refs.textCount.textContent = `${state.messages.length} 条`;
    refs.textEmpty.hidden = state.messages.length > 0;
    const previousScroll = refs.textList.scrollTop;
    refs.textList.replaceChildren(...state.messages.map(createMessageItem));
    if (previousScroll > 40) refs.textList.scrollTop = previousScroll;
    else refs.textList.scrollTop = 0;
  }

  function createMessageItem(message) {
    const item = el('li', 'text-item');
    if (newMessageIds.has(message.id)) item.classList.add('is-new');

    const body = el('div', 'text-body', message.text);
    body.dir = 'auto';
    item.appendChild(body);

    const foot = el('div', 'text-item-foot');
    const meta = el('div', 'text-meta');
    const device = el('span', 'device', message.device || '未知设备');
    device.title = message.device || '未知设备';
    meta.appendChild(device);
    meta.appendChild(el('span', '', '·'));
    meta.appendChild(el('span', '', formatWhen(message.createdAt)));
    foot.appendChild(meta);

    const actions = el('div', 'text-actions');
    const copy = el('button', 'text-action');
    copy.type = 'button';
    copy.title = '复制这段文字';
    copy.setAttribute('aria-label', '复制这段文字');
    copy.innerHTML = icon('copy');
    copy.addEventListener('click', () => copyText(message.text, '文字已复制'));

    const remove = el('button', 'text-action danger');
    remove.type = 'button';
    remove.title = '删除这条文字';
    remove.setAttribute('aria-label', '删除这条文字');
    remove.innerHTML = icon('trash');
    remove.addEventListener('click', () => requestDeleteMessage(message));

    actions.append(copy, remove);
    foot.appendChild(actions);
    item.appendChild(foot);
    return item;
  }

  // -------------------------------------------------------------------------
  // Text clipboard
  // -------------------------------------------------------------------------

  function updateCharCount() {
    const length = refs.textInput.value.length;
    refs.charCount.textContent = `${length} / ${state.limits.maxTextLength}`;
    refs.charCount.classList.toggle('near-limit', length > state.limits.maxTextLength * 0.9);
  }

  async function sendMessage() {
    const text = refs.textInput.value.trim();
    if (!text || sendingText) return;

    sendingText = true;
    refs.sendText.disabled = true;
    try {
      const payload = await apiJson('/api/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device': encodeComponent(deviceName),
        },
        body: JSON.stringify({ text }),
      });

      refs.textInput.value = '';
      updateCharCount();

      if (payload.message && !state.messages.some((message) => message.id === payload.message.id)) {
        state.messages.unshift(payload.message);
        newMessageIds.add(payload.message.id);
        renderMessages();
      }
      toast('文字已发送到所有设备');
      refs.textInput.focus({ preventScroll: true });
    } catch (error) {
      toast(error.message || '发送失败', 'error');
    } finally {
      sendingText = false;
      refs.sendText.disabled = false;
    }
  }

  async function requestDeleteMessage(message) {
    const ok = await askConfirm({
      title: '删除这条文字？',
      message: '删除后会从所有设备上消失，无法恢复。',
      confirmLabel: '删除',
    });
    if (!ok) return;
    try {
      await apiJson(`/api/messages/${encodeURIComponent(message.id)}`, { method: 'DELETE' });
      state.messages = state.messages.filter((item) => item.id !== message.id);
      lastSignature = '';
      renderMessages();
      toast('文字已删除');
    } catch (error) {
      toast(error.message || '删除失败', 'error');
    }
  }

  async function clearAllMessages() {
    if (!state.messages.length) {
      toast('目前还没有文字消息');
      return;
    }
    const ok = await askConfirm({
      title: '清空所有文字？',
      message: `将删除 ${state.messages.length} 条文字消息，所有设备上的记录都会消失。`,
      confirmLabel: '清空',
    });
    if (!ok) return;
    try {
      await apiJson('/api/messages', { method: 'DELETE' });
      state.messages = [];
      lastSignature = '';
      renderMessages();
      toast('文字已清空');
    } catch (error) {
      toast(error.message || '清空失败', 'error');
    }
  }

  // -------------------------------------------------------------------------
  // Files: delete / preview
  // -------------------------------------------------------------------------

  async function requestDeleteFile(file) {
    const ok = await askConfirm({
      title: '删除这个文件？',
      message: `“${file.name}”${file.backedUp ? '已备份；' : ''}删除后仍会从所有设备中移除，无法恢复。`,
      confirmLabel: '删除',
    });
    if (!ok) return;
    try {
      await apiJson(`/api/files/${encodeURIComponent(file.id)}`, { method: 'DELETE' });
      state.files = state.files.filter((item) => item.id !== file.id);
      lastSignature = '';
      renderFiles();
      if (previewFile?.id === file.id) closeModal(refs.previewModal);
      toast('文件已删除');
    } catch (error) {
      toast(error.message || '删除失败', 'error');
    }
  }

  async function toggleFileBackup(file) {
    const nextBackedUp = !file.backedUp;

    if (!nextBackedUp) {
      const ageDays = (Date.now() - Number(file.createdAt)) / 86400000;
      const warning =
        ageDays >= state.limits.retentionDays
          ? '这个文件已经超过自动清理期限，取消备份后会在下一次清理时被删除。'
          : '取消后，这个文件会重新受自动清理限制，超过保留期限可能被删除。';
      const ok = await askConfirm({
        title: '取消备份？',
        message: warning,
        confirmLabel: '取消备份',
      });
      if (!ok) return;
    }

    try {
      const payload = await apiJson(`/api/files/${encodeURIComponent(file.id)}/backup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backedUp: nextBackedUp }),
      });
      if (payload.file) {
        const index = state.files.findIndex((item) => item.id === file.id);
        if (index >= 0) state.files[index] = { ...state.files[index], ...payload.file };
      }
      lastSignature = '';
      renderFiles();
      toast(nextBackedUp ? '已备份，不会被自动删除' : '已取消备份');
    } catch (error) {
      toast(error.message || '备份操作失败', 'error');
    }
  }

  async function backupAllFiles() {
    const unbacked = state.files.filter((file) => !file.backedUp);
    if (!unbacked.length) {
      toast('所有文件都已经备份');
      return;
    }
    const ok = await askConfirm({
      title: '备份全部文件？',
      message: `将把 ${unbacked.length} 个文件标记为已备份。已备份文件不会被 ${state.limits.retentionDays} 天自动清理，只有手动删除才会移除。`,
      confirmLabel: '全部备份',
    });
    if (!ok) return;

    try {
      const result = await apiJson('/api/files/backup-all', { method: 'POST' });
      const now = Date.now();
      state.files = state.files.map((file) =>
        file.backedUp ? file : { ...file, backedUp: true, backedUpAt: now },
      );
      lastSignature = '';
      renderFiles();
      toast(result.count ? `已备份 ${result.count} 个文件` : '所有文件都已经备份');
    } catch (error) {
      toast(error.message || '批量备份失败', 'error');
    }
  }

  function previewKind(file) {
    if (canPreviewImage(file)) return 'image';
    if (canPreviewVideo(file)) return 'video';
    if (canPreviewAudio(file)) return 'audio';
    if (isPdf(file)) return 'pdf';
    if (isTextFile(file)) return 'text';
    return 'unsupported';
  }

  function buildUnsupportedPreview(file) {
    const wrapper = el('div', 'preview-unsupported');
    wrapper.innerHTML = icon(iconForKind(kindOf(file)));
    wrapper.appendChild(el('h3', '', '此格式暂不支持在线预览'));
    wrapper.appendChild(el('p', '', '可以先下载到设备，再用对应的应用打开。预览不会自动保存文件。'));
    const download = el('a', 'btn btn-primary');
    download.href = fileDownloadUrl(file);
    download.download = file.name;
    download.innerHTML = `${icon('download')}<span>下载文件</span>`;
    wrapper.appendChild(download);
    return wrapper;
  }

  function openPreview(file) {
    previewFile = file;
    previewAbort?.abort();
    previewAbort = null;
    const token = ++previewToken;
    const kind = kindOf(file);

    refs.previewName.textContent = file.name;
    refs.previewName.title = file.name;
    refs.previewMeta.textContent = [
      formatSize(file.size),
      formatWhen(file.createdAt),
      `来自 ${file.device || '未知设备'}`,
    ].join(' · ');
    refs.previewIcon.className = `file-icon file-icon-large kind-${kind}`;
    refs.previewIcon.innerHTML = icon(iconForKind(kind));
    refs.previewDownload.href = fileDownloadUrl(file);
    refs.previewDownload.download = file.name;
    refs.previewStage.replaceChildren();

    const preview = previewKind(file);
    if (preview === 'image') {
      const image = document.createElement('img');
      image.className = 'preview-image';
      image.src = fileRawUrl(file);
      image.alt = file.name;
      image.addEventListener('error', () => {
        if (token !== previewToken) return;
        refs.previewStage.replaceChildren(buildUnsupportedPreview(file));
      });
      refs.previewStage.appendChild(image);
    } else if (preview === 'video') {
      const video = document.createElement('video');
      video.className = 'preview-video';
      video.controls = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.src = fileRawUrl(file);
      refs.previewStage.appendChild(video);
    } else if (preview === 'audio') {
      const wrapper = el('div', 'audio-preview');
      const art = el('div', 'audio-art');
      art.innerHTML = icon('music');
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = fileRawUrl(file);
      wrapper.append(art, audio);
      refs.previewStage.appendChild(wrapper);
    } else if (preview === 'pdf') {
      const frame = document.createElement('iframe');
      frame.className = 'preview-pdf';
      frame.title = `PDF 预览：${file.name}`;
      frame.src = fileRawUrl(file);
      refs.previewStage.appendChild(frame);
    } else if (preview === 'text') {
      renderTextPreview(file, token);
    } else {
      refs.previewStage.appendChild(buildUnsupportedPreview(file));
    }

    openModal(refs.previewModal, refs.previewDownload);
  }

  async function renderTextPreview(file, token) {
    const wrapper = el('div', 'text-preview-wrap');
    const note = el('p', 'text-preview-note', '正在加载文本预览…');
    const pre = el('pre', 'text-preview', '');
    wrapper.append(note, pre);
    refs.previewStage.appendChild(wrapper);

    if (file.size === 0) {
      note.hidden = true;
      pre.textContent = '（空文件）';
      return;
    }

    const controller = new AbortController();
    previewAbort = controller;
    try {
      const response = await fetch(fileRawUrl(file), {
        headers: { Range: `bytes=0-${TEXT_PREVIEW_BYTES - 1}` },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`加载失败（${response.status}）`);
      const buffer = await response.arrayBuffer();
      if (token !== previewToken) return;
      const text = new TextDecoder('utf-8').decode(buffer);
      pre.textContent = text || '（空文件）';
      if (file.size > TEXT_PREVIEW_BYTES) {
        note.hidden = false;
        note.textContent = `文件较大，仅显示前 256 KB（文件共 ${formatSize(file.size)}）`;
      } else {
        note.hidden = true;
      }
    } catch (error) {
      if (error.name === 'AbortError') return;
      if (token !== previewToken) return;
      note.hidden = true;
      pre.textContent = `无法加载文本预览：${error.message}`;
    }
  }

  // -------------------------------------------------------------------------
  // Modals / confirm
  // -------------------------------------------------------------------------

  function openModal(modal, focusTarget) {
    if (!modal) return;
    if (activeModal && activeModal !== modal) closeModal(activeModal);
    if (modal.hidden) {
      lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      modal.hidden = false;
    }
    activeModal = modal;
    document.body.classList.add('modal-open');
    requestAnimationFrame(() => {
      const target =
        typeof focusTarget === 'string' ? modal.querySelector(focusTarget) : focusTarget;
      if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
    });
  }

  function closeModal(modal = activeModal) {
    if (!modal || modal.hidden) return;
    modal.hidden = true;

    if (modal === refs.previewModal) {
      previewAbort?.abort();
      previewAbort = null;
      previewToken += 1;
      refs.previewStage.replaceChildren();
      previewFile = null;
    }

    if (modal === refs.confirmModal && confirmResolver) {
      const resolve = confirmResolver;
      confirmResolver = null;
      resolve(false);
    }

    if (activeModal === modal) {
      activeModal = null;
      const anyOpen = [...document.querySelectorAll('.modal')].some((item) => !item.hidden);
      if (!anyOpen) document.body.classList.remove('modal-open');
      if (lastFocused && lastFocused.isConnected) lastFocused.focus({ preventScroll: true });
      lastFocused = null;
    }
  }

  function settleConfirm(value) {
    const resolve = confirmResolver;
    confirmResolver = null;
    closeModal(refs.confirmModal);
    if (resolve) resolve(value);
  }

  function askConfirm({ title, message, confirmLabel = '删除' }) {
    if (confirmResolver) {
      const resolve = confirmResolver;
      confirmResolver = null;
      closeModal(refs.confirmModal);
      resolve(false);
    }
    refs.confirmTitle.textContent = title;
    refs.confirmText.textContent = message;
    refs.confirmOk.textContent = confirmLabel;
    openModal(refs.confirmModal, refs.confirmCancel);
    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }

  function handleTabTrap(event) {
    if (!activeModal) return;
    const focusables = [
      ...activeModal.querySelectorAll(
        'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((node) => node.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  // -------------------------------------------------------------------------
  // Connect / QR
  // -------------------------------------------------------------------------

  function renderQr(target, url) {
    if (!target) return;
    target.replaceChildren();
    if (typeof window.qrcode !== 'function') {
      const fallback = el('div', 'qr-fallback', url);
      target.appendChild(fallback);
      return;
    }
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      target.innerHTML = qr.createSvgTag({
        cellSize: 4,
        margin: 3,
        scalable: true,
        alt: { text: `扫码打开 ${url}` },
      });
    } catch {
      const fallback = el('div', 'qr-fallback', url);
      target.appendChild(fallback);
    }
  }

  function renderUrlOptions() {
    refs.urlList.replaceChildren();
    if (!state.urls.length) {
      state.urls = [{ name: '当前地址', url: location.origin }];
    }
    for (const item of state.urls) {
      const button = el('button', 'url-option');
      button.type = 'button';
      button.classList.toggle('active', item.url === state.primaryUrl);
      button.setAttribute('aria-pressed', String(item.url === state.primaryUrl));
      button.title = `使用 ${item.url}`;
      const code = el('code', '', item.url);
      const label = el('span', '', interfaceLabel(item.name));
      button.append(code, label);
      button.addEventListener('click', () => {
        state.primaryUrl = item.url;
        renderConnectionAddress();
      });
      refs.urlList.appendChild(button);
    }
  }

  function renderConnectionAddress() {
    refs.primaryUrl.textContent = state.primaryUrl;
    refs.primaryUrl.title = state.primaryUrl;
    refs.modalUrl.textContent = state.primaryUrl;
    refs.modalUrl.title = state.primaryUrl;
    renderQr(refs.qrCard, state.primaryUrl);
    renderQr(refs.qrModal, state.primaryUrl);
    renderUrlOptions();
  }

  function normaliseUrls(info) {
    const origin = location.origin;
    const loopback = isLoopbackHost(location.hostname);
    let urls = Array.isArray(info.urls)
      ? info.urls.filter((item) => item && typeof item.url === 'string' && /^https?:\/\//.test(item.url))
      : [];

    if (!loopback) {
      urls = [
        { name: '当前地址', address: location.hostname, url: origin },
        ...urls.filter((item) => item.url !== origin),
      ];
    } else {
      if (info.primary && !urls.some((item) => item.url === info.primary)) {
        urls.unshift({ name: '推荐地址', url: info.primary });
      }
      if (!urls.length) urls = [{ name: '本机地址', url: origin }];
    }

    const seen = new Set();
    urls = urls.filter((item) => {
      if (seen.has(item.url)) return false;
      seen.add(item.url);
      return true;
    });

    if (!loopback) state.primaryUrl = origin;
    else if (urls.some((item) => item.url === info.primary)) state.primaryUrl = info.primary;
    else state.primaryUrl = urls[0].url;
    state.urls = urls;
  }

  async function loadInfo() {
    try {
      const info = await apiJson('/api/info');
      normaliseUrls(info);
      if (info.storage) updateStorage(info.storage);
    } catch {
      state.urls = [{ name: '当前地址', url: location.origin }];
      state.primaryUrl = location.origin;
    }
    renderConnectionAddress();
  }

  function openConnectModal() {
    renderQr(refs.qrModal, state.primaryUrl);
    openModal(refs.connectModal, refs.connectModal.querySelector('[data-close]'));
  }

  // -------------------------------------------------------------------------
  // Uploads
  // -------------------------------------------------------------------------

  function normalisedUploadName(file) {
    if (file.name && file.name.trim() && file.name !== 'blob') return file.name;
    const extMap = {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/gif': 'gif',
      'image/webp': 'webp',
      'image/avif': 'avif',
    };
    const ext = extMap[file.type] || 'bin';
    const stamp = new Date()
      .toLocaleString('zh-CN', { hour12: false })
      .replace(/[^\d]/g, '')
      .slice(-12);
    return `粘贴文件-${stamp}.${ext}`;
  }

  function enqueueFiles(fileList) {
    const files = Array.from(fileList || []).filter((file) => file && typeof file.size === 'number');
    if (!files.length) return;
    const maxBytes = state.limits.maxFileMB * 1024 * 1024;

    for (const file of files) {
      const item = {
        id: `upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        name: normalisedUploadName(file),
        size: file.size,
        progress: 0,
        status: 'waiting',
        error: '',
        xhr: null,
      };
      if (file.size > maxBytes) {
        item.status = 'error';
        item.error = `超过 ${formatLimit(state.limits.maxFileMB)} 限制`;
      } else if (state.storage && file.size > state.storage.freeBytes) {
        item.status = 'error';
        item.error = `超过剩余空间（剩余 ${formatSize(state.storage.freeBytes)}）`;
      }
      uploadQueue.push(item);
    }
    renderQueue();
    pumpQueue();
    if (files.length === 1) toast(`准备发送「${files[0].name || '文件'}」`);
    else toast(`已加入 ${files.length} 个文件`);
  }

  function uploadSummary() {
    const active = uploadQueue.filter((item) => item.status === 'uploading').length;
    const waiting = uploadQueue.filter((item) => item.status === 'waiting').length;
    const completed = uploadQueue.filter((item) => item.status === 'complete').length;
    const failed = uploadQueue.filter((item) => item.status === 'error').length;
    if (active) return `${active} 个传输中${waiting ? ` · ${waiting} 个等待` : ''}`;
    if (waiting) return `${waiting} 个等待发送`;
    if (failed) return `${failed} 个失败 · ${completed} 个完成`;
    if (completed) return `${completed} 个文件已发送`;
    return '';
  }

  function renderQueue() {
    refs.queueCard.hidden = uploadQueue.length === 0;
    if (!uploadQueue.length) return;
    refs.queueSummary.textContent = uploadSummary();
    refs.queueList.replaceChildren(...uploadQueue.map(createQueueItem));
  }

  function createQueueItem(item) {
    const node = el('div', `queue-item ${item.status}`);
    node.dataset.queueId = item.id;

    const main = el('div', 'queue-main');
    const mark = el('span', 'queue-icon');
    mark.innerHTML = icon(
      item.status === 'complete' ? 'check' : item.status === 'error' ? 'close' : 'upload',
    );
    main.appendChild(mark);

    const info = el('div', 'queue-info');
    const name = el('div', 'queue-name', item.name);
    name.title = item.name;
    info.appendChild(name);

    const meta = el('div', 'queue-meta');
    meta.appendChild(el('span', '', formatSize(item.size)));
    let statusText = '等待中';
    if (item.status === 'uploading') statusText = `上传中 ${item.progress}%`;
    else if (item.status === 'complete') statusText = '已发送';
    else if (item.status === 'error') statusText = item.error || '上传失败';
    meta.appendChild(el('span', 'queue-status', statusText));
    info.appendChild(meta);
    main.appendChild(info);

    const remove = el('button', 'queue-remove');
    remove.type = 'button';
    remove.title = '移除';
    remove.setAttribute('aria-label', `移除 ${item.name}`);
    remove.innerHTML = icon('close');
    remove.dataset.queueRemove = item.id;
    if (item.status === 'uploading') remove.hidden = true;
    main.appendChild(remove);
    node.appendChild(main);

    const progress = el('div', 'queue-progress');
    const bar = el('div', 'queue-bar');
    bar.style.width = `${item.status === 'complete' ? 100 : item.progress}%`;
    progress.appendChild(bar);
    node.appendChild(progress);
    return node;
  }

  function updateQueueProgress(item) {
    const node = refs.queueList.querySelector(`[data-queue-id="${item.id}"]`);
    if (!node) return;
    const bar = node.querySelector('.queue-bar');
    const status = node.querySelector('.queue-status');
    if (bar) bar.style.width = `${item.progress}%`;
    if (status) status.textContent = `上传中 ${item.progress}%`;
  }

  function pumpQueue() {
    while (activeUploads < MAX_PARALLEL_UPLOADS) {
      const next = uploadQueue.find((item) => item.status === 'waiting');
      if (!next) break;
      startUpload(next);
    }
  }

  function startUpload(item) {
    item.status = 'uploading';
    item.progress = 0;
    activeUploads += 1;
    renderQueue();

    const xhr = new XMLHttpRequest();
    item.xhr = xhr;
    let settled = false;

    const finish = (status, errorMessage = '') => {
      if (settled) return;
      settled = true;
      activeUploads = Math.max(0, activeUploads - 1);
      item.status = status;
      item.error = errorMessage;
      item.xhr = null;
      if (status === 'complete') item.progress = 100;
      renderQueue();
      pumpQueue();
      if (status === 'complete') {
        setTimeout(() => {
          const index = uploadQueue.findIndex((entry) => entry.id === item.id);
          if (index >= 0 && uploadQueue[index].status === 'complete') {
            uploadQueue.splice(index, 1);
            renderQueue();
          }
        }, 4000);
      } else if (errorMessage) {
        toast(`${item.name}：${errorMessage}`, 'error');
      }
    };

    xhr.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return;
      item.progress = Math.min(99, Math.max(1, Math.round((event.loaded / event.total) * 100)));
      updateQueueProgress(item);
    });

    xhr.addEventListener('load', () => {
      let payload = {};
      try {
        payload = JSON.parse(xhr.responseText || '{}');
      } catch {
        payload = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        if (payload.file && !state.files.some((file) => file.id === payload.file.id)) {
          state.files.unshift(payload.file);
          newFileIds.add(payload.file.id);
          renderFiles();
        }
        finish('complete');
      } else {
        finish('error', payload.error || `上传失败（${xhr.status}）`);
      }
    });

    xhr.addEventListener('error', () => finish('error', '网络连接中断'));
    xhr.addEventListener('abort', () => finish('error', '已取消'));

    xhr.open('POST', '/api/upload');
    xhr.setRequestHeader('X-File-Name', encodeComponent(item.name));
    xhr.setRequestHeader('X-File-Type', item.file.type || '');
    xhr.setRequestHeader('X-Device', encodeComponent(deviceName));
    xhr.send(item.file);
  }

  function removeQueueItem(id) {
    const index = uploadQueue.findIndex((item) => item.id === id);
    if (index < 0) return;
    if (uploadQueue[index].status === 'uploading') return;
    uploadQueue.splice(index, 1);
    renderQueue();
  }

  function clearFinishedQueue() {
    for (let index = uploadQueue.length - 1; index >= 0; index -= 1) {
      const status = uploadQueue[index].status;
      if (status === 'complete' || status === 'error') uploadQueue.splice(index, 1);
    }
    renderQueue();
  }

  // -------------------------------------------------------------------------
  // Drag / drop / paste / picker
  // -------------------------------------------------------------------------

  function hasFiles(event) {
    return Boolean(
      event.dataTransfer &&
        Array.from(event.dataTransfer.types || []).includes('Files'),
    );
  }

  function openFilePicker() {
    refs.fileInput.click();
  }

  function setupFileInput() {
    refs.pickButton.addEventListener('click', (event) => {
      event.stopPropagation();
      openFilePicker();
    });

    refs.dropzone.addEventListener('click', (event) => {
      if (event.target.closest('button, a, input')) return;
      openFilePicker();
    });

    refs.dropzone.addEventListener('keydown', (event) => {
      if (event.target !== refs.dropzone) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openFilePicker();
      }
    });

    refs.fileInput.addEventListener('change', () => {
      if (refs.fileInput.files?.length) enqueueFiles(refs.fileInput.files);
      refs.fileInput.value = '';
    });

    let dragDepth = 0;
    const setDragging = (active) => {
      refs.dropzone.classList.toggle('dragging', active);
      document.body.classList.toggle('dragging-files', active);
    };

    window.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth += 1;
      setDragging(true);
    });

    window.addEventListener('dragover', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });

    window.addEventListener('dragleave', () => {
      if (dragDepth === 0) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) setDragging(false);
    });

    window.addEventListener('drop', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth = 0;
      setDragging(false);
      if (event.dataTransfer?.files?.length) enqueueFiles(event.dataTransfer.files);
    });

    document.addEventListener('paste', (event) => {
      const clipboard = event.clipboardData;
      if (!clipboard) return;
      const files = [];
      if (clipboard.items) {
        for (const item of clipboard.items) {
          if (item.kind !== 'file') continue;
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (!files.length && clipboard.files) {
        files.push(...clipboard.files);
      }
      if (!files.length) return;
      event.preventDefault();
      enqueueFiles(files);
    });
  }

  // -------------------------------------------------------------------------
  // Server-sent events / polling
  // -------------------------------------------------------------------------

  async function fetchState() {
    const data = await apiJson('/api/state');
    applyState(data);
    setConnectionStatus('live', '已连接');
  }

  function connectEvents() {
    if (!('EventSource' in window)) {
      setConnectionStatus('connecting', '轮询中');
      return;
    }
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    clearTimeout(sseRetryTimer);
    eventSource = new EventSource(`/api/events?device=${encodeComponent(deviceName)}`);

    eventSource.addEventListener('open', () => {
      setConnectionStatus('live', '已连接');
    });

    eventSource.addEventListener('state', (event) => {
      try {
        applyState(JSON.parse(event.data));
        setConnectionStatus('live', '已连接');
      } catch {
        // Ignore a malformed snapshot and wait for the next one.
      }
    });

    eventSource.addEventListener('error', () => {
      if (eventSource?.readyState === EventSource.CLOSED) {
        setConnectionStatus('offline', '已断开');
        sseRetryTimer = setTimeout(connectEvents, 3000);
      } else {
        setConnectionStatus('connecting', '重连中');
      }
    });
  }

  // -------------------------------------------------------------------------
  // Event wiring
  // -------------------------------------------------------------------------

  function setupEvents() {
    setupFileInput();

    refs.textForm.addEventListener('submit', (event) => {
      event.preventDefault();
      sendMessage();
    });

    refs.textInput.addEventListener('input', updateCharCount);
    refs.textInput.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        sendMessage();
      }
    });

    refs.clearTexts.addEventListener('click', clearAllMessages);
    refs.clearQueue.addEventListener('click', clearFinishedQueue);

    refs.toggleHistory.addEventListener('click', toggleAllDays);
    refs.backupAll.addEventListener('click', backupAllFiles);
    refs.fileList.addEventListener('click', (event) => {
      const header = event.target.closest('.day-head');
      if (header) toggleDay(header.dataset.day);
    });

    refs.typeFilter.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-filter]');
      if (!chip) return;
      const nextFilter = chip.dataset.filter;
      if (!Object.prototype.hasOwnProperty.call(FILE_FILTERS, nextFilter)) return;
      if (nextFilter === activeFileFilter) return;
      activeFileFilter = nextFilter;
      renderFiles();
      if (nextFilter !== 'all') expandVisibleDays();
    });

    refs.resetFilter.addEventListener('click', () => {
      activeFileFilter = 'all';
      renderFiles();
    });

    refs.queueList.addEventListener('click', (event) => {
      const button = event.target.closest('[data-queue-remove]');
      if (button) removeQueueItem(button.dataset.queueRemove);
    });

    refs.copyUrl.addEventListener('click', () => copyText(state.primaryUrl, '访问地址已复制'));
    refs.copyModalUrl.addEventListener('click', () =>
      copyText(state.primaryUrl, '访问地址已复制'),
    );
    refs.openConnect.addEventListener('click', openConnectModal);
    refs.openConnectFromCard.addEventListener('click', openConnectModal);

    refs.previewDownload.addEventListener('click', () => {
      if (previewFile) toast(`正在下载「${previewFile.name}」`);
    });

    refs.confirmOk.addEventListener('click', () => settleConfirm(true));
    refs.confirmCancel.addEventListener('click', () => settleConfirm(false));

    document.addEventListener('click', (event) => {
      const closer = event.target.closest('[data-close]');
      if (!closer) return;
      const modal = closer.closest('.modal');
      if (modal) closeModal(modal);
    });

    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && activeModal) {
        event.preventDefault();
        closeModal(activeModal);
      } else if (event.key === 'Tab' && activeModal) {
        handleTabTrap(event);
      }
    });

    window.addEventListener('online', () => {
      setConnectionStatus('connecting', '重连中');
      fetchState().catch(() => {});
      if (!eventSource || eventSource.readyState === EventSource.CLOSED) connectEvents();
    });

    window.addEventListener('offline', () => {
      setConnectionStatus('offline', '已离线');
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (!eventSource || eventSource.readyState !== EventSource.OPEN) {
        fetchState().catch(() => {});
      }
    });

    setInterval(() => {
      if (document.hidden) return;
      if (!eventSource || eventSource.readyState !== EventSource.OPEN) {
        fetchState().catch(() => {});
      }
    }, 8000);
  }

  async function init() {
    deviceName = loadDeviceName();
    refs.myDevice.textContent = deviceName;
    setupEvents();
    updateCharCount();

    await Promise.allSettled([loadInfo(), fetchState()]);
    connectEvents();

    setInterval(() => {
      if (document.hidden) return;
      apiJson('/api/info')
        .then((info) => {
          if (info && info.storage) updateStorage(info.storage);
        })
        .catch(() => {});
    }, 60000);
  }

  init();
})();
