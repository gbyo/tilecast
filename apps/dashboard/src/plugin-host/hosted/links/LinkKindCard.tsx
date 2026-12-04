import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ConfirmDialog";
import { screenQueries } from "@/data/screens";
import { apiErrorMessage, useFormatLocale } from "@/i18n";
import { useStudioSession } from "../../session";
import { CopyValue } from "../webhooks/CopyValue";
import {
  linksClient,
  linksKey,
  type PluginLink,
  type PluginLinkKind,
} from "./api";
import { manageLinksCapability } from "./model";

/**
 * One public link kind: where its links may send people, the origins an
 * operator approved, and its links with their scans.
 */
export function LinkKindCard({
  pluginId,
  kind,
}: {
  pluginId: string;
  kind: PluginLinkKind;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const session = useStudioSession();
  const canManage = session.can(manageLinksCapability);
  const titleId = `link-kind-${kind.id}`;
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1) ?? "";
  const page = useQuery({
    queryKey: [...linksKey(pluginId), kind.id, cursor],
    queryFn: () => linksClient(pluginId).list(kind.id, cursor),
    enabled: cursor !== "",
  });
  const shown = cursor ? page.data?.kinds[0] : kind;
  const links = shown?.links ?? [];
  const screens = useQuery({
    ...screenQueries.list(),
    enabled: kind.counting === "screen" && links.length > 0,
  });
  const screenName = (id?: string) =>
    screens.data?.items.find((screen) => screen.id === id)?.name ??
    t("hosted.links.unknownScreen");
  const now = Date.now();
  const isCurrent = (link: PluginLink) =>
    !link.deletedAt && new Date(link.expiresAt).getTime() > now;
  const current = links.filter(isCurrent);
  const ended = links.filter((link) => !isCurrent(link));
  return (
    <Card role="region" aria-labelledby={titleId}>
      <CardHeader>
        <CardTitle id={titleId} className="flex flex-wrap items-center gap-2">
          {kind.title}
          <Badge variant="outline">
            {kind.counting === "screen"
              ? t("hosted.links.countingScreen")
              : t("hosted.links.countingTotal")}
          </Badge>
        </CardTitle>
        <CardDescription>
          {t("hosted.links.lifetime", { count: kind.maxLifetimeDays })}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {kind.operator ? (
          <ApprovedOrigins
            pluginId={pluginId}
            kind={kind}
            canManage={canManage}
          />
        ) : (
          <section className="flex flex-col gap-1 text-sm">
            <h3 className="font-medium">{t("hosted.links.fixedOrigins")}</h3>
            <ul className="flex flex-wrap gap-2">
              {kind.origins.map((origin) => (
                <li key={origin}>
                  <code className="font-mono text-xs">{origin}</code>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section
          className="flex flex-col gap-2"
          aria-labelledby={`${titleId}-links`}
        >
          <h3 id={`${titleId}-links`} className="text-sm font-medium">
            {t("hosted.links.current")}
          </h3>
          {cursor && page.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("common:status.loading")}
            </p>
          ) : cursor && page.isError ? (
            <Alert variant="destructive">
              <AlertDescription>{apiErrorMessage(page.error)}</AlertDescription>
            </Alert>
          ) : current.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("hosted.links.empty")}
            </p>
          ) : (
            <ItemGroup className="gap-2">
              {current.map((link) => (
                <LinkRow
                  key={link.code}
                  pluginId={pluginId}
                  link={link}
                  screen={
                    kind.counting === "screen"
                      ? screenName(link.screenId)
                      : undefined
                  }
                  canManage={canManage}
                />
              ))}
            </ItemGroup>
          )}
          {ended.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {t("hosted.links.ended", {
                count: ended.length,
                scans: ended.reduce((sum, link) => sum + link.scans, 0),
              })}
            </p>
          )}
          {(cursor || shown?.nextCursor) && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" disabled={!cursor} onClick={() => setCursors((previous) => previous.slice(0, -1))}>
                {t("common:actions.previous")}
              </Button>
              <Button type="button" variant="outline" size="sm" disabled={!shown?.nextCursor || (cursor !== "" && page.isFetching)} onClick={() => {
                if (shown?.nextCursor) setCursors((previous) => [...previous, shown.nextCursor!]);
              }}>
                {t("common:actions.next")}
              </Button>
            </div>
          )}
        </section>
      </CardContent>
    </Card>
  );
}

