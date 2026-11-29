export function signToken(user: string): string {
  return `token:${user}`;
}
