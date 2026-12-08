/**
 * Lab faults with a known cause and a known fix (PET-976, the fix loop). Text only: it gives the
 * models a diagnosis to offer. It adds no tool, no write and no button, so a wrong hint costs Pedro
 * a second look and never an action.
 */
export const KNOWN_FIXES: readonly string[] = [
  'A Kuma monitor is DOWN and its target is a standby that was stopped on purpose after a failover cutover: the lab is healthy. The fix is to repoint the monitor at the active side or pause it. Do not restart the standby, and check which side is active before calling it an outage.',
  'An AWS call fails with AccessDenied, an explicit deny in a service control policy, or a region error in us-east-1: the organization denies us-east-1. The fix is to rerun it in us-east-2 (set AWS_REGION or pass --region us-east-2), not to change IAM.',
  'A CI job fails while ansible-galaxy downloads a collection, with a connection reset or a fetch error: Galaxy dropped the download, and the code is not at fault. Rerun the job once. If it fails again with the same message, it is a real failure to read.',
];

/** The faults a Kuma DOWN can show. The AWS and CI faults never appear as a probe message, so triage skips them. */
export const KUMA_FIXES: readonly string[] = KNOWN_FIXES.slice(0, 1);

/** The same list as a short block, for a prompt. */
export function knownFixesBlock(): string {
  return `Known lab faults and their fixes. Offer one only when the evidence matches it, and say it is a known fault:\n${KNOWN_FIXES.map((f) => `- ${f}`).join('\n')}`;
}
