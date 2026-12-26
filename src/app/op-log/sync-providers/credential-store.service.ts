import { DB_SUFFIX } from '../../field-sync/is-field-sync.const';
import { DBSchema, IDBPDatabase, openDB } from 'idb';
import type {
  CredentialChangeHandler,
  SyncCredentialStorePort,
} from '@sp/sync-providers/credential-store';
import { SyncProviderId, PRIVATE_CFG_PREFIX } from './provider.const';
import { PrivateCfgByProviderId } from '../core/types/sync.types';
import { SyncLog } from '../../core/log';

/**
 * New database configuration for sync credentials.
 * Replaces the legacy 'pf' database for OAuth tokens and provider configs.
 */
const DB_NAME = `sup-sync${DB_SUFFIX}`;
export const SYNC_CREDENTIALS_STORE = 'credentials';
const DB_VERSION = 1;

/**
 * Legacy database configuration for migration.
 */
const LEGACY_DB_NAME = 'pf';
const LEGACY_DB_STORE_NAME = 'main';

/**
 * Schema for the sync credentials database.
 */
export interface SyncCredentialsDb extends DBSchema {
  [SYNC_CREDENTIALS_STORE]: {
    key: string;
    value: unknown;
  };
}

/** Opens the database of device-local sync secrets, creating it if needed. */
export const openSyncCredentialsDb = (): Promise<IDBPDatabase<SyncCredentialsDb>> =>
  openDB<SyncCredentialsDb>(DB_NAME, DB_VERSION, {
    upgrade: (database) => {
      if (!database.objectStoreNames.contains(SYNC_CREDENTIALS_STORE)) {
        database.createObjectStore(SYNC_CREDENTIALS_STORE);
        SyncLog.normal(
          `[SyncCredentialStore] Created ${SYNC_CREDENTIALS_STORE} object store`,
        );
      }
    },
  });

/**
 * Callback type for configuration change notifications.
 */
export type CredentialChangeCallback<PID extends SyncProviderId> =
  CredentialChangeHandler<PID, PrivateCfgByProviderId<PID>>;

/**
 * Store for managing sync provider credentials.
 *
 * This service replaces the legacy PFAPI-based storage with a dedicated
 * 'sup-sync' database. It includes automatic migration from the legacy
 * 'pf' database on first access.
 *
 * ## Migration Strategy
 * On first load for each provider:
 * 1. Check if credentials exist in new 'sup-sync' database
 * 2. If not, attempt to migrate from legacy 'pf' database
 * 3. Future operations use only the new database
 *
 * ## Key Format
 * Credentials are stored with keys: `PRIVATE_CFG_PREFIX + providerId`
 * (e.g., `__sp_cred_Dropbox`)
 */
export class SyncCredentialStore<
  PID extends SyncProviderId,
