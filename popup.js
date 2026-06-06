// popup.js

async function send(msg) {
  return new Promise(resolve => chrome.runtime.sendMessage(msg, resolve));
}

async function init() {
  // Get active tab
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;

  // Normalize URL for display
  const urlResp = await send({ type: 'NORMALIZE_URL', url: tab.url });
  const normUrl = urlResp?.url || tab.url;
  document.getElementById('current-url').textContent = normUrl;
  document.getElementById('current-url').title = normUrl;

  // Get note count for current page
  const notesResp = await send({ type: 'GET_NOTES', url: normUrl });
  document.getElementById('note-count').textContent = notesResp?.notes?.length ?? 0;

  // Get total across all pages
  const allResp = await send({ type: 'GET_ALL_URLS' });
  const total = (allResp?.entries || []).reduce((s, e) => s + e.count, 0);
  document.getElementById('total-count').textContent = total;

  // Toggle visibility button
  document.getElementById('btn-toggle').addEventListener('click', async () => {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_VISIBILITY' });
    } catch { /* content script may not be injected */ }
    window.close();
  });

  // Open notes board
  document.getElementById('btn-board').addEventListener('click', async () => {
    await send({ type: 'OPEN_NOTES_BOARD' });
    window.close();
  });
}

init();
