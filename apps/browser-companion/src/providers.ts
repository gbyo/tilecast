import type {
  CompanionCapabilities,
  CompanionResult,
} from "@tilecast/companion-protocol";
import { captureProvider, type CaptureRecords } from "./capture";

/** The connection a describe or invoke answers. */
export interface ProviderContext {
  connectionId: string;
  tabId: number;
  origin: string;
}

/**
 * One Companion-side capability source. Providers describe versioned
 * Player capabilities and invoke typed operations for one connection.
 * Providers never see raw extension APIs; the worker calls them with
 * plain data and bounds their answers.
 */
export interface CompanionProvider {
  readonly id: string;
  describe(context: ProviderContext): CompanionCapabilities;
  invoke(
    operation: string,
    input: Record<string, unknown>,
    context: ProviderContext,
  ): Promise<CompanionResult>;
}

/** The shipped provider table: tab capture for the connected Player tab. */
export function shippedProviders(
  capture: CaptureRecords,
  saveCapture: (records: CaptureRecords) => Promise<void>,
): CompanionProvider[] {
  return [captureProvider(capture, saveCapture)];
}
