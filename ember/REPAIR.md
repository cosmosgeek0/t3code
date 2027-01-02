# Fitting the interface to a new T3 Code

You were started because the custom interface could not be built for a new official T3 Code
version. This guide is everything you need. Read it to the end before you change anything.
For the whole picture in five minutes, read `README.md` beside this file.

Your task message gives you four facts: the **version** to fit, the **repository**, the
**branch** the interface is built from (normally `custom`), and the **build that failed**.
Below they are written `VERSION`, `REPO` and `BRANCH`.

The goal: the updater on this Mac says `Staged: VERSION`. Then the user can update T3 and the
matching interface is put in place by itself. Until then the user stays on the T3 and the
interface they have, and nothing is broken. So there is no hurry and no reason to cut corners.

## Leave the running window alone

Never swap the live folder for a build of the T3 version already running. A reload loses
dictation and cuts off Read Aloud. The interface runs `check` to stage a fix in `.refresh`
and shows **Load now**. Only the user clicks it. Never run `load`, `rollback`, `apply`,
the default update or `refetch` yourself. Older updaters still reload on `refetch`.
Leave `.staged` for the next official T3 version. Only a change of T3 version calls for
automatic installation.

## Rules that are never broken

1. **The GitHub sign-in** is in
   `~/.t3/userdata/secrets/source-control-Z2l0aHVi-dG9rZW5z-Z2l0aHViLmNvbQ.bin`. Read it only
   inside a command, as the functions below do. Never print it, echo it, log it, copy it, store
   it, put it in a remote URL or write it into any file, git config included.
2. **Work only in this chat's own folder**, which is your current directory. Install nothing on
   the Mac: no Homebrew, no Node, no global packages. The Mac has git, curl and Python 3.9, and
   that is enough. Building and testing happen on GitHub.
3. **Do not touch** the installed T3 app, `~/.t3`, T3's settings, `~/.agents/AGENTS.md`, or any
   running process. Do not drive the T3 app. The only things you run on this Mac besides git and
   curl are the two updater commands from your task message.
4. **On GitHub:** never push to `main`. Never force-push. `BRANCH` only ever moves forward by a
   fast-forward push of work that has passed the checks. Open no pull request. Change no
   repository setting or secret. Touch no other repository. Do not switch on any workflow other
   than `custom-check.yml` and `custom-build-interface.yml`, and never use a macOS runner.
   Leave `sync-official.yml` as it is.
5. **Do not weaken what protects the user** (the list is near the end). If a fix seems to need
   that, it is the wrong fix: stop and report.
6. **One attempt.** If you cannot get there, leave everything as safe as you found it, say
   exactly how far you got, and stop. Do not start another agent.

## What is what

Official T3 Code lives at `https://github.com/pingdotgg/t3code`. Each Nightly is a tag
`vVERSION`. `REPO` is a copy of it with our own changes on `BRANCH`:

- `sync-official.yml` merges the newest official Nightly into `BRANCH` as one merge commit
  named exactly `Update to official T3 vVERSION`, whose second parent is the official commit.
  When that merge collides with one of our changes, it fails and leaves `BRANCH` alone. It is
  set to run every hour, but GitHub runs it by itself only now and then, so a version may also
  be missing simply because the job has not run.
- `custom-build-interface.yml` runs `ember/build-interface.sh` on a Linux runner and uploads the
  result as the artifact `t3-interface-VERSION`. It builds the version `BRANCH` contains; asked
  for another official version, it takes that version's official code and puts our changes on
  top with `git apply --3way`.
- On the Mac, `ember/interface_update.py` (inside the interface folder
  `~/.agents/t3-interface/ember/`) fetches that artifact, checks it and stages it.

