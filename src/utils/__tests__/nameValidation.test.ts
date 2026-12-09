import { describe, expect, it } from 'vitest';
import { getNameError } from '../nameValidation';

describe('getNameError', () => {
  it.each(['aa', 'uu', 'II', 'ffff', 'f', 't33', 'a@b.com', '😊', 'bhhrk', 'null', 'Ooooo', ''])('rejects %s', (n) => {
    expect(getNameError(n, 'first')).not.toBeNull();
  });
  it.each(['Ama', 'Kwame', 'Jean-Luc', "O'Brien", 'Zoë', 'Chloé', 'Li', 'Nguyen', 'Mary Ann', 'Dr.'])('accepts %s', (n) => {
    expect(getNameError(n, 'last')).toBeNull();
  });
});
