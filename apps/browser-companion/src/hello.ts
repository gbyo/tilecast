/**
 * The bridge runs at document_start, before the Player page's own script
 * listens, so one hello is usually lost. It repeats the hello until the page
 * answers, for a bounded time. The page answers only the first hello it
 * hears for a connection.
 */
export const HELLO_INTERVAL_MS = 250;
export const HELLO_ATTEMPTS = 80;

export function announce(
  send: () => void,
  answered: () => boolean,
  schedule: (next: () => void, delay: number) => unknown = setTimeout,
): void {
  let attempts = 0;
  const attempt = () => {
    if (answered() || attempts >= HELLO_ATTEMPTS) return;
    attempts += 1;
    send();
    schedule(attempt, HELLO_INTERVAL_MS);
  };
  attempt();
}
