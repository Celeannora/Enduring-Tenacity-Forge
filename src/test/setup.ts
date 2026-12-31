import "fake-indexeddb/auto";

function createStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(String(key)) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(String(key)); },
    setItem: (key, value) => { values.set(String(key), String(value)); },
  };
}

// Recent Node releases expose a global localStorage placeholder that can hide
// jsdom storage from Vitest globals. Use a deterministic in-memory Storage for tests.
for (const name of ["localStorage", "sessionStorage"] as const) {
  const storage = createStorage();
  Object.defineProperty(globalThis, name, { configurable: true, value: storage });
  Object.defineProperty(window, name, { configurable: true, value: storage });
}