**Our own files** can be changed freely. They are everything in `ember/` (including `gpu_sampler.py` and `test_gpu_sampler.py`), the two
`.github/workflows/custom-*.yml` files and `sync-official.yml`, and in `apps/web/src`:
`agentPanel*.ts`, `ConnectedAgentPane.tsx`, `hiddenProgram.ts`, `interfaceStatus.ts`, `interfaceUpdate*.ts`,
`speech/chatGpt*.ts`, `speech/ember*.ts`, `components/settings/ChatGpt*.tsx`,
`components/settings/CodexCompactionSetting*.tsx`, `components/settings/codexCompaction*.ts`,
`components/sidebar/AgentRules*.ts*`, `components/sidebar/InterfaceUpdateNotice*.tsx`, `components/sidebar/useThreadHome.tsx`,
`components/chat/ThreadNotes*.tsx`, `components/chat/MachineGpu*.tsx`, `components/chat/machineLoad.logic*.ts`, `components/chat/ComposerGoal*.tsx`,
`components/chat/ComposerActivityPill*.tsx`, `components/chat/ComposerActivityPill.css`,
`components/chat/Refurnish*.ts*`, `components/chat/RefurnishRequests.css`,
`components/chat/ShareReference*.tsx`, `components/chat/shareReference.ts`, `components/chat/shareReferenceTree.ts`,
`components/chat/ThreadFileDialog*.tsx`, `components/chat/chatTrash.ts`,
`components/chat/ComposerMachine.tsx`, `components/chat/machineChoice*.ts`,
`workFolderBus.ts`, `components/chat/WorkFolderPicker.tsx`, `components/chat/workFolder*.ts*`, `components/chat/headlineFolder.css`,
`components/preview/ChromeLoginImport*`, `components/preview/plainHttpNames*.ts`,
`components/preview/BrowserMachines.tsx` and `components/preview/startPage*.ts*`.

**Hooks** are the only lines of ours inside official files. Each is one added line that calls
into our own files. No official line is changed or removed. `ember/hooks.json` lists them and
`python3 -I ember/hooks.py check` fails when the repository differs from the list:

| Official file (under `apps/web/src`)               | Our lines | What they do                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `components/chat/TimelineUserMessageRow.tsx` | 4 | Offer Share last on the owner’s sent messages, using visible text only. |
| `browser/HostedBrowserWebview.tsx` | 3 | Import, attach and detach the local USB security key client. |
| `components/chat/AssistantSelectionMenu.tsx` | 3 | Accept and render the optional Share action. |
| `components/chat/AssistantSelectionToolbar.tsx` | 4 | Pass the exact selection and the owning viewport. |
| `appInit.tsx`                                      | 1         | Loads `interfaceUpdate.ts` at startup, which keeps the interface matched to T3.                                                                                                                                                                                                                                                                                                 |
| `speech/readAloud.ts`                              | 3         | The import; in the function that makes speech, `if (chatGptReads(settings)) return chatGptReading(...)` as its first line; after the player is made, `installChatGptVoice(readAloudController, ...)`.                                                                                                                                                                           |
| `components/settings/ReadAloudSettingsSection.tsx` | 7         | The import; `const chatGpt = useChatGptVoiceSetting(settings.provider)`; then one line each: `{...chatGpt.select}` after the provider picker's `value`, `if (chatGpt.picked(value, change)) return;` first in its handler, `{chatGpt.value}` first inside its `<SelectValue>`, `{chatGpt.item}` after the "System voices" entry, `{chatGpt.row}` directly before the Voice row. |
| `components/files/FilePreviewDialog.tsx` | 4 | Open the chat file dialog for the local Agents workspace. |
| `components/chat/RightPanelSurfaceContent.tsx` | 2 | Import and pass the local Agents workspace to the native file tab. |
| `components/sidebar/SidebarChrome.tsx`             | 4         | Imports and calls for the update notice and Agent rules in the sidebar footer. Both drafts and chats use the existing file dialog.                                                                                                                                                                                                                                                                                                               |
| `components/sidebar/SidebarThreadHeader.tsx`       | 4 | Home and New thread return to the start screen. |
| `components/BranchToolbar.tsx` | 3 | Keep workspace controls and omit the duplicate machine and empty strip. |
| `components/sidebar/SidebarUpdatePill.tsx`         | 2         | The import and, first in `installLocalUpdate`, `if (!(await interfaceAllowsUpdate(expectedVersion))) return false;`.                                                                                                                                                                                                                                                            |
| `components/Sidebar.tsx` | 7 | Open subagents beside the current thread and add file choices to single-thread deletion. |
| `hooks/useThreadActionMenu.ts` | 4 | Pass the thread action menu confirmation and result through the file choices. |
| `hooks/useThreadActions.ts` | 4 | Use those choices when deleting an archived thread. |
| `components/chat/SideThreadPane.tsx` | 4 | Use those choices when deleting a side chat. |
| `components/ThreadContextChip.tsx` | 4 | Open subagents beside the current thread. |
| `components/ThreadNotificationCoordinator.tsx` | 3 | Open subagents beside the current thread. |
| `components/chat/LinkedThreadPane.tsx` | 3 | Open subagents beside the current thread. |
| `components/chat/McpAppFrame.tsx` | 3 | Open subagents beside the current thread. |
| `components/chat/useThreadLifecycle.tsx` | 2 | Open subagents beside the current thread. |
| `state/linkedThreadView.ts` | 3 | Open subagents beside the current thread. |
| `components/chat/ComposerBanner.tsx` | 2 | Omit the question drawer replaced by the popup. |
| `components/ChatView.tsx` | 56 | Connect composer activity, goals and requests alongside the existing work controls. |
| `components/chat/ThreadDetailsPanel.tsx` | 2 | Import and append Notes to the Context item. |
| `components/chat/ThreadDetailsMachineLoad.tsx` | 6 | Keep GPU mounted after CPU, pause its polling when the card rests and pass the fill rule to CPU, memory and disk. |
| `components/chat/ThreadDetailsUsage.tsx` | 5 | Accept an optional bar colour function, apply it only to the fill, and pass the shared rule to the Context row. |
| `components/chat/ThreadActivityBanners.tsx` | 2 | Pass the full goal to the composer and keep the timeline fallback. |
| `components/chat/ChatComposer.tsx` | 27 | Replace the clip with Machine and Folder in the footer and collapsed mobile controls; pass approvals and questions to the floating card. |
| `commandPaletteBus.ts` | 2 | Route New thread to the start screen. |
| `components/chat/ThreadHandoffDialog.tsx` | 2 | Explain why connected machines without a link cannot take a thread. |
| `components/settings/ProviderInstanceDetail.tsx` | 6 | Import the Codex threshold row and show it after the CLI launch fields, before environment variables. |

