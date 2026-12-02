// Node.js (Node 18+): npm install cheerio
import fs from 'node:fs/promises';
import * as cheerio from 'cheerio';

export function extractScrobblesFromHtml(html, options = {}) {
  const { logger = console } = options;
  const $ = cheerio.load(html);
  const rows = $('tr.chartlist-row');

  logger.log(`Found ${rows.length} chartlist rows in HTML`);

  const scrobbles = [];

  rows.each((index, row) => {
    const $row = $(row);

    const track =
      $row.find('td.chartlist-name a').first().attr('title')?.trim() ||
      $row.find('td.chartlist-name a').first().text().trim() ||
      null;

    const artist =
      $row.find('td.chartlist-artist a').first().attr('title')?.trim() ||
      $row.find('td.chartlist-artist a').first().text().trim() ||
      null;

    const album =
      $row.find('td.chartlist-image img').first().attr('alt')?.trim() || null;

    const rawTimestamp = $row
      .find('form[action$="/library/delete"] input[name="timestamp"]')
      .attr('value');
    const timestamp = rawTimestamp ? Number(rawTimestamp) : null;

    const $tsSpan = $row.find('td.chartlist-timestamp span').first();
    const displayDate = $tsSpan.attr('title')?.trim() || null;
    const relativeTime = $tsSpan.text().replace(/\s+/g, ' ').trim() || null;

    const lovedState = $row
      .find('td.chartlist-loved [data-toggle-button-current-state]')
      .attr('data-toggle-button-current-state');

    if (!artist || !track) {
      logger.log(`Skipping row ${index + 1}: missing artist or track`);
      return;
    }

    scrobbles.push({
      artist,
      track,
      album,
      timestamp: Number.isFinite(timestamp) ? timestamp : null,
      isoDate: Number.isFinite(timestamp) && timestamp > 0
        ? new Date(timestamp * 1000).toISOString()
        : null,
      displayDate,
      relativeTime,
      loved: lovedState === 'loved',
    });
  });

  logger.log(`Extracted ${scrobbles.length} scrobbles`);
  return scrobbles;
}

export async function parseScrobblesFile(filePath, options = {}) {
  const { logger = console } = options;
  logger.log(`Reading HTML file: ${filePath}`);
  const html = await fs.readFile(filePath, 'utf8');
  return extractScrobblesFromHtml(html, { logger });
}

// Run directly: node parse-scrobbles.js pg1.html
if (import.meta.url === `file://${process.argv[1]}`) {
  const inputFile = process.argv[2] || 'pg1.html';
  const scrobbles = await parseScrobblesFile(inputFile);
  console.log(JSON.stringify(scrobbles, null, 2));
}
