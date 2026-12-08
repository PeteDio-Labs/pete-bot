// Redaction shared by the alert log and the lab MCP's log tools. Lives in utils so the
// lab-agent process imports it without pulling in pete-bot's config.

/**
 * Secret-shaped strings become [redacted] before a probe message is stored. This is a safety
 * net, not a promise: it cannot know every credential format.
 */
export function redact(text: string): string {
  // Cut first: a probe message has no length cap, and the patterns below must never run over a huge string.
  return text
    .slice(0, 2000)
    .replace(/\bBearer\s+(?=[A-Za-z0-9._~+/=-]*[\d.])[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/\bBasic\s+(?=[A-Za-z0-9+/=]*[A-Z])(?=[A-Za-z0-9+/=]*[a-z])[A-Za-z0-9+/=]{8,}/g, 'Basic [redacted]')
    .replace(/\b(?:hvs|hvb|hvr|ghp|gho|ghs|ghu)[._][-_.A-Za-z0-9]{10,}/g, '[redacted]')
    .replace(/\b(?:github_pat_|xox[abprs]-|sk-|AKIA|ASIA)[-_.A-Za-z0-9]{10,}/g, '[redacted]')
    .replace(/\bs\.[A-Za-z0-9]{20,}/g, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{3,}/g, '[redacted]')
    .replace(/(:\/\/)[^\s/@:]{1,100}:[^\s/@]{1,100}@/g, '$1[redacted]@')
    // key=value, key: value and "key":"value", where the key ends in token, password, secret or key.
    // The key prefix is bounded so a long run of word characters cannot make the match quadratic.
    .replace(/(["']?[A-Za-z0-9_-]{0,40}(?:token|password|passwd|secret|api[_-]?key)["']?\s*[=:]\s*)("[^"]{0,200}"|'[^']{0,200}'|\S{1,200})/gi, '$1[redacted]');
}
