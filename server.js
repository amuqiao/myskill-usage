const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const util = require("node:util");
const { randomUUID } = require("node:crypto");
const { URL } = require("node:url");
const { startCodexLogMonitor } = require("./scripts/codex-log-monitor");
const { buildSnapshot, normalizeRange } = require("./lib/snapshot");

const PORT = Number(process.env.PORT || 3210);
const HOST = process.env.HOST || "127.0.0.1";
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const SERVER_STARTED_AT = new Date().toISOString();
const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const DATA_DIR = path.join(CODEX_HOME, "data", "skill-usage");
const EVENTS_FILE = path.join(DATA_DIR, "skill-events.jsonl");
const PROCESS_STATE_FILE = path.join(ROOT_DIR, "data", "dashboard-process.json");
const STDOUT_LOG_FILE = path.join(DATA_DIR, "dashboard.stdout.log");
const STDERR_LOG_FILE = path.join(DATA_DIR, "dashboard.stderr.log");
const LOG_DIR = process.env.LOG_DIR ? path.resolve(process.env.LOG_DIR) : "";
const FILE_STDOUT_LOG = LOG_DIR ? path.join(LOG_DIR, "dashboard.stdout.log") : "";
const FILE_STDERR_LOG = LOG_DIR ? path.join(LOG_DIR, "dashboard.stderr.log") : "";
const ENABLE_CODEX_MONITOR = process.env.ENABLE_CODEX_MONITOR === "1";
const MONITOR_STALE_MS = Math.max(30000, Number(process.env.CODEX_MONITOR_STALE_MS) || 120000);
const SESSIONS_DIR = path.join(CODEX_HOME, "sessions");

const sseClients = new Set();
let broadcastTimer = null;
let codexMonitor = null;
let eventsWatcher = null;
let eventsPoller = null;
let watcherRetryTimer = null;
const serviceHealth = {
  storageReady: false,
  lastStorageCheckAt: null,
  lastStorageError: null,
  fileLoggingReady: !LOG_DIR,
  fileLoggingError: null,
  eventWatcherMode: "not-started",
  eventWatcherStartedAt: null,
  eventWatcherError: null
};

let fileLoggingInstalled = false;

function formatLogLine(args) {
  return `${new Date().toISOString()} ${util.format(...args)}\n`;
}

async function installFileLogging() {
  if (!LOG_DIR || fileLoggingInstalled) {
    return;
  }

  const originalLog = console.log.bind(console);
  const originalWarn = console.warn.bind(console);
  const originalError = console.error.bind(console);

  await fsp.mkdir(LOG_DIR, { recursive: true });
  await Promise.all([
    fsp.appendFile(FILE_STDOUT_LOG, "", "utf8"),
    fsp.appendFile(FILE_STDERR_LOG, "", "utf8")
  ]);

  function appendLog(filePath, args) {
    fsp.appendFile(filePath, formatLogLine(args), "utf8").catch((error) => {
      serviceHealth.fileLoggingReady = false;
      serviceHealth.fileLoggingError = error.message || String(error);
      originalError("Failed to write dashboard log file:", error);
    });
  }

  console.log = (...args) => {
    originalLog(...args);
    appendLog(FILE_STDOUT_LOG, args);
  };
  console.warn = (...args) => {
    originalWarn(...args);
    appendLog(FILE_STDERR_LOG, args);
  };
  console.error = (...args) => {
    originalError(...args);
    appendLog(FILE_STDERR_LOG, args);
  };

  serviceHealth.fileLoggingReady = true;
  serviceHealth.fileLoggingError = null;
  fileLoggingInstalled = true;
}

function mimeTypeFor(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  const types = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon"
  };

  return types[extension] || "application/octet-stream";
}

function isPathInsideDirectory(parentDir, candidatePath) {
  const relativePath = path.relative(parentDir, candidatePath);
  return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
}

async function ensureStorage() {
  await fsp.mkdir(DATA_DIR, { recursive: true });

  try {
    await fsp.access(EVENTS_FILE, fs.constants.F_OK);
  } catch {
    await fsp.writeFile(EVENTS_FILE, "", "utf8");
  }

  await verifyStorage();
}

