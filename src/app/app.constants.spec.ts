import { isDonationUiRestricted } from './app.constants';

describe('isDonationUiRestricted', () => {
  type DonationUiContext = Parameters<typeof isDonationUiRestricted>[0];

  const NON_MAC_BROWSER: DonationUiContext = {
    isIosNative: false,
    isElectron: false,
    isMacOS: false,
    isAndroidWebView: false,
    isFDroid: false,
  };

  const cases: Array<
    [label: string, context: Partial<DonationUiContext>, expected: boolean]
  > = [
    ['native iOS', { isIosNative: true }, true],
    ['macOS Electron DMG', { isElectron: true, isMacOS: true }, true],
    ['macOS Electron App Store', { isElectron: true, isMacOS: true }, true],
    ['macOS Electron development build', { isElectron: true, isMacOS: true }, true],
    ['Windows or Linux Electron', { isElectron: true }, false],
    ['macOS web browser', { isMacOS: true }, false],
    ['Windows, Linux or phone web browser', {}, false],
    ['native Android from Google Play', { isAndroidWebView: true }, true],
    ['native Android from F-Droid', { isAndroidWebView: true, isFDroid: true }, false],
  ];

  cases.forEach(([label, context, expected]) => {
    it(`${expected ? 'restricts' : 'allows'} donation UI on ${label}`, () => {
      expect(isDonationUiRestricted({ ...NON_MAC_BROWSER, ...context })).toBe(expected);
    });
  });
});
