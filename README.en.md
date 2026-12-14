# dsh-auto-shutdown

Shut the machine down when a conversation task ends, and make that visible and savable: a switch
under the composer turns it on for exactly this turn, before you send.

![The shutdown switch under the composer](docs/preview.svg)

## Features

- **Visible switch** — a pill under the composer with three states: *Shutdown* / *Off after this
  turn* / *Shutdown countdown 42s*.
- **Chosen before sending** — the promise is bound to the current session and disarms itself after
  one turn, so it can never leak into the next one.
- **Delay and cancellation** — issues `shutdown /s /t <seconds>`; *Cancel shutdown* runs
  `shutdown /a` from the panel.
- **Queue-safe** — by default the machine goes down only once the session is genuinely idle, so
  queued messages finish first.
- **Outcome filter** — trigger on any of `completed`, `aborted`, `error`, `blocked`, `max-tokens`.

## Install

### From GitHub (recommended)

```sh
dsh plugin install github:Lipeinh/dsh-auto-shutdown
```

### Clone and install the local directory

```sh
git clone https://github.com/Lipeinh/dsh-auto-shutdown.git
dsh plugin install ./dsh-auto-shutdown
```

### From the GUI

Open **Plugins → Add plugin** and enter:

```
github:Lipeinh/dsh-auto-shutdown
```

or the absolute path of a local clone.

The row arrives **enabled** and the change applies immediately and survives restarts. The package
has no dependencies and no build step, so `pnpm` is not needed; ignore any peer-dependency warning
during installation.

## Usage

1. Open any session — the *Shutdown* pill appears under the composer.
2. Click it and switch on **Shut down after this turn**; this is the "choose before sending" step.
3. Send your message normally. When the turn ends (`turn/end` in the session log) the pill turns
   into a countdown.
4. *Cancel shutdown* aborts it; the delay selector offers 30 s / 1 min / 3 min / 5 min.

The *Last* line in the panel reports the previous outcome: counting down, executed, cancelled, or
command failed.

## One turn only

Turning it on is a promise for one turn: the `turn/end` handler shuts down once and disarms. The
next turn needs a fresh tick, so a forgotten switch cannot power the machine off the following day.

## Uninstall

Disable the plugin in **Plugins**, or run `dsh plugin remove dsh-auto-shutdown`. Nothing keeps
running afterwards and no power-plan setting is touched. If a countdown is still pending, cancel it
first.

## Configuration

The plugin is declared by the `auto-shutdown` row in `cordis.patch.yml`. A profile override replaces
the whole `config` rather than merging, so restate every field you want to keep:

```yaml
- id: auto-shutdown
  name: 'dsh-auto-shutdown'
  config:
    enabled: true            # false counts down without running the command
    command: 'shutdown /s /t {seconds} /c "DSH task finished, shutting down"'
    cancelCommand: 'shutdown /a'
    delaySeconds: 60         # 5–3600
    on: [completed]          # completed / aborted / error / blocked / max-tokens
    requireIdle: true        # only once this session is genuinely idle
    remember: true           # persist the per-session switch under the DSH data directory
```

## Compatibility

- The Host half listens for `turn/end` through `ctx.on('session/event')` and registers
  `/api/dsh-auto-shutdown/*` through `ctx.connection.fetch`; the browser half is a hand-written
  `__ModuleLoader__` factory registered into `conversation.composer.dock`.
- No Harness Client package is imported, nothing outside the component writes the DOM (the panel is
  portalled to `document.body`), styles use only `--dsw-alias-*` theme tokens, and the copy is
  English + Chinese.
- The default command is Windows `shutdown`; on other platforms replace `command` /
  `cancelCommand` accordingly (e.g. macOS `osascript -e 'tell app "System Events" to shut down'`).

## Development

```sh
node test/host-logic.test.mjs
```

Twelve cases: config validation, one-turn promise, queue blocking, outcome filter, giving up when
`whenIdle` stalls, failure reporting, and more.

## License

MIT
