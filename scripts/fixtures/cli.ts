// Usage: npm run fixtures [-- <output-dir>]
// Builds every fixture repository so you can poke at it with git. Defaults to ./.fixtures.

import {resolve} from 'node:path';
import {buildFixtures} from './build.js';

const outDir = resolve(process.argv[2] ?? '.fixtures');
const paths = buildFixtures(outDir);
for (const [name, path] of Object.entries(paths)) {
	console.log(`${name.padEnd(10)} ${path}`);
}
