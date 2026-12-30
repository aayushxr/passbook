// Puts the fee a bank texts about on its own together with the transfer it was for (SPEC 10.5).

import type { DeriveOutput, PackFacts, Transaction } from "../types.ts";

/** The two texts come seconds apart, in either order. */
const FEE_WINDOW_MS = 60 * 1000;

const moved = (tx: Transaction): boolean =>
  tx.status !== "declined" &&
  tx.status !== "not_on_statement" &&
  !tx.possibleDuplicate &&
  tx.accountId !== null;

/**
 * Names the fee and links the two rows, for every pair a pack's `fees` describe. Each fee
 * belongs to one transfer and each transfer has one fee. Nearer pairs are taken first. Both rows
 * stay, since the bank lists both. `out` is not changed.
 */
export function linkFees(out: DeriveOutput, packs: PackFacts[]): DeriveOutput {
  const rules = packs.flatMap(({ id, fees = [] }) => fees.map((rule) => ({ bank: id, ...rule })));
  if (rules.length === 0) return out;
  const transactions = out.transactions.map((tx) => ({ ...tx }));

  const pairs: { transfer: Transaction; fee: Transaction; distance: number }[] = [];
  for (const rule of rules) {
    const own = transactions.filter((tx) => tx.bank === rule.bank && moved(tx));
    const fees = own.filter(
      (tx) =>
        tx.templateId === rule.fee &&
        (tx.kind === "debit" || tx.kind === "fee") &&
        !tx.internal &&
        tx.currency === rule.currency &&
        tx.amountMinor !== null &&
        tx.amountMinor <= rule.upToMinor,
    );
    for (const transfer of own.filter((tx) => tx.templateId === rule.transfer)) {
      for (const fee of fees) {
        if (fee.accountId !== transfer.accountId) continue;
        const distance = Math.abs(Date.parse(fee.occurredAt) - Date.parse(transfer.occurredAt));
        if (distance <= FEE_WINDOW_MS) pairs.push({ transfer, fee, distance });
      }
    }
  }

  // Equal distances keep the order of the rows.
  pairs.sort((a, b) => a.distance - b.distance);
  for (const { transfer, fee } of pairs) {
    if (transfer.feeId !== null || fee.feeOf !== null) continue;
    fee.kind = "fee";
    fee.feeOf = transfer.id;
    transfer.feeId = fee.id;
    transfer.feeMinor = fee.amountMinor;
  }
  return { ...out, transactions };
}
