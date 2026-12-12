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
  addWebAppRedirect,
  getRateLimitConfig,
  getServerHelmetConfig,
  isWebAppRequest,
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
    addWebAppCspHook(app, publicDir);
    await app.register(rateLimit, { ...getRateLimitConfig(publicDir), max: 3 });
    await app.register(fastifyStatic, { root: publicDir, prefix: '/' });
    addWebAppRedirect(app, publicDir);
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
    // plugin OAuth popups report back through window.opener
    expect(res.headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups');
    // the other helmet headers stay
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('redirects /app to /app/ so the app never loads under the strict CSP', async () => {
    const res = await app.inject({ method: 'GET', url: '/app?x=1' });
    expect(res.statusCode).toBe(301);
    expect(res.headers.location).toBe('/app/?x=1');
    const head = await app.inject({ method: 'HEAD', url: '/app' });
    expect(head.statusCode).toBe(301);
  });

  it('does not add the redirect when the image has no web app', async () => {
    const bare = Fastify();
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supersync-noapp-'));
    addWebAppRedirect(bare, emptyDir);
    await bare.ready();
    expect((await bare.inject({ method: 'GET', url: '/app' })).statusCode).toBe(404);
    await bare.close();
    fs.rmSync(emptyDir, { recursive: true, force: true });
  });

  it('exempts and relaxes nothing under /app/ when the image has no web app', async () => {
    // The hosted image: /app/ is an ordinary (404) path, rate-limited and strict.
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supersync-noapp-'));
    const bare = Fastify();
    await bare.register(helmet, getServerHelmetConfig('https://sync.example.com'));
    addWebAppCspHook(bare, emptyDir);
    await bare.register(rateLimit, { ...getRateLimitConfig(emptyDir), max: 3 });
    await bare.register(fastifyStatic, { root: emptyDir, prefix: '/' });
    await bare.ready();
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await bare.inject({ method: 'GET', url: '/app/main.js' });
      codes.push(res.statusCode);
      if (res.statusCode === 404) {
        expect(res.headers['content-security-policy']).toContain("script-src 'self'");
        expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
      }
    }
    expect(codes).toContain(429);
    await bare.close();
    fs.rmSync(emptyDir, { recursive: true, force: true });
  });

  it("keeps the server's CSP everywhere else", async () => {
    const res = await app.inject({ method: 'GET', url: '/' });
    expect(res.headers['content-security-policy']).toContain("script-src 'self'");
    expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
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
