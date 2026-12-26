import { icon } from '../icons.js';
import { button, canAutofocus, element, formatYuan } from '../ui.js';
import { dateLabel } from './location-display.js';

const MAX_HISTORY_MESSAGES = 20;
const MAX_PROMPT_LENGTH = 600;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_EX_FACTORY_FEN_PER_TON = 100_000_000;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const ROLE_CONFIG = {
  seller: {
    badge: '卖家模式',
    placeholder: '向 AI 助手发价或查报价、货源、线路…',
    welcome:
      '你可以用自然语言批量起草报价、上传报价单截图，或直接查询本方有效报价、货源地档案与配送线路运费。',
    prompts: [
      '启海明天下午6点前出厂价4800，澄港4650，江阴4500',
      '查一下当前有效报价',
      '查看本方货源地',
      '查看配送线路和运费',
    ],
  },
  buyer: {
    badge: '买家模式',
    placeholder: '问 AI 哪站最便宜、要备多少钱、查合同余额…',
    welcome:
      '你可以询问各收货站最低到站价、按吨数试算货款与备款差额，或查询企业合同结算方式、账户余额与可用收货地。',
    prompts: [
      '太仓站买20吨最便宜要备多少钱',
      '对比所有收货站报价',
      '查一下合同结算方式和账户余额',
      '查看可用收货地',
    ],
  },
};

const STATUS_META = {
  ACTIVE: { label: '有效中', positive: true },
  ENABLED: { label: '已启用', positive: true },
  APPROVED: { label: '已审核', positive: true },
  UNROUTABLE: { label: '不可配送', positive: false },
  SUPERSEDED: { label: '已替代', positive: false },
  REVOKED: { label: '已作废', positive: false },
  EXPIRED: { label: '已过期', positive: false },
  DISABLED: { label: '已停用', positive: false },
  SOURCE_DISABLED: { label: '货源已停用', positive: false },
  PENDING: { label: '待审核', positive: false },
  REJECTED: { label: '已退回', positive: false },
  SUSPENDED: { label: '已暂停', positive: false },
};

const DOCK_ICON_PATHS = {
  sparkle:
    'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3ZM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15Z',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 1 0 6 0V6a3 3 0 0 0-3-3ZM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6',
  image:
    'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5ZM9 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM20 16l-4.5-4.5-4 4-2.5-2.5L4 18',
  send: 'M21 3 10 14M21 3l-6.5 18-4.5-7-7-4.5L21 3Z',
  trash: 'M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v6M14 11v6',
};

function dockIcon(name, size = 18) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', DOCK_ICON_PATHS[name]);
  svg.append(path);
  return svg;
}

function nextId(prefix) {
  if (globalThis.crypto?.randomUUID) return prefix + '-' + globalThis.crypto.randomUUID();
  return prefix + '-' + Date.now() + '-' + Math.random().toString(16).slice(2);
}

function parseYuanToFen(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [yuanPart, fenPart = ''] = text.split('.');
  const fen = Number(yuanPart) * 100 + Number(fenPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(fen) || fen <= 0 || fen > MAX_EX_FACTORY_FEN_PER_TON) return null;
  return fen;
}

function fenToEditableYuan(fen) {
  if (!Number.isSafeInteger(fen) || fen <= 0) return '';
  const whole = Math.floor(fen / 100);
  const cents = fen % 100;
  return cents === 0 ? String(whole) : whole + '.' + String(cents).padStart(2, '0');
}

function isoToDatetimeLocal(value) {
  const time = Date.parse(value);
  const date = Number.isFinite(time) ? new Date(time) : new Date(Date.now() + 24 * 60 * 60 * 1000);
  date.setSeconds(0, 0);
  const pad = (num) => String(num).padStart(2, '0');
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    'T' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  );
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function safeYuanText(fen, suffix = ' 元') {
  return Number.isSafeInteger(fen) ? formatYuan(fen) + suffix : '—';
}

function readHistory(storageKey) {
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-MAX_HISTORY_MESSAGES) : [];
  } catch {
    return [];
  }
}

function writeHistory(storageKey, messages) {
  try {
    window.sessionStorage.setItem(
      storageKey,
      JSON.stringify(messages.slice(-MAX_HISTORY_MESSAGES)),
    );
  } catch {
    // Ignore storage quota or privacy mode errors.
  }
}

function clearStoredHistory(storageKey) {
  try {
    window.sessionStorage.removeItem(storageKey);
  } catch {
    // Ignore storage errors.
  }
}

function normalizeWarning(warning, publishable) {
  if (typeof warning === 'string') {
    const isError =
      publishable === false || /停用|拦截|无生效合同|合同|无效|晚于|不能/.test(warning);
    const isWarn = /替代|低价|预警|线路|不可配送|提醒|预设/.test(warning);
    return {
      level: isError ? 'error' : isWarn ? 'warning' : 'info',
      message: warning,
    };
  }
  if (warning && typeof warning === 'object') {
    const rawLevel = String(warning.level ?? warning.severity ?? '').toLowerCase();
    const level =
      rawLevel === 'error' || rawLevel === 'danger' || rawLevel === 'blocking'
        ? 'error'
        : rawLevel === 'warning' || rawLevel === 'warn'
          ? 'warning'
          : publishable === false
            ? 'error'
            : 'info';
    return {
      level,
      message: String(warning.message ?? warning.text ?? warning.label ?? ''),
    };
  }
  return { level: 'info', message: '' };
}

function buildInitialDraftStates(drafts) {
  if (!Array.isArray(drafts)) return [];
  return drafts.map((draft) => {
    const publishable = draft?.publishable !== false;
    return {
      checked: publishable && draft?.checked !== false,
      priceInput: fenToEditableYuan(draft?.exFactoryFenPerTon),
      validUntilInput: isoToDatetimeLocal(draft?.validUntil),
      idempotencyKey: nextId('ai-quote'),
      status: 'idle',
      message: '',
      code: '',
    };
  });
}

function createStatusPill(status, statusLabel) {
  const mapped = status ? STATUS_META[status] : null;
  const label = statusLabel || mapped?.label || status || '';
  if (!label) return null;
  const isPositive =
    mapped?.positive ?? /^(有效中|已启用|已审核|生效中|正常|可用)$/.test(String(label).trim());
  return element('span', label, 'badge ai-item-badge' + (isPositive ? ' positive' : ''));
}

