import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "../components/ui/button";
import type { dictationControls } from "./emberDictation";
import { savedTakes, type SavedTake } from "./emberDictationStore";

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

function Draft({ session, target, owner, disabled }: NonNullable<Controls>) {
  const { dictation } = session;
  const { state } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const { revision, warning } = useSyncExternalStore(dictation.subscribe, dictation.read);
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
          setTake(list.find((item) => item.grant === session.key.grantId));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [dictation, owner, ready, revision, session]);

  if (warning && !take) return <div className="text-sm text-muted-foreground">{warning}</div>;
  if (!ready || !take || take.grant !== session.key.grantId) return null;
  return (
    <div className="mb-2 flex items-center gap-2 text-sm text-muted-foreground">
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
