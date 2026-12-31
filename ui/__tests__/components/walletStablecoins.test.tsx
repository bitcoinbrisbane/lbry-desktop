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
      MockReact.createElement(props.type === "password" ? "input" : "textarea", {
        "aria-label": props.label,
        type: props.type === "password" ? "password" : undefined,
        value: props.value,
        onChange: props.onChange,
      }),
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

import WalletStablecoins, { tidyAmount, tidyPrice } from "component/walletStablecoins/view";

const ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const OVERVIEW = {
  address: ADDRESS,
  source: "node.example",
  balances: [
    { symbol: "USDT", name: "Tether USD", amount: "12.500000", usdtPrice: 1, usdtValue: "12.50" },
    { symbol: "USDC", name: "USD Coin", amount: "3.0", usdtPrice: 1.00084, usdtValue: "3.00" },
    { symbol: "wLBC", name: "Wrapped LBC", amount: "0.0", usdtPrice: 0.00099990541, usdtValue: "0.00" },
    // Its pool could not be read: the balance still shows.
    { symbol: "ETH", name: "Ether", amount: "0.05" },
  ],
};

beforeAll(() => {
  (global as any).__ = (text: string, tokens?: Record<string, string>) =>
    tokens ? Object.keys(tokens).reduce((out, key) => out.replace(`%${key}%`, tokens[key]), text) : text;
});

const DEFAULT_NODES = ["https://free-one.example", "https://free-two.example"];

