// Node.js (Node 18+ with native fetch) and cheerio
import * as cheerio from 'cheerio';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchPageWithRetry(url, userAgent, retries = 3, baseDelayMs = 1500) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(url, {
      headers: {
        'User-Agent': userAgent,
        'Accept': 'text/html,application/xhtml+xml',
      },
    });

    if (res.ok) {
      return await res.text();
    }

    const isRetryable = res.status === 429 || res.status >= 500;
    if (!isRetryable || attempt === retries) {
      throw new Error(`Request failed for ${url}: ${res.status} ${res.statusText}`);
    }

    const retryAfter = res.headers.get('retry-after');
    const retryAfterMs = retryAfter ? Number(retryAfter) * 1000 : NaN;
    const backoffMs = !Number.isNaN(retryAfterMs) && retryAfterMs > 0
      ? retryAfterMs
      : baseDelayMs * (2 ** attempt) + Math.floor(Math.random() * 400);

    await sleep(backoffMs);
  }
}

export async function getRecentScrobbles(username, days = 3, options = {}) {
  const {
    delayMs = 750,           // Pause between page requests
    jitterMs = 250,          // Random extra delay to avoid bursty traffic
    maxPages = 20,           // Safety cap (20 pages = up to 1,000 recent scrobbles)
    sinceTimestamp = null,   // Stop as soon as a scrobble has timestamp <= sinceTimestamp (Unix seconds)
    userAgent = `ScrobbleFetcher/1.0 (user:${username})`,
  } = options;

  const normalizedSince = sinceTimestamp !== null && sinceTimestamp !== undefined
    ? Number(sinceTimestamp)
    : null;

  if (normalizedSince !== null && Number.isNaN(normalizedSince)) {
    throw new TypeError('options.sinceTimestamp must be a valid Unix timestamp in seconds');
  }

  const cutoff = Math.floor(Date.now() / 1000) - (days * 86400);
  const scrobbles = [];

  for (let page = 1; page <= maxPages; page++) {
    if (page > 1) {
      const waitTime = delayMs + Math.floor(Math.random() * jitterMs);
      await sleep(waitTime);
    }

    const url = `https://www.last.fm/user/${encodeURIComponent(username)}/library?page=${page}`;
    const html = await fetchPageWithRetry(url, userAgent);
    const $ = cheerio.load(html);
    const rows = $('tr.chartlist-row');

    if (!rows.length) break;

    let shouldStop = false;
    rows.each((_, row) => {
      // Skip the "Scrobbling now" row, which has no timestamp
      const timestamp = Number($(row).find('td.chartlist-timestamp span').attr('data-timestamp'));
      if (!timestamp) return;

      // Stop if we hit an already-seen timestamp or go past the lookback window
      if ((normalizedSince !== null && timestamp <= normalizedSince) || timestamp < cutoff) {
        shouldStop = true;
        return false; // Stop iterating rows on this page
      }

      scrobbles.push({
        artist: $(row).find('.chartlist-artist a').text().trim(),
        track: $(row).find('.chartlist-name a').text().trim(),
        album: $(row).find('.chartlist-album a').text().trim() || null,
        timestamp,
        date: new Date(timestamp * 1000).toISOString(),
      });
    });

    if (shouldStop) break;
  }

  return scrobbles;
}
