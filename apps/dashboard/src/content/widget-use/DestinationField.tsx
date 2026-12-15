import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxTrigger,
} from "@/components/ui/combobox";
import { Field, FieldDescription, FieldTitle } from "@/components/ui/field";
import { screenQueries } from "@/data/screens";
import { destinations, type Destination } from "./destinations";

/**
 * One screen or Display Group. A screen in a Display Group plays with its
 * group, so it is found by its own name and chosen as the group.
 */
export function DestinationField({
  value,
  onChange,
  disabled,
}: {
  value: Destination | null;
  onChange: (next: Destination) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation(["content", "schedules"]);
  const screens = useQuery(screenQueries.list());
  const groups = useQuery({
    queryKey: ["screen-groups"],
    queryFn: () => api.screenGroups(),
  });
  const catalog = useMemo(
    () => destinations(screens.data?.items, groups.data?.items, t),
    [screens.data, groups.data, t],
  );
  const failed = screens.isError || groups.isError;
  return (
    <Field>
      <FieldTitle id="widget-destination-label">
        {t("widgets.use.destination")}
      </FieldTitle>
      <Combobox
        items={catalog}
        value={value}
        disabled={disabled}
        filter={(option: Destination, query) =>
          option.search.includes(query.trim().toLowerCase())
        }
        isItemEqualToValue={(a: Destination, b: Destination) =>
          a.type === b.type && a.id === b.id
        }
        itemToStringLabel={(option: Destination) => option.name}
        onValueChange={(next: Destination | null) => {
          if (next) onChange(next);
        }}
      >
        <ComboboxTrigger
          render={
            <Button
              type="button"
              variant="outline"
              className="w-full justify-between gap-2 font-normal"
              aria-label={
                value
                  ? `${t("widgets.use.destination")}: ${value.name}`
                  : t("widgets.use.destination")
              }
            />
          }
        >
          <span className="truncate">
            {value?.name ?? t("widgets.use.chooseDestination")}
          </span>
        </ComboboxTrigger>
        <ComboboxContent className="min-w-80">
          <ComboboxInput
            showTrigger={false}
            placeholder={t("schedules:targets.search")}
            aria-label={t("schedules:targets.search")}
          />
          {failed ? (
            <div className="grid gap-2 p-3">
              <p className="text-sm text-destructive">
                {t("schedules:targets.loadError")}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void screens.refetch();
                  void groups.refetch();
                }}
              >
                {t("schedules:targets.retry")}
              </Button>
            </div>
          ) : screens.isPending || groups.isPending ? (
            <p
              role="status"
              className="py-4 text-center text-sm text-muted-foreground"
            >
              {t("schedules:targets.loading")}
            </p>
          ) : (
            <>
              <ComboboxEmpty>{t("schedules:targets.empty")}</ComboboxEmpty>
              <ComboboxList>
                {(group: (typeof catalog)[number]) => (
                  <ComboboxGroup key={group.value} items={group.items}>
                    <ComboboxLabel>{group.label}</ComboboxLabel>
                    <ComboboxCollection>
                      {(option: Destination) => (
                        <ComboboxItem
                          key={`${option.type}:${option.id}`}
                          value={option}
                        >
                          <span className="grid min-w-0 flex-1 gap-0.5 text-start">
                            <span className="truncate font-medium">
                              {option.name}
                            </span>
                            <span className="truncate text-xs text-muted-foreground">
                              {option.detail}
                            </span>
                          </span>
                        </ComboboxItem>
                      )}
                    </ComboboxCollection>
                  </ComboboxGroup>
                )}
              </ComboboxList>
            </>
          )}
        </ComboboxContent>
      </Combobox>
      <FieldDescription>{t("widgets.use.destinationHint")}</FieldDescription>
    </Field>
  );
}
