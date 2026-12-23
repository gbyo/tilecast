import { describe, expect, it } from "vitest";
import { announce, HELLO_ATTEMPTS } from "./hello";

function run(answerAfter: number | undefined) {
  const queue: (() => void)[] = [];
  let sent = 0;
  announce(
    () => (sent += 1),
    () => answerAfter !== undefined && sent >= answerAfter,
    (next) => queue.push(next),
  );
  while (queue.length > 0) queue.shift()!();
  return sent;
}

describe("announce", () => {
  it("repeats the hello until the page answers", () => {
    expect(run(3)).toBe(3);
  });

  it("gives up after a bounded number of attempts", () => {
    expect(run(undefined)).toBe(HELLO_ATTEMPTS);
  });
});
