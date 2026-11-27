(function () {
  'use strict';
  var selector = [
    '.bot-entry-hero', '.bot-platform-section', '.bot-platform-card', '.bot-login-gate',
    '.bot-metrics > *', '.bot-platform-status-row > *', '.bot-info-card',
    '.activity-panel', '.bot-shortcuts', '.category-card', '.tool-card',
    '.platform-choice', '.info-card', '.admin-section', '.metric-card', '.platform-hub', '.setup-guide'
  ].join(',');

  function boot() {
    var pending = new Set();
    var observer = null;
    var index = 0;
    var canObserve = 'IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function reveal(node) {
      if (!node || node.classList.contains('is-visible')) return;
      node.classList.add('is-visible');
      pending.delete(node);
      if (observer) observer.unobserve(node);
    }

    function addNode(node) {
      if (node.dataset.revealBound === '1') return;
      node.dataset.revealBound = '1';
      node.classList.add('scroll-reveal');
      node.style.setProperty('--reveal-delay', (Math.min(index++ % 5, 4) * 55) + 'ms');
      if (!canObserve || !observer) { reveal(node); return; }
      pending.add(node);
      observer.observe(node);
    }

    function scan(root) {
      if (!root || (root.nodeType !== 1 && root !== document)) return;
      if (root !== document && root.matches && root.matches(selector)) addNode(root);
      if (!root.querySelectorAll) return;
      root.querySelectorAll(selector).forEach(addNode);
    }

    if (canObserve) {
      observer = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) { if (entry.isIntersecting) reveal(entry.target); });
      }, { rootMargin: '0px 0px -4% 0px', threshold: 0.01 });
    }

    scan(document);
    /* Never hide the first screen while waiting for an observer callback. */
    document.querySelectorAll('.bot-entry-hero, .category-featured').forEach(reveal);
    if (canObserve && observer) document.documentElement.classList.add('reveal-enabled');

    var mutationObserver = new MutationObserver(function (records) {
      records.forEach(function (record) {
        record.addedNodes.forEach(function (node) { scan(node); });
      });
    });
    mutationObserver.observe(document.documentElement, { childList: true, subtree: true });

    /* Fail-open safety net for older mobile browsers and unusual webviews. */
    window.setTimeout(function () {
      Array.from(pending).forEach(reveal);
    }, 1400);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
