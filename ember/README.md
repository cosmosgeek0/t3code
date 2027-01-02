# The custom T3 Code interface

T3 Code can show an interface from a folder instead of its own. This repository builds such an
interface: official T3's interface plus a few changes of our own, the main one being read aloud
in the ChatGPT voice ("Ember"). Because the folder lives outside T3, a T3 update does not
update it. Everything here exists to keep the two together without the user doing anything.

To repair a build that does not fit a new T3, read `REPAIR.md`.

## What lives where

**On the Mac**, all beside each other in `~/.agents/`:

| Path                                        | What it is                                                                             |
| ------------------------------------------- | -------------------------------------------------------------------------------------- |
| `t3-interface/`                             | The interface T3 shows. Chosen once in T3's menu bar under View > Use Custom Frontend. |
| `t3-interface/build.json`                   | The T3 version it was built for, the commit, and any feature it was built without.     |
| `t3-interface/interface-update.json`        | The updater's last word. The sidebar notice is this file.                              |
| `t3-interface/ember/interface_update.py`    | The updater.                                                                           |
| `t3-interface/ember/ember_helper.py`        | The helper that fetches ChatGPT's speech.                                              |
| `t3-interface/ember/README.md`, `REPAIR.md` | This file and the repair guide.                                                        |
| `t3-interface.staged/`                      | A fetched and checked build waiting for its T3. Only there while one waits.            |
| `t3-interface.refresh/`                     | A checked build for the running T3, waiting for the user to choose Load now.             |
| `t3-interface.previous/`                    | The interface that was in place before the last change, for going back.                |
| `t3-interface.updating`                     | Held while the updater runs.                                                           |
| `t3-interface.requests/`                    | The newest same-version build request, so restarts do not repeat it.                    |
| `t3-interface.repairs.json`                 | Which versions a repair agent was started for, and what came of it.                    |

Nothing starts by itself: no background service, no login item. The interface starts the
helper and the updater through T3 when it needs them, and they end with T3. They only read two
things that are not theirs: T3's GitHub sign-in (the updater) and Codex's ChatGPT sign-in (the
helper). Neither is ever printed, stored or sent anywhere but GitHub's API and ChatGPT.

When a local chat shows machine load on the Mac, the interface starts `ember/gpu_sampler.py`
in a hidden T3 terminal. It reads GPU use with macOS `ioreg` every three seconds and replaces
`gpu.json` in the interface folder with the percentage and time. The card reads it like the
update notice and drops readings after ten seconds. A lock beside the folder keeps only one
sampler running. It stops when its T3 parent exits. Remote chats never show this Mac’s GPU.

**On GitHub**, in `cosmosgeek0/t3code`:

- `main` mirrors official T3. `custom` is the newest official Nightly plus our changes, and is
  the branch everything is built from.
- `sync-official.yml` merges each new official Nightly into `custom`. It is set to run every
  hour, but GitHub has so far run it by itself only now and then; mostly it is started by hand.
  Nothing depends on it: a build can be had for any official version, merged or not.
- `custom-build-interface.yml` builds the interface on a Linux runner and keeps it for 14 days
  as the artifact `t3-interface-<version>`. It runs when `custom` changes and when asked.
- `custom-check.yml` checks work pushed to `wip/**` branches before it reaches `custom`.
- Our code is in `ember/` and in files of our own under `apps/web/src`. The only lines of ours
  inside official files are listed in `ember/hooks.json`, with the fixes to official code that
  are carried here. `python3 -I ember/hooks.py check` fails when that list is not the truth.

## When only the interface changes

**Never swap the live folder for another build of the same T3 version.** A reload discards
voice recordings and interrupts Read Aloud. Only the user chooses **Load now**. Agents must
never run `load`, swap folders by hand, or reload the window. Older copies of this updater
reload on `refetch`, so leave checks to the interface.

On opening and about every half hour, the interface runs `check` when the T3 updater is free.
If the latest commit on `custom` has no build or run for the installed T3, the updater
asks GitHub for one and returns immediately. A later check verifies the build and keeps it
in `.refresh`. Each commit and version gets one request. A request GitHub refuses is forgotten, and the
next check asks again.
A failed build stays quiet and starts no repair. The same commit is never offered. If the next T3 also has an update, its notice comes first and its `.staged` build
stays put. The sidebar says **A newer interface is ready** and warns that loading reloads
the window. Load now waits for voice input and Read Aloud in that window to finish. It
always takes a click, even after audio stops or the app restarts.

