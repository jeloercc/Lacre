"use client";

// The agent's mandate (task 9, addition 3). Look up an agent: whether it has accepted you as its owner
// yet, its caps and expiry (local time and UTC), and whether a merchant is allowed. Writes are possible
// only once the agent accepted you; revoking needs the confirmation step and is permanent.
import { useState, type FormEvent } from "react";
import type { Address } from "viem";
import { parseAccount, parseCaps, parseExpiry, readAgent, revokeMandate, setMandate, setMerchantAllowed, type AgentState } from "@/lib/control/mandates";
import { formatTimestamp, groupedAddress } from "@/lib/format";
import { formatAmount } from "@/lib/invoice/merchant";
import { appRpc } from "@/lib/network";
import { ActionStatus, useAction } from "../useAction";
import { ConfirmPanel } from "./ConfirmPanel";
import { useGuardedSend } from "./useReceipts";

const OWNERSHIP: Readonly<Record<AgentState["ownership"], string>> = {
  "not-accepted": "This agent has not accepted you as its owner yet. It must call acceptOwner with your address from its own account before you can set a mandate.",
  "other-owner": "This agent accepted a different owner. Only that owner can change its mandate.",
  owner: "This agent accepted you as its owner.",
};

function AgentDetails({ agent, state, now }: { agent: Address; state: AgentState; now: bigint }) {
  return (
    <dl className="kv">
      <dt>Agent</dt>
      <dd>
        <span className="mono">{agent}</span>
        <br />
        <span className="mono fine">{groupedAddress(agent)}</span>
      </dd>
      <dt>Owner</dt>
      <dd>{OWNERSHIP[state.ownership]}</dd>
      <dt>Mandate</dt>
      <dd>
        {state.revoked
          ? "Revoked for good: the agent can't pay."
          : state.mandate
            ? `Up to ${formatAmount(state.mandate.perInvoiceCap)} tUSD8 per invoice and ${formatAmount(state.mandate.dailyCap)} tUSD8 per UTC day`
            : "None set."}
      </dd>
      {state.mandate && !state.revoked && (
        <>
          <dt>Expires</dt>
          <dd>{`${formatTimestamp(state.mandate.expiresAt)}${state.mandate.expiresAt <= now ? " (expired)" : ""}`}</dd>
        </>
      )}
    </dl>
  );
}

