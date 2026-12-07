// Shared routine-overlay guard for Qianniu/Tmall automation scripts.
// Safely dismisses non-security promotional/guide/notice popups when present,
// returns immediately with near-zero overhead when absent, never touches
// script-owned business dialogs, and always halts on verification challenges.

const DISMISS_MARKER = 'data-qnv3-popup-dismiss';

export const SECURITY_CHALLENGE_RE = /滑块验证|拖动[^\r\n]{0,22}滑块|请完成安全验证|请完成身份验证|扫码验证|短信验证码|拖动到最右边|人机验证|安全校验|登录验证/u;
export const BUSINESS_DIALOG_RE = /新建文件夹|编辑文件夹|上传图片|选择图片|图片空间|搜索图片名称|尺码表|尺码模板|质检|证书|选择类目|发布商品|立即上架|保存草稿|放入仓库|确认删除|是否删除|清空全部|提交宝贝/u;
export const ACK_BUTTON_RE = /^(我知道了|知道了|跳过|暂不需要|以后再说|不再提示|关闭提示)$/u;
export const ROUTINE_OVERLAY_HINT_RE = /AI\s*假图预警|支持所有商品测图|智能助手|SKU\s*助手|新手引导|功能引导|功能升级|温馨提示|重要提示|系统公告|活动|体验|测图|我知道了|知道了/u;

/**
 * DOM-side scanner passed to page.evaluate. Pure function (no external closures).
 */
export function scanRoutineOverlayInDom({ marker, includePreviewPanel }) {
  const vis = (el) => {
    if (!el || typeof el.getClientRects !== 'function') return false;
    if (!el.getClientRects().length) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const norm = (s) => String(s || '').replace(/\s+/gu, ' ').trim();
  const isSafeLink = (el) => {
    if (el.tagName !== 'A') return true;
    const href = (el.getAttribute('href') || '').trim();
    return !href || href === '#' || /^javascript:/iu.test(href);
  };

  const securityRe = /滑块验证|拖动[^\r\n]{0,22}滑块|请完成安全验证|请完成身份验证|扫码验证|短信验证码|拖动到最右边|人机验证|安全校验|登录验证/u;
  const businessRe = /新建文件夹|编辑文件夹|上传图片|选择图片|图片空间|搜索图片名称|尺码表|尺码模板|质检|证书|选择类目|发布商品|立即上架|保存草稿|放入仓库|确认删除|是否删除|清空全部|提交宝贝/u;
  const ackRe = /^(我知道了|知道了|跳过|暂不需要|以后再说|不再提示|关闭提示)$/u;
  const routineHintRe = /AI\s*假图预警|支持所有商品测图|智能助手|SKU\s*助手|新手引导|功能引导|功能升级|温馨提示|重要提示|系统公告|活动|体验|测图|我知道了|知道了/u;

  // Clear stale markers first.
  document.querySelectorAll(`[${marker}]`).forEach((el) => el.removeAttribute(marker));

  // 1. Hard stop on any visible security / CAPTCHA / verification challenge.
  const sliders = [...document.querySelectorAll('.nc_scale,.geetest_slider,.yidun_slider')].filter(vis);
  if (sliders.length > 0) return { status: 'verification', reason: 'slider-visible' };
  const modals = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open]')].filter(vis);
  for (const m of modals) {
    if (securityRe.test(norm(m.innerText))) {
      return { status: 'verification', reason: 'dialog-challenge' };
    }
  }

  // 2. Optional: collapse right-side floating SKU preview drawer when requested.
  if (includePreviewPanel) {
    const panel = document.querySelector('.sku-preview-drag-wrapper .preview-pannel.show');
    if (vis(panel)) {
      const closes = [...panel.querySelectorAll('.header > i.next-icon')].filter(vis);
      if (closes.length === 1) {
        closes[0].setAttribute(marker, '1');
        return {
          status: 'dismiss',
          kind: 'preview-panel',
          label: '收起右侧SKU预览浮窗',
          text: norm(panel.innerText).slice(0, 80),
        };
      }
    }
  }

  // 3. Collect visible overlay/guide/dialog containers, skipping business dialogs.
  const containerSelector = [
    '[role="alertdialog"]',
    '[role="dialog"]',
    '[aria-modal="true"]',
    'dialog[open]',
    '.next-dialog',
    '.next-dialog-quick',
    '[class*="guide" i]',
    '[class*="assistant" i]',
    '[class*="popover" i]',
    '[class*="tooltip" i]',
    '[class*="banner" i]',
  ].join(',');
  const containers = [...document.querySelectorAll(containerSelector)].filter((el) => {
    if (!vis(el)) return false;
    const txt = norm(el.innerText);
    if (securityRe.test(txt)) return false;
    if (businessRe.test(txt)) return false;
    return true;
  });

  if (!containers.length) return { status: 'none' };

  const effectiveZIndex = (el) => {
    let cur = el;
    while (cur) {
      const z = getComputedStyle(cur).zIndex;
      if (z && z !== 'auto') {
        const n = Number(z);
        if (Number.isFinite(n)) return n;
      }
      cur = cur.parentElement;
    }
    return 0;
  };
  const isExposed = (el) => {
    if (typeof document.elementFromPoint !== 'function') return true;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && (hit === el || el.contains(hit) || hit.contains(el));
  };

  // Topmost visible overlay first: higher effective zIndex wins, then later DOM order.
  const orderedContainers = containers
    .map((el, idx) => ({ el, idx, z: effectiveZIndex(el) }))
    .sort((a, b) => (b.z !== a.z ? b.z - a.z : b.idx - a.idx))
    .map((item) => item.el);

  for (const box of orderedContainers) {
    // Priority A: explicit harmless acknowledgement buttons ("我知道了", "知道了", etc.)
    const btns = [...box.querySelectorAll('button, a, [role="button"], span, div')].filter((el) => {
      if (!vis(el) || el.children.length > 1 || !isSafeLink(el) || !isExposed(el)) return false;
      const t = norm(el.innerText);
      if (!ackRe.test(t)) return false;
      // Ensure the closest modal/dialog ancestor is not a business dialog.
      const ownModal = el.closest('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open]');
      if (ownModal && businessRe.test(norm(ownModal.innerText))) return false;
      return true;
    });
    if (btns.length === 1) {
      const btnText = norm(btns[0].innerText);
      btns[0].setAttribute(marker, '1');
      return {
        status: 'dismiss',
        kind: 'ack-button',
        label: `关闭常规提示弹窗(${btnText})`,
        text: norm(box.innerText).slice(0, 80),
      };
    }

    // Priority B: explicit close icon ("×" / aria-label="关闭") inside known routine/alertdialog overlays.
    const isAlert = box.getAttribute('role') === 'alertdialog' || box.classList.contains('next-dialog-quick');
    const txt = norm(box.innerText);
    const cls = String(box.className || '');
    const isRoutine = isAlert || routineHintRe.test(txt) || /guide|assistant|banner/iu.test(cls);
    if (!isRoutine) continue;
    const closes = [...box.querySelectorAll('a[aria-label="关闭"], button[aria-label="关闭"], [role="button"][aria-label="关闭"], .next-dialog-close')].filter((el) => vis(el) && isSafeLink(el) && isExposed(el));
    if (closes.length === 1) {
      closes[0].setAttribute(marker, '1');
      return {
        status: 'dismiss',
        kind: 'close-icon',
        label: '关闭遮挡页面的常规弹窗',
        text: txt.slice(0, 80),
      };
    }
  }

  return { status: 'none' };
}

