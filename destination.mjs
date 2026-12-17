// Cross-site navigation may target any HTTPS page without embedded credentials.
export function canFollowAcrossSites(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}
