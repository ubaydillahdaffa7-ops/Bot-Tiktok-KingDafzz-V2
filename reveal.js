(function () {
  'use strict';
  var sectionSelector = [
    '.hero', '.signal-strip > *', '.section-head', '.category-card', '.tool-card',
    '.tool-heading', '.workspace', '.preview', '.result', '.related',
    '.bot-entry-hero', '.bot-entry-aside', '.bot-platform-card', '.bot-login-gate',
    '.bot-metrics > *', '.bot-platform-status-row > *', '.bot-info-card',
    '.activity-panel', '.activity-item', '.bot-shortcuts',
    '.admin-heading', '.metric-card', '.platform-hub', '.platform-choice',
    '.admin-section', '.info-card', '.setup-guide', '.risk-item',
    '.admin-info-card', '.control', '.category-row', '.whatsapp-pair-result'
  ].join(',');
  var textSelector = [
    '.eyebrow', 'h1', 'h2', 'h3', '.intro', '.bot-entry-intro', '.bot-intro',
    '.muted', '.hint', '.section-subtitle', '.section-note', '.signal-cell > *',
    '.category-card strong', '.category-card p', '.tool-card strong', '.tool-card p',
    '.tool-heading > *', '.bot-entry-aside > *', '.bot-platform-card > *',
    '.bot-section-heading > *', '.bot-platform-id', '.bot-platform-link',
    '.platform-choice-copy > *', '.platform-choice-arrow', '.metric-label',
    '.metric-card > *', '.info-card > *', '.risk-copy > *', '.risk-dialog-head > *',
    '.setup-guide > *', '.admin-info-card > *', '.control-label', '.check-row',
    '.form-section-head > *', '.toggle-line > *', '.activity-message', '.activity-time',
    '.category-row > *', '.workspace-topline > *', '.footer-main > *', '.footer-bottom > *'
  ].join(',');

  function boot() {
    var sectionSeen = new WeakSet();
    var textSeen = new WeakSet();
    var canObserve = 'IntersectionObserver' in window;
    var sectionObserver = canObserve ? new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        sectionObserver.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -5% 0px', threshold: 0.08 }) : null;
    var textObserver = canObserve ? new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        textObserver.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -3% 0px', threshold: 0.12 }) : null;

    function add(node, seen, observer, className, index, step) {
      if (seen.has(node)) return;
      seen.add(node);
      node.classList.add(className);
      node.style.setProperty('--reveal-delay', (Math.min(index % 6, 5) * step) + 'ms');
      if (observer) observer.observe(node);
      else node.classList.add('is-visible');
    }

    function collect(root, selector) {
      var nodes = [];
      if (root !== document && root.matches && root.matches(selector)) nodes.push(root);
      if (root.querySelectorAll) {
        var found = root.querySelectorAll(selector);
        for (var i = 0; i < found.length; i++) nodes.push(found[i]);
      }
      return nodes;
    }

    function scan(root) {
      if (!root || (root.nodeType !== 1 && root !== document)) return;
      collect(root, sectionSelector).forEach(function (node, index) {
        add(node, sectionSeen, sectionObserver, 'scroll-reveal', index, 55);
      });
      collect(root, textSelector).forEach(function (node, index) {
        add(node, textSeen, textObserver, 'text-reveal', index, 38);
      });
    }

    scan(document);
    if (window.MutationObserver && document.documentElement) {
      var mutationObserver = new MutationObserver(function (records) {
        records.forEach(function (record) {
          record.addedNodes.forEach(function (node) { scan(node); });
        });
      });
      mutationObserver.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
