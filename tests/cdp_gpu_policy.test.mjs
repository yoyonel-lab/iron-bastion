import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveDefaultGpu } from '../scripts/lib/cdp.mjs';

describe('resolveDefaultGpu policy', () => {
  it('honors explicit E2E_GPU overrides even under CI or missing hardware', () => {
    assert.equal(
      resolveDefaultGpu({ E2E_GPU: 'vulkan', CI: 'true' }, { hasRenderNode: false, hasHardwareVulkanIcd: false }),
      'vulkan'
    );
    assert.equal(
      resolveDefaultGpu(
        { E2E_GPU: 'swiftshader' },
        { platform: 'linux', hasRenderNode: true, hasHardwareVulkanIcd: true }
      ),
      'swiftshader'
    );
    assert.equal(
      resolveDefaultGpu({ E2E_GPU: '  vulkan  ' }, { hasRenderNode: false, hasHardwareVulkanIcd: false }),
      'vulkan'
    );
  });

  it('throws a clear error on invalid E2E_GPU values', () => {
    assert.throws(() => resolveDefaultGpu({ E2E_GPU: 'opengl' }), /Invalid E2E_GPU="opengl"/);
    assert.throws(() => resolveDefaultGpu({ E2E_GPU: 'auto' }), /expected "vulkan" or "swiftshader"/);
  });

  it('forces swiftshader when CI=true or CI=1 (100% CI parity)', () => {
    const linuxHw = { platform: 'linux', hasRenderNode: true, hasHardwareVulkanIcd: true };
    assert.equal(resolveDefaultGpu({ CI: 'true' }, linuxHw), 'swiftshader');
    assert.equal(resolveDefaultGpu({ CI: '1' }, linuxHw), 'swiftshader');
  });

  it('selects vulkan on local Linux only when both render node and non-software ICD exist', () => {
    assert.equal(
      resolveDefaultGpu({}, { platform: 'linux', hasRenderNode: true, hasHardwareVulkanIcd: true }),
      'vulkan'
    );
    assert.equal(
      resolveDefaultGpu(
        { E2E_GPU: '   ' },
        { platform: 'linux', hasRenderNode: true, hasHardwareVulkanIcd: true }
      ),
      'vulkan'
    );
    assert.equal(
      resolveDefaultGpu({}, { platform: 'linux', hasRenderNode: false, hasHardwareVulkanIcd: true }),
      'swiftshader'
    );
    assert.equal(
      resolveDefaultGpu({}, { platform: 'linux', hasRenderNode: true, hasHardwareVulkanIcd: false }),
      'swiftshader'
    );
  });

  it('falls back to swiftshader on non-Linux platforms', () => {
    assert.equal(
      resolveDefaultGpu({}, { platform: 'darwin', hasRenderNode: true, hasHardwareVulkanIcd: true }),
      'swiftshader'
    );
    assert.equal(
      resolveDefaultGpu({}, { platform: 'win32', hasRenderNode: true, hasHardwareVulkanIcd: true }),
      'swiftshader'
    );
  });
});
