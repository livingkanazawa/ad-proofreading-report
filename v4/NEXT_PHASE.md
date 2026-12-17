# v4 next phase: ChatGPT integration and real-world proofreading validation

This document is a development specification, not evidence of implemented features.

## Safety
- Work only on `v4-development`. Never push to `main`, deploy Render, or access production Supabase.
- Do not upload real customer PDFs or their extracted contents to third-party services without explicit authorization.
- Keep existing MCP report-save behavior backwards compatible.

## Milestone 1: testable proofreading pipeline
1. Define a structured input/output contract connecting PDF inventory, advertiser-slot review, official-source verification, proofreading findings, and report saving.
2. Preserve page number, bounding box, original text, proposed correction, confidence, source URLs, timestamps, and review state for each finding.
3. Distinguish extraction confidence, factual verification confidence, and final proofreading verdict. Never infer “all advertisers found” solely from candidate count.
4. Build a deterministic offline end-to-end test with fixtures, including missing advertisers, ambiguous logos, variant kanji, false positives, and source-unavailable cases.
5. Add a human-reviewed ground-truth JSON schema and independent evaluation script. Ensure evaluation fixtures are not used for tuning.

## Milestone 2: ChatGPT-callable interface
1. Inspect existing `mcp.js` tools and define a new non-destructive MCP tool to accept an inventory/approved manifest and return structured findings, or retrieve job results. Do not break `create_proofreading_report`.
2. Do not promise direct PDF upload through MCP unless the transport and authentication actually support it. If uploads are unavailable, document an explicit upload/reference workflow.
3. Add authentication, payload limits, error handling, no-duplicate-write behavior, and tests for unauthorized calls.
4. Do not connect to production endpoints for testing; use isolated mocks or a separately authorized staging environment.
5. Verify end-to-end behavior from a normal ChatGPT client only after the MCP tool is available in an explicitly approved staging deployment.

## Milestone 3: real-world accuracy gate
- On user-provided test PDF, first freeze predictions without looking at the answer key.
- Compare independently against a human-confirmed advertiser manifest and known planted errors.
- Report advertiser recall, false-positive count, per-field factual recall, typo recall, false alarms, OCR CER, and unknown/unverifiable rates.
- Report synthetic and real-world metrics separately.
- Require human review for low-confidence/unknown regions.

## Done criteria
- Node/Python tests and GitHub Actions pass on `v4-development`.
- Documentation explains which features are implemented, mocked, or blocked.
- Commit links and measured results are supplied. No production release or merge without explicit approval.
