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
import type { ProviderGoalPresentation } from "@t3tools/client-runtime/state/thread-execution";
import { useGT } from "gt-react";

import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import type { ThreadNowItem } from "./ThreadNow";

// Keep T3's original title for the timeline when there is no composer.
export function composerGoalInfo(presentation: ProviderGoalPresentation): {
  presentation: ProviderGoalPresentation;
  description?: undefined;
} {
  return { presentation, description: undefined };
}

type Goal = ThreadNowItem & { readonly presentation?: ProviderGoalPresentation };

export function ComposerGoal({ goal }: { goal: Goal | null }) {
  const gt = useGT();
  if (!goal?.presentation) return null;
  const { title, objective, usage } = goal.presentation;
  return (
    <div data-activity="frame" data-composer-goal="" className="min-w-0">
      <div data-activity="summary">
        <Popover>
          <PopoverTrigger data-activity="main" openOnHover>
            {goal.icon}
            <span className="truncate">{title}</span>
          </PopoverTrigger>
          <PopoverPopup side="top" width="md" padding="compact" aria-label={gt`Goal objective`}>
            <p className="whitespace-pre-wrap wrap-anywhere text-sm">{objective}</p>
            {usage ? <p className="mt-2 text-xs text-muted-foreground">{usage}</p> : null}
          </PopoverPopup>
        </Popover>
        {goal.actions ? <span data-activity="controls">{goal.actions}</span> : null}
      </div>
    </div>
  );
}
