---
name: workflows-guide
description: Gates and conventions for the workflow_* playbook library. Use before running the steps of a workflow from workflow_get, when saving a procedure with workflow_create or workflow_create_temp, when promoting or discarding a draft, and before calling workflow_delete. Covers version pinning (drafts can win an unversioned lookup), step placeholders, and the user-confirmed delete.
license: Apache-2.0
metadata:
  author: cyanheads
  version: "1.2"
---

## Scope

A library of named, versioned playbooks stored as YAML in a local directory. The server stores and returns them; it never runs a step. You run each step through your own tools. Nothing checks a step's `server` or `tool` against anything that exists, so a stored step can name a server you don't have or a tool that has since been renamed. No API key.

Reach for it when the user asks to run a saved procedure, to keep a procedure for reuse, or names a workflow. It does not schedule, execute, or record runs.

## Identifiers

| Identifier | Comes from | Taken by |
|:-----------|:-----------|:---------|
| `name` | a `workflow_list` row, or the part of a create tool's `key` before its final `@` (never pass the whole key as `name`) | `workflow_get`, `workflow_delete` — exact and case-sensitive after trimming: `Deploy` and `deploy` are two workflows |
| `version` | the same row, or the part of the `key` after its final `@`, in canonical semver (`v2.0.0+build.5` is stored as `2.0.0`) | `workflow_get`, `workflow_delete` |
| a draft's name and version | the `key` from `workflow_create_temp` or a `temp` row from `workflow_list` with `source: "temp"` or `"all"` | `workflow_get`, `workflow_delete` |
| a step's `name` | the author | `{{steps.<name>.output…}}` placeholders in later steps |
| `filePath` | the create tools | no tool — it is where the YAML file lives |

To find a lost draft, use `workflow_list` with `source: "temp"` and no category filter. The default list and every nonblank category filter exclude drafts. Use `source: "all"` to compare versions across sources. If two files declare the same name and version, the permanent entry takes precedence over a draft.

## Gates

- **Pin the version.** Without `version`, `workflow_get` and `workflow_delete` resolve the highest version across permanent workflows and drafts together: a draft at 1.1.0 wins over a permanent 1.0.0. Pass the version from the `workflow_list` row or the create `key`, and check `source` in the `workflow_get` result before running — `temp` means you are holding a draft.
- **Map every step before running any.** Match each step's `server` and `tool` to a tool you actually have. If one has no match, tell the user which step before starting, not halfway through.
- **Fill inputs before the first step.** Resolve each `{{input.<name>}}` from the request or context and ask the user for any you can't. The server returns placeholders verbatim and never resolves them.
- **Leave confirmation to the user.** Each `workflow_delete` prompt names one `name@version`, source and file. Stop on `cancelled` unless the user asks again. If the client cannot show the prompt (`client_capability_missing` or `-32021`), tell the user nothing was deleted. Never bypass the prompt by deleting a file yourself.
- **Recheck a missing version.** On `version_not_found`, compare the available versions with the user's request. Never drop the pin to retry a delete. A failed recheck consumes the confirmation. A different target needs its own prompt.
- **Revise a permanent workflow at a higher version.** Invalid YAML drops out of the index, but its file can still block a create at the same path. Check the server log if an expected workflow disappears.

## Step placeholders

Step `params` are stored exactly as written. Workflows rely on these conventions between author and runner; the server enforces none of them:

| Form | Meaning |
|:-----|:--------|
| `{{input.<name>}}` | a per-run value the runner supplies |
| `{{steps.<step name>.output.<field>}}` | a field of an earlier step's result, addressed by that step's `name` |
| `forEach: "{{steps.<step name>.output.<list>}}"` with `{{item.<field>}}` in the same step's params | run the step once per element; `item` is the current element |

Filters such as `| slice: 0, 3`, `| slugify`, or `{{now | date: 'YYYY-MM-DD'}}` also appear. Read them as the author's intent and carry it out yourself.

## Workflows

**Run a saved workflow.** Call `workflow_list` with `query` (a substring of the name or description), `category` (a substring), or `tags` (each must equal a whole tag, ignoring case: `pub` does not match `pubmed`). Pick the row, call `workflow_get` with its name and version, apply `globalInstructions` when it is not null, then run the steps in order through your tools, carrying each output forward.

Use the name exactly as listed. The index trims surrounding whitespace from names, categories and tags, preserving case and internal spaces. A blank tag filter matches nothing.

**Save a procedure.** Write one step per tool call: `server` is the server's name as you see it, `tool` its exact tool name, literal `params` for values fixed on every run, and `{{input.<name>}}` for values that change. Give a step a `name` when a later step reads its output. Reuse a category spelling `workflow_list` already shows. `already_exists` means that name and version are taken; a revision goes in at a higher version.

Blank step names, actions, descriptions and `forEach` values are omitted. A heading that falls back to the action or tool doesn't give the step a name for placeholders.

**Draft, then promote or discard.** `workflow_create_temp` writes a draft without a category. Writing the same key overwrites the draft (`status: "overwritten"`). Drafts persist until deleted. Read and keep the definition before promotion. Neither create tool can take a key indexed under the other source.

1. To keep the version, call `workflow_delete` with the draft's name and version. Only after a confirmed deletion with no successor notice, call `workflow_create` with that name, version and a category.
2. To keep the draft until the permanent copy exists, use `workflow_create` at a higher version. Pin the draft's original version if the user wants it removed.

To discard a draft, `workflow_delete` it at its version.
