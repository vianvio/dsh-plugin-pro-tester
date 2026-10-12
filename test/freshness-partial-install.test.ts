import assert from 'node:assert/strict';
import test from 'node:test';
import { webCheckRecipe } from '../src/pro-tester/method/freshness.js';

test('只找到检索脚本 / 只找到读页脚本：提示词要点名缺的那一步', () => {
  const onlySearch = webCheckRecipe({ search: { path: '/opt/iqs/search.sh', source: 'env' } });
  assert.match(onlySearch, /宿主在这台机器上没有找到：读页脚本/, '缺读页脚本要写明');
  assert.match(onlySearch, /bash "\/opt\/iqs\/search.sh"/, '有的那一条照旧给出来');

  const onlyRead = webCheckRecipe({ read: { path: '/opt/iqs/read.sh', source: 'env' } });
  assert.match(onlyRead, /宿主在这台机器上没有找到：检索脚本/, '缺检索脚本要写明');
  assert.match(onlyRead, /bash "\/opt\/iqs\/read.sh"/);
});