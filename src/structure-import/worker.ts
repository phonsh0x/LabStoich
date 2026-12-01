import { decodeCdxml } from './decode';
import { importStructureDocument } from './document';
import type { ImportResponse } from './document';

function post(message: ImportResponse) { self.postMessage(message); }

self.addEventListener('message', (event: MessageEvent<ArrayBuffer>) => {
  try { post({ type: 'result', result: importStructureDocument(decodeCdxml(event.data)) }); }
  catch (error) { post({ type: 'failure', error: error instanceof Error ? error.message : 'CDXML 解析中断' }); }
});
post({ type: 'ready' });
