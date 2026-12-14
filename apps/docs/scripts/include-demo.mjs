import { cp, stat } from "node:fs/promises";
const source = new URL("../../dashboard/.cache/pages/demo/", import.meta.url);
for (const file of ["index.html", "mockServiceWorker.js"])
  await stat(new URL(file, source));
await cp(source, new URL("../dist/demo/", import.meta.url), {
  recursive: true,
  errorOnExist: true,
  force: false,
});
