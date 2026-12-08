# Notes for AI agents setting this up

You're helping someone run comment-to-dm on their own Instagram account. [docs/setup.md](docs/setup.md) is the source of truth for the Meta dashboard steps; follow its order.

## Do these yourself, in the terminal

1. `npm install`
2. `npx wrangler whoami`. If they're not logged in, run `npx wrangler login` (it opens their browser; wait for them).
3. Ask for a worker name (default `comment-to-dm`, lowercase letters, digits and dashes) and an email for data-deletion requests. Then run:
   `SETUP_NAME=<name> SETUP_EMAIL=<email> npm run setup`
   Without those variables the script asks questions your shell can't answer. It skips the App secret when there's no terminal; that's fine, you save it later (see Secrets below), before the login link.
4. Show them the four values it prints (Redirect URL, Callback URL, Verify token, Privacy policy). They paste these into Meta.
5. When they give you the **Login URL** from the Meta dashboard (not a secret), run `node bot.mjs login "<Login URL>"` and give them the link it prints. The link works once, for 30 minutes.
6. Add their first rule with `node bot.mjs POST /api/rules '{"post":"default","keywords":["<word>"],"link":"<url>"}'`. Check things with `node bot.mjs status`, `node bot.mjs posts`, `node bot.mjs help`, and live logs with `npm run logs`.

## Guide them through, one step at a time

docs/setup.md sections 2, 3, 4 and 6 happen in Meta's dashboard. Give one short step, then wait. Meta changes the dashboard often: when they're unsure, ask for a screenshot and work from what they actually see. Tell them to skip "Complete App Review"; it isn't needed for their own account.

## Secrets

- Never ask them to paste the Meta App secret or any token into the chat. Never print the admin key (it's in `~/.config/comment-to-dm/config.json`).
- For the App secret: have them copy it, then pipe it from the clipboard without showing it:
  macOS `pbpaste | npx wrangler secret put APP_SECRET`, Windows PowerShell `Get-Clipboard | npx wrangler secret put APP_SECRET`, Linux `xclip -o -selection clipboard | npx wrangler secret put APP_SECRET`.
  Or ask them to run `npx wrangler secret put APP_SECRET` in their own terminal.
- If they paste a secret anyway, use it, and suggest resetting it later (App settings → Basic → Reset) and saving the new one the same way.

## Take care

- These DMs go to real people. A rule only answers comments made after it was added, so existing comments are left alone; tell them this before adding a rule to a post that already has comments.
- Test with a second Instagram account before they announce anything: comment the keyword, wait up to 2 minutes for the DM, tap the button, check `node bot.mjs status`.
- If something fails, the troubleshooting table at the end of docs/setup.md covers the usual cases.
