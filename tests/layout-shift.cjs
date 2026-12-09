const assert = require("node:assert/strict");

// 操作の前後で、指定した要素の位置と大きさが変わらないことを確かめる。
// 「選ぶと案内が出て、押そうとしたボタンが動く」ような押し出しを防ぐためのテスト用の道具。
// 開くときの動き（アニメーション）が終わってから測る。終わりのない動き（読み込み中の回転など）は待たない。
async function settle(page) {
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime))
    .map((animation) => animation.finished.catch(() => {}))));
}

async function rects(page, selectors) {
  await settle(page);
  return page.evaluate((list) => list.map((selector) => {
    const element = document.querySelector(selector);
    if (!element) return null;
    const box = element.getBoundingClientRect();
    return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
  }), selectors);
}

// keys に ["x", "y"] を渡すと、位置だけを比べる（下へ伸びるのは構わない要素に使う）。
async function assertStable(page, selectors, action, message, { keys = ["x", "y", "width", "height"] } = {}) {
  const before = await rects(page, selectors);
  selectors.forEach((selector, index) => assert(before[index], `${message}: ${selector} が見つかりません`));
  await action();
  await page.waitForTimeout(50);
  const after = await rects(page, selectors);
  selectors.forEach((selector, index) => {
    const pick = (box) => Object.fromEntries(keys.map((key) => [key, box?.[key]]));
    assert.deepEqual(pick(after[index]), pick(before[index]), `${message}: ${selector} の位置・大きさが変わりました`);
  });
}

module.exports = { settle, rects, assertStable };
