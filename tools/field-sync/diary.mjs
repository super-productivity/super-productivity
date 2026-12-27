// What should have come out? Does everything that is in the diaries of all devices again, in
// the order of time, on one device without sync, and prints what each device shows
// differently. Needs the trial app: npm run field-sync:web
//   npm run field-sync:diary -- diary-a.json diary-b.json
// On each device, in the console: `await fieldSync.diary.start()` at the beginning, and
// `await fieldSync.diary.save()` once everything has synced.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const files = process.argv.slice(2);
if (!files.length) throw new Error('Name the diaries: diary-a.json diary-b.json');
const diaries = files.map((file) => JSON.parse(readFileSync(file, 'utf8')));
const browser = await chromium.launch(
  process.env.BROWSER_BIN ? { executablePath: process.env.BROWSER_BIN } : {},
);
try {
  const page = await browser.newPage({
    timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
    serviceWorkers: 'block',
  });
  await page.addInitScript(() => {
    for (const key of ['SUP_ONBOARDING_PRESET_DONE', 'SUP_EXAMPLE_TASKS_CREATED'])
      localStorage.setItem(key, 'true');
  });
  await page.goto(process.env.APP_URL ?? 'http://localhost:4343');
  await page.waitForFunction(() => !!globalThis.fieldSync?.diary);
  await page.waitForTimeout(3000);
  const found = await page.evaluate((all) => fieldSync.diary.replay(all), diaries);
  const count = diaries.reduce((n, { entries }) => n + entries.length, 0);
  console.log(`${count} actions of ${diaries.length} device(s), done again without sync`);
  for (const [device, list] of Object.entries(found)) {
    console.log(`\n${device}: ${list.length || 'no'} differences (device | expected)`);
    for (const line of list.slice(0, 60)) console.log(`  ${line}`);
  }
} finally {
  await browser.close();
}
