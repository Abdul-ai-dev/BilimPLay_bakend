const mongoose = require('mongoose');

// Global all-time leaderboard entry - updated after every game
const LeaderboardSchema = new mongoose.Schema({
  user:       { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  name:       String,
  avatar:     String,
  totalScore: { type: Number, default: 0 },
  gamesPlayed:{ type: Number, default: 0 },
  gamesWon:   { type: Number, default: 0 },
  level:      { type: Number, default: 1 },
  updatedAt:  { type: Date, default: Date.now }
});

LeaderboardSchema.index({ totalScore: -1 });

module.exports = mongoose.model('Leaderboard', LeaderboardSchema);
