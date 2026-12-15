import type { Meta, StoryObj } from "@storybook/web-components-vite";
import {
  discoverSourcedWidgets,
  pairSourcedEntries,
  pluginIdResolver,
  type PluginManifestRef,
} from "@tilecast/widget-sdk/discovery";
import { renderFixture } from "@tilecast/widget-sdk/fixtures";
import { GALLERY_FIXTURE, galleryFrame } from "@tilecast/widget-sdk/gallery";
import {
  widgetFixtureSchema,
  type WidgetManifestInput,
} from "@tilecast/widget-sdk/manifest";

/**
 * Every Widget's gallery fixture, core and plugin, through one story. The
 * gallery suite (gallery.spec.ts) photographs it; a Widget module joins by
 * adding fixtures/gallery.json and needs no story of its own.
 */

/** Glob keys are relative to this file; discovery reads repository paths. */
function repositoryPaths<T>(modules: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(modules).map(([key, value]) => [
      new URL(key, "file:///widgets/visual/").pathname,
      value,
    ]),
  );
}

const manifests = repositoryPaths(
  import.meta.glob<WidgetManifestInput>(
    [
      "../*/tilecast.widget.json",
      "../../plugins/*/widgets/*/tilecast.widget.json",
    ],
    { eager: true, import: "default" },
  ),
);
const modules = repositoryPaths(
  import.meta.glob<{ default?: unknown }>(
    ["../*/runtime/index.ts", "../../plugins/*/widgets/*/runtime/index.ts"],
    { eager: true },
  ),
);
const fixtures = repositoryPaths(
  import.meta.glob<unknown>(
    [
      "../*/fixtures/gallery.json",
      "../../plugins/*/widgets/*/fixtures/gallery.json",
    ],
    { eager: true, import: "default" },
  ),
);
const pluginManifests = repositoryPaths(
  import.meta.glob<PluginManifestRef>("../../plugins/*/tilecast.plugin.json", {
    eager: true,
    import: "default",
  }),
);

const discovery = discoverSourcedWidgets(
  pairSourcedEntries(manifests, modules, pluginIdResolver(pluginManifests)),
);

/** Widgets that have a gallery fixture, by catalog ID. */
const entries = new Map(
  discovery.widgets.flatMap((widget) => {
    const raw = fixtures[`/${widget.dir}/${GALLERY_FIXTURE}`];
    return raw === undefined
      ? []
      : [
          [
            widget.manifest.id,
            { widget, fixture: widgetFixtureSchema.parse(raw) },
          ] as const,
        ];
  }),
);
const ids = [...entries.keys()].sort();

interface Args {
  widget: string;
}

const meta: Meta<Args> = {
  title: "Gallery/Snapshot",
  argTypes: { widget: { control: "select", options: ids } },
  args: { widget: ids[0] ?? "" },
};
export default meta;

export const Snapshot: StoryObj<Args> = {
  render({ widget: id }) {
    const container = document.createElement("div");
    container.className = "tc-story-frame";
    const entry = entries.get(id);
    if (!entry) {
      container.textContent = `No gallery fixture for ${id}`;
      return container;
    }
    const { widget, fixture } = entry;
    const frame = galleryFrame(widget.manifest, fixture);
    container.dataset["widget"] = id;
    container.style.width = `${frame.width}px`;
    container.style.height = `${frame.height}px`;
    renderFixture({
      definition: widget.definition,
      manifest: widget.manifest,
      fixture,
      container,
      onState: ({ state }) => {
        container.dataset["state"] = state;
      },
    });
    return container;
  },
};
