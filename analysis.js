export const FACT_PERMISSION = 'https://factchecktools.googleapis.com/*';

export function evidenceUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

export async function searchClaims(claim, key, fetcher) {
  const url = new URL(FACT_PERMISSION.replace('*', 'v1alpha1/claims:search'));
  url.search = new URLSearchParams({query: claim.slice(0, 350), pageSize: '6', key});
  const reply = await (fetcher || fetch)(url, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000)
  });
  if (!reply.ok) throw new Error('Tjänsten svarade med HTTP ' + reply.status + '.');
  const response = await reply.json();
  return (response.claims || []).slice(0, 6).flatMap(entry =>
    (entry.claimReview || []).slice(0, 4).flatMap(review => {
      const source = evidenceUrl(review.url);
      return source ? [{
        source, claim: String(entry.text || '').slice(0, 350),
        publisher: String(review.publisher?.name || new URL(source).hostname).slice(0, 100),
        rating: String(review.textualRating || '').slice(0, 100)
      }] : [];
    }));
}
