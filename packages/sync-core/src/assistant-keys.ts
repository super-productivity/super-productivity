import {
  aesDecrypt,
  aesEncrypt,
  decodeBase64,
  encodeBase64,
  getRandomBytes,
  getRequiredSubtle,
  IV_LENGTH,
  KEY_LENGTH,
  SALT_LENGTH,
  TEXT_DECODER,
  TEXT_ENCODER,
} from './encryption/web-crypto';

/**
 * What an app hands to the server of an assistant: finished keys and a start state. Each is locked
 * with the secret of one connection, which the server only gets inside the assistant's token.
 */

export const newLinkSecret = (): string => encodeBase64(getRandomBytes(KEY_LENGTH));
export const newTaskSalt = (): string => encodeBase64(getRandomBytes(SALT_LENGTH));

/** Another key for each connection and purpose, so nothing can be put in place of something else. */
const keyFor = async (
  secret: string,
  link: string,
  name: string,
): Promise<Uint8Array> => {
  const subtle = getRequiredSubtle();
  const base = await subtle.importKey('raw', decodeBase64(secret), 'HKDF', false, [
    'deriveBits',
  ]);
  const info = TEXT_ENCODER.encode(JSON.stringify(['sp-assistant-link-1', link, name]));
  const bits = await subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info },
    base,
    KEY_LENGTH * 8,
  );
  return new Uint8Array(bits);
};

export const lockForLink = async (
  secret: string,
  link: string,
  name: string,
  text: string,
): Promise<string> => {
  const iv = getRandomBytes(IV_LENGTH);
  const locked = await aesEncrypt(
    await keyFor(secret, link, name),
    iv,
    TEXT_ENCODER.encode(text),
  );
  const out = new Uint8Array(IV_LENGTH + locked.length);
  out.set(iv);
  out.set(locked, IV_LENGTH);
  return encodeBase64(out);
};

export const unlockForLink = async (
  secret: string,
  link: string,
  name: string,
  locked: string,
): Promise<string> => {
  const bytes = new Uint8Array(decodeBase64(locked));
  return TEXT_DECODER.decode(
    await aesDecrypt(
      await keyFor(secret, link, name),
      bytes.slice(0, IV_LENGTH),
      bytes.slice(IV_LENGTH),
    ),
  );
};
