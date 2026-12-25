'use strict';

/**
 * 局域网快传 · LAN Drop
 * 零依赖 Node.js 服务：同一 Wi-Fi 下的电脑与手机互传文件 / 文字。
 */

const http = require('node:http');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const VERSION = '1.1.0';
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const FILES_DIR = path.join(DATA_DIR, 'files');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_FILE_MB = Math.max(1, Number(process.env.MAX_FILE_MB) || 2048);
const MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024;
const MAX_TEXT_LENGTH = 20000;
const MAX_MESSAGES = 300;
const MAX_SSE_CLIENTS = 100;
const RETENTION_DAYS = Math.max(1, Number(process.env.RETENTION_DAYS) || 7);
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// 文件类型
// ---------------------------------------------------------------------------

const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  heic: 'image/heic',
  heif: 'image/heif',
  ico: 'image/x-icon',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  flac: 'audio/flac',
  aac: 'audio/aac',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  log: 'text/plain',
  xml: 'application/xml',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  js: 'text/javascript',
  mjs: 'text/javascript',
  ts: 'text/typescript',
  jsx: 'text/javascript',
  tsx: 'text/typescript',
  css: 'text/css',
  html: 'text/html',
  htm: 'text/html',
  py: 'text/x-python',
  sh: 'text/x-shellscript',
  zip: 'application/zip',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  epub: 'application/epub+zip',
  apk: 'application/vnd.android.package-archive',
  iso: 'application/x-iso9660-image',
};

const INLINE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'video/mp4',
  'video/webm',
  'video/ogg',
  'video/quicktime',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/ogg',
  'audio/flac',
  'audio/aac',
  'audio/webm',
  'application/pdf',
]);

const TEXT_TYPES = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/tab-separated-values',
  'text/yaml',
  'text/javascript',
  'text/typescript',
  'text/css',
  'text/x-python',
  'text/x-shellscript',
  'application/json',
  'application/xml',
  'application/javascript',
]);

function extensionOf(name) {
  const base = String(name || '');
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

function normaliseMime(name, provided) {
  let type = String(provided || '').split(';')[0].trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(type)) type = '';
  if (!type || type === 'application/octet-stream') {
    type = MIME_BY_EXT[extensionOf(name)] || 'application/octet-stream';
  }
  return type;
}

function serveTypeFor(file, download) {
  if (download) return { type: 'application/octet-stream', attachment: true };
  const mime = file.mime;
  if (INLINE_TYPES.has(mime)) return { type: mime, attachment: false };
  if (TEXT_TYPES.has(mime) || mime.startsWith('text/')) {
    return { type: 'text/plain; charset=utf-8', attachment: false };
  }
  // SVG/HTML 等可能带脚本的类型绝不内联执行。
  return { type: 'application/octet-stream', attachment: true };
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.headersSent || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function toWellFormed(value) {
  const text = String(value ?? '');
  if (typeof text.toWellFormed === 'function') return text.toWellFormed();
  return text.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '\uFFFD',
  );
}

function sanitiseName(input) {
  let name = toWellFormed(input);
  name = name.replace(/\\/g, '/').split('/').pop() || '';
  name = name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/["<>|:*?]/g, '_').trim();
  if (!name || name === '.' || name === '..') name = '未命名文件';
  if (name.length > 180) {
    const ext = extensionOf(name);
    const cut = Math.max(1, 180 - (ext ? ext.length + 1 : 0));
    name = name.slice(0, cut) + (ext ? `.${ext}` : '');
  }
  return name;
}

function sanitiseDevice(input) {
  return toWellFormed(input)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 48) || '未知设备';
}

