import type { Contract } from "@/types";
import { requestJson } from "./request";
import { parseContract } from "./parse";

export interface ProposalNumberOptions {
  year: number;
  nextSeqNo: number | null;
  items: { seqNo: number; kind: "GAP" | "NEXT" }[];
  hasMore: boolean;
  nextAfterSeqNo: number | null;
}

export async function fetchProposalNumberOptions(proposalDate: Date, options?: { afterSeqNo?: number; limit?: number }): Promise<ProposalNumberOptions> {
  const query = new URLSearchParams({ proposalDate: proposalDate.toISOString() });
  if (options?.afterSeqNo !== undefined) query.set("afterSeqNo", String(options.afterSeqNo));
  if (options?.limit !== undefined) query.set("limit", String(options.limit));
  return requestJson<ProposalNumberOptions>(`/api/contracts/number-options?${query}`, { cache: "no-store" });
}

export async function fetchContracts(): Promise<Contract[]> {
  const data = await requestJson<Contract[]>("/api/contracts", {
    cache: "no-store",
  });
  return data.map(parseContract);
}

export async function fetchContract(id: string): Promise<Contract> {
  const data = await requestJson<Contract>(`/api/contracts/${id}`, {
    cache: "no-store",
  });
  return parseContract(data);
}

export async function createContract(payload: {
  clientId: string;
  proposalDate: Date;
  serviceCode: string;
  seqNo?: number;
  selectedSeqNo?: number;
  contractTitle?: string;
  contractValue: number;
  paymentStatus: string;
  status: string;
  notes?: string;
}): Promise<Contract> {
  const data = await requestJson<Contract>("/api/contracts", {
    method: "POST",
    body: JSON.stringify({
      ...payload,
      proposalDate: payload.proposalDate.toISOString(),
    }),
  });
  return parseContract(data);
}

export async function updateContract(
  id: string,
  payload: {
    clientId?: string;
    contractTitle?: string;
    contractValue?: number;
    paymentStatus?: string;
    status?: string;
    notes?: string;
  }
): Promise<Contract> {
  const data = await requestJson<Contract>(`/api/contracts/${id}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  return parseContract(data);
}
