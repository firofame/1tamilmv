import { readFile, rename, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { DEFAULT_URL, scrape } from './scraper.js';

const comparable = ({ scrapedAt, ...data }) => JSON.stringify(data);

export async function updateFile({ output = 'movies.json', url, fetchImpl = globalThis.fetch } = {}) {
  let previous;
  try {
    previous = JSON.parse(await readFile(output, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  // Start from wherever the site was last seen, so domain moves are followed.
  const { errors, ...result } = await scrape({ url: url ?? previous?.source ?? DEFAULT_URL, previous, fetchImpl });
  for (const error of errors) console.warn(`Skipped for now, will retry next run: ${error.url}: ${error.message}`);
  if (previous && comparable(previous) === comparable(result)) return { changed: false, result };
  // Write to a temporary file first so a crash never leaves half-written JSON.
  await writeFile(`${output}.tmp`, `${JSON.stringify(result, null, 2)}\n`);
  await rename(`${output}.tmp`, output);
  return { changed: true, result, errors };
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  try {
    const { values } = parseArgs({
      options: {
        output: { type: 'string', default: 'movies.json' },
        url: { type: 'string' },
      },
    });
    const { changed, result } = await updateFile(values);
    console.log(`${changed ? 'Updated' : 'No changes'}: ${result.movies.length} movies, ${result.tvShows.length} TV shows.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
