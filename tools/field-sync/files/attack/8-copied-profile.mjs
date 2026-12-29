// The app's data folder is copied to a second computer (or a machine is restored from an image and
// the old one goes on). Both are now one device for the engine.
import { dev, main, out, count } from './lib.mjs';
await main(async () => {
  const folder = new Map();
  const a = await dev('A', { folder });
  a.add('t');
  await a.sync();
  const b = await dev('B', { folder, isMeaningful: false });
  // What a copy of the profile means for the engine: the same name in every stamp.
  if (process.argv[2] !== 'control')
    b.app.rows.store.clock.device = a.app.rows.store.clock.device;
  await b.sync();
  const track = (d, ms) =>
    d.app.dispatch(
      d.app.A.tt.addTimeSpent({
        task: d.app.state().tasks.entities['t'],
        date: d.app.today,
        duration: ms,
        isFromTrackingReminder: false,
      }),
    );
  track(a, 3600_000);
  track(b, 7200_000);
  for (const d of [a, b])
    d.app.dispatch(d.app.A.updateTask({ task: { id: 't', changes: { notes: d.name } } }));
  for (let i = 0; i < 3; i++) {
    await a.sync();
    await b.sync();
  }
  for (const d of [a, b])
    out(
      `  ${d.name}: ${d.app.state().tasks.entities['t'].timeSpent / 3600_000} h of 3 h`,
    );
});
