/**
 * Minimal MV3 ambient surface: only what the Companion uses. A narrow
 * hand declaration beats a dependency for an extension this small, and
 * it keeps the generic chrome.* surface out of reach by construction.
 */

declare namespace chrome {
  namespace storage {
    interface Local {
      get(keys: string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string[]): Promise<void>;
    }
    const local: Local;
    /** Cleared when the browser restarts; survives worker suspension. */
    const session: Local;
  }

  namespace runtime {
    interface MessageSender {
      id?: string;
      tab?: tabs.Tab;
      url?: string;
      origin?: string;
    }
    type MessageListener = (
      message: unknown,
      sender: MessageSender,
      sendResponse: (response: unknown) => void,
    ) => boolean | void;
    const onMessage: { addListener(listener: MessageListener): void };
    const lastError: { message?: string } | undefined;
    function sendMessage(message: unknown): Promise<unknown>;
    function getManifest(): { version: string };
    function getURL(path: string): string;
    const id: string;
  }

  namespace tabs {
    interface Tab {
      id?: number;
      url?: string;
      active?: boolean;
    }
    function query(query: {
      active?: boolean;
      currentWindow?: boolean;
    }): Promise<Tab[]>;
    function sendMessage(tabId: number, message: unknown): Promise<unknown>;
    function reload(tabId: number): Promise<void>;
    const onRemoved: {
      addListener(listener: (tabId: number) => void): void;
    };
    /** Fires without the `tabs` permission; `url` is then absent. */
    const onUpdated: {
      addListener(
        listener: (tabId: number, changeInfo: { status?: string }) => void,
      ): void;
    };
  }

  namespace tabCapture {
    /** Needs a user invocation of the extension on the target tab. */
    function getMediaStreamId(options: {
      targetTabId: number;
      consumerTabId: number;
    }): Promise<string>;
  }

  namespace permissions {
    function request(permissions: { origins?: string[] }): Promise<boolean>;
    function contains(permissions: { origins?: string[] }): Promise<boolean>;
    function remove(permissions: { origins?: string[] }): Promise<boolean>;
  }

  namespace scripting {
    interface RegisteredContentScript {
      id: string;
      matches: string[];
      js?: string[];
      runAt?: "document_start";
      world?: "ISOLATED";
      allFrames?: boolean;
    }
    function registerContentScripts(
      scripts: RegisteredContentScript[],
    ): Promise<void>;
    function unregisterContentScripts(options?: {
      ids?: string[];
    }): Promise<void>;
    function getRegisteredContentScripts(options?: {
      ids?: string[];
    }): Promise<RegisteredContentScript[]>;
    function updateContentScripts(
      scripts: RegisteredContentScript[],
    ): Promise<void>;
    /** Runs an extension file once in a tab the extension has access to. */
    function executeScript(injection: {
      target: { tabId: number };
      files: string[];
    }): Promise<unknown[]>;
  }

  namespace action {
    function setTitle(options: { title: string }): void;
  }
}
