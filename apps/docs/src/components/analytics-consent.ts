export const analyticsPreferenceKey = "tilecast-website-analytics";

export function analyticsAllowed(
  pathname: string,
  preference: string | null,
): boolean {
  // The Setup Advisor can contain installation information in old shared URLs.
  return preference === "allowed" && !/^\/setup\/?$/.test(pathname);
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

export function loadAnalytics() {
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
  gtag("js", new Date());
  gtag("config", "G-77PYKT7TRJ", {
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    page_location: location.origin + location.pathname,
    page_referrer: document.referrer.split(/[?#]/, 1)[0],
  });
  inject("https://www.googletagmanager.com/gtag/js?id=G-77PYKT7TRJ");

  const queue: unknown[][] = [];
  analytics.clarity = Object.assign(
    (...args: unknown[]) => {
      queue.push(args);
    },
    { q: queue },
  );
  inject("https://www.clarity.ms/tag/ysr2mieho2");
}
