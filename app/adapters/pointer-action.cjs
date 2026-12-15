'use strict';
const { setTimeout: delay } = require('node:timers/promises');

// DOM scrolling does not depend on animation frames, which Chromium throttles
// in background tabs. Never click through an overlay or replay a sent click.
async function scrollTarget(locator, timeout = 10000) {
  await locator.waitFor({ state: 'visible', timeout });
  await locator.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }), undefined, { timeout });
}
async function pointerClick(page, locator, { timeout = 10000, steps = 30, offsetX = 0, offsetY = 0, checkpoint = async () => {}, alreadyScrolled = false } = {}) {
  if (!alreadyScrolled) await scrollTarget(locator, timeout);
  const deadline = Date.now() + timeout;
  do {
    await checkpoint();
    const box = await locator.boundingBox();
    if (box && box.width > 0 && box.height > 0) {
      const dx = Math.max(1, Math.min(box.width - 1, box.width / 2 + offsetX));
      const dy = Math.max(1, Math.min(box.height - 1, box.height / 2 + offsetY));
      const point = { x: box.x + dx, y: box.y + dy };
      // Recheck after the movement: the sidebar or layout may have shifted.
      await page.mouse.move(point.x, point.y, { steps });
      const ready = await locator.evaluate((element, p) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(p.x, p.y);
        return element.isConnected && !element.matches(':disabled, [aria-disabled="true"]') &&
          rect.left <= p.x && p.x < rect.right && rect.top <= p.y && p.y < rect.bottom &&
          !!hit && (hit === element || element.contains(hit));
      }, point, { timeout });
      if (ready) {
        await page.mouse.click(point.x, point.y);
        return { ...point, box };
      }
    }
    await delay(100);
  } while (Date.now() < deadline);
  throw Object.assign(new Error('Cible masquée, désactivée ou déplacée : aucun clic envoyé.'), { code: 'TARGET_NOT_REACHABLE' });
}
module.exports = { scrollTarget, pointerClick };
