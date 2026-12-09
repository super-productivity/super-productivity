import {
  isPlainspaceHostValid,
  isSamePlainspaceHost,
  plainspaceHostKey,
  plainspaceOrigin,
} from './plainspace-host.util';

describe('plainspace host util', () => {
  it('strips whitespace and trailing slashes from the origin', () => {
    expect(plainspaceOrigin(' https://ps.example.com:8443// ')).toBe(
      'https://ps.example.com:8443',
    );
    expect(plainspaceOrigin('https://plainspace.org')).toBe('https://plainspace.org');
  });

  it('treats spellings of one host as the same instance', () => {
    expect(
      isSamePlainspaceHost('https://PS.example.com/', 'https://ps.example.com'),
    ).toBe(true);
    expect(plainspaceHostKey('https://PS.example.com/')).toBe('https://ps.example.com');
  });

  it('tells different instances apart', () => {
    expect(isSamePlainspaceHost('https://ps.example.com', 'https://plainspace.org')).toBe(
      false,
    );
    expect(isSamePlainspaceHost('http://ps.example.com', 'https://ps.example.com')).toBe(
      false,
    );
  });

  it('accepts only absolute http(s) hosts, including internal ones', () => {
    for (const host of [
      'https://plainspace.org',
      'http://10.0.0.5:8080',
      ' http://ps.lan/ ',
    ]) {
      expect(isPlainspaceHostValid(host)).withContext(host).toBe(true);
    }
    for (const host of [
      '',
      'ps.example.com',
      'ftp://ps.lan',
      'https://',
      'javascript:x',
    ]) {
      expect(isPlainspaceHostValid(host)).withContext(host).toBe(false);
    }
  });
});
