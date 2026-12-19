export const SETUP_PASSWORD_MIN_LENGTH = 15;

export function setupPasswordError(password: string, confirmation: unknown) {
  if ([...password].length < SETUP_PASSWORD_MIN_LENGTH || !password.trim()) {
    return `Use a password with at least ${SETUP_PASSWORD_MIN_LENGTH} characters.`;
  }
  if (new TextEncoder().encode(password).length > 72 || password.includes("\0")) return "Choose a shorter password.";
  if (password !== confirmation) return "Passwords do not match.";
  return null;
}
