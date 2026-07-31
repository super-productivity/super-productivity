export interface VantaStoredCredentials {
  clientId: string;
  clientSecret: string;
}

const VANTA_CLIENT_ID_KEY = 'VANTA_CLIENT_ID';
const VANTA_CLIENT_SECRET_KEY = 'VANTA_CLIENT_SECRET';

export const saveVantaCredentials = async (credentials: VantaStoredCredentials): Promise<void> => {
  const clientId = credentials.clientId.trim();
  const clientSecret = credentials.clientSecret.trim();

  if (!clientId || !clientSecret) {
    throw new Error('Missing VANTA_CLIENT_ID or VANTA_CLIENT_SECRET');
  }

  await Promise.all([
    window.PluginAPI.setSecret(VANTA_CLIENT_ID_KEY, clientId),
    window.PluginAPI.setSecret(VANTA_CLIENT_SECRET_KEY, clientSecret),
  ]);
};

export const getVantaCredentials = async (): Promise<VantaStoredCredentials | null> => {
  const [clientId, clientSecret] = await Promise.all([
    window.PluginAPI.getSecret(VANTA_CLIENT_ID_KEY),
    window.PluginAPI.getSecret(VANTA_CLIENT_SECRET_KEY),
  ]);

  if (!clientId || !clientSecret) {
    return null;
  }

  return { clientId, clientSecret };
};

export const deleteVantaCredentials = async (): Promise<void> => {
  await Promise.all([
    window.PluginAPI.deleteSecret(VANTA_CLIENT_ID_KEY),
    window.PluginAPI.deleteSecret(VANTA_CLIENT_SECRET_KEY),
  ]);
};
