// The only script on the site. Everything reads fine without it; this adds the open/close of FAQ answers and the phone menu.
(function () {
  var root = document.documentElement;
  root.classList.add('js');
  document.addEventListener('DOMContentLoaded', function () {
    var items = document.querySelectorAll('.faq-item');
    function setOpen(item, open) {
      item.classList.toggle('active', open);
      var b = item.querySelector('.faq-question');
      if (b) b.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    items.forEach(function (item) {
      var q = item.querySelector('.faq-question');
      if (!q) return;
      q.addEventListener('click', function () {
        var was = item.classList.contains('active');
        items.forEach(function (o) { setOpen(o, false); });
        setOpen(item, !was);
      });
    });
    function fromHash() {
      var id = decodeURIComponent(location.hash.slice(1));
      var t = id && document.getElementById(id);
      if (t && t.classList.contains('faq-item')) { items.forEach(function (o) { setOpen(o, false); }); setOpen(t, true); t.scrollIntoView({ block: 'center' }); }
    }
    window.addEventListener('hashchange', fromHash);
    fromHash();
    var toggle = document.querySelector('.mobile-menu-toggle');
    var links = document.querySelector('.nav-links');
    if (toggle && links) {
      toggle.setAttribute('aria-expanded', 'false');
      toggle.addEventListener('click', function () {
        var on = links.classList.toggle('active');
        toggle.textContent = on ? '✕' : '☰';
        toggle.setAttribute('aria-expanded', on ? 'true' : 'false');
      });
      links.addEventListener('click', function (e) {
        if (e.target.closest('a')) { links.classList.remove('active'); toggle.textContent = '☰'; toggle.setAttribute('aria-expanded', 'false'); }
      });
    }
  });
})();
