const BRIDGE_BASE = 'http://127.0.0.1:18765';
const EXT_VERSION = '1.2.5';
const MAX_CONCURRENT = 2;
const POLL_TIMEOUT_MS = 22000;
const RETRY_IDLE_MS = 100;
const RETRY_DOWN_MS = 5000;
const KEEPALIVE_ALARM = 'studioGeminiBridgeKeepalive';

let loopStarted = false;
const activeTaskIds = new Set();
const slotTabs = new Map();
let prepareChain = Promise.resolve();

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function withPrepareLock(fn) {
  const next = prepareChain.then(fn, fn);
  prepareChain = next.catch(() => {});
  return next;
}

function waitForTabComplete(tabId, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let initialCheckTimer = null;
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('等待 Gemini 标签页加载超时'));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      if (initialCheckTimer) clearTimeout(initialCheckTimer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    }

    function onUpdated(id, changeInfo) {
      if (id === tabId && changeInfo.status === 'complete') {
        cleanup();
        if (!settled) {
          settled = true;
          resolve();
        }
      }
    }

    chrome.tabs.onUpdated.addListener(onUpdated);
    // 延迟 200ms 再查首次状态，避免 tabs.update 刚发出时立即命中旧页面 complete 状态
    initialCheckTimer = setTimeout(() => {
      if (settled) return;
      chrome.tabs.get(tabId).then(tab => {
        if (tab?.status === 'complete' && !settled) {
          settled = true;
          cleanup();
          resolve();
        }
      }).catch(() => {});
    }, 200);
  });
}

async function ensureGeminiTabForSlot(slotIndex, { targetUrl, resetChat }) {
  const desiredUrl = targetUrl || 'https://gemini.google.com/app';
  const idx = Number.isInteger(slotIndex) && slotIndex >= 0 ? slotIndex : 0;

  // 收集其他槽位正在占用的有效标签页 ID，实现双并发双标签物理隔离
  const usedByOthers = new Set();
  for (const [k, v] of slotTabs.entries()) {
    if (k === idx || !v) continue;
    const existing = await chrome.tabs.get(v).catch(() => null);
    if (existing && String(existing.url || '').startsWith('https://gemini.google.com/')) {
      usedByOthers.add(v);
    } else {
      slotTabs.delete(k);
    }
  }

  let tab = null;
  const savedId = slotTabs.get(idx);
  if (savedId && !usedByOthers.has(savedId)) {
    const candidate = await chrome.tabs.get(savedId).catch(() => null);
    if (candidate && String(candidate.url || '').startsWith('https://gemini.google.com/')) {
      tab = candidate;
    } else {
      slotTabs.delete(idx);
    }
  }

  if (!tab) {
    const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
    tab = tabs.find(t => !usedByOthers.has(t.id)) || null;
  }

  if (!tab) {
    const created = await chrome.tabs.create({ url: desiredUrl, active: true });
    slotTabs.set(idx, created.id);
    chrome.tabs.update(created.id, { autoDiscardable: false }).catch(() => {});
    await waitForTabComplete(created.id);
    await sleep(1200);
    return created.id;
  }

  slotTabs.set(idx, tab.id);
  const currentUrl = String(tab.url || '');
  const onCleanAppHome = /^https:\/\/gemini\.google\.com\/app\/?(?:\?.*)?$/i.test(currentUrl);
  if (resetChat !== false && !targetUrl && !onCleanAppHome) {
    // 若旧标签页停留在 /app/<会话ID> 等历史会话，直接新开干净 /app 标签页并关闭旧页，彻底杜绝 SPA 跳转期误读旧响应块
    const created = await chrome.tabs.create({ url: desiredUrl, active: true });
    slotTabs.set(idx, created.id);
    chrome.tabs.update(created.id, { autoDiscardable: false }).catch(() => {});
    chrome.tabs.remove(tab.id).catch(() => {});
    await waitForTabComplete(created.id);
    await sleep(1400);
    return created.id;
  }
  if (resetChat !== false || (targetUrl && !currentUrl.startsWith(targetUrl))) {
    await chrome.tabs.update(tab.id, { url: desiredUrl, active: true });
    chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
    await waitForTabComplete(tab.id);
    await sleep(1200);
  } else {
    await chrome.tabs.update(tab.id, { active: true });
    chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
    await sleep(300);
  }
  return tab.id;
}

async function execInTab(tabId, func, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func,
    args,
  });
  return results?.[0]?.result ?? null;
}

// ---------- 以下 page* 函数均在页面上下文运行，必须 100% 自包含，不得引用外部变量 ----------

