import { describe, expect, it } from 'vitest';
import { composeDob, digitsOnly, INVALID_DOB, splitDob } from '../dob';
import { getDateOfBirthError } from '@/utils/formValidation';

describe('date of birth as day / month / year', () => {
  it('stays empty until every part is there', () => {
    expect(composeDob({ day: '', month: '', year: '' })).toBe('');
    expect(composeDob({ day: '17', month: '5', year: '' })).toBe('');
    expect(composeDob({ day: '17', month: '', year: '1996' })).toBe('');
    expect(composeDob({ day: '17', month: '5', year: '199' })).toBe('');
  });

  it('builds the same YYYY-MM-DD the form always stored', () => {
    expect(composeDob({ day: '17', month: '5', year: '1996' })).toBe('1996-05-17');
    expect(composeDob({ day: '1', month: '12', year: '2000' })).toBe('2000-12-01');
    expect(composeDob({ day: '29', month: '2', year: '2000' })).toBe('2000-02-29');
  });

  it('flags dates that do not exist', () => {
    expect(composeDob({ day: '31', month: '2', year: '1996' })).toBe(INVALID_DOB);
    expect(composeDob({ day: '29', month: '2', year: '2001' })).toBe(INVALID_DOB);
    expect(composeDob({ day: '0', month: '5', year: '1996' })).toBe(INVALID_DOB);
    expect(composeDob({ day: '12', month: '5', year: '1850' })).toBe(INVALID_DOB);
    expect(getDateOfBirthError(INVALID_DOB)).toBe('Please enter a valid date');
  });

  it('keeps the 18+ rule', () => {
    const y = new Date().getFullYear();
    expect(getDateOfBirthError(composeDob({ day: '1', month: '1', year: String(y - 10) }))).toMatch(/18 or older/);
    expect(getDateOfBirthError(composeDob({ day: '1', month: '1', year: String(y - 30) }))).toBe('');
    expect(getDateOfBirthError(composeDob({ day: '1', month: '1', year: String(y + 1) }))).toBe('That date is in the future');
  });

  it('round-trips a saved date (Back, or a restored draft)', () => {
    expect(splitDob('1996-05-17')).toEqual({ day: '17', month: '5', year: '1996' });
    expect(composeDob(splitDob('1996-05-17'))).toBe('1996-05-17');
    expect(splitDob('')).toEqual({ day: '', month: '', year: '' });
    expect(splitDob(INVALID_DOB)).toEqual({ day: '', month: '', year: '' });
  });

  it('keeps only digits', () => {
    expect(digitsOnly('17th', 2)).toBe('17');
    expect(digitsOnly(' 1996 ', 4)).toBe('1996');
    expect(digitsOnly('199612', 4)).toBe('1996');
  });
});
