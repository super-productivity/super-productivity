import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  addWebAppCspHook,
  getServerHelmetConfig,
  isWebAppRequest,
  RATE_LIMIT_CONFIG,
  WEB_APP_CSP,
} from '../src/server';

/**
 * The bundled image (#9400) serves the web app from public/app/. Built the way
 * createServer() registers helmet, the CSP hook, the rate limit and static files.
 */
describe('bundled web app serving', () => {
  let app: FastifyInstance;
  let publicDir: string;

  beforeAll(async () => {
    publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supersync-webapp-'));
    fs.mkdirSync(path.join(publicDir, 'app'));
    fs.writeFileSync(path.join(publicDir, 'app', 'index.html'), '<!doctype html>app');
    fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html>landing');

    app = Fastify();
    await app.register(helmet, getServerHelmetConfig('https://sync.example.com'));
    addWebAppCspHook(app);
    await app.register(rateLimit, { ...RATE_LIMIT_CONFIG, max: 3 });
    await app.register(fastifyStatic, { root: publicDir, prefix: '/' });
    app.post('/api/login', async () => ({ ok: true }));
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    fs.rmSync(publicDir, { recursive: true, force: true });
  });

  it('serves the app under its own CSP', async () => {
    const res = await app.inject({ method: 'GET', url: '/app/' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('app');
    expect(res.headers['content-security-policy']).toBe(WEB_APP_CSP);
    // the other helmet headers stay
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it("keeps the server's CSP everywhere else", async () => {
    const res = await app.inject({ method: 'GET', url: '/' });
    expect(res.headers['content-security-policy']).toContain("script-src 'self'");
    const notFound = await app.inject({ method: 'GET', url: '/apple' });
    expect(notFound.headers['content-security-policy']).toContain("script-src 'self'");
  });

  it('does not count app files against the rate limit', async () => {
    for (let i = 0; i < 10; i++) {
      const res = await app.inject({ method: 'GET', url: '/app/index.html' });
      expect(res.statusCode).toBe(200);
    }
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      codes.push((await app.inject({ method: 'POST', url: '/api/login' })).statusCode);
    }
    expect(codes).toContain(429);
  });

  it('matches only GET/HEAD requests below /app/', () => {
    expect(isWebAppRequest('GET', '/app/main.js')).toBe(true);
    expect(isWebAppRequest('HEAD', '/app/?x=1')).toBe(true);
    expect(isWebAppRequest('POST', '/app/main.js')).toBe(false);
    expect(isWebAppRequest('GET', '/app.js')).toBe(false);
    expect(isWebAppRequest('GET', '/api/app/')).toBe(false);
  });
});
