const mongoose = require('mongoose');

const itemHistorySchema = new mongoose.Schema({
    item: { type: mongoose.Schema.Types.ObjectId, ref: 'Item', required: true, index: true },
    previousStatus: { type: String, trim: true, default: '' },
    newStatus: { type: String, required: true, trim: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    description: { type: String, trim: true, maxlength: 500, default: '' }
}, { timestamps: { createdAt: true, updatedAt: false } });

itemHistorySchema.index({ item: 1, createdAt: -1 });

module.exports = mongoose.model('ItemHistory', itemHistorySchema);
