# Malayalam release bot

Posts new Malayalam releases from **TOP RELEASES THIS WEEK** and **RECENTLY
ADDED** at <https://www.1tamilmv.money/> to a Telegram chat. A GitHub Actions
workflow scrapes the homepage twice a day and announces what is new.
Requires Node.js 20.19 or newer.

## Run locally

```sh
npm install
npm run update
npm test
```

`npm run update` updates `movies.json` (or creates it with a full scrape if it
is missing). `--url <address>` overrides the starting address. Only topic
pages are fetched; nothing is downloaded.

## How it works

- **Homepage:** reads the two named sections, reconstructing rows across
  nested formatting and line breaks. Keeps entries with Malayalam audio
  (`Malayalam` or `MAL`), including multilingual dubs. Skips `PreDVD`,
  `Pre-DVD` and `Pre DVD` releases. Entries are matched by topic ID, so the
  same topic in both sections appears once.
- **Original or dubbed:** a language inside a bracketed list (`[HIN + MAL + KAN]`)
  marks a dubbed track; a standalone language after the year
  (`Title (2026) Malayalam HD`) marks the original. This is a heuristic.
- **Movie or TV show:** season/episode and TV/web-series markers in the
  listing or topic title mean a TV show. `year` is `null` when absent.
- **Detail pages:** fetched once per new topic (three at a time, 30-second
  timeout, two retries on transient network errors) for the poster and to
  confirm the type. The poster is the best image in the original post,
  preferring known poster hosts and portrait images, with `og:image` as a
  fallback; it is `null` if nothing suitable exists. Topics whose page title
  reveals a Pre-DVD release are listed in `skipped` and not fetched again
  while they stay on the homepage.
- **Saving:** each run is a snapshot of the homepage, so releases that drop
  off are removed. `movies.json` is only rewritten when something changed.
  If a new topic's page fails (for example a deleted topic returning 404), that
  topic is left out with a warning and retried next run, so one bad topic never
  blocks the rest. A homepage failure fails the run and leaves the file as is.
- **Domain moves:** each run starts from the `source` saved in `movies.json`
  (where the homepage last redirected to), so redirects to a new domain are
  followed automatically. If an old domain dies without redirecting, edit
  `source` or pass `--url`.

This tool does not bypass access controls. Respect the site's terms,
applicable laws, and request limits.

## Automatic updates

[The GitHub Actions workflow](.github/workflows/update.yml) runs at
**02:17** and **13:17** UTC (07:47 and 18:47 IST); change the `cron` line to
run more or less often. It updates and commits `movies.json` (the bot's memory
of what it has announced), then posts to Telegram. Run the **Update releases
and notify Telegram** workflow manually to update immediately.

Tests run in a separate **Test** workflow on pushes to `main` and on pull
requests, not on every scheduled update.

No scraper secrets are required. Actions must be allowed to write repository
contents. GitHub disables scheduled workflows in public
repositories after 60 days without repository activity; re-enable the
workflow if that occurs. No-change checks intentionally create no commits.

## Telegram notifications

After each update that changes `movies.json`, the workflow posts new releases
to Telegram: one message per new topic (poster, title, year, original/dubbed,
audio languages, top-pick badge, release link), plus TV shows whose episode range
moved. Topics are matched by topic ID, so a domain change does not re-announce
everything. More than 10 updates in one run are sent as 9 messages plus a
summary list. A Telegram failure is reported in the job log but never blocks
the data commit.

Setup:

1. Message **@BotFather** in Telegram, send `/newbot`, and copy the token.
2. Add the bot to your channel or group as an admin (or send it a message for a
   private chat).
3. Find the chat ID: `@yourchannel` for a public channel, otherwise send the
   bot a message and read `chat.id` from
   `https://api.telegram.org/bot<TOKEN>/getUpdates`.
4. In **Settings → Secrets and variables → Actions**, add the secrets
   `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.

Without both secrets the step is skipped. Optional repository **variables**
narrow what is posted:

- `TELEGRAM_AUDIO`: `all` (default), `original` or `dubbed`
- `TELEGRAM_TYPE`: `all` (default), `movie` or `tv_show`

To check the setup, run the workflow manually with **telegram_test** ticked.
It posts a test message to the chat; the **Send Telegram test message** step
log shows the Telegram error if it fails (for example, the bot is not a
channel admin or the chat ID is wrong).

Preview messages locally without sending anything:

```sh
git show HEAD~5:movies.json > /tmp/previous.json
node notify.js --dry-run --previous /tmp/previous.json
```
