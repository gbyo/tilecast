import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../api/errors";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthProvider";
import { settingsKeys, settingsQueries } from "../data/settings";
import { isUuid, screenChoice } from "../setup/setupJourney";

/** The organization setting that records the guided setup. */
export const ONBOARDING_KEY = "onboarding.state";
/** The screen guided setup works on, as the Owner chose it. */
export const SETUP_SCREEN_KEY = "onboarding.screen_id";
/** Whether the setup screen's first playback was reported or confirmed. */
export const FIRST_PLAYBACK_KEY = "onboarding.first_playback";

/**
 * `pending` is also the value of installations from before guided setup, so
 * it invites only a Managed Owner or the Owner who just created a Container
 * installation. `active` records that setup started on this installation.
 */
export type OnboardingState = "pending" | "active" | "completed" | "dismissed";
export type FirstPlayback = "none" | "reported" | "confirmed";

export type SetupValues = {
  [ONBOARDING_KEY]?: OnboardingState;
  [SETUP_SCREEN_KEY]?: string;
  [FIRST_PLAYBACK_KEY]?: FirstPlayback;
};

function readState(
  values: Record<string, unknown> | undefined,
): OnboardingState | undefined {
  const value = values?.[ONBOARDING_KEY];
  return value === "pending" ||
    value === "active" ||
    value === "completed" ||
    value === "dismissed"
    ? value
    : undefined;
}

function readFirstPlayback(
  values: Record<string, unknown> | undefined,
): FirstPlayback {
  const value = values?.[FIRST_PLAYBACK_KEY];
  return value === "reported" || value === "confirmed" ? value : "none";
}

/** The setup screen recorded in settings values, if it is a valid ID. */
export function setupScreenId(
  values: Record<string, unknown> | undefined,
): string | undefined {
  const value = values?.[SETUP_SCREEN_KEY];
  return isUuid(value) ? value : undefined;
}

/**
 * Values to write, or a function that derives them from the settings document
 * read for the write, so a change computed against stale settings is not sent.
 */
export type SetupChange =
  SetupValues | ((current: Record<string, unknown>) => SetupValues);

/**
 * Chooses the setup screen. The previous screen is read from the settings
 * fetched for the write, so choosing the screen that another session already
 * chose and confirmed keeps its playback result.
 */
export function chooseSetupScreen(id: string): SetupChange {
  return (current) => screenChoice(setupScreenId(current), id);
}

/**
 * The guided setup record of the installation, stored as organization
 * settings so it follows the Owner to another browser and Studio address.
 * Writes use the settings revision; a conflict reloads and tries once more.
 * This record is progress through setup. Screens, assignments and playback
 * stay authoritative in their own Server state.
 */
export function useOnboardingState(enabled = true) {
  const { t } = useTranslation("system");
  const auth = useAuth();
  const client = useQueryClient();
  const settings = useQuery({ ...settingsQueries.organization(), enabled });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const save = async (change: SetupChange) => {
    setSaving(true);
    setError(undefined);
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const current = await api.settings();
        const values =
          typeof change === "function" ? change(current.values) : change;
        try {
          const updated = await api.updateSettings(
            current.revision,
            values,
            auth.status?.csrfToken ?? "",
          );
          client.setQueryData(settingsKeys.organization, updated);
          return true;
        } catch (failure) {
          if (
            attempt === 1 ||
            !(failure instanceof ApiError) ||
            failure.code !== "settings_revision_conflict"
          )
            throw failure;
        }
      }
      return false;
    } catch {
      setError(t("onboarding.saveFailed"));
      return false;
    } finally {
      setSaving(false);
    }
  };
  const values = settings.data?.values;
  return {
    state: readState(values),
    screenId: setupScreenId(values),
    firstPlayback: readFirstPlayback(values),
    loading: settings.isPending,
    complete: (state: "completed" | "dismissed") =>
      save({ [ONBOARDING_KEY]: state }),
    save,
    saving,
    error,
  };
}

export type SetupRecord = ReturnType<typeof useOnboardingState>;
