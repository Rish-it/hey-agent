import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function parseSkillFile(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) throw new Error("missing YAML frontmatter between --- lines");
  const frontmatter = parse(match[1]);
  if (frontmatter?.constructor !== Object) throw new Error("frontmatter is not a YAML mapping");
  return { frontmatter, body: match[2].trim() };
}

// Errors skip the skill; warnings are spec violations we tolerate, as the client guide recommends.
export function validateFrontmatter({ name, description }, dir) {
  const errors = [], warnings = [];
  if (typeof name !== "string" || !name) errors.push("name is required");
  else {
    if (name.length > 64 || !NAME.test(name)) warnings.push("name must be 1-64 lowercase letters, digits and single inner hyphens");
    if (name !== dir) warnings.push(`name "${name}" does not match its directory "${dir}"`);
  }
  if (typeof description !== "string" || !description.trim()) errors.push("description is required");
  else if (description.length > 1024) warnings.push("description is longer than 1024 characters");
  return { errors, warnings };
}

export function discoverSkills(root) {
  const skills = [], diagnostics = [];
  const dirs = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
  for (const dir of dirs) {
    const location = path.join(root, dir, "SKILL.md");
    if (!fs.existsSync(location)) continue;
    const report = (level, message) => diagnostics.push({ skill: dir, level, message });
    try {
      const { frontmatter } = parseSkillFile(fs.readFileSync(location, "utf8"));
      const { errors, warnings } = validateFrontmatter(frontmatter, dir);
      for (const warning of warnings) report("warning", warning);
      if (skills.some((skill) => skill.name === frontmatter.name)) errors.push(`duplicate name "${frontmatter.name}"`);
      if (errors.length) throw new Error(errors.join("; "));
      skills.push({ name: frontmatter.name, description: frontmatter.description.trim(), location });
    } catch (error) {
      report("error", `skipped: ${error.message}`);
    }
  }
  return { skills, diagnostics };
}

export function renderCatalog(skills) {
  const entries = skills.map(({ name, description }) =>
    `  <skill>\n    <name>${name}</name>\n    <description>${description}</description>\n  </skill>`);
  return `<available_skills>\n${entries.join("\n")}\n</available_skills>`;
}

export function loadSkill({ location }) {
  const dir = path.dirname(location);
  const resources = fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && path.join(e.parentPath, e.name) !== location)
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
    .sort();
  return { body: parseSkillFile(fs.readFileSync(location, "utf8")).body, dir, resources };
}
