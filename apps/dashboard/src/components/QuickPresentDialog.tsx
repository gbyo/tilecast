import { useState } from "react";
import type { TFunction } from "i18next";
import { Trans, useTranslation } from "react-i18next";
import { apiErrorMessage } from "../i18n";
import type { Asset } from "../api/types";
import {
  ContentPicker,
  PlaylistPicker,
  type PlaylistPickerChoice,
} from "./content-picker";
import { Button } from "./ui/button";
import { QuickPresentOptions, useQuickPresent } from "./QuickPresentOptions";
import {
  WorkflowDialog,
  WorkflowContent,
  WorkflowDescription,
  WorkflowFooter,
  WorkflowHeader,
  WorkflowTitle,
} from "@/native-presentation/WorkflowDialog";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";
import { Alert, AlertDescription } from "./ui/alert";

type QuickPresentContentType = "playlist" | "layout" | "asset";

type QuickPresentSelection = {
  type: QuickPresentContentType;
  id: string;
  name: string;
  detail: string;
};

const contentTypes: readonly {
  value: QuickPresentContentType;
  labelKey:
    | "quickPresent.contentTypes.playlist"
    | "quickPresent.contentTypes.layout"
    | "quickPresent.contentTypes.asset";
}[] = [
  { value: "playlist", labelKey: "quickPresent.contentTypes.playlist" },
  { value: "layout", labelKey: "quickPresent.contentTypes.layout" },
  { value: "asset", labelKey: "quickPresent.contentTypes.asset" },
];

function assetDetail(asset: Asset, t: TFunction<"alerts">) {
  if (asset.type === "image") return t("quickPresent.assetTypes.image");
  if (asset.type === "video") return t("quickPresent.assetTypes.video");
  // Only the two remote-web providers keep their specific labels. Native
  // V2 Widgets (built-in or plugin-provided) share the generic Widget label.
  if (asset.widget?.provider === "youtube")
    return t("quickPresent.assetTypes.youtube");
  if (asset.widget?.provider === "website")
    return t("quickPresent.assetTypes.website");
  return t("quickPresent.assetTypes.widget");
}

