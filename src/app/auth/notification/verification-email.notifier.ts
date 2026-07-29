import type {UserEntity} from "../entity/user.entity";

/**
 * Fire-and-forget verification-email hand-off for the REGISTER flow (§18). Registration mints
 * the first single-use verification token inside its transaction; after the commit the raw
 * token is handed here so the account can actually be verified end-to-end. Actual provider /
 * email delivery is OUT OF SCOPE for this slice — this stub only receives the raw token so the
 * flow is wired. Callers invoke it WITHOUT awaiting it into the request path and catch its
 * failure, so a send error can never fail or delay the registration (rule 12).
 * The raw token MUST NEVER be logged here (§7). Mirrors the email-verification module's stub.
 */
export async function sendVerificationEmail(_user: UserEntity, _rawToken: string): Promise<void> {
    // No-op: a real deployment enqueues an email job carrying the single-use verify link.
    return;
}
