/**
 * 打开一条发现时取它的宿主详情（`pro-tester/detail`）：支撑证据 = 有命令且有输出的那些。
 *
 * 这条链路从前有实现、有测试、唯独没有客户端调用方（真发现 f_9a5801fd）。抽成 hook 的理由与
 * `hooks.ts` 里其它 hook 相同：它带时序（切换条目时旧请求不许写回），而且直接塞进 findings.tsx
 * 会让那个文件再涨一截（文件预算 500 行，但一件事一个文件更好读）。
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { Call } from './types.js';

export function useFindingDetail(call: Call, sessionId: string | undefined, openFinding: string): ReactNode {
  const [detail, setDetail] = useState<ReactNode>(null);
  useEffect(() => {
    if (!openFinding) {
      setDetail(null);
      return;
    }
    let live = true;
    void (async () => {
      try {
        const value = (await call('pro-tester/detail', { id: openFinding, sessionId })) as { supporting?: unknown[]; task?: { id?: string } } | null;
        if (live) setDetail(value ? `宿主详情：${value.task?.id ? `来源探针 ${value.task.id}` : '宿主自己记的'} · ${value.supporting?.length ?? 0} 条支撑证据（有命令且有输出）` : null);
      } catch {
        if (live) setDetail(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [openFinding, call, sessionId]);
  return detail;
}
