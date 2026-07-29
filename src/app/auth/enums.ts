/**
 * String enums whose values MUST match the DB CHECK constraints (§4). `role` and
 * `status` mirror the `users` table; `RegisterableRole` narrows public
 * self-registration to patient|doctor (spec decision #3) — admin is provisioned
 * out-of-band and is rejected at validation.
 */

export enum Role {
    Patient = "patient",
    Doctor = "doctor",
    Admin = "admin",
}

export enum Status {
    Pending = "pending",
    Active = "active",
    Suspended = "suspended",
    Rejected = "rejected",
}

export enum RegisterableRole {
    Patient = "patient",
    Doctor = "doctor",
}
