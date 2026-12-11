/** The replay workflow runs on the lab runner. It must stay a read-only, dispatch-only job. */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const wf = readFileSync(join(process.cwd(), '.github/workflows/replay.yml'), 'utf8');

describe('replay.yml', () => {
  it('starts only by hand, never on a push or a pull request', () => {
    expect(wf).toContain('workflow_dispatch:');
    expect(wf).not.toMatch(/^\s*(push|pull_request|pull_request_target|schedule|workflow_run):/m);
  });
  it('holds no secret, no Vault and no OIDC token, and reads contents only', () => {
    expect(wf).not.toMatch(/secrets\./);
    expect(wf).not.toMatch(/vault-action|id-token|LLM_GATEWAY_TOKEN/);
    expect(wf).toMatch(/permissions:\s*\n\s*contents: read/);
  });
  it('pins the x64 homelab runner and checks Ollama answers before it scores', () => {
    expect(wf).toContain('[self-hosted, linux, x64, homelab]');
    expect(wf).toContain('/api/tags');
    expect(wf).toContain('bun run replay');
  });
  it('refuses to run on any ref but main, and pins bun', () => {
    expect(wf).toContain("if: github.ref != 'refs/heads/main'");
    expect(wf).toMatch(/Refuse a ref that is not main[\s\S]*?exit 1[\s\S]*?actions\/checkout/);
    expect(wf).toContain('bun-version: 1.4.2');
  });
  it('fails closed when Ollama does not answer, and says what it examined', () => {
    expect(wf).toMatch(/curl[^\n]*--fail/);
    expect(wf).toContain('exit 1');
  });
});