function pageCheckOrOpenModelMenu(targetMode) {
  const isVisible = el => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const matchMode = (text, mode) => {
    const t = String(text || '').trim();
    if (!t) return false;
    if (mode === 'auto') return /^自动|根据需求调整|(^|\b)auto(\b|$)/i.test(t);
    if (mode === 'hydrogen' || mode === 'fast') return /(^|\b)(hydrogen|fast|flash|2\.5\s*flash|3\s*flash)(\b|$)|快速|日常帮助/i.test(t);
    if (mode === 'neon' || mode === 'thinking') return /(^|\b)(neon|thinking)(\b|$)|思考|更深入的分析/i.test(t);
    if (mode === 'carbon' || mode === 'pro') return /(^|\b)(carbon|pro|2\.5\s*pro|3\s*pro|deep\s*research)(\b|$)|代码和复杂工作/i.test(t);
    return false;
  };

  const specificSelectors = [
    'bard-mode-switcher button',
    'button[data-test-id*="mode" i]',
    'button.input-area-switch',
    '.mode-switcher button',
  ];
  let modeBtn = null;
  for (const sel of specificSelectors) {
    for (const el of document.querySelectorAll(sel)) {
      if (isVisible(el)) {
        modeBtn = el;
        break;
      }
    }
    if (modeBtn) break;
  }

  if (!modeBtn) {
    for (const btn of document.querySelectorAll('button')) {
      if (!isVisible(btn)) continue;
      const txt = ((btn.innerText || '').trim() || (btn.getAttribute('aria-label') || '').trim());
      if (!txt || txt.length > 40) continue;
      if (/upgrade|plus|订阅|升级|manage/i.test(txt)) continue;
      if (/(hydrogen|neon|carbon|fast|flash|thinking|pro|快速|思考|自动|日常帮助|更深入的分析|复杂工作)/i.test(txt)) {
        modeBtn = btn;
        break;
      }
    }
  }

  if (!modeBtn) {
    const btns = [];
    for (const btn of document.querySelectorAll('button')) {
      if (!isVisible(btn)) continue;
      const label = (btn.innerText || btn.getAttribute('aria-label') || btn.getAttribute('data-test-id') || '').toString().trim().slice(0, 40);
      if (label) btns.push(label);
      if (btns.length >= 8) break;
    }
    return {
      ok: false,
      code: 'MODEL_NOT_FOUND',
      error: `未找到 Gemini 网页模型切换按钮。diag[btns=${btns.join('|')}]`,
    };
  }

  const current = ((modeBtn.innerText || '').trim() || (modeBtn.getAttribute('aria-label') || '').trim());
  if (matchMode(current, targetMode)) {
    return { ok: true, alreadySelected: true, current };
  }

  modeBtn.click();
  return { ok: true, alreadySelected: false, current };
}

function pageSelectModelMenuItem(targetMode) {
  const isVisible = el => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const matchMode = (text, mode) => {
    const t = String(text || '').trim();
    if (!t) return false;
    if (mode === 'auto') return /^自动|根据需求调整|(^|\b)auto(\b|$)/i.test(t);
    if (mode === 'hydrogen' || mode === 'fast') return /(^|\b)(hydrogen|fast|flash|2\.5\s*flash|3\s*flash)(\b|$)|快速|日常帮助/i.test(t);
    if (mode === 'neon' || mode === 'thinking') return /(^|\b)(neon|thinking)(\b|$)|思考|更深入的分析/i.test(t);
    if (mode === 'carbon' || mode === 'pro') return /(^|\b)(carbon|pro|2\.5\s*pro|3\s*pro|deep\s*research)(\b|$)|代码和复杂工作/i.test(t);
    return false;
  };

  const containers = document.querySelectorAll('.cdk-overlay-pane, .mat-mdc-menu-panel, [role="menu"], [role="listbox"]');
  const items = [];
  for (const box of containers) {
    if (!isVisible(box)) continue;
    for (const item of box.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"], button.mat-mdc-menu-item, button, mat-option')) {
      if (!isVisible(item)) continue;
      if (item.disabled || item.getAttribute('aria-disabled') === 'true') continue;
      const txt = ((item.innerText || '').trim() || (item.textContent || '').trim()).replace(/\s+/g, ' ');
      if (!txt) continue;
      items.push(txt.slice(0, 60));
      if (matchMode(txt, targetMode)) {
        item.click();
        return { ok: true, selected: txt.slice(0, 60) };
      }
    }
  }

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  return {
    ok: false,
    code: 'MODEL_NOT_FOUND',
    error: `网页模型菜单中未匹配到 ${targetMode} 档位（可见项: ${items.join(' | ') || '无'}）`,
  };
}

function pageClickAddButton() {
  const isVisible = el => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const selectors = [
    'uploader button',
    '.upload-card-button button',
    'button.upload-card-button',
    'button[aria-label*="Add files" i]',
    'button[aria-label*="Upload" i]',
    'button[aria-label*="Open upload" i]',
    'button[aria-label*="添加"]',
    'button[aria-label*="上传"]',
    'button[mattooltip*="Add" i]',
    'button[mattooltip*="添加"]',
  ];
  for (const sel of selectors) {
    for (const btn of document.querySelectorAll(sel)) {
      if (isVisible(btn) && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
        btn.click();
        return { ok: true };
      }
    }
  }
  const btns = [];
  for (const btn of document.querySelectorAll('button')) {
    if (!isVisible(btn)) continue;
    const label = (btn.getAttribute('aria-label') || btn.getAttribute('mattooltip') || btn.className || '').toString().trim().slice(0, 48);
    if (label) btns.push(label);
    if (btns.length >= 8) break;
  }
  return {
    ok: false,
    code: 'NOTEBOOK_NOT_FOUND',
    error: `未找到输入框旁的 +/上传附件按钮，无法打开 NotebookLM 选择器。diag[btns=${btns.join('|')}]`,
  };
}

