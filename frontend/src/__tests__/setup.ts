// jsdom does not implement scrolling APIs; install no-op polyfills so
// components that scroll the terminal or active options stay quiet in tests.
if (typeof window !== "undefined") {
  window.scrollTo = () => {};
}
if (
  typeof HTMLElement !== "undefined" &&
  typeof HTMLElement.prototype.scrollIntoView !== "function"
) {
  HTMLElement.prototype.scrollIntoView = () => {};
}

// Node 26 exposes an experimental `localStorage` that resolves to `undefined`
// without `--localstorage-file`, which breaks jsdom consumers such as
// `window.localStorage.clear()`. Install a clean in-memory fallback when the
// runtime-provided Storage is missing or unusable.

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();

  const memoryStorage: Storage = {
    get length() {
      return store.size;
    },
    key(index: number): string | null {
      if (!Number.isInteger(index) || index < 0 || index >= store.size) {
        return null;
      }
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key: string): string | null {
      const normalized = String(key);
      return store.has(normalized) ? (store.get(normalized) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      store.set(String(key), String(value));
    },
    removeItem(key: string): void {
      store.delete(String(key));
    },
    clear(): void {
      store.clear();
    },
  };

  return memoryStorage;
}

function isUsableStorage(candidate: Storage | null | undefined): boolean {
  return Boolean(candidate) && typeof candidate?.clear === "function";
}

if (typeof window !== "undefined") {
  let currentStorage: Storage | undefined;
  try {
    currentStorage = window.localStorage;
  } catch {
    currentStorage = undefined;
  }

  if (!isUsableStorage(currentStorage)) {
    const memoryStorage = createMemoryStorage();
    const descriptor = {
      configurable: true,
      writable: true,
      value: memoryStorage,
    };

    Object.defineProperty(window, "localStorage", descriptor);
    Object.defineProperty(globalThis, "localStorage", descriptor);
  }
}
