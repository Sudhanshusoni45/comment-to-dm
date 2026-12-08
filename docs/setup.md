# Setup guide

This takes about 30 minutes, most of it in Meta's developer dashboard. You do it once.

Meta changes its dashboard often. If a screen looks different from the screenshots here, look for the same words; the steps rarely change, only where the buttons sit.

## Easiest: let your AI agent guide you

Copy this into Claude Code, Codex, Cursor or another coding agent. It runs the terminal parts and walks you through the Meta steps below, one at a time:

```text
Help me set up comment-to-dm (free Instagram comment-to-DM automation) on my own Instagram account:
https://github.com/Sudhanshusoni45/comment-to-dm

Clone it, run npm install, then read AGENTS.md and docs/setup.md and follow them.
Do the terminal steps yourself. Walk me through the Meta dashboard one step at a time
and wait for me; I'll send screenshots if a screen looks different.
Never ask me to paste a secret or token into this chat.
```

Or follow the steps yourself:

## What you need

- An **Instagram professional account** (Creator or Business). In the Instagram app: Settings → Account type and tools → Switch to professional account.
- **Message access turned on** for apps. In the Instagram app: Settings → Messages and story replies → Message controls → Connected tools → turn on **Allow access to messages**.
- A **Meta developer account**: sign in at [developers.facebook.com](https://developers.facebook.com) with your Facebook account and click Get started.
- A free **Cloudflare account**: [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up).
- **Node.js 20 or newer** on your computer.

## 1. Put the bot on Cloudflare

```sh
git clone https://github.com/Sudhanshusoni45/comment-to-dm.git
cd comment-to-dm
npm install
npm run setup
```

The setup asks for a name and an email (shown on your privacy page), creates the database, deploys, and creates two secrets for you. When it asks for the **Meta App secret**, press Enter for now; you'll get it in step 5.

At the end it prints four things. Keep them open, you'll paste them into Meta:

```
Redirect URL     https://comment-to-dm.<you>.workers.dev/auth/callback
Callback URL     https://comment-to-dm.<you>.workers.dev/webhook
Verify token     <random letters>
Privacy policy   https://comment-to-dm.<you>.workers.dev/privacy
```

## 2. Create the Meta app

1. Go to [developers.facebook.com/apps](https://developers.facebook.com/apps) → **Create app**.
2. Give it any name, for example "My comment replies".
3. For the use case, pick **Manage messaging & content on Instagram**.
4. When it asks which **business portfolio** to connect, pick one of yours. It does not have to be verified to run the bot on your own account. If you have none, click **Create a business portfolio**.

   ![Business portfolio chooser](images/01-business-portfolio.png)

   Don't pick "I don't want to connect a business portfolio yet": the next step refuses to work without one ("Business portfolio selection is mandatory"). If you already did, connect one in **App settings → Basic**.

   The app's business portfolio only owns the app. If you run other Meta products (a WhatsApp number, ads) from a portfolio you care about, consider a separate one for this app.
5. Finish creating the app.

## 3. Set up Unified login

1. Open **Use cases** → **Customize** next to the Instagram use case. In the left menu, click **API setup with Unified login**.

   ![Left menu of the Instagram use case](images/02-customize-use-case.png)

2. A grey banner says "API setup with Instagram login is not available for newer apps". That's fine; the bot uses Unified login. Click **Create new configuration**.

   ![Unified login setup page](images/03-unified-login-setup.png)

3. Check the details (system-user token, **never expires**, Instagram account required) and click **Create from template**. The ad permissions in the list are harmless; the bot never uses them.

   ![Confirm the login configuration](images/04-confirm-configuration.png)

4. Under **Register a new redirect URL**, paste the **Redirect URL** from step 1 and click **Save**.
5. Under **Login URL**, click **Copy** and keep it somewhere. You need it in step 5.

   ![Redirect URL saved, Login URL below it](images/05-redirect-and-login-url.png)

Skip **4. Complete App Review** on this page. App Review is only for running an app on other people's accounts. Your own account works without it.

## 4. Add your Instagram account as a tester

1. Open **2. Generate access tokens** and click the blue **Roles** link in its description.
2. **Add people** → **Instagram Tester** → type your Instagram username → submit.
3. Accept the invite. In the Instagram app: Settings → Website permissions → Apps and websites → **Tester invites** → Accept. On a computer: instagram.com → Settings → Apps and websites → Tester invites.
4. Back in **2. Generate access tokens**, click **Add account** and log in with Instagram. Your account now shows in the list.

   ![Your account in Generate access tokens](images/06-generate-access-tokens.png)

You can click **Generate token** if you like, but it often shows nothing. You don't need it: the next step connects the bot by logging in.

## 5. Connect the bot to your account

1. Get the **App secret**: **App settings → Basic** → App secret → **Show** (it may ask for your Facebook password) → copy it. Save it into the bot:

   ```sh
   npx wrangler secret put APP_SECRET
   ```

   Paste it when asked. It is not shown on screen and never stored on your computer.

2. Make your login link, using the **Login URL** you copied in step 3:

   ```sh
   node bot.mjs login "<the Login URL>"
   ```

3. Open the link it prints, log in with your Instagram account and approve everything. If it offers an ad account, you can skip it. The last page should say **Connected @yourname ✅**.

The token is swapped and stored inside the bot. You never see or copy it. If the link says "used or expired", run `node bot.mjs login` again (it remembers the Login URL).

## 6. Turn on webhooks (instant replies)

Without this the bot still works; it checks for new comments and DMs every 2 minutes. Webhooks make replies to button taps instant.

1. Open **3. Configure webhooks**.
2. **Callback URL**: the Callback URL from step 1. **Verify token**: the verify token from step 1. Click **Verify and save**.
3. In the list of fields, click **Subscribe** next to **comments**, **messages** and **messaging_postbacks**.
4. Back in **2. Generate access tokens**, switch **Webhook Subscription** to **On** for your account.

Comment webhooks only arrive for apps with Meta's Advanced Access, so comments are still picked up every 2 minutes. That's expected.

## 7. Add your first rule and test

```sh
node bot.mjs POST /api/rules '{"post":"default","keywords":["guide"],"link":"https://example.com/my-guide"}'
```

On Windows (PowerShell), wrap the JSON in single quotes and escape inner double quotes as `\"`, or use Git Bash.

Then, **from a second Instagram account**, comment "guide" on one of your posts:

1. Within about 2 minutes, the second account gets a DM with a **Send me the link** button, and your account replies "Check your DMs" under the comment.
2. Tap the button. If the second account doesn't follow you, it's asked to follow first, with an **I followed ✅** button.
3. After following and tapping, it gets the link.

Check what happened with `node bot.mjs status`, and watch it live with `npm run logs`.

## Troubleshooting

| What you see | What to do |
|---|---|
| "Business portfolio selection is mandatory" | Connect a portfolio in **App settings → Basic**, then go back to Unified login. |
| **Generate token** shows nothing | Normal. Use step 5 instead. |
| The login page says "used or expired" | Run `node bot.mjs login` again and use the new link within 30 minutes. |
| "Got a token, but no Instagram account came with it" | Log in again and pick your Instagram account when asked. Make sure you accepted the tester invite (step 4). |
| `status` shows "The comment … already has a reply" | Another tool (for example ManyChat) already sent that person a private reply. Instagram allows one per comment. Turn the other tool off for that keyword. |
| Old comments get nothing | By design: a rule only answers comments made after it was added, so people you already answered by hand aren't messaged twice. Instagram also allows the first DM only within 7 days of a comment. |
| Nothing at all happens | Run `node bot.mjs status` and `npm run logs`, and check that **Allow access to messages** is on in Instagram (see "What you need"). |
