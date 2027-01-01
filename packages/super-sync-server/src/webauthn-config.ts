export interface WebAuthnConfig {
  rpName: string;
  rpID: string;
  origin: string;
}

/** Parses PUBLIC_URL leniently; config.ts is where an invalid value is rejected. */
const parsePublicUrl = (publicUrl: string | undefined): URL | undefined => {
  if (!publicUrl) {
    return undefined;
  }
  try {
    const url = new URL(publicUrl.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : undefined;
  } catch {
    return undefined;
  }
};

/**
 * WebAuthn relying-party settings from the environment.
 *
 * WEBAUTHN_RP_ID and WEBAUTHN_ORIGIN win when set. Otherwise they follow PUBLIC_URL,
 * which is where users reach the auth pages: its hostname is the RP ID and its origin
 * the expected origin. Only without PUBLIC_URL do they fall back to localhost. Before
 * this fallback existed, a server with PUBLIC_URL but no WEBAUTHN_* had a localhost
 * RP ID that no browser on the real domain accepts, so no passkey can be bound to it.
 */
export const resolveWebAuthnConfig = (
  env: Record<string, string | undefined>,
): WebAuthnConfig => {
  const publicUrl = parsePublicUrl(env.PUBLIC_URL);
  const rpID = env.WEBAUTHN_RP_ID || publicUrl?.hostname || 'localhost';
  // Falls back to the relying-party ID, not our brand: this string is what a self-hoster's
  // users see in their OS passkey prompt and what their device stores against the
  // credential. Defaulting it to our product name would record us as the relying party on
  // instances we do not run.
  const rpName = env.WEBAUTHN_RP_NAME || rpID;
  const origin = env.WEBAUTHN_ORIGIN || publicUrl?.origin || 'http://localhost:1900';
  return { rpName, rpID, origin };
};
