import { describe, expect, test } from 'vitest';
import { courierPay, courierTime, hotCarBonus, rushTime, taxiFare, taxiTime, taxiTip, taxiTipFor, valetPay, jobStars } from '../src/gameplay/events';

describe('dynamic events', () => {
  test('courier time and pay grow with distance', () => {
    expect(courierTime(1500)).toBeGreaterThan(courierTime(700));
    expect(courierTime(1000)).toBeGreaterThan(1000 / 30); // never needs more than ~108 km/h average
    expect(courierPay(1500, 0)).toBeGreaterThan(courierPay(700, 0));
  });
  test('damage cuts courier pay, never below zero', () => {
    expect(courierPay(1000, 20)).toBeLessThan(courierPay(1000, 0));
    expect(courierPay(1000, 500)).toBe(0);
  });
  test('rush and hot car numbers are sane', () => {
    expect(rushTime(1000)).toBeGreaterThan(40);
    expect(hotCarBonus(200000)).toBe(12000);
  });
  test('taxi fare, tip and time', () => {
    expect(taxiFare(1400)).toBeGreaterThan(taxiFare(600));
    expect(taxiTip(1000, 0, 0)).toBe(400);
    expect(taxiTip(1000, 10, 0)).toBeLessThan(400);
    expect(taxiTip(1000, 0, 2)).toBeLessThan(taxiTip(1000, 0, 1));
    expect(taxiTip(1000, 0, 9)).toBe(0);
    expect(taxiTime(1000)).toBeGreaterThan(1000 / 25); // comfortably under 90 km/h average
  });
  test('valet pay: spotless bonus, dents cost', () => {
    expect(valetPay(200000, 1000, 0)).toBeGreaterThan(valetPay(200000, 1000, 1));
    expect(valetPay(200000, 1000, 0)).toBe(Math.round((200000 * 0.012 + 800) * 1.25 / 10) * 10);
    expect(valetPay(200000, 1000, 30)).toBe(0);
  });
  test('taxi moods: nervous doubles scares, rushed rewards time left', () => {
    expect(taxiTipFor('normal', 1000, 0, 0, 0.5)).toBe(400);
    expect(taxiTipFor('nervous', 1000, 0, 0, 0.5)).toBe(500);
    expect(taxiTipFor('nervous', 1000, 0, 1, 0.5)).toBeLessThan(taxiTipFor('normal', 1000, 0, 1, 0.5));
    expect(taxiTipFor('rushed', 1000, 0, 0, 0.5)).toBeGreaterThan(taxiTipFor('rushed', 1000, 0, 0, 0.1));
    expect(taxiTipFor('rushed', 1000, 0, 0, 0)).toBe(200);
  });
  test('job stars: 1 to 3, pay-judged and clock-judged', () => {
    expect(jobStars('courier', 1, 0)).toBe(3);
    expect(jobStars('courier', 0.7, 1)).toBe(2);
    expect(jobStars('valet', 0.2, 1)).toBe(1);
    expect(jobStars('rush', 0, 0.5)).toBe(3);
    expect(jobStars('rush', 1, 0.05)).toBe(1);
    expect(jobStars('hotcar', 0, 0.4)).toBe(2);
  });
});
