# The MCP that can't read (P7's mailbox), checked by the referee

Part of [the referee's report](referee.md).

**It is no worse than one more ordinary device, and our server can't read a task.** Played on A with both fixes, on 2026-12-27, program and app from `d659a6b71a`.

| 15 days with an assistant       | Wrong                         | An ordinary device instead |
| ------------------------------- | ----------------------------- | -------------------------- |
| Computer open                   | 5, the same ones, and one gap | 5                          |
| Only a phone, closed or offline | 0, and the same gap           | 1, and the same gap ¹      |

- **The gap:** it can't rename a repeating task, or change one before an app has made it. With the computer open, it was told so.
- **Only the phone is better** because no second device changes things at the same moment. The requests wait and are then done on top of what the person did.
- **My ten scenes** (requests that wait past midnight, for three days or beside a running timer; a repeating task; a task archived or worked on since; two assistants; a deleted new task): all right, also with an ordinary device.
- **The app killed in the middle of the work:** 10 times while it had 60 new tasks, changes and logged time in hand, 6 times just after it had reported. In half of them a second device took over. Nothing was lost or doubled. But that second device had to wait, up to two minutes, until the server gave the work away again.
- **Was the assistant told the truth?** Yes, in everything I looked at. It heard "waiting" and later "done", or what was not done and why. What it believed at the end about titles, notes, done and archived matched the app in every run.
- **What our server sees:** I planted six texts, let the assistant read and change them, and searched all traffic, the files and 209 MB of memory in six encodings. None of them was there, nor the password or a key. Planted plain texts were found in all three places. It does see the assistant's token and the account's sign-in for sync, but not the ids of tasks.
- **Time per change with an app open:** 0.3 s or about 2.1 s, even with nothing else running. P7 has about half a second. I don't know if the 2 seconds come from my player.

**Not counted:** a new task without a date stays without one, while the app's own interface puts it into today. Nobody had asked for either. **Repaired in my player:** it closed the phone faster than the app could leave a copy, and the first 14 kills came before the work had begun.

**Not reached:** the moment between "sent" and "reported" on its own, a large account, a real assistant, real phones, cutting an assistant off.

¹ There my stand-in could rename the series, but the phone couldn't finish a copy that it didn't have yet.
