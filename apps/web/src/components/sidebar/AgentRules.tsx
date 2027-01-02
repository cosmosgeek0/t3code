import { useAtomValue } from "@effect/atom-react";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import { FileTextIcon, XIcon } from "lucide-react";
import { type ComponentType, type ReactNode, useEffect, useRef, useState } from "react";

import { RightPanelSheet } from "../RightPanelSheet";
import { Button } from "../ui/button";
import { agentRulesFileAtom, type RulesFile } from "./AgentRulesFile";

const TITLE = "Agent rules";
const CLOSE = "Close agent rules";
const SAVED = "Last saved at";
const UNREGISTERED = "T3 needs the .agents folder added as a local project to save here.";
const SAVE = "Save";
const READ_ERROR = "Could not read the agent rules.";
const SAVE_ERROR = "Could not save the agent rules. Your edits are still here.";
const CHANGED = "The file changed on disk. Loading the newer text will discard your edits.";
const RETRY = "Try again";
const LOAD = "Load newer text";
const DISCARD = "Discard changes";
const KEEP = "Keep editing";
const QUESTION = "Discard your unsaved changes?";

type ItemProps = { icon: ReactNode; label: string; onClick: () => void };

export function AgentRules({ Item }: { Item: ComponentType<ItemProps> }) {
  const file = useAtomValue(agentRulesFileAtom);
  const [available, setAvailable] = useState<RulesFile | null>(null);
  const [opened, setOpened] = useState<RulesFile | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- check file access for the lifetime of the local connection
  useEffect(() => {
    if (!file) return;
    let active = true;
    void file.read().then((text) => {
      if (active && text !== null) setAvailable(file);
    });
    return () => {
      active = false;
    };
  }, [file]);

  return (
    <>
      {file && available === file ? (
        <Item
          icon={<FileTextIcon />}
          label={TITLE}
          onClick={() => (opened ? editor.current?.focus() : setOpened(file))}
        />
      ) : null}
      {opened ? <RulesEditor file={opened} editor={editor} close={() => setOpened(null)} /> : null}
    </>
  );
}

function RulesEditor({
  file,
  editor,
  close,
}: {
  file: RulesFile;
  editor: React.RefObject<HTMLTextAreaElement | null>;
  close: () => void;
}) {
  const [original, setOriginal] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(true);
  const [status, setStatus] = useState("");
  const [discard, setDiscard] = useState(false);
  const dirty = original !== null && text !== original;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- warn the window only while an unsaved draft exists
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read a fresh disk snapshot for each sheet and ignore late replies after close
  useEffect(() => {
    let active = true;
    void file.read().then((contents) => {
      if (!active) return;
      setBusy(false);
      if (contents === null) {
        setStatus(READ_ERROR);
        return;
      }
      setOriginal(contents);
      setText(contents);
    });
    return () => {
      active = false;
    };
  }, [file]);

  async function save() {
    if (busy || original === null || !dirty) return;
    setBusy(true);
    const result = await file.write({
      contents: text,
      ifRevisions: [fileContentRevision(original)],
    });
    setBusy(false);
    if (result === "saved") {
      setOriginal(text);
      setStatus(`${SAVED} ${new Date().toLocaleTimeString()}`);
    } else if (result === "unregistered") {
      setStatus(UNREGISTERED);
    } else {
      setStatus(result === "changed" ? CHANGED : SAVE_ERROR);
    }
  }

  async function reload() {
    setBusy(true);
    const contents = await file.read();
    setBusy(false);
    if (contents === null) {
      setStatus(READ_ERROR);
      return;
    }
    setOriginal(contents);
    setText(contents);
    setStatus("");
  }

  function requestClose() {
    if (busy && original !== null) return;
    if (dirty) setDiscard(true);
    else close();
  }

  return (
    <RightPanelSheet open animationDurationMs={200} onClose={requestClose}>
      <div className="flex items-center gap-2 border-b p-3">
        <h2 className="flex-1 text-sm font-medium">{TITLE}</h2>
        <Button size="sm" disabled={!dirty || busy || discard} onClick={save}>
          {SAVE}
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label={CLOSE} onClick={requestClose}>
          <XIcon />
        </Button>
      </div>
      {discard ? (
        <div className="flex flex-wrap items-center gap-2 p-3 text-sm">
          <span>{QUESTION}</span>
          <Button size="sm" onClick={() => setDiscard(false)}>
            {KEEP}
          </Button>
          <Button size="sm" variant="outline" onClick={close}>
            {DISCARD}
          </Button>
        </div>
      ) : (
        <div role="status" className="flex items-center gap-2 px-3 text-xs text-muted-foreground">
          <span>{status === READ_ERROR && dirty ? READ_ERROR + " " + CHANGED : status}</span>
          {status === CHANGED || status === READ_ERROR ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={reload}>
              {dirty ? LOAD : RETRY}
            </Button>
          ) : null}
        </div>
      )}
      {original !== null ? (
        <textarea
          ref={editor}
          aria-label={TITLE}
          className="min-h-0 flex-1 resize-none bg-background p-3 font-mono text-sm text-foreground"
          spellCheck={false}
          readOnly={busy || discard}
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
        />
      ) : null}
    </RightPanelSheet>
  );
}
