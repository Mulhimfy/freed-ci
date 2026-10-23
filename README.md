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
