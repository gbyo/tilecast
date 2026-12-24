import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ClipboardList, Plus } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { formsApi } from "./api";
import { canManageForm } from "./forms/capabilities";
import {
  DeleteFormDialog,
  DuplicateFormDialog,
  type FormDialog,
} from "./forms/FormDialogs";
import type { FormSummary } from "./types";
import {
  ActionMenuButton,
  ApiError,
  apiErrorMessage,
  PluginActionsMenu,
  toast,
  usePluginTranslation,
  useStudioSession,
  type StudioActionGroup,
} from "@tilecast/studio";
import en from "./locales/en.json";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import { Badge } from "@tilecast/studio/ui/badge";
import { buttonVariants } from "@tilecast/studio/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@tilecast/studio/ui/item";
import { Skeleton } from "@tilecast/studio/ui/skeleton";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@tilecast/studio/ui/empty";

export function FormsPluginPage() {
  const { t } = usePluginTranslation("forms", en);
  const session = useStudioSession();
  // Creating a form needs the core Data Source management capability, the
  // same check the server makes before the form exists. Every later decision
  // is the form's own grant.
  const canCreate = session.can("datasource.manage");
  const forms = useQuery({
    queryKey: ["forms"],
    queryFn: formsApi.listForms,
    retry: false,
  });
  // A failed load with no usable data owns the content area: the alert is
  // the state, not a companion to an empty list. Stale data still renders
  // alongside the alert.
  const loadFailed = forms.isError && !forms.data;

  return (
    <main className="mx-auto grid w-full max-w-6xl gap-4 sm:px-6 sm:py-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <Link
            to="/plugins"
            className="hidden md:inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft size={15} aria-hidden="true" /> {t("plugin.breadcrumb")}
          </Link>
          <h1 className="text-xl font-semibold tracking-tight">
            {t("plugin.title")}
          </h1>
          <p className="text-sm text-muted-foreground">
            {t("plugin.subtitle")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <Link
              className={buttonVariants({ variant: "default" })}
              to="/plugins/forms/new"
            >
              <Plus data-icon="inline-start" aria-hidden="true" />{" "}
              {t("plugin.create")}
            </Link>
          )}
          <PluginActionsMenu pluginId="forms" />
        </div>
      </header>
      {forms.isError && (
        <Alert variant="destructive">
          <AlertTitle>{t("plugin.loadError")}</AlertTitle>
          <AlertDescription>
            {forms.error instanceof ApiError
              ? apiErrorMessage(forms.error)
              : t("plugin.loadFallback")}
          </AlertDescription>
        </Alert>
      )}
      {forms.isLoading ? (
        <ItemGroup className="gap-2" aria-busy="true">
          {[0, 1].map((key) => (
            <Skeleton key={key} className="h-20 rounded-xl" />
          ))}
        </ItemGroup>
      ) : forms.data?.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ClipboardList size={24} aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("plugin.empty")}</EmptyTitle>
            <EmptyDescription>
              {canCreate ? t("plugin.emptyCreate") : t("plugin.emptyDenied")}
            </EmptyDescription>
          </EmptyHeader>
          {canCreate && (
            <EmptyContent>
              <Link
                className={buttonVariants({ variant: "default" })}
                to="/plugins/forms/new"
              >
                {t("plugin.create")}
              </Link>
            </EmptyContent>
          )}
        </Empty>
      ) : loadFailed ? null : (
        <ItemGroup className="gap-2">
          {forms.data?.map((form) => (
            <FormRow key={form.id} form={form} canCreate={canCreate} />
          ))}
        </ItemGroup>
      )}
    </main>
  );
}

function FormRow({
  form,
  canCreate,
}: {
  form: FormSummary;
  canCreate: boolean;
}) {
  const { t } = usePluginTranslation("forms", en);
  const csrf = useStudioSession().csrfToken;
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<FormDialog | null>(null);
  const close = () => setDialog(null);
  const href = `/plugins/forms/${form.id}`;
  const canManage = canManageForm(form.grantedCapabilities);
  const actions: StudioActionGroup[] = [
    {
      actions: [
        {
          id: "open",
          label: t("actions.open"),
          icon: "edit",
          onSelect: () => void navigate(href),
        },
        ...(canCreate
          ? [
              {
                id: "duplicate",
                label: t("actions.duplicate"),
                icon: "duplicate",
                onSelect: () => setDialog("duplicate"),
              },
            ]
          : []),
      ],
    },
    {
      actions: [
        {
          id: "delete",
          label: t("actions.delete"),
          icon: "delete",
          role: "destructive",
          onSelect: () => setDialog("delete"),
        },
      ],
    },
  ];

  return (
    <Item
      variant="outline"
      className="relative hover:bg-muted/50 has-[a:focus-visible]:border-ring has-[a:focus-visible]:ring-[3px] has-[a:focus-visible]:ring-ring/50"
    >
      <ItemContent className="min-w-0">
        <ItemTitle className="max-w-full">
          <h2 className="min-w-0 truncate text-sm font-medium">
            {/* The link covers the row, so a click anywhere opens the form. */}
            <Link
              to={href}
              className="outline-none after:absolute after:inset-0 after:rounded-lg"
            >
              {form.name}
            </Link>
          </h2>
          <Badge variant="secondary">
            {t(
              form.publishedRevisionNumber
                ? "plugin.published"
                : "plugin.draft",
            )}
          </Badge>
        </ItemTitle>
        <ItemDescription>
          {form.description || t("plugin.noDescription")}
        </ItemDescription>
      </ItemContent>
      {canManage && (
        <ItemActions className="relative z-10">
          <ActionMenuButton
            label={t("actions.menu", { name: form.name })}
            actions={actions}
            variant="ghost"
            size="icon-sm"
          />
          {dialog === "duplicate" && (
            <DuplicateFormDialog
              form={form}
              csrf={csrf}
              open
              onClose={close}
              onDuplicated={(copy) => {
                toast.add({
                  title: t("actions.duplicated", { name: copy.name }),
                  type: "success",
                });
                void navigate(`/plugins/forms/${copy.id}`);
              }}
            />
          )}
          <DeleteFormDialog
            form={form}
            csrf={csrf}
            open={dialog === "delete"}
            onClose={close}
            onDeleted={() =>
              toast.add({
                title: t("actions.deleted", { name: form.name }),
                type: "success",
              })
            }
          />
        </ItemActions>
      )}
    </Item>
  );
}
