// Shared state-driven action guard & exception engine for Qianniu/ERP automation.
// Design principles:
// 1. Fast-start + 1.5s heartbeat readiness checks (pass immediately when ready,
//    early-stop on stall, bounded patience when genuinely loading).
// 2. Dual confirmation: wait until stable before acting, read back after acting.
// 3. 4-tier failure classification:
//    - Tier A: auto-heal & retry (routine overlays, viewport occlusion, stale node, loading)
//    - Tier B: bounded idempotent re-trigger (openers/tabs only; NEVER side-effect writes)
//    - Tier C: hard stop & handOff (CAPTCHA, slider, QR/SMS/login, store mismatch)
//    - Tier D: real failure with preserved browser surface & structured diagnostic.

import {
  SECURITY_CHALLENGE_RE,
  dismissRoutineOverlays,
} from './v3-common-popup-guard.mjs';

export const DEFAULT_ACTION_GUARD_CONFIG = Object.freeze({
  // Speed profile agreed with user: 250ms fast check -> 1.5s heartbeat;
  // early-stop after 3 consecutive stagnant checks (~4.5s); max 12s while genuinely loading.
  initialFastMs: 250,
  intervalMs: 1500,
  stallLimit: 3,
  maxWaitMs: 12000,
  defaultActionTimeoutMs: 3500,
  maxRetriggers: 1,
  securityRe: SECURITY_CHALLENGE_RE,
  loadingSelectors: Object.freeze([
    '.next-loading-tip',
    '.next-loading-fusion-reactor',
    '.next-loading-indicator',
    '[aria-busy="true"]',
    '.ant-spin-spinning',
    '.loading-mask',
  ]),
});

const POINTER_BLOCKED_RE = /intercept[s]? pointer events|none can receive input|other element would receive the click/iu;
const STALE_NODE_RE = /stale|detached|not connected|ref.{0,25}(?:invalid|not found)|execution context was destroyed/iu;
const TRANSIENT_LOAD_RE = /timeout|timed out|EGO_PAGE_UNRESPONSIVE|LOAD_PENDING/iu;
const VERIFICATION_CODE_RE = /VERIFICATION_REQUIRED|CAPTCHA|SLIDER|LOGIN_REQUIRED|STORE_MISMATCH/iu;

/**
 * Classifies a UI failure into 4 tiers:
 * - 'C': security challenge / login / uncertain late effects -> hard stop & handOff
 * - 'A': auto-healable transient UI issue (overlay, stale locator, loading)
 * - 'B': no-op opener/readiness miss eligible for bounded idempotent re-trigger
 * - 'D': real failure -> stop cleanly with diagnostic
 */
export function classifyUiFailure(err, domState = {}) {
  const code = String(err?.code || '');
  const message = String(err?.message || err || '');
  const combined = `${code} ${message}`;

  if (
    domState.verification ||
    VERIFICATION_CODE_RE.test(combined) ||
    DEFAULT_ACTION_GUARD_CONFIG.securityRe.test(combined)
  ) {
    return { tier: 'C', kind: 'verification', retryable: false, handOff: true };
  }

  if (err?.mayHaveLateEffects || err?.executionStopped === false) {
    return { tier: 'C', kind: 'uncertain-side-effect', retryable: false, handOff: false };
  }

  if (POINTER_BLOCKED_RE.test(combined)) {
    return { tier: 'A', kind: 'overlay-intercept', retryable: true, heal: 'dismiss-overlay' };
  }

  if (STALE_NODE_RE.test(combined)) {
    return { tier: 'A', kind: 'stale-locator', retryable: true, heal: 'requery' };
  }

  if (domState.loading || TRANSIENT_LOAD_RE.test(combined)) {
    return { tier: 'A', kind: 'loading-or-timeout', retryable: true, heal: 'wait-heartbeat' };
  }

  if (domState.noEffect && !domState.isWriteAction) {
    return { tier: 'B', kind: 'idempotent-no-effect', retryable: true, heal: 'retrigger' };
  }

  return { tier: 'D', kind: 'real-failure', retryable: false, heal: 'none' };
}

/**
 * DOM-side read-only snapshot for diagnostics and page identity validation.
 * Pure function suitable for page.evaluate.
 */
