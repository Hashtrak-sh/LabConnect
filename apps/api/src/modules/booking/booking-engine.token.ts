/** The API's one `BookingEngine`: every module that moves a booking in this process uses it. */
export const BOOKING_ENGINE = Symbol('BOOKING_ENGINE');

/** The API's `QrMacSigner`: T-11 signs package QR codes with it, the handover the booking QR. */
export const QR_SIGNER = Symbol('QR_SIGNER');
