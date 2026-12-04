import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuth } from "../auth/AuthProvider";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "../components/ui/card";
import { Checkbox } from "../components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "../components/ui/field";
import { Input } from "../components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "../components/ui/native-select";
import { apiErrorMessage } from "../i18n";
import { studioPluginById } from "../plugin-host/discovery";
import { hostedClient } from "../plugin-host/hosted/api";
import {
  kiosksClient,
  kiosksKey,
  type KioskEnrollment,
  type KioskPageOption,
} from "./api";

const lifetimes = [30, 90, 180, 365] as const;

const pageKey = (page: KioskPageOption) => `${page.pluginId}/${page.id}`;

/** Where Studio lists the instances a kiosk page can show, if it takes one. */
function instanceCollection(page: KioskPageOption) {
  const manifest = studioPluginById(page.pluginId)?.manifest;
  if (!page.instanceKind || manifest?.apiVersion !== 3) return undefined;
  const kind = manifest.instances.find(
    (candidate) => candidate.kind === page.instanceKind,
  );
  const basePath = manifest.api?.basePaths[0];
  return kind && basePath
    ? { basePath, path: kind.path, noun: kind.noun.singular }
    : undefined;
}

/**
 * Adds a kiosk: its name, the kiosk page it shows, the capabilities it holds
 * (the page's offer, narrowed by the operator), and how long it lives.
 */