function contentDisposition(name, mode) {
  const safeName = toWellFormed(name);
  const fallback = safeName
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_')
    .slice(0, 150) || 'download';
  const encoded = encodeURIComponent(safeName).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${mode}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start;
  let end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Number(match[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    end = Math.min(end, size - 1);
  }
  if (start > end || start >= size) return { unsatisfiable: true };
  return { start, end };
}

async function readJsonBody(req, limit = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('请求体过大');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('JSON 格式不正确');
    error.status = 400;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// 状态持久化
// ---------------------------------------------------------------------------

let state = { files: [], messages: [] };
let saveChain = Promise.resolve();
const sseClients = new Map();

function publicFile(file) {
  return {
    id: file.id,
    name: file.name,
    size: file.size,
    mime: file.mime,
    device: file.device,
    createdAt: file.createdAt,
    backedUp: Boolean(file.backedUp),
    backedUpAt: file.backedUpAt || null,
  };
}

function publicMessage(message) {
  return {
    id: message.id,
    text: message.text,
    device: message.device,
    createdAt: message.createdAt,
  };
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return '—';
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let index = 0;
  let size = value / 1024;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  const digits = size >= 100 ? 0 : size >= 10 ? 1 : 2;
  return `${size.toFixed(digits)} ${units[index]}`;
}

function storageInfo() {
  try {
    const stats = fs.statfsSync(DATA_DIR);
    const blockSize = Number(stats.bsize) || 4096;
    const totalBytes = Number(stats.blocks) * blockSize;
    const freeBytes = Number(stats.bavail) * blockSize;
    const usedBytes = Math.max(0, totalBytes - Number(stats.bfree) * blockSize);
    let dataDir = DATA_DIR;
    try {
      dataDir = fs.realpathSync(DATA_DIR);
    } catch {
      // 路径解析失败时保留原路径
    }
    return {
      dataDir,
      totalBytes,
      freeBytes,
      usedBytes,
      usedPct: totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0,
    };
  } catch {
    return null;
  }
}

function snapshot() {
  const clients = [...sseClients.values()].map((client) => client.name);
  return {
    files: state.files.slice().sort((a, b) => b.createdAt - a.createdAt).map(publicFile),
    messages: state.messages.slice().sort((a, b) => b.createdAt - a.createdAt).map(publicMessage),
    clients,
    limits: {
      maxFileMB: MAX_FILE_MB,
      maxTextLength: MAX_TEXT_LENGTH,
      retentionDays: RETENTION_DAYS,
    },
    storage: storageInfo(),
    version: VERSION,
  };
}

function persistState() {
  const payload = JSON.stringify({ version: 1, files: state.files, messages: state.messages });
  saveChain = saveChain
    .then(async () => {
      const tmp = `${STATE_FILE}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, payload, 'utf8');
      await fsp.rename(tmp, STATE_FILE);
    })
    .catch((error) => {
      console.error('[state] 保存失败:', error.message);
    });
  return saveChain;
}

async function loadState() {
  await fsp.mkdir(FILES_DIR, { recursive: true });
  let parsed = {};
  try {
    parsed = JSON.parse(await fsp.readFile(STATE_FILE, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[state] 读取失败，将从空状态开始:', error.message);
  }

  const files = [];
  for (const item of Array.isArray(parsed.files) ? parsed.files : []) {
    if (!item || typeof item.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(item.id)) continue;
    const stored = path.join(FILES_DIR, `${item.id}.bin`);
    try {
      const stat = await fsp.stat(stored);
      if (!stat.isFile()) continue;
      files.push({
        id: item.id,
        name: sanitiseName(item.name),
        size: stat.size,
        mime: normaliseMime(item.name, item.mime),
        device: sanitiseDevice(item.device),
        createdAt: Number(item.createdAt) || Date.now(),
        backedUp: Boolean(item.backedUp),
        backedUpAt: Number(item.backedUpAt) || null,
      });
    } catch {
      // 文件已被手动删除，忽略对应元数据。
    }
  }

  const messages = (Array.isArray(parsed.messages) ? parsed.messages : [])
    .filter((item) => item && typeof item.id === 'string' && typeof item.text === 'string')
    .slice(0, MAX_MESSAGES)
    .map((item) => ({
      id: item.id,
      text: item.text.slice(0, MAX_TEXT_LENGTH),
      device: sanitiseDevice(item.device),
      createdAt: Number(item.createdAt) || Date.now(),
    }));

  state = {
    files: files.sort((a, b) => a.createdAt - b.createdAt),
    messages: messages.sort((a, b) => b.createdAt - a.createdAt),
  };
}

// ---------------------------------------------------------------------------
// 局域网地址
// ---------------------------------------------------------------------------

function isPrivateIPv4(address) {
  if (/^10\./.test(address)) return true;
  if (/^192\.168\./.test(address)) return true;
  return /^172\.(1[6-9]|2\d|3[01])\./.test(address);
}

function lanUrls() {
  const skip = /^(lo|docker|br-|veth|virbr|vmnet|tailscale|wg\d*|tun|tap|zt|ham|bird|kube)/i;
  const list = [];
  const interfaces = os.networkInterfaces();
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (skip.test(name)) continue;
    for (const address of addresses || []) {
      if (address.family !== 'IPv4' || address.internal) continue;
      if (!isPrivateIPv4(address.address)) continue;
      if (address.address.startsWith('169.254.')) continue;
      list.push({
        name,
        address: address.address,
        url: `http://${address.address}:${PORT}`,
      });
    }
  }
  const score = (entry) => {
    if (entry.address.startsWith('192.168.')) return 0;
    if (entry.address.startsWith('10.')) return 1;
    return 2;
  };
  return list.sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
}