function api(status: any, ethereum: () => Promise<any> = async () => OVERVIEW, custom: string[] = []) {
  let kept = custom;
  return {
    status: jest.fn(async () => status),
    ethereum: jest.fn(ethereum),
    unlock: jest.fn(async (password: string) => {
      if (password !== "correct horse") throw new Error("Incorrect password");
      return { exists: true, locked: false, ethAddress: ADDRESS };
    }),
    ethereumNodes: jest.fn(async () => ({ custom: kept, defaults: DEFAULT_NODES })),
    setEthereumNodes: jest.fn(async (urls: string[]) => {
      if (urls.some((url) => !url.startsWith("https://")))
        throw new Error("An Ethereum node must be an https address.");
      kept = urls;
      return { custom: kept, defaults: DEFAULT_NODES };
    }),
  };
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
    await waitFor(() => expect(screen.getAllByText("12.50").length).toBeGreaterThan(0));
    const rows = Array.from(document.querySelectorAll("tbody tr")).map((row) =>
      Array.from(row.querySelectorAll("td")).map((cell) => cell.textContent)
    );
    expect(rows).toEqual([
      ["USDT", "12.50", "1.00", "12.50"],
      ["USDC", "3.00", "1.00", "3.00"],
      ["wLBC", "0", "0.0009999", "0.00"],
      ["ETH pays the network fee", "0.05", "-", "-"],
      ["Total", "15.50"],
    ]);
    expect(screen.getByText(/Balances from node.example\. Prices are the Uniswap pool prices/)).toBeTruthy();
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
    await waitFor(() => expect(screen.getByText(/Enter your wallet password once to set this up/)).toBeTruthy());
    expect(wallet.ethereum).not.toHaveBeenCalled();
    expect(screen.queryByTestId("copyable")).toBeNull();

    act(() => announce({ exists: true, locked: false, ethAddress: ADDRESS }));
    await waitFor(() => expect(screen.getByTestId("copyable").textContent).toBe(ADDRESS));
    await waitFor(() => expect(wallet.ethereum).toHaveBeenCalledTimes(1));
  });

  it("sets the account up with the wallet password, right in the card", async () => {
    const wallet = api({ exists: true, locked: true });
    render(<WalletStablecoins wallet={wallet} subscribe={noSubscription} />);
    await waitFor(() => expect(screen.getByLabelText("Wallet password")).toBeTruthy());
    const button = () => screen.getByText("Set up USDT and USDC") as HTMLButtonElement;
    expect(button().disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Wallet password"), { target: { value: "wrong" } });
    fireEvent.click(button());
    await waitFor(() => expect(screen.getByText("Incorrect password")).toBeTruthy());
    expect(screen.queryByTestId("copyable")).toBeNull();

    fireEvent.change(screen.getByLabelText("Wallet password"), { target: { value: "correct horse" } });
    fireEvent.click(button());
    await waitFor(() => expect(screen.getByTestId("copyable").textContent).toBe(ADDRESS));
    await waitFor(() => expect(screen.getAllByText("12.50").length).toBeGreaterThan(0));
    expect(screen.queryByLabelText("Wallet password")).toBeNull();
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
    await waitFor(() => expect(screen.getAllByText("12.50").length).toBeGreaterThan(0));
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

describe("the Ethereum node setting", () => {
  const status = { exists: true, locked: true, ethAddress: ADDRESS };
  const field = () => screen.getByLabelText("Your Ethereum nodes, one address to a line") as HTMLTextAreaElement;

  it("says the free nodes are in use and lists them on request", async () => {
    const wallet = api(status);
    render(<WalletStablecoins wallet={wallet} subscribe={noSubscription} />);
    await waitFor(() => expect(screen.getByText(/Reading from free public Ethereum nodes/)).toBeTruthy());
    expect(screen.queryByLabelText("Your Ethereum nodes, one address to a line")).toBeNull();
    fireEvent.click(screen.getByText("Change node"));
    expect(field().value).toBe("");
    expect(screen.getByText("The free nodes are: free-one.example, free-two.example.")).toBeTruthy();
    // Nothing to save, and nothing to go back to.
    expect((screen.getByText("Use these nodes") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText("Use the free nodes") as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps the user's own nodes, reads the balances again, and goes back to the free ones", async () => {
    const wallet = api(status);
    render(<WalletStablecoins wallet={wallet} subscribe={noSubscription} />);
    await waitFor(() => expect(screen.getByText("Change node")).toBeTruthy());
    await waitFor(() => expect(wallet.ethereum).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText("Change node"));
    fireEvent.change(field(), { target: { value: " https://mine.example/rpc \n\nhttps://other.example\n" } });
    fireEvent.click(screen.getByText("Use these nodes"));

    await waitFor(() => expect(screen.getByText(/Reading from your own Ethereum node/)).toBeTruthy());
    expect(wallet.setEthereumNodes).toHaveBeenCalledWith(["https://mine.example/rpc", "https://other.example"]);
    await waitFor(() => expect(wallet.ethereum).toHaveBeenCalledTimes(2));
    expect(field().value).toBe("https://mine.example/rpc\nhttps://other.example");

    fireEvent.click(screen.getByText("Use the free nodes"));
    await waitFor(() => expect(screen.getByText(/Reading from free public Ethereum nodes/)).toBeTruthy());
    expect(wallet.setEthereumNodes).toHaveBeenLastCalledWith([]);
    await waitFor(() => expect(wallet.ethereum).toHaveBeenCalledTimes(3));
  });

  it("shows why an address was refused and keeps what was typed", async () => {
    const wallet = api(status);
    render(<WalletStablecoins wallet={wallet} subscribe={noSubscription} />);
    await waitFor(() => expect(screen.getByText("Change node")).toBeTruthy());
    fireEvent.click(screen.getByText("Change node"));
    fireEvent.change(field(), { target: { value: "http://plain.example" } });
    fireEvent.click(screen.getByText("Use these nodes"));
    await waitFor(() => expect(screen.getByText("An Ethereum node must be an https address.")).toBeTruthy());
    expect(field().value).toBe("http://plain.example");
    expect(screen.getByText(/Reading from free public Ethereum nodes/)).toBeTruthy();
  });

  it("starts with the user's nodes when there are some", async () => {
    const wallet = api(status, async () => OVERVIEW, ["https://mine.example/"]);
    render(<WalletStablecoins wallet={wallet} subscribe={noSubscription} />);
    await waitFor(() => expect(screen.getByText(/Reading from your own Ethereum node/)).toBeTruthy());
    fireEvent.click(screen.getByText("Change node"));
    expect(field().value).toBe("https://mine.example/");
  });
});

describe("tidyPrice", () => {
  it("shows cents for dollars and four figures for fractions of a cent", () => {
    expect(tidyPrice(1)).toBe("1.00");
    expect(tidyPrice(1639.788952)).toBe("1,639.79");
    expect(tidyPrice(0.00099990541)).toBe("0.0009999");
    expect(tidyPrice(0.0123456)).toBe("0.01235");
    expect(tidyPrice(0)).toBe("");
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

  it("shows dollar coins as money", () => {
    expect(tidyAmount("1.0", "USDT")).toBe("1.00");
    expect(tidyAmount("1", "USDC")).toBe("1.00");
    expect(tidyAmount("12.500000", "USDT")).toBe("12.50");
    expect(tidyAmount("0.0", "USDC")).toBe("0.00");
    expect(tidyAmount("12.345600", "USDT")).toBe("12.3456");
    expect(tidyAmount("3.0", "wLBC")).toBe("3");
    expect(tidyAmount("0.05", "ETH")).toBe("0.05");
  });
});
