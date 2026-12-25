const DEFAULT_PORT = 47822;
const DEFAULT_PROJECT_URL = 'https://flow.google.com/';
const POLL_ALARM = 'flow-studio-poll-prompts';

const inFlightJobIds = new Set();
let longPollActive = false;
let downloadPollActive = false;
let active8kJob = null;
let pending8kJob = null;
let batchCancelled = false;
let active8kTabId = null;
let active8kBatch = null;

function broadcast8k(message) {
  if (active8kTabId) chrome.tabs.sendMessage(active8kTabId, message).catch(() => {});
}

function sanitizeDownloadPart(value, fallback) {
  const clean = String(value || '').trim().replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^\.+/, '').slice(0, 80);
  return clean || fallback;
}

function inferDownloadExt(item) {
  const filename = String(item?.filename || '').split(/[\\/]/).pop() || '';
  const ext = filename.match(/\.[a-z0-9]{2,8}$/i)?.[0];
  if (ext) return ext.toLowerCase();
  const mime = String(item?.mime || item?.mimeType || '').toLowerCase();
  return mime.includes('jpeg') ? '.jpg' : mime.includes('webp') ? '.webp' : '.png';
}

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (!active8kJob || !active8kJob.clickedAt || Date.now() < active8kJob.clickedAt - 2000) return;
  const subDir = sanitizeDownloadPart(active8kJob.subDir, 'Flow-8K');
  const prefix = `${sanitizeDownloadPart(active8kJob.assetId || 'asset', 'asset')}__${sanitizeDownloadPart(active8kJob.imageId || active8kJob.externalId || 'image', 'image')}`;
  suggest({ filename: `${subDir}/${prefix}${inferDownloadExt(item)}`, conflictAction: 'overwrite' });
});

const observedDownloads = new Map();
chrome.downloads.onCreated.addListener((item) => {
  if (!active8kJob || !active8kJob.clickedAt || (item.startTime && Date.parse(item.startTime) < active8kJob.clickedAt - 2000)) return;
  observedDownloads.set(item.id, { job: active8kJob, startedAt: Date.now(), filename: item.filename });
});
chrome.downloads.onChanged.addListener(async (delta) => {
  const tracked = observedDownloads.get(delta.id);
  if (!tracked) return;
  const state = delta.state?.current;
  if (delta.filename?.current) tracked.filename = delta.filename.current;
  if (state === 'complete' || state === 'interrupted') {
    observedDownloads.delete(delta.id);
    if (active8kJob?.id === tracked.job.id) {
      let completedItem = null;
      if (state === 'complete') {
        try { completedItem = (await chrome.downloads.search({ id: delta.id }))[0] || null; } catch {}
      }
      const result = state === 'complete'
        ? { filename: completedItem?.filename || tracked.filename, fileSize: completedItem?.fileSize || delta.fileSize?.current || 0, mime: inferDownloadExt(completedItem || { filename: tracked.filename }), status: 'completed' }
        : { error: 'Chrome 下载被中断', status: 'failed' };
      if (tracked.job.resolve) tracked.job.resolve(result);
      else tracked.job.downloadResult = result;
    }
  }
});

async function waitFor8kDownload(job, timeoutMs = 150000) {
  if (job.downloadResult) return job.downloadResult;
  return await new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (active8kJob?.id === job.id) active8kJob.resolve = null;
      resolve({ error: '等待 8K 下载超时' });
    }, timeoutMs);
    job.cancel = () => { clearTimeout(timer); resolve({ error: '已停止 8K 批量下载' }); };
    job.resolve = (result) => { clearTimeout(timer); resolve(result); };
  });
}

async function ackDownload(jobId, patch) {
  try { await bridgeFetch(`/download-jobs/${encodeURIComponent(jobId)}/ack`, { method: 'POST', body: JSON.stringify(patch) }); } catch {}
}

