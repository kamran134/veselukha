import { describe, expect, it } from 'vitest';
import { loadQuestions, questionSchema, questionsSchema } from '../server/games/quiz';

describe('quiz content', () => {
  const questions = loadQuestions();

  it('has at least 60 questions that satisfy the schema', () => {
    expect(questions.length).toBeGreaterThanOrEqual(60);
  });

  it('has unique ids and unique question texts', () => {
    expect(new Set(questions.map((q) => q.id)).size).toBe(questions.length);
    expect(new Set(questions.map((q) => q.question)).size).toBe(questions.length);
  });

  it('has 4 distinct options and a valid correct index for every question', () => {
    for (const q of questions) {
      expect(q.options).toHaveLength(4);
      expect(new Set(q.options.map((o) => o.toLowerCase())).size).toBe(4);
      expect(q.correctIndex).toBeGreaterThanOrEqual(0);
      expect(q.correctIndex).toBeLessThan(4);
    }
  });

  it('rejects malformed content', () => {
    const ok = questions[0]!;
    expect(questionSchema.safeParse({ ...ok, options: ['a', 'a', 'b', 'c'] }).success).toBe(false);
    expect(questionSchema.safeParse({ ...ok, correctIndex: 4 }).success).toBe(false);
    expect(questionSchema.safeParse({ ...ok, options: ['a', 'b', 'c'] }).success).toBe(false);
    expect(questionsSchema.safeParse([ok, ok]).success).toBe(false);
  });
});
