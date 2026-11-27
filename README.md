# freed-ci

Build and Google Play publishing runner for **FREED: Prison Escape & Rescue** (`app.freed.com`).

This repository holds workflows only. Each run checks out the private game repository with a
read-only deploy key, builds the signed release bundle with the upload key from this repo's
secrets, and talks to the Google Play Developer API with a one-hour keyless token (GitHub OIDC →
Workload Identity Federation). No Google key file exists anywhere.

```sh
gh workflow run play.yml -R Mulhimfy/freed-ci -f action=check
gh workflow run play.yml -R Mulhimfy/freed-ci -f action=bundle -f track=alpha
gh workflow run play.yml -R Mulhimfy/freed-ci -f action=promote -f from=alpha -f track=production
```

## Device test (before a release)

`device-test.yml` (input `ref`: branch, tag or full commit of the game repo) runs the web checks (typecheck,
unit tests, production build, headless-Chrome smoke test) and installs the release APK, built with R8 as in
the store build, on Android emulators (API 30 and 35): boot, every native plugin through the bridge,
pause / resume / back, a restart keeping the save, launch-to-first-frame times and a logcat scan
(`ci/device.sh`, probes in `ci/cdp.mjs`). The public page shows PASS / FAIL / INFO lines only; logs and
screenshots are uploaded encrypted with the `ARTIFACT_KEY` secret.

```sh
gh workflow run device-test.yml -R Mulhimfy/freed-ci -f ref=main
bash tool/fetch.sh <run-id>        # decrypts into /root/.cache/freed-ci-<run-id>/ (key in ~/.config/freed-ci)
```