function getUrls() {
  const urls = lanUrls();
  if (process.env.PUBLIC_URL) {
    const custom = process.env.PUBLIC_URL.replace(/\/+$/, '');
    return [{ name: '自定义地址', address: '', url: custom }, ...urls.filter((item) => item.url !== custom)];
  }
  return urls;
}

function primaryUrl(urls) {
  return process.env.PUBLIC_URL ? process.env.PUBLIC_URL.replace(/\/+$/, '') : urls[0]?.url || `http://localhost:${PORT}`;
}

// ---------------------------------------------------------------------------
// SSE
// ---------------------------------------------------------------------------

function broadcast() {
  const payload = `event: state\ndata: ${JSON.stringify(snapshot())}\n\n`;
  for (const [id, client] of sseClients) {
    try {
      client.res.write(payload);
    } catch {
      sseClients.delete(id);
    }
  }
}

function handleEvents(req, res, url) {
  if (sseClients.size >= MAX_SSE_CLIENTS) {
    sendJson(res, 503, { error: '当前连接设备过多，请稍后再试' });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');

  const id = crypto.randomUUID();
  const client = {
    res,
    name: sanitiseDevice(url.searchParams.get('device')),
  };
  sseClients.set(id, client);

  const payload = `event: state\ndata: ${JSON.stringify(snapshot())}\n\n`;
  res.write(payload);
  broadcast();

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 20000);
  heartbeat.unref?.();

  const cleanup = () => {
    clearInterval(heartbeat);
    if (!sseClients.has(id)) return;
    sseClients.delete(id);
    broadcast();
  };
  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on('error', cleanup);
}

// ---------------------------------------------------------------------------
// 上传与下载
// ---------------------------------------------------------------------------

async function purgeExpiredFiles({ shouldBroadcast = true } = {}) {
  const cutoff = Date.now() - RETENTION_MS;
  const expired = state.files.filter((file) => !file.backedUp && file.createdAt < cutoff);
  if (!expired.length) return 0;

  const expiredIds = new Set(expired.map((file) => file.id));
  state.files = state.files.filter((file) => !expiredIds.has(file.id));

  for (const file of expired) {
    await fsp.rm(path.join(FILES_DIR, `${file.id}.bin`), { force: true }).catch(() => {});
  }

  await persistState();
  if (shouldBroadcast) broadcast();
  console.log(`[retention] 已自动清理 ${expired.length} 个超过 ${RETENTION_DAYS} 天的文件`);
  return expired.length;
}

