document.getElementById('login-form').addEventListener('submit', async (event) => {
	event.preventDefault();
	const form = event.currentTarget;
	const response = await fetch(form.action, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			email: document.getElementById('email').value,
			password: document.getElementById('password').value
		})
	});

	if (response.ok) {
		window.location.href = '/dashboard';
		return;
	}

	window.location.href = '/login';
});
