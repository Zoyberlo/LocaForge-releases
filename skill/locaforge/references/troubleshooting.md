# When the command says no

Read the `error` text first: it is written to be passed on. What each case means and what you do:

| What you see | What it means | What to do |
|---|---|---|
| "LocaForge is running, but it was started before this command existed" (exit 3) | The person's LocaForge window is an older start | Ask them to close or restart LocaForge, then run the command again. Never close it yourself |
| "LocaForge (or another program) on port … took the connection but didn't answer" (exit 1) | The LocaForge window is busy with long work (an extraction, an install) | Wait until it is done, then run the command again. Never close it yourself |
| "--… is not a flag of this command" (exit 2) | A misspelled flag; `flags` lists the real ones | Fix the flag. `--name value` and `--name=value` both work |
| `needPython: true` (exit 3) | A Unity game, and LocaForge has no Python yet | Ask the person to open LocaForge and accept its Python install (one click, about 60 MB) |
| `needKey: true` (exit 3) | An encrypted Unreal game whose key isn't in its exe | The person opens the game's page in LocaForge → Text: it reads the key from the running game |
| "no text was found offline" | The game creates or downloads its text while running | Say so. LocaForge's window has a runtime capture for Unity; that is the person's step |
| "several games match" + `games` | Your name fits more than one game | Use the `appid` from the list |
| "this folder is not one of the games LocaForge lists" | A game outside Steam | Add `--appid <a short id>`; use the same folder and id every time |
| "this game takes a translation in place of one of its languages" + `slots` (exit 3) | A slot must be chosen | Ask the person which language may give way; `install --slot <code>` |
| `rejected: stale` for many lines | The game's text changed since your batch, or you edited ids | `lines` again. Never guess an id |
| `rejected: protected` | A person's or a proofread line (a stale one too) | Leave it. Report it to the person if you think it is wrong |
| "LocaForge doesn't translate into Russian…" (exit 2) | A Russian target or slot | Choose another slot. This is not negotiable |
| A command hangs for minutes on `extract` | A big Unity game is being read | Wait; it is working. Do not start a second one |

## Things that are never the fix

- Editing files under LocaForge's `projects/` folder or the game's folder by hand.
- Calling LocaForge's HTTP API directly to save lines or tick proofreading stages.
- Re-running `install` over and over when the game shows no change: check the slot's language is selected in the game,
  then tell the person what was written and where (the `install` answer names the file; `status` says whether it is in).
- Marking a problem as solved because the command stopped complaining. If you changed a line only to silence a check,
  say so.
