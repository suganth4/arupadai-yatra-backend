export interface SmsProvider {
  readonly kind: 'mock' | 'external';
  send(message: {
    mobileNumber: string;
    otp: string;
    challengeId: string;
    signal: AbortSignal;
  }): Promise<string | undefined>;
}

export class MockSmsProvider implements SmsProvider {
  readonly kind = 'mock';

  constructor(private readonly capture?: (mobileNumber: string, otp: string) => void) {}

  async send({ mobileNumber, otp }: { mobileNumber: string; otp: string }) {
    this.capture?.(mobileNumber, otp);
    return undefined;
  }
}
