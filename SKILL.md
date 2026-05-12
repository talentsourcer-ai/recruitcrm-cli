---
name: recruitcrm
description: Connect Claude Code, Codex, OpenCode, OpenClaw, Hermes Agent, and other local AI agents to RecruitCRM through a structured JSON CLI for candidates, contacts, companies, jobs, deals, placements, notes, tasks, and custom fields.
---

# RecruitCRM CLI

Use this skill when Claude Code, Codex, OpenCode, OpenClaw, Hermes Agent, or another local AI agent needs to interact with RecruitCRM. The CLI is the preferred interface because it returns structured JSON and handles RecruitCRM API quirks such as candidate client-side filters and custom-field search bodies.

## Operating Rules

- Use `recruitcrm` commands instead of ad-hoc HTTP calls when possible.
- Prefer compact JSON for agent parsing; add `--pretty` only when showing results to a human.
- Never ask the user to paste API keys into chat.
- If auth is missing, ask the user to run `recruitcrm auth token set` locally.
- Use returned slugs for follow-up `get`, `update`, and relationship commands.
- Always inspect `success` before reading `data`; failed commands still return JSON and exit non-zero.
- For write operations, create JSON payload files under `.recruitcrm-agent/` and pass them with `--from-file`.
- Do not put secrets or private credentials in generated payload files.

## Installation

Install the CLI:

```bash
npm install -g @talentsourcer/recruitcrm-cli
```

Install this skill with skills.sh:

```bash
npx skills add talentsourcer-ai/recruitcrm-cli
```

## Auth Setup

Check whether auth is configured:

```bash
recruitcrm auth status
```

Configure a token without exposing it to the agent:

```bash
RECRUIT_CRM_API_KEY=your_api_key recruitcrm auth token set
```

`auth token set` validates credentials before saving them with a lightweight `GET /candidates?limit=1` request. If the user needs offline setup, they can add `--no-validate`.

Or pipe the token from a local secret manager:

```bash
printf '%s' "$RECRUIT_CRM_API_KEY" | recruitcrm auth token set
```

Auth resolution order is `--api-key`, `RECRUIT_CRM_API_KEY`, local `.env`, then saved user config at `~/.config/recruitcrm-cli/config.json`.

The official API base URL is `https://api.recruitcrm.io` and endpoints are under `/v1`. The CLI default is `https://api.recruitcrm.io/v1`; if `--base-url https://api.recruitcrm.io` is passed, `/v1` is added automatically.

Verify credentials with a lightweight request:

```bash
recruitcrm request GET /candidates?limit=1
```

## Upgrade

Upgrade the CLI:

```bash
recruitcrm upgrade
```

After the npm package is updated, the command asks whether to update/reinstall this skill from `talentsourcer-ai/recruitcrm-cli`.

For non-interactive agent runs, use:

```bash
recruitcrm upgrade --yes
```

Use `--no-skills` to skip skill reinstall, `--skills` to reinstall without prompting, `--global` to pass `--global` to skills.sh, and `--dry-run --pretty` to inspect the planned commands without running them.

## JSON Response Contract

Successful commands return:

```json
{
  "success": true,
  "schemaVersion": "recruitcrm-cli/v1",
  "resource": "candidates",
  "action": "search",
  "count": 3,
  "data": [],
  "rateLimit": {
    "limit": "60",
    "remaining": "59"
  }
}
```

Failed commands return JSON and exit non-zero:

```json
{
  "success": false,
  "schemaVersion": "recruitcrm-cli/v1",
  "error": {
    "name": "ApiError",
    "message": "Unauthorized",
    "status": 401,
    "details": {},
    "rateLimit": {}
  }
}
```

Agent parsing rules:

- Use `data` as the primary result.
- Use `count` for list/search result size when present.
- Use `pagesFetched` for `--all` and `search-all` calls.
- Use `filters` to audit requested filters and actual API filters.
- Use `rateLimit.remaining` to decide whether to pause before follow-up calls.
- List/search commands summarize common entities; `get` and `request` return fuller API payloads.

## Candidate Commands

Basic API-backed search:

```bash
recruitcrm candidates search \
  --country Philippines \
  --position Engineer \
  --limit 20
```

List candidates without search filters:

```bash
recruitcrm candidates list --limit 25
```

Advanced sourcing with client-side filters:

```bash
recruitcrm candidates search-all \
  --country Philippines \
  --city Manila \
  --skills-all React,TypeScript \
  --experience-min 3 \
  --max-pages 5
```

Get a full candidate profile:

```bash
recruitcrm candidates get <candidateSlug> --include-notes --include-activities
```

Update a candidate from JSON:

```bash
recruitcrm candidates update <candidateSlug> --from-file .recruitcrm-agent/candidate-update.json
```

Create a candidate from JSON:

```bash
recruitcrm candidates create --from-file .recruitcrm-agent/candidate.json
```

Apply a candidate to a job:

```bash
recruitcrm candidates apply-to-job <candidateSlug> --job <jobSlug>
```

Older job-application flow:

```bash
recruitcrm candidates add-to-job <candidateId> --job <jobId> --stage Applied
```

## Contacts, Companies, And Jobs

```bash
recruitcrm contacts search --company-slug <companySlug> --limit 50
recruitcrm contacts get <contactSlug>
recruitcrm companies list --name "Acme"
recruitcrm companies get <companySlug>
recruitcrm jobs list --status Open --limit 25
recruitcrm jobs get <jobSlug>
recruitcrm deals search --limit 25
recruitcrm placements list --limit 25
recruitcrm invoices list --limit 25
```

Create and update commands use JSON payloads:

```bash
recruitcrm contacts create --from-file .recruitcrm-agent/contact.json
recruitcrm companies update <companySlug> --from-file .recruitcrm-agent/company-update.json
recruitcrm jobs update <jobSlug> --from-file .recruitcrm-agent/job-update.json
```

## Custom Fields

Get field names mapped to field IDs:

```bash
recruitcrm custom-fields map --entity candidate
```

Search candidates with custom fields:

```bash
recruitcrm candidates search \
  --country Philippines \
  --custom-field 9:contains:React
```

The `--custom-field` format is `fieldId:filterType:value`. It can be repeated.

When `--custom-field` is present, the CLI sends custom fields in the request body and avoids combining normal filters in the URL. Standard filters requested by the user are applied client-side to match the RecruitCRM/Postman behavior used by the production integration.

## Raw Requests

Use raw requests only when a first-class command is missing:

```bash
recruitcrm request GET /notes?limit=10
recruitcrm request POST /notes --from-file .recruitcrm-agent/note.json
```

## Search Strategy

- Start broad with API-supported filters such as `country`, `state`, `position`, `updated-from`, and `company-slug`.
- Refine locally with candidate-only filters such as `city`, `skills-all`, `skills-any`, and experience ranges.
- Use `search-all --max-pages <n>` when client-side filters need more than one API page.
- Review candidate details before updates, job applications, or outbound workflows.
