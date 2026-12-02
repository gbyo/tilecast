import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { syncAgentSkills } from "./agent-skills.mjs";

const canonical = ".agents/skills/tilecast-example/SKILL.md";
const mirror = ".claude/skills/tilecast-example/SKILL.md";
const valid =
  "---\nname: tilecast-example\ndescription: Test an example workflow.\n---\n\n# Example\n";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "tilecast-agent-skills-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function put(path, contents) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, contents);
  }
  put(canonical, valid);
  return {
    root,
    put,
    check: () => syncAgentSkills(root),
    sync: () => syncAgentSkills(root, { write: true }),
  };
}

test("all checked-in skills validate and mirrors match", () => {
  assert.ok(syncAgentSkills() > 0);
});

test("missing and edited mirrors fail check and sync exactly", (t) => {
  const { root, put, check, sync } = fixture(t);
  assert.throws(check, /Missing or stale Claude mirrors/);
  assert.equal(sync(), 1);
  assert.equal(readFileSync(join(root, mirror), "utf8"), valid);
  assert.equal(check(), 1);
  put(mirror, "stale");
  assert.throws(check, /Missing or stale Claude mirrors/);
  sync();
  assert.equal(check(), 1);
  assert.equal(readFileSync(join(root, mirror), "utf8"), valid);
});

test("nested skill resources are mirrored byte-for-byte", (t) => {
  const { root, put, check, sync } = fixture(t);
  const resource = "tilecast-example/references/example.bin";
  const bytes = Buffer.from([0, 255, 10]);
  put(`.agents/skills/${resource}`, bytes);
  sync();
  assert.deepEqual(readFileSync(join(root, ".claude/skills", resource)), bytes);
  assert.equal(check(), 1);
});

test("sync does not remove extra mirror files or overwrite canonical content", (t) => {
  const { root, put, sync, check } = fixture(t);
  const extra = ".claude/skills/obsolete/SKILL.md";
  put(extra, "local content");
  assert.throws(check, /Unexpected mirrored files/);
  assert.throws(sync, /Unexpected mirrored files/);
  assert.equal(readFileSync(join(root, extra), "utf8"), "local content");
  assert.equal(readFileSync(join(root, canonical), "utf8"), valid);
});

test("rejects invalid skill names, metadata, and missing bodies", (t) => {
  const { put, sync } = fixture(t);
  for (const contents of [
    valid.replace("name: tilecast-example", "name: another-name"),
    valid.replace("description:", "unknown:"),
    valid.replace("Test an example workflow.", "Bad: YAML mapping"),
    valid.replace("Test an example workflow.", "A".repeat(1025)),
    valid.replace("Test an example workflow.", "null"),
    valid.replace("# Example", ""),
    valid + "More instructions\n".repeat(501),
  ]) {
    put(canonical, contents);
    assert.throws(sync, /Invalid|Expected a nonempty skill/);
  }
});

test("rejects skill directories without their manifest", (t) => {
  const { put, sync } = fixture(t);
  put(".agents/skills/incomplete/reference.md", "No SKILL.md");
  assert.throws(sync, /Expected a skill directory with SKILL.md/);
});

test("checks repository contract links", (t) => {
  const { put, check, sync } = fixture(t);
  put(canonical, valid + "[Contract](../../../docs/example.md#test)\n");
  assert.throws(sync, /Missing or out-of-repository link/);
  put("docs/example.md", "# Test");
  sync();
  assert.equal(check(), 1);
  put(canonical, valid + "[Escape](../../../../outside.md)\n");
  assert.throws(sync, /Missing or out-of-repository link/);
});

test("refuses symlinked resources and mirror parents", (t) => {
  const { root, sync } = fixture(t);
  const sourceLink = join(root, ".agents/skills/tilecast-example/link.md");
  const mirrorParent = join(root, ".claude");
  const outside = join(root, "outside");
  mkdirSync(outside);
  // Windows needs symlink privileges. The ordinary file tests still run there.
  try {
    symlinkSync(join(root, canonical), sourceLink, "file");
  } catch (error) {
    if (error.code === "EPERM" || error.code === "EACCES")
      return t.skip("Symlinks unavailable");
    throw error;
  }
  assert.throws(sync, /Non-regular skill resource/);
  rmSync(sourceLink);
  symlinkSync(outside, mirrorParent, "junction");
  assert.throws(sync, /Expected a real directory/);
});
