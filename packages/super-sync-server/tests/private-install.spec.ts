import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearSetupCode,
  isSetupCodeValid,
  issueSetupCode,
  SETUP_CODE_TTL_MS,
} from '../src/private-install/setup-code';

const originalEnv = { ...process.env };

describe('owner setup code', () => {
  afterEach(() => clearSetupCode());

  it('is 12 unambiguous characters in groups of four', () => {
    const codes = new Set(Array.from({ length: 50 }, () => issueSetupCode()));
    expect(codes.size).toBe(50);
    for (const code of codes) {
      expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    }
  });

  it('accepts only the latest code, until it expires', () => {
    const now = 1_000_000;
    const old = issueSetupCode(now);
    const code = issueSetupCode(now);
    expect(isSetupCodeValid(old, now)).toBe(old === code);
    expect(isSetupCodeValid(code, now)).toBe(true);
    expect(isSetupCodeValid(` ${code.toLowerCase().replace(/-/g, '')} `, now)).toBe(true);
    expect(isSetupCodeValid(code, now + SETUP_CODE_TTL_MS - 1)).toBe(true);
    expect(isSetupCodeValid(code, now + SETUP_CODE_TTL_MS)).toBe(false);
  });

  it('accepts nothing once cleared or before one is issued', () => {
    const code = issueSetupCode();
    clearSetupCode();
    expect(isSetupCodeValid(code)).toBe(false);
    expect(isSetupCodeValid('')).toBe(false);
  });
});

describe('private install detection', () => {
  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.SMTP_HOST;
    delete process.env.TEST_MODE;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('is a private install exactly when no SMTP host is set and TEST_MODE is off', async () => {
    const { isPrivateInstall, loadConfigFromEnv } = await import('../src/config');
    expect(isPrivateInstall(loadConfigFromEnv())).toBe(true);
    process.env.SMTP_HOST = '';
    expect(isPrivateInstall(loadConfigFromEnv())).toBe(true);
    process.env.SMTP_HOST = 'smtp.example.test';
    expect(isPrivateInstall(loadConfigFromEnv())).toBe(false);
    delete process.env.SMTP_HOST;
    process.env.TEST_MODE = 'true';
    process.env.TEST_MODE_CONFIRM = 'yes-i-understand-the-risks';
    expect(isPrivateInstall(loadConfigFromEnv())).toBe(false);
  });
});
