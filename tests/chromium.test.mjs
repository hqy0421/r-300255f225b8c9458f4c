import assert from "node:assert/strict";
import { test } from "node:test";
import { openLab, waitFor } from "./chrome.mjs";

test("Chromium renders the workbench, measures real boxes, and spends actual frames", async context => {
  const lab = await openLab();
  let currentPage;
  context.after(async () => {
    await currentPage?.close();
    await lab.close();
  });
  const page = await lab.page();
  currentPage = page;
  assert.match(lab.version.product, /Chrome|Edg/);

  await context.test("width control and ResizeObserver update real element dimensions", async () => {
    await waitFor(() => page.evaluate(() =>
      document.querySelector('[data-read-region="frame"]').lastElementChild.textContent.includes("px")));
    const result = await page.evaluate(async () => {
      const frame = document.querySelector(".survey-frame");
      const before = frame.getBoundingClientRect().width;
      const width = document.querySelector('[data-field="width"]');
      width.value = 785;
      width.dispatchEvent(new Event("input", { bubbles: true }));
      for (let frameId = 0; frameId < 4; frameId += 1) await new Promise(requestAnimationFrame);
      return {
        before,
        after: frame.getBoundingClientRect().width,
        displayed: document.querySelector('[data-read-region="frame"]').lastElementChild.textContent
      };
    });
    assert.equal(result.before, 940);
    assert.equal(result.after, 785);
    assert.match(result.displayed, /783/);
  });

  await context.test("the width protocol runs in real frames and restores the requested start", async () => {
    await page.evaluate(() => document.querySelector('[data-action="run"]').click());
    await waitFor(() => page.evaluate(() => document.querySelector(".trial-progress").textContent.includes("已完成")));
    const result = await page.evaluate(() => ({
      steps: [...document.querySelectorAll(".steps-table tbody tr")].map(row =>
        [...row.cells].map(cell => cell.textContent)),
      restored: document.querySelector(".survey-frame").getBoundingClientRect().width
    }));
    assert.equal(result.steps.length, 7);
    assert.equal(result.steps[0][2], "785 px");
    assert.ok(result.steps.every(step => parseFloat(step[4]) > 0));
    assert.equal(result.restored, 785);
  });

  await context.test("workbench composes a real standalone print document lazily", async () => {
    await page.evaluate(() => document.querySelector('[data-action="proof"]').click());
    await waitFor(() => page.evaluate(() => Boolean(document.querySelector(".paper-document"))));
    const { data } = await page.cdp.send("Page.printToPDF", { preferCSSPageSize: true });
    assert.match(Buffer.from(data, "base64").toString("ascii", 0, 8), /^%PDF-/);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("[data-proof-group]")].map(item =>
      item.dataset.proofGroup)), ["drawing", "side"]);
  });

  await context.test("proof graphic scale stays proportional to the main plot across papers", async () => {
    const measure = () => page.evaluate(() => {
      const plot = document.querySelector('[data-proof-group="drawing"] .plot');
      const verticals = [...plot.querySelectorAll(".plot-grid line")]
        .filter(line => line.x1.baseVal.value === line.x2.baseVal.value);
      const axis = verticals.at(-1).getBoundingClientRect().x - verticals[0].getBoundingClientRect().x;
      const scale = plot.querySelector(".plot-scale");
      const ticks = [...scale.querySelectorAll(".plot-scale-tick")];
      const bar = ticks.at(-1).getBoundingClientRect().x - ticks[0].getBoundingClientRect().x;
      return { ratio: bar / axis, metres: Number(scale.dataset.scaleMetres), label: scale.textContent };
    });
    const first = await measure();
    assert.match(first.label, /图尺/);
    assert.match(first.label, /40 m/);
    assert.ok(Math.abs(first.ratio - first.metres / 140) < 0.005, `A4 scale ratio ${first.ratio}`);
    await page.evaluate(() => {
      const paper = document.querySelector('[data-field="paper"]');
      paper.value = "a5";
      paper.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const second = await measure();
    assert.ok(Math.abs(second.ratio - second.metres / 140) < 0.005, `A5 scale ratio ${second.ratio}`);
  });

  await context.test("zoom recentres the inspected map position within pan limits", async () => {
    const result = await page.evaluate(async () => {
      const host = document.querySelector(".stage-host");
      const projection = host.querySelector(".stage-projection");
      const setRange = (name, value) => {
        const input = document.querySelector(`[data-field="${name}"]`);
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      };
      const fraction = () => {
        const hostBox = host.getBoundingClientRect();
        const frame = projection.getBoundingClientRect();
        return (hostBox.left + host.clientWidth / 2 - frame.left) / frame.width;
      };
      const drift = anchor => {
        const hostBox = host.getBoundingClientRect();
        const frame = projection.getBoundingClientRect();
        return frame.left + anchor * frame.width - (hostBox.left + host.clientWidth / 2);
      };
      setRange("width", 1120);
      host.scrollLeft = host.scrollWidth;
      const anchor = fraction();
      setRange("zoom", 130);
      const zoomIn = drift(anchor);
      const scrolled = host.scrollLeft;
      setRange("zoom", 100);
      const zoomOut = drift(anchor);
      setRange("zoom", 75);
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      return { zoomIn, zoomOut, scrolled, clamped: host.scrollLeft };
    });
    assert.ok(Math.abs(result.zoomIn) < 0.5, `zoom-in drift ${result.zoomIn}`);
    assert.ok(Math.abs(result.zoomOut) < 0.5, `zoom-out drift ${result.zoomOut}`);
    assert.ok(result.scrolled > 0, `panned position ${result.scrolled}`);
    assert.equal(result.clamped, 0);
  });
  assert.deepEqual(page.errors, []);
});
