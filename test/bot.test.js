import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { episodeLabel, formatCaption, isQuietHours, run, safeUrl, telegramSender } from '../bot.js';
import { DEFAULT_URL } from '../scraper.js';

const url = (id, base = DEFAULT_URL) => `${base}index.php?/forums/topic/${id}-example/`;
const section = (name, rows) => `<div class="banger-container"><div class="banger-header">${name}</div>${rows}</div>`;
const home = (top, recent) => section('TOP RELEASES THIS WEEK', top) + section('RECENTLY ADDED', recent);
const row = (id, text = `Title ${id} (2026) Malayalam HD`, base = DEFAULT_URL) => `<a href="${url(id, base)}">${text}</a>`;
const detail = (title, content = '') => `<h1 class="ipsType_pageTitle">${title}</h1><article class="cPost"><div data-role="commentContent">${content}</div></article>`;
const response = (html, address = DEFAULT_URL, status = 200) => ({
  ok: status === 200, status, url: address, headers: new Headers({ 'content-type': 'text/html' }), text: async () => html,
});

// Runs the bot against a fake site. `pages` maps topic IDs to detail HTML (or an HTTP status).
async function setup(t, state) {
  const directory = await mkdtemp(join(tmpdir(), 'release-bot-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const statePath = join(directory, 'state.json');
  if (state) await writeFile(statePath, JSON.stringify(state));
  const posted = [];
  const requests = [];
  const bot = async ({ homepage, pages = {}, send, filters, base = DEFAULT_URL }) => {
    requests.length = 0;
    posted.length = 0;
    const result = await run({
      statePath,
      filters,
      send: send ?? (async ({ kind, entry }) => posted.push([kind, entry.title])),
      fetchImpl: async (address) => {
        requests.push(address);
        if (address === base) return response(homepage, address);
        const page = pages[/\/topic\/(\d+)/.exec(address)[1]] ?? detail('Title (2026) Malayalam', '<img src="/poster.jpg">');
        return typeof page === 'number' ? response('', address, page) : response(page, address);
      },
    });
    return { ...result, state: JSON.parse(await readFile(statePath, 'utf8')) };
  };
  return { bot, posted, requests };
}

const seen = (entries) => ({ source: DEFAULT_URL, seen: entries });

test('the first run remembers everything without posting', async (t) => {
  const { bot, posted, requests } = await setup(t);
  const result = await bot({ homepage: home(row(1), row(2, 'Show (2026) S01 EP (01-04) Malayalam')) });
  assert.equal(result.firstRun, true);
  assert.deepEqual(posted, []);
  assert.deepEqual(requests, [DEFAULT_URL]);
  assert.deepEqual(result.state, seen({ 1: '', 2: 'Season 1 / Ep 01-04' }));
});

test('posts new topics and new episodes, then forgets topics that leave the homepage', async (t) => {
  const { bot, posted, requests } = await setup(t, seen({ 1: '', 2: 'Season 1 / Ep 01-04', 9: '' }));
  const result = await bot({
    homepage: home(row(3), `${row(1)}<br>${row(2, 'Show (2026) S01 EP (01-06) Malayalam')}`),
    pages: { 3: detail('Title 3 (2026) S01 Malayalam') },
  });
  assert.deepEqual(requests, [DEFAULT_URL, url(3), url(2)]);
  assert.deepEqual(posted, [['new', 'Title 3'], ['episodes', 'Show']]);
  assert.deepEqual(result.state, seen({ 1: '', 2: 'Season 1 / Ep 01-06', 3: '' }));
  await bot({ homepage: home(row(3), `${row(1)}<br>${row(2, 'Show (2026) S01 EP (01-06) Malayalam')}`) });
  assert.deepEqual(posted, []);
  assert.deepEqual(requests, [DEFAULT_URL]);
});

test('topics found to be Pre-DVD are remembered and never fetched again', async (t) => {
  const { bot, posted, requests } = await setup(t, seen({ 1: '' }));
  const first = await bot({ homepage: home(row(1), row(2)), pages: { 2: detail('Title 2 (2026) Malayalam PreDVD') } });
  assert.deepEqual(posted, []);
  assert.equal(first.state.seen[2], null);
  await bot({ homepage: home(row(1), row(2)) });
  assert.deepEqual(requests, [DEFAULT_URL]);
});

test('a failed page or post is retried on the next run; the rest still goes out', async (t) => {
  const { bot, posted } = await setup(t, seen({ 1: '' }));
  let telegramDown = true;
  const send = async ({ entry }) => {
    if (entry.title === 'Title 3' && telegramDown) throw new Error('Telegram down');
    posted.push(['new', entry.title]);
  };
  const homepage = home(row(1), `${row(2)}<br>${row(3)}<br>${row(4)}`);
  const first = await bot({ homepage, pages: { 2: 404 }, send });
  assert.deepEqual(posted, [['new', 'Title 4']]);
  assert.equal(first.failures.length, 2);
  assert.deepEqual(Object.keys(first.state.seen), ['1', '4']);
  telegramDown = false;
  const second = await bot({ homepage, send });
  assert.deepEqual(posted, [['new', 'Title 2'], ['new', 'Title 3']]);
  assert.deepEqual(second.failures, []);
});

test('filtered-out releases are remembered without posting', async (t) => {
  const { bot, posted } = await setup(t, seen({}));
  const result = await bot({
    homepage: home(row(1, 'Dub (2026) HD - [HIN + MAL]'), row(2)),
    filters: { audio: 'original', type: 'all' },
  });
  assert.deepEqual(posted, [['new', 'Title 2']]);
  assert.deepEqual(Object.keys(result.state.seen), ['1', '2']);
});

test('starts from the saved source, so domain moves are followed by topic ID', async (t) => {
  const moved = 'https://www.example-new.test/';
  const { bot, posted, requests } = await setup(t, { source: moved, seen: { 1: '', 2: '' } });
  const result = await bot({ homepage: home(row(1, undefined, moved), row(2, undefined, moved)), base: moved });
  assert.deepEqual(requests, [moved]);
  assert.deepEqual(posted, []);
  assert.equal(result.state.source, moved);
});

const movie = (extra = {}) => ({
  title: 'Movie', year: 2026, type: 'movie', dubbed: false, audioLanguages: ['Malayalam'],
  sections: ['RECENTLY ADDED'], releaseTitle: 'Movie (2026) Malayalam HD', url: url(1), poster: 'https://images.example/1.jpg', ...extra,
});

test('captions escape HTML and stay within Telegram limits', () => {
  const caption = formatCaption({ kind: 'new', entry: movie({
    title: '<b>A & B</b>', sections: ['TOP RELEASES THIS WEEK'], releaseTitle: 'x'.repeat(2000),
  }) });
  assert.match(caption, /&lt;b&gt;A &amp; B&lt;\/b&gt;/);
  assert.match(caption, /Top release this week/);
  assert.ok(caption.length <= 1024);
  assert.doesNotMatch(caption, /xxxx/);
});

test('sends photos, falls back to text and retries rate limits', async () => {
  const calls = [];
  let rateLimited = false;
  const fetchImpl = async (address, { body }) => {
    const method = address.split('/').pop();
    calls.push(method);
    if (method === 'sendPhoto' && JSON.parse(body).photo.includes('/2.jpg')) {
      return { status: 400, json: async () => ({ ok: false, description: 'wrong file' }) };
    }
    if (!rateLimited) {
      rateLimited = true;
      return { status: 429, json: async () => ({ ok: false, parameters: { retry_after: 1 } }) };
    }
    return { status: 200, json: async () => ({ ok: true, result: {} }) };
  };
  const send = telegramSender({ token: 't', chatId: 'c', fetchImpl, wait: async () => {} });
  await send({ kind: 'new', entry: movie() });
  await send({ kind: 'new', entry: movie({ poster: 'https://images.example/2.jpg' }) });
  assert.deepEqual(calls, ['sendPhoto', 'sendPhoto', 'sendPhoto', 'sendMessage']);
});

test('adds a release page button and posts silently at night (India time)', async () => {
  const bodies = [];
  const fetchImpl = async (address, { body }) => {
    bodies.push(JSON.parse(body));
    return { status: 200, json: async () => ({ ok: true, result: {} }) };
  };
  let clock = new Date('2026-12-04T22:29:00Z'); // 3:59 AM IST
  const send = telegramSender({ token: 't', chatId: 'c', fetchImpl, wait: async () => {}, now: () => clock });
  await send({ kind: 'new', entry: movie() });
  clock = new Date('2026-12-05T04:19:00Z'); // 9:49 AM IST
  await send({ kind: 'new', entry: movie() });
  assert.equal(bodies[0].disable_notification, true);
  assert.equal(bodies[1].disable_notification, false);
  assert.deepEqual(bodies[0].reply_markup.inline_keyboard[0][0].text, 'Release page');
  assert.equal(bodies[0].reply_markup.inline_keyboard[0][0].url, movie().url);
  assert.doesNotMatch(bodies[0].caption, /Release page/);
});

test('quiet hours run from 11 PM to 7 AM India time', () => {
  assert.equal(isQuietHours(new Date('2026-12-05T17:29:00Z')), false); // 10:59 PM
  assert.equal(isQuietHours(new Date('2026-12-05T17:30:00Z')), true); // 11:00 PM
  assert.equal(isQuietHours(new Date('2026-12-06T01:29:00Z')), true); // 6:59 AM
  assert.equal(isQuietHours(new Date('2026-12-06T01:30:00Z')), false); // 7:00 AM
});

test('errors never contain the bot token', async () => {
  const fetchImpl = async () => ({ status: 401, json: async () => ({ ok: false, description: 'Unauthorized' }) });
  const send = telegramSender({ token: 'SECRET123', chatId: 'c', fetchImpl, wait: async () => {} });
  await assert.rejects(send({ kind: 'new', entry: movie({ poster: null }) }),
    (error) => !error.message.includes('SECRET123') && /Unauthorized/.test(error.message));
});

test('extracts episode labels without assuming every entry is episodic', () => {
  assert.equal(episodeLabel('Show (2026) S010 EP31 HD'), 'Season 10 / Ep 31');
  assert.equal(episodeLabel('Show (2026) S01 EP (01-08)'), 'Season 1 / Ep 01-08');
  assert.equal(episodeLabel('Show (2026) S02E03'), 'Season 2 / Ep 03');
  assert.equal(episodeLabel('Movie (2026) HD'), '');
});

test('accepts only http(s) URLs', () => {
  assert.equal(safeUrl('https://example.com/poster.jpg'), 'https://example.com/poster.jpg');
  assert.equal(safeUrl('javascript:alert(1)'), null);
  assert.equal(safeUrl(undefined), null);
});
