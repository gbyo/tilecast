import { Ticket } from "lucide-react";
import { defineStudioPlugin } from "@tilecast/studio";
import { CounterPage } from "./CounterPage";
import { QueuesPage } from "./QueuesPage";

// The host generates the pages that create and edit a queue.
export default defineStudioPlugin({
  id: "now_serving",
  icon: Ticket,
  routes: [{ index: true, element: <QueuesPage /> }],
  standaloneRoutes: [
    {
      // The page staff keep open all day, without Studio around it.
      path: "/now-serving",
      gate: "install",
      topLevel: true,
      capability: "plugin.now_serving.call",
      children: [{ index: true, element: <CounterPage /> }],
    },
  ],
});
