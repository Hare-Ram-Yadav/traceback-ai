document.addEventListener('DOMContentLoaded', () => {
    const itemImage = document.querySelector('#item-image');
    const itemImagePreview = document.querySelector('#item-image-preview');
    const itemImageError = document.querySelector('#item-image-error');
    const itemForm = document.querySelector('#report-item-form');
    const submitBtn = itemForm ? itemForm.querySelector('button[type="submit"]') : null;

    if (itemImage && itemImagePreview) {
        itemImage.addEventListener('change', () => {
            if (itemImageError) {
                itemImageError.style.display = 'none';
                itemImageError.textContent = '';
            }
            const file = itemImage.files && itemImage.files[0];
            if (!file) {
                itemImagePreview.removeAttribute('src');
                itemImagePreview.style.display = 'none';
                return;
            }
            const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
            if (!allowedTypes.includes(file.type)) {
                if (itemImageError) {
                    itemImageError.textContent = 'Please select a JPEG, PNG, or WebP image.';
                    itemImageError.style.display = 'block';
                }
                itemImage.value = '';
                itemImagePreview.removeAttribute('src');
                itemImagePreview.style.display = 'none';
                return;
            }
            if (file.size > 5 * 1024 * 1024) {
                if (itemImageError) {
                    itemImageError.textContent = 'Image must be 5 MB or smaller.';
                    itemImageError.style.display = 'block';
                }
                itemImage.value = '';
                itemImagePreview.removeAttribute('src');
                itemImagePreview.style.display = 'none';
                return;
            }
            itemImagePreview.src = URL.createObjectURL(file);
            itemImagePreview.style.display = 'block';
        });
    }

    if (itemForm && submitBtn) {
        itemForm.addEventListener('submit', () => {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Submitting & running AI matching...';
        });
    }
});
