import type {UserEntity} from "../../auth/entity/user.entity";

/**
 * Fire-and-forget password-reset-email hand-off (§18). Actual provider/email delivery is
 * OUT OF SCOPE for this slice — this stub only receives the raw token so the flow is wired
 * end-to-end. Callers invoke it without awaiting it into the request path and catch its
 * failure, so a send error can never fail or delay a state change (rule 12). The raw token
 * MUST NEVER be logged here (§7).
 */
export async function sendPasswordResetEmail(_user: UserEntity, _rawToken: string): Promise<void> {
    // No-op: a real deployment enqueues an email job carrying the single-use reset link.
    return;
}
