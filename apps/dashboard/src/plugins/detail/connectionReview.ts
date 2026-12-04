import type { useTranslation } from "react-i18next";
import type { PluginConnectionReview } from "../../api/types";
import { formatBytes } from "../../lib/formatBytes";

const DEFAULT_RESPONSE = 1 << 20;
const DEFAULT_TIMEOUT = 10;

/** The security facts of one declared connection, as review lines. */
export function connectionReviewLines(
  connection: PluginConnectionReview,
  t: ReturnType<typeof useTranslation<"plugins">>["t"],
  locale: string,
): { security: string[]; limits: string[] } {
  const security = [
    connection.operatorOrigin
      ? t("hosted.connections.review.operatorOrigin")
      : t("hosted.connections.review.fixedOrigins", {
          origins: connection.origins.join(", "),
        }),
  ];
  if (connection.privateNetwork)
    security.push(t("hosted.connections.review.privateNetwork"));
  if (connection.plainHttp)
    security.push(t("hosted.connections.review.plainHttp"));
  if (connection.plaintextSecret)
    security.push(t("hosted.connections.review.plaintextSecret"));
  const oauth = connection.oauth;
  if (oauth) {
    security.push(
      t("hosted.connections.review.oauthAuthorization", {
        endpoint: oauth.authorizationEndpoint,
      }),
      t("hosted.connections.review.oauthToken", {
        endpoint: oauth.tokenEndpoint,
      }),
      t("hosted.connections.review.oauthScopes", {
        scopes: oauth.scopes.join(" "),
      }),
    );
    if (oauth.revocationEndpoint)
      security.push(
        t("hosted.connections.review.oauthRevocation", {
          endpoint: oauth.revocationEndpoint,
        }),
      );
  }
  const limits: string[] = [];
  if (connection.maxResponseBytes > DEFAULT_RESPONSE)
    limits.push(
      t("hosted.connections.review.response", {
        size: formatBytes(connection.maxResponseBytes, locale),
      }),
    );
  if (connection.timeoutSeconds > DEFAULT_TIMEOUT)
    limits.push(
      t("hosted.connections.review.timeout", {
        seconds: connection.timeoutSeconds,
      }),
    );
  return { security, limits };
}
