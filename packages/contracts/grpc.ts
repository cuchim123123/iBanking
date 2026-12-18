/**
 * Strongly-typed contracts for internal gRPC communications across microservices.
 * Generated / aligned with Protobuf v3 schemas in `packages/contracts/proto/`.
 */

// ==========================================
// Account Service Contracts
// ==========================================

export enum ReservationResult {
  UNSPECIFIED = 0,
  SUCCESS = 1,
  INSUFFICIENT_FUNDS = 2,
  ACCOUNT_NOT_FOUND = 3,
  ALREADY_RESERVED = 4,
  ALREADY_CAPTURED = 5,
  ALREADY_RELEASED = 6,
  CONFLICT = 7,
  INVALID_AMOUNT = 8,
}

export interface GetWalletRequest {
  payer_id: string;
}

export interface GetWalletResponse {
  account_id: string;
  posted_balance_vnd: string | number | bigint;
  reserved_vnd: string | number | bigint;
  available_balance_vnd: string | number | bigint;
  customer_email: string;
  customer_full_name: string;
}

export interface ReserveFundsRequest {
  account_id: string;
  payment_id: string;
  amount_vnd: string | number | bigint;
  ttl_seconds?: number;
}

export interface ReserveFundsResponse {
  result: ReservationResult;
  reservation_id: string;
  resulting_available_vnd: string | number | bigint;
}

export enum CaptureResult {
  UNSPECIFIED = 0,
  SUCCESS = 1,
  ALREADY_CAPTURED = 2,
  RESERVATION_NOT_FOUND = 3,
  RESERVATION_RELEASED = 4,
  AMOUNT_MISMATCH = 5,
  INVALID_AMOUNT = 6,
}

export interface CaptureReservationRequest {
  payment_id: string;
  amount_vnd: string | number | bigint;
  operation_reference?: string;
}

export interface CaptureReservationResponse {
  result: CaptureResult;
  captured_amount_vnd: string | number | bigint;
  captured_at_iso: string;
}

export enum ReleaseResult {
  UNSPECIFIED = 0,
  SUCCESS = 1,
  ALREADY_RELEASED = 2,
  ALREADY_CAPTURED = 3,
  RESERVATION_NOT_FOUND = 4,
}

export interface ReleaseReservationRequest {
  payment_id: string;
  reason: string;
}

export interface ReleaseReservationResponse {
  result: ReleaseResult;
  released_at_iso: string;
}

export interface GetReservationRequest {
  payment_id: string;
}

export interface GetReservationResponse {
  reservation_id: string;
  status: 'ACTIVE' | 'CAPTURED' | 'RELEASED';
  amount_vnd: string | number | bigint;
  created_at_iso: string;
  account_id?: string;
  resolved_at_iso?: string;
  release_reason?: string;
}

// ==========================================
// Verification Service Contracts
// ==========================================

export enum VerifyChallengeResult {
  UNSPECIFIED = 0,
  SUCCESS = 1,
  ALREADY_CONSUMED = 2,
  INVALID_CODE = 3,
  EXPIRED = 4,
  LOCKED = 5,
  NOT_FOUND = 6,
}

export interface CreateChallengeRequest {
  payment_id: string;
  payer_id: string;
  recipient_email: string;
  amount_vnd: string | number | bigint;
  ttl_seconds?: number;
  request_key?: string;
  current_window_expires_at_iso?: string;
}

export interface CreateChallengeResponse {
  challenge_id: string;
  expires_at_iso: string;
  ttl_seconds: number;
  generation?: number;
}

export interface VerifyChallengeRequest {
  payment_id: string;
  otp_code: string;
  verify_idempotency_key?: string;
  expected_generation?: number;
}

export interface VerifyChallengeResponse {
  result: VerifyChallengeResult;
  remaining_attempts: number;
  otp_reissue_required?: boolean;
}

export enum ClaimOtpDeliveryResult {
  UNSPECIFIED = 0,
  SUCCESS = 1,
  NOT_FOUND = 2,
  EXPIRED = 3,
  ALREADY_CONSUMED = 4,
}

export interface ClaimOtpDeliveryRequest {
  payment_id: string;
  expected_challenge_id?: string;
}

export interface ClaimOtpDeliveryResponse {
  result: ClaimOtpDeliveryResult;
  otp_code: string;
  recipient_email: string;
  expires_at_iso: string;
}

// ==========================================
// Ledger Service Contracts
// ==========================================

export interface PostCaptureJournalRequest {
  payment_id: string;
  payer_account_id: string;
  amount_vnd: string | number | bigint;
}

export interface PostCaptureJournalResponse {
  journal_id: string;
  already_posted: boolean;
  posted_at_iso: string;
}

export interface GetJournalRequest {
  payment_id: string;
}

export interface JournalEntryItem {
  account_id: string;
  signed_amount_vnd: string | number | bigint;
}

export interface GetJournalResponse {
  journal_id: string;
  payment_id: string;
  operation: string;
  posted_at_iso: string;
  entries: JournalEntryItem[];
}

// ==========================================
// Payment Service Contracts
// ==========================================

export interface GetPaymentRequest {
  payment_id: string;
  payer_id?: string;
}

export interface GetPaymentResponse {
  payment_id: string;
  payer_id: string;
  account_id: string;
  obligation_id: string;
  student_id: string;
  amount_vnd: string;
  status: string;
  failure_code: string;
  version: number;
  created_at_iso: string;
  completed_at_iso: string;
  terms_version: string;
  recipient_email: string;
  otp_expires_at_iso?: string;
}

export interface GetPaymentTimelineRequest {
  payment_id: string;
  payer_id?: string;
}

export interface GetPayerWatermarkRequest {
  payer_id: string;
}

export interface GetPayerWatermarkResponse {
  last_seq: string;
}

export interface ListPaymentsByPayerRequest {
  payer_id: string;
  before_at_iso?: string;
  before_payment_id?: string;
  limit: number;
  status?: string;
  student_id?: string;
  search?: string;
}

export interface PaymentHistoryItem {
  payment_id: string;
  obligation_id: string;
  student_id: string;
  amount_vnd: string;
  status: string;
  sort_at_iso: string;
  otp_expires_at_iso: string;
  beneficiary_name?: string;
}

export interface ListPaymentsByPayerResponse {
  items: PaymentHistoryItem[];
  last_seq: string;
}

export interface TimelineStepItem {
  step_name: string;
  status: string;
  executed_at_iso: string;
}

export interface GetPaymentTimelineResponse {
  payment_id: string;
  status: string;
  steps: TimelineStepItem[];
}

export interface RecoverUniversityOutcomeRequest {
  payment_id: string;
  exported_terminal?: string;
  operator_redrive?: boolean;
}

export interface RecoverUniversityOutcomeResponse {
  result: string;
}
