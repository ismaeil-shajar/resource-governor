import { describe, it, expect } from 'vitest';
import { classify } from '../src/classify.js';

describe('classify', () => {
  it.each([
    ['node /w/node_modules/.bin/../jest/bin/jest.js --config ./test/jest-no-containers.json', 'tests'],
    ['node /Users/dev/.nvm/versions/node/v24.22.1/bin/pnpm -s test', 'tests'],
    ['node /Users/dev/.npm/_npx/ab49/node_modules/.bin/apidog-mcp-server --project=1000', 'mcp'],
    ['node /Users/dev/.npm/_npx/aefb/node_modules/.bin/zai-mcp-server', 'mcp'],
    ['/Users/dev/.vscode/extensions/anthropic.claude-code-2.1.332-darwin-arm64/resources/native-binary/claude --output-format stream', 'claude-vscode'],
    ['claude --plugin-dir /Users/dev/Library/Application Support/orca/claude-agent-view/x/orca-agent-view', 'claude-cli'],
    ['/Users/dev/.local/bin/claude --output-format stream-json --mcp-config /tmp/x.json', 'claude-cli'],
    ['/Applications/Orca.app/Contents/MacOS/orca-provider-exec --cli-input-fd7 1000 -- /Users/dev/.local/bin/claude', 'orca'],
    ['/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)', 'vscode'],
    ['/Applications/Orca.app/Contents/MacOS/Orca', 'orca'],
    ['/System/Library/Frameworks/Virtualization.framework/Versions/A/XPCServices/com.apple.Virtualization.VirtualMachine.xpc/Contents/MacOS/com.apple.Virtualization.VirtualMachine', 'docker'],
    ['/Applications/Docker.app/Contents/MacOS/com.docker.backend', 'docker'],
    ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', 'browsers'],
    ['/Applications/Firefox.app/Contents/MacOS/plugin-container.app/Contents/MacOS/plugin-container', 'browsers'],
    ['/Applications/Granola.app/Contents/MacOS/Granola', 'other'],
  ])('%s → %s', (args, family) => {
    expect(classify(args)).toBe(family);
  });
});

describe('isClaudeBinary: every way Claude Code is installed', async () => {
  const { isClaudeBinary } = await import('../src/classify.js');
  it.each([
    ['claude --resume abc', true],
    ['/Users/u/.local/bin/claude --output-format stream-json', true],
    ['/Users/u/.local/share/claude/versions/2.1.332 --resume x', true],
    ['/Users/u/.vscode/extensions/anthropic.claude-code-2.1.332-darwin-arm64/resources/native-binary/claude --output-format stream-json', true],
    ['/Users/u/Library/Application Support/Claude/claude-code/2.1.330/4262a1273231/claude.app/Contents/MacOS/claude --output-format stream-json', true],
    ['node /opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js', true],
    ['/usr/local/bin/node --no-warnings /Users/u/.npm-global/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume', true],
    ['bun /Users/u/.bun/install/global/node_modules/@anthropic-ai/claude-code/cli.js', true],
    ['/Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- /Users/u/Library/Application Support/Claude/claude-code/2.1.330/x/claude.app/Contents/MacOS/claude', false],
    ['/Applications/Orca.app/Contents/MacOS/orca-provider-exec --cli -- /Users/u/.local/bin/claude', false],
    ['/bin/zsh -c claude', false],
    ['grep claude', false],
    ['/Applications/Claude.app/Contents/MacOS/Claude', false],
  ])('%s → %s', (args, want) => {
    expect(isClaudeBinary(args)).toBe(want);
  });
});
