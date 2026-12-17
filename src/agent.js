import Anthropic from "@anthropic-ai/sdk";
import { spawnSync } from "node:child_process";
import { loadSkill, renderCatalog } from "./skills.js";

export const MODEL = "claude-sonnet-5-5";

export function buildSystemPrompt(skills, cwd) {
  const lines = [
    "You are hey-agent, a coding agent working in a terminal.",
    `The user's project is at ${cwd}. Each bash command runs in a fresh shell in that directory.`,
  ];
  if (skills.length) lines.push(
    "",
    "Skills give you specialized instructions for specific tasks. When the user's request matches a skill's description, call activate_skill with that skill's name before writing anything else, then follow the skill's instructions exactly, including any required output format. If no skill matches, answer directly without activating one.",
    "A skill may mention other skills or tools that are not installed here; skip those parts.",
    "",
    renderCatalog(skills),
  );
  return lines.join("\n");
}

export function buildTools(skills) {
  const bash = { type: "bash_20250124", name: "bash" };
  if (!skills.length) return [bash];
  return [{
    name: "activate_skill",
    description: "Load the full instructions of one available skill. Call it when the user's request matches that skill's description.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { name: { type: "string", enum: skills.map((skill) => skill.name) } },
      required: ["name"],
      additionalProperties: false,
    },
  }, bash];
}

export function createAgent({ skills, cwd, confirmCommand, log = () => {}, client = new Anthropic() }) {
  const system = buildSystemPrompt(skills, cwd);
  const tools = buildTools(skills);
  const messages = [];
  const activated = new Set();

  function activateSkill({ name }) {
    const skill = skills.find((candidate) => candidate.name === name);
    if (activated.has(name)) return { content: `The ${name} skill is already active; its instructions are above.` };
    activated.add(name);
    log(`skill: ${name}`);
    const { body, dir, resources } = loadSkill(skill);
    const files = resources.length ? `\n<skill_resources>\n${resources.map((file) => `  <file>${file}</file>`).join("\n")}\n</skill_resources>` : "";
    return { content: `<skill_content name="${name}">\n${body}\n\nSkill directory: ${dir}\nRelative paths in this skill are relative to the skill directory.${files}\n</skill_content>` };
  }

  async function runBash({ command, restart }) {
    if (restart) return { content: "Every command already runs in a fresh shell; nothing to restart." };
    log(`$ ${command}`);
    if (!(await confirmCommand(command))) return { content: "The user declined to run this command.", is_error: true };
    const result = spawnSync("bash", ["-c", command], { cwd, encoding: "utf8", timeout: 60_000, maxBuffer: 10 * 1024 * 1024 });
    if (result.error) return { content: `Command failed: ${result.error.message}`, is_error: true };
    let output = `${result.stdout}${result.stderr}`;
    if (output.length > 30_000) output = `${output.slice(0, 30_000)}\n[output truncated]`;
    if (result.status !== 0) output += `\n[exit code ${result.status}]`;
    return { content: output.trim() || "(no output)" };
  }

  const handlers = { activate_skill: activateSkill, bash: runBash };
  const unknownTool = ({ name }) => ({ content: `Unknown tool "${name}".`, is_error: true });

  async function send(prompt) {
    // "/skill-name rest": the user picked the skill, so we load it instead of asking Claude to.
    const [, name, rest] = prompt.match(/^\/(\S+)\s*([\s\S]*)$/) ?? [];
    const content = skills.some((skill) => skill.name === name)
      ? [{ type: "text", text: activateSkill({ name }).content }, { type: "text", text: rest || `Follow the ${name} skill.` }]
      : prompt;
    messages.push({ role: "user", content });
    const answer = [];

    while (true) {
      const response = await client.beta.messages.create({
        model: MODEL,
        max_tokens: 16_000,
        output_config: { effort: "medium" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system,
        tools,
        messages,
      });
      messages.push({ role: "assistant", content: response.content });
      const said = response.content.filter((block) => block.type === "text").map((block) => block.text);
      if (response.stop_reason === "refusal") said.push("[The model declined this request.]");
      if (response.stop_reason === "max_tokens") said.push("[The answer was cut off at the token limit.]");
      const calls = response.content.filter((block) => block.type === "tool_use");
      // The answer starts once a skill loads, so its output rules (like a required header) apply to all of it.
      if (calls.some((call) => call.name === "activate_skill")) [...answer.splice(0), ...said].forEach(log);
      else answer.push(...said);
      if (response.stop_reason !== "tool_use") return answer.join("\n\n");

      const results = [];
      for (const call of calls) {
        const result = handlers[call.name] ? await handlers[call.name](call.input) : unknownTool(call);
        results.push({ type: "tool_result", tool_use_id: call.id, ...result });
      }
      messages.push({ role: "user", content: results });
    }
  }

  return { send, activated };
}