async function verifyStorage() {
  try {
    await fsp.access(EVENTS_FILE, fs.constants.R_OK | fs.constants.W_OK);
    await fsp.access(DATA_DIR, fs.constants.R_OK | fs.constants.W_OK);
    serviceHealth.storageReady = true;
    serviceHealth.lastStorageError = null;
  } catch (error) {
    serviceHealth.storageReady = false;
    serviceHealth.lastStorageError = error.message || String(error);
    throw error;
  } finally {
    serviceHealth.lastStorageCheckAt = new Date().toISOString();
  }
}

async function parseJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }

  const body = Buffer.concat(chunks).toString("utf8").trim();
  if (!body) {
    return {};
  }

  try {
    return JSON.parse(body);
  } catch (error) {
    error.statusCode = 400;
    error.message = "Request body must be valid JSON.";
    throw error;
  }
}

function toDate(value, fallback = new Date()) {
  const date = value ? new Date(value) : fallback;
  return Number.isNaN(date.getTime()) ? fallback : date;
}

function clampDuration(value) {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.round(value));
}

function normalizeMetadata(metadata) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return {};
  }

  return metadata;
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }

  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !error || error.code !== "ESRCH";
  }
}

function normalizeEvent(rawEvent = {}) {
  const skill = typeof rawEvent.skill === "string" ? rawEvent.skill.trim() : "";

  if (!skill) {
    const error = new Error("Each event requires a non-empty string field named `skill`.");
    error.statusCode = 400;
    throw error;
  }

  const status = typeof rawEvent.status === "string" ? rawEvent.status.toLowerCase() : "success";
  const now = new Date();
  const startedAt = toDate(rawEvent.startedAt, now);
  let durationMs = clampDuration(Number(rawEvent.durationMs));
  let endedAt = rawEvent.endedAt ? toDate(rawEvent.endedAt, now) : null;

  if (!endedAt && durationMs > 0) {
    endedAt = new Date(startedAt.getTime() + durationMs);
  }

  if (endedAt && durationMs === 0) {
    durationMs = clampDuration(endedAt.getTime() - startedAt.getTime());
  }

  if (!endedAt) {
    endedAt = new Date(startedAt.getTime() + durationMs);
  }

  return {
    id: typeof rawEvent.id === "string" && rawEvent.id ? rawEvent.id : randomUUID(),
    skill,
    status: ["success", "error", "running"].includes(status) ? status : "success",
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    durationMs,
    source: typeof rawEvent.source === "string" ? rawEvent.source : "unknown",
    sessionId: typeof rawEvent.sessionId === "string" ? rawEvent.sessionId : "default",
    model: typeof rawEvent.model === "string" ? rawEvent.model : "unknown",
    trigger: typeof rawEvent.trigger === "string" ? rawEvent.trigger : "manual",
    details: typeof rawEvent.details === "string" ? rawEvent.details : "",
    metadata: normalizeMetadata(rawEvent.metadata),
    createdAt: now.toISOString()
  };
}

async function appendEvents(events) {
  if (!Array.isArray(events) || events.length === 0) {
    return [];
  }

  const normalizedEvents = events.map(normalizeEvent);
  const existingEvents = await readEvents();
  const knownIds = new Set(existingEvents.map((event) => event.id).filter(Boolean));
  const created = [];

  for (const event of normalizedEvents) {
    if (knownIds.has(event.id)) {
      continue;
    }

    knownIds.add(event.id);
    created.push(event);
  }

  if (!created.length) {
    return [];
  }

  const payload = created.map((event) => JSON.stringify(event)).join("\n") + "\n";
  await fsp.appendFile(EVENTS_FILE, payload, "utf8");
  scheduleBroadcast();
  return created;
}