> implements SyncCredentialStorePort<PID, PrivateCfgByProviderId<PID>> {
  private static readonly L = 'SyncCredentialStore';

  private readonly _dbKey: string;
  private _privateCfgInMemory?: PrivateCfgByProviderId<PID>;
  private _db?: IDBPDatabase<SyncCredentialsDb>;
  private _initPromise?: Promise<void>;
  private _migrationAttempted = false;
  private _onChangeCallback?: CredentialChangeCallback<PID>;

  constructor(private readonly _providerId: PID) {
    this._dbKey = PRIVATE_CFG_PREFIX + _providerId;
  }

  /**
   * Sets a callback to be notified when configuration changes.
   */
  onConfigChange(callback: CredentialChangeCallback<PID>): void {
    this._onChangeCallback = callback;
  }

  /**
   * Loads the provider's private configuration.
   * Automatically migrates from legacy database if needed.
   */
  async load(): Promise<PrivateCfgByProviderId<PID> | null> {
    SyncLog.verbose(
      `${SyncCredentialStore.L}.${this.load.name}`,
      this._providerId,
      typeof this._privateCfgInMemory,
    );

    // Return cached config if available
    if (this._privateCfgInMemory) {
      return this._privateCfgInMemory;
    }

    try {
      const db = await this._ensureDb();

      // Try to load from new database
      let loadedConfig = (await db.get(
        SYNC_CREDENTIALS_STORE,
        this._dbKey,
      )) as PrivateCfgByProviderId<PID> | null;

      // If not found and not yet attempted migration, try legacy database
      if (!loadedConfig && !this._migrationAttempted) {
        loadedConfig = await this._migrateFromLegacyDb();
      }

      if (loadedConfig) {
        this._privateCfgInMemory = loadedConfig;
        // Diagnostic: surface encryptKey state on every fresh disk load.
        // The pair `(encryptKey=[empty], isEncryptionEnabled=true)` is the
        // smoking-gun signature for a silent credential drop that bounces a
        // long-offline client into the destructive force-overwrite recovery.
        // Length-only redaction is intentional — never log the key itself.
        const cfgWithEncryption = loadedConfig as {
          encryptKey?: string;
          isEncryptionEnabled?: boolean;
        };
        const encryptKeyInfo = cfgWithEncryption?.encryptKey
          ? `[length=${cfgWithEncryption.encryptKey.length}]`
          : '[empty]';
        SyncLog.normal(
          `${SyncCredentialStore.L}.load() loaded from disk`,
          this._providerId,
          `encryptKey=${encryptKeyInfo}`,
          `isEncryptionEnabled=${cfgWithEncryption?.isEncryptionEnabled === true}`,
        );
      }

      return loadedConfig ?? null;
    } catch (error) {
      SyncLog.critical(`Failed to load credentials: ${error}`);
      throw new Error(`Failed to load credentials: ${error}`);
    }
  }

  /**
   * Sets the complete provider's private configuration.
   */
  async setComplete(privateCfg: PrivateCfgByProviderId<PID>): Promise<void> {
    return this._save(privateCfg);
  }

  /**
   * Drops the in-memory copy so the next `load()` reads IndexedDB. The
   * database is shared across browser tabs but this cache is not: after
   * another tab rotates the token ("sign out other devices"), this tab
   * would otherwise keep serving — and eventually striking out and
   * clearing — the revoked token.
   */
  invalidateInMemoryCache(): void {
    this._privateCfgInMemory = undefined;
  }

  /**
   * Updates the provider's private configuration with partial data.
   */
  async updatePartial(updates: Partial<PrivateCfgByProviderId<PID>>): Promise<void> {
    const existing = await this.load();
    if (!existing) {
      throw new Error(
        `Cannot update credentials for ${this._providerId}: no existing config found`,
      );
    }
    return this._save({ ...existing, ...updates });
  }

  /**
   * Upserts the provider's private configuration with partial data.
   */
  async upsertPartial(updates: Partial<PrivateCfgByProviderId<PID>>): Promise<void> {
    const existing = await this.load();
    const privateCfg = existing
      ? { ...existing, ...updates }
      : (updates as PrivateCfgByProviderId<PID>);
    return this._save(privateCfg);
  }

  /**
   * Clears the provider's credentials.
   */
  async clear(): Promise<void> {
    SyncLog.normal(`${SyncCredentialStore.L}.clear()`, this._providerId);

    this._privateCfgInMemory = undefined;
    // Mark migration as attempted so a subsequent load() doesn't migrate old data in
    this._migrationAttempted = true;

    try {
      const db = await this._ensureDb();
      await db.delete(SYNC_CREDENTIALS_STORE, this._dbKey);
    } catch (error) {
      SyncLog.critical(`Failed to clear credentials: ${error}`);
      throw new Error(`Failed to clear credentials: ${error}`);
    }
  }

  /**
   * Initializes the database connection.
   */
  private async _init(): Promise<void> {
    if (this._initPromise) {
      return this._initPromise;
    }

    this._initPromise = this._doInit();
    return this._initPromise;
  }

  private async _doInit(): Promise<void> {
    try {
      this._db = await openSyncCredentialsDb();
      SyncLog.verbose(
        `[${SyncCredentialStore.L}] Database connection initialized for ${this._providerId}`,
      );
    } catch (e) {
      SyncLog.err(`[${SyncCredentialStore.L}] Failed to initialize database`, e);
      this._initPromise = undefined; // Allow retry
      throw e;
    }
  }

  private async _ensureDb(): Promise<IDBPDatabase<SyncCredentialsDb>> {
    if (!this._db) {
      await this._init();
    }
    if (!this._db) {
      throw new Error(`[${SyncCredentialStore.L}] Database not initialized`);
    }
    return this._db;
  }

  /**
   * Attempts to migrate credentials from the legacy 'pf' database.
   * Does not create the legacy database if it doesn't exist.
   */
  private async _migrateFromLegacyDb(): Promise<PrivateCfgByProviderId<PID> | null> {
    this._migrationAttempted = true;

    try {
      // Skip migration if legacy database doesn't exist
      if (typeof indexedDB?.databases === 'function') {
        const dbs = await indexedDB.databases();
        if (!dbs.some((db) => db.name === LEGACY_DB_NAME)) {
          return null;
        }
      } else {
        // Cannot safely check existence without risking DB creation; skip migration
        return null;
      }

      // Open legacy database without an upgrade handler to avoid creating stores
      const legacyDb = await openDB(LEGACY_DB_NAME);

      try {
        // Check if legacy store exists
        if (!legacyDb.objectStoreNames.contains(LEGACY_DB_STORE_NAME)) {
          return null;
        }

        // Try to load from legacy database
        const legacyConfig = (await legacyDb.get(
          LEGACY_DB_STORE_NAME,
          this._dbKey,
        )) as PrivateCfgByProviderId<PID>;

        if (legacyConfig) {
          SyncLog.normal(
            `[${SyncCredentialStore.L}] Migrating credentials for ${this._providerId} from legacy database`,
          );

          // Save to new database
          await this._save(legacyConfig);
          return legacyConfig;
        }

        return null;
      } finally {
        legacyDb.close();
      }
    } catch (error) {
      SyncLog.warn(
        `[${SyncCredentialStore.L}] Failed to migrate from legacy database (this is ok for new installs): ${error}`,
      );
      return null;
    }
  }

  /**
   * Internal method to save configuration.
   */
  private async _save(privateCfg: PrivateCfgByProviderId<PID>): Promise<void> {
    // Log the encryptKey being saved (redacted for security - just show length)
    const cfgWithRedacted = privateCfg as { encryptKey?: string };
    const encryptKeyInfo = cfgWithRedacted?.encryptKey
      ? `[length=${cfgWithRedacted.encryptKey.length}]`
      : '[not set]';
    SyncLog.normal(
      `${SyncCredentialStore.L}._save()`,
      this._providerId,
      `encryptKey=${encryptKeyInfo}`,
      `dbKey=${this._dbKey}`,
    );

    this._privateCfgInMemory = privateCfg;

    // Notify listeners of configuration change
    if (this._onChangeCallback) {
      this._onChangeCallback({
        providerId: this._providerId,
        privateCfg,
      });
    }

    try {
      const db = await this._ensureDb();
      await db.put(SYNC_CREDENTIALS_STORE, privateCfg, this._dbKey);
      SyncLog.normal(
        `${SyncCredentialStore.L}._save() SUCCESS`,
        this._providerId,
        `wrote to ${SYNC_CREDENTIALS_STORE}/${this._dbKey}`,
      );
    } catch (error) {
      SyncLog.critical(`Failed to save credentials: ${error}`);
      throw new Error(`Failed to save credentials: ${error}`);
    }
  }
}
