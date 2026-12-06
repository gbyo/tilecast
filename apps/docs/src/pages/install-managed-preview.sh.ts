import type { APIRoute } from "astro";
import readiness from "../../../../deploy/managed/readiness.json";
import { renderManagedPreviewBootstrap } from "../managed/status.mjs";

export const prerender = true;

export const GET: APIRoute = () =>
  new Response(renderManagedPreviewBootstrap(readiness), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
