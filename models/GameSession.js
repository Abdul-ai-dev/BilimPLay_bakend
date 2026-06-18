const mongoose = require('mongoose');

const AnswerSchema = new mongoose.Schema({
  questionIndex: Number,
  selectedOption: Number,
  isCorrect: Boolean,
  timeMs: Number,
  pointsEarned: Number
}, { _id: false });

const PlayerSchema = new mongoose.Schema({
  userId:    { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  nickname:  String,
  avatar:    { type: String, default: '🎮' },
  score:     { type: Number, default: 0 },
  answers:   [AnswerSchema],
  bonuses:   [String],
  socketId:  String,
  connected: { type: Boolean, default: true },
  joinedAt:  { type: Date, default: Date.now }
});

const GameSessionSchema = new mongoose.Schema({
  quiz:            { type: mongoose.Schema.Types.ObjectId, ref: 'Quiz', required: true },
  host:            { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  code:            { type: String, required: true, unique: true },
  players:         [PlayerSchema],
  status:          { type: String, enum: ['waiting','active','finished'], default: 'waiting' },
  currentQuestion: { type: Number, default: 0 },
  startedAt:       Date,
  finishedAt:      Date,
  createdAt:       { type: Date, default: Date.now }
});

module.exports = mongoose.model('GameSession', GameSessionSchema);
