import { useQuery } from "@tanstack/react-query";
import { Check, Package } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PackagePlaylist } from "../../api/domains/playlists";
import { playlistQueries } from "../../data/playlists";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "../ui/item";

/** A package's managed playlist, available for selection without editing package-owned content. */
export type PackagePlaylistChoice = {
  kind: "package";
  packagePlaylist: PackagePlaylist;
};

function matches(item: PackagePlaylist, needle: string): boolean {
  return (
    !needle ||
    item.name.toLocaleLowerCase().includes(needle) ||
    item.packageName.toLocaleLowerCase().includes(needle)
  );
}

/**
 * The managed playlists of installed packages, filtered by the picker's
 * search. There is one playlist per installed package, so the search
 * filters locally.
 */
export function usePackagePlaylistChoices(
  enabled: boolean,
  search: string,
): {
  choices: PackagePlaylistChoice[];
  failed: boolean;
  loading: boolean;
  retry: () => void;
} {
  const query = useQuery({ ...playlistQueries.packages(), enabled });
  const needle = search.trim().toLocaleLowerCase();
  const choices: PackagePlaylistChoice[] = enabled
    ? (query.data ?? [])
        .filter((item) => matches(item, needle))
        .map((packagePlaylist) => ({ kind: "package", packagePlaylist }))
    : [];
  return {
    choices,
    failed: enabled && query.isError,
    loading: enabled && query.isLoading,
    retry: () => void query.refetch(),
  };
}

export function PackagePlaylistGroup({
  choices,
  failed,
  retry,
  confirming,
  isChosen,
  onSelect,
  onConfirm,
}: {
  choices: PackagePlaylistChoice[];
  failed: boolean;
  retry: () => void;
  confirming: boolean;
  isChosen: (choice: PackagePlaylistChoice) => boolean;
  onSelect: (choice: PackagePlaylistChoice) => void;
  onConfirm: (choice: PackagePlaylistChoice) => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  return (
    <>
      {choices.length > 0 && (
        <ItemGroup
          role="group"
          aria-labelledby="playlist-picker-packages"
          className="gap-2"
        >
          <h3
            id="playlist-picker-packages"
            className="pt-2 text-xs font-medium text-muted-foreground"
          >
            {t("picker.playlist.packagePlaylists")}
          </h3>
          {choices.map((choice) => (
            <PackagePlaylistItem
              key={`package-${choice.packagePlaylist.playlistId}`}
              choice={choice}
              active={isChosen(choice)}
              confirming={confirming}
              onSelect={onSelect}
              onConfirm={onConfirm}
            />
          ))}
        </ItemGroup>
      )}
      {failed && (
        <Alert variant="destructive">
          <AlertTitle>
            {t("picker.playlist.packagePlaylistsLoadError")}
          </AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{t("picker.playlist.retryRequest")}</span>
            <Button variant="outline" size="sm" onClick={retry}>
              {t("picker.errors.tryAgain")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

function PackagePlaylistItem({
  choice,
  active,
  confirming,
  onSelect,
  onConfirm,
}: {
  choice: PackagePlaylistChoice;
  active: boolean;
  confirming: boolean;
  onSelect: (choice: PackagePlaylistChoice) => void;
  onConfirm: (choice: PackagePlaylistChoice) => void;
}) {
  const { t } = useTranslation(["content", "common"]);
  return (
    <Item
      variant={active ? "muted" : "outline"}
      size="sm"
      render={
        <button
          type="button"
          className="w-full text-left hover:bg-muted"
          aria-pressed={active}
          disabled={confirming}
        />
      }
      onClick={() => onSelect(choice)}
      onDoubleClick={() => {
        if (!confirming) onConfirm(choice);
      }}
    >
      <ItemMedia
        variant="icon"
        className="text-muted-foreground"
        aria-hidden="true"
      >
        <Package size={17} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{choice.packagePlaylist.name}</ItemTitle>
        <Badge variant="secondary" className="w-fit">
          {t("picker.playlist.managedBadge")}
        </Badge>
        <ItemDescription className="truncate">
          {t("picker.playlist.packagePlaylistSource", {
            name: choice.packagePlaylist.packageName,
          })}
        </ItemDescription>
      </ItemContent>
      {active && (
        <ItemActions>
          <Check size={17} aria-label={t("picker.playlist.selected")} />
        </ItemActions>
      )}
    </Item>
  );
}
