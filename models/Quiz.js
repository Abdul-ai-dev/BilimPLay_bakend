const mongoose = require('mongoose');

const QuestionSchema = new mongoose.Schema({
  text:         { type: String, required: true },
  options:      [{ type: String, required: true }],
  correctIndex: { type: Number, required: true },
  explanation:  String,
  points:       { type: Number, default: 100 },
  timeLimit:    { type: Number, default: 20 }
});

const QuizSchema = new mongoose.Schema({
  title:       { type: String, required: true, trim: true },
  description: String,
  creator:     { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  questions:   [QuestionSchema],
  topic:       String,
  lang:        { type: String, enum: ['ru','kz','en'], default: 'ru' },
  isPublic:    { type: Boolean, default: true },
  totalPlays:  { type: Number, default: 0 },
  avgScore:    { type: Number, default: 0 },
  tags:        [String],
  sourceType:  { type: String, enum: ['text','pdf','manual'], default: 'text' },
  createdAt:   { type: Date, default: Date.now }
});

module.exports = mongoose.model('Quiz', QuizSchema);
