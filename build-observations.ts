import { writeFileSync } from 'node:fs';
import declarations from './observation-declarations.json';

writeFileSync(new URL('./observation-points.json', import.meta.url), `${JSON.stringify(declarations, null, 2)}\n`);