export function KioskForm({
  pages,
  onCancel,
  onCreated,
}: {
  pages: KioskPageOption[];
  onCancel: () => void;
  onCreated: (enrollment: KioskEnrollment) => void;
}) {
  const { t } = useTranslation("plugins");
  const csrfToken = useAuth().status?.csrfToken ?? "";
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [selected, setSelected] = useState(pages[0] ? pageKey(pages[0]) : "");
  const page = pages.find((option) => pageKey(option) === selected);
  const [capabilities, setCapabilities] = useState<string[]>(
    () => page?.capabilities.map((capability) => capability.name) ?? [],
  );
  const [instanceId, setInstanceId] = useState("");
  const [days, setDays] = useState<number>(365);

  const choosePage = (value: string) => {
    setSelected(value);
    const next = pages.find((option) => pageKey(option) === value);
    setCapabilities(
      next?.capabilities.map((capability) => capability.name) ?? [],
    );
    setInstanceId("");
  };

  const create = useMutation({
    mutationFn: () =>
      kiosksClient.create(
        {
          name: name.trim(),
          pluginId: page!.pluginId,
          pageId: page!.id,
          capabilities,
          expiresInDays: days,
          ...(page?.instanceKind ? { instanceId } : {}),
        },
        csrfToken,
      ),
    onSuccess: (enrollment) => {
      void queryClient.invalidateQueries({ queryKey: kiosksKey });
      onCreated(enrollment);
    },
  });

  const ready =
    name.trim() !== "" &&
    page !== undefined &&
    capabilities.length > 0 &&
    (!page.instanceKind || instanceId !== "");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) create.mutate();
  };

  return (
    <Card>
      <form onSubmit={submit} className="contents">
        <CardHeader>
          <CardTitle>{t("kiosks.form.title")}</CardTitle>
          <CardDescription>{t("kiosks.form.description")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <Field>
            <FieldLabel htmlFor="kiosk-name">
              {t("kiosks.form.name")}
            </FieldLabel>
            <Input
              id="kiosk-name"
              value={name}
              maxLength={80}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
            <FieldDescription>{t("kiosks.form.nameHint")}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="kiosk-page">
              {t("kiosks.form.page")}
            </FieldLabel>
            <NativeSelect
              id="kiosk-page"
              className="w-full"
              value={selected}
              onChange={(event) => choosePage(event.target.value)}
            >
              {pages.map((option) => (
                <NativeSelectOption
                  key={pageKey(option)}
                  value={pageKey(option)}
                >
                  {option.pluginName}: {option.title}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {page?.description && (
              <FieldDescription>{page.description}</FieldDescription>
            )}
          </Field>
          {page?.instanceKind && (
            <KioskInstanceField
              page={page}
              instanceId={instanceId}
              setInstanceId={setInstanceId}
            />
          )}
          {page && (
            <KioskCapabilityFields
              page={page}
              capabilities={capabilities}
              setCapabilities={setCapabilities}
            />
          )}
          <Field>
            <FieldLabel htmlFor="kiosk-lifetime">
              {t("kiosks.form.lifetime")}
            </FieldLabel>
            <NativeSelect
              id="kiosk-lifetime"
              value={String(days)}
              onChange={(event) => setDays(Number(event.target.value))}
            >
              {lifetimes.map((value) => (
                <NativeSelectOption key={value} value={String(value)}>
                  {t("kiosks.form.days", { count: value })}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <FieldDescription>{t("kiosks.form.lifetimeHint")}</FieldDescription>
          </Field>
          {create.error && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>
                {apiErrorMessage(create.error)}
              </AlertDescription>
            </Alert>
          )}
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!ready || create.isPending}>
            {t("kiosks.form.create")}
          </Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            {t("kiosks.form.cancel")}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

function KioskInstanceField({
  page,
  instanceId,
  setInstanceId,
}: {
  page: KioskPageOption;
  instanceId: string;
  setInstanceId: (value: string) => void;
}) {
  const { t } = useTranslation("plugins");
  const kind = instanceCollection(page);
  const instances = useQuery({
    queryKey: ["kiosk-instances", page.pluginId, kind?.path],
    queryFn: () => hostedClient(kind!.basePath, kind!.path).list(),
    enabled: kind !== undefined,
  });

  return (
    <Field>
      <FieldLabel htmlFor="kiosk-instance">
        {kind?.noun ?? t("kiosks.form.instance")}
      </FieldLabel>
      <NativeSelect
        id="kiosk-instance"
        className="w-full"
        value={instanceId}
        disabled={!instances.data}
        onChange={(event) => setInstanceId(event.target.value)}
      >
        <NativeSelectOption value="">
          {t("kiosks.form.chooseInstance")}
        </NativeSelectOption>
        {instances.data?.items.map((instance) => (
          <NativeSelectOption key={instance.id} value={instance.id}>
            {instance.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <FieldDescription>
        {kind === undefined || instances.isError
          ? t("kiosks.form.instancesUnavailable")
          : t("kiosks.form.instanceHint")}
      </FieldDescription>
    </Field>
  );
}

function KioskCapabilityFields({
  page,
  capabilities,
  setCapabilities,
}: {
  page: KioskPageOption;
  capabilities: string[];
  setCapabilities: (value: string[]) => void;
}) {
  const { t } = useTranslation("plugins");
  const selectedCapabilities = new Set(capabilities);
  const toggle = (capability: string, on: boolean) => {
    const byName = new Map(page.capabilities.map((item) => [item.name, item]));
    const next = new Set(capabilities);
    if (on) {
      // A capability brings the capabilities it needs.
      const add = (item: string) => {
        if (next.has(item)) return;
        next.add(item);
        for (const required of byName.get(item)?.requires ?? []) add(required);
      };
      add(capability);
    } else {
      // Removing one removes those that need it.
      const remove = (item: string) => {
        next.delete(item);
        for (const other of page.capabilities)
          if (next.has(other.name) && other.requires?.includes(item))
            remove(other.name);
      };
      remove(capability);
    }
    setCapabilities([...next]);
  };

  return (
    <FieldSet className="grid gap-2">
      <FieldLegend variant="label" className="mb-0">
        {t("kiosks.form.capabilities")}
      </FieldLegend>
      <FieldDescription>
        {t("kiosks.form.capabilitiesHint")}
      </FieldDescription>
      {page.capabilities.map((capability) => {
        const id = `kiosk-capability-${capability.name}`;
        return (
          <Field key={capability.name} orientation="horizontal">
            <Checkbox
              id={id}
              checked={selectedCapabilities.has(capability.name)}
              onCheckedChange={(checked) =>
                toggle(capability.name, checked === true)
              }
            />
            <div className="grid gap-0.5">
              <FieldLabel htmlFor={id} className="font-normal">
                {capability.title}
              </FieldLabel>
              <FieldDescription>
                {capability.description}
              </FieldDescription>
            </div>
          </Field>
        );
      })}
    </FieldSet>
  );
}
