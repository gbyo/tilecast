import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import { Plus, Search, Trash2 } from "lucide-react";
import { api } from "../api/client";
import type { IntegrationScope, IntegrationToken } from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { apiErrorMessage, useFormatLocale } from "../i18n";
import type { TFunction } from "i18next";
import { useConfirm } from "../components/ConfirmDialog";
import { DateInput } from "../components/date-picker";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { Empty, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLegend,
  FieldLabel,
  FieldSet,
} from "../components/ui/field";
import { Input } from "../components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "../components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "../components/ui/item";
import { Spinner } from "../components/ui/spinner";
import { toast } from "../components/ui/toast";

type ScopeTitleKey =
  "integrations.scopes.write.title" | "integrations.scopes.read.title";
type ScopeDescriptionKey =
  | "integrations.scopes.write.description"
  | "integrations.scopes.read.description";

// Scope metadata holds translation keys, never rendered text. Labels are
// resolved with t() at render so the panel follows language changes.
const scopeTitles: Record<IntegrationScope, ScopeTitleKey> = {
  "data_source:write": "integrations.scopes.write.title",
  "activity:read": "integrations.scopes.read.title",
};
const scopeDescriptions: Record<IntegrationScope, ScopeDescriptionKey> = {
  "data_source:write": "integrations.scopes.write.description",
  "activity:read": "integrations.scopes.read.description",
};
const allScopes = Object.keys(scopeTitles) as IntegrationScope[];

// An expiry is a date an operator picks, not an instant. It is read as the end of
// that day in their own time, so a token chosen to expire today still works for
// the rest of today.
// The date input speaks YYYY-MM-DD, built from local calendar parts so the
// earliest choice is today where the operator is, not wherever UTC has got to.
function localDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function endOfDay(date: string): string | undefined {
  if (!date) return undefined;
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return undefined;
  return new Date(year, month - 1, day, 23, 59, 59, 999).toISOString();
}

// Revoked, expired, and active are three different answers, and an operator
// chasing a system that stopped working has to be able to tell which one it is.
// A revoked token reads as revoked even after its expiry passes: that is the
// decision somebody made.
type TokenStatusKey =
  | "integrations.status.revoked"
  | "integrations.status.expired"
  | "integrations.status.active";

function status(token: IntegrationToken): TokenStatusKey {
  if (token.revokedAt) return "integrations.status.revoked";
  if (token.expiresAt && new Date(token.expiresAt).getTime() <= Date.now())
    return "integrations.status.expired";
  return "integrations.status.active";
}

function expiryNote(
  token: IntegrationToken,
  t: TFunction<["settings", "common"]>,
  locale: string,
): string | undefined {
  if (!token.expiresAt) return undefined;
  return t("integrations.expiry", {
    date: new Date(token.expiresAt).toLocaleDateString(locale),
  });
}

