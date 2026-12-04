import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import type {
  PlayerRelease,
  Screen,
  ScreenGroup,
  UpdateDeploymentMode,
  UpdateDeploymentPreview,
} from "../../api/types";
import { useAuth } from "../../auth/AuthProvider";
import { toast } from "../../components/ui/toast";
import { artifactIdentity, deployable, plannable } from "./model";
import { prepareUpdate } from "./prepareUpdate";
import type { TargetChoice } from "./DeployUpdateStages";

export type DeployStageKey = "release" | "targets" | "rollout";

type DeployOperation = {
  controller: AbortController;
  submitting: boolean;
};

function stageKey(stage: number): DeployStageKey {
  if (stage === 1) return "release";
  if (stage === 2) return "targets";
  return "rollout";
}

function invalidCanarySelection(
  enabled: boolean,
  size: number,
  preview?: UpdateDeploymentPreview,
) {
  return (
    enabled &&
    (!Number.isInteger(size) ||
      size < 1 ||
      size > 50 ||
      size >= (preview?.eligibleCount ?? 0) ||
      (preview?.alreadyCurrentCount ?? 0) > 0)
  );
}

function invalidMaintenanceWindow(
  mode: UpdateDeploymentMode,
  windowStart: string,
) {
  if (mode !== "maintenance_window") return false;
  const instant = Date.parse(windowStart);
  return !windowStart || !Number.isFinite(instant) || instant <= Date.now();
}

function targetsReady(
  preview: UpdateDeploymentPreview | undefined,
  fetching: boolean,
  error: boolean,
) {
  return !!preview?.targetCount && !preview.blockedCount && !fetching && !error;
}

function rolloutReady(
  releaseReady: boolean,
  targetReady: boolean,
  invalidCanary: boolean,
  invalidWindow: boolean,
  preview?: UpdateDeploymentPreview,
) {
  return (
    releaseReady &&
    targetReady &&
    !invalidCanary &&
    !invalidWindow &&
    (preview?.eligibleCount ?? 0) > 0
  );
}

