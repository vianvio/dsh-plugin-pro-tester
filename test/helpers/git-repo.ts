/**
 * 真 git 仓库工厂：git 相关的测试一律跑**真仓库**，不 mock。
 *
 * 这个插件被咬过的两个坑（`git status --porcelain` 不能 trim、`git branch --format` 不展开
 * `%x09`）都只有在真 git 面前才现形——mock 会照着实现者的误解去构造输出。
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface TestRepo {
  root: string;
  /** 跑一条 git 命令（在仓库根）。 */
  git: (...args: string[]) => string;
  /** 写/改一个文件。 */
  write: (name: string, content: string) => void;
  /** `add -A` + commit。 */
  commit: (message: string) => void;
}

export function makeRepo(prefix = 'pro-tester-repo-'): TestRepo {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, stdio: 'pipe' }).toString();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  return {
    root,
    git,
    write: (name, content) => writeFileSync(join(root, name), content),
    commit: (message) => {
      git('add', '.');
      git('commit', '-q', '-m', message);
    },
  };
}