async function process8kJobs(jobs, tabId) {
  if (!Array.isArray(jobs) || !jobs.length || downloadPollActive) return;
  downloadPollActive = true;
  batchCancelled = false;
  active8kTabId = tabId || active8kTabId;
  active8kBatch = { total: jobs.length, processed: 0, succeeded: 0, failed: 0, failedItems: [], succeededItems: [], startedAt: Date.now() };
  try {
    for (const job of jobs) {
      if (batchCancelled) break;
      if (!job?.id) continue;
      pending8kJob = { ...job, subDir: job.subDir || 'Flow-8K' };
      await ackDownload(job.id, { status: 'started' });
      broadcast8k({ type: 'FLOW_8K_PROGRESS', status: 'running', processed: active8kBatch.processed, succeeded: active8kBatch.succeeded, failed: active8kBatch.failed, failedItems: active8kBatch.failedItems, samplePath: active8kBatch.samplePath || '', total: active8kBatch.total, current: job });
      let result;
      try {
        const resp = await chrome.tabs.sendMessage(active8kTabId, { type: 'FLOW_TRIGGER_WEB_8K', target: job, resolution: job.resolution || '8K', probeOnly: job.probeOnly === true });
        if (!resp?.ok) throw new Error(resp?.note || '未找到 8K 下载控件');
        if (job.probeOnly) result = { probeOnly: true, diag: resp.diag };
        else result = await waitFor8kDownload(active8kJob);
      } catch (err) { result = { error: err instanceof Error ? err.message : String(err) }; }
      const ok = !result?.error;
      if (active8kTabId) chrome.tabs.sendMessage(active8kTabId, { type: ok ? 'FLOW_8K_ITEM_DONE' : 'FLOW_8K_ITEM_ERROR', job, result }).catch(() => {});
      await ackDownload(job.id, ok ? { status: 'completed', ...(result || {}) } : { status: 'failed', note: result?.error || '下载失败' });
      active8kBatch.processed += 1;
      if (!ok) { active8kBatch.failed += 1; active8kBatch.failedItems.push(job.assetId || job.id); }
      else { active8kBatch.succeeded += 1; active8kBatch.succeededItems.push(job.assetId || job.id); }
      if (ok && result?.filename) active8kBatch.samplePath = result.filename;
      broadcast8k({ type: 'FLOW_8K_PROGRESS', status: ok ? 'completed' : 'failed', processed: active8kBatch.processed, succeeded: active8kBatch.succeeded, failed: active8kBatch.failed, total: active8kBatch.total, current: job, result, failedItems: active8kBatch.failedItems, samplePath: active8kBatch.samplePath || '' });
      active8kJob = null;
      pending8kJob = null;
      if (batchCancelled) break;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    await chrome.storage.local.set({ latest8kBatchReport: { ...active8kBatch, finishedAt: Date.now() } });
  } finally { active8kJob = null; pending8kJob = null; downloadPollActive = false; }
}

async function pollDownloads(tabId, source) {
  try {
    const jobs = source?.pendingDownloads || (await bridgeFetch('/pending-downloads', { method: 'GET' })).pendingDownloads;
    if (Array.isArray(jobs) && jobs.length) await process8kJobs(jobs, tabId);
  } catch (err) {
    // Older bridge versions return 404 for this endpoint. Ignore it so prompt polling remains healthy.
    if (!String(err?.message || '').includes('HTTP 404')) return;
  }
}

async function getConfig() {
  const data = await chrome.storage.local.get([
    'port',
    'token',
    'boundFlowProjectUrl',
    'autoSync',
    'syncedCount',
  ]);
  return {
    port: Number(data.port) || DEFAULT_PORT,
    token: typeof data.token === 'string' ? data.token.trim() : '',
    boundFlowProjectUrl:
      typeof data.boundFlowProjectUrl === 'string' && data.boundFlowProjectUrl.trim()
        ? data.boundFlowProjectUrl.trim()
        : DEFAULT_PROJECT_URL,
    autoSync: data.autoSync !== false,
    syncedCount: Number(data.syncedCount) || 0,
  };
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function blobToDataUrl(blob) {
  const buf = await blob.arrayBuffer();
  const mime = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/png';
  return `data:${mime};base64,${arrayBufferToBase64(buf)}`;
}

async function fetchImageAndThumb(url) {
  let resp = null;
  let lastErr = null;
  for (const mode of ['omit', 'include']) {
    try {
      const r = await fetch(url, { credentials: mode });
      const ctype = (r.headers.get('content-type') || '').toLowerCase();
      if (r.ok && (!ctype || ctype.startsWith('image/') || ctype.includes('octet-stream'))) {
        resp = r;
        break;
      }
      lastErr = new Error(`HTTP ${r.status} (${ctype || 'unknown'})`);
    } catch (e) {
      lastErr = e;
    }
  }
  if (!resp) {
    throw lastErr || new Error('拉取网页图片失败');
  }
  const blob = await resp.blob();
  if (blob.size < 256) {
    throw new Error('图像体积过小');
  }
  const imageDataUrl = await blobToDataUrl(blob);
  let thumbDataUrl = undefined;
  let width = undefined;
  let height = undefined;

  try {
    const bmp = await createImageBitmap(blob);
    width = bmp.width;
    height = bmp.height;
    const scale = Math.min(1, 480 / Math.max(width, height, 1));
    const tw = Math.max(1, Math.round(width * scale));
    const th = Math.max(1, Math.round(height * scale));
    const canvas = new OffscreenCanvas(tw, th);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(bmp, 0, 0, tw, th);
      const tBlob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 });
      thumbDataUrl = await blobToDataUrl(tBlob);
    }
    bmp.close();
  } catch {
    // fallback: server generates thumbnail
  }

  return { imageDataUrl, thumbDataUrl, width, height };
}

