// Test-only bundle entry: the production sandbox executor and resource
// grant, exposed to the security probe page as `TilecastSecurity`.
export { SandboxedWidgetExecutor } from "../../../../packages/widget-sdk/src/sandboxed-executor.ts";
export {
  createTestContext,
  fixtureResources,
} from "../../../../packages/widget-sdk/src/testing.ts";
export { previewMediaBlob } from "../../../dashboard/src/content/previewMedia.ts";
