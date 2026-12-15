import { completed, result } from "./database";

/**
 * Whether an operator disabled playback on this binding. It is kept for the
 * binding that received the command: a different binding starts enabled,
 * as a re-paired native Player does.
 */
const key = (slotId: string, bindingId: string) => [
  "playback-disabled",
  slotId,
  bindingId,
];

export async function loadPlaybackDisabled(
  database: IDBDatabase,
  slotId: string,
  bindingId: string,
): Promise<boolean> {
  const value = await result(
    database
      .transaction("flags")
      .objectStore("flags")
      .get(key(slotId, bindingId)),
  );
  return value === true;
}

/** Durable before it resolves: the command result is reported after it. */
export async function savePlaybackDisabled(
  database: IDBDatabase,
  slotId: string,
  bindingId: string,
  disabled: boolean,
): Promise<void> {
  const transaction = database.transaction("flags", "readwrite", {
    durability: "strict",
  });
  const done = completed(transaction);
  const store = transaction.objectStore("flags");
  if (disabled) store.put(true, key(slotId, bindingId));
  else store.delete(key(slotId, bindingId));
  await done;
}
