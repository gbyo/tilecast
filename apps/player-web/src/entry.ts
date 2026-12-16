import { takeRecoverySecret } from "./bootstrap";
import { followFaviconScheme } from "./favicon";
// This tiny entry runs before the Host imports, opens storage or boots Runtime.
let recovery = takeRecoverySecret(location, history);
followFaviconScheme(
  document.querySelector<HTMLLinkElement>('link[rel="icon"]'),
  matchMedia("(prefers-color-scheme: dark)"),
);
void import("./application").then(({ start }) => {
  let secret = recovery;
  recovery = null;
  void start(secret).catch(() => {
    const message = document.createElement("p");
    message.textContent =
      "Browser Player could not start. Check the HTTPS certificate and browser storage permissions, then reload.";
    document.body.replaceChildren(message);
  });
  secret = null;
});
