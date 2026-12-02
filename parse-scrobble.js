// Node.js (Node 18+): npm install cheerio
import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';

const BASE_URL = 'https://www.last.fm';
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const stderrLogger = {
  log: (...args) => {
    const line = args
      .map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg)))
      .join(' ');
    process.stderr.write(`${line}\n`);
  },
};

function formatApiDateText(timestampSec) {
  const d = new Date(timestampSec * 1000);
  const day = String(d.getUTCDate()).padStart(2, '0');
  const month = MONTHS_SHORT[d.getUTCMonth()];
  const year = d.getUTCFullYear();
  const hours = String(d.getUTCHours()).padStart(2, '0');
  const minutes = String(d.getUTCMinutes()).padStart(2, '0');
  return `${day} ${month} ${year}, ${hours}:${minutes}`;
}

function buildImagesFromSrc(src) {
  if (!src) return [];

  const match = src.match(/^(https?:\/\/[^/]+\/i\/u\/)([^/]+)\/(.+)$/);
  if (!match) {
    return [{ size: 'medium', '#text': src }];
  }

  const [, prefix, , filename] = match;
  return [
    { size: 'small', '#text': `${prefix}34s/${filename}` },
    { size: 'medium', '#text': `${prefix}64s/${filename}` },
    { size: 'large', '#text': `${prefix}174s/${filename}` },
    { size: 'extralarge', '#text': `${prefix}300x300/${filename}` },
  ];
}

function toAbsoluteUrl(href) {
  if (!href) return '';
  return href.startsWith('http') ? href : `${BASE_URL}${href}`;
}

function getScrobbleTimestamp(entry) {
  const uts = Number(entry?.date?.uts);
  return Number.isFinite(uts) && uts > 0 ? uts : 0;
}

function getScrobbleKey(entry) {
  const uts = String(entry?.date?.uts ?? '');
  const artist = String(entry?.artist?.['#text'] ?? '').trim();
  const track = String(entry?.name ?? '').trim();
  const album = String(entry?.album?.['#text'] ?? '').trim();
  return `${uts}\u0000${artist}\u0000${track}\u0000${album}`;
}

export function sortScrobblesOldestToNewest(tracks) {
  const copy = Array.from(tracks);
  return copy.sort((a, b) => getScrobbleTimestamp(a) - getScrobbleTimestamp(b));
}

export function mergeScrobbles(existingTracks, newTracks, options = {}) {
  const { logger = stderrLogger } = options;

  const sortedExisting = sortScrobblesOldestToNewest(existingTracks);
  const sortedNew = sortScrobblesOldestToNewest(newTracks);

  const seen = new Set();
  const merged = [];
  let duplicatesSkipped = 0;

  for (const track of sortedExisting) {
    const key = getScrobbleKey(track);
    if (seen.has(key)) {
      duplicatesSkipped++;
      continue;
    }
    seen.add(key);
    merged.push(track);
  }

  for (const track of sortedNew) {
    const key = getScrobbleKey(track);
    if (seen.has(key)) {
      duplicatesSkipped++;
      continue;
    }
    seen.add(key);
    merged.push(track);
  }

  const finalSorted = sortScrobblesOldestToNewest(merged);
  logger.log(
    `Merged ${sortedExisting.length} existing + ${sortedNew.length} new -> ${finalSorted.length} unique scrobbles (${duplicatesSkipped} duplicates removed)`
  );
  return finalSorted;
}

