import { useQuery } from "@tanstack/react-query";
import type { ConfigField } from "@tilecast/config-schema";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PlaylistPicker,
  type PlaylistPickerChoice,
} from "@/components/content-picker/PlaylistPicker";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { playlistQueries } from "@/data/playlists";

/**
 * A playlist field: one playlist of the library, chosen in the shared
 * playlist picker. The value is the playlist's ID. The Server checks the
 * playlist again when the configuration is saved.
 */
export function HostedPlaylistField({
  field,
  label,
  description,
  value,
  readOnly,
  error,
  onChange,
}: {
  field: ConfigField;
  label: string;
  description?: string;
  value: unknown;
  readOnly: boolean;
  error?: string;
  onChange: (value: string | undefined) => void;
}) {
  const { t } = useTranslation("plugins");
  const [open, setOpen] = useState(false);
  const current = typeof value === "string" ? value : "";
  const playlist = useQuery(playlistQueries.detail(current));
  const missing = current !== "" && playlist.isError;
  const id = `playlist-field-${field.key}`;
  const name = current
    ? playlist.isLoading
      ? t("hosted.playlistField.loading")
      : missing
        ? t("hosted.playlistField.missing")
        : (playlist.data?.name ?? "")
    : t("hosted.playlistField.none");
  return (
    <Field data-invalid={error || missing ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex flex-wrap items-center gap-2">
        <span
          id={id}
          className="min-w-0 flex-1 truncate text-sm"
          aria-live="polite"
        >
          {name}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={readOnly}
          onClick={() => setOpen(true)}
          aria-describedby={id}
        >
          {current
            ? t("hosted.playlistField.change")
            : t("hosted.playlistField.choose")}
        </Button>
        {current && !field.required ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={readOnly}
            onClick={() => onChange(undefined)}
          >
            {t("hosted.playlistField.clear")}
          </Button>
        ) : null}
      </div>
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      {error ? <FieldError>{error}</FieldError> : null}
      {!error && missing ? (
        <FieldError>{t("hosted.playlistField.missingHint")}</FieldError>
      ) : null}
      {open ? (
        <PlaylistPicker
          open={open}
          allowedKinds={["playlist"]}
          title={t("hosted.playlistField.pickerTitle", { label })}
          confirmLabel={t("hosted.playlistField.confirm")}
          selectedId={current}
          onConfirm={(choice: PlaylistPickerChoice) => {
            if (choice.kind !== "playlist") return;
            onChange(choice.playlist.id);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </Field>
  );
}
