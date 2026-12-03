import type { APIRoute } from "astro";
import template from "../../../../deploy/docker/install.sh?raw";
import compose from "../../../../deploy/docker/compose.yml?raw";
import { renderServerInstaller } from "../server-installer/render.mjs";

// The permanent address of the Tilecast Container installer. /install.sh
// serves the same installer today and may change its default method later;
// this route stays the Container installer.
export const prerender = true;

export const GET: APIRoute = () =>
  new Response(renderServerInstaller(template, compose), {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
    },
  });
