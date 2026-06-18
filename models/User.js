const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const UserSchema = new mongoose.Schema({
  name:     { type: String, required: true, trim: true, maxlength: 50 },
  email:    { type: String, required: true, unique: true, lowercase: true },
  password: { type: String, minlength: 6 },
  avatar:   { type: String, default: '🎮' },
  provider: { type: String, enum: ['local','google','apple'], default: 'local' },
  role:     { type: String, enum: ['student','teacher','admin'], default: 'student' },
  lang:     { type: String, enum: ['ru','kz','en'], default: 'ru' },
  coins:    { type: Number, default: 100 },
  xp:       { type: Number, default: 0 },
  level:    { type: Number, default: 1 },
  streak:   { type: Number, default: 0 },
  isPro:    { type: Boolean, default: false },
  proExpiresAt: Date,
  inventory: {
    fifty50:   { type: Number, default: 0 },
    freeze:    { type: Number, default: 0 },
    skip:      { type: Number, default: 0 },
    x2:        { type: Number, default: 0 },
    shield:    { type: Number, default: 0 },
    lightning: { type: Number, default: 0 }
  },
  stats: {
    quizzesTaken:   { type: Number, default: 0 },
    quizzesCreated: { type: Number, default: 0 },
    totalScore:     { type: Number, default: 0 },
    correctAnswers: { type: Number, default: 0 },
    totalAnswers:   { type: Number, default: 0 },
    gamesWon:       { type: Number, default: 0 }
  },
  lastLogin:      { type: Date, default: Date.now },
  dailyClaimedAt: Date,
  createdAt:      { type: Date, default: Date.now }
});

UserSchema.pre('save', async function(next) {
  if (!this.isModified('password') || !this.password) return next();
  this.password = await bcrypt.hash(this.password, 12);
  next();
});
UserSchema.methods.comparePassword = function(c) { return bcrypt.compare(c, this.password); };
UserSchema.methods.recalcLevel = function() { this.level = Math.max(1, Math.floor(this.xp/500)+1); };
UserSchema.methods.addReward = function(xp=0,coins=0){ this.xp+=xp; this.coins+=coins; this.recalcLevel(); };

module.exports = mongoose.model('User', UserSchema);
