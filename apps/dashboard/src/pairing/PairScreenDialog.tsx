import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useParams } from "react-router";
import { useAuth } from "../auth/AuthProvider";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "../components/ui/drawer";
import { canPairScreens } from "../data/screens";
import { usePhoneLayout } from "../hooks/use-phone-layout";
import { AddScreenFlow } from "./AddScreenFlow";
import { parsePhoneSetupFragment } from "./phoneSetup";
import { PairScreenFlow } from "./PairScreenFlow";
import type { PhoneSetupProgress } from "./PhoneSetupDelivery";

/**
 * The browser host for pairing: a dialog on iPad/desktop widths and a
 * near-full-height Drawer only on phone-sized content. The flow is identical,
 * and the choice follows available width rather than device detection.
 */
export function PairScreenDialog({
  guided = false,
  phoneSetup = false,
}: {
  guided?: boolean;
  phoneSetup?: boolean;
}) {
  const { code, requestId } = useParams();
  const location = useLocation();
  const { t } = useTranslation("screens");
  const auth = useAuth();
  const navigate = useNavigate();
  const phone = usePhoneLayout();
  const close = () => void navigate("/screens", { replace: phoneSetup });
  const progress: unknown = (
    location.state as { phoneSetupProgress?: unknown } | null
  )?.phoneSetupProgress;
  const initialPhoneSetupProgress =
    progress === "sent" || progress === "check" ? progress : undefined;
  const onPhoneSetupContinue = (next: PhoneSetupProgress) => {
    // Remove the used rendezvous fragment from the current history entry.
    void navigate("/screens/pair", {
      replace: true,
      state: { phoneSetupProgress: next },
    });
  };

  const Flow = guided ? AddScreenFlow : PairScreenFlow;
  const flow = (
    <Flow
      key={phoneSetup ? location.hash : undefined}
      {...(!guided
        ? {
            initialCode: code,
            requestId,
            initialPhoneSetup: phoneSetup
              ? parsePhoneSetupFragment(location.hash)
              : undefined,
            initialPhoneSetupProgress,
            onPhoneSetupContinue: phoneSetup ? onPhoneSetupContinue : undefined,
          }
        : {})}
      canManage={canPairScreens(auth.status)}
      onClose={close}
      onOpenScreen={(screenId) => void navigate(`/screens/${screenId}`)}
    />
  );

  if (phone) {
    return (
      <Drawer
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
        showSwipeHandle
      >
        <DrawerContent className="max-h-[calc(100dvh-2rem)]">
          <DrawerHeader className="text-left">
            <DrawerTitle>
              {t(guided ? "setup.title" : "pair.title")}
            </DrawerTitle>
          </DrawerHeader>
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-4">
            {flow}
          </div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className={
          guided
            ? "max-h-[min(90dvh,56rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-xl"
            : "max-h-[min(90dvh,56rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-3xl"
        }
      >
        <DialogHeader className="pr-8">
          <DialogTitle>{t(guided ? "setup.title" : "pair.title")}</DialogTitle>
        </DialogHeader>
        {flow}
      </DialogContent>
    </Dialog>
  );
}
