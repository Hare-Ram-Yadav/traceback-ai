const mongoose = require('mongoose');

const moderationReportSchema = new mongoose.Schema({
    reportedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    targetType: { type: String, enum: ['item', 'match', 'claim', 'user'], required: true, index: true },
    targetId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    reason: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, trim: true, maxlength: 1000, default: '' },
    moderationStatus: { type: String, enum: ['open', 'under_review', 'resolved', 'dismissed'], default: 'open', index: true },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    resolutionNote: { type: String, trim: true, maxlength: 1000, default: '' }
}, { timestamps: true });

moderationReportSchema.index({ moderationStatus: 1, createdAt: -1 });

module.exports = mongoose.model('ModerationReport', moderationReportSchema);
