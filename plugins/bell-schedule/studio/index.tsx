import { Bell } from "lucide-react";
import { defineStudioPlugin } from "@tilecast/studio";
import { BellSchedulePage } from "./BellSchedulePage";
import { ScheduleEditorPage } from "./ScheduleEditorPage";

export default defineStudioPlugin({
  id: "bell_schedule",
  icon: Bell,
  routes: [
    { index: true, element: <BellSchedulePage /> },
    {
      path: "editor",
      element: <ScheduleEditorPage />,
      handle: {
        breadcrumb: "New schedule",
        breadcrumbKey: "breadcrumbs.newSchedule",
      },
    },
    {
      path: "editor/:id",
      element: <ScheduleEditorPage />,
      handle: { breadcrumb: "Schedule", breadcrumbKey: "breadcrumbs.schedule" },
    },
  ],
});
