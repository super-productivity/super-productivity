import { isPrivateInstall, ServerConfig } from '../config';
import { Logger } from '../logger';
import { hasEmailAccounts } from './private-install.store';

/**
 * Private install (#10591) only when there is no SMTP AND no account signs in
 * by email. A server whose SMTP_HOST went missing keeps email mode: its users'
 * routes stay open (mail fails until SMTP is back) and nobody gets invite rights.
 * Fails closed: a database error stops the start rather than guessing.
 */
export const resolvePrivateInstall = async (config: ServerConfig): Promise<boolean> => {
  if (!isPrivateInstall(config)) return false;
  if (await hasEmailAccounts()) {
    Logger.warn(
      [
        '',
        '==================================================================',
        ' SMTP_HOST is not set, but this server has email accounts.',
        ' Staying in email mode: sign-up, login and recovery emails FAIL',
        ' until SMTP is configured again. Set SMTP_* in .env and restart.',
        '==================================================================',
        '',
      ].join('\n'),
    );
    return false;
  }
  Logger.info(
    'No SMTP configured: private install. Accounts are created with the owner ' +
      'setup code and invite links; open registration and email links are off.',
  );
  return true;
};
