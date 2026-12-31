# IT handoff: update the local planner (31 Dec 2026)

Requested by Tara. Repository: https://github.com/hitproductions/loc-prod-planner

Update the server copy to the latest **`main`**. It must include the merge titled
**"Merge pull request #41 from hitproductions/animations"** (`9514d9e`). It brings in everything
since the October handoffs, so there is no need to apply those first.

**No new settings, credentials, ports or paths.** Same sheet, same Lokal sign-in. If your setup
differs from the steps below, do the same thing your way: pull, rebuild, restart.

**Why it matters:** people have been given access page by page on the sheet's `Access` tab. An
older copy does not understand that. Depending on its version, it either lets people change pages
they should only look at, or stops them from editing pages they should be able to edit.

## What to do

1. Note the current version, in case you need to go back, and check for local changes:

   ```bash
   git rev-parse HEAD
   git status --short
   ```

2. Pull. If step 1 listed changed files, run `git stash` before this and `git stash pop` after.
   `deploy/docker-compose.planner.yml` changed in December, so Git refuses the pull if you edited
   that file on the server. Keep your Lokal sign-in settings in it.

   ```bash
   git fetch origin
   git merge --ff-only origin/main
   ```

3. **Rebuild and restart** `planner`, the way you do now. Rebuild the image; restarting the old
   one is not enough. If you use `deploy/redeploy.sh`, run it **without** `--pull` here: with
   `--pull` it stops without rebuilding when the code is already up to date.

4. The separate read-only copy is no longer used. If `planner-view` is still running, remove it,
   along with its hostname if it has one:

   ```bash
   docker rm -f planner-view
   ```

## Two things that may look wrong

- **"Still not healthy" or "unhealthy" can be a false alarm.** The health check does not sign in,
  so with the Lokal sign-in on it gets a 401. If the planner opens after signing in, it is fine.
- **Do not set any `PLANNER_GOOGLE_*` setting.** Those are for the Google copy. With both sign-ins
  on, saving fails.

## Check after the update

- Signed out, the planner's address sends you to the Lokal sign-in.
- Signed in as a planner, there are four pages: **Overview Calendar**, **Technical Team**,
  **Creative Leads** and **Weekly Due Dates**.
- Saving a change works, and **History** shows who made it.
- An engineer can look but not change anything, and does not see Creative Leads.
- Someone who is on neither the Access tab nor the Engineers tab sees "No access to the planner".
- If Lokal shows the planner **inside** another page (a frame), it will now be blank, because the
  planner refuses to be framed. Opening it at its own address works. Tell Tara if you need the
  frame.

The planner recognizes people by their Lokal login, which must be their Hit email.

The app adds new columns to the **Projects** tab, and a **Time off** tab, by itself when they are
first needed. Do not add, rename or delete them by hand.

## If something goes wrong

Check out the commit from step 1, then rebuild and restart only `planner`. If you have local
changes, `git stash` before and `git stash pop` after. Nothing on the sheet needs undoing.

When it is done, tell Tara the version it is on (`git rev-parse --short HEAD`).