async function handleUpload(req, res) {
  const rawName = req.headers['x-file-name'];
  let decodedName;
  try {
    decodedName = decodeURIComponent(String(rawName || ''));
  } catch {
    decodedName = String(rawName || '');
  }
  const name = sanitiseName(decodedName);
  const mime = normaliseMime(name, req.headers['x-file-type']);
  const device = sanitiseDevice(
    (() => {
      try {
        return decodeURIComponent(String(req.headers['x-device'] || ''));
      } catch {
        return String(req.headers['x-device'] || '');
      }
    })(),
  );

  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_FILE_BYTES) {
    req.resume();
    sendJson(res, 413, { error: `文件超过 ${MAX_FILE_MB} MB 限制` }, { Connection: 'close' });
    return;
  }

  const storage = storageInfo();
  if (storage && Number.isFinite(declared) && declared > storage.freeBytes) {
    req.resume();
    sendJson(
      res,
      507,
      {
        error: `服务器磁盘空间不足：剩余可用 ${formatBytes(storage.freeBytes)}，无法保存这个 ${formatBytes(declared)} 的文件`,
      },
      { Connection: 'close' },
    );
    return;
  }

  const id = crypto.randomUUID();
  const finalPath = path.join(FILES_DIR, `${id}.bin`);
  const tempPath = `${finalPath}.part`;
  let bytes = 0;
  let tooLarge = false;

  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > MAX_FILE_BYTES) {
        tooLarge = true;
        callback(Object.assign(new Error('文件过大'), { code: 'ETOOLARGE' }));
        return;
      }
      callback(null, chunk);
    },
  });

  try {
    await pipeline(req, limiter, fs.createWriteStream(tempPath, { flags: 'wx' }));
  } catch (error) {
    await fsp.rm(tempPath, { force: true }).catch(() => {});
    if (res.destroyed || res.writableEnded) return;
    if (tooLarge || error.code === 'ETOOLARGE') {
      sendJson(res, 413, { error: `文件超过 ${MAX_FILE_MB} MB 限制` }, { Connection: 'close' });
    } else if (error.code === 'ERR_STREAM_PREMATURE_CLOSE' || req.destroyed) {
      // 客户端主动取消，无需响应。
    } else if (error.code === 'ENOSPC') {
      console.error('[upload] 磁盘空间不足:', error.message);
      sendJson(res, 507, { error: '服务器磁盘空间不足，请清理旧文件后重试' }, { Connection: 'close' });
    } else {
      console.error('[upload] 失败:', error.message);
      sendJson(res, 500, { error: '上传失败，请重试' });
    }
    return;
  }

  try {
    await fsp.rename(tempPath, finalPath);
  } catch (error) {
    await fsp.rm(tempPath, { force: true }).catch(() => {});
    if (error.code === 'ENOSPC') {
      sendJson(res, 507, { error: '服务器磁盘空间不足，请清理旧文件后重试' }, { Connection: 'close' });
    } else {
      sendJson(res, 500, { error: '保存文件失败，请重试' });
    }
    return;
  }

  const file = {
    id,
    name,
    size: bytes,
    mime,
    device,
    createdAt: Date.now(),
    backedUp: false,
    backedUpAt: null,
  };
  state.files.push(file);
  await persistState();
  broadcast();
  sendJson(res, 201, { file: publicFile(file) });
}

