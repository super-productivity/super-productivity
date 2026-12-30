import { IssueProvider } from '../issue.model';
import {
  getIssueProviderInitials,
  getIssueProviderTooltip,
  sanitizeIcalUrlForDisplay,
} from './get-issue-provider-tooltip';

describe('sanitizeIcalUrlForDisplay', () => {
  it('returns hostname for https:// URLs', () => {
    expect(sanitizeIcalUrlForDisplay('https://calendar.google.com/cal.ics')).toBe(
      'calendar.google.com',
    );
  });

  it('strips port from host', () => {
    expect(sanitizeIcalUrlForDisplay('https://example.com:8443/feed')).toBe(
      'example.com',
    );
  });

  it('strips credentials in the path', () => {
    expect(
      sanitizeIcalUrlForDisplay(
        'https://calendar.google.com/calendar/ical/abc123secret/private-xyz/basic.ics',
      ),
    ).toBe('calendar.google.com');
  });

  it('strips credentials in the query string', () => {
    expect(
      sanitizeIcalUrlForDisplay('https://api.example.com/cal?token=SECRETTOKEN'),
    ).toBe('api.example.com');
  });

  it('strips userinfo embedded in the URL', () => {
    expect(sanitizeIcalUrlForDisplay('https://user:tokenSECRET@host.example.com/')).toBe(
      'host.example.com',
    );
  });

  it('normalizes webcal:// to extract the hostname', () => {
    expect(sanitizeIcalUrlForDisplay('webcal://feeds.example.com/cal.ics')).toBe(
      'feeds.example.com',
    );
  });

  it('normalizes webcals:// (case-insensitive) to extract the hostname', () => {
    expect(sanitizeIcalUrlForDisplay('WEBCALS://feeds.example.com/cal.ics')).toBe(
      'feeds.example.com',
    );
  });

  it('returns the basename for file:/// URLs (Electron local files)', () => {
    expect(sanitizeIcalUrlForDisplay('file:///home/user/calendar.ics')).toBe(
      'file: calendar.ics',
    );
  });

  it('returns iCal placeholder for file:/// URLs without a basename', () => {
    expect(sanitizeIcalUrlForDisplay('file:///')).toBe('iCal');
  });

  it('does NOT leak data: URL payloads through the file: branch', () => {
    expect(
      sanitizeIcalUrlForDisplay(
        'data:text/calendar;base64,QkVHSU46VkNBTEVOREFSCgo=SECRETPAYLOAD',
      ),
    ).toBe('iCal');
  });

  it('does NOT leak blob: URLs through the file: branch', () => {
    expect(sanitizeIcalUrlForDisplay('blob:https://example.com/uuid-deadbeef')).toBe(
      'iCal',
    );
  });

  it('does NOT mislabel javascript: URLs as file:', () => {
    expect(sanitizeIcalUrlForDisplay('javascript:alert(document.cookie)')).toBe('iCal');
  });

  it('returns iCal placeholder for non-URL strings', () => {
    expect(sanitizeIcalUrlForDisplay('not a url at all')).toBe('iCal');
  });

  it('returns iCal placeholder for empty input', () => {
    expect(sanitizeIcalUrlForDisplay('')).toBe('iCal');
  });

  it('returns iCal placeholder for undefined input', () => {
    expect(sanitizeIcalUrlForDisplay(undefined)).toBe('iCal');
  });
});

describe('CalDAV display name (#9144)', () => {
  // the migrated provider keeps resourceName first in its pluginConfig
  const caldavProvider = (): IssueProvider =>
    ({
      id: 'ip-1',
      issueProviderKey: 'CALDAV',
      pluginId: 'caldav-issue-provider',
      pluginConfig: {
        resourceName: 'Family',
        caldavUrl: 'https://dav.example.com/cal/personal',
        username: 'me',
        password: 'secret',
      },
    }) as unknown as IssueProvider;

  it('prefers the user-entered resourceName over the raw URL', () => {
    expect(getIssueProviderTooltip(caldavProvider())).toBe('Family');
  });

  it('derives initials from the resourceName', () => {
    expect(getIssueProviderInitials(caldavProvider())).toBe('FA');
  });
});
describe('iCal display name', () => {
  const icalProvider = (overrides: Record<string, unknown> = {}): IssueProvider =>
    ({
      id: 'ip-1',
      issueProviderKey: 'ICAL',
      icalUrl: 'https://calendar.google.com/calendar/ical/secret/basic.ics',
      ...overrides,
    }) as unknown as IssueProvider;

  it('prefers the user-entered name over the host', () => {
    expect(getIssueProviderTooltip(icalProvider({ name: 'Work' }))).toBe('Work');
  });

  it('falls back to the host when name is empty', () => {
    expect(getIssueProviderTooltip(icalProvider({ name: '' }))).toBe(
      'calendar.google.com',
    );
  });

  it('derives initials from the name when present', () => {
    expect(getIssueProviderInitials(icalProvider({ name: 'Work' }))).toBe('WO');
  });

  it('keeps the google initial when no name is set', () => {
    expect(getIssueProviderInitials(icalProvider())).toBe('G');
  });

  it('ignores a whitespace-only name and trims padding', () => {
    expect(getIssueProviderTooltip(icalProvider({ name: '  ' }))).toBe(
      'calendar.google.com',
    );
    expect(getIssueProviderInitials(icalProvider({ name: '  ' }))).toBe('G');
    expect(getIssueProviderInitials(icalProvider({ name: ' Work' }))).toBe('WO');
  });
});

describe('plugin provider display name', () => {
  const linearProvider = (pluginConfig: Record<string, unknown>): IssueProvider =>
    ({
      id: 'ip-2',
      issueProviderKey: 'LINEAR',
      pluginConfig: { apiKey: 'secret', ...pluginConfig },
    }) as unknown as IssueProvider;

  it('shows the label of a chosen dropdown option instead of its id', () => {
    const provider = linearProvider({
      teamId: '71023842-aaaa-bbbb-cccc-000000000000',
      optionLabels: { teamId: { name: 'Edgeless (EDG)' } },
    });

    expect(getIssueProviderTooltip(provider)).toBe('Edgeless (EDG)');
    expect(getIssueProviderInitials(provider)).toBe('ED');
  });

  it('falls back to the raw value when no label is stored', () => {
    const provider = linearProvider({ teamId: '71023842-aaaa-bbbb-cccc-000000000000' });

    expect(getIssueProviderTooltip(provider)).toBe(
      '71023842-aaaa-bbbb-cccc-000000000000',
    );
    expect(getIssueProviderInitials(provider)).toBe('71');
  });
});
