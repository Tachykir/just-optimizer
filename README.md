# Just Optimizer

A build optimizer for **Just Loot**: it searches for the best builds by
fighting thousands of battles on the game's own combat code.

- **Arena** - 1v1, lineups, 3v3, a League of generated lineups
- **Depth**, **Hunt** (from your own items, read from screenshots)
- **Dungeons**, **Raid Wars**, the **World Map** bosses

It runs on your own computer, in your browser: no account, no server.
Use it on its own, or as an add-on inside
[Just Build](https://github.com/Tachykir/just-build-community).

> Fan-made, not affiliated with Marlo Interactive or Just Loot. The
> combat engine in `server/battle-sim` is the game's own code, used to
> simulate fights exactly as the game does.

---

## Run it on its own

You need only **Node.js 18 or newer** (https://nodejs.org, the LTS
installer). There is nothing to install with npm.

1. Download this repository (Code -> Download ZIP, unpack it) or
   `git clone https://github.com/Tachykir/just-optimizer.git`.
2. Windows: double-click **`start-optimizer.bat`**. Anywhere else, in a
   terminal in this folder:
   ```
   node tools/optimizer/server.js
   ```
3. Open http://localhost:7317 and wait for the engines to start (reload
   the page if it opened before the optimizer was up).

Options, for both: `--workers 6` (how many engines - each takes about
200 MB of RAM; default: processor cores minus one), `--port 7400`.

Results are kept in `tools/optimizer/results/`.

## Add it to Just Build

1. Copy the **`tools`** folder of this repository into your
   `just-build-community` folder, next to `desktop`, `server` and
   `public`. Only `tools` - the rest is already there.
2. In its `desktop` folder, build or start the app again:
   `npm run dist:win` (installer) or `npm start`.

Just Build Offline then has an **Optimizer** tab (also Ctrl+2). To take it
out, delete `tools` and build again. Keep both repositories up to date
together: the add-on uses Just Build's copy of the combat engine.

## Good to know

| Problem | Fix |
| --- | --- |
| `node` is not recognized | Install Node.js and open a new terminal. |
| Slow, or out of memory | Fewer engines: `--workers 2`. |
| The port is taken | `--port 7400`, then open http://localhost:7400. |

Builds go both ways: paste a Just Build export code to start from it, and
copy a result's code back into Just Build.

How it searches, every mode and setting:
[tools/optimizer/README.md](tools/optimizer/README.md).

```
tools/optimizer/    the optimizer (this folder is the add-on)
server/battle-sim/  the game's combat engine and data
server/wiki/, public/js/   the game data and the item reader it uses
```