function pageClickNotebookMenuEntry() {
  const isVisible = el => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const containers = document.querySelectorAll('.cdk-overlay-pane, .mat-mdc-menu-panel, [role="menu"], [role="listbox"]');
  const items = [];
  for (const box of containers) {
    if (!isVisible(box)) continue;
    for (const item of box.querySelectorAll('[role="menuitem"], button, mat-list-item, [role="option"]')) {
      if (!isVisible(item)) continue;
      const txt = ((item.innerText || '').trim() || (item.textContent || '').trim()).replace(/\s+/g, ' ');
      if (!txt) continue;
      items.push(txt.slice(0, 60));
      if (/notebooklm/i.test(txt)) {
        item.click();
        return { ok: true, text: txt.slice(0, 60) };
      }
    }
  }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  return {
    ok: false,
    code: 'NOTEBOOK_NOT_FOUND',
    error: `展开的添加菜单中未找到 NotebookLM 入口（可见项: ${items.join(' | ') || '无'}）`,
  };
}

function pagePickNotebookDialog(notebookQuery) {
  const isVisible = el => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

  const dialogs = [];
  for (const sel of ['[role="dialog"]', 'mat-dialog-container', '.cdk-overlay-pane']) {
    for (const el of document.querySelectorAll(sel)) {
      if (isVisible(el)) dialogs.push(el);
    }
  }
  const dialog = dialogs[dialogs.length - 1];
  if (!dialog) {
    return { status: 'waiting' };
  }

  if (dialog.querySelector('mat-spinner, mat-progress-bar, [role="progressbar"]')) {
    const hasTextRows = dialog.querySelectorAll('label, [role="option"], [role="checkbox"], mat-list-item, .notebook-item, li, tr').length > 0;
    if (!hasTextRows) return { status: 'waiting' };
  }

  const queryLow = clean(notebookQuery).toLowerCase();
  const candidates = [];
  let matchedEl = null;
  let matchedTitle = '';

  const rowSelectors = 'label, [role="option"], [role="checkbox"], mat-list-item, .notebook-item, li, tr, button';
  for (const el of dialog.querySelectorAll(rowSelectors)) {
    if (!isVisible(el)) continue;
    const txt = clean(el.innerText || el.textContent);
    if (!txt || txt.length > 140) continue;
    if (/^(add|insert|select|confirm|done|cancel|close|import|添加|插入|确定|导入|选择|取消|关闭)$/i.test(txt)) continue;
    if (!candidates.includes(txt) && candidates.length < 10) candidates.push(txt);
    if (!matchedEl && txt.toLowerCase().includes(queryLow)) {
      matchedEl = el;
      matchedTitle = txt;
    }
  }

  if (!matchedEl) {
    if (candidates.length === 0) return { status: 'waiting' };
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    return {
      status: 'not_found',
      error: `NotebookLM 弹窗中未匹配到 "${notebookQuery}"（当前可见: ${candidates.join(' | ')}）`,
    };
  }

  if (matchedEl.getAttribute('aria-selected') !== 'true' && matchedEl.getAttribute('aria-checked') !== 'true') {
    const innerCb = matchedEl.querySelector('input[type="checkbox"], [role="checkbox"]');
    if (innerCb && isVisible(innerCb)) innerCb.click();
    else matchedEl.click();
  }

  // 查找确认/插入/添加按钮
  for (const btn of dialog.querySelectorAll('button')) {
    if (!isVisible(btn) || btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
    const btxt = clean(btn.innerText || btn.getAttribute('aria-label'));
    if (/^(add|insert|select|confirm|done|import|添加|插入|确定|导入|选择)$/i.test(btxt) || /(add|insert|添加|插入|确定)/i.test(btxt)) {
      btn.click();
      return { status: 'done', matched: matchedTitle };
    }
  }

  return { status: 'done', matched: matchedTitle };
}

function pageProbeEditor() {
  const isVisible = el => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  if (location.hostname !== 'gemini.google.com') {
    return {
      blocked: true,
      code: 'AUTH_OR_CHALLENGE_REQUIRED',
      error: `当前页面域名异常 (${location.hostname})，已按安全规范立即停止，请在浏览器核查并手动登录 gemini.google.com 后再试。`,
    };
  }

  const authSelectors = [
    'a[href*="ServiceLogin"]',
    'iframe[src*="recaptcha"]',
    'iframe[src*="challenge"]',
    'form[action*="Captcha"]',
  ];
  for (const sel of authSelectors) {
    const hit = document.querySelector(sel);
    if (hit && isVisible(hit)) {
      return {
        blocked: true,
        code: 'AUTH_OR_CHALLENGE_REQUIRED',
        error: '检测到 Gemini 网页未登录或出现验证提示，已按安全规范立即停止，请在浏览器手动处理后再试。',
      };
    }
  }

  const editorSelectors = [
    'rich-textarea .ql-editor[contenteditable="true"]',
    'div.ql-editor[contenteditable="true"]',
    '[role="textbox"][contenteditable="true"]',
    'textarea',
  ];
  let editor = null;
  for (const sel of editorSelectors) {
    for (const el of document.querySelectorAll(sel)) {
      if (isVisible(el)) {
        editor = el;
        break;
      }
    }
    if (editor) break;
  }

  const primaryBlocks = document.querySelectorAll('model-response');
  const blocks = primaryBlocks.length > 0
    ? primaryBlocks
    : document.querySelectorAll('message-content.model-response-text, .model-response-text');
  const prevUserQueries = document.querySelectorAll('user-query, .user-query-container').length;

  if (!editor) {
    const btns = [];
    for (const btn of document.querySelectorAll('button')) {
      if (!isVisible(btn)) continue;
      const label = (btn.getAttribute('aria-label') || btn.getAttribute('data-test-id') || btn.className || '').toString().trim().slice(0, 48);
      if (label) btns.push(label);
      if (btns.length >= 6) break;
    }
    return {
      blocked: false,
      ready: false,
      diag: `diag[path=${location.pathname};vis=${document.visibilityState};blocks=${blocks.length};btns=${btns.join('|')}]`,
    };
  }

  return {
    blocked: false,
    ready: true,
    prevCount: blocks.length,
    prevUserQueries,
    prevPath: location.pathname,
  };
}

function pageWritePrompt(prompt) {
  const isVisible = el => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const editorSelectors = [
    'rich-textarea .ql-editor[contenteditable="true"]',
    'div.ql-editor[contenteditable="true"]',
    '[role="textbox"][contenteditable="true"]',
    'textarea',
  ];
  let editor = null;
  for (const sel of editorSelectors) {
    for (const el of document.querySelectorAll(sel)) {
      if (isVisible(el)) {
        editor = el;
        break;
      }
    }
    if (editor) break;
  }
  if (!editor) return { ok: false, error: '未找到可见输入框' };

  const readText = el => {
    if (el.tagName === 'TEXTAREA') return (el.value || '').trim();
    return ((el.innerText || '').trim()) || ((el.textContent || '').trim());
  };

  if (editor.tagName === 'TEXTAREA') {
    editor.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) setter.call(editor, prompt);
    else editor.value = prompt;
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: prompt }));
    editor.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, writtenLen: readText(editor).length };
  }

  try {
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(editor);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  } catch {}

  editor.focus();
  // 1) 优先模拟 ClipboardEvent('paste')，Quill 剪贴板模块在最小化/后台窗口也能 100% 识别万字长文并激活发送按钮
  try {
    const dt = new DataTransfer();
    dt.setData('text/plain', prompt);
    const pasteEv = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    editor.dispatchEvent(pasteEv);
  } catch {}

  let written = readText(editor);
  // 2) 回退 execCommand('insertText')
  if (written.length < Math.min(prompt.trim().length, 10)) {
    try {
      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
      document.execCommand('insertText', false, prompt);
    } catch {}
    written = readText(editor);
  }

  // 3) 兜底构造 <p> 节点并派发完整输入事件
  if (written.length < Math.min(prompt.trim().length, 10)) {
    const nodes = prompt.split(/\r?\n/).map(line => {
      const p = document.createElement('p');
      if (line === '') p.appendChild(document.createElement('br'));
      else p.textContent = line;
      return p;
    });
    editor.replaceChildren(...nodes);
    try {
      editor.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, composed: true, cancelable: true, inputType: 'insertText', data: prompt }));
    } catch {}
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: prompt }));
    editor.dispatchEvent(new Event('change', { bubbles: true }));
    written = readText(editor);
  }

  // 无论走哪种方式写入，最后统一补发 input/change 事件确保 Angular 表单状态实时激活发送键
  try {
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertFromPaste', data: null }));
    editor.dispatchEvent(new Event('change', { bubbles: true }));
  } catch {}

  return { ok: written.length >= Math.min(prompt.trim().length, 10), writtenLen: written.length };
}

