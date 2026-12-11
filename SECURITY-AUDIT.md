# Security Audit

- **Last audit:** 2026-12-09 (AI-assisted, Claude, iterative loop)
- **Audited commit:** 665cedeef2a9ab0971b4b342f4919f0b9640278f
- **Result:** clean with accepted risks
- **Method:** see AUDIT-PROMPT.md template (checklist + fix-until-clean loop)

## Findings fixed
| # | Severity | Area | Summary | Fix commit |
|---|----------|------|---------|------------|
| 1 | Low | CI | `docs.yml` used mutable action tags (`@v7`, `@v6`); pinned to commit SHAs like the other workflows | 665cede |
| 2 | Low | Docker | Compose services now drop all capabilities (app) and set `no-new-privileges` (app and tunnel) | 665cede |
| 3 | Hardening (no exposure when self-hosted) | Workspaces | About 130 queries on the eight `workspace_id` tables relied on there being one workspace. Each now names `workspace_id` through the handle's workspace, and `test/workspace-guard.test.ts` and `test/workspace-isolation.test.ts` fail on a miss. Needed before any multi-workspace (managed) use; see `docs/MANAGED.md`. | branch `hosted-edition` |
| 4 | Design review (managed edition control plane, not part of a self-hosted install) | Multi-tenant | New: process per workspace, loopback-only with a per-process HMAC proof bound to workspace, mode, method and path; master key never in a workspace process; tenant resolved before any handler and enforced by `test/managed-routes.test.ts`; anonymous hostname mode reads no session; operator routes cannot open a workspace. Reviewed by tests, not yet by an outside review. Known gaps listed in docs/MANAGED-CONTROLPLANE.md: email-link sign-in only, all-powerful API tokens, in-memory rate limits | (this commit) |
| 5 | Customer-held keys and send queue (managed edition) | Key handling | Workspaces are the passphrase vault; the service holds no workspace key (tests: the master key and the old derived keys open nothing; locked workspace answers no data; delete removes wrapped key, files and envelopes). Send queue: envelopes sealed to a key only the send worker holds; counts-only operator view; deleted after send, failure, cancel, expiry, shred. Accepted and documented: a compromised operator with root can capture keys while a customer is unlocked or serve changed client code; queued posts and their credentials are readable by the send worker. Not yet reviewed by an outside party | (this commit) |

## Accepted risks (do not re-raise)
- `install.sh` downloads the `main` branch tarball over HTTPS without a checksum (same trust as the repository itself); Node.js downloads are verified against published checksums.
- `compose.yaml` uses `cloudflare/cloudflared:latest`, so the tunnel stays current; Dependabot cannot track it.
- SmartPost file addresses (https only, from the connected vendor) are fetched with redirects allowed; only image/video types are passed on.
- Rate limits key on `cf-connecting-ip`; the app binds to loopback by default and Docker publishes no ports, so only the Cloudflare tunnel reaches it.
- Items already listed under "What is not protected" in SECURITY.md.

## Owner action required
- Branch protection on `main` is the owner's call (currently a required `check` status is reported on push).
- Open Dependabot branches: #3 (node 24-slim to 25-slim, an odd-numbered non-LTS release; keep Node 24 unless wanted) and #4 (@types/node 24 to 26, major; does not match the Node 24 runtime). Left as is.
- Optional: pin the Dockerfile base image and cloudflared by digest.

## History
| Date | Commit | Passes | Result |
|------|--------|--------|--------|
| 2026-12-09 | 665cedeef2a9ab0971b4b342f4919f0b9640278f | 2 | clean with accepted risks |
