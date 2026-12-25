(() => {
  if (window.__flowStudioBridgeInjected) return;
  window.__flowStudioBridgeInjected = true;

  const syncedKeys = new Set();
  let autoSyncEnabled = true;
  let bridgeConnected = false;
  let syncedThisSession = 0;
  let scanTimer = null;
  let isScanning = false;
  let activeJobWatch = null;
  let lastExecuteLog = null;
  let lastSyncDiag = null;
  let lastDownloadDiag = null;
  let last8kBatch = null;
  let lastMediaSearchDiag = null;
  const sha256ByToken = new Map();
  const tokenByHashPrefix = new Map();

  function queryAllDeep(selector, root = document, out = []) {
    if (!root) return out;
    if (root.querySelectorAll) {
      for (const el of root.querySelectorAll(selector)) out.push(el);
      for (const node of root.querySelectorAll('*')) {
        if (node.shadowRoot) queryAllDeep(selector, node.shadowRoot, out);
      }
    }
    return out;
  }

  function getFlowProjectInfo() {
    const href = location.href;
    const match = href.match(/flow\.google\.com\/project\/([a-zA-Z0-9_-]+)/i);
    const flowProjectId = match ? match[1] : '';
    const flowProjectUrl = flowProjectId ? `https://flow.google.com/project/${flowProjectId}` : href;
    const titleRaw = (document.title || '').replace(/\s*[-|–]\s*(Flow|Google Labs).*$/i, '').trim();
    const flowProjectTitle = titleRaw && titleRaw.toLowerCase() !== 'flow' ? titleRaw : '';
    return { flowProjectId, flowProjectUrl, flowProjectTitle };
  }

  function isBlockedByLoginOrChallenge() {
    if (/accounts\.google\.com/i.test(location.hostname)) {
      return '当前跳转到了 Google 登录页，请先在 Chrome 完成登录';
    }
    const frames = queryAllDeep('iframe[src*="recaptcha" i], iframe[title*="recaptcha challenge" i]');
    for (const f of frames) {
      const r = f.getBoundingClientRect();
      if (r.width > 120 && r.height > 120 && getComputedStyle(f).visibility !== 'hidden') {
        return 'Flow 页面弹出人机校验，请切到 Chrome 手动完成校验后再试';
      }
    }
    return null;
  }

  function detectVisibleCredits() {
    const nodes = document.querySelectorAll('button, span, div, a');
    for (const el of nodes) {
      if (el.children.length > 2) continue;
      const text = (el.textContent || '').trim();
      if (!text || text.length > 36) continue;
      if (
        /^\d[\d,]*\s*(credits?|积分|点)$/i.test(text) ||
        /^(credits?|积分)\s*[:：]?\s*\d[\d,]*$/i.test(text)
      ) {
        return text;
      }
    }
    return '';
  }

  function stableKeyForUrl(src, fallbackW = 0, fallbackH = 0) {
    if (!src) return '';
    if (src.startsWith('data:')) {
      return `data:${src.length}:${src.slice(0, 64)}:${src.slice(-32)}`;
    }
    if (src.startsWith('blob:')) {
      return `blob:${src}:${fallbackW}x${fallbackH}`;
    }
    try {
      const u = new URL(src, location.href);
      // Keep meaningful id query params (e.g. ?name= or ?id=) while stripping auth signatures
      const keptId = u.searchParams.get('id') || u.searchParams.get('name') || u.searchParams.get('mediaId') || '';
      return keptId ? `${u.origin}${u.pathname}?id=${keptId}` : `${u.origin}${u.pathname}`;
    } catch {
      return src.slice(0, 180);
    }
  }

  function isExcludedMediaUrl(src) {
    if (!src) return true;
    if (/lh\d\.googleusercontent\.com\/a\//i.test(src)) return true;
    if (/\/ogw\/|avatar|favicon|logo|gstatic\.com\/images\/branding/i.test(src)) return true;
    return false;
  }

  function collectMediaCandidates() {
    const out = [];
    const seen = new Set();

    // 1. Standard <img> elements (light + shadow DOM)
    for (const img of queryAllDeep('img')) {
      if (!img.complete) continue;
      if (img.closest && img.closest('#flow-agy-dock')) continue;
      const src = img.currentSrc || img.src || '';
      if (isExcludedMediaUrl(src)) continue;
      const nw = img.naturalWidth || 0;
      const nh = img.naturalHeight || 0;
      const rect = img.getBoundingClientRect();
      if (nw < 120 || nh < 120) continue;
      if (rect.width < 48 || rect.height < 48) continue;
      const key = stableKeyForUrl(src, nw, nh);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ kind: 'img', el: img, src, key, width: nw, height: nh, externalId: img.dataset.externalId || img.getAttribute('data-external-id') || img.getAttribute('data-id') || '' });
    }

    // 2. CSS background-image artwork cards
    for (const el of queryAllDeep('[style*="background-image"]')) {
      if (el.closest && el.closest('#flow-agy-dock')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 100 || rect.height < 100) continue;
      const bg = getComputedStyle(el).backgroundImage || '';
      const m = bg.match(/url\(["']?(https?:\/\/[^"')]+|blob:[^"')]+|data:image\/[^"')]+)["']?\)/i);
      if (!m) continue;
      const src = m[1];
      if (isExcludedMediaUrl(src)) continue;
      const key = stableKeyForUrl(src, Math.round(rect.width), Math.round(rect.height));
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ kind: 'bg', el, src, key, width: Math.round(rect.width), height: Math.round(rect.height) });
    }

    return out;
  }

  function normalizeFlowMediaToken(urlOrKey) {
    const raw = String(urlOrKey || '');
    const match = raw.match(/\/asb\/([^/?=]+)/i);
    return match ? match[1].replace(/=s\d+(?:-rw)?$/i, '') : '';
  }

  function collectMatchableMediaNodes() {
    const out = [];
    for (const img of queryAllDeep('img')) {
      if (img.closest?.('#flow-agy-dock')) continue;
      const src = img.currentSrc || img.src || img.getAttribute('src') || '';
      if (!src || isExcludedMediaUrl(src)) continue;
      const r = img.getBoundingClientRect();
      if (r.width > 0 && r.width < 80 && r.height > 0 && r.height < 80) continue;
      out.push({ kind: 'img', el: img, src, key: stableKeyForUrl(src), externalId: img.dataset.externalId || img.getAttribute('data-external-id') || img.getAttribute('data-id') || '' });
    }
    for (const el of queryAllDeep('[style*="background-image"]')) {
      if (el.closest?.('#flow-agy-dock')) continue;
      const m = (getComputedStyle(el).backgroundImage || '').match(/url\(["']?(https?:\/\/[^"')]+|blob:[^"')]+|data:image\/[^"')]+)["']?\)/i);
      if (m && !isExcludedMediaUrl(m[1])) out.push({ kind: 'bg', el, src: m[1], key: stableKeyForUrl(m[1]) });
    }
    return out;
  }

  async function findMediaCardByTarget(target) {
    const wanted = target || {};
    const wantedToken = normalizeFlowMediaToken(wanted.sourceUrl || wanted.externalId || wanted.key || '');
    const wantedHash = String(target.contentHash || target.previewSha256 || '').trim().toLowerCase();
    const wantedPrefix = wantedHash.slice(0, 24);
    const scrollDiag = { containersChecked: 0, maxScrollHeight: 0, clientHeight: 0, stepsTaken: 0, uniqueTokensSeen: [], matchedBy: null };
    const seenTokens = new Set();
    const matches = (c) => {
      const token = normalizeFlowMediaToken(c.src || c.key || '');
      if (token) seenTokens.add(token);
      return (wanted.externalId && c.externalId === wanted.externalId) || (wantedToken && token === wantedToken) || (wanted.sourceUrl && c.src === wanted.sourceUrl) || (wanted.key && c.key === wanted.key) || (wantedPrefix && tokenByHashPrefix.get(wantedPrefix) === token);
    };
    const getCandidateSha256 = async (cand) => {
      const token = normalizeFlowMediaToken(cand.src || cand.key || '');
      if (token && sha256ByToken.has(token)) return sha256ByToken.get(token);
      if (!cand.src || !/^https?:/i.test(cand.src)) return '';
      try {
        let resp;
        try { resp = await fetch(cand.src, { credentials: 'include', cache: 'force-cache' }); }
        catch { resp = await fetch(cand.src, { credentials: 'include' }); }
        if (!resp.ok) return '';
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await resp.arrayBuffer()));
        const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
        if (token) { sha256ByToken.set(token, hex); tokenByHashPrefix.set(hex.slice(0, 24), token); }
        return hex;
      } catch { return ''; }
    };
    const findMatchInList = async (list) => {
      const direct = list.find(matches);
      if (direct) { scrollDiag.matchedBy = wantedPrefix && tokenByHashPrefix.get(wantedPrefix) === normalizeFlowMediaToken(direct.src) ? 'hash_cache' : 'url'; return direct; }
      if (!wantedPrefix) return null;
      for (let i = 0; i < list.length; i += 6) {
        const batch = list.slice(i, i + 6);
        const hashes = await Promise.all(batch.map((c) => getCandidateSha256(c)));
        const index = hashes.findIndex((hex) => hex && (hex === wantedHash || hex.startsWith(wantedPrefix)));
        if (index >= 0) { scrollDiag.matchedBy = sha256ByToken.has(normalizeFlowMediaToken(batch[index].src)) ? 'hash_live' : 'hash_cache'; return batch[index]; }
      }
      return null;
    };
    const lbBack = visibleInteractive().find((el) => {
      const r = el.getBoundingClientRect();
      return /返回按钮|arrow_back/i.test(`${el.getAttribute('aria-label') || ''} ${interactiveText(el)}`) && r.width <= 60 && r.height <= 60;
    });
    const lbDownload = visibleInteractive().find((el) => /下载媒体内容/i.test(`${el.getAttribute('aria-label') || ''} ${interactiveText(el)}`));
    if (lbBack || lbDownload) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      await new Promise((r) => setTimeout(r, 150));
      if (lbBack && document.contains(lbBack)) lbBack.click();
      await new Promise((r) => setTimeout(r, 600));
    }
    let candidates = collectMatchableMediaNodes();
    let found = await findMatchInList(candidates);
    const waitVisible = async (candidate) => {
      try { candidate.el.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch {}
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const r = candidate.el.getBoundingClientRect();
        if (r.width >= 100 && r.height >= 60) return candidate;
        candidates = collectMatchableMediaNodes();
        candidate = await findMatchInList(candidates) || candidate;
        try { candidate.el.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch {}
        await new Promise((r) => setTimeout(r, 120));
      }
      return candidate;
    };
    if (found) {
      found = await waitVisible(found);
      lastMediaSearchDiag = { ...scrollDiag, uniqueTokensSeenCount: seenTokens.size, hashedTokensCount: sha256ByToken.size };
      return { ...found, scrollDiag: lastMediaSearchDiag };
    }
    const containers = [];
    for (const el of queryAllDeep('*')) {
      if (el.closest?.('#flow-agy-dock')) continue;
      const style = getComputedStyle(el);
      if (el.scrollHeight > el.clientHeight + 80 && /auto|scroll/i.test(style.overflowY)) containers.push(el);
    }
    const doc = document.scrollingElement;
    if (doc && doc.scrollHeight > doc.clientHeight + 80 && !containers.includes(doc)) containers.push(doc);
    containers.sort((x, y) => (y.scrollHeight - y.clientHeight) - (x.scrollHeight - x.clientHeight));
    for (const container of containers.slice(0, 3)) {
      if (isBlockedByLoginOrChallenge()) return null;
      scrollDiag.containersChecked += 1;
      scrollDiag.maxScrollHeight = Math.max(scrollDiag.maxScrollHeight, container.scrollHeight);
      scrollDiag.clientHeight = Math.max(scrollDiag.clientHeight, container.clientHeight);
      container.scrollTop = 0;
      let previous = -1;
      let paginationWaits = 0;
      for (let i = 0; i < 120; i += 1) {
        candidates = collectMatchableMediaNodes(); found = await findMatchInList(candidates);
        if (found) {
          found = await waitVisible(found);
          lastMediaSearchDiag = { ...scrollDiag, uniqueTokensSeenCount: seenTokens.size, hashedTokensCount: sha256ByToken.size };
          return { ...found, scrollDiag: lastMediaSearchDiag };
        }
        const step = Math.max(220, Math.round(container.clientHeight * 0.5));
        previous = container.scrollTop;
        container.scrollTop = Math.min(container.scrollHeight, container.scrollTop + step);
        container.dispatchEvent(new Event('scroll', { bubbles: false }));
        scrollDiag.stepsTaken += 1;
        await new Promise((r) => setTimeout(r, 320));
        if (container.scrollTop === previous) {
          const beforeHeight = container.scrollHeight;
          if (paginationWaits < 3) { paginationWaits += 1; await new Promise((r) => setTimeout(r, 900)); if (container.scrollHeight > beforeHeight) { scrollDiag.maxScrollHeight = Math.max(scrollDiag.maxScrollHeight, container.scrollHeight); continue; } }
          break;
        }
        paginationWaits = 0;
      }
      container.scrollTop = container.scrollHeight;
      for (let i = 0; i < 90; i += 1) {
        candidates = collectMatchableMediaNodes(); found = await findMatchInList(candidates);
        if (found) {
          found = await waitVisible(found);
          lastMediaSearchDiag = { ...scrollDiag, uniqueTokensSeenCount: seenTokens.size, hashedTokensCount: sha256ByToken.size };
          return { ...found, scrollDiag: lastMediaSearchDiag };
        }
        const previousUp = container.scrollTop;
        container.scrollTop = Math.max(0, container.scrollTop - Math.max(220, Math.round(container.clientHeight * 0.5)));
        container.dispatchEvent(new Event('scroll', { bubbles: false }));
        await new Promise((r) => setTimeout(r, 320));
        if (container.scrollTop === previousUp) break;
      }
    }
    lastMediaSearchDiag = { ...scrollDiag, uniqueTokensSeenCount: seenTokens.size, hashedTokensCount: sha256ByToken.size };
    return null;
  }

  function visibleInteractive() {
    return queryAllDeep('button, [role="button"], [role="menuitem"], [role="menuitemradio"], [role="option"], [role="listitem"] button, a').filter((el) => {
      if (el.closest && el.closest('#flow-agy-dock')) return false;
      const r = el.getBoundingClientRect();
      const text = interactiveText(el);
      return r.width > 8 && r.height > 8 && r.width <= 340 && r.height <= 120 && !el.querySelector('button, [role="menuitem"]') && text.length <= 120 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none';
    });
  }

  function interactiveText(el) { return `${el?.getAttribute('aria-label') || ''} ${el?.getAttribute('title') || ''} ${el?.textContent || ''}`.replace(/\s+/g, ' ').trim(); }

  function findSingleCardRoot(imgEl) {
    let node = imgEl?.parentElement;
    for (let depth = 0; node && depth < 8; depth += 1, node = node.parentElement) {
      const images = [...node.querySelectorAll('img')].filter((img) => img.naturalWidth >= 120);
      const leaves = [...node.querySelectorAll('button, [role="button"]')].filter((el) => {
        const text = interactiveText(el);
        return getComputedStyle(el).display !== 'none' && text.length <= 40 && !el.querySelector('button') && /download|下载|more_vert|favorite/i.test(text);
      });
      if (images.length <= 1 && leaves.length) return node;
    }
    return imgEl?.parentElement || imgEl;
  }

  function describeLeafButton(el) {
    const r = el.getBoundingClientRect();
    return { tag: el.tagName, aria: el.getAttribute('aria-label') || '', text: interactiveText(el), w: Math.round(r.width), h: Math.round(r.height), opacity: getComputedStyle(el).opacity };
  }

  function diffNewLeafControls(beforeSet) {
    const controls = visibleInteractive().filter((el) => !beforeSet.has(el));
    const mounted = queryAllDeep('[role="menu"] button, [role="menu"] [role="menuitem"], [role="listbox"] [role="option"]')
      .filter((el) => !beforeSet.has(el));
    return [...new Set([...controls, ...mounted])].filter((el) => {
      const text = interactiveText(el);
      return !el.querySelector('button, [role="menuitem"]') && text.length <= 120 && getComputedStyle(el).display !== 'none';
    });
  }

  async function triggerWeb8kDownload(target, { resolution = '8K', probeOnly = false } = {}) {
    const blocked = isBlockedByLoginOrChallenge();
    if (blocked) return { ok: false, blocked, note: blocked };
    const diag = { target, resolution, cardButtons: [], moreMenuItems: [], moreSubMenuItems: [], lightboxButtons: [], lightboxMenuItems: [], chosenElement: null, status: collectVisibleStatusText() };
    const cand = await findMediaCardByTarget(target);
    if (!cand?.el) { lastDownloadDiag = { ...diag, error: 'media_not_found', scrollDiag: lastMediaSearchDiag }; sendHeartbeat(); return { ok: false, note: '未找到目标图片', diag: lastDownloadDiag }; }
    cand.el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const cardRoot = findSingleCardRoot(cand.el);
    const cardButtons = [...cardRoot.querySelectorAll('button, [role="button"]')].filter((el) => getComputedStyle(el).display !== 'none' && !el.querySelector('button') && interactiveText(el).length <= 60);
    diag.cardButtons = cardButtons.map(describeLeafButton);
    const matchRes = resolution === '8K'
      ? /\b8k\b|7680|8192|放大.{0,8}8k|upscale.{0,8}8k/i
      : resolution === '4K' ? /\b4k\b|3840|4096|放大.{0,8}4k|upscale.{0,8}4k/i
      : resolution === '2K' ? /\b2k\b|2560|2720|放大.{0,8}2k|upscale.{0,8}2k/i : /original|原图/i;
    const directDownload = cardButtons.find((el) => /^(下载|download|file_download|get_app|save_alt)$/i.test(interactiveText(el)) || /下载|download/i.test(el.getAttribute('aria-label') || ''));
    const moreBtn = cardButtons.find((el) => /更多选项|more_vert|more_horiz/i.test(interactiveText(el)) || /更多选项|more_vert|more_horiz/i.test(el.getAttribute('aria-label') || ''));
    const closeLightboxIfOpen = async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      await new Promise((r) => setTimeout(r, 120));
      const close = visibleInteractive().find((el) => { const r = el.getBoundingClientRect(); return /返回|back/i.test(el.getAttribute('aria-label') || '') || (/arrow_back/i.test(interactiveText(el)) && r.width <= 60 && r.height <= 60); });
      if (close) { close.click(); await new Promise((r) => setTimeout(r, 500)); }
      else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    };
    const capture = (els) => els.map((el) => { const r = el.getBoundingClientRect(); return { tag: el.tagName, role: el.getAttribute('role') || '', aria: el.getAttribute('aria-label') || '', text: interactiveText(el), w: Math.round(r.width), h: Math.round(r.height) }; });
    const armDownload = () => new Promise((resolve) => chrome.runtime.sendMessage({ type: 'FLOW_8K_ARM_DOWNLOAD' }, () => resolve()));

    // 2K/original can use Flow's fast native card download. Higher resolutions must use menus/viewer.
    if (resolution === '2K' || resolution === 'original') {
      if (!directDownload) return { ok: false, note: '未找到下载按钮', diag };
      if (isBlockedByLoginOrChallenge()) return { ok: false, note: '页面出现登录或校验', diag };
      directDownload.click();
      lastDownloadDiag = { ...diag, chosenElement: interactiveText(directDownload) };
      sendHeartbeat();
      return { ok: true, diag: lastDownloadDiag };
    }

    const beforeLb = new Set(visibleInteractive());
    if (isBlockedByLoginOrChallenge()) return { ok: false, note: '页面出现登录或校验', diag };
    const clickable = cand.el.closest('a, [role="button"]') || cand.el;
    clickable.click();
    await new Promise((r) => setTimeout(r, 550));
    const lbBtns = diffNewLeafControls(beforeLb);
    diag.lightboxButtons = capture(lbBtns);
    let lbChoice = lbBtns.find((el) => matchRes.test(interactiveText(el)));
    if (lbChoice && !probeOnly) {
      await armDownload();
      lbChoice.click();
      lastDownloadDiag = { ...diag, chosenElement: interactiveText(lbChoice) };
      sendHeartbeat();
      return { ok: true, diag: lastDownloadDiag };
    }
    const lbTrigger = lbBtns.find((el) => /下载|download|file_download|get_app|放大|upscale|resolution|分辨率|更多选项|more_vert/i.test(interactiveText(el)));
    if (lbTrigger) {
      const beforeLbMenu = new Set(visibleInteractive());
      if (isBlockedByLoginOrChallenge()) return { ok: false, note: '页面出现登录或校验', diag };
      lbTrigger.click();
      await new Promise((r) => setTimeout(r, 400));
      const lbMenu = diffNewLeafControls(beforeLbMenu);
      diag.lightboxMenuItems = capture(lbMenu);
      lbChoice = lbMenu.find((el) => matchRes.test(interactiveText(el)));
      if (lbChoice && !probeOnly) {
        await armDownload();
        lbChoice.click();
        lastDownloadDiag = { ...diag, chosenElement: interactiveText(lbChoice) };
        sendHeartbeat();
        return { ok: true, diag: lastDownloadDiag };
      }
    }
    if (probeOnly) {
      await closeLightboxIfOpen();
      lastDownloadDiag = diag;
      sendHeartbeat();
      return { ok: true, probeOnly: true, diag };
    }
    await closeLightboxIfOpen();
    lastDownloadDiag = { ...diag, error: 'resolution_item_not_found' };
    sendHeartbeat();
    return { ok: false, note: `未在更多菜单或大图预览中看到 ${resolution} 选项，已记录精确按钮清单到诊断`, diag: lastDownloadDiag };
  }

  function extractPromptNearEl(el) {
    if (activeJobWatch && activeJobWatch.prompt) {
      return activeJobWatch.prompt;
    }
    const directAlt = (el.getAttribute?.('alt') || '').trim();
    if (directAlt && directAlt.length > 4 && !/^image|photo|preview|thumbnail$/i.test(directAlt)) {
      return directAlt;
    }

    let node = el.parentElement;
    for (let depth = 0; depth < 6 && node; depth += 1) {
      const aria = (node.getAttribute('aria-label') || '').trim();
      if (aria && aria.length > 8 && !/^(open|view|select|close|download|delete)/i.test(aria)) {
        return aria.slice(0, 600);
      }
      const caption = node.querySelector('[data-prompt], [class*="prompt"], figcaption, p');
      const txt = (caption?.textContent || '').trim();
      if (txt && txt.length >= 6 && txt.length <= 800) {
        return txt;
      }
      node = node.parentElement;
    }
    return 'Flow 网页端同步作品';
  }

  async function blobToDataUrlLocal(blob) {
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('FileReader 转换失败'));
      reader.readAsDataURL(blob);
    });
  }

  async function captureCandidateDataUrlInPage(cand) {
    const src = cand.src || '';
    if (src.startsWith('data:image/')) return src;

    // 1. Direct fetch in page context (works for blob: AND same-origin flow.google.com authenticated media!)
    if (src.startsWith('blob:') || src.startsWith(location.origin) || src.startsWith('/')) {
      try {
        const resp = await fetch(src, { credentials: 'include' });
        if (resp.ok) {
          const blob = await resp.blob();
          if (blob.size > 256 && (!blob.type || blob.type.startsWith('image/'))) {
            return await blobToDataUrlLocal(blob);
          }
        }
      } catch {
        // fall through
      }
    }

    // 2. Canvas draw from rendered <img> (zero network round-trip if not CORS-tainted)
    if (cand.kind === 'img' && cand.el) {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = cand.el.naturalWidth;
        canvas.height = cand.el.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(cand.el, 0, 0);
          return canvas.toDataURL('image/png');
        }
      } catch {
        // cross-origin tainted canvas: let background.js fetch with host_permissions
      }
    }

    return null;
  }

  // ---------------- In-Page Composer Control ----------------

  function describeEl(el) {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      tag: el.tagName,
      id: el.id || undefined,
      role: el.getAttribute('role') || undefined,
      type: el.getAttribute('type') || undefined,
      ce: el.getAttribute('contenteditable') || undefined,
      placeholder: (el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || '').slice(0, 48) || undefined,
      aria: (el.getAttribute('aria-label') || '').slice(0, 60) || undefined,
      text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 48) || undefined,
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
    };
  }

  function findPromptInput() {
    const candidates = queryAllDeep('textarea, [contenteditable="true"], [role="textbox"]').filter((el) => {
      if (el.closest && el.closest('#flow-agy-dock')) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width >= 120 && rect.height >= 18;
    });

    if (candidates.length === 0) return null;

    const scoreInput = (el) => {
      const r = el.getBoundingClientRect();
      const hint = `${el.getAttribute('placeholder') || ''} ${el.getAttribute('data-placeholder') || ''} ${
        el.getAttribute('aria-label') || ''
      } ${el.id || ''}`.toLowerCase();
      let score = Math.min(80000, r.width * r.height);
      if (/prompt|generate|create|describe|imagine|want to create|想|创建|生成|描述|输入/i.test(hint)) score += 120000;
      if (/search|filter|title|rename|搜索|标题/i.test(hint)) score -= 100000;
      // Flow's prompt bar sits in the lower half of the viewport
      if (r.top > window.innerHeight * 0.45) score += 60000;
      return score;
    };

    candidates.sort((a, b) => scoreInput(b) - scoreInput(a));
    return candidates[0];
  }

  async function setComposerText(el, promptText) {
    el.click();
    el.focus();
    await new Promise((r) => setTimeout(r, 60));

    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      const proto =
        el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, promptText);
      else el.value = promptText;
      el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: promptText, inputType: 'insertText' }));
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: promptText, inputType: 'insertText' }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    // Contenteditable / Slate / Lexical / ProseMirror / Angular editor
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    try {
      document.execCommand('delete', false);
    } catch {
      // ignore
    }

    // Try synthetic ClipboardEvent('paste') first (works cleanly with Slate/Lexical/ProseMirror!)
    let pasted = false;
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', promptText);
      const pasteEvt = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      el.dispatchEvent(pasteEvt);
      await new Promise((r) => setTimeout(r, 80));
      pasted = (el.textContent || '').trim().includes(promptText.slice(0, 12));
    } catch {
      // ignore
    }

    if (!pasted) {
      let ok = false;
      try {
        ok = Boolean(document.execCommand && document.execCommand('insertText', false, promptText));
      } catch {
        ok = false;
      }
      if (!ok || !(el.textContent || '').trim().includes(promptText.slice(0, 12))) {
        el.textContent = promptText;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: promptText, inputType: 'insertText' }));
      }
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function snapshotVisibleTexts() {
    const raw = (document.body?.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean);
    return new Set(raw);
  }

  function diffVisibleTexts(beforeSet) {
    const raw = (document.body?.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const added = [];
    for (const line of raw) {
      if (!beforeSet.has(line) && !added.includes(line) && line.length <= 180) {
        added.push(line);
      }
    }
    return added.slice(0, 12);
  }

  async function syncFlowSettingsPopover(job) {
    const wantedModel = String(job.modelLabel || job.model || '').trim();
    const wantedRatio = String(job.aspectRatio || '').trim();
    const wantedSize = String(job.imageSize || '').trim().toUpperCase();
    const wantedBatch = Math.max(1, Math.min(4, Number(job.batchCount || 1)));
    const result = {
      opened: false,
      imageModeMatched: false,
      modelMatched: false,
      ratioMatched: false,
      sizeMatched: false,
      batchMatched: false,
      popoverTexts: [],
    };

    const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const wantedModelNorm = norm(wantedModel);

    const matchModel = (txt) => {
      const t = norm(txt);
      if (!t || !wantedModelNorm) return false;
      if (t.includes(wantedModelNorm)) return true;
      if (wantedModelNorm.includes('nano banana pro') && /nano\s*banana\s*pro/i.test(t)) return true;
      if (wantedModelNorm.includes('nano banana 3') && /nano\s*banana\s*3/i.test(t)) return true;
      if (wantedModelNorm.includes('nano banana 2') && /nano\s*banana\s*2/i.test(t)) return true;
      if (wantedModelNorm === 'nano banana' && /nano\s*banana(?!\s*(2|3|pro))/i.test(t)) return true;
      if (wantedModelNorm.includes('imagen 4') && /imagen\s*4/i.test(t)) return true;
      return false;
    };

    const matchRatio = (txt) => {
      const t = norm(txt);
      if (!t || !wantedRatio) return false;
      if (t.includes(wantedRatio.toLowerCase())) return true;
      const under = `crop_${wantedRatio.replace(':', '_')}`;
      if (t.includes(under)) return true;
      if (wantedRatio === '16:9' && /横屏|横向|landscape/i.test(t)) return true;
      if (wantedRatio === '9:16' && /竖屏|纵向|portrait/i.test(t)) return true;
      if (wantedRatio === '1:1' && /方形|正方形|square/i.test(t)) return true;
      return false;
    };

    const matchBatch = (txt) => {
      const t = norm(txt);
      return new RegExp(`(^|\\b|\\s)(x\\s*${wantedBatch}|${wantedBatch}\\s*x|${wantedBatch}\\s*张)(\\b|\\s|$)`, 'i').test(t);
    };

    const buttons = queryAllDeep('button, [role="combobox"], [role="button"]').filter((el) => {
      if (el.closest && el.closest('#flow-agy-dock')) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 36 && r.height >= 20 && !el.disabled;
    });

    const trigger = buttons.find((el) => {
      const txt = `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`;
      return /设置触发器|settings trigger|nano\s*banana|imagen\s*\d|crop_\d+_\d+/i.test(txt);
    });
    if (!trigger) return { ...result, reason: 'trigger_not_found' };

    const triggerTxt = `${trigger.getAttribute('aria-label') || ''} ${trigger.textContent || ''}`;
    result.beforeTriggerText = triggerTxt.replace(/\s+/g, ' ').trim();

    const getVisibleInteractive = () =>
      queryAllDeep('button, [role="tab"], [role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [role="combobox"]').filter(
        (el) => {
          if (el === trigger || (el.closest && el.closest('#flow-agy-dock'))) return false;
          const r = el.getBoundingClientRect();
          return r.width >= 18 && r.height >= 16 && !el.disabled;
        }
      );

    const beforeBtns = new Set(getVisibleInteractive());
    trigger.click();
    await new Promise((r) => setTimeout(r, 300));

    const getPopoverControls = () => getVisibleInteractive().filter((el) => !beforeBtns.has(el));
    let popControls = getPopoverControls();
    result.opened = popControls.length > 0;
    result.popoverTexts = popControls
      .slice(0, 24)
      .map((el) => `${el.getAttribute('aria-label') || ''} ${(el.textContent || '').replace(/\s+/g, ' ').trim()}`.trim())
      .filter(Boolean);

    if (!result.opened) {
      return result;
    }

    // 1. Ensure Image mode ("image图片" / "Image") is active
    const imgTab = popControls.find((el) => {
      const lbl = `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`.replace(/\s+/g, ' ').trim();
      return /image\s*图片|^图片$|^images?$/i.test(lbl);
    });
    if (imgTab) {
      const inactive =
        imgTab.getAttribute('aria-selected') === 'false' ||
        imgTab.getAttribute('aria-pressed') === 'false' ||
        imgTab.getAttribute('data-state') === 'inactive';
      if (inactive) {
        imgTab.click();
        await new Promise((r) => setTimeout(r, 240));
        popControls = getPopoverControls();
      }
      result.imageModeMatched = true;
    }

    // 2. Aspect Ratio dropdown ("宽高比：16:9 16:9 arrow_drop_down" / "Aspect ratio")
    if (wantedRatio) {
      const ratioTrigger = popControls.find((el) => {
        const lbl = `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`;
        return /宽高比|aspect\s*ratio/i.test(lbl);
      });
      if (ratioTrigger) {
        const rTxt = `${ratioTrigger.getAttribute('aria-label') || ''} ${ratioTrigger.textContent || ''}`;
        if (matchRatio(rTxt)) {
          result.ratioMatched = true;
        } else {
          const beforeMenu = new Set(getVisibleInteractive());
          ratioTrigger.click();
          await new Promise((r) => setTimeout(r, 240));
          const menuItems = getVisibleInteractive().filter((el) => !beforeMenu.has(el));
          const pick = menuItems.find((el) => matchRatio(`${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`));
          if (pick) {
            pick.click();
            result.ratioMatched = true;
            await new Promise((r) => setTimeout(r, 220));
          } else {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
            await new Promise((r) => setTimeout(r, 150));
          }
          popControls = getPopoverControls();
        }
      }
    }

    // 3. Model series dropdown ("选择模型系列 🍌 Nano Banana 3 arrow_drop_down")
    if (wantedModel) {
      const modelTrigger = popControls.find((el) => {
        const lbl = `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`;
        return /选择模型|model|nano\s*banana|imagen\s*\d/i.test(lbl);
      });
      if (modelTrigger) {
        const mTxt = `${modelTrigger.getAttribute('aria-label') || ''} ${modelTrigger.textContent || ''}`;
        if (matchModel(mTxt)) {
          result.modelMatched = true;
        } else {
          const beforeMenu = new Set(getVisibleInteractive());
          modelTrigger.click();
          await new Promise((r) => setTimeout(r, 240));
          const menuItems = getVisibleInteractive().filter((el) => !beforeMenu.has(el));
          const pick = menuItems.find((el) => matchModel(`${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`));
          if (pick) {
            pick.click();
            result.modelMatched = true;
            await new Promise((r) => setTimeout(r, 220));
          } else {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
            await new Promise((r) => setTimeout(r, 150));
          }
          popControls = getPopoverControls();
        }
      }
    }

    // 4. Resolution ("1K" / "2K" / "4K")
    if (wantedSize) {
      const sizeBtn = popControls.find((el) => norm(el.textContent) === wantedSize.toLowerCase());
      if (sizeBtn) {
        sizeBtn.click();
        result.sizeMatched = true;
        await new Promise((r) => setTimeout(r, 150));
      }
    }

    // 5. Batch count ("x1" / "x2" / "x3" / "x4")
    const batchBtn = popControls.find((el) => matchBatch(`${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`));
    if (batchBtn) {
      batchBtn.click();
      result.batchMatched = true;
      await new Promise((r) => setTimeout(r, 160));
    }

    // Close settings popover cleanly
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
    result.afterTriggerText = `${trigger.getAttribute('aria-label') || ''} ${trigger.textContent || ''}`
      .replace(/\s+/g, ' ')
      .trim();
    return result;
  }

  function trySelectImageMode() {
    const buttons = queryAllDeep('button, [role="tab"], [role="radio"]');
    for (const btn of buttons) {
      if (btn.closest && btn.closest('#flow-agy-dock')) continue;
      const rect = btn.getBoundingClientRect();
      if (rect.width < 24 || rect.height < 18) continue;
      const label = `${btn.getAttribute('aria-label') || ''} ${btn.textContent || ''}`.trim();
      if (/^(images?|create image|image mode|图片|图像|生图)$/i.test(label)) {
        const unselected =
          btn.getAttribute('aria-selected') === 'false' ||
          btn.getAttribute('aria-pressed') === 'false' ||
          btn.getAttribute('data-state') === 'inactive';
        if (unselected && !btn.disabled) {
          btn.click();
          return true;
        }
      }
    }
    return false;
  }

  async function tryAttachRefImages(refImages) {
    if (!Array.isArray(refImages) || refImages.length === 0) return false;
    const fileInputs = queryAllDeep('input[type="file"]').filter((inp) => {
      const accept = (inp.getAttribute('accept') || '').toLowerCase();
      return !accept || accept.includes('image') || accept.includes('png') || accept.includes('jpeg');
    });
    if (fileInputs.length === 0) return false;

    try {
      const dt = new DataTransfer();
      for (const ref of refImages.slice(0, 4)) {
        const resp = await fetch(ref.dataUrl);
        const blob = await resp.blob();
        const file = new File([blob], ref.name || 'reference.png', { type: ref.mimeType || 'image/png' });
        dt.items.add(file);
      }
      const target = fileInputs[0];
      target.files = dt.files;
      target.dispatchEvent(new Event('change', { bubbles: true }));
      target.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    } catch {
      return false;
    }
  }

  function findGenerateButtonNear(inputEl) {
    const excludeRegex =
      /close|cancel|delete|clear|remove|add_photo|add|upload|attach|settings|tune|menu|more|mic|voice|audio|expand|collapse|download|share|favorite|like|copy|sign|login|account|help|feedback|aspect|ratio|landscape|portrait|nano\s*banana|imagen|veo|video|frame|ingredient|关闭|取消|删除|上传|添加|设置|菜单|复制|下载|分享/i;
    const positiveRegex =
      /arrow_forward|arrow_upward|send|auto_awesome|spark|generate|create|submit|生成|创建|制作|发送|提交/i;

    const ir = inputEl.getBoundingClientRect();

    const scoreButton = (btn) => {
      if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return -1;
      if (btn.closest && btn.closest('#flow-agy-dock')) return -1;
      const rect = btn.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) return -1;

      const meta = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''} ${
        btn.textContent || ''
      } ${btn.getAttribute('data-testid') || ''}`.replace(/\s+/g, ' ').trim();

      if (excludeRegex.test(meta) && !positiveRegex.test(meta)) return -1;

      let score = 0;
      if (btn.type === 'submit') score += 70;
      if (positiveRegex.test(meta)) score += 90;
      if (/arrow_forward|arrow_upward|send|generate|create|生成|创建|提交/i.test(meta)) score += 40;

      // Icon-only circular primary button at the right/bottom-right edge of the composer box
      const isRightSide = rect.left >= ir.left + ir.width * 0.55;
      const isNearVertically = rect.top >= ir.top - 40 && rect.bottom <= ir.bottom + 120;
      if (isRightSide && isNearVertically) {
        score += 45;
        if (!meta && btn.querySelector('svg')) score += 30; // pure SVG send/arrow button
        // Extra boost for rightmost button inside composer
        score += Math.min(25, Math.round(((rect.right - ir.left) / Math.max(1, ir.width)) * 25));
      }
      return score;
    };

    let container = inputEl.parentElement;
    for (let depth = 0; depth < 6 && container; depth++) {
      const allInContainer = Array.from(container.querySelectorAll('button'));
      const scored = allInContainer
        .map((b) => ({ b, s: scoreButton(b) }))
        .filter((x) => x.s >= 65)
        .sort((a, b) => b.s - a.s);
      if (scored.length > 0) {
        return { btn: scored[0].b, score: scored[0].s, depth };
      }
      container = container.parentElement;
    }

    const fallback = queryAllDeep('button')
      .map((b) => ({ b, s: scoreButton(b) }))
      .filter((x) => x.s >= 100)
      .sort((a, b) => b.s - a.s);
    if (fallback.length > 0) return { btn: fallback[0].b, score: fallback[0].s, depth: -1 };
    return null;
  }

  function collectVisibleStatusText() {
    const alerts = [];
    for (const el of queryAllDeep('[role="alert"], [role="status"], [aria-live], [class*="toast" i], [class*="snack" i], [class*="error" i]')) {
      if (el.closest && el.closest('#flow-agy-dock')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 10 || r.height < 10) continue;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && t.length <= 240 && !alerts.includes(t)) alerts.push(t);
    }
    const progressCount = queryAllDeep('[role="progressbar"], progress, [class*="loading" i], [class*="spinner" i]').filter(
      (el) => {
        if (el.closest && el.closest('#flow-agy-dock')) return false;
        const r = el.getBoundingClientRect();
        return r.width > 4 && r.height > 4;
      }
    ).length;
    return { alerts: alerts.slice(0, 6), progressCount };
  }

  function buildDomDiag() {
    const input = findPromptInput();
    let composerButtons = [];
    let hasForm = false;
    if (input) {
      hasForm = Boolean(input.closest('form'));
      let c = input.parentElement;
      for (let d = 0; d < 4 && c; d++) {
        const btns = Array.from(c.querySelectorAll('button'));
        if (btns.length >= 2) {
          composerButtons = btns.slice(0, 14).map(describeEl);
          break;
        }
        c = c.parentElement;
      }
    }
    const allImgs = queryAllDeep('img');
    const cands = collectMediaCandidates();
    const imgSamples = allImgs.slice(0, 10).map((im) => {
      let host = '';
      const src = im.currentSrc || im.src || '';
      try {
        host = src.startsWith('data:') ? 'data:' : src.startsWith('blob:') ? 'blob:' : new URL(src).host;
      } catch {
        host = src.slice(0, 24);
      }
      const r = im.getBoundingClientRect();
      return {
        host,
        nw: im.naturalWidth,
        nh: im.naturalHeight,
        rw: Math.round(r.width),
        rh: Math.round(r.height),
        complete: im.complete,
      };
    });

    const pageStatus = collectVisibleStatusText();

    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      documentHidden: document.hidden,
      inputsCount: queryAllDeep('textarea, [contenteditable="true"], [role="textbox"]').length,
      hasForm,
      matchedInput: describeEl(input),
      composerButtons,
      pageStatus,
      media: {
        totalImgs: allImgs.length,
        candidateCount: cands.length,
        videoCount: queryAllDeep('video').length,
        canvasCount: queryAllDeep('canvas').length,
        imgSamples,
      },
      lastExecuteLog,
      lastSyncDiag,
      lastDownloadDiag,
      last8kBatch,
    };
  }

  async function executeGenerateJob(job) {
    const log = {
      jobId: job.id,
      at: new Date().toISOString(),
      modelRequested: job.modelLabel || job.model,
    };

    const blocked = isBlockedByLoginOrChallenge();
    if (blocked) {
      log.blocked = blocked;
      lastExecuteLog = log;
      showPageToast(blocked);
      return { ok: false, needsAction: true, note: blocked };
    }

    const preExistingKeys = new Set(collectMediaCandidates().map((c) => c.key));

    let input = findPromptInput();
    for (let i = 0; i < 8 && !input; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const b = isBlockedByLoginOrChallenge();
      if (b) return { ok: false, needsAction: true, note: b };
      input = findPromptInput();
    }

    if (!input) {
      const note = '未在当前 Flow 页面找到提示词输入框，请确认已打开项目编辑界面并已登录';
      log.error = note;
      lastExecuteLog = log;
      showPageToast(note);
      return { ok: false, needsAction: true, note };
    }

    log.switchedImageMode = trySelectImageMode();
    if (log.switchedImageMode) await new Promise((r) => setTimeout(r, 250));

    log.settingsSync = await syncFlowSettingsPopover(job);

    if (Array.isArray(job.refImages) && job.refImages.length > 0) {
      log.attachedRefs = await tryAttachRefImages(job.refImages);
      await new Promise((r) => setTimeout(r, 350));
    }

    input = findPromptInput() || input;
    log.inputEl = describeEl(input);
    await setComposerText(input, job.prompt);
    log.inputTextAfterSet = (input.value || input.textContent || '').trim().slice(0, 40);

    input.classList.add('flow-agy-highlight');
    setTimeout(() => input.classList.remove('flow-agy-highlight'), 2200);

    // Wait up to 1.6s for Flow's submit button to become enabled
    let foundBtn = null;
    for (let i = 0; i < 8 && !foundBtn; i++) {
      await new Promise((r) => setTimeout(r, 200));
      foundBtn = findGenerateButtonNear(input);
    }

    const beforeTextSnap = snapshotVisibleTexts();

    if (foundBtn?.btn) {
      const btn = foundBtn.btn;
      log.submitBtn = { ...describeEl(btn), score: foundBtn.score, depth: foundBtn.depth, hasForm: Boolean(btn.closest('form')) };
      btn.focus();
      btn.click();
    }

    // Observe 1.2s after click
    await new Promise((r) => setTimeout(r, 1200));
    const afterClickDiff = diffVisibleTexts(beforeTextSnap);
    const midStatus = collectVisibleStatusText();
    const midText = (input.value || input.textContent || '').trim();

    // If clean click did not clear prompt or show progress/diff, try Enter directly on the textbox
    let afterEnterDiff = [];
    if (midText.length > 0 && midStatus.progressCount === 0 && afterClickDiff.length === 0) {
      log.triedEnterFallback = true;
      input.focus();
      const enterInit = {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
        composed: true,
      };
      input.dispatchEvent(new KeyboardEvent('keydown', enterInit));
      input.dispatchEvent(new KeyboardEvent('keypress', enterInit));
      input.dispatchEvent(new KeyboardEvent('keyup', enterInit));
      await new Promise((r) => setTimeout(r, 1200));
      afterEnterDiff = diffVisibleTexts(beforeTextSnap);
    }

    const afterStatus = collectVisibleStatusText();
    const textAfter = (input.value || input.textContent || '').trim();
    const combinedDiff = [...new Set([...afterClickDiff, ...afterEnterDiff])];
    log.afterClick = {
      documentHidden: document.hidden,
      promptCleared: textAfter.length === 0,
      textRemainingLen: textAfter.length,
      btnDisabledAfter: Boolean(foundBtn?.btn?.disabled || foundBtn?.btn?.getAttribute('aria-disabled') === 'true'),
      progressCount: afterStatus.progressCount,
      alerts: afterStatus.alerts,
      pageTextAdded: combinedDiff,
    };

    lastExecuteLog = log;
    sendHeartbeat();

    const errAlert = [...afterStatus.alerts, ...combinedDiff].find((a) =>
      /错误|失败|无法|不足|校验|验证|限制|error|failed|unable|credit|verify|captcha/i.test(a)
    );
    if (errAlert) {
      showPageToast(`Flow 页面提示：${errAlert}`);
      return { ok: false, needsAction: true, note: `Flow 网页提示：${errAlert}` };
    }

    activeJobWatch = {
      jobId: job.id,
      prompt: job.prompt,
      model: job.modelLabel || job.model || 'Flow 网页端',
      targetCount: Math.max(1, job.batchCount || 1),
      preExistingKeys,
      syncedCount: 0,
      startedAt: Date.now(),
      firstFoundAt: 0,
    };

    const looksStarted =
      afterStatus.progressCount > 0 || textAfter.length === 0 || combinedDiff.some((t) => /%|生成|generating|queue/i.test(t));

    if (!looksStarted && foundBtn?.btn) {
      // Google Flow enforces trusted human click on "开始生成"; highlight the button clearly and listen for the user's real click!
      const btn = foundBtn.btn;
      btn.classList.add('flow-agy-ready-btn');
      const removeGlow = () => btn.classList.remove('flow-agy-ready-btn');
      btn.addEventListener('click', removeGlow, { once: true });
      setTimeout(removeGlow, 45_000);

      showPageToast('模型、画幅、分辨率、张数与提示词已全部就绪！请点一下高亮的「开始生成 →」，出图后将自动回传 Antigravity！');
      return {
        ok: true,
        needsUserClick: true,
        note: '已在 Flow 网页端同步好全部参数并填入提示词；因 Google 要求人工点击确认扣积分，请点一下 Chrome 中高亮的「开始生成 →」，出图后自动回流画廊',
      };
    }

    showPageToast('Flow 网页端已开始生成，出图后将自动回传 Antigravity！');
    return {
      ok: true,
      note: 'Flow 网页端已开始生成，出图后将自动回传…',
    };
  }

  // ---------------- Floating Unobtrusive Dock ----------------

  let statusDotEl;
  let statusTextEl;
  let syncBtnEl;
  let autoToggleEl;
  let toastEl;

  function showPageToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastEl._timer);
    toastEl._timer = setTimeout(() => toastEl.classList.remove('show'), 4600);
  }

  function updateDockUi() {
    if (!statusDotEl || !statusTextEl) return;
    const info = getFlowProjectInfo();
    statusDotEl.className = `flow-agy-dot ${bridgeConnected ? 'ok' : 'warn'}`;
    const projShort = info.flowProjectId ? `${info.flowProjectId.slice(0, 8)}…` : 'Flow';
    statusTextEl.textContent = bridgeConnected
      ? activeJobWatch
        ? `正在等待新图回传 (${activeJobWatch.syncedCount}/${activeJobWatch.targetCount})…`
        : `Antigravity 已连 (${projShort}${syncedThisSession > 0 ? ` · +${syncedThisSession}` : ''})`
      : 'Antigravity 未连接（点扩展配对）';
    if (autoToggleEl) autoToggleEl.checked = autoSyncEnabled;
  }

  function mountDock() {
    if (document.getElementById('flow-agy-dock')) return;
    const root = document.createElement('div');
    root.id = 'flow-agy-dock';
    root.innerHTML = `
      <div class="flow-agy-toast" id="flow-agy-toast"></div>
      <div class="flow-agy-pill">
        <span class="flow-agy-dot warn" id="flow-agy-dot"></span>
        <span class="flow-agy-label" id="flow-agy-status">连接 Antigravity…</span>
        <button class="flow-agy-btn" id="flow-agy-sync-now" title="扫描当前 Flow 项目页全部作品并同步到 Antigravity">同步画廊</button>
        <button class="flow-agy-btn" id="flow-agy-8k-toggle" title="8K 批量下载">8K 批量</button>
        <label class="flow-agy-auto" title="生成新图时自动同步回 Antigravity Flow Studio">
          <input type="checkbox" id="flow-agy-auto" checked />
          <span>自动</span>
        </label>
      </div>
    `;
    document.body.appendChild(root);

    statusDotEl = document.getElementById('flow-agy-dot');
    statusTextEl = document.getElementById('flow-agy-status');
    syncBtnEl = document.getElementById('flow-agy-sync-now');
    autoToggleEl = document.getElementById('flow-agy-auto');
    toastEl = document.getElementById('flow-agy-toast');

    const eightKToggle = document.getElementById('flow-agy-8k-toggle');
    const drawer = document.createElement('div');
    drawer.className = 'flow-agy-8k-drawer';
    drawer.innerHTML = '<button id="flow-agy-8k-probe">探测 8K 按钮</button><button id="flow-agy-8k-test">测试 1 张 8K</button><div><textarea id="flow-agy-8k-manifest" placeholder="[{ &quot;assetId&quot;, &quot;imageId&quot;, &quot;externalId&quot;, &quot;sourceUrl&quot; }]"></textarea><label class="flow-agy-file-btn">导入清单 .json<input id="flow-agy-8k-file" type="file" accept=".json,application/json" /></label></div><div><button id="flow-agy-8k-start">开始批量 8K 下载</button><button id="flow-agy-8k-stop">停止</button></div><div id="flow-agy-8k-status">完成 0/0 · 失败 0</div>';
    root.insertBefore(drawer, root.querySelector('.flow-agy-pill'));
    eightKToggle.addEventListener('click', () => drawer.classList.toggle('show'));
    const status8k = drawer.querySelector('#flow-agy-8k-status');
    const topVisibleCandidate = () => {
      const candidates = collectMediaCandidates();
      return candidates.find((item) => { const r = item.el.getBoundingClientRect(); return r.top >= 0 && r.top < window.innerHeight; }) || candidates[0];
    };
    drawer.querySelector('#flow-agy-8k-probe').addEventListener('click', async () => {
      const newest = topVisibleCandidate();
      const resp = await new Promise((resolve) => chrome.runtime.sendMessage({ type: 'FLOW_PROBE_CARD_8K_DOM', target: { sourceUrl: newest?.src, externalId: newest?.externalId, key: newest?.key } }, resolve));
      lastDownloadDiag = resp?.diag || lastDownloadDiag;
      sendHeartbeat(); showPageToast(resp?.ok ? '已探测 8K 控件' : (resp?.note || '探测失败'));
    });
    drawer.querySelector('#flow-agy-8k-test').addEventListener('click', () => {
      const newest = topVisibleCandidate();
      if (!newest) return showPageToast('当前没有可用图片');
      chrome.runtime.sendMessage({ type: 'FLOW_START_BATCH_8K_DOWNLOAD', items: [{ sourceUrl: newest.src, externalId: newest.externalId, assetId: 'TEST_8K', imageId: normalizeFlowMediaToken(newest.src).slice(0, 12) || 'newest' }], subDir: 'Flow-8K' });
    });
    drawer.querySelector('#flow-agy-8k-file').addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      try { drawer.querySelector('#flow-agy-8k-manifest').value = await file.text(); }
      catch { showPageToast('无法读取 JSON 清单'); }
    });
    drawer.querySelector('#flow-agy-8k-start').addEventListener('click', () => {
      try {
        const items = JSON.parse(drawer.querySelector('#flow-agy-8k-manifest').value || '[]');
        if (!Array.isArray(items) || !items.length) throw new Error('manifest 为空');
        chrome.runtime.sendMessage({ type: 'FLOW_START_BATCH_8K_DOWNLOAD', items, subDir: 'Flow-8K' });
        status8k.textContent = `完成 0/${items.length} · 已开始`;
      } catch (err) { showPageToast(err.message || 'JSON 无效'); }
    });
    drawer.querySelector('#flow-agy-8k-stop').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'FLOW_CANCEL_BATCH_8K_DOWNLOAD' }));

    syncBtnEl.addEventListener('click', () => void scanAndSync(true));
    autoToggleEl.addEventListener('change', () => {
      autoSyncEnabled = autoToggleEl.checked;
      chrome.runtime.sendMessage({ type: 'FLOW_SAVE_CONFIG', autoSync: autoSyncEnabled });
      showPageToast(autoSyncEnabled ? '已开启自动监听新出图并同步' : '已暂停自动监听，可随时点「同步画廊」');
    });

    chrome.runtime.sendMessage({ type: 'FLOW_GET_CONFIG' }, (resp) => {
      if (resp?.ok && resp.config) {
        autoSyncEnabled = resp.config.autoSync !== false;
        updateDockUi();
      }
    });
  }

  async function scanAndSync(forceRescan = false) {
    if (isScanning) return { synced: 0, skipped: 0 };
    isScanning = true;
    if (syncBtnEl) {
      syncBtnEl.disabled = true;
      syncBtnEl.textContent = '同步中…';
    }

    let createdCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    let lastError = '';
    const info = getFlowProjectInfo();

    try {
      const cands = collectMediaCandidates();
      for (const cand of cands) {
        if (!forceRescan && syncedKeys.has(cand.key)) {
          skippedCount += 1;
          continue;
        }

        const isNewForActiveJob = Boolean(activeJobWatch && !activeJobWatch.preExistingKeys.has(cand.key));
        const imageDataUrl = await captureCandidateDataUrlInPage(cand);

        const payload = {
          type: 'FLOW_SYNC_ITEM',
          externalId: cand.key,
          sourceUrl: cand.src.startsWith('http') ? cand.src : undefined,
          imageDataUrl: imageDataUrl || undefined,
          jobId: isNewForActiveJob ? activeJobWatch.jobId : undefined,
          flowProjectId: info.flowProjectId,
          flowProjectUrl: info.flowProjectUrl,
          flowProjectTitle: info.flowProjectTitle,
          prompt: isNewForActiveJob ? activeJobWatch.prompt : extractPromptNearEl(cand.el),
          model: isNewForActiveJob ? activeJobWatch.model : undefined,
          width: cand.width,
          height: cand.height,
        };

        const resp = await new Promise((resolve) => {
          chrome.runtime.sendMessage(payload, (r) => resolve(r));
        });

        if (resp?.ok) {
          bridgeConnected = true;
          syncedKeys.add(cand.key);
          if (resp.result?.created) {
            createdCount += 1;
            syncedThisSession += 1;
            if (isNewForActiveJob && activeJobWatch) {
              activeJobWatch.syncedCount += 1;
              if (!activeJobWatch.firstFoundAt) activeJobWatch.firstFoundAt = Date.now();
            }
          } else {
            skippedCount += 1;
          }
        } else {
          failedCount += 1;
          lastError = resp?.error || '同步失败';
        }
      }

      lastSyncDiag = {
        at: new Date().toISOString(),
        candidates: cands.length,
        createdCount,
        skippedCount,
        failedCount,
        lastError: lastError || undefined,
      };

      if (activeJobWatch) {
        const age = Date.now() - activeJobWatch.startedAt;
        const doneByCount = activeJobWatch.syncedCount >= activeJobWatch.targetCount;
        const doneByGrace = activeJobWatch.firstFoundAt > 0 && Date.now() - activeJobWatch.firstFoundAt > 12_000;
        if (doneByCount || doneByGrace) {
          chrome.runtime.sendMessage({
            type: 'FLOW_ACK_JOB',
            jobId: activeJobWatch.jobId,
            status: 'completed',
            note: `已生成并同步 ${activeJobWatch.syncedCount} 张作品到 Flow Studio`,
          });
          activeJobWatch = null;
        } else if (age > 4 * 60_000) {
          chrome.runtime.sendMessage({
            type: 'FLOW_ACK_JOB',
            jobId: activeJobWatch.jobId,
            status: 'failed',
            note: '等待 Flow 网页端出图超时，请检查网页端是否出现提示或校验',
          });
          activeJobWatch = null;
        }
      }

      if (forceRescan) {
        if (createdCount > 0) {
          showPageToast(
            `已同步 ${createdCount} 张新作品到 Antigravity Flow Studio！${failedCount ? `（${failedCount} 张失败）` : ''}`
          );
        } else if (failedCount > 0) {
          showPageToast(`发现 ${cands.length} 张图，但同步失败（${failedCount} 张）：${lastError}`);
        } else if (cands.length === 0) {
          showPageToast('当前页面暂未发现已渲染的生成图片（若项目里目前无图或需向下滚动加载，加载后再点同步）。');
        } else {
          showPageToast(`当前项目 ${cands.length} 张作品已全部同步最新。`);
        }
      } else if (createdCount > 0) {
        showPageToast(`已自动回传 ${createdCount} 张新出图到 Antigravity Flow Studio！`);
      }
    } finally {
      isScanning = false;
      if (syncBtnEl) {
        syncBtnEl.disabled = false;
        syncBtnEl.textContent = '同步画廊';
      }
      updateDockUi();
    }

    return { synced: createdCount, skipped: skippedCount, failed: failedCount, lastError };
  }

  function scheduleAutoScan() {
    if (!autoSyncEnabled && !activeJobWatch) return;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      void scanAndSync(false);
    }, activeJobWatch ? 800 : 1400);
  }

  function sendHeartbeat() {
    const info = getFlowProjectInfo();
    const creditsText = detectVisibleCredits();
    chrome.runtime.sendMessage(
      {
        type: 'FLOW_HEARTBEAT',
        tabUrl: location.href,
        flowProjectId: info.flowProjectId,
        flowProjectTitle: info.flowProjectTitle,
        creditsText,
        autoSync: autoSyncEnabled,
        domDiag: buildDomDiag(),
      },
      (resp) => {
        const wasConnected = bridgeConnected;
        bridgeConnected = Boolean(resp?.ok);
        updateDockUi();
        if (!wasConnected && bridgeConnected && autoSyncEnabled) {
          scheduleAutoScan();
        }
      }
    );
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'FLOW_PING') {
      sendResponse({ ok: true, href: location.href });
      return true;
    }
    if (msg.type === 'FLOW_EXECUTE_GENERATE') {
      void executeGenerateJob(msg.job).then((r) => {
        updateDockUi();
        sendResponse(r);
      });
      return true;
    }
    if (msg.type === 'FLOW_TRIGGER_SCAN') {
      void scanAndSync(true).then((r) => sendResponse({ ok: true, ...r }));
      return true;
    }
    if (msg.type === 'FLOW_TRIGGER_WEB_8K') {
      void triggerWeb8kDownload(msg.target, { resolution: msg.resolution || '8K', probeOnly: msg.probeOnly === true }).then((r) => sendResponse(r));
      return true;
    }
    if (msg.type === 'FLOW_8K_PROGRESS') {
      const statusEl = document.querySelector('#flow-agy-8k-status');
      const failed = Number(msg.failed || 0);
      const succeeded = Number(msg.succeeded || 0);
      const processed = Number(msg.processed || 0);
      const failedItems = Array.isArray(msg.failedItems) ? msg.failedItems : (last8kBatch?.failedItems || []);
      last8kBatch = { total: msg.total || 0, processed, succeeded, completedCount: succeeded, failedCount: failed, failedItems, samplePath: msg.samplePath || last8kBatch?.samplePath || '', current: msg.current?.assetId || '' };
      if (statusEl) statusEl.textContent = `成功 ${succeeded}/${msg.total || 0} · 失败 ${failed} · 处理 ${processed}/${msg.total || 0} · 当前 ${msg.current?.assetId || ''}`;
      sendHeartbeat();
      if (processed >= msg.total && msg.total) showPageToast(`8K 批量下载完成，共成功 ${succeeded} 张，失败 ${failed} 张`);
      return false;
    }
    if (msg.type === 'FLOW_8K_ITEM_DONE' || msg.type === 'FLOW_8K_ITEM_ERROR') {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      setTimeout(() => {
        const back = visibleInteractive().find((el) => /返回|back/i.test(el.getAttribute('aria-label') || '') || /arrow_back/i.test(interactiveText(el)));
        if (back) back.click(); else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      }, 120);
      if (msg.type === 'FLOW_8K_ITEM_ERROR') showPageToast(msg.result?.error || '8K 下载失败');
      return false;
    }
    return false;
  });

  mountDock();
  sendHeartbeat();
  setInterval(sendHeartbeat, 3500);
  setInterval(() => {
    if (activeJobWatch) void scanAndSync(false);
  }, 2000);
  setTimeout(() => {
    if (autoSyncEnabled) void scanAndSync(false);
  }, 2400);

  const observer = new MutationObserver(() => scheduleAutoScan());
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src'],
  });
})();