async function serveFile(req, res, file, download) {
  const stored = path.join(FILES_DIR, `${file.id}.bin`);
  let stat;
  try {
    stat = await fsp.stat(stored);
  } catch {
    sendJson(res, 404, { error: '文件不存在' });
    return;
  }

  const { type, attachment } = serveTypeFor(file, download);
  const headers = {
    'Content-Type': type,
    'Content-Disposition': contentDisposition(file.name, attachment ? 'attachment' : 'inline'),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  };
  if (type.startsWith('text/plain')) {
    headers['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
  }

  const range = !download && req.headers.range ? parseRange(req.headers.range, stat.size) : null;
  if (range?.unsatisfiable) {
    res.writeHead(416, {
      ...headers,
      'Content-Range': `bytes */${stat.size}`,
      'Content-Length': 0,
    });
    res.end();
    return;
  }

  if (range) {
    res.writeHead(206, {
      ...headers,
      'Content-Length': range.end - range.start + 1,
      'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}`,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(stored, { start: range.start, end: range.end });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
    return;
  }

  res.writeHead(200, {
    ...headers,
    'Content-Length': stat.size,
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(stored);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

async function deleteFile(res, id) {
  const index = state.files.findIndex((file) => file.id === id);
  if (index === -1) {
    sendJson(res, 404, { error: '文件不存在' });
    return;
  }
  const [file] = state.files.splice(index, 1);
  await fsp.rm(path.join(FILES_DIR, `${file.id}.bin`), { force: true }).catch(() => {});
  await persistState();
  broadcast();
  sendJson(res, 200, { ok: true });
}

// ---------------------------------------------------------------------------
// 路由
// ---------------------------------------------------------------------------

const STATIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ['/icon-192.png', ['icon-192.png', 'image/png']],
  ['/icon-512.png', ['icon-512.png', 'image/png']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json; charset=utf-8']],
  ['/vendor/qrcode.js', ['vendor/qrcode.js', 'text/javascript; charset=utf-8']],
]);

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "frame-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

async function serveStatic(req, res, pathname) {
  const entry = STATIC_FILES.get(pathname);
  if (!entry) return false;
  const [file, type] = entry;
  try {
    const body = await fsp.readFile(path.join(PUBLIC_DIR, file));
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': body.length,
      'Cache-Control': pathname.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': CSP,
    });
    if (req.method === 'HEAD') res.end();
    else res.end(body);
    return true;
  } catch (error) {
    console.error('[static]', error.message);
    sendJson(res, 500, { error: '页面资源加载失败' });
    return true;
  }
}

async function handleRequest(req, res) {
  const hostHeader = req.headers.host || `localhost:${PORT}`;
  let url;
  try {
    url = new URL(req.url, `http://${hostHeader}`);
  } catch {
    sendJson(res, 400, { error: '请求地址不正确' });
    return;
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET, HEAD, POST, DELETE, OPTIONS' });
    res.end();
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    await handleApi(req, res, url);
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: '方法不允许' }, { Allow: 'GET, HEAD' });
    return;
  }

  if (await serveStatic(req, res, url.pathname)) return;
  sendJson(res, 404, { error: '页面不存在' });
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;

  if (pathname === '/api/info' && req.method === 'GET') {
    const urls = getUrls();
    sendJson(res, 200, {
      version: VERSION,
      port: PORT,
      urls,
      primary: primaryUrl(urls),
      maxFileMB: MAX_FILE_MB,
      maxTextLength: MAX_TEXT_LENGTH,
      retentionDays: RETENTION_DAYS,
      hostname: os.hostname(),
      storage: storageInfo(),
    });
    return;
  }

  if (pathname === '/api/state' && req.method === 'GET') {
    sendJson(res, 200, snapshot());
    return;
  }

  if (pathname === '/api/events' && req.method === 'GET') {
    handleEvents(req, res, url);
    return;
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    await handleUpload(req, res);
    return;
  }

  if (pathname === '/api/messages' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const text = typeof body.text === 'string' ? toWellFormed(body.text).trim() : '';
    if (!text) {
      sendJson(res, 400, { error: '文字内容不能为空' });
      return;
    }
    if (text.length > MAX_TEXT_LENGTH) {
      sendJson(res, 413, { error: `文字不能超过 ${MAX_TEXT_LENGTH} 个字符` });
      return;
    }
    const message = {
      id: crypto.randomUUID(),
      text,
      device: sanitiseDevice(
        (() => {
          try {
            return decodeURIComponent(String(req.headers['x-device'] || ''));
          } catch {
            return String(req.headers['x-device'] || '');
          }
        })(),
      ),
      createdAt: Date.now(),
    };
    state.messages.unshift(message);
    if (state.messages.length > MAX_MESSAGES) state.messages.length = MAX_MESSAGES;
    await persistState();
    broadcast();
    sendJson(res, 201, { message: publicMessage(message) });
    return;
  }

  if (pathname === '/api/messages' && req.method === 'DELETE') {
    state.messages = [];
    await persistState();
    broadcast();
    sendJson(res, 200, { ok: true });
    return;
  }

  const messageMatch = /^\/api\/messages\/([a-f0-9-]{36})$/i.exec(pathname);
  if (messageMatch && req.method === 'DELETE') {
    const before = state.messages.length;
    state.messages = state.messages.filter((message) => message.id !== messageMatch[1]);
    if (state.messages.length === before) {
      sendJson(res, 404, { error: '消息不存在' });
      return;
    }
    await persistState();
    broadcast();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === '/api/files/backup-all' && req.method === 'POST') {
    let changed = 0;
    const now = Date.now();
    for (const file of state.files) {
      if (file.backedUp) continue;
      file.backedUp = true;
      file.backedUpAt = now;
      changed += 1;
    }
    if (changed) {
      await persistState();
      broadcast();
    }
    sendJson(res, 200, { ok: true, count: changed });
    return;
  }

  const backupMatch = /^\/api\/files\/([a-f0-9-]{36})\/backup$/i.exec(pathname);
  if (backupMatch && req.method === 'POST') {
    const file = state.files.find((item) => item.id === backupMatch[1]);
    if (!file) {
      sendJson(res, 404, { error: '文件不存在' });
      return;
    }
    const body = await readJsonBody(req);
    const backedUp = Boolean(body.backedUp);
    file.backedUp = backedUp;
    file.backedUpAt = backedUp ? Date.now() : null;
    await persistState();
    broadcast();
    sendJson(res, 200, { file: publicFile(file) });
    return;
  }

  const fileMatch = /^\/api\/files\/([a-f0-9-]{36})(?:\/(raw|download))?$/i.exec(pathname);
  if (fileMatch) {
    const file = state.files.find((item) => item.id === fileMatch[1]);
    if (!file) {
      sendJson(res, 404, { error: '文件不存在' });
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      await serveFile(req, res, file, fileMatch[2] === 'download');
      return;
    }
    if (req.method === 'DELETE' && !fileMatch[2]) {
      await deleteFile(res, fileMatch[1]);
      return;
    }
    sendJson(res, 405, { error: '方法不允许' }, { Allow: 'GET, HEAD, DELETE' });
    return;
  }

  sendJson(res, 404, { error: '接口不存在' });
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((error) => {
    console.error('[request]', req.method, req.url, error);
    if (!res.headersSent && !res.destroyed) {
      sendJson(res, error.status || 500, { error: error.status ? error.message : '服务器内部错误' });
    } else {
      res.destroy();
    }
  });
});

