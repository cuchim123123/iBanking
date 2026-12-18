import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { apiError, ApiErrorFilter } from '@ibanking/runtime/http-errors';
import {
  PaymentReadUnavailable,
  ProfileSearchUnavailable,
} from '../../projection/application/ports/authoritative-payment-read.port';

@Catch(PaymentReadUnavailable)
export class PaymentReadUnavailableFilter implements ExceptionFilter {
  private readonly apiErrors = new ApiErrorFilter();

  catch(error: PaymentReadUnavailable, host: ArgumentsHost): void {
    if (error instanceof ProfileSearchUnavailable) {
      this.apiErrors.catch(
        apiError(
          503,
          'PROFILE_SEARCH_UNAVAILABLE',
          'Profile search is temporarily unavailable. Payment history is still available.',
        ),
        host,
      );
      return;
    }
    this.apiErrors.catch(
      apiError(
        503,
        'PAYMENT_READ_UNAVAILABLE',
        'Payment information is temporarily unavailable. Please try again.',
      ),
      host,
    );
  }
}
