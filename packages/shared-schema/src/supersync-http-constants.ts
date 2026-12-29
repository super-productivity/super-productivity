// Free of zod, so that what only needs these doesn't pull it into the first bundle.

export const SUPER_SYNC_CLIENT_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
export const SUPER_SYNC_MAX_CLIENT_ID_LENGTH = 255;
export const SUPER_SYNC_MAX_ENTITY_IDS_PER_OP = 1000;