async function readEvents() {
  const content = await fsp.readFile(EVENTS_FILE, "utf8");
  if (!content.trim()) {
    return [];
  }

  return content
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

async function getMonitorStatus() {
  let managedProcess = null;

  try {
    const raw = await fsp.readFile(PROCESS_STATE_FILE, "utf8");
    if (raw.trim()) {
      managedProcess = JSON.parse(raw);
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }

  const managedPid = Number(managedProcess?.pid);
  const managedAlive = isProcessAlive(managedPid);
  const runtime = codexMonitor ? codexMonitor.getStatus() : null;

  return {
    enabled: ENABLE_CODEX_MONITOR,
    currentPid: process.pid,
    currentStartedAt: SERVER_STARTED_AT,
    codexHome: CODEX_HOME,
    stdoutLogFile: STDOUT_LOG_FILE,
    stderrLogFile: STDERR_LOG_FILE,
    logDir: LOG_DIR || null,
    fileStdoutLog: FILE_STDOUT_LOG || null,
    fileStderrLog: FILE_STDERR_LOG || null,
    managed: {
      active: managedAlive,
      pid: managedAlive ? managedPid : null,
      port: managedAlive ? managedProcess.port : null,
      host: managedAlive ? managedProcess.host : null,
      startedAt: managedAlive ? managedProcess.startedAt : null,
      rootDir: managedAlive ? managedProcess.rootDir : null
    },
    runtime: runtime
      ? {
          startedAt: runtime.startedAt,
          lastPollAt: runtime.lastPollAt,
          lastMatchedAt: runtime.lastMatchedAt,
          lastFlushAt: runtime.lastFlushAt,
          matchedLines: runtime.matchedLines,
          ignoredLines: runtime.ignoredLines,
          emittedEvents: runtime.emittedEvents,
          activeInvocations: runtime.activeInvocations,
          trackedSessionFiles: runtime.trackedSessionFiles,
          ignoredSkills: runtime.ignoredSkills,
          sessionsDir: runtime.sessionsDir,
          skillsDir: runtime.skillsDir,
          closed: runtime.closed
        }
      : null
  };
}

async function getHealthStatus() {
  let storageError = null;
  let sessionsError = null;
  let eventsStat = null;

  try {
    await verifyStorage();
    eventsStat = await fsp.stat(EVENTS_FILE);
  } catch (error) {
    storageError = error.message || String(error);
  }

  if (ENABLE_CODEX_MONITOR) {
    try {
      const stat = await fsp.stat(SESSIONS_DIR);
      if (!stat.isDirectory()) {
        sessionsError = "sessions path exists but is not a directory";
      }
    } catch (error) {
      sessionsError = error.message || String(error);
    }
  }

  const monitor = await getMonitorStatus();
  const monitorRuntimeOk =
    !ENABLE_CODEX_MONITOR || Boolean(monitor.runtime && !monitor.runtime.closed);
  const lastPollMs = monitor.runtime?.lastPollAt
    ? Date.now() - new Date(monitor.runtime.lastPollAt).getTime()
    : null;
  const monitorFresh =
    !ENABLE_CODEX_MONITOR || (Number.isFinite(lastPollMs) && lastPollMs <= MONITOR_STALE_MS);
  const ok =
    !storageError &&
    !sessionsError &&
    monitorRuntimeOk &&
    monitorFresh &&
    serviceHealth.fileLoggingReady;

  return {
    ok,
    status: ok ? "ok" : "degraded",
    pid: process.pid,
    host: HOST,
    port: PORT,
    startedAt: SERVER_STARTED_AT,
    uptimeSec: Math.round(process.uptime()),
    codexHome: CODEX_HOME,
    sessionsDir: SESSIONS_DIR,
    dataDir: DATA_DIR,
    eventsFile: EVENTS_FILE,
    sseClients: sseClients.size,
    storage: {
      ok: !storageError,
      lastCheckAt: serviceHealth.lastStorageCheckAt,
      eventsFileSizeBytes: eventsStat ? eventsStat.size : null,
      error: storageError || serviceHealth.lastStorageError
    },
    sessions: {
      ok: !sessionsError,
      path: SESSIONS_DIR,
      error: sessionsError
    },
    fileLogging: {
      enabled: Boolean(LOG_DIR),
      ok: serviceHealth.fileLoggingReady,
      logDir: LOG_DIR || null,
      stdoutLogFile: FILE_STDOUT_LOG || null,
      stderrLogFile: FILE_STDERR_LOG || null,
      error: serviceHealth.fileLoggingError
    },
    eventWatcher: {
      mode: serviceHealth.eventWatcherMode,
      startedAt: serviceHealth.eventWatcherStartedAt,
      error: serviceHealth.eventWatcherError
    },
    monitorFresh: {
      ok: monitorFresh,
      staleAfterMs: MONITOR_STALE_MS,
      lastPollAgeMs: Number.isFinite(lastPollMs) ? lastPollMs : null
    },
    monitor
  };
}

async function getSnapshot(range = "12h") {
  const events = await readEvents();
  return {
    ...buildSnapshot(events, { range }),
    monitor: await getMonitorStatus()
  };
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(payload, null, 2));
}

async function serveStatic(res, pathname) {
  const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const normalizedPath = path.resolve(PUBLIC_DIR, relativePath);

  if (!isPathInsideDirectory(PUBLIC_DIR, normalizedPath)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

  try {
    const stat = await fsp.stat(normalizedPath);
    if (!stat.isFile()) {
      sendJson(res, 404, { error: "File not found" });
      return;
    }

    res.writeHead(200, {
      "Content-Type": mimeTypeFor(normalizedPath),
      "Cache-Control": "no-store"
    });

    fs.createReadStream(normalizedPath).pipe(res);
  } catch {
    sendJson(res, 404, { error: "File not found" });
  }
}

async function broadcastSnapshot() {
  if (!sseClients.size) {
    return;
  }

  const payload = `event: snapshot\ndata: ${JSON.stringify(await getSnapshot("12h"))}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

function scheduleBroadcast() {
  clearTimeout(broadcastTimer);
  broadcastTimer = setTimeout(() => {
    broadcastSnapshot().catch((error) => {
      console.error("Failed to broadcast snapshot:", error);
    });
  }, 80);
}

function startPollingWatcher() {
  if (eventsPoller) {
    return;
  }

  serviceHealth.eventWatcherMode = "polling";
  serviceHealth.eventWatcherStartedAt = new Date().toISOString();
  eventsPoller = setInterval(() => {
    scheduleBroadcast();
  }, 5000);
}

function closeFileWatcher() {
  if (!eventsWatcher) {
    return;
  }

  try {
    eventsWatcher.close();
  } catch (error) {
    serviceHealth.eventWatcherError = error.message || String(error);
  } finally {
    eventsWatcher = null;
  }
}

function scheduleFileWatcherRetry() {
  if (watcherRetryTimer) {
    return;
  }

  watcherRetryTimer = setTimeout(() => {
    watcherRetryTimer = null;
    startFileWatcher();
  }, 10000);
}

function startFileWatcher() {
  closeFileWatcher();

  try {
    eventsWatcher = fs.watch(EVENTS_FILE, { persistent: true }, () => {
      scheduleBroadcast();
    });
    eventsWatcher.on("error", (error) => {
      serviceHealth.eventWatcherError = error.message || String(error);
      console.error("Events file watcher failed:", error);
      closeFileWatcher();
      startPollingWatcher();
      scheduleFileWatcherRetry();
    });
    if (eventsPoller) {
      clearInterval(eventsPoller);
      eventsPoller = null;
    }
    serviceHealth.eventWatcherMode = "watch";
    serviceHealth.eventWatcherStartedAt = new Date().toISOString();
    serviceHealth.eventWatcherError = null;
  } catch (error) {
    serviceHealth.eventWatcherError = error.message || String(error);
    console.error("Events file watcher unavailable, falling back to polling:", error);
    startPollingWatcher();
    scheduleFileWatcherRetry();
  }
}

function generateDemoEvents(count = 80) {
  const skills = [
    "frontend-design",
    "openwiki",
    "webapp-testing",
    "doc-coauthoring",
    "pdf",
    "xlsx",
    "theme-factory",
    "mcp-builder"
  ];
  const models = ["gpt-5.4", "gpt-5.3-codex", "gpt-5.2", "gpt-5.1-codex-mini"];
  const sources = ["chat", "api", "cli", "workflow"];
  const triggers = ["manual", "agent", "schedule", "retry"];

  return Array.from({ length: count }, (_, index) => {
    const skill = skills[Math.floor(Math.random() * skills.length)];
    const durationMs = Math.round(300 + Math.random() * 180000);
    const startedAt = new Date(Date.now() - Math.random() * 1000 * 60 * 60 * 24 * 320);
    const endedAt = new Date(startedAt.getTime() + durationMs);
    const failed = Math.random() > 0.88;

    return {
      id: `demo-${Date.now()}-${index}-${randomUUID().slice(0, 8)}`,
      skill,
      status: failed ? "error" : "success",
      startedAt: startedAt.toISOString(),
      endedAt: endedAt.toISOString(),
      durationMs,
      source: sources[Math.floor(Math.random() * sources.length)],
      sessionId: `session-${1 + Math.floor(Math.random() * 12)}`,
      model: models[Math.floor(Math.random() * models.length)],
      trigger: triggers[Math.floor(Math.random() * triggers.length)],
      details: failed ? "rate limit / retry path" : "completed end-to-end",
      metadata: {
        promptTokens: Math.round(80 + Math.random() * 2500),
        completionTokens: Math.round(60 + Math.random() * 4000)
      }
    };
  });
}

async function handleApi(req, res, pathname, url) {
  if (req.method === "GET" && pathname === "/api/healthz") {
    const health = await getHealthStatus();
    sendJson(res, health.ok ? 200 : 503, health);
    return;
  }

  if (req.method === "GET" && pathname === "/api/stats") {
    const range = normalizeRange(url.searchParams.get("range") || "12h");
    sendJson(res, 200, await getSnapshot(range));
    return;
  }

  if (req.method === "POST" && pathname === "/api/events") {
    const body = await parseJsonBody(req);
    const events = Array.isArray(body) ? body : Array.isArray(body.events) ? body.events : [body];
    const created = await appendEvents(events);
    sendJson(res, 201, { ok: true, created });
    return;
  }

  if (req.method === "POST" && pathname === "/api/demo/seed") {
    const count = Math.max(1, Math.min(500, Number(url.searchParams.get("count")) || 80));
    const created = await appendEvents(generateDemoEvents(count));
    sendJson(res, 201, { ok: true, seeded: created.length });
    return;
  }

  if (req.method === "GET" && pathname === "/api/stream") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive"
    });

    res.write(": connected\n\n");
    sseClients.add(res);
    try {
      res.write(`event: snapshot\ndata: ${JSON.stringify(await getSnapshot("12h"))}\n\n`);
    } catch (error) {
      res.write(
        `event: error\ndata: ${JSON.stringify({
          message: error.message || "Failed to load initial snapshot."
        })}\n\n`
      );
    }

    const heartbeat = setInterval(() => {
      try {
        res.write(`event: heartbeat\ndata: {"ts":"${new Date().toISOString()}"}\n\n`);
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, 15000);

    req.on("close", () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
      res.end();
    });
    return;
  }

  sendJson(res, 404, { error: "Unknown API route." });
}

async function requestHandler(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);
    const { pathname } = url;

    if (pathname.startsWith("/api/")) {
      await handleApi(req, res, pathname, url);
      return;
    }

    await serveStatic(res, pathname);
  } catch (error) {
    const statusCode = error.statusCode || 500;
    sendJson(res, statusCode, { error: error.message || "Unexpected server error." });
  }
}

async function start() {
  await installFileLogging();
  await ensureStorage();
  startFileWatcher();

  if (ENABLE_CODEX_MONITOR) {
    codexMonitor = startCodexLogMonitor({
      appendEvents,
      logger: console
    });
  }

  const server = http.createServer(requestHandler);
  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.error(`Failed to start server: ${HOST}:${PORT} is already in use.`);
    } else if (error.code === "EACCES" || error.code === "EPERM") {
      console.error(`Failed to start server: no permission to bind ${HOST}:${PORT}.`);
    } else {
      console.error("Failed to start server:", error);
    }
    process.exitCode = 1;
    closeFileWatcher();
    if (eventsPoller) {
      clearInterval(eventsPoller);
    }
    if (watcherRetryTimer) {
      clearTimeout(watcherRetryTimer);
    }
    setTimeout(() => process.exit(1), 10);
  });
  server.listen(PORT, HOST, () => {
    console.log(`Skill dashboard running at http://${HOST}:${PORT}`);
  });
}

start().catch((error) => {
  console.error("Failed to start server:", error);
  process.exitCode = 1;
});