export function inspectActionGuardSurfaceInDom({ loadingSelectors, expectedOrigin, expectedPath, cssSelector }) {
  const vis = (el) => {
    if (!el || typeof el.getClientRects !== 'function') return false;
    if (!el.getClientRects().length) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const norm = (s) => String(s || '').replace(/\s+/gu, ' ').trim();
  const securityRe = /滑块验证|拖动[^\r\n]{0,22}滑块|请完成安全验证|请完成身份验证|扫码验证|短信验证码|拖动到最右边|人机验证|安全校验|登录验证/u;

  const url = String(location.href || '');
  const origin = String(location.origin || '');
  const pathname = String(location.pathname || '');
  const originOk = !expectedOrigin || origin === expectedOrigin;
  const pathOk = !expectedPath || pathname === expectedPath;
  const loginRedirect = /login\.taobao\.com|login\.tmall\.com|passport\./iu.test(url);

  const loadingCount = (loadingSelectors || []).reduce((sum, sel) => {
    try {
      return sum + [...document.querySelectorAll(sel)].filter(vis).length;
    } catch {
      return sum;
    }
  }, 0);

  const sliders = [...document.querySelectorAll('.nc_scale,.geetest_slider,.yidun_slider')].filter(vis).length;
  const dialogs = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open]')]
    .filter(vis)
    .map((el) => norm(el.innerText).slice(0, 80));
  const verification = sliders > 0 || dialogs.some((t) => securityRe.test(t));

  const iframes = [...document.querySelectorAll('iframe')]
    .filter(vis)
    .map((f) => ({ id: f.id || '', src: String(f.src || '').slice(0, 120) }))
    .slice(0, 8);

  const visibleButtons = [...document.querySelectorAll('button,[role="button"]')]
    .filter(vis)
    .map((b) => norm(b.innerText))
    .filter(Boolean)
    .slice(0, 12);

  let targetMatches = null;
  if (cssSelector) {
    try {
      const nodes = [...document.querySelectorAll(cssSelector)];
      targetMatches = { total: nodes.length, visible: nodes.filter(vis).length };
    } catch {
      targetMatches = { total: -1, visible: -1 };
    }
  }

  return {
    url,
    origin,
    pathname,
    originOk,
    pathOk,
    loginRedirect,
    verification,
    loadingCount,
    dialogs: dialogs.slice(0, 5),
    iframes,
    visibleButtons,
    targetMatches,
  };
}

function stripCssSelector(selector) {
  if (typeof selector !== 'string') return '';
  if (selector.startsWith('loc=css:')) return selector.slice('loc=css:'.length);
  if (selector.startsWith('css:')) return selector.slice('css:'.length);
  return '';
}

/**
 * Collects a read-only structured diagnostic snapshot when a step fails.
 */
export async function collectPageDiagnostic(page, context = {}) {
  const {
    stage = 'unknown',
    reason = 'ACTION_FAILED',
    selector = '',
    expectedOrigin = '',
    expectedPath = '',
    loadingSelectors = DEFAULT_ACTION_GUARD_CONFIG.loadingSelectors,
  } = context;

  const base = {
    stage,
    reason,
    selector,
    at: Date.now(),
  };

  if (!page || typeof page.evaluate !== 'function') {
    return { ...base, surface: null };
  }

  try {
    const surface = await page.evaluate(inspectActionGuardSurfaceInDom, {
      loadingSelectors: [...loadingSelectors],
      expectedOrigin,
      expectedPath,
      cssSelector: stripCssSelector(selector),
    });
    return { ...base, surface };
  } catch (diagErr) {
    return { ...base, surfaceError: String(diagErr?.message || diagErr) };
  }
}

function normalizeCheckResult(raw) {
  if (raw && typeof raw === 'object' && typeof raw.status === 'string') {
    return raw;
  }
  if (raw) return { status: 'ready', value: raw };
  return { status: 'absent' };
}

const defaultPause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * State-driven readiness engine:
 * - Immediate check at 0ms, fast follow-up at initialFastMs (250ms), then every intervalMs (1500ms).
 * - Passes immediately as soon as checkFn returns ready/truthy.
 * - Distinguishes { status: 'loading' } (patient up to maxWaitMs, default 12s) from
 *   { status: 'absent' } (early-stops after stallLimit consecutive checks, default 3).
 * - Never performs writes; optional overlay dismissal only when explicitly enabled.
 */
