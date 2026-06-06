// background.js - Service Worker

const TRANSLATE_API = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&dt=t&q=';

// Normalize URL: remove hash, trailing slash; handle Google Translate proxy
function normalizeUrl(url) {
  try {
    const u = new URL(url);
    // Google Translate proxy: xxx---yyy.translate.goog/path?_x_tr_sl=...
    if (u.hostname.endsWith('.translate.goog')) {
      const originalHost = u.hostname
        .replace('.translate.goog', '')
        .replace(/---/g, '.')
        .replace(/-([a-z])/g, (_, c) => c); // best-effort decode
      u.searchParams.delete('_x_tr_sl');
      u.searchParams.delete('_x_tr_tl');
      u.searchParams.delete('_x_tr_hl');
      u.searchParams.delete('_x_tr_pto');
      const reconstructed = `https://${originalHost}${u.pathname}${u.search}`;
      return reconstructed.replace(/\/$/, '').replace(/\?$/, '');
    }
    u.hash = '';
    return u.toString().replace(/\/$/, '');
  } catch {
    return url;
  }
}

// Translate text using free Google Translate API
async function translateText(text, targetLang = 'zh-CN') {
  try {
    const url = TRANSLATE_API + encodeURIComponent(text) + '&tl=' + targetLang;
    const resp = await fetch(url);
    const data = await resp.json();
    // Response format: [[["translated","original",null,null,1],...],...]
    let result = '';
    if (data && data[0]) {
      for (const chunk of data[0]) {
        if (chunk && chunk[0]) result += chunk[0];
      }
    }
    return result;
  } catch (e) {
    return null;
  }
}

// Get all notes
async function getNotes(url) {
  const key = normalizeUrl(url);
  const data = await chrome.storage.local.get(key);
  return data[key] || [];
}

// Save a note
async function saveNote(url, note) {
  const key = normalizeUrl(url);
  const data = await chrome.storage.local.get(key);
  const notes = data[key] || [];
  const existing = notes.findIndex(n => n.id === note.id);
  if (existing >= 0) {
    notes[existing] = note;
  } else {
    notes.push(note);
  }
  await chrome.storage.local.set({ [key]: notes });
  return notes;
}

// Delete a note
async function deleteNote(url, noteId) {
  const key = normalizeUrl(url);
  const data = await chrome.storage.local.get(key);
  const notes = (data[key] || []).filter(n => n.id !== noteId);
  await chrome.storage.local.set({ [key]: notes });
  return notes;
}

// Get all URLs that have notes
async function getAllNoteUrls() {
  const all = await chrome.storage.local.get(null);
  const result = [];
  for (const [key, notes] of Object.entries(all)) {
    if (Array.isArray(notes) && notes.length > 0) {
      result.push({ url: key, notes, count: notes.length });
    }
  }
  return result;
}

// Get/set translation cache
async function getCachedTranslation(text, lang) {
  const cacheKey = '__translations__';
  const data = await chrome.storage.local.get(cacheKey);
  const cache = data[cacheKey] || {};
  const entryKey = `${lang}::${text}`;
  return cache[entryKey] || null;
}

async function setCachedTranslation(text, lang, translation) {
  const cacheKey = '__translations__';
  const data = await chrome.storage.local.get(cacheKey);
  const cache = data[cacheKey] || {};
  const entryKey = `${lang}::${text}`;
  cache[entryKey] = translation;
  // Limit cache size to 2000 entries
  const keys = Object.keys(cache);
  if (keys.length > 2000) {
    delete cache[keys[0]];
  }
  await chrome.storage.local.set({ [cacheKey]: cache });
}

// Message handler
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.type) {
        case 'GET_NOTES':
          sendResponse({ notes: await getNotes(msg.url) });
          break;
        case 'SAVE_NOTE':
          sendResponse({ notes: await saveNote(msg.url, msg.note) });
          break;
        case 'DELETE_NOTE':
          sendResponse({ notes: await deleteNote(msg.url, msg.noteId) });
          break;
        case 'GET_ALL_URLS':
          sendResponse({ entries: await getAllNoteUrls() });
          break;
        case 'NORMALIZE_URL':
          sendResponse({ url: normalizeUrl(msg.url) });
          break;
        case 'TRANSLATE': {
          const cached = await getCachedTranslation(msg.text, msg.lang || 'zh-CN');
          if (cached) {
            sendResponse({ translation: cached, cached: true });
          } else {
            const translation = await translateText(msg.text, msg.lang || 'zh-CN');
            if (translation) {
              await setCachedTranslation(msg.text, msg.lang || 'zh-CN', translation);
            }
            sendResponse({ translation });
          }
          break;
        }
        case 'OPEN_NOTES_BOARD':
          chrome.tabs.create({ url: chrome.runtime.getURL('notes-board.html') });
          sendResponse({});
          break;
        default:
          sendResponse({ error: 'Unknown message type' });
      }
    } catch (e) {
      sendResponse({ error: e.message });
    }
  })();
  return true; // keep channel open for async
});

// Inject content script on tab update if needed
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url && !tab.url.startsWith('chrome://')) {
    // Content script is already declared in manifest, no need to re-inject
  }
});
