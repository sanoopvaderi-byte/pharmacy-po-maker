let activeJob = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sleepCancellable(ms, job) {
  const step = 200;
  let elapsed = 0;
  while (elapsed < ms) {
    if (job.cancelled) return;
    await sleep(Math.min(step, ms - elapsed));
    elapsed += step;
  }
}

async function notifyPoMaker(job, payload) {
  const msg = { source: 'po-wa-helper', type: 'BATCH_PROGRESS', jobId: job.jobId, ...payload };
  const sentTabs = new Set();
  if (job.originTabId) {
    try {
      await chrome.tabs.sendMessage(job.originTabId, msg);
      sentTabs.add(job.originTabId);
    } catch (e) {}
  }
  try {
    const poTabs = await chrome.tabs.query({
      url: [
        'https://sanoopvaderi-byte.github.io/pharmacy-po-maker*',
        'http://localhost/*',
        'http://127.0.0.1/*'
      ]
    });
    for (const t of poTabs) {
      if (t.id && !sentTabs.has(t.id)) {
        try {
          await chrome.tabs.sendMessage(t.id, msg);
        } catch (e) {}
      }
    }
  } catch (e) {}
}

function waitForTabComplete(tabId, timeoutMs = 30000, job = null) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpd);
      clearInterval(cancelTimer);
      clearTimeout(timer);
      resolve(ok);
    };
    const onUpd = (id, info) => {
      if (id === tabId && info.status === 'complete') finish(true);
    };
    chrome.tabs.onUpdated.addListener(onUpd);
    const cancelTimer = setInterval(() => {
      if (job && job.cancelled) finish(false);
    }, 200);
    const timer = setTimeout(() => finish(true), timeoutMs);

    chrome.tabs.get(tabId).then((t) => {
      if (t && t.status === 'complete') finish(true);
    }).catch(() => finish(false));
  });
}

async function ensureWaSender(waTabId) {
  try {
    const ping = await chrome.tabs.sendMessage(waTabId, { type: 'PING_WA' });
    if (ping && ping.ok) return true;
  } catch (e) {}
  try {
    await chrome.scripting.executeScript({
      target: { tabId: waTabId },
      files: ['wa_sender.js']
    });
    await sleep(300);
    return true;
  } catch (err) {
    return false;
  }
}

async function getOrCreateWaTab(originTabId) {
  const existing = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  if (existing.length > 0) {
    return { tab: existing[0], created: false };
  }
  let windowId = undefined;
  if (originTabId) {
    try {
      const originTab = await chrome.tabs.get(originTabId);
      windowId = originTab.windowId;
    } catch (e) {}
  }
  const tab = await chrome.tabs.create({
    url: 'https://web.whatsapp.com/',
    active: false,
    windowId
  });
  return { tab, created: true };
}

