import {
  startTransition,
  useEffect,
  useMemo,
  useRef,
  useState,
  useLayoutEffect,
} from "react";
import { useLocation, useNavigate } from "react-router";
import {
  resolveActiveDestination,
  type ResolvedStudioNavigation,
} from "@/navigation/studioNavigation";
import { useNativeHost } from "./NativeHostProvider";
import {
  validateResourceContext,
  type NavigationCatalogPayload,
  type NavigationStatePayload,
  type ResourceContext,
} from "./protocol";

/**
 * browser: Studio shows its own sidebar.
 * pending: a native host may take over navigation; the sidebar stays hidden
 *   briefly so it does not flash in the app.
 * native: the host accepted the catalog and shows native navigation.
 */
export type NativeNavigationMode = "browser" | "pending" | "native";

/** The catalog snapshot a native host receives. Labels are localized. */
export function buildNavigationCatalog(
  navigation: ResolvedStudioNavigation,
): NavigationCatalogPayload {
  return {
    groups: navigation.groups.map((group) => ({
      id: group.id,
      ...(group.title ? { title: group.title } : {}),
      items: group.items.map((item) => ({
        id: item.id,
        title: item.title,
        icon: item.icon,
        mobilePlacement: item.mobilePlacement,
      })),
    })),
  };
}

/**
 * The path carries no query string: a query can hold values, such as OAuth
 * approval parameters, that the host has no reason to see.
 *
 * resource is left out while it is not known, which includes a host that
 * does not read it. null says the page definitively shows no resource. A
 * resource that would fail the host's own rules is sent as null, so it
 * never costs the host its navigation state.
 */
export function navigationState(
  navigation: ResolvedStudioNavigation,
  location: { pathname: string },
  resource?: ResourceContext | null,
): NavigationStatePayload {
  const state: NavigationStatePayload = {
    activeDestinationId:
      resolveActiveDestination(location.pathname, navigation.destinations)
        ?.id ?? null,
    path: location.pathname,
  };
  if (resource === undefined) return state;
  return {
    ...state,
    resource: validateResourceContext(location.pathname, resource),
  };
}

/**
 * Run after the browser has crossed a paint boundary.
 *
 * A React effect caused by an interaction may run before the browser paints.
 * The native app selects its tab as soon as it receives navigation/state, so
 * sending a changed route too early can let the persistent WebView show its
 * previous composited frame in the newly selected tab. Two animation frames
 * guarantee that at least one paint happened between scheduling and sending.
 */
function afterNextPaint(callback: () => void): () => void {
  if (
    typeof window.requestAnimationFrame !== "function" ||
    typeof window.cancelAnimationFrame !== "function"
  ) {
    const timeout = window.setTimeout(callback, 0);
    return () => window.clearTimeout(timeout);
  }

  let secondFrame: number | undefined;
  const firstFrame = window.requestAnimationFrame(() => {
    secondFrame = window.requestAnimationFrame(callback);
  });

  return () => {
    window.cancelAnimationFrame(firstFrame);
    if (secondFrame !== undefined) window.cancelAnimationFrame(secondFrame);
  };
}

/**
 * Publishes Studio's navigation model to a native host that negotiated the
 * nativeNavigation capability, and carries out its navigation requests with
 * React Router. The host sends only opaque destination ids; Studio resolves
 * them against the same model the browser sidebar renders, and React Router
 * (with any unsaved-changes blocker) decides whether navigation happens. The
 * host learns the outcome from the next navigation/state message.
 */
export function useNativeNavigation(
  navigation: ResolvedStudioNavigation,
  resource?: ResourceContext | null,
): NativeNavigationMode {
  const host = useNativeHost();
  const location = useLocation();
  const navigate = useNavigate();
  const [catalogReply, setCatalogReply] = useState<
    "waiting" | "accepted" | "refused"
  >("waiting");
  // Bumped to resend the catalog or the state unchanged.
  const [catalogNonce, setCatalogNonce] = useState(0);
  const [stateNonce, setStateNonce] = useState(0);
  // The first state can publish immediately. A changed route waits for a
  // paint so native selection never outruns WebKit's visible page.
  const lastPublishedState = useRef<{
    json: string;
    nonce: number;
  } | null>(null);

  const enabled =
    host.status === "ready" &&
    host.capabilities.nativeNavigation &&
    catalogReply !== "refused";
  const catalogJson = useMemo(
    () => JSON.stringify(buildNavigationCatalog(navigation)),
    [navigation],
  );
  const stateJson = JSON.stringify(
    navigationState(
      navigation,
      location,
      host.capabilities.resourceContext ? resource : undefined,
    ),
  );

  const latest = useRef({ navigation, location, navigate });

  useLayoutEffect(() => {
    latest.current = { navigation, location, navigate };
  });

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void host
      .send(
        "navigation/catalog",
        JSON.parse(catalogJson) as NavigationCatalogPayload,
      )
      .then((reply) => {
        if (current) setCatalogReply(reply?.ok ? "accepted" : "refused");
      });
    return () => {
      current = false;
    };
  }, [enabled, host, catalogJson, catalogNonce]);

  // Leaving the authenticated chrome (signing out, for example) withdraws
  // native navigation with an empty catalog.
  useEffect(() => {
    if (!enabled) return;
    return () => {
      void host.send("navigation/catalog", { groups: [] });
    };
  }, [enabled, host]);

  useEffect(() => {
    if (!enabled) {
      lastPublishedState.current = null;
      return;
    }

    const state = JSON.parse(stateJson) as NavigationStatePayload;
    const previous = lastPublishedState.current;
    const previousState = previous
      ? (JSON.parse(previous.json) as NavigationStatePayload)
      : null;
    const resourceOnly =
      host.capabilities.resourceContext &&
      previous !== null &&
      previous.nonce === stateNonce &&
      previous.json !== stateJson &&
      previousState !== null &&
      previousState.path === state.path &&
      previousState.activeDestinationId === state.activeDestinationId;
    const publish = () => {
      lastPublishedState.current = { json: stateJson, nonce: stateNonce };
      void host.send(
        "navigation/state",
        resourceOnly ? { ...state, resourceOnly: true } : state,
      );
    };

    // Initial state, resource refreshes and same-location acknowledgements
    // do not move the native tab. A changed route waits until
    // WebKit has had a chance to paint the new Studio page.
    if (previous === null || previous.json === stateJson || resourceOnly) {
      publish();
      return;
    }

    return afterNextPaint(publish);
  }, [enabled, host, stateJson, stateNonce]);

  useEffect(() => {
    if (!enabled) return;
    return host.subscribe("navigation/request", ({ destinationId }) => {
      const { navigation, location, navigate } = latest.current;
      const destination = navigation.destinations.find(
        (candidate) => candidate.id === destinationId,
      );
      if (!destination) {
        // The host's catalog is stale: send the current model again.
        setCatalogNonce((nonce) => nonce + 1);
        setStateNonce((nonce) => nonce + 1);
        return false;
      }
      const acknowledge = () =>
        // In a transition, so the acknowledgement renders together with the
        // router's own location update rather than before it.
        startTransition(() => setStateNonce((nonce) => nonce + 1));
      if (`${location.pathname}${location.search}` === destination.to) {
        acknowledge();
      } else {
        void Promise.resolve(navigate(destination.to)).finally(acknowledge);
      }
      return true;
    });
  }, [enabled, host]);

  if (host.status === "unavailable") return "browser";
  if (host.status === "negotiating") return "pending";
  if (!enabled) return "browser";
  return catalogReply === "accepted" ? "native" : "pending";
}
