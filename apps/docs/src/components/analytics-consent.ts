export const analyticsPreferenceKey = "tilecast-website-analytics";

export function analyticsAllowed(
  pathname: string,
  preference: string | null,
  country: string | null = null,
  privacySignal = false,
): boolean {
  // The Setup Advisor can contain installation information in old shared URLs.
  if (privacySignal || /^\/setup\/?$/.test(pathname)) return false;
  if (preference === "allowed") return true;
  return preference === null && country === "US";
}

export function analyticsPromptRequired(
  preference: string | null,
  country: string | null,
  privacySignal: boolean,
): boolean {
  return (
    !privacySignal &&
    preference !== "allowed" &&
    preference !== "denied" &&
    country !== "US"
  );
}

// Read only the country field from the same-origin Cloudflare diagnostic
// response. Do not retain or forward its IP address or other fields.
export function countryFromTrace(body: string): string | null {
  const matches = body.match(/^loc=[A-Z]{2}\r?$/gm);
  return matches?.length === 1 ? matches[0].slice(4, 6) : null;
}

export async function visitorCountry(): Promise<string | null> {
  try {
    const response = await fetch("/cdn-cgi/trace", {
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(1500),
    });
    if (
      !response.ok ||
      !response.headers.get("content-type")?.startsWith("text/plain")
    )
      return null;
    return countryFromTrace(await response.text());
  } catch {
    return null;
  }
}

export function readAnalyticsPreference(
  storage: Pick<Storage, "getItem">,
): string | null {
  try {
    return storage.getItem(analyticsPreferenceKey);
  } catch {
    return null;
  }
}

export function loadAnalytics(includeSessionReplay: boolean) {
  const analytics = window as Window & {
    dataLayer?: unknown[];
    clarity?: ((...args: unknown[]) => void) & { q?: unknown[][] };
  };
  const inject = (src: string) => {
    const script = document.createElement("script");
    script.async = true;
    script.src = src;
    document.head.append(script);
  };
  const layer = (analytics.dataLayer ??= []);
  function gtag(..._args: unknown[]) {
    layer.push(arguments);
  }
  gtag("consent", "default", {
    analytics_storage: "granted",
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
  });
  gtag("js", new Date());
  gtag("config", "G-77PYKT7TRJ", {
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    page_location: location.origin + location.pathname,
    page_referrer: document.referrer.split(/[?#]/, 1)[0],
  });
  inject("https://www.googletagmanager.com/gtag/js?id=G-77PYKT7TRJ");

  if (!includeSessionReplay) return;

  const queue: unknown[][] = [];
  analytics.clarity = Object.assign(
    (...args: unknown[]) => {
      queue.push(args);
    },
    { q: queue },
  );
  analytics.clarity("consentv2", {
    analytics_Storage: "granted",
    ad_Storage: "denied",
  });
  inject("https://www.clarity.ms/tag/ysr2mieho2");
}