async function processBatch(job) {
  let sentCount = 0;
  let failedCount = 0;
  let skippedCount = 0;

  try {
    const { tab: waTab, created } = await getOrCreateWaTab(job.originTabId);
    job.waTabId = waTab.id;

    if (created) {
      await notifyPoMaker(job, {
        event: 'info',
        message: 'Opening WhatsApp Web tab in background...'
      });
      await waitForTabComplete(job.waTabId, 30000, job);
      await sleepCancellable(2000, job);
    }

    for (let i = 0; i < job.tasks.length; i++) {
      if (job.cancelled) break;

      const task = job.tasks[i];
      const phone = String(task.phone || '').replace(/\D/g, '');
      const parts = Array.isArray(task.parts) && task.parts.length ? task.parts : [];

      if (!phone || !parts.length) {
        skippedCount++;
        await notifyPoMaker(job, {
          event: 'task_done',
          index: i,
          groupIndex: task.groupIndex,
          poId: job.poId,
          status: 'skipped',
          reason: !phone ? 'No WhatsApp number' : 'Empty message'
        });
        continue;
      }

      await notifyPoMaker(job, {
        event: 'task_start',
        index: i,
        groupIndex: task.groupIndex,
        poId: job.poId,
        name: task.name,
        totalParts: parts.length
      });

      let taskOk = true;
      let failReason = '';

      for (let p = 0; p < parts.length; p++) {
        if (job.cancelled) {
          taskOk = false;
          failReason = 'Stopped by user';
          break;
        }

        const partText = parts[p];
        const targetUrl = `https://web.whatsapp.com/send?phone=${phone}&text=${encodeURIComponent(partText)}`;

        if (p === 0) {
          try {
            await chrome.tabs.update(job.waTabId, { url: targetUrl });
          } catch (tabErr) {
            taskOk = false;
            failReason = 'WhatsApp Web tab was closed';
            break;
          }
          await sleep(400);
          await waitForTabComplete(job.waTabId, 30000, job);
          if (job.cancelled) { taskOk = false; failReason = 'Stopped by user'; break; }

          const injected = await ensureWaSender(job.waTabId);
          if (!injected) {
            taskOk = false;
            failReason = 'Could not connect to WhatsApp Web tab';
            break;
          }

          let res = await chrome.tabs.sendMessage(job.waTabId, {
            type: 'SEND_PREFILLED_CHAT',
            jobId: job.jobId,
            expectedText: partText,
            timeoutMs: 45000
          }).catch((err) => ({ status: 'failed', reason: err?.message || 'WhatsApp Web error' }));

          if (res && res.status === 'qr_required' && !job.cancelled) {
            await notifyPoMaker(job, {
              event: 'qr_required',
              index: i,
              groupIndex: task.groupIndex,
              message: 'WhatsApp Web is not logged in. Please scan the QR code in the WhatsApp Web tab.'
            });
            try {
              const tInfo = await chrome.tabs.get(job.waTabId);
              await chrome.windows.update(tInfo.windowId, { focused: true });
              await chrome.tabs.update(job.waTabId, { active: true });
            } catch (e) {}

            const loginRes = await chrome.tabs.sendMessage(job.waTabId, {
              type: 'WAIT_FOR_LOGIN',
              jobId: job.jobId,
              timeoutMs: 90000
            }).catch(() => ({ status: 'failed' }));

            if (loginRes && loginRes.status === 'logged_in' && !job.cancelled) {
              if (job.originTabId) {
                try { await chrome.tabs.update(job.originTabId, { active: true }); } catch (e) {}
              }
              await chrome.tabs.update(job.waTabId, { url: targetUrl });
              await sleep(400);
              await waitForTabComplete(job.waTabId, 30000, job);
              await ensureWaSender(job.waTabId);
              res = await chrome.tabs.sendMessage(job.waTabId, {
                type: 'SEND_PREFILLED_CHAT',
                jobId: job.jobId,
                expectedText: partText,
                timeoutMs: 45000
              }).catch((err) => ({ status: 'failed', reason: err?.message || 'WhatsApp Web error' }));
            } else {
              res = { status: 'failed', reason: 'WhatsApp Web login / QR scan required' };
            }
          }

          if (!res || res.status !== 'sent') {
            taskOk = false;
            failReason = (res && res.reason) || 'Failed to send';
            break;
          }
        } else {
          await sleepCancellable(1500, job);
          if (job.cancelled) { taskOk = false; failReason = 'Stopped by user'; break; }

          let res = await chrome.tabs.sendMessage(job.waTabId, {
            type: 'SEND_FOLLOWUP_TEXT',
            jobId: job.jobId,
            text: partText,
            timeoutMs: 15000
          }).catch(() => ({ status: 'failed' }));

          if (!res || res.status !== 'sent') {
            try {
              await chrome.tabs.update(job.waTabId, { url: targetUrl });
              await sleep(400);
              await waitForTabComplete(job.waTabId, 30000, job);
              await ensureWaSender(job.waTabId);
              res = await chrome.tabs.sendMessage(job.waTabId, {
                type: 'SEND_PREFILLED_CHAT',
                jobId: job.jobId,
                expectedText: partText,
                timeoutMs: 45000
              }).catch((err) => ({ status: 'failed', reason: err?.message || 'Part send error' }));
            } catch (e) {
              res = { status: 'failed', reason: 'Tab closed' };
            }
          }

          if (!res || res.status !== 'sent') {
            taskOk = false;
            failReason = `Part ${p + 1} failed: ${(res && res.reason) || 'unknown'}`;
            break;
          }
        }
      }

      if (job.cancelled && !taskOk) break;

      if (taskOk) {
        sentCount++;
        await notifyPoMaker(job, {
          event: 'task_done',
          index: i,
          groupIndex: task.groupIndex,
          poId: job.poId,
          status: 'sent'
        });
        if (i < job.tasks.length - 1 && !job.cancelled) {
          const waitMs = Math.max(1000, Math.min(15000, Number(job.delayMs) || 3000));
          await notifyPoMaker(job, {
            event: 'waiting',
            index: i,
            nextIndex: i + 1,
            waitMs
          });
          await sleepCancellable(waitMs, job);
        }
      } else {
        failedCount++;
        await notifyPoMaker(job, {
          event: 'task_done',
          index: i,
          groupIndex: task.groupIndex,
          poId: job.poId,
          status: 'failed',
          reason: failReason
        });
        if (failReason === 'WhatsApp Web tab was closed') {
          job.cancelled = true;
          break;
        }
      }
    }
  } catch (err) {
    await notifyPoMaker(job, {
      event: 'error',
      message: err?.message || 'Unexpected error in auto-sender'
    });
  } finally {
    job.done = true;
    const summary = {
      poId: job.poId,
      sentCount,
      failedCount,
      skippedCount,
      cancelled: !!job.cancelled
    };
    await notifyPoMaker(job, {
      event: 'batch_finished',
      ...summary
    });
    if (activeJob && activeJob.jobId === job.jobId) {
      activeJob = null;
    }
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  if (activeJob && activeJob.waTabId === tabId && !activeJob.done) {
    activeJob.cancelled = true;
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === 'PING') {
    sendResponse({ ok: true, version: '1.0.0', busy: !!(activeJob && !activeJob.done) });
    return false;
  }

  if (msg.type === 'GET_JOB_STATE') {
    sendResponse({ ok: true, active: !!(activeJob && !activeJob.done), jobId: activeJob?.jobId || null });
    return false;
  }

  if (msg.type === 'OPEN_WA_WEB') {
    getOrCreateWaTab(sender?.tab?.id).then(({ tab }) => {
      chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    }).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'CANCEL_BATCH') {
    if (activeJob && (!msg.jobId || activeJob.jobId === msg.jobId)) {
      activeJob.cancelled = true;
      if (activeJob.waTabId) {
        chrome.tabs.sendMessage(activeJob.waTabId, { type: 'ABORT_SEND', jobId: activeJob.jobId }).catch(() => {});
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'START_BATCH') {
    if (activeJob && !activeJob.done) {
      sendResponse({ ok: false, error: 'A batch is already sending. Please wait or click Stop first.' });
      return false;
    }
    const p = msg.payload || {};
    const job = {
      jobId: p.jobId || ('job_' + Date.now()),
      originTabId: sender?.tab?.id || null,
      waTabId: null,
      poId: p.poId,
      poNo: p.poNo,
      delayMs: Number(p.delayMs) || 3000,
      tasks: Array.isArray(p.tasks) ? p.tasks : [],
      cancelled: false,
      done: false
    };
    activeJob = job;
    sendResponse({ ok: true, jobId: job.jobId });
    processBatch(job);
    return false;
  }

  return false;
});