export async function waitUntilReady(page, checkFn, options = {}) {
  const {
    initialFastMs = DEFAULT_ACTION_GUARD_CONFIG.initialFastMs,
    intervalMs = DEFAULT_ACTION_GUARD_CONFIG.intervalMs,
    stallLimit = DEFAULT_ACTION_GUARD_CONFIG.stallLimit,
    maxWaitMs = DEFAULT_ACTION_GUARD_CONFIG.maxWaitMs,
    reason = 'UI_NOT_READY',
    stage = 'waitUntilReady',
    guard,
    handOff,
    report = () => {},
    dismissOverlaysOnHeartbeat = false,
    includePreviewPanel = false,
    expectedOrigin = '',
    expectedPath = '',
    selector = '',
    clock = Date.now,
    pause = defaultPause,
  } = options;

  const startAt = clock();
  let attempts = 0;
  let stagnantCount = 0;
  let lastStatus = 'init';
  let lastDetail = '';

  while (true) {
    if (attempts > 0) {
      const elapsed = clock() - startAt;
      if (elapsed >= maxWaitMs) break;
      const desiredDelay = attempts === 1 ? initialFastMs : intervalMs;
      const waitMs = Math.max(0, Math.min(desiredDelay, maxWaitMs - elapsed));
      if (waitMs > 0) await pause(waitMs);
    }

    if (typeof guard === 'function') await guard();
    attempts++;

    try {
      const result = normalizeCheckResult(await checkFn({ attempt: attempts, elapsedMs: clock() - startAt }));
      lastStatus = result.status;
      lastDetail = result.detail || result.reason || '';

      if (result.status === 'ready') {
        report({
          phase: 'guard-ready',
          stage,
          reason,
          attempts,
          ms: clock() - startAt,
        });
        return result.value;
      }

      if (result.status === 'verification') {
        if (typeof handOff === 'function') await handOff();
        throw Object.assign(Error('VERIFICATION_REQUIRED'), { code: 'VERIFICATION_REQUIRED', handedOff: true });
      }

      if (result.status === 'loading') {
        // Genuinely progressing: reset stagnation counter, allow up to maxWaitMs.
        stagnantCount = 0;
      } else {
        // 'absent' or stagnant state.
        if (dismissOverlaysOnHeartbeat && page && typeof page.evaluate === 'function') {
          const cleared = await dismissRoutineOverlays(page, {
            includePreviewPanel,
            handOff,
            report,
          });
          if (cleared.count > 0) {
            stagnantCount = 0;
            continue;
          }
        }
        stagnantCount++;
        if (stagnantCount >= stallLimit) {
          break;
        }
      }
    } catch (err) {
      const verdict = classifyUiFailure(err, { loading: lastStatus === 'loading' });
      if (verdict.tier === 'C') {
        if (verdict.handOff && !err?.handedOff && typeof handOff === 'function') await handOff();
        throw err;
      }
      if (verdict.tier === 'A') {
        if (verdict.heal === 'dismiss-overlay' && dismissOverlaysOnHeartbeat && page) {
          await dismissRoutineOverlays(page, { includePreviewPanel, handOff, report });
        }
        lastStatus = 'transient-error';
        lastDetail = String(err?.code || err?.message || err);
        stagnantCount++;
        if (stagnantCount >= stallLimit) break;
        continue;
      }
      throw err;
    }
  }

  const elapsedMs = clock() - startAt;
  const diagnostic = await collectPageDiagnostic(page, {
    stage,
    reason,
    selector,
    expectedOrigin,
    expectedPath,
  });
  report({
    phase: 'guard-failed',
    stage,
    reason,
    attempts,
    ms: elapsedMs,
    lastStatus,
    lastDetail,
    stagnantCount,
    diagnostic,
  });
  throw Object.assign(Error(reason), {
    code: reason,
    stage,
    attempts,
    elapsedMs,
    lastStatus,
    diagnostic,
  });
}

async function scrollCssSelectorIntoView(page, selector) {
  const css = stripCssSelector(selector);
  if (!css || !page || typeof page.evaluate !== 'function') return;
  await page
    .evaluate((s) => {
      const el = document.querySelector(s);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    }, css)
    .catch(() => {});
}

/**
 * Dual-confirmation safe click:
 * - Supports primary selector + ordered safe fallback selectors.
 * - Scrolls into view before clicking.
 * - Auto-heals Tier A routine overlay interception once via dismissRoutineOverlays.
 * - Optional post-click readback verification (verifyAfter).
 * - Bounded Tier B re-trigger ONLY when !isWriteAction.
 */
