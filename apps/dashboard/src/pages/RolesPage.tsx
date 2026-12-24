import {
  presentationPath,
  useOpenNativeWorkflow,
} from "@/native-presentation/openNativePresentation";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Eye, Lock, Pencil, Plus, UserCog } from "lucide-react";
import { api } from "../api/client";
import type { Role } from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { useCapabilities } from "../auth/capabilities";
import { apiErrorMessage } from "../i18n";
import { useConfirm } from "../components/ConfirmDialog";
import { ActionMenuButton } from "../components/studio/ActionMenu";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../components/ui/item";
import { Spinner } from "../components/ui/spinner";
import { toast } from "../components/ui/toast";
import {
  RoleEditorDialog,
  type RoleEditorMode,
} from "../settings/access/RoleEditorDialog";
import {
  rolesQueryKey,
  useRoleLabels,
  useRoles,
} from "../settings/access/roleNames";

/**
 * Roles: named bundles of what someone can do. The five built-in roles are
 * fixed so upgrades stay predictable; an installation adds its own beside
 * them (a "Classroom Media" role that only manages a teacher's media, say),
 * and gives each person a role on the Users page.
 */
export function RolesPage() {
  const { t } = useTranslation(["account", "common"]);
  const auth = useAuth();
  const csrf = auth.status?.csrfToken ?? "";
  const { can } = useCapabilities();
  const client = useQueryClient();
  const roles = useRoles();
  const catalog = useQuery({
    queryKey: ["role-capabilities"],
    queryFn: api.capabilityCatalog,
  });
  const labels = useRoleLabels(roles.data);
  const [editor, setEditor] = useState<RoleEditorMode>();
  const openNativeWorkflow = useOpenNativeWorkflow();
  const openEditor = (mode: RoleEditorMode) => {
    const role = mode.kind === "create" ? mode.from : mode.role;
    const name = role ? labels.name(role.key, role.name) : "";
    const title =
      mode.kind === "create"
        ? t("roleAdmin.editor.createTitle")
        : mode.kind === "edit"
          ? t("roleAdmin.editor.editTitle", { name })
          : name;
    const segments = ["role", mode.kind, ...(role ? [role.key] : [])];
    openNativeWorkflow(
      { path: presentationPath(...segments), title, size: "full" },
      () => setEditor(mode),
    );
  };
  const { confirm, dialog: confirmDialog } = useConfirm();
  const remove = useMutation({
    mutationFn: (role: Role) => api.deleteRole(role.key, csrf),
    onSuccess: async () => {
      toast.add({ title: t("roleAdmin.toasts.deleted"), type: "success" });
      await client.invalidateQueries({ queryKey: rolesQueryKey });
    },
  });
  const canCreate = can("roles.manage");
  const deleteRole = (role: Role) => {
    void confirm({
      title: t("roleAdmin.page.deleteTitle", { name: role.name }),
      body:
        role.userCount > 0
          ? t("roleAdmin.page.deleteInUse", { count: role.userCount })
          : t("roleAdmin.page.deleteBody"),
      action: t("common:actions.delete"),
      destructive: true,
    }).then((ok) => {
      if (ok) remove.mutate(role);
    });
  };
  const error = roles.error ?? catalog.error;

  return (
    <section className="grid content-start gap-4">
      {confirmDialog}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground tabular-nums">
          {roles.data &&
            t("roleAdmin.page.count", { count: roles.data.length })}
        </p>
        {canCreate && (
          <Button
            type="button"
            className="ml-auto"
            disabled={!catalog.data}
            onClick={() => openEditor({ kind: "create" })}
          >
            <Plus size={16} aria-hidden="true" />{" "}
            {t("roleAdmin.page.createAction")}
          </Button>
        )}
      </div>
      {roles.isLoading || catalog.isLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-hidden="true" /> {t("roleAdmin.page.loading")}
        </p>
      ) : error ? (
        <Alert variant="destructive">
          <AlertDescription role="alert">
            {apiErrorMessage(error)}
          </AlertDescription>
        </Alert>
      ) : (
        <ItemGroup className="gap-2">
          {roles.data?.map((role) => (
            <Item key={role.key} variant="outline">
              <ItemMedia variant="icon">
                {role.builtin ? (
                  <Lock size={16} aria-hidden="true" />
                ) : (
                  <UserCog size={16} aria-hidden="true" />
                )}
              </ItemMedia>
              <ItemContent className="min-w-0 gap-0.5">
                <ItemTitle className="flex flex-wrap items-center gap-2">
                  {labels.name(role.key, role.name)}
                  <Badge variant={role.builtin ? "secondary" : "outline"}>
                    {role.builtin
                      ? t("roleAdmin.page.builtin")
                      : t("roleAdmin.page.custom")}
                  </Badge>
                </ItemTitle>
                <ItemDescription className="max-sm:line-clamp-none">
                  {labels.description(role.key)}
                </ItemDescription>
                <ItemDescription className="text-xs">
                  {t("roleAdmin.page.people", { count: role.userCount })} ·{" "}
                  {t("roleAdmin.page.capabilityCount", {
                    count: role.capabilities.length,
                  })}
                </ItemDescription>
              </ItemContent>
              {/* A phone row gives the text the full width. */}
              <ItemActions className="max-sm:basis-full max-sm:justify-end">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    openEditor({
                      kind: role.editable ? "edit" : "view",
                      role,
                    })
                  }
                >
                  {role.editable ? (
                    <Pencil size={15} aria-hidden="true" />
                  ) : (
                    <Eye size={15} aria-hidden="true" />
                  )}{" "}
                  {role.editable
                    ? t("common:actions.edit")
                    : t("roleAdmin.page.viewAction")}
                </Button>
                <ActionMenuButton
                  label={t("roleAdmin.page.actionsFor", {
                    name: labels.name(role.key, role.name),
                  })}
                  variant="ghost"
                  size="icon-sm"
                  actions={[
                    {
                      actions: canCreate
                        ? [
                            {
                              id: "duplicate",
                              label: t("roleAdmin.page.duplicateAction"),
                              icon: "duplicate",
                              onSelect: () =>
                                openEditor({ kind: "create", from: role }),
                            },
                          ]
                        : [],
                    },
                    {
                      actions: role.editable
                        ? [
                            {
                              id: "delete",
                              label: t("common:actions.delete"),
                              icon: "delete",
                              role: "destructive",
                              disabled: remove.isPending,
                              onSelect: () => deleteRole(role),
                            },
                          ]
                        : [],
                    },
                  ]}
                />
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      )}
      {remove.error && (
        <Alert variant="destructive">
          <AlertDescription role="alert">
            {apiErrorMessage(remove.error)}
          </AlertDescription>
        </Alert>
      )}
      {editor && catalog.data && (
        <RoleEditorDialog
          mode={editor}
          catalog={catalog.data}
          roles={roles.data ?? []}
          csrf={csrf}
          onClose={() => setEditor(undefined)}
          onSaved={async () => {
            await client.invalidateQueries({ queryKey: rolesQueryKey });
            setEditor(undefined);
          }}
        />
      )}
    </section>
  );
}
