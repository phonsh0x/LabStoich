import { getRawRows, inspectSheet, parseWorkbook } from '../../../src/import/parse-workbook';

import { previewImport, recommendFieldMapping } from '../../../src/import/preview';

Object.assign(window, { importHarness: { getRawRows, inspectSheet, parseWorkbook, previewImport, recommendFieldMapping } });
