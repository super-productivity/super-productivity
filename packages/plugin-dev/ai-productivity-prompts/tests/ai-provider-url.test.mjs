import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import ts from 'typescript';

const utilsSource = await readFile(new URL('../src/utils.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(utilsSource, {
  compilerOptions: {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2022,
  },
});
const utils = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);
const manifest = JSON.parse(
  await readFile(new URL('../src/manifest.json', import.meta.url), 'utf8'),
);

const prompt = 'Plan: Café — 25% / safe? one-two.\nKeep newlines.';

for (const [providerId, expectedBaseUrl] of [
  ['chatgpt', 'https://chatgpt.com/'],
  ['claude', 'https://claude.ai/new'],
  ['perplexity', 'https://www.perplexity.ai/search'],
  ['mistral', 'https://chat.mistral.ai/chat'],
]) {
  test(`creates a ${providerId} URL with the original prompt`, () => {
    const url = new URL(utils.createAIProviderUrl(providerId, prompt));

    assert.equal(`${url.origin}${url.pathname}`, expectedBaseUrl);
    assert.equal(url.searchParams.get('q'), prompt);
  });
}

test('opens Gemini without putting the prompt in the URL', () => {
  const url = new URL(utils.createAIProviderUrl('gemini', prompt));

  assert.equal(url.href, 'https://gemini.google.com/app');
});

test('declares every AI destination and the data sent to it', () => {
  const providerHosts = utils.AI_PROVIDERS.map(({ url }) => new URL(url).hostname).sort();
  const destinations = manifest.dataSharing;
  const declaredHosts = destinations.flatMap(({ hosts }) => hosts).sort();

  assert.deepEqual(declaredHosts, providerHosts);
  for (const destination of destinations) {
    assert.ok(destination.data.includes('taskTitles'));
    assert.ok(destination.data.includes('userText'));
  }
});
