import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { SpeechStreamText } from "@t3tools/contracts/speech";
import { Button } from "../components/ui/button";
import { mayRestore, type dictationControls } from "./emberDictation";
import { savedTakes, type SavedTake } from "./emberDictationStore";

const LIVE = "Dictation preview";
const RECORDED = "Unfinished dictation";
const RESTORE = "Recover";
const REMOVE = "Discard";
const CONFIRM = "Delete recording?";
const KEEP = "Keep";

type Controls = ReturnType<typeof dictationControls>["dictation"] | null;

export function DictationDraft({ controls }: { controls: Controls }) {
  if (!controls) return null;
  return <Draft key={controls.owner} {...controls} />;
}

// This surface never owns the editor's selection. Only T3's final commit inserts words.
function Transcript({ committed, tentative }: SpeechStreamText) {
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow new words unless the user scrolled back to read
  useLayoutEffect(() => {
    const node = box.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  });
  return (
    <div
      ref={box}
      role="region"
      aria-label={LIVE}
      dir="auto"
      className="mb-2 max-h-24 overflow-y-auto whitespace-pre-wrap wrap-anywhere text-sm text-foreground"
      onScroll={(event) => {
        const node = event.currentTarget;
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 12;
      }}
    >
      {committed}
      <span className="text-muted-foreground">{tentative}</span>
    </div>
  );
}

function Draft({ session, target, owner, disabled }: NonNullable<Controls>) {
  const { dictation } = session;
  const { state } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const { revision, warning, preview } = useSyncExternalStore(dictation.subscribe, dictation.read);
  const [take, setTake] = useState<SavedTake>();
  const [confirm, setConfirm] = useState<string>();
  const ready = state.phase === "idle" || (state.phase === "error" && !state.hasRetainedRetry);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read interrupted takes from IndexedDB for the visible composer
  useEffect(() => {
    if (!ready) return;
    let active = true;
    void savedTakes(owner)
      .then((list) => {
        if (active && dictation.read().revision === revision) {
          const matches = (item: SavedTake) =>
            item.grant === session.key.grantId && mayRestore(item, target);
          setTake(list.find(matches));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [dictation, owner, ready, revision, session, target]);

  if (!ready) {
    if (session.ownerKey !== owner) return null;
    return (
      <>
        {warning && state.phase === "recording" && (
          <div className="text-sm text-muted-foreground">{warning}</div>
        )}
        {preview.committed || preview.tentative ? <Transcript {...preview} /> : null}
      </>
    );
  }
  if (!take || take.grant !== session.key.grantId) return null;
  const recovered = take.checkpoint?.text || take.nativeText;
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      {recovered && (
        <div className="w-full">
          <Transcript committed={recovered} tentative="" />
        </div>
      )}
      {warning}
      {confirm === take.id ? (
        <>
          {CONFIRM}
          <Button type="button" size="xs" variant="outline" onClick={() => setConfirm(undefined)}>
            {KEEP}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => void dictation.discard(take)}
          >
            {REMOVE}
          </Button>
        </>
      ) : (
        <>
          {RECORDED}
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() => void dictation.recover(take, session, target())}
          >
            {RESTORE}
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => setConfirm(take.id)}>
            {REMOVE}
          </Button>
        </>
      )}
    </div>
  );
}
