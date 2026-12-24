import { Church } from "lucide-react";
import { defineStudioPlugin } from "@tilecast/studio";

// The host generates this plugin's lists, connection, and feed pages from its
// manifest. This module only gives the plugin its icon.
export default defineStudioPlugin({ id: "planning_center", icon: Church });
