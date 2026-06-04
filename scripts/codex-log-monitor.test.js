const test = require("node:test");
const assert = require("node:assert/strict");

const { isIgnoredSkill, resolveIgnoredSkillNames } = require("./codex-log-monitor");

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
