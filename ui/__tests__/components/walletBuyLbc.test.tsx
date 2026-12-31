/**
 * @jest-environment jsdom
 */
import * as React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

jest.mock("electron", () => ({ ipcRenderer: { on: jest.fn(), removeListener: jest.fn(), invoke: jest.fn() } }), {
  virtual: true,
});

jest.mock("component/button", () => {
  const MockReact = require("react");
  return {
    __esModule: true,
    default: (props: any) =>
      MockReact.createElement(
        "button",
        { onClick: props.onClick, disabled: props.disabled, type: props.type || "button" },
        props.label
      ),
  };
});

// The real form components pull in the markdown editor and redux actions.
jest.mock("component/common/form", () => {
  const MockReact = require("react");
  return {
    __esModule: true,
    Form: (props: any) =>
      MockReact.createElement(
        "form",
        {
          onSubmit: (e: any) => {
            e.preventDefault();
            props.onSubmit();
          },
        },
        props.children
      ),
    FormField: (props: any) =>
      MockReact.createElement("input", {
        "aria-label": props.label,
        type: props.type,
        value: props.value,
        disabled: props.disabled,
        onChange: props.onChange,
      }),
  };
});

jest.mock("component/common/card", () => {
  const MockReact = require("react");
  return {
    __esModule: true,
    default: (props: any) =>
      MockReact.createElement("section", null, [
        MockReact.createElement("h2", { key: "t" }, props.title),
        MockReact.createElement("p", { key: "s" }, props.subtitle),
        MockReact.createElement("div", { key: "a" }, props.actions),
      ]),
  };
});

jest.mock("component/copyableText", () => ({ __esModule: true, default: () => null }));
jest.mock("component/common/qr-code", () => ({ __esModule: true, default: () => null }));

import WalletBuyLbc, { ethOf, lbcOf, purchaseLine, type Purchase } from "component/walletBuyLbc/view";

const ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const QUOTE = {
  usdt: "25.0",
  lbc: "24841.29552877",
  minLbc: "24592.88257348",
  minLbcRaw: "2459288257348",
  slippageBps: 100,
  price: 0.0010063887,
  poolPrice: 0.0009999054,
  priceImpact: 0.0064,
};
const READY = {
  needsApproval: true,
  estimatedFeeRaw: "700000000000000",
  ethBalanceRaw: "50000000000000000",
  enoughUsdt: true,
  enoughEth: true,
};

beforeAll(() => {
  (global as any).__ = (text: string, tokens?: Record<string, string>) =>
    tokens ? Object.keys(tokens).reduce((out, key) => out.replace(`%${key}%`, tokens[key]), text) : text;
});

type Options = {
  locked?: boolean;
  noAddress?: boolean;
  quote?: Partial<typeof QUOTE>;
  ready?: Partial<typeof READY>;
  quoteFails?: string;
  wlbc?: string;
  purchases?: Purchase[];
};

function api(options: Options = {}) {
  let purchases: Purchase[] = options.purchases || [];
  const status = {
    exists: true,
    locked: Boolean(options.locked),
    ...(options.noAddress ? {} : { ethAddress: ADDRESS }),
  };
  const wallet = {
    status: jest.fn(async () => status),
    unlock: jest.fn(async (password: string) => {
      if (password !== "correct horse") throw new Error("Incorrect password");
      return { ...status, locked: false };
    }),
    ethereum: jest.fn(async () => ({
      address: ADDRESS,
      balances: [
        { symbol: "USDT", amount: "200.0", raw: "200000000" },
        { symbol: "wLBC", amount: options.wlbc || "0.0", raw: "0" },
      ],
    })),
    buyQuote: jest.fn(async (params: { usdt: string }) => {
      if (options.quoteFails) throw new Error(options.quoteFails);
      return { quote: { ...QUOTE, usdt: params.usdt, ...options.quote }, ready: { ...READY, ...options.ready } };
    }),
    buyStart: jest.fn(async (params: any) => {
      const started: Purchase = {
        id: "p1",
        createdAt: 1,
        step: "approving",
        usdt: params.usdt,
        expectedLbc: params.expectedLbc,
      };
      purchases = [started, ...purchases];
      return started;
    }),
    buyConvert: jest.fn(async () => {
      const started: Purchase = { id: "c1", createdAt: 2, step: "unwrapping", lbc: options.wlbc };
      purchases = [started, ...purchases];
      return started;
    }),
    buys: jest.fn(async () => purchases),
    buysRefresh: jest.fn(async () => purchases),
  };
  return { wallet, advance: (next: Purchase[]) => (purchases = next) };
}

