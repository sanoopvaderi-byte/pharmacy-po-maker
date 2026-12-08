(() => {
  if (window.__PO_WA_SENDER_READY__) return;
  window.__PO_WA_SENDER_READY__ = true;

  let cancelledJobId = null;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function isVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function findComposeBox() {
    const selectors = [
      '#main footer div[contenteditable="true"][role="textbox"]',
      '#main footer div[contenteditable="true"][data-tab="10"]',
      '#main footer div[contenteditable="true"]',
      'footer div[contenteditable="true"][data-tab]'
    ];
    for (const sel of selectors) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        if (isVisible(el)) return el;
      }
    }
    return null;
  }

  function findSendButton() {
    const iconSelectors = [
      '#main footer span[data-icon="wds-ic-send-filled"]',
      '#main footer span[data-icon="send"]',
      'span[data-icon="wds-ic-send-filled"]',
      'span[data-icon="send"]'
    ];
    for (const sel of iconSelectors) {
      const icon = document.querySelector(sel);
      const btn = icon?.closest('button, [role="button"]');
      if (btn && isVisible(btn)) return btn;
    }
    const directSelectors = [
      '#main footer button[aria-label="Send"]',
      '#main footer button[aria-label="Send message"]',
      '#main footer [role="button"][aria-label="Send"]',
      'button[data-testid="send"]',
      'div[role="button"][data-testid="send"]'
    ];
    for (const sel of directSelectors) {
      const btn = document.querySelector(sel);
      if (btn && isVisible(btn)) return btn;
    }
    return null;
  }

  function getBoxText(box) {
    if (!box) return '';
    return (box.innerText || box.textContent || '').replace(/\u200B/g, '').trim();
  }

  function isQrVisible() {
    const qr = document.querySelector('canvas[aria-label*="Scan" i], [data-testid="qrcode"], div[data-ref]');
    if (qr && isVisible(qr)) return true;
    const bodyTxt = (document.body?.innerText || '').toLowerCase();
    return bodyTxt.includes('steps to log in') || bodyTxt.includes('link with phone number');
  }

  function findErrorModal() {
    const dialogs = document.querySelectorAll('[role="dialog"], [data-animate-modal-popup="true"]');
    for (const dlg of dialogs) {
      if (!isVisible(dlg)) continue;
      const txt = (dlg.innerText || '').trim();
      if (/phone number shared via url is invalid|isn.?t on whatsapp|not on whatsapp|couldn.?t find|invalid phone/i.test(txt)) {
        return dlg;
      }
    }
    return null;
  }

  function insertTextIntoCompose(box, text) {
    try {
      box.focus();
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      const pasteEv = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt
      });
      box.dispatchEvent(pasteEv);
    } catch (e) {}

    if (getBoxText(box).length === 0) {
      try {
        box.focus();
        document.execCommand('insertText', false, text);
        box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      } catch (e) {}
    }
  }

  function triggerSend(sendBtn, box) {
    try {
      if (sendBtn) {
        sendBtn.focus();
        sendBtn.click();
      }
    } catch (e) {}
  }

  function forceTriggerSendFallback(box) {
    const btn = findSendButton();
    if (btn) {
      try {
        btn.focus();
        btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
        btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      } catch (e) {}
    }
    if (box && getBoxText(box).length > 0) {
      try {
        box.focus();
        ['keydown', 'keypress', 'keyup'].forEach((evName) => {
          box.dispatchEvent(new KeyboardEvent(evName, {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true
          }));
        });
      } catch (e) {}
    }
  }

  async function confirmSentAndWait(box, beforeOutCount, jobId) {
    const confirmStart = Date.now();
    let retried = false;
    while (Date.now() - confirmStart < 14000) {
      if (cancelledJobId === jobId) return { status: 'cancelled' };

      const curBox = findComposeBox() || box;
      const curLen = getBoxText(curBox).length;
      const curOutCount = document.querySelectorAll('#main div.message-out').length;
      const btn = findSendButton();

      if (curLen === 0 && !btn) {
        await sleep(1400);
        return { status: 'sent' };
      }
      if (curOutCount > beforeOutCount && curLen === 0) {
        await sleep(1400);
        return { status: 'sent' };
      }
      if (!retried && Date.now() - confirmStart > 900 && curLen > 0) {
        retried = true;
        forceTriggerSendFallback(curBox);
      }
      await sleep(250);
    }
    return { status: 'failed', reason: 'Message stayed in compose box (timed out confirming send)' };
  }

  async function handleSendPrefilledChat({ jobId, expectedText, timeoutMs = 45000 }) {
    const start = Date.now();
    let qrFirstSeen = 0;
    let emptyBoxSince = 0;
    let injectedFallback = false;

    while (Date.now() - start < timeoutMs) {
      if (cancelledJobId === jobId) return { status: 'cancelled' };

      const errModal = findErrorModal();
      if (errModal) {
        const okBtn = errModal.querySelector('button, [role="button"]');
        if (okBtn) { try { okBtn.click(); } catch (e) {} }
        await sleep(300);
        return { status: 'failed', reason: 'Number is invalid or not on WhatsApp' };
      }

      if (isQrVisible()) {
        if (!qrFirstSeen) qrFirstSeen = Date.now();
        if (Date.now() - qrFirstSeen > 1200) {
          return { status: 'qr_required', reason: 'WhatsApp Web requires QR code scan' };
        }
      } else {
        qrFirstSeen = 0;
      }

      const mainEl = document.querySelector('#main');
      const box = findComposeBox();
      if (mainEl && box) {
        const txt = getBoxText(box);
        const sendBtn = findSendButton();

        if (txt.length > 0 && sendBtn) {
          await sleep(400);
          if (cancelledJobId === jobId) return { status: 'cancelled' };
          const freshBtn = findSendButton();
          if (freshBtn) {
            const beforeOut = document.querySelectorAll('#main div.message-out').length;
            triggerSend(freshBtn, box);
            return await confirmSentAndWait(box, beforeOut, jobId);
          }
        } else if (txt.length === 0) {
          if (!emptyBoxSince) emptyBoxSince = Date.now();
          if (!injectedFallback && expectedText && Date.now() - emptyBoxSince > 3500) {
            injectedFallback = true;
            insertTextIntoCompose(box, expectedText);
            await sleep(400);
          }
        }
      }

      await sleep(350);
    }

    return { status: 'failed', reason: 'Timed out waiting for WhatsApp Web chat to load' };
  }

  async function handleSendFollowupText({ jobId, text, timeoutMs = 15000 }) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (cancelledJobId === jobId) return { status: 'cancelled' };
      const mainEl = document.querySelector('#main');
      const box = findComposeBox();
      if (mainEl && box) {
        if (getBoxText(box).length === 0) {
          insertTextIntoCompose(box, text);
          await sleep(450);
        }
        const sendBtn = findSendButton();
        if (getBoxText(box).length > 0 && sendBtn) {
          const beforeOut = document.querySelectorAll('#main div.message-out').length;
          triggerSend(sendBtn, box);
          return await confirmSentAndWait(box, beforeOut, jobId);
        }
      }
      await sleep(350);
    }
    return { status: 'failed', reason: 'Could not insert multi-part message in chat' };
  }

  async function handleWaitForLogin({ jobId, timeoutMs = 90000 }) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (cancelledJobId === jobId) return { status: 'cancelled' };
      if (!isQrVisible() && (document.querySelector('#pane-side') || findComposeBox())) {
        await sleep(1000);
        return { status: 'logged_in' };
      }
      await sleep(600);
    }
    return { status: 'failed', reason: 'Timed out waiting for WhatsApp QR scan' };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    if (msg.type === 'PING_WA') {
      sendResponse({ ok: true, href: location.href, hasQr: isQrVisible(), inChat: !!findComposeBox() });
      return false;
    }
    if (msg.type === 'ABORT_SEND') {
      cancelledJobId = msg.jobId;
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'SEND_PREFILLED_CHAT') {
      handleSendPrefilledChat(msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ status: 'failed', reason: err?.message || 'Error in WhatsApp Web script' }));
      return true;
    }
    if (msg.type === 'SEND_FOLLOWUP_TEXT') {
      handleSendFollowupText(msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ status: 'failed', reason: err?.message || 'Follow-up send error' }));
      return true;
    }
    if (msg.type === 'WAIT_FOR_LOGIN') {
      handleWaitForLogin(msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ status: 'failed', reason: err?.message || 'Login wait error' }));
      return true;
    }
    return false;
  });
})();
