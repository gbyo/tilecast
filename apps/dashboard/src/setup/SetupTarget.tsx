import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Monitor } from "lucide-react";
import type { Screen, ScreenStatus } from "../api/types";
import { Button } from "../components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "../components/ui/field";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group";
import { StatusText, type Tone } from "../settings/system/shared";
import { isSetupCandidate, type SetupTarget } from "./setupJourney";

const statusTone: Record<ScreenStatus, Tone> = {
  online: "success",
  recent: "success",
  stale: "warning",
  offline: "danger",
  disabled: "neutral",
  revoked: "danger",
  awaiting_player: "info",
};

/** A screen's name and Server status, wherever setup will act on it. */
export function SetupScreenStatus({ screen }: { screen: Screen }) {
  const { t } = useTranslation("screens");
  return (
    <span className="grid min-w-0 gap-0.5">
      <span className="font-medium [overflow-wrap:anywhere]">
        {screen.name}
      </span>
      <StatusText
        tone={statusTone[screen.status] ?? "neutral"}
        className="text-sm text-muted-foreground"
      >
        {t(`status.${screen.status}`)}
      </StatusText>
    </span>
  );
}

/** Why the recorded setup screen cannot be used, and what to do next. */
function targetProblem(target: SetupTarget) {
  switch (target.state) {
    case "missing":
      return "target.missing";
    case "revoked":
      return "target.revoked";
    case "disabled":
      return "target.disabled";
    default:
      return undefined;
  }
}

function TargetChoice({
  candidates,
  problem,
  initial,
  saving,
  onChoose,
  onCancel,
  onAdd,
}: {
  candidates: readonly Screen[];
  problem?: ReturnType<typeof targetProblem>;
  initial: string;
  saving: boolean;
  onChoose: (id: string) => void;
  onCancel?: () => void;
  onAdd?: () => void;
}) {
  const { t } = useTranslation(["setup", "common", "screens"]);
  const [selection, setSelection] = useState(initial);
  return (
    <div className="grid gap-3">
      {problem ? (
        <p role="alert" className="text-sm">
          {t(problem)}
        </p>
      ) : null}
      <RadioGroup
        aria-label={t("target.choose")}
        value={selection}
        onValueChange={(value) => setSelection(String(value))}
      >
        <FieldGroup className="gap-2">
          {candidates.map((item) => (
            <FieldLabel key={item.id} htmlFor={`setup-target-${item.id}`}>
              <Field orientation="horizontal" className="items-center gap-3">
                <Monitor
                  aria-hidden="true"
                  className="size-5 shrink-0 text-muted-foreground"
                />
                <FieldContent className="min-w-0">
                  <FieldTitle className="[overflow-wrap:anywhere]">
                    {item.name}
                  </FieldTitle>
                  <FieldDescription>
                    {t(`screens:status.${item.status}`)}
                  </FieldDescription>
                </FieldContent>
                <RadioGroupItem
                  id={`setup-target-${item.id}`}
                  value={item.id}
                />
              </Field>
            </FieldLabel>
          ))}
        </FieldGroup>
      </RadioGroup>
      <div className="flex flex-wrap justify-between gap-2">
        {onAdd ? (
          <Button variant="ghost" onClick={onAdd}>
            {t("target.addAnother")}
          </Button>
        ) : (
          <span />
        )}
        <div className="flex flex-wrap gap-2">
          {onCancel ? (
            <Button variant="outline" onClick={onCancel}>
              {t("common:actions.cancel")}
            </Button>
          ) : null}
          <Button
            disabled={!selection || saving}
            onClick={() => onChoose(selection)}
          >
            {t("target.use")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * The screen setup acts on, with a way to change it. Choosing writes the
 * setup record; nothing else changes the target.
 */
export function SetupTargetControl({
  target,
  screens,
  suggested,
  saving,
  onChoose,
  onAdd,
}: {
  target: SetupTarget;
  screens: readonly Screen[];
  suggested: boolean;
  saving: boolean;
  onChoose: (id: string) => void;
  onAdd?: () => void;
}) {
  const { t } = useTranslation("setup");
  const candidates = screens.filter(isSetupCandidate);
  const problem = targetProblem(target);
  const screen = "screen" in target ? target.screen : undefined;
  const [choosing, setChoosing] = useState(false);
  const open = choosing || (!screen && candidates.length > 1) || !!problem;
  if (open && candidates.length > 0)
    return (
      <TargetChoice
        candidates={candidates}
        problem={problem}
        initial={screen?.id ?? ""}
        saving={saving}
        onChoose={(id) => {
          onChoose(id);
          setChoosing(false);
        }}
        onCancel={choosing ? () => setChoosing(false) : undefined}
        onAdd={onAdd}
      />
    );
  if (!screen) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl bg-muted/40 p-4">
      <Monitor aria-hidden="true" className="size-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">{t("target.label")}</p>
        <SetupScreenStatus screen={screen} />
      </div>
      {candidates.length > 1 || onAdd ? (
        <Button variant="outline" size="sm" onClick={() => setChoosing(true)}>
          {t("target.change")}
        </Button>
      ) : null}
      {suggested ? (
        <p className="basis-full text-sm text-muted-foreground">
          {t("target.suggested")}
        </p>
      ) : null}
    </div>
  );
}
