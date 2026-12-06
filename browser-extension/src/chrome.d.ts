declare namespace chrome {
  namespace storage {
    interface StorageChange {
      oldValue?: unknown;
      newValue?: unknown;
    }
    interface StorageArea {
      get(keys: string | string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
      onChanged: {
        addListener(callback: (changes: Record<string, StorageChange>) => void): void;
      };
    }
    const local: StorageArea;
    const session: StorageArea;
  }

  namespace permissions {
    interface Permissions {
      origins?: string[];
    }
    function contains(permissions: Permissions): Promise<boolean>;
    function request(permissions: Permissions): Promise<boolean>;
    const onAdded: { addListener(callback: (permissions: Permissions) => void): void };
    const onRemoved: { addListener(callback: (permissions: Permissions) => void): void };
  }

  namespace runtime {
    interface MessageSender {
      id?: string;
      tab?: tabs.Tab;
      frameId?: number;
      url?: string;
    }
    const id: string;
    function getURL(path: string): string;
    function sendMessage(message: unknown): Promise<unknown>;
    const onMessage: {
      addListener(callback: (message: unknown, sender: MessageSender) => void): void;
    };
  }

  namespace tabs {
    interface Tab {
      id?: number;
      url?: string;
      windowId: number;
      active: boolean;
    }
    interface TabChangeInfo {
      status?: string;
      url?: string;
    }
    function query(queryInfo: {
      active?: boolean;
      currentWindow?: boolean;
      url?: string | string[];
    }): Promise<Tab[]>;
    function create(properties: { url: string; active?: boolean }): Promise<Tab>;
    function update(tabId: number, properties: { active?: boolean; url?: string }): Promise<Tab | undefined>;
    function get(tabId: number): Promise<Tab>;
    function getCurrent(): Promise<Tab | undefined>;
    const onUpdated: {
      addListener(callback: (tabId: number, changeInfo: TabChangeInfo, tab: Tab) => void): void;
    };
    const onRemoved: {
      addListener(callback: (tabId: number) => void): void;
    };
  }

  namespace action {
    function setBadgeText(details: { tabId?: number; text: string }): Promise<void>;
    function setBadgeBackgroundColor(details: { tabId?: number; color: string }): Promise<void>;
    function openPopup(options?: { windowId?: number }): Promise<void>;
  }

  namespace windows {
    function update(windowId: number, info: { focused?: boolean }): Promise<unknown>;
  }

  namespace scripting {
    interface InjectionResult<T> {
      frameId: number;
      result?: T;
    }
    function executeScript<Args extends unknown[], Result>(injection: {
      target: { tabId: number; frameIds?: number[] };
      func: (...args: Args) => Result;
      args?: Args;
    }): Promise<InjectionResult<Awaited<Result>>[]>;
    interface RegisteredContentScript {
      id: string;
      matches?: string[];
      js?: string[];
      runAt?: 'document_start' | 'document_end' | 'document_idle';
      allFrames?: boolean;
      persistAcrossSessions?: boolean;
    }
    function registerContentScripts(scripts: RegisteredContentScript[]): Promise<void>;
    function getRegisteredContentScripts(filter?: {
      ids?: string[];
    }): Promise<RegisteredContentScript[]>;
    function unregisterContentScripts(filter?: { ids?: string[] }): Promise<void>;
  }

  namespace i18n {
    function getMessage(name: string, substitutions?: string | string[]): string;
  }
}
