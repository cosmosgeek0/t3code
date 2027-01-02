/*
 * Composer activity pill adapted from Refurnish, https://github.com/maria-rcks/refurnish
 *
 * MIT License
 *
 * Copyright (c) 2026 T3 Tools Inc.
 * Copyright (c) 2026 maria-rcks
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { observeResize } from "~/lib/observeResize";
import "./ComposerActivityPill.css";

const spin = (element: HTMLElement | null) => turnOnTimer(element, 1450);

/** The pill's working spinner. Shared with the window-wide voice indicator, which draws the same pill. */
export function ActivitySpinner() {
  return (
    <span ref={spin} aria-hidden data-activity="spark">
      {Array.from({ length: 10 }, (_, i) => (
        <i key={i} style={{ transform: `rotate(${i * 36}deg)`, opacity: 0.22 + i * 0.086 }} />
      ))}
    </span>
  );
}

// Measure the natural content, never the animated frame. Its bottom stays pinned to the composer.
export function measurePill(content: HTMLDivElement | null) {
  const frame = content?.parentElement;
  if (!content || !frame) return;
  const stack = frame.closest<HTMLElement>("[data-chat-composer-stack]");
  const measure = () => {
    frame.style.width = content.offsetWidth + "px";
    frame.style.height = content.offsetHeight + "px";
    // The new-thread heading already leaves space for the summary. Move it by just the list height.
    const headline = stack?.querySelector<HTMLElement>("[data-draft-headline]");
    if (headline) {
      const stash = content.querySelector<HTMLElement>("[data-composer-stash-drawer]");
      headline.style.setProperty("--stash-height", (stash?.offsetHeight ?? 0) + "px");
    }
  };
  measure();
  return observeResize(content, measure);
}

const TURN_TICK_MS = 48;
const turning = new Map<HTMLElement, number>();
let turnTimer: number | undefined;

function turn() {
  if (document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const now = performance.now();
  for (const [element, turnMs] of turning) {
    element.style.transform = `rotate(${((now % turnMs) / turnMs) * 360}deg)`;
  }
}

/**
 * Turns a spinner that stays up while an agent works. An endless CSS animation, even a stepped one,
 * wakes the compositor on every display refresh. One shared timer wakes it about 20 times a second.
 */
function turnOnTimer(element: HTMLElement | null, turnMs: number) {
  if (element === null) return;
  turning.set(element, turnMs);
  turnTimer ??= window.setInterval(turn, TURN_TICK_MS);
  return () => {
    turning.delete(element);
    if (turning.size > 0) return;
    window.clearInterval(turnTimer);
    turnTimer = undefined;
  };
}
