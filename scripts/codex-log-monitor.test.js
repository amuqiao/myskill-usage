const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildMonitorEvent,
  isIgnoredSkill,
  parseSessionFunctionCallRecord,
  resolveIgnoredSkillNames
} = require("./codex-log-monitor");

test("Codex monitor ignores skill-usage by default", () => {
  const original = process.env.CODEX_MONITOR_IGNORED_SKILLS;
  delete process.env.CODEX_MONITOR_IGNORED_SKILLS;

  try {
    const ignored = resolveIgnoredSkillNames();
    assert.equal(isIgnoredSkill("skill-usage", ignored), true);
    assert.equal(isIgnoredSkill("openai-docs", ignored), false);
  } finally {
    if (original === undefined) {
      delete process.env.CODEX_MONITOR_IGNORED_SKILLS;
    } else {
      process.env.CODEX_MONITOR_IGNORED_SKILLS = original;
    }
  }
});

test("Codex monitor ignored skills can be configured", () => {
  const original = process.env.CODEX_MONITOR_IGNORED_SKILLS;
  process.env.CODEX_MONITOR_IGNORED_SKILLS = "alpha, beta";

  try {
    const ignored = resolveIgnoredSkillNames();
    assert.equal(isIgnoredSkill("alpha", ignored), true);
    assert.equal(isIgnoredSkill("BETA", ignored), true);
    assert.equal(isIgnoredSkill("skill-usage", ignored), false);
  } finally {
    if (original === undefined) {
      delete process.env.CODEX_MONITOR_IGNORED_SKILLS;
    } else {
      process.env.CODEX_MONITOR_IGNORED_SKILLS = original;
    }
  }
});

function functionCall(argumentsValue, overrides = {}) {
  return {
    type: "response_item",
    timestamp: "2026-06-04T12:00:00.000Z",
    payload: {
      type: "function_call",
      name: "functions.exec_command",
      call_id: "call-1",
      arguments: JSON.stringify(argumentsValue),
      ...overrides.payload
    },
    ...overrides.record
  };
}

test("Codex monitor treats reading SKILL.md as high confidence skill usage", () => {
  const skillsDir = "/Users/admin/.codex/skills";
  const record = functionCall({
    cmd: "sed -n '1,120p' /Users/admin/.codex/skills/openai-docs/SKILL.md",
    workdir: "/Users/admin/Downloads/project"
  });

  const parsed = parseSessionFunctionCallRecord(record, skillsDir, {
    sessionId: "session-a",
    turnId: "turn-a",
    model: "gpt-5.4"
  });

  assert.equal(parsed.skill, "openai-docs");
  assert.equal(parsed.confidence, "high");
  assert.equal(parsed.detectionReason, "skill-doc-read");
  assert.equal(parsed.eventKey, "session-a:turn-a:openai-docs");
});

test("Codex monitor ignores maintenance commands under a skill directory", () => {
  const skillsDir = "/Users/admin/.codex/skills";
  const record = functionCall({
    cmd: "cat /Users/admin/.codex/skills/openai-docs/SKILL.md",
    workdir: "/Users/admin/.codex/skills/openai-docs"
  });

  const parsed = parseSessionFunctionCallRecord(record, skillsDir, {
    sessionId: "session-a",
    turnId: "turn-a"
  });

  assert.equal(parsed, null);
});

test("Codex monitor ignores non-SKILL.md skill path access", () => {
  const skillsDir = "/Users/admin/.codex/skills";
  const record = functionCall({
    cmd: "sed -n '1,120p' /Users/admin/.codex/skills/openai-docs/README.md",
    workdir: "/Users/admin/Downloads/project"
  });

  const parsed = parseSessionFunctionCallRecord(record, skillsDir, {
    sessionId: "session-a",
    turnId: "turn-a"
  });

  assert.equal(parsed, null);
});

test("Codex monitor event uses stable id and high confidence metadata", () => {
  const event = buildMonitorEvent({
    skill: "openai-docs",
    sessionId: "session-a",
    turnId: "turn-a",
    model: "gpt-5.4",
    toolCalls: 2,
    lastToolName: "functions.exec_command",
    startedAt: new Date("2026-06-04T12:00:00.000Z"),
    lastSeenAt: new Date("2026-06-04T12:00:01.000Z"),
    monitorSource: "session-jsonl",
    sourceLabel: "session jsonl",
    confidence: "high",
    detectionReason: "skill-doc-read",
    evidencePath: "/Users/admin/.codex/skills/openai-docs/SKILL.md"
  });

  assert.equal(event.id, "codex:session-a:turn-a:openai-docs");
  assert.equal(event.metadata.confidence, "high");
  assert.equal(event.metadata.detectionReason, "skill-doc-read");
  assert.equal(event.metadata.eventKey, "session-a:turn-a:openai-docs");
});
