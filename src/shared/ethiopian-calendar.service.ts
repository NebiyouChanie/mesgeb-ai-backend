import { Injectable } from '@nestjs/common';

/**
 * Ethiopian (Ge'ez) calendar utility.
 *
 * The Ethiopian calendar is ~7-8 years behind the Gregorian calendar and has
 * 13 months: 12 months of 30 days each, plus a 13th month (ጳጉሜ) of 5 or 6 days.
 * The new year (መስከረም 1) falls on September 11 (or September 12 in leap years).
 */
@Injectable()
export class EthiopianCalendarService {
  private static readonly EC_MONTHS = [
    'መስከረም', 'ጥቅምት', 'ህዳር', 'ታህሳስ', 'ጥር',
    'የካቲት', 'መጋቢት', 'ሚያዝያ', 'ግንቦት', 'ሰኔ',
    'ሐምሌ', 'ነሐሴ', 'ጳጉሜ',
  ];

  /**
   * Converts a standard JavaScript Date to an Ethiopian Calendar date.
   */
  static gcToEc(date: Date): { year: number; month: number; day: number } {
    const jdn = this.dateToJulianDayNumber(date);

    // Convert Julian Day Number to Ethiopian Calendar
    const r = (jdn - 1723856) % 1461;
    const n = (r % 365) + 365 * Math.floor(r / 1460);

    const year = 4 * Math.floor((jdn - 1723856) / 1461) + Math.floor(r / 365) - Math.floor(r / 1460);
    let month = Math.floor(n / 30) + 1;
    let day = (n % 30) + 1;

    if (month === 14) {
      month = 13;
      day += 30;
    }

    return { year, month, day };
  }

  /**
   * Converts an Ethiopian Calendar date to a standard JavaScript Date.
   */
  static ecToGc(year: number, month: number, day: number): Date {
    // Approximate: Meskerem 1 ≈ September 11 (or 12 in leap year)
    const gregorianYear = year + 7; // rough base
    // Start from Meskerem 1 of estimated year
    const meskerem1 = new Date(gregorianYear, 8, 11); // Sept 11

    // Adjust for leap years
    const guess = new Date(gregorianYear, 8, 11);
    // Refine using JDN approach
    const ethDaysSinceEpoch = (year - 1) * 365 + Math.floor((year - 1) / 4) + (month - 1) * 30 + (day - 1);
    const jdn = 1723856 + ethDaysSinceEpoch;

    return this.julianDayNumberToDate(jdn);
  }

  /**
   * Formats a date according to the specified calendar preference.
   *
   * @param date      The JavaScript Date to format.
   * @param preference  'gc' = Gregorian only, 'ec' = Ethiopian only, 'both' = both.
   * @returns Formatted date string.
   */
  static formatDate(date: Date, preference: 'gc' | 'ec' | 'both'): string {
    const gcString = date.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    const ec = this.gcToEc(date);
    const ecString = `${this.EC_MONTHS[ec.month - 1]} ${ec.day} ቀን ${ec.year} ዓ.ም`;

    if (preference === 'ec') return ecString;
    if (preference === 'gc') return gcString;
    return `${ecString} (${gcString})`; // Combined Option
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private static dateToJulianDayNumber(date: Date): number {
    let year = date.getFullYear();
    let month = date.getMonth() + 1;
    const day = date.getDate();

    if (month <= 2) {
      year -= 1;
      month += 12;
    }

    const a = Math.floor(year / 100);
    const b = Math.floor(a / 4);
    const c = 2 - a + b;
    const e = Math.floor(365.25 * (year + 4716));
    const f = Math.floor(30.6001 * (month + 1));

    return c + day + e + f - 1524.5;
  }

  private static julianDayNumberToDate(jdn: number): Date {
    const z = Math.floor(jdn + 0.5);
    const a = Math.floor((z - 1867216.25) / 36524.25);
    const A = z + 1 + a - Math.floor(a / 4);
    const B = A + 1524;
    const C = Math.floor((B - 122.1) / 365.25);
    const D = Math.floor(365.25 * C);
    const E = Math.floor((B - D) / 30.6001);

    const day = B - D - Math.floor(30.6001 * E);
    let month = E < 14 ? E - 1 : E - 13;
    let year = month > 2 ? C - 4716 : C - 4715;

    return new Date(year, month - 1, day);
  }
}
