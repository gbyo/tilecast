import { describe, expect, it } from "vitest";
import { authReturnTo } from "./returnTo";

describe("authReturnTo", () => {
  it("preserves OAuth approval query parameters across login", () => {
    const search =
      "?client_id=tilecast-ios&redirect_uri=tilecast-ios%3A%2F%2Foauth%2Fcallback&scope=read+write+admin&state=state-123&code_challenge=challenge-123&code_challenge_method=S256";

    expect(
      authReturnTo({
        pathname: "/oauth/approve",
        search,
        hash: "",
      }),
    ).toBe(`/oauth/approve${search}`);
  });

  it("preserves a hash when returning to an authenticated route", () => {
    expect(
      authReturnTo({
        pathname: "/screens/screen-1",
        search: "?tab=activity",
        hash: "#event-42",
      }),
    ).toBe("/screens/screen-1?tab=activity#event-42");
  });

  it.each(["/screens/setup", "/Screens/Setup/"])(
    "keeps phone setup codes out of the login return query for %s",
    (pathname) => {
      expect(
        authReturnTo({
          pathname,
          search: "",
          hash: "#v=2&r=code&k=key",
        }),
      ).toBe("/screens/setup");
    },
  );

  it("drops a plugin OAuth callback fragment so the code stays out of the login URL", () => {
    expect(
      authReturnTo({
        pathname: "/plugins/example/connections/c1",
        search: "",
        hash: "#oauth=state%3Dabc%26code%3Dsecret",
      }),
    ).toBe("/plugins/example/connections/c1");
  });
});
