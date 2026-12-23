import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  RouterProvider,
  createBrowserRouter,
  createHashRouter,
} from "react-router";
import "@tilecast/design-tokens/tokens.css";
import { App } from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { initI18n } from "./i18n";
import "./styles.css";
import "./styles/layout-fonts.css";
import "./styles/signal.css";
import "./styles/drawer-indent.css";
import "./styles/load-reveal.css";
// Page-specific refinements intentionally load after shared Signal styles.
import "./styles/screens.css";
import "./styles/data-sources.css";
import "./styles/studio-density.css";
import "./styles/overlay-accessibility.css";
import "./styles/full-page-capture.css";
import { observeVisualViewport } from "./lib/visualViewport";
import { RootErrorElement } from "./components/RootErrorElement";
import { DrawerIndentShell } from "./components/ui/drawer";
import { TooltipProvider } from "./components/ui/tooltip";

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false } },
});

// A data router is used (instead of the <BrowserRouter> component) so descendant routes can use
// navigation blocking (useBlocker) for unsaved-change protection. The whole app remains a single
// splat route rendering <App/>, which continues to resolve studioRoutes via useRoutes.
const createRouter = __PUBLIC_DEMO__ ? createHashRouter : createBrowserRouter;
const router = createRouter([
  { path: "*", element: <App />, errorElement: <RootErrorElement /> },
]);

function VisualViewportObserver() {
  useEffect(() => observeVisualViewport(window), []);
  return null;
}

function render() {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <VisualViewportObserver />
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <TooltipProvider>
            <DrawerIndentShell>
              <RouterProvider router={router} />
            </DrawerIndentShell>
          </TooltipProvider>
        </AuthProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}

// A translation chunk that fails to load leaves English in place rather than
// a blank page; i18next falls back to the bundled English strings.
void initI18n().then(render, render);