async function bridgeFetch(path, init = {}) {
  const cfg = await getConfig();
  if (!cfg.token) {
    throw new Error('尚未配置配对 Token，请点击扩展图标粘贴 Flow Studio 配置。');
  }
  const resp = await fetch(`http://127.0.0.1:${cfg.port}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Flow-Bridge-Token': cfg.token,
      ...(init.headers || {}),
    },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data.ok === false) {
    throw new Error(data.error || `本地桥接返回 HTTP ${resp.status}`);
  }
  return data;
}

async function ackJob(jobId, status, note, resultImageId) {
  try {
    await bridgeFetch(`/pending-prompts/${encodeURIComponent(jobId)}/ack`, {
      method: 'POST',
      body: JSON.stringify({ status, note, resultImageId }),
    });
  } catch {
    // non-fatal
  }
}

async function findOrOpenFlowTab(flowProjectId, flowProjectUrl, preferredTabId) {
  if (preferredTabId) {
    try {
      const tab = await chrome.tabs.get(preferredTabId);
      if (tab?.url?.includes('flow.google.com')) return { tab, openedFresh: false };
    } catch {
      // ignore
    }
  }

  const tabs = await chrome.tabs.query({
    url: ['https://flow.google.com/*', 'https://labs.google/fx/tools/flow*'],
  });
  const exact = flowProjectId ? tabs.find((t) => (t.url || '').includes(flowProjectId)) : null;
  if (exact?.id) return { tab: exact, openedFresh: false };
  if (tabs[0]?.id) return { tab: tabs[0], openedFresh: false };

  const created = await chrome.tabs.create({
    url: flowProjectUrl || DEFAULT_PROJECT_URL,
    active: false,
  });
  return { tab: created, openedFresh: true };
}

async function waitForTabReady(tabId, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ping = await chrome.tabs.sendMessage(tabId, { type: 'FLOW_PING' });
      if (ping?.ok) return true;
    } catch {
      // content script still loading
    }
    await new Promise((r) => setTimeout(r, 450));
  }
  return false;
}

async function executePendingJobs(pendingPrompts, preferredTabId) {
  if (!Array.isArray(pendingPrompts) || pendingPrompts.length === 0) return;

  for (const job of pendingPrompts) {
    if (!job?.id || inFlightJobIds.has(job.id)) continue;
    inFlightJobIds.add(job.id);
    try {
      const { tab, openedFresh } = await findOrOpenFlowTab(
        job.flowProjectId,
        job.flowProjectUrl,
        preferredTabId
      );
      if (!tab?.id) {
        await ackJob(job.id, 'failed', '无法定位或打开 Chrome Flow 项目标签页');
        continue;
      }

      if (openedFresh) {
        const ready = await waitForTabReady(tab.id, 14000);
        if (!ready) {
          await ackJob(job.id, 'needs_action', '已为你打开 Flow 网页项目，请在 Chrome 确认登录后重试生图');
          continue;
        }
      } else {
        // Ensure the Flow tab is the active tab within its Chrome window (without stealing focus from Antigravity)
        try {
          await chrome.tabs.update(tab.id, { active: true });
        } catch {
          // ignore
        }
      }

      const resp = await chrome.tabs.sendMessage(tab.id, {
        type: 'FLOW_EXECUTE_GENERATE',
        job,
      });

      if (resp?.ok) {
        if (resp.needsUserClick) {
          // Bring the pre-filled Flow tab to front so the user only needs 1 click on the highlighted Generate button
          try {
            await chrome.tabs.update(tab.id, { active: true });
            if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
          } catch {
            // ignore
          }
          await ackJob(job.id, 'needs_action', resp.note || '参数与提示词已就绪，请点一下高亮的「开始生成 →」按钮');
        } else {
          await ackJob(job.id, 'submitted', resp.note || '已提交到 Flow 网页端生成中，完成后自动回传…');
        }
      } else if (resp?.needsAction) {
        try {
          await chrome.tabs.update(tab.id, { active: true });
          if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
        } catch {
          // ignore
        }
        await ackJob(job.id, 'needs_action', resp.note || 'Flow 页面需要登录或验证，请切到 Chrome 处理');
      } else {
        await ackJob(job.id, 'failed', resp?.note || '未能在 Flow 页面就绪生图参数，请确认项目页已完全加载');
      }
    } catch (err) {
      await ackJob(
        job.id,
        'failed',
        `无法与 Flow 标签页通信（请刷新 Flow 项目页后重试）：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setTimeout(() => inFlightJobIds.delete(job.id), 4000);
    }
  }
}

