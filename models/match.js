const mongoose = require('mongoose');

const matchSchema = new mongoose.Schema({
    lostItem: { type: mongoose.Schema.Types.ObjectId, ref: 'Item', required: true, index: true },
    foundItem: { type: mongoose.Schema.Types.ObjectId, ref: 'Item', required: true, index: true },
    similarityScore: { type: Number, required: true, min: 0, max: 100 },
    calibratedProbability: { type: Number, default: null, min: 0, max: 100 },
    componentScores: {
        category: { type: Number, default: 0 },
        text: { type: Number, default: 0 },
        color: { type: Number, default: 0 },
        brand: { type: Number, default: 0 },
        location: { type: Number, default: 0 },
        date: { type: Number, default: 0 },
        image: { type: Number, default: 0 }
    },
    reasons: [{ type: String, trim: true }],
    matchBand: { type: String, trim: true, default: 'Possible Match' },
    status: { type: String, enum: ['potential', 'confirmed', 'dismissed', 'claimed', 'rejected', 'resolved'], default: 'potential', index: true },
    feedback: { type: String, enum: ['none', 'incorrect', 'confirmed'], default: 'none' },
    feedbackReason: { type: String, trim: true, maxlength: 500, default: '' },
    feedbackBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    feedbackAt: { type: Date, default: null },
    adminNote: { type: String, trim: true, maxlength: 500, default: '' }
}, { timestamps: true });

matchSchema.index({ lostItem: 1, foundItem: 1 }, { unique: true });
matchSchema.index({ lostItem: 1, status: 1, similarityScore: -1 });

module.exports = mongoose.model('Match', matchSchema);
