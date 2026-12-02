import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DEFAULT_URL, scrape } from '../scraper.js';
import { updateFile } from '../update.js';

const url = (id, base = DEFAULT_URL) => `${base}index.php?/forums/topic/${id}-example/`;
const section = (name, rows) => `<div class="banger-container"><div class="banger-header">${name}</div>${rows}</div>`;
const home = (top, recent) => section('TOP RELEASES THIS WEEK', top) + section('RECENTLY ADDED', recent);
const row = (id, text = `Title ${id} (2026) Malayalam HD`, base = DEFAULT_URL) => `<a href="${url(id, base)}">${text}</a>`;
const detail = (title, content = '') => `<h1 class="ipsType_pageTitle">${title}</h1><article class="cPost"><div data-role="commentContent">${content}</div></article>`;
const response = (html, address = DEFAULT_URL, status = 200) => ({
  ok: status === 200, status, url: address, headers: new Headers({ 'content-type': 'text/html' }), text: async () => html,
});
const entry = (id, sections) => ({
  title: `Title ${id}`, year: 2026, type: 'movie', dubbed: false, audioLanguages: ['Malayalam'], sections,
  releaseTitle: `Title ${id} (2026) Malayalam HD`, url: url(id), poster: `https://images.example/${id}.jpg`,
});
const previous = () => ({
  source: DEFAULT_URL, scrapedAt: '2026-01-01T00:00:00.000Z',
  movies: [entry(1, ['TOP RELEASES THIS WEEK']), entry(2, ['RECENTLY ADDED'])], tvShows: [], skipped: [],
});

test('reuses saved details, fetches only new topics, and drops topics no longer listed', async () => {
  const saved = previous();
  const requests = [];
  const result = await scrape({
    previous: saved,
    fetchImpl: async (address) => {
      requests.push(address);
      if (address === DEFAULT_URL) return response(home(row(3), row(1)));
      return response(detail('Title 3 (2026) S01 Malayalam', '<img src="/poster.jpg">'), address);
    },
  });
  assert.deepEqual(requests, [DEFAULT_URL, url(3)]);
  assert.deepEqual(result.movies.map((movie) => [movie.title, movie.sections, movie.poster]),
    [['Title 1', ['RECENTLY ADDED'], saved.movies[0].poster]]);
  assert.deepEqual(result.tvShows.map((show) => [show.title, show.sections, show.poster]),
    [['Title 3', ['TOP RELEASES THIS WEEK'], `${DEFAULT_URL}poster.jpg`]]);
});

test('re-derives audio classification from the listing for saved topics', async () => {
  const saved = previous();
  saved.movies[0].dubbed = false;
  const result = await scrape({
    previous: saved,
    fetchImpl: async () => response(home(row(1, 'Title 1 (2026) UHD - [HIN + MAL + KAN]'), row(2))),
  });
  assert.equal(result.movies[0].dubbed, true);
  assert.deepEqual(result.movies[0].audioLanguages, ['Hindi', 'Malayalam', 'Kannada']);
});

test('topics found to be Pre-DVD are remembered and not fetched again while listed', async () => {
  const requests = [];
  const fetchImpl = async (address) => {
    requests.push(address);
    if (address === DEFAULT_URL) return response(home(row(1), `${row(2)}<br>${row(3)}`));
    return response(detail('Title 3 (2026) Malayalam PreDVD'), address);
  };
  const first = await scrape({ previous: previous(), fetchImpl });
  assert.deepEqual(requests, [DEFAULT_URL, url(3)]);
  assert.deepEqual(first.skipped, ['3']);
  assert.equal(first.movies.length, 2);
  requests.length = 0;
  const second = await scrape({ previous: first, fetchImpl });
  assert.deepEqual(requests, [DEFAULT_URL]);
  assert.deepEqual(second.skipped, ['3']);
  const gone = await scrape({ previous: second, fetchImpl: async () => response(home(row(1), row(2))) });
  assert.deepEqual(gone.skipped, []);
});

test('updates start from the last saved source, so domain moves are followed', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'release-update-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'movies.json');
  const moved = 'https://www.example-new.test/';
  await writeFile(output, JSON.stringify({ ...previous(), source: moved }));
  const requests = [];
  const { changed, result } = await updateFile({
    output,
    fetchImpl: async (address) => {
      requests.push(address);
      return response(home(row(1, undefined, moved), row(2, undefined, moved)), address);
    },
  });
  assert.deepEqual(requests, [moved]);
  assert.equal(changed, true);
  assert.equal(result.source, moved);
  assert.equal(result.movies[0].poster, 'https://images.example/1.jpg'); // matched by topic ID across domains
});

test('unchanged checks do not rewrite the file', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'release-update-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'movies.json');
  const original = JSON.stringify(previous());
  await writeFile(output, original);
  const unchanged = await updateFile({ output, fetchImpl: async () => response(home(row(1), row(2))) });
  assert.equal(unchanged.changed, false);
  assert.equal(await readFile(output, 'utf8'), original);
});

test('a new topic whose page fails is left out and retried next run; the rest is saved', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'release-update-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'movies.json');
  await writeFile(output, JSON.stringify(previous()));
  t.mock.method(console, 'warn', () => {});
  let broken = true;
  const requests = [];
  const fetchImpl = async (address) => {
    requests.push(address);
    if (address === DEFAULT_URL) return response(home(row(1), `${row(2)}<br>${row(3)}<br>${row(4)}`));
    if (address === url(3) && broken) return response('', address, 404);
    return response(detail('Title (2026) Malayalam'), address);
  };
  const first = await updateFile({ output, fetchImpl });
  assert.equal(first.errors.length, 1);
  assert.deepEqual(first.result.movies.map((movie) => movie.title), ['Title 1', 'Title 2', 'Title 4']);
  assert.deepEqual(first.result.skipped, []);
  broken = false;
  requests.length = 0;
  const second = await updateFile({ output, fetchImpl });
  assert.deepEqual(requests, [DEFAULT_URL, url(3)]);
  assert.deepEqual(second.result.movies.map((movie) => movie.title), ['Title 1', 'Title 2', 'Title 3', 'Title 4']);
});

test('a missing file starts a fresh scrape', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'release-update-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'movies.json');
  const { changed } = await updateFile({
    output,
    fetchImpl: async (address) => address === DEFAULT_URL
      ? response(home(row(1), row(2)))
      : response(detail('Title (2026) Malayalam'), address),
  });
  assert.equal(changed, true);
  const saved = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(saved.movies.length, 2);
  assert.equal(saved.errors, undefined);
  await assert.rejects(readFile(`${output}.tmp`), { code: 'ENOENT' });
});
