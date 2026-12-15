/**
 * Gallery coverage: every Widget that Studio can add has a gallery fixture
 * and the images photographed from it. These checks read files only; the
 * gallery suite (widgets/visual/gallery.spec.ts) proves the images still
 * match what the Widget renders.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  GALLERY_FIXTURE,
  GALLERY_IMAGE_MAX_BYTES,
  GALLERY_IMAGES,
  galleryFrame,
  galleryImageSize,
  webpSize,
} from "../../src/gallery.ts";
import type { DiscoveredWidget } from "./repo.ts";

const REGENERATE = "run npm run widgets:gallery";

export interface GalleryProblem {
  file: string;
  message: string;
}

export function galleryProblems(
  widget: Pick<DiscoveredWidget, "path" | "manifest" | "fixtures">,
): GalleryProblem[] {
  // The gallery does not offer a deprecated Widget, so it needs no images.
  if (widget.manifest.deprecation?.deprecated) return [];
  const fixture = widget.fixtures.find((entry) =>
    entry.file.endsWith(GALLERY_FIXTURE),
  )?.fixture;
  if (!fixture) {
    return [
      {
        file: GALLERY_FIXTURE,
        message: "the Widget gallery needs this fixture to photograph",
      },
    ];
  }
  const problems: GalleryProblem[] = [];
  if (fixture.expect !== "ready") {
    problems.push({
      file: GALLERY_FIXTURE,
      message: "a gallery fixture must expect ready",
    });
  }
  // Every Player draws the Tilecast theme. A fixture theme would photograph a
  // look that no configuration of the Widget reaches.
  if (fixture.context?.theme) {
    problems.push({
      file: GALLERY_FIXTURE,
      message:
        "a gallery fixture must not set context.theme; use the Widget's own settings",
    });
  }
  const frame = galleryFrame(widget.manifest, fixture);
  for (const { file, longSide } of GALLERY_IMAGES) {
    const path = join(widget.path, file);
    if (!existsSync(path)) {
      problems.push({ file, message: `missing; ${REGENERATE}` });
      continue;
    }
    const bytes = readFileSync(path);
    const actual = webpSize(bytes);
    const expected = galleryImageSize(frame, longSide);
    if (!actual) {
      problems.push({ file, message: "not a WebP image" });
    } else if (
      actual.width !== expected.width ||
      actual.height !== expected.height
    ) {
      problems.push({
        file,
        message: `is ${actual.width}×${actual.height}, but the fixture's frame needs ${expected.width}×${expected.height}; ${REGENERATE}`,
      });
    }
    if (bytes.length > GALLERY_IMAGE_MAX_BYTES) {
      problems.push({
        file,
        message: `is ${bytes.length} bytes; the limit is ${GALLERY_IMAGE_MAX_BYTES}`,
      });
    }
  }
  return problems;
}
