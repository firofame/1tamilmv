# Malayalam release bot

Posts new Malayalam releases from **TOP RELEASES THIS WEEK** and **RECENTLY
ADDED** at <https://www.1tamilmv.money/> to a Telegram chat, checking every hour.
Requires Node.js 20.19 or newer.

## How it works

[The workflow](.github/workflows/bot.yml) runs `node bot.js` every hour at **:17**,
then commits `state.json` if it changed. GitHub sometimes delays or skips scheduled runs;
the next run catches up without posting anything twice. Each run:

1. Reads the homepage. It keeps releases with Malayalam audio (`Malayalam` or
   `MAL`, including multilingual dubs) and skips `PreDVD` releases.
2. For each topic not in `state.json`, and each TV show whose episode range
   moved, opens the topic page for the poster and posts it: title, year,
   original or dubbed, audio languages, episodes, a top-pick badge and a
   **Release page** button. Posts between 11 PM and 7 AM India time arrive silently.
3. Saves `state.json`: the site address, plus each listed topic ID with its
   episode label (`null` for topics whose page revealed a Pre-DVD release).

Notes:

- **First run:** with no `state.json`, the bot remembers everything currently
  listed and posts nothing.
- **Failures are retried:** a topic is only remembered once its post
  succeeds. A failed topic page or Telegram call is logged, fails the run,
  and is retried next time; everything else still goes out.
- **Domain moves:** each run starts from the address saved in `state.json`
  (where the homepage last redirected to), so redirects are followed. If an
  old domain dies without redirecting, edit `source` in `state.json`.
- **Topics leaving the homepage** are forgotten.
- **Original or dubbed** is a heuristic: a language inside a bracketed list
  (`[HIN + MAL + KAN]`) marks a dub; a standalone language after the year
  (`Title (2026) Malayalam HD`) marks the original. Season/episode or
  TV/web-series markers mark a TV show.

This tool does not bypass access controls. Respect the site's terms,
applicable laws, and request limits.

## Setup

1. Message **@BotFather** in Telegram, send `/newbot`, and copy the token.
2. Add the bot to your channel or group as an admin (or send it a message for a
   private chat).
3. Find the chat ID: `@yourchannel` for a public channel, otherwise send the
   bot a message and read `chat.id` from
   `https://api.telegram.org/bot<TOKEN>/getUpdates`.
4. In **Settings → Secrets and variables → Actions**, add the secrets
   `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. Actions must be allowed to
   write repository contents.

Optional repository **variables** narrow what is posted:

- `TELEGRAM_AUDIO`: `all` (default), `original` or `dubbed`
- `TELEGRAM_TYPE`: `all` (default), `movie` or `tv_show`

Run the **Post new releases** workflow manually to check for new releases
straight away. GitHub disables scheduled workflows in public repositories
after 60 days without activity; re-enable the workflow if that happens.

## Run locally

```sh
npm install
npm test
node bot.js --dry-run
```

`--dry-run` prints the messages it would post and saves nothing. Without it,
`TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` must be set. Tests also run in the
**Test** workflow on pushes to `main` and on pull requests.