/**
 * Dismisses recurring non-security overlays on a Qianniu/Tmall page.
 * Returns immediately when no blocking overlay is visible.
 */
export async function dismissRoutineOverlays(page, options = {}) {
  const {
    maxPasses = 3,
    timeoutMs = 1500,
    includePreviewPanel = false,
    handOff,
    report,
  } = options;
  const dismissed = [];

  for (let pass = 0; pass < maxPasses; pass++) {
    const scan = await page.evaluate(scanRoutineOverlayInDom, {
      marker: DISMISS_MARKER,
      includePreviewPanel,
    });
    if (!scan || scan.status === 'none') break;
    if (scan.status === 'verification') {
      if (typeof handOff === 'function') await handOff();
      throw Error('VERIFICATION_REQUIRED');
    }
    if (scan.status === 'dismiss') {
      const selector = `loc=css:[${DISMISS_MARKER}="1"]`;
      try {
        await page.click(selector, {
          label: scan.label || '关闭常规弹窗',
          timeout: Math.max(timeoutMs, 1500),
        });
      } catch {
        // If overlay disappeared between scan and click, stop or re-scan cleanly.
        break;
      }
      await page
        .waitForFunction(
          (m) => {
            const el = document.querySelector(`[${m}="1"]`);
            if (!el) return true;
            return !el.getClientRects().length || getComputedStyle(el).visibility === 'hidden';
          },
          DISMISS_MARKER,
          { timeout: timeoutMs }
        )
        .catch(() => {});

      const entry = {
        stage: 'routineOverlayDismissed',
        pass: pass + 1,
        kind: scan.kind,
        label: scan.label,
        text: scan.text,
      };
      dismissed.push(entry);
      if (typeof report === 'function') {
        report(entry);
      } else {
        console.log(JSON.stringify(entry));
      }
    }
  }

  return { dismissed, count: dismissed.length };
}

const POINTER_BLOCKED_RE = /intercepts pointer events|none can receive input|other element would receive the click/iu;

/**
 * Clicks a target normally; if a routine overlay pops up mid-step and blocks
 * pointer events, dismisses the routine overlay once and retries the click.
 */
export async function clickThroughRoutineOverlays(page, selector, clickOptions = {}, guardOptions = {}) {
  try {
    return await page.click(selector, clickOptions);
  } catch (err) {
    const msg = String(err?.message || err || '');
    if (!POINTER_BLOCKED_RE.test(msg)) throw err;
    const cleared = await dismissRoutineOverlays(page, {
      includePreviewPanel: true,
      ...guardOptions,
    });
    if (!cleared.count) throw err;
    return await page.click(selector, clickOptions);
  }
}

