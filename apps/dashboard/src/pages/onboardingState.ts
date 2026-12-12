import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../api/errors";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthProvider";
import { settingsKeys, settingsQueries } from "../data/settings";

/** The organization setting that records the guided setup. */
export const ONBOARDING_KEY = "onboarding.state";

export type OnboardingState = "pending" | "completed" | "dismissed";

function readState(
  values: Record<string, unknown> | undefined,
): OnboardingState | undefined {
  const value = values?.[ONBOARDING_KEY];
  return value === "pending" || value === "completed" || value === "dismissed"
    ? value
    : undefined;
}

/**
 * The guided setup state of the installation, stored as an organization
 * setting so it follows the Owner to another browser. Writes use the
 * settings revision; a conflict reloads and tries once more.
 */
export function useOnboardingState(enabled = true) {
  const { t } = useTranslation("system");
  const auth = useAuth();
  const client = useQueryClient();
  const settings = useQuery({ ...settingsQueries.organization(), enabled });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const complete = async (state: Exclude<OnboardingState, "pending">) => {
    setSaving(true);
    setError(undefined);
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const current = await api.settings();
        try {
          const updated = await api.updateSettings(
            current.revision,
            { [ONBOARDING_KEY]: state },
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
  return {
    state: readState(settings.data?.values),
    loading: settings.isPending,
    complete,
    saving,
    error,
  };
}
