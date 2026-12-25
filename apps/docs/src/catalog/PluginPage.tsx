import "./i18n";
import type { ReactNode } from "react";
import {
  AboutSection,
  CapabilitiesSection,
  ConnectionsSection,
  ContributionsSection,
  DetailRow,
  DetailRows,
  DetailSection,
  FeedsSection,
  PackageAboutCard,
  PluginCard,
  PluginDetailHero,
  PluginDetailLayout,
  ReleaseHistorySection,
  RequirementsSection,
  cardGridClass,
} from "@tilecast/catalog/plugins";
import { WidgetCard, WidgetGrid } from "@tilecast/catalog/widgets";
import { Card, CardContent, CardHeader, CardTitle } from "@tilecast/ui/card";
import type { PluginCard as PluginCardView } from "@tilecast/catalog/plugin-model";
import type { PublicPlugin, PublicWidget } from "./catalog.ts";
import {
  BackLink,
  LinkButton,
  Note,
  Steps,
  TextLink,
  getTilecast,
} from "./parts";

/** A plugin's public page: Studio's plugin page with other actions. */
export function PluginPage({
  plugin,
  widgets,
  related,
  screenshots,
  copy,
}: {
  plugin: PublicPlugin;
  /** The Widgets it registers. */
  widgets: PublicWidget[];
  related: PluginCardView[];
  /** Hydrated by the page. */
  screenshots?: ReactNode;
  copy?: ReactNode;
}) {
  const { detail } = plugin;
  const included = detail.sourceKind === "included";
  return (
    <PluginDetailLayout
      back={<BackLink href="/plugins/">All plugins</BackLink>}
      hero={
        <PluginDetailHero
          view={detail}
          action={
            <LinkButton href="#install" className="hidden xl:inline-flex">
              How to install
            </LinkButton>
          }
        />
      }
      screenshots={detail.screenshots.length > 0 ? screenshots : undefined}
      status={
        <Card role="region" aria-labelledby="plugin-get-title">
          <CardHeader>
            <CardTitle id="plugin-get-title">Get this plugin</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <DetailRows>
              {detail.version && (
                <DetailRow label="Version">{detail.version}</DetailRow>
              )}
              {plugin.since && (
                <DetailRow label="Included">
                  Since Tilecast {plugin.since}
                </DetailRow>
              )}
              {detail.tilecastRange && (
                <DetailRow label="Requires">
                  Tilecast {detail.tilecastRange}
                </DetailRow>
              )}
              <DetailRow label="Package ID">
                <code className="font-mono text-xs">{detail.packageId}</code>
              </DetailRow>
            </DetailRows>
            <div className="grid gap-2" data-pagefind-ignore="">
              <LinkButton href="#install" className="xl:hidden">
                How to install
              </LinkButton>
              <LinkButton href={getTilecast} variant="outline">
                Get Tilecast
              </LinkButton>
              <div data-needs-script="">{copy}</div>
            </div>
          </CardContent>
        </Card>
      }
      about={
        <PackageAboutCard
          view={detail}
          description={
            included
              ? "Ships with Tilecast. There is no package to download."
              : undefined
          }
        />
      }
      footer={
        related.length > 0 && (
          <div className="@container border-t pt-8" data-pagefind-ignore="">
            <DetailSection id="related-plugins" title="Related plugins">
              <ul className={cardGridClass}>
                {related.map((view) => (
                  <li key={view.packageId} className="min-w-0">
                    <PluginCard view={view} />
                  </li>
                ))}
              </ul>
            </DetailSection>
          </div>
        )
      }
    >
      <AboutSection view={detail} />
      {widgets.length > 0 && (
        <DetailSection id="plugin-widgets" title="Widgets">
          <WidgetGrid>
            {widgets.map((widget) => (
              <li key={widget.id} className="min-w-0">
                <WidgetCard
                  widget={{ ...widget, owner: null }}
                  to={widget.path}
                />
              </li>
            ))}
          </WidgetGrid>
        </DetailSection>
      )}
      {!included && (
        <ContributionsSection contributions={plugin.contributions} />
      )}
      <CapabilitiesSection rows={plugin.capabilities} />
      <ConnectionsSection connections={plugin.connections} locale="en" />
      <FeedsSection feeds={plugin.feeds} />
      <RequirementsSection requirements={plugin.requirements} />
      <ReleaseHistorySection releases={detail.releases} />
      <div id="install" className="scroll-mt-24">
        <DetailSection id="install-title" title="Install">
          <Steps>
            <li>
              In Tilecast Studio, open <strong>Operations</strong> &gt;{" "}
              <strong>Plugins</strong> and select <strong>Explore</strong>.
            </li>
            <li>
              Select <strong>{detail.name}</strong>. You can also search for its
              package ID.
            </li>
            {included ? (
              <li>
                Read the requirements and what the plugin can do, then select{" "}
                <strong>Install</strong>.
              </li>
            ) : (
              <li>
                Select <strong>Review &amp; install</strong>, read what the
                plugin adds and can do, then select{" "}
                <strong>Install plugin</strong>.
              </li>
            )}
          </Steps>
          <Note>
            Only an Owner or Administrator can install a plugin.{" "}
            <TextLink href="/operations/plugins/">Read about plugins</TextLink>
          </Note>
        </DetailSection>
      </div>
    </PluginDetailLayout>
  );
}
