# Glasshouse score

[Glasshouse](https://www.harssha.com/blog/glasshouse.md) is the dashboard this fork rebuilds. An
audit turned the post into 106 claims. This folder checks every one of them against the real app.

```sh
vp run glasshouse:score                 # all 106, about three minutes
vp run glasshouse:score --only D6,D8    # a fast loop
vp run glasshouse:score --final         # also requires 106 of 106, proven on one installed build
vp run glasshouse:app                   # the same app in a browser window, until Ctrl-C
vp run glasshouse:app --screenshots ~/somewhere   # light and dark pictures, outside the repository
node scripts/glasshouse/self-test.ts    # breaks a feature and expects the score to notice
```

`--dist <folder>` gives either command a built web app, so that what gets installed is what gets
tested. The full result is in `.t3/glasshouse/score.json`.

## What counts

A claim scores when its check is green **and** `live-proof.json` says it was seen in the installed
app. The command fails when

- a claim in `ratchet.json` is red, or a feed claim's fixture half is;
- a check is missing, skipped, or ends in ERROR;
- an id was taken out of `ratchet.json` (git history remembers);
- the run was not isolated;
- the checkout changes the server or the desktop shell, which are stock in the installed app.

Red is a verdict about the app. ERROR is trouble with the machinery, and never counts as either.

## Isolation

The app runs on a throwaway home with scripted agents, so it costs nothing and touches nothing. The
command runs itself again with a fake `HOME`. On macOS a kernel sandbox also kills every process that
opens or changes a file in `~/.t3`; each run first proves this on a canary. Elsewhere it watches the files
its processes have open.

## Make a claim green

1. Run `vp run glasshouse:score --only <id>` and read why it is red. `GLASSHOUSE_SHOTS=<folder>` also
   saves a picture of the failed page.
2. Build the feature. Leave the check alone: it asserts what a person sees, by role and text. Shared
   locators are in `selectors.ts`.
3. Add what is green now with `--update-ratchet`, which never removes an id.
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
folder; it leaves out `workspace-feeds.json`. A `data` proof also names its real `source`; a record
posted by hand is none. This repository is public: no private names, hosts or data.

## Feeds

Feed claims have two halves. Fixture feeds show that the code works, and that half is held by the
ratchet from today. The claim itself stays red until the bundle to install has a feed, which the
score learns from

- `workspace-feeds.json`, `{"version":1,"origin":"https://..."}`, in the `--dist` folder or in
  `.t3/glasshouse/`; or
- the `VITE_WORKSPACE_*_PATH` variables in an env file that the web build reads.

Both are private, so a feed claim is only green on a machine that has one of them. The score never
calls a private feed.
