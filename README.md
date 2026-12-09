# comment-to-dm

Free, self-hosted Instagram comment automation. Someone comments a keyword on your reel, gets your link in their DMs, and (if you want) is asked to follow you first.

It's the "comment GUIDE and I'll DM it to you" flow that paid tools charge for, running on your own Cloudflare account's free plan. No monthly fee, no contact limits, and nobody else holds your Instagram access.

## Set it up with your AI agent

Using Claude Code, Codex, Cursor or another coding agent? Copy this into it and it will run the setup and guide you through Meta's dashboard:

```text
Help me set up comment-to-dm (free Instagram comment-to-DM automation) on my own Instagram account:
https://github.com/Sudhanshusoni45/comment-to-dm

Clone it, run npm install, then read AGENTS.md and docs/setup.md and follow them.
Do the terminal steps yourself. Walk me through the Meta dashboard one step at a time
and wait for me; I'll send screenshots if a screen looks different.
Never ask me to paste a secret or token into this chat.
```

Prefer doing it yourself? Follow [Setup](#setup) below.

## How it works

1. Someone comments a keyword, for example **guide**, on your post.
2. They get a DM: "Hey 👋 Thanks for commenting! Tap the button below and I'll send you the link." Your account also replies under their comment ("Check your DMs ✨").
3. They tap **Send me the link**.
   - If they follow you, they get the link.
   - If they don't, they're asked to follow first, with an **I followed ✅** button. Each tap checks again.

Why the tap? Instagram only tells an app whether someone follows you after that person has messaged you. The button is that message. You can switch the follow check off per rule, and then the link goes out in the first DM.

## What you get

- **Keyword rules** per post, or one **default** rule for every post without its own. Keywords match any case and the plural ("guide", "Guides", "GUIDE please"). Keywords of 5+ letters also forgive a one-letter typo ("promt", "propmt", "promptttt"), and each person gets one DM per post even if they comment twice.
- **Follow check** with a retry button. If Instagram ever fails to answer, the link is sent anyway rather than leaving someone waiting.
- **No double messages**: each comment is answered once, and a rule only answers comments made after it was added.
- **Instant replies** by webhook, plus a check every 2 minutes as a backup (Meta only sends comment webhooks to apps with Advanced Access, so comments come in through the 2-minute check).
- **A small API and command-line helper** to add rules, change the DM texts and see what was sent.
- **Free**: Cloudflare Workers and D1 free plans. Each 2-minute run stays inside the free limits; in tests, 130 comments on one reel were all answered within about 18 minutes.

## Setup

You need an Instagram professional account, a Meta developer account, a free Cloudflare account and Node.js 20+.

```sh
git clone https://github.com/Sudhanshusoni45/comment-to-dm.git
cd comment-to-dm
npm install
npm run setup
```

Then follow **[docs/setup.md](docs/setup.md)** for the Meta dashboard part (with screenshots), about 30 minutes.

## Daily use

`npm run setup` saves your bot's address and admin key in `~/.config/comment-to-dm/config.json`, so these just work:

```sh
node bot.mjs posts      # your latest posts and which rule answers each
node bot.mjs rules      # all rules
node bot.mjs status     # what was sent lately
node bot.mjs help       # every API route
```

**Add a rule for one reel:**

```sh
node bot.mjs POST /api/rules '{"post":"https://www.instagram.com/reel/ABC123/","keywords":["guide"],"link":"https://example.com/guide"}'
```

**Set the default for your next reel** (do this before you post it):

```sh
node bot.mjs POST /api/rules '{"post":"default","keywords":["guide"],"link":"https://example.com/new-guide","message":"Here you go 🙌 {link}"}'
```

The old default with the same keyword stays attached to the posts it was answering, so older reels keep sending their own links.

**Other rule options:** `"require_follow": false` sends the link in the first DM, `"public_reply": false` skips the reply under the comment, `"label"` is a name for your own reference. Change a rule with `PATCH /api/rules/<id>`, switch it off with `{"active": false}`.

**Change the DM texts and buttons:**

```sh
node bot.mjs GET /api/settings
node bot.mjs PATCH /api/settings '{"follow_text":"Follow @{account} first, then tap below 🙏"}'
```

`{name}` is the commenter's username, `{account}` yours, `{link}` the rule's link. Buttons are limited to 20 characters by Instagram. A value of `null` resets a text to the default.

## Good to know

- **Your own account only.** Each person runs their own copy with their own Meta app. Running one copy for other people's accounts needs Meta's App Review, which this project doesn't cover.
- **Instagram's limits:** the first DM must go out within 7 days of the comment, one per comment. After someone messages you, you can reply for 24 hours.
- **Follow Meta's rules.** Only message people who commented, keep the texts honest, and check [Meta's Platform Terms](https://developers.facebook.com/terms/) and Instagram's guidelines for your use. You're responsible for how you use it.
- **Privacy:** your bot serves a privacy page at `/privacy` (Meta may ask for one). It stores the comment ID, the commenter's ID and username, the comment text and what was sent, and deletes it after 90 days.

## Tests

```sh
npm test
```

Runs the bot locally against a fake Instagram: rules, follow check, webhooks, the 2-minute job, the login flow and a 130-comment burst (51 checks). It never touches your real account or database.

## License

MIT
