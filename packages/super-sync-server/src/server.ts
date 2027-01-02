import { getJwtSecret } from './auth';
import { captureOAuthRoutes } from './capture/capture-oauth.routes';
import * as fs from 'fs';
import Fastify, {
  FastifyError,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import helmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import * as path from 'path';
import {
  loadConfigFromEnv,
  ServerConfig,
  PrivacyConfig,
  isConsentRequired,
  isPrivateInstall,
  SERVER_TRUST_PROXY,
} from './config';
import { Logger } from './logger';
import { prisma, disconnectDb } from './db';
import websocket from '@fastify/websocket';
import { apiRoutes } from './api';
import { pageRoutes } from './pages';
import {
  syncRoutes,
  startCleanupJobs,
  stopCleanupJobs,
  initSyncService,
  getSyncService,
} from './sync';
import { wsRoutes } from './sync/websocket.routes';
import { connectRoutes } from './connect/connect.routes';
import {
  announceOwnerSetup,
  privateInstallRoutes,
} from './private-install/private-install.routes';
import { resolvePrivateInstall } from './private-install/private-install-mode';
import { RETENTION_DAYS } from './sync/sync.types';
import {
  getWsConnectionService,
  resetWsConnectionService,
} from './sync/services/websocket-connection.service';
import { testRoutes } from './test-routes';
import { captureMcpRoutes, captureRoutes } from './capture';

// HTML escape to prevent XSS in generated HTML
export const escapeHtml = (unsafe: string): string => {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
};

export const SERVER_HELMET_CONFIG = {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"], // Inline styles for HTML pages
      imgSrc: ["'self'", 'data:'],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"], // Prevent clickjacking
      formAction: ["'self'"],
      baseUri: ["'self'"],
    },
  },
};

/**
 * URL prefix of the web app in the bundled image (`--target bundle`, #9400), served
 * as static files from `public/app/`.
 */
export const WEB_APP_PATH_PREFIX = '/app/';

/** Whether this image bundles the web app (`--target bundle`): `public/app/index.html`. */
export const hasBundledWebApp = (publicDir: string): boolean =>
  fs.existsSync(path.join(publicDir, 'app', 'index.html'));

/** Whether a request targets the bundled web app's static files. */
export const isWebAppRequest = (method: string, rawUrl: string): boolean =>
  (method === 'GET' || method === 'HEAD') &&
  rawUrl.split('?', 1)[0].startsWith(WEB_APP_PATH_PREFIX);

/**
 * Header CSP for the bundled web app. The server's own policy (`script-src 'self'`,
 * `img-src 'self' data:`, `default-src 'self'`) cannot run the app: it blocks the
 * inline bootstrap scripts in index.html (the main stylesheet then stays
 * `media="print"`), and would also block every integration and non-SuperSync sync
 * provider (cross-origin `connect-src`), remote images and plugins (`unsafe-eval`).
 * The app ships its own policy as a `<meta>` tag in src/index.html — the one it runs
 * under everywhere else — so this header only adds what a meta tag cannot express or
 * the app does not set, and never narrows the app's policy.
 */
export const WEB_APP_CSP = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'";

/**
 * Replaces two helmet headers on responses for the bundled web app: the CSP (see
 * WEB_APP_CSP), and COOP `same-origin`, which would cut the `window.opener` link a
 * plugin's OAuth popup posts its result through once it returns from the provider.
 */
export const addWebAppCspHook = (fastify: FastifyInstance, publicDir: string): void => {
  if (!hasBundledWebApp(publicDir)) {
    return;
  }
  fastify.addHook('onSend', async (req, reply, payload) => {
    if (isWebAppRequest(req.method, req.url)) {
      reply.header('content-security-policy', WEB_APP_CSP);
      reply.header('cross-origin-opener-policy', 'same-origin-allow-popups');
    }
    return payload;
  });
};

/**
 * Sends `/app` to `/app/`. Without the slash, @fastify/static would serve the
 * app's index.html at `/app` under the server's strict CSP (`isWebAppRequest`
 * matches `/app/` only), and the app would render unstyled. Registered only
 * when the image bundles the web app.
 */
