// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { formatStudioTitle, useDocumentTitle } from "./documentTitle";

function Page({ label }: { label?: string }) {
  useDocumentTitle(formatStudioTitle(label));
  return null;
}

function EmbeddedPreview() {
  useDocumentTitle(undefined);
  return null;
}

afterEach(cleanup);

describe("Studio document title", () => {
  it("uses the page name first and falls back to the brand", () => {
    expect(formatStudioTitle("Screens")).toBe("Screens – Tilecast");
    expect(formatStudioTitle("")).toBe("Tilecast");
    expect(formatStudioTitle("   ")).toBe("Tilecast");
    expect(formatStudioTitle()).toBe("Tilecast");
  });

  it("updates on navigation and clears the old title when removed", () => {
    const { rerender, unmount } = render(<Page label="Screens" />);
    expect(document.title).toBe("Screens – Tilecast");
    rerender(<Page label="Playlists" />);
    expect(document.title).toBe("Playlists – Tilecast");
    unmount();
    expect(document.title).toBe("Tilecast");
  });

  it("does not let embedded previews overwrite the page title", () => {
    const { rerender } = render(<Page label="Lobby" />);
    rerender(
      <>
        <Page label="Lobby" />
        <EmbeddedPreview />
      </>,
    );
    expect(document.title).toBe("Lobby – Tilecast");
  });
});