async function runLongPollLoop(preferredTabId) {
  if (longPollActive) return;
  longPollActive = true;
  try {
    for (let rounds = 0; rounds < 6; rounds++) {
      const cfg = await getConfig();
      if (!cfg.token) break;
      const tabs = await chrome.tabs.query({
        url: ['https://flow.google.com/*', 'https://labs.google/fx/tools/flow*'],
      });
      if (tabs.length === 0) break;

      try {
        const res = await bridgeFetch('/pending-prompts?wait=18000', { method: 'GET' });
        if (Array.isArray(res.pendingPrompts) && res.pendingPrompts.length > 0) {
          await executePendingJobs(res.pendingPrompts, preferredTabId || tabs[0]?.id);
        }
      } catch {
        await new Promise((r) => setTimeout(r, 2500));
      }
    }
  } finally {
    longPollActive = false;
  }
}

async function pollOnceFromAlarm() {
  const cfg = await getConfig();
  if (!cfg.token) return;
  try {
    const res = await bridgeFetch('/pending-prompts', { method: 'GET' });
    if (Array.isArray(res.pendingPrompts) && res.pendingPrompts.length > 0) {
      await executePendingJobs(res.pendingPrompts);
    }
    void pollDownloads();
    void runLongPollLoop();
  } catch {
    // bridge offline
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(POLL_ALARM, { periodInMinutes: 0.5 });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM) {
    void pollOnceFromAlarm();
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'FLOW_GET_CONFIG') {
        sendResponse({ ok: true, config: await getConfig() });
        return;
      }

      if (msg.type === 'FLOW_SAVE_CONFIG') {
        const patch = {};
        if (typeof msg.port === 'number' && msg.port >= 1024) patch.port = msg.port;
        if (typeof msg.token === 'string') patch.token = msg.token.trim();
        if (typeof msg.boundFlowProjectUrl === 'string' && msg.boundFlowProjectUrl.trim()) {
          patch.boundFlowProjectUrl = msg.boundFlowProjectUrl.trim();
        }
        if (typeof msg.autoSync === 'boolean') patch.autoSync = msg.autoSync;
        await chrome.storage.local.set(patch);
        void runLongPollLoop(sender.tab?.id);
        sendResponse({ ok: true, config: await getConfig() });
        return;
      }

      if (msg.type === 'FLOW_TEST_BRIDGE') {
        const status = await bridgeFetch('/status', { method: 'GET' });
        if (status.boundFlowProjectUrl) {
          await chrome.storage.local.set({ boundFlowProjectUrl: status.boundFlowProjectUrl });
        }
        void runLongPollLoop(sender.tab?.id);
        sendResponse({ ok: true, status });
        return;
      }

      if (msg.type === 'FLOW_OPEN_BOUND_PROJECT') {
        const cfg = await getConfig();
        const url = msg.url || cfg.boundFlowProjectUrl || DEFAULT_PROJECT_URL;
        const tabs = await chrome.tabs.query({ url: ['https://flow.google.com/*'] });
        const existing = tabs.find((t) => t.url && t.url.includes(url.split('/').pop() || ''));
        if (existing?.id) {
          await chrome.tabs.update(existing.id, { active: true });
          if (existing.windowId) await chrome.windows.update(existing.windowId, { focused: true });
        } else {
          await chrome.tabs.create({ url, active: true });
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'FLOW_HEARTBEAT') {
        const data = await bridgeFetch('/heartbeat', {
          method: 'POST',
          body: JSON.stringify({
            tabUrl: msg.tabUrl || sender.tab?.url,
            flowProjectId: msg.flowProjectId,
            flowProjectTitle: msg.flowProjectTitle,
            creditsText: msg.creditsText,
            autoSync: msg.autoSync,
            domDiag: msg.domDiag,
          }),
        });
        if (Array.isArray(data.pendingPrompts) && data.pendingPrompts.length > 0) {
          void executePendingJobs(data.pendingPrompts, sender.tab?.id);
        }
        void pollDownloads(sender.tab?.id, data);
        void runLongPollLoop(sender.tab?.id);
        sendResponse({ ok: true, data });
        return;
      }

      if (msg.type === 'FLOW_ACK_JOB') {
        await ackJob(msg.jobId, msg.status, msg.note, msg.resultImageId);
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'FLOW_START_BATCH_8K_DOWNLOAD') {
        const jobs = Array.isArray(msg.items) ? msg.items.map((item) => ({ ...item, id: item.id || `direct-${Date.now()}-${Math.random()}`, resolution: msg.resolution || '8K', subDir: msg.subDir || 'Flow-8K' })) : [];
        await process8kJobs(jobs, sender.tab?.id);
        sendResponse({ ok: true });
        return;
      }
      if (msg.type === 'FLOW_8K_ARM_DOWNLOAD') {
        if (pending8kJob) active8kJob = { ...pending8kJob, clickedAt: Date.now() };
        sendResponse({ ok: Boolean(active8kJob) });
        return;
      }
      if (msg.type === 'FLOW_CANCEL_BATCH_8K_DOWNLOAD') {
        batchCancelled = true;
        if (active8kJob?.cancel) active8kJob.cancel();
        sendResponse({ ok: true });
        return;
      }
      if (msg.type === 'FLOW_GET_8K_STATUS') {
        const saved = await chrome.storage.local.get('latest8kBatchReport');
        sendResponse({ ok: true, active: active8kBatch, report: saved.latest8kBatchReport || null });
        return;
      }
      if (msg.type === 'FLOW_PROBE_CARD_8K_DOM') {
        const resp = await chrome.tabs.sendMessage(sender.tab.id, { type: 'FLOW_TRIGGER_WEB_8K', target: msg.target, resolution: '8K', probeOnly: true });
        sendResponse(resp || { ok: false });
        return;
      }

      if (msg.type === 'FLOW_SYNC_ITEM') {
        let imageDataUrl = msg.imageDataUrl;
        let thumbDataUrl = msg.thumbDataUrl;
        let width = msg.width;
        let height = msg.height;

        if (!imageDataUrl && msg.sourceUrl) {
          const fetched = await fetchImageAndThumb(msg.sourceUrl);
          imageDataUrl = fetched.imageDataUrl;
          thumbDataUrl = fetched.thumbDataUrl;
          width = fetched.width || width;
          height = fetched.height || height;
        }

        if (!imageDataUrl) {
          throw new Error('未能读取图像二进制数据');
        }

        const result = await bridgeFetch('/sync-item', {
          method: 'POST',
          body: JSON.stringify({
            externalId: msg.externalId,
            sourceUrl: msg.sourceUrl,
            jobId: msg.jobId,
            flowProjectId: msg.flowProjectId,
            flowProjectUrl: msg.flowProjectUrl,
            flowProjectTitle: msg.flowProjectTitle,
            prompt: msg.prompt,
            model: msg.model || 'Flow 网页端',
            imageDataUrl,
            thumbDataUrl,
            width,
            height,
            createdAt: msg.createdAt,
          }),
        });

        if (result.created) {
          const cfg = await getConfig();
          await chrome.storage.local.set({ syncedCount: cfg.syncedCount + 1 });
        }
        sendResponse({ ok: true, result });
        return;
      }

      sendResponse({ ok: false, error: '未知消息类型' });
    } catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  })();
  return true;
});
