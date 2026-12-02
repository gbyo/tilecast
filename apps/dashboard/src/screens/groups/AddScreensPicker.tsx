import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import {
  useNativePresentation,
  usePresentationChrome,
} from "@/native-presentation/presentationContext";
import { api } from "../../api/client";
import type { Screen, ScreenGroup } from "../../api/types";
import { useAuth } from "../../auth/AuthProvider";
import { DashboardSearch } from "../../components/DashboardListToolbar";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "../../components/ui/drawer";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../../components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "../../components/ui/item";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "../../components/ui/sheet";
import { Skeleton } from "../../components/ui/skeleton";
import { toast } from "../../components/ui/toast";
import { screenKeys, screenQueries } from "../../data/screens";
import { usePhoneLayout } from "../../hooks/use-phone-layout";
import { screenStatusText } from "./groupHealthModel";
import {
  addScreensInBatch,
  groupPath,
  pickerScreens,
} from "./displayGroupModel";

/**
 * Picks one or more screens to add. Phone-sized content uses a bottom Drawer;
 * iPad and desktop use a Sheet beside the page. The body is shared so behavior
 * cannot drift.
 */
export function AddScreensPicker({
  embedded = false,
  group,
  open,
  onOpenChange,
}: {
  embedded?: boolean;
  group: ScreenGroup;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const phone = usePhoneLayout();
  const title = t("groups.picker.title");
  const description = t("groups.picker.description", { name: group.name });
  if (embedded) {
    return open ? (
      <PickerBody
        group={group}
        embedded
        onDone={() => onOpenChange(false)}
        footer={(actions) => (
          <div className="grid shrink-0 gap-2 border-t p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:flex sm:justify-end">
            {actions}
          </div>
        )}
      />
    ) : null;
  }
  // The body resets with each opening: its search, selection, and failures
  // belong to one attempt.
  const body = open ? (
    <PickerBody
      group={group}
      onDone={() => onOpenChange(false)}
      footer={(actions) =>
        phone ? (
          <DrawerFooter className="border-t border-border">
            {actions}
          </DrawerFooter>
        ) : (
          <SheetFooter className="border-t border-border sm:flex-row sm:justify-end">
            {actions}
          </SheetFooter>
        )
      }
    />
  ) : null;

  if (phone)
    return (
      <Drawer open={open} onOpenChange={onOpenChange} showSwipeHandle>
        <DrawerContent aria-label={title} className="max-h-[calc(100dvh-2rem)]">
          <DrawerHeader>
            <DrawerTitle>{title}</DrawerTitle>
            <DrawerDescription>{description}</DrawerDescription>
          </DrawerHeader>
          {body}
        </DrawerContent>
      </Drawer>
    );
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        aria-label={title}
        className="gap-0 sm:max-w-md"
      >
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        {body}
      </SheetContent>
    </Sheet>
  );
}

