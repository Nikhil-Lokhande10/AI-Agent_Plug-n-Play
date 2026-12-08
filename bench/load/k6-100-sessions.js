import { check, sleep } from 'k6';
import http from 'k6/http';

export const options = {
  vus: 100,
  duration: '60s',
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
  },
};

const BASE_URL = __ENV.WINGMAN_URL || 'http://127.0.0.1:4100';

export default function () {
  const health = http.get(`${BASE_URL}/health`);
  check(health, { 'health 200': (r) => r.status === 200 });

  const starters = http.get(`${BASE_URL}/runtime/v1/starters`, {
    headers: { 'X-Dev-User': `load-${__VU}`, 'X-Dev-Tenant': 'vidarbha' },
  });
  check(starters, { 'starters 200': (r) => r.status === 200 });

  sleep(0.2);
}
