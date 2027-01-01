/**
 * READ-ONLY PROBE: what Lydia's `business/getpermission` answers for one number on an association's
 * Business (backlog `forms-payments-and-shop`). Run inside the deployed
 * core-service container, which has the vault and social-service routes:
 *
 *   bun dist/payment/lydia-getpermission-probe.js <associationId> <+33...>
 *
 * RUN IT ON A NON-BRIDGED ASSOCIATION: it reads the association's ACTIVE Business, while a cashier
 * add uses the one the managers MANAGE (social-service `managedVendorTokenSql`); the two differ only
 * on a bridge.
 *
 * It prints ONE line: the typed code and Lydia's code, or how many rights the number holds. Never a
 * token, never the number. Nothing is written anywhere.
 */
import { HttpException, Logger } from '@nestjs/common';
import axios from 'axios';
import { LydiaPaymentProvider } from './lydia-payment-provider';
import { LydiaVault } from './lydia-vault';
import { internalPaymentAccountUrl, internalSocialRequestConfig } from './social-internal-client';

/** What the probe needs from the outside: the Business of an association, and one rights read. */
export interface GetpermissionProbeDeps {
  vendorTokenOf(associationId: string): Promise<string | null>;
  provider: Pick<LydiaPaymentProvider, 'readCashierReading'>;
}

/** Runs the read and answers the one line to print; never a token or a phone number. */
export async function probeGetpermission(
  deps: GetpermissionProbeDeps,
  associationId: string,
  phone: string
): Promise<string> {
  const vendorToken = await deps.vendorTokenOf(associationId);
  if (!vendorToken) return 'no Lydia Business is linked to this association';
  try {
    const reading = await deps.provider.readCashierReading(associationId, vendorToken, phone);
    return `answered: ${reading.held.length} right(s) held`;
  } catch (err: unknown) {
    if (!(err instanceof HttpException))
      return `failed: ${err instanceof Error ? err.name : 'unknown'}`;
    const body = err.getResponse() as { code?: unknown; providerCode?: unknown };
    return (
      `refused: HTTP ${err.getStatus()} ${String(body?.code ?? 'untyped')}` +
      (body?.providerCode ? `, Lydia code ${String(body.providerCode)}` : '')
    );
  }
}

async function main(): Promise<void> {
  const [associationId, phone] = process.argv.slice(2);
  if (!associationId || !phone) {
    process.stderr.write(
      'usage: lydia-getpermission-probe <associationId of a NON-BRIDGED association> <+number>\n'
    );
    process.exit(2);
  }
  // The provider's own lines name the association and two digits; the probe prints only its verdict.
  Logger.overrideLogger(false);
  const vault = new LydiaVault();
  const line = await probeGetpermission(
    {
      vendorTokenOf: async (id) => {
        const res = await axios.get<{ lydiaAccountId?: string | null }>(
          internalPaymentAccountUrl(id),
          internalSocialRequestConfig()
        );
        return res.data?.lydiaAccountId?.trim() || null;
      },
      provider: new LydiaPaymentProvider({ LYDIA_ENV: process.env.LYDIA_ENV }, () =>
        vault.providerPair()
      ),
    },
    associationId,
    phone
  );
  process.stdout.write(`${line}\n`);
}

if (require.main === module) {
  main().catch((err: unknown) => {
    process.stderr.write(`probe failed: ${err instanceof Error ? err.name : 'unknown'}\n`);
    process.exit(1);
  });
}
