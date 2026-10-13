import { Context } from '@deepseek-ai/cordis';
import ToolRuntime from '@deepseek-ai/dsh-tools';
const ctx = new Context();
try {
  const fork = ctx.plugin(ToolRuntime, {});
  await fork;
  const tools = ctx.get('tools');
  console.log('tools service:', tools ? 'up' : 'down');
  console.log('proto methods:', Object.getOwnPropertyNames(Object.getPrototypeOf(tools)).filter(n => /regist|list|get/i.test(n)).join(','));
  await fork.dispose();
  console.log('after dispose:', ctx.get('tools') ? 'still up' : 'gone');
} catch (e) { console.log('ERR', e.constructor.name, e.message); }
