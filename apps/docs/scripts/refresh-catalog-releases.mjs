// @ts-check
// Records which plugins and Widgets a published Stable release contains, so
// the public directories never list one that exists only on main.
//
//   npm run refresh:catalog --workspace @tilecast/docs
//
// A Stable release is a `vX.Y.Z` tag, which the release workflow creates when
// it publishes. The result is committed for builds without tags and refreshed
// before each deployment. For each ID it holds the first Stable release, from
// 1.0.0 on, that has it. An ID the newest Stable release no longer has is left
// out.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const output = new URL("../src/catalog/released.json", import.meta.url);
const root = fileURLToPath(new URL("../../../", import.meta.url));

/** @param {string[]} args */
const git = (...args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

/**
 * Stable release versions from 1.0.0 on, oldest first.
 * @param {string[]} tags
 */
export function stableVersions(tags) {
  const parts = (/** @type {string} */ version) =>
    version.split(".").map(Number);
  return tags
    .filter((tag) => /^v[1-9]\d*\.\d+\.\d+$/.test(tag))
    .map((tag) => tag.slice(1))
    .sort((a, b) => {
      const [x, y] = [parts(a), parts(b)];
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    });
}

/**
 * The first release that has each ID, for the IDs the last release has.
 * @param {{ version: string, ids: string[] }[]} releases oldest first
 * @returns {Record<string, string>}
 */
export function firstReleases(releases) {
  const current = releases.at(-1)?.ids ?? [];
  return Object.fromEntries(
    [...current].sort().map((id) => [
      id,
      // The run of releases that ends at the newest one, so an ID that left
      // and came back counts from its return.
      releases[releases.findLastIndex(({ ids }) => !ids.includes(id)) + 1]
        .version,
    ]),
  );
}

/** @param {string} version */
function idsIn(version) {
  const tag = `v${version}`;
  const files = git("ls-tree", "-r", "--name-only", tag).split("\n");
  const read = (/** @type {RegExp} */ pattern) =>
    files
      .filter((file) => pattern.test(file))
      .map((file) => JSON.parse(git("show", `${tag}:${file}`)));
  return {
    plugins: read(/^plugins\/[^/]+\/tilecast\.plugin\.json$/).map(
      ({ id }) => id,
    ),
    widgets: [
      ...read(/^(?:plugins\/[^/]+\/)?widgets\/[^/]+\/tilecast\.widget\.json$/),
      ...read(
        /^apps\/server\/internal\/contentdefs\/definitions\/[^/]+\.json$/,
      ).flatMap(({ widgets }) => widgets ?? []),
    ].map(({ id }) => id),
  };
}

function refresh() {
  const versions = stableVersions(git("tag", "--list", "v*").split("\n"));
  const stable = versions.at(-1);
  if (!stable) throw new Error("This checkout has no Stable release tags.");
  const releases = versions.map((version) => ({
    version,
    ...idsIn(version),
  }));
  const released = {
    stable,
    plugins: firstReleases(
      releases.map(({ version, plugins }) => ({ version, ids: plugins })),
    ),
    widgets: firstReleases(
      releases.map(({ version, widgets }) => ({ version, ids: widgets })),
    ),
  };
  writeFileSync(output, `${JSON.stringify(released, null, 2)}\n`);
  console.log(`Catalog releases are current to Tilecast ${stable}.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) refresh();