server.requestTimeout = 0;
server.headersTimeout = 60000;
server.timeout = 0;

async function main() {
  await loadState();
  await purgeExpiredFiles({ shouldBroadcast: false });
  server.listen(PORT, HOST, () => {
    const urls = getUrls();
    console.log('');
    console.log(`  ${'局域网快传'}  v${VERSION}`);
    console.log(`  ${'本机访问'}  http://localhost:${PORT}`);
    for (const item of urls) {
      console.log(`  ${'手机访问'}  ${item.url}${item.name ? `  (${item.name})` : ''}`);
    }
    if (!urls.length) {
      console.log('  未检测到局域网 IPv4 地址，请检查网络连接。');
    }
    const storage = storageInfo();
    console.log(`  ${'存储位置'}  ${storage ? storage.dataDir : DATA_DIR}`);
    if (storage) {
      console.log(
        `  ${'磁盘剩余'}  ${formatBytes(storage.freeBytes)} / 共 ${formatBytes(storage.totalBytes)}（已用 ${storage.usedPct}%）`,
      );
    }
    console.log('');
    console.log('  手机与电脑连接同一个 Wi-Fi，扫码或输入上面的地址。');
    console.log('  按 Ctrl+C 停止服务。');
    console.log('');
  });

  const retentionTimer = setInterval(() => {
    purgeExpiredFiles().catch((error) => {
      console.error('[retention] 自动清理失败:', error.message);
    });
  }, 30 * 60 * 1000);
  retentionTimer.unref?.();
}

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用，请设置 PORT 环境变量后重试。`);
  } else {
    console.error('[server]', error);
  }
  process.exitCode = 1;
});

function shutdown() {
  for (const client of sseClients.values()) {
    try {
      client.res.end();
    } catch {
      // ignore
    }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main().catch((error) => {
  console.error('启动失败:', error);
  process.exit(1);
});
