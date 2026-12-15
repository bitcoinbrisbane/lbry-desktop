/**
 * @jest-environment jsdom
 */
// TEMPORARY: goes with electron/seeder, see bitcoinbrisbane/lbry-desktop#814.
import * as React from "react";
import { render, screen, act } from "@testing-library/react";

jest.mock("component/button", () => {
  const MockReact = require("react");
  return { __esModule: true, default: (props: any) => MockReact.createElement("a", null, props.label) };
});
jest.mock("component/page", () => ({ __esModule: true, default: (props: any) => props.children }));
jest.mock("component/common/card", () => {
  const MockReact = require("react");
  return {
    __esModule: true,
    default: (props: any) => MockReact.createElement("section", null, props.title, props.actions),
  };
});

import PeersPage from "../../page/peers/view";

const now = new Date().toISOString();

function makeApi(settings: any, peers: any = { nodes: [], clients: [] }, overrides: any = {}): any {
  return {
    getSettings: jest.fn().mockResolvedValue(settings),
    peers: jest.fn().mockResolvedValue(peers),
    ...overrides,
  };
}

async function renderIt(api: any) {
  const view = render(<PeersPage api={api} refreshMs={100000} />);
  await act(async () => {});
  return view;
}

describe("PeersPage", () => {
  it("lists the nodes and the peers that fetched from this computer", async () => {
    const api = makeApi(
      { enabled: true, maxBytes: 1, running: true },
      {
        nodes: [{ id: "ab".repeat(48), address: "1.2.3.4:4444", last_seen: now }],
        clients: [
          { address: "5.6.7.8", connections: 2, blobs: 3, bytes: 3 * 1024 * 1024, first_seen: now, last_seen: now },
        ],
      }
    );
    await renderIt(api);
    expect(screen.getByText("1.2.3.4:4444")).toBeTruthy();
    expect(screen.getByText("abababababab")).toBeTruthy();
    expect(screen.getByText("5.6.7.8")).toBeTruthy();
    expect(screen.getByText("3.0 MB")).toBeTruthy();
    expect(screen.getByText("Nodes (1)")).toBeTruthy();
  });

  it("says seeding is off, and does not ask for peers", async () => {
    const api = makeApi({ enabled: false, maxBytes: 1, running: true });
    await renderIt(api);
    expect(screen.getByText(/Seeding is off/)).toBeTruthy();
    expect(screen.getByText("Settings")).toBeTruthy();
  });

  it("says so when the seeder is not running", async () => {
    const api = makeApi({ enabled: true, maxBytes: 1, running: false });
    await renderIt(api);
    expect(screen.getByText("The seeder is not running.")).toBeTruthy();
    expect(api.peers).not.toHaveBeenCalled();
  });

  it("says so when it cannot reach the seeder", async () => {
    const api = makeApi(null, null, { getSettings: jest.fn().mockRejectedValue(new Error("down")) });
    await renderIt(api);
    expect(screen.getByText("The seeder did not answer.")).toBeTruthy();
  });

  it("shows an empty list as waiting, not as broken", async () => {
    await renderIt(makeApi({ enabled: true, maxBytes: 1, running: true }));
    expect(screen.getByText(/None yet/)).toBeTruthy();
    expect(screen.getByText("Nobody yet.")).toBeTruthy();
  });

  it("says the seeder is turned off, and does not ask for peers", async () => {
    const api = makeApi({ enabled: true, maxBytes: 1, running: false, disabled: true, forcedOff: false });
    await renderIt(api);
    expect(screen.getByText("The seeder is turned off.")).toBeTruthy();
    expect(api.peers).not.toHaveBeenCalled();
    const forced = makeApi({ enabled: true, maxBytes: 1, running: false, disabled: false, forcedOff: true });
    await renderIt(forced);
    expect(screen.getAllByText("The seeder is turned off.").length).toBeGreaterThan(0);
  });
});
