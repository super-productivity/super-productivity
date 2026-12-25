/**
 * Mail domains this server currently cannot reach, e.g. because the provider
 * blocks the server's IP (#11801). Set UNDELIVERABLE_EMAIL_DOMAINS to a
 * comma-separated list such as `outlook.com,hotmail.com`; unset means none.
 *
 * The answer depends on the domain alone, never on whether an account exists.
 */
const undeliverableDomainOf = (email: string): string | null => {
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  const isListed = (process.env.UNDELIVERABLE_EMAIL_DOMAINS ?? '')
    .split(',')
    .some((entry) => entry.trim().toLowerCase() === domain);
  return isListed ? domain : null;
};

/**
 * Refuses a registration whose confirmation email would not arrive: without it
 * the account can never be used. Null when the domain is fine.
 */
export const getUndeliverableRegistrationError = (email: string): string | null => {
  const domain = undeliverableDomainOf(email);
  return (
    domain &&
    `Emails from this server currently do not reach ${domain} addresses. ` +
      'Please register with a different email address.'
  );
};

/** Adds the same warning to "we sent you a link"; the link is still sent. */
export const withDeliveryWarning = <T extends { message: string }>(
  result: T,
  email: string,
): T => {
  const domain = undeliverableDomainOf(email);
  return domain
    ? {
        ...result,
        message: `${result.message} But emails from this server currently do not reach ${domain} addresses.`,
      }
    : result;
};
