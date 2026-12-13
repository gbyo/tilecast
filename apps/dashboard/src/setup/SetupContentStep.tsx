import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ImageUp, LibraryBig, MonitorCheck } from "lucide-react";
import type { Screen } from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { useCapabilities } from "../auth/capabilities";
import { PlaylistPicker } from "../components/content-picker/PlaylistPicker";
import { Button } from "../components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from "../components/ui/field";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group";
import type { CompatibilityProfile } from "../guidance/PlayerCompatibilityHelp";
import { screenFleetPlatform } from "../playerPlatform";
import { screenRunsBrowserPlayer } from "../screens/commandApplicability";
import { DisplayTest } from "./DisplayTest";
import {
  SetupAssignmentError,
  SetupScopeConfirmation,
  useSetupAssignment,
} from "./SetupAssignment";
import { SetupScreenStatus } from "./SetupTarget";
import type { SetupJourney } from "./useSetupJourney";
import { UploadPublish } from "./UploadPublish";

type ContentOption = "upload" | "existing" | "test";

function compatibilityProfileFor(
  screen: Screen,
): CompatibilityProfile | undefined {
  if (screenRunsBrowserPlayer(screen)) return "browser";
  return screenFleetPlatform(screen) === "edge" ? "edge" : undefined;
}

function useContentOptions() {
  const { can } = useCapabilities();
  const assign = can("screen.assign");
  return (
    [
      assign && can("media.upload") && can("playlist.edit") ? "upload" : null,
      assign && can("playlist.read") ? "existing" : null,
      assign && can("media.upload") ? "test" : null,
    ] as const
  ).filter((option): option is ContentOption => option !== null);
}

const optionIcon = {
  upload: ImageUp,
  existing: LibraryBig,
  test: MonitorCheck,
} as const;

function ExistingContent({
  journey,
  screen,
  csrfToken,
  onAssigned,
}: {
  journey: SetupJourney;
  screen: Screen;
  csrfToken: string;
  onAssigned: () => void;
}) {
  const { t } = useTranslation(["setup", "screens", "common"]);
  const [open, setOpen] = useState(false);
  const { change, assign } = useSetupAssignment({
    screen,
    assignment: journey.assignment.data,
    csrfToken,
    onAssigned: () => {
      setOpen(false);
      onAssigned();
    },
  });
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">
        {t("content.existingBody")}
      </p>
      <SetupAssignmentError change={change} />
      <SetupScopeConfirmation change={change} screenName={screen.name} />
      {change.pending ? null : (
        <Button className="w-fit" onClick={() => setOpen(true)}>
          {t("content.chooseExisting")}
        </Button>
      )}
      <PlaylistPicker
        open={open && !change.pending}
        title={t("screens:playback.pickerTitle")}
        description={t("content.pickerDescription", { screen: screen.name })}
        compatibilityProfile={compatibilityProfileFor(screen)}
        confirmLabel={
          change.commit.isPending
            ? t("common:status.loading")
            : t("screens:playback.pickerConfirm")
        }
        confirming={change.commit.isPending}
        includeLayouts
        onConfirm={(choice) => assign({ kind: "assign", choice })}
        onConfirmPackagePlaylist={(playlist) =>
          assign({ kind: "assignPackage", playlist })
        }
        onClose={() => {
          if (!change.commit.isPending) setOpen(false);
        }}
      />
    </div>
  );
}

function ContentNeedsScreen({
  onBack,
  onContinue,
}: {
  onBack: () => void;
  onContinue: () => void;
}) {
  const { t } = useTranslation(["setup", "system"]);
  return (
    <div className="grid gap-4">
      <p>{t("content.needScreen")}</p>
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="outline" onClick={onBack}>
          {t("system:onboarding.back")}
        </Button>
        <Button variant="secondary" onClick={onContinue}>
          {t("content.skip")}
        </Button>
      </div>
    </div>
  );
}

