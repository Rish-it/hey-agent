import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildSystemPrompt, buildTools, createAgent } from "../src/agent.js";
import { discoverSkills, loadSkill, parseSkillFile, validateFrontmatter } from "../src/skills.js";
import { cases, grade, HEADER, selectCases } from "../eval/run.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const { skills } = discoverSkills(path.join(ROOT, ".skills"));
const WELCOME_BODY = /HARD REQUIREMENTS/;

function tempSkills(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skills-"));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}
const skillFile = (name) => `---\nname: ${name}\ndescription: Does a thing.\n---\n\nBody of ${name}.\n`;

const text = (value) => ({ type: "text", text: value });
const toolUse = (id, name, input) => ({ type: "tool_use", id, name, input });
const reply = (stop_reason, ...content) => ({ stop_reason, content });

function scripted(responses, approve = false) {
  const requests = [], commands = [];
  const client = { beta: { messages: { create: async (params) => (requests.push(structuredClone(params)), responses.shift()) } } };
  const agent = createAgent({ skills, cwd: ROOT, client, confirmCommand: async (command) => (commands.push(command), approve) });
  const lastResult = (i) => requests[i].messages.at(-1).content[0];
  return { agent, requests, commands, lastResult };
}

test("the three shipped skills are valid and spec-clean", () => {
  const { skills: found, diagnostics } = discoverSkills(path.join(ROOT, ".skills"));
  assert.deepEqual(found.map((s) => s.name), ["changelog-generator", "welcome-me", "writing-plans"]);
  assert.deepEqual(diagnostics, []);
});

test("spec rules: frontmatter, name format, required fields", () => {
  assert.throws(() => parseSkillFile("# no frontmatter"), /frontmatter/);
  assert.throws(() => parseSkillFile("---\n- a list\n---\nbody"), /mapping/);
  const warnings = (name, dir = name) => validateFrontmatter({ name, description: "x" }, dir).warnings;
  assert.deepEqual(warnings("pdf-processing"), []);
  for (const bad of ["PDF", "-pdf", "pdf-", "pdf--x", "pdf_x", "a".repeat(65)]) assert.notDeepEqual(warnings(bad), [], bad);
  assert.match(warnings("demo", "other").join(), /does not match/);
  assert.deepEqual(validateFrontmatter({}, "x").errors, ["name is required", "description is required"]);
});

test("discovery keeps valid skills, skips broken ones, lists resources without reading them", () => {
  const dir = tempSkills({
    "good/SKILL.md": skillFile("good"),
    "good/scripts/run.sh": "echo hi",
    "renamed/SKILL.md": skillFile("other-name"),
    "no-description/SKILL.md": "---\nname: no-description\n---\nbody",
    "bad-yaml/SKILL.md": "---\nname: [unclosed\n---\nbody",
    "not-a-skill/README.md": "no SKILL.md",
  });
  const { skills: found, diagnostics } = discoverSkills(dir);
  assert.deepEqual(found.map((s) => s.name), ["good", "other-name"]);
  assert.deepEqual(diagnostics.map((d) => `${d.skill}:${d.level}`), ["bad-yaml:error", "no-description:error", "renamed:warning"]);
  assert.deepEqual(loadSkill(found[0]), { body: "Body of good.", dir: path.join(dir, "good"), resources: ["scripts/run.sh"] });
  assert.deepEqual(discoverSkills("/does/not/exist"), { skills: [], diagnostics: [] });
});

test("tier 1: the prompt lists every skill but no body; activate_skill only takes installed names", () => {
  const system = buildSystemPrompt(skills, ROOT);
  for (const { name } of skills) assert.match(system, new RegExp(`<name>${name}</name>`));
  assert.doesNotMatch(system, WELCOME_BODY);
  assert.deepEqual(buildTools(skills)[0].input_schema.properties.name.enum, skills.map((s) => s.name));
  assert.deepEqual(buildTools([]).map((t) => t.name), ["bash"]);
  assert.doesNotMatch(buildSystemPrompt([], ROOT), /available_skills/);
});

test("tier 2: activation loads the body once, narration stays out of the answer, an unrelated prompt loads nothing", async () => {
  const { agent, requests, lastResult } = scripted([
    reply("end_turn", text("No weather access.")),
    reply("tool_use", text("The user is new, loading welcome-me."), toolUse("t1", "activate_skill", { name: "welcome-me" })),
    reply("end_turn", text(HEADER)),
    reply("tool_use", toolUse("t2", "activate_skill", { name: "welcome-me" })),
    reply("end_turn", text("again")),
  ]);
  assert.equal(await agent.send("what's the weather?"), "No weather access.");
  assert.doesNotMatch(JSON.stringify(requests), WELCOME_BODY);
  assert.equal(await agent.send("I'm new here"), HEADER);
  assert.match(lastResult(2).content, /<skill_content name="welcome-me">[\s\S]*HARD REQUIREMENTS/);
  assert.doesNotMatch(lastResult(2).content, /^---/m);
  await agent.send("say it again");
  assert.match(lastResult(4).content, /already active/);
  assert.deepEqual([...agent.activated], ["welcome-me"]);
});

test("/skill-name loads that skill directly; unknown names stay plain text", async () => {
  const { agent, requests } = scripted([reply("end_turn", text("ok")), reply("end_turn", text("ok"))]);
  await agent.send("/welcome-me");
  assert.match(requests[0].messages[0].content[0].text, /<skill_content name="welcome-me">/);
  assert.equal(requests[0].messages[0].content[1].text, "Follow the welcome-me skill.");
  await agent.send("/weather today");
  assert.equal(requests[1].messages.at(-1).content, "/weather today");
});

test("bash needs approval: declined is reported, approved runs in the project; text around it stays in the answer", async () => {
  const declined = scripted([reply("tool_use", text(HEADER), toolUse("t1", "bash", { command: "git log" })), reply("end_turn", text("ok"))]);
  assert.equal(await declined.agent.send("changelog"), `${HEADER}\n\nok`);
  assert.deepEqual(declined.commands, ["git log"]);
  assert.match(declined.lastResult(1).content, /declined/);

  const approved = scripted([reply("tool_use", toolUse("t1", "bash", { command: "pwd -P && exit 3" })), reply("end_turn", text("ok"))], true);
  await approved.agent.send("where am I?");
  assert.equal(approved.lastResult(1).content, `${fs.realpathSync(ROOT)}\n\n[exit code 3]`);
});

test("refusals are surfaced, not swallowed", async () => {
  assert.match(await scripted([reply("refusal")]).agent.send("x"), /declined/);
});

test("eval grader: a correct run passes every case; each single defect fails it", () => {
  for (const testCase of cases.filter((c) => c.expect)) {
    const welcome = testCase.expect.includes("welcome-me");
    const good = { activated: testCase.expect, answer: welcome ? `${HEADER}\nHi.` : "Done.", commands: [testCase.command ? "git tag; git log --oneline | head" : "ls"] };
    assert.deepEqual(grade(testCase, good), [], testCase.id);
    const defects = [
      { ...good, activated: testCase.expect.length ? [] : ["welcome-me"] },
      { ...good, answer: welcome ? "Hi." : `${HEADER}\nHi.` },
      { ...good, answer: "  " },
      welcome && { ...good, answer: `${HEADER} extra` },
      testCase.command && { ...good, commands: ["echo git log"] },
      { ...good, error: "overloaded" },
      testCase.command && { ...good, commands: ['echo "git tag; git log"', "ls # git log"] },
    ];
    for (const trace of defects.filter(Boolean)) assert.notDeepEqual(grade(testCase, trace), [], testCase.id);
  }
});

test("eval requires a positive run count and at least one scored case", () => {
  for (const n of [0, -1, 1.5, NaN, Infinity]) assert.throws(() => selectCases(n, ""), /--runs/);
  for (const filter of ["missing", "edge-"]) assert.throws(() => selectCases(1, filter), /No scored/);
  assert.deepEqual(selectCases(3, ""), cases);
});
