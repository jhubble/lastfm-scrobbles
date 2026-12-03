(() => {
  const username = new URLSearchParams(location.search).get('username') || '';
  const $ = id => document.getElementById(id);
  $('back').href = `analysis.html?username=${encodeURIComponent(username)}`;
  const text = value => typeof value === 'string' ? value : String(value?.['#text'] || value?.name || '');
  const key = value => String(value || '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase();
  let saved, credits, tracks = [], trackItems = [], albumItems = [], selectedTrack = null, selectedAlbum = null;
  let rawArtistTrackIndexes = new Map(), visibleTracksCache = null, visibleAlbumsCache = null;
  let variantsWriteQueue = Promise.resolve();
  let trackSearchDebounce;
  let suggestedArtistMappingKeys = new Set();
  const artistTreatment = name => {
    const raw = window.ScrobbleVariants.rawKey(name);
    const separate = (saved?.decisions?.artists || []).some(decision => decision.status === 'separate'
      && (decision.variants || []).some(value => window.ScrobbleVariants.rawKey(value) === raw));
    if (separate) return 'kept separate';
    const mapped = (saved?.groups?.artists || []).some(group => [group.canonical, ...(group.variants || [])]
      .some(value => window.ScrobbleVariants.rawKey(value) === raw));
    const identityMapped = (credits?.artists || []).some(rule => [rule.canonical, ...(rule.variants || [])]
      .some(value => window.ScrobbleVariants.rawKey(value) === raw));
    return mapped || identityMapped ? 'mapped group' : '';
  };
  const appendArtistBadge = (button, names, extraStatuses = []) => {
    const statuses = [...new Set([...names.map(name => artistTreatment(name)).filter(Boolean), ...extraStatuses])];
    for (const status of statuses) {
      const badge = document.createElement('span');
      const statusClass = status === 'kept separate' ? 'separate' : status === 'single artist' ? 'single' : 'grouped';
      badge.className = `identity-badge identity-badge-${statusClass}`;
      badge.textContent = status === 'kept separate' ? 'Kept separate' : status === 'single artist' ? 'Single artist' : 'Mapped group';
      button.append(badge);
    }
    if (statuses.includes('mapped group')) button.classList.add('item-mapped-group');
    if (statuses.includes('kept separate')) button.classList.add('item-kept-separate');
    if (statuses.includes('single artist')) button.classList.add('item-single-artist');
  };
  const showUnmapped = () => $('showUnmapped').checked;
  const visibleTrackItems = () => {
    if (showUnmapped()) return trackItems;
    if (visibleTracksCache) return visibleTracksCache;
    const groups = new Map();
    for (const item of trackItems) {
      const rule = credits.tracks.find(value => key(value.credit) === key(item.credit));
      const names = rule?.artists || suggestedSplit(item.credit);
      const mappedNames = (rule?.notCollaboration ? [item.credit] : names).map(name => window.ScrobbleVariants.resolveArtist(name));
      const groupKey = mappedNames.map(key).sort().join('\u0000');
      const group = groups.get(groupKey) || { ...item, count: 0, examples: new Map(), identifiers: new Set(), aliases: [], displayCredit: mappedNames.join(' & ') };
      group.count += item.count; group.aliases.push(item.credit);
      for (const [title, count] of item.examples) group.examples.set(title, (group.examples.get(title) || 0) + count);
      for (const id of item.identifiers) group.identifiers.add(id);
      groups.set(groupKey, group);
    }
    visibleTracksCache = [...groups.values()].sort((a, b) => b.count - a.count || a.displayCredit.localeCompare(b.displayCredit));
    return visibleTracksCache;
  };
  const visibleAlbumItems = () => {
    if (showUnmapped()) return albumItems;
    if (visibleAlbumsCache) return visibleAlbumsCache;
    const groups = new Map();
    for (const item of albumItems) {
      const artist = window.ScrobbleVariants.resolveArtist(item.artist);
      const album = window.ScrobbleVariants.resolveAlbum(item.artist, item.album);
      const groupKey = `${key(artist)}\u0000${key(album)}`;
      const group = groups.get(groupKey) || { ...item, artist, album, count: 0, titles: new Map(), artists: new Map(), identifiers: new Set(), aliases: [] };
      group.count += item.count; group.aliases.push(item);
      for (const [title, count] of item.titles) group.titles.set(title, (group.titles.get(title) || 0) + count);
      for (const [name, count] of item.artists) {
        const mapped = window.ScrobbleVariants.resolveArtist(name);
        group.artists.set(mapped, (group.artists.get(mapped) || 0) + count);
      }
      for (const id of item.identifiers) group.identifiers.add(id);
      groups.set(groupKey, group);
    }
    visibleAlbumsCache = [...groups.values()].sort((a, b) => b.count - a.count || a.album.localeCompare(b.album));
    return visibleAlbumsCache;
  };
  const hasSuggestedArtistMapping = names => names.some(name => suggestedArtistMappingKeys.has(window.ScrobbleVariants.rawKey(name)));
  const refreshSuggestedArtistMappings = () => {
    suggestedArtistMappingKeys = new Set(window.ScrobbleVariants.detect(tracks).artists
      .filter(candidate => candidate.status === 'unselected')
      .flatMap(candidate => candidate.variants.map(value => window.ScrobbleVariants.rawKey(value))));
  };
  const suggestedSplit = credit => {
    const value = String(credit || '');
    const separator = value.includes('&')
      ? /\s*(?:,|\s+(?:feat(?:uring)?\.?|ft\.?|with|x|&|\+)\s*)/iu
      : /\s+(?:feat(?:uring)?\.?|ft\.?|with|x|&|\+)\s+/iu;
    return value.split(separator).map(part => part.trim()).filter(Boolean);
  };
  const report = message => { $('status').textContent = message; };
  const enqueueVariantsWrite = operation => {
    const task = variantsWriteQueue.catch(() => {}).then(operation);
    variantsWriteQueue = task.then(() => undefined, () => undefined);
    return task;
  };
  async function save() {
    const creditSnapshot = structuredClone(credits);
    window.ScrobbleVariants.setCredits(creditSnapshot);
    visibleTracksCache = null;
    visibleAlbumsCache = null;
    return enqueueVariantsWrite(() => AppTiming.time('Credits page: save credit rules', async () => {
      const response = await fetch(`/api/scrobbles/${encodeURIComponent(username)}/variants`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...saved, credits: creditSnapshot }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Could not save credits.');
      saved = body.variants;
      renderTrackList(); renderAlbumList();
    }));
  }
  async function saveArtistMapping(observedName, canonicalName) {
    const canonical = canonicalName.trim();
    if (!canonical) throw new Error('Enter a canonical artist name.');
    return enqueueVariantsWrite(async () => {
      const groups = structuredClone(saved.groups);
      const decisions = structuredClone(saved.decisions);
      const norm = value => window.ScrobbleVariants.rawKey(value);
      const matches = group => [group.canonical, ...(group.variants || [])].some(value => norm(value) === norm(observedName) || norm(value) === norm(canonical));
      const related = groups.artists.filter(matches);
      const merged = [...new Set([observedName, canonical, ...related.flatMap(group => [group.canonical, ...(group.variants || [])])])];
      groups.artists = groups.artists.filter(group => !matches(group));
      groups.artists.push({ canonical, variants: merged.filter(value => norm(value) !== norm(canonical)) });
      decisions.artists = decisions.artists.filter(group => ![...(group.variants || [])].some(value => merged.some(name => norm(name) === norm(value))));
      const result = await window.ScrobbleVariants.save(username, groups, decisions);
      saved.groups = result.groups; saved.decisions = result.decisions;
      visibleTracksCache = null;
      visibleAlbumsCache = null;
      refreshSuggestedArtistMappings();
      renderTrackList(); renderAlbumList();
      if (selectedTrack) renderTrackEditor(selectedTrack.credit, selectedTrack);
      if (selectedAlbum) renderAlbumEditor(selectedAlbum.artist, selectedAlbum.album);
    });
  }
  const appendRelated = (parent, label, rows, renderRow) => {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `${label}: ${rows.length}`; details.append(summary);
    if (rows.length) {
      const list = document.createElement('ul');
      for (const row of rows) { const li = document.createElement('li'); li.textContent = renderRow(row); list.append(li); }
      details.append(list);
    }
    parent.append(details);
  };
  const yieldToBrowser = () => new Promise(resolve => setTimeout(resolve, 0));
  async function albumsForTrackCredit(credit, isCurrent, onProgress) {
    const artists = new Set(window.ScrobbleVariants.splitCredit(credit).map(name => key(window.ScrobbleVariants.resolveArtist(name))));
    const albums = new Map();
    const candidateIndexes = new Set();
    for (const [artistKey, indexes] of rawArtistTrackIndexes) {
      if (window.ScrobbleVariants.splitCredit(artistKey).some(name => artists.has(key(window.ScrobbleVariants.resolveArtist(name))))) {
        for (const index of indexes) candidateIndexes.add(index);
      }
    }
    const indexes = [...candidateIndexes];
    const batchSize = 1000;
    for (let start = 0; start < indexes.length; start += batchSize) {
      if (!isCurrent()) return [];
      const end = Math.min(start + batchSize, indexes.length);
      for (let i = start; i < end; i++) {
        const track = tracks[indexes[i]];
        const trackArtist = text(track.artist), album = text(track.album);
        if (!album) continue;
        const mbid = typeof track.album === 'object' ? track.album?.mbid : '';
        const albumRule = window.ScrobbleVariants.albumCredit(trackArtist, album);
        const primaryKey = albumRule?.compilation ? 'various artists' : (albumRule?.primaryArtists || [window.ScrobbleVariants.resolveArtist(trackArtist)]).map(name => key(window.ScrobbleVariants.resolveArtist(name))).sort().join('+');
        const albumKey = mbid ? `mbid:${mbid}` : `${key(window.ScrobbleVariants.resolveAlbum(trackArtist, album))}\u0000${primaryKey}`;
        const entry = albums.get(albumKey) || { album: window.ScrobbleVariants.resolveAlbum(trackArtist, album), count: 0, titles: new Set(), artists: new Set(), matchingCredit: false };
        entry.count++; entry.titles.add(text(track.name) || 'Unknown track');
        const trackArtists = window.ScrobbleVariants.splitCredit(trackArtist);
        for (const name of trackArtists) entry.artists.add(window.ScrobbleVariants.resolveArtist(name));
        if (trackArtists.some(name => artists.has(key(window.ScrobbleVariants.resolveArtist(name))))) entry.matchingCredit = true;
        albums.set(albumKey, entry);
      }
      onProgress(end, indexes.length);
      if (end < indexes.length) await yieldToBrowser();
    }
    if (!isCurrent()) return [];
    return [...albums.values()].filter(item => item.matchingCredit).sort((a, b) => b.count - a.count || a.album.localeCompare(b.album));
  }
  async function albumsForAlbumCredit(item, currentAlbum, isCurrent) {
    const currentRule = credits.albums.find(rule => key(rule.album) === key(item.album) && (!rule.artist || key(rule.artist) === key(item.artist)));
    const currentArtists = currentRule
      ? [...(currentRule.primaryArtists || []), ...(currentRule.featuredArtists || [])]
      : [item.artist, ...item.artists.keys()].flatMap(name => window.ScrobbleVariants.splitCredit(name));
    const target = new Set(currentArtists.map(name => key(window.ScrobbleVariants.resolveArtist(name))));
    const related = [];
    const batchSize = 300;
    for (let start = 0; start < albumItems.length; start += batchSize) {
      if (!isCurrent()) return [];
      const end = Math.min(start + batchSize, albumItems.length);
      for (let i = start; i < end; i++) {
        const candidate = albumItems[i];
        if (candidate === currentAlbum) continue;
        const rule = credits.albums.find(value => key(value.album) === key(candidate.album) && (!value.artist || key(value.artist) === key(candidate.artist)));
        const artists = rule ? [...(rule.primaryArtists || []), ...(rule.featuredArtists || [])]
          : [candidate.artist, ...candidate.artists.keys()].flatMap(value => window.ScrobbleVariants.splitCredit(value));
        if (artists.some(value => target.has(key(window.ScrobbleVariants.resolveArtist(value))))) related.push(candidate);
      }
      if (end < albumItems.length) await yieldToBrowser();
    }
    return isCurrent() ? related : [];
  }
  function observed() {
    const creditCounts = new Map(), albumMap = new Map();
    rawArtistTrackIndexes = new Map();
    for (let trackIndex = 0; trackIndex < tracks.length; trackIndex++) {
      const track = tracks[trackIndex];
      const artist = text(track.artist) || 'Unknown artist', album = text(track.album), title = text(track.name) || 'Unknown track';
      const artistKey = key(artist);
      const artistIndexes = rawArtistTrackIndexes.get(artistKey) || [];
      artistIndexes.push(trackIndex);
      rawArtistTrackIndexes.set(artistKey, artistIndexes);
      const credit = creditCounts.get(artistKey) || { credit: artist, count: 0, examples: new Map(), identifiers: new Set() };
      const artistMbid = typeof track.artist === 'object' ? track.artist?.mbid : null;
      if (artistMbid) credit.identifiers.add(artistMbid);
      credit.count++; credit.examples.set(title, (credit.examples.get(title) || 0) + 1); creditCounts.set(key(artist), credit);
      if (!album) continue;
      const albumKey = `${key(artist)}\u0000${key(album)}`;
      const entry = albumMap.get(albumKey) || { artist, album, count: 0, titles: new Map(), artists: new Map(), artistTracks: new Map(), identifiers: new Set() };
      const albumMbid = typeof track.album === 'object' ? track.album?.mbid : null;
      if (albumMbid) entry.identifiers.add(albumMbid);
      entry.count++; entry.titles.set(title, (entry.titles.get(title) || 0) + 1);
      const artistTitles = entry.artistTracks.get(artist) || new Set(); artistTitles.add(title); entry.artistTracks.set(artist, artistTitles);
      entry.artists.set(artist, artistTitles.size); albumMap.set(albumKey, entry);
    }
    trackItems = [...creditCounts.values()].sort((a, b) => b.count - a.count || a.credit.localeCompare(b.credit));
    albumItems = [...albumMap.values()].sort((a, b) => b.count - a.count || a.album.localeCompare(b.album));
    visibleTracksCache = null;
    visibleAlbumsCache = null;
  }
  async function refreshLists() {
    await AppTiming.time('Credits page: aggregate observed track and album credits', () => observed());
    await AppTiming.time('Credits page: detect suggested artist mappings', () => refreshSuggestedArtistMappings());
    await AppTiming.time('Credits page: render track credit list', () => renderTrackList());
    await AppTiming.time('Credits page: render album credit list', () => renderAlbumList());
    await AppTiming.time('Credits page: initialize selected editors and identity rules', () => {
      if (selectedTrack) renderTrackEditor(selectedTrack.credit, selectedTrack);
      if (selectedAlbum) renderAlbumEditor(selectedAlbum.artist, selectedAlbum.album);
      $('identityRules').value = JSON.stringify(credits.artists, null, 2);
    });
  }
  function renderTrackList() {
    const query = key($('trackSearch').value);
    const root = $('trackItems'); root.replaceChildren();
    const selectedFilters = [...document.querySelectorAll('[data-track-filter]:checked')].map(input => input.dataset.trackFilter);
    const items = visibleTrackItems().filter(item => {
      const aliases = item.aliases || [item.credit];
      const categories = new Set();
      for (const alias of aliases) {
        const rule = credits.tracks.find(value => key(value.credit) === key(alias));
        const suggested = suggestedSplit(alias);
        const hasIndicator = suggested.length > 1;
        if (hasIndicator && !rule) categories.add('needs-review');
        if (rule && !rule.notCollaboration) categories.add('split-applied');
        if (rule?.notCollaboration) categories.add('single-artist');
        const mappedNames = suggested.map(name => window.ScrobbleVariants.resolveArtist(name));
        if (artistTreatment(alias) === 'mapped group'
          || (mappedNames.length > 1 && new Set(mappedNames.map(key)).size === 1
            && mappedNames.some(name => artistTreatment(name) === 'mapped group'))) categories.add('mapped-group');
      }
      const matchesMode = !selectedFilters.length || selectedFilters.some(filter => categories.has(filter));
      return matchesMode && (!query || key(item.displayCredit || item.credit).includes(query));
    });
    if (!items.length) { root.innerHTML = '<div class="empty">No matching credits.</div>'; return; }
    for (const item of items) {
      const aliases = item.aliases || [item.credit];
      const rule = credits.tracks.find(value => key(value.credit) === key(item.credit));
      const split = rule?.artists || suggestedSplit(item.credit);
      const pendingSplits = aliases.filter(alias => suggestedSplit(alias).length > 1
        && !credits.tracks.some(value => key(value.credit) === key(alias))).length;
      const button = document.createElement('button'); button.className = `item${selectedTrack?.credit === item.credit ? ' active' : ''}`;
      button.innerHTML = '';
      button.append(document.createTextNode(item.displayCredit || item.credit));
      const names = rule?.artists || suggestedSplit(item.credit);
      appendArtistBadge(button, rule?.notCollaboration ? [item.credit] : names, rule?.notCollaboration ? ['single artist'] : []);
      const detail = document.createElement('small'); detail.textContent = `${item.count.toLocaleString()} scrobbles · ${item.identifiers.size ? `${item.identifiers.size} artist MBID(s) · ` : ''}${aliases.length > 1 ? `${pendingSplits} of ${aliases.length} grouped credits still need a split · ` : ''}${rule?.notCollaboration ? 'override: single artist' : rule ? 'custom rule' : split.length > 1 ? `suggested: ${split.join(' / ')}` : 'no collaboration marker'}`;
      button.append(detail); button.addEventListener('click', () => {
        root.querySelector('.item.active')?.classList.remove('active');
        button.classList.add('active');
        selectedTrack = item;
        renderTrackEditor(item.credit, item);
      }); root.append(button);
    }
  }
  function renderTrackEditor(credit, trackGroup = null) {
    const item = trackItems.find(value => value.credit === credit); if (!item) return;
    const targetCredits = [...new Set(trackGroup?.aliases?.length ? trackGroup.aliases : [credit])];
    const matchingRules = credits.tracks.filter(value => targetCredits.some(alias => key(value.credit) === key(alias)));
    const rule = matchingRules.find(value => key(value.credit) === key(credit)) || matchingRules[0] || null;
    const hasTrackRule = matchingRules.length > 0;
    const allSingleArtist = hasTrackRule && matchingRules.length === targetCredits.length && matchingRules.every(value => value.notCollaboration);
    const contributors = rule?.artists || suggestedSplit(credit);
    const editor = $('trackEditor'); editor.replaceChildren();
    const p = document.createElement('p'); p.className = 'muted';
    p.textContent = targetCredits.length > 1
      ? `${item.count.toLocaleString()} scrobbles across ${targetCredits.length} mapped credits. Split actions apply to every credit in this group.`
      : `${item.count.toLocaleString()} scrobbles use this exact artist credit. The rule applies to all of them.`;
    p.textContent += item.identifiers.size ? ` Artist MBID(s): ${[...item.identifiers].join(', ')}` : ' No artist MBID is present in these scrobbles.';
    editor.append(p);
    const list = document.createElement('p'); list.textContent = 'Tracks using this credit: '; list.append(document.createTextNode([...item.examples.keys()].slice(0, 12).join(' · ') + (item.examples.size > 12 ? ' …' : ''))); editor.append(list);
    const albumDetails = document.createElement('details');
    const albumSummary = document.createElement('summary'); albumSummary.textContent = 'Albums containing this contributor credit: finding…'; albumDetails.append(albumSummary);
    editor.append(albumDetails);
    setTimeout(async () => {
      const isCurrent = () => albumDetails.isConnected && selectedTrack?.credit === credit;
      const relatedAlbums = await AppTiming.time('Credits page: find albums containing track credit', () =>
        albumsForTrackCredit(credit, isCurrent, (done, total) => {
          if (isCurrent()) albumSummary.textContent = `Albums containing this contributor credit: checking ${done.toLocaleString()} of ${total.toLocaleString()} scrobbles…`;
        }));
      if (!isCurrent()) return;
      albumSummary.textContent = `Albums containing this contributor credit: ${relatedAlbums.length}`;
      if (!relatedAlbums.length) return;
      const albumList = document.createElement('ul');
      for (const related of relatedAlbums) {
        const li = document.createElement('li');
        const albumTitle = document.createElement('strong'); albumTitle.textContent = `${related.album} · ${related.count} plays`;
        li.append(albumTitle);
        const contents = document.createElement('details'); const contentsSummary = document.createElement('summary'); contentsSummary.textContent = `${related.titles.size} tracks · artists: ${[...related.artists].join(', ')}`; contents.append(contentsSummary);
        const trackList = document.createElement('ul');
        for (const title of related.titles) { const trackRow = document.createElement('li'); trackRow.textContent = title; trackList.append(trackRow); }
        contents.append(trackList); li.append(contents); albumList.append(li);
      }
      albumDetails.append(albumList);
    }, 0);
    const label = document.createElement('label'); label.textContent = 'Contributor names, one per line';
    const input = document.createElement('textarea'); input.value = contributors.join('\n');
    const mappingHeading = document.createElement('h3'); mappingHeading.textContent = 'Map contributor names and set artist category'; editor.append(mappingHeading);
    const mappingNames = rule?.notCollaboration ? [credit] : contributors;
    for (const contributor of [...new Set(mappingNames.length ? mappingNames : contributors)]) {
      const block = document.createElement('div'); block.className = 'card';
      const observedName = contributor;
      const resolvedName = window.ScrobbleVariants.resolveArtist(observedName);
      const mappingLabel = document.createElement('label'); mappingLabel.textContent = `Observed artist name: ${observedName}`; block.append(mappingLabel);
      const knownVariants = window.ScrobbleVariants.variantsFor('artists', '', observedName);
      const variantSummary = document.createElement('p'); variantSummary.className = 'muted';
      variantSummary.textContent = knownVariants.length > 1 ? `Already mapped spellings: ${knownVariants.join(' · ')}` : 'No other spellings are currently mapped to this artist.';
      block.append(variantSummary);
      const canonicalInput = document.createElement('input'); canonicalInput.type = 'text'; canonicalInput.value = resolvedName; block.append(canonicalInput);
      const mapButton = document.createElement('button'); mapButton.className = 'secondary'; mapButton.textContent = 'Save artist name mapping';
      mapButton.addEventListener('click', event => window.withButtonSpinner(event.currentTarget, async () => {
        try { await saveArtistMapping(observedName, canonicalInput.value); report(`Mapped “${observedName}” to “${canonicalInput.value.trim()}”.`); }
        catch (error) { report(error.message); }
      })); block.append(mapButton);
      const categoryLabel = document.createElement('label'); categoryLabel.textContent = `Listening category for ${resolvedName}`; block.append(categoryLabel);
      const category = document.createElement('select');
      const override = window.ScrobbleCategories.entityOverride('artist', '', resolvedName);
      for (const [value, label] of [['auto', 'Automatic'], ['music', 'Music'], ['audiobook', 'Audiobook'], ['both', 'Both']]) {
        const option = document.createElement('option'); option.value = value; option.textContent = value; option.selected = (override || 'auto') === value; category.append(option);
      }
      category.addEventListener('change', async () => {
        category.disabled = true;
        try {
          await window.ScrobbleCategories.setCategory(username, { type: 'artist', artist: '', name: resolvedName }, category.value, tracks);
          report(`Saved ${category.value} category for “${resolvedName}”.`);
        } catch (error) { report(error.message); category.value = override || 'auto'; }
        category.disabled = false;
      }); block.append(category); editor.append(block);
    }
    const persistRuleInBackground = message => {
      window.ScrobbleVariants.setCredits(credits);
      visibleTracksCache = null;
      visibleAlbumsCache = null;
      renderTrackList();
      const updatedGroup = visibleTrackItems().find(group => (group.aliases || [group.credit]).some(alias => key(alias) === key(credit)));
      if (updatedGroup) {
        selectedTrack = updatedGroup;
        renderTrackEditor(updatedGroup.credit, updatedGroup);
      }
      report(`Saving rule for “${credit}”…`);
      void save().then(() => report(message)).catch(error => report(`Could not save rule for “${credit}”: ${error.message}`));
    };
    const saveSplitRule = () => {
      const names = input.value.split('\n').map(value => value.trim()).filter(Boolean);
      if (!names.length) { report('Enter at least one artist.'); return; }
      for (const targetCredit of targetCredits) {
        const index = credits.tracks.findIndex(value => key(value.credit) === key(targetCredit));
        const existing = index >= 0 ? credits.tracks[index] : {};
        const next = { ...existing, credit: targetCredit, artists: names, notCollaboration: false };
        if (index >= 0) credits.tracks[index] = next; else credits.tracks.push(next);
      }
      persistRuleInBackground(`Saved split for ${targetCredits.length} credit${targetCredits.length === 1 ? '' : 's'} in “${credit}”.`);
    };
    const markSingleArtist = () => {
      for (const targetCredit of targetCredits) {
        const index = credits.tracks.findIndex(value => key(value.credit) === key(targetCredit));
        const singleRule = { credit: targetCredit, artists: [targetCredit], notCollaboration: true };
        if (index >= 0) credits.tracks[index] = singleRule; else credits.tracks.push(singleRule);
      }
      persistRuleInBackground(`Marked ${targetCredits.length} credit${targetCredits.length === 1 ? '' : 's'} as not a collaboration.`);
    };
    const removeSplitRule = () => {
      const priorRules = credits.tracks.filter(value => targetCredits.some(alias => key(alias) === key(value.credit)));
      if (!priorRules.length) return;
      credits.tracks = credits.tracks.filter(value => !targetCredits.some(alias => key(alias) === key(value.credit)));
      const hadSingleArtist = priorRules.some(value => value.notCollaboration);
      persistRuleInBackground(hadSingleArtist
        ? `Removed rules for ${targetCredits.length} credit${targetCredits.length === 1 ? '' : 's'}; collaboration suggestions will apply.`
        : `Removed splits for ${targetCredits.length} credit${targetCredits.length === 1 ? '' : 's'}; suggestions will apply.`);
    };
    const createSplitRuleActions = () => {
      const actions = document.createElement('div'); actions.className = 'split-rule-actions';
      const groupLabel = targetCredits.length > 1 ? ` (${targetCredits.length} grouped credits)` : '';
      const saveButton = document.createElement('button'); saveButton.textContent = `${hasTrackRule ? 'Update split rule' : 'Save suggested split'}${groupLabel}`;
      saveButton.addEventListener('click', event => window.withButtonSpinner(event.currentTarget, saveSplitRule)); actions.append(saveButton);
      const singleArtistButton = document.createElement('button'); singleArtistButton.className = 'secondary';
      singleArtistButton.textContent = `Mark as not a collaboration${groupLabel}`;
      singleArtistButton.disabled = allSingleArtist;
      singleArtistButton.addEventListener('click', event => window.withButtonSpinner(event.currentTarget, markSingleArtist)); actions.append(singleArtistButton);
      const remove = document.createElement('button'); remove.className = 'secondary';
      remove.textContent = `${matchingRules.some(value => value.notCollaboration) ? 'Remove single-artist override' : 'Remove split rule'}${groupLabel}`;
      remove.disabled = !hasTrackRule;
      remove.addEventListener('click', event => window.withButtonSpinner(event.currentTarget, removeSplitRule)); actions.append(remove);
      return actions;
    };
    editor.prepend(createSplitRuleActions(), label, input);
    editor.append(createSplitRuleActions());
  }
  function renderAlbumList() {
    const query = key($('albumSearch').value); const root = $('albumItems'); root.replaceChildren();
    const mode = $('albumFilter').value;
    const items = visibleAlbumItems().filter(item => {
      const hasRule = credits.albums.some(rule => key(rule.album) === key(item.album) && (!rule.artist || key(rule.artist) === key(item.artist)));
      const hasMappingSuggestion = hasSuggestedArtistMapping((item.aliases || [item]).map(alias => typeof alias === 'string' ? alias : alias.artist));
      const hasSuggestion = item.artists.size > 1;
      const matchesMode = mode === 'all' || (mode === 'identifier' && item.identifiers.size > 0) || (mode === 'rule' && hasRule)
        || (mode === 'mapping-suggestion' && hasMappingSuggestion)
        || (mode === 'suggestion' && hasSuggestion) || (mode === 'override' && hasRule) || (mode === 'collab-rule' && (hasSuggestion || hasRule));
      return matchesMode && (!query || key(`${item.artist} ${item.album}`).includes(query));
    });
    if (!items.length) { root.innerHTML = '<div class="empty">No matching albums.</div>'; return; }
    for (const item of items) {
      const rule = credits.albums.find(value => key(value.album) === key(item.album) && (!value.artist || key(value.artist) === key(item.artist)));
      const artists = [...item.artists].sort((a, b) => b[1] - a[1]);
      const suggested = artists.length > 1 ? `${artists[0][0]} (primary?) · ${artists.slice(1).map(([name]) => name).join(', ')}` : artists[0]?.[0] || item.artist;
      const isSelected = item.aliases?.some(alias => alias.artist === selectedAlbum?.artist && alias.album === selectedAlbum?.album)
        || (selectedAlbum?.artist === item.artist && selectedAlbum?.album === item.album);
      const button = document.createElement('button'); button.className = `item${isSelected ? ' active' : ''}`;
      button.append(document.createTextNode(item.album)); const detail = document.createElement('small');
      appendArtistBadge(button, [item.artist, ...(item.artists?.keys?.() || [])]);
      detail.textContent = `${item.artist} · ${item.count} plays · ${item.identifiers.size ? `${item.identifiers.size} album MBID(s) · ` : ''}${rule ? 'custom album credit' : `suggestion by distinct track count: ${suggested}`}`; button.append(detail);
      button.addEventListener('click', () => {
        const selected = item.aliases?.[0] || item;
        root.querySelector('.item.active')?.classList.remove('active');
        button.classList.add('active');
        selectedAlbum = selected;
        renderAlbumEditor(selected.artist, selected.album);
      }); root.append(button);
    }
  }
  function renderAlbumEditor(artist, album) {
    const item = albumItems.find(value => value.artist === artist && value.album === album); if (!item) return;
    let index = credits.albums.findIndex(value => key(value.album) === key(album) && (!value.artist || key(value.artist) === key(artist)));
    const rule = index >= 0 ? credits.albums[index] : null;
    const ranked = [...item.artists].sort((a, b) => b[1] - a[1]);
    const suggestedPrimary = ranked.length > 1 && ranked[0][1] > ranked[1][1] ? [ranked[0][0]] : ranked.map(([name]) => name);
    const editor = $('albumEditor'); editor.replaceChildren();
    const p = document.createElement('p'); p.className = 'muted'; p.textContent = `${item.count} scrobbles · ${item.titles.size} tracks · Album rule matches this album under “${artist}”. ${item.identifiers.size ? `Album MBID(s): ${[...item.identifiers].join(', ')}. ` : 'No album MBID is present in these scrobbles. '}Track guests do not need to be added as album artists.`; editor.append(p);
    const titles = document.createElement('p'); titles.textContent = 'Observed tracks and track credits: '; titles.append(document.createTextNode([...item.titles.keys()].slice(0, 15).join(' · ') + (item.titles.size > 15 ? ' …' : ''))); editor.append(titles);
    const relatedStatus = document.createElement('p'); relatedStatus.className = 'muted';
    relatedStatus.textContent = 'Finding other albums with this artist…'; editor.append(relatedStatus);
    setTimeout(() => {
      const isCurrent = () => editor.isConnected && selectedAlbum?.artist === artist && selectedAlbum?.album === album;
      void AppTiming.time('Credits page: find albums containing album artists', () => albumsForAlbumCredit(item, item, isCurrent))
        .then(relatedAlbums => {
          if (!isCurrent()) return;
          relatedStatus.remove();
          appendRelated(editor, 'Other albums with this credited artist', relatedAlbums, related => `${related.album} · ${related.artist} · ${related.count} plays · ${related.titles.size} tracks`);
        });
    }, 0);
    const primaryLabel = document.createElement('label'); primaryLabel.textContent = 'Primary artist(s), one per line'; editor.append(primaryLabel);
    const primary = document.createElement('textarea'); primary.value = (rule?.primaryArtists || suggestedPrimary).join('\n'); editor.append(primary);
    const featuredLabel = document.createElement('label'); featuredLabel.textContent = 'Additional featured artist(s), one per line'; editor.append(featuredLabel);
    const featured = document.createElement('textarea'); featured.value = (rule?.featuredArtists || []).join('\n'); editor.append(featured);
    const compWrap = document.createElement('label'); const comp = document.createElement('input'); comp.type = 'checkbox'; comp.style.width = 'auto'; comp.checked = Boolean(rule?.compilation); compWrap.append(comp, document.createTextNode(' This is a compilation (show Various Artists as album artist)')); editor.append(compWrap);
    const saveButton = document.createElement('button'); saveButton.textContent = rule ? 'Update album credit' : 'Save album credit';
    saveButton.addEventListener('click', async () => {
      const primaryArtists = primary.value.split('\n').map(value => value.trim()).filter(Boolean);
      if (!comp.checked && !primaryArtists.length) { report('Enter a primary artist or mark this as a compilation.'); return; }
      const next = { artist, album, primaryArtists, featuredArtists: featured.value.split('\n').map(value => value.trim()).filter(Boolean), ...(comp.checked ? { compilation: true } : {}) };
      if (index >= 0) credits.albums[index] = next; else credits.albums.push(next);
      try { await save(); report(`Saved album credit for “${album}”.`); } catch (error) { report(error.message); }
    }); editor.append(saveButton);
    if (rule) { const remove = document.createElement('button'); remove.className = 'secondary'; remove.textContent = 'Remove album rule'; remove.addEventListener('click', async () => { credits.albums.splice(index, 1); try { await save(); report('Removed album credit rule.'); } catch (error) { report(error.message); } }); editor.append(remove); }
  }
  $('trackSearch').addEventListener('input', () => {
    clearTimeout(trackSearchDebounce);
    trackSearchDebounce = setTimeout(() => {
      void AppTiming.time('Credits page: filter track artist credits', () => renderTrackList());
    }, 300);
  });
  $('albumSearch').addEventListener('input', renderAlbumList);
  document.querySelectorAll('[data-track-filter]').forEach(input => input.addEventListener('change', renderTrackList));
  $('albumFilter').addEventListener('change', renderAlbumList);
  $('showUnmapped').addEventListener('change', () => { renderTrackList(); renderAlbumList(); });
  $('saveIdentities').addEventListener('click', async event => {
    await window.withButtonSpinner(event.currentTarget, async () => {
      try { const identities = JSON.parse($('identityRules').value); if (!Array.isArray(identities)) throw new Error('Artist identity rules must be an array.'); credits.artists = identities; await save(); report('Saved artist identity rules.'); }
      catch (error) { report(error.message); }
    });
  });
  (async () => {
    return AppTiming.time('Credits page: initial read and process scrobbles', async () => {
    if (!username) throw new Error('No username was provided. Return to the dashboard and load a user first.');
    const [variantResponse, scrobbleResponse] = await Promise.all([
      fetch(`/api/scrobbles/${encodeURIComponent(username)}/variants`), fetch(`/api/scrobbles/${encodeURIComponent(username)}`),
    ]);
    const variantBody = await variantResponse.json(), scrobbleBody = await scrobbleResponse.json();
    if (!variantResponse.ok) throw new Error(variantBody.error || 'Could not load saved credit rules.');
    if (!scrobbleResponse.ok) throw new Error(scrobbleBody.error || 'Could not load scrobbles.');
    saved = variantBody.variants; saved.groups ||= { artists: [], albums: [], tracks: [] }; saved.decisions ||= { artists: [], albums: [], tracks: [] };
    credits = saved.credits || { artists: [], tracks: [], albums: [] };
    for (const type of ['artists', 'tracks', 'albums']) credits[type] ||= [];
    tracks = Array.isArray(scrobbleBody.scrobbles) ? scrobbleBody.scrobbles : [];
    await AppTiming.time('Credits page: load variant index', () => window.ScrobbleVariants.load(username));
    await AppTiming.time('Credits page: load listening categories', () => window.ScrobbleCategories.load(username));
    await AppTiming.time('Credits page: prepare category indexes', () => window.ScrobbleCategories.prepare(tracks));
    await refreshLists();
    await AppTiming.time('Credits page: finalize initial status', () => report(`${tracks.length.toLocaleString()} scrobbles loaded. Select an item to review suggestions and matching items.`));
    });
  })().catch(error => report(error.message));
})();
