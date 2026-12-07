import "./i18n";
import { BookOpen } from "lucide-react";
import { createElement, type ReactNode } from "react";
import {
  DetailRow,
  DetailRows,
  DetailSection,
  PluginDetailLayout,
} from "@tilecast/catalog/plugins";
import {
  WidgetCard,
  WidgetGrid,
  WidgetRow,
  WidgetStage,
  widgetIcon,
} from "@tilecast/catalog/widgets";
import {
  isIntegration,
  type WidgetListing,
} from "@tilecast/catalog/widget-model";
import { Badge } from "@tilecast/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@tilecast/ui/card";
import type { PublicPlugin, PublicWidget, WidgetOption } from "./catalog.ts";
import {
  BackLink,
  LinkButton,
  Note,
  Steps,
  TextLink,
  getTilecast,
} from "./parts";

/** What each kind of Data Source provides. */
const dataKinds: Record<string, string> = {
  records: "a list of records, such as a feed, spreadsheet, or table",
  object: "one set of values, such as a status message",
  time_series: "values over time",
};

function sentenceList(items: readonly string[], joiner = "and") {
  return items.length < 2
    ? items.join("")
    : items.length === 2
      ? items.join(` ${joiner} `)
      : `${items.slice(0, -1).join(", ")}, ${joiner} ${items.at(-1)}`;
}

function WidgetHeader({
  widget,
  plugin,
}: {
  widget: PublicWidget;
  plugin: PublicPlugin | null;
}) {
  return (
    <header className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 xl:grid-cols-[auto_minmax(0,1fr)_auto] xl:gap-x-5">
      <div className="flex size-14 items-center justify-center rounded-2xl bg-muted text-muted-foreground ring-1 ring-foreground/10 sm:size-16">
        {createElement(widgetIcon(widget.definition), {
          "aria-hidden": true,
          className: "size-7 sm:size-8",
        })}
      </div>
      <div className="grid min-w-0 gap-0.5">
        <h1 className="text-xl font-semibold tracking-tight text-balance sm:text-3xl">
          {widget.definition.name}
        </h1>
        <p className="text-sm text-muted-foreground sm:text-base">
          {widget.definition.description}
        </p>
      </div>
      <LinkButton href="#add" className="hidden xl:inline-flex">
        How to add it
      </LinkButton>
      <ul
        aria-label="Widget details"
        className="col-span-full flex flex-wrap gap-1.5"
      >
        <li>
          <Badge variant="outline">{plugin ? "Plugin" : "Built in"}</Badge>
        </li>
        <li>
          <Badge variant="secondary">{widget.category}</Badge>
        </li>
      </ul>
    </header>
  );
}

function optionText({ description, choices }: WidgetOption): ReactNode {
  if (choices.length > 0) return sentenceList(choices, "or");
  return description;
}

