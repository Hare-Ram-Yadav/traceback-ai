const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true
    },
    email: {
        type: String,
        required: true,
        unique: true
    },
    password: {
        type: String,
        required: true
    },
    username: { type: String, default: '', trim: true, maxlength: 30 },
    bio: { type: String, default: '', trim: true, maxlength: 300 },
    language: { type: String, enum: ['en', 'fr', 'es'], default: 'en' },
    timezone: { type: String, default: 'UTC' },
    emailNotifications: { type: Boolean, default: true },
    securityAlerts: { type: Boolean, default: true },
    productUpdates: { type: Boolean, default: false },
    role: { type: String, enum: ['user', 'claim_verifier', 'admin'], default: 'user', index: true },
    accountStatus: { type: String, enum: ['active', 'suspended'], default: 'active', index: true },
    suspendedReason: { type: String, default: '', trim: true, maxlength: 500 },
    suspendedAt: { type: Date, default: null },
    phone: { type: String, default: '', trim: true, maxlength: 30 },
    profileImage: { type: String, default: '', trim: true },
    plan: { type: String, enum: ['free', 'monthly', 'yearly'], default: 'free' },
    passwordResetTokenHash: { type: String, default: null, select: false },
    passwordResetExpires: { type: Date, default: null, select: false }
 }, { timestamps: true 
});

module.exports = mongoose.model('User', userSchema);