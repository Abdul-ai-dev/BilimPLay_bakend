const mongoose = require('mongoose');

const OrderSchema = new mongoose.Schema({
  orderId:      { type: String, required: true, unique: true },
  user:         { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  userEmail:    String,
  userName:     String,
  productId:    { type: String, required: true },
  productLabel: String,
  price:        { type: Number, required: true },
  status:       { type: String, enum: ['pending','paid','cancelled'], default: 'pending' },
  kaspiComment: String,
  paidAt:       Date,
  createdAt:    { type: Date, default: Date.now }
});

module.exports = mongoose.model('Order', OrderSchema);
