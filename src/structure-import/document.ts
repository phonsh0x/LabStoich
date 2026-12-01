import { analyzeCdxml, structureEngine } from './structure';
import { reconstructDrawing } from './drawing';

export function importStructureDocument(xml: string) {
  const start = performance.now();
  const result = analyzeCdxml(xml, true);
  if (!result.original) throw new Error('原始 CDXML 证据不可用');
  return {
    ...result, original: result.original, engine: structureEngine,
    drawing: reconstructDrawing(result.original, new Set(result.ignoredArrows.map(arrow => arrow.id))),
    elapsedMs: performance.now() - start,
  };
}

export type StructureDocument = ReturnType<typeof importStructureDocument>;
export type ImportResponse = { type: 'ready' } | { type: 'result'; result: StructureDocument } | { type: 'failure'; error: string };
