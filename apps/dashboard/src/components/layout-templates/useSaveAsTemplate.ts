import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { api } from "../../api/client";
import { useAuth } from "../../auth/AuthProvider";
import { layoutKeys } from "../../data/layouts";
import { apiErrorMessage } from "../../i18n";
import { toast } from "../ui/toast";

/** Copies the saved draft of a Layout to the organization's templates. */
export function useSaveAsTemplate() {
  const { t } = useTranslation("layouts");
  const auth = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      api.duplicateLayout(id, auth.status?.csrfToken ?? "", {
        name,
        template: true,
      }),
    onSuccess: () => {
      toast.add({
        title: t("templates.toastSaved"),
        description: t("templates.toastSavedHint"),
        type: "success",
        actionProps: {
          children: t("templates.browse"),
          onClick: () => void navigate("/layouts/templates"),
        },
      });
      void queryClient.invalidateQueries({ queryKey: layoutKeys.templates });
    },
    onError: (error) =>
      toast.add({
        title: t("templates.saveFailed"),
        description: apiErrorMessage(error),
        type: "error",
      }),
  });
}