export const addWebAppRedirect = (fastify: FastifyInstance, publicDir: string): void => {
  if (!hasBundledWebApp(publicDir)) {
    return;
  }
  const redirect = async (
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply> => {
    const queryIndex = req.url.indexOf('?');
    const query = queryIndex === -1 ? '' : req.url.slice(queryIndex);
    return reply.redirect(`${WEB_APP_PATH_PREFIX}${query}`, 301);
  };
  fastify.get(WEB_APP_PATH_PREFIX.slice(0, -1), redirect);
};

export const RATE_LIMIT_CONFIG = {
  max: 500,
  timeWindow: '15 minutes',
};

/**
 * Rate limit for this image. With the bundled web app, its static files are
 * exempt: one app load plus its service worker's prefetch is ~230 requests, so
 * two reloads would lock the client out of the sync API for 15 minutes. Without
 * it (the hosted image), nothing is exempt and `/app/` counts like any path.
 */
export const getRateLimitConfig = (
  publicDir: string,
): typeof RATE_LIMIT_CONFIG & { allowList?: (req: FastifyRequest) => boolean } =>
  hasBundledWebApp(publicDir)
    ? {
        ...RATE_LIMIT_CONFIG,
        allowList: (req: FastifyRequest): boolean => isWebAppRequest(req.method, req.url),
      }
    : RATE_LIMIT_CONFIG;

/**
 * Helmet config for the deployment's public URL.
 *
 * Helmet's default CSP adds `upgrade-insecure-requests`, which makes the
 * browser fetch every same-origin asset over https. On a plain-HTTP
 * deployment (e.g. a LAN IP) that breaks every page, so the directive is
 * dropped when PUBLIC_URL is http:// (#10023). This never weakens a
 * production server: config.ts refuses to boot with a non-https PUBLIC_URL
 * when NODE_ENV=production.
 */
export const getServerHelmetConfig = (publicUrl: string) => {
  if (!/^http:\/\//i.test(publicUrl)) {
    return SERVER_HELMET_CONFIG;
  }
  const { contentSecurityPolicy } = SERVER_HELMET_CONFIG;
  return {
    ...SERVER_HELMET_CONFIG,
    contentSecurityPolicy: {
      ...contentSecurityPolicy,
      directives: { ...contentSecurityPolicy.directives, upgradeInsecureRequests: null },
    },
  };
};

/**
 * Picks the log level for a Fastify-handled error. 5xx → error (with stack);
 * WS-upgrade 429s → debug (storm tail from pre-18.6.0 clients that reconnect
 * on any close; the cooldown WARN+summary in WebSocketConnectionService is
 * the actionable signal, the rate-limit 429s only add flood). Everything
 * else → warn. Exact-matches /api/sync/ws (strips ?query + trailing slashes)
 * so future siblings like /api/sync/ws-status do not silently inherit
 * debug-only behavior. statusCode gate short-circuits the path-normalize on
 * the ~99% of error responses that aren't 429.
 */
export const pickErrorLogLevel = (
  url: string,
  statusCode: number,
): 'error' | 'warn' | 'debug' => {
  if (statusCode >= 500) return 'error';
  if (statusCode === 429 && url.split('?', 1)[0].replace(/\/+$/, '') === '/api/sync/ws') {
    return 'debug';
  }
  return 'warn';
};

export const sanitizeRequestUrlForLog = (rawUrl: string): string => {
  const queryStart = rawUrl.indexOf('?');
  return queryStart === -1 ? rawUrl : `${rawUrl.slice(0, queryStart)}?redacted`;
};

export const createListenOptions = (
  config: Pick<ServerConfig, 'port' | 'host'>,
): { port: number; host: string } => ({
  port: config.port,
  host: config.host,
});

/**
 * Locates a directory at the package root.
 *
 * `__dirname` is `dist/src` in the built image but `src` under ts-node/vitest, so a single
 * relative path is wrong for one of them — `../../public` silently resolved to a
 * nonexistent `packages/public` in dev, which meant the generated pages were never
 * written there at all. Probing both keeps dev, tests and the image on the same directory.
 */
const resolvePackageDir = (name: string): string => {
  const candidates = [
    path.join(__dirname, '../..', name), // dist/src/ -> <pkg>/<name>
    path.join(__dirname, '..', name), // src/      -> <pkg>/<name>
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
};

/**
 * Directory served unauthenticated at `/`.
 *
 * Packaged deployments (e.g. NixOS) keep the package directory read-only. Setting
 * SUPERSYNC_PUBLIC_DIR redirects the entire served directory to a writable path;
 * generated legal pages are written there too. Because it replaces the shipped
 * `public/`, the directory must contain a copy of the shipped `public/` contents
 * (refreshed on every start or upgrade, as the Helm chart's `copy-public` init
 * container does). Relative paths resolve against the process working directory.
 */
const resolvePublicDir = (): string => {
  const override = process.env.SUPERSYNC_PUBLIC_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return resolvePackageDir('public');
};

/**
 * Ensures the public directory exists and refuses to serve DATA_DIR (or a parent of
 * it) unauthenticated at `/`: DATA_DIR holds the generated jwt-secret and other
 * server state when JWT_SECRET_AUTOGENERATE=true.
 */
const preparePublicDir = (dataDir: string): void => {
  const publicDir = resolvePublicDir();
  if (!fs.existsSync(publicDir)) {
    fs.mkdirSync(publicDir, { recursive: true });
    Logger.info(`Created public directory: ${publicDir}`);
  }

  const resolvedPublic = fs.realpathSync(publicDir);
  const resolvedData = fs.realpathSync(dataDir);
  const relativeData = path.relative(resolvedPublic, resolvedData);
  const dataInsidePublic =
    relativeData === '' ||
    (relativeData !== '..' &&
      !relativeData.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativeData));
  if (dataInsidePublic) {
    throw new Error(
      `Refusing to start: the public directory (${publicDir}) must not be the same as ` +
        `or contain DATA_DIR (${dataDir}); it is served unauthenticated at / and would ` +
        'expose server data such as jwt-secret. Set SUPERSYNC_PUBLIC_DIR to a directory ' +
        'outside DATA_DIR.',
    );
  }
};

/** Values of PRIVACY_DATA_REGION that entitle an instance to show the EU-hosting badge. */
const EU_DATA_REGIONS = new Set(['EU', 'EEA']);

/** Generous for a legal document; small enough that a stray large file cannot fill the volume. */
const MAX_OPERATOR_TERMS_BYTES = 2 * 1024 * 1024;

/**
 * Templates deliberately live outside `public/`. `@fastify/static` serves that directory
 * wholesale, so a template kept there is fetchable at `/privacy.template.html` — meaning an
 * instance that correctly refuses to publish a policy would still serve the policy text.
 */
const resolveTemplateDir = (): string => resolvePackageDir('templates');

/**
 * Drops `<!-- OPTIONAL:NAME -->…<!-- /OPTIONAL:NAME -->` sections whose name is not in
 * `keep`, and unwraps the markers of the ones that are. Lets one shipped template serve
 * operators who have a hosting provider or a named supervisory authority and operators
 * who have neither, without emitting a claim that is false for the other.
 */
const applyOptionalBlocks = (html: string, keep: ReadonlySet<string>): string =>
  // Recursive rather than looping to a fixed point: String.replace does not re-scan its own
  // replacement, so a kept block's body must be processed explicitly or a nested marker
  // (the terms link inside the consent block) survives as a literal comment in the served
  // page. Recursion follows the nesting and terminates with it — no convergence argument.
  html.replace(
    /[^\S\n]*<!-- OPTIONAL:([A-Z_]+) -->\n?([\s\S]*?)[^\S\n]*<!-- \/OPTIONAL:\1 -->\n?/g,
    (_match, name: string, body: string) =>
      keep.has(name) ? applyOptionalBlocks(body, keep) : '',
  );

/**
 * Substitutes `{{ TOKEN }}` placeholders, HTML-escaping every value.
 *
 * One pass with a function replacer, deliberately. A per-token chain of
 * `.replace(re, string)` calls interprets `$&`, `` $` `` and `$'` in the *value* as
 * replacement patterns — and `escapeHtml` manufactures them, since it rewrites `'` into
 * `&#039;`. That spliced the document into its own `<address>` element. It also let an
 * earlier substitution's output be re-scanned by a later one.
 *
 * An unknown token throws instead of rendering `{{ FOO }}` into a published legal page —
 * the same class of defect as the `PRIVACY_ADDRESS_STREET` placeholder that was read from
 * the environment but had no token in the template.
 */
const substituteTokens = (html: string, values: Record<string, string>): string =>
  html.replace(/\{\{\s*([A-Z_]+)\s*\}\}/g, (_match, key: string) => {
    const value = values[key];
    if (value === undefined) {
      throw new Error(`Unresolved template token {{ ${key} }}`);
    }
    return escapeHtml(value);
  });

/** Fails the boot rather than serving a legal page with a marker or placeholder in it. */
const assertFullyRendered = (html: string, source: string): void => {
  const residue = html.match(/OPTIONAL:[A-Z_]*|\{\{[^}]*\}\}/);
  if (residue) {
    throw new Error(`Unrendered template residue in ${source}: ${residue[0]}`);
  }
};