## How an update flows

1. Official T3 publishes Nightly X. When the sync job runs, X is merged into `custom` and
   GitHub builds the interface for X, in about three minutes. When it has not run, step 2 asks
   GitHub for the build, which is then made from X's official code with our changes on top.
2. T3 on the Mac finds the update. At once the interface has the updater **prepare** X: find
   the build (or ask GitHub to make it), check it, and stage it beside the folder. Nothing is
   put in place yet. While a build waits, the updater looks
   every half hour whether GitHub has built a newer one for the same version, such as after a
   fix, and takes that instead.
3. The sidebar says where that stands, for as long as it is true:

   | The sidebar says                                        | It means                                                                                    |
   | ------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
   | Preparing your interface for T3 Nightly X               | The build is being made or fetched. Wait.                                                   |
   | Interface ready for T3 Nightly X                        | Staged. Update whenever you like.                                                           |
   | Not ready: your interface does not fit T3 Nightly X yet | The build failed. A repair agent is working; its chat is linked.                            |
   | Not ready: your interface does not fit T3 Nightly X     | The repair did not get there, or could not start. Nothing changed. Keep the update waiting. |
   | Not ready: the interface … could not be fetched         | GitHub could not be reached or refused. Tried again every 10 minutes.                       |
   | Interface updated to match T3 Nightly X                 | After the update. Stays until dismissed.                                                    |
   | One feature is off in this interface                    | The build in use was made without it. Stays while that build is in use.                     |

4. The user presses Update in T3 when they like. If the interface is not ready, T3 asks a
   second question first; Cancel leaves everything as it is.
5. T3 restarts as X and, for a few seconds, shows the old interface. That interface sees that
   T3 is newer than itself, has the updater **apply** the staged build (one move that swaps the
   folders), and T3 reloads its window. If nothing was staged it says so, prepares and applies.
6. When the build for X fails, the updater starts **one** agent in a T3 chat, with T3's own
   `t3 thread start`, and points it at `REPAIR.md`. It prefers Claude Opus, then Claude Fable,
   then any provider that is ready, then T3's default. It does this once for a version. Then it
   waits for the build the agent's fix produces and stages it.

T3 does not install a downloaded update by itself when it quits: its code switches that off.
An update is only installed when someone asks for it.

## By hand

```sh
U=~/.agents/t3-interface/ember/interface_update.py
/usr/bin/python3 -I $U status      # what is in place, staged for T3, waiting for Load now and kept
/usr/bin/python3 -I $U             # match a changed T3 version only
/usr/bin/python3 -I $U check       # only look for and stage a same-version build
/usr/bin/python3 -I $U rollback    # put the interface from before back (again: forward)
```

**Going back.** `rollback` swaps the folder with `t3-interface.previous`; T3 reloads its window.
Running it a second time undoes it. The interface then notices it is older than T3 and will
fetch the matching build again, so to stay on the old one for a while, also do the next point.

**Switching everything off.** In T3's menu bar choose View > Restore Bundled Frontend. T3 then
shows its own interface and nothing of ours runs any more: the helper and the updater are only
ever started by our interface. That is also the way out if the interface itself is broken; the
menu bar does not depend on it. To remove every trace, delete the `t3-interface*` entries
in `~/.agents/`. To stop GitHub's side, disable the three workflows named above.

**Switching one feature off** in builds while the rest keeps updating: `ember/off.json`, as
`REPAIR.md` describes under "The last resort".

## What cannot be promised

- T3 can be updated from its own menu bar, from another device, or by its startup recovery.
  The interface cannot hold those. It can only put the matching build in place as soon as it
  runs again, and say plainly when there is none.
- In the seconds after such an update, or for as long as no build exists, T3 runs an interface
  built for the version before. Usually that works, because T3 supports clients of other
  versions. If it ever does not even start, the way out is View > Restore Bundled Frontend.
- A repair agent can fail. Then nothing on the Mac has changed and the update stays held, but
  the interface for that version exists only once someone fits it.
- Everything depends on GitHub being reachable, on T3's GitHub sign-in being valid, on the
  workflows staying enabled, and on builds being fetched within the 14 days they are kept.
- `custom` is only as safe as the account that can push to it: whatever is built from it is
  what the Mac runs.
