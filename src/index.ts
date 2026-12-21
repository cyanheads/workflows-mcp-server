#!/usr/bin/env node
/**
 * @fileoverview workflows-mcp-server MCP server entry point.
 * @module index
 */

import * as path from 'node:path';
import { createApp } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from './config/server-config.js';
import { allToolDefinitions } from './mcp-server/tools/definitions/index.js';
import {
  initWorkflowIndexService,
  shutdownWorkflowIndexService,
} from './services/workflow-index/workflow-index-service.js';

await createApp({
  name: 'workflows-mcp-server',
  title: 'workflows-mcp-server',
  tools: allToolDefinitions,
  resources: [],
  prompts: [],
  skills: 'skills',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  instructions:
    'A declarative workflow library. Use workflow_list for permanent workflows, source: "temp" for drafts or "all" for both. Pass a row’s name and version to workflow_get for its definition and global instructions. Without a version, get and delete select the highest across both sources. Persist a workflow with workflow_create or keep a draft with workflow_create_temp until deleted. workflow_delete removes one permanent workflow or draft after the user confirms the prompt.',

  /**
   * workflow_delete gates its unlink on a ctx.requestInput confirmation. A 2025-era HTTP client
   * answers that round only over a live session — under stateless serving the elicitation is
   * refused and no such client could ever delete. `require` makes HTTP startup with
   * MCP_SESSION_MODE=stateless fail with a ConfigurationError instead. Stdio is unaffected.
   */
  sessionMode: { require: 'stateful' },

  async setup() {
    const cfg = getServerConfig();

    // Resolve the workflows directory relative to CWD
    const workflowsDir = path.resolve(process.cwd(), cfg.workflowsDir);

    // Derive globalInstructionsPath: use explicit override, or default to
    // <workflowsDir>/global_instructions.md
    const globalInstructionsPath = cfg.globalInstructionsPath.trim()
      ? path.resolve(process.cwd(), cfg.globalInstructionsPath)
      : path.join(workflowsDir, 'global_instructions.md');

    await initWorkflowIndexService(workflowsDir, globalInstructionsPath, cfg.watcherDebounceMs);
  },

  /** Releases the index service's fs.watch handle and its pending debounce timer. */
  teardown() {
    shutdownWorkflowIndexService();
  },
});