/**
 * Renders `privacy.html` from the shipped template.
 *
 * Returns whether a policy was written. When the operator has not identified themselves
 * as the controller we deliberately generate nothing: a policy naming "[Contact Name]" —
 * or worse, inherited boilerplate about someone else's hosting provider — is a false
 * legal statement published in the operator's name. A 404 is the honest failure.
 */
const generatePrivacyHtml = (
  privacy: PrivacyConfig | undefined,
  options: { isCaptureEnabled: boolean },
): boolean => {
  const publicDir = resolvePublicDir();
  const templatePath = path.join(resolveTemplateDir(), 'privacy.template.html');
  const outputPath = path.join(publicDir, 'privacy.html');

  // Stale output from an earlier, configured boot must not survive a reconfiguration.
  if (fs.existsSync(outputPath)) {
    fs.rmSync(outputPath);
  }

  if (!fs.existsSync(templatePath)) {
    // A configured operator with no template is a broken deployment, not a choice. Failing
    // loudly beats booting healthy-but-quiet with the policy silently unpublished.
    if (privacy) {
      throw new Error(
        `privacy.template.html not found at ${templatePath}, but PRIVACY_* is configured. ` +
          'Refusing to start rather than silently withhold the privacy policy.',
      );
    }
    Logger.warn('privacy.template.html not found, skipping generation');
    return false;
  }

  if (!privacy) {
    Logger.warn(
      'No PRIVACY_* configuration set: /privacy.html and the registration consent ' +
        'notice are disabled. Set PRIVACY_CONTACT_NAME, PRIVACY_ADDRESS_STREET, ' +
        'PRIVACY_ADDRESS_CITY, PRIVACY_ADDRESS_COUNTRY and PRIVACY_CONTACT_EMAIL to ' +
        'publish a privacy policy naming you as the controller.',
    );
    return false;
  }

  const keep = new Set<string>([
    privacy.hostingProvider ? 'HOSTING' : 'NO_HOSTING',
    ...(privacy.supervisoryAuthority ? ['AUTHORITY'] : []),
    // Describes the AI assistant connector only where it can be used.
    ...(options.isCaptureEnabled ? ['CAPTURE'] : []),
  ]);

  // Only tokens whose block survived are supplied; an unused one would be an unresolved
  // token, and substituteTokens turns that into a boot failure rather than a published
  // placeholder.
  const html = substituteTokens(
    applyOptionalBlocks(fs.readFileSync(templatePath, 'utf-8'), keep),
    {
      PRIVACY_CONTACT_NAME: privacy.contactName,
      PRIVACY_ADDRESS_STREET: privacy.addressStreet,
      PRIVACY_ADDRESS_CITY: privacy.addressCity,
      PRIVACY_ADDRESS_COUNTRY: privacy.addressCountry,
      PRIVACY_CONTACT_EMAIL: privacy.contactEmail,
      ...(privacy.hostingProvider
        ? { PRIVACY_HOSTING_PROVIDER: privacy.hostingProvider }
        : {}),
      ...(privacy.supervisoryAuthority
        ? { PRIVACY_SUPERVISORY_AUTHORITY: privacy.supervisoryAuthority }
        : {}),
      // Unclaimed captures are removed by the same retention as stored ops.
      ...(options.isCaptureEnabled
        ? { CAPTURE_RETENTION_DAYS: String(RETENTION_DAYS) }
        : {}),
    },
  );
  assertFullyRendered(html, 'privacy.html');

  fs.writeFileSync(outputPath, html);
  Logger.info('Generated privacy.html from template');
  return true;
};

