# Contributing to Tilecast

Thank you for helping build open signage infrastructure. By contributing, you agree to license your contribution under the license of each file it changes or adds, as described in [LICENSING.md](LICENSING.md). This is AGPL-3.0-only for the core and Apache-2.0 for the listed SDKs and public contracts.

1. Open an issue for substantial behavior or protocol changes before implementation.
2. Keep changes within the current milestone and preserve package boundaries.
3. Add tests for behavior changes and migrations for database changes.
4. Run `make format` and `make check` before opening a pull request.
5. Document public API or operational changes in the respective `docs/` Markdown file.
6. Update the public docs site in `apps/docs/` in the same pull request when you add or change something users see or do, such as a Studio feature, a setting, an install step, or a contributor workflow. Follow `apps/docs/STYLE.md`, add new pages to the sidebar in `apps/docs/astro.config.mjs`, and run `npm run docs:build`.

Commit messages should state the user-visible or architectural outcome. Pull requests must not present future or mocked features as working. Security reports belong in the private process described in `SECURITY.md`, not a public issue.

See [Testing and CI](docs/testing.md) for the affected-area graph, required checks, coverage, Demo Mode browser tests, and Linux Chromium screenshot review. Run `npm run test:ci` when you change workflows or shared package consumers. Use `npm run coverage` for diagnostic Studio coverage.

## Optional agent workflows

Tilecast includes repository-local [Agent Skills](https://agentskills.io/) for recurring development tasks. Codex and other compatible tools discover the canonical skills in [`.agents/skills/`](.agents/skills/). Claude Code discovers the generated copies in `.claude/skills/`. GitHub Copilot supports both locations; select the skill by name. No AI tool is required to contribute.

Use skills when the task matches their descriptions. [AGENTS.md](AGENTS.md), the nearest directory-specific instructions, [REVIEW.md](REVIEW.md) for reviews, and the engineering contracts remain authoritative. A skill does not grant permission to deploy, merge, publish, or access live installations.

To change a skill, edit its canonical `.agents/skills/<name>/SKILL.md` and supporting files. Keep the frontmatter to a matching lowercase hyphenated `name` and a single-line plain-text `description` that states its purpose and triggers. Reference existing documentation and checks instead of copying contracts. Do not edit the Claude copies by hand. If you delete a canonical file, remove the corresponding generated file explicitly.

Run these commands from the repository root:

```sh
node scripts/ci/agent-skills.mjs --sync
node scripts/ci/agent-skills.mjs --check
node --test scripts/ci/agent-skills.test.mjs
```

The required PR validation runs the same dependency-free test suite. Use regular files rather than symbolic links so a Windows checkout works without special permissions.
