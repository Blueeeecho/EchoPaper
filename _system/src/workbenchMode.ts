// Keep the host integration scoped to this document. It must never change
// global preferences or disable the assistant in a separate standalone tab.
export const pluginMode = typeof document !== 'undefined' && (
  document.querySelector?.('meta[name="echopaper-harness"]')?.getAttribute('content') === 'external'
  || new URLSearchParams(document.location?.search).get('plugin') === '1'
);