/**
 * Renders `index.html` from its template, keeping the legal-consent block only when legal
 * pages actually exist to link to. The generic image ships no Terms of Service, so an
 * unconfigured instance must not ask its users to accept one.
 */
const generateIndexHtml = (options: {
  hasPrivacyPolicy: boolean;
  hasOperatorTerms: boolean;
  dataRegion?: string;
  privateInstall?: boolean;
}): void => {
  const publicDir = resolvePublicDir();
  const templatePath = path.join(resolveTemplateDir(), 'index.template.html');
  const outputPath = path.join(publicDir, 'index.html');

  if (!fs.existsSync(templatePath)) {
    Logger.warn('index.template.html not found, skipping generation');
    return;
  }

  // The consent notice hangs off the privacy policy: without one there is nothing an
  // operator can lawfully ask consent to. The Terms link is separately optional so an
  // instance with a policy but no operator-supplied terms does not link to a 404.
  const keep = new Set<string>();
  if (options.hasPrivacyPolicy) {
    keep.add('LEGAL_CONSENT');
    if (options.hasOperatorTerms) keep.add('LEGAL_TERMS');
  }
  // The badge names the EU specifically, so only an EU/EEA operator may show it.
  if (EU_DATA_REGIONS.has(options.dataRegion?.trim().toUpperCase() ?? '')) {
    keep.add('EU_BADGE');
  }
  // Without SMTP the page offers owner setup and invites instead of email sign-up.
  keep.add(options.privateInstall ? 'PRIVATE_INSTALL' : 'EMAIL_AUTH');
  // Only the bundled image (`--target bundle`) ships the web app in public/app/ (#9400).
  if (hasBundledWebApp(publicDir)) {
    keep.add('WEB_APP');
  }
  const html = applyOptionalBlocks(fs.readFileSync(templatePath, 'utf-8'), keep);
  assertFullyRendered(html, 'index.html');
  fs.writeFileSync(outputPath, html);
  Logger.info('Generated index.html from template');
};