export function MandateSection({ owner, lacre }: { owner: Address; lacre: Address }) {
  const [agent, setAgent] = useState<Address>();
  const [state, setState] = useState<AgentState>();
  const [now, setNow] = useState(0n);
  const [revoking, setRevoking] = useState(false);
  const lookup = useAction();
  const mandateWrite = useAction();
  const merchantWrite = useAction();
  const revoke = useAction();
  const send = useGuardedSend();

  const refresh = async (address: Address) => {
    const [next, block] = await Promise.all([readAgent(appRpc, lacre, address, owner), appRpc.getBlock()]);
    setState(next);
    setNow(block.timestamp);
  };

  const onLookup = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = String(new FormData(event.currentTarget).get("agent") ?? "");
    void lookup.run(async () => {
      const address = parseAccount(text);
      setAgent(address);
      await refresh(address);
    });
  };

  const onSetMandate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void mandateWrite.run(async (setWorking) => {
      if (!agent) return;
      const caps = parseCaps({ perInvoice: String(data.get("perInvoice") ?? ""), daily: String(data.get("daily") ?? "") });
      const { timestamp } = await appRpc.getBlock();
      const expiresAt = parseExpiry(String(data.get("expiry") ?? ""), timestamp);
      await setMandate({ send: send(setWorking), rpc: appRpc, lacre, owner, agent, ...caps, expiresAt });
      await refresh(agent);
      return `Mandate set. It expires ${formatTimestamp(expiresAt)}.`;
    });
  };

  const submitMerchant = (form: HTMLFormElement, allowed: boolean) => {
    const text = String(new FormData(form).get("merchant") ?? "");
    void merchantWrite.run(async (setWorking) => {
      if (!agent) return;
      const merchant = parseAccount(text);
      await setMerchantAllowed({ send: send(setWorking), rpc: appRpc, lacre, owner, agent, merchant, allowed });
      return `${merchant} is now ${allowed ? "allowed" : "not allowed"}.`;
    });
  };

  const onRevoke = () =>
    revoke.run(async (setWorking) => {
      if (!agent) return;
      await revokeMandate({ send: send(setWorking), rpc: appRpc, lacre, owner, agent });
      setRevoking(false);
      await refresh(agent);
    });

  const canWrite = state?.ownership === "owner" && !state.revoked;

  return (
    <section className="card stack" aria-labelledby="mandate">
      <div>
        <h2 id="mandate">Your agent&apos;s mandate</h2>
        <p className="sub">Limits the Lacre contract enforces when your agent pays invoices from its own wallet.</p>
      </div>
      <form className="stack-tight" onSubmit={onLookup}>
        <label className="field-label">
          Agent address (with its original upper and lower case)
          <input className="field" name="agent" autoComplete="off" spellCheck={false} required {...lookup.fieldProps} />
        </label>
        <button type="submit" className="btn secondary small" disabled={lookup.busy}>
          Look up
        </button>
        <ActionStatus action={lookup} />
      </form>
      {agent && state && <AgentDetails agent={agent} state={state} now={now} />}
      {canWrite && (
        <>
          <form className="stack-tight" onSubmit={onSetMandate}>
            <h3>Set or renew the mandate</h3>
            <label className="field-label">
              Cap per invoice, in tUSD8 (up to 6 decimals)
              <input className="field" name="perInvoice" inputMode="decimal" autoComplete="off" required {...mandateWrite.fieldProps} />
            </label>
            <label className="field-label">
              Cap per UTC day, in tUSD8
              <input className="field" name="daily" inputMode="decimal" autoComplete="off" required {...mandateWrite.fieldProps} />
            </label>
            <label className="field-label">
              Expires (your local time)
              <input className="field" name="expiry" type="datetime-local" required {...mandateWrite.fieldProps} />
            </label>
            <button type="submit" className="btn small" disabled={mandateWrite.busy}>
              Set mandate
            </button>
            <ActionStatus action={mandateWrite} />
          </form>
          <form
            className="stack-tight"
            onSubmit={(event) => {
              event.preventDefault();
              submitMerchant(event.currentTarget, true);
            }}
          >
            <h3>Merchants the agent may pay</h3>
            <label className="field-label">
              Merchant address (with its original upper and lower case)
              <input className="field" name="merchant" autoComplete="off" spellCheck={false} required {...merchantWrite.fieldProps} />
            </label>
            <div className="row">
              <button type="submit" className="btn small" disabled={merchantWrite.busy}>
                Allow
              </button>
              <button
                type="button"
                className="btn ghost small"
                disabled={merchantWrite.busy}
                onClick={(event) => {
                  const form = event.currentTarget.form;
                  if (form?.reportValidity()) submitMerchant(form, false);
                }}
              >
                Disallow
              </button>
            </div>
            <ActionStatus action={merchantWrite} />
          </form>
          {!revoking ? (
            <button type="button" className="btn ghost small" onClick={() => setRevoking(true)}>
              Revoke the mandate
            </button>
          ) : (
            <ConfirmPanel
              title="Revoke your agent's mandate"
              consequences={[
                `The agent ${agent} will not be able to pay any invoice through Lacre again.`,
                "Renewing or changing the mandate later will not lift this: a revoked agent stays blocked.",
                "Your wallet asks you to send one transaction.",
              ]}
              confirmLabel="Revoke the mandate"
              action={revoke}
              onConfirm={onRevoke}
              onBack={() => setRevoking(false)}
            />
          )}
        </>
      )}
    </section>
  );
}