export function IntegrationTokensPanel({ owner }: { owner: boolean }) {
  const { t } = useTranslation(["settings", "common"]);
  const locale = useFormatLocale();
  const auth = useAuth();
  const client = useQueryClient();
  const csrf = auth.status?.csrfToken ?? "";

  const tokens = useQuery({
    queryKey: ["integration-tokens"],
    queryFn: api.integrationTokens,
    enabled: owner,
  });
  const sources = useQuery({
    queryKey: ["data-sources", "manual"],
    queryFn: () =>
      api.listDataSources(
        new URLSearchParams({
          provider: "manual",
          page: "1",
          pageSize: "100",
        }),
      ),
    enabled: owner,
  });

  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<IntegrationScope[]>([
    "data_source:write",
  ]);
  const selectedScopes = new Set(scopes);
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const selectedSourceIds = new Set(sourceIds);
  const [sourceSearch, setSourceSearch] = useState("");
  const matchingSources = useMemo(() => {
    const needle = sourceSearch.trim().toLowerCase();
    const items = sources.data?.items ?? [];
    if (!needle) return items;
    return items.filter((source) => source.name.toLowerCase().includes(needle));
  }, [sourceSearch, sources.data?.items]);
  const [expiresOn, setExpiresOn] = useState("");
  const [secret, setSecret] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [createOpen, setCreateOpen] = useState(false);

  const refresh = () =>
    client.invalidateQueries({ queryKey: ["integration-tokens"] });

  const create = useMutation({
    mutationFn: () =>
      api.createIntegrationToken(
        {
          name: name.trim(),
          scopes,
          dataSourceIds: scopes.includes("data_source:write")
            ? sourceIds
            : undefined,
          expiresAt: endOfDay(expiresOn),
        },
        csrf,
      ),
    onSuccess: (data) => {
      toast.add({ title: t("integrations.created"), type: "success" });
      setSecret(data.secret);
      setNotice(data.notice);
      setName("");
      setSourceIds([]);
      setExpiresOn("");
      setCreateOpen(false);
      void refresh();
    },
  });
  const { confirm, dialog: confirmDialog } = useConfirm();
  const revoke = useMutation({
    mutationFn: async (token: IntegrationToken) => {
      const ok = await confirm({
        title: t("integrations.revokeTitle", { name: token.name }),
        body: t("integrations.revokeBody"),
        action: t("integrations.revokeAction"),
        destructive: true,
      });
      if (!ok) throw new CancelledAction();
      return api.revokeIntegrationToken(token.id, csrf);
    },
    onSuccess: () => {
      toast.add({ title: t("integrations.revoked"), type: "success" });
      return refresh();
    },
  });

  if (!owner)
    return (
      <Alert role="status">
        <AlertDescription>{t("integrations.ownerOnly")}</AlertDescription>
      </Alert>
    );

  return (
    <>
      {confirmDialog}
      <div className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground tabular-nums">
            {!!tokens.data?.length &&
              t("integrations.count", { count: tokens.data.length })}
          </p>
          <Button
            type="button"
            className="ml-auto"
            onClick={() => {
              // A secret on the page is shown once, so opening the form keeps
              // it. The next created token replaces it.
              create.reset();
              setCreateOpen(true);
            }}
          >
            <Plus data-icon="inline-start" aria-hidden="true" />
            {t("integrations.createAction")}
          </Button>
        </div>
        {secret && (
          <Alert role="status">
            <AlertDescription className="grid gap-2">
              <span>
                <Trans
                  i18nKey="integrations.secretNotice"
                  ns="settings"
                  components={{ strong: <strong /> }}
                />
              </span>
              <pre className="overflow-x-auto rounded-xl border border-border bg-muted p-3 font-mono text-xs break-all">
                {secret}
              </pre>
              {notice}
              <div>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setSecret(undefined);
                    setNotice(undefined);
                  }}
                >
                  {t("integrations.copied")}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}

        {tokens.isError && (
          <Alert variant="destructive">
            <AlertDescription>
              {t("integrations.tokensLoadError")}{" "}
              {apiErrorMessage(tokens.error)}
            </AlertDescription>
          </Alert>
        )}
        {tokens.isError && !tokens.data ? null : tokens.isLoading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner aria-hidden="true" />
            {t("integrations.loading")}
          </p>
        ) : !tokens.data?.length ? (
          <Empty className="border border-dashed">
            <EmptyHeader>
              <EmptyTitle>{t("integrations.empty")}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <ItemGroup className="gap-2">
            {tokens.data.map((token) => (
              <Item key={token.id} variant="outline">
                <ItemContent>
                  <ItemTitle>
                    {token.name}
                    {status(token) !== "integrations.status.active" && (
                      <Badge variant="secondary">{t(status(token))}</Badge>
                    )}
                  </ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    {token.scopes
                      .map((scope) => t(scopeTitles[scope]))
                      .join(", ")}
                  </ItemDescription>
                  <ItemDescription className="line-clamp-none text-xs">
                    {[
                      token.lastUsedAt
                        ? t("integrations.lastUsed", {
                            date: new Date(token.lastUsedAt).toLocaleString(
                              locale,
                            ),
                          })
                        : t("integrations.neverUsed"),
                      expiryNote(token, t, locale),
                      token.dataSourceIds.length > 0 &&
                        t("integrations.limited", {
                          count: token.dataSourceIds.length,
                        }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </ItemDescription>
                </ItemContent>
                <ItemActions className="max-sm:basis-full max-sm:justify-end">
                  {!token.revokedAt && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:text-destructive"
                      onClick={() => revoke.mutate(token)}
                      aria-label={t("integrations.revokeToken", {
                        name: token.name,
                      })}
                    >
                      <Trash2 size={15} aria-hidden="true" />{" "}
                      {t("integrations.revoke")}
                    </Button>
                  )}
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        )}
        {revoke.error && !(revoke.error instanceof CancelledAction) && (
          <Alert variant="destructive">
            <AlertDescription>{apiErrorMessage(revoke.error)}</AlertDescription>
          </Alert>
        )}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent scrollable className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("integrations.createTitle")}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <form
              id="token-form"
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                create.mutate();
              }}
            >
              <Field>
                <FieldContent>
                  <FieldLabel htmlFor="token-name">
                    {t("integrations.nameLabel")}
                  </FieldLabel>
                  <FieldDescription>
                    {t("integrations.nameHint")}
                  </FieldDescription>
                </FieldContent>
                <Input
                  id="token-name"
                  value={name}
                  required
                  maxLength={120}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>

              <FieldSet className="grid gap-2">
                <FieldLegend variant="label" className="mb-2">
                  {t("integrations.capabilities")}
                </FieldLegend>
                <div className="grid content-start gap-2">
                  {allScopes.map((scope) => (
                    <Field
                      key={scope}
                      orientation="horizontal"
                      className="items-start"
                    >
                      <Checkbox
                        id={"token-scope-" + scope}
                        checked={selectedScopes.has(scope)}
                        onCheckedChange={(checked) =>
                          setScopes(
                            checked === true
                              ? [...scopes, scope]
                              : scopes.filter((item) => item !== scope),
                          )
                        }
                      />
                      <FieldLabel
                        htmlFor={"token-scope-" + scope}
                        className="grid gap-0.5 font-normal"
                      >
                        {t(scopeTitles[scope])}
                        <span className="text-xs text-muted-foreground">
                          {t(scopeDescriptions[scope])}
                        </span>
                      </FieldLabel>
                    </Field>
                  ))}
                </div>
              </FieldSet>

              <Field>
                <FieldContent>
                  <FieldLabel htmlFor="token-expires">
                    {t("integrations.expiresLabel")}
                  </FieldLabel>
                  <FieldDescription>
                    {t("integrations.expiresHint")}
                  </FieldDescription>
                </FieldContent>
                <DateInput
                  id="token-expires"
                  value={expiresOn}
                  // Today is the earliest useful choice: it expires tonight. The
                  // server refuses anything already past regardless.
                  min={localDate(new Date())}
                  onChange={setExpiresOn}
                />
              </Field>

              {scopes.includes("data_source:write") && (
                <FieldSet className="grid gap-2">
                  <FieldLegend variant="label" className="mb-2">
                    {t("integrations.limitLabel")}
                  </FieldLegend>
                  <FieldDescription>
                    {t("integrations.limitHint")}
                  </FieldDescription>
                  {sources.isError && (
                    <Alert variant="destructive">
                      <AlertDescription>
                        {t("integrations.sourcesLoadError")}{" "}
                        {apiErrorMessage(sources.error)}
                      </AlertDescription>
                    </Alert>
                  )}
                  <div className="grid content-start gap-2">
                    {sources.isError &&
                    !sources.data ? null : sources.isLoading ? (
                      <span className="text-xs text-muted-foreground">
                        {t("integrations.loadingSources")}
                      </span>
                    ) : !sources.data?.items?.length ? (
                      <span className="text-xs text-muted-foreground">
                        {t("integrations.noSources")}
                      </span>
                    ) : (
                      <>
                        <Field className="gap-1">
                          <FieldLabel htmlFor="token-source-search">
                            {t("integrations.limitSearchLabel")}
                          </FieldLabel>
                          <InputGroup>
                            <InputGroupAddon>
                              <Search aria-hidden="true" />
                            </InputGroupAddon>
                            <InputGroupInput
                              id="token-source-search"
                              type="search"
                              value={sourceSearch}
                              onChange={(event) =>
                                setSourceSearch(event.target.value)
                              }
                              placeholder={t(
                                "integrations.limitSearchPlaceholder",
                              )}
                            />
                          </InputGroup>
                        </Field>
                        <p className="text-xs text-muted-foreground">
                          {t("integrations.limitSelected", {
                            count: sourceIds.length,
                          })}
                        </p>
                        <div
                          className="grid max-h-64 content-start gap-2 overflow-y-auto"
                          role="group"
                          aria-label={t("integrations.limitLabel")}
                        >
                          {matchingSources.map((source) => (
                            <Field
                              key={source.id}
                              orientation="horizontal"
                              className="items-center"
                            >
                              <Checkbox
                                id={"token-source-" + source.id}
                                checked={selectedSourceIds.has(source.id)}
                                onCheckedChange={(checked) =>
                                  setSourceIds(
                                    checked === true
                                      ? [...sourceIds, source.id]
                                      : sourceIds.filter(
                                          (id) => id !== source.id,
                                        ),
                                  )
                                }
                              />
                              <FieldLabel
                                htmlFor={"token-source-" + source.id}
                                className="font-normal"
                              >
                                {source.name}
                              </FieldLabel>
                            </Field>
                          ))}
                          {!matchingSources.length && (
                            <p className="text-sm text-muted-foreground">
                              {t("integrations.limitNoMatch")}
                            </p>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </FieldSet>
              )}

              {create.error && (
                <Alert variant="destructive">
                  <AlertDescription>
                    {apiErrorMessage(create.error)}
                  </AlertDescription>
                </Alert>
              )}
            </form>
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCreateOpen(false)}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="submit"
              form="token-form"
              disabled={create.isPending || scopes.length === 0}
            >
              {create.isPending
                ? t("integrations.creating")
                : t("integrations.createAction")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

class CancelledAction extends Error {}
