import { parseFileCore } from './parse-core';
import type { ParseOptions } from './types';

self.onmessage = async (event: MessageEvent<{ file: File; options: ParseOptions }>) => {
  self.postMessage(await parseFileCore(event.data.file, event.data.options));
};
