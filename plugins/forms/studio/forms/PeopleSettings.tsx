import { useId, useState } from "react";
import { UserPlus } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ActionMenuButton,
  apiErrorMessage,
  toast,
  usePluginTranslation,
} from "@tilecast/studio";
import { Alert, AlertDescription, AlertTitle } from "@tilecast/studio/ui/alert";
import { Button } from "@tilecast/studio/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@tilecast/studio/ui/combobox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@tilecast/studio/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@tilecast/studio/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tilecast/studio/ui/select";
import { Spinner } from "@tilecast/studio/ui/spinner";
import { formsApi } from "../api";
import en from "../locales/en.json";
import type {
  FormAccessEntry,
  FormCapability,
  FormDataSource,
  FormDirectoryUser,
} from "../types";
import { FormDialogFrame } from "./FormDialogs";
import type { FormsT } from "./formSchema";
import { FORM_ROLES, ROLE_CAPABILITIES, roleOf, type FormRole } from "./roles";
import { formQueryKey } from "./useFormDraft";

// Names of account roles come from this plugin's locale. A custom role is
// shown as the Server sent it.
const ACCOUNT_ROLES = {
  owner: "access.roles.owner",
  administrator: "access.roles.administrator",
  editor: "access.roles.editor",
  contributor: "access.roles.contributor",
  viewer: "access.roles.viewer",
} as const;

const CAPABILITY_LABELS = {
  manage: "access.capabilities.manage.label",
  approve: "access.capabilities.approve.label",
  review: "access.capabilities.review.label",
  view_all: "access.capabilities.viewAll.label",
  view_own: "access.capabilities.viewOwn.label",
  submit: "access.capabilities.submit.label",
} as const satisfies Record<FormCapability, string>;

type Person = { name: string; username: string; role: string };

const nameOf = ({ name, username }: Person) => name || username;

function accountOf({ username, role }: Person, t: FormsT) {
  const key = ACCOUNT_ROLES[role as keyof typeof ACCOUNT_ROLES];
  return `@${username} · ${key ? t(key) : role}`;
}

/** Everyone with access to the form, with one role each. */
export function PeopleSettings({
  form,
  csrf,
}: {
  form: FormDataSource;
  csrf: string;
}) {
  const { t } = usePluginTranslation("forms", en);
  const id = useId();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  // A dialog that opens again starts empty.
  const [run, setRun] = useState(0);
  const access = useQuery({
    queryKey: ["form-access", form.id],
    queryFn: () => formsApi.listFormAccess(form.id),
  });
  const change = useMutation({
    mutationFn: ({
      entry,
      role,
    }: {
      entry: FormAccessEntry;
      role: FormRole | null;
    }) =>
      formsApi.replaceFormGrants(
        form.id,
        entry.userId,
        role ? ROLE_CAPABILITIES[role] : [],
        csrf,
      ),
    onSuccess: (entries, { entry, role }) => {
      stored(entries);
      toast.add({
        title: role
          ? t("toasts.accessUpdated")
          : t("settings.people.removed", { name: nameOf(entry) }),
        type: "success",
      });
    },
  });
  const stored = (entries: FormAccessEntry[]) => {
    queryClient.setQueryData(["form-access", form.id], entries);
    void queryClient.invalidateQueries({ queryKey: formQueryKey(form.id) });
  };

  return (
    <section aria-labelledby={`${id}-title`} className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={`${id}-title`} className="text-base font-medium">
            {t("settings.people.title")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("settings.people.description")}
          </p>
        </div>
        {access.data && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setRun((current) => current + 1);
              setAdding(true);
            }}
          >
            <UserPlus data-icon="inline-start" aria-hidden="true" />
            {t("settings.people.add")}
          </Button>
        )}
      </div>
      {change.isError && (
        <Alert variant="destructive">
          <AlertTitle>{t("access.changeFailed")}</AlertTitle>
          <AlertDescription>{apiErrorMessage(change.error)}</AlertDescription>
        </Alert>
      )}
      {access.isPending ? (
        <Spinner aria-label={t("access.loading")} />
      ) : access.isError ? (
        <Alert variant="destructive">
          <AlertTitle>{t("access.loadError")}</AlertTitle>
          <AlertDescription>{apiErrorMessage(access.error)}</AlertDescription>
        </Alert>
      ) : (
        <ul className="grid list-none gap-2">
          {access.data.map((entry) => (
            <li key={entry.userId} className="min-w-0">
              <PersonRow
                entry={entry}
                saving={change.isPending}
                pendingRole={
                  change.isPending &&
                  change.variables.entry.userId === entry.userId
                    ? change.variables.role
                    : null
                }
                onRole={(role) => change.mutate({ entry, role })}
              />
            </li>
          ))}
        </ul>
      )}
      {access.data && (
        <AddPersonDialog
          key={run}
          form={form}
          csrf={csrf}
          entries={access.data}
          open={adding}
          onClose={() => setAdding(false)}
          onAdded={stored}
        />
      )}
    </section>
  );
}

