document.addEventListener('DOMContentLoaded', () => {
    const tabButtons = document.querySelectorAll('#historyTabs [data-tab-target]');
    const tabPanes = document.querySelectorAll('.history-tab-pane');

    const activateTab = (targetSelector) => {
        tabButtons.forEach((btn) => {
            const active = btn.getAttribute('data-tab-target') === targetSelector;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        tabPanes.forEach((pane) => {
            const active = `#${pane.id}` === targetSelector;
            pane.classList.toggle('show', active);
            pane.classList.toggle('active', active);
            pane.style.display = active ? 'block' : 'none';
        });
    };

    tabButtons.forEach((btn) => {
        btn.addEventListener('click', () => {
            activateTab(btn.getAttribute('data-tab-target'));
        });
    });

    if (window.location.hash && document.querySelector(window.location.hash)) {
        activateTab(window.location.hash);
    }
});