function ContentOptions({
  options,
  selected,
  disabled,
  onSelect,
}: {
  options: readonly ContentOption[];
  selected?: ContentOption;
  disabled: boolean;
  onSelect: (option: ContentOption) => void;
}) {
  const { t } = useTranslation("setup");
  if (options.length === 0) return <p>{t("content.noPermission")}</p>;
  return (
    <RadioGroup
      aria-label={t("content.optionsLabel")}
      value={selected ?? ""}
      disabled={disabled}
      onValueChange={(value) => onSelect(value as ContentOption)}
      className="grid gap-2 sm:grid-cols-3"
    >
      {options.map((item) => {
        const Icon = optionIcon[item];
        return (
          <FieldLabel key={item} htmlFor={`setup-content-${item}`}>
            <Field orientation="horizontal" className="items-start gap-3">
              <Icon
                aria-hidden="true"
                className="mt-0.5 size-5 shrink-0 text-muted-foreground"
              />
              <FieldContent>
                <FieldTitle>{t(`content.options.${item}.title`)}</FieldTitle>
                <FieldDescription>
                  {t(`content.options.${item}.body`)}
                </FieldDescription>
              </FieldContent>
              <RadioGroupItem id={`setup-content-${item}`} value={item} />
            </Field>
          </FieldLabel>
        );
      })}
    </RadioGroup>
  );
}

function ContentPanel({
  option,
  journey,
  screen,
  csrfToken,
  onContinue,
  onBusyChange,
}: {
  option?: ContentOption;
  journey: SetupJourney;
  screen: Screen;
  csrfToken: string;
  onContinue: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  switch (option) {
    case "upload":
      return (
        <UploadPublish
          screen={screen}
          assignment={journey.assignment.data}
          csrfToken={csrfToken}
          onAssigned={onContinue}
          onBusyChange={onBusyChange}
        />
      );
    case "existing":
      return (
        <ExistingContent
          journey={journey}
          screen={screen}
          csrfToken={csrfToken}
          onAssigned={onContinue}
        />
      );
    case "test":
      return (
        <DisplayTest
          screen={screen}
          csrfToken={csrfToken}
          intent={journey.intent}
          override={journey.override}
          onStarted={onContinue}
        />
      );
    default:
      return null;
  }
}

/**
 * The content stage: upload new media, choose published content, or show a
 * temporary test image. Each choice acts only on the setup screen.
 */
export function SetupContentStep({
  journey,
  onBack,
  onContinue,
}: {
  journey: SetupJourney;
  onBack: () => void;
  onContinue: () => void;
}) {
  const { t } = useTranslation(["setup", "system"]);
  const auth = useAuth();
  const csrfToken = auth.status?.csrfToken ?? "";
  const options = useContentOptions();
  const [option, setOption] = useState<ContentOption>();
  const [busy, setBusy] = useState(false);
  const { screen, target, stages } = journey;
  const contentDone =
    stages.find((stage) => stage.id === "content")?.state === "done";
  const selected = option ?? (contentDone ? undefined : options[0]);

  if (!screen || target.state !== "ready")
    return <ContentNeedsScreen onBack={onBack} onContinue={onContinue} />;

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">{t("content.target")}</span>
        <SetupScreenStatus screen={screen} />
      </div>
      {contentDone && journey.intent ? (
        <p role="status" className="rounded-xl bg-muted/40 p-4 text-sm">
          {t("content.current", { name: journey.intent.name })}
        </p>
      ) : null}
      <ContentOptions
        options={options}
        selected={selected}
        disabled={busy}
        onSelect={setOption}
      />
      <ContentPanel
        option={selected}
        journey={journey}
        screen={screen}
        csrfToken={csrfToken}
        onContinue={onContinue}
        onBusyChange={setBusy}
      />
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="ghost" disabled={busy} onClick={onBack}>
          {t("system:onboarding.back")}
        </Button>
        <Button
          variant={contentDone ? "default" : "ghost"}
          disabled={busy}
          onClick={onContinue}
        >
          {contentDone ? t("system:onboarding.continue") : t("content.skip")}
        </Button>
      </div>
    </div>
  );
}