function pageClickSend() {
  const isVisible = el => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const sendSelectors = [
    'button.send-button:not(.stop):not([disabled]):not([aria-disabled="true"])',
    'button[data-test-id="send-button"]:not([disabled]):not([aria-disabled="true"])',
    'button[aria-label*="Send message" i]:not([disabled]):not([aria-disabled="true"])',
    'button[aria-label*="发送消息"]:not([disabled]):not([aria-disabled="true"])',
    'button[aria-label*="提交"]:not([disabled]):not([aria-disabled="true"])',
    '.input-area-container button[aria-label*="Send" i]:not([aria-label*="Stop" i]):not([aria-label*="feedback" i]):not([disabled]):not([aria-disabled="true"])',
    '.input-area-container button[aria-label*="发送"]:not([aria-label*="停止"]):not([aria-label*="反馈"]):not([disabled]):not([aria-disabled="true"])',
    'button[aria-label*="Send" i]:not([aria-label*="Stop" i]):not([aria-label*="feedback" i]):not([disabled]):not([aria-disabled="true"])',
    'button[aria-label*="发送"]:not([aria-label*="停止"]):not([aria-label*="反馈"]):not([disabled]):not([aria-disabled="true"])',
  ];

  let sendBtn = null;
  for (const sel of sendSelectors) {
    for (const el of document.querySelectorAll(sel)) {
      if (isVisible(el)) {
        sendBtn = el;
        break;
      }
    }
    if (sendBtn) break;
  }

  if (!sendBtn) {
    const rawSend = document.querySelector('button.send-button');
    const rawInfo = rawSend ? `rawSend[cls=${rawSend.className};dis=${rawSend.disabled};ariaDis=${rawSend.getAttribute('aria-disabled')};aria=${rawSend.getAttribute('aria-label')}]` : 'rawSend=none';
    const btns = [];
    for (const btn of document.querySelectorAll('button')) {
      if (!isVisible(btn)) continue;
      const label = (btn.getAttribute('aria-label') || btn.getAttribute('data-test-id') || btn.className || '').toString().trim().slice(0, 48);
      if (label) btns.push(label);
      if (btns.length >= 6) break;
    }
    return {
      clicked: false,
      diag: `diag[path=${location.pathname};vis=${document.visibilityState};${rawInfo};btns=${btns.join('|')}]`,
    };
  }

  const clickedLabel = (sendBtn.getAttribute('aria-label') || sendBtn.className || '').toString().trim().slice(0, 48);
  sendBtn.click();
  return { clicked: true, clickedLabel };
}

