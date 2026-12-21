/**
 * @fileoverview Tool definition for listing workflows from the index.
 * @module mcp-server/tools/definitions/workflow-list
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import * as semver from 'semver';
import { escapedNoticeTrailer } from '@/mcp-server/tools/escaped-notice-trailer.js';
import { getWorkflowIndexService } from '@/services/workflow-index/workflow-index-service.js';

const WorkflowSummary = z
  .object({
    name: z.string().describe('Workflow name.'),
    version: z.string().describe('Workflow version (semver).'),
    source: z.enum(['permanent', 'temp']).describe('Indexed source of this version.'),
    description: z.string().describe('One-line description of the workflow.'),
    author: z.string().describe('Workflow author.'),
    category: z.string().optional().describe('Workflow category.'),
    tags: z.array(z.string()).optional().describe('Tags associated with the workflow.'),
    tools: z
      .array(z.string())
      .optional()
      .describe(
        'Unique server/tool pairs used by this workflow (only present when includeTools is true).',
      ),
  })
  .describe('Summary of a single workflow entry.');

/** List indexed versions with their source so a caller can pin the matching entry. */
export const workflowList = tool('workflow_list', {
  title: 'List Workflows',
  description:
    'List permanent workflows by default. Set source to "temp" for drafts or "all" for both. Filter by category (case-insensitive substring, permanent only), tags (all required) and a keyword query on names and descriptions. Filters combine with AND. Set includeTools to true for unique <server>/<tool> pairs per match. Pass a row’s name and version together to workflow_get or workflow_delete.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },

  input: z.object({
    source: z
      .enum(['permanent', 'temp', 'all'])
      .optional()
      .describe(
        'List permanent workflows (default), temporary drafts ("temp"), or both ("all"). Each name and version appears once, with permanent files taking precedence.',
      ),
    query: z
      .string()
      .optional()
      .describe(
        'Keyword filter matched case-insensitively against each workflow name and description. A workflow matches if either field contains the query. Leading and trailing whitespace is ignored. Omit to skip keyword filtering.',
      ),
    category: z
      .string()
      .optional()
      .describe(
        'Match a case-insensitive substring of the category. Surrounding whitespace is ignored. A nonblank filter excludes drafts. Omit to return all categories.',
      ),
    tags: z
      .array(z.string())
      .optional()
      .describe(
        'Filter to workflows that have all of these tags. Matching is case-insensitive and trims surrounding whitespace. Any blank entry matches no workflows. Omit or pass an empty array to skip tag filtering.',
      ),
    includeTools: z
      .boolean()
      .optional()
      .describe(
        'When true, each result includes a unique list of server/tool pairs used across its steps.',
      ),
  }),

  output: z.object({
    workflows: z
      .array(WorkflowSummary)
      .describe(
        'Matching workflows, sorted by name, then by semver precedence descending (a release before its prereleases).',
      ),
    totalCount: z.number().describe('Total number of matching workflows.'),
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance when no workflows match — echoes the applied filters and suggests how to broaden.',
      ),
  },

  // The notice echoes the caller's filter text.
  enrichmentTrailer: { notice: escapedNoticeTrailer },

  handler(input, ctx) {
    const svc = getWorkflowIndexService();

    const { includeTools, source = 'permanent' } = input;
    // Trim once so matching and the empty-result echo use the same values. A blank query or
    // category means "no filter"; a blank tag stays in the AND set and matches nothing.
    const query = input.query?.trim() || undefined;
    const category = input.category?.trim() || undefined;
    const tags = input.tags?.map((t) => t.trim());
    const keyword = query?.toLowerCase();
    const categoryFilter = category?.toLowerCase();
    const requiredTags = tags?.map((tag) => tag.toLowerCase());
    const results: z.infer<typeof WorkflowSummary>[] = [];
    let hasSourceEntries = false;

    for (const entry of svc.index.values()) {
      const entrySource = entry.isTemp ? 'temp' : 'permanent';
      if (source !== 'all' && source !== entrySource) continue;
      hasSourceEntries = true;

      const wf = entry.workflow;

      if (
        keyword &&
        !wf.name.toLowerCase().includes(keyword) &&
        !wf.description.toLowerCase().includes(keyword)
      )
        continue;
      if (categoryFilter && (entry.isTemp || !wf.category?.toLowerCase().includes(categoryFilter)))
        continue;
      if (requiredTags?.length) {
        const stored = new Set(wf.tags?.map((tag) => tag.toLowerCase()));
        if (!requiredTags.every((tag) => stored.has(tag))) continue;
      }

      const item: (typeof results)[number] = {
        source: entrySource,
        name: wf.name,
        version: wf.version,
        description: wf.description,
        author: wf.author,
        ...(wf.category !== undefined && { category: wf.category }),
        ...(wf.tags !== undefined && { tags: wf.tags }),
      };

      if (includeTools) {
        const toolPairs = new Set<string>();
        for (const step of wf.steps) {
          toolPairs.add(`${step.server}/${step.tool}`);
        }
        item.tools = [...toolPairs].sort();
      }

      results.push(item);
    }

    // Sort by name, then by semver precedence descending — the same order findWorkflow() uses to
    // pick the latest. Every indexed version is valid semver, so rcompare cannot throw.
    results.sort((a, b) => a.name.localeCompare(b.name) || semver.rcompare(a.version, b.version));

    if (results.length === 0) {
      const applied: string[] = [];
      if (source !== 'permanent') applied.push(`source "${source}"`);
      if (query) applied.push(`query "${query}"`);
      if (category) applied.push(`category "${category}"`);
      if (tags?.length) applied.push(`tags [${tags.map((t) => `"${t}"`).join(', ')}]`);
      const scope = source === 'permanent' ? 'permanent workflows' : 'workflows';
      const summary = applied.length
        ? `No ${scope} matched ${applied.join(', ')}.`
        : 'No permanent workflows are available yet.';
      let hint: string;
      if (!hasSourceEntries) {
        if (source === 'temp')
          hint = 'No drafts are indexed. Create one with workflow_create_temp.';
        else if (source === 'all')
          hint = 'The index is empty. Use workflow_create or workflow_create_temp.';
        else hint = 'Create one with workflow_create.';
      } else if (category && source === 'temp') {
        hint = 'Remove the category filter to include drafts.';
      } else {
        hint =
          'Remove or broaden a filter, or use source: "all" without other filters to list the full library.';
      }
      ctx.enrich.notice(`${summary} ${hint}`);
    }

    ctx.log.info('workflow_list completed', {
      source,
      query: query ?? null,
      category: category ?? null,
      tags: tags ?? null,
      resultCount: results.length,
    });

    return { workflows: results, totalCount: results.length };
  },

  format(result) {
    // Empty result: the applied-filter echo + broadening hint ride the enrichment notice trailer.
    const lines: string[] = [`**Total workflows:** ${result.totalCount}`];
    if (result.totalCount === 0) {
      return [{ type: 'text', text: lines.join('\n') }];
    }

    lines.push('');
    for (const wf of result.workflows) {
      // CommonMark headings cannot contain the hard breaks used to preserve multiline values.
      const titlePrefix = /[\r\n]/.test(wf.name) ? '**Workflow:** ' : '## ';
      lines.push(
        `${titlePrefix}${escapeMarkdownInline(wf.name)} v${escapeMarkdownInline(wf.version)}`,
      );
      lines.push(`**Source:** ${wf.source}`);
      lines.push(`**Author:** ${escapeMarkdownInline(wf.author)}`);
      if (wf.category) lines.push(`**Category:** ${escapeMarkdownInline(wf.category)}`);
      if (wf.tags && wf.tags.length > 0)
        lines.push(`**Tags:** ${wf.tags.map(escapeMarkdownInline).join(', ')}`);
      lines.push(escapeMarkdownInline(wf.description));
      if (wf.tools && wf.tools.length > 0) {
        lines.push(`**Tools used:** ${wf.tools.map(escapeMarkdownInline).join(', ')}`);
      }
      lines.push('');
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
