import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const canonical = ".agents/skills";
const mirror = ".claude/skills";
const validName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function statIfPresent(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

// Do not write through symlinks, including the parents of either skills tree.
function directory(root, path) {
  let current = root;
  for (const part of path.split("/")) {
    current = join(current, part);
    const stat = statIfPresent(current);
    if (!stat) return false;
    if (!stat.isDirectory()) {
      throw new Error(`Expected a real directory: ${current}`);
    }
  }
  return true;
}

function collect(root, path) {
  const files = new Map();
  if (!directory(root, path)) return files;
  function walk(subdir) {
    for (const entry of readdirSync(join(root, path, subdir), {
      withFileTypes: true,
    })) {
      const name = subdir ? `${subdir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile())
        files.set(name, readFileSync(join(root, path, name)));
      else throw new Error(`Non-regular skill resource: ${path}/${name}`);
    }
  }
  walk("");
  return files;
}

function validateSkill(root, name, file) {
  const source = file.toString("utf8");
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  const path = `${canonical}/${name}/SKILL.md`;
  // Deliberately validate Tilecast's small, portable subset of Agent Skills:
  // two single-line plain YAML scalars. This keeps the PR gate dependency-free.
  const declaredName = lines[1]?.match(/^name: ([a-z0-9-]+)$/)?.[1];
  const description = lines[2]?.match(/^description: (.+)$/)?.[1];
  if (
    lines[0] !== "---" ||
    lines[3] !== "---" ||
    declaredName !== name ||
    !validName.test(name) ||
    name.length > 64
  ) {
    throw new Error(`Invalid skill name or frontmatter: ${path}`);
  }
  if (
    !description ||
    description.length > 1024 ||
    description.trim() !== description ||
    !/^[A-Za-z].* [^ ]/.test(description) ||
    /:(?:\s|$)|\s#|[\u0000-\u001f]/.test(description)
  ) {
    throw new Error(`Invalid single-line description: ${path}`);
  }
  if (lines.length > 501 || !lines.slice(4).join("\n").trim()) {
    throw new Error(`Expected a nonempty skill of at most 500 lines: ${path}`);
  }
  // Repository contract links use ordinary relative Markdown paths.
  for (const [, target] of source.matchAll(
    /\]\((\.\.\/[^\s)#]+)(?:#[^\s)]+)?\)/g,
  )) {
    const destination = resolve(root, dirname(path), target);
    const withinRepo = relative(root, destination);
    if (
      isAbsolute(withinRepo) ||
      withinRepo === ".." ||
      withinRepo.startsWith(`..${sep}`) ||
      !statIfPresent(destination)
    ) {
      throw new Error(
        `Missing or out-of-repository link in ${path}: ${target}`,
      );
    }
  }
}

export function syncAgentSkills(root = repoRoot, { write = false } = {}) {
  const source = collect(root, canonical);
  const destination = collect(root, mirror);
  if (!source.size) throw new Error(`No canonical skills in ${canonical}`);

  for (const entry of readdirSync(join(root, canonical), {
    withFileTypes: true,
  })) {
    const skill = source.get(`${entry.name}/SKILL.md`);
    if (!entry.isDirectory() || !skill) {
      throw new Error(
        `Expected a skill directory with SKILL.md: ${entry.name}`,
      );
    }
    validateSkill(root, entry.name, skill);
  }

  const extras = [...destination.keys()].filter((path) => !source.has(path));
  if (extras.length) {
    // Never silently delete local resources. Remove obsolete mirrors explicitly.
    throw new Error(
      `Unexpected mirrored files; remove explicitly: ${extras.join(", ")}`,
    );
  }
  const drift = [...source].filter(
    ([path, content]) => !destination.get(path)?.equals(content),
  );
  if (!write && drift.length) {
    throw new Error(
      `Missing or stale Claude mirrors: ${drift.map(([path]) => path).join(", ")}. Run node scripts/ci/agent-skills.mjs --sync`,
    );
  }
  for (const [path, content] of drift) {
    const target = join(root, mirror, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return [...source.keys()].filter(
    (path) => path.split("/").length === 2 && path.endsWith("/SKILL.md"),
  ).length;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const [mode, ...extra] = process.argv.slice(2);
    if (extra.length || !["--check", "--sync"].includes(mode)) {
      throw new Error("Usage: node scripts/ci/agent-skills.mjs --check|--sync");
    }
    const count = syncAgentSkills(repoRoot, { write: mode === "--sync" });
    console.log(`Validated ${count} Agent Skills and their Claude mirrors.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
