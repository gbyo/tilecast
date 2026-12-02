import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Laptop,
  Monitor,
  Tv,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCapabilities } from "../auth/capabilities";
import { api } from "../api/client";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "../components/ui/accordion";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Badge } from "../components/ui/badge";
import { Button, buttonVariants } from "../components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "../components/ui/field";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group";
import { Progress } from "../components/ui/progress";
import { Spinner } from "../components/ui/spinner";
import { copyText } from "../lib/clipboard";
import { NativeDownloadLink } from "../native-host/NativeDownloadLink";
import { useNativeHost } from "../native-host/NativeHostProvider";
import { useNativePresentation } from "../native-presentation/presentationContext";
import { EdgeInstallInstructions } from "../screens/EdgeInstallGuidance";
import { BrowserPlayerSetup } from "../screens/browser/BrowserPlayerControls";
import { PairScreenFlow } from "./PairScreenFlow";

const devices = [
  { id: "edge", icon: Monitor },
  { id: "android", icon: Tv },
  { id: "windows", icon: Laptop },
  { id: "browser", icon: Globe },
] as const;
type Device = (typeof devices)[number]["id"];
type NativeDevice = Exclude<Device, "browser" | "edge">;
type Stage = "device" | "install" | "pair" | "browser";
const guides: Record<NativeDevice, string> = {
  android: "https://tilecast.org/players/install-android/",
  windows: "https://tilecast.org/players/install-windows/",
};

function StageTitle({ children }: { children: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <h2
      ref={heading}
      tabIndex={-1}
      className="text-xl font-semibold tracking-tight outline-none"
    >
      {children}
    </h2>
  );
}

function CopyValue({ value, label }: { value: string; label: string }) {
  const { t } = useTranslation(["screens", "common"]);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-2.5">
      <code className="min-w-0 flex-1 break-all font-mono text-xs">
        {value}
      </code>
      <Button
        size="sm"
        variant="outline"
        aria-label={label}
        onClick={() =>
          void copyText(value, {
            success: t("setup.copied"),
            failure: t("setup.copyFailed"),
          })
        }
      >
        <Copy aria-hidden="true" /> {t("setup.copy")}
      </Button>
    </div>
  );
}

function InstallerDownload({
  id,
  device,
  arch,
}: {
  id: string;
  device: NativeDevice;
  arch: "x86_64" | "aarch64";
}) {
  const { t } = useTranslation("screens");
  const host = useNativeHost();
  const presentation = useNativePresentation();
  const canExport =
    host.status === "ready" && host.capabilities.systemFileExport;
  if ((presentation || host.status !== "unavailable") && !canExport) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("setup.downloadInBrowser")}
      </p>
    );
  }
  return (
    <NativeDownloadLink
      key={id}
      href={`/api/v1/install/native/${id}`}
      filename={
        device === "android"
          ? "tilecast-player.apk"
          : `tilecast-player-windows-${arch}.msix`
      }
      variant="default"
    >
      <Download aria-hidden="true" /> {t("setup.downloadRelease")}
    </NativeDownloadLink>
  );
}

