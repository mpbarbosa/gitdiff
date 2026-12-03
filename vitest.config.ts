import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';

export default defineConfig({
	resolve: {
		alias: {
			'@gitdiff/core': fileURLToPath(
				new URL('./packages/core/src/index.ts', import.meta.url)
			)
		}
	},
	test: {
		include: [
			'packages/*/src/**/*.test.{ts,tsx}',
			'packages/*/test/**/*.test.{ts,tsx}',
			'scripts/**/*.test.ts'
		],
		globalSetup: ['scripts/fixtures/global-setup.ts']
	}
});
