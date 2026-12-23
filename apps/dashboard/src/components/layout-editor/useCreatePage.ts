import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import type { LayoutDocument } from "../../api/types";
import { useAuth } from "../../auth/AuthProvider";
import { layoutKeys } from "../../data/layouts";
import { apiErrorMessage } from "../../i18n";
import { toast } from "../ui/toast";
import { detailsPageDocument } from "./detailsPage";
import { loadRecordFields } from "./sourceRecords";
import type { TapChoice } from "./tapActions";
import { fitName } from "./touchMenuTemplate";

export type PageAction = "open_layout" | "open_record";

/** Creates a Layout with the same canvas, for an action to open. */
export function useCreatePage({
  document,
  layoutName,
  itemName,
  recordDataSourceId,
  onCreated,
}: {
  document: LayoutDocument;
  layoutName: string;
  itemName: string;
  /** The source of a details page. */
  recordDataSourceId?: string;
  onCreated: (action: PageAction, id: string, replaces: TapChoice) => void;
}) {
  const { t } = useTranslation("layouts");
  const csrf = useAuth().status?.csrfToken ?? "";
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      action,
    }: {
      action: PageAction;
      /** What the author had when they asked for the Layout. */
      replaces: TapChoice;
    }) => {
      const { canvas } = document;
      const details = action === "open_record" ? recordDataSourceId : undefined;
      // First, so a source that cannot be read leaves no empty Layout.
      const fields = details ? await loadRecordFields(details) : [];
      const created = await api.createLayout(
        {
          name: fitName(
            t(details ? "tap.detailsPageName" : "tap.newPageName", {
              layout: layoutName,
              name: itemName,
            }),
          ),
          description: "",
          orientation: canvas.orientation,
          canvasWidth: canvas.width,
          canvasHeight: canvas.height,
        },
        csrf,
      );
      return api.saveLayoutDraft(
        created.id,
        created.draftRevision,
        details
          ? detailsPageDocument(created.draft, canvas, details, fields)
          : { ...created.draft, canvas },
        csrf,
      );
    },
    onSuccess: (page, { action, replaces }) => {
      onCreated(action, page.id, replaces);
      toast.add({
        title: t("tap.pageCreated", { name: page.name }),
        type: "success",
      });
    },
    onError: (error) =>
      toast.add({
        title: t("tap.pageCreateFailed"),
        description: apiErrorMessage(error),
        type: "error",
      }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: layoutKeys.all }),
  });
}
