import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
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
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "../components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "../components/ui/item";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group";
import { Progress } from "../components/ui/progress";
import { Separator } from "../components/ui/separator";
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
    <InputGroup className="h-10">
      <InputGroupInput
        readOnly
        aria-label={t("setup.connect")}
        value={value}
        className="min-w-0 font-mono text-xs"
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          size="sm"
          aria-label={label}
          onClick={() =>
            void copyText(value, {
              success: t("setup.copied"),
              failure: t("setup.copyFailed"),
            })
          }
        >
          <Copy aria-hidden="true" /> {t("setup.copy")}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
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
      variant="outline"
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
    <div className="space-y-4">
      <div className="space-y-1">
        <StageTitle>{t(`setup.install.${device}.title`)}</StageTitle>
        <p className="text-sm text-muted-foreground">
          {t(`setup.install.${device}.description`)}
        </p>
      </div>
      <section className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium">{t("setup.download")}</h3>
          {device !== "android" && (
            <RadioGroup
              value={arch}
              onValueChange={(next) =>
                setArch(next === "aarch64" ? "aarch64" : "x86_64")
              }
              aria-label={t("setup.architecture")}
              className="flex w-auto flex-wrap gap-2"
            >
              <FieldLabel
                htmlFor="setup-x64"
                className="max-w-fit cursor-pointer"
              >
                <Field
                  orientation="horizontal"
                  className="any-pointer-coarse:min-h-11"
                >
                  <RadioGroupItem id="setup-x64" value="x86_64" />
                  {/* i18n-ignore: standard architecture name */}
                  <span>x64</span>
                </Field>
              </FieldLabel>
              <FieldLabel
                htmlFor="setup-arm64"
                className="max-w-fit cursor-pointer"
              >
                <Field
                  orientation="horizontal"
                  className="any-pointer-coarse:min-h-11"
                >
                  <RadioGroupItem id="setup-arm64" value="aarch64" />
                  {/* i18n-ignore: standard architecture name */}
                  <span>ARM64</span>
                </Field>
              </FieldLabel>
            </RadioGroup>
          )}
        </div>
        {options.isPending ? (
          <p
            role="status"
            className="flex items-center gap-2 text-sm text-muted-foreground"
          >
            <Spinner /> {t("setup.loadingDownloads")}
          </p>
        ) : release && !options.isError ? (
          <Item variant="outline" className="gap-3">
            <ItemContent className="basis-32" role="status">
              <ItemTitle>
                {t("setup.stableRelease", { version: release.versionName })}
              </ItemTitle>
              <ItemDescription className="line-clamp-none">
                {t("setup.verifiedCached")}
              </ItemDescription>
            </ItemContent>
            <ItemActions className="min-w-0 flex-wrap">
              <InstallerDownload id={release.id} device={device} arch={arch} />
            </ItemActions>
          </Item>
        ) : (
          <Alert
            variant={options.isError ? "destructive" : "default"}
            role={options.isError ? "alert" : "status"}
          >
            <AlertCircle aria-hidden="true" />
            <AlertDescription className="min-w-0">
              {t(options.isError ? "setup.loadError" : "setup.noCachedRelease")}
            </AlertDescription>
            <div className="col-start-2 flex min-w-0 flex-wrap items-center gap-1 pt-1">
              {can("player.releases") && (
                <a
                  href={releaseLibrary}
                  target="_blank"
                  rel="noreferrer"
                  className={buttonVariants({
                    variant: "outline",
                    className:
                      "h-auto min-h-8 max-w-full whitespace-normal text-start",
                  })}
                  onClick={(event) => {
                    if (!presentation) return;
                    event.preventDefault();
                    presentation.navigate(releaseLibrary);
                  }}
                >
                  {t("setup.manageDownloads")}{" "}
                  <ExternalLink aria-hidden="true" />
                </a>
              )}
              <Button
                variant="ghost"
                disabled={options.isFetching}
                onClick={() => void options.refetch()}
              >
                {options.isFetching && <Spinner aria-hidden="true" />}
                {t("common:actions.retry")}
              </Button>
            </div>
          </Alert>
        )}
      </section>
      <Separator />
      <section className="space-y-1">
        <h3 className="text-sm font-medium">{t("setup.installPlayer")}</h3>
        <p className="text-sm text-muted-foreground">
          {t(`setup.install.${device}.instructions`)}
        </p>
        <a
          href={guides[device]}
          target="_blank"
          rel="noreferrer"
          className={buttonVariants({
            variant: "link",
            className: "h-auto min-h-8 whitespace-normal px-0",
          })}
        >
          {t("setup.installationGuide")} <ExternalLink aria-hidden="true" />
        </a>
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-medium">{t("setup.connect")}</h3>
        <p className="text-sm text-muted-foreground">
          {t(base ? "setup.connectDescription" : "setup.connectNoAddress")}
        </p>
        {base && <CopyValue value={base} label={t("setup.copyServer")} />}
        <p className="text-sm text-muted-foreground">{t("setup.codeHint")}</p>
      </section>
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
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge variant="secondary">{t("setup.stage", { step, total })}</Badge>
        <span>{t(title[stage])}</span>
      </div>
      <Progress
        value={((step - 1) / total) * 100}
        aria-label={t("setup.stage", { step, total })}
        className="w-24 shrink-0"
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
    <div className="space-y-4">
      <SetupProgress stage={stage} device={device} />
      {content}
    </div>
  );
}