function pageCheckSubmission(prevCount, prevUserQueries, prevPath = '', initialEditorLen = 0) {
  const isVisible = el => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const editorSelectors = [
    'rich-textarea .ql-editor[contenteditable="true"]',
    'div.ql-editor[contenteditable="true"]',
    '[role="textbox"][contenteditable="true"]',
    'textarea',
  ];
  let editorFound = false;
  let editorTextLen = 0;
  for (const sel of editorSelectors) {
    for (const el of document.querySelectorAll(sel)) {
      if (isVisible(el)) {
        editorFound = true;
        editorTextLen = el.tagName === 'TEXTAREA'
          ? (el.value || '').trim().length
          : (((el.innerText || '').trim()) || ((el.textContent || '').trim())).length;
        break;
      }
    }
    if (editorFound) break;
  }

  const primaryBlocks = document.querySelectorAll('model-response');
  const blocksLen = primaryBlocks.length > 0
    ? primaryBlocks.length
    : document.querySelectorAll('message-content.model-response-text, .model-response-text').length;
  const userQueriesLen = document.querySelectorAll('user-query, .user-query-container').length;

  let stopVisible = false;
  for (const sel of ['button.send-button.stop', 'button.stop-button', 'button[aria-label*="Stop" i]', 'button[aria-label*="停止"]']) {
    for (const el of document.querySelectorAll(sel)) {
      if (isVisible(el)) {
        stopVisible = true;
        break;
      }
    }
    if (stopVisible) break;
  }

  const pathChanged = Boolean(prevPath && location.pathname !== prevPath && (location.pathname.startsWith('/app/') || location.pathname.startsWith('/gem/')));
  const editorCleared = Boolean(editorFound && initialEditorLen >= 20 && editorTextLen === 0);

  return {
    submitted: blocksLen > prevCount || userQueriesLen > prevUserQueries || stopVisible || pathChanged || editorCleared,
    editorTextLen,
    blocksLen,
    userQueriesLen,
    stopVisible,
    pathChanged,
    editorCleared,
    pathname: location.pathname,
  };
}

function pageReadEditorLen() {
  const isVisible = el => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  for (const sel of ['rich-textarea .ql-editor[contenteditable="true"]', 'div.ql-editor[contenteditable="true"]', '[role="textbox"][contenteditable="true"]', 'textarea']) {
    for (const el of document.querySelectorAll(sel)) {
      if (isVisible(el)) {
        return el.tagName === 'TEXTAREA'
          ? (el.value || '').trim().length
          : (((el.innerText || '').trim()) || ((el.textContent || '').trim())).length;
      }
    }
  }
  return -1;
}

