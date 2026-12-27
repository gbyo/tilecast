import type { APIRoute, GetStaticPaths } from "astro";

// The `$id` of each published contract schema is an address under
// https://tilecast.org/schemas/. This route serves every schema at its own
// `$id`, so a new schema version needs no change here.
export const prerender = true;

const prefix = "https://tilecast.org/schemas/";
const sources = import.meta.glob<string>(
  "../../../../../packages/*-schema/*-v*.json",
  {
    eager: true,
    import: "default",
    query: "?raw",
  },
);

export const getStaticPaths: GetStaticPaths = () => {
  const served = new Map<string, string>();
  for (const [file, source] of Object.entries(sources)) {
    const id: unknown = JSON.parse(source).$id;
    if (typeof id !== "string" || !id.startsWith(prefix)) continue;
    const other = served.get(id);
    if (other) throw new Error(`${file} and ${other} have the same $id: ${id}`);
    if (!id.endsWith(".json"))
      throw new Error(`${file} needs an $id that ends in .json: ${id}`);
    served.set(id, file);
  }
  if (served.size === 0) throw new Error("No schema to publish was found.");
  return [...served].map(([id, file]) => ({
    params: { path: id.slice(prefix.length, -".json".length) },
    props: { source: sources[file] },
  }));
};

export const GET: APIRoute<{ source: string }> = ({ props }) =>
  new Response(props.source, {
    headers: { "Content-Type": "application/schema+json; charset=utf-8" },
  });
