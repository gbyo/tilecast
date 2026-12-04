import { useSyncExternalStore } from "react";
import { useAuth } from "../auth/AuthProvider";

const event = "tilecast-guidance-changed";
const fallback = new Map<string, string>();

function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(event, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(event, listener);
  };
}

function read(key: string) {
  try {
    return fallback.get(key) ?? localStorage.getItem(key);
  } catch {
    return fallback.get(key);
  }
}

function preferenceKey(userId: string, id: string) {
  return `tilecast.guidance.v1.${userId}.${id}`;
}

type Subject = { id: string; subject: string };

/** Local, account-scoped convenience preferences, not server policy.
 * Keep at most one affected-set acknowledgement for each recommendation. */
export function useGuidanceDismissals(items: readonly Subject[]) {
  const userId = useAuth().status?.user?.id;
  const snapshot = useSyncExternalStore(
    subscribe,
    () =>
      JSON.stringify(
        userId
          ? items
              .filter(
                (item) => read(preferenceKey(userId, item.id)) === item.subject,
              )
              .map((item) => item.id)
          : [],
      ),
    () => "[]",
  );
  const dismissed = new Set<string>(JSON.parse(snapshot) as string[]);
  return {
    dismissed,
    dismiss: ({ id, subject }: Subject) => {
      if (!userId) return;
      const key = preferenceKey(userId, id);
      try {
        localStorage.setItem(key, subject);
        fallback.delete(key);
      } catch {
        fallback.set(key, subject);
      }
      window.dispatchEvent(new Event(event));
    },
  };
}

export function useGuidanceDismissal(id: string, subject = "v1") {
  const item = { id, subject };
  const preferences = useGuidanceDismissals([item]);
  return {
    dismissed: preferences.dismissed.has(id),
    dismiss: () => preferences.dismiss(item),
  };
}
