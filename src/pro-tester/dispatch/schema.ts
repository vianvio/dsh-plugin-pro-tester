/**
 * 子代理"真的跑过的命令"的 JSON Schema 片段：探针与复核两条契约共用一份。
 *
 * 从前这 12 行在两个文件里逐字各写一遍——命令记录是**证据纪律的入口**（宿主靠它归档证据、
 * 靠 `evidenceIndex` 指过来），两处一旦漂开，其中一条路的发现就会被记成"仅静态"。
 */
export const COMMANDS_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['command', 'output'],
    properties: {
      command: { type: 'string' },
      exitCode: { type: 'integer' },
      output: { type: 'string' },
    },
  },
} as const;
