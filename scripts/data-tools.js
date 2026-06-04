const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const SKILL_NAME = "skill-usage";

function getDefaultCodexHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
}

function getDataRoot(codexHome = getDefaultCodexHome()) {
  return path.join(codexHome, "data", SKILL_NAME);
}

function getEventsFile(codexHome = getDefaultCodexHome()) {
  return path.join(getDataRoot(codexHome), "skill-events.jsonl");
}

function timestampForFile() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
}

async function pathExists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readEvents(filePath) {
  if (!(await pathExists(filePath))) {
    return [];
  }

  const content = await fsp.readFile(filePath, "utf8");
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

async function writeEvents(filePath, events) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const payload = events.length ? `${events.map((event) => JSON.stringify(event)).join("\n")}\n` : "";
  await fsp.writeFile(filePath, payload, "utf8");
}

async function backupEventsFile(filePath) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  if (!(await pathExists(filePath))) {
    await fsp.writeFile(filePath, "", "utf8");
  }

  const backupPath = `${filePath}.bak-${timestampForFile()}`;
  await fsp.copyFile(filePath, backupPath);
  return backupPath;
}

function isSelfMonitorEvent(event) {
  return event && event.skill === SKILL_NAME && event.source === "codex-monitor";
}

function summarizeEvents(events) {
  const ids = new Set();
  let duplicateIds = 0;
  let autoEvents = 0;
  let selfMonitorEvents = 0;
  const skills = new Set();

  for (const event of events) {
    if (event.skill) {
      skills.add(event.skill);
    }
    if (event.source === "codex-monitor") {
      autoEvents += 1;
    }
    if (isSelfMonitorEvent(event)) {
      selfMonitorEvents += 1;
    }
    if (event.id) {
      if (ids.has(event.id)) {
        duplicateIds += 1;
      } else {
        ids.add(event.id);
      }
    }
  }

  return {
    totalEvents: events.length,
    uniqueSkills: skills.size,
    autoEvents,
    duplicateIds,
    selfMonitorEvents
  };
}

function dedupeEvents(events) {
  const seen = new Set();
  const deduped = [];
  let removed = 0;

  for (const event of events) {
    if (event.id && seen.has(event.id)) {
      removed += 1;
      continue;
    }
    if (event.id) {
      seen.add(event.id);
    }
    deduped.push(event);
  }

  return { events: deduped, removed };
}

async function cleanSelf(filePath) {
  const events = await readEvents(filePath);
  const backupPath = await backupEventsFile(filePath);
  const kept = events.filter((event) => !isSelfMonitorEvent(event));
  await writeEvents(filePath, kept);
  return { backupPath, removed: events.length - kept.length, kept: kept.length };
}

async function dedupe(filePath) {
  const events = await readEvents(filePath);
  const backupPath = await backupEventsFile(filePath);
  const result = dedupeEvents(events);
  await writeEvents(filePath, result.events);
  return { backupPath, removed: result.removed, kept: result.events.length };
}

function parseArgs(argv) {
  const [command = "stats", ...rest] = argv;
  const options = {};

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (!token.startsWith("--")) {
      continue;
    }

    const key = token.slice(2);
    const next = rest[index + 1];
    if (!next || next.startsWith("--")) {
      options[key] = "true";
      continue;
    }

    options[key] = next;
    index += 1;
  }

  return { command, options };
}

async function main() {
  const { command, options } = parseArgs(process.argv.slice(2));
  const codexHome = options["codex-home"] || getDefaultCodexHome();
  const filePath = options.file || getEventsFile(codexHome);

  switch (command) {
    case "stats": {
      const events = await readEvents(filePath);
      console.log(`事件文件: ${filePath}`);
      console.log(JSON.stringify(summarizeEvents(events), null, 2));
      break;
    }
    case "clean-self": {
      const result = await cleanSelf(filePath);
      console.log(`事件文件: ${filePath}`);
      console.log(`备份文件: ${result.backupPath}`);
      console.log(`已删除自引用误采集: ${result.removed}`);
      console.log(`保留事件: ${result.kept}`);
      break;
    }
    case "dedupe": {
      const result = await dedupe(filePath);
      console.log(`事件文件: ${filePath}`);
      console.log(`备份文件: ${result.backupPath}`);
      console.log(`已删除重复事件: ${result.removed}`);
      console.log(`保留事件: ${result.kept}`);
      break;
    }
    default:
      throw new Error(`不支持的数据命令: ${command}`);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  });
}

module.exports = {
  getEventsFile,
  readEvents,
  writeEvents,
  backupEventsFile,
  isSelfMonitorEvent,
  summarizeEvents,
  dedupeEvents,
  cleanSelf,
  dedupe
};
