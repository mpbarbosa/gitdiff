import {render} from 'ink-testing-library';
import {describe, expect, it} from 'vitest';
import {App} from './App.js';

describe('App', () => {
	it('renders the name and version', () => {
		const {lastFrame} = render(<App />);
		expect(lastFrame()).toBe('gitdiff 0.0.0');
	});
});
