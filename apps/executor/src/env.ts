/** Environment names that look like credentials. The executor holds none (SEC-01), so any of these refuses start. */
export function secretLikeEnv(env: Record<string, string | undefined>): string[] {
  return Object.keys(env).filter(
    (k) =>
      Boolean(env[k]) &&
      (/(PASSWORD|PASSWD|SECRET|TOKEN|CREDENTIAL|API_?KEY|PRIVATE_?KEY)/i.test(k) || /_DB_URL$|_SRC_.*_URL$/.test(k)),
  );
}
