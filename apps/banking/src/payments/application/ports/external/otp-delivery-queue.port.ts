export const OTP_DELIVERY_QUEUE_PORT = Symbol('OTP_DELIVERY_QUEUE_PORT');

export interface OtpDeliveryQueuePort {
  scheduleImmediate(): void;
}
