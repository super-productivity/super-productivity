import { isObject } from './is-object';
import { HANDLED_ERROR_PROP_STR } from '../app.constants';

const OBJECT_OBJECT_STR = '[object Object]';

const hasFields = (value: unknown): value is Record<string, unknown> => isObject(value);

const stringValue = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const nestedMessage = (error: unknown): string | undefined => {
  if (!hasFields(error)) {
    return undefined;
  }
  const message = stringValue(error.message);
  if (message) {
    return message;
  }
  const name = stringValue(error.name);
  if (name) {
    return name;
  }
  // ngx-translate can wrap a second error whose message may be empty.
  const inner = error.error;
  return hasFields(inner) ? stringValue(inner.message) : undefined;
};

const errorMessage = (err: Record<string, unknown>): string | undefined => {
  const handled = stringValue(err[HANDLED_ERROR_PROP_STR]);
  if (handled) {
    return handled;
  }

  const message = stringValue(err.message);
  if (message) {
    // HttpNotOkAPIError keeps body details separate from the log-safe message.
    const detail = stringValue(err.detail);
    return detail ? `${message} - ${detail}` : message;
  }

  const nested = nestedMessage(err.error);
  return nested ?? (stringValue(err.name) || stringValue(err.statusText) || undefined);
};

const stringifyError = (err: object): string | undefined => {
  try {
    const json = JSON.stringify(err);
    if (json && json !== '{}') {
      return json.length > 200 ? json.substring(0, 200) + '...' : json;
    }
  } catch {
    // Circular references cannot be serialized.
  }
  return undefined;
};

export const getErrorTxt = (err: unknown): string => {
  if (typeof err === 'string') {
    return err;
  }
  if (err == null) {
    return 'Unknown error (null/undefined)';
  }

  if (hasFields(err)) {
    const message = errorMessage(err);
    if (message !== undefined) {
      return message;
    }
  }

  try {
    const str = stringValue(err.toString());
    if (str && str !== OBJECT_OBJECT_STR) {
      return str;
    }
  } catch {
    // Missing or throwing toString: try JSON instead.
  }

  return (
    (isObject(err) && stringifyError(err)) || 'Unknown error (unable to extract message)'
  );
};