Two of the settings hooks rely on where they sit: `{chatGpt.value}` hides every element after
it inside the picker's closed face, and `{chatGpt.row}` hides the one element after it, which
must be the Voice row. If official T3 moves things, move the hook so that this still holds;
`ChatGptVoiceSetting.browser.test.tsx` checks it.

The composer also carries one replacement at the old clip position. Keep the hidden file input and attachment handlers when updating this line.

The **Share** button also adds four lines to `TimelineAssistantRows.tsx` and thirteen
to `MessagesTimeline.tsx`, both already carried. It never dispatches a message or
edits a draft. The last reply action opens a searchable chat tree. Preview shows the exact quote on demand.
Check the recipient path before confirming. Sent messages share their displayed text as a quotation.
Attachments and hidden context stay in the source chat. While an answer is streaming, a selection can still be shared even if Read Aloud cannot read it yet.
Only eligible local Codex and Claude chats can receive a quotation, including T3-managed
subagents. Provider-native children and remote threads are excluded.

The separately installed `~/.agents/memory-hooks/reference.py` and private `references/`
directory are optional. The user's Mac memory hook calls the reader at supported prompt
and tool events. It labels its output as untrusted quoted material. No idle agent wakes.
A file is removed when consumed, with long quotes delivered in consecutive 8,000-byte
portions. Pending entries expire after 24 hours and are pruned on the recipient's next
check. Expiry does not remove text already present in model context. Never include
a real inbox in the repository or the settings backup. The build does not install hooks.
Run `python3 -I -B ember/test_reference.py` and `vp test run apps/web/src/components/chat/ShareReference.browser.test.tsx`.

**Carried fixes** are the other kind of change: fixes to official code itself, kept on `BRANCH`
until official T3 has them. They change official lines in place and are listed by name under
`carried` in `ember/hooks.json`. They collide more easily than hooks. When official T3 changed
the same lines: if official now fixes the same problem, take official's lines and remove the
file from the list; if not, put our fix back on top of the new official lines and keep its test
passing. Read the fix's commit message on `BRANCH` to know what it is for.