export function QuickPresentDialog({
  embedded = false,
  open,
  targetType,
  targetId,
  destinationName,
  csrfToken,
  onClose,
  onSuccess,
}: {
  embedded?: boolean;
  open: boolean;
  targetType: "screen" | "group";
  targetId: string;
  destinationName: string;
  csrfToken: string;
  onClose: () => void;
  onSuccess?: () => void;
}) {
  const { t } = useTranslation(["alerts", "common"]);
  const [contentType, setContentType] =
    useState<QuickPresentContentType>("playlist");
  const [contentId, setContentId] = useState("");
  const [selectedContent, setSelectedContent] =
    useState<QuickPresentSelection>();
  const [picker, setPicker] = useState<QuickPresentContentType>();
  const [pickerOpen, setPickerOpen] = useState(false);

  const chooseContent = (selection: QuickPresentSelection) => {
    setContentType(selection.type);
    setContentId(selection.id);
    setSelectedContent(selection);
    setPickerOpen(false);
  };

  const openPicker = (type: QuickPresentContentType) => {
    setPicker(type);
    setPickerOpen(true);
  };

  const changeContentType = (type: QuickPresentContentType) => {
    setContentType(type);
    setContentId("");
    setSelectedContent(undefined);
  };
  const { present, options } = useQuickPresent({
    csrfToken,
    onStarted: () => {
      onSuccess?.();
      onClose();
    },
  });
  const selectedForType =
    selectedContent?.type === contentType ? selectedContent : undefined;
  const chooseLabel = {
    playlist: t("quickPresent.choosePlaylist"),
    layout: t("quickPresent.chooseLayout"),
    asset: t("quickPresent.chooseAsset"),
  }[contentType];
  return (
    <>
      <WorkflowDialog
        embedded={embedded}
        title={t("quickPresent.title")}
        busy={present.isPending}
        open={open && picker === undefined}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && picker === undefined && !present.isPending)
            onClose();
        }}
      >
        <WorkflowContent className="max-h-[min(90dvh,54rem)] max-w-xl overflow-y-auto">
          <WorkflowHeader>
            <WorkflowTitle>{t("quickPresent.title")}</WorkflowTitle>
            <WorkflowDescription>
              <Trans
                i18nKey="quickPresent.description"
                ns="alerts"
                values={{ name: destinationName }}
                components={{ destination: <strong /> }}
              />
            </WorkflowDescription>
          </WorkflowHeader>
          <div className="grid gap-4">
            <div className="grid gap-2 text-sm font-medium">
              <span>{t("quickPresent.contentLabel")}</span>
              <ToggleGroup
                aria-label={t("quickPresent.contentTypeAria")}
                className="grid w-full grid-cols-3 gap-1"
                value={[contentType]}
                onValueChange={(values) => {
                  const value = values[0];
                  if (
                    value === "playlist" ||
                    value === "layout" ||
                    value === "asset"
                  ) {
                    changeContentType(value);
                  }
                }}
                multiple={false}
                variant="outline"
                size="sm"
                spacing={1}
              >
                {contentTypes.map((type) => (
                  <ToggleGroupItem
                    key={type.value}
                    value={type.value}
                    className="min-w-0 whitespace-normal"
                  >
                    {t(type.labelKey)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              {selectedForType ? (
                <div className="flex min-h-10 items-center justify-between gap-3 rounded-xl border border-border bg-muted/30 px-3 py-2">
                  <span className="grid min-w-0 gap-0.5">
                    <strong className="truncate text-sm">
                      {selectedForType.name}
                    </strong>
                    <small className="truncate text-xs text-muted-foreground">
                      {selectedForType.detail}
                    </small>
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openPicker(contentType)}
                    disabled={present.isPending}
                  >
                    {t("quickPresent.change")}
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => openPicker(contentType)}
                  disabled={present.isPending}
                >
                  {chooseLabel}
                </Button>
              )}
            </div>
            <QuickPresentOptions options={options} />
            {present.error && (
              <Alert variant="destructive">
                <AlertDescription>
                  {apiErrorMessage(present.error)}
                </AlertDescription>
              </Alert>
            )}
          </div>
          <WorkflowFooter className="border-t border-border pt-4">
            <Button
              type="button"
              variant="outline"
              disabled={present.isPending}
              onClick={onClose}
            >
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={present.isPending || !contentId}
              onClick={() =>
                present.mutate({ targetType, targetId, contentType, contentId })
              }
            >
              {present.isPending
                ? t("quickPresent.showing")
                : t("quickPresent.showNow")}
            </Button>
          </WorkflowFooter>
        </WorkflowContent>
      </WorkflowDialog>
      {picker === "playlist" && (
        <PlaylistPicker
          includeManaged
          open={open && pickerOpen}
          allowedKinds={["playlist"]}
          title={t("quickPresent.playlistPicker.title")}
          description={t("quickPresent.playlistPicker.description")}
          confirmLabel={t("quickPresent.playlistPicker.confirm")}
          selectedId={contentType === "playlist" ? contentId : ""}
          onConfirm={(choice: PlaylistPickerChoice) => {
            if (choice.kind !== "playlist") return;
            chooseContent({
              type: "playlist",
              id: choice.playlist.id,
              name: choice.playlist.name,
              detail: t("quickPresent.itemCount", {
                count: choice.playlist.itemCount,
              }),
            });
          }}
          onClose={() => setPickerOpen(false)}
          onCloseComplete={() => {
            if (!pickerOpen) setPicker(undefined);
          }}
        />
      )}
      {picker === "layout" && (
        <PlaylistPicker
          open={open && pickerOpen}
          allowedKinds={["layout"]}
          title={t("quickPresent.layoutPicker.title")}
          description={t("quickPresent.layoutPicker.description")}
          confirmLabel={t("quickPresent.layoutPicker.confirm")}
          selectedId={contentType === "layout" ? contentId : ""}
          onConfirm={(choice: PlaylistPickerChoice) => {
            if (choice.kind !== "layout") return;
            chooseContent({
              type: "layout",
              id: choice.layout.id,
              name: choice.layout.name,
              detail: t("quickPresent.layoutDetail", {
                width: choice.layout.canvasWidth,
                height: choice.layout.canvasHeight,
                revision: choice.layout.publishedRevision,
              }),
            });
          }}
          onClose={() => setPickerOpen(false)}
          onCloseComplete={() => {
            if (!pickerOpen) setPicker(undefined);
          }}
        />
      )}
      {picker === "asset" && (
        <ContentPicker
          open={open && pickerOpen}
          selectionOnly
          mode="single"
          csrf={csrfToken}
          allowedTypes={
            __PUBLIC_DEMO__ ? ["image", "video"] : ["image", "video", "widget"]
          }
          selectedIds={contentType === "asset" && contentId ? [contentId] : []}
          title={t("quickPresent.assetPicker.title")}
          description={t("quickPresent.assetPicker.description")}
          confirmLabel={t("quickPresent.assetPicker.confirm")}
          onConfirm={(items) => {
            const asset = items[0];
            if (!asset) return;
            chooseContent({
              type: "asset",
              id: asset.id,
              name: asset.name,
              detail: assetDetail(asset, t),
            });
          }}
          onClose={() => setPickerOpen(false)}
          onCloseComplete={() => {
            if (!pickerOpen) setPicker(undefined);
          }}
        />
      )}
    </>
  );
}
