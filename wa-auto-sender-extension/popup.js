async function refreshStatus() {
  const box = document.getElementById('statusBox');
  try {
    const [poTabs, waTabs, state] = await Promise.all([
      chrome.tabs.query({ url: ['https://sanoopvaderi-byte.github.io/pharmacy-po-maker*', 'http://localhost/*', 'http://127.0.0.1/*'] }),
      chrome.tabs.query({ url: 'https://web.whatsapp.com/*' }),
      chrome.runtime.sendMessage({ type: 'GET_JOB_STATE' }).catch(() => ({ active: false }))
    ]);
    const poOk = poTabs.length > 0;
    const waOk = waTabs.length > 0;
    box.innerHTML = `
      <div>PO Maker Tab: <span class="badge ${poOk ? 'ok' : 'warn'}">${poOk ? 'Connected' : 'Not Open'}</span></div>
      <div style="margin-top:6px">WhatsApp Web Tab: <span class="badge ${waOk ? 'ok' : 'warn'}">${waOk ? 'Ready' : 'Will Auto-Open'}</span></div>
      <div style="margin-top:6px;color:#64748b">${state && state.active ? '🔄 Sending supplier batch right now...' : 'Click <b>🚀 Auto-Send All</b> in PO Maker Step 3 to send every supplier in 1 click.'}</div>
    `;
  } catch (e) {
    box.textContent = 'Helper extension is active.';
  }
}

document.getElementById('openPoBtn').onclick = async () => {
  const tabs = await chrome.tabs.query({ url: 'https://sanoopvaderi-byte.github.io/pharmacy-po-maker*' });
  if (tabs.length) {
    chrome.windows.update(tabs[0].windowId, { focused: true });
    chrome.tabs.update(tabs[0].id, { active: true });
  } else {
    chrome.tabs.create({ url: 'https://sanoopvaderi-byte.github.io/pharmacy-po-maker/' });
  }
  window.close();
};

document.getElementById('openWaBtn').onclick = async () => {
  const tabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  if (tabs.length) {
    chrome.windows.update(tabs[0].windowId, { focused: true });
    chrome.tabs.update(tabs[0].id, { active: true });
  } else {
    chrome.tabs.create({ url: 'https://web.whatsapp.com/' });
  }
  window.close();
};

refreshStatus();
