// A minimal public SillyTavern host boundary, not mocked application internals.
export function installHost(stored) {
  const events = new EventTarget();
  const context = {
    name1: 'User', name2: 'Story', chat: [], chatMetadata: {},
    extensionSettings: stored ? { baibai_image: stored } : {},
    eventSource: { on() {}, off() {} }, eventTypes: {},
    getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-Test-Host': 'offline' }),
    substituteParams: text => text === '{{persona}}' ? '' : text,
    saveSettingsDebounced() {},
  };
  globalThis.window = {
    SillyTavern: { getContext: () => context },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  };
  return context;
}

// Refuse all network destinations except our randomly bound loopback server.
export function loopbackFetch(origin) {
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const value = typeof input === 'string' && input.startsWith('/') ? origin + input : input;
    const url = new URL(value instanceof Request ? value.url : value);
    if (url.origin !== origin) throw new Error(`Offline test blocked non-fixture fetch: ${url.origin}`);
    return original(value, init);
  };
  return () => { globalThis.fetch = original; };
}
