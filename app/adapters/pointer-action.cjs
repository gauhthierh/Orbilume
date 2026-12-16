'use strict';
const { setTimeout: delay } = require('node:timers/promises');

// DOM scrolling does not depend on animation frames, which Chromium throttles
// in background tabs. Never click through an overlay or replay a sent click.
async function scrollTarget(locator, timeout = 10000) {
  await locator.waitFor({ state: 'visible', timeout });
  await locator.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }), undefined, { timeout });
}
async function pointerClick(page, locator, { timeout = 10000, steps = 30, offsetX = 0, offsetY = 0, checkpoint = async () => {}, alreadyScrolled = false, verify, alternativePoints = false, activateInBackground = false } = {}) {
  if (!alreadyScrolled) await scrollTarget(locator, timeout);
  const deadline = Date.now() + timeout;
  do {
    await checkpoint();
    const box = await locator.boundingBox();
    if (box && box.width > 0 && box.height > 0) {
      const dx = Math.max(1, Math.min(box.width - 1, box.width / 2 + offsetX));
      const dy = Math.max(1, Math.min(box.height - 1, box.height / 2 + offsetY));
      let point = { x: box.x + dx, y: box.y + dy };
      if (alternativePoints) {
        point = await locator.evaluate((element, preferred) => {
          const target = element.getBoundingClientRect();
          let left = Math.max(0, target.left), right = Math.min(innerWidth, target.right);
          let top = Math.max(0, target.top), bottom = Math.min(innerHeight, target.bottom);
          for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            const style = getComputedStyle(parent);
            const rect = parent.getBoundingClientRect();
            if (style.overflowX !== 'visible') {
              left = Math.max(left, rect.left + parent.clientLeft);
              right = Math.min(right, rect.left + parent.clientLeft + parent.clientWidth);
            }
            if (style.overflowY !== 'visible') {
              top = Math.max(top, rect.top + parent.clientTop);
              bottom = Math.min(bottom, rect.top + parent.clientTop + parent.clientHeight);
            }
          }
          const fractions = [0.5, 0.2, 0.8];
          const candidates = left < right && top < bottom ? [preferred, ...fractions.flatMap(x => fractions.map(y => ({
            x: left + (right - left) * x, y: top + (bottom - top) * y
          })))] : [preferred];
          return candidates.find(candidate => element.contains(document.elementFromPoint(candidate.x, candidate.y)));
        }, point, { timeout }) || point;
      }
      // Recheck after the movement: the sidebar or layout may have shifted.
      await page.mouse.move(point.x, point.y, { steps });
      await verify?.();
      const delivery = await locator.evaluate((element, { point: p, activateInBackground }) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(p.x, p.y);
        const reachable = element.isConnected && !element.matches(':disabled') && !element.closest('[aria-disabled="true"],[inert]') &&
          rect.left <= p.x && p.x < rect.right && rect.top <= p.y && p.y < rect.bottom &&
          !!hit && (hit === element || element.contains(hit));
        if (!reachable) return false;
        if (activateInBackground && document.visibilityState === 'hidden') {
          element.click();
          return 'activated';
        }
        return true;
      }, { point, activateInBackground }, { timeout });
      if (delivery) {
        if (delivery !== 'activated') await page.mouse.click(point.x, point.y);
        return { ...point, box };
      }
    }
    await delay(100);
  } while (Date.now() < deadline);
  throw Object.assign(new Error('Cible masquée, désactivée ou déplacée : aucun clic envoyé.'), { code: 'TARGET_NOT_REACHABLE' });
}
module.exports = { scrollTarget, pointerClick };
