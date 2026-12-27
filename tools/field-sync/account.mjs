// Makes a test account on the trial server and prints what to enter in the app.
//   npm run field-sync:account [-- <name>]
const server = process.env.SUPERSYNC_URL ?? 'http://localhost:1901';
const name = process.argv[2] ?? `trial-${Date.now()}`;
const response = await fetch(`${server}/api/test/create-user`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: `${name}@trial.local`, password: 'TestPassword123!' }),
}).catch(() => undefined);
if (!response?.ok) {
  console.error(`No answer from ${server}. Start it: npm run field-sync:server -- start`);
  process.exit(1);
}
const { token } = await response.json();
console.log(`In the app, on every device: Settings > Sync & Backup > Super Sync
  Server URL (under "Advanced"):  ${server}
  Access token:                   ${token}
Then choose a password for the encryption: the same one on every device.`);
