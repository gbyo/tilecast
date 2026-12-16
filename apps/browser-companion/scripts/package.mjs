// Zips the built extension for upload to the Chrome Web Store. The store
// wants manifest.json at the root of the archive, so the zip is made from
// inside dist/. Run the build first.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
if (!existsSync(join(dist, "manifest.json")))
  throw new Error("dist/manifest.json is missing; run the build first");

const { version } = JSON.parse(
  readFileSync(join(dist, "manifest.json"), "utf8"),
);
const release = join(root, "release");
mkdirSync(release, { recursive: true });
const archive = join(release, `tilecast-browser-companion-${version}.zip`);
rmSync(archive, { force: true });
// -X leaves out macOS extra attributes; -D leaves out directory entries.
execFileSync("zip", ["-q", "-r", "-X", "-D", archive, "."], {
  cwd: dist,
  stdio: "inherit",
});
console.log(archive);
