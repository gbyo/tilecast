const ACCESSIBILITY_COMPONENT =
  "org.tilecast.player/org.tilecast.player.reliability.TilecastAccessibilityService";

export const fireTvAdbTarget = (address?: string) => {
  const value = address?.trim();
  if (!value) return "FIRE_TV_IP:5555";
  if (/^[^:]+:\d+$/.test(value)) return value;
  if (/^\[[^\]]+\]:\d+$/.test(value)) return value;
  if (/^\[[^\]]+\]$/.test(value)) return `${value}:5555`;
  if (value.includes(":")) return `[${value}]:5555`;
  return `${value}:5555`;
};

export const fireTvAccessibilityCommands = (address?: string) => {
  const target = fireTvAdbTarget(address);
  const enable = `adb shell 'component="${ACCESSIBILITY_COMPONENT}"; current=$(settings get secure enabled_accessibility_services); [ "$current" = "null" ] && current=""; case ":$current:" in *":$component:"*) ;; *) current="\${current:+$current:}$component" ;; esac; settings put secure enabled_accessibility_services "$current"; settings put secure accessibility_enabled 1'`;
  return {
    connect: `adb connect ${target}`,
    enable,
    combined: `adb connect ${target}
${enable}`,
  };
};

export function isFireTvScreen(
  screen:
    | { platform?: string; deviceManufacturer?: string | null }
    | null
    | undefined,
) {
  return (
    screen?.platform === "fire-tv" ||
    screen?.deviceManufacturer?.toLowerCase() === "amazon"
  );
}