function NativeInstall({
  device,
  onBack,
  onPair,
}: {
  device: NativeDevice;
  onBack: () => void;
  onPair: () => void;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const { can } = useCapabilities();
  const presentation = useNativePresentation();
  const releaseLibrary = `/settings/player/updates?platform=${device}&view=releases`;
  const options = useQuery({
    queryKey: ["player-setup-options"],
    queryFn: api.playerSetupOptions,
    staleTime: 0,
  });
  const [arch, setArch] = useState<"x86_64" | "aarch64">("x86_64");
  const release = options.data?.releases.find(
    (item) =>
      item.playerFamily === device &&
      (device === "android" || item.architecture === arch),
  );
  const base = options.data?.serverUrl;

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <StageTitle>{t(`setup.install.${device}.title`)}</StageTitle>
        <p className="text-sm text-muted-foreground">
          {t(`setup.install.${device}.description`)}
        </p>
      </div>
      <ol className="grid gap-4">
        <li className="grid gap-2">
          <h3 className="text-sm font-medium">1. {t("setup.download")}</h3>
          {device !== "android" && (
            <RadioGroup
              value={arch}
              onValueChange={(next) =>
                setArch(next === "aarch64" ? "aarch64" : "x86_64")
              }
              aria-label={t("setup.architecture")}
              className="flex flex-wrap gap-3"
            >
              <Field orientation="horizontal" className="w-auto">
                <RadioGroupItem id="setup-x64" value="x86_64" />
                {/* i18n-ignore: standard architecture name */}
                <FieldLabel htmlFor="setup-x64">x64</FieldLabel>
              </Field>
              <Field orientation="horizontal" className="w-auto">
                <RadioGroupItem id="setup-arm64" value="aarch64" />
                {/* i18n-ignore: standard architecture name */}
                <FieldLabel htmlFor="setup-arm64">ARM64</FieldLabel>
              </Field>
            </RadioGroup>
          )}
          {options.isPending ? (
            <p
              role="status"
              className="flex items-center gap-2 text-sm text-muted-foreground"
            >
              <Spinner /> {t("setup.loadingDownloads")}
            </p>
          ) : options.isError ? (
            <Alert variant="destructive">
              <AlertDescription>
                {t("setup.loadError")}{" "}
                <Button variant="link" onClick={() => void options.refetch()}>
                  {t("common:actions.retry")}
                </Button>
              </AlertDescription>
            </Alert>
          ) : release ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-medium text-sm">
                  {t("setup.stableRelease", { version: release.versionName })}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("setup.verifiedCached")}
                </p>
              </div>
              <InstallerDownload id={release.id} device={device} arch={arch} />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("setup.noCachedRelease")}
            </p>
          )}
          {!options.isPending && !release && can("player.releases") && (
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={releaseLibrary}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ variant: "outline" })}
                onClick={(event) => {
                  if (!presentation) return;
                  event.preventDefault();
                  presentation.navigate(releaseLibrary);
                }}
              >
                {t("setup.manageDownloads")} <ExternalLink aria-hidden="true" />
              </a>
              <Button variant="ghost" onClick={() => void options.refetch()}>
                {t("common:actions.retry")}
              </Button>
            </div>
          )}
          <a
            href={guides[device]}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({
              variant: release ? "link" : "outline",
              className: "w-fit",
            })}
          >
            {t("setup.installationGuide")} <ExternalLink aria-hidden="true" />
          </a>
        </li>
        <li className="space-y-1">
          <h3 className="text-sm font-medium">2. {t("setup.installPlayer")}</h3>
          <p className="text-sm text-muted-foreground">
            {t(`setup.install.${device}.instructions`)}
          </p>
        </li>
        <li className="space-y-2">
          <h3 className="text-sm font-medium">3. {t("setup.connect")}</h3>
          <p className="text-sm text-muted-foreground">
            {t(base ? "setup.connectDescription" : "setup.connectNoAddress")}
          </p>
          {base && <CopyValue value={base} label={t("setup.copyServer")} />}
          <p className="text-sm text-muted-foreground">{t("setup.codeHint")}</p>
        </li>
      </ol>
      <InstallActions onBack={onBack} onPair={onPair} />
    </div>
  );
}

function InstallActions({
  onBack,
  onPair,
}: {
  onBack: () => void;
  onPair: () => void;
}) {
  const { t } = useTranslation("screens");
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
      <Button variant="ghost" onClick={onBack}>
        <ArrowLeft aria-hidden="true" /> {t("setup.back")}
      </Button>
      <Button onClick={onPair}>
        {t("setup.haveCode")} <ArrowRight aria-hidden="true" />
      </Button>
    </div>
  );
}

/** Edge is the dedicated-display path. Legacy is a deliberate compatibility
 * choice, not another equally prominent Linux card or automatic fallback. */
function EdgeSetup({
  onBack,
  onPair,
}: {
  onBack: () => void;
  onPair: () => void;
}) {
  const { t } = useTranslation("screens");
  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <StageTitle>{t("setup.install.edge.title")}</StageTitle>
        <p className="text-sm text-muted-foreground">
          {t("setup.install.edge.description")}
        </p>
      </div>
      <Alert>
        <AlertTitle>{t("setup.edgeNoticeTitle")}</AlertTitle>
        <AlertDescription>{t("setup.edgeNotice")}</AlertDescription>
      </Alert>
      <EdgeInstallInstructions standalone />
      <Accordion>
        <AccordionItem value="legacy">
          <AccordionTrigger>{t("setup.otherLinux")}</AccordionTrigger>
          <AccordionContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {t("setup.legacyDescription")}
            </p>
            <a
              href="https://tilecast.org/players/install-linux/"
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({
                variant: "outline",
                className: "w-fit",
              })}
            >
              {t("setup.legacyGuide")} <ExternalLink aria-hidden="true" />
            </a>
            <a
              href="https://tilecast.org/edge/migrate/"
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({
                variant: "link",
                className: "w-fit",
              })}
            >
              {t("setup.migrateGuide")} <ExternalLink aria-hidden="true" />
            </a>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
      <InstallActions onBack={onBack} onPair={onPair} />
    </div>
  );
}

