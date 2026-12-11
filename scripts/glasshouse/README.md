# Glasshouse score

Score a feature from any checkout of this fork with its dependencies installed. These two lines add
this folder to it and check only your claims; leave the folder out of your commit.

```sh
git fetch https://github.com/Artic0din/t3code.git glasshouse && git restore --source FETCH_HEAD scripts/glasshouse
node scripts/glasshouse/score.ts --only D6,D8
```

[Glasshouse](https://www.harssha.com/blog/glasshouse.md) is the dashboard this fork rebuilds. An
audit turned the post into 106 claims. This folder checks every one of them against the real app.

```sh
node scripts/glasshouse/score.ts                # all 106, about four minutes
node scripts/glasshouse/score.ts --only D6,D8   # a fast loop
node scripts/glasshouse/score.ts --final --dist <folder>   # also requires 96 of 106, proven on that build
node scripts/glasshouse/app.ts                  # the same app in a browser window, until Ctrl-C
node scripts/glasshouse/app.ts --screenshots ~/somewhere   # light and dark pictures, outside the repository
node scripts/glasshouse/self-test.ts            # breaks things and expects the score to notice
```

`--dist <folder>` gives either command a built web app, so that what gets installed is what gets
tested. The report names the bundle that the browser checks ran on, and the full result is in
`.t3/glasshouse/score.json`. A checkout holds one run at a time.

## What counts

A claim scores when its check is green **and** `live-proof.json` says it was seen in the installed
app. Ten claims were dropped and never count, so 96 is the ceiling: see [IMPOSSIBLE.md](IMPOSSIBLE.md).
The command fails when

- a claim in `ratchet.json` is red, or a feed claim's fixture half is;
- a check is missing, skipped, or ends in ERROR;
- an id was taken out of `ratchet.json`, or a proof out of `live-proof.json` (git history remembers,
  so a full run needs a full clone);
- the run was not isolated;
- the checkout changes the server or the desktop shell, which are stock in the installed app.

Red is a verdict about the app. ERROR is trouble with the machinery, and never counts as either.

## Isolation

The app runs on a throwaway home with scripted agents, so it costs nothing and touches nothing. The
command runs itself again with a fake `HOME`. On macOS a kernel sandbox also kills every process that
opens or changes a file in `~/.t3`; each run first proves this on a canary. Elsewhere it watches the files
its processes have open. The browser reaches only the run's own servers, so a given bundle cannot
talk to the private feeds it knows.

## Make a claim green

1. Run `node scripts/glasshouse/score.ts --only <id>` and read why it is red. `GLASSHOUSE_SHOTS=<folder>` also
   saves a picture of the failed page.
2. Build the feature. Leave the check alone: it asserts what a person sees, by role and text. Shared
   locators are in `selectors.ts`.
3. Add what is green now with `--update-ratchet`, which needs a full run that passes and never
   removes an id.
4. Install it, look, and add a line to `live-proof.json`.

Checks live in `checks/`, one per claim, named in `claims.json`. `t` is the toolbox in `harness.ts`.

## Live proof

```json
{
  "id": "N1",
  "commit": "356281b828",
  "bundle": "the bundle hash of the installed build",
  "date": "2026-12-11",
  "kind": "view",
  "seen": "One plain sentence of what was seen."
}
```

`kind` must equal the claim's `proof`. `bundle` is the hash that `score.json` reports for a `--dist`
folder; it leaves out `workspace-feeds.json`. `--final` counts only proofs of the bundle it tests. A `data` proof also names its real `source`; a record
posted by hand is none.

D14 to D17, D25 and L7 have no check that can look, so their record must let another person repeat
it. None of these fields may be empty:

```json
"evidence": {
  "checked": "What was checked.",
  "when": "2026-12-12",
  "against": "The build or server it was checked on.",
  "repeat": "The command or the steps to run again.",
  "result": "What they showed."
}
```

This repository is public: no private names, hosts or data.

## Feeds

Feed claims have two halves. Fixture feeds show that the code works, and that half is held by the
ratchet from today. The claim itself stays red until the bundle under test has a feed, which takes
both

- `workspace-feeds.json`, `{"version":1,"origin":"https://..."}`, in the `--dist` folder, or in
  `.t3/glasshouse/` without `--dist`; and
- the `VITE_WORKSPACE_*_PATH` variables, built into that folder, or in an env file that the web
  build reads.

Both are private, so a feed claim is only green on a machine that has them. The score never
calls a private feed.