function pageReadState(prevCount) {
  const isVisible = el => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const readText = el => {
    if (!el) return '';
    return ((el.innerText || '').trim()) || ((el.textContent || '').trim());
  };

  if (location.hostname !== 'gemini.google.com') {
    return {
      blocked: true,
      code: 'AUTH_OR_CHALLENGE_REQUIRED',
      error: `当前页面域名异常 (${location.hostname})，已按安全规范立即停止，请在浏览器核查并手动登录 gemini.google.com 后再试。`,
    };
  }
  for (const sel of ['a[href*="ServiceLogin"]', 'iframe[src*="recaptcha"]', 'iframe[src*="challenge"]', 'form[action*="Captcha"]']) {
    const hit = document.querySelector(sel);
    if (hit && isVisible(hit)) {
      return {
        blocked: true,
        code: 'AUTH_OR_CHALLENGE_REQUIRED',
        error: '检测到 Gemini 网页未登录或出现验证提示，已按安全规范立即停止，请在浏览器手动处理后再试。',
      };
    }
  }

  const primaryBlocks = document.querySelectorAll('model-response');
  const blocks = primaryBlocks.length > 0
    ? primaryBlocks
    : document.querySelectorAll('message-content.model-response-text, .model-response-text');
  const blocksLen = blocks.length;
  const latestBlock = blocksLen > prevCount ? blocks[blocksLen - 1] : null;

  let generating = false;
  for (const sel of ['button.send-button.stop', 'button.stop-button', 'button[aria-label*="Stop" i]', 'button[aria-label*="停止"]']) {
    for (const el of document.querySelectorAll(sel)) {
      if (isVisible(el)) {
        generating = true;
        break;
      }
    }
    if (generating) break;
  }
  if (!generating && latestBlock) {
    for (const el of latestBlock.querySelectorAll('mat-progress-bar, .loading-indicator')) {
      if (isVisible(el)) {
        generating = true;
        break;
      }
    }
  }

  let latestText = '';
  if (latestBlock) {
    for (const sel of ['message-content .markdown-main-panel', 'message-content .markdown', '.model-response-text .markdown', 'message-content']) {
      for (const el of latestBlock.querySelectorAll(sel)) {
        if (el.closest('model-thoughts, .thoughts-container')) continue;
        const text = readText(el);
        if (text) {
          latestText = text;
          break;
        }
      }
      if (latestText) break;
    }
    if (!latestText && latestBlock.querySelector('model-thoughts, .thoughts-container')) {
      const clone = latestBlock.cloneNode(true);
      for (const thought of clone.querySelectorAll('model-thoughts, .thoughts-container')) {
        thought.remove();
      }
      latestText = readText(clone);
    }
    if (!latestText) {
      latestText = readText(latestBlock);
    }
  }

  const btns = [];
  for (const btn of document.querySelectorAll('button')) {
    if (!isVisible(btn)) continue;
    const label = (btn.getAttribute('aria-label') || btn.getAttribute('data-test-id') || btn.className || '').toString().trim().slice(0, 48);
    if (label) btns.push(label);
    if (btns.length >= 6) break;
  }

  return {
    blocked: false,
    blocksLen,
    generating,
    latestText,
    pageUrl: location.href,
    diag: `diag[path=${location.pathname};vis=${document.visibilityState};blocks=${blocksLen}/${prevCount};gen=${generating};textLen=${latestText.length};btns=${btns.join('|')}]`,
  };
}

// ---------- Service Worker 驱动主流程（准备期互斥、生成期双标签真并发） ----------

async function ensureModelModeInTab(tabId, modelMode) {
  const step1 = await execInTab(tabId, pageCheckOrOpenModelMenu, [modelMode]);
  if (!step1?.ok) {
    return step1 || { ok: false, code: 'MODEL_NOT_FOUND', error: '无法操作模型切换按钮' };
  }
  if (step1.alreadySelected) {
    return { ok: true };
  }
  await sleep(450);
  const step2 = await execInTab(tabId, pageSelectModelMenuItem, [modelMode]);
  if (!step2?.ok) {
    return step2 || { ok: false, code: 'MODEL_NOT_FOUND', error: `未找到目标模型档位 ${modelMode}` };
  }
  await sleep(800);
  return { ok: true };
}

async function attachNotebookInTab(tabId, notebookName) {
  const addRes = await execInTab(tabId, pageClickAddButton);
  if (!addRes?.ok) {
    return addRes || { ok: false, code: 'NOTEBOOK_NOT_FOUND', error: '无法打开 + 上传菜单' };
  }
  await sleep(450);

  const entryRes = await execInTab(tabId, pageClickNotebookMenuEntry);
  if (!entryRes?.ok) {
    return entryRes || { ok: false, code: 'NOTEBOOK_NOT_FOUND', error: '未找到 NotebookLM 菜单项' };
  }

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    await sleep(400);
    const pickRes = await execInTab(tabId, pagePickNotebookDialog, [notebookName]);
    if (pickRes?.status === 'done') {
      await sleep(500);
      return { ok: true };
    }
    if (pickRes?.status === 'not_found') {
      return { ok: false, code: 'NOTEBOOK_NOT_FOUND', error: pickRes.error };
    }
  }
  return {
    ok: false,
    code: 'NOTEBOOK_NOT_FOUND',
    error: `等待 NotebookLM 弹窗加载 "${notebookName}" 超时（>5s）`,
  };
}

async function postTaskResult(payload) {
  await fetch(`${BRIDGE_BASE}/bridge/task-result`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Studio-Bridge': '1' },
    body: JSON.stringify(payload),
  });
}

