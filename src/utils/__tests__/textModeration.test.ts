import { describe, expect, it } from 'vitest';
import { BAD_WORD_LIST, containsBadWords } from '../textModeration';

describe('chat word filter', () => {
  it('lets ordinary messages through (words that merely contain a listed word)', () => {
    for (const text of [
      "Let's hang out this weekend",
      'Whatever you prefer',
      'Nice skills!',
      'Send me the document',
      'I live in Essex',
      'I studied analysis',
      'I want to change jobs',
      'Can I get your number?',
      'You are the bomb',
      'I hate waiting, lol',
      'Scunthorpe is a town',
      'Shiitake mushrooms',
      'Class assessment tomorrow',
    ]) {
      expect(containsBadWords(text), text).toBe(false);
    }
  });

  it('still catches abusive whole words, with common endings and any case', () => {
    for (const text of ['you are a bitch', 'F*** off you FUCKING idiot'.replace('F***', 'fuck'), 'stop being a slut', 'nigga please', 'send porn', 'that is rape', 'dirty whores', 'shit!', 'what a dick.']) {
      expect(containsBadWords(text), text).toBe(true);
    }
  });

  it('does not block ordinary words that start with a short listed root', () => {
    for (const text of ['This is spicy', 'Add some cumin', 'He is a bit cocky', 'My cocker spaniel', 'I read Dickens', 'I was so pissed off', 'Scunthorpe is far']) {
      expect(containsBadWords(text), text).toBe(false);
    }
  });

  it('catches compound swear words the old substring check caught', () => {
    for (const text of ['that is bullshit', 'motherfucking idiot', 'you dickhead', 'such a fuckboy', 'pussies', 'cumming', 'shithead']) {
      expect(containsBadWords(text), text).toBe(true);
    }
  });

  it('matches multi-word phrases with any spacing', () => {
    expect(containsBadWords('child  porn')).toBe(true);
    expect(containsBadWords('gang bang')).toBe(true);
  });

  it('has no duplicates and tolerates empty input', () => {
    expect(new Set(BAD_WORD_LIST).size).toBe(BAD_WORD_LIST.length);
    expect(containsBadWords('')).toBe(false);
  });
});