function PersonRow({
  entry,
  saving,
  pendingRole,
  onRole,
}: {
  entry: FormAccessEntry;
  saving: boolean;
  /** The role that is being saved for this person. */
  pendingRole: FormRole | null;
  onRole: (role: FormRole | null) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const name = nameOf(entry);
  const role = pendingRole ?? roleOf(entry.capabilities);
  const fixed = entry.isCreator || entry.isGlobalOwner;
  return (
    <Item variant="outline" size="sm">
      <ItemContent className="min-w-40">
        <ItemTitle className="wrap-anywhere">{name}</ItemTitle>
        <ItemDescription>{accountOf(entry, t)}</ItemDescription>
        {!fixed && !role && (
          <ItemDescription className="line-clamp-none">
            {entry.capabilities
              .map((capability) => t(CAPABILITY_LABELS[capability]))
              .join(" · ")}
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        {fixed ? (
          <span className="text-sm text-muted-foreground">
            {t(
              entry.isCreator ? "access.managerCreator" : "access.managerOwner",
            )}
          </span>
        ) : (
          <>
            <RoleSelect
              label={t("settings.people.roleFor", { name })}
              value={role}
              disabled={saving}
              onChange={onRole}
            />
            <ActionMenuButton
              label={t("settings.steps.actionsFor", { name })}
              variant="ghost"
              size="icon-sm"
              actions={[
                {
                  actions: [
                    {
                      id: "remove",
                      label: t("settings.people.remove"),
                      icon: "remove",
                      role: "destructive",
                      disabled: saving,
                      onSelect: () => onRole(null),
                    },
                  ],
                },
              ]}
            />
          </>
        )}
      </ItemActions>
    </Item>
  );
}

function RoleSelect({
  id,
  label,
  value,
  disabled,
  onChange,
}: {
  id?: string;
  label?: string;
  value?: FormRole;
  disabled?: boolean;
  onChange: (role: FormRole) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const items = FORM_ROLES.map((role) => ({
    value: role,
    label: t(`settings.people.roles.${role}`),
  }));
  return (
    <Select
      items={items}
      value={value ?? null}
      disabled={disabled}
      onValueChange={(next) => next && next !== value && onChange(next)}
    >
      <SelectTrigger id={id} aria-label={label} className="min-w-36">
        <SelectValue placeholder={t("settings.people.custom")} />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function AddPersonDialog({
  form,
  csrf,
  entries,
  open,
  onClose,
  onAdded,
}: {
  form: FormDataSource;
  csrf: string;
  entries: FormAccessEntry[];
  open: boolean;
  onClose: () => void;
  onAdded: (entries: FormAccessEntry[]) => void;
}) {
  const { t } = usePluginTranslation("forms", en);
  const id = useId();
  const [search, setSearch] = useState("");
  const [person, setPerson] = useState<FormDirectoryUser | null>(null);
  const [role, setRole] = useState<FormRole>(
    // Everyone can submit already, so a person is added to do more.
    form.everyoneCanSubmit ? "reviewer" : "submitter",
  );
  // The field shows the chosen person's name, which is not a search.
  const query = person && search === nameOf(person) ? "" : search.trim();
  const directory = useQuery({
    queryKey: ["form-user-directory", form.id, query],
    queryFn: () => formsApi.searchFormUsers(form.id, query),
    enabled: open,
    placeholderData: (previous) => previous,
  });
  const added = new Set(entries.map(({ userId }) => userId));
  const people = (directory.data ?? []).filter((user) => !added.has(user.id));

  const add = useMutation({
    mutationFn: (user: FormDirectoryUser) =>
      formsApi.replaceFormGrants(
        form.id,
        user.id,
        ROLE_CAPABILITIES[role],
        csrf,
      ),
    onSuccess: (next, user) => {
      onAdded(next);
      toast.add({
        title: t("settings.people.added", { name: nameOf(user) }),
        type: "success",
      });
      onClose();
    },
  });

  return (
    <FormDialogFrame
      open={open}
      onClose={onClose}
      title={t("settings.people.addTitle")}
      description={t("settings.people.addBody")}
      action={t("settings.people.addAction")}
      errorTitle={t("settings.people.addError")}
      error={add.error}
      pending={add.isPending}
      disabled={!person}
      onSubmit={() => person && add.mutate(person)}
    >
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor={`${id}-person`}>
            {t("settings.people.person")}
          </FieldLabel>
          <Combobox<FormDirectoryUser>
            items={people}
            filteredItems={people}
            filter={null}
            value={person}
            onValueChange={setPerson}
            inputValue={search}
            onInputValueChange={setSearch}
            itemToStringLabel={nameOf}
            isItemEqualToValue={(left, right) => left.id === right.id}
            autoHighlight
          >
            <ComboboxInput
              id={`${id}-person`}
              placeholder={t("settings.people.search")}
              className="w-full"
            />
            <ComboboxContent>
              <ComboboxEmpty>
                {t(
                  directory.isError
                    ? "access.grant.searchError"
                    : directory.isPending
                      ? "access.grant.searching"
                      : "access.grant.noMatch",
                )}
              </ComboboxEmpty>
              <ComboboxList>
                {(user: FormDirectoryUser) => (
                  <ComboboxItem key={user.id} value={user}>
                    <span className="grid min-w-0">
                      <span className="truncate">{nameOf(user)}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {accountOf(user, t)}
                      </span>
                    </span>
                  </ComboboxItem>
                )}
              </ComboboxList>
            </ComboboxContent>
          </Combobox>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-role`}>
            {t("settings.people.role")}
          </FieldLabel>
          <RoleSelect id={`${id}-role`} value={role} onChange={setRole} />
          <FieldDescription>
            {t(`settings.people.roles.${role}Hint`)}
          </FieldDescription>
        </Field>
      </FieldGroup>
    </FormDialogFrame>
  );
}
