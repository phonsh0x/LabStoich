import html from '../index.html?raw';
import { expect, test } from 'vitest';

test('入口包含项目名称和 TypeScript 启动模块', () => {
  expect(html).toContain('<h1>LabStoich</h1>');
  expect(html).toContain('src="/src/main.ts"');
});
