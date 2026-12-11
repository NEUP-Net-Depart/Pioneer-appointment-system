import type { rateLimitRepository } from '../db/rate-limits.ts';

export type RateLimitScope = keyof typeof policies;
import { rateKey } from '../lib/jwt.ts';
import { fail } from '../lib/http.ts';
import { epochSeconds } from '../../shared/time.ts';

const policies = {
  surveyRead: { limit: 60, seconds: 60 }, surveySubmit: { limit: 20, seconds: 60 },
  warranty: { limit: 10, seconds: 60 },
  login: { limit: 20, seconds: 900 }, lookup: { limit: 30, seconds: 60 },
  write: { limit: 30, seconds: 60 }, upload: { limit: 15, seconds: 60 },
  scanSearch: { limit: 60, seconds: 60 },
  activation: { limit: 60, seconds: 900 }
};
export function rateLimitService(repository: ReturnType<typeof rateLimitRepository>, secret: string) {
  return {
    async check(ip: string, scope: RateLimitScope, { consume = true } = {}) {
      const policy = policies[scope];
      if (!policy) throw new Error('Unknown rate limit scope');
      const key = rateKey(secret, scope, ip), now = epochSeconds();
      const count = consume ? await repository.increment(key, now, policy.seconds) : await repository.count(key, now);
      if (consume ? count > policy.limit : count >= policy.limit) fail(429, '操作过于频繁，请稍后再试');
    }
  };
}
