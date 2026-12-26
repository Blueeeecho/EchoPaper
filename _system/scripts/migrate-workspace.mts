import { parseArgs } from 'node:util';
import { migrationPlan, migrateWorkspace } from '../server/migrate-workspace.ts';

try {
  const { values } = parseArgs({ options: {
    from: { type: 'string' }, to: { type: 'string' }, 'expected-fingerprint': { type: 'string' },
  }});
  if (!values.from || (!!values.to !== !!values['expected-fingerprint'])) {
    throw Error('请用 --from <旧工作区> 预览。仅在复制到新目录时同时传入 --to <目标> 和 --expected-fingerprint <预览指纹>。');
  }
  const result = values.to
    ? await migrateWorkspace(values.from, values.to, values['expected-fingerprint']!)
    : await migrationPlan(values.from);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : '迁移未完成，请核对来源和目标。');
  process.exitCode = 1;
}
