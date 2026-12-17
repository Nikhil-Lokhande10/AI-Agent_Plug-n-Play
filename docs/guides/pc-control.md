# Let Wingman use your PC (Windows)

## Start it

1. Start Docker Desktop, then the database: `docker start wingman-dev-postgres-1`
2. Quit and reopen Ollama, so it finds the graphics card. Needed once per boot if answers take minutes.
3. Terminal 1, in the Wingman folder: `pnpm dev`. Open http://127.0.0.1:8443.
4. In the chat, turn on **Use my PC**, then **Connect a PC**, and copy the command it shows.
5. Terminal 2, in the Wingman folder: paste it and add the Chrome profile to use, for example
   `pnpm pc --core http://127.0.0.1:8443 --code ABCD-EF23 --chrome-profile Tech`. Leave it open.

Next time, terminal 2 only needs `pnpm pc`. It remembers the pairing and the profile.

## Give it a task

1. Pick the apps it may use. It sees only those.
2. Describe the task in one go, with the exact words that matter: "Open Gmail and write an email to … The subject is: … The topic is … Write a friendly body of about four sentences yourself, then send the mail."
3. Read the approval card before you allow it. It shows the recipient, the subject and the text.

Stop it at any time: press Esc twice, use your mouse or keyboard, or press Stop in the chat. Do not touch the mouse while it works: that counts as taking over.

## What it does in a browser

Wingman opens its own window, signed in as the profile you chose. Your other windows, of any profile, are never shown to it, read or clicked.

## When something is off

| You see | Do |
|---|---|
| "is not connected" | Run `pnpm pc` in terminal 2 |
| Every step takes a minute | Quit and reopen Ollama |
| `Chrome has no profile called …` | Use a name from the list it prints |
| "the screen changed while waiting for confirmation" | The form changed after the card appeared; start again |
| Port 8443 is in use | Another `pnpm dev` is running; close it |
