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
import { toServerClock } from "@t3tools/client-runtime/clock";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import {
  promptTitle,
  waitingOnSubagentsLabel,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import { turnChanges } from "@t3tools/client-runtime/state/thread-repositories";
import { deriveThreadSubagentsOverview } from "@t3tools/client-runtime/state/thread-subagents";
import { isCompleteTurnItemRow } from "@t3tools/client-runtime/state/threads";
import { turnItemIsWorkspacePreparation } from "@t3tools/client-runtime/state/turn-item-presentation";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import type { EnvironmentId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import {
  ArrowDownIcon,
  BotIcon,
  CheckIcon,
  CircleAlertIcon,
  FileDiffIcon,
  TerminalIcon,
  ActivityIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { deriveTimelineEntriesFromVisibleTurnItems } from "~/session-logic";
import { ComposerGoal, type Goal } from "./ComposerGoal";
import { turnDetail } from "./turnDetailAnnouncement";
import { tickTextContent } from "~/lib/tickTextContent";
import { useHiddenThreadKeys, useQuietThreadVisibleTurnItems } from "~/state/entities";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { ThreadNow, type ThreadNowItem } from "./ThreadNow";
import { AgentElapsed } from "./AgentElapsed";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { toSubagentElapsedInput } from "./threadSubagentsPanel.logic";
import { ActivitySpinner, measurePill } from "./ComposerActivityPillParts";
import "./ComposerActivityPill.css";

export interface ComposerActivity {
  environmentId: EnvironmentId;
  agents: Parameters<typeof deriveThreadSubagentsOverview>[0] | null;
  runId: RunId | null;
  work: ThreadNowItem | null;
  attention: ThreadNowItem | null;
  startup: string | null;
  working: boolean;
  compacting: boolean;
  startedAt: string | null;
  goal: Goal | null;
  /** The pill reads the rows itself, so a tool update renders the pill and not the chat screen. */
  threadRef: ScopedThreadRef | null;
  workspaceRoot: string | undefined;
  checkpoints: readonly ThreadCheckpointSummary[];
  onAgents: () => void;
  onChanges: (() => void) | undefined;
  scroll: { summary: string | null; onClick: () => void } | null;
}

// Keyed by turn and label so a new tool burst always starts quietly.
function SustainedStep({ step, fallback }: { step: string; fallback: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish only steps that outlast the dwell time
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(true), 1500);
    return () => window.clearTimeout(timer);
  }, []);
  return ready ? <span data-activity="step">{step}</span> : fallback;
}

function ActivityTime({ start, environmentId }: { start: number; environmentId: EnvironmentId }) {
  const m = useMessages();
  return (
    <span
      data-activity="elapsed"
      className="truncate text-muted-foreground tabular-nums"
      ref={tickTextContent((now) => {
        const duration = Math.max(
          0,
          Math.floor((toServerClock(environmentId, now) - start) / 1000),
        );
        return duration === 0 ? "0s" : formatDuration(duration * 1000, m);
      }, true)}
    />
  );
}

function Diff({ totals }: { totals: ReturnType<typeof turnChanges>["totals"] }) {
  return (
    <span className="flex shrink-0 gap-1 tabular-nums" dir="ltr">
      <span className="text-success">+{totals.additions}</span>
      <span className="text-destructive">−{totals.deletions}</span>
    </span>
  );
}

export function composerFooter(mounted: boolean) {
  return mounted ? { attention: null, work: null, goal: null } : {};
}

export function ComposerActivityPill(activity: ComposerActivity) {
  const turnItems = useQuietThreadVisibleTurnItems(activity.threadRef);
  const gt = useGT();
  const m = useMessages();
  const hidden = useHiddenThreadKeys();
  const source = activity.agents;
  const runId = activity.runId;
  const agents = source
    ? deriveThreadSubagentsOverview({
        ...source,
        resolve: m,
        isThreadHidden: (threadId) =>
          hidden.has(threadKey({ environmentId: activity.environmentId, threadId })),
      }).rows.filter(
        (row) =>
          row.active ||
          (row.subagent &&
            (runId != null || source.projection?.runs.length === 0) &&
            row.subagent.runId === runId),
      )
    : [];
  const { attention, work, goal } = activity;
  const status = attention ?? work;
  const runningAgents = agents.filter((row) => row.active).length;
  // What the thread itself is doing, apart from a request that waits on you.
  const busy = activity.working || activity.compacting || runningAgents > 0 || !!status;
  const scroll = activity.scroll;
  const checkpoint = activity.checkpoints.findLast(
    (entry) => entry.runId === runId && entry.status !== "stale",
  );
  const changes = checkpoint ? turnChanges(checkpoint) : null;
  const totals = changes?.totals.count ? changes.totals : null;
  const current =
    activity.working && runId
      ? turnItems.findLast(({ item }) => item.runId === runId && item.status === "running")
      : null;
  const command =
    current?.item.type === "command_execution" &&
    !turnItemIsWorkspacePreparation(current.item) &&
    !activity.compacting
      ? commandDisplayText(current.item.input)
      : null;
  const task = activity.compacting
    ? gt`Compacting context`
    : command
      ? gt`Working`
      : current?.item.type === "subagent"
        ? null
        : current?.item.type === "reasoning"
          ? gt`Thinking`
          : current?.item.type === "assistant_message"
            ? gt`Writing`
            : current && isCompleteTurnItemRow(current)
              ? turnDetail(
                  deriveTimelineEntriesFromVisibleTurnItems({
                    visibleTurnItems: [current],
                    optimisticMessages: [],
                    resolve: m,
                  }),
                  activity.workspaceRoot,
                  null,
                  !!activity.workspaceRoot?.includes("\\"),
                  m,
                ).activity
              : null;
  const step =
    activity.working && !command && !activity.compacting && !attention
      ? (task ?? (current ? null : activity.startup))
      : null;
  const taskList = activity.working
    ? turnItems.findLast(({ item }) => item.runId === runId && item.type === "todo_list")
    : undefined;
  const tasksLabel =
    taskList?.item.type === "todo_list" && isCompleteTurnItemRow(taskList)
      ? taskList.item.steps.find((entry) => entry.status === "running")?.text
      : null;
  const key = attention?.id ?? runId ?? work?.id ?? "active";
  const [toggle, setToggle] = useState<{ key: string; open: boolean } | null>(null);
  const [hovered, setHovered] = useState(false);
  const detail = !!(goal || step || tasksLabel || status || command || agents.length || totals);
  const pinned = toggle?.key === key ? toggle.open : !!attention;
  const open = detail && (pinned || (hovered && !!goal));
  const frameRef = useRef<HTMLDivElement>(null);
  const closesOnOutsidePress = open && !attention;
  const closeOnOutsidePress = useEffectEvent((event: PointerEvent) => {
    const target = event.target;
    if (!(target instanceof Element) || frameRef.current?.contains(target)) return;
    // Its own menus and tooltips render in portals.
    if (target.closest("[data-base-ui-portal]")) return;
    setHovered(false);
    setToggle({ key, open: false });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for presses outside the open panel
  useEffect(() => {
    const ownerDocument = frameRef.current?.ownerDocument;
    if (!closesOnOutsidePress || !ownerDocument) return;
    ownerDocument.addEventListener("pointerdown", closeOnOutsidePress, true);
    return () => ownerDocument.removeEventListener("pointerdown", closeOnOutsidePress, true);
  }, [closesOnOutsidePress]);
  if (!busy && !goal) return null;
  const started = activity.startedAt ? Date.parse(activity.startedAt) : null;
  const fallback =
    runningAgents > 0 && !current ? waitingOnSubagentsLabel(runningAgents, m) : gt`Working`;
  const fileLabel =
    totals?.count === 1 ? gt`1 file changed` : gt`${{ count: totals?.count ?? 0 }} files changed`;
  const label = busy
    ? (status?.title ?? (activity.compacting ? task : fallback))
    : goal?.presentation?.title;
  const elapsed =
    (activity.working || activity.compacting) && started !== null && Number.isFinite(started) ? (
      <ActivityTime start={started} environmentId={activity.environmentId} />
    ) : null;
  const listedAgents = agents;
  const activityRows = (
    <>
      <ComposerGoal goal={goal} />
      <ThreadNow attention={attention} work={work} goal={null} />
      {tasksLabel && (
        <div data-activity="command">
          <ActivityIcon aria-hidden />
          <span className="truncate">{tasksLabel}</span>
        </div>
      )}
      {step && step !== tasksLabel && (
        <div data-activity="command">
          <ActivityIcon aria-hidden />
          <span className="truncate">{step}</span>
        </div>
      )}
      {command && (
        <div data-activity="command">
          <TerminalIcon aria-hidden />
          <SharedTooltipTrigger
            render={
              <code dir="ltr" className="truncate">
                {command}
              </code>
            }
            label={
              <code className="line-clamp-6 whitespace-pre-wrap wrap-anywhere">{command}</code>
            }
          />
        </div>
      )}
      {totals && (
        <button
          type="button"
          data-activity="row"
          disabled={!activity.onChanges}
          onClick={activity.onChanges}
        >
          <FileDiffIcon />
          <span className="truncate">
            {totals.count === 1 ? (changes?.rootFiles[0]?.path ?? fileLabel) : fileLabel}
          </span>
          <span className="ms-auto">
            <Diff totals={totals} />
          </span>
        </button>
      )}
      {listedAgents.slice(0, listedAgents.length > 4 ? 3 : 4).map((row) => {
        const agent = row.subagent;
        const title = formatSubagentDisplayTitle(
          row.workflowGroup?.workflow.workflowName ||
            row.childShell?.title?.trim() ||
            agent?.title?.trim() ||
            (agent?.prompt.trim() && promptTitle(agent.prompt)) ||
            gt`Subagent`,
        );
        return (
          <button key={row.key} type="button" data-activity="row" onClick={activity.onAgents}>
            {agent?.driver ? (
              <ProviderInstanceIcon
                driverKind={agent.driver}
                displayName={agent.driver}
                showBadge={false}
                size="compact"
              />
            ) : (
              <BotIcon />
            )}
            <span className="truncate">{title}</span>
            <span className="ms-auto shrink-0 text-2xs text-muted-foreground">
              <AgentElapsed
                environmentId={activity.environmentId}
                agent={toSubagentElapsedInput(row)}
              />
            </span>
            {row.active ? (
              <Spinner size="xs" />
            ) : row.status === "completed" ? (
              <CheckIcon />
            ) : (
              <CircleAlertIcon aria-label={row.status} />
            )}
          </button>
        );
      })}
      {listedAgents.length > 4 && (
        <button
          type="button"
          data-activity="row"
          className="text-muted-foreground"
          onClick={activity.onAgents}
        >
          {gt`View all ${{ count: agents.length }} agents`}
        </button>
      )}
    </>
  );
  const scrollTitle = [gt`Scroll to end`, scroll?.summary].filter(Boolean).join(" · ");
  return (
    <div data-activity="anchor" data-composer-status="" data-reserve-space="">
      <div
        ref={frameRef}
        data-activity="frame"
        data-expanded={open}
        onPointerEnter={(event) => {
          if (goal && event.pointerType === "mouse") setHovered(true);
        }}
        onPointerLeave={() => setHovered(false)}
      >
        <div
          ref={measurePill}
          data-activity="inner"
          style={{
            width: !open
              ? "max-content"
              : status || goal
                ? "min(460px,100cqi)"
                : command
                  ? "min(352px,100cqi)"
                  : "min(308px,100cqi)",
          }}
        >
          <div data-activity="summary" data-paired={scroll ? "" : undefined}>
            <button
              type="button"
              data-activity="main"
              disabled={!detail}
              aria-expanded={detail ? open : undefined}
              onClick={() => {
                setHovered(false);
                setToggle({ key, open: !pinned });
              }}
            >
              {!busy ? goal?.icon : attention ? attention.icon : <ActivitySpinner />}
              <span
                key={typeof label === "string" ? label : status?.id}
                aria-live={attention ? "polite" : undefined}
                className="max-w-72 truncate"
              >
                {step && !open && label === fallback ? (
                  <SustainedStep key={runId + ":" + step} step={step} fallback={fallback} />
                ) : (
                  label
                )}
              </span>
              {elapsed}
            </button>
          </div>
          {open && <div data-activity="details">{activityRows}</div>}
        </div>
        {scroll && (
          <button
            type="button"
            aria-label={scrollTitle}
            data-scroll-to-end="true"
            onPointerDown={(event) => event.preventDefault()}
            onClick={scroll.onClick}
            data-activity="arrow"
          >
            <ArrowDownIcon />
          </button>
        )}
      </div>
    </div>
  );
}
