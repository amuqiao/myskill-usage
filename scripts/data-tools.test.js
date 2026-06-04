const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

const {
  cleanSelf,
  dedupe,
  dedupeEvents,
  isSelfMonitorEvent,
  readEvents,
  summarizeEvents,
  writeEvents
} = require("./data-tools");

async function withTempEvents(t, events) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "skill-usage-data-"));
  const filePath = path.join(dir, "skill-events.jsonl");
  await writeEvents(filePath, events);
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return filePath;
}

test("data tools detect self-monitor events", () => {
  assert.equal(isSelfMonitorEvent({ skill: "skill-usage", source: "codex-monitor" }), true);
  assert.equal(isSelfMonitorEvent({ skill: "skill-usage", source: "manual" }), false);
  assert.equal(isSelfMonitorEvent({ skill: "openai-docs", source: "codex-monitor" }), false);
});

test("data stats summarize duplicates and self-monitor events", () => {
  const summary = summarizeEvents([
    { id: "a", skill: "skill-usage", source: "codex-monitor" },
    { id: "a", skill: "openai-docs", source: "codex-monitor" },
    { id: "b", skill: "pdf", source: "manual" }
  ]);

  assert.deepEqual(summary, {
    totalEvents: 3,
    uniqueSkills: 3,
    autoEvents: 2,
    duplicateIds: 1,
    selfMonitorEvents: 1
  });
});

test("data dedupe keeps first event for each id", () => {
  const result = dedupeEvents([
    { id: "a", skill: "first" },
    { id: "a", skill: "second" },
    { id: "b", skill: "third" }
  ]);

  assert.equal(result.removed, 1);
  assert.deepEqual(result.events.map((event) => event.skill), ["first", "third"]);
});

test("clean-self removes only self-monitor events and creates backup", async (t) => {
  const filePath = await withTempEvents(t, [
    { id: "a", skill: "skill-usage", source: "codex-monitor" },
    { id: "b", skill: "skill-usage", source: "manual" },
    { id: "c", skill: "openai-docs", source: "codex-monitor" }
  ]);

  const result = await cleanSelf(filePath);
  const remaining = await readEvents(filePath);

  assert.equal(result.removed, 1);
  assert.equal(result.kept, 2);
  assert.equal((await fs.stat(result.backupPath)).isFile(), true);
  assert.deepEqual(remaining.map((event) => event.id), ["b", "c"]);
});

test("dedupe command writes backup and removes duplicate ids", async (t) => {
  const filePath = await withTempEvents(t, [
    { id: "a", skill: "first" },
    { id: "a", skill: "second" },
    { id: "b", skill: "third" }
  ]);

  const result = await dedupe(filePath);
  const remaining = await readEvents(filePath);

  assert.equal(result.removed, 1);
  assert.equal(result.kept, 2);
  assert.equal((await fs.stat(result.backupPath)).isFile(), true);
  assert.deepEqual(remaining.map((event) => event.skill), ["first", "third"]);
});