export async function safeClick(page, selectors, options = {}) {
  const list = Array.isArray(selectors) ? selectors.filter(Boolean) : [selectors].filter(Boolean);
  if (!list.length) throw Object.assign(Error('SAFE_CLICK_SELECTOR_REQUIRED'), { code: 'SAFE_CLICK_SELECTOR_REQUIRED' });

  const {
    label = '点击目标元素',
    timeout = DEFAULT_ACTION_GUARD_CONFIG.defaultActionTimeoutMs,
    stage = 'safeClick',
    reason = 'SAFE_CLICK_FAILED',
    isWriteAction = false,
    maxRetriggers = isWriteAction ? 0 : DEFAULT_ACTION_GUARD_CONFIG.maxRetriggers,
    includePreviewPanel = true,
    verifyAfter,
    verifyOptions = {},
    guard,
    handOff,
    report = () => {},
    clock = Date.now,
    pause = defaultPause,
  } = options;

  const totalTriggers = 1 + (isWriteAction ? 0 : Math.max(0, maxRetriggers));
  let lastErr = null;
  let usedSelector = list[0];

  for (let trigger = 0; trigger < totalTriggers; trigger++) {
    if (typeof guard === 'function') await guard();

    let clicked = false;
    for (const sel of list) {
      usedSelector = sel;
      await scrollCssSelectorIntoView(page, sel);
      try {
        await page.click(sel, { label, timeout });
        clicked = true;
        break;
      } catch (err) {
        lastErr = err;
        const verdict = classifyUiFailure(err, { isWriteAction });
        if (verdict.tier === 'C') {
          if (verdict.handOff && typeof handOff === 'function') await handOff();
          throw err;
        }
        if (verdict.tier === 'A' && verdict.heal === 'dismiss-overlay') {
          const cleared = await dismissRoutineOverlays(page, {
            includePreviewPanel,
            handOff,
            report,
          });
          if (cleared.count > 0) {
            await scrollCssSelectorIntoView(page, sel);
            await page.click(sel, { label, timeout });
            clicked = true;
            break;
          }
        }
        // If there is a next fallback selector and this failure is not fatal, try next.
        if (sel !== list[list.length - 1] && verdict.tier !== 'C') {
          continue;
        }
        if (!isWriteAction && verdict.tier === 'A' && trigger + 1 < totalTriggers) {
          break;
        }
        const diagnostic = await collectPageDiagnostic(page, { stage, reason, selector: sel });
        report({ phase: 'safe-click-failed', stage, reason, selector: sel, trigger: trigger + 1, diagnostic });
        if (err && typeof err === 'object') err.diagnostic = diagnostic;
        throw err;
      }
    }

    if (!clicked) continue;

    if (typeof verifyAfter !== 'function') {
      return { ok: true, selector: usedSelector, attempts: trigger + 1 };
    }

    try {
      const value = await waitUntilReady(page, verifyAfter, {
        stage,
        reason,
        selector: usedSelector,
        guard,
        handOff,
        report,
        clock,
        pause,
        ...verifyOptions,
      });
      return { ok: true, selector: usedSelector, attempts: trigger + 1, value };
    } catch (verifyErr) {
      lastErr = verifyErr;
      const verdict = classifyUiFailure(verifyErr, { noEffect: true, isWriteAction });
      if (verdict.tier === 'C' || isWriteAction || trigger + 1 >= totalTriggers) {
        throw verifyErr;
      }
      report({
        phase: 'safe-click-retrigger',
        stage,
        selector: usedSelector,
        trigger: trigger + 1,
        reason: String(verifyErr?.code || verifyErr?.message || verifyErr),
      });
    }
  }

  throw lastErr || Object.assign(Error(reason), { code: reason });
}

/**
 * Dual-confirmation safe fill for form inputs:
 * - Scrolls input into view, fills value, optionally presses Tab/Enter.
 * - Reads back actual value to prevent silent false-success.
 * - Auto-heals Tier A routine overlay interception once.
 */
export async function safeFill(page, selector, value, options = {}) {
  const {
    pressKey = 'Tab',
    stage = 'safeFill',
    reason = 'SAFE_FILL_READBACK_MISMATCH',
    includePreviewPanel = true,
    readBack,
    guard,
    handOff,
    report = () => {},
    clock = Date.now,
    pause = defaultPause,
    maxRetries = 1,
  } = options;

  const expected = String(value);
  const css = stripCssSelector(selector);
  const defaultReadBack = async () => {
    if (!css || typeof page.evaluate !== 'function') return { status: 'ready', value: expected };
    const actual = await page.evaluate((s) => document.querySelector(s)?.value, css);
    return actual === expected ? { status: 'ready', value: actual } : { status: 'absent', detail: `actual=${actual}` };
  };
  const checker = typeof readBack === 'function' ? readBack : defaultReadBack;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (typeof guard === 'function') await guard();
    await scrollCssSelectorIntoView(page, selector);
    try {
      await page.fill(selector, expected);
      if (pressKey) await page.press(selector, pressKey);
    } catch (err) {
      const verdict = classifyUiFailure(err, {});
      if (verdict.tier === 'C') {
        if (verdict.handOff && !err?.handedOff && typeof handOff === 'function') await handOff();
        throw err;
      }
      if (verdict.tier === 'A' && verdict.heal === 'dismiss-overlay' && attempt < maxRetries) {
        const cleared = await dismissRoutineOverlays(page, { includePreviewPanel, handOff, report });
        if (cleared.count > 0) continue;
      }
      throw err;
    }

    try {
      const confirmed = await waitUntilReady(page, checker, {
        stage,
        reason,
        selector,
        initialFastMs: 120,
        intervalMs: 400,
        stallLimit: 3,
        maxWaitMs: 3200,
        guard,
        handOff,
        report,
        clock,
        pause,
      });
      return { ok: true, value: confirmed, attempts: attempt + 1 };
    } catch (err) {
      if (attempt >= maxRetries) throw err;
    }
  }
}
