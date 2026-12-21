/** @fileoverview Workflow identity and step metadata across the index and tool contracts. */
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  createMockContext,
  expectInputRequired,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { workflowCreate } from '@/mcp-server/tools/definitions/workflow-create.tool.js';
import { workflowCreateTemp } from '@/mcp-server/tools/definitions/workflow-create-temp.tool.js';
import { workflowDelete } from '@/mcp-server/tools/definitions/workflow-delete.tool.js';
import { workflowGet } from '@/mcp-server/tools/definitions/workflow-get.tool.js';
import { workflowList } from '@/mcp-server/tools/definitions/workflow-list.tool.js';
import {
  initWorkflowIndexService,
  shutdownWorkflowIndexService,
} from '@/services/workflow-index/workflow-index-service.js';

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'wf-roundtrip-'));
});
afterEach(async () => {
  shutdownWorkflowIndexService();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const start = () => initWorkflowIndexService(root, path.join(root, 'global_instructions.md'), 500);
const key = { name: 'Legacy  Ops', version: '1.0.0' };
const base = {
  ...key,
  category: 'Team  A',
  author: ' A ',
  description: ' B ',
  steps: [{ server: 's', tool: 'run' }],
};

it('serves an empty list immediately after initialization', async () => {
  await start();
  const result = await runToolContract(workflowList, {});
  expect(result.structuredContent).toMatchObject({ totalCount: 0, workflows: [] });
  expect(result.content[0]).toMatchObject({
    text: expect.stringContaining('**Total workflows:** 0'),
  });
  expect(result.structuredContent).toHaveProperty(
    'notice',
    expect.stringContaining('workflow_create'),
  );
  const all = await runToolContract(workflowList, { source: 'all' });
  expect(all.structuredContent).toHaveProperty('notice', expect.stringContaining('source "all"'));
  expect(all.content).toContainEqual(
    expect.objectContaining({ text: expect.stringContaining('workflow_create_temp') }),
  );
});

it('exposes only actionable errors after startup', () => {
  expect(workflowList.errors ?? []).toEqual([]);
  expect(workflowGet.errors?.map((e) => e.reason)).toEqual(['not_found', 'version_not_found']);
  expect(workflowDelete.errors?.map((e) => e.reason)).toEqual([
    'not_found',
    'version_not_found',
    'cancelled',
    'confirmation_invalid',
    'target_changed',
    'delete_failed',
  ]);
});

it.each(['categories/legacy', 'temp'])(
  'resolves a padded key from %s without rewriting it',
  async (folder) => {
    const dir = path.join(root, folder);
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, 'legacy.yml');
    const yaml = stringify({ ...base, name: ' Legacy  Ops\t', category: '  Team  A ' });
    await fs.writeFile(file, yaml);
    await start();
    const source = folder === 'temp' ? 'temp' : 'permanent';
    const list = await runToolContract(workflowList, { source: 'all' });
    expect(list.structuredContent).toMatchObject({
      workflows: [{ ...key, source, category: 'Team  A' }],
    });
    expect(list.content[0]).toMatchObject({
      text: expect.stringContaining('**Category:** Team  A'),
    });
    const get = await runToolContract(workflowGet, key);
    expect(get.structuredContent).toMatchObject({ workflow: base, source });
    expect(get.content[0]).toMatchObject({ text: expect.stringContaining('# Legacy  Ops v') });
    const duplicate = await runToolContract(workflowCreate, base);
    expect(duplicate.structuredContent).toMatchObject({
      error: { data: { reason: 'already_exists' } },
    });
    expect(duplicate.content[0]).toMatchObject({ text: expect.stringContaining('already exists') });
    await expectInputRequired(() =>
      workflowDelete.handler(key, createMockContext({ errors: workflowDelete.errors })),
    );
    expect(await fs.readFile(file, 'utf8')).toBe(yaml);
  },
);

it.each(['categories/legacy', 'temp', 'create', 'draft'])(
  'omits blank optional step fields via %s',
  async (source) => {
    const params = { nested: [{ name: ' ', action: '' }] };
    const first = { server: 's', tool: 'run', params };
    const second = { server: 's', tool: 'run', action: 'Start' };
    const third = { ...second, name: 'Review', description: ' keep ', forEach: ' items ' };
    const workflow = {
      ...base,
      steps: [
        { ...first, name: '', action: '\t', description: ' ', forEach: '\n' },
        { ...second, name: ' ' },
        third,
      ],
    };
    const expected = [first, second, third];
    if (source === 'create' || source === 'draft') {
      await start();
      const { category, ...draft } = workflow;
      const result =
        source === 'create'
          ? await runToolContract(workflowCreate, { ...draft, category })
          : await runToolContract(workflowCreateTemp, draft);
      const data = result.structuredContent;
      if (
        !data ||
        typeof data !== 'object' ||
        !('filePath' in data) ||
        typeof data.filePath !== 'string'
      )
        throw new Error('Missing workflow path');
      expect(parse(await fs.readFile(data.filePath, 'utf8')).steps).toStrictEqual(expected);
    } else {
      const dir = path.join(root, source);
      await fs.mkdir(dir, { recursive: true });
      const file = path.join(dir, 'legacy.yaml');
      const yaml = stringify(workflow);
      await fs.writeFile(file, yaml);
      await start();
      expect(await fs.readFile(file, 'utf8')).toBe(yaml);
    }
    const result = await runToolContract(workflowGet, key);
    expect(result.structuredContent).toHaveProperty('workflow.steps', expected);
    for (const heading of ['1: run', '2: Start', '3: Review']) {
      expect(result.content[0]).toMatchObject({
        text: expect.stringContaining(`### Step ${heading}`),
      });
    }
  },
);
