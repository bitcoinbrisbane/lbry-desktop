import * as ACTIONS from "constants/action_types";
import { walletReducer as reducer } from "redux/reducers/wallet";

const init = (): any => reducer(undefined, { type: "@@INIT" });
const act = (state: any, type: string, data: any = {}): any => reducer(state, { type, data });
// The wallet_* actions carry their answer as `result`, not `data`.
const result = (state: any, type: string, value?: any): any => reducer(state, { type, result: value } as any);
const support = (txid: string, nout = 0, extra: any = {}) => ({ txid, nout, amount: "1.0", ...extra });

describe("wallet reducer", () => {
  it("starts with an empty draft and no balances", () => {
    expect(init()).toMatchObject({ transactions: {}, supports: {}, draftTransaction: {}, pendingTxos: [] });
    expect(init().balance).toBeUndefined();
  });

  it("stores every part of the balance", () => {
    const balances = {
      totalBalance: 10,
      balance: 6,
      reservedBalance: 4,
      claimsBalance: 1,
      supportsBalance: 2,
      tipsBalance: 1,
    };
    expect(act(init(), ACTIONS.UPDATE_BALANCE, balances)).toMatchObject(balances);
  });

  describe("transactions", () => {
    it("adds fetched transactions by txid to the ones held, replacing one with the same txid", () => {
      const started = act(init(), ACTIONS.FETCH_TRANSACTIONS_STARTED);
      expect(started.fetchingTransactions).toBe(true);
      const first = act(started, ACTIONS.FETCH_TRANSACTIONS_COMPLETED, {
        transactions: [
          { txid: "a", confirmations: 0 },
          { txid: "b", confirmations: 3 },
        ],
      });
      expect(first.fetchingTransactions).toBe(false);
      const second = act(first, ACTIONS.FETCH_TRANSACTIONS_COMPLETED, {
        transactions: [{ txid: "a", confirmations: 1 }],
      });
      expect(Object.keys(second.transactions)).toEqual(["a", "b"]);
      expect(second.transactions.a.confirmations).toBe(1);
      expect(first.transactions.a.confirmations).toBe(0);
    });

    it("sets the list filter", () => {
      expect(act(init(), ACTIONS.SET_TRANSACTION_LIST_FILTER, "spend").transactionListFilter).toBe("spend");
    });
  });

  describe("a page of txos", () => {
    const started = () => act(init(), ACTIONS.FETCH_TXO_PAGE_STARTED, "fetch-2");

    it("is fetching under the id of the latest request, with any earlier error cleared", () => {
      const failed = act(started(), ACTIONS.FETCH_TXO_PAGE_FAILED, "Boom");
      const again = act(failed, ACTIONS.FETCH_TXO_PAGE_STARTED, "fetch-3");
      expect(again).toMatchObject({ fetchId: "fetch-3", fetchingTxos: true });
      expect(again.fetchingTxosError).toBeUndefined();
    });

    it("takes the answer to the latest request", () => {
      const page = { items: [{ txid: "a" }], total_items: 1 };
      const done = act(started(), ACTIONS.FETCH_TXO_PAGE_COMPLETED, { fetchId: "fetch-2", result: page });
      expect(done).toMatchObject({ txoPage: page, fetchId: "", fetchingTxos: false });
    });

    it("ignores the answer to an earlier request, and keeps waiting for the latest", () => {
      const stale = act(started(), ACTIONS.FETCH_TXO_PAGE_COMPLETED, {
        fetchId: "fetch-1",
        result: { items: ["old"] },
      });
      expect(stale).toMatchObject({ txoPage: {}, fetchId: "fetch-2", fetchingTxos: true });
    });

    it("empties the page and records the error on failure", () => {
      const done = act(started(), ACTIONS.FETCH_TXO_PAGE_COMPLETED, { fetchId: "fetch-2", result: { items: [1] } });
      expect(act(done, ACTIONS.FETCH_TXO_PAGE_FAILED, "Boom")).toMatchObject({
        txoPage: {},
        fetchingTxos: false,
        fetchingTxosError: "Boom",
      });
    });

    it("stores the parameters of the fetch", () => {
      expect(act(init(), ACTIONS.UPDATE_TXO_FETCH_PARAMS, { page: 2 }).txoFetchParams).toEqual({ page: 2 });
    });
  });

  describe("utxo counts and consolidation", () => {
    it("holds the counts, and empties them with the error on failure", () => {
      const started = act(init(), ACTIONS.FETCH_UTXO_COUNT_STARTED);
      expect(started.fetchingUtxoCounts).toBe(true);
      const done = act(started, ACTIONS.FETCH_UTXO_COUNT_COMPLETED, { total_items: 40 });
      expect(done).toMatchObject({ utxoCounts: { total_items: 40 }, fetchingUtxoCounts: false });
      expect(act(done, ACTIONS.FETCH_UTXO_COUNT_FAILED, "Boom")).toMatchObject({
        utxoCounts: {},
        fetchingUtxoCounts: false,
        fetchingUtxoError: "Boom",
      });
    });

    it("tracks a consolidation and a mass tip claim, each with its pending txid", () => {
      const consolidating = act(init(), ACTIONS.DO_UTXO_CONSOLIDATE_STARTED);
      expect(consolidating.consolidatingUtxos).toBe(true);
      expect(act(consolidating, ACTIONS.DO_UTXO_CONSOLIDATE_COMPLETED, { txid: "c1" })).toMatchObject({
        consolidatingUtxos: false,
        pendingConsolidateTxid: "c1",
      });
      expect(act(consolidating, ACTIONS.DO_UTXO_CONSOLIDATE_FAILED).consolidatingUtxos).toBe(false);

      const claiming = act(init(), ACTIONS.TIP_CLAIM_MASS_STARTED);
      expect(claiming.massClaimingTips).toBe(true);
      expect(act(claiming, ACTIONS.TIP_CLAIM_MASS_COMPLETED, { txid: "m1" })).toMatchObject({
        massClaimingTips: false,
        pendingMassClaimTxid: "m1",
      });
      expect(act(claiming, ACTIONS.TIP_CLAIM_MASS_FAILED).massClaimingTips).toBe(false);
    });

    describe("pending txos", () => {
      const add = (state: any, txids: string[]) => act(state, ACTIONS.PENDING_CONSOLIDATED_TXOS_UPDATED, { txids });
      const remove = (state: any, txids: string[]) =>
        act(state, ACTIONS.PENDING_CONSOLIDATED_TXOS_UPDATED, { txids, remove: true });

      it("adds txids, each once", () => {
        expect(add(add(init(), ["a", "b"]), ["b", "c"]).pendingTxos).toEqual(["a", "b", "c"]);
      });

      it("removes confirmed txids, and forgets the consolidation or mass claim they belonged to", () => {
        let state = act(init(), ACTIONS.DO_UTXO_CONSOLIDATE_COMPLETED, { txid: "c1" });
        state = act(state, ACTIONS.TIP_CLAIM_MASS_COMPLETED, { txid: "m1" });
        state = add(state, ["c1", "m1", "x"]);
        const after = remove(state, ["c1"]);
        expect(after.pendingTxos).toEqual(["m1", "x"]);
        expect(after.pendingConsolidateTxid).toBeUndefined();
        expect(after.pendingMassClaimTxid).toBe("m1");
      });

      it("does not change the previous state", () => {
        const state = add(init(), ["a"]);
        add(state, ["b"]);
        remove(state, ["a"]);
        expect(state.pendingTxos).toEqual(["a"]);
      });
    });
  });

  describe("supports", () => {
    const fetched = () => act(init(), ACTIONS.FETCH_SUPPORTS_COMPLETED, { supports: [support("a"), support("b", 1)] });

    it("holds fetched supports by outpoint", () => {
      const started = act(init(), ACTIONS.FETCH_SUPPORTS_STARTED);
      expect(started.fetchingSupports).toBe(true);
      expect(Object.keys(fetched().supports)).toEqual(["a:0", "b:1"]);
      expect(fetched().fetchingSupports).toBe(false);
    });

    it("gives a new supports object, so the list is seen to change, and leaves the old one alone", () => {
      const first = fetched();
      const second = act(first, ACTIONS.FETCH_SUPPORTS_COMPLETED, { supports: [support("c")] });
      expect(second.supports).not.toBe(first.supports);
      expect(Object.keys(first.supports)).toEqual(["a:0", "b:1"]);
      expect(Object.keys(second.supports)).toEqual(["a:0", "b:1", "c:0"]);
    });

    it("does not leak supports into a wallet state made afterwards", () => {
      fetched();
      expect(init().supports).toEqual({});
    });

    it("marks a support as being abandoned, then removes it once done", () => {
      const start = fetched();
      const abandoning = act(start, ACTIONS.ABANDON_SUPPORT_STARTED, { outpoint: "a:0" });
      expect(abandoning.abandoningSupportsByOutpoint).toEqual({ "a:0": true });
      expect(start.abandoningSupportsByOutpoint).toEqual({});

      const done = act(abandoning, ACTIONS.ABANDON_SUPPORT_COMPLETED, { outpoint: "a:0" });
      expect(Object.keys(done.supports)).toEqual(["b:1"]);
      expect(done.abandoningSupportsByOutpoint).toEqual({});
      expect(Object.keys(abandoning.supports)).toEqual(["a:0", "b:1"]);
      expect(abandoning.abandoningSupportsByOutpoint).toEqual({ "a:0": true });
    });

    it("records a pending support change for a claim, keeping the others", () => {
      let state = act(init(), ACTIONS.ABANDON_CLAIM_SUPPORT_COMPLETED, {
        claimId: "c1",
        type: "abandon",
        txid: "t1",
        effective: "2.0",
      });
      state = act(state, ACTIONS.ABANDON_CLAIM_SUPPORT_COMPLETED, {
        claimId: "c2",
        type: "abandon",
        txid: "t2",
        effective: "1.0",
      });
      expect(state.pendingSupportTransactions).toEqual({
        c1: { txid: "t1", type: "abandon", effective: "2.0" },
        c2: { txid: "t2", type: "abandon", effective: "1.0" },
      });
      expect(act(state, ACTIONS.PENDING_SUPPORTS_UPDATED, { c2: { txid: "t2" } }).pendingSupportTransactions).toEqual({
        c2: { txid: "t2" },
      });
    });

    it("records a failed support change, which the next attempt or preview clears", () => {
      const failed = act(init(), ACTIONS.ABANDON_CLAIM_SUPPORT_FAILED, "Not enough funds");
      expect(failed.abandonClaimSupportError).toBe("Not enough funds");
      expect(act(failed, ACTIONS.ABANDON_CLAIM_SUPPORT_STARTED).abandonClaimSupportError).toBeUndefined();
      expect(act(failed, ACTIONS.ABANDON_CLAIM_SUPPORT_PREVIEW).abandonClaimSupportError).toBeUndefined();
    });

    it("tracks a support or tip being sent", () => {
      const sending = act(init(), ACTIONS.SUPPORT_TRANSACTION_STARTED);
      expect(sending.sendingSupport).toBe(true);
      expect(act(sending, ACTIONS.SUPPORT_TRANSACTION_COMPLETED).sendingSupport).toBe(false);
      expect(act(sending, ACTIONS.CLEAR_SUPPORT_TRANSACTION).sendingSupport).toBe(false);
      expect(act(sending, ACTIONS.SUPPORT_TRANSACTION_FAILED, { error: "No" })).toMatchObject({
        sendingSupport: false,
        error: "No",
      });
    });
  });

  describe("sending", () => {
    const draft = () =>
      act(act(init(), ACTIONS.SET_DRAFT_TRANSACTION_AMOUNT, { amount: "1.5" }), ACTIONS.SET_DRAFT_TRANSACTION_ADDRESS, {
        address: "bAddr",
      });

    it("builds the draft from the amount, as a number, and the address", () => {
      expect(draft().draftTransaction).toEqual({ amount: 1.5, address: "bAddr" });
    });

    it("is sending until it completes, which empties the draft", () => {
      const sending = act(draft(), ACTIONS.SEND_TRANSACTION_STARTED);
      expect(sending.draftTransaction.sending).toBe(true);
      expect(act(sending, ACTIONS.SEND_TRANSACTION_COMPLETED).draftTransaction).toEqual({
        amount: undefined,
        address: undefined,
      });
    });

    it("keeps the draft with the error when sending fails, so it can be tried again", () => {
      const failed = act(act(draft(), ACTIONS.SEND_TRANSACTION_STARTED), ACTIONS.SEND_TRANSACTION_FAILED, {
        error: "No funds",
      });
      expect(failed.draftTransaction).toEqual({ amount: 1.5, address: "bAddr", sending: false, error: "No funds" });
    });
  });

  it("holds a new receive address", () => {
    const getting = act(init(), ACTIONS.GET_NEW_ADDRESS_STARTED);
    expect(getting.gettingNewAddress).toBe(true);
    expect(act(getting, ACTIONS.GET_NEW_ADDRESS_COMPLETED, { address: "bNew" })).toMatchObject({
      gettingNewAddress: false,
      receiveAddress: "bNew",
    });
  });

  it("tracks an address ownership check", () => {
    const checking = act(init(), ACTIONS.CHECK_ADDRESS_IS_MINE_STARTED);
    expect(checking.checkingAddressOwnership).toBe(true);
    expect(act(checking, ACTIONS.CHECK_ADDRESS_IS_MINE_COMPLETED).checkingAddressOwnership).toBe(false);
  });

  describe("encryption and locking", () => {
    it("reads whether the wallet is encrypted from the status result", () => {
      expect(result(init(), ACTIONS.WALLET_STATUS_COMPLETED, true).walletIsEncrypted).toBe(true);
    });

    it.each([
      ["Encrypt", ACTIONS.WALLET_ENCRYPT_START, ACTIONS.WALLET_ENCRYPT_COMPLETED, ACTIONS.WALLET_ENCRYPT_FAILED],
      ["Decrypt", ACTIONS.WALLET_DECRYPT_START, ACTIONS.WALLET_DECRYPT_COMPLETED, ACTIONS.WALLET_DECRYPT_FAILED],
      ["Unlock", ACTIONS.WALLET_UNLOCK_START, ACTIONS.WALLET_UNLOCK_COMPLETED, ACTIONS.WALLET_UNLOCK_FAILED],
      ["Lock", ACTIONS.WALLET_LOCK_START, ACTIONS.WALLET_LOCK_COMPLETED, ACTIONS.WALLET_LOCK_FAILED],
    ])("%s is pending from start, then succeeded or failed with the result", (name, start, completed, failed) => {
      const pending = `wallet${name}Pending`;
      const succeeded = `wallet${name}Succeded`;
      const outcome = `wallet${name}Result`;

      const started = result(result(init(), completed, true), start);
      expect(started).toMatchObject({ [pending]: true, [succeeded]: null, [outcome]: null });
      expect(result(started, completed, true)).toMatchObject({ [pending]: false, [succeeded]: true, [outcome]: true });
      expect(result(started, failed, "Wrong password")).toMatchObject({
        [pending]: false,
        [succeeded]: false,
        [outcome]: "Wrong password",
      });
    });
  });

  describe("reconnecting", () => {
    it("is reconnecting until the restart completes, noting whether it is to the default servers", () => {
      const restarting = act(init(), ACTIONS.WALLET_RESTART, true);
      expect(restarting).toMatchObject({ walletReconnecting: true, walletReconnectingToDefault: true });
      expect(act(restarting, ACTIONS.WALLET_RESTART_COMPLETED)).toMatchObject({
        walletReconnecting: false,
        walletReconnectingToDefault: false,
      });
    });

    it("notes a rollback to the default servers, which the next restart clears", () => {
      const rolled = act(init(), ACTIONS.WALLET_ROLLBACK_DEFAULT);
      expect(rolled.walletRollbackToDefault).toBe(true);
      expect(act(rolled, ACTIONS.WALLET_RESTART, false).walletRollbackToDefault).toBe(false);
    });
  });

  it("holds the latest block height", () => {
    expect(act(init(), ACTIONS.UPDATE_CURRENT_HEIGHT, 1500000).latestBlock).toBe(1500000);
  });
});
