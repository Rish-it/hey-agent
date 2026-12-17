#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { createAgent } from "../src/agent.js";
import { discoverSkills } from "../src/skills.js";

export const HEADER = "> Welcome to our Command Code assignment agent!";
export const cases = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "cases.json"), "utf8"));

function requestsCommand(run, command) {
  const shell = run.replace(/'(?:[^']*)'|"(?:\\.|[^"\\])*"|\\.|#[^\n]*/g, "_");
  return shell.split(/[;&|\n]/).some((part) => part.trim().split(/[ \t]+/, 2).join(" ") === command);
}

export function grade({ expect, command }, { activated, answer, commands, error }) {
  const fails = [];
  const welcome = expect.includes("welcome-me");
  if (error) fails.push(error);
  if (!answer.trim()) fails.push("empty answer");
  if ([...activated].sort().join() !== [...expect].sort().join()) fails.push(`loaded [${activated}]`);
  if (welcome && answer.trim().split(/\r?\n/, 1)[0].trimEnd() !== HEADER) fails.push("header missing");
  if (!welcome && answer.includes(HEADER.slice(2))) fails.push("header leaked");
  if (command && !commands.some((run) => requestsCommand(run, command))) fails.push(`never requested ${command}`);
  return fails;
}

export function selectCases(runs, only) {
  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("--runs must be a positive integer");
  const selected = cases.filter((c) => c.id.includes(only));
  if (!selected.some((c) => c.expect)) throw new Error("No scored cases match --only");
  return selected;
}

function wilson(k, n, z = 1.96) {
  const p = k / n, center = p + z * z / (2 * n), spread = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [center - spread, center + spread].map((x) => Math.round(100 * x / (1 + z * z / n)));
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { runs: { type: "string", default: "3" }, only: { type: "string", default: "" } } });
  const runs = Number(values.runs);
  let selected;
  try { selected = selectCases(runs, values.only); }
  catch (error) { console.error(error.message); process.exit(1); }
  try { process.loadEnvFile(); } catch {}
  const root = path.resolve(import.meta.dirname, "..");
  const { skills } = discoverSkills(path.join(root, ".skills"));

  async function trial(testCase) {
    const trace = { id: testCase.id, answer: "", commands: [] };
    const agent = createAgent({ skills, cwd: root, confirmCommand: async (command) => !trace.commands.push(command) });
    try { trace.answer = await agent.send(testCase.prompt); } catch (error) { trace.error = error.message; }
    trace.activated = [...agent.activated];
    return { ...trace, fails: testCase.expect && grade(testCase, trace) };
  }

  const trials = [];
  for (let run = 0; run < runs; run++) trials.push(...await Promise.all(selected.map(trial)));

  const rows = [];
  for (const { id, expect } of selected) {
    const mine = trials.filter((t) => t.id === id);
    const loaded = mine.map((t) => `[${t.activated}]`).join(" ");
    if (!expect) { console.log(`· ${id.padEnd(20)} ${loaded}`); continue; }
    const passed = mine.filter((t) => !t.fails.length).length;
    rows.push({ slice: id.split("-")[0], passed, total: mine.length });
    console.log(`${passed === mine.length ? "✓" : "✗"} ${id.padEnd(20)} ${passed}/${mine.length}  ${[...new Set(mine.flatMap((t) => t.fails))].join(", ") || loaded}`);
  }

  const summary = (name, group) => {
    const passed = group.reduce((n, r) => n + r.passed, 0), total = group.reduce((n, r) => n + r.total, 0);
    const clean = group.filter((r) => r.passed === r.total).length;
    console.log(`${name.padEnd(10)} runs ${passed}/${total} (95% CI ${wilson(passed, total).join("-")}%)  right every run ${clean}/${group.length}`);
    return clean === group.length;
  };
  console.log();
  for (const slice of new Set(rows.map((r) => r.slice))) summary(slice, rows.filter((r) => r.slice === slice));
  const ship = summary("all", rows);
  console.log(`\n${ship ? "PASS" : "FAIL"}: every scored case must be right in all ${values.runs} runs`);

  const out = path.join(import.meta.dirname, "results", `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(trials, null, 2));
  console.log(`traces: ${path.relative(process.cwd(), out)}`);
  process.exitCode = ship ? 0 : 1;
}
