import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EllipsisVertical, LayoutTemplate } from "lucide-react";
import { cloneElement, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { cn } from "cn";
import { api } from "../api/client";
import type { LayoutSummary } from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { hasCapability } from "../auth/capabilities";
import { useConfirm } from "../components/ConfirmDialog";
import {
  FilterBar,
  useUrlFilters,
  type FilterDefinition,
} from "../components/FilterBar";
import { LayoutThumbnail } from "../components/PresentationPreview";
import { RenameLayoutDialog } from "../components/RenameLayoutDialog";
import {
  UseTemplateDialog,
  type ChosenTemplate,
} from "../components/layout-templates/UseTemplateDialog";
import {
  ActionContextMenu,
  ActionMenuButton,
  type StudioActionGroup,
} from "../components/studio/ActionMenu";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Card, CardAction, CardHeader, CardTitle } from "../components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { toast } from "../components/ui/toast";
import { layoutKeys, layoutQueries } from "../data/layouts";
import { apiErrorMessage } from "../i18n";
import { layoutTemplates } from "../layout-templates";
import { templatePreview } from "../layout-templates/previews";
import {
  templateCategories,
  type TemplateDesign,
  type TemplateOrientation,
} from "../layout-templates/types";

const landscapeGrid =
  "grid grid-cols-1 gap-4 @md:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4 @7xl:grid-cols-5";
const portraitGrid =
  "grid grid-cols-2 gap-4 @md:grid-cols-3 @3xl:grid-cols-5 @5xl:grid-cols-6 @7xl:grid-cols-8";

function TemplateCard({
  name,
  picture,
  actions,
  onUse,
}: {
  name: string;
  picture: ReactNode;
  actions?: StudioActionGroup[];
  onUse: () => void;
}) {
  const { t } = useTranslation("layouts");
  const label = t("library.cardActions", { name });
  const card = (
    <Card
      role="article"
      size="sm"
      className="relative min-w-0 gap-0 py-0 transition-shadow hover:ring-foreground/25 has-[button:focus-visible]:ring-[3px] has-[button:focus-visible]:ring-ring/50"
    />
  );
  const content = (
    <>
      {picture}
      {/* A container would hold the button's overlay inside the header. */}
      <CardHeader className="[container-type:normal]! flex-1 content-start rounded-none border-t py-3">
        <CardTitle className="min-w-0 truncate">
          <button
            type="button"
            title={name}
            aria-label={t("templates.cardUse", { name })}
            className="max-w-full cursor-pointer truncate text-start outline-none after:absolute after:inset-0"
            onClick={onUse}
          >
            {name}
          </button>
        </CardTitle>
        {actions && (
          <CardAction className="relative z-10">
            <ActionMenuButton
              label={label}
              actions={actions}
              variant="ghost"
              size="icon-sm"
              triggerIcon={<EllipsisVertical aria-hidden="true" />}
            />
          </CardAction>
        )}
      </CardHeader>
    </>
  );
  return actions ? (
    <ActionContextMenu
      label={label}
      title={name}
      actions={actions}
      render={card}
    >
      {content}
    </ActionContextMenu>
  ) : (
    cloneElement(card, undefined, content)
  );
}

function TemplateSection({
  title,
  portrait,
  children,
}: {
  title: string;
  portrait: boolean;
  children: ReactNode;
}) {
  return (
    <section className="@container grid gap-3" aria-label={title}>
      <h2 className="text-base font-semibold">{title}</h2>
      <div className={portrait ? portraitGrid : landscapeGrid}>{children}</div>
    </section>
  );
}

/** The words that people look for a design by. */
const sampleText = (design: TemplateDesign) =>
  design.landscape.layers
    .flatMap((layer) => layer.primitive?.text ?? [])
    .join(" ");

