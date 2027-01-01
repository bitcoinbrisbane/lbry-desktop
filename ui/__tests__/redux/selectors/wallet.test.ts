// claims.ts only needs lbryinc's blacklist selectors; loading the whole of lbryinc pulls in the app.
jest.mock("lbryinc", () => jest.requireActual("../../../../extras/lbryinc/redux/selectors/blacklist"));

// claims and wallet selectors import each other; claims has to load first.
import "redux/selectors/claims";
import * as TRANSACTIONS from "constants/transaction_types";
import * as S from "redux/selectors/wallet";

const tx = (extra: any = {}) => ({
  value: "-1.0",
  fee: "-0.001",
  timestamp: 1000,
  confirmations: 5,
  claim_info: [],
  support_info: [],
  update_info: [],
  abandon_info: [],
  ...extra,
});
const root = (wallet: any = {}, claims: any = {}): any => ({ wallet, claims });
const items = (transactions: any) => S.selectTransactionItems(root({ transactions }));

describe("wallet selectors", () => {
  it("answer with empty values rather than throw before the wallet has loaded", () => {
    const state: any = {};
    expect(S.selectTransactionsById(state)).toEqual({});
    expect(S.selectTransactionItems(state)).toEqual([]);
    expect(S.selectHasTransactions(state)).toBe(false);
    expect(S.selectTransactionsFile(state)).toBeUndefined();
    expect(S.selectTotalSupports(state)).toBe(0);
    expect(S.selectTxoPage(state)).toEqual([]);
    expect(S.selectTxoPageNumber(state)).toBe(1);
    expect(S.selectTxoItemCount(state)).toBe(1);
    expect(S.selectDraftTransactionAmount(state)).toBeUndefined();
    expect(S.selectTransactionListFilter(state)).toBe("");
  });

  it("adds up supports, skipping ones with no amount", () => {
    const supports = { "a:0": { amount: "1.5" }, "b:0": { amount: "2" }, "c:0": {} };
    expect(S.selectTotalSupports(root({ supports }))).toBe(3.5);
  });

  describe("transaction items", () => {
    it("names a plain transaction a spend or a receive by the sign of its value", () => {
      expect(items({ t1: tx({ value: "-2.0" }) })[0]).toMatchObject({
        txid: "t1",
        type: TRANSACTIONS.SPEND,
        amount: -2,
      });
      expect(items({ t1: tx({ value: "3.0" }) })[0]).toMatchObject({ type: TRANSACTIONS.RECEIVE, amount: 3 });
    });

    it("leaves out a transaction that only paid a fee", () => {
      expect(items({ t1: tx({ value: "-0.001", fee: "-0.001" }) })).toEqual([]);
    });

    it("makes one item per claim, support, update and abandon in a transaction, each with its type", () => {
      const result = items({
        t1: tx({
          claim_info: [
            { claim_name: "@chan", claim_id: "c1", balance_delta: "-1", nout: 0 },
            { claim_name: "video", claim_id: "c2", balance_delta: "-2", nout: 1 },
          ],
          support_info: [
            { claim_name: "x", claim_id: "c3", balance_delta: "-3", is_tip: false, nout: 2 },
            { claim_name: "y", claim_id: "c4", balance_delta: "-4", is_tip: true, nout: 3 },
          ],
          update_info: [{ claim_name: "z", claim_id: "c5", balance_delta: "-5", nout: 4 }],
          abandon_info: [{ claim_name: "w", claim_id: "c6", balance_delta: "6", nout: 5 }],
        }),
      });
      expect(result.map((i: any) => [i.type, i.amount, i.claim_id])).toEqual([
        [TRANSACTIONS.CHANNEL, -1, "c1"],
        [TRANSACTIONS.PUBLISH, -2, "c2"],
        [TRANSACTIONS.SUPPORT, -3, "c3"],
        [TRANSACTIONS.TIP, -4, "c4"],
        [TRANSACTIONS.UPDATE, -5, "c5"],
        [TRANSACTIONS.ABANDON, 6, "c6"],
      ]);
      expect(result.every((i: any) => i.txid === "t1" && i.fee === -0.001)).toBe(true);
    });

    it("puts pending transactions first, then newest first", () => {
      const result = items({
        old: tx({ timestamp: 100 }),
        pending: tx({ timestamp: null }),
        recent: tx({ timestamp: 300 }),
      });
      expect(result.map((i: any) => i.txid)).toEqual(["pending", "recent", "old"]);
      expect(result[0].date).toBeNull();
      expect(result[1].date).toEqual(new Date(300000));
    });

    it("keeps pending and the last seven days as recent", () => {
      const now = Math.floor(Date.now() / 1000);
      const state = root({
        transactions: {
          pending: tx({ timestamp: null }),
          yesterday: tx({ timestamp: now - 86400 }),
          lastMonth: tx({ timestamp: now - 30 * 86400 }),
        },
      });
      expect(S.selectRecentTransactions(state).map((i: any) => i.txid)).toEqual(["pending", "yesterday"]);
    });

    it("filters by type, with 'all' keeping everything and no filter keeping nothing", () => {
      const transactions = { spend: tx({ value: "-2" }), receive: tx({ value: "2", timestamp: 500 }) };
      const filtered = (transactionListFilter?: string) =>
        S.selectFilteredTransactions(root({ transactions, transactionListFilter })).map((i: any) => i.txid);
      expect(filtered(TRANSACTIONS.ALL)).toEqual(["spend", "receive"]);
      expect(filtered(TRANSACTIONS.RECEIVE)).toEqual(["receive"]);
      expect(filtered()).toEqual([]);
      expect(S.selectFilteredTransactionCount(root({ transactions, transactionListFilter: TRANSACTIONS.SPEND }))).toBe(
        1
      );
    });

    it("pages the filtered list 50 at a time, and gives the latest 20", () => {
      const transactions = Object.fromEntries(
        Array.from({ length: 60 }, (_, i) => [`t${i}`, tx({ timestamp: 1000 - i })])
      );
      const state = root({ transactions, transactionListFilter: TRANSACTIONS.ALL });
      expect(S.makeSelectFilteredTransactionsForPage(1)(state)).toHaveLength(50);
      expect(S.makeSelectFilteredTransactionsForPage(2)(state).map((i: any) => i.txid)[0]).toBe("t50");
      expect(S.makeSelectFilteredTransactionsForPage(3)(state)).toEqual([]);
      expect(S.makeSelectLatestTransactions(state)).toHaveLength(20);
    });

    it("exports the items as CSV with a header row", () => {
      const file = S.selectTransactionsFile(root({ transactions: { t1: tx({ value: "3.0" }) } }));
      const [header, row] = file.split("\n");
      expect(header.split(",")).toEqual(expect.arrayContaining(["txid", "amount", "fee", "type"]));
      expect(row).toContain("t1");
    });
  });

  it("reads the draft transaction's fields", () => {
    const state = root({ draftTransaction: { amount: 2, address: "bAddr", error: "Too much" } });
    expect(S.selectDraftTransactionAmount(state)).toBe(2);
    expect(S.selectDraftTransactionAddress(state)).toBe("bAddr");
    expect(S.selectDraftTransactionError(state)).toBe("Too much");
  });

  it("reads the txo page, its number and its item count", () => {
    const state = root({ txoPage: { items: [{ txid: "a" }], page: 3, total_items: 42 } });
    expect(S.selectTxoPage(state)).toEqual([{ txid: "a" }]);
    expect(S.selectTxoPageNumber(state)).toBe(3);
    expect(S.selectTxoItemCount(state)).toBe(42);
  });

  it("gives the pending support amount for a uri, or nothing when there is none", () => {
    const state = root(
      { pendingSupportTransactions: { c1: { effective: "5.0" } } },
      { claimsByUri: { "lbry://a#c1": "c1" } }
    );
    expect(S.makeSelectPendingAmountByUri("lbry://a#c1")(state)).toBe("5.0");
    expect(S.makeSelectPendingAmountByUri("lbry://other")(state)).toBeUndefined();
  });
});