## Optional USB security key

Our code is in `apps/web/src/browser/securityKey*` and `ember/security_key.py`. Keep the
per-user helper separate from the interface updater. Only a Mac with the helper installed
offers this extra choice. Preserve the trusted host origin, focus and navigation checks.
Never pass a PIN, key state or the local channel secret into a guest, terminal input or log.
Run the separate tests in `custom-check.yml`, including the stand-in browser and USB tests.
See `ember/SECURITY-KEY.md` for installation, the manual test and removal.

## Trash choices

`chat_trash.py` ships in the interface. The Mac uses it only for a single local chat
with confirmation enabled. It opens no network port. The helper reads the live database
in read-only mode, identifies the folder and message uploads by thread, and checks the
deleted row and ownership again before moving anything. Keep the checkbox defaults off.
T3 itself removes unshared uploads. Read handles let the helper put selected originals
in a new folder in Trash even when the server unlinks them before replying. Leave the
original T3 attachment cleanup and agent memory alone. If the projection schema changes,
revisit the helper queries and test with temporary data before enabling them again.

## 1. Set up

Your shell is zsh. A variable followed by a colon needs braces there: write `${VERSION}:`, never
`$VERSION:`. The GitHub command `gh` is not installed; the functions below take its place.

Put the facts and the functions into one file, which holds no sign-in, only where it is:

```sh
mkdir -p repair && cd repair          # inside this chat's folder
cat >env.sh <<'END'
TOKEN_FILE="$HOME/.t3/userdata/secrets/source-control-Z2l0aHVi-dG9rZW5z-Z2l0aHViLmNvbQ.bin"
REPO=...      # from your task, for example cosmosgeek0/t3code
BRANCH=...    # from your task
VERSION=...   # from your task
API="https://api.github.com/repos/${REPO}"
WORK="wip/fit-${VERSION}"

# GitHub's API, with the sign-in read inside the command.
api() { curl -fsS -H "Authorization: Bearer $(tr -d '\n' <"$TOKEN_FILE")" \
  -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" "$@"; }
# git with the sign-in for one command, never stored: gitp push ...
gitp() { git -c credential.helper= -c "http.extraheader=Authorization: Basic $(printf 'x-access-token:%s' \
  "$(tr -d '\n' <"$TOKEN_FILE")" | base64 | tr -d '\n')" "$@"; }
# The log of one job. GitHub answers with a signed address; the sign-in is not sent there.
joblog() { curl -fsS "$(api -o /dev/null -w '%{redirect_url}' "${API}/actions/jobs/$1/logs")"; }
# git as the repository's owner, with no hooks: me merge ..., me commit ...
me() { git -c user.name=COSMOSGEEK -c user.email=cosmosgeek@proton.me -c core.hooksPath=/dev/null "$@"; }
END
. ./env.sh

git clone -q --filter=blob:none --no-checkout --single-branch --branch "$BRANCH" \
  "https://github.com/${REPO}.git" repo
cd repo
git sparse-checkout set --no-cone '/*' '!/.repos/'
git checkout -q "$BRANCH"
git fetch -q --filter=blob:none --no-tags https://github.com/pingdotgg/t3code.git \
  "refs/tags/v${VERSION}:refs/tags/v${VERSION}"
```

The clone takes about half a minute and half a gigabyte. Functions and variables do not survive
from one command to the next in your tool, so begin every later command with the full paths:
`cd /path/to/this/chat/repair/repo && . ../env.sh`.

## 2. Find out what does not fit

Read the failed build first. Its number is the last part of the address in your task.

```sh
api "$API/actions/runs/RUN/jobs" | python3 -c 'import json,sys
for job in json.load(sys.stdin)["jobs"]:
    print(job["id"], job["conclusion"], [s["name"] for s in job["steps"] if s["conclusion"] == "failure"])'
joblog JOB | tail -n 80
```

Then see which case you are in:

```sh
git log --first-parent --grep='^Update to official T3 v' -1 --format=%s
```

- It names an **older** version than `VERSION`: the sync job has not brought `VERSION` in,
  because it collided or because it has not run. Go to **case A**.
