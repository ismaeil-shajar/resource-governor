import { describe, it, expect } from 'vitest';
import { classify } from '../src/classify.js';

describe('System & other split', () => {
  it.each([
    ['/System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer -daemon', 'macos'],
    ['/usr/libexec/trustd', 'macos'],
    ['/sbin/launchd', 'macos'],
    ['/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder', 'macos'],
    ['/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal', 'macos'],
    ['/Library/Apple/System/Library/CoreServices/XProtect.app/Contents/MacOS/XProtect', 'macos'],
    ['/Library/Application Support/PaloAltoNetworks/Traps/bin/pmd', 'security'],
    ['/Applications/Cortex XDR.app/Contents/MacOS/Cortex XDR', 'security'],
    ['/Library/SystemExtensions/F5FC/com.paloaltonetworks.traps.securityextension.systemextension/Contents/MacOS/x', 'security'],
    ['/Applications/Falcon.app/Contents/Resources/falcond', 'security'],
    ['/Library/Sentinel/sentinel-agent.bundle/Contents/MacOS/sentineld', 'security'],
    ['/Applications/Granola.app/Contents/MacOS/Granola', 'other'],
    ['/Applications/Raycast.app/Contents/MacOS/Raycast', 'other'],
  ])('%s → %s', (args, fam) => expect(classify(args)).toBe(fam));

  it('the families it already knew are unchanged (VSCode, Docker VM, Claude)', () => {
    expect(classify('/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper')).toBe('vscode');
    expect(classify('/System/Library/Frameworks/Virtualization.framework/Versions/A/XPCServices/com.apple.Virtualization.VirtualMachine.xpc/Contents/MacOS/com.apple.Virtualization.VirtualMachine')).toBe('docker');
    expect(classify('/Users/u/.local/bin/claude --x')).toBe('claude-cli');
  });
});
