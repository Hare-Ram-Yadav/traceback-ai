document.addEventListener('DOMContentLoaded', () => {
    const timezone = document.querySelector('#timezone');
    if (timezone && !timezone.value) {
        timezone.value = 'UTC';
    }

    const profileForm = document.querySelector('#profileForm');
    if (profileForm) {
        profileForm.addEventListener('submit', (event) => {
            const current = document.querySelector('#currentPassword').value;
            const next = document.querySelector('#newPassword').value;
            if (next && !current) {
                event.preventDefault();
                alert('Enter your current password to change your password.');
                document.querySelector('#currentPassword').focus();
            }
        });
    }

    const deleteAccountBtn = document.querySelector('#deleteAccount');
    if (deleteAccountBtn) {
        deleteAccountBtn.addEventListener('click', () => {
            if (confirm('Delete your account? This action cannot be undone.')) {
                const form = document.createElement('form');
                form.method = 'POST';
                form.action = '/user/delete';
                document.body.appendChild(form);
                form.submit();
            }
        });
    }

    if (new URLSearchParams(window.location.search).has('saved')) {
        const msg = document.querySelector('#saveMessage');
        if (msg) msg.style.display = 'block';
    }
});
