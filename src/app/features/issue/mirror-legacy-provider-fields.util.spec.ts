import { IssueProvider } from './issue.model';
import { mirrorLegacyProviderFields } from './mirror-legacy-provider-fields.util';

describe('mirrorLegacyProviderFields', () => {
  const caldav = (pluginConfig: Record<string, unknown>): Partial<IssueProvider> =>
    ({
      id: 'cd1',
      issueProviderKey: 'CALDAV',
      caldavUrl: 'https://dav.example.com',
      twoWaySync: { deleteOnServer: true, createOnServer: true, isDone: 'both' },
      pluginId: 'caldav-issue-provider',
      pluginConfig,
    }) as unknown as Partial<IssueProvider>;
  const legacyOf = (p: Partial<IssueProvider>): unknown =>
    (p as Record<string, unknown>)['twoWaySync'];

  it('turns the legacy server writes off when the plugin options are off', () => {
    const mirrored = mirrorLegacyProviderFields(
      caldav({
        isDeleteOnServer: false,
        isAutoCreateIssues: false,
        twoWaySync: { isDone: 'pullOnly', title: 'both', notes: 'pushOnly' },
      }),
    );
    expect(legacyOf(mirrored)).toEqual({
      isDone: 'pullOnly',
      title: 'both',
      notes: 'pushOnly',
      deleteOnServer: false,
      createOnServer: false,
    });
    // other legacy fields stay
    expect((mirrored as Record<string, unknown>)['caldavUrl']).toBe(
      'https://dav.example.com',
    );
  });

  it('mirrors enabled options and defaults invalid directions', () => {
    expect(
      legacyOf(
        mirrorLegacyProviderFields(
          caldav({
            isDeleteOnServer: true,
            isAutoCreateIssues: true,
            twoWaySync: { isDone: 'sideways' },
          }),
        ),
      ),
    ).toEqual({
      isDone: 'pullOnly',
      title: 'pullOnly',
      notes: 'off',
      deleteOnServer: true,
      createOnServer: true,
    });
  });

  it('leaves other providers untouched', () => {
    const github = {
      issueProviderKey: 'GITHUB',
      pluginConfig: { isAutoCreateIssues: true },
    } as unknown as Partial<IssueProvider>;
    expect(mirrorLegacyProviderFields(github)).toBe(github);
    const legacyCaldav = { issueProviderKey: 'CALDAV' } as Partial<IssueProvider>;
    expect(mirrorLegacyProviderFields(legacyCaldav)).toBe(legacyCaldav);
  });
});
