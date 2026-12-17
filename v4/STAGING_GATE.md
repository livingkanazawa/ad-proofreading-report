# Staging deployment gate (v4-development only)

**Status:** Preparation only. No staging service or credentials have been created; no ChatGPT client has connected.

## Separation requirements
- Create a NEW staging web service (not a new deploy of the existing production service). Pin its Git branch to `v4-development` and disable automatic promotion to production.
- Create a NEW isolated Supabase project for staging; never reuse production `SUPABASE_URL`, keys, user IDs, OAuth settings, access-token hooks, or database.
- Use a distinct HTTPS `MCP_BASE_URL` ending at the staging service root (without `/mcp`).
- Set staging-only `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `MCP_ALLOWED_USER_ID`, `MCP_BASE_URL`, and a unique `REPORT_API_KEY` in the hosting provider's secret settings. Never commit them.
- Only use synthetic fixtures until the user authorizes handling real advertising PDFs and extracted content.

## Preconditions before any public exposure
1. Verify `GET /.well-known/oauth-protected-resource/mcp` returns staging-only OAuth metadata; ensure no production URL appears.
2. Verify anonymous `tools/list` is discovery only; `proofread_advertisement_v4` and `create_proofreading_report` must reject unauthenticated execution.
3. Review OAuth issuer, resource audience, allowed user, JWT algorithm and redirect URIs. Test rejected tokens (wrong issuer, audience, subject, client, expired). Ensure authentication does not depend on production Supabase.
4. Confirm storage is staging-only. The existing `/api/reports/:id` and `/reports/:id` are publicly accessible to anyone possessing an ID; do not use confidential data.
5. Review payload size, rate limits, service logs and retention, especially for customer text and source URLs.
6. Confirm read-only proofreading does not write; saving must be a separate explicit action. Readback mismatch must not trigger an automatic duplicate save.

## Connection acceptance test
- Confirm ChatGPT account/workspace supports adding a custom MCP app; user or workspace admin must authorize the connection.
- Register the staging `https://STAGING_HOST/mcp` endpoint and complete staging OAuth.
- Run `proofread_advertisement_v4` with `test/fixtures/review.json`. Verify structured output, unresolved fields, citations, and no database writes.
- With explicit approval, save one synthetic report via `create_proofreading_report`; check `readback: verified`, fetch by ID, inspect the viewer, and verify no duplicate record.
- Disconnect the custom app and verify revoked access when appropriate.
- Record tested date, deployed commit SHA, staging URL, sanitized test outcomes, and limitations.

## PDF limitation and next implementation
- The MCP tool currently does NOT accept PDF files and does NOT perform OCR or search official websites.
- `tools/prepare_review.py` is a separate local preparation step. Do not claim that attaching a PDF to ChatGPT automatically invokes this pipeline.
- Design an explicitly authorized PDF ingestion path or a ChatGPT-native PDF-to-JSON workflow with privacy boundaries and end-to-end tests.
- Preserve independent evaluation against unseen real PDFs before making accuracy claims.

## No-go criteria
- Production credential reuse; unverified OAuth audience; customer data in Git/CI; unprotected uploads; missing staging isolation; tests failing; unexpected writes.
- Do not merge `main` or deploy to production without a separate explicit user decision.
