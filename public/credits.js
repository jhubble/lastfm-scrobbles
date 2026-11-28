(() => {
  const username = new URLSearchParams(location.search).get('username') || '';
  document.getElementById('back').href = `analysis.html?username=${encodeURIComponent(username)}`;
  const textarea = document.getElementById('rules');
  const status = document.getElementById('status');
  let data;
  const show = () => { textarea.value = JSON.stringify(data.credits, null, 2); };
  fetch(`/api/scrobbles/${encodeURIComponent(username)}/variants`).then(async response => {
    const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not load credits.');
    data = body.variants; data.credits ||= { artists: [], tracks: [], albums: [] }; show(); status.textContent = 'Loaded.';
  }).catch(error => { status.textContent = error.message; });
  document.getElementById('save').addEventListener('click', async () => {
    try {
      const credits = JSON.parse(textarea.value);
      if (!credits || !['artists', 'tracks', 'albums'].every(key => Array.isArray(credits[key]))) throw new Error('Provide artists, tracks, and albums arrays.');
      const response = await fetch(`/api/scrobbles/${encodeURIComponent(username)}/variants`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...data, credits }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Could not save credits.');
      data = body.variants; show(); status.textContent = 'Saved. Reload Listening Analysis to apply the edits.';
    } catch (error) { status.textContent = error.message; }
  });
})();
