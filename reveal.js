(function () {
  'use strict';

  var selector = [
    '.bot-entry-hero', '.bot-platform-section', '.bot-platform-card',
    '.bot-login-gate', '.bot-metrics > *', '.bot-platform-status-row > *',
    '.bot-info-card', '.activity-panel', '.bot-shortcuts',
    '.category-card', '.tool-card', '.platform-choice', '.info-card',
    '.admin-section', '.metric-card', '.platform-hub', '.setup-guide'
  ].join(',');

  function boot() {
    var observer = null;
    var index = 0;
    var reducedMotion = false;
    try {
      reducedMotion = !!(window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) {}

    function reveal(node) {
      if (!node || !node.classList) return;
      node.classList.add('is-visible');
      if (observer) observer.unobserve(node);
    }

    function addNode(node) {
      if (!node || node.nodeType !== 1 || node.dataset.revealBound === '1') return;
      node.dataset.revealBound = '1';
      node.classList.add('scroll-reveal');
      node.style.setProperty('--reveal-delay', (Math.min(index++ % 5, 4) * 55) + 'ms');
      /* Fail open: content remains visible even before an observer callback. */
      if (reducedMotion || !observer) {
        reveal(node);
        return;
      }
      observer.observe(node);
    }

    function scan(root) {
      if (!root) return;
      if (root.nodeType === 1 && root.matches && root.matches(selector)) addNode(root);
      if (root.querySelectorAll) root.querySelectorAll(selector).forEach(addNode);
    }

    if (!reducedMotion && 'IntersectionObserver' in window) {
      try {
        observer = new IntersectionObserver(function (entries) {
          entries.forEach(function (entry) {
            if (entry.isIntersecting) reveal(entry.target);
          });
        }, { root: null, rootMargin: '0px 0px 0px 0px', threshold: 0 });
      } catch (_) {
        observer = null;
      }
    }

    scan(document);

    /* Always reveal critical content immediately; cards must never disappear. */
    document.querySelectorAll(
      '.bot-entry-hero, .bot-platform-section, .bot-platform-card, .bot-login-gate, .category-featured'
    ).forEach(reveal);

    /* Observe future cards/content inserted by dashboard scripts. */
    if ('MutationObserver' in window) {
      var mutationObserver = new MutationObserver(function (records) {
        records.forEach(function (record) {
          record.addedNodes.forEach(function (node) {
            if (node.nodeType === 1) scan(node);
          });
        });
      });
      mutationObserver.observe(document.documentElement, { childList: true, subtree: true });
    }

    /* Safety net for older Android WebViews and blocked observers. */
    window.setTimeout(function () {
      document.querySelectorAll('.scroll-reveal').forEach(reveal);
    }, 900);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
