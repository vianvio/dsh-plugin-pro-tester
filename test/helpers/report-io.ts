/**
 * 测试用的报告写入面：**就是宿主那一份实现**（`host/report-io.ts`）。
 *
 * 为什么不写一个"只记在内存里的假装具"：`tester_report` 的契约正是"报告真的落进那个文件"——
 * 用假装具就永远测不到"路径算错、目录建不出来、写不进去"这几类真故障。所以测试里也走真 IO，
 * 落点由各自的临时目录决定（`scratchPath` / `makeRepo().root`）。
 */
export { reportFileIo } from '../../src/pro-tester/host/report-io.js';