/** A Widget's public page. */
export function WidgetPage({
  widget,
  plugin,
  related,
}: {
  widget: PublicWidget;
  /** The plugin that owns it. */
  plugin: PublicPlugin | null;
  related: (WidgetListing & { path: string })[];
}) {
  const { definition, data } = widget;
  return (
    <PluginDetailLayout
      back={<BackLink href="/widgets/">All Widgets</BackLink>}
      hero={<WidgetHeader widget={widget} plugin={plugin} />}
      lead={
        widget.preview && (
          <figure className="grid gap-2">
            <WidgetStage
              widget={widget}
              lead
              alt={`The ${definition.name} Widget with sample content`}
            />
            <figcaption className="text-xs text-muted-foreground">
              Sample content
            </figcaption>
          </figure>
        )
      }
      status={
        <Card role="region" aria-labelledby="widget-get-title">
          <CardHeader>
            <CardTitle id="widget-get-title">Get this Widget</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <DetailRows>
              {plugin ? (
                <DetailRow label="Plugin">
                  <TextLink href={plugin.path}>{plugin.detail.name}</TextLink>
                </DetailRow>
              ) : (
                <DetailRow label="Plugin">Not needed</DetailRow>
              )}
              {widget.since && (
                <DetailRow label="Included">
                  Since Tilecast {widget.since}
                </DetailRow>
              )}
              {!plugin?.since && plugin?.detail.tilecastRange && (
                <DetailRow label="Requires">
                  Tilecast {plugin.detail.tilecastRange}
                </DetailRow>
              )}
              <DetailRow label="Data Source">
                {data ? (data.required ? "Needed" : "Optional") : "Not needed"}
              </DetailRow>
            </DetailRows>
            <div className="grid gap-2" data-pagefind-ignore="">
              <LinkButton href="#add" className="xl:hidden">
                How to add it
              </LinkButton>
              {plugin && (
                <LinkButton href={plugin.path} variant="outline">
                  View plugin
                </LinkButton>
              )}
              <LinkButton href={getTilecast} variant="outline">
                Get Tilecast
              </LinkButton>
            </div>
          </CardContent>
        </Card>
      }
      about={
        <Card role="region" aria-labelledby="widget-docs-title">
          <CardHeader>
            <CardTitle id="widget-docs-title">Guides</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-2">
              {[
                ...widget.guides,
                ...(plugin?.since && plugin.detail.documentation
                  ? [
                      {
                        label: plugin.detail.name,
                        href: plugin.detail.documentation,
                      },
                    ]
                  : []),
                { label: "Create and reuse Widgets", href: "/studio/widgets/" },
                ...(data
                  ? [{ label: "Connect a Data Source", href: "/data-sources/" }]
                  : []),
                { label: "Build a Layout", href: "/layouts/" },
              ].map(({ label, href }) => (
                <li key={href} className="flex items-start gap-2 text-sm">
                  <BookOpen
                    className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <a
                    href={href}
                    className="underline-offset-4 outline-none hover:underline focus-visible:rounded-sm focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    {label}
                  </a>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      }
      footer={
        <div className="@container border-t pt-8" data-pagefind-ignore="">
          <DetailSection id="related-widgets" title="Related Widgets">
            <WidgetGrid>
              {related.map((other) => (
                <li key={other.id} className="min-w-0">
                  {isIntegration(other) ? (
                    <WidgetRow widget={other} to={other.path} />
                  ) : (
                    <WidgetCard widget={other} to={other.path} />
                  )}
                </li>
              ))}
            </WidgetGrid>
          </DetailSection>
        </div>
      }
    >
      {widget.styles.length > 1 && (
        <DetailSection id="widget-styles" title="Styles">
          <ul className="flex flex-wrap gap-1.5">
            {widget.styles.map((style) => (
              <li key={style}>
                <Badge variant="outline">{style}</Badge>
              </li>
            ))}
          </ul>
        </DetailSection>
      )}
      {widget.uses.length > 0 && (
        <DetailSection id="widget-uses" title="Use it for">
          <ul className="grid max-w-prose list-disc gap-1.5 ps-5 text-sm/relaxed text-muted-foreground">
            {widget.uses.map((use) => (
              <li key={use}>{use}</li>
            ))}
          </ul>
        </DetailSection>
      )}
      {data && (
        <DetailSection id="widget-data" title="Data Sources">
          {data.fromPlugin && plugin ? (
            <Note>
              The {plugin.detail.name} plugin provides the data
              {data.sources.length > 0 && `: ${sentenceList(data.sources)}`}.
            </Note>
          ) : (
            <>
              {data.sources.length > 0 && (
                <ul
                  className="flex flex-wrap gap-1.5"
                  aria-label="Common Data Sources"
                >
                  {data.sources.map((source) => (
                    <li key={source}>
                      <Badge variant="outline">{source}</Badge>
                    </li>
                  ))}
                </ul>
              )}
              <Note>
                {data.required ? "Connects to a " : "Can connect to a "}
                <TextLink href="/data-sources/">Data Source</TextLink> that
                provides{" "}
                {sentenceList(
                  data.kinds.map((kind) => dataKinds[kind] ?? kind),
                  "or",
                )}
                .
              </Note>
            </>
          )}
          {!data.required && data.description && (
            <p className="max-w-prose text-sm text-muted-foreground">
              {data.description}
            </p>
          )}
        </DetailSection>
      )}
      {widget.options.length > 0 && (
        <DetailSection id="widget-options" title="Options">
          <div className="grid gap-6">
            {widget.options.map(({ group, options }) => (
              <div key={group} className="grid gap-3">
                <h3 className="border-b pb-2 text-sm font-medium">{group}</h3>
                <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
                  {options.map((option) => (
                    <div key={option.label} className="grid content-start">
                      <dt>{option.label}</dt>
                      {optionText(option) && (
                        <dd className="text-muted-foreground">
                          {optionText(option)}
                        </dd>
                      )}
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </DetailSection>
      )}
      <div id="add" className="scroll-mt-24">
        <DetailSection id="add-title" title="Add it to a Layout">
          <Steps>
            {plugin && (
              <li>
                Install{" "}
                <TextLink href={`${plugin.path}#install`}>
                  {plugin.detail.name}
                </TextLink>{" "}
                and set it up.
              </li>
            )}
            <li>
              In Tilecast Studio, open <strong>Content</strong> &gt;{" "}
              <strong>Widgets</strong>, select <strong>Create Widget</strong>,
              then select <strong>{definition.name}</strong>.
            </li>
            {data && (
              <li>
                Under <strong>{data.section}</strong>,{" "}
                {data.required
                  ? data.fromPlugin
                    ? "choose the plugin's Data Source."
                    : "choose a Data Source or connect a new one."
                  : (data.optionalSetup ??
                    "choose a Data Source only if you need it.")}
              </li>
            )}
            <li>
              Set its options and select <strong>Save Widget</strong>.
            </li>
            <li>
              Open a Layout, select <strong>+</strong>, choose{" "}
              <strong>Widget…</strong>, and place your Widget on the canvas.
            </li>
          </Steps>
          <Note>
            You can also add it to a{" "}
            <TextLink href="/playlists/">Playlist</TextLink> to fill the screen.
          </Note>
        </DetailSection>
      </div>
    </PluginDetailLayout>
  );
}