export function extractScrobblesFromHtml(html, options = {}) {
  const { logger = stderrLogger } = options;
  const $ = cheerio.load(html);
  const rows = $('tr.chartlist-row');

  logger.log(`Found ${rows.length} chartlist rows in HTML`);

  const tracks = [];

  rows.each((index, row) => {
    const $row = $(row);

    const $trackLink = $row.find('td.chartlist-name a').first();
    const $artistLink = $row.find('td.chartlist-artist a').first();
    const $albumLink = $row.find('td.chartlist-image a').first();
    const $img = $row.find('td.chartlist-image img').first();

    const name =
      $trackLink.attr('title')?.trim() ||
      $trackLink.text().trim() ||
      null;

    const artistText =
      $artistLink.attr('title')?.trim() ||
      $artistLink.text().trim() ||
      null;

    const albumText =
      $img.attr('alt')?.trim() ||
      '';

    const rawTimestamp = $row
      .find('form[action$="/library/delete"] input[name="timestamp"]')
      .attr('value')
      ?.trim() || '';

    const tsNum = Number(rawTimestamp);
    const hasTimestamp = rawTimestamp !== '' && Number.isFinite(tsNum) && tsNum > 0;

    if (!artistText || !name) {
      logger.log(`Skipping row ${index + 1}: missing artist or track`);
      return;
    }

    const trackUrl = toAbsoluteUrl($trackLink.attr('href'));
    const imgSrc = $img.attr('src')?.trim() || '';

    const entry = {
      artist: {
        mbid: '',
        '#text': artistText,
      },
      streamable: '0',
      image: buildImagesFromSrc(imgSrc),
      mbid: '',
      album: {
        mbid: '',
        '#text': albumText,
      },
      name,
      url: trackUrl,
    };

    if (hasTimestamp) {
      entry.date = {
        uts: String(tsNum),
        '#text': formatApiDateText(tsNum),
      };
    }

    if ($albumLink.attr('href')) {
      entry.album.url = toAbsoluteUrl($albumLink.attr('href'));
    }

    tracks.push(entry);
  });

  logger.log(`Extracted ${tracks.length} API-formatted scrobbles`);
  return tracks;
}

export async function parseScrobblesHtmlFile(filePath, options = {}) {
  const { logger = stderrLogger } = options;
  logger.log(`Reading HTML file: ${filePath}`);
  const html = await fs.readFile(filePath, 'utf8');
  return extractScrobblesFromHtml(html, { logger });
}

export async function readExistingJsonFile(filePath, options = {}) {
  const { logger = stderrLogger } = options;
  logger.log(`Reading existing JSON file: ${filePath}`);
  const raw = await fs.readFile(filePath, 'utf8');
  const parsed = JSON.parse(raw);

  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (Array.isArray(parsed?.recenttracks?.track)) {
    return parsed.recenttracks.track;
  }

  throw new Error(`Unsupported JSON structure in ${filePath}: expected an array of scrobbles`);
}

export async function processInputs(inputPaths, options = {}) {
  const { logger = stderrLogger } = options;

  const jsonFiles = [];
  const htmlFiles = [];

  for (const filePath of inputPaths) {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.json') {
      jsonFiles.push(filePath);
    } else {
      htmlFiles.push(filePath);
    }
  }

  const existingScrobbles = [];
  for (const jsonFile of jsonFiles) {
    const loaded = await readExistingJsonFile(jsonFile, { logger });
    for (const item of loaded) {
      existingScrobbles.push(item);
    }
  }

  const extractedNew = [];
  for (const htmlFile of htmlFiles) {
    const fileTracks = await parseScrobblesHtmlFile(htmlFile, { logger });
    for (const track of fileTracks) {
      extractedNew.push(track);
    }
  }

  const sortedNew = sortScrobblesOldestToNewest(extractedNew);
  logger.log(`Sorted ${sortedNew.length} newly extracted scrobbles (oldest to newest)`);

  const merged = mergeScrobbles(existingScrobbles, sortedNew, { logger });

  const serialized = `${JSON.stringify(merged, null, 2)}\n`;
  for (const jsonFile of jsonFiles) {
    logger.log(`Writing merged scrobbles back to JSON file: ${jsonFile}`);
    await fs.writeFile(jsonFile, serialized, 'utf8');
  }

  return merged;
}

// Run directly:
//   node parse-scrobble.js pg1.html pg2.html > scrobbles.json
//   node parse-scrobble.js scrobbles.json pg3.html
if (import.meta.url === `file://${process.argv[1]}`) {
  const inputFiles = process.argv.slice(2);
  if (!inputFiles.length) {
    stderrLogger.log('Usage: node parse-scrobble.js [existing.json] <file1.html> [file2.html ...]');
    process.exit(1);
  }

  const result = await processInputs(inputFiles, { logger: stderrLogger });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
