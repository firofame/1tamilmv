import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { DEFAULT_URL, SECTIONS, fetchDetails, listReleases } from './scraper.js';

const API = 'https://api.telegram.org';
const CAPTION_LIMIT = 1024;

export function safeUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export function episodeLabel(releaseTitle = '') {
  const match = /\bS(\d{1,3})(?:E(\d+)|\s+EP\s*[\s:(]*([\d-]+))?/i.exec(releaseTitle);
  if (!match) return '';
  const season = `Season ${Number(match[1])}`;
  const episodes = match[2] ?? match[3];
  return episodes ? `${season} / Ep ${episodes}` : season;
}

const escapeHtml = (value) => String(value).replace(/[&<>"]/g, (char) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]));

export function formatCaption({ kind, entry }) {
  const heading = kind === 'episodes' ? '📺 New episodes' : entry.type === 'tv_show' ? '📺 New show' : '🎬 New movie';
  const title = `${entry.title}${entry.year ? ` (${entry.year})` : ''}`;
  const audio = entry.audioLanguages?.length ? entry.audioLanguages.join(', ') : 'Malayalam';
  const lines = [
    `<b>${escapeHtml(heading)}: ${escapeHtml(title)}</b>`,
    episodeLabel(entry.releaseTitle) && escapeHtml(episodeLabel(entry.releaseTitle)),
    `${entry.dubbed ? 'Dubbed' : 'Original'} · ${escapeHtml(audio)}`,
    entry.sections?.includes(SECTIONS[0]) && '⭐ Top release this week',
  ].filter(Boolean);
  const release = entry.releaseTitle ? [`<i>${escapeHtml(entry.releaseTitle)}</i>`] : [];
  // Release titles are long and optional; drop them rather than truncating HTML mid-tag.
  const full = [...lines, ...release].join('\n');
  return full.length <= CAPTION_LIMIT ? full : lines.join('\n');
}

/** True from 11 PM to 7 AM India time, when posts should arrive without a sound. */
export function isQuietHours(now = new Date()) {
  const istHour = new Date(now.getTime() + 5.5 * 3600_000).getUTCHours();
  return istHour >= 23 || istHour < 7;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function callTelegram(method, body, { token, fetchImpl = globalThis.fetch, wait = sleep }) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetchImpl(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const data = await response.json().catch(() => ({}));
    if (data.ok) return data.result;
    const retryAfter = data.parameters?.retry_after;
    if (response.status === 429 && retryAfter && attempt < 3) {
      await wait((retryAfter + 1) * 1000);
      continue;
    }
    // Never include the token: the request URL is deliberately left out.
    throw new Error(`Telegram ${method} failed (${response.status}): ${data.description ?? 'unknown error'}`);
  }
}

/** Returns a function that posts one update, as a photo when the poster works and as text otherwise. */
export function telegramSender({
  token, chatId, fetchImpl = globalThis.fetch, wait = sleep, now = () => new Date(),
}) {
  const options = { token, fetchImpl, wait };
  let first = true;
  return async (update) => {
    if (!first) await wait(1100); // stay under Telegram's per-chat rate limit
    first = false;
    const caption = formatCaption(update);
    const link = safeUrl(update.entry.url);
    const extras = {
      parse_mode: 'HTML',
      disable_notification: isQuietHours(now()),
      ...(link && { reply_markup: { inline_keyboard: [[{ text: 'Release page', url: link }]] } }),
    };
    const poster = safeUrl(update.entry.poster);
    if (poster) {
      try {
        await callTelegram('sendPhoto', { chat_id: chatId, photo: poster, caption, ...extras }, options);
        return;
      } catch {
        // Telegram could not fetch the poster; fall back to text.
      }
    }
    await callTelegram('sendMessage', {
      chat_id: chatId, text: caption, ...extras, link_preview_options: { is_disabled: true },
    }, options);
  };
}

const wanted = (entry, { audio = 'all', type = 'all' } = {}) => (type === 'all' || entry.type === type)
  && (audio === 'all' || Boolean(entry.dubbed) === (audio === 'dubbed'));

/**
 * One bot run. `state.json` maps each listed topic ID to its episode label
 * ("" for movies, null for topics skipped as Pre-DVD). A topic is only marked
 * as seen once its post succeeds, so failures are retried on the next run.
 */
export async function run({
  statePath = 'state.json', url, send, filters, save = true, fetchImpl = globalThis.fetch,
}) {
  let state;
  try {
    state = JSON.parse(await readFile(statePath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  // Start from wherever the site was last seen, so domain moves are followed.
  const { source, releases } = await listReleases(url ?? state?.source ?? DEFAULT_URL, { fetchImpl });
  const seen = {};
  const failures = [];
  let sent = 0;
  for (const entry of releases) {
    const episodes = episodeLabel(entry.releaseTitle);
    const before = state ? state.seen[entry.id] : episodes; // first run: remember everything, post nothing
    const kind = before === undefined ? 'new' : before !== null && episodes && episodes !== before ? 'episodes' : null;
    if (!kind) {
      seen[entry.id] = before;
      continue;
    }
    try {
      const details = await fetchDetails(entry.url, { fetchImpl });
      if (details.isPreDvd) {
        seen[entry.id] = null;
        continue;
      }
      entry.poster = details.poster;
      if (details.type === 'tv_show') entry.type = 'tv_show';
      if (wanted(entry, filters)) {
        await send({ kind, entry });
        sent += 1;
      }
      seen[entry.id] = episodes;
    } catch (error) {
      failures.push(`${entry.title}: ${error instanceof Error ? error.message : String(error)}`);
      if (before !== undefined) seen[entry.id] = before;
    }
  }
  const next = { source, seen };
  if (save && JSON.stringify(next) !== JSON.stringify(state)) {
    await writeFile(statePath, `${JSON.stringify(next, null, 2)}\n`);
  }
  return { firstRun: !state, sent, failures };
}

const choice = (value, allowed, name) => {
  const normalized = (value || 'all').trim().toLowerCase();
  if (!allowed.includes(normalized)) throw new Error(`${name} must be one of: ${allowed.join(', ')}`);
  return normalized;
};

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  try {
    const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' }, url: { type: 'string' } } });
    const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chatId } = process.env;
    const dryRun = values['dry-run'];
    if (!dryRun && (!token || !chatId)) throw new Error('Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID, or use --dry-run.');
    const { firstRun, sent, failures } = await run({
      url: values.url,
      save: !dryRun,
      send: dryRun ? async (update) => console.log(`${formatCaption(update)}\n${update.entry.url}\n---`) : telegramSender({ token, chatId }),
      filters: {
        audio: choice(process.env.TELEGRAM_AUDIO, ['all', 'original', 'dubbed'], 'TELEGRAM_AUDIO'),
        type: choice(process.env.TELEGRAM_TYPE, ['all', 'movie', 'tv_show'], 'TELEGRAM_TYPE'),
      },
    });
    console.log(firstRun ? 'First run: remembered the current releases without posting.' : `Posted ${sent} update(s).`);
    for (const failure of failures) console.error(`Will retry next run: ${failure}`);
    if (failures.length) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
