const mongoose = require('mongoose');

const claimSchema = new mongoose.Schema({
    lostItem: { type: mongoose.Schema.Types.ObjectId, ref: 'Item', required: true, index: true },
    foundItem: { type: mongoose.Schema.Types.ObjectId, ref: 'Item', required: true, index: true },
    matchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Match', default: null, index: true },
    claimant: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    finder: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    matchPercentage: { type: Number, required: true, min: 0, max: 100 },
    claimDetails: { type: String, required: true, trim: true, maxlength: 1000 },
    evidenceUrls: { type: [String], default: [] },
    status: {
        type: String,
        enum: ['pending', 'under_review', 'approved', 'rejected', 'cancelled'],
        default: 'pending',
        index: true
    },
    claimantContact: { name: String, email: String },
    finderContact: { name: String, email: String },
    finderVerified: { type: Boolean, default: false },
    finderVerifiedAt: { type: Date, default: null },
    finderNote: { type: String, trim: true, maxlength: 1000, default: '' },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    reviewNote: { type: String, trim: true, maxlength: 1000, default: '' },
    handoverConfirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    handoverConfirmedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null }
}, { timestamps: true });

claimSchema.index({ lostItem: 1, foundItem: 1, claimant: 1 }, { unique: true });
claimSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('Claim', claimSchema);