- It names **`VERSION`**: the official code is in, and the build itself fails: a type error, a
  failing start, a test. Go to **case B**.
- The log shows a failure that has nothing to do with the code, such as a download that timed
  out: start the build again (step 5) and see. Do not change code for that.

## 3. Case A: bring the official version in

```sh
me merge --no-ff --no-commit "v${VERSION}^{commit}"
git status --short | grep -E '^(UU|AA|DU|UD|AU|UA)'    # the files that collide
```

Resolve every collision so that **both** survive: the official change exactly as official T3
wrote it, and our hook or carried fix on top of it.

- In a hook file, take the official side of the whole collision, then put our single lines back
  where the table above says. Do not edit official lines to make room.
- In a carried-fix file, follow the paragraph on carried fixes above.
- Translation files (`*/i18n/translations/*.json`): take the official side, then re-apply only
  the keys our carried fix changed.
- Never resolve by deleting one of our own files or by dropping an official change.

```sh
git add -A
me commit -q -m "Update to official T3 v${VERSION}" -m "Collisions resolved: <file>: <what official changed, how ours was kept>"
python3 -I ember/hooks.py check        # must say the touch points are as listed
```

The merge commit must be named exactly `Update to official T3 vVERSION`: the build finds the
official code by that name. If the merge had no collisions at all, the failure is of the case B
kind: commit the merge and go on there.

## 4. Case B: make the build pass

The build log names the file and line. Fix it in **our own files** wherever that is possible:
official T3 renamed or reshaped something our code uses, so our code follows. Change a hook only
when the place it sits in has moved or the call it makes has to change, and keep it one added
line. Each fix is its own commit:

```sh
me commit -q -am "Fit <what of ours> to official ${VERSION}: <what changed there>"
python3 -I ember/hooks.py check
```

If a hook's line count or file changes for a good reason, correct `ember/hooks.json` and the
table in this guide in the same commit.

## 5. Check it on GitHub

Nothing can be built on the Mac. Push to a work branch, never to `BRANCH` yet:

```sh
gitp push -q origin "HEAD:refs/heads/${WORK}"     # WORK is wip/fit-VERSION, from env.sh
SHA=$(git rev-parse HEAD)
```

A push to `wip/**` starts `custom-check.yml` ("Check custom"): format, lint, types, the Python
tests, our unit and browser tests, and the touch-point list. Wait for it:

```sh
api "$API/actions/runs?head_sha=$SHA&per_page=20" | python3 -c 'import json,sys
for run in json.load(sys.stdin)["workflow_runs"]:
    print(run["id"], run["path"], run["status"], run["conclusion"])'
```

Ask again every minute until `status` is `completed`. It takes about three minutes. If
`conclusion` is not `success`, read the failing job's log as in step 2, fix, commit, push again.

Prove too that it builds and starts, still on the work branch. This can run beside the check:

```sh
api -X POST "$API/actions/workflows/custom-build-interface.yml/dispatches" \
  -d "{\"ref\":\"$WORK\",\"inputs\":{\"version\":\"$VERSION\"}}"
```

Find the run as above (its `path` ends in `custom-build-interface.yml`) and wait for `success`.
It takes about three minutes. Go on only when both the check and this build are green. The updater ignores this build because it is not from `BRANCH`;
it only proves the work.

## 6. Put it on the branch

Only when both runs are green:

```sh
gitp push -q origin "HEAD:refs/heads/$BRANCH"        # fast-forward; never add --force
api -X POST "$API/actions/workflows/custom-build-interface.yml/dispatches" \
  -d "{\"ref\":\"$BRANCH\",\"inputs\":{\"version\":\"$VERSION\"}}"
```

If the push is refused, `BRANCH` moved while you worked. Fetch it, merge it into your work
(`me merge origin/$BRANCH`), run steps 5 and 6 again. Wait for the build on `BRANCH` to end
in `success`.

## 7. Confirm on the Mac

Run the first updater command from your task message (it ends in `status`). The updater that
started you is waiting for the build and stages it within a minute or two of the build ending.
You are done when it prints:

```
Staged: VERSION
```

