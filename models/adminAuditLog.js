const mongoose = require('mongoose');

const adminAuditLogSchema = new mongoose.Schema({
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    action: { type: String, required: true, trim: true, maxlength: 120 },
    targetType: { type: String, enum: ['user', 'item', 'match', 'claim', 'moderation', 'system'], required: true },
    targetId: { type: mongoose.Schema.Types.ObjectId, default: null },
    details: { type: String, trim: true, maxlength: 1000, default: '' }
}, { timestamps: { createdAt: true, updatedAt: false } });

adminAuditLogSchema.index({ createdAt: -1 });

module.exports = mongoose.model('AdminAuditLog', adminAuditLogSchema);