/**
 * Copies operator-supplied legal pages from `<dataDir>/legal/` into the served directory.
 * This is how an operator publishes their own Terms of Service: the image deliberately
 * ships none, because ours name German law, a Leipzig venue and our own contact address.
 */
const installOperatorLegalPages = (dataDir: string): boolean => {
  const publicDir = resolvePublicDir();
  const sourcePath = path.join(dataDir, 'legal', 'terms.html');
  const outputPath = path.join(publicDir, 'terms.html');

  if (fs.existsSync(outputPath)) {
    fs.rmSync(outputPath);
  }

  // lstat, not existsSync: copyFileSync follows symlinks, and the destination is served
  // unauthenticated at /terms.html. A symlink pointing at the server's .env would publish it.
  const stat = fs.lstatSync(sourcePath, { throwIfNoEntry: false });
  if (!stat) {
    return false;
  }
  if (!stat.isFile()) {
    Logger.warn(
      `Ignoring ${sourcePath}: not a regular file. Symlinks are refused because the copy ` +
        'is served publicly at /terms.html.',
    );
    return false;
  }
  if (stat.size > MAX_OPERATOR_TERMS_BYTES) {
    Logger.warn(
      `Ignoring ${sourcePath}: ${stat.size} bytes exceeds the ${MAX_OPERATOR_TERMS_BYTES}-byte limit.`,
    );
    return false;
  }

  fs.copyFileSync(sourcePath, outputPath);
  Logger.info('Installed operator-supplied terms.html');
  return true;
};

export { ServerConfig, loadConfigFromEnv, SERVER_TRUST_PROXY };

