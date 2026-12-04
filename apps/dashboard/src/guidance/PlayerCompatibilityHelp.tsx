import { Info } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "../components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "../components/ui/popover";
import { GuidanceNotice } from "./GuidanceNotice";

export type CompatibilityProfile = "browser" | "edge";

/** Player limitations are known; a compatible presentation still requires
 * the Server's checks and the actual display's hardware. */
export function PlayerCompatibilityHelp({
  profile,
  hasUnsupportedWeb = false,
}: {
  profile: CompatibilityProfile;
  hasUnsupportedWeb?: boolean;
}) {
  const { t } = useTranslation("common");
  if (profile === "browser" && hasUnsupportedWeb)
    return (
      <GuidanceNotice
        id="browserContent"
        href="https://tilecast.org/players/install-browser/#what-a-browser-player-cant-do"
        warning
      />
    );
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit max-w-full whitespace-normal"
          />
        }
      >
        <Info aria-hidden="true" /> {t("guidance.compatibility.title")}
      </PopoverTrigger>
      <PopoverContent align="start">
        <PopoverHeader>
          <PopoverTitle>{t("guidance.compatibility.title")}</PopoverTitle>
          <PopoverDescription>
            {t(
              profile === "edge"
                ? "guidance.compatibility.body"
                : "guidance.browserContent.body",
            )}
          </PopoverDescription>
        </PopoverHeader>
        <a
          className="text-sm underline underline-offset-4"
          href={
            profile === "edge"
              ? "https://tilecast.org/edge/compatibility/"
              : "https://tilecast.org/players/install-browser/#what-a-browser-player-cant-do"
          }
          target="_blank"
          rel="noreferrer"
        >
          {t("guidance.learn")}
        </a>
      </PopoverContent>
    </Popover>
  );
}
