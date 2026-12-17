# hey-agent

A mini coding agent for the terminal that implements the [Agent Skills](https://agentskills.io/specification)
spec, powered by Claude Sonnet (`claude-sonnet-5-5`). It is a Node.js CLI that calls the Claude API directly through the Anthropic SDK.

## Demo

Needs Node 22+ and `ANTHROPIC_API_KEY`, set in your shell or in `.env` (see `.env.example`).

```bash
npm install && npm start -- "new to this project what should i do"
```

More prompts to try:

```bash
npm start -- "what's the weather?"                      # loads no skill
npm start -- "write a changelog for the recent commits"  # changelog-generator, asks before running git log
npm start -- "/writing-plans add a dark mode toggle"     # you pick the skill
```

`npm start` with no prompt opens a chat. Each bash command waits for your `y` unless you pass `-y`, and `-v` shows the skill catalog.

![onboarding prompt loads welcome-me](docs/welcome.png)
![weather prompt loads no skill](docs/weather.png)

## How it works

Three source files:

| file | job |
|---|---|
| `src/skills.js` | finds `.skills/*/SKILL.md`, parses the frontmatter, checks it against the spec |
| `src/agent.js` | the loop: Claude, the `activate_skill` tool, and Anthropic's built-in `bash` tool |
| `src/cli.js` | arguments, the chat, approval for each command |

The agent uses progressive disclosure, which the spec defines in three tiers:

1. **Catalog.** The system prompt lists only each skill's name and description.
2. **Instructions.** A skill body enters the context only when Claude calls `activate_skill`.
3. **Resources.** A skill's bundled files are listed, and Claude reads them with `bash` when it needs them.

Some design choices:

- **Claude picks the skill.** It reads the descriptions; there is no keyword matching.
- **Names are an enum.** `activate_skill` takes an enum of the installed names, so Claude cannot invent a skill.
- **Activation is visible.** Every activation is a logged event, which is how the eval proves that "what's the weather?" loads nothing.
- **Bodies load once.** A skill body is loaded once per conversation, with its frontmatter stripped.
- **`/skill-name` is explicit.** The user chooses the skill, so it loads without asking Claude.
- **Bad skills are skipped, not fatal.** A skill with no description or broken YAML is skipped with a message. Smaller spec violations are reported as warnings, as the client guide recommends.

## Skills

The three skills in `.skills/` are copied unchanged from [CommandCodeAI/agent-skills](https://github.com/CommandCodeAI/agent-skills) (MIT, commit `f490dd9`):

- `welcome-me` handles onboarding.
- `writing-plans` turns requirements into an implementation plan.
- `changelog-generator` writes release notes from git history.

## Tests and eval

```bash
npm test            # offline, no key needed
npm run eval        # live: every case in eval/cases.json, 3 runs each
```

`npm test` runs three groups of tests:

- **Spec rules and discovery**, checked against temporary skill folders.
- **The agent loop**, run against a scripted Claude.
- **The eval grader itself.** Tests change one thing at a time to catch wrong skills, empty answers, missing or leaked headers, misleading commands and API errors.

`npm run eval` sends 22 prompts to the real model:

- **Positive cases.** 5 welcome, 2 plan and 2 changelog prompts.
- **Explicit cases.** 3 that use `/skill-name`, one of them with an unknown name.
- **No-skill cases.** 6 where no skill fits. Three of them contain a skill's keyword ("welcome", "plan", "changelog") without asking for that skill, which shows the matching is not keyword-based.
- **Edge cases.** 4 ambiguous prompts that are recorded but not scored.

Grading looks at what the agent did, not only what it said:

- a nonempty answer and the set of skills it activated;
- whether the first nonblank line matches the welcome header for onboarding and other answers omit it;
- for changelogs, whether it requested `git log` on its own or in a command sequence.

Commands are always declined, so the eval never changes the repo. The gate is pass^3: every scored case must be right in all 3 runs. Each rate comes with a Wilson 95% interval.

All 90 scored traces from `npm run eval -- --runs 5` passed when rechecked with the stricter grader.

| slice | runs right | 95% CI | cases right every run |
|---|---|---|---|
| welcome | 25/25 | 87–100% | 5/5 |
| plan | 10/10 | 72–100% | 2/2 |
| changelog | 10/10 | 72–100% | 2/2 |
| slash | 15/15 | 80–100% | 3/3 |
| none | 30/30 | 89–100% | 6/6 |

On the 4 edge prompts, which are recorded but not scored:

- "I'm new to git" loads `welcome-me` every time.
- "I'm new here, plan my first week" loads `welcome-me`, and in earlier runs sometimes `writing-plans` as well.
- "what should I do?" loads nothing.
- "skip the greeting" loads nothing.

The 5 runs bound the true error rate per case below about 43%, and the 90 runs together bound it below about 4%. So this shows reliable skill selection on these prompts. It is not a guarantee for every phrasing.

### The same skills in other agents

I copied `.skills/` into eight other coding agents and ran the same prompts through each.

- **When the agents could see the skills, they matched hey-agent.** codex, cursor, grok, agy and mcode picked the right skill in 11/11 cases.
- **Partial results came from built-in skills and a weak model, not from matching.** vibe picked the right skill in 11/11 cases, but one welcome answer had no header. muse scored 9/11: its built-in planning skill won over `writing-plans`. opencode scored 7/11 on the free model, the only one available to me.
- **Every first-run miss was setup.**
  - codex had its skill list switched off in the user config.
  - muse, vibe and cursor skip project skills in an untrusted workspace.
  - On this machine, `cursor-agent` on the PATH pointed at another tool's binary.
- **No agent loaded a skill for weather, maths or a git question.**

## Challenges

- **Header conflict.** The task email quotes the header `> Welcome to our agent!`, but `welcome-me` requires `> Welcome to our Command Code assignment agent!`. I followed the skill file, since following the skill is what is being tested.
- **"The skills registry" is ambiguous.** The email links it to agentskills.io, which has the spec but no list of skills. `welcome-me` lives in CommandCodeAI/agent-skills, so I took the other two from there, matching the email's "changelog" example. All three are identical to upstream `main` as of commit `f490dd9`.
- **Skills folder.** The email's example uses `.skills/`, so that is the only folder scanned. The client guide also suggests `.agents/skills/` and user-level folders. I left those out on purpose, so a grader's own global skills can't change what the agent picks.
- **Skills need tools.** `changelog-generator` needs `git log`, and `writing-plans` writes files. A skill-only agent could read these instructions but not follow them. So the agent has Anthropic's `bash` tool, and the user approves each command.
- **What counts as "the answer".** The eval found that in 1 run of 15, Claude wrote "The user is new…" before activating `welcome-me`, which pushed the header down. My first fix kept only the final message as the answer. The next eval run showed that this lost the header whenever Claude wrote it before running a command. Now the answer starts when a skill loads: text written before that goes to stderr as progress, and the skill's format rules apply to everything after it.
- **Ambiguous prompts.** "I'm new to git" says "new", but it is not about this project, and the welcome description is broad. The spec gives no right answer for prompts like this. They stay in the eval as edge cases that are recorded but not scored, instead of being tuned until they pass.

## How I used AI

I provided the project specification and instructions for evaluating the core skills. Claude set up the project and ran the evaluations in each CLI following my instructions.

## Time spent

About 1.5 hours to set up, write and evaluate.
