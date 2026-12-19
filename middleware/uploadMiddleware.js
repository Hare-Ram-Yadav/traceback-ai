const multer = require('multer');
const path = require('path');
const fs = require('fs');

const uploadsDirectory = path.join(__dirname, '..', 'public', 'uploads');
fs.mkdirSync(uploadsDirectory, { recursive: true });

const MIME_EXTENSIONS = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp'
};

const storage = multer.diskStorage({
    destination: uploadsDirectory,
    filename: (req, file, callback) => {
        const ext = MIME_EXTENSIONS[file.mimetype] || '.img';
        const uniqueName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
        callback(null, uniqueName);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, callback) => {
        if (!MIME_EXTENSIONS[file.mimetype]) {
            return callback(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname));
        }
        callback(null, true);
    }
});

module.exports = { upload, uploadsDirectory };
