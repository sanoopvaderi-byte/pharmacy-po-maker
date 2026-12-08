(() => {
  if (window.__PO_BRIDGE_LOADED__) return;
  window.__PO_BRIDGE_LOADED__ = true;

  const HELPER_VERSION = '1.0.0';

  function announceReady() {
    try {
      document.documentElement.setAttribute('data-po-wa-helper', HELPER_VERSION);
      window.postMessage({
        source: 'po-wa-helper',
        type: 'HELPER_READY',
        version: HELPER_VERSION
      }, '*');
    } catch (e) {}
  }

  function safeSend(msg, cb) {
    try {
      chrome.runtime.sendMessage(msg, (resp) => {
        if (chrome.runtime.lastError) {
          if (cb) cb({ ok: false, error: chrome.runtime.lastError.message || 'Extension context invalidated — refresh this tab' });
          return;
        }
        if (cb) cb(resp || { ok: true });
      });
    } catch (err) {
      if (cb) cb({ ok: false, error: 'Extension reloaded — please refresh the PO Maker tab once.' });
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'po-maker-page') return;
    const msg = event.data;

    if (msg.type === 'PING') {
      safeSend({ type: 'PING' }, (resp) => {
        if (resp && resp.ok) {
          announceReady();
        } else {
          window.postMessage({
            source: 'po-wa-helper',
            type: 'HELPER_ERROR',
            error: resp?.error || 'Helper unavailable — refresh tab'
          }, '*');
        }
      });
    } else if (msg.type === 'START_BATCH') {
      safeSend({ type: 'START_BATCH', payload: msg.payload }, (resp) => {
        window.postMessage({
          source: 'po-wa-helper',
          type: 'BATCH_ACK',
          jobId: msg.payload?.jobId,
          ok: !!(resp && resp.ok),
          error: resp?.error || null
        }, '*');
      });
    } else if (msg.type === 'CANCEL_BATCH') {
      safeSend({ type: 'CANCEL_BATCH', jobId: msg.jobId }, () => {});
    } else if (msg.type === 'OPEN_WA_WEB') {
      safeSend({ type: 'OPEN_WA_WEB' }, () => {});
    }
  });

  try {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || message.source !== 'po-wa-helper') return false;
      window.postMessage(message, '*');
      sendResponse({ ok: true });
      return false;
    });
  } catch (e) {}

  announceReady();
  setTimeout(announceReady, 400);
})();
