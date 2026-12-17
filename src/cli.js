#!/usr/bin/env node
import Anthropic from "@anthropic-ai/sdk";
import path from "node:path";
import readline from "node:readline/promises";
import { parseArgs } from "node:util";
import { createAgent, MODEL } from "./agent.js";
import { discoverSkills } from "./skills.js";

const HELP = `Usage: hey-agent [options] [prompt]

Ask once:      hey-agent "I'm new to this project, what should I do?"
Use a skill:   hey-agent "/writing-plans add dark mode"
Start a chat:  hey-agent

Skills are read from ./.skills/<name>/SKILL.md.

Options:
  -y, --yes      run bash commands without asking
  -v, --verbose  show the skill catalog and skill warnings
  -h, --help     show this help`;

const BUTTERFLY = [
  "333......3....3......333",
  "322333....3..3....333223",
  "32211233...33...33211223",
  "3211112233.33.3322111123",
  "322112222233332222211223",
  "322222222223322222222223",
  ".3222222222332222222223.",
  "..33222222233222222233..",
  "....3222222332222223....",
  "..33222222233222222233..",
  ".3221122223333222211223.",
  ".322112223.33.322211223.",
  "..3222233..33..3322223..",
  "...3333..........3333...",
];
const paint = (code, stream = process.stderr) => (text) => (stream.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text);
const [dim, orange] = [paint(2), paint("1;38;5;209")];
const [bold, cyan, green] = [paint(1, process.stdout), paint(36, process.stdout), paint(32, process.stdout)];

// Two pixel rows per line: ▀ takes the top colour as foreground and the bottom one as background.
const SHADES = { 1: 223, 2: 209, 3: 130 };
const pixel = (top, bottom) =>
  top === "." ? (bottom === "." ? " " : `\x1b[38;5;${SHADES[bottom]}m▄\x1b[0m`)
  : `\x1b[38;5;${SHADES[top]}${bottom === "." ? "" : `;48;5;${SHADES[bottom]}`}m▀\x1b[0m`;
const SPRITE = BUTTERFLY.filter((_, y) => y % 2 === 0).map((row, y) => [...row].map((top, x) => pixel(top, BUTTERFLY[2 * y + 1][x])).join(""));

function banner(count) {
  const text = [["hey agent", orange], ["", dim], [`Agent Skills · ${MODEL}`, dim], [`${count} skills · /skill-name to pick one`, dim]];
  const width = BUTTERFLY[0].length + 4 + Math.max(...text.map(([line]) => line.length));
  const top = (SPRITE.length - text.length) >> 1;
  const rows = SPRITE.map((art, y) => {
    const [line, color] = text[y - top] ?? ["", dim];
    return `${dim("│")}  ${art}  ${color(line.padEnd(width - BUTTERFLY[0].length - 2))}${dim("│")}`;
  });
  const edge = (left, right) => dim(`${left}${"─".repeat(width + 2)}${right}`);
  return [edge("╭", "╮"), ...rows, edge("╰", "╯")].join("\n");
}

// Light markdown for terminals; piped output stays plain so the answer is exactly what the model wrote.
const show = (text) => console.log(process.stdout.isTTY
  ? `\n${text.replace(/\*\*(.+?)\*\*/g, (_, t) => bold(t)).replace(/`([^`\n]+)`/g, (_, t) => cyan(t)).replace(/^> .*/gm, green)}`
  : text);
const note = (line) => process.stderr.write(`${dim(`  ${line}`)}\n`);

async function main() {
  try { process.loadEnvFile(); } catch {}
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { yes: { type: "boolean", short: "y" }, verbose: { type: "boolean", short: "v" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) return console.log(HELP);

  const cwd = process.cwd();
  const { skills, diagnostics } = discoverSkills(path.join(cwd, ".skills"));
  for (const { skill, level, message } of diagnostics) if (level === "error" || values.verbose) note(`${level} in ${skill}: ${message}`);
  if (process.stderr.isTTY) process.stderr.write(`${banner(skills.length)}\n\n`);
  if (values.verbose) note(`skills: ${skills.map((skill) => skill.name).join(", ") || "none"}`);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const confirmCommand = async (command) =>
    values.yes || (process.stdin.isTTY && (await rl.question(`  run \`${command}\`? [y/N] `)).trim().toLowerCase() === "y");
  const agent = createAgent({ skills, cwd, confirmCommand, log: note });

  try {
    const prompt = positionals.join(" ").trim();
    if (prompt) return show(await agent.send(prompt));
    console.log(dim("  type a message, or exit to quit"));
    while (true) {
      const input = (await rl.question("\n› ").catch(() => "exit")).trim();
      if (input === "exit") return;
      if (input) show(await agent.send(input));
    }
  } finally {
    rl.close();
  }
}

main().catch((error) => {
  if (error instanceof Anthropic.AuthenticationError) console.error("Authentication failed: set ANTHROPIC_API_KEY to a valid key.");
  else if (error instanceof Anthropic.APIError) console.error(`Claude API error ${error.status ?? ""}: ${error.message}`);
  else if (!process.env.ANTHROPIC_API_KEY) console.error("No API key found: copy .env.example to .env and set ANTHROPIC_API_KEY.");
  else console.error(error.message);
  process.exitCode = 1;
});