function PickerBody({
  embedded = false,
  group,
  onDone,
  footer,
}: {
  embedded?: boolean;
  group: ScreenGroup;
  onDone: () => void;
  footer: (actions: React.ReactNode) => React.ReactNode;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const csrf = useAuth().status?.csrfToken ?? "";
  const client = useQueryClient();
  const inventory = useQuery(screenQueries.list());
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [failures, setFailures] = useState<{ id: string; name: string }[]>([]);

  const memberIds = useMemo(
    () => new Set(group.screens.map((screen) => screen.id)),
    [group.screens],
  );
  const { available, elsewhere } = useMemo(
    () =>
      pickerScreens(inventory.data?.items ?? [], group.id, memberIds, search),
    [inventory.data, group.id, memberIds, search],
  );
  const names = useMemo(
    () =>
      new Map(
        (inventory.data?.items ?? []).map((s) => [s.id, s.name] as const),
      ),
    [inventory.data],
  );

  const add = useMutation({
    mutationFn: (ids: string[]) =>
      addScreensInBatch(ids, (id) => api.addScreenToGroup(group.id, id, csrf)),
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: ["screen-groups"] });
      await client.invalidateQueries({ queryKey: screenKeys.all });
    },
    onSuccess: (outcome) => {
      setSelected((current) => {
        const next = new Set(current);
        for (const id of outcome.added) next.delete(id);
        return next;
      });
      if (outcome.added.length > 0)
        toast.add({
          title: t("groups.picker.added", { count: outcome.added.length }),
          type: "success",
        });
      if (outcome.failed.length === 0) {
        onDone();
        return;
      }
      setFailures(
        outcome.failed.map(({ id }) => ({ id, name: names.get(id) ?? id })),
      );
    },
    onError: () =>
      toast.add({ title: t("groups.errors.addScreen"), type: "error" }),
  });

  const presentation = useNativePresentation();
  const toggle = (id: string, checked: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });

  const submit = () => {
    setFailures([]);
    add.mutate([...selected]);
  };

  const actions = (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={add.isPending}
        onClick={onDone}
      >
        {t("common:actions.cancel")}
      </Button>
      <Button
        type="button"
        disabled={selected.size === 0 || add.isPending}
        onClick={submit}
      >
        {add.isPending
          ? t("groups.picker.adding")
          : selected.size === 0
            ? t("groups.picker.addNone")
            : t("groups.picker.add", { count: selected.size })}
      </Button>
    </>
  );

  return (
    <div
      className={embedded ? "flex h-dvh min-h-0 flex-col" : "contents"}
    >
      {embedded && (
        <PickerChrome
          group={group}
          busy={add.isPending}
          onClose={onDone}
        />
      )}
      <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-4 pb-4">
        {embedded && (
          <p className="pt-4 text-sm text-muted-foreground">
            {t("groups.picker.description", { name: group.name })}
          </p>
        )}
        <DashboardSearch
          value={search}
          onValueChange={setSearch}
          label={t("groups.picker.searchLabel")}
          placeholder={t("groups.picker.searchPlaceholder")}
          clearLabel={t("groups.search.clearInput")}
          className="max-w-none"
        />

        {failures.length > 0 && (
          <Alert variant="destructive">
            <AlertDescription>
              {t("groups.picker.partialFailure", {
                names: failures.map((failure) => failure.name).join(", "),
              })}
            </AlertDescription>
          </Alert>
        )}

        {inventory.isPending && (
          <div className="grid gap-2" aria-label={t("groups.picker.loading")}>
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        )}
        {inventory.isError && (
          <Alert variant="destructive">
            <AlertDescription>{t("groups.picker.loadError")}</AlertDescription>
          </Alert>
        )}

        {inventory.isSuccess && available.length === 0 && (
          <Empty className="p-6">
            <EmptyHeader>
              <EmptyTitle>
                {search.trim()
                  ? t("groups.picker.noMatchTitle")
                  : t("groups.picker.noneAvailableTitle")}
              </EmptyTitle>
              <EmptyDescription>
                {search.trim()
                  ? t("groups.picker.noMatchDescription")
                  : t("groups.picker.noneAvailableDescription")}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}

        {available.length > 0 && (
          <ItemGroup
            render={<ul />}
            aria-label={t("groups.picker.availableLabel")}
            className="gap-1"
          >
            {available.map((screen) => (
              <AvailableRow
                key={screen.id}
                screen={screen}
                checked={selected.has(screen.id)}
                disabled={add.isPending}
                onCheckedChange={(checked) => toggle(screen.id, checked)}
              />
            ))}
          </ItemGroup>
        )}

        {elsewhere.length > 0 && (
          <section className="grid gap-2">
            <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {t("groups.picker.elsewhereTitle")}
            </h3>
            <ItemGroup render={<ul />} className="gap-1">
              {elsewhere.map((screen) => (
                <ElsewhereRow
                  key={screen.id}
                  screen={screen}
                  onNavigate={
                    embedded
                      ? (path) => {
                          if (!add.isPending) presentation?.navigate(path);
                        }
                      : undefined
                  }
                />
              ))}
            </ItemGroup>
          </section>
        )}
      </div>
      {footer(actions)}
    </div>
  );
}

function PickerChrome({
  group,
  busy,
  onClose,
}: {
  group: ScreenGroup;
  busy: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation(["screens", "common"]);
  usePresentationChrome(
    {
      header: {
        title: t("groups.picker.title"),
        subtitle: group.name,
        navigation: "back",
        navigationLabel: t("common:actions.close"),
      },
      dismissible: !busy,
      size: "full",
    },
    (action) => {
      if (action === "back" && !busy) onClose();
    },
  );
  return null;
}

function AvailableRow({
  screen,
  checked,
  disabled,
  onCheckedChange,
}: {
  screen: Screen;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation("screens");
  return (
    <li>
      {/* The checkbox is the control. The row is a larger target that
          toggles it; the checkbox stops its own click so it counts once. */}
      <Item
        size="sm"
        variant={checked ? "muted" : "default"}
        className={disabled ? undefined : "cursor-pointer"}
        onClick={() => {
          if (!disabled) onCheckedChange(!checked);
        }}
      >
        <Checkbox
          aria-label={t("groups.picker.selectScreen", { name: screen.name })}
          checked={checked}
          disabled={disabled}
          onClick={(event) => event.stopPropagation()}
          onCheckedChange={(next) => onCheckedChange(next === true)}
        />
        <ItemContent>
          <ItemTitle>{screen.name}</ItemTitle>
          <ItemDescription>
            {screen.location || t("groups.detail.noLocation")} ·{" "}
            {screenStatusText(screen, t)}
          </ItemDescription>
        </ItemContent>
      </Item>
    </li>
  );
}

function ElsewhereRow({
  screen,
  onNavigate,
}: {
  screen: Screen;
  onNavigate?: (path: string) => void;
}) {
  const { t } = useTranslation("screens");
  return (
    <li>
      <Item size="sm" className="opacity-80">
        <Checkbox
          aria-label={t("groups.picker.selectScreen", { name: screen.name })}
          checked={false}
          disabled
        />
        <ItemContent>
          <ItemTitle>{screen.name}</ItemTitle>
          <ItemDescription>
            {screen.syncGroupName
              ? t("groups.picker.inGroup", { name: screen.syncGroupName })
              : t("groups.picker.inAnotherGroup")}
          </ItemDescription>
        </ItemContent>
        {screen.syncGroupId && (
          <ItemActions>
            <Link
              to={groupPath(screen.syncGroupId)}
              onClick={
                onNavigate
                  ? (event) => {
                      event.preventDefault();
                      if (screen.syncGroupId)
                        onNavigate(groupPath(screen.syncGroupId));
                    }
                  : undefined
              }
              className="text-sm font-medium underline-offset-4 hover:underline"
            >
              {t("groups.picker.viewGroup")}
            </Link>
          </ItemActions>
        )}
      </Item>
    </li>
  );
}