async function prepareAndSubmitTask(task) {
  const tabId = await ensureGeminiTabForSlot(task.slotIndex ?? 0, {
    targetUrl: task.targetUrl,
    resetChat: task.resetChat,
  });

  // 1) 探活输入框与合规门禁（最长 15s）
  let probe = null;
  const editorDeadline = Date.now() + 15000;
  while (Date.now() < editorDeadline) {
    probe = await execInTab(tabId, pageProbeEditor);
    if (probe?.blocked) {
      return { ok: false, code: probe.code, error: probe.error };
    }
    if (probe?.ready) break;
    await sleep(500);
  }
  if (!probe?.ready) {
    return {
      ok: false,
      code: 'EDITOR_NOT_FOUND',
      error: `15 秒内未找到 Gemini 网页输入框，请确认当前标签页已停在正常的对话界面。 ${probe?.diag || ''}`.trim(),
    };
  }

  // 2) 可选：切换网页模型档位（pro / thinking / fast）
  if (task.modelMode) {
    const modeRes = await ensureModelModeInTab(tabId, task.modelMode);
    if (!modeRes?.ok) {
      return modeRes;
    }
  }

  // 3) 可选：挂载 NotebookLM 笔记本
  if (task.notebookName) {
    const nbRes = await attachNotebookInTab(tabId, task.notebookName);
    if (!nbRes?.ok) {
      return nbRes;
    }
  }

  // 插入笔记或切模型后重新确认计数基线
  const reProbe = await execInTab(tabId, pageProbeEditor);
  if (reProbe?.blocked) {
    return { ok: false, code: reProbe.code, error: reProbe.error };
  }
  if (task.resetChat !== false && !task.targetUrl && (Number(reProbe?.prevCount) || 0) > 0) {
    return {
      ok: false,
      code: 'STALE_CHAT_TAB',
      error: `新对话页面仍残留旧对话块 (prevCount=${reProbe.prevCount})，已终止发送防串页读取旧回复。`,
    };
  }
  const prevCount = Number(reProbe?.prevCount ?? probe.prevCount) || 0;
  const prevUserQueries = Number(reProbe?.prevUserQueries ?? probe.prevUserQueries) || 0;
  const prevPath = String(reProbe?.prevPath ?? probe.prevPath ?? '');

  // 4) 填入提示词，并等待 Quill 异步拆段稳定后再点发送（防万字多段重排未完就抢点）
  const written = await execInTab(tabId, pageWritePrompt, [String(task.prompt || '')]);
  if (!written?.ok) {
    return {
      ok: false,
      code: 'EDITOR_NOT_FOUND',
      error: written?.error || '未能向 Gemini 输入框填入文本',
    };
  }
  await sleep(500);
  let stableEditorLen = Number(written.writtenLen) || 0;
  let sameLenTicks = 0;
  const settleDeadline = Date.now() + 2500;
  while (Date.now() < settleDeadline) {
    const curLen = await execInTab(tabId, pageReadEditorLen);
    if (typeof curLen === 'number' && curLen > 0) {
      if (curLen === stableEditorLen) {
        sameLenTicks += 1;
        if (sameLenTicks >= 2) break;
      } else {
        stableEditorLen = curLen;
        sameLenTicks = 0;
      }
    }
    await sleep(250);
  }

  // 5) 单次点击发送并耐心确认上屏（先等 6s；仅确认输入框文本完好未发出时才安全补点 1 次并再等 4.5s，绝不 Enter+点击双连击）
  let clickRes = null;
  const btnDeadline = Date.now() + 3500;
  while (Date.now() < btnDeadline) {
    clickRes = await execInTab(tabId, pageClickSend);
    if (clickRes?.clicked) break;
    await sleep(250);
  }
  if (!clickRes?.clicked) {
    return {
      ok: false,
      code: 'SEND_BUTTON_NOT_READY',
      error: `未能点击发送按钮（按钮缺失或仍处于禁用状态）。 ${clickRes?.diag || ''}`.trim(),
    };
  }

  let submitted = false;
  let lastChk = null;
  const confirmDeadline = Date.now() + 6000;
  while (Date.now() < confirmDeadline) {
    await sleep(300);
    lastChk = await execInTab(tabId, pageCheckSubmission, [prevCount, prevUserQueries, prevPath, stableEditorLen]);
    if (lastChk?.submitted) {
      submitted = true;
      break;
    }
  }
  if (!submitted) {
    // 仅当输入框仍完好保留原文、URL 未跳出且非生成中，才允许补点一次发送按钮（绝不连发 Enter+click 防重复建对话）
    const safeToRetryClick = Boolean(
      lastChk
      && !lastChk.stopVisible
      && !lastChk.pathChanged
      && !lastChk.editorCleared
      && lastChk.editorTextLen >= Math.min(stableEditorLen, 20),
    );
    if (safeToRetryClick) {
      await execInTab(tabId, pageClickSend);
    }
    const retryDeadline = Date.now() + 4500;
    while (Date.now() < retryDeadline) {
      await sleep(300);
      lastChk = await execInTab(tabId, pageCheckSubmission, [prevCount, prevUserQueries, prevPath, stableEditorLen]);
      if (lastChk?.submitted) {
        submitted = true;
        break;
      }
    }
    if (!submitted) {
      return {
        ok: false,
        code: 'SEND_NOT_CONFIRMED',
        error: `已写入(${stableEditorLen}字)并点击(${clickRes.clickedLabel || ''})但 10.5 秒内未见消息上屏，已停止补发以防重复建对话，请检查 Edge 当前标签页。diag[editorLen=${lastChk?.editorTextLen ?? -1};blocks=${lastChk?.blocksLen ?? 0};userQ=${lastChk?.userQueriesLen ?? 0};stop=${Boolean(lastChk?.stopVisible)};path=${lastChk?.pathname || ''}]`,
      };
    }
  }

  return { ok: true, tabId, prevCount };
}

