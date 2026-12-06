import type { APIRoute } from "astro";
import readiness from "../../../../deploy/managed/readiness.json";
import { renderManagedBootstrap } from "../managed/status.mjs";

// The Tilecast Managed bootstrap. It refuses to install anything until
// deploy/managed/readiness.json is enabled with a launch record.
export const prerender = true;

export const GET: APIRoute = () =>
  new Response(renderManagedBootstrap(readiness), {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
    },
  });