export function useDeployUpdateModel({
  releases,
  screens,
  groups,
  preselected,
  initialScreenIds,
  canPrepare = false,
  onClose,
  onCreated,
}: {
  releases: PlayerRelease[];
  screens: Screen[];
  groups: ScreenGroup[];
  preselected?: string;
  initialScreenIds?: string[];
  canPrepare?: boolean;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const csrf = useAuth().status?.csrfToken ?? "";
  const client = useQueryClient();
  const quick = !!initialScreenIds?.length;
  const [stage, setStage] = useState(quick ? 3 : 1);
  const [releaseId, setReleaseId] = useState(preselected ?? "");
  const previousReleaseId = useRef(releaseId);
  const [selected, setSelected] = useState<TargetChoice[]>(() =>
    (initialScreenIds ?? []).map((id) => ({
      value: id,
      label: screens.find((screen) => screen.id === id)?.name ?? id,
      type: "screen",
    })),
  );
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState<UpdateDeploymentMode>("install_now");
  const [windowStart, setWindowStart] = useState("");
  const [canary, setCanary] = useState(false);
  const [canarySize, setCanarySize] = useState(1);
  const [phase, setPhase] = useState<"idle" | "preparing" | "submitting">(
    "idle",
  );
  const pendingOperation = useRef<DeployOperation | undefined>(undefined);
  useLayoutEffect(() => () => pendingOperation.current?.controller.abort(), []);

  const release = releases.find((item) => item.id === releaseId);
  const allowUncached =
    !!release && !deployable(release) && plannable(release, canPrepare);
  const screenIds = useMemo(
    () => screens.map((screen) => screen.id),
    [screens],
  );
  const choices = useMemo<TargetChoice[]>(
    () => [
      ...screens.map((screen) => ({
        value: screen.id,
        label: screen.name,
        type: "screen" as const,
      })),
      ...groups.map((group) => ({
        value: group.id,
        label: group.name,
        type: "group" as const,
      })),
    ],
    [screens, groups],
  );
  const selection = useMemo(
    () => ({
      releaseId,
      screenIds: selected
        .filter((item) => item.type === "screen")
        .map((item) => item.value),
      groupIds: selected
        .filter((item) => item.type === "group")
        .map((item) => item.value),
    }),
    [releaseId, selected],
  );

  const candidates = useQuery({
    queryKey: ["update-candidates", releaseId, screenIds, allowUncached],
    queryFn: () =>
      api.previewUpdateDeployment(
        {
          releaseId,
          screenIds,
          groupIds: [],
          ...(allowUncached ? { allowUncached: true } : {}),
        },
        csrf,
      ),
    enabled:
      !quick &&
      Boolean(release && plannable(release, canPrepare)) &&
      screenIds.length > 0,
    staleTime: 0,
    refetchInterval: 10_000,
  });
  const preview = useQuery({
    queryKey: ["update-preview", selection, allowUncached],
    queryFn: () =>
      api.previewUpdateDeployment(
        { ...selection, ...(allowUncached ? { allowUncached: true } : {}) },
        csrf,
      ),
    enabled:
      Boolean(release && plannable(release, canPrepare)) && selected.length > 0,
    staleTime: 0,
    refetchInterval: 5_000,
  });

  const result = preview.data;
  const candidateById = useMemo(
    () =>
      new Map(
        candidates.data?.screens.map((screen) => [screen.screenId, screen]) ??
          [],
      ),
    [candidates.data?.screens],
  );
  const blocked = useMemo(
    () =>
      result?.screens.filter((screen) => screen.outcome === "incompatible") ??
      [],
    [result?.screens],
  );
  const invalidCanary = invalidCanarySelection(canary, canarySize, result);
  const invalidWindow = invalidMaintenanceWindow(mode, windowStart);
  const releaseIsReady = Boolean(release && plannable(release, canPrepare));
  const targetsAreReady =
    (!quick || result?.targetCount === initialScreenIds?.length) &&
    targetsReady(result, preview.isFetching, preview.isError);
  const rolloutIsReady = rolloutReady(
    releaseIsReady,
    targetsAreReady,
    invalidCanary,
    invalidWindow,
    result,
  );

  const deploy = useMutation({
    mutationFn: async (operation: DeployOperation) => {
      const { controller } = operation;
      controller.signal.throwIfAborted();
      if (!release || !rolloutIsReady)
        throw new Error(t("updates.overview.planChanged"));
      if (!deployable(release)) {
        await prepareUpdate(
          client,
          release,
          csrf,
          controller.signal,
          () => new Error(t("updates.overview.prepareFailed")),
        );
        controller.signal.throwIfAborted();
        const fresh = await api.previewUpdateDeployment(selection, csrf);
        controller.signal.throwIfAborted();
        // A change during preparation must be reviewed, not silently applied.
        const reviewed = new Map(
          result?.screens.map((item) => [item.screenId, item]),
        );
        if (
          fresh.targetCount !== reviewed.size ||
          fresh.screens.some((item) => {
            const original = reviewed.get(item.screenId);
            return (
              !original ||
              original.currentVersionCode !== item.currentVersionCode ||
              (original.outcome === "already_current") !==
                (item.outcome === "already_current")
            );
          }) ||
          !fresh.eligibleCount ||
          fresh.blockedCount ||
          invalidCanarySelection(canary, canarySize, fresh) ||
          invalidMaintenanceWindow(mode, windowStart)
        ) {
          throw new Error(t("updates.overview.planChanged"));
        }
      }
      // No dismissal can race the transition from preparation to submission.
      controller.signal.throwIfAborted();
      operation.submitting = true;
      setPhase("submitting");
      return api.createUpdateDeployment(
        {
          ...selection,
          name: release
            ? `${artifactIdentity(release, t)} ${release.versionName}`
            : "",
          mode,
          canarySize: canary ? canarySize : 0,
          maintenanceWindowStart:
            mode === "maintenance_window"
              ? new Date(windowStart).toISOString()
              : undefined,
        },
        csrf,
      );
    },
    onSuccess: (created) => {
      toast.add({
        title: t("updates.panel.deployCreatedOther", {
          count: created.targetCount,
        }),
        type: "success",
      });
      void client.invalidateQueries({
        queryKey: ["player-update-recommendations"],
      });
      void client.invalidateQueries({ queryKey: ["update-deployments"] });
      onCreated(created.id);
    },
    onSettled: () => {
      pendingOperation.current = undefined;
      setPhase("idle");
    },
  });

  function startDeploy() {
    if (pendingOperation.current || !release || !rolloutIsReady) return;
    const operation = {
      controller: new AbortController(),
      submitting: deployable(release),
    };
    pendingOperation.current = operation;
    setPhase(operation.submitting ? "submitting" : "preparing");
    deploy.mutate(operation);
  }

  function dismiss() {
    const operation = pendingOperation.current;
    if (operation?.submitting) return;
    operation?.controller.abort();
    onClose();
  }

  function chooseRelease(value: string) {
    if (value === releaseId) return;
    setReleaseId(value);
    if (!quick) setSelected([]);
  }

  function goBack() {
    if (pendingOperation.current) {
      dismiss();
      return;
    }
    if (quick && stage === 1) {
      setReleaseId(previousReleaseId.current);
      setStage(3);
    } else if (stage === 1 || quick) onClose();
    else setStage((current) => current - 1);
  }

  return {
    stage,
    quick,
    preparing: phase === "preparing",
    submitting: phase === "submitting",
    dismiss,
    startDeploy,
    changeVersion: () => {
      previousReleaseId.current = releaseId;
      setStage(1);
    },
    stageKey: stageKey(stage),
    releaseId,
    release,
    choices,
    selected,
    setSelected,
    search,
    setSearch,
    mode,
    setMode,
    windowStart,
    setWindowStart,
    canary,
    setCanary,
    canarySize,
    setCanarySize,
    candidates,
    preview,
    result,
    candidateById,
    blocked,
    invalidCanary,
    invalidWindow,
    releaseReady: releaseIsReady,
    targetsReady: targetsAreReady,
    rolloutReady: rolloutIsReady,
    deploy,
    chooseRelease,
    goBack,
    continue: () => setStage((current) => (quick ? 3 : current + 1)),
  };
}
