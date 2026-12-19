document.addEventListener('DOMContentLoaded', () => {
    const runMatchForm = document.querySelector('#run-matching-form');
    if (runMatchForm) {
        runMatchForm.addEventListener('submit', () => {
            const btn = runMatchForm.querySelector('button[type="submit"]');
            if (btn) {
                btn.disabled = true;
                btn.textContent = 'Running MatchingAI...';
            }
        });
    }

    document.querySelectorAll('.claim-request-form').forEach((form) => {
        form.addEventListener('submit', () => {
            const btn = form.querySelector('button[type="submit"]');
            if (btn) {
                btn.disabled = true;
                btn.textContent = 'Submitting claim...';
            }
        });
    });
});