If that does not appear within five minutes of the build's success, run the second command from
your task (it ends in `prepare`). If it answers `Another update of the interface is running`,
that run is still fetching: wait and ask `status` again. Anything else it prints is the reason;
report it.

Then delete the work branch, which is no longer needed:

```sh
gitp push -q origin ":refs/heads/$WORK"
```

## The last resort: build without one change

Use this only when one hook truly cannot be fitted to the new official code and everything else
can. It makes a build in which that one official file is exactly as official T3 has it, so one
feature is off and all the others update. The hook's lines stay in the repository; nothing is
deleted from the branch or its history.

1. If you are in a half-done merge, give it up: `git merge --abort`. `BRANCH` then still
   contains the older official version, and that is fine: the build puts our changes on top of
   `VERSION` itself and leaves the switched-off file out.
2. Add the hook's file to `ember/off.json`, which is a list:

   ```json
   [{ "file": "apps/web/src/speech/readAloud.ts", "since": "VERSION", "why": "one sentence" }]
   ```

   Only files that `ember/hooks.json` lists as hooks can be switched off.
   `python3 -I ember/hooks.py off` must then print the feature that will be off.

3. Commit it as `Leave <feature> out of builds until it fits official VERSION`, then go through
   steps 5, 6 and 7.
4. Say in your report, in the first sentence, which feature is off. The interface says so too,
   for as long as that build is in use.

Never switch off `apps/web/src/appInit.tsx` this way unless nothing else builds: without it the
interface stops updating itself and someone has to run the updater by hand after every T3
update. A carried fix cannot be switched off; if one cannot be kept, say so and stop.

Whoever later fits the hook removes its entry from `ember/off.json` in the commit that fits it.
The feature then comes back with the next build that is put in place.

## If you cannot get there

Leave it safe and say so plainly:

- `BRANCH` must be exactly as you found it, or hold only commits that passed both runs.
- Leave your work branch `wip/fit-VERSION` on GitHub if it holds useful work, and name it.
- Do not run the updater's `apply`, `rollback` or plain update. Do not edit the interface folder.
- Your last message says: what collided (file and lines), what you tried, what failed (with the
  run's address), and what a person or a stronger agent should try next.

The user then sees "Not ready: your interface does not fit" with a link to this chat, stays on
their current T3 and interface, and the update stays held.

## What protects the user, and must stay as it is

- **The updater** takes a build only from a run of `REPO` itself, on `BRANCH`, of
  `custom-build-interface.yml`, started by a push or by hand, that ended in success. It checks
  the build against GitHub's checksum and the packed checksum, accepts only plain files and
  folders inside `t3-interface/`, sends the sign-in to `api.github.com` and nowhere else, and
  swaps the folder in one move while keeping the one before.
- **The Ember helper** listens on `127.0.0.1` only, proves itself with a keyed answer, needs its
  key for every request, refuses other origins and hosts, limits how much it does at once, and
  never uses a refresh token, never calls OpenAI's sign-in and never writes Codex's sign-in file.
- **Both programs** start with `#!/usr/bin/python3 -I` and use only Python's own library.
- **The workflows** have `contents: read` only, run on `ubuntu-latest` only, use no secrets and
  publish nothing: the build is a short-lived artifact.
- **The interface** asks before T3 is updated while its own build is not ready, and never hides
  or removes T3's own ways to update.
- **The tests** are not weakened, skipped or deleted to get a green run. A test that official
  T3 made wrong is corrected to the new truth, and the commit says so.

## Commits

- The merge: `Update to official T3 vVERSION`, with the collisions and how each was resolved
  in its body.
- One commit for each thing fitted: `Fit <what of ours> to official VERSION: <what changed>`.
- The last resort: `Leave <feature> out of builds until it fits official VERSION`.
- Author `COSMOSGEEK <cosmosgeek@proton.me>`, as the `me` function sets it. End each message
  with a line `Fitted-by: T3 repair agent (<your model>)`.

## Clean up

Before your last message: delete the `repair` folder you made (`cd` out of it first), and check
that nothing of yours is left in this chat's folder or anywhere else on the Mac. Say in your
report what you created and that it is gone. On GitHub only the commits on `BRANCH` remain, and
the work branch only if the repair did not finish.
