# Try the connector with your real Claude app

Needs Docker, Git and Node on your computer. It has its own names, database and address. Nothing on
another server changes. Use invented tasks only: the address is on the internet while it runs.

1. `git fetch && git switch claude/connector-full-access`, then `tools/connector-trial/try.sh start`
   (the first time takes several minutes). It prints three addresses and a setup code.
2. Open the **Server** address, enter the setup code and a name, and make a passkey. You can ignore
   the token that it shows.
3. Open the **App** address on the same computer. Click the sync icon → the small server icon →
   enter the server address → **Sign in with SuperSync** → use the passkey → **Connect**. Back in
   the app, choose a password and add a few tasks.
4. Right-click the sync icon → **AI assistants** → **Let AI assistants add tasks** → **What the
   assistant may do**: Read, add and change tasks → **Create connection code**.
5. On claude.ai: Settings → Connectors → Add custom connector → enter the **Claude** address, choose
   **Sign in now** and **Use Claude's published identity** → enter the code. The Claude app on the
   phone has it then, too.
6. Close the app. Ask Claude what is planned for today, let it change something, and ask again in a
   new chat, also on the phone. Then open the app.

To cut Claude off: the same place as in 4, **Connected assistants**.

`try.sh stop` ends it. The address is new with every start, so afterwards begin again with
`try.sh remove`, which deletes the account.
