(() => {
  const panels = [...document.querySelectorAll('[data-guide-panel]')];
  const tabs = [...document.querySelectorAll('[data-guide-tab]')];
  if (!panels.length || !tabs.length) return;

  const setPage = (panel, nextIndex) => {
    const pages = [...panel.querySelectorAll('[data-guide-page]')];
    const index = Math.max(0, Math.min(pages.length - 1, nextIndex));
    pages.forEach((page, i) => {
      const active = i === index;
      page.hidden = !active;
      page.classList.toggle('active', active);
      page.setAttribute('aria-hidden', String(!active));
    });
    const counter = panel.querySelector('[data-guide-counter]');
    const previous = panel.querySelector('[data-guide-prev]');
    const next = panel.querySelector('[data-guide-next]');
    if (counter) counter.textContent = String(index + 1).padStart(2, '0') + ' / ' + String(pages.length).padStart(2, '0');
    if (previous) previous.disabled = index === 0;
    if (next) next.disabled = index === pages.length - 1;
    panel.dataset.currentPage = String(index);
  };

  const activate = (key, focus = false) => {
    tabs.forEach(tab => {
      const active = tab.dataset.guideTab === key;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      if (active && focus) tab.focus();
    });
    panels.forEach(panel => {
      const active = panel.dataset.guidePanel === key;
      panel.hidden = !active;
      panel.classList.toggle('active', active);
      if (active) setPage(panel, 0);
    });
  };

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => activate(tab.dataset.guideTab));
    tab.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const target = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      activate(tabs[target].dataset.guideTab, true);
    });
  });

  panels.forEach(panel => {
    setPage(panel, 0);
    panel.querySelector('[data-guide-prev]')?.addEventListener('click', () => setPage(panel, Number(panel.dataset.currentPage || 0) - 1));
    panel.querySelector('[data-guide-next]')?.addEventListener('click', () => setPage(panel, Number(panel.dataset.currentPage || 0) + 1));
  });
  activate('whatsapp');
})();