export function LayoutTemplatesPage() {
  const { t } = useTranslation(["layouts", "common"]);
  const auth = useAuth();
  const csrf = auth.status?.csrfToken ?? "";
  const canDelete = hasCapability(auth.status, "layout.delete");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [chosen, setChosen] = useState<ChosenTemplate>();
  const [renaming, setRenaming] = useState<LayoutSummary>();
  const saved = useQuery(layoutQueries.templates());

  const definitions: FilterDefinition[] = [
    {
      key: "search",
      kind: "search",
      label: t("templates.searchPlaceholder"),
      placeholder: t("templates.searchPlaceholder"),
    },
    {
      key: "category",
      kind: "select",
      label: t("templates.filterCategory"),
      allLabel: t("templates.categoryAll"),
      options: templateCategories.map((category) => ({
        value: category,
        label: t(`templates.categories.${category}`),
      })),
    },
    {
      key: "orientation",
      kind: "select",
      label: t("templates.orientationLabel"),
      allLabel: t("library.orientationAll"),
      options: [
        { value: "landscape", label: t("orientation.landscape") },
        { value: "portrait", label: t("orientation.portrait") },
      ],
    },
  ];
  const filters = useUrlFilters(definitions);
  const { search = "", category = "", orientation = "" } = filters.values;
  const portrait = orientation === "portrait";
  const shown: TemplateOrientation = portrait ? "portrait" : "landscape";

  const words = search.trim().toLocaleLowerCase();
  const designs = useMemo(
    () =>
      layoutTemplates.filter(
        (design) =>
          (!portrait || design.portrait) &&
          (!category || design.category === category) &&
          (!words ||
            [
              t(`templates.names.${design.id}`),
              t(`templates.categories.${design.category}`),
              sampleText(design),
            ]
              .join(" ")
              .toLocaleLowerCase()
              .includes(words)),
      ),
    [category, portrait, t, words],
  );
  // A saved template has no category, so a category hides it.
  const own = category
    ? []
    : (saved.data?.items ?? []).filter(
        (layout) =>
          (!orientation || layout.orientation === orientation) &&
          (!words || layout.name.toLocaleLowerCase().includes(words)),
      );
  const count = designs.length + own.length;

  const rename = useMutation({
    mutationFn: ({ layout, name }: { layout: LayoutSummary; name: string }) =>
      api.updateLayout(
        layout.id,
        { name, description: layout.description },
        csrf,
      ),
    onSuccess: () => {
      setRenaming(undefined);
      void queryClient.invalidateQueries({ queryKey: layoutKeys.all });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteLayout(id, csrf),
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: layoutKeys.all }),
    onError: (error) =>
      toast.add({ title: apiErrorMessage(error), type: "error" }),
  });
  const requestDelete = async (layout: LayoutSummary) => {
    const confirmed = await confirm({
      title: t("templates.deleteTitle", { name: layout.name }),
      body: t("templates.deleteBody"),
      action: t("common:actions.delete"),
      destructive: true,
    });
    if (confirmed) remove.mutate(layout.id);
  };
  const actionsFor = (layout: LayoutSummary): StudioActionGroup[] => [
    {
      actions: [
        {
          id: "use",
          label: t("templates.use"),
          icon: "add",
          onSelect: () => setChosen({ kind: "saved", layout }),
        },
        {
          id: "edit",
          label: t("common:actions.edit"),
          icon: "edit",
          onSelect: () => void navigate(`/layouts/${layout.id}`),
        },
        {
          id: "rename",
          label: t("library.menuRename"),
          icon: "rename",
          onSelect: () => setRenaming(layout),
        },
      ],
    },
    {
      actions: [
        {
          id: "delete",
          label: t("common:actions.delete"),
          icon: "trash",
          role: "destructive",
          disabled: !canDelete || remove.isPending,
          onSelect: () => void requestDelete(layout),
        },
      ],
    },
  ];

  return (
    <section className="grid w-full min-w-0 gap-4">
      <h1 className="sr-only">{t("templates.title")}</h1>
      <p
        className="text-sm text-muted-foreground tabular-nums"
        aria-live="polite"
      >
        {t("templates.count", { count })}
      </p>
      <FilterBar
        definitions={definitions}
        values={filters.values}
        onChange={filters.set}
        onClear={filters.clear}
      />
      {saved.isError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{apiErrorMessage(saved.error)}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saved.isFetching}
              onClick={() => void saved.refetch()}
            >
              {t("common:actions.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {count === 0 && !saved.isLoading && (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LayoutTemplate size={24} aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("templates.noResultsTitle")}</EmptyTitle>
            <EmptyDescription>{t("templates.noResultsHint")}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" variant="outline" onClick={filters.clear}>
              {t("library.clearFilters")}
            </Button>
          </EmptyContent>
        </Empty>
      )}
      <div className="grid gap-8">
        {own.length > 0 && (
          <TemplateSection title={t("templates.saved")} portrait={portrait}>
            {own.map((layout) => (
              <TemplateCard
                key={layout.id}
                name={layout.name}
                actions={actionsFor(layout)}
                onUse={() => setChosen({ kind: "saved", layout })}
                picture={
                  <LayoutThumbnail
                    layout={layout}
                    className={portrait ? "aspect-[9/16]" : undefined}
                  />
                }
              />
            ))}
          </TemplateSection>
        )}
        {templateCategories.map((group) => {
          const members = designs.filter((item) => item.category === group);
          return members.length === 0 ? null : (
            <TemplateSection
              key={group}
              title={t(`templates.categories.${group}`)}
              portrait={portrait}
            >
              {members.map((design) => (
                <TemplateCard
                  key={design.id}
                  name={t(`templates.names.${design.id}`)}
                  onUse={() =>
                    setChosen({ kind: "design", design, orientation: shown })
                  }
                  picture={
                    <img
                      src={templatePreview(design, shown)}
                      alt=""
                      loading="lazy"
                      className={cn(
                        "w-full bg-muted object-cover",
                        portrait ? "aspect-[9/16]" : "aspect-video",
                      )}
                    />
                  }
                />
              ))}
            </TemplateSection>
          );
        })}
      </div>
      {chosen && (
        <UseTemplateDialog
          key={chosen.kind === "design" ? chosen.design.id : chosen.layout.id}
          template={chosen}
          onClose={() => setChosen(undefined)}
        />
      )}
      {renaming && (
        <RenameLayoutDialog
          key={renaming.id}
          name={renaming.name}
          pending={rename.isPending}
          error={rename.error}
          onRename={(name) => rename.mutate({ layout: renaming, name })}
          onClose={() => {
            setRenaming(undefined);
            rename.reset();
          }}
        />
      )}
      {confirmDialog}
    </section>
  );
}
