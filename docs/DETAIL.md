# Shut down after a turn

A small switch sits under the composer. Turn it on before sending, and when this turn ends
(`turn/end` in the session log) the machine shuts down after the configured delay. Leave it off
and the switch stays quiet.

## What it looks like

The pill sits under the composer (`conversation.composer.dock`, on the same row as the context
meter). Clicking it opens a panel floating above the pill, portalled to `document.body` because a
transformed ancestor in the composer would otherwise capture `position: fixed` — the host's own
panels do the same. `Esc` or a click outside closes it.

| State | Appearance | Meaning |
| --- | --- | --- |
| Off | grey dot, "Shutdown" | This turn will not shut the machine down |
| On | brand dot, "Off after this turn" | This turn will |
| Counting down | warning dot, "Shutdown countdown 42s" | The command is issued; "Cancel shutdown" aborts it |

The panel switches the promise, changes the delay, cancels the countdown, and shows the last
outcome (counting down / executed / cancelled / command failed). The UI reconciles with the host
every three seconds, so a promise that just fired disarms on screen instead of staying on.

## Why `conversation.composer.dock`

The choice has to be available *before* sending and the state has to be visible at a glance, so it
registers into `conversation.composer.dock` — the band beneath the composer card that the host
already allocates, next to the context meter. It never squeezes the editor.

## One turn only

Turning it on is a promise for one turn: the `turn/end` handler shuts down (or dry-runs) once and
then disarms. The next turn needs a fresh tick, so a forgotten switch cannot shut the machine down
the following day.

## Queued messages

`requireIdle` defaults to `true`: shutdown runs only when the session has no queued input, no open
turn, and its agent is not `running`. A queue therefore drains before the machine goes down.

## Delay and cancellation

On Windows the command is `shutdown /s /t <seconds> /c "..."`, 60 seconds by default. Within that
window the panel's **Cancel shutdown** button runs `shutdown /a` and clears the countdown; the
system tray prompt and a manual `shutdown /a` work too. The **Delay** selector offers 30 s / 1 min /
3 min / 5 min, and the config accepts any integer from 5 to 3600.

## Configuration

The `auto-shutdown` row in `cordis.patch.yml`:

| Field | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | `false` counts down without running the command — good for a trial run. |
| `command` | `shutdown /s /t {seconds} /c "..."` | Shutdown template; `{seconds}` is replaced by the delay. |
| `cancelCommand` | `shutdown /a` | Cancellation command. |
| `delaySeconds` | `60` | Delay in seconds, 5–3600. |
| `on` | `['completed']` | Turn outcomes that trigger: `completed`, `aborted`, `error`, `blocked`, `max-tokens`. |
| `requireIdle` | `true` | Only shut down once the session is genuinely idle. |
| `remember` | `true` | Persist the per-session switch state under the DSH data directory. |

## Limitations

- Profile-scoped only: it does not change power plans or handle sleep/hibernate.
- Shutdown runs as the host process; if system policy forbids it, the panel shows the command's
  failure text.
- Client calls go through the same-origin `/api/dsh-auto-shutdown/*` routes, which are owner-only.
