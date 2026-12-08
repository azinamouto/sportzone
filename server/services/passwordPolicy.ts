export const PASSWORD_RULES = [
  (value: string) => value.length >= 12,
  (value: string) => /[A-Z]/.test(value),
  (value: string) => /[a-z]/.test(value),
  (value: string) => /[0-9]/.test(value),
  (value: string) => /[^\p{L}\p{N}\s]/u.test(value),
] as const;

export function isStrongPassword(value: unknown): value is string {
  return typeof value === 'string' && PASSWORD_RULES.every(rule => rule(value));
}
