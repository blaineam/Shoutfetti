// Links to other sites open in the person's own browser, not in this window.
(() => {
  const open = (href) => window.__TAURI_INTERNALS__?.invoke('open_external', { url: href });
  const outside = (href) => {
    try {
      const u = new URL(href, location.href);
      return /^(https?:|mailto:)$/.test(u.protocol) && u.origin !== location.origin ? u.href : null;
    } catch {
      return null;
    }
  };
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
    const href = a && outside(a.href);
    if (href) {
      e.preventDefault();
      open(href);
    }
  }, true);
  const original = window.open;
  window.open = (url, ...rest) => {
    const href = url && outside(String(url));
    if (href) { open(href); return null; }
    return original.call(window, url, ...rest);
  };
})();
