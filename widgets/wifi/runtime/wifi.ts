/**
 * Wi-Fi: a network name, its password, and a code that joins the network.
 *
 * The code carries the standard `WIFI:` text that phone cameras read. It is
 * always dark on a white card, so it scans whatever colors the author picks.
 */
import { css, html, nothing, svg, type TemplateResult } from "lit";
import { parseHexColor, type ConfigResult } from "@tilecast/widget-sdk";
import {
  boundText,
  cssProps,
  optionalBoolean,
  TilecastWidgetElement,
  parseFontId,
} from "@tilecast/widget-kit";
import { encodeQrCode, renderQrMatrix } from "../../qr-code/runtime/matrix.ts";

export const WIFI_SECURITY = ["wpa", "wep", "open"] as const;
export type WifiSecurity = (typeof WIFI_SECURITY)[number];

export interface WifiConfig {
  readonly network: string;
  readonly password: string;
  readonly security: WifiSecurity;
  readonly hidden: boolean;
  readonly heading: string;
  readonly note: string;
  readonly showPassword: boolean;
  readonly background: string | null;
  readonly foreground: string | null;
  readonly fontId: string | null;
  readonly accent: string | null;
}

export function parseWifiConfig(value: unknown): ConfigResult<WifiConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const network = raw["network"] ?? "";
  const password = raw["password"] ?? "";
  // A cut network name or password is a wrong one, so length is an error.
  if (typeof network !== "string" || network.length > 32) {
    return { ok: false, problem: "network must be at most 32 characters" };
  }
  if (typeof password !== "string" || password.length > 63) {
    return { ok: false, problem: "password must be at most 63 characters" };
  }
  const security = raw["security"] ?? "wpa";
  if (!WIFI_SECURITY.includes(security as WifiSecurity)) {
    return { ok: false, problem: "security must be wpa, wep, or open" };
  }
  const hidden = optionalBoolean(raw["hidden"], false);
  const showPassword = optionalBoolean(raw["showPassword"], true);
  if (hidden === null || showPassword === null) {
    return { ok: false, problem: "display options must be booleans" };
  }
  return {
    ok: true,
    config: {
      network,
      password,
      security: security as WifiSecurity,
      hidden,
      heading: boundText(raw["heading"] ?? "", 80),
      note: boundText(raw["note"] ?? "", 200),
      showPassword,
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
      fontId: parseFontId(raw["fontId"]),
      accent: parseHexColor(raw["accent"]),
    },
  };
}

