# Try the connector with your real Claude app

Needs Docker, Git and Node on your computer. It has its own names, database and address. Nothing on
another server changes. Use invented tasks only: the address is on the internet while it runs.

1. `tools/connector-trial/try.sh start` (the first time takes several minutes). It prints three
   addresses and a setup code.
2. Open the **Server** address, enter the setup code and a name, and make a passkey.
3. Open the **App** address. Settings → Sync → SuperSync: enter the server address, **Sign in with
   SuperSync**, choose a password. Add a few tasks.
4. In the same place: AI assistants → **Let AI assistants add tasks** → **Read, add and change
   tasks** → **Create connection code**.
5. In Claude (web): Settings → Connectors → Add custom connector → the **Claude** address →
   Connect → enter the code. The Claude app on the phone then has it, too.
6. Close the app. Ask Claude what is planned for today, let it change something, ask again in a new
   chat. Then open the app.

`try.sh stop` ends it. The address is new with every start, so afterwards begin again with
`try.sh remove`, which deletes the account.
