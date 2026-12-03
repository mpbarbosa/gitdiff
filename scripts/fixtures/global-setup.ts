// Vitest global setup: builds the fixture repositories once per run into a temporary directory.
// Tests read the paths with `inject('fixtures')`.

import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {TestProject} from 'vitest/node';
import {buildFixtures, type FixtureName} from './build.js';

declare module 'vitest' {
	export interface ProvidedContext {
		fixtures: Record<FixtureName, string>;
	}
}

export default function setup(project: TestProject) {
	const root = mkdtempSync(join(tmpdir(), 'gitdiff-fixtures-'));
	project.provide('fixtures', buildFixtures(root));
	return () => rmSync(root, {recursive: true, force: true});
}
