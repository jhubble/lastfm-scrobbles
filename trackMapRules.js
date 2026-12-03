import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_TRACK_MAP_PATH = path.join(__dirname, 'trackMap.json');

export function clearTrackMapCache() {
  cachedNormalizer = null;
}

/**
 * Compiles trackMap.json rules (strip, modify, exclude*, change) into a fast normalizer
 * matching the behavior of topNonLibrary.js.
 */
export function createTrackMapNormalizer(trackMap) {
  if (!trackMap || typeof trackMap !== 'object') {
    return (artist, album, track) => ({ excluded: false, artist, album, track });
  }

  const strip = {
    track: (trackMap.strip?.track || []).map(regex => new RegExp(regex, 'i')),
    album: (trackMap.strip?.album || []).map(regex => new RegExp(regex, 'i')),
    artist: (trackMap.strip?.artist || []).map(regex => new RegExp(regex, 'i')),
  };

  const modifyAll = trackMap.modify?.all || [];
  const modifyTracks = trackMap.modify?.tracks || [];

  const excludeArtists = new Set((trackMap.excludeArtists || []).map(a => a.toUpperCase()));
  const excludeAlbums = new Set((trackMap.excludeAlbums || []).map(a => a.toUpperCase()));
  const excludeArtistAlbums = new Set(
    (trackMap.excludeArtistAlbums || []).map(obj => `${(obj.artist || '').toUpperCase()}\t${(obj.album || '').toUpperCase()}`)
  );
  const excludeTracks = new Set(
    (trackMap.excludeTracks || []).map(t => `${t.artist[0].toUpperCase()}\t${t.album[0].toUpperCase()}\t${t.track[0].toUpperCase()}`)
  );
  const excludeAlbumTracks = trackMap.excludeAlbumTracks || {};

  const changeArtistOnly = new Map();
  const changeNoAlbum = new Map();
  const changeOther = [];

  for (const rule of trackMap.change || []) {
    if (rule.multiple && Array.isArray(rule.multiple) && rule.replace) {
      for (const match of rule.multiple) {
        changeOther.push({
          artist: [match.artist[0], Array.isArray(rule.replace.artist) ? rule.replace.artist[0] : rule.replace.artist],
          album: [match.album[0], Array.isArray(rule.replace.album) ? rule.replace.album[0] : rule.replace.album],
          track: [match.track[0], Array.isArray(rule.replace.track) ? rule.replace.track[0] : rule.replace.track],
        });
      }
    }
    if (
      (!rule.album || rule.album[0] == null) &&
      (rule.track && rule.track[0] != null) &&
      (rule.artist && rule.artist[0] != null)
    ) {
      changeNoAlbum.set(`${rule.artist[0]}\t\t${rule.track[0]}`.toUpperCase(), rule);
    } else if (!rule.album && !rule.track && rule.artist && rule.artist[0]) {
      changeArtistOnly.set(rule.artist[0].toUpperCase(), rule);
    } else {
      changeOther.push(rule);
    }
  }

  function applyRule(rule, artist, album, track) {
    const oartist = artist;
    const oalbum = album;
    const otrack = track;
    const macro = (res, item) =>
      res
        .replace('$current', item)
        .replace('$track', otrack)
        .replace('$artist', oartist)
        .replace('$album', oalbum);

    if (
      (!rule.artist || rule.artist[0] === null || rule.artist[0].toUpperCase() === artist.toUpperCase()) &&
      (!rule.track || rule.track[0] === null || rule.track[0].toUpperCase() === track.toUpperCase()) &&
      (!rule.album || rule.album[0] === null || rule.album[0].toUpperCase() === album.toUpperCase())
    ) {
      artist = rule.artist?.[1] != null ? macro(rule.artist[1], artist) : artist;
      album = rule.album?.[1] != null ? macro(rule.album[1], album) : album;
      track = rule.track?.[1] != null ? macro(rule.track[1], track) : track;
    }
    return { artist, album, track };
  }

  return function normalizeWithTrackMap(rawArtist, rawAlbum, rawTrack) {
    let artist = rawArtist || '';
    let album = rawAlbum || '';
    let track = rawTrack || '';

    // 1. Strip regexes
    if (track) {
      for (const regex of strip.track) track = track.replace(regex, '');
    }
    if (album) {
      for (const regex of strip.album) album = album.replace(regex, '');
    }
    if (artist) {
      for (const regex of strip.artist) artist = artist.replace(regex, '');
    }

    // 2. Simple character/string substitutions
    for (const replacer of modifyAll) {
      artist = artist.replaceAll(replacer[0], replacer[1]);
      album = album.replaceAll(replacer[0], replacer[1]);
      track = track.replaceAll(replacer[0], replacer[1]);
    }
    for (const replacer of modifyTracks) {
      track = track.replaceAll(replacer[0], replacer[1]);
    }

    // 3. Exclusions
    const ucArtist = artist.toUpperCase();
    const ucAlbum = album.toUpperCase();
    const ucTrack = track.toUpperCase();
    if (
      excludeArtists.has(ucArtist) ||
      (excludeAlbumTracks[album] && excludeAlbumTracks[album].includes(track)) ||
      excludeAlbums.has(ucAlbum) ||
      excludeArtistAlbums.has(`${ucArtist}\t${ucAlbum}`) ||
      excludeTracks.has(`${ucArtist}\t${ucAlbum}\t${ucTrack}`)
    ) {
      return { excluded: true, artist, album, track };
    }

    // 4. Change rules: artistOnly -> other -> noAlbum
    const artistRule = changeArtistOnly.get(ucArtist);
    if (artistRule) {
      ({ artist, album, track } = applyRule(artistRule, artist, album, track));
    }

    for (const rule of changeOther) {
      ({ artist, album, track } = applyRule(rule, artist, album, track));
    }

    const noAlbumRule = changeNoAlbum.get(`${artist}\t\t${track}`.toUpperCase());
    if (noAlbumRule) {
      ({ artist, album, track } = applyRule(noAlbumRule, artist, album, track));
    }

    return { excluded: false, artist, album, track };
  };
}

let cachedNormalizer = null;

/**
 * Lazily loads and caches the default trackMap.json normalizer.
 */
export function getDefaultTrackMapNormalizer() {
  if (cachedNormalizer) return cachedNormalizer;
  try {
    const raw = fs.readFileSync(DEFAULT_TRACK_MAP_PATH, 'utf8');
    cachedNormalizer = createTrackMapNormalizer(JSON.parse(raw));
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
    cachedNormalizer = createTrackMapNormalizer(null);
  }
  return cachedNormalizer;
}