async function pollAnswerInTab(tabId, prevCount, rawTimeoutMs) {
  const timeoutMs = Math.max(15000, Number(rawTimeoutMs) || 180000);
  const replyDeadline = Date.now() + timeoutMs;
  let lastStableText = '';
  let stableCount = 0;

  while (Date.now() < replyDeadline) {
    await sleep(800);
    const state = await execInTab(tabId, pageReadState, [prevCount]);
    if (!state) continue;
    if (state.blocked) {
      return { ok: false, code: state.code, error: state.error };
    }
    if (state.blocksLen <= prevCount) {
      stableCount = 0;
      continue;
    }

    if (!state.generating && state.latestText.length > 0) {
      if (state.latestText === lastStableText) {
        stableCount += 1;
      } else {
        lastStableText = state.latestText;
        stableCount = 1;
      }
      if (stableCount >= 2) {
        return { ok: true, reply: state.latestText, pageUrl: state.pageUrl };
      }
    } else {
      lastStableText = state.latestText;
      stableCount = 0;
    }
  }

  const finalState = await execInTab(tabId, pageReadState, [prevCount]);
  if (finalState?.blocked) {
    return { ok: false, code: finalState.code, error: finalState.error };
  }
  if (finalState && finalState.blocksLen > prevCount && !finalState.generating && finalState.latestText.length > 0) {
    return { ok: true, reply: finalState.latestText, pageUrl: finalState.pageUrl };
  }

  return {
    ok: false,
    code: 'REPLY_TIMEOUT',
    error: `等待 Gemini 网页回复超时（>${Math.round(timeoutMs / 1000)}s）。 ${finalState?.diag || ''}`.trim(),
  };
}

async function handleTask(task) {
  try {
    const prep = await withPrepareLock(() => prepareAndSubmitTask(task));
    if (!prep?.ok) {
      await postTaskResult({ taskId: task.taskId, slotIndex: task.slotIndex, ...prep });
      return;
    }
    const res = await pollAnswerInTab(prep.tabId, prep.prevCount, task.timeoutMs);
    await postTaskResult({
      taskId: task.taskId,
      slotIndex: task.slotIndex,
      ...(res || { ok: false, error: '标签页未返回结果' }),
    });
  } catch (err) {
    await postTaskResult({
      taskId: task.taskId,
      slotIndex: task.slotIndex,
      ok: false,
      code: err?.code || 'EXTENSION_ERROR',
      error: String(err?.message || err || '扩展执行异常'),
    }).catch(() => {});
  }
}

function launchTask(task) {
  if (activeTaskIds.has(task.taskId)) return;
  activeTaskIds.add(task.taskId);
  handleTask(task).finally(() => {
    activeTaskIds.delete(task.taskId);
  });
}

async function pollLoop() {
  if (loopStarted) return;
  loopStarted = true;
  let busyTicks = 0;
  try {
    while (true) {
      const atCapacity = activeTaskIds.size >= MAX_CONCURRENT;
      if (atCapacity) {
        busyTicks += 1;
        // 双并发满载运行时每 ~10 秒发一次轻量心跳，确保服务端 extensionConnected 永不断链且不抢任务
        if (busyTicks % 33 === 0) {
          fetch(`${BRIDGE_BASE}/bridge/next-task?version=${encodeURIComponent(EXT_VERSION)}&idleOnly=1`, {
            method: 'GET',
            headers: { 'X-Studio-Bridge': '1' },
            signal: AbortSignal.timeout(4000),
          }).then(r => r.json()).then(d => {
            if (d?.reloadExtension) chrome.runtime.reload();
          }).catch(() => {});
        }
        await sleep(300);
        continue;
      }
      busyTicks = 0;

      let waitMs = RETRY_IDLE_MS;
      try {
        const res = await fetch(`${BRIDGE_BASE}/bridge/next-task?version=${encodeURIComponent(EXT_VERSION)}`, {
          method: 'GET',
          headers: { 'X-Studio-Bridge': '1' },
          signal: AbortSignal.timeout(POLL_TIMEOUT_MS),
        });
        if (!res.ok) {
          waitMs = RETRY_DOWN_MS;
        } else {
          const data = await res.json();
          if (data && data.reloadExtension) {
            chrome.runtime.reload();
            return;
          }
          if (data && !data.idle && data.taskId) {
            launchTask(data);
            waitMs = 50;
          }
        }
      } catch {
        waitMs = RETRY_DOWN_MS;
      }
      await sleep(waitMs);
    }
  } finally {
    loopStarted = false;
  }
}

function ensurePollLoop() {
  try {
    chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  } catch {}
  pollLoop();
}

chrome.runtime.onInstalled.addListener(() => ensurePollLoop());
chrome.runtime.onStartup.addListener(() => ensurePollLoop());
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm?.name === KEEPALIVE_ALARM) ensurePollLoop();
});

ensurePollLoop();