const show = (wallet: any) =>
  render(<WalletBuyLbc wallet={wallet} subscribe={() => () => {}} quoteDelayMs={0} pollMs={15} />);
const field = () => screen.getByLabelText(/USDT to spend/) as HTMLInputElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });

describe("WalletBuyLbc", () => {
  it("prices what is typed and shows what the buyer gets, at the least, and the fee", async () => {
    const { wallet } = api();
    show(wallet);
    await waitFor(() => expect(screen.getByLabelText("USDT to spend (you have 200.00)")).toBeTruthy());
    expect((screen.getByText("Buy LBC", { selector: "button" }) as HTMLButtonElement).disabled).toBe(true);
    type("25");
    await waitFor(() => expect(screen.getByText("24,841 LBC")).toBeTruthy());
    expect(wallet.buyQuote).toHaveBeenCalledWith({ usdt: "25" });
    const rows = Array.from(document.querySelectorAll("tr")).map((row) =>
      Array.from(row.querySelectorAll("td")).map((cell) => cell.textContent)
    );
    expect(rows).toEqual([
      ["You get about", "24,841 LBC"],
      ["At the least", "24,592 LBC"],
      ["Price", "1.01 USDT for 1,000 LBC"],
      ["Ethereum network fee, paid in ETH", "about 0.0007 ETH"],
    ]);
    expect(screen.getByText(/first purchase also approves USDT/)).toBeTruthy();
    expect(screen.queryByText(/dearer than the pool/)).toBeNull();
    expect((screen.getByText("Buy LBC", { selector: "button" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("starts the purchase with the least amount the buyer saw, and follows it to the end", async () => {
    const { wallet, advance } = api();
    show(wallet);
    await waitFor(() => expect(field()).toBeTruthy());
    type("25");
    await waitFor(() => expect(screen.getByText("24,841 LBC")).toBeTruthy());
    fireEvent.click(screen.getByText("Buy LBC", { selector: "button" }));
    await waitFor(() => expect(screen.getByText(/Approving USDT for the swap/)).toBeTruthy());
    expect(wallet.buyStart).toHaveBeenCalledWith({
      usdt: "25",
      minLbcRaw: "2459288257348",
      expectedLbc: "24841.29552877",
    });
    // No second purchase while one is under way.
    expect(field().disabled).toBe(true);
    expect(field().value).toBe("");

    advance([{ id: "p1", createdAt: 1, step: "swapping", usdt: "25.0" }]);
    await waitFor(() => expect(screen.getByText(/Swapping USDT for LBC on Uniswap/)).toBeTruthy());
    advance([
      { id: "p1", createdAt: 1, step: "waiting", usdt: "25.0", lbc: "24841.29", confirmations: 3, required: 12 },
    ]);
    await waitFor(() => expect(screen.getByText(/3 of 12 confirmations/)).toBeTruthy());
    expect(field().disabled).toBe(false);
    advance([{ id: "p1", createdAt: 1, step: "paid", usdt: "25.0", lbc: "24841.29", lbcTxid: "cd".repeat(32) }]);
    await waitFor(() => expect(screen.getByText("Done: 24,841 LBC paid to your wallet.")).toBeTruthy());
    expect(screen.getByText("25.00 USDT")).toBeTruthy();
  });

  it("warns when the buy is much dearer than the pool price", async () => {
    const { wallet } = api({ quote: { priceImpact: 0.152 } });
    show(wallet);
    await waitFor(() => expect(field()).toBeTruthy());
    type("1000");
    await waitFor(() => expect(screen.getByText(/This buy is 15% dearer than the pool's price/)).toBeTruthy());
  });

  it("does not let a buy start without the USDT or the ETH, and says how much ETH", async () => {
    const short = api({ ready: { enoughEth: false, ethBalanceRaw: "0" } });
    const first = show(short.wallet);
    await waitFor(() => expect(field()).toBeTruthy());
    type("25");
    await waitFor(() =>
      expect(screen.getByText(/needs about 0.0007 ETH for the Ethereum network fee and holds 0\./)).toBeTruthy()
    );
    expect((screen.getByText("Buy LBC", { selector: "button" }) as HTMLButtonElement).disabled).toBe(true);
    first.unmount();

    const poor = api({ ready: { enoughUsdt: false } });
    show(poor.wallet);
    await waitFor(() => expect(field()).toBeTruthy());
    type("5000");
    await waitFor(() => expect(screen.getByText("There is not that much USDT in your account.")).toBeTruthy());
    expect((screen.getByText("Buy LBC", { selector: "button" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("asks for nothing but a proper amount", async () => {
    const { wallet } = api({ quoteFails: "The pool cannot fill a buy of that size right now." });
    show(wallet);
    await waitFor(() => expect(field()).toBeTruthy());
    type("abc");
    expect(screen.getByText("Enter an amount such as 25 or 12.50.")).toBeTruthy();
    expect(wallet.buyQuote).not.toHaveBeenCalled();
    type("999999999");
    await waitFor(() => expect(screen.getByText("The pool cannot fill a buy of that size right now.")).toBeTruthy());
  });

  it("shows a price while locked and takes the password to sign", async () => {
    const { wallet } = api({ locked: true });
    show(wallet);
    await waitFor(() => expect(field()).toBeTruthy());
    type("25");
    await waitFor(() => expect(screen.getByText("24,841 LBC")).toBeTruthy());
    expect(screen.queryByText("Buy LBC", { selector: "button" })).toBeNull();
    const password = screen.getByLabelText("Wallet password, to sign the purchase");
    fireEvent.change(password, { target: { value: "wrong" } });
    fireEvent.click(screen.getByText("Unlock wallet"));
    await waitFor(() => expect(screen.getByText("Incorrect password")).toBeTruthy());
    fireEvent.change(password, { target: { value: "correct horse" } });
    fireEvent.click(screen.getByText("Unlock wallet"));
    await waitFor(() => expect(screen.getByText("Buy LBC", { selector: "button" })).toBeTruthy());
    expect(wallet.buyStart).not.toHaveBeenCalled();
  });

  it("offers to turn wLBC that is in the account into LBC", async () => {
    const { wallet } = api({ wlbc: "24841.29552877" });
    show(wallet);
    await waitFor(() => expect(screen.getByText("You hold 24,841 wLBC")).toBeTruthy());
    fireEvent.click(screen.getByText("Turn wLBC into LBC"));
    await waitFor(() => expect(screen.getByText("Sending the LBC to the bridge...")).toBeTruthy());
    expect(wallet.buyConvert).toHaveBeenCalledTimes(1);
    expect(screen.getByText("wLBC to LBC")).toBeTruthy();
  });

  it("shows why a purchase stopped, and earlier purchases from the last time the app ran", async () => {
    const { wallet } = api({
      purchases: [
        { id: "x", createdAt: 2, step: "failed", usdt: "10.0", error: "Ethereum refused the transaction." },
        { id: "y", createdAt: 1, step: "waiting", usdt: "5.0" },
      ],
    });
    show(wallet);
    await waitFor(() => expect(screen.getByText("Ethereum refused the transaction.")).toBeTruthy());
    expect(screen.getByText("Waiting for Ethereum to confirm. Your LBC arrives after that.")).toBeTruthy();
    expect(wallet.buysRefresh).toHaveBeenCalled();
  });

  it("points to the Wallet page when the account is not set up, and shows nothing without a wallet", async () => {
    const { wallet } = api({ noAddress: true });
    const first = show(wallet);
    await waitFor(() =>
      expect(screen.getByText(/Set up your USDT and USDC account on the Wallet page first/)).toBeTruthy()
    );
    first.unmount();
    const none = api();
    none.wallet.status = jest.fn(async () => ({ exists: false, locked: true }));
    const { container } = show(none.wallet);
    await waitFor(() => expect(none.wallet.status).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});

describe("the figures", () => {
  it("shows a fee in ETH to six places", () => {
    expect(ethOf("700000000000000")).toBe("0.0007");
    expect(ethOf("519696439500000")).toBe("0.000519");
    expect(ethOf("0")).toBe("0");
    expect(ethOf("1500000000000000000")).toBe("1.5");
  });

  it("shows LBC whole when there is a lot of it", () => {
    expect(lbcOf("24841.29552877")).toBe("24,841");
    expect(lbcOf("12.3456789")).toBe("12.3457");
    expect(lbcOf("n/a")).toBe("n/a");
  });

  it("describes each step", () => {
    const base = { id: "1", createdAt: 1 };
    expect(purchaseLine({ ...base, step: "failed" })).toBe("This purchase stopped.");
    expect(purchaseLine({ ...base, step: "waiting", confirmations: 40, required: 12 })).toMatch(/12 of 12/);
  });
});
