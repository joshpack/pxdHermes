'use strict';
// "Allow all commands in this chat": remembers the switch per chat and picks the answer to send.
// Loaded by the page (as window.AllowAll) and by the tests (require).
(function (root) {
  const KEY = 'pxdh.allowAll.';

  // The broadest "yes" Hermes offered for this request, or null when it offered none (then ask the person).
  // Never "always": that would save a permanent rule, and this switch is only for the chat it is on.
  function autoChoice(choices) {
    const offered = Array.isArray(choices) && choices.length ? choices : ['once', 'deny'];
    for (const c of ['session', 'once']) if (offered.includes(c)) return c;
    return null;
  }

  function isOn(storage, id) {
    if (!id) return false;
    try { return storage.getItem(KEY + id) === '1'; } catch { return false; }
  }

  function setOn(storage, id, on) {
    if (!id) return;
    try { if (on) storage.setItem(KEY + id, '1'); else storage.removeItem(KEY + id); } catch { /* storage is optional */ }
  }

  const api = { KEY, autoChoice, isOn, setOn };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AllowAll = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