function SetupProgress({ stage, device }: { stage: Stage; device?: Device }) {
  const { t } = useTranslation("screens");
  if (stage === "pair" && !device) return null;
  const step = stage === "device" ? 1 : stage === "pair" ? 3 : 2;
  const total = device === "browser" ? 2 : 3;
  const title = {
    device: "setup.deviceStep",
    install: "setup.installStep",
    pair: "pair.title",
    browser: "browser.add",
  } as const;
  return (
    <div className="space-y-2">
      <div className="flex justify-between gap-2 text-xs text-muted-foreground">
        <span>{t("setup.stage", { step, total })}</span>
        <span>{t(title[stage])}</span>
      </div>
      <Progress
        value={((step - 1) / total) * 100}
        aria-label={t("setup.stage", { step, total })}
      />
    </div>
  );
}

function DeviceSelection({
  device,
  onSelect,
  onContinue,
  onPair,
}: {
  device?: Device;
  onSelect: (device: Device) => void;
  onContinue: () => void;
  onPair: () => void;
}) {
  const { t } = useTranslation("screens");
  return (
    <>
      <div className="space-y-1">
        <StageTitle>{t("setup.chooseTitle")}</StageTitle>
        <p className="text-sm text-muted-foreground">
          {t("setup.chooseDescription")}
        </p>
      </div>
      <RadioGroup
        aria-label={t("setup.chooseTitle")}
        value={device ?? ""}
        onValueChange={(next) => {
          if (devices.some((option) => option.id === next))
            onSelect(next as Device);
        }}
      >
        <FieldGroup className="gap-2">
          {devices.map(({ id, icon: Icon }) => (
            <FieldLabel key={id} htmlFor={`setup-device-${id}`}>
              <Field orientation="horizontal" className="items-center gap-3">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-background">
                  <Icon
                    className="size-5 text-muted-foreground"
                    aria-hidden="true"
                  />
                </div>
                <FieldContent className="min-w-0">
                  <FieldTitle className="w-full flex-wrap">
                    {t(`setup.devices.${id}.name`)}
                    {id === "edge" && (
                      <Badge variant="secondary">
                        {t("setup.recommended")}
                      </Badge>
                    )}
                    {id === "browser" && (
                      <Badge variant="outline">{t("setup.experimental")}</Badge>
                    )}
                  </FieldTitle>
                  <FieldDescription>
                    {t(`setup.devices.${id}.description`)}
                  </FieldDescription>
                </FieldContent>
                <RadioGroupItem id={`setup-device-${id}`} value={id} />
              </Field>
            </FieldLabel>
          ))}
        </FieldGroup>
      </RadioGroup>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
        <Button variant="ghost" onClick={onPair}>
          {t("setup.haveCode")}
        </Button>
        <Button disabled={!device} onClick={onContinue}>
          {t("setup.continue")} <ArrowRight aria-hidden="true" />
        </Button>
      </div>
    </>
  );
}

export function AddScreenFlow({
  canManage,
  onClose,
  onOpenScreen,
}: {
  canManage: boolean;
  onClose: () => void;
  onOpenScreen: (id: string) => void;
}) {
  const { t } = useTranslation(["screens", "common"]);
  const [stage, setStage] = useState<Stage>("device");
  const [device, setDevice] = useState<Device>();
  if (!canManage)
    return (
      <PairScreenFlow
        canManage={false}
        onClose={onClose}
        onOpenScreen={onOpenScreen}
      />
    );
  const back = () => setStage("device");
  const pair = () => setStage("pair");
  const installActions = { onBack: back, onPair: pair };
  let content: React.ReactNode;
  switch (stage) {
    case "device":
      content = (
        <DeviceSelection
          device={device}
          onSelect={setDevice}
          onContinue={() =>
            setStage(device === "browser" ? "browser" : "install")
          }
          onPair={() => {
            setDevice(undefined);
            pair();
          }}
        />
      );
      break;
    case "install":
      content =
        device === "edge" ? (
          <EdgeSetup {...installActions} />
        ) : device === "android" || device === "windows" ? (
          <NativeInstall key={device} device={device} {...installActions} />
        ) : null;
      break;
    case "pair":
      content = (
        <PairScreenFlow
          canManage={canManage}
          onClose={onClose}
          onOpenScreen={onOpenScreen}
          onBack={() => setStage(device ? "install" : "device")}
        />
      );
      break;
    case "browser":
      content = (
        <>
          <StageTitle>{t("setup.devices.browser.name")}</StageTitle>
          <BrowserPlayerSetup onOpenScreen={onOpenScreen} onBack={back} />
          <Button variant="ghost" onClick={onClose}>
            {t("common:actions.close")}
          </Button>
        </>
      );
      break;
  }
  return (
    <div className="space-y-5">
      <SetupProgress stage={stage} device={device} />
      {content}
    </div>
  );
}