function LinkRow({
  pluginId,
  link,
  screen,
  canManage,
}: {
  pluginId: string;
  link: PluginLink;
  screen?: string;
  canManage: boolean;
}) {
  const { t } = useTranslation("plugins");
  const locale = useFormatLocale();
  const session = useStudioSession();
  const queryClient = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const remove = useMutation({
    mutationFn: () =>
      linksClient(pluginId).remove(link.code, session.csrfToken),
    onSuccess: () => {
      toast.add({ title: t("hosted.links.deleted"), type: "success" });
      void queryClient.invalidateQueries({ queryKey: linksKey(pluginId) });
    },
  });
  const confirmRemove = async () => {
    const ok = await confirm({
      title: t("hosted.links.deleteTitle"),
      body: t("hosted.links.deleteBody"),
      action: t("hosted.links.delete"),
      destructive: true,
    });
    if (ok) remove.mutate();
  };
  return (
    <Item variant="outline">
      {dialog}
      <ItemContent className="min-w-0 gap-2">
        <ItemTitle className="break-all">{link.target}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {screen && <>{screen} · </>}
          {t("hosted.links.scans", { count: link.scans })} ·{" "}
          {t("hosted.links.expires", {
            when: new Date(link.expiresAt).toLocaleDateString(locale),
          })}
        </ItemDescription>
        {link.url && (
          <CopyValue label={t("hosted.links.address")} value={link.url} />
        )}
        {remove.error && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{apiErrorMessage(remove.error)}</AlertDescription>
          </Alert>
        )}
      </ItemContent>
      {canManage && (
        <ItemActions>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={remove.isPending}
            onClick={() => void confirmRemove()}
          >
            {t("hosted.links.delete")}
          </Button>
        </ItemActions>
      )}
    </Item>
  );
}

function ApprovedOrigins({
  pluginId,
  kind,
  canManage,
}: {
  pluginId: string;
  kind: PluginLinkKind;
  canManage: boolean;
}) {
  const { t } = useTranslation("plugins");
  const session = useStudioSession();
  const queryClient = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [origin, setOrigin] = useState("");
  const inputId = `link-origin-${kind.id}`;
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: linksKey(pluginId) });
  const approve = useMutation({
    mutationFn: () =>
      linksClient(pluginId).approveOrigin(
        kind.id,
        origin.trim(),
        session.csrfToken,
      ),
    onSuccess: () => {
      setOrigin("");
      toast.add({ title: t("hosted.links.origins.approved"), type: "success" });
      refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (value: string) =>
      linksClient(pluginId).revokeOrigin(kind.id, value, session.csrfToken),
    onSuccess: () => {
      toast.add({ title: t("hosted.links.origins.removed"), type: "success" });
      refresh();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (origin.trim()) approve.mutate();
  };
  const confirmRevoke = async (value: string) => {
    const ok = await confirm({
      title: t("hosted.links.origins.removeTitle", { origin: value }),
      body: t("hosted.links.origins.removeBody"),
      action: t("hosted.links.origins.remove"),
      destructive: true,
    });
    if (ok) revoke.mutate(value);
  };
  return (
    <section
      className="flex flex-col gap-2"
      aria-labelledby={`${inputId}-title`}
    >
      {dialog}
      <h3 id={`${inputId}-title`} className="text-sm font-medium">
        {t("hosted.links.origins.title")}
      </h3>
      {kind.approvedOrigins.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("hosted.links.origins.empty")}
        </p>
      ) : (
        <ItemGroup className="gap-2">
          {kind.approvedOrigins.map((approved) => (
            <Item key={approved.origin} variant="outline" size="sm">
              <ItemContent>
                <ItemTitle>
                  <code className="font-mono text-xs">{approved.origin}</code>
                </ItemTitle>
              </ItemContent>
              {canManage && (
                <ItemActions>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={revoke.isPending}
                    onClick={() => void confirmRevoke(approved.origin)}
                  >
                    {t("hosted.links.origins.remove")}
                  </Button>
                </ItemActions>
              )}
            </Item>
          ))}
        </ItemGroup>
      )}
      {canManage ? (
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={submit}
        >
          <Field className="sm:flex-1">
            <FieldLabel htmlFor={inputId}>
              {t("hosted.links.origins.add")}
            </FieldLabel>
            <Input
              id={inputId}
              value={origin}
              inputMode="url"
              autoComplete="off"
              placeholder="https://example.org"
              maxLength={300}
              onChange={(event) => setOrigin(event.target.value)}
            />
            <FieldDescription>
              {t("hosted.links.origins.hint")}
            </FieldDescription>
          </Field>
          <Button type="submit" disabled={!origin.trim() || approve.isPending}>
            {t("hosted.links.origins.approve")}
          </Button>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("hosted.links.manageOnly")}
        </p>
      )}
      {(approve.error || revoke.error) && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            {apiErrorMessage(approve.error ?? revoke.error)}
          </AlertDescription>
        </Alert>
      )}
    </section>
  );
}
