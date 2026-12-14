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
    const session: Local;
    const onChanged: { addListener(listener: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void): void };
  }

  namespace runtime {
    interface MessageSender {
      tab?: tabs.Tab;
      url?: string;
      origin?: string;
      frameId?: number;
      documentId?: string;
      id?: string;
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
      pendingUrl?: string;
      status?: string;
    }
    function get(tabId: number): Promise<Tab>;
    function sendMessage(tabId: number, message: unknown, options: { documentId: string }): Promise<unknown>;
    const onUpdated: { addListener(listener: (tabId: number, changes: { status?: string; url?: string }) => void): void };
    const onRemoved: { addListener(listener: (tabId: number) => void): void };
    const onReplaced: { addListener(listener: (addedTabId: number, removedTabId: number) => void): void };
    function query(query: {
      active?: boolean;
      currentWindow?: boolean;
    }): Promise<Tab[]>;
  }

  namespace permissions {
    function request(permissions: { origins?: string[]; permissions?: string[] }): Promise<boolean>;
    function contains(permissions: { origins?: string[]; permissions?: string[] }): Promise<boolean>;
    const onRemoved: { addListener(listener: () => void): void };
    function remove(permissions: { origins?: string[]; permissions?: string[] }): Promise<boolean>;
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
  }

  namespace tabCapture {
    function getMediaStreamId(options: { targetTabId: number }): Promise<string>;
  }

  namespace offscreen {
    function createDocument(options: { url: string; reasons: string[]; justification: string }): Promise<void>;
    function closeDocument(): Promise<void>;
  }

  namespace action {
    function setTitle(options: { title: string }): void;
  }
}