export const createServer = (
  config: Partial<ServerConfig> = {},
): {
  fastifyServer?: FastifyInstance;
  start: () => Promise<string>;
  stop: () => Promise<void>;
} => {
  const fullConfig = loadConfigFromEnv(config);
  initSyncService();

  // Ensure data directory exists
  if (!fs.existsSync(fullConfig.dataDir)) {
    fs.mkdirSync(fullConfig.dataDir, { recursive: true });
    Logger.info(`Created data directory: ${fullConfig.dataDir}`);
  }

  // Resolve/create the served public directory and refuse to expose DATA_DIR through it.
  preparePublicDir(fullConfig.dataDir);

  // Generate the legal pages, then tell the API whether consent can be required at all.
  // Order matters: index.html must reflect the pages that were actually written.
  const hasPrivacyPolicy = generatePrivacyHtml(fullConfig.privacy, {
    isCaptureEnabled: fullConfig.captureConnectorEnabled,
  });
  const hasOperatorTerms = installOperatorLegalPages(fullConfig.dataDir);
  const renderIndex = (privateInstall: boolean): void =>
    generateIndexHtml({
      hasPrivacyPolicy,
      hasOperatorTerms,
      dataRegion: fullConfig.dataRegion,
      privateInstall,
    });
  // From the config alone; start() re-renders if the database says otherwise.
  renderIndex(isPrivateInstall(fullConfig));

  let fastifyServer: FastifyInstance | undefined;

  return {
    get fastifyServer() {
      return fastifyServer;
    },
    start: async (): Promise<string> => {
      const privateInstall = await resolvePrivateInstall(fullConfig);
      if (!privateInstall && isPrivateInstall(fullConfig)) renderIndex(false);

      fastifyServer = Fastify({
        logger: false, // We use our own logger
        bodyLimit: 20 * 1024 * 1024, // 20MB - needed for large imports
        // Add explicit timeouts for long-running operations
        connectionTimeout: 90000, // 90s - match client timeout
        requestTimeout: 80000, // 80s - must exceed DB timeout (60s) but be less than Caddy (85s)
        trustProxy: fullConfig.trustProxy,
      });

      // Sanitize 5xx responses so internal details (e.g. raw Prisma errors
      // exposing DB hostnames or ORM call shapes) never reach clients/log
      // exports. 4xx errors are passed through — those are typically Fastify
      // validation messages or auth failures that are safe and actionable.
      fastifyServer.setErrorHandler((error: FastifyError, req, reply) => {
        const statusCode = error.statusCode ?? 500;
        const sanitizedUrl = sanitizeRequestUrlForLog(req.url);
        const logMessage = `Request failed ${statusCode} ${req.method} ${sanitizedUrl}: ${error.name}: ${error.message}`;
        const level = pickErrorLogLevel(req.url, statusCode);
        if (level === 'error') {
          Logger.error(logMessage, error.stack);
        } else if (level === 'debug') {
          Logger.debug(logMessage);
        } else {
          Logger.warn(logMessage);
        }
        if (statusCode >= 500) {
          return reply.status(500).send({
            statusCode: 500,
            error: 'Internal Server Error',
          });
        }
        return reply.send(error);
      });

      // Security Headers
      await fastifyServer.register(helmet, getServerHelmetConfig(fullConfig.publicUrl));

      // The bundled web app runs under its own CSP (see WEB_APP_CSP).
      addWebAppCspHook(fastifyServer, resolvePublicDir());

      // Rate Limiting (prevent brute force)
      if (!fullConfig.testMode?.enabled) {
        await fastifyServer.register(rateLimit, getRateLimitConfig(resolvePublicDir()));
      }

      // CORS Configuration
      // Supports both string origins and RegExp patterns
      if (fullConfig.cors.enabled) {
        const hasWildcard = fullConfig.cors.allowedOrigins?.some((o) => o === '*');
        await fastifyServer.register(cors, {
          origin: hasWildcard ? true : fullConfig.cors.allowedOrigins,
          methods: ['GET', 'HEAD', 'PUT', 'POST', 'DELETE', 'OPTIONS'],
          allowedHeaders: [
            'Authorization',
            'Content-Type',
            'Content-Encoding',
            'Content-Transfer-Encoding', // Used by some HTTP clients for binary/base64 payloads
            'X-Expected-Rev',
            'X-Force-Overwrite',
            'X-Requested-With',
          ],
          exposedHeaders: ['X-Rev', 'X-Updated-At'],
          credentials: true,
          maxAge: 86400,
          preflight: true,
        });
      }

      // Serve static files
      await fastifyServer.register(fastifyStatic, {
        root: resolvePublicDir(),
        prefix: '/',
      });
      addWebAppRedirect(fastifyServer, resolvePublicDir());

      // WebSocket support for real-time sync notifications
      // maxPayload: clients send app-level pongs (~20 bytes) and presence
      // messages (encrypted envelope + JSON wrapper, typically <1 KB). Must
      // stay >= MAX_PRESENCE_PAYLOAD_BYTES in websocket-connection.service.ts —
      // an undersized frame limit errors the WHOLE socket (sync included)
      // instead of just dropping the presence message.
      await fastifyServer.register(websocket, {
        options: { maxPayload: 8192 },
      });

      // Health Check - verifies database connectivity
      // Exempt from rate limiting (Kubernetes probes hit this every 5-15s)
      fastifyServer.get('/health', { config: { rateLimit: false } }, async (_, reply) => {
        try {
          // Simple query to verify DB is responsive
          await prisma.$queryRaw`SELECT 1`;
          const wsConnections = getWsConnectionService().getConnectionCount();
          return { status: 'ok', db: 'connected', wsConnections };
        } catch (err) {
          Logger.error('Health check failed: DB not responsive', err);
          return reply.status(503).send({
            status: 'error',
            db: 'disconnected',
            message: 'Database not responsive',
          });
        }
      });

      // Liveness - process health only, deliberately free of dependency checks.
      // Restarting the process cannot fix a database that is down, and the restart
      // lands a cold start exactly when the database comes back; on this chart it
      // also drops every client's live-sync websocket, since replicaCount > 1 is
      // rejected and there is no failover. Answering here still proves the event
      // loop is responsive. Exempt from rate limiting like /health, as probes are
      // frequent.
      fastifyServer.get('/live', { config: { rateLimit: false } }, async () => ({
        status: 'ok',
      }));

      // Unauthenticated on purpose: the app asks before the user has a
      // Plainspace account, and the address is public anyway.
      fastifyServer.get('/api/server-info', async () => ({
        plainspaceUrl: fullConfig.plainspaceUrl,
      }));

      // API Routes
      await fastifyServer.register(apiRoutes, {
        prefix: '/api',
        requireTermsConsent: isConsentRequired(fullConfig),
        privateInstall,
      });

      // No SMTP: owner setup code and invite links instead of email sign-up (#10591)
      if (privateInstall) {
        await fastifyServer.register(privateInstallRoutes, {
          prefix: '/api',
          publicUrl: fullConfig.publicUrl,
          requireTermsConsent: isConsentRequired(fullConfig),
        });
      }

      // Sync Routes (operation-based sync)
      await fastifyServer.register(syncRoutes, { prefix: '/api/sync' });

      // WebSocket routes for real-time sync notifications
      await fastifyServer.register(wsRoutes, { prefix: '/api/sync' });

      // Browser sign-in of new devices; the app falls back to token paste without it
      await fastifyServer.register(connectRoutes, { prefix: '/api/connect' });

      // Agent task capture: public /mcp for assistants, /api/capture for the app
      if (fullConfig.captureConnectorEnabled) {
        await fastifyServer.register(captureMcpRoutes, {
          publicUrl: fullConfig.publicUrl,
        });
        await fastifyServer.register(captureOAuthRoutes, {
          publicUrl: fullConfig.publicUrl,
          signingKey: getJwtSecret(),
          clients: fullConfig.captureOAuthClients,
          review: fullConfig.captureReview,
        });
        if (fullConfig.captureReview) {
          Logger.warn(
            'CAPTURE_REVIEW_* is set: a reusable reviewer code can connect assistants ' +
              'to one demo account. Unset it once directory review is done.',
          );
        }
        await fastifyServer.register(captureRoutes, { prefix: '/api/capture' });
      }

      // Test Routes (only in test mode)
      if (fullConfig.testMode?.enabled) {
        await fastifyServer.register(testRoutes, { prefix: '/api/test' });
        Logger.warn('TEST MODE ENABLED - Test routes available at /api/test/*');
      }

      // Page Routes
      await fastifyServer.register(pageRoutes, { prefix: '/' });

      // Start cleanup jobs
      startCleanupJobs();

      // Start WebSocket heartbeat. It also refreshes the device row of every live
      // socket, so a long-lived read-only connection is not pruned as stale.
      getWsConnectionService().startHeartbeat((userId, clientId) =>
        getSyncService().touchDevice(userId, clientId),
      );

      try {
        const address = await fastifyServer.listen(createListenOptions(fullConfig));
        // Self-hosters on :latest otherwise cannot tell which build they run (#9181).
        Logger.info(
          `Server started on ${address} (revision ${process.env.SUPERSYNC_REVISION || 'unknown'})`,
        );
        // After the start line, so the setup code is not buried above it.
        if (privateInstall) await announceOwnerSetup(fullConfig.publicUrl);
        return address;
      } catch (err) {
        Logger.error('Failed to start server:', err);
        throw err;
      }
    },
    stop: async (): Promise<void> => {
      // Stop WebSocket connections
      resetWsConnectionService();
      stopCleanupJobs();
      if (fastifyServer) {
        await fastifyServer.close();
        fastifyServer = undefined;
      }
      await disconnectDb();
    },
  };
};
