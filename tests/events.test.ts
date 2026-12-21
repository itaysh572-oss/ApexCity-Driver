import { describe, expect, test } from 'vitest';
import { courierPay, courierTime, hotCarBonus, rushTime } from '../src/gameplay/events';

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
});