/** `\`, `;`, `,`, `:` and `"` separate fields, so a value escapes them. */
const escapeField = (value: string) => value.replace(/[\\;,:"]/g, "\\$&");

/** The text a phone camera reads to offer the network. */
export function wifiPayload(
  config: Pick<WifiConfig, "network" | "password" | "security" | "hidden">,
): string {
  const open = config.security === "open" || config.password === "";
  return [
    `WIFI:T:${open ? "nopass" : config.security.toUpperCase()}`,
    `S:${escapeField(config.network)}`,
    ...(open ? [] : [`P:${escapeField(config.password)}`]),
    ...(config.hidden ? ["H:true"] : []),
    ";",
  ].join(";");
}

type Words = readonly [network: string, password: string, scan: string];
const WORDS: Readonly<Record<string, Words>> = {
  en: ["Network", "Password", "Scan to join"],
  es: ["Red", "Contraseña", "Escanea para conectarte"],
  fr: ["Réseau", "Mot de passe", "Scannez pour vous connecter"],
  pt: ["Rede", "Senha", "Escaneie para conectar"],
  nl: ["Netwerk", "Wachtwoord", "Scan om te verbinden"],
  ru: ["Сеть", "Пароль", "Сканируйте, чтобы подключиться"],
  zh: ["网络", "密码", "扫码连接"],
  hi: ["नेटवर्क", "पासवर्ड", "जुड़ने के लिए स्कैन करें"],
  bn: ["নেটওয়ার্ক", "পাসওয়ার্ড", "যুক্ত হতে স্ক্যান করুন"],
};

const WIFI_MARK = svg`<svg class="mark" viewBox="0 0 24 24" aria-hidden="true">
  <path d="M2.5 9.2a14 14 0 0 1 19 0M5.8 12.9a9 9 0 0 1 12.4 0M9.1 16.4a4.2 4.2 0 0 1 5.8 0" />
  <circle cx="12" cy="19.6" r="1.1" />
</svg>`;

export class TilecastWifiWidget extends TilecastWidgetElement<
  WifiConfig,
  object
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .wifi {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: min(8cqw, 10cqh);
        padding: var(--tc-gutter);
        --text: clamp(13px, min(7.2cqh, 4.2cqw), 150px);
      }
      .details {
        flex: 0 1 auto;
        display: flex;
        flex-direction: column;
        gap: calc(var(--text) * 0.62);
        min-width: 0;
      }
      .heading {
        display: flex;
        align-items: center;
        gap: 0.4em;
        font-size: calc(var(--text) * 1.28);
        font-weight: 650;
        line-height: 1.1;
        letter-spacing: calc(-0.02em * var(--tc-tracking-scale));
      }
      .mark {
        flex: none;
        width: 1.1em;
        height: 1.1em;
        color: var(--tc-color-accent);
      }
      .mark path {
        fill: none;
        stroke: currentColor;
        stroke-width: 2.4;
        stroke-linecap: round;
      }
      .mark circle {
        fill: currentColor;
      }
      .label {
        margin-bottom: 0.25em;
        font-size: calc(var(--text) * 0.44);
        font-weight: 600;
        line-height: 1.2;
        letter-spacing: calc(0.08em * var(--tc-tracking-scale));
        text-transform: uppercase;
        color: var(--tc-color-fg-muted);
      }
      .value {
        font-size: calc(var(--text) * var(--scale, 1));
        font-weight: 600;
        line-height: 1.15;
        /* Letters apart, so a password can be copied from across a room. */
        letter-spacing: calc(0.03em * var(--tc-tracking-scale));
        overflow-wrap: anywhere;
      }
      /* A space is part of a name or a password. */
      .value span {
        white-space: pre-wrap;
      }
      .note {
        max-width: 26em;
        font-size: calc(var(--text) * 0.5);
        line-height: 1.35;
        color: var(--tc-color-fg-muted);
      }
      .scan {
        flex: none;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: calc(var(--text) * 0.35);
        --side: min(66cqh, 40cqw);
      }
      .card {
        width: var(--side);
        height: var(--side);
        overflow: hidden;
        border-radius: calc(var(--side) * 0.05);
        --tc-color-bg: #ffffff;
        --tc-color-fg: #101418;
        background: #ffffff;
      }
      .code {
        display: block;
        width: 100%;
        height: 100%;
      }
      .hint {
        font-size: calc(var(--text) * 0.5);
        font-weight: 500;
        line-height: 1.2;
        text-align: center;
        color: var(--tc-color-fg-muted);
      }

      /* Tall boxes: the code under the details. */
      @container tc-widget (aspect-ratio < 1) {
        .wifi {
          flex-direction: column;
          gap: min(6cqh, 10cqw);
          --text: clamp(13px, min(4cqh, 7.4cqw), 150px);
        }
        .details {
          align-items: center;
          text-align: center;
        }
        .scan {
          --side: min(44cqh, 74cqw);
        }
      }

      /* Strips: one line. */
      @container tc-widget (aspect-ratio > 3) {
        .wifi {
          justify-content: space-between;
          --text: clamp(13px, min(22cqh, 2.6cqw), 110px);
        }
        .details {
          flex: 1;
          flex-direction: row;
          align-items: center;
          gap: 5cqw;
        }
        .scan {
          --side: 84cqh;
        }
        .hint,
        .note {
          display: none;
        }
      }

      /* Small zones: no room for the extra lines. */
      @container tc-widget (max-height: 300px) {
        .hint,
        .note {
          display: none;
        }
      }
      @container tc-widget (max-height: 150px) or (max-width: 260px) {
        .wifi {
          flex-direction: column;
        }
        .details {
          display: none;
        }
        .scan {
          --side: min(90cqh, 90cqw);
        }
      }
    `,
  ];

  protected override themeOverrides(config: WifiConfig) {
    return {
      background: config.background,
      foreground: config.foreground,
      accent: config.accent,
    };
  }

  private renderValue(label: string, value: string): TemplateResult {
    // A long value steps down instead of breaking over several lines.
    const scale = Math.min(1, Math.max(0.5, 16 / Array.from(value).length));
    return html`<div>
      <div class="label">${label}</div>
      <div class="value" style=${cssProps({ "--scale": scale.toFixed(3) })}>
        <span>${value}</span>
      </div>
    </div>`;
  }

  protected override renderContent(): TemplateResult {
    const { config } = this;
    const language = this.context.locale.toLowerCase().split(/[-_]/u, 1)[0]!;
    const [network, password, scan] = WORDS[language] ?? WORDS["en"]!;
    const matrix = encodeQrCode(wifiPayload(config));
    const secured = config.security !== "open" && config.password !== "";
    return html`<div class="wifi">
      <div class="details">
        <div class="heading">
          ${WIFI_MARK}<span>${config.heading || "Wi-Fi"}</span>
        </div>
        ${this.renderValue(network, config.network)}
        ${
          secured && config.showPassword
            ? this.renderValue(password, config.password)
            : nothing
        }
        ${config.note ? html`<div class="note">${config.note}</div>` : nothing}
      </div>
      ${
        matrix
          ? html`<div class="scan">
              <div class="card">
                ${renderQrMatrix(matrix, `${scan}: ${config.network}`)}
              </div>
              <div class="hint">${scan}</div>
            </div>`
          : nothing
      }
    </div>`;
  }
}
