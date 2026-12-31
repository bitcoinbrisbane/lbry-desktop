/**
 * @jest-environment jsdom
 */
import * as React from "react";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";

jest.mock("electron", () => ({ ipcRenderer: { on: jest.fn(), removeListener: jest.fn(), invoke: jest.fn() } }), {
  virtual: true,
});

jest.mock("component/copyableText", () => {
  const MockReact = require("react");
  return {
    __esModule: true,
    default: (props: any) => MockReact.createElement("div", { "data-testid": "copyable" }, props.copyable),
  };
});

jest.mock("component/button", () => {
  const MockReact = require("react");
  return {
    __esModule: true,
    default: (props: any) =>
      MockReact.createElement("button", { onClick: props.onClick, disabled: props.disabled }, props.label),
  };
});

jest.mock("component/common/qr-code", () => {
  const MockReact = require("react");
  return {
    __esModule: true,
    default: (props: any) => MockReact.createElement("div", { "data-testid": "qr" }, props.value),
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

import WalletStablecoins, { tidyAmount } from "component/walletStablecoins/view";

const ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const OVERVIEW = {
  address: ADDRESS,
  source: "node.example",
  balances: [
    { symbol: "USDT", name: "Tether USD", amount: "12.500000" },
    { symbol: "USDC", name: "USD Coin", amount: "3.0" },
    { symbol: "wLBC", name: "Wrapped LBC", amount: "0.0" },
    { symbol: "ETH", name: "Ether", amount: "0.05" },
  ],
};

beforeAll(() => {
  (global as any).__ = (text: string, tokens?: Record<string, string>) =>
    tokens ? Object.keys(tokens).reduce((out, key) => out.replace(`%${key}%`, tokens[key]), text) : text;
});

function api(status: any, ethereum: () => Promise<any> = async () => OVERVIEW) {
  return { status: jest.fn(async () => status), ethereum: jest.fn(ethereum) };
}

const noSubscription = () => () => {};

describe("WalletStablecoins", () => {
  it("shows nothing until there is a wallet that can be read", async () => {
    for (const status of [
      { exists: false, locked: true },
      { exists: true, locked: true, error: "not valid JSON" },
    ]) {
      const wallet = api(status);
      const { container, unmount } = render(<WalletStablecoins wallet={wallet} subscribe={noSubscription} />);
      await waitFor(() => expect(wallet.status).toHaveBeenCalled());
      expect(container.textContent).toBe("");
      expect(wallet.ethereum).not.toHaveBeenCalled();
      unmount();
    }
  });

  it("shows the address and the balances, also while the wallet is locked", async () => {
    const wallet = api({ exists: true, locked: true, ethAddress: ADDRESS });
    render(<WalletStablecoins wallet={wallet} subscribe={noSubscription} />);
    await waitFor(() => expect(screen.getByTestId("copyable").textContent).toBe(ADDRESS));
    await waitFor(() => expect(screen.getByText("12.5")).toBeTruthy());
    const rows = Array.from(document.querySelectorAll("tr")).map((row) => row.textContent);
    expect(rows).toEqual(["USDT12.5", "USDC3", "wLBC0", "ETH pays the network fee0.05"]);
    expect(screen.getByText("Balances from node.example.")).toBeTruthy();
    expect(screen.getByText(/Send only USDT, USDC, wLBC or ETH on the Ethereum network/)).toBeTruthy();
  });

  it("asks for one unlock when the wallet has no Ethereum address yet, and reads once it has", async () => {
    const wallet = api({ exists: true, locked: true });
    let announce: (status: any) => void = () => {};
    const subscribe = (listener: (status: any) => void) => {
      announce = listener;
      return () => {};
    };
    render(<WalletStablecoins wallet={wallet} subscribe={subscribe} />);
    await waitFor(() => expect(screen.getByText(/Unlock your wallet once to set this up/)).toBeTruthy());
    expect(wallet.ethereum).not.toHaveBeenCalled();
    expect(screen.queryByTestId("copyable")).toBeNull();

    act(() => announce({ exists: true, locked: false, ethAddress: ADDRESS }));
    await waitFor(() => expect(screen.getByTestId("copyable").textContent).toBe(ADDRESS));
    await waitFor(() => expect(wallet.ethereum).toHaveBeenCalledTimes(1));
  });

  it("keeps the address on screen when the balances cannot be read, and reads again on Refresh", async () => {
    let fail = true;
    const wallet = api({ exists: true, locked: true, ethAddress: ADDRESS }, async () => {
      if (fail) throw new Error("No Ethereum node answered.");
      return OVERVIEW;
    });
    render(<WalletStablecoins wallet={wallet} subscribe={noSubscription} />);
    await waitFor(() =>
      expect(screen.getByText("Your balances could not be read: No Ethereum node answered.")).toBeTruthy()
    );
    expect(screen.getByTestId("copyable").textContent).toBe(ADDRESS);
    expect(document.querySelector("table")).toBeNull();

    fail = false;
    fireEvent.click(screen.getByText("Refresh"));
    await waitFor(() => expect(screen.getByText("12.5")).toBeTruthy());
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(wallet.ethereum).toHaveBeenCalledTimes(2);
  });

  it("shows the QR code of the address on request", async () => {
    const wallet = api({ exists: true, locked: true, ethAddress: ADDRESS });
    render(<WalletStablecoins wallet={wallet} subscribe={noSubscription} />);
    await waitFor(() => expect(screen.getByText("Show QR code")).toBeTruthy());
    expect(screen.queryByTestId("qr")).toBeNull();
    fireEvent.click(screen.getByText("Show QR code"));
    expect(screen.getByTestId("qr").textContent).toBe(ADDRESS);
    fireEvent.click(screen.getByText("Hide QR code"));
    expect(screen.queryByTestId("qr")).toBeNull();
  });

  it("does not show the balances of another address", async () => {
    const wallet = api({ exists: true, locked: true, ethAddress: ADDRESS }, async () => ({
      ...OVERVIEW,
      address: "0x9858EfFD232B4033E47d90003D41EC34EcaEda94",
    }));
    render(<WalletStablecoins wallet={wallet} subscribe={noSubscription} />);
    await waitFor(() => expect(wallet.ethereum).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText("Refresh")).toBeTruthy());
    expect(document.querySelector("table")).toBeNull();
  });
});

describe("tidyAmount", () => {
  it("drops the zeros nobody reads", () => {
    expect(tidyAmount("12.500000")).toBe("12.5");
    expect(tidyAmount("3.0")).toBe("3");
    expect(tidyAmount("0.0")).toBe("0");
    expect(tidyAmount("1000.00000001")).toBe("1000.00000001");
    expect(tidyAmount("100")).toBe("100");
    expect(tidyAmount("n/a")).toBe("n/a");
  });
});