export function mountAiDock(options = {}) {
  const role = options.role === 'buyer' ? 'buyer' : 'seller';
  const roleMeta = ROLE_CONFIG[role];
  const storageKey = 'lngmart-ai-history-' + role;

  let currentToken = options.token ?? '';
  let writable = options.writable === true;
  let currentPage = options.currentPage ?? '';
  let contextPatch = {};
  const getContext = typeof options.getContext === 'function' ? options.getContext : () => ({});
  const onQuotesPublished =
    typeof options.onQuotesPublished === 'function' ? options.onQuotesPublished : () => {};
  const onSelectStation =
    typeof options.onSelectStation === 'function' ? options.onSelectStation : () => {};
  const onNavigate =
    typeof options.onNavigate === 'function'
      ? options.onNavigate
      : (href) => {
          window.location.href = href;
        };

  let messages = readHistory(storageKey);
  let isOpen = false;
  let isSending = false;
  let sessionEpoch = 0;
  let lastFocusedElement = null;
  let pendingAttachment = null;
  let recognition = null;
  let isListening = false;
  let destroyed = false;

  const root = element(
    'div',
    undefined,
    'ai-dock-root' + (role === 'buyer' ? ' ai-dock-buyer' : ''),
  );

  // 1. Compact Bottom Floating Bar
  const bar = element('div', undefined, 'ai-dock-bar' + (role === 'buyer' ? ' ai-dock-buyer' : ''));
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'AI 业务助手入口');

  const barTrigger = element('button', undefined, 'ai-dock-trigger');
  barTrigger.type = 'button';
  barTrigger.setAttribute('aria-haspopup', 'dialog');
  barTrigger.setAttribute('aria-expanded', 'false');
  const barSparkle = element('span', undefined, 'ai-dock-sparkle');
  barSparkle.append(dockIcon('sparkle', 18));
  const barText = element('span', roleMeta.placeholder, 'ai-dock-placeholder');
  barTrigger.append(barSparkle, barText);

  const barActions = element('div', undefined, 'ai-dock-bar-actions');
  const barVoiceBtn = element('button', undefined, 'ai-icon-btn');
  barVoiceBtn.type = 'button';
  barVoiceBtn.setAttribute('aria-label', '打开 AI 助手并开始语音输入');
  barVoiceBtn.title = '语音输入';
  barVoiceBtn.append(dockIcon('mic', 18));

  const barImageBtn = element('button', undefined, 'ai-icon-btn');
  barImageBtn.type = 'button';
  barImageBtn.setAttribute('aria-label', '打开 AI 助手并上传截图');
  barImageBtn.title = '上传截图';
  barImageBtn.append(dockIcon('image', 18));

  barActions.append(barVoiceBtn, barImageBtn);
  bar.append(barTrigger, barActions);

  // 2. Backdrop & Elevated Floating Chat Sheet
  const backdrop = element('div', undefined, 'ai-dock-backdrop');
  backdrop.hidden = true;

  const sheet = element(
    'section',
    undefined,
    'ai-dock-sheet' + (role === 'buyer' ? ' ai-dock-buyer' : ''),
  );
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  const titleId = nextId('ai-dock-title');
  sheet.setAttribute('aria-labelledby', titleId);
  sheet.hidden = true;

  // Sheet Header
  const header = element('header', undefined, 'ai-sheet-header');
  const headerBrand = element('div', undefined, 'ai-sheet-brand');
  const headerIcon = element('span', undefined, 'ai-dock-sparkle');
  headerIcon.append(dockIcon('sparkle', 18));
  const headerTitles = element('div', undefined, 'ai-sheet-titles');
  const titleRow = element('div', undefined, 'ai-sheet-title-row');
  const heading = element('h2', 'AI 业务助手', 'ai-sheet-title');
  heading.id = titleId;
  const roleBadge = element('span', roleMeta.badge, 'ai-pill ai-pill-role');
  const presetBadge = element('span', 'AI · Function Calling', 'ai-pill ai-pill-preset');
  titleRow.append(heading, roleBadge, presetBadge);
  headerTitles.append(titleRow);
  headerBrand.append(headerIcon, headerTitles);

  const headerControls = element('div', undefined, 'ai-sheet-controls');
  const clearBtn = button('清空对话', 'button', 'button compact ai-header-btn');
  clearBtn.prepend(dockIcon('trash', 15));
  const closeBtn = button('收起', 'button', 'button compact ai-header-btn');
  closeBtn.prepend(icon('close', 15));
  headerControls.append(clearBtn, closeBtn);
  header.append(headerBrand, headerControls);

  // Quick Prompt Chips
  const chipStrip = element('div', undefined, 'ai-quick-prompts');
  chipStrip.setAttribute('role', 'group');
  chipStrip.setAttribute('aria-label', '快捷指令');
  for (const promptText of roleMeta.prompts) {
    const chip = element('button', promptText, 'ai-prompt-chip');
    chip.type = 'button';
    chip.addEventListener('click', () => {
      if (isSending) return;
      textarea.value = promptText;
      autoResizeTextarea();
      sendMessage();
    });
    chipStrip.append(chip);
  }

  // Chat Thread
  const thread = element('div', undefined, 'ai-dock-messages');
  thread.setAttribute('role', 'log');
  thread.setAttribute('aria-live', 'polite');
  thread.setAttribute('aria-label', 'AI 对话记录');

  // Composer Area
  const composer = element('form', undefined, 'ai-composer');
  composer.noValidate = true;

  const attachmentPreview = element('div', undefined, 'ai-attachment-preview');
  attachmentPreview.hidden = true;

  const composerHint = element('p', '', 'ai-composer-hint');
  composerHint.setAttribute('role', 'status');
  composerHint.hidden = true;

  const composerBox = element('div', undefined, 'ai-composer-box');
  const textarea = element('textarea', undefined, 'ai-composer-input');
  textarea.rows = 1;
  textarea.maxLength = MAX_PROMPT_LENGTH;
  textarea.placeholder = roleMeta.placeholder;
  textarea.setAttribute('aria-label', '向 AI 助手提问或输入指令');

  const fileInput = element('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/png,image/jpeg,image/webp';
  fileInput.hidden = true;
  fileInput.setAttribute('aria-label', '选择截图图片');

  const composerToolbar = element('div', undefined, 'ai-composer-toolbar');
  const composerTools = element('div', undefined, 'ai-composer-tools');

  const voiceBtn = element('button', undefined, 'ai-tool-btn');
  voiceBtn.type = 'button';
  voiceBtn.setAttribute('aria-pressed', 'false');
  voiceBtn.append(dockIcon('mic', 17), element('span', '语音'));

  const uploadBtn = element('button', undefined, 'ai-tool-btn');
  uploadBtn.type = 'button';
  uploadBtn.append(dockIcon('image', 17), element('span', '截图'));

  const charCount = element('span', '', 'ai-char-count');
  composerTools.append(voiceBtn, uploadBtn, charCount);

  const sendBtn = button('发送', 'submit', 'button primary compact ai-send-btn');
  sendBtn.prepend(dockIcon('send', 15));

  composerToolbar.append(composerTools, sendBtn);
  composerBox.append(textarea, composerToolbar);
  composer.append(attachmentPreview, composerHint, composerBox, fileInput);

  sheet.append(header, chipStrip, thread, composer);
  root.append(bar, backdrop, sheet);
  document.body.append(root);
  document.body.classList.add('has-ai-dock');

  function setHint(text, kind = 'info') {
    if (!text) {
      composerHint.hidden = true;
      composerHint.textContent = '';
      delete composerHint.dataset.kind;
      return;
    }
    composerHint.hidden = false;
    composerHint.dataset.kind = kind;
    composerHint.textContent = text;
  }

  function autoResizeTextarea() {
    textarea.style.height = 'auto';
    const nextHeight = Math.min(textarea.scrollHeight, 124);
    textarea.style.height = Math.max(nextHeight, 38) + 'px';
    const len = textarea.value.length;
    charCount.textContent = len > 450 ? len + '/' + MAX_PROMPT_LENGTH : '';
  }

  function clearPendingAttachment() {
    if (pendingAttachment?.objectUrl) {
      URL.revokeObjectURL(pendingAttachment.objectUrl);
    }
    pendingAttachment = null;
    fileInput.value = '';
    attachmentPreview.replaceChildren();
    attachmentPreview.hidden = true;
  }

  function attachFile(file) {
    if (!file) return;
    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      setHint('仅支持 PNG、JPEG、WebP 格式截图，请重新选择图片文件。', 'error');
      return;
    }
    if (!Number.isFinite(file.size) || file.size <= 0) {
      setHint('所选图片文件为空，请重新选择有效截图。', 'error');
      return;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setHint('截图大小超过 5MB 上限，请压缩后再上传。', 'error');
      return;
    }

    if (pendingAttachment?.objectUrl) {
      URL.revokeObjectURL(pendingAttachment.objectUrl);
    }
    const objectUrl = URL.createObjectURL(file);
    const dataUrlPromise = new Promise((resolveDataUrl) => {
      const reader = new FileReader();
      reader.onload = () =>
        resolveDataUrl(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolveDataUrl(null);
      reader.readAsDataURL(file);
    });
    pendingAttachment = {
      name: file.name || 'clipboard-screenshot.png',
      mimeType: file.type,
      size: file.size,
      objectUrl,
      dataUrlPromise,
    };

    const thumb = element('img', undefined, 'ai-attachment-thumb');
    thumb.src = objectUrl;
    thumb.alt = pendingAttachment.name;

    const meta = element('div', undefined, 'ai-attachment-meta');
    meta.append(
      element('strong', pendingAttachment.name),
      element('span', formatBytes(pendingAttachment.size)),
    );

    const removeBtn = button('移除', 'button', 'button compact ai-attachment-remove');
    removeBtn.addEventListener('click', () => {
      clearPendingAttachment();
      setHint('');
    });

    attachmentPreview.replaceChildren(thumb, meta, removeBtn);
    attachmentPreview.hidden = false;
    setHint('已附加截图，可直接发送或补充文字说明。', 'info');
  }

  function stopVoiceRecognition() {
    if (recognition && isListening) {
      try {
        recognition.stop();
      } catch {
        // Ignore stop errors.
      }
    }
    isListening = false;
    voiceBtn.classList.remove('is-listening');
    voiceBtn.setAttribute('aria-pressed', 'false');
    const label = voiceBtn.querySelector('span');
    if (label) label.textContent = '语音';
  }

  function toggleVoiceRecognition() {
    if (isListening) {
      stopVoiceRecognition();
      setHint('已停止语音输入。', 'info');
      return;
    }

    const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognitionCtor) {
      setHint(
        '当前浏览器不支持原生语音识别（SpeechRecognition），请使用文字输入或上传截图。',
        'error',
      );
      return;
    }

    try {
      recognition = new SpeechRecognitionCtor();
      recognition.lang = 'zh-CN';
      recognition.interimResults = false;
      recognition.continuous = false;
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        if (destroyed) return;
        isListening = true;
        voiceBtn.classList.add('is-listening');
        voiceBtn.setAttribute('aria-pressed', 'true');
        const label = voiceBtn.querySelector('span');
        if (label) label.textContent = '停止';
        setHint('正在聆听中文语音，请说话…（再次点击可停止）', 'info');
      };

      recognition.onresult = (event) => {
        if (destroyed) return;
        const chunks = [];
        for (let i = 0; i < event.results.length; i += 1) {
          const transcript = event.results[i]?.[0]?.transcript?.trim();
          if (transcript) chunks.push(transcript);
        }
        const spoken = chunks.join(' ').trim();
        if (spoken) {
          const existing = textarea.value.trim();
          const combined = existing ? existing + ' ' + spoken : spoken;
          textarea.value = combined.slice(0, MAX_PROMPT_LENGTH);
          autoResizeTextarea();
          textarea.focus();
          setHint('已将语音转为文字，可直接发送或修改。', 'info');
        }
      };

      recognition.onerror = (event) => {
        if (destroyed) return;
        const code = event?.error;
        const errorMap = {
          'not-allowed': '麦克风权限被拒绝，请在浏览器中允许访问麦克风，或改用文字输入。',
          'service-not-allowed': '当前环境禁止语音识别服务，请改用文字或截图输入。',
          'no-speech': '未检测到语音内容，请靠近麦克风重试或改用文字输入。',
          'audio-capture': '未检测到可用麦克风设备，请改用文字或截图输入。',
          network: '浏览器语音识别服务连接失败，请改用文字或截图输入。',
        };
        setHint(errorMap[code] || '语音识别暂不可用，请改用文字或截图输入。', 'error');
        stopVoiceRecognition();
      };

      recognition.onend = () => {
        if (destroyed) return;
        stopVoiceRecognition();
      };

      recognition.start();
    } catch {
      stopVoiceRecognition();
      setHint('无法启动语音识别，请改用文字输入或上传截图。', 'error');
    }
  }

  function resolveContext() {
    let dynamicContext = {};
    try {
      dynamicContext = getContext() || {};
    } catch {
      dynamicContext = {};
    }
    return {
      currentPage,
      ...contextPatch,
      ...dynamicContext,
    };
  }

  function persistMessages() {
    messages = messages.slice(-MAX_HISTORY_MESSAGES);
    writeHistory(storageKey, messages);
  }

  function scrollThreadToBottom() {
    thread.scrollTop = thread.scrollHeight;
  }

  function renderToolCalls(toolCalls) {
    if (!Array.isArray(toolCalls) || !toolCalls.length) return null;
    const details = element('details', undefined, 'ai-tool-calls');
    const summaryText = '已调用工具：' + toolCalls.map((item) => item?.name || 'tool').join('、');
    details.append(element('summary', summaryText));

    const list = element('ul', undefined, 'ai-tool-list');
    for (const tool of toolCalls) {
      const row = element('li');
      row.append(element('code', tool?.name || 'unknown'));
      if (tool?.summary) {
        row.append(element('span', tool.summary));
      }
      list.append(row);
    }
    details.append(list);
    return details;
  }

  function renderDraftSection(message) {
    const drafts = Array.isArray(message.drafts) ? message.drafts : [];
    if (!drafts.length) return null;

    if (!Array.isArray(message.draftStates) || message.draftStates.length !== drafts.length) {
      message.draftStates = buildInitialDraftStates(drafts);
    }

    const section = element('div', undefined, 'ai-drafts-section');
    const cardControls = [];
    let submittingDrafts = false;

    const footer = element('div', undefined, 'ai-drafts-footer');
    const submitDraftsBtn = button(
      '确认发布已选草稿',
      'button',
      'button primary compact ai-draft-submit',
    );
    const footerStatus = element('p', '', 'ai-drafts-summary');
    footerStatus.setAttribute('role', 'status');

    function syncSubmitButton() {
      const selectedCount = drafts.filter((draft, index) => {
        const state = message.draftStates[index];
        return draft?.publishable !== false && state.checked && state.status !== 'published';
      }).length;
      const allPublished = drafts.every(
        (draft, index) =>
          draft?.publishable === false || message.draftStates[index].status === 'published',
      );
      submitDraftsBtn.disabled =
        !writable || submittingDrafts || selectedCount === 0 || allPublished;
      if (submittingDrafts) {
        submitDraftsBtn.textContent = '正在逐条发布…';
      } else if (allPublished && drafts.some((d) => d?.publishable !== false)) {
        submitDraftsBtn.textContent = '已发布所选草稿';
      } else {
        submitDraftsBtn.textContent =
          selectedCount > 0 ? '确认发布已选草稿（' + selectedCount + '）' : '确认发布已选草稿';
      }
    }

    drafts.forEach((draft, index) => {
      const state = message.draftStates[index];
      const publishable = draft?.publishable !== false;
      const isPublished = state.status === 'published';

      const card = element(
        'article',
        undefined,
        'ai-draft-card' +
          (!publishable ? ' is-blocked' : '') +
          (isPublished ? ' is-published' : ''),
      );

      const top = element('div', undefined, 'ai-draft-head');
      const checkLabel = element('label', undefined, 'ai-draft-check');
      const checkbox = element('input');
      checkbox.type = 'checkbox';
      checkbox.checked = publishable && state.checked;
      checkbox.disabled = !publishable || isPublished;
      checkbox.setAttribute(
        'aria-label',
        '选择发布 ' + (draft?.sourceSiteName || draft?.sourceName || '货源报价'),
      );

      const sourceTitle = element('div', undefined, 'ai-draft-source');
      sourceTitle.append(
        element('strong', draft?.sourceSiteName || draft?.sourceName || '未知货源地'),
      );
      const code = draft?.sourceSiteCode || draft?.sourceCode;
      if (code) sourceTitle.append(element('code', code));

      checkLabel.append(checkbox, sourceTitle);
      top.append(checkLabel);

      const statusBadgeSlot = element('span', undefined, 'ai-draft-status-slot');
      if (!publishable) {
        statusBadgeSlot.append(element('span', '已拦截', 'ai-pill ai-pill-error'));
      } else if (isPublished) {
        statusBadgeSlot.append(
          element(
            'span',
            state.code ? '已发布 ' + state.code : '已发布',
            'ai-pill ai-pill-success',
          ),
        );
      }
      top.append(statusBadgeSlot);
      card.append(top);

      // Editable inputs
      const fields = element('div', undefined, 'ai-draft-fields');

      const priceLabel = element('label', undefined, 'ai-draft-field');
      priceLabel.append(element('span', '出厂价（元/吨）'));
      const priceInput = element('input');
      priceInput.type = 'text';
      priceInput.inputMode = 'decimal';
      priceInput.value = state.priceInput;
      priceInput.placeholder = '例如 4800 或 4800.50';
      priceInput.disabled = !publishable || isPublished;
      priceLabel.append(priceInput);

      const expiryLabel = element('label', undefined, 'ai-draft-field');
      expiryLabel.append(element('span', '有效期至'));
      const expiryInput = element('input');
      expiryInput.type = 'datetime-local';
      expiryInput.value = state.validUntilInput;
      expiryInput.disabled = !publishable || isPublished;
      expiryLabel.append(expiryInput);

      fields.append(priceLabel, expiryLabel);
      card.append(fields);

      // Warnings / Errors pills
      const warnings = Array.isArray(draft?.warnings) ? draft.warnings : [];
      if (warnings.length) {
        const pills = element('div', undefined, 'ai-draft-warnings');
        for (const rawWarn of warnings) {
          const parsed = normalizeWarning(rawWarn, publishable);
          if (!parsed.message) continue;
          pills.append(element('span', parsed.message, 'ai-warn-pill is-' + parsed.level));
        }
        if (pills.childElementCount) card.append(pills);
      }

      // Per-draft submit result
      const draftResult = element('p', state.message || '', 'ai-draft-result');
      draftResult.setAttribute('role', 'status');
      if (state.status === 'published') draftResult.dataset.kind = 'success';
      else if (state.status === 'failed') draftResult.dataset.kind = 'error';
      if (!state.message) draftResult.hidden = true;
      card.append(draftResult);

      checkbox.addEventListener('change', () => {
        state.checked = checkbox.checked;
        persistMessages();
        syncSubmitButton();
      });

      priceInput.addEventListener('input', () => {
        priceInput.removeAttribute('aria-invalid');
        state.priceInput = priceInput.value;
        state.idempotencyKey = nextId('ai-quote');
        persistMessages();
      });

      expiryInput.addEventListener('input', () => {
        expiryInput.removeAttribute('aria-invalid');
        state.validUntilInput = expiryInput.value;
        state.idempotencyKey = nextId('ai-quote');
        persistMessages();
      });

      cardControls.push({
        draft,
        state,
        card,
        statusBadgeSlot,
        checkbox,
        priceInput,
        expiryInput,
        draftResult,
      });
      section.append(card);
    });

    submitDraftsBtn.addEventListener('click', async () => {
      if (!writable || submittingDrafts) return;

      const targets = cardControls.filter(
        ({ draft, state }) =>
          draft?.publishable !== false && state.checked && state.status !== 'published',
      );
      if (!targets.length) return;

      // Validate all checked drafts before posting
      for (const item of targets) {
        item.priceInput.removeAttribute('aria-invalid');
        item.expiryInput.removeAttribute('aria-invalid');

        const fen = parseYuanToFen(item.priceInput.value);
        if (fen === null) {
          item.priceInput.setAttribute('aria-invalid', 'true');
          item.state.status = 'failed';
          item.state.message = '出厂价请填写大于 0 且最多两位小数的金额（元/吨）。';
          item.draftResult.dataset.kind = 'error';
          item.draftResult.textContent = item.state.message;
          item.draftResult.hidden = false;
          item.priceInput.focus();
          return;
        }

        const expiryMs = Date.parse(item.expiryInput.value);
        if (!item.expiryInput.value || !Number.isFinite(expiryMs) || expiryMs <= Date.now()) {
          item.expiryInput.setAttribute('aria-invalid', 'true');
          item.state.status = 'failed';
          item.state.message = '有效期截止时间必须晚于当前时间。';
          item.draftResult.dataset.kind = 'error';
          item.draftResult.textContent = item.state.message;
          item.draftResult.hidden = false;
          item.expiryInput.focus();
          return;
        }
      }

      submittingDrafts = true;
      for (const item of targets) {
        item.checkbox.disabled = true;
        item.priceInput.disabled = true;
        item.expiryInput.disabled = true;
      }
      syncSubmitButton();
      footerStatus.textContent = '正在提交所选报价草稿…';
      delete footerStatus.dataset.kind;

      let successCount = 0;
      let failCount = 0;

      for (const item of targets) {
        const fen = parseYuanToFen(item.priceInput.value);
        const expiryIso = new Date(Date.parse(item.expiryInput.value)).toISOString();
        try {
          const response = await fetch('/api/quotes', {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + currentToken,
              'Content-Type': 'application/json',
              'Idempotency-Key': item.state.idempotencyKey,
            },
            body: JSON.stringify({
              sourceSiteId: item.draft.sourceSiteId,
              exFactoryFenPerTon: fen,
              validUntil: expiryIso,
            }),
          });
          const payload = await response.json().catch(() => null);
          if (!response.ok) {
            throw new Error(payload?.error?.message || '发布失败，请核对输入后重试。');
          }

          successCount += 1;
          item.state.status = 'published';
          item.state.code = payload?.code || '';
          const unroutableNote =
            payload?.status === 'UNROUTABLE' ? '（暂无启用线路，暂不对买家展示）' : '';
          item.state.message =
            '已发布 ' +
            (payload?.code || '新报价') +
            ' · 出厂价 ' +
            safeYuanText(payload?.exFactoryFenPerTon, ' 元/吨') +
            unroutableNote;
          item.card.classList.add('is-published');
          item.statusBadgeSlot.replaceChildren(
            element(
              'span',
              item.state.code ? '已发布 ' + item.state.code : '已发布',
              'ai-pill ai-pill-success',
            ),
          );
          item.draftResult.dataset.kind = 'success';
          item.draftResult.textContent = item.state.message;
          item.draftResult.hidden = false;
        } catch (error) {
          failCount += 1;
          item.state.status = 'failed';
          item.state.message =
            error instanceof TypeError
              ? '无法连接课堂服务，请稍后重试。'
              : error?.message || '发布失败，请重试。';
          item.draftResult.dataset.kind = 'error';
          item.draftResult.textContent = item.state.message;
          item.draftResult.hidden = false;
          item.checkbox.disabled = false;
          item.priceInput.disabled = false;
          item.expiryInput.disabled = false;
        }
      }

      submittingDrafts = false;
      persistMessages();
      syncSubmitButton();

      if (successCount > 0 && failCount === 0) {
        footerStatus.dataset.kind = 'success';
        footerStatus.textContent = '已成功发布 ' + successCount + ' 条报价。';
      } else if (successCount > 0 && failCount > 0) {
        footerStatus.dataset.kind = 'error';
        footerStatus.textContent =
          '成功发布 ' + successCount + ' 条，失败 ' + failCount + ' 条，请修正后重试。';
      } else {
        footerStatus.dataset.kind = 'error';
        footerStatus.textContent = '发布失败，请查看各草稿错误提示。';
      }

      if (successCount > 0) {
        try {
          onQuotesPublished();
        } catch {
          // Keep AI dock stable if caller callback throws.
        }
      }
    });

    footer.append(submitDraftsBtn);
    if (!writable) {
      footer.append(element('span', '当前实例为只读模式，已禁用确认发布。', 'ai-readonly-note'));
    }
    footer.append(footerStatus);
    syncSubmitButton();
    section.append(footer);
    return section;
  }

  function renderItems(items) {
    if (!Array.isArray(items) || !items.length) return null;
    const list = element('div', undefined, 'ai-items-list');
    for (const item of items) {
      const row = element('div', undefined, 'ai-item-row');
      const main = element('div', undefined, 'ai-item-main');

      const titleLine = element('div', undefined, 'ai-item-title-line');
      if (item?.code) titleLine.append(element('code', item.code, 'ai-item-code'));
      const titleText = item?.title ?? item?.name ?? item?.label ?? '';
      if (titleText) titleLine.append(element('strong', titleText, 'ai-item-title'));
      const badge = createStatusPill(item?.status, item?.statusLabel);
      if (badge) titleLine.append(badge);
      main.append(titleLine);

      const subtitleText = item?.subtitle ?? item?.description ?? item?.detail ?? '';
      if (subtitleText) {
        main.append(element('p', subtitleText, 'ai-item-subtitle'));
      }
      row.append(main);

      const side = element('div', undefined, 'ai-item-side');
      const valueText =
        item?.value ??
        item?.priceText ??
        (Number.isSafeInteger(item?.valueFen) ? formatYuan(item.valueFen) + ' 元' : '');
      if (valueText) {
        side.append(element('span', String(valueText), 'ai-item-value'));
      }
      if (item?.href) {
        const link = element('a', item.linkLabel || '查看', 'text-link ai-item-link');
        link.href = item.href;
        link.append(icon('arrow', 14));
        link.addEventListener('click', (event) => {
          event.preventDefault();
          onNavigate(item.href);
        });
        side.append(link);
      }
      if (side.childElementCount) row.append(side);
      list.append(row);
    }
    return list;
  }

  function renderRecommendations(recommendations) {
    if (!Array.isArray(recommendations) || !recommendations.length) return null;
    const grid = element('div', undefined, 'ai-rec-list');

    for (const rec of recommendations) {
      const card = element('article', undefined, 'ai-rec-card');
      const stationName = rec?.deliveryAddressName || rec?.stationName || rec?.name || '收货站';
      const stationCode = rec?.deliveryAddressCode || rec?.stationCode || rec?.code || '';
      const deliveryAddressId = rec?.deliveryAddressId || rec?.addressId || rec?.id || '';
      const deliveredFen = rec?.deliveredFenPerTon ?? rec?.lowestDeliveredFenPerTon;
      const exFactoryFen = rec?.exFactoryFenPerTon;
      const freightFen = rec?.freightFenPerTon;
      const tons = rec?.tons ?? 20;
      const estimatedFen = rec?.estimatedFen ?? rec?.estimatedAmountFen;
      const availableFen = rec?.availableFen ?? rec?.availableBalanceFen;
      const shortfallFen = rec?.shortfallFen ?? rec?.topUpFen ?? rec?.needTopUpFen;

      const head = element('div', undefined, 'ai-rec-head');
      const stationWrap = element('div', undefined, 'ai-rec-station');
      stationWrap.append(element('strong', stationName));
      if (stationCode) stationWrap.append(element('code', stationCode));
      head.append(stationWrap);

      if (rec?.sourceSiteName) {
        const srcText = rec.sourceSiteName + (rec.sellerName ? ' · ' + rec.sellerName : '');
        head.append(element('span', srcText, 'ai-rec-source'));
      }
      card.append(head);

      const priceBanner = element('div', undefined, 'ai-rec-price');
      priceBanner.append(
        element('span', '最低到站价（元/吨）', 'ai-rec-price-label'),
        element(
          'strong',
          Number.isSafeInteger(deliveredFen) ? formatYuan(deliveredFen) : '暂无有效报价',
          'ai-rec-price-value',
        ),
      );
      card.append(priceBanner);

      const breakdown = element('dl', undefined, 'ai-rec-breakdown');
      const rows = [];
      if (Number.isSafeInteger(exFactoryFen)) {
        rows.push(['出厂价', formatYuan(exFactoryFen) + ' 元/吨']);
      }
      if (Number.isSafeInteger(freightFen)) {
        rows.push(['每吨运费', formatYuan(freightFen) + ' 元/吨']);
      }
      if (Number.isSafeInteger(estimatedFen)) {
        rows.push([tons + ' 吨预计货款', formatYuan(estimatedFen) + ' 元']);
      }
      if (Number.isSafeInteger(availableFen)) {
        rows.push(['当前可用余额', formatYuan(availableFen) + ' 元']);
      }
      if (Number.isSafeInteger(shortfallFen)) {
        rows.push([
          '还需备款',
          shortfallFen > 0 ? formatYuan(shortfallFen) + ' 元' : '0.00 元（余额充足）',
          shortfallFen > 0 ? 'is-shortfall' : 'is-sufficient',
        ]);
      }
      if (rec?.validUntil) {
        rows.push(['报价有效期至', dateLabel(rec.validUntil)]);
      }

      for (const [label, value, extraClass] of rows) {
        const entry = element('div');
        entry.append(element('dt', label), element('dd', value, extraClass || ''));
        breakdown.append(entry);
      }
      if (breakdown.childElementCount) card.append(breakdown);

      if (deliveryAddressId) {
        const footer = element('div', undefined, 'ai-rec-actions');
        const selectBtn = button('查看该站报价', 'button', 'button primary compact');
        selectBtn.addEventListener('click', () => {
          onSelectStation(deliveryAddressId);
          close();
        });
        footer.append(selectBtn);
        card.append(footer);
      }

      grid.append(card);
    }

    return grid;
  }

  function renderActions(actions) {
    if (!Array.isArray(actions) || !actions.length) return null;
    const barEl = element('div', undefined, 'ai-response-actions');
    for (const action of actions) {
      if (!action?.label) continue;
      if (action.type === 'navigate' && action.href) {
        const btn = button(action.label, 'button', 'button compact');
        btn.append(icon('arrow', 14));
        btn.addEventListener('click', () => {
          onNavigate(action.href);
        });
        barEl.append(btn);
      } else if (action.type === 'select_station' && action.deliveryAddressId) {
        const btn = button(action.label, 'button', 'button compact');
        btn.addEventListener('click', () => {
          onSelectStation(action.deliveryAddressId);
          close();
        });
        barEl.append(btn);
      }
    }
    return barEl.childElementCount ? barEl : null;
  }

  function renderMessage(message) {
    if (message.sender === 'user') {
      const turn = element('div', undefined, 'ai-msg ai-msg-user');
      const bubble = element('div', undefined, 'ai-bubble ai-bubble-user');
      if (message.text) {
        bubble.append(element('p', message.text, 'ai-msg-text'));
      }
      if (message.attachmentName) {
        const badge = element('span', undefined, 'ai-file-badge');
        badge.append(dockIcon('image', 14), element('span', message.attachmentName));
        bubble.append(badge);
      }
      turn.append(bubble);
      return turn;
    }

    const turn = element('div', undefined, 'ai-msg ai-msg-assistant');
    const bubble = element(
      'div',
      undefined,
      'ai-bubble ai-bubble-assistant' + (message.error ? ' is-error' : ''),
    );

    if (message.notice) {
      bubble.append(element('span', message.notice, 'ai-notice-pill'));
    }

    if (message.reply) {
      bubble.append(element('p', message.reply, 'ai-msg-text'));
    }

    const toolBlock = renderToolCalls(message.toolCalls);
    if (toolBlock) bubble.append(toolBlock);

    const draftBlock = renderDraftSection(message);
    if (draftBlock) bubble.append(draftBlock);

    const itemBlock = renderItems(message.items);
    if (itemBlock) bubble.append(itemBlock);

    const recBlock = renderRecommendations(message.recommendations);
    if (recBlock) bubble.append(recBlock);

    const actionBlock = renderActions(message.actions);
    if (actionBlock) bubble.append(actionBlock);

    if (message.error && message.retryPayload) {
      const retryRow = element('div', undefined, 'ai-retry-row');
      const retryBtn = button('重试', 'button', 'button compact');
      retryBtn.prepend(icon('refresh', 14));
      retryBtn.addEventListener('click', () => {
        if (isSending) return;
        sendPayload(message.retryPayload, { appendUserTurn: false });
      });
      retryRow.append(retryBtn);
      bubble.append(retryRow);
    }

    turn.append(bubble);
    return turn;
  }

  function renderThread() {
    thread.replaceChildren();
    if (!messages.length) {
      const empty = element('div', undefined, 'ai-empty-state');
      const iconWrap = element('span', undefined, 'ai-empty-icon');
      iconWrap.append(dockIcon('sparkle', 22));
      empty.append(
        iconWrap,
        element('h3', role === 'seller' ? '卖家 AI 业务助手已就绪' : '买家 AI 查价助手已就绪'),
        element('p', roleMeta.welcome),
      );
      thread.append(empty);
      return;
    }

    for (const message of messages) {
      thread.append(renderMessage(message));
    }

    if (isSending) {
      const pending = element('div', undefined, 'ai-msg ai-msg-assistant');
      const bubble = element('div', undefined, 'ai-bubble ai-bubble-assistant ai-bubble-loading');
      bubble.append(
        element('span', undefined, 'ai-loading-dot'),
        element('span', 'AI 正在思考并调用业务工具…'),
      );
      pending.append(bubble);
      thread.append(pending);
    }

    const latestModel = [...messages].reverse().find((item) => item?.mode === 'llm' && item?.model);
    if (latestModel) {
      presetBadge.textContent = latestModel.model + ' · 实时 AI';
    } else if (messages.some((item) => item?.mode === 'preset')) {
      presetBadge.textContent = '本地预设 · Function Calling';
    }

    scrollThreadToBottom();
  }

  async function sendPayload(payload, { appendUserTurn = true } = {}) {
    if (isSending || destroyed) return;
    const prompt = String(payload.prompt ?? '').trim();
    const attachment = payload.attachment ?? null;
    if (!prompt && !attachment) {
      setHint('请输入自然语言指令或上传一张报价截图。', 'error');
      return;
    }

    const recentHistory = messages
      .filter((item) => !item.error)
      .slice(-10)
      .map((item) => ({
        role: item.sender === 'user' ? 'user' : 'assistant',
        content: item.sender === 'user' ? item.text || '[上传截图]' : item.reply || '',
      }))
      .filter((item) => item.content);

    setHint('');
    if (appendUserTurn) {
      messages.push({
        id: nextId('user'),
        sender: 'user',
        text: prompt,
        attachmentName: attachment?.name || '',
        createdAt: new Date().toISOString(),
      });
      persistMessages();
    }

    isSending = true;
    const requestEpoch = sessionEpoch;
    sendBtn.disabled = true;
    renderThread();

    const ctx = resolveContext();
    const requestBody = {};
    if (prompt) requestBody.prompt = prompt;
    if (recentHistory.length) requestBody.history = recentHistory;
    if (typeof ctx.currentPage === 'string' && ctx.currentPage.trim()) {
      requestBody.currentPage = ctx.currentPage.trim();
    }
    if (typeof ctx.deliveryAddressId === 'string' && ctx.deliveryAddressId.trim()) {
      requestBody.deliveryAddressId = ctx.deliveryAddressId.trim();
    }
    if (attachment) {
      requestBody.attachment = {
        name: attachment.name,
        mimeType: attachment.mimeType,
        size: attachment.size,
        ...(attachment.dataUrl ? { dataUrl: attachment.dataUrl } : {}),
      };
    }

    try {
      const response = await fetch('/api/ai/assistant', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + currentToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
      });
      const data = await response.json().catch(() => null);
      if (destroyed || requestEpoch !== sessionEpoch) return;
      if (!response.ok) {
        throw new Error(
          data?.error?.message || 'AI 助手请求失败（HTTP ' + response.status + '）。',
        );
      }

      const drafts = Array.isArray(data?.drafts) ? data.drafts : [];
      messages.push({
        id: nextId('assistant'),
        sender: 'assistant',
        mode: data?.mode || 'preset',
        model: data?.model || '',
        reply: data?.reply || '已完成处理。',
        notice: data?.notice || '',
        toolCalls: Array.isArray(data?.toolCalls) ? data.toolCalls : [],
        drafts,
        draftStates: buildInitialDraftStates(drafts),
        items: Array.isArray(data?.items) ? data.items : [],
        recommendations: Array.isArray(data?.recommendations) ? data.recommendations : [],
        actions: Array.isArray(data?.actions) ? data.actions : [],
        createdAt: new Date().toISOString(),
      });
      persistMessages();
    } catch (error) {
      if (destroyed || requestEpoch !== sessionEpoch) return;
      const errMsg =
        error instanceof TypeError
          ? '无法连接课堂 AI 助手服务，请确认服务正在运行后重试。'
          : error?.message || '请求失败，请重试。';
      messages.push({
        id: nextId('err'),
        sender: 'assistant',
        reply: errMsg,
        error: true,
        retryPayload: {
          prompt,
          attachment: attachment
            ? { name: attachment.name, mimeType: attachment.mimeType, size: attachment.size }
            : null,
        },
        createdAt: new Date().toISOString(),
      });
      persistMessages();
    } finally {
      isSending = false;
      sendBtn.disabled = false;
      if (!destroyed) {
        renderThread();
      }
    }
  }

  async function sendMessage() {
    if (isSending) return;
    const prompt = textarea.value.trim();
    const attached = pendingAttachment;

    if (!prompt && !attached) {
      setHint('请输入问题或指令，或上传一张 PNG/JPEG/WebP 截图。', 'error');
      textarea.focus();
      return;
    }

    const dataUrl = attached?.dataUrlPromise ? await attached.dataUrlPromise : null;
    const attachmentMeta = attached
      ? {
          name: attached.name,
          mimeType: attached.mimeType,
          size: attached.size,
          ...(dataUrl ? { dataUrl } : {}),
        }
      : null;

    textarea.value = '';
    autoResizeTextarea();
    clearPendingAttachment();
    sendPayload({ prompt, attachment: attachmentMeta }, { appendUserTurn: true });
  }

  function open({ focusInput = true } = {}) {
    if (destroyed || isOpen) return;
    lastFocusedElement =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    isOpen = true;
    bar.hidden = true;
    backdrop.hidden = false;
    sheet.hidden = false;
    barTrigger.setAttribute('aria-expanded', 'true');
    renderThread();
    if (focusInput && canAutofocus()) {
      textarea.focus();
    }
  }

  function close() {
    if (destroyed || !isOpen) return;
    stopVoiceRecognition();
    isOpen = false;
    sheet.hidden = true;
    backdrop.hidden = true;
    bar.hidden = false;
    barTrigger.setAttribute('aria-expanded', 'false');
    if (lastFocusedElement && lastFocusedElement.isConnected) {
      lastFocusedElement.focus();
    } else {
      barTrigger.focus();
    }
  }

  function setContext(patch) {
    if (!patch || typeof patch !== 'object') return;
    let needsRerender = false;
    if (typeof patch.currentPage === 'string') {
      currentPage = patch.currentPage;
    }
    if (typeof patch.token === 'string') {
      currentToken = patch.token;
    }
    if (typeof patch.writable === 'boolean' && patch.writable !== writable) {
      writable = patch.writable;
      needsRerender = true;
    }
    contextPatch = { ...contextPatch, ...patch };
    if (needsRerender && isOpen) {
      renderThread();
    }
  }

  // Event bindings
  barTrigger.addEventListener('click', () => open());
  barVoiceBtn.addEventListener('click', () => {
    open({ focusInput: false });
    toggleVoiceRecognition();
  });
  barImageBtn.addEventListener('click', () => {
    open({ focusInput: false });
    fileInput.click();
  });

  backdrop.addEventListener('click', () => close());
  closeBtn.addEventListener('click', () => close());

  clearBtn.addEventListener('click', () => {
    sessionEpoch += 1;
    messages = [];
    clearStoredHistory(storageKey);
    setHint('已清空当前角色对话记录。', 'info');
    renderThread();
  });

  composer.addEventListener('submit', (event) => {
    event.preventDefault();
    sendMessage();
  });

  textarea.addEventListener('input', () => {
    autoResizeTextarea();
  });

  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendMessage();
    }
  });

  voiceBtn.addEventListener('click', () => {
    toggleVoiceRecognition();
  });

  uploadBtn.addEventListener('click', () => {
    fileInput.click();
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) attachFile(file);
  });

  // Drag & drop image onto the expanded sheet
  let dragDepth = 0;
  sheet.addEventListener('dragenter', (event) => {
    event.preventDefault();
    dragDepth += 1;
    sheet.classList.add('is-dragging');
  });
  sheet.addEventListener('dragover', (event) => {
    event.preventDefault();
  });
  sheet.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) sheet.classList.remove('is-dragging');
  });
  sheet.addEventListener('drop', (event) => {
    event.preventDefault();
    dragDepth = 0;
    sheet.classList.remove('is-dragging');
    const file = event.dataTransfer?.files?.[0];
    if (file) attachFile(file);
  });

  // Paste screenshot anywhere inside the open sheet
  function handlePaste(event) {
    if (!isOpen || destroyed) return;
    const files = event.clipboardData?.files;
    if (files?.length) {
      const imageFile = Array.from(files).find((f) => f.type.startsWith('image/'));
      if (imageFile) {
        event.preventDefault();
        attachFile(imageFile);
        return;
      }
    }
    const items = event.clipboardData?.items;
    if (items?.length) {
      for (const item of items) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            event.preventDefault();
            attachFile(file);
            return;
          }
        }
      }
    }
  }

  function handleKeydown(event) {
    if (event.key === 'Escape' && isOpen) {
      event.preventDefault();
      close();
    }
  }

  sheet.addEventListener('paste', handlePaste);
  window.addEventListener('keydown', handleKeydown);

  renderThread();

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    stopVoiceRecognition();
    clearPendingAttachment();
    window.removeEventListener('keydown', handleKeydown);
    sheet.removeEventListener('paste', handlePaste);
    root.remove();
    if (!document.querySelector('.ai-dock-root')) {
      document.body.classList.remove('has-ai-dock');
    }
  }

  return {
    setContext,
    open,
    close,
    destroy,
  };
}
