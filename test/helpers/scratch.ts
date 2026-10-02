/**
 * 测试的临时 home。
 *
 * 一次测试的所有 run 文件都落在这里（`MESH_PRO_TESTER_HOME`），互不干扰——
 * 跑测试时**绝不能碰到真实的 `~/.agent-mesh/pro-tester/`**。
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const scratchHome = mkdtempSync(join(tmpdir(), 'pro-tester-'));
process.env.MESH_PRO_TESTER_HOME = scratchHome;

/** 这个测试自己的文件放哪（run.json / panel.json …）。 */
export const scratchPath = (name: string): string => join(scratchHome, name);
